/* 0.2.85 验证：点歌名必须歌名+歌手都严格对上，别把同歌手的别的歌顶上来 */
import { readFileSync } from 'node:fs';
import { playOnBackend } from './src/playerplay.js';
import { qqSearch } from './src/qqpanel.js';
import { strictPair } from './src/playlink.js';

const cfg = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8')).worlds['netease-play'];

const hit = await qqSearch('雪霁天光 世界之外', { pagesize: 10 });
const list = (hit && hit.list) || [];
console.log('QQ 搜到的前 6 条：');
for (const x of list.slice(0, 6)) {
  console.log(`  ${x.name} / ${x.singer}  strict=${strictPair(x.name, x.singer, '雪霁天光', '世界之外')}`);
}

const r1 = await playOnBackend(cfg, { title: '雪霁天光', artist: '世界之外' }, 'probe', 'mpv-qq', { crossSource: false });
console.log(`\n点《雪霁天光》→ mpv-qq：ok=${r1.ok} msg=${(r1.message || r1.error || '').slice(0, 80)}`);

const r2 = await playOnBackend(cfg, { title: '晴天', artist: '周杰伦' }, 'probe', 'mpv-qq', { crossSource: false });
console.log(`点《晴天》→ mpv-qq：ok=${r2.ok} msg=${(r2.message || r2.error || '').slice(0, 60)}`);
process.exit(0);
