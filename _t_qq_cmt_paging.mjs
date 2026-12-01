const API = 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json';
const HDR = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json',
};
async function call(method, extra = {}) {
  const body = {
    comm: { ct: 24, cv: 4747474 },
    req_0: { module: 'music.globalComment.CommentRead', method,
      param: { BizType: 1, BizId: '107192078', LastCommentSeqNo: '', PageSize: 25, PageNum: 0, HotType: 1, WithAirborne: 0, PicEnable: 1, ...extra } },
  };
  const r = await fetch(API, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
  const j = (await r.json()).req_0;
  return (j.data && j.data.CommentList) || {};
}
const p0 = await call('GetNewCommentList');
const seq = p0.Comments[p0.Comments.length - 1].SeqNo;
console.log('最新 p0', p0.Comments.length, '首条时间', p0.Comments[0].PubTime, '尾 SeqNo', seq);
const p1 = await call('GetNewCommentList', { LastCommentSeqNo: seq });
console.log('用 LastCommentSeqNo 翻页 ->', p1.Comments.length, '首条时间', p1.Comments[0] && p1.Comments[0].PubTime, '与 p0 首条相同?', p1.Comments[0] && p1.Comments[0].PubTime === p0.Comments[0].PubTime);
const p2 = await call('GetNewCommentList', { LastCommentSeqNo: String(seq), PageNum: 1 });
console.log('带 PageNum=1 同时给 seq ->', p2.Comments.length, '首条时间', p2.Comments[0] && p2.Comments[0].PubTime);
/* 热评也试一下 LastCommentSeqNo 是否影响（应该不影响，用 PageNum） */
const h0 = await call('GetHotCommentList');
const hSeq = h0.Comments[h0.Comments.length - 1].SeqNo;
const h1 = await call('GetHotCommentList', { LastCommentSeqNo: hSeq });
console.log('热评给 LastCommentSeqNo ->', h1.Comments[0] === h0.Comments[0] ? '仍是第0页（该参数对热评无效）' : '换了内容');
