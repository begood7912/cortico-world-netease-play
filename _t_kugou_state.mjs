/**
 * 0.2.59 酷狗登录四态回归。
 * 只打桩 fetch，不碰网络、不开浏览器。
 *   30020                        → login-expired
 *   err 0 + is_free_part=1/128k  → vip-expired（会员过期：只给试听）
 *   err 0 + 320k 无 free_part    → ok
 *   没 token                     → no-login
 */
import assert from 'node:assert/strict';

const realFetch = globalThis.fetch;
let routes = [];
function stubFetch(map) {
  routes = map;
  globalThis.fetch = async (url) => {
    const u = String(url);
    for (const r of routes) {
      if (u.includes(r.match)) {
        return { ok: true, json: async () => r.body, text: async () => JSON.stringify(r.body) };
      }
    }
    throw new Error(`没打桩的请求: ${u.slice(0, 90)}`);
  };
}
const SONGINFO = 'play/songinfo';
const TRACKER = 'trackercdn';

const { kugouProbeToken, kugouSnapshot, KUGOU_STATE, kugouStateText, _resetKugouProbe, noteKugouEvidence } = await import('./src/kugoupanel.js');
const { kugouUrl } = await import('./src/playlink.js');

const base = {
  kugouUserid: '55790603',
  kugouToken: 'f'.repeat(64),
  kugouMid: '9d8228242875b403b609fa9dd63dd9b5',
  kugouDfid: '1JfvQU0NmOsE0CCkS71s6X9R',
  kugouTier: '320',
};
const SONG = { hash: '9218D81686C6AC681BC7CA621958AD6D', albumId: '971783', name: '七里香', artist: '周杰伦' };
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass += 1; console.log(`  ✓ ${name}`); };

// 1) 没登录
{
  const cfg = { ...base, kugouUserid: '', kugouToken: '' };
  stubFetch([]);
  const p = await kugouProbeToken(cfg);
  ok(p.state === KUGOU_STATE.noLogin, `无 token → no-login（实际 ${p.state}）`);
  ok(/登录/.test(p.text), '无 token 的文案提到了登录');
  const snap = kugouSnapshot(cfg);
  ok(snap.state === KUGOU_STATE.noLogin && snap.ready === false, 'snapshot 也报 no-login / 未就绪');
}

// 2) 30020 = 登录失效
{
  stubFetch([{ match: SONGINFO, body: { err_code: 30020, data: {} } }]);
  const p = await kugouProbeToken(base);
  ok(p.state === KUGOU_STATE.loginExpired, `30020 → login-expired（实际 ${p.state}）`);
  ok(p.ok === false, '30020 时 ok 必须是 false（不能被 snapshot 覆盖成 true）');
  ok(/重新扫码登录/.test(p.text), '登录失效文案明确要求重新扫码登录');
  ok(kugouSnapshot(base).state === KUGOU_STATE.loginExpired, 'snapshot 继承最近一次探针状态');
}

// 3) 会员过期（接口不报错，只给 128k 试听）
{
  stubFetch([{ match: SONGINFO, body: { err_code: 0, data: { play_url: 'http://x/a.mp3', bitrate: 128, is_free_part: 1 } } }]);
  const p = await kugouProbeToken(base);
  ok(p.state === KUGOU_STATE.vipExpired, `free_part=1 → vip-expired（实际 ${p.state}）`);
  ok(p.ok === true, '会员过期但登录是通的 → ok:true（token 应该照常保存）');
  ok(/会员已过期/.test(p.text), '会员过期文案提到「会员已过期」');
}

// 4) 正常
{
  stubFetch([{ match: SONGINFO, body: { err_code: 0, data: { play_url: 'http://x/b.mp3', bitrate: 320, is_free_part: 0 } } }]);
  const p = await kugouProbeToken(base);
  ok(p.state === KUGOU_STATE.ok && p.ok === true, `320k → ok（实际 ${p.state}）`);
}

// 5) 取链：30020 且不允许自动刷新 → 直接说登录失效，不再甩锅 trackercdn
{
  stubFetch([
    { match: SONGINFO, body: { err_code: 30020, data: {} } },
    { match: TRACKER, body: { status: 2 } },
  ]);
  const r = await kugouUrl(base, SONG, 3000, {});
  ok(r.ok === false, '会员歌 30020 → 取链失败');
  ok(r.state === KUGOU_STATE.loginExpired, `失败结果带 state=login-expired（实际 ${r.state}）`);
  ok(/重新扫码登录/.test(r.error || ''), `失败文案要求重新扫码登录：「${r.error}」`);
  ok(!/trackercdn/.test(r.error || ''), '失败文案不再出现 trackercdn');
  ok(r.needLogin === true && r.authExpired === true, '失败结果同时标 needLogin/authExpired');
}

