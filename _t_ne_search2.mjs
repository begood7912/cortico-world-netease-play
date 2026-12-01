const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const q = encodeURIComponent('告白气球 周杰伦');
const res = await fetch(`https://music.163.com/api/search/get/web?s=${q}&type=1&offset=0&limit=10`, {
  headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Accept: 'application/json' },
});
const j = await res.json();
const list = (j && j.result && (j.result.songs || j.result.list)) || [];
console.log('n=', list.length);
for (const s of list) console.log(s.id, '|', s.name, '|', (s.artists || s.ar || []).map((a) => a.name).join('/'));
