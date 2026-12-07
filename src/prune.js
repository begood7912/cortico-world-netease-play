/**
 * 解析失败到达阈值后的清理（0.2.58）。
 *
 * 背景：听歌流水里会混进视频 / 播客 / 本地文件名（「yongye1_2」「XXX (128k)」「obj%2F…mp3」这类），
 * 它们在网易云搜不到，于是每轮补 id 都要重查一遍（失败不缓存），一天能刷上千条 no-match。
 *
 * 做法：同一条累计失败到阈值（默认 20，见 songid.js 的 NCM_SONGID_MISS_LIMIT）就直接把这条记录
 * **删掉**——不拉黑、不额外维护名单。记录没了，下一轮补 id 自然就没有它可查。
 * 顺手把它派生出来的小缓存（她怎么听 / 喜欢与否 / 评论 / 歌手与身份修正）一并清掉，免得面板上还留着一条空壳。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { cachePath, state, songKey } from './store.js';
/* 4.0.18：流水作废后表是唯一记录 —— 同一条垃圾记录要一起从表里删。 */
import { purgeRow } from './listenstats.js';

const LISTEN_FILE = process.env.NCM_LISTENING_FILE || state('listening.jsonl');

/** 找出要删的行（纯函数，单测直接用）。按歌名精确匹配；给了歌手就一起比。 */
export function filterListeningLines(text, { title, artist } = {}) {
  const wantT = String(title || '').trim();
  const wantA = String(artist || '').trim();
  if (!wantT) return { text, removed: 0 };
  const lines = String(text || '').split('\n');
  const kept = [];
  let removed = 0;
  for (const L of lines) {
    if (!L.trim()) { kept.push(L); continue; }
    let o = null;
    try { o = JSON.parse(L); } catch { kept.push(L); continue; }
    const t = String(o.t || '').trim();
    const a = String(o.a || '').trim();
    if (t === wantT && (!wantA || a === wantA)) { removed += 1; continue; }
    kept.push(L);
  }
  return { text: kept.join('\n'), removed };
}

/** 扁平缓存（her-take / her-like / comments-kg / songids）：键是「歌名|歌手…」，按前缀删。 */
function dropFlatCache(file, title) {
  let j = null;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { return 0; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return 0;
  const pre = `${String(title).toLowerCase()}|`;
  let n = 0;
  for (const k of Object.keys(j)) {
    if (String(k).toLowerCase().startsWith(pre)) { delete j[k]; n += 1; }
  }
  if (n) {
    try { writeFileSync(file, JSON.stringify(j), 'utf8'); } catch { /* 写不了就算了 */ }
  }
  return n;
}

/** {version, items:{key:{title}}} 这种结构：按 title 删。 */
function dropNestedCache(file, title) {
  let j = null;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { return 0; }
  const items = (j && j.items) || null;
  if (!items || typeof items !== 'object') return 0;
  let n = 0;
  for (const k of Object.keys(items)) {
    const t = items[k] && items[k].title;
    if (String(t || '').trim() === String(title).trim()) { delete items[k]; n += 1; }
  }
  if (n) {
    j.items = items;
    try { writeFileSync(file, JSON.stringify(j), 'utf8'); } catch { /* 写不了就算了 */ }
  }
  return n;
}

/**
 * 把一条解析不出来的记录从流水与派生缓存里删干净。
 * @returns {{rows:number, caches:number}} 删了几行流水、几条缓存
 */
export function purgeSong(title, artist = '') {
  const t = String(title || '').trim();
  if (!t) return { rows: 0, caches: 0 };
  let rows = 0;
  /* 老流水（升级前/还没归档的那一份）：还在就照旧删。 */
  try {
    const before = readFileSync(LISTEN_FILE, 'utf8');
    const r = filterListeningLines(before, { title: t, artist });
    if (r.removed) {
      writeFileSync(LISTEN_FILE, r.text, 'utf8');
      rows = r.removed;
    }
  } catch { /* 文件不在 / 读不了：当成没这条 */ }
  /* 4.0.18：表里那一行也删掉，否则面板与 AI 仍然看得到这条空壳。 */
  try { rows += purgeRow(t, artist); } catch { /* 表没加载起来：下次还会再来一遍 */ }

  let caches = 0;
  caches += dropFlatCache(cachePath('songids.json'), t);
  caches += dropFlatCache(cachePath('her-take.json'), t);
  caches += dropFlatCache(cachePath('her-like.json'), t);
  caches += dropFlatCache(cachePath('comments-kg.json'), t);
  caches += dropNestedCache(cachePath('artist-fixes.json'), t);
  caches += dropNestedCache(cachePath('identity-fixes.json'), t);
  return { rows, caches };
}

/** 测试用：拿 key 的规范形式，别处不用。 */
export const _songKey = songKey;
