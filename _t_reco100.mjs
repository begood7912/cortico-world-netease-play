/**
 * 卡①「换一批」压测：连点 N 次，量每一批的耗时与结果。
 * 用法：node _t_reco100.mjs [N]   默认 100
 *
 * 说明：直接调 recommend.js 的 generateRecommend（与面板「换一批」同一个入口），
 * 每次都先 invalidateRecommend，等价于点一次按钮。数据用本机真实 data/。
 */
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { generateRecommend, invalidateRecommend } from './src/recommend.js';

const N = Math.max(1, Number(process.argv[2]) || 100);

/* 与当前运行状态一致：MPV·酷狗、勾了 TOP500 + 民谣榜、bge-m3 */
const cfg = {
  playerBackend: 'mpv-kugou',
  chainChartsKg: ['8888', '51341'],
  embedModel: 'bge-m3:latest',
  ollamaUrl: 'http://127.0.0.1:11434',
};

const rows = [];
const tAll0 = performance.now();

for (let i = 0; i < N; i += 1) {
  invalidateRecommend();
  const t0 = performance.now();
  let r = null;
  try {
    r = await generateRecommend(cfg);
  } catch (e) {
    r = { ok: false, reason: 'throw', error: String((e && e.message) || e) };
  }
  const ms = performance.now() - t0;
  rows.push({
    i: i + 1,
    ok: !!(r && r.ok),
    ms: Math.round(ms * 10) / 10,
    reason: (r && r.reason) || '',
    error: (r && r.error) || '',
    pool: (r && r.poolSize) || 0,
    cands: (r && r.candidateCount) || 0,
    items: ((r && r.items) || []).map((x) => ({ name: x.name, artist: x.artist, score: Math.round((Number(x.score) || 0) * 1000) / 1000 })),
  });
  const tag = rows[rows.length - 1].ok ? 'ok' : `fail(${rows[rows.length - 1].reason})`;
  console.log(`#${String(i + 1).padStart(3, '0')} ${String(Math.round(ms)).padStart(5)}ms ${tag.padEnd(12)} ${rows[rows.length - 1].items.map((x) => x.name).join(' / ')}`);
}
const total = performance.now() - tAll0;

/* ---------- 统计 ---------- */
const okRows = rows.filter((x) => x.ok);
const ms = rows.map((x) => x.ms).sort((a, b) => a - b);
const pick = (p) => ms[Math.min(ms.length - 1, Math.floor(ms.length * p))] || 0;
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);

const nameCount = new Map();
okRows.forEach((x) => x.items.forEach((it) => nameCount.set(it.name, (nameCount.get(it.name) || 0) + 1)));
const uniq = nameCount.size;
const appear = [...nameCount.values()].sort((a, b) => b - a);

/* 相邻两批的重合首数 */
let overlapAdj = 0;
for (let i = 1; i < okRows.length; i += 1) {
  const prev = new Set(okRows[i - 1].items.map((x) => x.name));
  overlapAdj += okRows[i].items.filter((x) => prev.has(x.name)).length;
}

/* 每 5 次视为一小批（batch 结构），统计每 5 批（=25 次）窗口内的不同歌数 */
const windows = [];
for (let from = 0; from < okRows.length; from += 25) {
  const seg = okRows.slice(from, from + 25);
  const s = new Set();
  seg.forEach((x) => x.items.forEach((it) => s.add(it.name)));
  windows.push({ from: from + 1, to: from + seg.length, songs: s.size });
}

const summary = {
  n: N,
  ok: okRows.length,
  fail: rows.length - okRows.length,
  totalMs: Math.round(total),
  perBatchMs: { min: Math.round(ms[0] || 0), median: Math.round(pick(0.5)), p90: Math.round(pick(0.9)), max: Math.round(ms[ms.length - 1] || 0), mean: Math.round(mean(ms)) },
  first10MeanMs: Math.round(mean(rows.slice(0, 10).map((x) => x.ms))),
  last10MeanMs: Math.round(mean(rows.slice(-10).map((x) => x.ms))),
  uniqueSongs: uniq,
  totalSlots: okRows.length * 5,
  repeatRate: okRows.length ? Math.round((1 - uniq / (okRows.length * 5)) * 1000) / 10 : 0,
  topRepeated: appear.slice(0, 10),
  avgAdjacentOverlap: okRows.length > 1 ? Math.round((overlapAdj / (okRows.length - 1)) * 100) / 100 : 0,
  windows,
  poolVsCands: { pool: [...new Set(rows.map((x) => x.pool))], cands: [...new Set(rows.map((x) => x.cands))].sort((a, b) => a - b) },
};
console.log('\n=== 汇总 ===');
console.log(JSON.stringify(summary, null, 2));
writeFileSync('_t_reco100.result.json', JSON.stringify({ summary, rows }, null, 2), 'utf8');
console.log('\n明细已写 _t_reco100.result.json');
