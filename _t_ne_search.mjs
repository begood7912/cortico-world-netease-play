const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
async function api(path, init) {
  const res = await fetch('https://music.163.com' + path, {
    ...init,
    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Accept: 'application/json', ...(init && init.headers) },
  });
  return res.json();
}
const q = encodeURIComponent('告白气球 周杰伦');
const j = await api('/api/cloudsearch/pc', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `s=${q}&type=1&offset=0&limit=10` });
const songs = (j && j.result && j.result.songs) || [];
for (const s of songs) {
  console.log(s.id, '|', s.name, '|', (s.artists || s.ar || []).map((a) => a.name).join('/'));
}
const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
for (const s of songs.slice(0, 6)) {
  const cj = await api(`/api/v1/resource/comments/R_SO_4_${s.id}?limit=1&offset=0`);
  console.log('total', cj.total, '<-', s.name, (s.artists || s.ar || []).map((a) => a.name).join('/'), 'nameHit', norm(s.name) === norm('告白气球'));
}
