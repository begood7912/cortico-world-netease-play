/**
 * 歌词缓存夹（用户口径：取一次就留一份，且跟 MP3 放一起，想删就一起删）。
 *
 * 4.0.29 起落点改成「下载目录\歌词」：设置里的 `dlDir`（默认 D:\陪听MP3）下开一个子夹。
 * 好处是把 MP3 目录整个删掉，歌词也就一起没了，不用再记另一个位置。
 *   · 一首歌一个文件：<源>__<歌名>__<歌手>.json
 *   · 同一个源同一首歌只会有一份，撞名时用文件里的 key 校验，不会串歌
 *   · 删掉某个文件就等于「下次重新取」，不需要清整个缓存
 *   · 老版本放在 data\lyrics\，第一次用到时搬到新夹
 *
 * 数据量很小（一首 3~8 KB），目录读写在需要时做，不做常驻索引。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, cachePath, ensureDir, readJson, songKey, writeJson } from './store.js';
import { DL_DIR_DEFAULT, normDir } from './download.js';

/* 4.0.40：汽水也进缓存夹。此前 normSource 不认 'qishui' 会回落成 'netease'，
   汽水歌词被以 netease__ 名义存盘，与同歌名的网易云缓存互相覆盖。 */
const SOURCES = new Set(['netease', 'kugou', 'qq', 'qishui']);
const BAD = /[\\/:*?"<>|\r\n\t]/g;

/** 老版本的歌词夹：只用来搬家，之后不再写。 */
export const LYRIC_DIR_LEGACY = join(DATA_DIR, 'lyrics');

/** 歌词夹：下载目录下开「歌词」子夹；没设置就跟着默认下载目录走。 */
export function lyricDirOf(cfg) {
  const base = normDir(cfg && cfg.dlDir) || DL_DIR_DEFAULT;
  return join(base, '歌词');
}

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
export function lyricFile(source, title, artist, cfg = null) {
  return join(lyricDirOf(cfg), `${normSource(source)}__${safe(title)}__${safe(artist)}.json`);
}

/* 老夹搬家：每个进程只搬一次。搬不动的留在原地，不影响新夹读写。 */
const migrated = new Set();
function migrateOldDir(cfg) {
  const dir = lyricDirOf(cfg);
  if (migrated.has(dir)) return;
  migrated.add(dir);
  try {
    if (!existsSync(LYRIC_DIR_LEGACY)) return;
    const names = readdirSync(LYRIC_DIR_LEGACY).filter((n) => n.endsWith('.json'));
    if (!names.length) return;
    ensureDir(dir);
    for (const n of names) {
      const from = join(LYRIC_DIR_LEGACY, n);
      const to = join(dir, n);
      if (existsSync(to)) continue; // 新夹已有同名的就不覆盖
      try { renameSync(from, to); } catch {
        try { copyFileSync(from, to); unlinkSync(from); } catch { /* 搬不动就下次再说 */ }
      }
    }
  } catch { /* 搬家失败不影响新夹 */ }
}

/**
 * 读缓存（同步，面板渲染直接可用）。
 * 文件在、key 对得上、有正文，才算命中；否则 null。
 */
export function getCached(source, title, artist, cfg = null) {
  migrateOldDir(cfg);
  const src = normSource(source);
  const j = readJson(lyricFile(src, title, artist, cfg), null);
  if (!j || j.ok !== true || !j.text) return null;
  if (j.key !== songKey(title, artist)) return null;
  if (normSource(j.source) !== src) return null;
  /* 4.0.39：缓存加了「译文（tr）」和 v 戳；老缓存没有译文，直接当没缓存重取一次 */
  if (Number(j.v) < 2) return null;
  return j;
}

/** 写缓存。只存成功取到的东西，失败不落盘（免得把「暂不可用」永久记住）。 */
export function putCached(source, title, artist, data, cfg = null) {
  if (!data || data.ok !== true || !data.text) return false;
  const src = normSource(source);
  try { mkdirSync(lyricDirOf(cfg), { recursive: true }); } catch { /* 盘不在之类交给写文件报错 */ }
  return writeJson(lyricFile(src, title, artist, cfg), {
    v: 2,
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
export function lyricStoreStats(cfg = null) {
  const dir = lyricDirOf(cfg);
  try {
    if (!existsSync(dir)) return { dir, files: 0, bytes: 0 };
    const names = readdirSync(dir).filter((n) => n.endsWith('.json'));
    let bytes = 0;
    for (const n of names) {
      try { bytes += readFileSync(join(dir, n)).length; } catch { /* 单个读不到跳过 */ }
    }
    return { dir, files: names.length, bytes };
  } catch (e) {
    return { dir, files: 0, bytes: 0, error: String((e && e.message) || e) };
  }
}

/**
 * 老缓存搬家：把 data\lyric-cache.json（大 JSON）拆成一歌一文件。
 * 只搬一次 —— 搬完把原文件改名成 .bak-migrated，之后不再读它。
 */
export function migrateLegacy(cfg = null) {
  const legacy = cachePath('lyric-cache.json');
  if (!existsSync(legacy)) return { ok: true, migrated: 0, skipped: true };
  const all = readJson(legacy, null);
  if (!all || typeof all !== 'object') return { ok: false, error: '老缓存读不出来' };
  let count = 0;
  for (const [k, v] of Object.entries(all)) {
    const data = v && v.data;
    if (!data || data.ok !== true || !data.text) continue;
    // 老键：`歌名|歌手` 或 `歌名|歌手|源`
    const parts = String(k).split('|');
    const title = parts[0] || '';
    const artist = parts[1] || '';
    const src = normSource(parts[2] || 'netease');
    if (getCached(src, title, artist, cfg)) { count += 1; continue; }
    if (putCached(src, title, artist, data, cfg)) count += 1;
  }
  try {
    renameSync(legacy, `${legacy}.bak-migrated`);
  } catch { /* 改不动名字不影响新缓存使用 */ }
  return { ok: true, migrated: count };
}
