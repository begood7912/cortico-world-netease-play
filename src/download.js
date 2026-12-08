/**
 * 「下载」—— 把此刻在放的这首存成本机 MP3 / FLAC（3.0.5）。
 *
 * 来历：NPC 脚本 `np_dl.mjs`（云主机 np_test/，2026-12-02 实测跑通）一直是纯命令行，
 * 没进 src/、没进包。3.0.5 把它的三件事搬进来：
 *   ① 取链：复用 playlink 的 neteaseUrl（会员 MUSIC_U、sq→320→128 自动降档）；
 *   ② 下载：多 CDN 节点重试 + 大小/md5 校验（md5 只有老接口给，v1 接口只给 size）；
 *   ③ 打标签：MP3 写 ID3v2.3（UTF-16LE）+ APIC 封面；FLAC 写 Vorbis Comment + PICTURE。
 *
 * 用户口径：默认存本机，走直链下载，不吃客户端下载次数；
 * 文件名按「歌手 - 歌名.mp3」自己命名，文件名里不允许出现 \ / : * ? " < > |。
 *
 * 下载跑在后台 job 里（一首 320k 约 10MB，几秒），面板 0.9 秒读一次进度 ——
 * 和酷狗卡那个 MPV 下载同一套做法，invoke 不会因为下载卡住而超时。
 */
import fs, { appendFileSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, LOG_DIR, ensureDir } from './store.js';
import { neteaseUrl, neteaseCandidates, kugouUrl } from './playlink.js';
import { qqVkey, qqTierOf } from './qqpanel.js';
import { getNeteaseCookie, neteaseTierOf } from './neteasepanel.js';
import { findLocalSong } from './localplay.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

/* 3.0.11：下载链路落一份日志到 data/log/dl.log。
   搜索页那三个「下载」是在渲染进程里点的，出问题时界面上只剩「0% 准备中」，
   看不到到底卡在哪一步（按名搜空 / 取链失败 / 写盘失败），事后无从查。
   每步都记一行，出问题直接看这个文件。 */
function dlog(msg) {
  try {
    ensureDir(LOG_DIR);
    appendFileSync(path.join(LOG_DIR, 'dl.log'), `${new Date().toISOString()} ${msg}\n`, 'utf8');
  } catch { /* 日志写不进去不能影响下载 */ }
}
/* 0.2.50 的教训：网易云直链主机节点会 403，同一串 path/query/authSecret 换节点就能 206。
   neteaseUrl 已经换到 m701，这里再留一圈兜底 —— 下载走到一半节点挂了也不至于整首失败。 */
const CDN_HOSTS = ['m701', 'm801', 'm802', 'm803', 'm805', 'm702', 'm804', 'm704'];

/** 默认落点（3.0.6，用户口径）：D:\陪听MP3 —— 不在插件目录里，装/卸插件都不动它。 */
export const DL_DIR_DEFAULT = 'D:\\陪听MP3';

/** 目录写法归一：去掉多余的分隔符、去掉结尾的斜杠（UNC 的 `\\server` 那两个要留着）。 */
export function normDir(v) {
  let s = String(v == null ? '' : v).trim();
  if (!s) return '';
  const unc = s.startsWith('\\\\');
  s = s.replace(/\\{2,}/g, '\\').replace(/\/{2,}/g, '/');
  if (unc && !s.startsWith('\\\\')) s = `\\${s}`;
  s = s.replace(/[\\/]+$/, '');
  return s || (unc ? '\\\\' : '');
}

/** 下载目录：设置里填了就用设置的，没填退回默认；目录不存在就建。 */
export function dlDirOf(cfg) {
  const want = normDir(cfg && cfg.dlDir) || DL_DIR_DEFAULT;
  try { ensureDir(want); } catch { /* 盘不存在之类：交给写文件时报错，别在这里炸 */ }
  return want;
}