// 6) 取链：会员过期 → ok:true 但要带试听提示
{
  stubFetch([{ match: SONGINFO, body: { err_code: 0, data: { play_url: 'http://x/a.mp3', bitrate: 128, is_free_part: 1, timelength: 299000 } } }]);
  const r = await kugouUrl(base, SONG, 3000, {});
  ok(r.ok === true, '会员过期仍可播（128k 试听）');
  ok(r.vipExpired === true && r.state === KUGOU_STATE.vipExpired, `结果标 vipExpired（实际 ${r.state}）`);
  ok(/会员已过期/.test(r.note || ''), `带「会员已过期」提示：「${r.note}」`);
}

// 7) 没 token + 匿名兜底也没链 → 说「登录」相关
//    2026-12-06 起：本地没 token 时会先看 data/kugou-vip.json 里记的会员到期日 ——
//    会员还有效 → 判 login-expired（提示重新扫码），没记录/已过期 → 判 no-login。
//    所以这里只断言「失败 + 提示去登录」，不锁死是哪一个 state（别让测试依赖本机真实会员数据）。
{
  stubFetch([{ match: TRACKER, body: { status: 2 } }]);
  const r = await kugouUrl({ ...base, kugouToken: '', kugouUserid: '' }, SONG, 3000, {});
  ok(r.ok === false && (r.state === KUGOU_STATE.noLogin || r.state === KUGOU_STATE.loginExpired),
    `无 token 取链失败 → 登录类状态（实际 ${r.state}）`);
  ok(/登录/.test(r.error || ''), `无 token 文案要求去登录：「${r.error}」`);
}

// 8) 用户自己选了 128 音质 → 128k 是正常结果，不能被判成会员过期
{
  stubFetch([{ match: SONGINFO, body: { err_code: 0, data: { play_url: 'http://x/c.mp3', bitrate: 128, is_free_part: 0 } } }]);
  const r = await kugouUrl(base, SONG, 3000, {});
  ok(r.ok === true && r.vipExpired === false, `128k 但 free_part=0 → 不算会员过期（vipExpired=${r.vipExpired}）`);
  ok(!r.note, '不算会员过期时不带提示');
}

// 9) 30010：这一档音质没资源 → 自动降到默认 hash 继续放
{
  const baseHash = 'A'.repeat(32);
  const hqHash = 'B'.repeat(32);
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes(SONGINFO)) {
      // 用 HQ hash 打 → 30010（data 为空数组）；用默认 hash 打 → 128k 直链
      const body = u.includes(`hash=${hqHash}`)
        ? { status: 0, err_code: 30010, data: [] }
        : { status: 1, err_code: 0, data: { play_url: 'http://x/base.mp3', bitrate: 128, is_free_part: 0 } };
      return { ok: true, json: async () => body };
    }
    throw new Error(`没打桩: ${u.slice(0, 80)}`);
  };
  const r = await kugouUrl(base, { hash: baseHash, highHash: hqHash, albumId: '1', name: '一篇往事', artist: '马頔' }, 3000, {});
  ok(r.ok === true, `HQ 档 30010 → 降档后仍可播（ok=${r.ok}）`);
  ok(r.hash === baseHash, `降档后用的是默认 hash（实际 ${String(r.hash).slice(0, 6)}…）`);
  ok(r.downgraded === true && /降到 128k/.test(r.note || ''), `回执说明「自动降到 128k」：「${r.note}」`);
}

// 10) 十档都没资源 → 明确说「没有可播资源（可能已下架）」
{
  stubFetch([{ match: SONGINFO, body: { status: 0, err_code: 30010, data: [] } }, { match: TRACKER, body: { status: 2 } }]);
  const r = await kugouUrl(base, { hash: 'A'.repeat(32), highHash: 'B'.repeat(32), albumId: '1', name: '一首不存在的歌', artist: '某人' }, 3000, {});
  ok(r.ok === false && r.state === 'unavailable', `全档 30010 → unavailable（实际 ${r.state}）`);
  ok(/下架|没有可播资源/.test(r.error || ''), `文案点明下架/无版权：「${r.error}」`);
  ok(!/登录/.test(r.error || ''), '30010 的文案不该提登录（跟登录无关）');
}

// 11) err_code=0 但 play_url 是空串 → 先确认会员到底有没有，再决定怎么说
const PROBE_HASH = 'EB2CD30DD7258994F008E6DBDCE79024';
const EMPTY_SONG = { hash: 'A'.repeat(32), highHash: 'B'.repeat(32), albumId: '1', name: '雪霁天光', artist: '世界之外' };
{
  // 11a) 探针说会员过期（只给试听）→ 说「会员已过期，连试听都不给」
  stubFetch([
    { match: `hash=${PROBE_HASH}`, body: { status: 1, err_code: 0, data: { play_url: 'http://x/p.mp3', bitrate: 128, is_free_part: 1 } } },
    { match: SONGINFO, body: { status: 1, err_code: 0, data: { play_url: '', bitrate: 320, is_free_part: 0, privilege: 10 } } },
    { match: TRACKER, body: { status: 2 } },
  ]);
  _resetKugouProbe();
  const r = await kugouUrl(base, EMPTY_SONG, 3000, {});
  ok(r.ok === false && r.state === KUGOU_STATE.needVip, `会员过期 + 空 play_url → need-vip（实际 ${r.state}）`);
  ok(/会员已过期/.test(r.error || ''), `文案点明会员过期：「${r.error}」`);
  ok(!/取链失败|trackercdn/.test(r.error || ''), '不再出现「取链失败 / trackercdn」这种机器话');
}

