/**
 * 歌手名拆分（0.2.39）。
 *
 * 听歌流水里的 `a` 是一个整串：`陈奕迅/王菲`、`小霞/海洋Bo/周公瑾/周公谨`。
 * 这里只负责把它拆成可点击的成员，**不改原始记录**：
 *   · `/`、`、`、`，`、`;`、`；` 都拆；
 *   · `&` 先不拆（`伍佰 & China Blue` 这类乐队名保持原样，等以后定）；
 *   · 空歌手交给调用方显示「未知歌手」。
 */

const UNKNOWN = '未知歌手';
const SEP = /\s*(?:\/|、|，|,|;|；)\s*/;

const str = (v) => String(v == null ? '' : v).trim();

/** 显示/点击用的成员名：去空白、去尾部句点，保留中间空格。 */
function cleanName(s) {
  return str(s).replace(/[.。·]+$/, '').trim();
}

/** 归一化只用于比较，不用于显示。 */
export function normalizeArtist(s) {
  return cleanName(s).toLowerCase().replace(/\s+/g, '');
}

/** 把 `a` 拆成成员数组；空歌手 / 未知歌手返回空数组。 */
export function artistParts(raw) {
  const s = str(raw);
  if (!s || s === UNKNOWN) return [];
  return s.split(SEP).map(cleanName).filter(Boolean);
}

/** 这首歌的成员；没有歌手时返回空数组。 */
export function artistPartsOf(song) {
  if (song && Array.isArray(song.artists) && song.artists.length) {
    return song.artists.map(cleanName).filter(Boolean);
  }
  return artistParts(song && song.artist);
}

/**
 * 点某个歌手时，这首歌算不算他的。
 * 既支持点完整串（歌手榜合并行），也支持点拆分后的单个成员。
 */
export function artistMatches(raw, target) {
  const t = normalizeArtist(target);
  if (!t) return false;
  if (raw == null || !str(raw)) return false;
  if (normalizeArtist(raw) === t) return true;
  return artistParts(raw).some((p) => normalizeArtist(p) === t);
}

/** 是否是「未知歌手」这个显示值。 */
export function isUnknownArtist(s) {
  return str(s) === UNKNOWN || !str(s);
}

export { UNKNOWN };
