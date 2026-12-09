import { ensureSnap } from './src/chartsnap.js';

const cases = [
  ['netease', { id: '3778678', name: '热歌榜' }],
  ['kugou', { id: '8888', name: 'TOP500' }],
  ['qq', { id: '26', name: '热歌榜' }],
];
for (const [s, b] of cases) {
  const r = await ensureSnap(s, b, { force: true });
  const its = r.items || [];
  console.log(s, its.length, '首', '有封面', its.filter((x) => x.c).length, JSON.stringify(its[0]));
}
