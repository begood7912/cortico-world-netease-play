/**
 * 等一次 QQ 音乐登录：打开（或复用）窗口，盯着 CDP 里的 cookie，
 * 一出现 qm_keyst + uin 就当场换一次直链验活，然后把关键字段打出来。
 * 只写 %TEMP%\qqcom\qq_login.json，不动宿主 config（保存由面板的 ctx.persist 负责）。
 */
import { writeFileSync } from 'node:fs';
import { qqOpenLogin, qqFetchLogin } from './src/qqpanel.js';

const cfg = {};
const o = await qqOpenLogin();
console.log('窗口:', JSON.stringify(o));
console.log('等待扫码登录…（最多 240 秒）');

const f = await qqFetchLogin(null, cfg, { waitMs: 240000 });
console.log('结果:', JSON.stringify({ ok: f.ok, state: f.state, uin: f.uin, guid: f.guid, keystLen: f.keystLen, error: f.error, hint: f.hint }));
if (f.ok) {
  const d = (f.probe && f.probe.detail) || {};
  const open = {
    uin: f.uin,
    guid: f.guid,
    keyst: cfg.qqKeyst,
    euin: cfg.qqEuIn,
    loginAt: cfg.qqLoginAt,
    fields: { filename: d.filename, sip: d.sip, purl: d.purl, vkey: d.vkey, expiration: d.expiration, url: d.url },
  };
  writeFileSync(process.env.TEMP + '\\qqcom\\qq_login.json', JSON.stringify(open, null, 2), 'utf8');
  console.log('关键字段:', JSON.stringify(open.fields, null, 2));
}
