/**
 * 日志（4.0.40 起改为「一个出口、一个文件、只留几天」）。
 *
 * 规则原文见 `docs/日志规则.md`；这份代码只负责执行它：
 *   · 全项目所有日志（内部事件、对端失败、下载/取词/路由/播放核对…）都从这里进
 *   · 只写一个文件 `data/log/app.log`，一行一个 JSON
 *   · 每行信封固定：{ at: ISO 时间, level, scope, type, ok?, ...字段 }
 *       level = event（自己做的事）| external（对端/外部进程出的问题）| error
 *       scope = 事件域或对端名（chain / play / netease / qishui / kugou / qq / download / intent / vec / panel / answer / mpv …）
 *   · 保留：每天巡检一次，删 4 天（96h）以前的行（实际留 4~5 天）；文件超 24MB 时按时间再压一批
 *
 * 巡检时机（用户口径，两个判断，谁先到就谁跑，同一天只跑一次）：
 *   ① 进程跑满 30 分钟（开机/宿主起来半小时后先巡一遍）
 *   ② 每天 04:30（进程在 04:30 前就活着，到点巡一遍；如果 ① 当天已经巡过，就跳过）
 * 之后每 10 分钟看一眼「今天巡过没有」，所以一天只裁一次，重启多少次都不重复裁。
 *
 * 谁都不许再往别的文件里写日志：新增日志点请登记到 `docs/日志规则.md` 那张表里。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { DATA_DIR } from './store.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(DATA_DIR, 'log');
const FILE = join(DIR, 'app.log');
const TMP = join(DIR, 'app.log.tmp');

/* 保留窗口：4 天。巡检一天只跑一次，所以实际留在盘上的是 4~5 天。 */
const KEEP_MS = 4 * 24 * 3600 * 1000;
const MAX_BYTES = 24 * 1024 * 1024;
/* 巡检节奏：**两个独立定时任务**，谁先到谁跑，当天只跑一次（不做轮询）。 */
const MIN_UPTIME_MS = 30 * 60 * 1000;
const QUIET_HOUR = 4;
const QUIET_MIN = 30;
const DAY_MS = 24 * 3600 * 1000;
const STARTED_AT = Date.now();

/* 巡场台账（人看的，不是程序读的）：每次裁剪追加一行，只留最近 100 条。 */
const LEDGER = join(HERE, '..', 'docs', '巡场记录.md');
const LEDGER_HEAD = [
  '# 巡场记录',
  '',
  '由 `src/log.js` 在每次日志裁剪后自动追加；只保留最近 100 条。规则见 `docs/日志规则.md`。',
  '',
  '| 时间 | 裁前 | 裁后 | 删除 | 保留窗口 |',
  '|---|---|---|---|---|',
].join('\n');

let ready = false;
function ensure() {
  if (ready) return;
  try { mkdirSync(DIR, { recursive: true }); ready = true; } catch { /* 目录建不了就不写，别把主流程拖死 */ }
}

const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ---------------- 写 ---------------- */

function write(row) {
  ensure();
  try { appendFileSync(FILE, JSON.stringify(row) + '\n', 'utf8'); } catch { /* 写不进去不能拖死主流程 */ }
  armPatrol();
  return row;
}

/** 内部事件：`type` 用点号（域.动作），fields 平铺进信封。 */
export function event(type, fields = {}) {
  const t = String(type);
  return write({ ...fields, at: new Date().toISOString(), level: 'event', scope: t.split('.')[0] || 'app', type: t });
}

/** 对端失败/异常：哪条链路、哪个动作、结果如何、原文是什么。不抛异常。 */
export function external(endpoint, action, detail = {}, ok = false) {
  return write({ ...detail, at: new Date().toISOString(), level: 'external', scope: String(endpoint || 'app'), type: String(action || 'op'), ok });
}

/** 对端成功也记（只在需要知道「这次通了没有」时用，别刷屏）。 */
export function externalOk(endpoint, action, detail = {}) {
  return external(endpoint, action, detail, true);
}

/** 我们自己判定的错误（不该发生但发生了）。 */
export function error(scope, action, detail = {}) {
  return write({ ...detail, at: new Date().toISOString(), level: 'error', scope: String(scope || 'app'), type: String(action || 'error'), ok: false });
}

/* ---------------- 巡检 / 裁剪 ---------------- */

let armed = false;
let uptimeTimer = null;
let quietTimer = null;
let lastPatrolDay = '';
let lastResult = null;

/** 离下一个 04:30 还有多久（今天这个点已过就排明天）。 */
function msUntilQuiet(now = Date.now()) {
  const q = new Date(now);
  q.setHours(QUIET_HOUR, QUIET_MIN, 0, 0);
  let ms = q.getTime() - now;
  if (ms <= 0) ms += DAY_MS;
  return ms;
}

/** 04:30 那个定时任务：响一次跑一次，跑完自己排到下一个 04:30。 */
function scheduleQuiet() {
  quietTimer = setTimeout(() => {
    try { patrol(); } catch { /* 巡检失败不影响业务 */ }
    scheduleQuiet();
  }, msUntilQuiet());
  if (typeof quietTimer.unref === 'function') quietTimer.unref();   // 不拖住宿主退出
}

