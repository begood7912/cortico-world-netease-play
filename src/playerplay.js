/**
 * 非网易云客户端那三条播放路的执行（0.1.37）。
 *
 * playSong() 先看现在选的是哪个播放器：
 *   · netease-client → 原来那套（CDP 快路径 + 慢路径），一行没动；
 *   · 其余三种 → 走这里。
 *
 * 三条路的差别：
 *   kugou-client  只给酷狗一个 `kugou://play/?p=<base64>`，它自己起播（会弹窗、抢焦点）；
 *   mpv-netease   网易云 outer/url 取直链 → mpv（VIP 歌取不到，HEAD 先验，别让 mpv 干等）；
 *   mpv-kugou     songinfo 取链（要 token，失败落匿名 128k）→ mpv。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { neteaseUrl, neteaseResolve, kugouUrl, kugouClientUrl } from './playlink.js';
import { resolveIdentity } from './identity.js';
import { fillTrackDuration, getTrack } from './trackdb.js';
import * as mpvio from './mpvio.js';
import { markIdleAnswered } from './idle.js';
import { clearQuiet } from './quiet.js';
import { recordPick } from './fastplay.js';
import { logPlay } from './play.js';

const str = (v) => String(v == null ? '' : v).trim();

/**
 * 0.2.51：歌名只做「写法」归一（全角括号→半角、全角空格→半角、收掉多余空白）。
 * **不动 (Live) / (伴奏) / (Cover) 这类版本标记** —— 版本不同就是两首歌，不能互相顶替。
 */
