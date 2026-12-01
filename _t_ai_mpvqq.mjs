/* 验证：AI 不传 source 时，MPV·QQ 档怎么走（ID 直取 / 榜单键 / 音质） */
import { readFileSync } from 'node:fs';
import { playerNeeds, chartKeyFor, chartIdsFor } from './src/playerpanel.js';
import { playOnBackend } from './src/playerplay.js';
import { status } from './src/mpvio.js';

const CFG = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const w = (CFG.worlds || {})['netease-play'] || {};
const needs = playerNeeds(w);
console.log('面板选的档 =', needs.id, '| 音源 =', needs.source, '| 后端 =', needs.backend);
console.log('榜单键 =', chartKeyFor(w), '| 勾的榜 =', chartIdsFor(w).join(','), '| 音质 =', w.qqTier || '(默认320)');

const t0 = Date.now();
const r = await playOnBackend(w, {
  title: '晴天', artist: '周杰伦', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho', id: '97773',
}, 'probe', process.argv[2] || needs.id, { crossSource: false });
console.log(`点歌 ${Date.now() - t0}ms：`, JSON.stringify({ ok: r.ok, title: r.title, artist: r.artist, reason: r.reason, message: r.message }));
await new Promise((x) => setTimeout(x, 1200));
const s = await status();
console.log('MPV 现在：', JSON.stringify({ playing: s.playing, title: s.title, artist: s.artist, pos: s.posSec || s.pos }));
process.exit(0);
