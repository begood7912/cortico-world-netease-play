/* 0.2.83 降档验证：每家从配置档往下试，全放不成就只报「VIP 到期，只能试听」。
   用法：node _t_tier_ladder.mjs */
import { readFileSync } from 'node:fs';
import { playOnBackend } from './src/playerplay.js';
import { status } from './src/mpvio.js';
import { neteaseUrl } from './src/playlink.js';

const cfg = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8')).worlds['netease-play'];
console.log('档位：neteaseTier =', cfg.neteaseTier || '(默认320)', '| kugouTier =', cfg.kugouTier || '(默认320)', '| qqTier =', cfg.qqTier || '(默认320)');

const t0 = Date.now();
const ne = await neteaseUrl(cfg, '186016');   // 晴天：VIP
console.log(`neteaseUrl(晴天 全文逐档试) ${Date.now() - t0}ms ok=${ne.ok} tier=${ne.tier || ''} via=${ne.via || ''} err=${(ne.error || '').slice(0, 90)}`);

const cases = [
  ['netease', { title: '晴天', artist: '周杰伦', songId: '186016', id: '186016' }],
  ['kugou', { title: '晴天', artist: '周杰伦' }],
  ['qq', { title: '晴天', artist: '周杰伦', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho', id: '97773' }],
];
for (const [kind, song] of cases) {
  const s0 = Date.now();
  const r = await playOnBackend(cfg, song, 'probe', `mpv-${kind}`, { crossSource: false });
  console.log(`[${kind}] ${Date.now() - s0}ms ok=${r.ok} title=${r.title || ''} msg=${(r.message || r.error || '').slice(0, 90)}`);
  await new Promise((x) => setTimeout(x, 600));
  const s = await status();
  console.log(`     MPV：playing=${s.playing} ${s.title || ''}`);
  await new Promise((x) => setTimeout(x, 900));
}
console.log('默认档没被动：', JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8')).worlds['netease-play'].playerBackend);
process.exit(0);
