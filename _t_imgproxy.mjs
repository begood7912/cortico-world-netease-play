const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const REF = (h) => (/126\.net$/i.test(h) ? 'https://music.163.com/'
  : /kugou\.com$/i.test(h) ? 'https://www.kugou.com/' : 'https://y.qq.com/');

const urls = [
  'https://p2.music.126.net/Pzxy6py26NgNmhJjYMf2RQ==/109951169724216323.jpg',
  'https://imge.kugou.com/stdmusic/240/20261127/20261127150355779040.jpg',
  'https://y.gtimg.cn/music/photo_new/T002R300x300M000000TuW8h0AH2n4.jpg',
];
for (const u of urls) {
  const t0 = Date.now();
  try {
    const h = new URL(u).hostname;
    const r = await fetch(u, {
      headers: { 'User-Agent': UA, Referer: REF(h), Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    const ct = r.headers.get('content-type') || '';
    const len = (await r.arrayBuffer()).byteLength;
    console.log(`${r.status} ${ct} ${len}B ${Date.now() - t0}ms ${h}`);
  } catch (e) {
    console.log('ERR', h, e && e.message);
  }
}
