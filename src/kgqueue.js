/**
 * 酷狗客户端的小队列（0.1.39，测试3）。
 *
 * 用户口径：AI 一次点多首时，酷狗客户端不要一首一首弹窗抢焦点 ——
 * **只弹第一首，其余排队**。
 *
 * 酷狗没有「批量入队」接口，`kugou://play` 每发一次就抢一次前台；
 * 所以这里只在插件内存里排着，控制条按「下一首」时优先放队列里的下一首，
 * 队列空了才把「下一首」交回酷狗自己。
 *
 * 换播放器、重新点歌都会清空；重启插件也会丢（队列只活这一程）。
 */

const str = (v) => String(v == null ? '' : v).trim();

let items = [];
let by = 'user';

/** 换后端 / 新点歌前清空，避免旧队列突然插进来。 */
export function clearKugouQueue() {
  items = [];
  by = 'user';
}

/** 把「除第一首以外」的歌存进队列。只收有歌名的。 */
export function setKugouQueue(list, nextBy = 'user') {
  items = (Array.isArray(list) ? list : [])
    .map((x) => (typeof x === 'string' ? { name: x } : (x || {})))
    .filter((x) => str(x.name || x.title))
    .map((x) => ({
      name: str(x.name || x.title),
      artist: str(x.artist),
      id: str(x.id || x.songId),
      hash: str(x.hash),
      albumId: str(x.albumId),
      mixSongId: str(x.mixSongId),
      alt: Array.isArray(x.alt) ? x.alt.map(str).filter(Boolean) : [],
    }));
  by = nextBy === 'her' ? 'her' : 'user';
  return items.length;
}

/** 队列里还有几首。 */
export function kugouQueueLen() {
  return items.length;
}

/** 取下一首（取走就出队）；没有返回 null。 */
export function takeKugouQueue() {
  const one = items.shift() || null;
  return one ? { ...one, by } : null;
}
