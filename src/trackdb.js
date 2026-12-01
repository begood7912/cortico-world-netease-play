/**
 * 0.2.25：按「音源 + 专用 ID」记的曲库。
 *
 * 用户口径（0.2.29 更新）：
 *   · 播放过的歌要在自己的库里留一条，永不删；
 *   · 记之前先用 ID 核对，网易云认 songId，酷狗认 MixSongID / hash；
 *   · MPV 同时给出歌名+歌手时，以 MPV 为准，并在计数时把这两个字段写回同一条记录；
 *   · MPV 只给歌名时，歌名信 MPV，歌手按歌名+ID 查库补；只给歌手时，歌名按 ID 查库更正。
 *
 * 这个文件只增不删：没有 remove，也没有清空。写的时候按 key 合并，旧条目留在原处。
 * 旧 listening.jsonl 里的错误历史不迁移、不洗，只从这里开始记新的。
 */
import { state, readJson, writeJson } from './store.js';
import { songMeta } from './track.js';
import { kugouMeta, kugouResolve, neteaseResolve } from './playlink.js';

const FILE = state('trackdb.json');
const FAIL_MS = 5 * 60 * 1000;

let dbCache = null;
const pending = new Map();
const failAt = new Map();

const str = (v) => String(v == null ? '' : v).trim();
/* 0.2.71：QQ 的「专用 ID」有两层 —— 数字 songid 和 songmid（media_mid 只用于取链）。
   有的排行条目只带 songmid，所以 key 的最后一级也要认它。 */
const keyOf = (source, id, hash, songmid = '') => `${str(source)}:${str(id) || str(hash).toUpperCase() || str(songmid)}`;

/* 0.2.51（用户口径）：带 Live / 伴奏 / Cover 这类版本标记的歌名，和去掉标记的同名歌是**两首歌**。
   曲库里同一个 id 被不同来源用不同写法喂进来时（酷狗窗口标题 `消愁 (Live)` vs 搜歌结果 `消愁`），
   以更具体的那个为准，别把版本标记抹掉。 */
const VERSION_WORDS = 'live|现场|演唱会|伴奏|纯音乐|instrumental|acoustic|remix|混音|dj|cover|翻唱|demo|版';
const versionMarkRe = () => new RegExp(`[（(][^)）]*(?:${VERSION_WORDS})[^)）]*[)）]`, 'i');
const hasVersionMark = (t) => versionMarkRe().test(str(t));
const stripVersionMark = (t) => str(t)
  .replace(new RegExp(`[（(][^)）]*(?:${VERSION_WORDS})[^)）]*[)）]`, 'gi'), '')
  .replace(/\s+/g, ' ')
  .trim();

function load() {
  if (dbCache && typeof dbCache === 'object') return dbCache;
  const raw = readJson(FILE, {});
  dbCache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return dbCache;
}

/** 按 ID 优先、hash 兜底找一条已核对记录。找不到返回 null。 */
export function getTrack(source, { id = '', hash = '', songmid = '' } = {}) {
  const src = str(source);
  const sid = str(id);
  const smid = str(songmid);
  let shash = str(hash).toUpperCase();
  if (src === 'kugou' && !/^[0-9A-F]{32}$/.test(shash) && /^[0-9A-F]{32}$/.test(sid.toUpperCase())) {
    shash = sid.toUpperCase();
  }
  if (!src || (!sid && !shash && !smid)) return null;
  const db = load();
  for (const v of Object.values(db)) {
    if (!v || v.source !== src) continue;
    if (sid && str(v.id) === sid) return v;
    if (smid && str(v.songmid) === smid) return v;
    if (shash && str(v.hash).toUpperCase() === shash) return v;
  }
  return null;
}

/** 旧流水里的 hash 可能已经换了，按「音源 + 歌名 + 歌手」再捞一次时长。 */
export function getTrackByName(source, title, artist = '') {
  const src = str(source);
  const t = str(title).trim();
  const a = str(artist).trim();
  if (!src || !t) return null;
  const db = load();
  for (const v of Object.values(db)) {
    if (!v || v.source !== src) continue;
    if (str(v.title).trim() !== t) continue;
    if (a && str(v.artist).trim() !== a) continue;
    return v;
  }
  return null;
}

