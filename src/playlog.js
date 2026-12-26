/**
 * 4.0.43（用户口径 2026-12-26）：逐次播放流水账 —— 记忆页「播放记录」的数据源。
 *
 * 一行 = 一次起播（换歌、单曲重播、进度回跳都算新的一次）。
 * 只留最近 LIMIT=500 行：写满就整份压成最新 500 行再落盘（轮流写，不无限增长）。
 *
 * 「这首歌历史上播放了几次」不在这份流水里数 —— 读聚合表
 * `data/listen-stats.json` 的 listens（含 12-06 停写流水之前那段的累计）。
 * 断供期（2026-12-06 ~ 4.0.43）没有逐次流水，所以某首歌可能只在列表里出现最近几次，
 * 而「总次数」列的数字明显大于它出现的行数 —— 这是正常口径，不是漏记。
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { state } from './store.js';

export const FILE = state('play-log.jsonl');
/** 只留最近这么多行（用户口径：一张表，够 500 首，轮流写）。 */
export const LIMIT = 500;

let count = -1; // 文件里现有多少行；-1 = 还没读过

function readRaw() {
  try {
    if (!existsSync(FILE)) return [];
    return String(readFileSync(FILE, 'utf8')).split('\n').filter((l) => l.trim());
  } catch {
    return [];
  }
}

function linesNow() {
  if (count < 0) count = readRaw().length;
  return count;
}

/**
 * 写一行。写满 LIMIT 就压成最新 LIMIT 行（临时文件 + rename，避免写一半断电留半个文件）。
 * 字段：at 起播时刻 / t 歌名 / a 歌手 / client 播放器 / id 专用 id / sid / dur 歌曲时长。
 */
export function append(rec) {
  const r = rec || {};
  const row = {
    at: String(r.at || new Date().toISOString()),
    t: String(r.t || ''),
    a: String(r.a || ''),
    client: String(r.client || ''),
    id: String(r.id || ''),
    sid: String(r.sid || ''),
    dur: Math.max(0, Math.round(Number(r.dur) || 0)),
  };
  if (!row.t) return;
  /* 0.2.71 老口径：QQ 的两个 mid 跟着这一行走，重播换源要靠它。 */
  if (r.qmid) row.qmid = String(r.qmid);
  if (r.qmmid) row.qmmid = String(r.qmmid);
  try {
    appendFileSync(FILE, `${JSON.stringify(row)}\n`, 'utf8');
    count = linesNow() + 1;
    lastAt = row.at;
    if (count > LIMIT) {
      const keep = readRaw().slice(-LIMIT);
      writeFileSync(`${FILE}.tmp`, `${keep.join('\n')}\n`, 'utf8');
      renameSync(`${FILE}.tmp`, FILE);
      count = keep.length;
    }
  } catch {
    /* 写不成不能拖死采集器 */
  }
}

/** 最近 n 条，最新的在前。 */
export function recent(n = LIMIT) {
  const want = Math.max(1, Math.round(Number(n) || LIMIT));
  const keep = readRaw().slice(-want);
  const out = [];
  for (let i = keep.length - 1; i >= 0; i -= 1) {
    try { out.push(JSON.parse(keep[i])); } catch { /* 坏行跳过 */ }
  }
  return out;
}

/** 现在存了多少条（≤ LIMIT）。 */
export function total() {
  return Math.min(linesNow(), LIMIT);
}

let lastAt = null; // 文件里最后一行的 at；null = 还没读过

function readLastAt() {
  try {
    const raw = readRaw();
    for (let i = raw.length - 1; i >= 0; i -= 1) {
      try {
        return String(JSON.parse(raw[i]).at || '');
      } catch { /* 坏行跳过 */ }
    }
  } catch { /* 读不到就当空的 */ }
  return '';
}

/**
 * 4.0.43c（用户口径 2026-12-26）：流水版本号 —— 「有新记录就刷新」的判断依据。
 * 不用条数（写满 500 行后条数就不变了），用「最近一条的起播时刻」，它每次起播都会往前走。
 * 便宜：读写都走模块内缓存，只有进程起来后第一次要读一次文件最后一行。
 */
export function ver() {
  linesNow();
  if (lastAt == null) lastAt = readLastAt();
  return `${total()}|${lastAt}`;
}
