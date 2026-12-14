/**
 * 4.0.29（用户口径）：账号卡那一行要写清登录状态 + 时间。
 *   · 放歌时被判「登录已失效」→ 记一个 lost 标记（带时间、原因）
 *   · 验活通过 / 重新登录成功   → 记一个 ok 标记（带时间）
 * 状态行按最近那一次的结果说话：「登录有效（12-14 01:15 验过）」或「登录已失效」。
 *
 * 落盘 data/auth-lost.json：
 *   { kugou: { state: 'ok'|'lost', at: 1765…, why: '…' }, qq: {...}, netease: {...} }
 */
import { state, readJson, writeJson } from './store.js';

const FILE = () => state('auth-lost.json');

function norm(kind) {
  const k = String(kind || '').toLowerCase();
  return k === 'kugou' || k === 'qq' || k === 'netease' ? k : '';
}

function load() {
  const v = readJson(FILE(), null);
  return v && typeof v === 'object' ? v : {};
}

/** 记一笔「这家的登录已经失效」。why 只留一句给人看的话，超长截断。 */
export function markAuthLost(kind, why = '') {
  const k = norm(kind);
  if (!k) return false;
  const cur = load();
  cur[k] = { state: 'lost', at: Date.now(), why: String(why || '').slice(0, 200) };
  try { writeJson(FILE(), cur); } catch { /* 写不进去也不该影响放歌 */ }
  return true;
}

/** 验活通过 / 登录成功 / 取到直链：记下「这一刻是有效的」，卡片上就能写「几点验过」。
 *  `touch=false`（放歌顺手确认的那种）：只把 lost 撤掉，**不冒充验活时间** ——
 *  沿用上一次真正验活/登录的 at；没有就留 0，让卡片回落到「存 token / 存登录态那天」。
 *  已经是 ok 且十分钟内刚记过的不重复落盘。 */
export function markAuthOk(kind, opts = {}) {
  const k = norm(kind);
  if (!k) return false;
  const touch = opts.touch !== false;
  const cur = load();
  const old = cur[k];
  const oldAt = Number(old && old.at) || 0;
  if (!touch && old && old.state === 'ok') return true; /* 状态已经是 ok，什么都不用改 */
  if (touch && old && old.state === 'ok' && Date.now() - oldAt < 10 * 60 * 1000) return true;
  cur[k] = { state: 'ok', at: touch ? Date.now() : (old && old.state === 'ok' ? oldAt : 0), why: '' };
  try { writeJson(FILE(), cur); } catch { /* 同上 */ }
  return true;
}

/** 当前状态 { state, at, why }；没记录返回 null。 */
export function authStatusOf(kind) {
  const k = norm(kind);
  if (!k) return null;
  const v = load()[k];
  if (!v || typeof v !== 'object') return null;
  const at = Number(v.at) || 0;
  if (!at) return null;
  /* 兼容老结构（只有 {at, why}）：带 why 的算「失效」，没 why 的算「有效」 */
  const st = v.state === 'lost' ? 'lost' : v.state === 'ok' ? 'ok' : (v.why ? 'lost' : 'ok');
  return { state: st, at, why: String(v.why || '') };
}

/** 只在「被判失效」时返回那条；有效/没记录都返回 null（兼容老的布尔用法）。 */
export function authLostOf(kind) {
  const s = authStatusOf(kind);
  return s && s.state === 'lost' ? s : null;
}

/** 最近一次验活/登录成功的时间戳；没验过、或之后又被判失效了，都返回 0。 */
export function authOkAt(kind) {
  const s = authStatusOf(kind);
  return s && s.state === 'ok' ? s.at : 0;
}
