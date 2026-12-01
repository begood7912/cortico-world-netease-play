/** 最后几个会员到期接口猜测。 */
import { qqFetchLogin, qqCookieHeader, qqGtk } from './src/qqpanel.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 6000 });
if (!f.ok) { console.log('登录不可用:', f.error); process.exit(1); }
const ck = qqCookieHeader(cfg), uin = cfg.qqUin;

const gets = [
  `https://c.y.qq.com/vip/fcgi-bin/fcg_get_user_vip_info.fcg?format=json&uin=${uin}&g_tk=${qqGtk(cfg)}`,
  `https://c.y.qq.com/vip/fcgi-bin/fcg_vip_user_info.fcg?format=json&uin=${uin}&g_tk=${qqGtk(cfg)}`,
  `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify({ comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'music.UserInfo.userInfoServer', method: 'GetVipDetail', param: { uin: String(uin) } } }))}`,
];
for (const u of gets) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: ck }, signal: AbortSignal.timeout(9000) });
    const t = await r.text();
    console.log(`\n[${r.status}] ${u.split('?')[0].slice(-46)} · ${t.length} 字节`);
    console.log('  ' + t.slice(0, 260).replace(/\s+/g, ' '));
  } catch (e) { console.log('失败', e.message); }
}
