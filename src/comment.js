/**
 * 卡④「别人怎么说」—— 网易云评论区里的一条热评。
 *
 * 关键发现：评论和搜索**都不需要 cookie、不需要 CDP**，就是普通公开 HTTP。
 * 实测：`POST /api/cloudsearch/pc` 搜歌 200；`GET /api/v1/resource/comments/R_SO_4_<id>`
 * 返回 hotComments 15 条 + comments 20 条 + total（《平凡之路》256839 条）。
 * 所以这里不走 CDP，快得多，客户端没开也能读。
 *
 * 每条评论带：content、likedCount、user.nickname、time。
 * 选法（0.0.1.6.4 起）：点赞最高的 **5 条里随机挑一条** —— 以前是「≥51 字的里面取赞最多的」，
 * 同一首歌每次听都念同一条，太死。候选池只在热评里挑，不至于抽到无人问津的那条。
 *
 * 缓存 6 小时（评论不怎么变）；失败负缓存 30 分钟。
 * 遇 429/403 → 冷却 60 秒不再请求，别把自己打进限流。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cachePath, songKey, readJson, writeJson } from './store.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// 0.1.39：卡④ 跟当前音源走 —— 酷狗客户端/MPV·酷狗时读酷狗评论区，网易云时仍走本文件。
import { peekKgComment, peekKgCommentFail, isKgCommentPending, generateKgComment, peekKgCommentTotal, kgCommentTotal } from './kugoucomment.js';
// 0.2.71：QQ 音源的评论走「精彩评论」页面抓取（接口已封，详见 qqcomment.js 头部说明）。
import { peekQqComment, peekQqCommentFail, isQqCommentPending, generateQqComment, peekQqCommentTotal, qqCommentTotal } from './qqcomment.js';
// 4.0.38：汽水音乐也有评论接口（/luna/pc/comments，按 trackId 直查），单独一份缓存，别和另外三家串源。
import { peekQsComment, peekQsCommentFail, isQsCommentPending, generateQsComment, peekQsCommentTotal, qsCommentTotal } from './qishuicomment.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = cachePath('comments.json');
const TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
/** 上限：再长就截断，一整段贴出来卡装不下。0.4.4 从 120 放到 200 —— 用户要「引一大段原文」。 */
const MAX_CHARS = 200;
const BASE = 'https://music.163.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

let cache = null;
let blockedUntil = 0;
const inflight = new Map();

const key = songKey;

function readCache() {
  // 0.16.99：读写都走 store；内存里那份仍在，命中就不碰盘
  if (!cache) cache = readJson(FILE, {});
  return cache;
}

function writeCache(obj) {
  cache = obj;
  writeJson(FILE, obj);
}

/** 同步读结果。没有（或过期）返回 null。 */
export function peekComment(title, artist, gen = null, source = 'netease', withPic = false, trackId = '') {
  if (source === 'kugou') return peekKgComment(title, artist, gen, withPic);
  if (source === 'qq') return peekQqComment(title, artist, gen);
  if (source === 'qishui') return peekQsComment(title, artist, gen, trackId);
  const all = readCache();
  const c = all[key(title, artist)];
  if (!c || !c.text) return null;
  if (Date.now() - (c.at || 0) > TTL_MS) return null;
  /* 4.0.37（用户口径 2026-12-21）：一次存 5 条、6 小时内每遍「5 选 1」。
     换曲/重播（gen 变）时不再联网重抓，直接从池子里抽一条；同一遍内（gen 不变）保持稳定，
     面板 2 秒轮询不会来回跳。旧缓存没有池子时沿用老规矩：gen 变了就重抓。 */
  const pool5 = Array.isArray(c.pool) ? c.pool.filter((p) => p && p.text) : [];
  if (pool5.length > 1) {
    if (gen != null && Number(c.drawGen) !== Number(gen)) {
      const p = pool5[Math.floor(Math.random() * pool5.length)];
      c.text = p.text;
      c.likes = p.likes;
      c.nick = p.nick;
      if (p.hot != null) c.hot = p.hot === true;
      c.drawGen = Number(gen);
      c.gen = Number(gen);
      writeCache(all);
    }
    return c;
  }
  if (gen != null && Number(c.gen) !== Number(gen)) return null;
  return c;
}

