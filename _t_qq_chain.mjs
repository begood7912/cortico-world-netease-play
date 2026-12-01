/** 用窗口里现存的登录态跑一遍完整链路：读 cookie → 存 cfg → 换直链 → 打印关键字段。 */
import { qqFetchLogin, qqProbe, qqVkey, qqSearch } from './src/qqpanel.js';

const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 6000 });
console.log('登录:', JSON.stringify({ ok: f.ok, state: f.state, uin: f.uin, guid: f.guid, keystLen: f.keystLen, error: f.error }));

if (!f.ok) process.exit(1);

const p = await qqProbe(cfg);
console.log('验活:', p.text, '| 整首:', p.full, '| 试听:', p.preview);
const d = p.detail || {};
console.log('关键字段:');
console.log(JSON.stringify({
  filename: d.filename, mediaMid: d.mediaMid, songmid: d.songmid, guid: d.guid,
  sip: d.sip, purl: d.purl, vkey: d.vkey, expiration: d.expiration, url: d.url,
}, null, 2));

// 再拿一首会员歌，确认「只能试听」这条分支
const s = await qqSearch('晴天 周杰伦', { pagesize: 1 });
const one = s.list[0];
const v = await qqVkey(cfg, one.songmid, { mediaMid: one.mediaMid, tier: '320' });
console.log(`\n晴天(${one.songmid}/${one.mediaMid}) → ok=${v.ok} tier=${v.tierLabel} 试听=${v.preview}`);
console.log('  url:', (v.url || v.error || '').slice(0, 120));
