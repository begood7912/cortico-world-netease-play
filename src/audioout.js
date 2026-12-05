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

function runExe() {
  return new Promise((resolve) => {
    if (!existsSync(EXE)) return resolve(empty('audioout.exe 不存在'));
    execFile(
      EXE,
      [],
      { timeout: 5000, windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024, cwd: dirname(EXE) },
      (err, stdout) => {
        if (err) return resolve(empty(`audioout.exe 起不来/超时：${err.message}`));
        const j = parseLastJson(stdout);
        if (!j) return resolve(empty('audioout.exe 没输出 JSON'));
        resolve(j);
      },
    );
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
  return empty('音频输出探测失败');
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