/** 只挂两个定时任务：① 启动满 30 分钟一次；② 每天 04:30 一次。不轮询。 */
function armPatrol() {
  if (armed) return;
  armed = true;
  uptimeTimer = setTimeout(() => { try { patrol(); } catch { /* 巡检失败不影响业务 */ } }, MIN_UPTIME_MS);
  if (typeof uptimeTimer.unref === 'function') uptimeTimer.unref();
  scheduleQuiet();
}

const AT_RE = /"at":"([^"]+)"/;

/** 裁剪：删掉早于 cutoff 的行；仍超上限就再丢一批最老的。返回统计。 */
function trim(file = FILE, now = Date.now()) {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, 'utf8');
  const beforeBytes = Buffer.byteLength(raw);
  const lines = raw.split('\n');
  const cutoff = now - KEEP_MS;
  const kept = [];
  let dropped = 0;
  let malformed = 0;
  for (const ln of lines) {
    if (!ln) continue;
    const m = AT_RE.exec(ln);
    const at = m ? Date.parse(m[1]) : NaN;
    if (!Number.isFinite(at)) { malformed++; continue; }          // 认不出时间的行：丢掉
    if (at >= cutoff) kept.push(ln); else dropped++;
  }
  // 兜底：还超 24MB，就继续从最老的丢，直到降到上限以下
  if (kept.length) {
    let bytes = kept.reduce((s, ln) => s + Buffer.byteLength(ln) + 1, 0);
    let cut = 0;
    while (bytes > MAX_BYTES && cut < kept.length) { bytes -= Buffer.byteLength(kept[cut]) + 1; cut++; }
    if (cut) { dropped += cut; kept.splice(0, cut); }
  }
  const body = kept.length ? kept.join('\n') + '\n' : '';
  writeFileSync(TMP, body, 'utf8');
  renameSync(TMP, file);
  const afterBytes = Buffer.byteLength(body);
  return { beforeBytes, afterBytes, kept: kept.length, dropped, malformed };
}

function appendLedger(stats, now = new Date()) {
  // 临时数据目录（单测/试跑）不往仓库里的台账写，免得污染巡场记录
  if (process.env.NETEASE_DATA_DIR && process.env.NETEASE_DATA_DIR !== DATA_DIR) return;
  try {
    const row = `| ${stamp(now)} | ${(stats.beforeBytes / 1048576).toFixed(2)}MB / ${stats.kept + stats.dropped} 行 | ${(stats.afterBytes / 1048576).toFixed(2)}MB / ${stats.kept} 行 | 删 ${stats.dropped} 行 | ≥4 天 |`;
    let lines = [LEDGER_HEAD];
    if (existsSync(LEDGER)) {
      const old = readFileSync(LEDGER, 'utf8').split('\n').filter((x) => x.trim());
      const rows = old.filter((x) => x.startsWith('|') && !x.startsWith('| 时间') && !x.startsWith('|---'));
      const head = old.filter((x) => !x.startsWith('|') || x.startsWith('| 时间') || x.startsWith('|---'));
      lines = [head.join('\n'), ...rows.slice(-100), row];
    } else {
      lines = [LEDGER_HEAD, row];
    }
    mkdirSync(dirname(LEDGER), { recursive: true });
    writeFileSync(LEDGER, lines.join('\n') + '\n', 'utf8');
  } catch { /* 台账写不了不影响裁剪 */ }
}

/**
 * 巡检：由两个定时任务分别触发（① 启动满 30 分钟一次；② 每天 04:30 一次），
 * 谁先到就谁跑；当天已经巡过就跳过。这里保留两个条件只作安全网，正常不会拦。
 * force=true 时不受这两条限制（测试 / 面板手动触发用）。
 */
export function patrol(force = false, opts = {}) {
  const now = opts.now || Date.now();
  const startedAt = opts.startedAt || STARTED_AT;
  const today = dayKey(new Date(now));
  if (!force && lastPatrolDay === today) return { skipped: 'done-today', lastResult };

  const quietAt = new Date(now);
  quietAt.setHours(QUIET_HOUR, QUIET_MIN, 0, 0);
  const byUptime = now - startedAt >= MIN_UPTIME_MS;
  const byQuiet = startedAt < quietAt.getTime() && now >= quietAt.getTime();
  if (!force && !byUptime && !byQuiet) return { skipped: 'wait', lastResult };

  ensure();
  const stats = trim(FILE, now);
  lastPatrolDay = today;
  if (stats) { appendLedger(stats, new Date(now)); lastResult = stats; }
  return { ok: true, by: force ? 'force' : (byQuiet && !byUptime ? 'quiet' : 'uptime'), stats, lastResult };
}

export function logStatus() {
  let size = 0;
  let lines = 0;
  try {
    size = statSync(FILE).size;
    lines = readFileSync(FILE, 'utf8').split('\n').filter(Boolean).length;
  } catch { /* 没有文件就是 0 */ }
  return { file: FILE, size, lines, keepDays: 4, maxBytes: MAX_BYTES, lastPatrolDay, lastResult, uptimeMs: Date.now() - STARTED_AT };
}

/** 给面板 / 说明书引用，不要在别处再拼路径。 */
export const LOG_PATHS = { dir: DIR, file: FILE, ledger: LEDGER };

/* 模块加载就开始盯着巡检（不写日志也会按时裁）。 */
armPatrol();
