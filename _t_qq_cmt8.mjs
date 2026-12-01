/* 先拿到这首歌真正的数字 songid，再用它试评论接口；同时试 musics.fcg 免签是否可行。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const H = { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: 'https://y.qq.com/' };
const mid = process.argv[2] || '003OUlho2HcRHC';
const comm = { ct: 24, cv: 0, format: 'json', uin: '104105', platform: 'yqq.json', needNewCode: 0 };

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { /* */ }
  return j || { raw: t.slice(0, 200) };
}

const d1 = await post('https://u.y.qq.com/cgi-bin/musicu.fcg', {
  comm,
  s: { module: 'music.pf_song_detail_svr', method: 'get_song_detail', param: { song_mid: mid } },
});
const track = d1 && d1.s && d1.s.data && d1.s.data.track_info;
console.log('songid =', track && track.id, '| name =', track && track.name, '| mid =', track && track.mid);

const id = track && track.id;
if (!id) { console.log(JSON.stringify(d1).slice(0, 500)); process.exit(0); }

const bodies = [
  ['musicu GetHotCommentList', 'https://u.y.qq.com/cgi-bin/musicu.fcg', {
    comm,
    req: { module: 'comment.CommentReadServer', method: 'GetHotCommentList', param: { biztype: 1, topid: id, offset: 0, pageSize: 15, cmd: 6, reqtype: 1, lasthotcommentid: '', extdata: '{}' } },
  }],
  ['musicu GetCommentList', 'https://u.y.qq.com/cgi-bin/musicu.fcg', {
    comm,
    req: { module: 'comment.CommentReadServer', method: 'GetCommentList', param: { biztype: 1, topid: id, offset: 0, pageSize: 15, cmd: 6, reqtype: 2, extdata: '{}' } },
  }],
  ['musics 免签', 'https://u6.y.qq.com/cgi-bin/musics.fcg?encoding=ag-1', {
    comm,
    req: { module: 'comment.CommentReadServer', method: 'GetHotCommentList', param: { biztype: 1, topid: id, offset: 0, pageSize: 15, cmd: 6, reqtype: 1, lasthotcommentid: '', extdata: '{}' } },
  }],
];

for (const [name, url, body] of bodies) {
  const j = await post(url, body);
  const req = j && j.req;
  console.log(`=== ${name} ->`, JSON.stringify(req ? { code: req.code, sub: req.subcode, dataKeys: req.data ? Object.keys(req.data) : null } : j).slice(0, 300));
  const list = req && req.data && (req.data.hotlist || req.data.commentlist);
  if (list && list.length) {
    console.log('  条数', list.length, 'total', req.data.total || req.data.commenttotal);
    console.log('  样例', JSON.stringify(list[0]).slice(0, 400));
  }
}
