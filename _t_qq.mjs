/**
 * 0.2.68 自测：QQ 音乐账号卡的后端。
 *   node _t_qq.mjs              只跑不打扰客户端的部分
 *   node _t_qq.mjs --login      打开登录窗口并等 60 秒，盯着登录态出现
 *   node _t_qq.mjs --probe      用已存的登录态换一次直链（关键字段）
 */
import { qqSnapshot, qqSearch, qqVkey, qqProbe, qqOpenLogin, qqFetchLogin, qqClientUin, qqGtk, qqFilename, hash33 } from './src/qqpanel.js';

let bad = 0;
const ok = (name, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

const cfg = {};

console.log('--- 1. 基础 ---');
ok('hash33 可算', typeof hash33('abc') === 'number');
ok('filename 320k', qqFilename('0039MnYb0qxYhV', '320') === 'M8000039MnYb0qxYhV.mp3', qqFilename('0039MnYb0qxYhV', '320'));
ok('filename flac', qqFilename('0039MnYb0qxYhV', 'flac') === 'F0000039MnYb0qxYhV.flac');
ok('客户端 uin 可读', Boolean(qqClientUin()), qqClientUin());

const snap = qqSnapshot(cfg);
ok('snapshot.ok', snap.ok === true);
ok('snapshot.mpv', snap.mpv === true);
ok('snapshot 有 4 档音质', snap.tiers.length === 4);
console.log('    状态:', snap.state, '·', snap.stateText, '· port', snap.port);

console.log('--- 2. 搜索（匿名） ---');
const r = await qqSearch('晴天', { pagesize: 3 });
ok('搜索 ok', r && r.ok === true, (r && r.error) || '');
if (r && r.ok) console.log('    首条:', JSON.stringify(r.list[0]));

if (process.argv.includes('--login')) {
  console.log('--- 3. 打开登录窗口 ---');
  const o = await qqOpenLogin();
  ok('窗口已开', Boolean(o && o.ok), JSON.stringify(o));
  console.log('    请在窗口里扫码登录…（最多等 90 秒）');
  const f = await qqFetchLogin(null, cfg, { waitMs: 90000 });
  ok('拿到登录态并验活', Boolean(f && f.ok), JSON.stringify(f && { state: f.state, uin: f.uin, guid: f.guid, error: f.error }));
  if (f && f.probe && f.probe.detail) {
    const d = f.probe.detail;
    console.log('    关键字段:', JSON.stringify({
      filename: d.filename, sip: d.sip, purl: d.purl, vkey: d.vkey, expiration: d.expiration, url: d.url,
    }));
  }
}

if (process.argv.includes('--probe')) {
  console.log('--- 4. 用已存登录态换直链 ---');
  const p = await qqProbe(cfg);
  ok('验活通过', Boolean(p && p.ok), p && p.text);
  if (p && p.detail) console.log('    关键字段:', JSON.stringify(p.detail));
  const v = await qqVkey(cfg, '0039MnYb0qxYhV', { tier: '320' });
  ok('320k 直链', Boolean(v && v.ok), v && (v.url || v.error));
}

console.log(bad === 0 ? '\n全部通过' : `\n失败 ${bad} 项`);
process.exit(bad === 0 ? 0 : 1);
