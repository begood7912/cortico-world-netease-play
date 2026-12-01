const body = JSON.stringify({
  comm: { ct: 24, cv: 4747474 },
  req_0: {
    module: 'music.globalComment.CommentRead', method: 'GetHotCommentList',
    param: { BizType: 1, BizId: '107192078', LastCommentSeqNo: '', PageSize: 25, PageNum: 0, HotType: 1, WithAirborne: 0, PicEnable: 1 },
  },
});
const r = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg?format=json', {
  method: 'POST',
  headers: { 'User-Agent': 'Mozilla/5.0 Chrome/158', Referer: 'https://y.qq.com/', 'Content-Type': 'application/json' },
  body,
});
const j = await r.json();
const cs = j.req_0.data.CommentList.Comments;
const withPic = cs.filter((c) => c.Pic);
console.log('n=', cs.length, 'withPic=', withPic.length);
for (const c of withPic) {
  console.log('Pic=', JSON.stringify(c.Pic).slice(0, 200));
  console.log('PdStatic=', JSON.stringify(c.PdStaticPic).slice(0, 200));
  console.log('PdDynamic=', JSON.stringify(c.PdDynamicPic).slice(0, 200));
}
const urls = JSON.stringify(cs).match(/https?:\/\/[^"]{0,80}/g) || [];
console.log('urls=', [...new Set(urls)].slice(0, 6));
