/** 0.2.75 诊断：QQ 评论接口现在还回不回应、卡④ 的取数链断在哪一段。 */
import fs from 'node:fs';
import * as mpvio from './src/mpvio.js';
import { generateQqComment, peekQqComment, peekQqCommentFail } from './src/qqcomment.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const API = 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json';

async function hot(sid, pageSize = 25) {
  const body = {
    comm: { ct: 24, cv: 4747474 },
    req_0: {
      module: 'music.globalComment.CommentRead',
      method: 'GetHotCommentList',
      param: { BizType: 1, BizId: sid, LastCommentSeqNo: '', PageSize: pageSize, PageNum: 0, HotType: 1, WithAirborne: 0, PicEnable: 1 },
    },
  };
  const t0 = Date.now();
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const j = await res.json().catch(() => null);
  const r0 = j && j.req_0;
  const d = r0 && r0.data;
  const cl = (d && d.CommentList) || {};
  console.log(`  ${sid}: HTTP ${res.status} ${Date.now() - t0}ms | req_0.code=${r0 && r0.code} |`
    + ` Comments=${(cl.Comments || []).length} | hotTotal=${cl.Total} | TotalCmNum=${d && d.TotalCmNum} |`
    + ` code=${(j && j.code)}`);
  if (r0 && r0.code !== 0) console.log('    req_0 =', JSON.stringify(r0).slice(0, 300));
  const first = (cl.Comments || [])[0];
  if (first) console.log(`    首条: ${String(first.Content).slice(0, 30)} / 赞 ${first.PraiseNum} / Pic=${JSON.stringify(String(first.Pic || '')).slice(0, 40)}`);
  return { n: (cl.Comments || []).length, cmtTotal: Number(d && d.TotalCmNum) || 0 };
}

console.log('=== 1. 直接打评论接口（已知 songid）===');
await hot('97773');      // 晴天
await hot('107192078');  // 告白气球

console.log('\n=== 2. songmid → songid ===');
for (const mid of ['0039MnYb0qxYhV', '003OUlho2HcRHC']) {
  const u = `https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=${mid}&format=json&platform=yqq`;
  const t0 = Date.now();
  const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => null);
  const d = (Array.isArray(j && j.data) && j.data[0]) || null;
  console.log(`  ${mid}: HTTP ${r.status} ${Date.now() - t0}ms | id=${d && (d.id || d.songid)} | name=${d && d.name} | code=${j && j.code}`);
}

console.log('\n=== 3. 现在这台在放的那首 ===');
const s = await mpvio.status();
const cur = await mpvio.current(s && s.playlistPos);
console.log('  当前:', cur && cur.title, '/', cur && cur.artist, '| songmid=', cur && cur.songmid, '| mediaMid=', cur && cur.mediaMid);

console.log('\n=== 4. 走卡④ 的真入口 generateQqComment ===');
if (cur && cur.title) {
  const t0 = Date.now();
  const r = await generateQqComment({
    title: cur.title, artist: cur.artist,
    songmid: cur.songmid || '', gen: 1,
  });
  console.log(`  ${Date.now() - t0}ms →`, JSON.stringify({ ...r, text: r && r.text ? String(r.text).slice(0, 40) : r && r.text }).slice(0, 400));
  console.log('  peek:', JSON.stringify(peekQqComment(cur.title, cur.artist, 1)).slice(0, 200));
  console.log('  peekFail:', peekQqCommentFail(cur.title, cur.artist));
}

console.log('\n=== 5. 缓存文件里现在存了什么 ===');
try {
  const c = JSON.parse(fs.readFileSync('data/comments-qq.json', 'utf8'));
  const rows = Object.entries(c);
  console.log('  条目数 =', rows.length);
  for (const [k, v] of rows.slice(-6)) {
    console.log(`  ${k} → ok=${!!v.text} reason=${v.reason || '-'} err=${String(v.error || '').slice(0, 60)} cmtTotal=${v.cmtTotal || 0} at=${new Date(v.at).toISOString().slice(11, 19)}`);
  }
} catch (e) { console.log('  读不到:', e.message); }
