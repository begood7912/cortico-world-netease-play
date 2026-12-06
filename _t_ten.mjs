import { neteaseUrl } from './src/playlink.js';

const r = await neteaseUrl({}, '65326', 10000);
console.log('ok=' + r.ok, 'br=' + r.bitrate, 'tier=' + r.tier);
console.log('RAW=' + (r.rawUrl || ''));
console.log('URL=' + (r.url || ''));
if (!r.ok) process.exit(0);
for (const u of [r.rawUrl, r.url]) {
  if (!u) continue;
  try {
    const res = await fetch(u, {
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/', Range: 'bytes=0-1023' },
      signal: AbortSignal.timeout(10000),
    });
    const b = Buffer.from(await res.arrayBuffer());
    console.log('TEST', new URL(u).host, res.status, res.headers.get('content-type'), 'cr=' + res.headers.get('content-range'), 'bytes=' + b.length, 'head=' + b.slice(0, 4).toString('hex'));
  } catch (e) {
    console.log('TEST ERR', String(e && e.message));
  }
}
