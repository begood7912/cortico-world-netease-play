/**
 * 卡④「别人怎么说」—— 酷狗评论区里的一条热评。
 *
 * 和网易云那套一样：纯 HTTP，不需要登录，也不需要酷狗客户端开着。
 * 实测接口 `m.comment.service.kugou.com/r/v1/rank/topliked`：
 *   - `topliked` 返回顺序并不严格按赞数，必须本地再按 `like.likenum` 排；
 *   - 每页最多 40 条，卡④只用第一页；
 *   - 任意音质 hash 都指向同一个评论区，取 128k 的 hash 就够。
 *
 * 选法跟网易云一致：点赞最高的 5 条里随机挑 1 条；缓存 6 小时，失败负缓存 30 分钟。
 */
import { createHash } from 'node:crypto';
import { cachePath, songKey, readJson, writeJson } from './store.js';
import { kugouResolve } from './playlink.js';

const FILE = cachePath('comments-kg.json');
const TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
const MAX_CHARS = 200;
const SECRET = 'OIlwieks28dk2k092lksi2UIkp';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

let cache = null;
const inflight = new Map();
// 0.1.47：带图筛选单独一份缓存键，切开关时不会拿到上一份不带图的结果。
const key = (title, artist, withPic = false) => `${songKey(title, artist)}${withPic ? '|pic' : ''}`;

function readCache() {
  if (!cache) cache = readJson(FILE, {});
  return cache;
}

function writeCache(obj) {
  cache = obj;
  writeJson(FILE, obj);
}

function md5(s) {
  return createHash('md5').update(s).digest('hex');
}

function sign(params) {
  const raw = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('');
  return md5(SECRET + raw + SECRET);
}

function usable(text) {
  const t = String(text || '').trim();
  if (t.length < 8) return false;
  if (/https?:\/\/|www\.|\.com\b/i.test(t)) return false;
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(t)) return false;
  return true;
}

function flatten(text) {
  // 酷狗评论里的表情是 `[流泪]` 这种方括号标记，念出来很怪，先去掉
  return String(text || '').replace(/\[[^\]]{1,8}\]/g, '').replace(/\s+/g, ' ').trim();
}

