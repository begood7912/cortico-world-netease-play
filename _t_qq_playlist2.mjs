/* 探歌单详情接口：dirid 4「豆包测试歌单」，试几种写法看哪个回来 */
import { readFileSync } from 'node:fs';
import { qqCookieHeader } from './src/qqpanel.js';

const CFG = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const W = (CFG.worlds || {})['netease-play'] || {};
const UIN = String(W.qqUin || '');
const COOKIE = qqCookieHeader(W);
const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Referer: 'https://y.qq.com/',
  Cookie: COOKIE,
};
const DIR = Number(process.argv[2] || 4);
const t0 = () => Date.now();

async function call(label, fn) {
  const s = t0();
  try {
    const j = await fn();
    const code = j?.code ?? j?.req?.code ?? j?.req_0?.code;
    const cd = (j?.cdlist || [])[0];
    const songs = cd?.songlist || j?.req_0?.data?.songlist || j?.req?.data?.songlist || [];
    console.log(`\n[${label}] code=${code} ${t0() - s}ms 歌数=${songs.length}`);
    if (!songs.length) {
      console.log('  顶层键:', Object.keys(j || {}).join(',') || '-');
      console.log('  body:', JSON.stringify(j).slice(0, 240));
    } else {
      console.log('  歌单名=', cd?.dissname || j?.req_0?.data?.dissname || '?');
      songs.slice(0, 5).forEach((x) => console.log('   ', JSON.stringify({
        name: x.name ?? x.songname, mid: x.mid ?? x.songmid, id: x.id ?? x.songid,
        singer: (x.singer || []).map((y) => y.name).join('/'),
      })));
    }
    return songs;
  } catch (e) {
    console.log(`\n[${label}] 出错 ${t0() - s}ms ${e && e.message}`);
    return [];
  }
}

/* A：老接口 + 完整网页参数 */
await call('A fcg_ucc_getcdinfo(byids)', async () => {
  const u = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=${DIR}&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`;
  const r = await fetch(u, { headers: H, signal: AbortSignal.timeout(8000) });
  return JSON.parse(await r.text());
});

/* B/C/D：musicu 两个候选模块 */
for (const [label, body] of [
  ['B srfDissInfo.aiDissInfo', { module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo',
    param: { disstid: DIR, enc_host_uin: '', tag: 1, userinfo: 1, song_begin: 0, song_num: 100, orderlist: 1 } }],
  ['C srfDissInfo.DissInfo', { module: 'music.srfDissInfo.DissInfo', method: 'CgiGetDiss',
    param: { disstid: DIR, dirid: DIR, tag: 1, song_begin: 0, song_num: 100, userinfo: 1, orderlist: 1 } }],
  ['D mylist.MylistGetList', { module: 'music.mylist.MylistGetList', method: 'GetMyList',
    param: { uin: UIN, dirid: DIR, song_begin: 0, song_num: 100 } }],
]) {
  await call(label, async () => {
    const r = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg?format=json', {
      method: 'POST', headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify({ comm: { ct: 24, cv: 0, uin: UIN }, req_0: body }),
      signal: AbortSignal.timeout(8000),
    });
    return JSON.parse(await r.text());
  });
}
