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
const keyOf = (source, id, hash) => `${str(source)}:${str(id) || str(hash).toUpperCase()}`;

function load() {
  if (dbCache && typeof dbCache === 'object') return dbCache;
  const raw = readJson(FILE, {});
  dbCache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return dbCache;
}

/** 按 ID 优先、hash 兜底找一条已核对记录。找不到返回 null。 */
export function getTrack(source, { id = '', hash = '' } = {}) {
  const src = str(source);
  const sid = str(id);
  let shash = str(hash).toUpperCase();
  if (src === 'kugou' && !/^[0-9A-F]{32}$/.test(shash) && /^[0-9A-F]{32}$/.test(sid.toUpperCase())) {
    shash = sid.toUpperCase();
  }
  if (!src || (!sid && !shash)) return null;
  const db = load();
  for (const v of Object.values(db)) {
    if (!v || v.source !== src) continue;
    if (sid && str(v.id) === sid) return v;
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
  const title = str(meta.title);
  if (!source || !title || (!id && !hash)) return null;
  const db = load();
  const old = getTrack(source, { id, hash }) || {};
  const key = keyOf(source, id, hash);
  const next = {
    ...old,
    source,
    id,
    hash,
    title,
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
      (id && str(v.id) === id) || (hash && str(v.hash).toUpperCase() === hash)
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
