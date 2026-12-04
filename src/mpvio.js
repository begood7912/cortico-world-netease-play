/**
 * 自己的 mpv 播放器（0.1.37）—— 无窗口 + 命名管道遥控。
 *
 * 为什么自己做一层、不复用 `酷狗本地点歌.ps1`：那个原型每次都起一个新进程、放完就退，
 * 面板要的是「一个常驻播放器 + 能暂停/切歌/调音量/看进度」，必须走 IPC。
 *
 * 实测要点（《酷狗控制协议备忘》第二十三章）：
 *   · 必须 `--ytdl=no`：否则 mpv 对 http(s) 会先起 yt-dlp 探测，白等 5.9 秒还刷 ERROR；
 *   · 必须 `--force-window=no --audio-display=no --no-video`：否则会弹一个空窗口；
 *   · IPC 是 `\\.\pipe\<name>`，一行一个 JSON，`{command:[...], request_id}`；
 *   · 同名管道同时只能有一个实例 —— 所以 pid 不存也行，先探管道通不通。
 */
import { spawn, execFile } from 'node:child_process';
import net from 'node:net';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { mpvExe, mpvHome } from './kugoupanel.js';
import { logPath, state as statePath } from './store.js';
import { ensureTrack, getTrack, putTrack } from './trackdb.js';
import { songMeta } from './track.js';
import { detachOpts } from './detach.js';

export const MPV_PIPE = '\\\\.\\pipe\\netease-play-mpv';
const str = (v) => String(v == null ? '' : v).trim();
/* 0.2.47：酷狗队列行可能只有 mixSongId、没有 id；落盘/读盘时统一把它当 id。 */
const entryId = (it) => str(it && it.id) || str(it && it.mixSongId);

/** 0.2.16：MPV 当前曲目的歌手只在本进程队列里，面板/采集器在另一个进程时读不到，
 *  就会拿 SMTC 里同名歌的歌手来凑（实测《斑马，斑马》被凑成上一首的「石岩」）。
 *  这里把当前曲目落一份盘，任何进程都能按 MPV 自己这条记录读。 */
const NOW_FILE = statePath('mpv-now.json');
/** 0.2.18：整条 MPV 队列也落盘 —— 面板在另一个进程时，按 MPV 内部 playlist 对齐后取当前条目。
 *  0.2.30：`playlist-pos` 只是 MPV 内部下标；随机后不再等于原队列下标，必须按 playlist 条目对。 */
const LIST_FILE = statePath('mpv-list.json');
/* 0.2.53（用户口径）：播放模式（关闭 / 循环 / 随机 / 单曲）以前没落盘，MPV 一重启就回默认「关闭」。
   现在记一份，**默认值就是「随机」** —— 面板上「播放列表」后面那个按钮，冷启动后是「随机」。 */
const MODE_FILE = statePath('mpv-mode.json');

/* 0.2.54（用户口径）：音量也落盘。以前 `state.volume` 写死 20，只在 spawn 时用一次：
   手动调到 45 只改了当前进程，MPV 一重启（或被杀后重建）又回到 20，听着就是「有点小」。
   现在默认 100，调过就记住。 */
const VOL_FILE = statePath('mpv-vol.json');
const DEFAULT_VOLUME = 100;
const normVolume = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : DEFAULT_VOLUME;
};
function readVolume() {
  try {
    const j = JSON.parse(readFileSync(VOL_FILE, 'utf8')) || {};
    return normVolume(j.volume);
  } catch {
    return DEFAULT_VOLUME;
  }
}
function writeVolume(v) {
  try {
    writeFileSync(VOL_FILE, JSON.stringify({ volume: normVolume(v), at: Date.now() }), 'utf8');
  } catch { /* 写不下就只在本次进程里生效 */ }
}

/* 0.2.55（用户口径）：「复用对齐 + 空闲 10 分钟杀」。
   MPV 是常驻进程、管道又不是独占的（实测两只 mpv 能同时活着），所以：
   · 放歌前先看它活没活：活着就复用，但把音量/模式/队列拉回当前世界；
   · 管道不通就先清掉我们那只卡死的（别让第二只闷头跑）；
   · 空闲 10 分钟（且真的没加载任何文件）就让它自己退，下次点歌再起。 */
const IDLE_KILL_MS = 10 * 60 * 1000;
const IDLE_TICK_MS = 30 * 1000;
let lastActiveAt = Date.now();
let idleTimer = null;
/** 任何「有意图的操作」都算活动：起播、入队、暂停、切歌、调音量、切模式。 */
function touch() { lastActiveAt = Date.now(); }
export function idleKillMs() { return IDLE_KILL_MS; }

/** 队列：{ title, artist, url, hash, albumId, source }，index 指向正在放的那首。 */
const state = {
  queue: [],
  index: -1,
  volume: DEFAULT_VOLUME,
  startedAt: 0,
  lastErr: '',
};
/* 0.2.54：模块加载就读一次盘上的音量（`readVolume` 是函数声明，能提升）。 */
state.volume = readVolume();

/* 0.2.20：MPV 播放列表保留策略（配置由 playerplay 传进来）。 */
const LIST_MODES = ['clear', 'keep', 'limit'];
const normListMode = (v) => (LIST_MODES.includes(String(v)) ? String(v) : 'clear');
const normListLimit = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(1, Math.min(500, n)) : 20;
};

/* 0.2.53：播放模式的读写。默认「随机」—— 用户口径「播放列表后面那个默认选择是随机」。
   落盘是为了「他手动切过就记住」，下次 MPV 起来还是他选的那个。 */
const MODES = ['off', 'loop', 'shuffle', 'single'];
const DEFAULT_MODE = 'shuffle';
const normMode = (v) => (MODES.includes(String(v)) ? String(v) : DEFAULT_MODE);
function readMode() {
  try {
    const j = JSON.parse(readFileSync(MODE_FILE, 'utf8')) || {};
    return normMode(j.mode);
  } catch {
    return DEFAULT_MODE;
  }
}
function writeMode(mode) {
  try {
    writeFileSync(MODE_FILE, JSON.stringify({ mode: normMode(mode), at: Date.now() }), 'utf8');
  } catch { /* 写不下就只靠 MPV 的当前值 */ }
}

