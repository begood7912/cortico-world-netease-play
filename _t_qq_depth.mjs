/** 0.2.73 探针：QQ 榜单到底能给多少首（翻到空为止），确认「取 300，没有就取完」。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const API = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg';

async function page(topid, begin, num) {
  const q = `topid=${topid}&format=json&page=detail&type=top&song_begin=${begin}&song_num=${num}&tpl=3`;
  const r = await fetch(`${API}?${q}`, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(15000) });
  const j = await r.json();
  const list = (j && j.songlist) || [];
  return { total: Number(j && j.total_song_num) || 0, n: list.length };
}

for (const [id, name] of [['26', '热歌榜'], ['62', '飙升榜'], ['60', '抖音热歌榜']]) {
  const out = [];
  for (let b = 0; b < 400; b += 50) {
    const r = await page(id, b, 50);
    out.push(`begin=${b}→${r.n}`);
    if (r.n === 0) break;
    if (b === 0) out.push(`total=${r.total}`);
  }
  console.log(`${id} ${name}: ${out.join(' | ')}`);
}
