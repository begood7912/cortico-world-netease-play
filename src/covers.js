/**
 * 封面本地缓存（4.0.0 收尾第二步）。
 *
 * 用户口径：按歌曲信息取封面，图要落到本地单独一个文件夹，不怕占空间（1 万首 ≈ 250MB 也认）。
 * 这里做三件事：
 *   1. 目录固定 `下载目录/封面`（默认 D:\陪听MP3\封面），跟音频文件放一起好找；
 *   2. 文件名用**图片 URL 的 sha1 前 16 位**——同一张专辑图在库里被 N 首歌引用，URL 相同 →
 *      只存一份。10 首一张专辑的 1 万首歌，实际落盘大概只有 1/10 的量；
 *   3. 读出来转成 data URL 给面板（宿主 webview 读 file:// 不可靠，base64 最稳），
 *      内存里最多留 400 张，避免反复读盘。
 *
 * 取不到图的（404 / 不是图片 / 网络抖动）记进 BAD，5 分钟内不再重试，前端显示首字色块。
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { dlDirOf } from './download.js';
import { DATA_DIR } from './store.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MEM = new Map();      // url -> dataUrl（插入顺序即 LRU 顺序）
/* 用户口径（4.0.0）：磁盘随便占（1 万首 5G 以内都行），但**内存别涨**。
   所以缓存不看张数，看总字节：超过 64MB 就从最早的开始丢，随时能重新读盘。 */
const MEM_MAX_BYTES = 64 * 1024 * 1024;
let memBytes = 0;
/* 失败过的图**不是永久黑名单**：网易云那边是「短时间内请求太多就拒」，过几分钟就恢复了。
   记下失败时间，超过 5 分钟允许再试一次（不然一次抖动这张图就永远没有）。 */
const BAD = new Map();      // url -> 失败时间戳
const BAD_TTL = 5 * 60 * 1000;
const bad = (u) => {
  const t = BAD.get(u);
  return Boolean(t) && Date.now() - t < BAD_TTL;
};
const MAX_BYTES = 1536 * 1024;
/* 「这张图本地有没有」的判断结果：true 永久有效，false 只记时间戳（30 秒后复查） */
const DISK_MEMO = new Map();

/* ------------------------------------------------------------------ */
/* 分源限速闸（用户口径 2026-12-05 第二轮）：「三端可以同时查询，限速只       */
/* 要每端单独限制就可以了」。                                              */
/*                                                                      */
/* 4.0.0 第一版是**一条全局时间线**（所有外网请求 600ms 一步），慢而且在       */
/* 三端同时补图时互相堵：酷狗搜索排队时，QQ 那张明明另一条通道也要等 600ms。  */
/* 现在改成每条通道一条时间线：netease / kugou / qq / other 各算各的省槽，   */
/* 三端并行，谁家慢只拖自己。读磁盘、读内存**不**经过这里。                   */
/* ------------------------------------------------------------------ */
const GATE_GAP = 600;
/** 通道 → 下一个可用时刻（毫秒）。 */
const gateAt = new Map();
/** 图片地址属于哪条通道（按域名认；认不出的走 other，不跟三家抢槽）。 */
function laneOfUrl(u) {
  const s = String(u || '');
  if (/music\.126\.net|163\.com|126\.net/i.test(s)) return 'netease';
  if (/kugou\.com|kgimg|kglink|kugou/i.test(s)) return 'kugou';
  if (/qq\.com|y\.qq/i.test(s)) return 'qq';
  return 'other';
}
async function netGate(lane = 'other', priority = false) {
  const key = String(lane || 'other');
  const now = Date.now();
  const prev = gateAt.get(key) || 0;
  /* 高峰期（陪听记忆在批量补图）时，「此刻」页那一张要插队：
     立刻发，同时把**这条通道**后面排队的整体顺延一个间隔，别的通道不受影响。 */
  if (priority) {
    gateAt.set(key, Math.max(prev, now) + GATE_GAP);
    return;
  }
  const at = Math.max(now, prev);   // 同一条通道的并发调用者各自预约下一个空槽
  gateAt.set(key, at + GATE_GAP);
  const wait = at - now;
  if (wait > 0) await sleep(wait);
}

/** 封面目录：跟下载目录同级的一个「封面」子目录 */
export function coversDirOf(cfg = {}) {
  return join(dlDirOf(cfg), '封面');
}

