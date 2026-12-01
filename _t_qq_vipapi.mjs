/** 批量试会员信息接口，找到能直接读"是不是会员"的那个。 */
import { qqFetchLogin, qqCookieHeader, qqGtk } from './src/qqpanel.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }
const cookie = qqCookieHeader(cfg);

const pairs = [
  ['music.UserInfo.userInfoServer', 'GetVipInfo'],
  ['music.musicasset.VipInfoRead', 'GetVipInfo'],
  ['music.vip.VipInfoServer', 'GetVipInfo'],
  ['music.UserInfo.userInfoServer', 'GetVipUserInfo'],
  ['music.UserInfo.userInfoServer', 'GetUserVipInfo'],
  ['music.musicasset.VipInfoWriteRead', 'GetVipInfo'],
];

for (const [mod, method] of pairs) {
  const body = { comm: { uin: cfg.qqUin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: mod, method, param: { uin: cfg.qqUin } } };
  try {
    const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
      method: 'POST', headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    const t = await r.text();
    let code = '?';
    try { code = String(JSON.parse(t).req_0.code); } catch {}
    const hasVip = /vip|绿钻|member/i.test(t);
    console.log(`${r.status} code=${code} vip词命中=${hasVip ? '有' : '无'}  ${mod}/${method}`);
    if (hasVip) console.log('   ' + t.slice(0, 500).replace(/\s+/g, ' '));
  } catch (e) { console.log(`失败 ${e.message}  ${mod}/${method}`); }
}