async function prop(name, timeout = 2000) {
  const r = await ipc(['get_property', name], timeout);
  return r && r.data != null ? r.data : null;
}

/* 进程刚起（或 MPV 被重启）时，把 mpv-list.json 里的队列重新追加回 MPV。
   只在管道刚建好时调用；已经在跑的 MPV 不动。 */
async function restoreSaved() {
  const saved = readList();
  if (!saved.length) return;
  const count = Number(await prop('playlist-count')) || 0;
  if (count > 0) {
    if (!state.queue.length) state.queue = saved;
    return;
  }
  let loaded = [];
  for (const it of saved) {
    if (!it.url) continue;
    const r = await ipc(['loadfile', it.url, 'append'], 3000);
    if (r && (!r.error || r.error === 'success')) loaded.push(it);
  }
  if (!loaded.length) {
    state.queue = [];
    state.index = -1;
    return;
  }
  state.queue = loaded;
  state.index = 0;
  await ipc(['set_property', 'playlist-pos', 0], 2000);
  await ipc(['set_property', 'pause', true], 2000);
}

/* 固定上限：从前面删，直到 MPV 实际队列不超过 limit。删完把播放位置重新对齐。
   以 MPV 的 playlist-count 为准，不能只看内存队列 —— 否则两边一旦对不上会多删。 */
async function trimTo(limit) {
  const cap = normListLimit(limit);
  let count = Number(await prop('playlist-count')) || 0;
  /* 内存队列比 MPV 还长，说明落盘文件和实际队列已经错位；只保留最后 count 条。 */
  if (count > 0 && state.queue.length > count) state.queue = state.queue.slice(-count);
  if (count === 0) state.queue = [];
  while (count > cap) {
    const r = await ipc(['playlist-remove', 0], 3000);
    if (!r || (r.error && r.error !== 'success')) break;
    count -= 1;
    if (state.queue.length) state.queue.shift();
    if (state.index > 0) state.index -= 1;
    if (state.index < 0) state.index = 0;
  }
  if (count > 0 && state.queue.length > count) state.queue = state.queue.slice(-count);
  if (state.index >= state.queue.length) state.index = state.queue.length - 1;
  if (state.index < 0) state.index = 0;
  if (state.queue.length) await ipc(['set_property', 'playlist-pos', state.index], 3000);
}

function saveNow(it) {
  if (!it || !it.title) return;
  try {
    writeFileSync(NOW_FILE, JSON.stringify({
      title: String(it.title || ''),
      artist: String(it.artist || ''),
      url: String(it.url || ''),
      hash: String(it.hash || ''),
      albumId: String(it.albumId || ''),
      id: entryId(it),
      // 0.2.71：mpv-now 是 current() 的最后一路兜底，QQ 的 mid 也要写进来
      songmid: String(it.songmid || ''),
      mediaMid: String(it.mediaMid || ''),
      /* 0.2.78：QQ 的数字 songid（评论区/留言数只认它）。有它就不用再从 songmid 换算、更不用搜。 */
      songid: String(it.songid || ''),
      source: String(it.source || ''),
      at: Date.now(),
    }), 'utf8');
  } catch { /* 面板读不到就退回空，不影响播放 */ }
}

function readNow() {
  try {
    const j = JSON.parse(readFileSync(NOW_FILE, 'utf8')) || {};
    return j && j.title ? j : null;
  } catch {
    return null;
  }
}

const listEntry = (it) => ({
  title: String(it.title || ''),
  artist: String(it.artist || ''),
  url: String(it.url || ''),
  hash: String(it.hash || ''),
  albumId: String(it.albumId || ''),
  id: entryId(it),
  // 0.2.69：QQ 那条队列要能凭 songmid 重新取链（链接 22 小时后失效，队列里的旧 URL 会 403）
  songmid: String(it.songmid || ''),
  mediaMid: String(it.mediaMid || ''),
  // 0.2.78：数字 songid —— 卡② 留言数、卡④ 评论拿它直查，省掉 mid→id 换算与搜索
  songid: String(it.songid || ''),
  source: String(it.source || ''),
});

function saveList() {
  try {
    writeFileSync(LIST_FILE, JSON.stringify({
      queue: state.queue.map(listEntry),
      index: state.index,
      at: Date.now(),
    }), 'utf8');
  } catch { /* 读不到就退回内存，不影响播放 */ }
}

function readList() {
  try {
    const j = JSON.parse(readFileSync(LIST_FILE, 'utf8')) || {};
    return Array.isArray(j.queue) ? j.queue.filter((x) => x && (x.title || x.url)) : [];
  } catch {
    return [];
  }
}

function readListIndex() {
  try {
    const j = JSON.parse(readFileSync(LIST_FILE, 'utf8')) || {};
    return Number.isInteger(j.index) ? j.index : -1;
  } catch {
    return -1;
  }
}

/* 0.2.30：shuffle 打开后 MPV 会把内部 playlist 重排，`playlist-pos` 是「重排后」的下标，
   不再等于 mpv-list.json 里原来的队列下标。以前直接拿它取队列，就会出现
   「第 16 行显示《有何不可》，实际放《窝囊的前半生》」。
   这里每次读 MPV 状态时，把内部 playlist 按 URL/hash/ID 对回自己的队列条目，
   再用内部顺序重建 state.queue；面板、点播、上下首、删除都只认这一份对齐后的队列。 */
/** MPV 播网易云 outer/url 直链时，media-title 是 `obj%2F...mp3` 这种内部文件名。
 *  只挡明显不像歌名的值：obj%2f / obj/ 开头、http(s) URL、%2f + .mp3、或超过 96 字符。
 *  正常英文长歌名不会被这条拦；96 字符上限只用于 MPV 自己报的 media-title，不用于队列/用户歌名。 */
