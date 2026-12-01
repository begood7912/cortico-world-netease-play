import { commentTotal, commentCountLabel, commentSentence } from './src/comment.js';

const cases = [
  { label: '网易云 直接给 id', c: { title: '晴天', artist: '周杰伦', source: 'netease', songid: '186016' } },
  { label: '网易云 只有歌名', c: { title: '晴天', artist: '周杰伦', source: 'netease' } },
  { label: '酷狗', c: { title: '稻香', artist: '周杰伦', source: 'kugou' } },
  { label: 'QQ（songmid）', c: { title: '稻香', artist: '周杰伦', source: 'qq', songmid: '003aAYrm3GE0Ac' } },
  { label: 'QQ（songid）', c: { title: '晴天', artist: '周杰伦', source: 'qq', songid: '97773' } },
  { label: 'QQ 搜不到', c: { title: 'zzz不存在的歌zzz', artist: '无人', source: 'qq' } },
];

for (const { label, c } of cases) {
  const t0 = Date.now();
  const r = await commentTotal(c);
  const n = Number(r.total) || 0;
  console.log(`${label} -> ${Date.now() - t0}ms ok=${r.ok} n=${n} "${commentCountLabel(n)}" err=${r.error || '-'}`);
}

console.log('句子：', commentSentence({ artist: '周杰伦', title: '晴天', count: 410663 }));