/** 兼容老调用（不传 cfg 就是默认目录）。 */
export function dlDir() {
  return dlDirOf(null);
}

let job = {
  state: 'idle', got: 0, total: 0, pct: 0, note: '', file: '', error: '', title: '', artist: '', at: 0,
};

export function dlStatus(cfg) {
  return { ...job, dir: dlDirOf(cfg) };
}

/* ---------------- 接口 ---------------- */

async function neApi(cfg, p) {
  let cookie = '';
  try { cookie = await getNeteaseCookie(cfg); } catch { cookie = ''; }
  const r = await fetch(`https://music.163.com${p}`, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://music.163.com/',
      ...(cookie ? { Cookie: `MUSIC_U=${cookie}` } : {}),
    },
    signal: AbortSignal.timeout(10000),
  });
  return r.json();
}

/** 歌曲详情：标题/歌手/专辑/封面/音轨号/发行日期 —— 写标签要用，缺了标签就是文件名一坨。 */
async function songMeta(cfg, id) {
  const d = await neApi(cfg, `/api/song/detail?ids=%5B${id}%5D`).catch(() => null);
  const s = d && d.songs && d.songs[0];
  if (!s) return { id: String(id), title: '', artist: '', album: '', cover: '', track: 1, date: '' };
  return {
    id: String(id),
    title: String(s.name || ''),
    artist: (s.artists || []).map((a) => a.name).filter(Boolean).join('/'),
    album: String((s.album && s.album.name) || ''),
    cover: String((s.album && s.album.picUrl) || ''),
    track: Number(s.no) || 1,
    // 发行日期按 +08 算，不然 1993-09-09 会变成 09-08
    date: s.album && s.album.publishTime
      ? new Date(s.album.publishTime + 8 * 3600 * 1000).toISOString().slice(0, 10) : '',
  };
}

/* ---------------- 下载 ---------------- */

function cdnVariant(url, host) {
  try {
    const u = new URL(url);
    u.host = `${host}.music.126.net`;
    return u.toString();
  } catch { return ''; }
}

/** 边下边报进度：读流写临时文件，总大小以接口给的 size 为准（拿不到就用 Content-Length）。 */
async function streamTo(url, total) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length')) || 0;
  const size = Number(total) || len || 0;
  const chunks = [];
  let got = 0;
  for await (const chunk of res.body) {
    chunks.push(Buffer.from(chunk));
    got += chunk.length;
    job = { ...job, got, total: size, pct: size ? Math.min(99, Math.round((got / size) * 100)) : 0 };
  }
  const buf = Buffer.concat(chunks);
  if (size && buf.length !== size) throw new Error(`大小不对：${buf.length} != ${size}（可能被截断）`);
  return buf;
}

async function fetchSong(cfg, id, tier) {
  const item = await neteaseUrl(cfg, id, 12000, { tier });
  if (!item.ok) throw new Error(item.error || '取不到直链');
  job = { ...job, total: Number(item.bytes) || 0, note: `取到 ${item.tier || ''} 档直链` };
  const hosts = [null, ...CDN_HOSTS];
  let lastErr = null;
  for (const h of hosts) {
    const url = h ? cdnVariant(item.url, h) : item.url;
    if (!url) continue;
    try {
      const buf = await streamTo(url, item.bytes);
      /* 网易云 v1 接口不返回文件类型，只能按 level 判：lossless 出来的是 FLAC，其余是 MP3。
         匿名 outer 那条永远是 128k mp3。 */
      const ext = (item.via === 'member' && String(item.level || '') === 'lossless') ? 'flac' : 'mp3';
      return { buf, ext, item };
    } catch (e) {
      lastErr = e;
      job = { ...job, got: 0, pct: 0 };
    }
  }
  throw lastErr || new Error('所有 CDN 节点都不通');
}