/** 写入/合并一条核对过的记录；同一个 source+id 只更新，不删除旧条目。 */
export function putTrack(meta = {}) {
  const source = str(meta.source);
  const id = str(meta.id);
  const hash = str(meta.hash).toUpperCase();
  /* 0.2.71：QQ 的两个 mid 一起存 —— songmid 用来认歌，mediaMid 用来重新取链。 */
  const songmid = str(meta.songmid);
  const mediaMid = str(meta.mediaMid);
  const title = str(meta.title);
  if (!source || !title || (!id && !hash && !songmid)) return null;
  const db = load();
  const old = getTrack(source, { id, hash, songmid }) || {};
  const key = keyOf(source, id, hash, songmid);
  // 0.2.51：旧标题带版本标记、新标题不带，且两者是同一底名 → 保留更具体的旧标题（不抹掉 Live）。
  const oldTitle = str(old.title);
  let keepTitle = title;
  if (oldTitle && oldTitle !== title && hasVersionMark(oldTitle) && !hasVersionMark(title)
    && stripVersionMark(oldTitle) === stripVersionMark(title)) {
    keepTitle = oldTitle;
  }
  const next = {
    ...old,
    source,
    id,
    hash,
    ...(songmid ? { songmid } : {}),
    ...(mediaMid ? { mediaMid } : {}),
    title: keepTitle,
    artist: str(meta.artist) || str(old.artist),
    album: str(meta.album || old.album),
    durationMs: Number(meta.durationMs) || Number(old.durationMs) || 0,
    verifiedAt: new Date().toISOString(),
    at: old.at || new Date().toISOString(),
  };
  // 如果旧条目是按 hash 存的、现在拿到了 MixSongID，把旧 key 也保留，别让老记录丢。
  const oldKey = Object.keys(db).find((k) => {
    const v = db[k];
    return v && v.source === source && (
      (id && str(v.id) === id)
      || (hash && str(v.hash).toUpperCase() === hash)
      || (songmid && str(v.songmid) === songmid)
    );
  });
  if (oldKey) db[oldKey] = next;
  else db[key] = next;
  writeJson(FILE, db);
  return next;
}

/**
 * 先用本地曲库；没有就按 ID 查官方详情，查到后写进库。
 * 只有完全没有 ID 时，才退回到「歌名+歌手」反查 ID。
 * 返回 { source, id, hash, title, artist, album, durationMs } 或 null。
 */
export async function ensureTrack(cfg, { source = '', id = '', hash = '', albumId = '', title = '', artist = '', timeoutMs = 5000 } = {}) {
  const src = str(source);
  const sid = str(id);
  let shash = str(hash).toUpperCase();
  if (src === 'kugou' && !/^[0-9A-F]{32}$/.test(shash) && /^[0-9A-F]{32}$/.test(sid.toUpperCase())) {
    shash = sid.toUpperCase();
  }
  if (!src) return null;

  const known = getTrack(src, { id: sid, hash: shash });
  if (known && str(known.title)) return known;

  const pk = keyOf(src, sid, shash) + `|${str(title)}|${str(artist)}`;
  if (pending.has(pk)) return pending.get(pk);
  const failed = failAt.get(pk);
  if (failed && Date.now() < failed) return null;

  const p = (async () => {
    let meta = null;
    try {
      if (src === 'netease' && /^\d{4,}$/.test(sid)) {
        const m = await songMeta(sid);
        if (m && m.title) {
          meta = { source: 'netease', id: sid, hash: '', title: m.title, artist: m.artist, durationMs: m.durationMs };
        }
      } else if (src === 'kugou' && /^[0-9A-F]{32}$/.test(shash)) {
        const m = await kugouMeta(cfg, { hash: shash, albumId, mixSongId: sid }, timeoutMs);
        if (m && m.ok) {
          meta = {
            source: 'kugou', id: str(m.id) || sid, hash: shash,
            title: m.title, artist: m.artist, album: m.album, durationMs: m.durationMs,
          };
        }
      }
      // 没有可用 ID，或按 ID 查失败：才按歌名+歌手反查一次，拿到 ID 后再落库。
      if (!meta && str(title)) {
        if (src === 'netease') {
          const r = await neteaseResolve({ name: title, artist }, timeoutMs);
          if (r && r.ok) meta = { source: 'netease', id: str(r.id), hash: '', title: str(r.name) || title, artist: str(r.artist) || artist, durationMs: Number(r.duration) * 1000 };
        } else if (src === 'kugou') {
          const r = await kugouResolve(title, artist, sid, shash);
          if (r && r.ok) meta = { source: 'kugou', id: str(r.mixSongId), hash: str(r.hash), title: str(r.name) || title, artist: str(r.artist) || artist, durationMs: Number(r.duration) * 1000 };
        }
      }
    } catch {
      meta = null;
    }
    if (meta && meta.title) return putTrack(meta);
    failAt.set(pk, Date.now() + FAIL_MS);
    return null;
  })();
  pending.set(pk, p);
  return p.finally(() => pending.delete(pk));
}