{
  // 11b) 探针说会员有效（320k）→ 这首是付费数字专辑，别再冤枉会员
  stubFetch([
    { match: `hash=${PROBE_HASH}`, body: { status: 1, err_code: 0, data: { play_url: 'http://x/p.mp3', bitrate: 320, is_free_part: 0 } } },
    { match: SONGINFO, body: { status: 1, err_code: 0, data: { play_url: '', bitrate: 320, is_free_part: 0, privilege: 5 } } },
    { match: TRACKER, body: { status: 2 } },
  ]);
  _resetKugouProbe();
  const r = await kugouUrl(base, EMPTY_SONG, 3000, {});
  ok(r.ok === false && r.state === KUGOU_STATE.paid, `会员有效 + 空 play_url → paid（实际 ${r.state}）`);
  ok(/单独购买/.test(r.error || ''), `文案说明要单独购买：「${r.error}」`);
  ok(!/会员已过期/.test(r.error || ''), '会员有效时不能说「会员已过期」');
}

{
  // 11c) 探针也查不成（网络炸）→ 中性说法，不硬判会员过期
  stubFetch([
    { match: SONGINFO, body: { status: 1, err_code: 0, data: { play_url: '', bitrate: 320, is_free_part: 0 } } },
    { match: TRACKER, body: { status: 2 } },
  ]);
  _resetKugouProbe();
  const r = await kugouUrl(base, EMPTY_SONG, 3000, {});
  ok(r.ok === false && r.state === KUGOU_STATE.noLink, `探针查不成 → no-link（实际 ${r.state}）`);
  ok(!/会员已过期/.test(r.error || ''), '查不成会员状态时不下「会员过期」的结论');
}

// 12) 放出来的结果就是证据：拿到 320k 立刻把「会员已过期」改成「会员有效」
{
  stubFetch([{ match: SONGINFO, body: { err_code: 0, data: { play_url: 'http://x/a.mp3', bitrate: 128, is_free_part: 1 } } }]);
  _resetKugouProbe();
  await kugouProbeToken(base);
  ok(kugouSnapshot(base).state === KUGOU_STATE.vipExpired, '先摆成会员过期');
  noteKugouEvidence({ bitrate: 320, freePart: 0 });
  ok(kugouSnapshot(base).state === KUGOU_STATE.ok, '播到 320k 后卡片立刻改口「会员有效」（不用重扫、不用重启）');
  noteKugouEvidence({ bitrate: 128, freePart: 1 });
  ok(kugouSnapshot(base).state === KUGOU_STATE.vipExpired, '只给试听时反过来改回「会员已过期」');
  noteKugouEvidence({ bitrate: 128, freePart: 0 });
  ok(kugouSnapshot(base).state === KUGOU_STATE.vipExpired, '128k 且 free=0 不算证据，不覆盖已有结论');
}

// 13) 探针有有效期：5 分钟内复用，过期重打
{
  const { kugouEnsureProbe, PROBE_TTL_MS } = await import('./src/kugoupanel.js');
  let calls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes(SONGINFO)) {
      calls += 1;
      return { ok: true, json: async () => ({ err_code: 0, data: { play_url: 'http://x/b.mp3', bitrate: 320, is_free_part: 0 } }) };
    }
    throw new Error('没打桩');
  };
  await kugouProbeToken(base);
  const c1 = calls;
  await kugouEnsureProbe(base);
  ok(calls === c1, '5 分钟内的探针结果直接复用（不再打接口）');
  ok(PROBE_TTL_MS === 5 * 60 * 1000, '有效期是 5 分钟');
  await kugouEnsureProbe(base, 0);
  ok(calls === c1 + 1, '强制过期（maxAge=0）会真的重打一次');
}

// 12) 四态文案都不为空且互不相同
{
  const texts = [KUGOU_STATE.ok, KUGOU_STATE.vipExpired, KUGOU_STATE.loginExpired, KUGOU_STATE.noLogin].map(kugouStateText);
  ok(texts.every((t) => t && t.length > 6), '四种状态都有能看懂的文案');
  ok(new Set(texts).size === 4, '四种状态的文案各不相同');
}

globalThis.fetch = realFetch;
console.log(`\n全部通过：${pass} 项`);
