/** 0.2.69 自测：QQ 音乐 MPV 榜单链路（目录 → 取榜 → 候选 → 缓存）。 */
import { ensureChart, chartSongs, chartSourceOf, chartIdsOf, peekChartAny } from './src/chart.js';
import { playerNeeds, chartCatalogFor } from './src/playerpanel.js';

const cfg = { playerBackend: 'mpv-qq', chainChartsQq: '26,62', qqTier: '320' };

console.log('playerNeeds:', JSON.stringify(playerNeeds(cfg)));
console.log('chartSourceOf:', chartSourceOf(cfg));
console.log('chartIdsOf:', JSON.stringify(chartIdsOf(cfg)));
const cat = chartCatalogFor(cfg);
console.log('榜目录:', JSON.stringify({ title: cat && cat.title, max: cat && cat.max, count: (cat && cat.options || []).length, first: (cat && cat.options || [])[0] }));

const j = await ensureChart(cfg, { force: true });
console.log('\n取榜:', JSON.stringify({ ok: j.ok, source: j.source, ids: j.ids, charts: (j.charts || []).map((c) => `${c.id}:${c.name}:${(c.songs || []).length}`), error: j.error }));
if (!j.ok) process.exit(1);

const pool = chartSongs(j, 200);
console.log('候选池:', pool.length, '首');
for (const s of pool.slice(0, 5)) {
  console.log('  -', JSON.stringify({
    name: s.name, artist: s.artist, id: s.id, songmid: s.songmid, mediaMid: s.mediaMid,
    size128: s.size128, size320: s.size320, sizeFlac: s.sizeFlac, needPay: s.needPay, durMs: s.durMs,
  }));
}
const missMid = pool.filter((s) => !s.songmid || !s.mediaMid).length;
console.log('缺 songmid/mediaMid 的条数:', missMid, '| 带 needPay:', pool.filter((s) => s.needPay).length);

const cached = peekChartAny(chartIdsOf(cfg), 'qq');
console.log('缓存复查:', JSON.stringify({ ok: !!cached, at: cached && cached.at, charts: (cached && cached.charts || []).length }));