/**
 * 0.2.44：只补「当前播放器这一源」的单曲时长。
 *
 * 和 ensureTrack() 的区别：ensureTrack 只要曲库里已经有歌名就返回，
 * 不管时长是不是 0；老歌正好就是「有歌名、没时长」，所以不能用它来补时长。
 * 这里先看已知时长；没有才按当前源查一次，查到写回曲库。
 * 不跨源，不拿时长猜版本；歌名/歌手/ID/hash 的核对仍沿用播放链那一套。
 *
 * 返回毫秒数；查不到返回 0（调用方保持界面原样）。
 */
export async function fillTrackDuration(cfg, meta = {}, timeoutMs = 5000) {
  const source = str(meta.source);
  const id = str(meta.id);
  let hash = str(meta.hash).toUpperCase();
  const albumId = str(meta.albumId);
  const title = str(meta.title);
  const artist = str(meta.artist);
  if (!source) return 0;
  if (source === 'kugou' && !/^[0-9A-F]{32}$/.test(hash) && /^[0-9A-F]{32}$/.test(id.toUpperCase())) {
    hash = id.toUpperCase();
  }

  const known = getTrack(source, { id, hash });
  if (known && Number(known.durationMs) > 0) return Number(known.durationMs);

  const given = Number(meta.durationMs) || 0;
  if (given > 0 && title && (id || hash)) {
    const rec = putTrack({
      source, id, hash, title, artist, albumId, durationMs: given,
    });
    return Number(rec && rec.durationMs) || given;
  }

  try {
    if (source === 'netease') {
      let sid = id;
      // 已有数字 songId：直接查官方详情；没有就先按歌名+歌手严格解析。
      if (!/^\d{4,}$/.test(sid)) {
        if (!title) return 0;
        const r = await neteaseResolve({ name: title, artist }, timeoutMs);
        if (!r || !r.ok || !r.id) return 0;
        sid = str(r.id);
        const ms = Number(r.duration) > 0 ? Number(r.duration) * 1000 : 0;
        if (ms > 0) {
          const rec = putTrack({
            source: 'netease', id: sid, hash: '',
            title: str(r.name) || title, artist: str(r.artist) || artist, durationMs: ms,
          });
          return Number(rec && rec.durationMs) || ms;
        }
      }
      if (!/^\d{4,}$/.test(sid)) return 0;
      const m = await songMeta(sid);
      if (m && Number(m.durationMs) > 0) {
        const rec = putTrack({
          source: 'netease', id: sid, hash: '',
          title: str(m.title) || title, artist: str(m.artist) || artist,
          durationMs: Number(m.durationMs),
        });
        return Number(rec && rec.durationMs) || Number(m.durationMs);
      }
      // 官方详情失败时，最后再按歌名+歌手严格解析一次；对不上就不补。
      if (!title) return 0;
      const r = await neteaseResolve({ name: title, artist }, timeoutMs);
      const ms = r && r.ok && Number(r.duration) > 0 ? Number(r.duration) * 1000 : 0;
      if (ms > 0) {
        const rec = putTrack({
          source: 'netease', id: str(r.id) || sid, hash: '',
          title: str(r.name) || title, artist: str(r.artist) || artist, durationMs: ms,
        });
        return Number(rec && rec.durationMs) || ms;
      }
      return 0;
    }

    if (source === 'kugou') {
      let mid = id;
      if (hash) {
        const m = await kugouMeta(cfg, { hash, albumId, mixSongId: mid }, timeoutMs);
        if (m && m.ok && Number(m.durationMs) > 0) {
          const rec = putTrack({
            source: 'kugou', id: str(m.id) || mid, hash: hash,
            title: str(m.title) || title, artist: str(m.artist) || artist,
            album: str(m.album), durationMs: Number(m.durationMs),
          });
          return Number(rec && rec.durationMs) || Number(m.durationMs);
        }
      }
      // 没有 hash，或 hash 查不到：按歌名+歌手严格解析一次。
      if (!title) return 0;
      const midArg = /^\d{4,}$/.test(mid) ? mid : '';
      const r = await kugouResolve(title, artist, midArg, hash);
      const ms = r && r.ok && Number(r.duration) > 0 ? Number(r.duration) * 1000 : 0;
      if (ms > 0) {
        const rec = putTrack({
          source: 'kugou', id: str(r.mixSongId) || midArg, hash: str(r.hash) || hash,
          title: str(r.name) || title, artist: str(r.artist) || artist, durationMs: ms,
        });
        return Number(rec && rec.durationMs) || ms;
      }
      return 0;
    }
  } catch {
    return 0;
  }
  return 0;
}

/** 自测/排查用：看当前库里有没有这条。 */
export function trackDbPath() {
  return FILE;
}

/** 自测用：清空内存缓存，强制重读盘。 */
export function _resetTrackDbCache() {
  dbCache = null;
  pending.clear();
  failAt.clear();
}
