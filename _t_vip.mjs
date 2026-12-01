/* 0.2.70 自测：QQ / 酷狗 会员到期日。只读配置 + 调接口，不改任何东西。 */
import { readFileSync } from 'node:fs';
import { qqVipInfo } from './src/qqpanel.js';
import { kugouVipInfo } from './src/kugoupanel.js';

const CONFIG = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const all = JSON.parse(readFileSync(CONFIG, 'utf8'));
const cfg = all.worlds['netease-play'];

console.log('--- QQ ---');
const q = await qqVipInfo(cfg, { force: true });
console.log(JSON.stringify(q, null, 2));

console.log('--- 酷狗 ---');
const k = await kugouVipInfo(cfg, { force: true });
console.log(JSON.stringify(k, null, 2));

console.log('--- 结论 ---');
console.log('QQ :', q.ok ? `${q.endAt}（${q.expired ? '已过期' : '有效'}，等级 ${q.level}）` : `失败 ${q.error}`);
console.log('KUGOU:', k.ok ? `${k.endAt}（${k.expired ? '已过期' : '有效'}）` : `失败 ${k.error}`);
