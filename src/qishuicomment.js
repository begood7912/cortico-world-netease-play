/**
 * 卡④「别人怎么说」+ 卡②「多少条留言」—— 汽水音乐评论区（4.0.38 接上）。
 *
 * 为什么单独一个模块：`comment.js` 一份缓存按 (歌名, 歌手) 记，三家的字段口径又各不相同
 * （网易云 total / 酷狗 count / QQ TotalCmNum / 汽水 total）。汽水再塞进同一份缓存，
 * 同名的歌就会互相顶掉 —— 所以照 `kugoucomment.js` 的做法，自己一份 `comments-qs.json`。
 *
 * 接口：`qishui.js` 的 `trackComments()` → `GET /luna/pc/comments?group_id=<trackId>`，
 * 返回 `{ list, total, hasMore }`，total 就是「评论共 N 条」。有 trackId 直查，不搜歌；
 * 拿不到 trackId（比如客户端只给了歌名）才回落到汽水搜索取第一条同名。
 *
 * 选法与另外三家一致：按赞数取前 5 条做池子，6 小时内每遍播放从池子里抽一条，不再联网。
 */
import { cachePath, songKey, readJson, writeJson } from './store.js';
import { trackComments, qishuiSearch } from './qishui.js';

const FILE = cachePath('comments-qs.json');
const TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
const MAX_CHARS = 200;
const POOL_SIZE = 5;

let cache = null;
const inflight = new Map();
const norm = (s) => String(s || '').toLowerCase().replace(/[（(].*?[)）]/g, '').replace(/[\s·\-—_]/g, '').trim();

/** 缓存键用 trackId 优先 —— 汽水同名的翻唱很多，按歌名分会串。 */
const key = (title, artist, trackId = '') => (String(trackId || '').trim()
  ? `id:${String(trackId).trim()}`
  : songKey(title, artist));

function readCache() {
  if (!cache) cache = readJson(FILE, {});
  return cache;
}

function writeCache(obj) {
  cache = obj;
  writeJson(FILE, obj);
}

function usable(text) {
  const t = String(text || '').trim();
  if (t.length < 8) return false;
  if (/https?:\/\/|www\.|\.com\b/i.test(t)) return false;
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(t)) return false;
  return true;
}

function flatten(text) {
  return String(text || '').replace(/\[[^\]]{1,8}\]/g, '').replace(/\s+/g, ' ').trim();
}

