/** 打印 profile_homepage 响应里所有 vip / 到期相关字段原文。 */
import { qqFetchLogin, qqCookieHeader, qqGtk } from './src/qqpanel.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }
const url = `https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cid=205360838&ct=20&format=json&userid=${cfg.qqUin}&reqfrom=1&g_tk=${qqGtk(cfg)}`;
const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: qqCookieHeader(cfg) }, signal: AbortSignal.timeout(12000) });
const j = await r.json();
function walk(o, path = '') {
  if (!o || typeof o !== 'object') return;
  for (const [k, v] of Object.entries(o)) {
    const p = path ? path + '.' + k : k;
    if (v && typeof v === 'object') walk(v, p);
    else if (/vip|expire|end_?time|endTime|green|member/i.test(k)) console.log(`  ${p} = ${v}`);
  }
}
console.log('顶层键:', Object.keys(j).join(', '));
walk(j);
console.log('\n-- 原始片段（vip 附近 600 字）--');
const idx = JSON.stringify(j).search(/vip/i);
console.log(String(JSON.stringify(j)).slice(Math.max(0, idx - 200), idx + 600));