function normSongName(t) {
  return str(t)
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 0.2.51：纯数字 id 不等于「网易云 id」——酷狗的 MixSongID 也是纯数字。
 * 只信曲库：曲库里有这条网易云记录才算数，曲库说它是酷狗的就不算。
 * 两边都没有记录时沿用旧行为（可能误判，但取链失败后还有一次重查兜底）。
 */
function neteaseIdTrusted(id) {
  const sid = str(id);
  if (!/^\d{4,}$/.test(sid)) return false;
  try {
    if (getTrack('netease', { id: sid })) return true;
    if (getTrack('kugou', { id: sid })) return false;
  } catch { /* 曲库读不了就按旧规矩 */ }
  return true;
}

const KUGOU_EXE_CANDIDATES = [
  'D:\\Program Files\\KuGou\\KGMusic\\KuGou.exe',
  'C:\\Program Files\\KuGou\\KGMusic\\KuGou.exe',
  'C:\\Program Files (x86)\\KuGou\\KGMusic\\KuGou.exe',
  'D:\\Program Files (x86)\\KuGou\\KGMusic\\KuGou.exe',
];

/**
 * 找酷狗主程序。用户可以自己在配置里填 `kugouExe`（文件或目录都行）；
 * 没填就按本机常见安装位置找。返回空串表示没找到。
 */
function resolveKugouExe(c) {
  const raw = str(c && c.kugouExe);
  if (raw) {
    const file = /\.exe$/i.test(raw) ? raw : `${raw.replace(/[\\/]+$/, '')}\\KuGou.exe`;
    if (existsSync(file)) return file;
  }
  for (const p of KUGOU_EXE_CANDIDATES) if (existsSync(p)) return p;
  return '';
}

/**
 * 酷狗点歌不能用系统协议 handler：`rundll32 url.dll,FileProtocolHandler`
 * 只会把客户端叫起来，URL 里的 `p` 到不了酷狗。
 * 必须**把 URL 当作参数直接启动 KuGou.exe**（酷狗开着时新进程把 URL 转给已有实例）。
 */
function openKugou(exe, url) {
  return new Promise((resolve) => {
    try {
      const p = spawn(exe, [url], { detached: true, stdio: 'ignore', windowsHide: true });
      p.on('error', (e) => resolve({ ok: false, error: `起不来酷狗客户端：${String((e && e.message) || e)}` }));
      p.on('spawn', () => { try { p.unref(); } catch { /* 已经退了 */ } resolve({ ok: true }); });
    } catch (e) {
      resolve({ ok: false, error: String((e && e.message) || e) });
    }
  });
}

/**
 * 播一首。`s` 形状：{ name|title, artist, id, hash, albumId }。
 * 返回跟 playSong 同一套 {ok, message, title, artist, reason, ms}。
 */
export async function playOnBackend(cfg, s, by, backendId, opts = {}) {
  const t0 = Date.now();
  const c = cfg || {};
  const enqueue = opts.enqueue === true;
  const wantDur = s.needDuration === true;
  /* 0.2.20：MPV 队列保留策略随每次播放传下去，mpvio 不直接读配置。 */
  const listOpts = {
    listMode: str(c.mpvListMode) || 'clear',
    listLimit: Number(c.mpvListLimit) || 20,
  };
  const title = str(s.title || s.name);
  let artist = str(s.artist);
  let id = str(s.songId || s.id);
  // 酷狗点歌时 id 本身就是 32 位 hash；旧条目没带 hash 字段时也认它，
  // 否则会白跑一次搜索，搜到的专辑 ID 还可能不对。
  const fallbackHash = /^[0-9A-Fa-f]{32}$/.test(id) ? id : '';
  // 酷狗 hash 固定 32 位十六进制；AI 有时会把别家的数字 id 塞进 hash 字段，先挡掉
  const rawHash = str(s.hash) || fallbackHash;
  let hash = /^[0-9A-Fa-f]{32}$/.test(rawHash) ? rawHash : '';
  // 搜索结果自带 sq/high/128 三档，MPV·酷狗取链时按 kugouTier 选；别在传参中途丢掉高档 hash
  const rawHighHash = str(s.highHash);
  let highHash = /^[0-9A-Fa-f]{32}$/.test(rawHighHash) ? rawHighHash : '';
  const rawSqHash = str(s.sqHash);
  let sqHash = /^[0-9A-Fa-f]{32}$/.test(rawSqHash) ? rawSqHash : '';
  let albumId = str(s.albumId);
  /* 0.2.32：榜单点歌会带 source。只有酷狗来源/明确 32 位 hash 时，纯数字 id 才能当 MixSongID；
     网易云来源的数字 id（如《后来》254574）绝不能再塞给酷狗当 ID，否则搜不到也记错账。 */
  const idSource = str(s.source || s.idSource).toLowerCase();
  const idIsKugou = idSource.includes('kugou');
  // 0.2.15：AI 重调候选时会把候选的 id 填回来。酷狗候选 id 是 MixSongID，
  // 不是 32 位 hash；这里把它交给 kugouUrl 做 ID 对齐，才能选到同名同歌手里的那一版。
  let mixSongId = str(s.mixSongId)
    || ((backendId === 'kugou-client' || backendId === 'mpv-kugou')
      && (idIsKugou || !idSource || /^[0-9A-Fa-f]{32}$/.test(id))
      && /^\d+$/.test(id) ? id : '');

  /* 0.2.40：先核对 ID/hash 和歌名是不是同一首。
     切歌串 ID 时（如《斑马》拿着《永夜》的 hash），旧歌手也不能信；
     自动反查出正式原唱后再按歌名+歌手重搜，绝不拿旧 hash 去取链。 */
  const checkHash = hash || (/^[0-9A-F]{32}$/i.test(id) ? id : '');
  if (checkHash) {
    const fixed = await resolveIdentity(title, checkHash);
    if (fixed && fixed.suspect) {
      if (!fixed.artist) {
        return { ok: false, message: '这首歌的 ID 和歌名对不上，自动反查没确认出原唱，先不播。' };
      }
      artist = fixed.artist;
      id = '';
      hash = '';
      highHash = '';
      sqHash = '';
      albumId = '';
      mixSongId = '';
    }
  }
  const song = { name: title, artist, id, hash, highHash, sqHash, albumId, mixSongId };

  if (!title) return { ok: false, message: '没给歌名' };

  const finish = (r) => {
    const out = {
      ok: r.ok === true,
      title: r.title || title,
      artist: r.artist || artist,
      reason: r.reason || '',
      message: r.message || (r.ok ? `正在放：${r.title || title}` : (r.error || '没放成')),
      ms: Date.now() - t0,
      backend: backendId,
      ...(Array.isArray(r.candidates) && r.candidates.length ? {
        candidates: r.candidates.slice(0, 5).map((c) => ({
          name: str(c.name), artist: str(c.artist || c.singer), id: str(c.id), hash: str(c.hash),
          // 0.2.15：候选要把「按 id 重调」所需字段留全；少一个 albumId 或高音质 hash，
          // 付费/同名同歌手那条就可能只拿到 128k 甚至取链失败。
          albumId: str(c.albumId), mixSongId: str(c.mixSongId || c.id),
          highHash: str(c.highHash), sqHash: str(c.sqHash),
          album: str(c.album), fee: Number(c.fee) || 0,
        })),
      } : {}),
    };
    /* 0.2.44：只在榜单点歌要求补时长时带回；查不到就不带，前端保持原样。 */
    const durMs = Number(r.durationMs) || 0;
    if (durMs > 0) {
      out.durationMs = Math.round(durMs);
      out.durationSource = str(r.durationSource) || (backendId === 'kugou-client' || backendId === 'mpv-kugou' ? 'kugou' : 'netease');
    }
    logPlay({ ev: 'backend', backend: backendId, title: out.title, ok: out.ok, reason: out.reason || out.message });
    if (r.pick) {
      // #42：挑版本的分和理由进播放日志，事后能对账（fast:id / fast:hash-resolved / search）
      logPlay({ ev: 'pick', backend: backendId, name: title, by: r.pick.via || '', score: r.pick.score, reasons: r.pick.reasons });
    }
    if (out.ok) {
      if (by === 'user' || by === undefined) {
        // #30/#37/#40：记账带音源 + 各家专用 id（酷狗 MixSongID，网易云 songId）
        try { recordPick({ songId: str(r.sid) || id || hash, name: out.title, artist: out.artist, client: backendId }); } catch { /* 记账失败不影响播放 */ }
      }
      markIdleAnswered();
      clearQuiet('played');
    }
    return out;
  };

  try {
    if (backendId === 'kugou-client') {
      // 客户端只要 hash（音质由它自己决定，所以这里不按 kugouTier 挑）
      let h = hash;
      let nm = title;
      let ar = artist;
      let mid = mixSongId;
      let pick = null;
      let meta = null;
      if (!h) {
        meta = await kugouUrl(c, song, 10000, { tier: false });
        h = meta.hash || '';
        nm = meta.name || title;
        ar = meta.artist || artist;
        mid = str(meta.mixSongId) || mid || str(meta.pick && meta.pick.mixSongId);
        pick = meta.pick || null;
      }
      if (!h) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'kugou', id: mid, hash: '', title: nm, artist: ar, albumId: str(meta && meta.albumId) }, 5000)
          : 0;
        return finish({ ok: false, error: '搜不到这首歌的 hash，酷狗放不了', candidates: meta && meta.candidates, durationMs: dm, durationSource: 'kugou' });
      }
      const exe = resolveKugouExe(c);
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'kugou', id: mid, hash: h, title: nm, artist: ar, albumId: str(meta && meta.albumId), durationMs: Number(meta && meta.durationMs) || 0,
        }, 5000)
        : 0;
      if (!exe) return finish({ ok: false, error: '找不到酷狗客户端 KuGou.exe（配置里可填 kugouExe，或确认装在 D:\\Program Files\\KuGou\\KGMusic）', durationMs: dm, durationSource: 'kugou' });
      const url = kugouClientUrl({ hash: h, name: nm, artist: ar });
      const r = await openKugou(exe, url);
      if (!r.ok) return finish({ ok: false, error: r.error, durationMs: dm, durationSource: 'kugou' });
      // sid 必须是酷狗自己的 MixSongID；拿不到就退 hash，绝不能把网易云数字 id 记成酷狗 id
      return finish({ ok: true, title: nm, artist: ar, message: `已经交给酷狗：${nm}`, sid: mid || h, pick, durationMs: dm, durationSource: 'kugou' });
    }

    if (backendId === 'mpv-kugou') {
      const meta = await kugouUrl(c, song, 10000, { autoRefresh: true });
      if (!meta.ok) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'kugou', id: str(meta.mixSongId) || mixSongId, hash: str(meta.hash) || hash, title, artist, albumId: albumId }, 5000)
          : 0;
        return finish({ ok: false, error: meta.error || '取不到酷狗的直链', pick: meta.pick, candidates: meta.candidates, durationMs: dm, durationSource: 'kugou' });
      }
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'kugou', id: str(meta.mixSongId) || mixSongId, hash: str(meta.hash) || hash,
          title: meta.name || title, artist: meta.artist || artist, albumId: str(meta.albumId) || albumId,
          durationMs: Number(meta.durationMs) || 0,
        }, 5000)
        : 0;
      const now = { title: meta.name || title, artist: meta.artist || artist, hash: meta.hash, albumId: meta.albumId, mixSongId: meta.mixSongId, source: 'kugou', ...listOpts };
      const r = enqueue ? await mpvio.enqueueUrl(meta.url, now) : await mpvio.playUrl(meta.url, now);
      if (!r.ok) return finish({ ok: false, error: r.error || 'MPV 没放起来', reason: r.reason || '', durationMs: dm, durationSource: 'kugou' });
      return finish({
        ok: true, title: meta.name || title, artist: meta.artist || artist,
        message: enqueue ? `已加入队列：${meta.name || title}` : `MPV 正在放：${meta.name || title}`,
        sid: str(meta.mixSongId) || str(meta.hash) || mixSongId, pick: meta.pick,
        durationMs: dm, durationSource: 'kugou',
      });
    }

    if (backendId === 'mpv-netease') {
      // #41：ID 属于别家（带了 hash / MixSongID）就丢掉，按歌名+歌手搜；只有数字 id 才走快路径
      // 0.2.51：光看「有没有带 hash/MixSongID」不够 —— 只传了一个裸 id 时也要用曲库验一下它是谁的
      const foreign = hash || mixSongId || !neteaseIdTrusted(id);
      // 0.2.51：脏 id 不许进曲库（否则下次 neteaseIdTrusted 反而被自己写脏的记录骗过）
      const durId = foreign ? '' : str(id);
      const got = foreign ? { ok: true, id: '', via: 'search' } : await neteaseResolve(song);
      if (!got.ok) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'netease', id: durId, hash: '', title, artist }, 5000)
          : 0;
        return finish({ ok: false, error: got.error || '搜不到这首歌', candidates: got.candidates, durationMs: dm, durationSource: 'netease' });
      }
      let sid = got.id;
      if (!sid) {
        const hit = await neteaseResolve({ name: title, artist }, 8000);
        if (!hit.ok) {
          const dm = wantDur
            ? await fillTrackDuration(c, { source: 'netease', id: durId, hash: '', title, artist }, 5000)
            : 0;
          return finish({ ok: false, error: hit.error || '搜不到这首歌', candidates: hit.candidates, durationMs: dm, durationSource: 'netease' });
        }
        sid = hit.id;
      }

      let meta = await neteaseUrl(c, sid);
      let nm = str(got.name) || title;
      let ar2 = str(got.artist) || artist;
      let durMs = Number(got.duration) > 0 ? Number(got.duration) * 1000 : 0;
      // 0.2.51（用户口径）：取链失败 → 用「已经确定的歌名+歌手」重查一次 id 再试一次。
      // 名字带 (Live) 就必须搜到 (Live)，版本不同不算命中；重查还是失败就如实报错，绝不拿别的版本顶。
      if (!meta.ok) {
        const rn = normSongName(title || (song && song.name) || '');
        const ra = str(artist || (song && song.artist) || '');
        if (rn) {
          const again = await neteaseResolve({ name: rn, artist: ra }, 8000);
          if (again.ok && again.id && str(again.id) !== str(sid)) {
            const meta2 = await neteaseUrl(c, again.id);
            if (meta2.ok) {
              meta = meta2;
              sid = str(again.id);
              nm = str(again.name) || nm;
              ar2 = str(again.artist) || ar2;
              durMs = Number(again.duration) > 0 ? Number(again.duration) * 1000 : 0;
            }
          }
        }
      }
      if (!meta.ok) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'netease', id: str(sid), hash: '', title, artist }, 5000)
          : 0;
        return finish({ ok: false, error: meta.error || '取不到网易云直链', sid, durationMs: dm, durationSource: 'netease' });
      }
      const finalTitle = nm || title;
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'netease', id: str(sid), hash: '',
          title: finalTitle, artist: ar2 || artist, durationMs: durMs,
        }, 5000)
        : 0;
      const now = { title: finalTitle, artist: ar2 || artist, source: 'netease', id: str(sid), ...listOpts };
      const r = enqueue ? await mpvio.enqueueUrl(meta.url, now) : await mpvio.playUrl(meta.url, now);
      if (!r.ok) return finish({ ok: false, error: r.error || 'MPV 没放起来', reason: r.reason || '', sid, durationMs: dm, durationSource: 'netease' });
      return finish({ ok: true, message: enqueue ? `已加入队列：${finalTitle}` : `MPV 正在放：${finalTitle}`, sid, durationMs: dm, durationSource: 'netease' });
    }
  } catch (e) {
    return finish({ ok: false, error: String((e && e.message) || e) });
  }

  return finish({ ok: false, error: `不认识的播放后端：${backendId || '(空)'}` });
}
