/* 2026-12-10（用户口径）：榜单里报出来的歌，ID 和源当时就已经拿到了 ——
   之后他说「第一首」「放两个我」，应该按那个 ID 直放，不要再拿歌名去三家重搜。
   这里只存最近一次「列歌」的结果，10 分钟内有效；跨模块共享（tools 写、intent 读）。 */

const TTL = 10 * 60 * 1000;
let last = { at: 0, items: [] };

const norm = (s) => String(s || '').toLowerCase()
  .replace(/[（(][^）)]*[）)]/g, '')
  .replace(/[\s·、，,'"“”!！?？:：]/g, '')
  .trim();

/** items: [{ name, artist, id, source, board, rank }] */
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
}

/** 按歌名（可带歌手）找刚报过的那一条；找不到或过期就返回 null。 */
export function findListing(name, artist = '') {
  if (!last.items.length || Date.now() - last.at > TTL) return null;
  const n = norm(name);
  if (!n) return null;
  const a = norm(artist);
  const pool = last.items.filter((x) => norm(x.name) === n);
  if (!pool.length) return null;
  if (a) {
    const hit = pool.find((x) => norm(x.artist).includes(a) || a.includes(norm(x.artist)));
    if (hit) return hit;
  }
  return pool[0];
}

export function listingAge() {
  return Date.now() - last.at;
}
