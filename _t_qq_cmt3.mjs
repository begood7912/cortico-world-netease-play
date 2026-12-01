/* 多路探测 QQ 评论老接口 / 新接口。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const id = Number(process.argv[2] || 1056945);

async function get(url, referer) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer || 'https://y.qq.com/' }, signal: AbortSignal.timeout(9000) });
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch { /* 非 json */ }
    return { status: r.status, len: t.length, head: t.slice(0, 160), keys: j ? Object.keys(j).slice(0, 12) : null, code: j && (j.code ?? j.retcode ?? j.errno) };
  } catch (e) { return { err: String(e.message || e) }; }
}

const variants = [
  `https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_hot?g_tk=5381&format=json&topid=${id}&cmd=6&pagenum=0&pagesize=15&biztype=1&reqtype=2&cid=205360772&platform=yqq.json&needNewCode=0`,
  `http://c.y.qq.com/base/fcgi-bin/fcg_global_comment_hot?g_tk=5381&format=json&topid=${id}&cmd=6&pagenum=0&pagesize=15`,
  `https://u.y.qq.com/base/fcgi-bin/fcg_global_comment_hot?g_tk=5381&format=json&topid=${id}&cmd=6&pagenum=0&pagesize=15`,
  `https://c.y.qq.com/base/fcgi-bin/fcg_global_comment?g_tk=5381&format=json&topid=${id}&cmd=6&pagenum=0&pagesize=15`,
  `https://c.y.qq.com/qqmusic/fcgi-bin/comment_hot.fcg?topid=${id}&format=json`,
  `https://music.qq.com/portal/playlist_comment.php?topid=${id}`,
];
for (const v of variants) console.log(v.slice(0, 80), '->', JSON.stringify(await get(v)));

/* 试试 musicu 里 comment.CommentReadServer 带 biztype=1 但用 GetNewCommentList / 需要 uin */
const U = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
async function post(body, referer) {
  const r = await fetch(U, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: referer || 'https://y.qq.com/' }, body: JSON.stringify(body), signal: AbortSignal.timeout(9000) });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { /* */ }
  return { status: r.status, json: j || t.slice(0, 200) };
}
const comm1 = { cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, platform: 'yqq.json', needNewCode: 1, uin: '0' };
const comm2 = { ...comm1, uin: '104105' };
const tries = [
  { comm: comm1, req: { module: 'comment.CommentReadServer', method: 'GetHotCommentList', param: { biztype: 1, topid: String(id), offset: 0, pageSize: 15, cmd: 6 } } },
  { comm: comm2, req: { module: 'comment.CommentReadServer', method: 'GetHotCommentList', param: { biztype: 1, topid: String(id), offset: 0, pageSize: 15, cmd: 6 } } },
  { comm: comm1, req: { module: 'comment.CommentReadServer', method: 'GetCommentList', param: { biztype: 1, topid: String(id), pagenum: 0, pagesize: 15, cmd: 6, reqtype: 2 } } },
  { comm: comm1, req: { module: 'music.musicComment.CommentReadServer', method: 'GetHotCommentList', param: { biztype: 1, topid: String(id), offset: 0, pageSize: 15, cmd: 6 } } },
];
for (const body of tries) {
  const r = await post(body);
  console.log('musicu', body.req.module, body.req.method, body.comm.uin, '->', JSON.stringify(r).slice(0, 400));
}
