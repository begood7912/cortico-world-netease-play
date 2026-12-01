/** 看 QQ 歌曲页 HTML 里有没有现成的「精彩评论」正文（服务端渲染）。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const MID = process.argv[2] || '003OUlho2HcRHC';
const SID = process.argv[3] || '107192078';

const urls = [
  `https://y.qq.com/n/ryqq/songDetail/${MID}`,
  `https://y.qq.com/n/ryqq_v2/songDetail/${MID}`,
  `https://y.qq.com/m/detail/song.html?songid=${SID}`,
  `https://i.y.qq.com/v8/playsong.html?songmid=${MID}`,
  `https://y.qq.com/m/ryqq/songDetail/${MID}`,
];

for (const u of urls) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' }, redirect: 'follow', signal: AbortSignal.timeout(12000) });
    const t = await r.text();
    const marks = ['精彩评论', '评论(', 'comment', 'nick', 'likedCount'].map((k) => `${k}:${t.indexOf(k)}`);
    console.log(r.status, u, t.length, marks.join(' '));
    const at = t.indexOf('精彩评论');
    if (at > 0) console.log('   片段:', t.slice(at - 200, at + 900).replace(/\s+/g, ' ').slice(0, 1100));
  } catch (e) { console.log('ERR', u, String(e.message)); }
}
