import { neteaseUrl } from './src/playlink.js';

const r = await neteaseUrl({}, '1321617438', 10000);
if (!r.ok) { console.log('fail', r.error); process.exit(0); }
const u = r.url;
const H = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/' };

// 长连接：模拟 mpv 的整段下载
const t0 = Date.now();
const long = fetch(u, { headers: H });
let longBytes = 0;
let longDone = false;
const longP = (async () => {
  const res = await long;
  console.log('long status', res.status, 'cl', res.headers.get('content-length'));
  try {
    for await (const c of res.body) {
      longBytes += c.length;
      if (longBytes % 100000 === 0) process.stdout.write('.');
    }
    longDone = true;
  } catch (e) {
    console.log('\nlong body error', String(e.message));
  }
})();

await new Promise((s) => setTimeout(s, 700));
// 并发一个短 Range（模拟验活）
const sres = await fetch(u, { headers: { ...H, Range: 'bytes=0-3' }, signal: AbortSignal.timeout(5000) });
const sb = Buffer.from(await sres.arrayBuffer());
console.log('\nshort', sres.status, sb.length, 'bytes');

await longP;
console.log('\nlong got', longBytes, 'done=' + longDone, 'ms=' + (Date.now() - t0));
