/* 用 cookie 里的 qm_keyst 算 g_tk + authst，再打一次评论接口。 */
import { readFileSync } from 'node:fs';
import { qqCookieHeader } from './src/qqpanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const all = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const cfg = all.worlds['netease-play'];
const cookie = qqCookieHeader(cfg);
const grab = (k) => {
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${k}=([^;]*)`));
  return m ? m[1] : '';
};
const keyst = grab('qm_keyst');
const uin = grab('uin') || '104105';

function gtk(skey) {
  let h = 5381;
  for (let i = 0; i < skey.length; i += 1) h += (h << 5) + skey.charCodeAt(i);
  return h & 0x7fffffff;
}
console.log('keyst tail:', keyst.slice(-6), '| uin:', uin, '| g_tk:', gtk(keyst));

const U = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
async function post(body) {
  const r = await fetch(U, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: cookie },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(9000),
  });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { /* */ }
  return j || { raw: t.slice(0, 200) };
}

const base = { ct: 24, cv: 0, format: 'json', uin, platform: 'yqq.json', needNewCode: 0 };
const variants = [
  ['authst', { ...base, authst: keyst, g_tk: gtk(keyst) }],
  ['authst+tk2', { ...base, authst: keyst, g_tk: gtk(keyst), g_tk_new_20200303: gtk(keyst) }],
  ['cv4747474', { ...base, cv: 4747474, authst: keyst, g_tk: gtk(keyst) }],
];
for (const [name, comm] of variants) {
  for (const method of ['GetHotCommentList', 'GetCommentList']) {
    const param = { biztype: 1, topid: 107192078, offset: 0, pageSize: 15, cmd: 6, reqtype: method === 'GetHotCommentList' ? 1 : 2, extdata: '{}', lasthotcommentid: '' };
    const j = await post({ comm, req: { module: 'comment.CommentReadServer', method, param } });
    const req = j && j.req;
    console.log(name, method, '->', JSON.stringify(req ? { code: req.code, sub: req.subcode, keys: req.data ? Object.keys(req.data) : null } : j).slice(0, 300));
    const list = req && req.data && (req.data.hotlist || req.data.commentlist);
    if (list && list.length) console.log('   条数', list.length, JSON.stringify(list[0]).slice(0, 300));
  }
}