const MAX_MPV_TITLE_LEN = 96;
export function cleanMpvTitle(v) {
  const t = String(v == null ? '' : v).trim();
  if (!t) return '';
  const lower = t.toLowerCase();
  if (lower.startsWith('obj%2f') || lower.startsWith('obj/')) return '';
  if (/^https?:\/\//i.test(t)) return '';
  /* 0.2.69：QQ 音乐试听段没有 ID3，mpv 报的 media-title 是**相对文件名带签名串**——
     形如 `RS02003Qui1q2u1Zho.mp3?guid=...&vkey=...`，不像 0.2.45 那种 obj%2F 开头，
     以前漏过去了，面板就显示成长长一串「乱码」。带 vkey/guid 查询串的一律当文件名挡掉，
     让 status() 用队列里的真歌名兜底。 */
  if (/[?&](?:vkey|guid)=/i.test(t)) return '';
  if (/\.(?:mp3|m4a|flac|ogg|ape|aac)(?:\?|$)/i.test(t) && t.length > 28) return '';
  if (/%2f/i.test(t) && /\.mp3(?:$|\?)/i.test(t)) return '';
  if (t.length > MAX_MPV_TITLE_LEN) return '';
  return t;
}

const urlKey = (u) => String(u == null ? '' : u).trim();
const hashFromUrl = (u) => {
  const m = String(u || '').match(/\/v3\/([0-9a-f]{32})\//i);
  return m ? m[1].toUpperCase() : '';
};
const idFromUrl = (u) => {
  const s = String(u || '');
  const n = s.match(/[?&]id=(\d{4,})/);
  if (n) return n[1];
  const k = s.match(/_mx(\d+)_/);
  return k ? k[1] : '';
};
const sourceFromUrl = (u) => {
  const s = String(u || '');
  if (/music\.163\.com/i.test(s)) return 'netease';
  if (/webfs\.kugou\.com|kugou\.com/i.test(s)) return 'kugou';
  // 0.2.69：QQ 音乐的直链都在 *.qq.com（aqqmusic.tc.qq.com / ws*.stream.qqmusic.qq.com）
  if (/qqmusic\.qq\.com|tc\.qq\.com/i.test(s)) return 'qq';
  return '';
};
let queueSig = '';

function syncQueueWithPlaylist(playlist, pos) {
  if (!Array.isArray(playlist) || !playlist.length) return;
  /* 0.2.45：面板是长驻进程，state.queue 可能停在「别人刚追加新歌之前」。
     只信内存会把新歌匹配成空标题，最后回退显示 MPV 的 obj%2F...mp3。
     这里把内存队列和落盘队列一起参与匹配；落盘队列里通常已经有新歌。 */
  const saved = state.queue.length ? state.queue.concat(readList()) : readList();
  const now = readNow();
  const byUrl = new Map();
  const byHash = new Map();
  const byId = new Map();
  const push = (map, key, it) => {
    const k = String(key || '').trim();
    if (!k) return;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(it);
  };
  for (const it of saved) {
    if (!it) continue;
    push(byUrl, urlKey(it.url), it);
    push(byHash, String(it.hash || '').toUpperCase() || hashFromUrl(it.url), it);
    push(byId, String(it.id || '') || idFromUrl(it.url), it);
  }
  const used = new Set();
  const take = (map, key) => {
    const arr = map.get(String(key || '').trim());
    if (!arr) return null;
    /* 0.2.45：同一条 URL 可能既有「标题被写空」的旧缓存，也有标题正常的记录。
       优先取有标题的，避免当前格一直显示空/编码串。 */
    let blank = null;
    for (let i = 0; i < arr.length; i += 1) {
      const it = arr[i];
      if (used.has(it)) continue;
      if (String(it.title || '').trim()) {
        used.add(it);
        return it;
      }
      if (!blank) blank = it;
    }
    if (blank) {
      used.add(blank);
      return blank;
    }
    return null;
  };
  const nowForUrl = (url) => (
    now && urlKey(now.url) === url && cleanMpvTitle(now.title)
      ? { ...listEntry(now), title: cleanMpvTitle(now.title) }
      : null
  );

  const next = [];
  for (const e of playlist) {
    const url = urlKey(e && (e.filename || e.url));
    const hit = take(byUrl, url) || take(byHash, hashFromUrl(url)) || take(byId, idFromUrl(url));
    if (hit) {
      let item = { ...hit, url: url || hit.url };
      /* 0.2.46：队列行可能只有 URL、没有 ID/source；当前 MPV 条目的 filename
         才是原始 outer/url，ID 要从这里补，不能从 obj%2F 标题里猜。 */
      if (!item.id) item.id = idFromUrl(url);
      if (!item.source) item.source = sourceFromUrl(url);
      if (!item.title) item = { ...item, ...(nowForUrl(url) || {}) };
      next.push(listEntry(item));
      continue;
    }
    const hash = hashFromUrl(url);
    const id = idFromUrl(url);
    const source = sourceFromUrl(url);
    const title = cleanMpvTitle(e && e.title);
    const item = { title, artist: '', url, hash, id, source };
    const fresh = nowForUrl(url);
    next.push(listEntry(fresh ? { ...item, ...fresh } : item));
  }

  let at = Number.isInteger(pos) && pos >= 0 && pos < next.length ? pos : -1;
  if (at < 0) {
    const cur = playlist.findIndex((e) => e && (e.current === true || e.playing === true));
    if (cur >= 0) at = cur;
  }
  if (at < 0) at = Math.max(0, Math.min(Number(state.index) || 0, next.length - 1));
  state.queue = next;
  state.index = at;
  const sig = next.map((it) => `${urlKey(it.url)}|${it.title}|${it.artist}|${it.hash}|${it.id}`).join('\n') + `#${at}`;
  if (sig !== queueSig) {
    queueSig = sig;
    saveList();
  }
}

/* 0.2.46：网易云 outer/url 在 MPV 里报的标题是 `obj%2F...mp3`，里面没有 songId。
   ID 只在同一条 playlist entry 的 `filename`（原始 outer/url?id=...）里。
   拿到 ID 后先查本地曲库；本地没有/字段不全才查官方详情，查到写回曲库。
   这里只解析，不碰队列；ensureCurrentIdentity() 负责把结果回填当前行/落盘。 */
export async function resolveNeteaseMeta(cfg = null, { id = '', title = '', artist = '', timeoutMs = 3000 } = {}) {
  const sid = str(id);
  if (!/^\d{4,}$/.test(sid)) return null;
  let meta = getTrack('netease', { id: sid });
  if (!meta || !str(meta.title)) {
    meta = await ensureTrack(cfg, {
      source: 'netease', id: sid, title: str(title), artist: str(artist), timeoutMs,
    });
  }
  /* ensureTrack 看到曲库里已有歌名就直接返回，不会刷新缺歌手/缺时长的旧记录；
     这里只对不完整的记录补一次详情。 */
  if (meta && (!str(meta.artist) || !Number(meta.durationMs))) {
    const m = await songMeta(sid);
    if (m && str(m.title)) {
      meta = putTrack({
        source: 'netease', id: sid, title: str(m.title),
        artist: str(m.artist), durationMs: Number(m.durationMs) || 0,
      }) || meta;
    }
  }
  if (!meta || !str(meta.title)) return null;
  return {
    source: 'netease',
    id: str(meta.id) || sid,
    title: str(meta.title),
    artist: str(meta.artist),
    durationMs: Number(meta.durationMs) || 0,
  };
}

/** 当前 MPV 行如果是网易云：按 ID 取本地/网络元数据，回填 title/artist，
 *  并写回 mpv-list.json、mpv-now.json。返回回填后的当前行；不是网易云就原样返回。 */
export async function ensureCurrentIdentity(cfg = null, timeoutMs = 3000) {
  const saved = readList();
  const mem = state.queue.length ? state.queue : saved;
  let at = Number.isInteger(state.index) && state.index >= 0 ? state.index : -1;
  if (at < 0 && !state.queue.length) at = readListIndex();
  if (at < 0 && mem.length) at = 0;
  const it = at >= 0 ? mem[at] : null;
  if (!it) return null;
  const source = str(it.source) || sourceFromUrl(it.url);
  if (source !== 'netease') return it;
  const id = str(it.id) || idFromUrl(it.url);
  if (!/^\d{4,}$/.test(id)) return it;
  const meta = await resolveNeteaseMeta(cfg, {
    id, title: it.title, artist: it.artist, timeoutMs,
  });
  if (!meta) return it;
  const next = listEntry({
    ...it,
    title: meta.title,
    artist: meta.artist || it.artist,
    id: meta.id || id,
    source: 'netease',
  });
  if (!state.queue.length) state.queue = mem;
  state.queue[at] = next;
  if (state.index < 0 || state.index >= state.queue.length) state.index = at;
  const changed = str(it.title) !== next.title
    || str(it.artist) !== next.artist
    || str(it.id) !== next.id
    || str(it.source) !== next.source;
  if (changed) saveList();
  const now = readNow();
  const nowChanged = !now
    || urlKey(now.url) !== urlKey(next.url)
    || str(now.title) !== next.title
    || str(now.artist) !== next.artist
    || str(now.id) !== next.id;
  if (nowChanged) saveNow(next);
  return next;
}

/** 面板用：整条队列 + 当前下标（另一个进程没有内存队列时读落盘文件）。 */
export function queueSnapshot(pos = -1) {
  const q = state.queue.length ? state.queue : readList();
  const at = Number.isInteger(pos) && pos >= 0 ? pos : state.index;
  return {
    queue: q.map((x) => ({ title: String(x.title || ''), artist: String(x.artist || ''), source: String(x.source || '') })),
    index: at,
  };
}


export function mpvDiag() {
  return { exe: mpvExe(), exists: existsSync(mpvExe()), pipe: MPV_PIPE, lastErr: state.lastErr };
}

export function mpvExists() {
  return existsSync(mpvExe());
}

export function mpvQueue() {
  return { queue: state.queue.map((s) => ({ title: s.title, artist: s.artist })), index: state.index };
}

/* ------------------------------------------------------------------ */
/* IPC                                                                  */
/* ------------------------------------------------------------------ */

function connect(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const sock = net.connect({ path: MPV_PIPE });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      if (!ok) { try { sock.destroy(); } catch { /* 已断 */ } }
      resolve(ok ? sock : null);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function rpcOnce(sock, commands, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const onData = (d) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s) continue;
        let msg;
        try { msg = JSON.parse(s); } catch { continue; }
        if (msg && msg.request_id === 1) { clearTimeout(timer); sock.off('data', onData); finish(msg); return; }
      }
    };
    sock.on('data', onData);
    sock.write(`${JSON.stringify({ command: commands, request_id: 1 })}\n`);
  });
}

