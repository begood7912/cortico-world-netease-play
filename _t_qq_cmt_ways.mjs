/* 探针：QQ 评论「热评 / 近期（最新）」到底是哪两个入口。
   BizId 用告白气球数字 songid 107192078。 */
const API = 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const HDR = { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json' };
const SID = '107192078';

async function call(method, extra = {}, module = 'music.globalComment.CommentRead') {
  const param = {
    BizType: 1, BizId: SID, LastCommentSeqNo: '', PageSize: 10, PageNum: 0,
    HotType: 1, WithAirborne: 0, PicEnable: 1, ...extra,
  };
  const body = { comm: { ct: 24, cv: 4747474 }, req_0: { module, method, param } };
  try {
    const r = await fetch(API, { method: 'POST', headers: HDR, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    const r0 = j.req_0 || {};
    const cl = (r0.data && r0.data.CommentList) || null;
    const cs = (cl && cl.Comments) || [];
    const times = cs.map((c) => c.PubTime);
    return {
      http: r.status, code: r0.code, sub: r0.subcode, msg: r0.msg || r0.tips || '',
      total: cl ? cl.Total : null, hasMore: cl ? cl.HasMore : null,
      n: cs.length, topLikes: cs.map((c) => c.PraiseNum).slice(0, 5),
      times: times.slice(0, 3), newest: Math.max(...times, 0), oldest: times.length ? Math.min(...times) : 0,
      sample: cs[0] ? String(cs[0].Content).slice(0, 26) : String(r0.data || r0.code).slice(0, 60),
    };
  } catch (e) {
    return { err: String(e.message || e) };
  }
}

const cases = [
  ['GetHotCommentList', {}],
  ['GetCommentList', {}],
  ['GetCommentList', { HotType: 0 }],
  ['GetAllCommentList', {}],
  ['GetNewCommentList', {}],
  ['GetRecentCommentList', {}],
  ['GetLatestCommentList', {}],
  ['GetCommentList', { SortType: 1 }],
  ['GetCommentList', { SortType: 2 }],
  ['GetHotCommentList', { HotType: 2 }],
];

for (const [m, extra] of cases) {
  const r = await call(m, extra);
  console.log(`${m} ${JSON.stringify(extra)} ->`, JSON.stringify(r).slice(0, 320));
}

/* 看看 data 里除 CommentList 还有没有别的键，也许两个接口放一起 */
const dump = await (async () => {
  const body = { comm: { ct: 24, cv: 4747474 }, req_0: { module: 'music.globalComment.CommentRead', method: 'GetHotCommentList', param: { BizType: 1, BizId: SID, LastCommentSeqNo: '', PageSize: 5, PageNum: 0, HotType: 1, WithAirborne: 0, PicEnable: 1 } } };
  const r = await fetch(API, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
  const j = await r.json();
  console.log('data keys =', Object.keys(j.req_0.data));
  console.log('CommentList keys =', Object.keys(j.req_0.data.CommentList));
})();
