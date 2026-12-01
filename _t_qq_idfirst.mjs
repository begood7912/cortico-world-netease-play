/** 0.2.78 验证「先用 ID 去查，没有再走搜索」：
 *  A 有数字 songid  → 直接打接口（不换算、不搜索）
 *  B 只有 songmid   → 换一次 id（并落盘 qq-mid-id.json），之后不再请求
 *  C 两样都没有     → 最后才搜索（并把结果记进映射）
 *  同时用 events/log 之外的耗时打点证明各段开销。 */
import { existsSync, readFileSync } from 'node:fs';
import { qqCommentTotal } from './src/qqcomment.js';

const MID_FILE = 'data/qq-mid-id.json';
const readMap = () => (existsSync(MID_FILE) ? JSON.parse(readFileSync(MID_FILE, 'utf8')) : {});
const ms = async (fn) => {
  const t0 = Date.now();
  const r = await fn();
  return { r, dt: Date.now() - t0 };
};

const cases = [
  { tag: 'A 只有 songid', title: '晴天', artist: '周杰伦', songid: '97773' },
  { tag: 'B 只有 songmid', title: '小幸运', artist: '田馥甄', songmid: '001zgoLn3UZwoX' },
  { tag: 'C 都没有', title: '稻香', artist: '周杰伦' },
];

console.log('映射文件存在 =', existsSync(MID_FILE), '条目数 =', Object.keys(readMap()).length);
for (const c of cases) {
  const { r, dt } = await ms(() => qqCommentTotal({ title: c.title, artist: c.artist, songmid: c.songmid || '', songid: c.songid || '' }));
  console.log(`${c.tag.padEnd(14)} ${c.title} → ok=${r.ok} total=${r.total || 0} 用时 ${dt}ms`);
}
const m = readMap();
console.log('映射文件现在条目数 =', Object.keys(m).length);
for (const [k, v] of Object.entries(m)) if (k === '001zgoLn3UZwoX' || k === '0039MnYb0qxYhV' || k === '003aAYrm3GE0Ac') console.log(`  ${k} → ${v}`);