/** 取一页评论；rank 只接受 topliked / newest。 */
async function page(hash, rank) {
  const params = {
    dfid: '0',
    mid: '16249512204336365674023395779019',
    clienttime: String(Date.now()),
    uuid: '0',
    extdata: hash,
    appid: '1005',
    code: 'fc4be23b4e972707f36b8a828a93ba8a',
    schash: hash,
    clientver: '11409',
    p: '1',
    clienttoken: '',
    pagesize: '40',
    ver: '10',
    kugouid: '0',
  };
  params.signature = sign(params);
  const qs = Object.keys(params).map((k) => `${k}=${encodeURIComponent(params[k])}`).join('&');
  const res = await fetch(`http://m.comment.service.kugou.com/r/v1/rank/${rank}?${qs}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`http ${res.status}`);
  const j = await res.json();
  if (j && j.err_code && j.err_code !== 0) throw new Error(`err_code ${j.err_code}`);
  return j;
}

function hasPic(c) {
  const im = c && c.images;
  if (Array.isArray(im)) return im.length > 0;
  return typeof im === 'string' && /^https?:\/\//i.test(im.trim());
}

/* 4.0.37（用户口径 2026-12-21）：一次存 5 条池子，6 小时内每遍从池子里抽一条（不再联网）。
   带图模式仍是「有图优先、一条有图的都没有才回退纯文字」，与 run() 同口径。 */
const POOL_SIZE = 5;

function pickPool(j, withPic = false) {
  const list = Array.isArray(j && j.list) ? j.list : [];
  const all = list
    .map((c) => ({
      text: flatten(c && c.content),
      likes: Math.max(0, Number((c && c.like && c.like.likenum) || 0)),
      nick: String((c && c.user_name) || '').trim(),
      hasPic: hasPic(c),
    }))
    .filter((c) => usable(c.text));
  const pool = withPic ? all.filter((c) => c.hasPic) : all;
  if (!pool.length) return [];
  const sorted = pool.slice().sort((a, b) => b.likes - a.likes).slice(0, Math.min(POOL_SIZE, pool.length));
  return sorted.map((p) => ({ ...p, text: p.text.length > MAX_CHARS ? `${p.text.slice(0, MAX_CHARS - 2)}…` : p.text }));
}

function pickOne(j, withPic = false) {
  const pool = pickPool(j, withPic);
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * 酷狗「一批」可用热评（默认 10 条），给本地文件每次播放随机抽一条用。
 * 勾了「只看带图」时有图优先，一张图都没有就退回纯文字（跟 run() 同口径）。
 */
export async function kgCommentPool({ title, artist, withPic = false, count = 10 } = {}) {
  const hit = await kugouResolve(title, artist);
  if (!hit || !hit.ok || !hit.hash) return { ok: false, reason: 'not-found', error: (hit && hit.error) || '' };
  let lastErr = '';
  for (const rank of ['topliked', 'newest']) {
    try {
      const j = await page(hit.hash, rank);
      const list = Array.isArray(j && j.list) ? j.list : [];
      const seen = new Set();
      let all = list
        .map((c) => ({
          text: flatten(c && c.content),
          likes: Math.max(0, Number((c && c.like && c.like.likenum) || 0)),
          nick: String((c && c.user_name) || '').trim(),
          hasPic: hasPic(c),
        }))
        .filter((c) => usable(c.text))
        .filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)));
      if (withPic) {
        const withPics = all.filter((c) => c.hasPic);
        if (withPics.length) all = withPics;
      }
      if (!all.length) { lastErr = withPic ? 'no-pic-comment' : 'no-comment'; continue; }
      const items = all
        .sort((a, b) => b.likes - a.likes)
        .slice(0, Math.max(1, Number(count) || 10))
        .map((c) => ({ ...c, text: c.text.length > MAX_CHARS ? `${c.text.slice(0, MAX_CHARS - 2)}…` : c.text }));
      return { ok: true, items, total: Number((j && j.count) || 0), songId: hit.mixSongId };
    } catch (e) {
      lastErr = String((e && e.message) || e);
    }
  }
  return { ok: false, reason: 'no-comment', error: lastErr };
}

async function run({ title, artist, withPic = false }) {  const hit = await kugouResolve(title, artist);
  if (!hit || !hit.ok || !hit.hash) return { ok: false, reason: 'not-found', error: (hit && hit.error) || '' };
  let lastErr = '';
  for (const rank of ['topliked', 'newest']) {
    try {
      const j = await page(hit.hash, rank);
      const one = pickOne(j, withPic);
      if (!one) { lastErr = withPic ? 'no-pic-comment' : 'no-comment'; continue; }
      const pool5 = pickPool(j, withPic && one.hasPic === true);
      return {
        ok: true,
        text: one.text,
        likes: one.likes,
        nick: one.nick,
        hasPic: one.hasPic === true,
        pool: pool5.length ? pool5 : [one],
        songId: hit.mixSongId,
        songArtist: String(hit.name && hit.artist ? `${hit.artist}` : artist || ''),
        total: Number((j && j.count) || 0),
        source: 'kugou',
      };
    } catch (e) {
      lastErr = String((e && e.message) || e);
    }
  }
  /* 4.0.33（用户报「父亲的散文诗·徐俊雅 没找到这首的评论」）：勾了「带图评论」时，
     只要这首歌底下没人发图，整条就被判成没评论 —— 其实文字评论一大把。
     带图优先、拿不到就退回纯文字（hasPic=false），别让卡④ 空白。 */
  if (withPic) {
    try {
      const r = await run({ title, artist, withPic: false });
      if (r && r.ok) return { ...r, hasPic: false, noPic: true };
    } catch { /* 退回也失败就按原来的错 */ }
  }
  return { ok: false, reason: 'no-comment', error: lastErr };
}

export function peekKgComment(title, artist, gen = null, withPic = false) {
  const all = readCache();
  const c = all[key(title, artist, withPic)];
  if (!c || !c.text) return null;
  if (Date.now() - (c.at || 0) > TTL_MS) return null;
  /* 4.0.37（用户口径）：一次存 5 条、6 小时内每遍 5 选 1，不联网重抓。 */
  const pool5 = Array.isArray(c.pool) ? c.pool.filter((p) => p && p.text) : [];
  if (pool5.length > 1) {
    if (gen != null && Number(c.drawGen) !== Number(gen)) {
      const p = pool5[Math.floor(Math.random() * pool5.length)];
      c.text = p.text;
      c.likes = p.likes;
      c.nick = p.nick;
      c.hasPic = p.hasPic === true;
      c.drawGen = Number(gen);
      c.gen = Number(gen);
      writeCache(all);
    }
    return c;
  }
  if (gen != null && Number(c.gen) !== Number(gen)) return null;
  return c;
}

export function peekKgCommentFail(title, artist, withPic = false) {
  const c = readCache()[key(title, artist, withPic)];
  if (!c || c.text) return null;
  if (Date.now() - (c.at || 0) > FAIL_TTL_MS) return null;
  return String(c.reason || 'fail');
}

export function isKgCommentPending(title, artist, withPic = false) {
  return inflight.has(key(title, artist, withPic));
}

/** 卡②「多少条留言」：读缓存里的 j.count（带图/不带图两份缓存都看一眼）。 */
export function peekKgCommentTotal(title, artist) {
  const cacheObj = readCache();
  const c = cacheObj[key(title, artist, false)] || cacheObj[key(title, artist, true)];
  if (!c || !c.text) return 0;
  if (Date.now() - (c.at || 0) > TTL_MS) return 0;
  return Number(c.total) || 0;
}

/** 只取「这首歌有多少条留言」—— 卡② 用，不挑评论（接口的 count 就是全量条数）。 */
export async function kgCommentTotal({ title, artist } = {}) {
  const hit = await kugouResolve(title, artist);
  if (!hit || !hit.ok || !hit.hash) return { ok: false, total: 0, error: (hit && hit.error) || '酷狗搜不到这首歌' };
  try {
    const j = await page(hit.hash, 'topliked');
    const n = Number(j && j.count) || 0;
    return n ? { ok: true, total: n, songId: hit.mixSongId } : { ok: false, total: 0, error: '没读到留言数' };
  } catch (e) {
    return { ok: false, total: 0, error: String((e && e.message) || e) };
  }
}

export function generateKgComment({ title, artist, gen = null, withPic = false }) {
  const k = key(title, artist, withPic);
  const running = inflight.get(k);
  if (running) return running;

  const p = (async () => {
    let r;
    try {
      r = await run({ title, artist, withPic });
    } catch (e) {
      r = { ok: false, reason: 'unavailable', error: String((e && e.message) || e) };
    }
    const c = readCache();
    c[k] = r.ok
      ? {
        at: Date.now(), text: r.text, likes: r.likes, nick: r.nick, songId: r.songId, songArtist: r.songArtist || '',
        total: r.total, hasPic: r.hasPic === true, gen: Number(gen) || 0,
        /* 4.0.37：5 条池子 + 这次抽签用的 gen */
        pool: Array.isArray(r.pool) ? r.pool : [],
        drawGen: Number(gen) || 0,
      }
      : { at: Date.now(), text: '', reason: r.reason || 'fail', error: r.error || '', gen: Number(gen) || 0 };
    writeCache(c);
    return r;
  })().finally(() => inflight.delete(k));

  inflight.set(k, p);
  return p;
}
