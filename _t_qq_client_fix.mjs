/* 验证 0.2.80：客户端在跑时点歌；不 ok 也必须给出明确原因，且进程不能被杀掉 */
import { readFileSync } from 'node:fs';
import { qqPlaySongid, qqRunning, qqState } from './src/qqclient.js';

const CFG = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const W = (CFG.worlds || {})['netease-play'] || {};
const id = String(process.argv[2] || '449205');

console.log('点歌前 running =', qqRunning(true));
const t0 = Date.now();
const r = await qqPlaySongid(W, id);
console.log(`结果 ${Date.now() - t0}ms：`, JSON.stringify(r));
await new Promise((x) => setTimeout(x, 1500));
console.log('点歌后 running =', qqRunning(true));
const st = await qqState({ fresh: true });
console.log('SMTC：', JSON.stringify({ playing: st.playing, title: st.title, artist: st.artist, pos: st.pos }));
