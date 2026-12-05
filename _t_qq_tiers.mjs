/** 扩样 + 扩档：多拿几首免费歌，外加一批可能的高码率前缀，看有没有漏网的档位。 */
import { qqFetchLogin, qqCookieHeader, qqGtk, qqGuid } from './src/qqpanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }
const uin = cfg.qqUin, guid = cfg.qqGuid;

async function vkey(mid, filename) {
  const body = { comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { filename: [filename], guid, songmid: [mid], songtype: [0], uin, loginflag: 1, platform: '20' } } };
  const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
    method: 'POST',
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json', Cookie: qqCookieHeader(cfg) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const d = ((await r.json()).req_0 || {}).data || {};
  return ((d.midurlinfo || [])[0] || {}).purl || '';
}

/* 2026-12-05：老接口 client_search_cp 已整条 500，改用生产同款 search_for_qq_cp。
   新接口给扁结构：pay.payplay（0 免费 / 1 会员）+ 顶层 size128/size320/sizeflac/sizeape/sizeogg，
   没有 media_mid（生产也拿 songmid 顶）。 */
const SEARCH_API = 'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp';

async function search(kw, n = 12) {
  const r = await fetch(`${SEARCH_API}?p=1&n=${n}&w=${encodeURIComponent(kw)}&format=json&cr=1&new_json=1&platform=yqq.json`, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error(`搜索接口 HTTP ${r.status}`);
  return ((((await r.json()).data || {}).song || {}).list || []);
}

/* 1) 找几首免费歌（payplay=0 且不是会员歌）扩样本 */
const kws = ['小情歌 苏打绿', '平凡之路 朴树', '成都 赵雷', '起风了 买辣椒也用券', '漠河舞厅 柳爽', '孤勇者 陈奕迅'];
const freeList = [];
for (const kw of kws) {
  const list = await search(kw, 6);
  const s = list.find((x) => Number(x.pay && x.pay.payplay) === 0 && Number(x.size128) > 0);
  if (s) freeList.push({
    name: s.songname,
    singer: ((s.singer || [])[0] || {}).name || '',
    mid: s.songmid,
    media: s.songmid,
    sec: Number(s.interval) || 0,
    sz: { size_128: Number(s.size128) || 0, size_320: Number(s.size320) || 0, size_flac: Number(s.sizeflac) || 0 },
  });
}
// 加上已确认的巷口
freeList.unshift({ name: '巷口', singer: '梓渝', mid: '004N1WI313yVZh', media: '004N1WI313yVZh', sec: 231, sz: { size_128: 3712919, size_320: 9282016, size_flac: 49081212 } });

const TIERS = [
  ['M500', '.mp3', '128k'], ['M800', '.mp3', '320k'], ['M900', '.mp3', '320k?'],
  ['C400', '.m4a', 'aac96'], ['C600', '.m4a', 'aac192'], ['C800', '.m4a', 'aac?'],
  ['O400', '.ogg', 'ogg96'], ['O600', '.ogg', 'ogg192'], ['O800', '.ogg', 'ogg?'],
  ['F000', '.flac', 'SD 无损'], ['A000', '.ape', 'APE'], ['RS01', '.flac', '旧高码'],
  ['HR00', '.flac', 'Hi-Res'], ['HS00', '.flac', 'Hi-Res?'], ['TL00', '.flac', '臻品?'], ['AD00', '.flac', '杜比?'],
];

console.log('===== 免费歌（非会员账号）· 逐档实测 =====');
const header = ['歌曲'.padEnd(16)].concat(TIERS.map((t) => t[2].padStart(8)));
console.log(header.join(''));
for (const s of freeList.slice(0, 6)) {
  const cells = [];
  for (const [p, ext, label] of TIERS) {
    const ok = await vkey(s.mid, `${p}${s.media}${ext}`);
    cells.push((ok ? '✔' : '✘').padStart(8));
  }
  const tag = Number(s.sz && s.sz.size_128) ? '' : '';  console.log((`${s.name}·${s.singer}`).slice(0, 16).padEnd(16) + cells.join(''));
}

console.log('\n===== 会员歌 晴天 · 逐档实测 =====');
const vipCells = [];
for (const [p, ext, label] of TIERS) {
  const ok = await vkey('0039MnYb0qxYhV', `${p}003Qui1q2u1Zho${ext}`);
  vipCells.push((ok ? '✔' : '✘').padStart(8));
}
console.log('晴天·周杰伦'.padEnd(16) + vipCells.join(''));
console.log('\n档位列: ' + TIERS.map((t) => t[2]).join(' / '));
