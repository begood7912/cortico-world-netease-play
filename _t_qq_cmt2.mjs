/* 探测 QQ 评论：musicu.fcg 的 comment.CommentReadServer 系列。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const U = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const topid = Number(process.argv[2] || 1056945);

async function post(body) {
  const r = await fetch(U, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const t = await r.text();
  try { return { status: r.status, json: JSON.parse(t) }; } catch { return { status: r.status, text: t.slice(0, 300) }; }
}

const comm = { cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, platform: 'yqq.json', needNewCode: 1, uin: '0' };

for (const method of ['GetHotCommentList', 'GetCommentList']) {
  const body = {
    comm,
    req: { module: 'comment.CommentReadServer', method, param: { biztype: 1, topid, offset: 0, pageSize: 15, cmd: 6, reqtype: 1, lasthotcommentid: '' } },
  };
  console.log(`=== ${method}`);
  const r = await post(body);
  console.log(JSON.stringify(r).slice(0, 1400));
  const list = r.json && r.json.req && r.json.req.data && (r.json.req.data.hotlist || r.json.req.data.commentlist);
  if (list && list.length) {
    console.log('样例:', JSON.stringify(list[0]).slice(0, 500));
    console.log('条数:', list.length, 'total:', r.json.req.data.total || r.json.req.data.commenttotal);
  }
}
