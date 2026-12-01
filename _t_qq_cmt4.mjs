/* 带登录 cookie 再试 QQ 评论接口（并从歌曲页抓一次真实请求作为对照）。 */
import { readFileSync } from 'node:fs';
import { qqCookieHeader } from './src/qqpanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const U = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const all = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const cfg = all.worlds['netease-play'];
const cookie = qqCookieHeader(cfg);
console.log('cookie keys:', cookie.split(';').map((s) => s.trim().split('=')[0]).join(','));
const id = Number(process.argv[2] || 1056945);

async function post(body, extra = {}) {
  const r = await fetch(U, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: cookie, ...extra },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(9000),
  });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { /* */ }
  return { status: r.status, json: j || t.slice(0, 200) };
}

const comm = {
  cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8',
  notice: 0, platform: 'yqq.json', needNewCode: 1, uin: '104105', g_tk: 5381, g_tk_new_20200303: 5381,
};

const variants = [
  ['GetHotCommentList', { biztype: 1, topid: id, offset: 0, pageSize: 15, cmd: 6 }],
  ['GetHotCommentList', { biztype: 1, topid: String(id), offset: '0', pageSize: '15', cmd: '6', reqtype: 2 }],
  ['GetCommentList', { biztype: 1, topid: id, pagenum: 0, pagesize: 15, cmd: 6, reqtype: 2, commentid: '' }],
  ['GetCommentList', { biztype: 1, topid: String(id), pagenum: '0', pagesize: '15', cmd: '6', commentid: '' }],
  ['GetHotCommentList', { biztype: 1, topid: id, offset: 0, pageSize: 15, cmd: 6, lasthotcommentid: '', reqtype: 2, extdata: '{}' }],
];
for (const [method, param] of variants) {
  const r = await post({ comm, req: { module: 'comment.CommentReadServer', method, param } });
  const req = r.json && r.json.req;
  console.log(method, JSON.stringify(param).slice(0, 70), '->', JSON.stringify(req && { code: req.code, sub: req.subcode, keys: req.data ? Object.keys(req.data) : null }) || JSON.stringify(r).slice(0, 200));
  const d = req && req.data;
  const list = d && (d.hotlist || d.commentlist);
  if (list && list.length) console.log('  条数', list.length, '样例', JSON.stringify(list[0]).slice(0, 400));
}
