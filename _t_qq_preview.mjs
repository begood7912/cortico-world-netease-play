/* 找一首 QQ 只给「试听 60 秒」的歌，验证 0.2.83 的 preview → 只报 VIP 到期、不真播 */
import { readFileSync } from 'node:fs';
import { qqSearch, qqVkey } from './src/qqpanel.js';
import { playOnBackend } from './src/playerplay.js';

const cfg = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8')).worlds['netease-play'];
const names = ['最伟大的作品 周杰伦', 'Mojito 周杰伦', '说好不哭 周杰伦', '光年之外 邓紫棋'];
for (const q of names) {
  const hit = await qqSearch(q, { pagesize: 5 });
  const list = (hit && hit.list) || [];
  if (!list.length) { console.log(q, '搜不到'); continue; }
  const x = list[0];
  const v = await qqVkey(cfg, x.songmid, { mediaMid: x.mediaMid || x.songmid, tier: 'flac' });
  console.log(`${q} → ${x.name}/${x.singer} vkey ok=${v.ok} tier=${v.tier || ''} preview=${Boolean(v.preview)} err=${(v.error || '').slice(0, 40)}`);
  if (v.ok && v.preview) {
    const r = await playOnBackend(cfg, { title: x.name, artist: x.singer, songmid: x.songmid, mediaMid: x.mediaMid, id: String(x.songid || '') }, 'probe', 'mpv-qq', { crossSource: false });
    console.log('   走播放链路：', r.ok, '|', (r.message || r.error || '').slice(0, 80));
    break;
  }
}
process.exit(0);