/* ---------------- 标签：ID3v2.3（mp3） ---------------- */
const textFrame = (id, text) => {
  const body = Buffer.concat([Buffer.from([0x01, 0xff, 0xfe]), Buffer.from(String(text ?? ''), 'utf16le')]);
  const h = Buffer.alloc(10); h.write(id, 0, 'latin1'); h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
};
const apicFrame = (jpg) => {
  const body = Buffer.concat([
    Buffer.from([0x00]), Buffer.from('image/jpeg\0', 'latin1'), Buffer.from([0x03]),
    Buffer.from('\0', 'latin1'), jpg,
  ]);
  const h = Buffer.alloc(10); h.write('APIC', 0, 'latin1'); h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
};
/** 已有 ID3 头的先剥掉，免得打成「标签里套标签」。 */
export function stripId3v2(buf) {
  if (buf.subarray(0, 3).toString('latin1') !== 'ID3') return buf;
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  return buf.subarray(10 + size + ((buf[5] & 0x10) ? 10 : 0));
}
export function tagMp3(buf, m, jpg) {
  const frames = [
    textFrame('TIT2', m.title), textFrame('TPE1', m.artist), textFrame('TALB', m.album),
    textFrame('TPE2', m.artist), textFrame('TRCK', String(m.track || 1)),
  ];
  if (m.date) frames.push(textFrame('TDRC', m.date));
  if (jpg) frames.push(apicFrame(jpg));
  const content = Buffer.concat(frames);
  const size = content.length + 1024; // padding：以后改标签不用重排整文件
  const h = Buffer.alloc(10);
  h.write('ID3', 0, 'latin1'); h[3] = 3; h[4] = 0; h[5] = 0;
  h[6] = (size >> 21) & 0x7f; h[7] = (size >> 14) & 0x7f; h[8] = (size >> 7) & 0x7f; h[9] = size & 0x7f;
  return Buffer.concat([h, content, Buffer.alloc(1024), stripId3v2(buf)]);
}

/* ---------------- 标签：FLAC（Vorbis Comment + Picture） ---------------- */
function flacBlock(type, data, last) {
  const h = Buffer.alloc(4); h[0] = (last ? 0x80 : 0) | type; h.writeUIntBE(data.length, 1, 3);
  return Buffer.concat([h, data]);
}
function vorbisComment(tags) {
  const le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b; };
  const items = Object.entries(tags).filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => Buffer.concat([le(Buffer.byteLength(`${k}=${v}`, 'utf8')), Buffer.from(`${k}=${v}`, 'utf8')]));
  const vendor = 'netease-play';
  return Buffer.concat([le(vendor.length), Buffer.from(vendor), le(items.length), ...items]);
}
function flacPicture(jpg) {
  const be = (n, len = 4) => { const b = Buffer.alloc(len); b.writeUIntBE(n, 0, len); return b; };
  const mime = Buffer.from('image/jpeg');
  return Buffer.concat([
    be(3), be(mime.length), mime, be(0), be(0), be(0), be(0), be(0), be(jpg.length), jpg,
  ]);
}
export function tagFlac(buf, tags, jpg) {
  const blocks = []; let off = 4;
  while (off + 4 <= buf.length) {
    const head = buf[off]; const last = (head & 0x80) !== 0;
    const len = buf.readUIntBE(off + 1, 3);
    blocks.push({ type: head & 0x7f, data: buf.subarray(off + 4, off + 4 + len) });
    off += 4 + len; if (last) break;
  }
  const si = blocks.find((b) => b.type === 0);
  if (!si) return buf; // 没有 STREAMINFO 就不是合法 FLAC，原样返回别搞坏文件
  const rest = blocks.filter((b) => b.type !== 0 && b.type !== 4 && b.type !== 6);
  const seq = [si, { type: 4, data: vorbisComment(tags) }];
  if (jpg) seq.push({ type: 6, data: flacPicture(jpg) });
  seq.push(...rest);
  const out = [Buffer.from('fLaC', 'latin1')];
  seq.forEach((b, i) => out.push(flacBlock(b.type, b.data, i === seq.length - 1)));
  out.push(buf.subarray(off));
  return Buffer.concat(out);
}

