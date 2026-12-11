/**
 * 系统输出端点探测（0.2.41）
 *
 * 只看 render（输出）端点，不枚举 capture（输入），所以常开的麦克风不会影响判断。
 * 优先跑包里的小 exe（bin/audioout.exe，原生 C++ / WASAPI，约 54KB、270ms，不依赖 .NET）；
 * exe 缺失或起不来时，退回 py/audioout.ps1（同一套 Core Audio 逻辑）。
 *
 * 结果给 listening.js 的安静判断用：
 *   audible=true  → 任意声卡/输出端点仍有音频输出，不累计安静时间
 *   audible=false → 所有输出端点都没有声音，开始累计
 *
 * 缓存 2 分钟：面板/采样器每 10 秒问一次，只有到点才真正起进程。
 * 真正准备开口问“要不要听”时调用方传 fresh=true，绕过缓存再确认一次。
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { PKG_ROOT, runProc, parseLastJson, logParseFail, msgOf } from './proc.js';
import { external } from './log.js';

const TTL_MS = 120_000;
const ERROR_TTL_MS = 10_000;
const EXE = join(PKG_ROOT, 'bin', 'audioout.exe');

let cached = null; // { at, data }
let inflight = null;
/**
 * exe 被系统策略拦掉的证据（Smart App Control / 代码完整性 / 杀软 HIPS）。
 * 一旦确诊，本进程内不再试 exe —— 否则每 2 分钟撞一次策略，日志里全是拦截记录，
 * 更糟的是 execFile 在 Windows 上会**同步**抛 `spawn UNKNOWN`，把调用方进程直接带崩。
 */
let exeBlocked = null; // { reason, at }
let blockLogged = false;

function empty(msg) {
  return {
    ok: false,
    audible: false,
    peak: 0,
    devices: [],
    error: String(msg || ''),
    at: Date.now(),
  };
}

function normalize(data) {
  if (!data || data.ok !== true || typeof data.audible !== 'boolean') return null;
  return {
    ok: true,
    audible: data.audible === true,
    peak: Number(data.peak) || 0,
    devices: Array.isArray(data.devices) ? data.devices : [],
    error: '',
    at: Number(data.at) || Date.now(),
  };
}

/** 这个错误串是不是「被系统策略拦了」，而不是「程序自己跑出错」。 */
function looksBlocked(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '') + ' ' + String(err.stderr || '');
  if (code === 'UNKNOWN' || code === 'EACCES' || code === 'EPERM') return true;
  if (/应用程序控制策略|Smart App Control|Code Integrity|did not meet|访问被拒绝|Access is denied|拒绝访问|blocked/i.test(msg)) return true;
  return false;
}

function runExe() {
  return new Promise((resolve) => {
    if (!existsSync(EXE)) return resolve(empty('audioout.exe 不存在'));
    if (exeBlocked) return resolve(empty(`audioout.exe 已被系统策略阻止（${exeBlocked.reason}），跳过`));

    /* 4.0.19：execFile 在被策略拦时会同步抛，必须自己接住 —— 不然 await 里冒出来就把进程带走了。 */
    const onFail = (why) => {
      if (looksBlocked(why)) {
        exeBlocked = { reason: String((why && (why.code ? why.code + '/ ' : '') + (why.message || why)) || 'unknown'), at: Date.now() };
        if (!blockLogged) {
          blockLogged = true;
          external('audioout', 'exe-blocked', { reason: exeBlocked.reason, note: '改用 PowerShell 兜底；若兜底也失败，安静判断退回只看窗口' });
        }
      }
      resolve(empty(`audioout.exe 起不来：${(why && why.message) || why}`));
    };

    let child = null;
    try {
      child = execFile(
        EXE,
        [],
        { timeout: 5000, windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024, cwd: dirname(EXE) },
        (err, stdout) => {
          if (err) return onFail(err);
          const j = parseLastJson(stdout);
          if (!j) return resolve(empty('audioout.exe 没输出 JSON'));
          resolve(j);
        },
      );
    } catch (e) {
      return onFail(e);
    }
    if (child && typeof child.on === 'function') {
      // 双保险：万一同步抛被 libuv 吞成异步事件
      child.on('error', onFail);
    }
  });
}

