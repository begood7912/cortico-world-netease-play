/**
 * 本地文件（下好的 MP3/FLAC）的卡④ 评论（#93，用户口径 2026-12-15）：
 *   「先多源搜索 按有源的直接去取 如果多源都有 随机选一个源取」
 *   「改10条 每次播放10条随机1条」
 *
 * 本地文件没有那家的 songid/songmid，只看得到文件名里的「歌手 - 歌名」。
 * 以前面板一律按网易云搜，QQ/汽水独有的歌就整卡空白。现在：
 *   ① 网易云 / 酷狗 / QQ / 汽水 四家并行按「歌名 + 歌手」搜一遍；
 *   ② 只认歌名对得上（括号版本号允许）且歌手对得上的才算「有源」；
 *   ③ 只有一家有就用它；多家都有就随机抽一家；一家都没有才判没评论；
 *   ④ 选中的那家一次存下 10 条热评，之后**每一遍播放**从这 10 条里随机抽 1 条。
 *
 * 结果单独落 `local-comments.json`（6 小时 / 失败 30 分钟），
 * 选源、10 条评论、当前播的是第几条一起缓存 —— 同一遍播放不会来回跳。
 */
import { cachePath, songKey, readJson, writeJson } from './store.js';
import { neteaseSearch } from './neteasepanel.js';
import { kugouSearch } from './kugoupanel.js';
import { qqSearch } from './qqpanel.js';
import { qishuiSearch, trackComments } from './qishui.js';
import { neteaseCommentPool } from './comment.js';
import { kgCommentPool } from './kugoucomment.js';
import { qqCommentPool } from './qqcomment.js';

const FILE = cachePath('local-comments.json');
const TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
const MAX_CHARS = 200;
const PAGE = 20;
const POOL_SIZE = 10;
const SOURCES = ['netease', 'kugou', 'qq', 'qishui'];

let cache = null;
const inflight = new Map();

const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const key = songKey;

function readCache() {
  if (!cache) cache = readJson(FILE, {});
  return cache;
}

function writeCache(obj) {
  cache = obj;
  writeJson(FILE, obj);
}

/** 歌名比对：全半角统一、小写、去空格标点；结尾的「(Live)」「（原版）」先摘掉。 */
function normTitle(v) {
  let s = str(v)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '');
  s = s.replace(/(\([^)]*\)|\[[^\]]*\]|【[^】]*】|《[^》]*》)$/g, '');
  return s.replace(/[\-_.·・,，。！!？?：:'"“”‘’()（）\[\]【】<>《》/&+~～|\\]/g, '');
}

const artistList = (v) => str(v).split(/[\/、,&]/).map((x) => normTitle(x)).filter(Boolean);

function artistHit(item, artist) {
  const want = normTitle(artist);
  if (!want) return true;                     // 文件名没带歌手：只能按歌名认
  return artistList(item.artist || item.singer).some((a) => a && (a === want || a.includes(want) || want.includes(a)));
}

/** 一条搜索结果是不是「这个版本」：歌名对上 + 歌手对上。 */
function itemHit(it, title, artist) {
  const want = normTitle(title);
  if (!want) return false;
  const got = normTitle(it.name);
  if (!got || got !== want) return false;
  return artistHit(it, artist);
}

async function searchIn(src, cfg, kw) {
  if (src === 'netease') return neteaseSearch(kw, { page: 1, pagesize: PAGE });
  if (src === 'kugou') return kugouSearch(kw, { page: 1, pagesize: PAGE });
  if (src === 'qq') return qqSearch(kw, { page: 1, pagesize: PAGE, uin: cfg && cfg.qqUin, keyst: cfg && cfg.qqKeyst });
  return qishuiSearch(kw, { page: 1, pagesize: PAGE });
}

/** 并行搜四家，返回 [{ source, item }]，每家最多一个候选。 */
async function findSources(cfg, title, artist) {
  const kw = `${str(title)} ${str(artist)}`.trim().slice(0, 60);
  if (!kw) return [];
  const got = await Promise.allSettled(SOURCES.map(async (src) => {
    const r = await searchIn(src, cfg, kw);
    const list = Array.isArray(r && r.list) ? r.list : [];
    const hit = list.find((it) => itemHit(it, title, artist));
    return hit ? { source: src, item: hit } : null;
  }));
  return got
    .map((r) => (r.status === 'fulfilled' ? r.value : null))
    .filter(Boolean);
}

function usable(text) {
  const t = str(text);
  if (t.length < 8) return false;
  if (/https?:\/\/|www\.|\.com\b/i.test(t)) return false;
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(t)) return false;
  return true;
}

