const API = 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json';
const HDR = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json',
};

async function call(method, sid, extra = {}) {
  const body = {
    comm: { ct: 24, cv: 4747474 },
    req_0: {
      module: 'music.globalComment.CommentRead', method,
      param: { BizType: 1, BizId: String(sid), LastCommentSeqNo: '', PageSize: 25, PageNum: 0, HotType: 1, WithAirborne: 0, PicEnable: 1, ...extra },
    },
  };
  const r = await fetch(API, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
  return (await r.json()).req_0;
}

const sid = '107192078';
const hot = (await call('GetHotCommentList', sid)).data;
const cl2 = (hot.CommentList2 && hot.CommentList2.Comments) || [];
const hotIds = new Set((hot.CommentList.Comments || []).map((c) => c.CmId));
/* 再多拿两页，看 cl2 是不是热评里的子集 */
for (const p of [1, 2, 3]) {
  const r = (await call('GetHotCommentList', sid, { PageNum: p })).data;
  (r.CommentList.Comments || []).forEach((c) => hotIds.add(c.CmId));
}
console.log('热评池已取', hotIds.size, '条；cl2 =', cl2.length, '条');
cl2.forEach((c, i) => {
  console.log(` cl2[${i}]`, '赞', c.PraiseNum, '时间', new Date(c.PubTime * 1000).toISOString().slice(0, 10),
    '在热评里?', hotIds.has(c.CmId), '|', String(c.Content).replace(/\s+/g, ' ').slice(0, 30));
});
const seq2 = new Set(cl2.map((c) => c.SeqNo));
const seqHot = new Set((hot.CommentList.Comments || []).map((c) => c.SeqNo));
console.log('cl2 的 SeqNo 落在热评页 0 里?', [...seq2].map((s) => seqHot.has(s)));

/* 其他歌的条数对照 */
for (const [name, id] of [['晴天', '97773'], ['稻香', '449205'], ['巷口', '']]) {
  if (!id) continue;
  const h = await call('GetHotCommentList', id);
  const n = await call('GetNewCommentList', id);
  console.log(name, '热评 Total=', h.data && h.data.CommentList.Total, ' 最新 Total=', n.data && n.data.CommentList.Total, ' 页面总量 TotalCmNum=', h.data && h.data.TotalCmNum);
}