function extOf(buf, type) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return { ext: '.png', mime: 'image/png' };
  if (buf[0] === 0xff && buf[1] === 0xd8) return { ext: '.jpg', mime: 'image/jpeg' };
  if (buf[0] === 0x52 && buf[1] === 0x49) return { ext: '.webp', mime: 'image/webp' };
  if (String(type || '').includes('png')) return { ext: '.png', mime: 'image/png' };
  return { ext: '.jpg', mime: 'image/jpeg' };
}

const keyOf = (url) => createHash('sha1').update(String(url)).digest('hex').slice(0, 16);

/* 4.0.21（用户报障「列表里明明有图却显示首字」）：同一张封面在**不同档位**下是不同地址
   —— 酷狗 `stdmusic/120|240|400`、QQ `T002R150x150|300x300`、网易云 `?param=500y500`。
   队列给前端的是缩略地址（`thumbUrl`），可磁盘里存下来的往往是**原图地址**那一版，
   两边 sha1 不同 → 读盘永远读不到。这里把「同图的其它档位」都列出来，读盘按它们挨个试，
   前端拿到的仍是它要的那个 key（内容照给），不再靠地址完全相等。 */
function sizeVariants(u) {
  const s = String(u || '');
  const out = [s];
  if (/\/stdmusic\/(\d+)\//.test(s)) {
    for (const n of ['120', '240', '400', '640']) out.push(s.replace(/\/stdmusic\/\d+\//, `/stdmusic/${n}/`));
  }
  if (/T002R\d+x\d+M000/.test(s)) {
    for (const n of ['150x150', '300x300', '500x500', '90x90']) out.push(s.replace(/T002R\d+x\d+M000/, `T002R${n}M000`));
  }
  if (/music\.126\.net/.test(s)) {
    if (/[?&]param=/.test(s)) out.push(s.replace(/[?&]param=[^&]*/g, ''));
    else out.push(`${s}?param=500y500`);
  }
  return [...new Set(out.filter(Boolean))];
}
/** 同一张图的候选磁盘 key（按顺序：先自己，再其它档位） */
function diskKeys(u) {
  return sizeVariants(u).map((x) => keyOf(x));
}

function remember(url, dataUrl) {
  if (MEM.has(url)) { memBytes -= MEM.get(url).length; MEM.delete(url); }
  MEM.set(url, dataUrl);
  memBytes += dataUrl.length;
  while (memBytes > MEM_MAX_BYTES && MEM.size > 1) {
    const [k, v] = MEM.entries().next().value;
    MEM.delete(k);
    memBytes -= v.length;
  }
}

/**
 * 一张封面 → data URL（命中磁盘就直接读，没有就下下来存一份再读）。
 * 任何失败都返回空串，调用方退回首字色块。
 */
export async function coverDataUrl(cfg = {}, url = '', { priority = false } = {}) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return '';
  if (bad(u)) return '';
  if (MEM.has(u)) {
    const hit = MEM.get(u);
    MEM.delete(u);
    MEM.set(u, hit);   // 挪到队尾 = 最近用过
    return hit;
  }
  const dir = coversDirOf(cfg);
  for (const base of diskKeys(u)) {
    for (const ext of ['.jpg', '.png', '.webp']) {
      try {
        const buf = await readFile(join(dir, base + ext));
        const d = `data:${ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'};base64,${buf.toString('base64')}`;
        remember(u, d);
        return d;
      } catch { /* 换下一个后缀 / 下一档 */ }
    }
  }
  try {
    await netGate(laneOfUrl(u), priority === true);   // 按这家自己的时间线排队；此刻页可插队
    const r = await fetch(sizedUrl(u), { headers: { 'User-Agent': UA, Referer: refererOf(u) }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) { BAD.set(u, Date.now()); return ''; }
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) { BAD.set(u, Date.now()); return ''; }
    const { ext, mime } = extOf(buf, r.headers.get('content-type'));
    await mkdir(dir, { recursive: true });
    /* 落盘文件名仍按**请求到的这个地址**算（keyOf(u)），跟以前一致；读盘那边会用
       `diskKeys()` 把同图各档位都试一遍，所以这里不要再换口径，免得老文件都读不到。 */
    await writeFile(join(dir, keyOf(u) + ext), buf);
    const d = `data:${mime};base64,${buf.toString('base64')}`;
    remember(u, d);
    return d;
  } catch {
    BAD.set(u, Date.now());
    return '';
  }
}

function refererOf(u) {
  if (u.includes('music.126.net')) return 'https://music.163.com/';
  if (u.includes('y.qq.com') || u.includes('qq.com')) return 'https://y.qq.com/';
  if (u.includes('kugou.com')) return 'https://www.kugou.com/';
  return '';
}

/**
 * 网易云给的是**原图**（不带参数就下 700KB~4MB）。用户口径是磁盘无所谓（1 万首 5G 以内），
 * 但**内存**和传输要省，所以统一取 500×500：列表和播放条都用不到更大，一张约 90~130KB。
 */
function sizedUrl(u) {
  if (/music\.126\.net/.test(u) && !/[?&]param=/.test(u)) return `${u}?param=500y500`;
  return u;
}

/** 本地磁盘上是不是**已经有**这张图（同步、只 stat 文件，不联网、不读内容）。
 *  前端靠它把「本地就有」的格子跟「得去网上取」的分开排队 —— 本地的一秒内就能全画上。 */
export function coverOnDisk(cfg = {}, url = '') {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  const now = Date.now();
  const memo = DISK_MEMO.get(u);
  /* 有就是有（文件只增不减）；没有的隔 30 秒再看一眼 —— 刚下完的那张下次就能命中 */
  if (memo && (memo === true || now - memo < 30000)) return memo === true;
  const dir = coversDirOf(cfg);
  let found = false;
  for (const base of diskKeys(u)) {
    for (const ext of ['.jpg', '.png', '.webp']) {
      try { if (existsSync(join(dir, base + ext))) { found = true; break; } } catch { /* 下一个后缀 */ }
    }
    if (found) break;
  }
  DISK_MEMO.set(u, found ? true : now);
  if (DISK_MEMO.size > 20000) DISK_MEMO.clear();
  return found;
}

/**
 * 「本地已有的图」专用批量读：只读磁盘里**已经在**的文件，不联网、不排队、不写 BAD。
 * 这是用户口径「本地有的应该立即显示」的通道 —— 一屏 30 行一次并行读回来，几十毫秒。
 */
export async function localCovers(cfg = {}, urls = [], { limit = 48, conc = 10 } = {}) {
  const uni = [...new Set(urls.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, limit);
  const out = {};
  let i = 0;
  const worker = async () => {
    while (i < uni.length) {
      const u = uni[i++];
      if (MEM.has(u)) {
        const hit = MEM.get(u);
        MEM.delete(u);
        MEM.set(u, hit);
        out[u] = hit;
        continue;
      }
      const dir = coversDirOf(cfg);
      for (const base of diskKeys(u)) {
        for (const ext of ['.jpg', '.png', '.webp']) {
          try {
            const buf = await readFile(join(dir, base + ext));
            const d = `data:${ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'};base64,${buf.toString('base64')}`;
            remember(u, d);
            out[u] = d;
            break;
          } catch { /* 换下一个后缀 */ }
        }
        if (out[u]) break;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, uni.length || 1) }, worker));
  return out;
}

/** 批量取图。**按通道分组并行**：网易云/酷狗/QQ 各走各的 600ms 时间线，
 *  三家的图同时下，谁家慢不拖别家（用户口径 2026-12-05）。 */
export async function coverBatch(cfg = {}, urls = [], { limit = 2, gap = 0, priority = false } = {}) {
  const uni = [...new Set(urls.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 120);
  const out = {};
  const groups = new Map();
  for (const u of uni) {
    const lane = laneOfUrl(u);
    if (!groups.has(lane)) groups.set(lane, []);
    groups.get(lane).push(u);
  }
  await Promise.all([...groups.values()].map(async (list) => {
    let i = 0;
    const worker = async () => {
      while (i < list.length) {
        const u = list[i++];
        const d = await coverDataUrl(cfg, u, { priority });
        if (d) out[u] = d;
        await sleep(gap);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  }));
  return out;
}

/* ------------------------------------------------------------------ */
/* 曲目 → 封面地址小索引（data/covers.json）                            */
/* 「点过一次的歌」以后播放条、队列、历史列表都要能出图，所以播放时把  */
/* 歌名|歌手 → 封面地址记一条；这里只存 URL 字符串，几万首也才几百 KB。  */
/* ------------------------------------------------------------------ */

const IDX_FILE = () => join(DATA_DIR, 'covers.json');
let idx = null;
let idxTimer = 0;

function loadIdx() {
  if (idx) return idx;
  try { idx = JSON.parse(readFileSync(IDX_FILE(), 'utf8')) || {}; } catch { idx = {}; }
  return idx;
}

const idxKey = (title, artist) => `${String(title || '').trim()}|${String(artist || '').trim()}`;

function saveIdxSoon() {
  if (idxTimer) return;
  idxTimer = setTimeout(() => {
    idxTimer = 0;
    try {
      const dir = DATA_DIR;
      mkdir(dir, { recursive: true }).then(() => writeFile(IDX_FILE(), JSON.stringify(idx), 'utf8')).catch(() => {});
    } catch { /* 写不进去不影响播放 */ }
  }, 800);
  if (idxTimer && idxTimer.unref) idxTimer.unref();
}

/** 播放/点歌时记一条：以后按 歌名+歌手 就能找回封面 */
export function rememberCover(title, artist, url) {
  const u = String(url || '').trim();
  if (!title || !/^https?:\/\//i.test(u)) return false;
  const m = loadIdx();
  const k = idxKey(title, artist);
  if (m[k] === u) return false;
  m[k] = u;
  saveIdxSoon();
  return true;
}

/** 只查本地索引（同步，ctlState 里用），没有返回空串。
 *  歌手对不上时按「同名歌」兜底 —— 曲库里记的是搜索结果的歌手，播放器元数据里的可能多一个字，
 *  严格按 歌名|歌手 查会白白丢图。 */
export function cachedCover(title, artist) {
  if (!title) return '';
  const m = loadIdx();
  const hit = String(m[idxKey(title, artist)] || '');
  if (hit) return hit;
  const want = String(title).trim();
  for (const [k, v] of Object.entries(m)) {
    if (!v) continue;
    const bar = k.indexOf('|');
    if (bar > 0 && k.slice(0, bar).trim() === want) return String(v);
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* 歌名/歌手 → 封面：库里老歌没有记录时，现搜一次                         */
/* 用户口径（4.0.0 收尾）：列表里每一行都要有图，不能只有新点过的歌才有。 */
/* 做法：先查本地索引；没有就用网易云搜「歌名 歌手」，名称对得上才认，    */
/* 认下来就记进索引并把图落到「封面」目录 —— 第二次打开直接命中磁盘。     */
/* ------------------------------------------------------------------ */

const normName = (s) => String(s || '')
  .replace(/[\s\-—_·•.,，。!！?？'"“”‘’()（）\[\]【】《》<>/\\|]/g, '')
  .toLowerCase();

/** 搜索结果的「歌名」跟我们要的对不对得上（宽口径：互相包含都算） */
function nameMatches(wantTitle, wantArtist, got) {
  const a = normName(wantTitle);
  const b = normName(got && got.name);
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.includes(a) || a.includes(b)) {
    const wa = normName(wantArtist);
    const wb = normName(got && got.artist);
    if (!wa || !wb) return true;
    return wb.includes(wa) || wa.includes(wb);
  }
  return false;
}

/**
 * 批量按 歌名+歌手 找封面 → { '歌名|歌手': dataUrl }。
 * 4.0.0（用户口径 2026-12-05）：「哪家的歌就去哪家取图」——
 *   有 source 的条目只搜那一家，**不跨家兜底**；搜不到就首字色块。
 *   没 source 的老条目照旧走网易云（历史口径）。
 *   本地索引/磁盘命中的直接返回，不管当初是哪家的图（临时替代也行）。
 */
/* 并发 1、单取，走同一条 600ms 慢速时间线 —— 搜索接口是限流的那一头。 */
const qqCoverUrlOf = (s) => {
  const mid = String((s && (s.albumMid || (s.album && (s.album.mid || s.album.albumMid)))) || '');
  return mid ? `https://y.qq.com/music/photo_new/T002R300x300M000${mid}.jpg` : '';
};

const COVER_SEARCH = {
  netease: async (cfg, kw) => {
    const m = await import('./neteasepanel.js');
    if (!m || typeof m.neteaseSearch !== 'function') return [];
    const r = await m.neteaseSearch(kw, { pagesize: 5 });
    return ((r && r.list) || []).map((x) => ({ name: x.name, artist: x.artist, cover: String(x.cover || '') }));
  },
  kugou: async (cfg, kw) => {
    const m = await import('./kugoupanel.js');
    if (!m || typeof m.kugouSearch !== 'function') return [];
    const r = await m.kugouSearch(kw, { pagesize: 5 });
    return ((r && r.list) || []).map((x) => ({ name: x.name, artist: x.singer, cover: String(x.cover || '') }));
  },
  qq: async (cfg, kw) => {
    const m = await import('./qqpanel.js');
    if (!m || typeof m.qqSearch !== 'function') return [];
    const r = await m.qqSearch(kw, {
      pagesize: 5,
      uin: String((cfg && cfg.qqUin) || ''),
      keyst: String((cfg && cfg.qqKeyst) || ''),
    });
    return ((r && r.list) || []).map((x) => ({ name: x.name || x.title, artist: x.singer, cover: qqCoverUrlOf(x) }));
  },
  /* 4.0.30：汽水 —— 客户端档只有歌名/歌手，图得回汽水自己搜一版（搜索列表自带封面）。 */
  qishui: async (cfg, kw) => {
    const m = await import('./qishui.js');
    if (!m || typeof m.qishuiSearch !== 'function') return [];
    const r = await m.qishuiSearch(kw, { pagesize: 5 });
    return ((r && r.list) || []).map((x) => ({ name: x.name, artist: x.artist, cover: String(x.cover || '') }));
  },
};

export async function coverLookupTracks(cfg = {}, items = [], { limit = 30, conc = 1, gap = 0, priority = false } = {}) {
  const jobs = [];
  const seen = new Set();
  for (const it of items) {
    const title = String((it && it.title) || '').trim();
    if (!title) continue;
    const rawArtist = String((it && it.artist) || '').trim();
    const firstArtist = rawArtist.split(/[\/、,;]/)[0].trim();
    const k = idxKey(title, rawArtist);          // 前端就按「原始歌手串」对齐
    if (seen.has(k)) continue;
    seen.add(k);
    const hit = cachedCover(title, rawArtist) || cachedCover(title, firstArtist);
    const rawSrc = String((it && (it.source || it.client)) || '').toLowerCase();
    jobs.push({
      k, title, rawArtist, firstArtist, url: hit || '',
      source: COVER_SEARCH[rawSrc] ? rawSrc : '',
    });
  }
  const todo = jobs.filter((x) => !x.url).slice(0, limit);
  if (todo.length) {
    /* 4.0.0（用户口径 2026-12-05）：「三端可以同时查询，每端单独限速就行」——
       按音源分三组，各组一条自己的 600ms 时间线、并行跑；
       酷狗连着 3 首空响要退 4 秒，也只退它自己，网易云/QQ 照常往下走。 */
    const byLane = new Map();
    for (const job of todo) {
      const lane = COVER_SEARCH[job.source] ? job.source : 'netease';
      if (!byLane.has(lane)) byLane.set(lane, []);
      byLane.get(lane).push(job);
    }
    await Promise.all([...byLane.entries()].map(async ([lane, queue]) => {
      let i = 0;
      let miss = 0;
      const worker = async () => {
        while (i < queue.length) {
          const job = queue[i++];
          try {
            await netGate(lane, priority === true);   // 只排这条通道
            const list = await COVER_SEARCH[lane](cfg, `${job.title} ${job.firstArtist}`.trim());
            const pick = list.find((x) => nameMatches(job.title, job.firstArtist, x) && x.cover);
            if (pick && pick.cover) {
              job.url = String(pick.cover);
              rememberCover(job.title, job.rawArtist, job.url);
              if (job.firstArtist && job.firstArtist !== job.rawArtist) rememberCover(job.title, job.firstArtist, job.url);
              miss = 0;
            } else {
              /* 连着 3 首拿不到 → 当是被限流了，这条通道停 4 秒再继续，别越撞越狠 */
              miss += 1;
              if (miss >= 3) { await sleep(4000); miss = 0; }
            }
          } catch { /* 这首搜不到就首字 */ }
          await sleep(gap);
        }
      };
      await Promise.all(Array.from({ length: Math.min(conc, queue.length) }, worker));
    }));
  }
  const urls = [...new Set(jobs.filter((x) => x.url).map((x) => x.url))];
  const got = urls.length ? await coverBatch(cfg, urls, { priority }) : {};
  const out = {};
  for (const job of jobs) if (job.url && got[job.url]) out[job.k] = got[job.url];
  return out;
}

