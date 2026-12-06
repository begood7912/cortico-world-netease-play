import { neteaseUrl } from './src/playlink.js';

const ids = ['1321617438', '2097443876', '254574'];
const hosts = ['m10', 'm701', 'm702', 'm703', 'm801', 'm802', 'm803', 'm8', 'm704', 'm804', 'm7'];

for (const id of ids) {
  const r = await neteaseUrl({}, id, 10000);
  if (!r.ok) { console.log(id, 'fail', r.error); continue; }
  const orig = new URL(r.url).host;
  const line = [];
  for (const h of hosts) {
    const t = new URL(r.url);
    t.host = `${h}.music.126.net`;
    try {
      const g = await fetch(t, {
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/', Range: 'bytes=0-1023' },
        signal: AbortSignal.timeout(8000),
      });
      const b = Buffer.from(await g.arrayBuffer());
      const isMp3 = /audio\/mpeg/.test(g.headers.get('content-type') || '') && g.status === 206;
      line.push(`${h}:${g.status}${isMp3 ? '/mp3' : ''}`);
    } catch {
      line.push(`${h}:ERR`);
    }
  }
  console.log(`id=${id} orig=${orig} | ${line.join(' ')}`);
}