/** 同步读失败记录。返回 reason 字符串或 null。 */
export function peekCommentFail(title, artist, source = 'netease', withPic = false, trackId = '') {
  if (source === 'kugou') return peekKgCommentFail(title, artist, withPic);
  if (source === 'qq') return peekQqCommentFail(title, artist);
  if (source === 'qishui') return peekQsCommentFail(title, artist, trackId);
  const c = readCache()[key(title, artist)];
  if (!c || c.text) return null;
  if (Date.now() - (c.at || 0) > FAIL_TTL_MS) return null;
  return String(c.reason || 'fail');
}

export function isCommentPending(title, artist, source = 'netease', withPic = false, trackId = '') {
  if (source === 'kugou') return isKgCommentPending(title, artist, withPic);
  if (source === 'qq') return isQqCommentPending(title, artist);
  if (source === 'qishui') return isQsCommentPending(title, artist, trackId);
  return inflight.has(key(title, artist));
}

/* ------------------------------------------------------------------ */
/* 卡② 顶上那行的「多少条留言」（三家统一口径）                        */
/* ------------------------------------------------------------------ */
/*
 * 用户口径（0.2.72）：原来显示「多少人喜欢」——酷狗换网页后收藏数查不到，
 * 网易云的红心数也读不到了，三家只剩评论接口还稳定给总数。所以这一行统一成
 * 「多少条留言」：网易云 `total`、酷狗 `count`、QQ `data.TotalCmNum`（= 页面「评论共 N 条」）。
 */

const TOT_FILE = cachePath('comment-totals.json');
const TOT_TTL_MS = 6 * 60 * 60 * 1000;
const TOT_FAIL_MS = 30 * 60 * 1000;
let totCache = null;
const totInflight = new Map();

function readTot() {
  if (!totCache) totCache = readJson(TOT_FILE, {});
  return totCache;
}

function writeTot(obj) {
  totCache = obj;
  writeJson(TOT_FILE, obj);
}

const totKey = (source, title, artist) => `${source}|${songKey(title, artist)}`;

/** 数字 → 「1.2 万条留言」/「3964 条留言」；0 返回空串（不显示）。 */
export function commentCountLabel(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v <= 0) return '';
  const trim = (x) => String(Math.round(x * 10) / 10).replace(/\.0$/, '');
  if (v >= 100000000) return `${trim(v / 100000000)} 亿条留言`;
  if (v >= 10000) return `${trim(v / 10000)} 万条留言`;
  return `${v} 条留言`;
}

/** 播报开头那句：「周杰伦的《稻香》，有 9.1 万条留言。」 */
export function commentSentence({ artist, title, count } = {}) {
  const who = String(artist || '').trim();
  const name = String(title || '').trim();
  const lb = commentCountLabel(count);
  if (!name || !lb) return '';
  return `${who ? `${who}的` : ''}《${name}》，有 ${lb}。`;
}

/** 同步读：先看总数缓存，再退回卡④ 的评论缓存（各家各取各的字段）。 */
export function peekCommentTotal(title, artist, source = 'netease', trackId = '') {
  const t = String(title || '').trim();
  if (!t) return 0;
  const hit = readTot()[totKey(source, t, artist)];
  if (hit && hit.total > 0 && Date.now() - (hit.at || 0) <= TOT_TTL_MS) return Number(hit.total) || 0;
  if (source === 'kugou') return peekKgCommentTotal(t, artist);
  if (source === 'qq') return peekQqCommentTotal(t, artist);
  if (source === 'qishui') return peekQsCommentTotal(t, artist, trackId);
  const c = readCache()[key(t, artist)];
  if (!c || !c.text) return 0;
  if (Date.now() - (c.at || 0) > TTL_MS) return 0;
  return Number(c.total) || 0;
}

/** 网易云这一首的留言数：有正在放的 songId 就直接查，没有才搜歌（匿名搜出来的常常是翻唱版）。 */
async function neteaseTotal(title, artist, songid = '') {
  const direct = String(songid || '').trim();
  if (/^\d{4,}$/.test(direct)) {
    try {
      const j = await api(`/api/v1/resource/comments/R_SO_4_${direct}?limit=1&offset=0`);
      if (j && (!j.code || j.code === 200)) return { ok: true, total: Number(j.total) || 0, songId: Number(direct) };
    } catch { /* 直接查失败再走搜歌 */ }
  }
  const cands = await findSongs(title, artist);
  if (!cands.length) return { ok: false, total: 0, error: '网易云搜不到这首歌' };
  /* 匿名搜索里原唱常常整页都没有（《告白气球》只回翻唱版，《稻香》回的是 6 条评论的版本）。
     这一行只负责显示数字，宁可不显示也不能挂错人的数：必须歌名 + 歌手都对得上才算。 */
  const strict = cands.filter((c) => c.nameHit && c.artistHit);
  if (!strict.length) return { ok: false, total: 0, error: '匿名搜索没有原唱版本' };
  let best = null;
  let lastErr = '';
  for (const cand of strict) {
    try {
      const j = await api(`/api/v1/resource/comments/R_SO_4_${cand.id}?limit=1&offset=0`);
      if (!j || (j.code && j.code !== 200)) { lastErr = `code ${j && j.code}`; continue; }
      const n = Number(j.total) || 0;
      /* 同一档里挑留言最多的那个：匿名搜索里排第一的常是翻唱（《稻香》就搜到过只有 6 条的版本）。 */
      if (!best || n > best.total) best = { ok: true, total: n, songId: cand.id };
    } catch (e) {
      lastErr = String((e && e.message) || e);
      if (/冷却/.test(lastErr)) break;
    }
  }
  return best || { ok: false, total: 0, error: lastErr || '没读到留言数' };
}