function capText(text) {
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 2)}…` : text;
}

/* ---------- 定位曲目 ---------- */

/** trackId → 直接用；没有就回汽水搜索挑第一条同名（歌名归一化后相等优先）。 */
async function resolve({ trackId = '', title = '', artist = '' } = {}) {
  const direct = String(trackId || '').trim();
  if (/^\d{6,}$/.test(direct)) return { ok: true, trackId: direct };
  const kw = `${title} ${artist || ''}`.trim();
  if (!kw) return { ok: false, error: '没有歌名也没有 trackId' };
  try {
    const r = await qishuiSearch(kw, { pagesize: 5 });
    const list = (r && r.list) || [];
    if (!list.length) return { ok: false, error: '汽水搜不到这首歌' };
    const want = norm(title);
    const hit = list.find((x) => norm(x.name) === want) || list[0];
    const id = String((hit && (hit.id || hit.qsId)) || '');
    if (!id) return { ok: false, error: '汽水这条没给 trackId' };
    return { ok: true, trackId: id, name: hit.name, artist: hit.artist };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ---------- 取评论 ---------- */

async function poolOf({ trackId = '', title = '', artist = '', count = POOL_SIZE } = {}) {
  const hit = await resolve({ trackId, title, artist });
  if (!hit.ok) return { ok: false, reason: 'not-found', error: hit.error };
  try {
    const j = await trackComments(hit.trackId, { count: 30 });
    const seen = new Set();
    const all = ((j && j.list) || [])
      .map((c) => ({
        text: flatten(c && c.content),
        likes: Math.max(0, Number((c && c.likes) || 0)),
        nick: String((c && c.user) || '').trim(),
      }))
      .filter((c) => usable(c.text))
      .filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)));
    if (!all.length) return { ok: false, reason: 'no-comment', error: '这首歌底下没有可用评论' };
    const items = all
      .sort((a, b) => b.likes - a.likes)
      .slice(0, Math.min(Math.max(1, Number(count) || POOL_SIZE), all.length))
      .map((c) => ({ ...c, text: capText(c.text) }));
    return { ok: true, items, total: Number((j && j.total) || 0), trackId: hit.trackId };
  } catch (e) {
    return { ok: false, reason: 'unavailable', error: String((e && e.message) || e) };
  }
}

/** 一批可用热评（默认 10 条），给本地文件那条「四源随机」链路复用。 */
export async function qsCommentPool({ trackId = '', title = '', artist = '', count = 10 } = {}) {
  return poolOf({ trackId, title, artist, count });
}

async function run({ trackId = '', title = '', artist = '' } = {}) {
  const r = await poolOf({ trackId, title, artist, count: POOL_SIZE + 1 });
  if (!r.ok) return r;
  const one = r.items[Math.floor(Math.random() * r.items.length)];
  const pool5 = r.items.slice(0, POOL_SIZE);
  return {
    ok: true,
    text: one.text,
    likes: one.likes,
    nick: one.nick,
    pool: pool5.length ? pool5 : [one],
    trackId: r.trackId,
    total: r.total,
    source: 'qishui',
  };
}

/* ---------- 读缓存 ---------- */

export function peekQsComment(title, artist, gen = null, trackId = '') {
  const all = readCache();
  const c = all[key(title, artist, trackId)];
  if (!c || !c.text) return null;
  if (Date.now() - (c.at || 0) > TTL_MS) return null;
  const pool5 = Array.isArray(c.pool) ? c.pool.filter((p) => p && p.text) : [];
  if (pool5.length > 1) {
    if (gen != null && Number(c.drawGen) !== Number(gen)) {
      const p = pool5[Math.floor(Math.random() * pool5.length)];
      c.text = p.text;
      c.likes = p.likes;
      c.nick = p.nick;
      c.drawGen = Number(gen);
      c.gen = Number(gen);
      writeCache(all);
    }
    return c;
  }
  if (gen != null && Number(c.gen) !== Number(gen)) return null;
  return c;
}

export function peekQsCommentFail(title, artist, trackId = '') {
  const c = readCache()[key(title, artist, trackId)];
  if (!c || c.text) return null;
  if (Date.now() - (c.at || 0) > FAIL_TTL_MS) return null;
  return String(c.reason || 'fail');
}

export function isQsCommentPending(title, artist, trackId = '') {
  return inflight.has(key(title, artist, trackId));
}

/** 卡②：读缓存里的 total（接口的 total 就是「评论共 N 条」）。 */
export function peekQsCommentTotal(title, artist, trackId = '') {
  const all = readCache();
  const c = all[key(title, artist, trackId)];
  if (!c || !c.text) return 0;
  if (Date.now() - (c.at || 0) > TTL_MS) return 0;
  return Number(c.total) || 0;
}

/** 卡②：只取条数、不挑评论。有 trackId 一次请求，没 trackId 先搜一次。 */
export async function qsCommentTotal({ trackId = '', title = '', artist = '' } = {}) {
  const hit = await resolve({ trackId, title, artist });
  if (!hit.ok) return { ok: false, total: 0, error: hit.error };
  try {
    const j = await trackComments(hit.trackId, { count: 1 });
    const n = Number((j && j.total) || 0);
    return n ? { ok: true, total: n, trackId: hit.trackId } : { ok: false, total: 0, error: '没读到留言数' };
  } catch (e) {
    return { ok: false, total: 0, error: String((e && e.message) || e) };
  }
}

export function generateQsComment({ title, artist, gen = null, trackId = '' } = {}) {
  const k = key(title, artist, trackId);
  const running = inflight.get(k);
  if (running) return running;

  const p = (async () => {
    let r;
    try {
      r = await run({ trackId, title, artist });
    } catch (e) {
      r = { ok: false, reason: 'unavailable', error: String((e && e.message) || e) };
    }
    const c = readCache();
    const rec = r.ok
      ? {
        at: Date.now(), text: r.text, likes: r.likes, nick: r.nick, trackId: r.trackId,
        total: r.total, gen: Number(gen) || 0,
        pool: Array.isArray(r.pool) ? r.pool : [],
        drawGen: Number(gen) || 0,
      }
      : { at: Date.now(), text: '', reason: r.reason || 'fail', error: r.error || '', gen: Number(gen) || 0 };
    c[k] = rec;
    /* 汽水客户端档拿不到 trackId（SMTC 只有歌名），面板 peek 时传空 → 键是歌名那支。
       同一条记录再挂一份在歌名键上，免得每轮轮询都当「没缓存」重新请求一次。 */
    const byName = songKey(title, artist);
    if (k !== byName) c[byName] = rec;
    writeCache(c);
    return r;
  })().finally(() => inflight.delete(k));

  inflight.set(k, p);
  return p;
}
