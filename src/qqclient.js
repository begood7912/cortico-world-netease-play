/**
 * QQ 音乐（0.2.79）—— 客户端档的「点歌 + 控制」通道。
 *
 * 为什么是命令行而不是 CDP/UIA：
 *   · QQ 音乐没有可用的调试端口（55247/55248/55251/55252/5284 是它自己的内部服务，
 *     不是 CDP；/json/version 一律 404）；窗口是 TXGuiFoundation 自绘，UIA 读不到控件。
 *   · 但 QQMusic.exe 认一组命令行参数（2026-12-01 实测，客户端 2282.10.44.10）：
 *       /playbysongid "cmd_count==1&&id_0==97773&&songtype_0==0"   → 放指定 songid
 *       /playcontrol pause|play|next|prev                          → 暂停 / 继续 / 下一首 / 上一首
 *       /seekto 60                                                 → 跳进度（秒）
 *       /favor /unfavor                                            → 收藏 / 取消（unfavor 会弹确认框）
 *     每条 ~900ms，**前台窗口一次都不变**（实测连发 6 条，前台始终是别的程序）。
 *     /playbysongid 支持 `cmd_count==2` + `id_1`/`songtype_1`，可一次塞两首进队列。
 *
 * 读状态不在这里：SMTC 只有 PowerShell 5.1 能读，走 py/qqctl.ps1。
 * 音量也走它（Core Audio 按进程，QQ 音乐不上报音量）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { PY_DIR, POWERSHELL, parseLastJson, runProc } from './proc.js';
import { detachOpts } from './detach.js';
import { launchRecent, noteLaunch } from './launchgate.js';

const str = (v) => String(v == null ? '' : v).trim();
const NUM = /^\d{4,}$/;

/** 常见安装位置；设置项 qqClientPath 优先。 */
const EXE_CANDIDATES = [
  'd:\\Program Files (x86)\\Tencent\\QQMusic\\QQMusic.exe',
  'C:\\Program Files (x86)\\Tencent\\QQMusic\\QQMusic.exe',
  'C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe',
  'D:\\Program Files (x86)\\Tencent\\QQMusic\\QQMusic.exe',
  'D:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe',
];

/** 安装目录下是「QQMusic<版本号>」这种子目录，扫一层取版本最高的那个。 */
function scanTencent() {
  const roots = [
    'd:\\Program Files (x86)\\Tencent\\QQMusic',
    'C:\\Program Files (x86)\\Tencent\\QQMusic',
    'C:\\Program Files\\Tencent\\QQMusic',
    'D:\\Program Files (x86)\\Tencent\\QQMusic',
    'D:\\Program Files\\Tencent\\QQMusic',
  ];
  for (const root of roots) {
    try {
      if (!existsSync(root)) continue;
      const dirs = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^QQMusic/i.test(d.name))
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const d of dirs) {
        const f = join(root, d, 'QQMusic.exe');
        if (existsSync(f)) return f;
      }
      const direct = join(root, 'QQMusic.exe');
      if (existsSync(direct)) return direct;
    } catch { /* 没权限就跳过 */ }
  }
  return '';
}

export function qqExe(cfg) {
  const raw = str(cfg && cfg.qqClientPath);
  if (raw) {
    const file = /\.exe$/i.test(raw) ? raw : join(raw, 'QQMusic.exe');
    if (existsSync(file)) return file;
  }
  for (const p of EXE_CANDIDATES) if (existsSync(p)) return p;
  return scanTencent();
}

/**
 * 发一条命令行。QQMusic.exe 在「已有实例」时是**启动器**：把参数转给主进程后自己秒退，
 * 实测 exit=0、900ms 左右。所以这里等退出，但要有超时兜底。
 */
export function qqSend(exe, args, { timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    if (!exe) return resolve({ ok: false, error: '找不到 QQMusic.exe（设置里可以填 QQ 音乐路径）' });
    let done = false;
    const fin = (r) => { if (!done) { done = true; resolve({ ...r, ms: Date.now() - t0 }); } };
    try {
      /* detached + unref：这条进程可能是「启动器」（热态秒退），也可能是客户端本体（冷启动），
         两种情况都不能等、更不能杀 —— 到点就当已交付。 */
      const p = spawn(exe, args, detachOpts(dirname(exe)));
      p.unref();
      const timer = setTimeout(() => fin({ ok: true, sent: true, note: '已交给 QQ 音乐' }), timeoutMs);
      p.on('error', (e) => { clearTimeout(timer); fin({ ok: false, error: `起不来 QQ 音乐：${String((e && e.message) || e)}` }); });
      p.on('exit', (code) => {
        clearTimeout(timer);
        fin(code === 0 ? { ok: true, sent: true } : { ok: false, code, error: `QQ 音乐返回 ${code}` });
      });
    } catch (e) {
      fin({ ok: false, error: String((e && e.message) || e) });
    }
  });
}

