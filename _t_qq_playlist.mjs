/* 一次性探测：QQ 音乐「自建歌单」能不能读出来，歌能不能交给客户端放。
   用法：node _t_qq_playlist.mjs [--play]   --play 时挑歌单里第一首交给 QQ 客户端并读回状态 */
import { readFileSync } from 'node:fs';
import { qqCookieHeader } from './src/qqpanel.js';
import { qqPlaySongid, qqState, qqExe } from './src/qqclient.js';

const CFG = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const W = (CFG.worlds || {})['netease-play'] || {};
const UIN = String(W.qqUin || '');
const COOKIE = qqCookieHeader(W);
const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Referer: 'https://y.qq.com/',
  Cookie: COOKIE,
};

const t0 = () => Date.now();
async function get(url, label) {
  const s = t0();
  try {
    const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(8000) });
    const txt = await r.text();
    let j = null;
    try { j = JSON.parse(txt); } catch { /* 非 JSON */ }
    return { ok: r.ok, ms: t0() - s, status: r.status, j, txt: j ? '' : txt.slice(0, 160), label };
  } catch (e) {
    return { ok: false, ms: t0() - s, err: String(e && e.message || e), label };
  }
}

const digits = (v, n = 4) => (/^\d{4,}$/.test(String(v || '')) ? String(v) : '');

/* ---- 1. 找「我创建的 / 我收藏的」歌单列表 ---- */
const LISTS = [
  // 网页端老接口：我创建的歌单
  `https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostuin=${UIN}&sin=0&size=200&format=json`,
  // 网页端老接口：我的歌单（reqtype 3=创建 2=收藏）
  `https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_music.fcg?ct=24&cid=205360956&userid=${UIN}&reqtype=3&sorttype=5&sin=0&ein=200&format=json`,
];

for (const url of LISTS) {
  const r = await get(url, 'list');
  console.log(`\n[list] ${url.slice(0, 96)}…`);
  console.log(`  http=${r.status || '-'} ok=${r.ok} ${r.ms}ms ${r.err || ''}`);
  if (!r.j) { console.log('  body:', r.txt); continue; }
  const j = r.j;
  const code = j.code ?? j.data?.code ?? j.req?.code;
  const diss = j.data?.disslist || j.data?.list || j.disslist || [];
  console.log(`  code=${code} msg=${JSON.stringify(j.msg || j.data?.msg || '')} 歌单数=${diss.length}`);
  const show = (x) => ({
    dirid: x.dirid ?? x.dissid ?? x.disstid,
    name: x.dissname ?? x.name ?? x.diss_name,
    num: x.songcount ?? x.song_count ?? x.listennum,
    type: x.diss_attr ?? x.type,
  });
  if (diss.length) {
    console.log('  前几个：');
    diss.slice(0, 8).forEach((x) => console.log('   ', JSON.stringify(show(x))));
  } else {
    console.log('  顶层键:', Object.keys(j).join(','));
    console.log('  data 键:', Object.keys(j.data || {}).join(','));
  }
}

/* ---- 2. 取某个歌单的详情（歌名/songmid/songid）---- */
const arg = process.argv.find((a) => /^--dir=\d+/.test(a));
const DIRID = arg ? arg.split('=')[1] : '';
if (DIRID) {
  const url = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=${DIRID}&format=json`;
  const r = await get(url, 'detail');
  console.log(`\n[detail] dirid=${DIRID} http=${r.status} ok=${r.ok} ${r.ms}ms`);
  if (r.j) {
    const cd = (r.j.cdlist || [])[0] || {};
    const songs = cd.songlist || [];
    console.log(`  歌单名=${cd.dissname} 歌数=${songs.length} code=${r.j.code}`);
    songs.slice(0, 6).forEach((s) => console.log('   ', JSON.stringify({
      name: s.name ?? s.songname,
      singer: (s.singer || []).map((x) => x.name).join('/'),
      mid: s.mid ?? s.songmid,
      id: s.id ?? s.songid,
    })));
    if (process.argv.includes('--play') && songs.length) {
      const s = songs[0];
      const id = digits(s.id ?? s.songid) || '';
      console.log(`\n[play] 交给客户端：${s.name} songid=${id || '(无)'}`);
      if (!id) { console.log('  这首没有数字 songid，客户端档点不了（可以先换算）'); }
      else {
        console.log('  exe =', qqExe());
        const t = t0();
        const r2 = await qqPlaySongid(id);
        console.log(`  发送 ${t0() - t}ms →`, JSON.stringify(r2).slice(0, 200));
        await new Promise((res) => setTimeout(res, 1500));
        const st = await qqState(true);
        console.log('  客户端现在放 =', JSON.stringify({
          title: st.title, artist: st.artist, playing: st.playing, pos: st.pos,
        }));
      }
    }
  } else {
    console.log('  body:', r.txt);
  }
}
