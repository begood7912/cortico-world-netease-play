/* 0.2.84 验证：fullOnly 只影响「点时长格」那一次；普通点歌/试听路径不改 */
import { readFileSync } from 'node:fs';
import { playOnBackend } from './src/playerplay.js';

const cfg = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8')).worlds['netease-play'];
const song = { title: '晴天', artist: '周杰伦', songId: '186016', id: '186016' };

for (const fullOnly of [false, true]) {
  const t0 = Date.now();
  const r = await playOnBackend(cfg, song, 'probe', 'mpv-netease', { crossSource: false, fullOnly });
  console.log(`fullOnly=${fullOnly} ${Date.now() - t0}ms ok=${r.ok} msg=${(r.message || r.error || '').slice(0, 80)}`);
}

for (const [kind, s] of [
  ['kugou', { title: '晴天', artist: '周杰伦' }],
  ['qq', { title: '晴天', artist: '周杰伦', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho', id: '97773' }],
]) {
  const t0 = Date.now();
  const r = await playOnBackend(cfg, s, 'probe', `mpv-${kind}`, { crossSource: false, fullOnly: true });
  console.log(`[${kind}] fullOnly ${Date.now() - t0}ms ok=${r.ok} msg=${(r.message || r.error || '').slice(0, 70)}`);
}
process.exit(0);
