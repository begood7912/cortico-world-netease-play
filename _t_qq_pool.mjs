/** 0.2.69 自测：候选池（songpool）在 QQ 音源下是否带上 songmid/mediaMid。
 *  0.2.74：默认按 300 取（以前这里传 120，容易让人误以为「QQ 池只有 120 首」）。 */
import fs from 'node:fs';
import { buildPool, ensureDaily, POOL_CAP } from './src/songpool.js';

const CONF = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const host = JSON.parse(fs.readFileSync(CONF, 'utf8'));
const cfg = { ...(host.worlds?.['netease-play'] || {}) };
cfg.playerBackend = 'mpv-qq';

const pool = await buildPool(cfg, { cap: POOL_CAP, wantDaily: false });
const list = Array.isArray(pool) ? pool : (pool && pool.songs) || [];
console.log('池子上限:', POOL_CAP, '| 实际:', list.length, '首 | 带 songmid:', list.filter((s) => s.songmid).length, '| 带 mediaMid:', list.filter((s) => s.mediaMid).length);
console.log('各榜:', JSON.stringify((pool.charts || []).map((c) => `${c.name}=${(c.songs || []).length}`)));
console.log('样:', JSON.stringify(list.slice(0, 3).map((s) => ({ name: s.name, artist: s.artist, id: s.id, songmid: s.songmid, mediaMid: s.mediaMid, from: s.from }))));

const day = await ensureDaily(cfg);
const d = Array.isArray(day) ? day : (day && day.songs) || [];
console.log('每日 30:', d.length, '| 带 songmid:', d.filter((s) => s.songmid).length);
