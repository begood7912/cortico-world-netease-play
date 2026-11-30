/**
 * 未知歌手的反查（0.2.39）。
 *
 * 口径（用户定）：
 *   · 只有 `a` 为空、显示「未知歌手」的才查；
 *   · 按歌名调一次酷狗搜索，查到唯一歌手就修正，查不到就保持未知；
 *   · 结果落 `data/artist-fixes.json`，**不直接改 listening.jsonl**；
 *   · 同一歌名只查一次，没查到也记一笔，后续直接复用；
 *   · 异步、并发 2、失败静默；网络失败不写负缓存，下次再试。
 */

import { kugouSearch } from './kugoupanel.js';
import { state, readJson, writeJson } from './store.js';

const FILE = state('artist-fixes.json');
let cache = null;
let pending = new Set();
const attempted = new Set();
const queue = [];
let active = 0;

const str = (v) => String(v == null ? '' : v).trim();

function load() {
  if (cache) return cache;
  const raw = readJson(FILE, null);
  const items = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object'
    ? raw.items
    : {};
  cache = { version: 1, items };
  return cache;
}

function save() {
  const c = load();
  try { writeJson(FILE, c); } catch { /* 写不进去不影响本轮显示 */ }
}

/** 标题归一：去掉空白、标点，只用于缓存键和比较。 */
function normTitle(s) {
  return str(s).toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[·•:：,，.。!！?？'"“”‘’()（）[\]【】<>《》\-—_/\\|]+/g, '');
}

/** 去掉括号里的版本备注，用于「想你一遍雪落一片 (早知…)」这种标题。 */
function baseTitle(s) {
  return str(s).replace(/[（(][^）)]*[）)]/g, '').trim();
}

function sameTitle(a, b) {
  const x = normTitle(a);
  const y = normTitle(b);
  if (!x || !y) return false;
  return x === y || normTitle(baseTitle(a)) === normTitle(baseTitle(b));
}

/**
 * 只差少量字、且长度不短，才允许模糊命中（例如 浮游志 → 蜉蝣志）。
 * 三字歌名里允许两字不同，但只在搜索结果第一条上认，且歌手必须唯一。
 */
function closeTitle(a, b) {
  const x = [...normTitle(baseTitle(a))];
  const y = [...normTitle(baseTitle(b))];
  if (x.length < 3 || Math.abs(x.length - y.length) > 1) return false;
  if (x.length === y.length) {
    let n = 0;
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) n += 1;
    return n <= 2;
  }
  return false;
}

function singerOf(item) {
  return str(item && (item.singer || item.artist));
}

/**
 * 查一次。返回 `{ ok: true, artist }` 或 `{ ok: false }`。
 * `ok: true, artist: ''` 表示接口通了但没找到，可以写负缓存。
 */
async function lookup(title) {
  const q = str(title);
  if (!q) return { ok: false };
  let r;
  try {
    r = await kugouSearch(q, { pagesize: 10 });
  } catch {
    return { ok: false };
  }
  if (!r || !r.ok) return { ok: false };
  const list = Array.isArray(r.list) ? r.list : [];
  if (!list.length) return { ok: true, artist: '' };

  // 1) 精确（含去掉括号版本备注）命中，歌名完全一致优先。
  const exact = list.filter((x) => sameTitle(x.name, q) && singerOf(x));
  const singers = [...new Set(exact.map(singerOf).filter(Boolean))];
  if (singers.length === 1) return { ok: true, artist: singers[0], via: 'exact' };

  // 2) 只差一个字：只在最高分那一条上认，且歌手唯一。
  const top = list[0];
  if (top && singerOf(top) && closeTitle(top.name, q)) {
    return { ok: true, artist: singerOf(top), via: 'fuzzy' };
  }

  return { ok: true, artist: '' };
}

async function pump() {
  while (active < 2 && queue.length) {
    const title = queue.shift();
    active += 1;
    lookup(title).then((res) => {
      if (!res || !res.ok) return; // 网络失败不写，下次还能再试
      const c = load();
      const key = normTitle(title);
      c.items[key] = {
        title: str(title),
        artist: str(res.artist),
        via: res.via || '',
        at: new Date().toISOString(),
      };
      save();
    }).catch(() => { /* 静默 */ }).finally(() => {
      pending.delete(normTitle(title));
      active -= 1;
      void pump();
    });
  }
}

/** 已经修正过的歌手；没查到 / 还没查返回空串。 */
export function fixedArtist(title) {
  const c = load();
  const rec = c.items[normTitle(title)];
  return rec ? str(rec.artist) : '';
}

/** 这条是否已经查过（包括「查过但没找到」）。 */
export function artistFixTried(title) {
  const c = load();
  return Object.prototype.hasOwnProperty.call(c.items, normTitle(title));
}

/** 排一次反查；已有结果 / 正在查 / 空歌名都直接跳过。 */
export function ensureArtistFix(title) {
  const t = str(title);
  if (!t) return;
  const key = normTitle(t);
  if (artistFixTried(t) || pending.has(key) || attempted.has(key)) return;
  pending.add(key);
  attempted.add(key);
  queue.push(t);
  void pump();
}

/** 读取流水时套修正；没有修正就原样返回。 */
export function applyArtistFix(title, artist) {
  if (str(artist)) return str(artist);
  return fixedArtist(title);
}
