/** 2026-12-05：验「封面三端同时查、每端各自限速」（covers.js 4.0.0 第二轮）。
 *
 *  做法：先用三首**没查过**的歌分三次单独跑（各一家，测单条基线），
 *  再用另外三首没查过的歌一次性三源并行跑 —— 并行耗时应该接近「最慢那一条」，
 *  明显小于三条相加。索引会被 rememberCover 写脏，所以单条基线和并行必须用不同歌。
 */
import { coverLookupTracks, coverBatch } from './src/covers.js';

/* 0) 限速闸是不是按家独立：三条不可能命中的地址，只量排队时间。
   三家并行 ≈ 一个 600ms 槽；同一家三条 ≈ 三个槽（600 / 1200）。 */
const CFG0 = { dlDir: 'D:\\陪听MP3' };
const timed = async (urls) => { const s = Date.now(); await coverBatch(CFG0, urls, { priority: false }); return Date.now() - s; };
const t3 = await timed(['https://music.126.net/lane1.jpg', 'https://kugou.com/lane2.jpg', 'https://y.qq.com/lane3.jpg']);
const t1 = await timed(['https://music.126.net/lane4.jpg', 'https://music.126.net/lane5.jpg', 'https://music.126.net/lane6.jpg']);
console.log(`闸：三域名 3 条 ${t3}ms / 同域名 3 条 ${t1}ms`);
console.log(t3 < t1 - 500 ? '✔ 限速按家独立（三家同时放行）' : '✗ 还在共用一条时间线');

const CFG = { dlDir: 'D:\\陪听MP3' };
const pick = async (title, artist, source) => {
  const t = Date.now();
  const m = await coverLookupTracks(CFG, [{ title, artist, source }], { limit: 1 });
  const d = Object.values(m)[0] || '';
  return { title, artist, source, ms: Date.now() - t, len: d.length };
};

/* 单条基线：三家各一首（互不相干，逐条跑） */
const base = [];
base.push(await pick('光年之外', '邓紫棋', 'netease'));
base.push(await pick('体面', '于文文', 'kugou'));
base.push(await pick('年少有为', '李荣浩', 'qq'));
for (const b of base) console.log(`单条 ${b.source.padEnd(8)} ${b.title}  ${b.ms}ms  len=${b.len}`);

/* 三源并行：另外三首，同一个 Promise.all 里一起要 */
const t0 = Date.now();
const [a, b, c] = await Promise.all([
  pick('句号', '邓紫棋', 'netease'),
  pick('说散就散', '袁娅维', 'kugou'),
  pick('模特', '李荣浩', 'qq'),
]);
const par = Date.now() - t0;
console.log(`并行三条  ${par}ms`);
console.log(`  ${a.source} ${a.title} len=${a.len}`);
console.log(`  ${b.source} ${b.title} len=${b.len}`);
console.log(`  ${c.source} ${c.title} len=${c.len}`);

const sum = base.reduce((n, x) => n + x.ms, 0);
const max = Math.max(...base.map((x) => x.ms));
console.log(`\n单条之和 ${sum}ms / 最慢一条 ${max}ms → 并行 ${par}ms`);
console.log(par < max + 2500 ? '✔ 三端同时在跑（并行耗时接近最慢一条）' : '✗ 看起来还是串行');
