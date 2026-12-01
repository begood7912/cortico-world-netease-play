const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const H = { "Content-Type": "application/json", "User-Agent": UA, Referer: "https://y.qq.com/" };
const comm = { ct: 24, cv: 0, format: "json", uin: "104105", platform: "yqq.json", needNewCode: 0 };
const body = { comm, req: { module: "comment.CommentReadServer", method: "GetHotCommentList", param: { biztype: 1, topid: 107192078, offset: 0, pageSize: 15, cmd: 6, reqtype: 1, lasthotcommentid: "", extdata: "{}" } } };
for (const url of ["https://u6.y.qq.com/cgi-bin/musics.fcg", "https://u.y.qq.com/cgi-bin/musics.fcg", "https://u6.y.qq.com/cgi-bin/musicu.fcg"]) {
  try {
    const r = await fetch(url, { method: "POST", headers: H, body: JSON.stringify(body) });
    const t = await r.text();
    console.log(url, r.status, t.slice(0, 300).replace(/[\u0000-\u001f]/g, "."));
  } catch (e) { console.log(url, "ERR", String(e.message)); }
}