/**
 * 客户端在不在跑。
 * 2026-12-01 踩的坑：客户端没跑时，spawn 出来的进程**就是客户端本体**（不是启动器），
 * 旧代码 6 秒超时把它 kill 掉 → 用户看到「点了播放没反应、客户端自己退出」。
 * 所以现在：只查进程，不杀；需要时主动拉起来，等它初始化完再发命令。
 */
let runCache = { at: 0, on: false };
export function qqRunning(force = false) {
  const now = Date.now();
  if (!force && now - runCache.at < 1200) return runCache.on;
  let on = false;
  try {
    /* 注意：这台机器上 tasklist 不在 PATH 里，必须给绝对路径，否则恒判「没在跑」 */
    const exe = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\tasklist.exe`;
    const r = spawnSync(exe, ['/FI', 'IMAGENAME eq QQMusic.exe', '/NH'], {
      encoding: 'utf8', timeout: 3000, windowsHide: true, cwd: dirname(exe),
    });
    on = /QQMusic\.exe/i.test(String(r && r.stdout || ''));
  } catch { on = false; }
  runCache = { at: now, on };
  return on;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 保证客户端在跑：不在就无参拉起，轮询等它出现（最多 20 秒）。
 * 只负责「起来」，登录态它自己恢复；没登录时点歌会失败，由上层报出来。
 */
export async function qqEnsureClient(cfg, { waitMs = 20000 } = {}) {
  if (qqRunning(true)) return { ok: true, started: false, ms: 0 };
  const exe = qqExe(cfg);
  if (!exe) return { ok: false, started: false, error: '找不到 QQMusic.exe（设置里可以填 QQ 音乐路径）' };
  const t0 = Date.now();
  /* 跨进程闸：另一条进程刚冷启过它，就只等，不再拉第二只（单实例会互相抢焦点）。 */
  if (launchRecent('qq', 45000)) {
    const up0 = await waitUp(waitMs);
    if (!up0) {
      return {
        ok: false,
        started: false,
        gated: true,
        error: `刚有别的进程拉起过 QQ 音乐，这次没重复启动；${Math.round(waitMs / 1000)} 秒后它还没出现`,
      };
    }
    await waitSmtc();
    return { ok: true, started: false, ms: Date.now() - t0 };
  }
  let spawned = false;
  try {
    const p = spawn(exe, [], detachOpts(dirname(exe)));
    p.unref();
    noteLaunch('qq');
    spawned = true;
  } catch (e) {
    return { ok: false, started: false, error: `起不来 QQ 音乐：${String((e && e.message) || e)}` };
  }
  let up = false;
  while (Date.now() - t0 < waitMs) {
    await sleep(700);
    if (qqRunning(true)) { up = true; break; }
  }
  if (!up) return { ok: false, started: spawned, error: `QQ 音乐 ${Math.round(waitMs / 1000)} 秒没起来` };

  /* 3.0.0：进程在还不够 —— 改等它的 SMTC 会话真正挂上再发命令（最多 6000ms）。
     以前是盲等固定 2200ms：建得慢就白发一次命令（被客户端吞掉）、再走复核白等一轮，
     建得快又白等；现在一挂上就发，冷启实测少 0.5~1.5 秒。 */
  await waitSmtc();
  return { ok: true, started: true, ms: Date.now() - t0 };
}

/** 等 QQ 音乐进程出现（不含 SMTC）。 */
async function waitUp(waitMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    if (qqRunning(true)) return true;
    await sleep(700);
  }
  return false;
}

/** 等 SMTC 会话挂上再发命令（最多 6000ms）。 */
async function waitSmtc() {
  const rdy = Date.now();
  while (Date.now() - rdy < 6000) {
    const st = await qqState({ fresh: true });
    if (st && st.smtc) break;
    await sleep(700);
  }
}

/** 放一首（songid 必须是十进制数字，这是命令行唯一的认法）。 */
export async function qqPlaySongid(cfg, songid, { append = false, verify = true } = {}) {
  const id = str(songid);
  if (!NUM.test(id)) return { ok: false, error: 'QQ 音乐点歌要数字 songid' };
  const exe = qqExe(cfg);
  const cold = await qqEnsureClient(cfg);
  if (!cold.ok) return cold;
  const args = ['/playbysongid', append ? `cmd_count==2&&id_0==${id}&&songtype_0==0&&id_1==${id}&&songtype_1==0` : `cmd_count==1&&id_0==${id}&&songtype_0==0`];
  const r = await qqSend(exe, args);
  if (!r.ok) return { ...r, cold };
  if (!verify) return { ...r, cold };

  /* 命令行返回 0 不等于放起来了：客户端没登录 / 没响应时会静默失败。
     用 SMTC 复核：在放、且进度刚从头上走（≤15 秒）才算成功。 */
  for (const wait of [900, 1400]) {
    await sleep(wait);
    const st = await qqState({ fresh: true });
    if (st && st.playing && Number(st.pos) >= 0 && Number(st.pos) <= 15) {
      return { ...r, cold, playing: true, title: st.title, artist: st.artist, pos: st.pos };
    }
  }
  const st = await qqState({ fresh: true });
  return {
    ...r, cold, ok: false,
    error: st && st.running === false
      ? 'QQ 音乐没在运行'
      : 'QQ 音乐收到命令但没开始播放（多半是没登录）',
    title: st && st.title, artist: st && st.artist, pos: st && st.pos,
  };
}

/** 播放控制：pause / play / next / prev / toggle。 */
export async function qqControl(cfg, action) {
  const exe = qqExe(cfg);
  const act = str(action).toLowerCase();
  if (!qqRunning(true)) return { ok: false, error: 'QQ 音乐没打开' };
  let cmd = act;
  if (act === 'toggle') {
    const st = await qqState({ fresh: true });
    cmd = st && st.playing ? 'pause' : 'play';
  }
  if (!['pause', 'play', 'next', 'prev'].includes(cmd)) {
    return { ok: false, error: `QQ 音乐不知道怎么执行「${act}」` };
  }
  const r = await qqSend(exe, ['/playcontrol', cmd]);
  return { ...r, action: cmd };
}

/** 跳进度（秒）。实测 /seekto 60 → 60.1s。 */
export function qqSeek(cfg, sec) {
  const n = Math.round(Number(sec));
  if (!Number.isFinite(n) || n < 0) return Promise.resolve({ ok: false, error: '进度参数不对' });
  if (!qqRunning()) return Promise.resolve({ ok: false, error: 'QQ 音乐没打开' });
  return qqSend(qqExe(cfg), ['/seekto', String(n)]);
}

/* ---------------- 状态 / 音量：走 py/qqctl.ps1 ---------------- */

const TTL = 3000;
let cache = { at: 0, data: null };
let inflight = null;

function psCall(action, volume) {
  const script = join(PY_DIR, 'qqctl.ps1');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action];
  if (action === 'volume') args.push('-Volume', String(Math.round(Number(volume) || 0)));
  return runProc('qq.ctl', { args });
}

export async function qqState({ fresh = false } = {}) {
  if (!fresh && cache.data && Date.now() - cache.at < TTL) return cache.data;
  if (inflight) return inflight;
  inflight = (async () => {
    const r = await psCall('state');
    const j = r && !r.spawnError && !r.timedOut ? parseLastJson(r.out) : null;
    if (!j) {
      return { ok: false, error: r && r.timedOut ? '读 QQ 音乐状态超时' : '读不到 QQ 音乐状态（PowerShell 起不来？）' };
    }
    return j;
  })().then((d) => {
    cache = { at: Date.now(), data: d };
    return d;
  }).finally(() => { inflight = null; });
  return inflight;
}

export async function qqVolume(cfg, value) {
  const r = await psCall('volume', value);
  const j = r && !r.spawnError && !r.timedOut ? parseLastJson(r.out) : null;
  cache = { at: 0, data: null };
  return j || { ok: false, error: '调音量没回结果' };
}

export async function qqMute(cfg) {
  const r = await psCall('mute');
  const j = r && !r.spawnError && !r.timedOut ? parseLastJson(r.out) : null;
  cache = { at: 0, data: null };
  return j || { ok: false, error: '静音没回结果' };
}

/** 面板/日志用的简短描述。 */
export function qqClientInfo(cfg) {
  return { exe: qqExe(cfg), poweshell: POWERSHELL };
}
