/**
 * 歌词缓存夹（用户口径：单独一个文件夹，取一次就留一份）。
 *
 * 以前所有歌词塞在一个 data\lyric-cache.json 里（144 首就 350 KB，全量读全量写）。
 * 现在一首歌一个文件：data\lyrics\<源>__<歌名>__<歌手>.json
 *   · 取一次就永久留着（歌词不会变），不再按 6 小时过期
 *   · 同一个源同一首歌只会有一份，撞名时用文件里的 key 校验，不会串歌
 *   · 删掉某个文件就等于「下次重新取」，不需要清整个缓存
 *
 * 数据量很小（一首 3~8 KB），目录读写在需要时做，不做常驻索引。
 */
import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, cachePath, ensureDir, readJson, songKey, writeJson } from './store.js';

export const LYRIC_DIR = join(DATA_DIR, 'lyrics');

const SOURCES = new Set(['netease', 'kugou', 'qq']);
const BAD = /[\\/:*?"<>|\r\n\t]/g;

/** 文件名里能出现的东西：去掉 Windows 非法字符，压空格，截断。 */
function safe(v, max = 36) {
  const s = String(v == null ? '' : v).replace(BAD, ' ').replace(/\s+/g, ' ').trim();
  return (s.slice(0, max) || 'unknown').trim();
}

export function normSource(source) {
  const s = String(source || '').trim().toLowerCase();
  return SOURCES.has(s) ? s : 'netease';
}

/** 一首歌的缓存文件路径。 */
export function lyricFile(source, title, artist) {
  return join(LYRIC_DIR, `${normSource(source)}__${safe(title)}__${safe(artist)}.json`);
}

/**
 * 读缓存（同步，面板渲染直接可用）。
 * 文件在、key 对得上、有正文，才算命中；否则 null。
 */
export function getCached(source, title, artist) {
  const src = normSource(source);
  const j = readJson(lyricFile(src, title, artist), null);
  if (!j || j.ok !== true || !j.text) return null;
  if (j.key !== songKey(title, artist)) return null;
  if (normSource(j.source) !== src) return null;
  return j;
}

/** 写缓存。只存成功取到的东西，失败不落盘（免得把「暂不可用」永久记住）。 */
export function putCached(source, title, artist, data) {
  if (!data || data.ok !== true || !data.text) return false;
  const src = normSource(source);
  ensureDir(LYRIC_DIR);
  return writeJson(lyricFile(src, title, artist), {
    key: songKey(title, artist),
    source: src,
    title: String(title || ''),
    artist: String(artist || ''),
    songId: String(data.songId || data.songmid || ''),
    at: Date.now(),
    ok: true,
    text: String(data.text || ''),
    timed: Array.isArray(data.timed) ? data.timed : [],
  });
}

/** 缓存夹现状：几首、多大。面板/日志用。 */
export function lyricStoreStats() {
  try {
    if (!existsSync(LYRIC_DIR)) return { dir: LYRIC_DIR, files: 0, bytes: 0 };
    const names = readdirSync(LYRIC_DIR).filter((n) => n.endsWith('.json'));
    let bytes = 0;
    for (const n of names) {
      try { bytes += readFileSync(join(LYRIC_DIR, n)).length; } catch { /* 单个读不到跳过 */ }
    }
    return { dir: LYRIC_DIR, files: names.length, bytes };
  } catch (e) {
    return { dir: LYRIC_DIR, files: 0, bytes: 0, error: String((e && e.message) || e) };
  }
}

/**
 * 老缓存搬家：把 data\lyric-cache.json（大 JSON）拆成一歌一文件。
 * 只搬一次 —— 搬完把原文件改名成 .bak-migrated，之后不再读它。
 */
export function migrateLegacy() {
  const legacy = cachePath('lyric-cache.json');
  if (!existsSync(legacy)) return { ok: true, migrated: 0, skipped: true };
  const all = readJson(legacy, null);
  if (!all || typeof all !== 'object') return { ok: false, error: '老缓存读不出来' };
  let migrated = 0;
  for (const [k, v] of Object.entries(all)) {
    const data = v && v.data;
    if (!data || data.ok !== true || !data.text) continue;
    // 老键：`歌名|歌手` 或 `歌名|歌手|源`
    const parts = String(k).split('|');
    const title = parts[0] || '';
    const artist = parts[1] || '';
    const src = normSource(parts[2] || 'netease');
    if (getCached(src, title, artist)) { migrated += 1; continue; }
    if (putCached(src, title, artist, data)) migrated += 1;
  }
  try {
    renameSync(legacy, `${legacy}.bak-migrated`);
  } catch { /* 改不动名字不影响新缓存使用 */ }
  return { ok: true, migrated };
}
