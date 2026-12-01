/* 补验：网易云列换一首没有版权屏蔽的歌，确认「点哪列用哪家」这条路本身是通的 */
import { readFileSync } from 'node:fs';
import { playOnBackend } from './src/playerplay.js';
import { status } from './src/mpvio.js';

const w = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8')).worlds['netease-play'];
const t0 = Date.now();
const r = await playOnBackend(w, { title: '平凡之路', artist: '朴树' }, 'probe', 'mpv-netease', { crossSource: false });
console.log(`mpv-netease ${Date.now() - t0}ms ok=${r.ok} ${r.title || ''}/${r.artist || ''} ${(r.reason || r.message || r.error || '').slice(0, 60)}`);
await new Promise((x) => setTimeout(x, 1200));
const s = await status();
console.log('MPV 现在：', s.playing, s.title, '/', s.artist, 'pos', s.posSec || s.pos);
process.exit(0);
