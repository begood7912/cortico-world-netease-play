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
import { existsSync } from 'node:fs';
import { MPV_EXE, MPV_HOME } from './kugoupanel.js';
import { logPath } from './store.js';

export const MPV_PIPE = '\\\\.\\pipe\\netease-play-mpv';

/** 队列：{ title, artist, url, hash, albumId, source }，index 指向正在放的那首。 */
const state = {
  queue: [],
  index: -1,
  volume: 20,
  startedAt: 0,
  lastErr: '',
};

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
  return {
    ok: true,
    pause: pause === true,
    playing: pause !== true && idle !== true,
    title: typeof title === 'string' ? title : '',
    timePos: Number(timePos) || 0,
    duration: Number(duration) || 0,
    volume: Number(volume) || 0,
    idle: idle === true,
  };
}

async function ensureRunning(volume) {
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
    if (await status()) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 对外动作                                                             */
/* ------------------------------------------------------------------ */

/** 起播一首（替换当前）。 */
export async function playUrl(url, meta = {}) {
  if (!url) return { ok: false, error: '没有可播地址' };
  const startVol = Number.isFinite(Number(meta.volume)) ? Number(meta.volume) : state.volume;
  const up = await ensureRunning(startVol);
  if (!up) {
    return {
      ok: false,
      reason: 'no-mpv',
      error: mpvExists() ? 'mpv 起不来（管道没通）' : `没找到 ${MPV_EXE}，先在「酷狗账号」卡里下载 MPV`,
      home: MPV_HOME,
    };
  }
  const r = await ipc(['loadfile', String(url), 'replace'], 5000);
  if (!r || (r.error && r.error !== 'success')) {
    return { ok: false, error: `mpv 不收这个地址：${String((r && r.error) || '无响应').slice(0, 120)}` };
  }
  /* 标题不设的话，mpv 的 media-title 会是一长串 URL 里的 hash（状态里读出来没法给人看）。
     只放歌名，歌手由面板那行小字单独显示。 */
  if (meta.title) {
    await ipc(['set_property', 'force-media-title', String(meta.title)], 2000);
  }
  state.queue.push({ title: meta.title || '', artist: meta.artist || '', url: String(url), hash: meta.hash || '', albumId: meta.albumId || '', source: meta.source || '' });
  state.index = state.queue.length - 1;
  state.startedAt = Date.now();
  if (meta.volume) await ipc(['set_property', 'volume', Number(meta.volume)]);
  // 替换播的时候如果之前是暂停态，要显式开播
  await ipc(['set_property', 'pause', false]);
  return { ok: true, index: state.index };
}

/** 往队列尾巴上加一首（不打断当前）。 */
export async function enqueueUrl(url, meta = {}) {
  if (!url) return { ok: false, error: '没有可播地址' };
  const up = await ensureRunning(state.volume);
  if (!up) return { ok: false, reason: 'no-mpv', error: 'mpv 起不来' };
  const r = await ipc(['loadfile', String(url), 'append'], 5000);
  if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不收这个地址' };
  state.queue.push({ title: meta.title || '', artist: meta.artist || '', url: String(url), hash: meta.hash || '', albumId: meta.albumId || '', source: meta.source || '' });
  if (state.index < 0) state.index = 0;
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

export async function stop() {
  const s = await status();
  if (!s) return { ok: true, note: '本来就没在跑' };
  await ipc(['quit']);
  state.queue = [];
  state.index = -1;
  return { ok: true };
}

/** 当前正在放的这一首（队列里记的那条，带 url/hash，切歌时要用）。 */
export function current() {
  return state.index >= 0 ? state.queue[state.index] || null : null;
}

/** 队列里切到下一首 / 上一首（都是我们自己记过的地址，不用重新取链）。 */
async function jumpTo(delta) {
  const target = state.index + delta;
  if (target < 0) return { ok: false, error: '已经是第一首了' };
  const it = state.queue[target];
  if (!it) return { ok: false, error: '队列里没有下一首' };
  const up = await ensureRunning(state.volume);
  if (!up) return { ok: false, error: 'mpv 没在跑' };
  const r = await ipc(['loadfile', it.url, 'replace'], 5000);
  if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不收这个地址' };
  state.index = target;
  await ipc(['set_property', 'pause', false]);
  return { ok: true, title: it.title, artist: it.artist, index: state.index };
}

export const next = () => jumpTo(1);
export const prev = () => jumpTo(-1);