/* ---------------- 文件名 ---------------- */
/** 「歌手 - 歌名」+ 去掉 Windows 不允许的字符；重名自动加 (2)。 */
export function safeName(meta, max = 120) {
  const t = String(meta.title || '').trim();
  const ar = String(meta.artist || '').trim();
  // 缺一项就别留「 - 」那种半截名字：有歌手有歌名才拼「歌手 - 歌名」
  const base = ar && t ? `${ar} - ${t}` : (t || ar);
  return base.replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim()
    .slice(0, max).replace(/[.\s]+$/, '') || String(meta.id || 'song');
}
export function uniquePath(dir, name, ext) {
  let p = path.join(dir, `${name}.${ext}`);
  for (let i = 2; fs.existsSync(p); i += 1) p = path.join(dir, `${name} (${i}).${ext}`);
  return p;
}

/* ---------------- 主流程 ---------------- */

/** 拿字节猜真是哪种格式（酷狗/QQ 的直链不保证后缀，标签写法要按真格式来）。 */
function sniffExt(buf, fallback = 'mp3') {
  if (!buf || !buf.length) return fallback;
  const head4 = buf.subarray(0, 4).toString('latin1');
  if (head4 === 'fLaC') return 'flac';
  if (head4.startsWith('ID3')) return 'mp3';
  if (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0) return 'mp3';
  if (head4 === 'OggS') return 'ogg';
  if (head4 === 'RIFF') return 'wav';
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'm4a';
  return fallback;
}