/** 连上管道发一批命令，返回最后一响；管道不通返回 null。 */
export async function ipc(commands, timeoutMs = 3000) {
  const sock = await connect(1500);
  if (!sock) return null;
  try {
    const r = await rpcOnce(sock, commands, timeoutMs);
    return r;
  } finally {
    try { sock.end(); sock.destroy(); } catch { /* 已断 */ }
  }
}

/** 读一组属性（数组），返回 {pause, mediaTitle, timePos, duration, volume, idle} */
export async function status() {
  const get = async (prop) => {
    const r = await ipc(['get_property', prop], 2000);
    return r && r.data != null ? r.data : null;
  };
  // 串联发包更稳（一次性发多条会拿到一堆响应，解析要按 request_id 分，这里图省事串着来）
  const pause = await get('pause');
  if (pause === null) return null;
  const title = await get('media-title');
  const timePos = await get('time-pos');
  const duration = await get('duration');
  const volume = await get('volume');
  const idle = await get('idle-active');
  const playlistPos = await get('playlist-pos');
  const loop = await get('loop-playlist');
  const loopFile = await get('loop-file');
  const shuffle = await get('shuffle');
  const metadata = await get('metadata');
  const playlist = await get('playlist');
  const on = (v) => v === true || v === 'inf' || v === 'yes' || (typeof v === 'number' && v > 0);
  /* 随机优先判定：0.2.21 起随机模式同时开 loop-playlist=inf，
     若先看 loop 会误判成列表循环。 */
  const mode = shuffle === true ? 'shuffle' : on(loopFile) ? 'single' : on(loop) ? 'loop' : 'off';
  const pos = Number.isInteger(playlistPos) ? playlistPos : -1;
  /* 0.2.30：内部队列只在这一处对齐。空列表不动 state.queue —— 否则 MPV 刚重启、
     还没 restoreSaved 时会把盘上的队列先冲掉。 */
  if (Array.isArray(playlist) && playlist.length) syncQueueWithPlaylist(playlist, pos);
  /* 0.2.45：MPV 对 outer/url 报的是 obj%2F...mp3；先清洗，再用队列里对齐后的当前条目兜底。 */
  const curTitle = String((current(pos) || {}).title || '').trim();
  return {
    ok: true,
    pause: pause === true,
    playing: pause !== true && idle !== true,
    title: cleanMpvTitle(title) || curTitle,
    timePos: Number(timePos) || 0,
    duration: Number(duration) || 0,
    volume: Number(volume) || 0,
    idle: idle === true,
    playlistPos: pos,
    mode,
    metadata: metadata && typeof metadata === 'object' ? metadata : {},
  };
}

