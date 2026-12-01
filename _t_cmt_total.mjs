import { commentTotal, commentCountLabel, commentSentence, peekCommentTotal } from './src/comment.js';

const cases = [
  { title: '告白气球', artist: '周杰伦', source: 'netease' },
  { title: '告白气球', artist: '周杰伦', source: 'kugou' },
  { title: '告白气球', artist: '周杰伦', source: 'qq', songmid: '003OUlho2HcRHC' },
  { title: '稻香', artist: '周杰伦', source: 'netease' },
  { title: 'zzz不存在的歌zzz', artist: '无人', source: 'qq' },
];

for (const c of cases) {
  const t0 = Date.now();
  const r = await commentTotal(c);
  const n = Number(r.total) || 0;
  console.log(`${c.source.padEnd(7)} ${c.title} -> ${Date.now() - t0}ms ok=${r.ok} total=${n} label="${commentCountLabel(n)}"`);
}
console.log('sentence:', commentSentence({ artist: '周杰伦', title: '稻香', count: 90969 }));
console.log('label 0 / 3964 / 85313 / 256839 / 1.2e8:', ['0', '3964', '85313', '256839', '120000000'].map((x) => commentCountLabel(Number(x))).join(' | '));
console.log('peek:', peekCommentTotal('告白气球', '周杰伦', 'qq'), peekCommentTotal('告白气球', '周杰伦', 'netease'));