/** 一次普通 GET（带 UA 与超时）；失败抛错，交给上层写进 job.error。 */
async function fetchBytes(url, timeoutMs = 60000) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`直链返回 ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) throw new Error('直链是空的');
  return buf;
}

/** 封面：任一家都用封面索引里记着的地址（下载目录里的封面索引由 covers.js 维护）。 */
async function coverBytes(title, artist) {
  try {
    const { cachedCover } = await import('./covers.js');
    const url = String(cachedCover(title, artist) || '');
    if (!/^https?:/i.test(url)) return null;
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch { return null; }
}

/**
 * 开始下载当前这一首。
 * a: { id, hash, songmid, mediaMid, title, artist, source, tier }
 *   · **跟着当前音源取链**（用户口径 2026-12-08）：网易云用 songId、酷狗用 hash、QQ 用 songmid，
 *     下的是「正在听的这一版」，不再拿歌名去别家搜；
 *   · 不知道 ID 时才退回旧做法：按歌名+歌手去**当前音源**搜一次，只认歌名完全一致的那条。
 * 返回 { ok, started, ...status }：立刻返回，下载在后台继续。
 */
export function dlStart(cfg, aIn = {}) {
  dlog(`start src=${aIn.source || '-'} id=${aIn.id || '-'} hash=${aIn.hash || '-'} songmid=${aIn.songmid || '-'} title=${aIn.title || '-'} artist=${aIn.artist || '-'} dir=${cfg && cfg.dlDir ? cfg.dlDir : '(default)'}`);
  /* 注意顺序：dlStatus() 里也有 error 字段（job.error），展开放前面，明确的原因放后面才不被冲成空串。 */
  if (job.state === 'downloading') {
    dlog('skip: 上一首还在下');
    return { ...dlStatus(), ok: false, started: false, error: '已经在下了，等这一首完' };
  }
  const title = String(aIn.title || '').trim();
  const artist = String(aIn.artist || '').trim();
  const sourceWant = String(aIn.source || '').trim() || 'netease';
  const src = ['netease', 'kugou', 'qq'].includes(sourceWant) ? sourceWant : 'netease';
  const idIn = String(aIn.id || '').trim();
  const hashIn = /^[0-9A-Fa-f]{32}$/.test(String(aIn.hash || '')) ? String(aIn.hash) : '';
  const songmidIn = String(aIn.songmid || '').trim();
  /* 只有数字 id 也不算「知道是哪一首」：酷狗 MixSongID / QQ songid 都是纯数字，
     跟网易云 songId 长得一样，光凭它下会把别人的歌下回来（_t_dl.mjs 第 7 条守的就是这个）。
     要按 id 下，必须来自当前音源且带着歌名；网易云那栏例外（id 本身就是它的主键）。 */
  const idUsable = /^\d{4,}$/.test(idIn) && (src === 'netease' ? true : Boolean(title));
  if (!title && !hashIn && !songmidIn && !idUsable) {
    dlog('abort: 没有 id 也没有歌名');
    return { ...dlStatus(), ok: false, started: false, error: '不知道要下哪一首（没有歌名）' };
  }

  job = {
    state: 'downloading', got: 0, total: 0, pct: 0, note: '准备中', file: '', error: '',
    title, artist, at: Date.now(),
  };

  /* 2026-12-08：本地已经有这首（歌名+歌手对得上）就不再下一次 ——
     否则每点一次就在下载目录里多一份「(2)」，听的时候反而分不清哪份是新的。 */
  if (title && artist) {
    const already = findLocalSong(cfg || {}, { title, artist });
    if (already) {
      dlog(`skip: 本地已有 ${already.file}`);
      job = {
        state: 'done', got: already.size, total: already.size, pct: 100,
        note: '已经在本机', file: already.file, error: '',
        title, artist, at: Date.now(),
      };
      return { ok: true, started: false, already: true, ...dlStatus(cfg) };
    }
  }

  (async () => {
    try {
      let buf = null;
      let ext = 'mp3';
      let meta = { title, artist, album: '' };
      let viaText = '';

      if (src === 'netease') {
        /* ① 定 id：网易云这一栏的 id 是 songId 就直接用；否则按歌名搜一次（旧行为不变）。 */
        let id = idIn;
        if (!/^\d{4,}$/.test(id)) id = '';
        if (!id) {
          const cand = await neteaseCandidates(title, artist, 10000);
          const list = (cand.list || []);
          const exact = list.filter((c) => c.exact)
            .sort((x, y) => (Number(y.score) || 0) - (Number(x.score) || 0));
          dlog(`candidates ok=${cand.ok} n=${list.length} exact=${exact.length} err=${cand.error || ''}`);
          if (!exact.length) {
            throw new Error((cand.list && cand.list.length)
              ? `搜到 ${cand.list.length} 条但没有歌名完全一致的，请先点播放确认是哪一版`
              : (cand.error || `搜不到「${title}」`));
          }
          const hit = exact[0];
          id = String(hit.id);
          job = { ...job, note: `按歌名搜到 id ${id}` };
        }
        const sm = await songMeta(cfg, id);
        meta = { ...sm, title: sm.title || title, artist: sm.artist || artist };
        const tier = aIn.tier || neteaseTierOf(cfg || {});
        dlog(`meta id=${id} title=${meta.title} artist=${meta.artist} tier=${tier}`);
        const got = await fetchSong(cfg, id, tier);
        buf = got.buf;
        ext = got.ext;
        viaText = `网易云 ${String(tier).toUpperCase()}`;
        dlog(`fetched id=${id} bytes=${buf ? buf.length : 0} ext=${ext}`);
      } else if (src === 'kugou') {
        /* ② 酷狗：按 hash（没有就用 MixSongID 或按名搜）直接取当前档位的直链。 */
        const song = {
          title, name: title, artist,
          hash: hashIn,
          id: /^[0-9A-Za-z]+$/.test(idIn) && !hashIn ? idIn : '',
          mixSongId: idIn, albumId: String(aIn.albumId || ''),
        };
        const tier = String((cfg && cfg.kugouTier) || '320');
        const got = await kugouUrl(cfg || {}, song, 15000, { tier, autoRefresh: true });
        if (!got || got.ok === false || !got.url) throw new Error((got && got.error) || '酷狗没给直链');
        meta = { title: String(got.name || title), artist: String(got.artist || artist), album: '' };
        dlog(`kugou url ok hash=${got.hash || hashIn} bitrate=${got.bitrate || 0}`);
        buf = await fetchBytes(String(got.url));
        ext = sniffExt(buf, /^flac$/i.test(tier) ? 'flac' : 'mp3');
        viaText = `酷狗 ${String(got.bitrate || tier).toUpperCase()}`;
      } else {
        /* ③ QQ：按 songmid + mediaMid 直取；只拿到试听档就不下（60 秒片段不是一首歌）。 */
        let mid = songmidIn;
        if (!mid) throw new Error('不知道这首歌的 songmid（先在 QQ 那一栏点一首再下载）');
        let mm = String(aIn.mediaMid || '').trim();
        if (!mm || mm === mid) mm = mid;
        const tier = qqTierOf(cfg || {});
        const got = await qqVkey(cfg || {}, mid, { mediaMid: mm, tier });
        if (!got || got.ok === false || !got.url) throw new Error((got && got.error) || 'QQ 音乐没给直链');
        if (got.preview === true) throw new Error('QQ 只给了试听片段（60 秒），完整整首要会员或重新登录后再下');
        meta = { title, artist, album: '' };
        dlog(`qq url ok songmid=${mid} mediaMid=${mm} tier=${got.tierLabel || tier}`);
        buf = await fetchBytes(String(got.url));
        ext = sniffExt(buf, /ape|flac/.test(String(tier)) ? 'flac' : 'mp3');
        viaText = `QQ ${String(got.tierLabel || tier)}`;
      }

      if (!buf || !buf.length) throw new Error('没拿到音频数据');
      job = { ...job, pct: 99, note: '下载完成，正在写标签' };

      /* ④ 封面：拿不到就跳过，别让整首失败 */
      const jpg = await coverBytes(meta.title || title, meta.artist || artist);

      const name = safeName({ ...meta, title: meta.title || title, artist: meta.artist || artist });
      const outBuf = ext === 'flac'
        ? tagFlac(buf, {
          TITLE: meta.title, ARTIST: meta.artist, ALBUM: meta.album, ALBUMARTIST: meta.artist,
          DATE: meta.date, TRACKNUMBER: String(meta.track || 1),
        }, jpg)
        : tagMp3(buf, { ...meta, title: meta.title || title, artist: meta.artist || artist }, jpg);

      const file = uniquePath(dlDirOf(cfg), name, ext);
      fs.writeFileSync(file, outBuf);
      dlog(`write ok ${file} ${outBuf.length}B`);
      job = {
        ...job,
        state: 'done', pct: 100, got: outBuf.length, total: outBuf.length,
        file, note: `${(outBuf.length / 1048576).toFixed(2)} MB · ${ext.toUpperCase()}${viaText ? ` · ${viaText}` : ''}`,
        title: meta.title || title, artist: meta.artist || artist, at: Date.now(),
      };
    } catch (e) {
      dlog(`ERROR ${String((e && e.message) || e)} | ${String((e && e.stack) || '').split('\n').slice(0, 3).join(' <- ')}`);
      job = { ...job, state: 'error', pct: 0, error: String((e && e.message) || e), note: '下载失败', at: Date.now() };
    }
  })();

  return { ok: true, started: true, ...dlStatus() };
}
/** 在资源管理器里打开下载目录（Windows）。 */
export function dlOpen(cfg) {
  const dir = dlDirOf(cfg);
  try {
    spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore', cwd: dir }).unref();
    return { ok: true, dir };
  } catch (e) {
    return { ok: false, dir, error: String((e && e.message) || e) };
  }
}