/**
 * 取「这首歌有多少条留言」。同一首并发合并，成功缓存 6 小时、失败 30 分钟。
 * 卡② 面板只在没有缓存时后台补一次；播报开头那句会等它（最多一次网络往返）。
 */
export function commentTotal({ title, artist, source = 'netease', songmid = '', songid = '', trackId = '' } = {}) {
  const t = String(title || '').trim();
  if (!t) return Promise.resolve({ ok: false, total: 0, error: 'no-song' });
  const k = totKey(source, t, artist);
  const hit = readTot()[k];
  if (hit && Date.now() - (hit.at || 0) < (hit.total > 0 ? TOT_TTL_MS : TOT_FAIL_MS)) {
    return Promise.resolve({ ok: hit.total > 0, total: Number(hit.total) || 0, cached: true, error: hit.error || '' });
  }
  const running = totInflight.get(k);
  if (running) return running;

  const p = (async () => {
    let r;
    try {
      if (source === 'kugou') r = await kgCommentTotal({ title: t, artist });
      else if (source === 'qq') r = await qqCommentTotal({ title: t, artist, songmid, songid });
      else if (source === 'qishui') r = await qsCommentTotal({ trackId, title: t, artist });
      else r = await neteaseTotal(t, artist, songid);
    } catch (e) {
      r = { ok: false, total: 0, error: String((e && e.message) || e) };
    }
    const obj = readTot();
    obj[k] = { at: Date.now(), total: Number(r.total) || 0, error: r.ok ? '' : String(r.error || '') };
    writeTot(obj);
    return r;
  })().finally(() => totInflight.delete(k));

  totInflight.set(k, p);
  return p;
}

