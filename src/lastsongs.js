/* 2026-12-10（用户口径）：榜单里报出来的歌，ID 和源当时就已经拿到了 ——
   之后他说「第一首」「放两个我」，应该按那个 ID 直放，不要再拿歌名去三家重搜。
   2026-12-11（用户口径）：光存内存不够。取过榜就要落一份缓存（歌名 → id），
   以后他只要报歌名、和缓存里的名字对得上，就直接拿缓存里的 id 去放：
   不用歌手、不用版本、不用再问一次。ID 是后台记的，AI 只负责说歌名。 */

import { cachePath, readJson, writeJson } from './store.js';

const TTL = 10 * 60 * 1000;
const FILE = cachePath('listing-cache.json');
const MAX = 4000;          /* 缓存条目上限，超了丢最旧的 */
let last = { at: 0, items: [] };   /* 最近一次「列歌」的结果，10 分钟内有效 */
let disk = null;                   /* 落盘缓存的懒加载副本 */
let dirty = false;
let flushTimer = null;

const norm = (s) => String(s || '').toLowerCase()
  .replace(/[（(][^）)]*[）)]/g, '')
  .replace(/[【\[][^】\]]*[】\]]/g, '')
  .replace(/[\s·、，,'"“”!！?？:：.。\-—_/|]/g, '')
  .trim();

function load() {
  if (disk) return disk;
  const j = readJson(FILE, null);
  const items = (j && Array.isArray(j.items)) ? j.items : [];
  disk = { at: Number(j && j.at) || 0, items: items.filter((x) => x && x.name && x.id) };
  return disk;
}

function flush() {
  if (!dirty || !disk) return;
  dirty = false;
  writeJson(FILE, { at: Date.now(), items: disk.items });
}

function schedule() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 800);
  if (flushTimer.unref) flushTimer.unref();
}

/** 收一批歌，同时写内存与落盘缓存。items: [{ name, artist, id, source, board, rank }] */
export function setListing(items) {
  const list = (Array.isArray(items) ? items : [])
    .filter((x) => x && x.name)
    .map((x) => ({
      name: String(x.name).trim(),
      artist: String(x.artist || '').trim(),
      id: String(x.id == null ? '' : x.id).trim(),
      source: String(x.source || '').trim(),
      board: String(x.board || '').trim(),
      rank: Number(x.rank) || 0,
    }));
  last = { at: Date.now(), items: list };

  if (!list.length) return;
  const d = load();
  const seen = new Map(d.items.map((x) => [String(x.id), x]));
  for (const x of list) {
    if (!x.id) continue;
    const prev = seen.get(x.id);
    seen.set(x.id, { ...x, ts: Date.now(), ...(prev && prev.ts ? { ts: Date.now() } : {}) });
  }
  let arr = [...seen.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  if (arr.length > MAX) arr = arr.slice(0, MAX);
  d.items = arr;
  d.at = Date.now();
  dirty = true;
  schedule();
}

/** 名字对得上就算命中：先精确，再「去括号后相等」，再互相包含；歌手只当平手时的加分，不参与判定。 */
function pick(pool, name, artist) {
  const n = norm(name);
  if (!n) return null;
  let cands = pool.filter((x) => norm(x.name) === n);

  if (!cands.length) {
    const a = norm(artist);
    cands = pool.filter((x) => {
      const c = norm(x.name);
      if (!c || c.length < 3) return false;
      const shorter = c.length <= n.length ? c : n;
      const longer = c.length <= n.length ? n : c;
      if (!longer.includes(shorter)) return false;
      /* 差太多就不算「对得上」，避免「晴天」命中《晴天娃娃的夏天》这种 */
      return shorter.length / longer.length >= 0.6;
    });
    if (cands.length && a) {
      const byA = cands.filter((x) => norm(x.artist) && norm(x.artist).includes(a));
      if (byA.length) cands = byA;
    }
  }
  if (!cands.length) return null;
  /* 同为命中时，取和原话长度最接近的（避免长名字压过正主），再看时间新旧 */
  const k = n.length;
  return cands.sort((x, y) => {
    const dx = Math.abs(norm(x.name).length - k);
    const dy = Math.abs(norm(y.name).length - k);
    if (dx !== dy) return dx - dy;
    return (y.ts || 0) - (x.ts || 0);
  })[0];
}

/** 按歌名找缓存里的那一条。内存里刚报过的优先，其次落盘缓存；都没有就返回 null。 */
export function findListing(name, artist = '') {
  if (!String(name || '').trim()) return null;
  if (last.items.length && Date.now() - last.at <= TTL) {
    const hit = pick(last.items, name, artist);
    if (hit && hit.id) return hit;
  }
  const d = load();
  const hit = pick(d.items, name, artist);
  return hit && hit.id ? hit : null;
}

/** 缓存里有多少条（排查用）。 */
export function listingCacheSize() {
  return load().items.length;
}

export function listingAge() {
  return Date.now() - last.at;
}
