/** 只导两张直链到 txt，供 PowerShell 里直接跑 mpv 看日志。 */
import { writeFileSync } from 'node:fs';
import { qqFetchLogin, qqVkey } from './src/qqpanel.js';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }
const a = await qqVkey(cfg, '004N1WI313yVZh', { mediaMid: '004N1WI313yVZh', tier: '128' });
const b = await qqVkey(cfg, '0039MnYb0qxYhV', { mediaMid: '003Qui1q2u1Zho', tier: '320' });
writeFileSync('C:\\Users\\begoo\\AppData\\Local\\Temp\\qqcom\\urls.txt', a.url + '\n' + b.url + '\n');
console.log('free:', a.tierLabel, 'vip:', b.tierLabel, b.preview ? '(60s)' : '(full)');
