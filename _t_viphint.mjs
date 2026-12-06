/* 临时自测：QQ / 网易云 登录失效提示（喂假会员数据，不碰真实凭据）。 */
import { neteaseLoginHint } from './src/playlink.js';
import { qqLoginExpiredHint } from './src/qqpanel.js';

let pass = 0; let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

console.log('\n[QQ]');
const qLive = qqLoginExpiredHint({}, { vip: { ok: true, endDate: '2027-01-03', expired: false } });
ok(qLive.needLogin === true, 'needLogin=true');
ok(qLive.vipEnd === '2027-01-03', 'vipEnd=2027-01-03');
ok(/登录已失效（会员到 2027-01-03 仍有效）/.test(qLive.text), '文案带会员到期日', qLive.text);

const qDead = qqLoginExpiredHint({}, { vip: { ok: true, endDate: '2026-01-03', expired: true } });
ok(!/仍有效/.test(qDead.text), '会员过期时不写「仍有效」', qDead.text);
ok(/登录已失效/.test(qDead.text), '会员过期仍是登录失效文案', qDead.text);

const qNone = qqLoginExpiredHint({}, { vip: {} });
ok(qNone.live === false && /登录已失效/.test(qNone.text), '没有会员记录时按登录失效说', qNone.text);
const qCache = qqLoginExpiredHint({});
ok(/QQ 音乐登录已失效/.test(qCache.text), '不注入时回落到本地缓存（真文件）', qCache.text);

console.log('\n[网易云]');
const nLive = neteaseLoginHint({}, { vip: { ok: true, vip: true, expireAt: '2027-12-27T15:59:59.000Z', left: 386 } });
ok(nLive.needLogin === true, 'needLogin=true');
ok(nLive.vipEnd === '2027-12-27', 'vipEnd=2027-12-27', nLive.vipEnd);
ok(/登录已失效（会员到 2027-12-27 仍有效）/.test(nLive.text), '文案带会员到期日', nLive.text);

const nDead = neteaseLoginHint({}, { vip: { ok: true, vip: false, expireAt: '2026-01-03T00:00:00.000Z', left: -300 } });
ok(!/仍有效/.test(nDead.text), '会员过期时不写「仍有效」', nDead.text);
ok(/请重新登录/.test(nDead.text), '仍提示重新登录', nDead.text);

const nNone = neteaseLoginHint({}, { vip: {} });
ok(nNone.live === false && /登录已失效/.test(nNone.text), '没有会员记录时按登录失效说', nNone.text);

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
