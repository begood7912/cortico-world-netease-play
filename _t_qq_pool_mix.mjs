/** 0.2.74：QQ 池在不同勾选下的构成（只读，不改配置）。 */
import fs from 'node:fs';
import { buildPool } from './src/songpool.js';

const host = JSON.parse(fs.readFileSync('D:/Programs/Coopanion/data/home/companion/config.json', 'utf8'));
const base = { ...(host.worlds?.['netease-play'] || {}) };
base.playerBackend = 'mpv-qq';

for (const ids of ['26,60', '26,62', '26,62,27']) {
  const cfg = { ...base, chainChartsQq: ids };
  const pool = await buildPool(cfg, { cap: 300, wantDaily: false });
  const list = pool.songs || [];
  const dist = list.reduce((a, s) => { a[s.from] = (a[s.from] || 0) + 1; return a; }, {});
  console.log(`勾 ${ids} → 池 ${list.length} 首`, JSON.stringify(dist),
    '| 各榜取回', JSON.stringify((pool.charts || []).map((c) => `${c.name}=${(c.songs || []).length}`)));
}
