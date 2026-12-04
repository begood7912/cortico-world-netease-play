/** 强制重取榜单（跳过 1 小时缓存），确认 500 口径落地：各榜条数、切池结果、预热日志 */
import { ensureChart, chartSongs, chartIdsOf } from './src/chart.js';

const cfg = {
  playerBackend: 'mpv-kugou',
  chainChartsKg: ['8888', '51341'],
  embedModel: 'bge-m3:latest',
  ollamaUrl: 'http://127.0.0.1:11434',
};

const t0 = Date.now();
const rec = await ensureChart(cfg, { force: true });
console.log('取榜完成', Date.now() - t0, 'ms  ok=', rec.ok, ' take=', rec.take, ' error=', rec.error || '');
for (const c of rec.charts || []) console.log(`  榜 ${c.id} ${c.name}：取 ${c.songs.length} 首（接口 total ${c.total}）`);
const pool = chartSongs(rec, 500);
console.log('chartSongs(cap=500) =', pool.length, '首（去重后）');
console.log('ids =', JSON.stringify(chartIdsOf(cfg)));

console.log('等 25 秒让后台预热落盘…');
await new Promise((r) => setTimeout(r, 25000));
console.log('完');
