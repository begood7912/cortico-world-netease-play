import { neteaseUrl } from './src/playlink.js';

const id = process.argv[2] || '1321617438';
const r = await neteaseUrl({}, id, 10000);
if (!r.ok) { console.log('resolve fail', r.error); process.exit(0); }
console.log('host=' + new URL(r.url).host, 'tier=' + r.tier, 'br=' + r.bitrate, 'bytes=' + r.bytes);

async function full(u) {
  const t0 = Date.now();
  const res = await fetch(u, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/' },
    signal: AbortSignal.timeout(25000),
  });
  let n = 0;
  for await (const chunk of res.body) n += chunk.length;
  return { status: res.status, cl: res.headers.get('content-length'), got: n, ms: Date.now() - t0 };
}

console.log('raw GET:', JSON.stringify(await full(r.url)));
for (const h of ['m10', 'm702', 'm8']) {
  const u = r.url.replace(/\/\/m\d+\.music\.126\.net\//, `//${h}.music.126.net/`);
  try { console.log(h + ' GET:', JSON.stringify(await full(u))); } catch (e) { console.log(h, 'ERR', String(e.message)); }
}