async function api(path, init) {
  if (Date.now() < blockedUntil) throw new Error('接口冷却中');
  const res = await fetch(BASE + path, {
    ...init,
    headers: {
      'User-Agent': UA,
      Referer: 'https://music.163.com/',
      Accept: 'application/json',
      ...(init && init.headers),
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) {
    if (res.status === 429 || res.status === 403 || res.status >= 500) blockedUntil = Date.now() + 60_000;
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * 搜歌拿候选 songId。三个入口轮着试，跟取歌词那套同一个道理：search/get 会突然 405。
 * 返回前 3 个候选 —— 搜出来的第一条不一定是原唱（「稻香」就搜到过只有 6 条评论的版本）。
 */
async function findSongs(title, artist) {
  const q = encodeURIComponent(`${title} ${artist || ''}`.trim());
  const songs = [];
  const routes = [
    { path: '/api/cloudsearch/pc', method: 'POST', body: `s=${q}&type=1&offset=0&limit=10` },
    { path: `/api/search/get/web?s=${q}&type=1&offset=0&limit=10`, method: 'GET' },
  ];
  for (const r of routes) {
    try {
      const j = await api(r.path, r.method === 'POST'
        ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: r.body }
        : { method: 'GET' });
      const list = (j && j.result && (j.result.songs || j.result.list)) || [];
      if (list.length) {
        songs.push(...list);
        break;
      }
    } catch { /* 换下一个 */ }
  }
  if (!songs.length) return [];
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const byArtist = (s) => (s.artists || s.ar || []).some((a) => {
    const n = String(a.name || '');
    return n && (n.includes(artist) || String(artist).includes(n));
  });
  // 歌手对得上的排前面，其次才是歌名一致 —— 谁唱的比叫什么更要紧。
  // 以前两个权重一样、只按「歌名 + 歌手」相加排序，结果同名不同人的两首歌
  // 挤在同一档里，后面比评论数时就会挑到别人的版本去。
  const scored = songs.map((s, i) => ({
    s,
    i,
    nameHit: norm(s.name) === norm(title),
    artistHit: artist ? byArtist(s) : false,
  }));
  scored.sort((a, b) => (((Number(b.artistHit) * 2) + Number(b.nameHit)) - ((Number(a.artistHit) * 2) + Number(a.nameHit)) || a.i - b.i));
  return scored.slice(0, 5).map(({ s, nameHit, artistHit }) => ({
    id: Number(s.id),
    name: String(s.name || ''),
    artist: (s.artists || s.ar || []).map((a) => a.name).join('/'),
    nameHit,
    artistHit,
  }));
}

/** 太短的、带网址的、纯表情的都不要 —— 念出来没内容。 */
function usable(text) {
  const t = String(text || '').trim();
  if (t.length < 8) return false;
  if (/https?:\/\/|www\.|\.com\b/i.test(t)) return false;
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(t)) return false;
  return true;
}

function flatten(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

/**
 * 返回一段可用的评论正文。
 *
 * 用户定的规则（0.0.1.6.4）：**点赞最高的五条里随机挑一条**。
 * 早先是「字数 ≥ 51 的里面取赞最多的那一条」—— 问题是每次听同一首歌永远是同一条，
 * 一条评论读两遍就没意思了。现在把候选池放宽到「热评 + 最新」里点赞前 5 ，
 * 每次生成随机抽一条，缓存期内（6 小时）固定，所以面板和播报不会来回跳。
 */
const cap = (t) => (t.length > MAX_CHARS ? `${t.slice(0, MAX_CHARS - 2)}…` : t);

function collect(j) {
  const hot = Array.isArray(j && j.hotComments) ? j.hotComments : [];
  const recent = Array.isArray(j && j.comments) ? j.comments : [];
  return [...hot, ...recent]
    .map((c) => ({
      text: flatten(c && c.content),
      likes: Number.isFinite(c && c.likedCount) ? Math.max(0, c.likedCount) : 0,
      nick: String((c && c.user && c.user.nickname) || '').trim(),
      hot: hot.includes(c),
    }))
    .filter((c) => usable(c.text));
}

/**
 * 4.0.37（用户口径 2026-12-21）：一次取 5 条存成池子，6 小时内每遍从池子里抽一条。
 * 原来只存抽中的那一条、换曲就联网重抓 —— 池子留着以后，6 小时内重听同一首不再发请求。
 */
const POOL_SIZE = 5;

function pickPool(j) {
  const all = collect(j);
  if (!all.length) return [];
  return all
    .slice()
    .sort((a, b) => b.likes - a.likes)
    .slice(0, POOL_SIZE)
    .map((p) => ({ ...p, text: cap(p.text) }));
}

function pickOne(j) {
  const pool = pickPool(j);
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

async function run({ title, artist }) {
  const cands = await findSongs(title, artist);
  if (!cands.length) return { ok: false, reason: 'not-found' };

  /*
   * 选哪一个 songId，按三级收：
   *   1. 歌名对 + 歌手对（最稳）
   *   2. 歌手对（歌名带副标题、加了括号注的那种）
   *   3. 歌名对（歌手名写法差得太多时只能将就）
   * 以前只有「歌名对得上」这一级，再在里面比评论总数 ——
   * 同名不同演唱者的两首歌就都在这一级里，谁评论多就念谁，
   * 于是《永夜》石岩版读到的是谭维维版的评论。歌手能认出来时必须按歌手来。
   */
  const strict = cands.filter((c) => c.nameHit && c.artistHit);
  const byArtistOnly = cands.filter((c) => c.artistHit);
  const named = cands.filter((c) => c.nameHit);
  const pool = strict.length ? strict : (byArtistOnly.length ? byArtistOnly : named);

  let best = null;
  let lastErr = null;
  for (const cand of pool) {
    try {
      const j = await api(`/api/v1/resource/comments/R_SO_4_${cand.id}?limit=30&offset=0`);
      if (!j || (j.code && j.code !== 200)) { lastErr = `code ${j && j.code}`; continue; }
      const total = Number(j.total) || 0;
      /* 4.0.37：整池取 5 条，one 只是「这次先显示的那条」。 */
      const pool5 = pickPool(j);
      if (!pool5.length) { lastErr = 'no-comment'; continue; }
      const one = pool5[Math.floor(Math.random() * pool5.length)];
      const rec = { song: cand, total, one, pool: pool5, likes: one.likes, nick: one.nick, text: one.text };
      if (!best || total > best.total) best = rec;
      if (total >= 5000) break;
    } catch (e) {
      lastErr = String((e && e.message) || e);
      if (/冷却/.test(lastErr)) break;
    }
  }
  if (!best) return { ok: false, reason: 'no-comment', error: lastErr || '' };
  return {
    ok: true,
    text: best.text,
    likes: best.likes,
    nick: best.nick,
    songId: best.song.id,
    // 把选中的那个版本带出去，面板/日志里能看出「念的是谁唱的」
    songArtist: best.song.artist,
    total: best.total,
    /* 4.0.37：5 条池子一起落盘，peek 时按「这一遍」从池子里抽。 */
    pool: best.pool || [],
  };
}

/**
 * 取这首歌的「一批」可用热评（默认 10 条），给本地文件的「播一遍抽一条」用。
 * 选版本的口径与 run() 完全一致：歌名+歌手 > 歌手 > 歌名，同一档里取留言最多的版本。
 */
export async function neteaseCommentPool({ title, artist, count = 10 } = {}) {
  const cands = await findSongs(title, artist);
  if (!cands.length) return { ok: false, reason: 'not-found' };
  const strict = cands.filter((c) => c.nameHit && c.artistHit);
  const byArtistOnly = cands.filter((c) => c.artistHit);
  const named = cands.filter((c) => c.nameHit);
  const pool = strict.length ? strict : (byArtistOnly.length ? byArtistOnly : named);

  let best = null;
  let lastErr = null;
  for (const cand of pool) {
    try {
      const j = await api(`/api/v1/resource/comments/R_SO_4_${cand.id}?limit=30&offset=0`);
      if (!j || (j.code && j.code !== 200)) { lastErr = `code ${j && j.code}`; continue; }
      const total = Number(j.total) || 0;
      const hot = Array.isArray(j.hotComments) ? j.hotComments : [];
      const recent = Array.isArray(j.comments) ? j.comments : [];
      const seen = new Set();
      const items = [...hot, ...recent]
        .map((c) => ({
          text: flatten(c && c.content),
          likes: Number.isFinite(c && c.likedCount) ? Math.max(0, c.likedCount) : 0,
          nick: String((c && c.user && c.user.nickname) || '').trim(),
        }))
        .filter((c) => usable(c.text))
        .filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)))
        .sort((a, b) => b.likes - a.likes)
        .slice(0, Math.max(1, Number(count) || 10))
        .map((c) => ({ ...c, text: c.text.length > MAX_CHARS ? `${c.text.slice(0, MAX_CHARS - 2)}…` : c.text }));
      if (!items.length) { lastErr = 'no-comment'; continue; }
      const rec = { total, items };
      if (!best || total > best.total) best = rec;
      if (total >= 5000) break;
    } catch (e) {
      lastErr = String((e && e.message) || e);
      if (/冷却/.test(lastErr)) break;
    }
  }
  if (!best) return { ok: false, reason: 'no-comment', error: lastErr || '' };
  return { ok: true, items: best.items, total: best.total };
}

/** 读一首歌的一条热评。同一首歌并发调用会合并成一次。 */
export function generateComment({ title, artist, gen = null, source = 'netease', withPic = false, songmid = '', songid = '', trackId = '' }) {
  if (source === 'kugou') return generateKgComment({ title, artist, gen, withPic });
  // 0.2.71：QQ 走「精彩评论」接口；0.2.78：有数字 songid 就直接查，songmid 也能就地换算，都没有才搜索。
  if (source === 'qq') return generateQqComment({ title, artist, gen, withPic, songmid, songid });
  /* 4.0.38：汽水按正在放的 trackId 直查自己的评论区（没有 id 就回汽水搜索找同名） */
  if (source === 'qishui') return generateQsComment({ title, artist, gen, trackId });
  const k = key(title, artist);
  const running = inflight.get(k);
  if (running) return running;

  const p = (async () => {
    let r;
    try {
      r = await run({ title, artist });
    } catch (e) {
      r = { ok: false, reason: 'unavailable', error: String((e && e.message) || e) };
    }
    const c = readCache();
    c[k] = r.ok
      ? {
        at: Date.now(), text: r.text, likes: r.likes, nick: r.nick, songId: r.songId, songArtist: r.songArtist || '',
        total: r.total, gen: Number(gen) || 0,
        /* 4.0.37：5 条池子 + 这次抽签用的 gen（每遍抽一次，池子 6 小时有效） */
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
