/** 0.2.74 自测：QQ 池在 cap=300 下到底多少首、每个榜取了多少、推荐抽样抽了多少。 */
import fs from 'node:fs';
import { buildPool, POOL_CAP } from './src/songpool.js';

const host = JSON.parse(fs.readFileSync('D:/Programs/Coopanion/data/home/companion/config.json', 'utf8'));
const cfg = { ...(host.worlds?.['netease-play'] || {}) };
cfg.playerBackend = 'mpv-qq';

const cap = Number(process.argv[2]) || POOL_CAP;
const pool = await buildPool(cfg, { cap, wantDaily: false });
const list = pool.songs || [];
console.log('cap', cap, '| pool', list.length, '| charts', JSON.stringify(cfg.chainChartsQq));
for (const c of pool.charts || []) console.log('  ', c.id, c.name, 'songs', (c.songs || []).length, 'total', c.total);
console.log('  带 songmid', list.filter((s) => s.songmid).length, '/', list.length);
console.log('  from 分布', JSON.stringify(list.reduce((a, s) => { a[s.from] = (a[s.from] || 0) + 1; return a; }, {})));