async function runPs() {
  const msg = msgOf('system.audioout');
  const r = await runProc('system.audioout');
  if (r.spawnError) return empty(`${msg.spawn}：${r.spawnError}`);
  if (r.timedOut) return empty(msg.timeout);
  const j = parseLastJson(r.out);
  if (!j) {
    logParseFail('system.audioout', r);
    return empty(msg.parse);
  }
  return j;
}

async function run() {
  let data = await runExe();
  data = normalize(data);
  if (data) return data;

  // exe 失败才落 PowerShell；两者都失败就返回空状态，由调用方决定怎么处理。
  try {
    const ps = await runPs();
    const norm = normalize(ps);
    if (norm) return norm;
    external('audioout', 'fallback', { error: ps && ps.error ? ps.error : 'PowerShell 兜底也没给出有效结果' });
  } catch (e) {
    external('audioout', 'fallback', { error: String((e && e.message) || e) });
  }
  /* 4.0.19：两条路都断了（典型：系统策略同时拦掉自编译 exe 和 pwsh 起的脚本）。
     这里如实标记 unavailable，让安静判断退回「只看窗口」的老口径，而不是把“探不到”当成“很安静”。 */
  const miss = empty('音频输出探测失败');
  miss.unavailable = true;
  return miss;
}

/**
 * 探测通道的健康状况（面板/排查用）。
 * mode: 'exe'（首选可用）/ 'ps'（exe 被拦，走兜底）/ 'off'（两条都不通 → 只看窗口）
 */
export function audioProbeStatus() {
  const last = cached ? cached.data : null;
  let mode = 'exe';
  if (exeBlocked) mode = last && last.ok ? 'ps' : 'off';
  return {
    mode,
    exeBlocked: exeBlocked ? exeBlocked.reason : '',
    blockedAt: exeBlocked ? new Date(exeBlocked.at).toISOString() : '',
    lastOk: last ? last.ok === true : null,
    lastAt: last ? new Date(last.at).toISOString() : '',
  };
}

export async function audioOutput({ fresh = false } = {}) {
  if (!fresh && cached && (Date.now() - cached.at) < (cached.data.ok ? TTL_MS : ERROR_TTL_MS)) {
    return cached.data;
  }
  if (inflight) return inflight;
  inflight = run();
  try {
    const data = await inflight;
    cached = { at: Date.now(), data };
    return data;
  } finally {
    inflight = null;
  }
}

/** 同步拿上一次结果（面板/工具先渲染再刷新时可用）。 */
export function cachedAudioOutput() {
  return cached ? cached.data : null;
}

/**
 * 2026-12-10（用户口径「把 title 模式接上去」）：
 * 只读播放器窗口标题（「歌名 - 歌手」），同一个 exe 的 `title` 参数，
 * 一次扫进程表 + EnumWindows，实测 25ms 上下（旧路走 PowerShell 要 0.6~0.8 秒）。
 *
 * 契约跟 audioOutput 一致：失败/被策略拦/没有播放器窗口 → 空数组，绝不抛。
 * 被策略拦的证据与 audioOutput 共用 `exeBlocked`，一处确诊另一处也不再撞。
 */
export function titles() {
  return new Promise((resolve) => {
    const done = (list) => resolve(Array.isArray(list) ? list : []);
    if (!existsSync(EXE)) return done([]);
    if (exeBlocked) return done([]);

    const onFail = (why) => {
      if (looksBlocked(why)) {
        exeBlocked = { reason: String((why && (why.code ? why.code + '/ ' : '') + (why.message || why)) || 'unknown'), at: Date.now() };
        if (!blockLogged) {
          blockLogged = true;
          external('audioout', 'exe-blocked', { reason: exeBlocked.reason, note: 'title 模式同样被拦；窗口标题退回 PowerShell' });
        }
      }
      done([]);
    };

    let child = null;
    try {
      child = execFile(
        EXE,
        ['title'],
        { timeout: 3000, windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024, cwd: dirname(EXE) },
        (err, stdout) => {
          if (err) return onFail(err);
          const j = parseLastJson(stdout);
          if (!j || j.ok !== true || !Array.isArray(j.titles)) return done([]);
          done(j.titles
            .filter((t) => t && String(t.title || '').trim())
            .map((t) => ({ proc: String(t.proc || ''), title: String(t.title || '').trim() })));
        },
      );
    } catch (e) {
      return onFail(e);
    }
    if (child && typeof child.on === 'function') child.on('error', onFail);
  });
}
