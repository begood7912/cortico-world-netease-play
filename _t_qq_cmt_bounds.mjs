const API = 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json';
const HDR = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json',
};
async function hot(extra = {}) {
  const body = {
    comm: { ct: 24, cv: 4747474 },
    req_0: { module: 'music.globalComment.CommentRead', method: 'GetHotCommentList',
      param: { BizType: 1, BizId: '107192078', LastCommentSeqNo: '', PageSize: 25, PageNum: 0, HotType: 1, WithAirborne: 0, PicEnable: 1, ...extra } },
  };
  const r = await fetch(API, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
  const j = (await r.json()).req_0;
  const cl = (j.data && j.data.CommentList) || {};
  return { code: j.code, n: (cl.Comments || []).length, total: cl.Total, more: cl.HasMore, likes: (cl.Comments || []).map((c) => c.PraiseNum).slice(0, 3) };
}
for (const extra of [{ PageSize: 1 }, { PageSize: 20 }, { PageSize: 25 }, { PageSize: 26 }, { PageSize: 30 }, { HotType: 0 }, { HotType: 1 }, { HotType: 3 }]) {
  console.log(JSON.stringify(extra), '->', JSON.stringify(await hot(extra)));
}
/* 最后一页：3964/25 = 158.56 → PageNum 158 是最后一页（下标从 0） */
for (const p of [157, 158, 159]) {
  console.log('PageNum', p, '->', JSON.stringify(await hot({ PageNum: p })));
}
