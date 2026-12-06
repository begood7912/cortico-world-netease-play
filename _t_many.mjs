import { neteaseUrl } from './src/playlink.js';

const res = await fetch('http://127.0.0.1:58123/api/invoke', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ panel: 'rank', method: 'snapshot', args: [{ rankTracks: 200 }] }),
});
const snap = await res.json();
const list = (snap.tracksByListen || [])
  .filter((t) => /^\d{4,}$/.test(String(t.songId || '')) && (t.clients || []).includes('netease-client'))
  .slice(0, 8);

console.log('candidates:', list.length);
for (const t of list) {
  const r = await neteaseUrl({}, t.songId, 10000);
  if (!r.ok) {
    console.log(`- ${t.title}/${t.artist} id=${t.songId} RESOLVE-FAIL ${r.error}`);
    continue;
  }
  const host = new URL(r.url).host;
  const signed = /[?&]vuutv=/.test(r.url);
  try {
    const g = await fetch(r.url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/', Range: 'bytes=0-1023' },
      signal: AbortSignal.timeout(12000),
    });
    const b = Buffer.from(await g.arrayBuffer());
    const ok = g.status === 206 && b.slice(0, 4).toString('hex') === '49443303';
    console.log(`- ${t.title}/${t.artist} id=${t.songId} host=${host} signed=${signed} status=${g.status} bytes=${b.length} ${ok ? 'PLAYABLE' : 'BAD'}`);
  } catch (e) {
    console.log(`- ${t.title}/${t.artist} id=${t.songId} GET-ERR ${String(e && e.message)}`);
  }
}