/** 0.2.55：连三次都不通才算「没在跑」—— 单次失败可能只是 mpv 刚起来还没挂上管道。 */
async function statusRetry(times = 3, gap = 350) {
  for (let i = 0; i < times; i += 1) {
    const s = await status();
    if (s) return s;
    if (i < times - 1) await new Promise((r) => setTimeout(r, gap));
  }
  return null;
}

/* 0.2.56（用户口径）：不用 PowerShell 清点进程 —— 它就是「哪只 mpv 是我起的」这个问题的答案，
   而我们自己 spawn 的时候本来就有 pid。记下来，杀的时候直接 `process.kill(pid)`（TerminateProcess），
   既不起新进程也没有内存波动。实测：PS+CIM 每次 ~480ms CPU / ~60MB 峰值，process.kill 几微秒。 */
const PID_FILE = statePath('mpv-pid.json');
function readPid() {
  try {
    const j = JSON.parse(readFileSync(PID_FILE, 'utf8')) || {};
    const n = Math.round(Number(j.pid));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}
function writePid(pid) {
  try { writeFileSync(PID_FILE, JSON.stringify({ pid: Math.round(Number(pid)) || 0, at: Date.now() }), 'utf8'); } catch { /* 记不下就退回只靠管道 */ }
}
/** 只有记的还是这只才清，别把后来那只的 pid 抹掉。 */
function clearPid(pid) {
  try {
    if (!pid || readPid() === Math.round(Number(pid))) unlinkSync(PID_FILE);
  } catch { /* 本来就没有 */ }
}
/** pid 还在不在（纯系统调用，0.002ms/次）。 */
function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
/** 确认这个 pid 现在还是 mpv.exe（防 PID 被系统回收后误杀别的程序）。
 *  只有真要强杀时才问一次，走原生 tasklist（15ms），不用 PowerShell。 */
function pidIsMpv(pid) {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 8000, cwd: mpvHome() }, (err, stdout) => {
      if (err) return resolve(false);
      const hit = String(stdout || '').match(/"([^"]+)"/);
      resolve(Boolean(hit) && hit[1].toLowerCase() === 'mpv.exe');
    });
  });
}
/** 结束我们记着的那只 mpv：先确认还是 mpv.exe，再 process.kill。 */
async function killRecordedMpv() {
  const pid = readPid();
  if (!pid) return { ok: true, killed: [] };
  if (!pidAlive(pid)) { clearPid(pid); return { ok: true, killed: [] }; }
  if (!(await pidIsMpv(pid))) { clearPid(pid); return { ok: true, killed: [] }; }
  try {
    process.kill(pid);
    clearPid(pid);
    return { ok: true, killed: [pid] };
  } catch (e) {
    return { ok: false, killed: [], error: String((e && e.message) || e) };
  }
}

/** 0.2.55：复用一只已经在跑的 MPV 时，把它拉回「当前世界」：
 *  音量按状态条记着的值、模式按盘上的值；队列只在空闲且条数对不上时按盘上重建。 */
async function alignExisting(s, { alignQueue = false } = {}) {
  try {
    if (Math.abs((Number(s.volume) || 0) - state.volume) >= 1) {
      await ipc(['set_property', 'volume', state.volume], 2000);
    }
  } catch { /* 设不上就按它自己的，不影响出声 */ }
  try {
    const wantMode = readMode();
    if (String(s.mode || '') !== wantMode) await setMode(wantMode);
  } catch { /* 同上 */ }
  if (!alignQueue || !s.idle) return s;
  const saved = readList();
  if (!saved.length) return s;
  try {
    const count = Number(await prop('playlist-count')) || 0;
    if (count === saved.length) return s;
    await ipc(['playlist-clear'], 3000);
    for (const it of saved) if (it.url) await ipc(['loadfile', it.url, 'append'], 3000);
    const idx = Math.max(0, Math.min(saved.length - 1, state.index >= 0 ? state.index : 0));
    await ipc(['set_property', 'playlist-pos', idx], 3000);
    state.queue = saved.slice();
    state.index = idx;
    saveList();
  } catch { /* 重建失败就让它保持原样，playUrl 那边还有兜底 */ }
  return s;
}

