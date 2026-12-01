/**
 * 会员态复测 + 有效期量化。
 *   A. 功能探针：320k / 无损现在能不能取，顺便 ffprobe 确认是否整首。
 *   B. vkey 返回的 expiration 到底多少秒，各档是否一致。
 *   C. 链接离开 cookie 还能不能用（判断是不是"绑定会话"）。
 *   D. 找会员到期时间：试老版 profile 接口等多个来源。
 */
import { execFileSync } from 'node:child_process';
import { qqFetchLogin, qqCookieHeader, qqGtk } from './src/qqpanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const FFPROBE = 'D:\\Dev\\npm-global\\node_modules\\@music163\\ncm-cli\\node_modules\\ffprobe-static\\bin\\win32\\x64\\ffprobe.exe';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }
const cookie = qqCookieHeader(cfg);
const uin = cfg.qqUin, guid = cfg.qqGuid;
console.log(`账号 ${uin} · guid ${guid}\n`);

async function vkeyFull(mid, filename) {
  const body = { comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { filename: [filename], guid, songmid: [mid], songtype: [0], uin, loginflag: 1, platform: '20' } } };
  const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
    method: 'POST', headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
  });
  const j = await r.json();
  const d = ((j.req_0 || {}).data) || {};
  const info = (d.midurlinfo || [])[0] || {};
  return { url: info.purl ? ((d.sip || [])[0] || '') + info.purl : '', purl: info.purl || '', vkey: info.vkey || '', exp: d.expiration || 0, msg: d.msg || '', sip: (d.sip || [])[0] || '', ts: d.ts || 0, serverTime: (j.ts || j.start_ts || 0) };
}

function probe(url) {
  try {
    const out = execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration,bit_rate', '-of', 'json', url], { timeout: 30000, maxBuffer: 4 << 20 });
    const fm = JSON.parse(String(out)).format || {};
    return { dur: Number(fm.duration || 0), kbps: Math.round(Number(fm.bit_rate || 0) / 1000) };
  } catch (e) { return { err: String(e.stderr || e.message).split('\n').filter(Boolean).slice(-1)[0] || 'probe 失败' }; }
}

console.log('===== A. 会员态功能探针 =====');
const tiers = [
  ['320k mp3', 'M800003Qui1q2u1Zho.mp3'],
  ['无损 flac', 'F000003Qui1q2u1Zho.flac'],
  ['128k mp3', 'M500003Qui1q2u1Zho.mp3'],
  ['试听段 RS02', 'RS02003Qui1q2u1Zho.mp3'],
];
const urls = {};
for (const [label, fn] of tiers) {
  const r = await vkeyFull('0039MnYb0qxYhV', fn);
  urls[label] = r.url;
  if (!r.url) { console.log(`  ✘ ${label.padEnd(12)} 取不到`); continue; }
  const p = probe(r.url);
  const expH = r.exp ? (r.exp / 3600).toFixed(2) + ' 小时' : '未返回';
  console.log(`  ✔ ${label.padEnd(12)} ${p.err ? p.err : `${p.dur.toFixed(1)}s / ${p.kbps}kbps`}  · expiration=${r.exp} (${expH})`);
}

console.log('\n===== B. 两次取链，看 expiration 是否固定 =====');
const t1 = await vkeyFull('0039MnYb0qxYhV', 'M800003Qui1q2u1Zho.mp3');
await new Promise((r) => setTimeout(r, 3000));
const t2 = await vkeyFull('0039MnYb0qxYhV', 'M800003Qui1q2u1Zho.mp3');
console.log(`  第 1 次 expiration=${t1.exp} · 第 2 次 expiration=${t2.exp} · purl 是否相同=${t1.purl === t2.purl}`);
console.log(`  服务端时间戳 ts=${t2.ts} / serverTime=${t2.serverTime}`);

console.log('\n===== C. 链接脱离 cookie 还能不能取（换 guid 也测）=====');
const noCookie = await fetch(t1.url, { headers: { 'User-Agent': UA, Range: 'bytes=0-1023' } }).then((r) => r.status).catch((e) => 'ERR ' + e.message);
console.log(`  不带任何 Cookie 直接请求：HTTP ${noCookie}`);
const badVkey = t1.url.replace(/vkey=[^&]+/, 'vkey=000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000__v21ea05ef1');
const bad = await fetch(badVkey, { headers: { 'User-Agent': UA, Range: 'bytes=0-1023' } }).then((r) => r.status).catch((e) => 'ERR');
console.log(`  故意改坏 vkey：HTTP ${bad}`);

console.log('\n===== D. 找会员到期时间 =====');
const cands = [
  ['profile_homepage', `https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cid=205360838&ct=20&format=json&userid=${uin}&reqfrom=1&g_tk=${qqGtk(cfg)}`],
  ['vip_info_fcg', `https://c.y.qq.com/vip/fcgi-bin/fcg_vip_info.fcg?format=json&uin=${uin}&g_tk=${qqGtk(cfg)}`],
  ['userinfo_vip', `https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&data=${encodeURIComponent(JSON.stringify({ comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'music.UserInfo.userInfoServer', method: 'GetVipInfo', param: { uin: String(uin), platform: 'yqq' } } }))}`],
];
for (const [name, u] of cands) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: cookie }, signal: AbortSignal.timeout(10000) });
    const t = await r.text();
    const vipHit = /(vip|绿钻|premium|expire|end_?time|endTime)/i.test(t);
    console.log(`  [${name}] HTTP ${r.status} · ${t.length} 字节 · vip/expire 命中=${vipHit ? '有' : '无'}`);
    if (vipHit) {
      const m = t.match(/"[^"]*(?:vip|expire|end_?[Tt]ime)[^"]*"\s*:\s*"?[^,}"]{0,30}/gi);
      if (m) console.log('     ' + m.slice(0, 12).join('\n     '));
    }
  } catch (e) { console.log(`  [${name}] 失败 ${e.message}`); }
}
