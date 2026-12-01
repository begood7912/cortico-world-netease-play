/**
 * 会员状态检测基线（买会员前先取一份"非会员"快照）。
 *   1) 试几个可能的会员信息接口，看有没有能直接读 vip 标记的；
 *   2) 功能面探针：拿只有 VIP 才给的 320k / flac，能换出 purl = 会员生效。
 *      这个不依赖任何接口口径，是最终判据。
 */
import { qqFetchLogin, qqCookieHeader, qqGtk, qqGuid } from './src/qqpanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用:', f.error); process.exit(1); }
console.log('账号:', cfg.qqUin, '· guid', cfg.qqGuid);

/* ---- 1) 候选会员接口 ---- */
const cookie = qqCookieHeader(cfg);
const cands = [
  ['GetLoginUserInfo', { comm: { uin: cfg.qqUin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'music.UserInfo.userInfoServer', method: 'GetLoginUserInfo', param: {} } }],
  ['userInfo.GetUserInfo', { comm: { uin: cfg.qqUin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'music.UserInfo.userInfoServer', method: 'GetUserInfo', param: {} } }],
];
for (const [name, body] of cands) {
  try {
    const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
      method: 'POST',
      headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    const t = await r.text();
    console.log(`\n[${name}] HTTP ${r.status} · ${t.length} 字节`);
    console.log('  ' + t.slice(0, 320).replace(/\s+/g, ' '));
  } catch (e) { console.log(`\n[${name}] 失败 ${e.message}`); }
}

/* 个人主页 HTML 里通常带 vip 字样，作为交叉验证 */
try {
  const r = await fetch('https://y.qq.com/n/ryqq/profile', { headers: { 'User-Agent': UA, Cookie: cookie }, signal: AbortSignal.timeout(10000) });
  const t = await r.text();
  const hit = /(vip|绿钻|会员)[^<]{0,40}/gi.exec(t);
  console.log(`\n[profile 页] HTTP ${r.status} · ${t.length} 字节 · 命中: ${hit ? hit[0] : '无'}`);
} catch (e) { console.log('\n[profile 页] 失败', e.message); }

/* ---- 2) 功能探针 ---- */
async function vkey(mid, filename) {
  const body = { comm: { uin: cfg.qqUin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { filename: [filename], guid: cfg.qqGuid, songmid: [mid], songtype: [0], uin: cfg.qqUin, loginflag: 1, platform: '20' } } };
  const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
    method: 'POST', headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const d = ((await r.json()).req_0 || {}).data || {};
  return ((d.midurlinfo || [])[0] || {}).purl || '';
}

console.log('\n===== 功能探针（买会员前后对比用）=====');
const tests = [
  ['晴天 320k', '0039MnYb0qxYhV', 'M800003Qui1q2u1Zho.mp3'],
  ['晴天 无损 flac', '0039MnYb0qxYhV', 'F000003Qui1q2u1Zho.flac'],
  ['晴天 128k（对照）', '0039MnYb0qxYhV', 'M500003Qui1q2u1Zho.mp3'],
  ['巷口 320k', '004N1WI313yVZh', 'M800004N1WI313yVZh.mp3'],
];
const out = [];
for (const [label, mid, fn] of tests) {
  const u = await vkey(mid, fn);
  out.push(`${u ? '✔ 能取' : '✘ 取不到'}  ${label}`);
  console.log(`  ${out[out.length - 1]}`);
}
const isVip = await vkey('0039MnYb0qxYhV', 'M800003Qui1q2u1Zho.mp3');
console.log('\n判定: 当前账号 = ' + (isVip ? '会员 / 绿钻已生效' : '非会员'));
