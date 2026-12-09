import fs from 'node:fs';
const cfgFile = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
let found = null, pathKeys = [];
(function w(o, keys) {
  if (!o || typeof o !== 'object' || found) return;
  if (o.qqUin && o.qqKeyst) { found = o; pathKeys = keys; return; }
  for (const k of Object.keys(o)) w(o[k], keys.concat(k));
})(j, []);
if (!found) { console.log('找不到 qq 凭据层'); process.exit(1); }
console.log('凭据所在路径', pathKeys.join('.'), 'uin', found.qqUin);
const cfg = JSON.parse(JSON.stringify(found));
const p = await import('file:///D:/Dev/coopanion-world-netease-play/src/qqpanel.js');

const before = await p.qqVipInfo(cfg, { force: true });
console.log('续票前 vip:', JSON.stringify(before));

console.log('开始读登录窗 cookie ...');
const waitMs = Number(process.env.QQ_WAIT || 12000);
const f = await p.qqFetchLogin(null, cfg, { waitMs });
console.log('fetchLogin:', JSON.stringify({ ok: f.ok, saved: f.saved, state: f.state, text: f.text, error: f.error, uin: f.uin, keystLen: f.keystLen, probeFull: f.probe && f.probe.full, probePreview: f.probe && f.probe.preview }));

if (!f.ok) { console.log('续票失败，不写配置'); process.exit(1); }

// 写回 config.json（同一层对象）
let node = j;
for (const k of pathKeys.slice(0, -1)) node = node[k];
const target = pathKeys[pathKeys.length - 1] ? node[pathKeys[pathKeys.length - 1]] : node;
target.qqUin = cfg.qqUin;
target.qqKeyst = cfg.qqKeyst;
target.qqEuIn = cfg.qqEuIn || target.qqEuIn || '';
target.qqGuid = cfg.qqGuid || target.qqGuid || '';
target.qqLoginAt = cfg.qqLoginAt || Date.now();
const bak = cfgFile + '.bak-qqlogin-' + Date.now();
fs.copyFileSync(cfgFile, bak);
fs.writeFileSync(cfgFile, JSON.stringify(j, null, 2));
console.log('已写回配置，备份', bak);

const after = await p.qqVipInfo(cfg, { force: true });
console.log('续票后 vip:', JSON.stringify(after));
