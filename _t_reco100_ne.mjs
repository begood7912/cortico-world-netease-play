/**
 * 网易云音源下卡①「换一批」100 次压测 + 推荐位在榜单中的名次分布。
 * 用法：node _t_reco100_ne.mjs [N]   默认 100
 *
 * 统计口径：每次推荐 5 首，共 5×N 个「推荐位」；每个位按歌名+歌手回查 chart-qq.json，
 * 找出它来自哪个榜、在该榜的第几名（rank），再按档位统计。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { generateRecommend, invalidateRecommend } from './src/recommend.js';

const N = Math.max(1, Number(process.argv[2]) || 100);

const cfg = {
  playerBackend: 'mpv-netease',
  chainCharts: '3778678,5059661515,6723173524',
  embedModel: 'bge-m3:latest',
  ollamaUrl: 'http://127.0.0.1:11434',
};

/* 榜单索引：歌名|歌手 → { chart, rank, total } */
const chartFile = JSON.parse(readFileSync('data/chart.json', 'utf8'));
const chartIdx = new Map();
for (const c of chartFile.charts || []) {
  for (const s of c.songs || []) {
    const k = `${String(s.name).trim()}|${String(s.artist || '').trim()}`.toLowerCase();
    if (!chartIdx.has(k)) chartIdx.set(k, { chart: c.name || c.id, rank: s.rank, total: s.total || c.total });
  }
}
const lookup = (it) => chartIdx.get(`${String(it.name).trim()}|${String(it.artist || '').trim()}`.toLowerCase()) || null;

const rows = [];
const tAll0 = performance.now();
for (let i = 0; i < N; i += 1) {
  invalidateRecommend();
  const t0 = performance.now();
  let r = null;
  try { r = await generateRecommend(cfg); } catch (e) { r = { ok: false, reason: 'throw', error: String((e && e.message) || e) }; }
  const ms = performance.now() - t0;
  const items = ((r && r.items) || []).map((x) => {
    const hit = lookup(x);
    // 名次优先用推荐项自带的（榜单原始 rank）；回查只用来补「来自哪个榜」
    const rk = Number(x.rank) || (hit ? hit.rank : 0) || null;
    return { name: x.name, artist: x.artist, score: Math.round((Number(x.score) || 0) * 1000) / 1000, from: hit ? hit.chart : '', rank: rk, total: hit ? hit.total : null };
  });
  rows.push({ i: i + 1, ok: !!(r && r.ok), ms: Math.round(ms * 10) / 10, pool: (r && r.poolSize) || 0, cands: (r && r.candidateCount) || 0, items });
  console.log(`#${String(i + 1).padStart(3, '0')} ${String(Math.round(ms)).padStart(5)}ms ${rows[rows.length - 1].ok ? 'ok' : 'fail'} ${items.map((x) => `${x.name}(${x.from}#${x.rank})`).join(' / ')}`);
}
const total = performance.now() - tAll0;

/* ---------- 统计 ---------- */
const okRows = rows.filter((x) => x.ok);
const msArr = rows.map((x) => x.ms).sort((a, b) => a - b);
const pick = (p) => msArr[Math.min(msArr.length - 1, Math.floor(msArr.length * p))] || 0;
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);

const slots = okRows.flatMap((x) => x.items);
const withRank = slots.filter((x) => x.rank != null);

const BANDS = [
  { label: '1-10', test: (r) => r >= 1 && r <= 10 },
  { label: '11-50', test: (r) => r >= 11 && r <= 50 },
  { label: '51-100', test: (r) => r >= 51 && r <= 100 },
  { label: '101-200', test: (r) => r >= 101 && r <= 200 },
  { label: '201-300', test: (r) => r >= 201 && r <= 300 },
  { label: '300+', test: (r) => r > 300 },
];
const bandStat = BANDS.map((b) => {
  const n = withRank.filter((x) => b.test(x.rank)).length;
  return { band: b.label, n, pct: withRank.length ? Math.round((n / withRank.length) * 1000) / 10 : 0 };
});

/* 分榜统计 */
const byChart = {};
for (const x of withRank) {
  const c = (byChart[x.from] ||= { n: 0, ranks: [] });
  c.n += 1; c.ranks.push(x.rank);
}
for (const k of Object.keys(byChart)) {
  const rs = byChart[k].ranks.sort((a, b) => a - b);
  const q = (p) => rs[Math.min(rs.length - 1, Math.floor(rs.length * p))];
  byChart[k] = { n: rs.length, min: rs[0], median: q(0.5), p90: q(0.9), max: rs[rs.length - 1], avg: Math.round(mean(rs)) };
}

/* 同一首出现次数 */
const cnt = new Map();
slots.forEach((x) => cnt.set(x.name, (cnt.get(x.name) || 0) + 1));
const appear = [...cnt.values()].sort((a, b) => b - a);
let adj = 0;
for (let i = 1; i < okRows.length; i += 1) {
  const prev = new Set(okRows[i - 1].items.map((x) => x.name));
  adj += okRows[i].items.filter((x) => prev.has(x.name)).length;
}

const summary = {
  n: N, ok: okRows.length, fail: rows.length - okRows.length,
  totalMs: Math.round(total),
  perBatchMs: { min: Math.round(msArr[0] || 0), median: Math.round(pick(0.5)), p90: Math.round(pick(0.9)), max: Math.round(msArr[msArr.length - 1] || 0), mean: Math.round(mean(msArr)) },
  first10MeanMs: Math.round(mean(rows.slice(0, 10).map((x) => x.ms))),
  last10MeanMs: Math.round(mean(rows.slice(-10).map((x) => x.ms))),
  pool: [...new Set(rows.map((x) => x.pool))],
  candsRange: [Math.min(...rows.map((x) => x.cands)), Math.max(...rows.map((x) => x.cands))],
  slots: slots.length,
  slotsWithRank: withRank.length,
  missFromChart: slots.length - withRank.length,
  uniqueSongs: cnt.size,
  repeatRate: slots.length ? Math.round((1 - cnt.size / slots.length) * 1000) / 10 : 0,
  avgAdjacentOverlap: okRows.length > 1 ? Math.round((adj / (okRows.length - 1)) * 100) / 100 : 0,
  topRepeated: [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
  rankBands: bandStat,
  byChart,
  rankOverall: withRank.length ? {
    min: Math.min(...withRank.map((x) => x.rank)),
    median: [...withRank.map((x) => x.rank)].sort((a, b) => a - b)[Math.floor(withRank.length / 2)],
    max: Math.max(...withRank.map((x) => x.rank)),
    avg: Math.round(mean(withRank.map((x) => x.rank))),
  } : null,
};
console.log('\n=== 汇总 ===');
console.log(JSON.stringify(summary, null, 2));
writeFileSync('_t_reco100_ne.result.json', JSON.stringify({ summary, rows }, null, 2), 'utf8');
console.log('\n明细已写 _t_reco100_ne.result.json');
