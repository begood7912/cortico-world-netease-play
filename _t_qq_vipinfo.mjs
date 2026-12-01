/** 把 GetLoginUserInfo 的完整字段摊开，找会员相关键。 */
import { qqFetchLogin, qqCookieHeader, qqGtk } from './src/qqpanel.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }

const body = { comm: { uin: cfg.qqUin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'music.UserInfo.userInfoServer', method: 'GetLoginUserInfo', param: {} } };
const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
  method: 'POST', headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', 'Content-Type': 'application/json', Cookie: qqCookieHeader(cfg) },
  body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
});
const j = await r.json();
const data = (j.req_0 || {}).data || {};
const info = data.info || {};
console.log('顶层键:', Object.keys(data).join(', '));
console.log('\n-- info 全部字段 --');
for (const [k, v] of Object.entries(info)) {
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  console.log(`  ${k} = ${s.length > 120 ? s.slice(0, 120) + '…' : s}`);
}
console.log('\n-- 含 vip / 会员 的键 --');
for (const [k, v] of Object.entries({ ...data, ...info })) {
  if (/vip|member|green|priv|rights/i.test(k)) {
    console.log(`  ${k} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  }
}
