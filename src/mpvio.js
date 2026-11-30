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
import { spawn } from 'node:child_process';
import net from 'node:net';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { MPV_EXE, MPV_HOME } from './kugoupanel.js';
import { logPath, state as statePath } from './store.js';

export const MPV_PIPE = '\\\\.\\pipe\\netease-play-mpv';

/** 0.2.16：MPV 当前曲目的歌手只在本进程队列里，面板/采集器在另一个进程时读不到，
 *  就会拿 SMTC 里同名歌的歌手来凑（实测《斑马，斑马》被凑成上一首的「石岩」）。
 *  这里把当前曲目落一份盘，任何进程都能按 MPV 自己这条记录读。 */
const NOW_FILE = statePath('mpv-now.json');
/** 0.2.18：整条 MPV 队列也落盘 —— 面板在另一个进程时，按 MPV 内部 playlist 对齐后取当前条目。
 *  0.2.30：`playlist-pos` 只是 MPV 内部下标；随机后不再等于原队列下标，必须按 playlist 条目对。 */
const LIST_FILE = statePath('mpv-list.json');

/** 队列：{ title, artist, url, hash, albumId, source }，index 指向正在放的那首。 */
const state = {
  queue: [],
  index: -1,
  volume: 20,
  startedAt: 0,
  lastErr: '',
};

/* 0.2.20：MPV 播放列表保留策略（配置由 playerplay 传进来）。 */
const LIST_MODES = ['clear', 'keep', 'limit'];
const normListMode = (v) => (LIST_MODES.includes(String(v)) ? String(v) : 'clear');
const normListLimit = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(1, Math.min(500, n)) : 20;
};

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
      id: String(it.id || ''),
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
  id: String(it.id || ''),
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
    return Array.isArray(j.queue) ? j.queue.filter((x) => x && x.title) : [];
  } catch {
    return [];
  }
}

/* 0.2.30：shuffle 打开后 MPV 会把内部 playlist 重排，`playlist-pos` 是「重排后」的下标，
   不再等于 mpv-list.json 里原来的队列下标。以前直接拿它取队列，就会出现
   「第 16 行显示《有何不可》，实际放《窝囊的前半生》」。
   这里每次读 MPV 状态时，把内部 playlist 按 URL/hash/ID 对回自己的队列条目，
   再用内部顺序重建 state.queue；面板、点播、上下首、删除都只认这一份对齐后的队列。 */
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
  return '';
};
let queueSig = '';

function syncQueueWithPlaylist(playlist, pos) {
  if (!Array.isArray(playlist) || !playlist.length) return;
  const saved = state.queue.length ? state.queue : readList();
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
    while (arr.length) {
      const it = arr.shift();
      if (!used.has(it)) { used.add(it); return it; }
    }
    return null;
  };

  const next = [];
  for (const e of playlist) {
    const url = urlKey(e && (e.filename || e.url));
    const hit = take(byUrl, url) || take(byHash, hashFromUrl(url)) || take(byId, idFromUrl(url));
    if (hit) {
      next.push(listEntry({ ...hit, url: url || hit.url }));
      continue;
    }
    const hash = hashFromUrl(url);
    const id = idFromUrl(url);
    const source = sourceFromUrl(url);
    let title = String((e && e.title) || '').trim();
    if (/^obj%2f/i.test(title)) title = '';
    next.push(listEntry({ title, artist: '', url, hash, id, source }));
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
  return { exe: MPV_EXE, exists: existsSync(MPV_EXE), pipe: MPV_PIPE, lastErr: state.lastErr };
}

export function mpvExists() {
  return existsSync(MPV_EXE);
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
  return {
    ok: true,
    pause: pause === true,
    playing: pause !== true && idle !== true,
    title: typeof title === 'string' ? title : '',
    timePos: Number(timePos) || 0,
    duration: Number(duration) || 0,
    volume: Number(volume) || 0,
    idle: idle === true,
    playlistPos: pos,
    mode,
    metadata: metadata && typeof metadata === 'object' ? metadata : {},
  };
}

async function ensureRunning(volume, restore = true) {
  const s = await status();
  if (s) return true;
  if (!mpvExists()) return false;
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
    const child = spawn(MPV_EXE, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (e) => { state.lastErr = `spawn: ${String((e && e.message) || e)}`; });
    child.on('exit', (code) => { if (code !== 0) state.lastErr = `exit ${code}`; });
    child.unref();
  } catch (e) { state.lastErr = `throw: ${String((e && e.message) || e)}`; return false; }
  // 等管道起来（实测 200~600ms）
  for (let i = 0; i < 24; i += 1) {
    await new Promise((r) => setTimeout(r, 120));
    if (await status()) {
      if (restore) await restoreSaved();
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
  const up = await ensureRunning(startVol, mode !== 'clear');
  if (!up) {
    return {
      ok: false,
      reason: 'no-mpv',
      error: mpvExists() ? 'mpv 起不来（管道没通）' : `没找到 ${MPV_EXE}，先在「酷狗账号」卡里下载 MPV`,
      home: MPV_HOME,
    };
  }
  const item = listEntry({ title: meta.title || '', artist: meta.artist || '', url, hash: meta.hash || '', albumId: meta.albumId || '', id: meta.id || '', source: meta.source || '' });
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
  state.queue.push(listEntry({ title: meta.title || '', artist: meta.artist || '', url, hash: meta.hash || '', albumId: meta.albumId || '', id: meta.id || '', source: meta.source || '' }));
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
  const target = !s.pause;
  await ipc(['set_property', 'pause', target]);
  return { ok: true, pause: target, title: s.title };
}

export async function setPause(on) {
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  await ipc(['set_property', 'pause', on === true]);
  return { ok: true, pause: on === true };
}

export async function setVolume(v) {
  const n = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  const up = await ensureRunning(n);
  if (!up) return { ok: false, error: 'mpv 没在跑' };
  await ipc(['set_property', 'volume', n]);
  state.volume = n;
  const s = await status();
  return { ok: true, volume: s ? Math.round(s.volume) : n };
}

export async function seekTo(sec) {
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  const t = Math.max(0, Number(sec) || 0);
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
  if (at >= 0 && mem[at]) return mem[at];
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
    return { ok: true, mode: m };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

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
