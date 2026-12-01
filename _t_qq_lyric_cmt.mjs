/* 探测 QQ 歌词 / 评论接口（匿名能不能读、字段长什么样）。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const H = { 'User-Agent': UA, Referer: 'https://y.qq.com/' };

async function j(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { ...H, ...(init.headers || {}) }, signal: AbortSignal.timeout(10000) });
  const t = await r.text();
  try { return { status: r.status, json: JSON.parse(t) }; } catch { return { status: r.status, text: t.slice(0, 300) }; }
}

const mid = process.argv[2] || '003OUlho2HcRHC'; // 巷口？
const id = process.argv[3] || '';

console.log('=== 歌词 fcg_query_lyric_new (nobase64) ===');
console.log(JSON.stringify(await j(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${mid}&format=json&nobase64=1&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`)).slice(0, 900));

console.log('\n=== 歌词 fcg_query_lyric_new (base64) ===');
const b = await j(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${mid}&format=json&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`);
const code = b.json && (b.json.lyric || b.json.retcode);
console.log(JSON.stringify({ retcode: b.json && b.json.retcode, hasLyric: Boolean(code) }).slice(0, 200));
if (b.json && b.json.lyric) {
  const txt = Buffer.from(b.json.lyric, 'base64').toString('utf8');
  console.log('decoded head:', JSON.stringify(txt.slice(0, 200)));
}

if (id) {
  console.log('\n=== 评论 hot (topid=songid) ===');
  const u = `https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_hot?g_tk=5381&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&cid=205360772&reqtype=2&biztype=1&topid=${id}&cmd=6&needmusiccrit=0&pagenum=0&pagesize=15`;
  const r = await j(u);
  console.log(JSON.stringify(r).slice(0, 1200));
  console.log('\n=== 评论 new ===');
  const u2 = `https://c.y.qq.com/base/fcgi-bin/fcg_global_comment?g_tk=5381&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&cid=205360772&reqtype=2&biztype=1&topid=${id}&cmd=6&needmusiccrit=0&pagenum=0&pagesize=15`;
  console.log(JSON.stringify(await j(u2)).slice(0, 900));
}