async function ensureRunning(volume, restore = true, alignQueue = false) {
  /* 0.2.55：活着就复用（不新开），但先对齐音量 / 模式 / 队列 —— 只复用不校，
     旧那只 mpv 上的随机、20% 音量、上一轮队列会原样带进新世界。 */  const s = await statusRetry();
  if (s) {
    touch();
    await alignExisting(s, { alignQueue });
    return true;
  }
  if (!mpvExists()) return false;
  /* 管道不通但进程还在：先清掉我们自己记着的那只（卡死的 / 多出来的），再起一只干净的。
     不清的话第二只 mpv 会闷头跑 —— 命名管道不是独占的，实测能同时活两个。 */
  await killRecordedMpv();
  const args = [
    // 关键一条：没有 `--idle=yes` 时，mpv 一启动发现"没文件可放、也不建窗口"就立刻退出
    // （日志停在 osc Destroying client handle，退出码 0，管道根本没建出来）。
    '--idle=yes',
    '--keep-open=no',
    '--no-video',
    '--force-window=no',
    '--audio-display=no',
    '--terminal=no',
    '--no-border',
    // 起播音量给个下限：传 0 会让 mpv 静音启动，看起来像"没声"的 bug（真静音走 mute）
    `--volume=${Math.max(5, Math.min(100, Number(volume) || state.volume))}`,
    '--ytdl=no',
    `--input-ipc-server=${MPV_PIPE}`,
    '--msg-level=all=error',
    `--log-file=${logPath('mpv.log')}`,
  ];
  try {
    /* 3.0.17（用户口径）：MPV 与插件/宿主彻底脱钩 —— 工作目录落在 mpv 自己的目录，
       不继承宿主 Electron 的 `resources\app`（否则进程一直锁着 resources，
       Coopanion 升级改名必失败）；环境也剥掉 ELECTRON_* 那套。 */
    const child = spawn(mpvExe(), args, detachOpts(mpvHome()));
    // 0.2.56：自己记 pid —— 以后要杀就是 process.kill 一下，不用再去问系统「哪只是我们的」。
    if (child && child.pid) writePid(child.pid);
    child.on('error', (e) => { state.lastErr = `spawn: ${String((e && e.message) || e)}`; clearPid(child.pid); });
    child.on('exit', (code) => {
      if (code !== 0) state.lastErr = `exit ${code}`;
      clearPid(child.pid);
    });
    child.unref();
  } catch (e) { state.lastErr = `throw: ${String((e && e.message) || e)}`; return false; }
  // 等管道起来（实测 200~600ms）
  for (let i = 0; i < 24; i += 1) {
    await new Promise((r) => setTimeout(r, 120));
    if (await status()) {
      if (restore) await restoreSaved();
      /* 0.2.53：管道刚通就把播放模式设回去（默认「随机」）。
         以前不设，MPV 每次重启都回落到 mpv 自己的默认值，面板上显示「关闭」。 */
      try { await setMode(readMode()); } catch { /* 设不上就照 MPV 默认，不影响出声 */ }
      touch();
      return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 对外动作                                                             */
/* ------------------------------------------------------------------ */

/** 起播一首。clear = 替换当前；keep / limit = 追加到队尾并跳过去。 */
export async function playUrl(url, meta = {}) {
  if (!url) return { ok: false, error: '没有可播地址' };
  const startVol = Number.isFinite(Number(meta.volume)) ? Number(meta.volume) : state.volume;
  const mode = normListMode(meta.listMode);
  const limit = normListLimit(meta.listLimit);
  const up = await ensureRunning(startVol, mode !== 'clear', true);
  if (!up) {
    return {
      ok: false,
      reason: 'no-mpv',
      error: mpvExists() ? 'mpv 起不来（管道没通）' : `没找到 ${mpvExe()}，先在「播放器」卡里下载 MPV`,
      home: mpvHome(),
    };
  }
  const item = listEntry({
    title: meta.title || '', artist: meta.artist || '', url, hash: meta.hash || '',
    albumId: meta.albumId || '', id: meta.id || '', mixSongId: meta.mixSongId || '',
    /* 0.2.71：QQ 的两个 mid 必须跟着队列走 —— 卡②/③ 找词、卡④ 找评论、流水记 qmid
       都要从 current() 里读到它们，丢了就只能退回按歌名搜（同名另一首就串了）。 */
    songmid: meta.songmid || '', mediaMid: meta.mediaMid || '',
    source: meta.source || '',
  });
  let r;
  if (mode === 'clear') {
    r = await ipc(['loadfile', String(url), 'replace'], 5000);
    if (!r || (r.error && r.error !== 'success')) {
      return { ok: false, error: `mpv 不收这个地址：${String((r && r.error) || '无响应').slice(0, 120)}` };
    }
    state.queue = [item];
    state.index = 0;
  } else {
    if (!state.queue.length) state.queue = readList();
    /* ensureRunning 已经把旧队列恢复回 MPV；如果这里是已运行中的 MPV 但列表为空，
       先把落盘的旧队列补进去，再追加新歌。 */
    const count = Number(await prop('playlist-count')) || 0;
    if (count === 0 && state.queue.length) {
      for (const it of state.queue) {
        if (it.url) await ipc(['loadfile', it.url, 'append'], 3000);
      }
    }
    r = await ipc(['loadfile', String(url), 'append'], 5000);
    if (!r || (r.error && r.error !== 'success')) {
      return { ok: false, error: `mpv 不收这个地址：${String((r && r.error) || '无响应').slice(0, 120)}` };
    }
    state.queue.push(item);
    state.index = state.queue.length - 1;
    await ipc(['set_property', 'playlist-pos', state.index], 3000);
    if (mode === 'limit') await trimTo(limit);
  }
  /* 0.2.18：不再全局设置 force-media-title —— 它会在切歌/自动下一首后变成上一首的残留。
     歌名/歌手由面板优先读 MPV 的 metadata，缺了再用队列兜底。 */
  try { await ipc(['set_property', 'force-media-title', ''], 2000); } catch { /* 清不掉也不影响播放 */ }
  state.startedAt = Date.now();
  if (!state.queue.length) {
    state.queue = [item];
    state.index = 0;
  }
  saveList();
  saveNow(state.queue[state.index] || item);
  if (meta.volume) await ipc(['set_property', 'volume', Number(meta.volume)]);
  // 替换播的时候如果之前是暂停态，要显式开播
  await ipc(['set_property', 'pause', false]);
  return { ok: true, index: state.index };
}

/** 往队列尾巴上加一首（不打断当前）。 */
export async function enqueueUrl(url, meta = {}) {
  if (!url) return { ok: false, error: '没有可播地址' };
  const mode = normListMode(meta.listMode);
  const limit = normListLimit(meta.listLimit);
  const up = await ensureRunning(state.volume, mode !== 'clear');
  if (!up) return { ok: false, reason: 'no-mpv', error: 'mpv 起不来' };
  const r = await ipc(['loadfile', String(url), 'append'], 5000);
  if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不收这个地址' };
  state.queue.push(listEntry({
    title: meta.title || '', artist: meta.artist || '', url, hash: meta.hash || '',
    albumId: meta.albumId || '', id: meta.id || '', mixSongId: meta.mixSongId || '',
    /* 0.2.71：同 playUrl，QQ 队列也要留住 songmid / media_mid。 */
    songmid: meta.songmid || '', mediaMid: meta.mediaMid || '',
    source: meta.source || '',
  }));
  if (state.index < 0) {
    state.index = 0;
    saveNow(state.queue[0]);
  }
  if (mode === 'limit') await trimTo(limit);
  saveList();
  return { ok: true, queued: state.queue.length };
}

export async function toggle() {
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  if (s.idle) return { ok: false, error: 'mpv 没在放歌' };
  touch();
  const target = !s.pause;
  await ipc(['set_property', 'pause', target]);
  return { ok: true, pause: target, title: s.title };
}

export async function setPause(on) {
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  touch();
  await ipc(['set_property', 'pause', on === true]);
  return { ok: true, pause: on === true };
}

/** 0.2.54：盘上记着的音量（MPV 没跑时，状态条就显示这个 —— 它就是下次起播用的值）。 */
export function savedVolume() {
  return readVolume();
}

export async function setVolume(v) {
  const n = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  const s = await status();
  /* 0.2.54（用户口径）：状态条上的音量就是唯一标准 —— 没在放歌的时候拖滑杆，
     只记下来、别为了一个音量把 mpv 拉起来（那只会在下次起播时按这个值设）。 */
  if (!s) {
    state.volume = n;
    writeVolume(n);
    touch();
    return { ok: true, volume: n, saved: true, started: false };
  }
  touch();
  await ipc(['set_property', 'volume', n]);
  state.volume = n;
  /* 0.2.54：调过就记住，MPV 下次重建还是这个音量（默认 100）。 */
  writeVolume(n);
  const after = await status();
  return { ok: true, volume: after ? Math.round(after.volume) : n };
}

export async function seekTo(sec) {
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  const t = Math.max(0, Number(sec) || 0);
  touch();
  await ipc(['seek', t, 'absolute']);
  return { ok: true, timePos: t };
}

/** 从播放列表里删掉指定位置（面板上的叉）。删当前这首时让 MPV 自己接下一首。 */
export async function removeAt(index) {
  if (!state.queue.length) state.queue = readList();
  const s = await status();
  if (s && Number.isInteger(s.playlistPos) && s.playlistPos >= 0) state.index = s.playlistPos;
  const target = Number(index);
  if (!Number.isInteger(target) || target < 0 || target >= state.queue.length) return { ok: false, error: '队列里没有这一首' };
  const wasCurrent = target === state.index;
  const it = state.queue[target];
  const up = await ensureRunning(state.volume);
  if (up) {
    const r = await ipc(['playlist-remove', target], 3000);
    if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不删这一首' };
  }
  state.queue.splice(target, 1);
  if (target < state.index) state.index -= 1;
  if (wasCurrent) {
    const after = up ? await status() : null;
    state.index = after && Number.isInteger(after.playlistPos) && after.playlistPos >= 0
      ? after.playlistPos
      : Math.min(target, state.queue.length - 1);
  }
  if (!state.queue.length) {
    state.index = -1;
    try { unlinkSync(NOW_FILE); } catch { /* 本来就没有 */ }
  } else if (state.index >= state.queue.length) {
    state.index = state.queue.length - 1;
  }
  saveList();
  if (state.index >= 0 && state.queue[state.index]) saveNow(state.queue[state.index]);
  return { ok: true, index: state.index, title: it.title, queue: state.queue.map((x) => ({ title: x.title, artist: x.artist })) };
}

export async function stop() {
  const s = await status();
  if (!s) return { ok: true, note: '本来就没在跑' };
  await ipc(['quit']);
  state.queue = [];
  state.index = -1;
  try { unlinkSync(NOW_FILE); } catch { /* 本来就没有 */ }
  try { unlinkSync(LIST_FILE); } catch { /* 本来就没有 */ }
  return { ok: true };
}

/** 当前正在放的这一首（队列里记的那条，带 url/hash，切歌时要用）。 */
export function current(pos = -1) {
  const mem = state.queue.length ? state.queue : readList();
  const at = Number.isInteger(pos) && pos >= 0 ? pos : state.index;
  if (at >= 0 && mem[at]) {
    const hit = mem[at];
    /* 0.2.45：队列里这一格标题被清空（例如别的进程刚追加新歌）时，
       用 mpv-now 补回来，但必须先核对 URL，绝不能把上一首的歌名贴过来。 */
    if (!String(hit.title || '').trim()) {
      const now = readNow();
      if (now && urlKey(now.url) === urlKey(hit.url) && cleanMpvTitle(now.title)) {
        return { ...hit, ...listEntry({ ...now, title: cleanMpvTitle(now.title) }) };
      }
    }
    return hit;
  }
  /* 0.2.24：调用方明确给了 MPV playlist-pos，但内存/落盘队列里没有这一格时，
     宁可返回空，也不能退回上一首的 mpv-now —— 那会把上一首的 ID 配到当前歌名上。 */
  if (Number.isInteger(pos) && pos >= 0) return null;
  return readNow();
}

/** 设置播放模式：off / loop（列表循环）/ shuffle（随机）/ single（单曲循环）。 */
export async function setMode(mode) {
  const m = ['off', 'loop', 'shuffle', 'single'].includes(String(mode)) ? String(mode) : 'off';
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  touch();
  try {
    if (m === 'single') {
      await ipc(['set_property', 'loop-file', 'inf'], 2000);
      await ipc(['set_property', 'loop-playlist', 'no'], 2000);
      await ipc(['set_property', 'shuffle', false], 2000);
    } else if (m === 'loop') {
      await ipc(['set_property', 'loop-playlist', 'inf'], 2000);
      await ipc(['set_property', 'loop-file', 'no'], 2000);
      await ipc(['set_property', 'shuffle', false], 2000);
    } else if (m === 'shuffle') {
      await ipc(['set_property', 'loop-file', 'no'], 2000);
      /* 0.2.21：随机要「永远点不完」—— 同时让列表无限循环；
         手动下一首由 next() 随机跳，自动播到队尾也由 MPV 接着随机。 */
      await ipc(['set_property', 'loop-playlist', 'inf'], 2000);
      await ipc(['set_property', 'shuffle', true], 2000);
    } else {
      await ipc(['set_property', 'loop-file', 'no'], 2000);
      await ipc(['set_property', 'loop-playlist', 'no'], 2000);
      await ipc(['set_property', 'shuffle', false], 2000);
    }
    /* 0.2.53：他切过就记住，MPV 下次起来按这个来；默认是随机（见 DEFAULT_MODE） */
    writeMode(m);
    return { ok: true, mode: m };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 0.2.53：插件启动时补一次播放模式。
 *  MPV 是常驻进程，往往关掉 Coopanion 也不退出 —— 只在 `ensureRunning` 里设的话，
 *  一直开着的那个 MPV 永远轮不到「默认随机」。这里探一下：在跑就按盘上的模式设一遍。 */
export async function ensureMode() {
  const s = await status();
  if (!s) return { ok: false, reason: 'no-mpv' };
  return setMode(readMode());
}

/** 0.2.55 / 0.2.56（用户口径）：让 MPV 退出。
 *  先 IPC `quit` 让它自己收尾（复用已有管道连接，不起任何新进程）；
 *  1.2 秒还不退，才按自己记的 PID `process.kill` 强杀（几微秒，先确认还是 mpv.exe）。 */
export async function quitMpv(reason = 'idle') {
  const alive = await status();
  const pid = readPid();
  if (!alive) {
    clearPid(pid);
    return { ok: true, reason, note: '本来就没在跑', killed: [] };
  }
  try { await ipc(['quit'], 1500); } catch { /* 管道这时候已经断了也正常 */ }
  await new Promise((r) => setTimeout(r, 1200));
  let killed = [];
  if (await status()) {
    const r = await killRecordedMpv();
    killed = r.killed || [];
    await new Promise((r2) => setTimeout(r2, 400));
  } else {
    clearPid(pid);
  }
  state.startedAt = 0;
  return { ok: true, reason, killed };
}

/** 0.2.55（用户口径）：空闲 10 分钟就把 MPV 收掉 —— 判据是「真没加载任何文件」（idle），
 *  暂停在中途的不算：那还算在听，杀了他会丢位置。 */
async function idleTick() {
  const s = await status();
  if (!s) return { ok: true, skipped: 'no-mpv' };
  if (!s.idle) { touch(); return { ok: true, skipped: 'busy' }; }
  const idleFor = Date.now() - lastActiveAt;
  if (idleFor < IDLE_KILL_MS) return { ok: true, skipped: 'young', idleFor };
  return quitMpv('idle');
}

export function startIdleWatch() {
  if (idleTimer) return;
  idleTimer = setInterval(() => { idleTick().catch(() => {}); }, IDLE_TICK_MS);
  if (idleTimer.unref) idleTimer.unref();
}

export function stopIdleWatch() {
  if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
}

/** 自测用：立刻跑一次空闲判定（不等到 30 秒的 tick）。 */
export async function idleCheckNow() { return idleTick(); }

/** 队列里切到指定下标（播放列表点击用）。 */
export async function jumpToIndex(index) {
  if (!state.queue.length) state.queue = readList();
  const s = await status();
  if (s && Number.isInteger(s.playlistPos) && s.playlistPos >= 0) state.index = s.playlistPos;
  const target = Number(index);
  if (!Number.isInteger(target) || target < 0 || target >= state.queue.length) return { ok: false, error: '队列里没有这一首' };
  const it = state.queue[target];
  const up = await ensureRunning(state.volume);
  if (!up) return { ok: false, error: 'mpv 没在跑' };
  /* 0.2.18：必须切 playlist-pos，不能 loadfile replace —— replace 会把整条队列压成一首，
     下一首之后就再也回不到上一首（实测就是这个症状）。 */
  let r = await ipc(['set_property', 'playlist-pos', target], 5000);
  if (!r || (r.error && r.error !== 'success')) {
    // 队列文件与 MPV 实际列表对不上时，才退回单曲替换；至少这首能放出来。
    r = await ipc(['loadfile', it.url, 'replace'], 5000);
    if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不收这个地址' };
  }
  state.index = target;
  saveNow(it);
  saveList();
  await ipc(['set_property', 'pause', false]);
  return { ok: true, title: it.title, artist: it.artist, index: state.index };
}

/** 队列里切到下一首 / 上一首（都是我们自己记过的地址，不用重新取链）。 */
async function jumpTo(delta) {
  if (!state.queue.length) state.queue = readList();
  const s = await status();
  if (s && Number.isInteger(s.playlistPos) && s.playlistPos >= 0) state.index = s.playlistPos;
  const target = state.index + delta;
  if (target < 0) return { ok: false, error: '已经是第一首了' };
  const it = state.queue[target];
  if (!it) return { ok: false, error: '队列里没有下一首' };
  return jumpToIndex(target);
}

/** 随机模式：从队列里随机挑一首，不按顺序、不走到头就停。 */
async function jumpRandom() {
  if (!state.queue.length) state.queue = readList();
  const s = await status();
  if (s && Number.isInteger(s.playlistPos) && s.playlistPos >= 0) state.index = s.playlistPos;
  const len = state.queue.length;
  if (!len) return { ok: false, error: '队列是空的' };
  if (len === 1) return jumpToIndex(0);
  let target = Math.floor(Math.random() * len);
  if (target === state.index) target = (target + 1) % len;
  return jumpToIndex(target);
}

export async function next() {
  const s = await status();
  if (s && s.mode === 'shuffle') return jumpRandom();
  return jumpTo(1);
}

export async function prev() {
  const s = await status();
  if (s && s.mode === 'shuffle') return jumpRandom();
  return jumpTo(-1);
}
