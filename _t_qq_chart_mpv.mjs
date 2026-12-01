/** 0.2.69 自测：从 QQ 榜里挑一首免费歌，走 MPV·QQ 真起 mpv，再查状态后停掉。 */
import fs from 'node:fs';
import { ensureChart, chartSongs } from './src/chart.js';
import { playerNeeds, chartCatalogFor } from './src/playerpanel.js';
import { playOnBackend } from './src/playerplay.js';
import * as mpvio from './src/mpvio.js';

const CONF = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const host = JSON.parse(fs.readFileSync(CONF, 'utf8'));
const cfg = { ...(host.worlds?.['netease-play'] || {}) };
cfg.playerBackend = 'mpv-qq';

const cat = chartCatalogFor(cfg);
console.log('目录组数:', (cat && cat.groups || []).length, '| 组名:', (cat && cat.groups || []).map((g) => g.name || g.title).join('/'));

const j = await ensureChart(cfg, { force: false });
const pool = chartSongs(j, 200);
const free = pool.filter((s) => !s.needPay && s.size128 > 0);
const pick = free[0];
console.log('挑中:', pick && `${pick.name} / ${pick.artist} mid=${pick.mediaMid}`);

const r = await playOnBackend(cfg, {
  title: pick.name, artist: pick.artist, id: pick.id,
  songmid: pick.songmid, mediaMid: pick.mediaMid,
  size128: pick.size128, size320: pick.size320, sizeFlac: pick.sizeFlac, needPay: pick.needPay,
}, 'user', 'mpv-qq');
console.log('播放返回:', JSON.stringify({ ok: r.ok, message: r.message, reason: r.reason, url: (r.url || '').slice(0, 80) }).slice(0, 400));

await new Promise((s) => setTimeout(s, 4000));
const st = await mpvio.status();
console.log('mpv 状态:', JSON.stringify({ playing: st && st.playing, title: st && st.title, pos: st && st.pos, dur: st && st.dur }));
await mpvio.stop();
console.log('已停止');
