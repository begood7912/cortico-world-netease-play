/* 隐私：只看结构，不打印用户内容以外的信息 */
const API = 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json';
const HDR = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json',
};
const SID = '107192078';

async function call(method, extra = {}) {
  const body = {
    comm: { ct: 24, cv: 4747474 },
    req_0: {
      module: 'music.globalComment.CommentRead', method,
      param: { BizType: 1, BizId: SID, LastCommentSeqNo: '', PageSize: 10, PageNum: 0, HotType: 1, WithAirborne: 0, PicEnable: 1, ...extra },
    },
  };
  const r = await fetch(API, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
  return (await r.json()).req_0;
}

function shape(cl, tag) {
  if (!cl) return console.log(tag, 'null');
  const cs = cl.Comments || [];
  console.log(tag, JSON.stringify({
    ListType: cl.ListType, Total: cl.Total, HasMore: cl.HasMore, NextOffset: cl.NextOffset,
    ids: (cl.CommentIds || []).length, n: cs.length,
    likes: cs.map((c) => c.PraiseNum).slice(0, 4),
    times: cs.map((c) => c.PubTime).slice(0, 2),
  }));
  return cs;
}

const hot0 = await call('GetHotCommentList');
shape(hot0.data.CommentList, 'HOT p0  ');
shape(hot0.data.CommentList2, 'HOT cl2 ');
shape(hot0.data.CommentList3, 'HOT cl3 ');
console.log('extra:', JSON.stringify({ TotalCmNum: hot0.data.TotalCmNum, MaxShowPageNum: hot0.data.MaxShowPageNum, ShowMusicianTip: hot0.data.ShowMusicianTip, Abt: hot0.data.Abt }).slice(0, 200));

for (const extra of [{ PageNum: 1 }, { PageNum: 2 }, { PageSize: 50 }, { PageSize: 50, PageNum: 1 }, { PageNum: 5 }]) {
  const r = await call('GetHotCommentList', extra);
  const cs = shape(r.data && r.data.CommentList, `HOT ${JSON.stringify(extra)}`);
  if (cs) console.log('    first:', String(cs[0] && cs[0].Content).slice(0, 20), '| likes', cs[0] && cs[0].PraiseNum);
}

const newr = await call('GetNewCommentList');
shape(newr.data.CommentList, 'NEW p0  ');
shape(newr.data.CommentList2, 'NEW cl2 ');
const n2 = await call('GetNewCommentList', { PageNum: 1 });
const cs2 = shape(n2.data.CommentList, 'NEW p1  ');

/* 热评是否同一首歌跨页去重：比对 CmId */
const p0 = (await call('GetHotCommentList', { PageSize: 25 })).data.CommentList.Comments.map((c) => c.CmId);
const p1 = (await call('GetHotCommentList', { PageSize: 25, PageNum: 1 })).data.CommentList.Comments.map((c) => c.CmId);
const overlap = p0.filter((x) => p1.includes(x)).length;
console.log('hot page0/page1 交叠 =', overlap, '| p0 首条 CmId', p0[0], 'p1 首条', p1[0]);