function flatten(text) {
  return str(text).replace(/\[[^\]]{1,8}\]/g, '').replace(/\s+/g, ' ').trim();
}

function capText(text) {
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 2)}…` : text;
}

function dedupeSort(list, count = POOL_SIZE) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((c) => ({
      text: flatten(c && c.text),
      likes: Math.max(0, Number((c && c.likes) || 0)),
      nick: str(c && c.nick),
      hasPic: c && c.hasPic === true,
    }))
    .filter((c) => usable(c.text))
    .filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)))
    .sort((a, b) => b.likes - a.likes)
    .slice(0, Math.max(1, Number(count) || POOL_SIZE))
    .map((c) => ({ ...c, text: capText(c.text) }));
}

async function qishuiPool(id, count = POOL_SIZE) {
  const j = await trackComments(id, { count: 30 });
  const items = dedupeSort((Array.isArray(j && j.list) ? j.list : []).map((c) => ({
    text: c && c.content,
    likes: c && c.likes,
    nick: c && c.user,
  })), count);
  if (!items.length) return { ok: false, reason: 'no-comment' };
  return { ok: true, items, total: Number((j && j.total) || 0) };
}

/** 已经知道是哪一家后，直接去那家取 10 条热评。 */
async function fetchPool(pick, { cfg, title, artist, withPic }) {
  if (pick.source === 'kugou') return kgCommentPool({ title, artist, withPic, count: POOL_SIZE });
  if (pick.source === 'qq') {
    return qqCommentPool({
      title, artist,
      songmid: str(pick.item.songmid),
      songid: str(pick.item.songid),
      count: POOL_SIZE,
    });
  }
  if (pick.source === 'qishui') return qishuiPool(str(pick.item.id || pick.item.qsId));
  return neteaseCommentPool({ title, artist, count: POOL_SIZE });
}

function itemsOf(record) {
  if (!record) return [];
  // 只认新版「10 条池」；旧版一条的缓存直接作废，让它按新规则重新凑 10 条
  return Array.isArray(record.items) ? record.items : [];
}

/** 每次播放（gen 变）从 10 条里随机换一条；同一遍播放固定同一条。 */
function pickIndex(len, prev = null) {
  if (len <= 1) return 0;
  let i = Math.floor(Math.random() * len);
  if (prev != null && i === prev) i = (i + 1 + Math.floor(Math.random() * (len - 1))) % len;
  return i;
}

function view(record) {
  const items = itemsOf(record);
  if (!items.length) return null;
  const idx = Math.min(Math.max(0, Number(record.idx) || 0), items.length - 1);
  const it = items[idx];
  return {
    text: str(it.text),
    likes: Number(it.likes) || 0,
    nick: str(it.nick),
    total: Number(record.total) || 0,
    source: str(record.source),
    gen: Number(record.gen) || 0,
  };
}

function selectForGen(record, gen) {
  const items = itemsOf(record);
  if (!items.length) return null;
  if (gen != null) {
    const n = Number(gen) || 0;
    if (Number(record.gen) !== n || record.idx == null) {
      record.idx = pickIndex(items.length, record.idx);
      record.gen = n;
      writeCache(cache || {});
    }
  }
  return view(record);
}

export function peekLocalComment(title, artist, gen = null) {
  const c = readCache()[key(title, artist)];
  if (!c) return null;
  if (Date.now() - (c.at || 0) > TTL_MS) return null;
  return selectForGen(c, gen);
}

export function peekLocalCommentFail(title, artist) {
  const c = readCache()[key(title, artist)];
  if (!c || !Array.isArray(c.items) || c.items.length) return null;
  if (Date.now() - (c.at || 0) > FAIL_TTL_MS) return null;
  return String(c.reason || 'fail');
}

export function isLocalCommentPending(title, artist) {
  return inflight.has(key(title, artist));
}

/** 卡②「多少条留言」：本地文件也读这份缓存（评论和总数一次取回）。 */
export function localCommentTotal(title, artist) {
  const c = readCache()[key(title, artist)];
  if (!c || !itemsOf(c).length) return 0;
  if (Date.now() - (c.at || 0) > TTL_MS) return 0;
  return Number(c.total) || 0;
}

/** 选源结果给测试用（不取评论）。 */
export async function pickLocalSource(cfg, title, artist) {
  const picks = await findSources(cfg, title, artist);
  if (!picks.length) return { ok: false, reason: 'not-found', sources: [] };
  const pick = picks[Math.floor(Math.random() * picks.length)];
  return { ok: true, source: pick.source, sources: picks.map((p) => p.source), item: pick.item };
}

export function generateLocalComment({ cfg, title, artist, gen = null, withPic = false } = {}) {
  const k = key(title, artist);
  const running = inflight.get(k);
  if (running) return running;

  /* 缓存直接回，别每次预热/刷新都重搜四家 —— 同一首在 6 小时内源和 10 条评论都不变。 */
  const old = readCache()[k];
  if (old) {
    const age = Date.now() - (old.at || 0);
    if (itemsOf(old).length && age <= TTL_MS) {
      return Promise.resolve({ ok: true, ...selectForGen(old, gen) });
    }
    if (!itemsOf(old).length && Array.isArray(old.items) && age <= FAIL_TTL_MS) {
      return Promise.resolve({ ok: false, reason: old.reason || 'fail' });
    }
  }

  const p = (async () => {
    let r;
    let source = '';
    try {
      const picks = await findSources(cfg, title, artist);
      if (!picks.length) {
        r = { ok: false, reason: 'not-found' };
      } else {
        const first = picks[Math.floor(Math.random() * picks.length)];
        const order = [first, ...picks.filter((p) => p !== first)];
        let total = 0;
        for (const pick of order) {
          try {
            const got = await fetchPool(pick, { cfg, title, artist, withPic: withPic === true && pick.source === 'kugou' });
            if (got && got.ok && Array.isArray(got.items) && got.items.length) {
              r = got;
              source = pick.source;
              total = Number(got.total) || 0;
              break;
            }
            if (!r) r = got;
          } catch (e) {
            if (!r) r = { ok: false, reason: 'unavailable', error: String((e && e.message) || e) };
          }
        }
        if (r && r.ok && Array.isArray(r.items) && r.items.length) {
          const rec = {
            at: Date.now(),
            source,
            total: Number(total) || 0,
            items: r.items,
            gen: Number(gen) || 0,
            idx: pickIndex(r.items.length, null),
          };
          const c = readCache();
          c[k] = rec;
          writeCache(c);
          return { ok: true, ...view(rec) };
        }
      }
    } catch (e) {
      r = { ok: false, reason: 'unavailable', error: String((e && e.message) || e) };
    }
    const c = readCache();
    c[k] = {
      at: Date.now(),
      items: [],
      reason: str((r && (r.reason || r.error)) || 'fail'),
      error: str(r && r.error),
      source: str(source),
      total: 0,
      gen: Number(gen) || 0,
    };
    writeCache(c);
    return r || { ok: false, reason: 'fail' };
  })().finally(() => inflight.delete(k));

  inflight.set(k, p);
  return p;
}
