/** 0.2.87 自测：search 页路由 + 三栏点播参数能否被 playspec 认下 */
import { panelInvoke } from './src/panel.js';
import { deriveSong } from './src/playspec.js';

const cfg = {};
const saved = [];
const ctx = { persist: (patch) => { saved.push(patch); } };

const q = await panelInvoke(cfg, 'search', 'query', [{ kw: '雪霁天光', page: 1 }], ctx, null);
console.log('query ok=', q.ok, 'mode=', q.mode, 'cols=', Object.keys(q.cols).join(','));
for (const c of ['netease', 'kugou', 'qq']) {
  const col = q.cols[c];
  console.log(`  ${c}: ok=${col.ok} n=${col.list.length} total=${col.total} first=${col.list[0] && col.list[0].name}`);
}

const bad = await panelInvoke(cfg, 'search', 'query', [{ kw: '' }], ctx, null);
console.log('empty kw ->', JSON.stringify({ ok: bad.ok, error: bad.error }));

console.log('history 初值 ->', JSON.stringify(await panelInvoke(cfg, 'search', 'history', [{}], ctx, null)));
for (const w of ['雪霁天光', '晴天', '周杰伦', '晴天']) {
  const h = await panelInvoke(cfg, 'search', 'histPush', [{ kw: w }], ctx, null);
  console.log(' histPush', w, '->', h.list.join(' | '));
}
console.log('落盘过的 patch：', JSON.stringify(saved));
console.log('histClear ->', JSON.stringify(await panelInvoke(cfg, 'search', 'histClear', [{}], ctx, null)));
console.log('未知方法 ->', JSON.stringify(await panelInvoke(cfg, 'search', 'nope', [{}], ctx, null)));

/* 点播：前端 playArgsOf 的形状 —— ID 直传，三个后端各自认自己的键 */
const cases = [
  ['netease', { id: '3462123090' }],
  ['kugou', { hash: 'FDFEDF474F5EF6AAA15FACB914D44231', albumId: '123', mixSongId: '456' }],
  ['qq', { songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho' }],
];
for (const [src, ids] of cases) {
  const spec = deriveSong({ title: '雪霁天光', artist: '世界之外', source: src, ...ids });
  console.log(`derive ${src}:`, JSON.stringify(spec));
}
