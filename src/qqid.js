/**
 * QQ 音乐的「数字 songid」换算（0.2.79）。
 *
 * 为什么单独一个模块：评论区（卡④）、留言数（卡②）、客户端点歌（`/playbysongid`）
 * 三处都要数字 songid，以前只在 qqcomment 里写了一份进程内 Map ——
 * 重启插件就没了，客户端点歌还得再实现一遍。
 *
 * 规矩（用户口径）：**先用 ID 去查，没有再走搜索**。
 *   songid（榜单 `id` 就是它）→ songmid 换 id → 都空才搜索。
 * 换出来的对子落盘 `data/qq-mid-id.json`，一首歌只换一次。
 */
import { cachePath, readJson, writeJson } from './store.js';

const FILE = cachePath('qq-mid-id.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const NUM = /^\d{4,}$/;
const str = (v) => String(v == null ? '' : v).trim();

let cache = null;
function map() {
  if (cache) return cache;
  cache = new Map();
  try {
    const j = readJson(FILE, {}) || {};
    for (const [k, v] of Object.entries(j)) if (str(k) && NUM.test(str(v))) cache.set(str(k), str(v));
  } catch { /* 读不到就从空开始 */ }
  return cache;
}

/** 已经知道的 songid（纯内存/盘上，不发请求）。 */
export function knownSongid(songmid) {
  return str(songmid) ? (map().get(str(songmid)) || '') : '';
}

/** 记一对 mid→id（重复不写盘）。 */
export function rememberMid(songmid, songid) {
  const m = str(songmid);
  const s = str(songid);
  if (!m || !NUM.test(s)) return;
  const c = map();
  if (c.get(m) === s) return;
  c.set(m, s);
  try {
    const obj = readJson(FILE, {}) || {};
    obj[m] = s;
    writeJson(FILE, obj);
  } catch { /* 落不了盘就只留内存 */ }
}

/** songmid → 数字 songid。命中缓存不联网；否则打一次 fcg_play_single_song（实测 60~160ms）。 */
export async function songidOfMid(songmid) {
  const m = str(songmid);
  if (!m) return '';
  const hit = knownSongid(m);
  if (hit) return hit;
  try {
    const u = `https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=${encodeURIComponent(m)}&format=json&platform=yqq`;
    const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return '';
    const j = await r.json();
    const d = Array.isArray(j && j.data) ? j.data[0] : null;
    const id = (d && (d.id || d.songid)) || '';
    const out = NUM.test(String(id)) ? String(id) : '';
    if (out) rememberMid(m, out);
    return out;
  } catch {
    return '';
  }
}

/** 手上这对 ID 能不能直接换出 songid：本来就是数字的直接认，否则走 songmid。 */
export async function songidOf({ songid = '', songmid = '', id = '' } = {}) {
  const direct = [songid, id].map(str).find((v) => NUM.test(v));
  if (direct) return direct;
  return songidOfMid(songmid);
}
