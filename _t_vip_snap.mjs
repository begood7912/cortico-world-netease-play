/* 0.2.70 自测：两张卡的快照里都要带 vip（面板第一屏/折叠态直接吃这个）。 */
import { readFileSync } from 'node:fs';
import { qqSnapshot } from './src/qqpanel.js';
import { kugouSnapshot } from './src/kugoupanel.js';

const all = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const cfg = all.worlds['netease-play'];

const q = qqSnapshot(cfg);
const k = kugouSnapshot(cfg);
console.log('qq.ready      :', q.ready);
console.log('qq.vip        :', JSON.stringify(q.vip));
console.log('kugou.ready   :', k.ready);
console.log('kugou.vipReady:', k.vipReady);
console.log('kugou.vip     :', JSON.stringify(k.vip));
const bad = !q.vip || !k.vip || !q.vip.endAt || !k.vip.endAt;
console.log(bad ? 'FAIL: 快照里没带上到期日' : 'PASS: 两张卡快照都带 vip');
process.exit(bad ? 1 : 0);
