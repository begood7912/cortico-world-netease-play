const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const id = 107192078;
const paths = [
  "https://c6.y.qq.com/base/fcgi-bin/fcg_global_comment_hot",
  "https://c6.y.qq.com/base/fcgi-bin/fcg_global_comment",
  "https://u6.y.qq.com/base/fcgi-bin/fcg_global_comment_hot",
  "https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_hot",
];
const qs = `?g_tk=5381&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&cid=205360772&reqtype=2&biztype=1&topid=${id}&cmd=6&needmusiccrit=0&pagenum=0&pagesize=15`;
for (const p of paths) {
  try {
    const r = await fetch(p + qs, { headers: { "User-Agent": UA, Referer: "https://y.qq.com/" } });
    const t = await r.text();
    console.log(p, r.status, t.slice(0, 220).replace(/\s+/g, " "));
  } catch (e) { console.log(p, "ERR", String(e.message)); }
}
