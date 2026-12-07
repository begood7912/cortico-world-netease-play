/**
 * 0.2.25：按「音源 + 专用 ID」记的曲库。
 *
 * 用户口径（2026-12-06 定稿，取代 0.2.29 / 0.2.51 的旧标准）：
 *   · 一个 ID 就是一条记录，主键只看「音源 + ID」，不看歌名；
 *   · 远端给什么就记什么：歌名、歌手第一次写入即定稿，之后一律不改；
 *   · 同一个 ID 再播 → 原记录 playCount +1，名称一个字都不动；
 *   · 歌名不一样就是另一首歌（Live 与非 Live 各记一条），不再合并、不再保留旧标题。
 *
 * 这个文件只增不删：没有 remove，也没有清空。写的时候按 key 合并，旧条目留在原处。
 * 旧 listening.jsonl 里的错误历史不迁移、不洗，只从这里开始记新的。
 */
import { state, readJson, writeJson } from './store.js';
import { songMeta } from './track.js';
import { kugouMeta, kugouResolve, neteaseResolve } from './playlink.js';
import { killDur } from './durkill.js';

const FILE = state('trackdb.json');
const FAIL_MS = 5 * 60 * 1000;

let dbCache = null;
const pending = new Map();
const failAt = new Map();

const str = (v) => String(v == null ? '' : v).trim();
/* 0.2.71：QQ 的「专用 ID」有两层 —— 数字 songid 和 songmid（media_mid 只用于取链）。
   有的排行条目只带 songmid，所以 key 的最后一级也要认它。 */
const keyOf = (source, id, hash, songmid = '') => `${str(source)}:${str(id) || str(hash).toUpperCase() || str(songmid)}`;

function load() {
  if (dbCache && typeof dbCache === 'object') return dbCache;
  const raw = readJson(FILE, {});
  dbCache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return dbCache;
}

/** 全库只读快照（引用，不改动）：面板单独刷时长格子时按源+歌名+歌手铺一遍。 */
export function listTracks() {
  const db = load();
  return Object.keys(db).map((k) => db[k]).filter((r) => r && typeof r === 'object');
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

/**
 * 4.0.3（用户口径 2026-12-06）：跨源同 ID = 历史串号，以这次入库的为准。
 *
 * 老 bug 会把一个源的 ID 记到另一个源名下（比如 QQ 的 ID 记到网易云那条上）。
 * 现在每次播放都会拿刚播出来的真 ID 扫一遍全库（402 条约 0.03 毫秒，可忽略）：
 * 别的源也占着同一个 ID 值的，那条就是串号 —— 清掉它的 ID（歌名歌手留着等重新认领），
 * 并把它记的那个时间格子抹掉（见 durkill.js），否则排名页那一格还能点、点了又按错 ID 播。
 *
 * 不比歌名、不比歌手：ID 撞了就以新的为准。
 * 同源的不动（同源同 ID 本来就是这条自己）。
 */
export function purgeCrossSourceId(source, id = '', nowTitle = '') {
  const src = str(source);
  const want = str(id);
  /* 太短的值不当证据（空串、'1' 这种），免得误伤。 */
  if (!src || want.length < 6) return [];
  /* 形态对不对 —— 库里各源主键形状不同，串了源的脏值不会长这样，直接不认。 */
  const shapeOk = src === 'qq'
    ? /^[0-9A-Za-z]{10,20}$/.test(want) && /[A-Za-z]/.test(want)
    : /^\d{6,12}$/.test(want);
  if (!shapeOk) return [];
  const db = load();
  const killed = [];
  for (const [k, rec] of Object.entries(db)) {
    if (!rec || typeof rec !== 'object') continue;
    if (str(rec.source) === src) continue;
    const recId = str(rec.id);
    const recSmid = str(rec.songmid);
    if (!recId && !recSmid) continue;
    if (recId !== want && recSmid !== want) continue;
    /* 4.0.5（用户口径 2026-12-06，两种情形分开处理）：
       ① 同一个 ID、**同一首歌** 在别的源还有一条 → 是重复记录，整条删掉（只留当前源这一条）；
       ② ID 串到**别的歌**上 → 那首歌可能真的存在，只是记录里 ID 写错了 →
          只清它的 ID/hash/songmid/mediaMid 并标明原因，歌名歌手留着等重新认领。
       两种都把它的时间格子一起抹掉（killDur），免得那一格还能点着串号的源。 */
    const sameSong = (() => {
      const a = str(rec.title).toLowerCase().replace(/[\s\-_·,.，。、()（）[\]【】「」'"]/g, '');
      const b = str(nowTitle).toLowerCase().replace(/[\s\-_·,.，。、()（）[\]【】「」'"]/g, '');
      return !!a && !!b && a === b;
    })();
    if (sameSong) {
      delete db[k];
    } else {
      db[k] = {
        ...rec,
        id: '',
        hash: '',
        songmid: '',
        mediaMid: '',
        verifyState: 'id-mismatch',
        verifyNote: `跨源同 ID（${src}:${want}）`,
        verifyAt: new Date().toISOString(),
      };
    }
    killed.push({ key: k, source: str(rec.source), title: str(rec.title), artist: str(rec.artist), id: want, deleted: sameSong });
  }
  if (killed.length) {
    writeJson(FILE, db);
    for (const x of killed) {
      try { killDur(x.source, { id: x.id, title: x.title, artist: x.artist }, 'id-mismatch'); } catch { /* 抹格子失败不影响清 ID */ }
    }
  }
  return killed;
}

/** 写入/合并一条核对过的记录；同一个 source+id 只累加计数，名称按第一次入库的定稿。 */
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
  /* 4.0.3（用户口径）：入库前先拿这个 ID 扫一遍全库，把占着同一个 ID 的别家记录清掉。 */
  const purgeId = id || songmid;
  if (purgeId) { try { purgeCrossSourceId(source, purgeId, title); } catch { /* 清理失败不影响本次入库 */ } }
  const old = getTrack(source, { id, hash, songmid }) || {};
  const key = keyOf(source, id, hash, songmid);
  // 2026-12-06：第一次入库的歌名/歌手就是这条记录的名字，之后谁给都不改（旧标题不再优先保留）。
  const oldTitle = str(old.title);
  const next = {
    ...old,
    source,
    id,
    hash,
    ...(songmid ? { songmid } : {}),
    ...(mediaMid ? { mediaMid } : {}),
    title: oldTitle || title,
    artist: str(old.artist) || str(meta.artist),
    album: str(old.album) || str(meta.album),
    /* 2026-12-06（用户口径）：albumId 必须存进来 —— 酷狗取直链要 hash + albumId 两样，
       以前这里没写这个字段（433 条一条都没有），于是每次播放都得再搜一次把 albumId 补回来。
       存住之后，第二次起就是「hash + albumId 齐全 → 直接取链」，一次网络都不打。 */
    ...(str(old.albumId) || str(meta.albumId) ? { albumId: str(old.albumId) || str(meta.albumId) } : {}),
    durationMs: Number(old.durationMs) || Number(meta.durationMs) || 0,
    // 2026-12-06：计数只由 bumpPlayCount 增，补元数据（查时长/专辑）不该算听了一遍。
    playCount: Number(old.playCount) || Number(meta.playCount) || 0,
    /* 4.0.4（用户口径）：新入库**不算**已核对 —— 入库只是有了名字和 ID，对不对还没验。
       「已核对」只由 markVerifyOk 在真核过之后写（见 needsVerify）。 */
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
 * 2026-12-06：这一遍播了一次。
 * 已有这条记录 → playCount +1，名字一个字不动；没有 → 按远端给的名字新建一条（playCount=1）。
 * 只有「真的播起来」的地方（采集器段建起来时）该调这个，
 * ensureTrack / fillTrackDuration 这类补元数据的调用不要调，否则计数会虚高。
 */
export function bumpPlayCount(meta = {}) {
  const source = str(meta.source);
  const id = str(meta.id);
  const hash = str(meta.hash).toUpperCase();
  const songmid = str(meta.songmid);
  if (!source || (!id && !hash && !songmid)) return null;
  const db = load();
  const old = getTrack(source, { id, hash, songmid });
  if (old) {
    old.playCount = (Number(old.playCount) || 0) + 1;
    writeJson(FILE, db);
    return old;
  }
  return putTrack({ ...meta, playCount: 1 });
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

/* ---------------------------------------------------------------------------
   4.0.4（用户口径 2026-12-06）：播放时核对，但不是每次都查。

   用户原话：「这个记录不要每次都查……这首歌如果是超过一个星期没查过的时候执行一次，
   播放的时候执行一次；如果说是一个星期以前查过的话就不做。」
   以及：「新入库的歌也要有标记 —— 从现在开始，新入库的和以前老的，只要播放一次就都要查一次，
   查过以后一个星期不再查。」

   所以：`verifyOkAt` 是唯一依据。
     · 没这个字段（新入库的、老的、补过元数据的）→ 待查；
     · 有且在一周内 → 跳过；
     · 有但超过一周 → 再查一次。
   注意 putTrack / fillTrackDuration 都**不写**这个字段，否则补个时长就被当成「查过了」。
   --------------------------------------------------------------------------- */
export const VERIFY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 这条（这个源 + 这个 ID）现在该不该核对。返回 { need, rec, lastAt, days }。 */
export function needsVerify(source, keys = {}, ttlMs = VERIFY_TTL_MS) {
  const rec = getTrack(source, keys);
  if (!rec) return { need: true, rec: null, lastAt: '', days: null };
  const at = Date.parse(str(rec.verifyOkAt));
  if (!at || Number.isNaN(at)) return { need: true, rec, lastAt: '', days: null };
  const age = Date.now() - at;
  return {
    need: age > ttlMs,
    rec,
    lastAt: str(rec.verifyOkAt),
    days: Math.floor(age / 86400000),
  };
}

/** 核对通过（或已按核对结果改正）→ 记时间，之后一周内不再查。 */
export function markVerifyOk(source, keys = {}, note = '') {
  const rec = getTrack(source, keys);
  if (!rec) return null;
  const db = load();
  for (const [k, v] of Object.entries(db)) {
    if (v !== rec) continue;
    db[k] = {
      ...v,
      verifyOkAt: new Date().toISOString(),
      ...(note ? { verifyNote: note } : {}),
    };
    writeJson(FILE, db);
    return db[k];
  }
  return null;
}

/**
 * 4.0.4（用户口径 2026-12-06）：串号就地改正 —— 旧 ID 抹掉、新 ID 写回同一条。
 *
 * 用户原话：「删除旧源，把新取到的 ID 值补回去，正确的时间也要补回去。」
 * 与 markTrackInvalid 的区别：那个是把记录作废（留个空壳等人认领），
 * 这个是**承认歌是对的、只是 ID 指错了**，所以记在原处、ID 换成新的、时长换成新的，
 * 账本里的播放次数一分不丢。
 *
 * QQ 调这个时请传 songmid（不传 id），库里的 QQ 主键就是 songmid。
 */
export function retargetTrack(source, oldKeys = {}, found = {}) {
  const src = str(source);
  if (!src) return null;
  const id = str(found.id);
  const hash = str(found.hash).toUpperCase();
  const songmid = str(found.songmid);
  if (!id && !hash && !songmid) return null;
  const oldId = str(oldKeys.id);
  const oldHash = str(oldKeys.hash).toUpperCase();
  const oldSmid = str(oldKeys.songmid);
  const oldMix = str(oldKeys.mixSongId);
  const db = load();
  let oldKey = null;
  for (const [k, v] of Object.entries(db)) {
    if (!v || v.source !== src) continue;
    const hit = (oldId && str(v.id) === oldId)
      || (oldHash && str(v.hash).toUpperCase() === oldHash)
      || (oldSmid && str(v.songmid) === oldSmid)
      || (oldMix && str(v.id) === oldMix);
    if (hit) { oldKey = k; break; }
  }
  const old = oldKey ? db[oldKey] : null;
  const now = new Date().toISOString();
  const next = {
    ...(old || {}),
    source: src,
    id,
    hash,
    songmid: songmid || str(old && old.songmid),
    ...(found.mediaMid ? { mediaMid: str(found.mediaMid) } : {}),
    title: str(found.title) || str(old && old.title),
    artist: str(found.artist) || str(old && old.artist),
    durationMs: Number(found.durationMs) || Number(old && old.durationMs) || 0,
    playCount: Number(old && old.playCount) || 0,
    verifyState: '',
    verifyNote: oldKey ? `串号已改正（旧 ID ${oldId || oldHash || oldSmid}）` : str(found.note),
    verifyOkAt: now,
    at: (old && old.at) || now,
  };
  const newKey = keyOf(src, id, hash, songmid);
  /* 旧 key 与新 key 相同时**不能**去和自己相加 —— 否则播放次数翻倍（实测踩到）。
     只有「确实换了一条记录」，且新 key 上本来另有一条时，才把两边次数合并。 */
  let clash = null;
  if (oldKey && oldKey !== newKey) {
    delete db[oldKey];
    clash = db[newKey] || null;
  }
  if (clash && clash !== next) {
    next.playCount = (Number(next.playCount) || 0) + (Number(clash.playCount) || 0);
  }
  db[newKey] = next;
  writeJson(FILE, db);
  return { rec: next, oldKey, newKey, oldId: oldId || oldHash || oldSmid };
}

/**
 * 2026-12-06：把一条记录标为无效（ID 串号 / 下架 / 版权没了）。
 * 只动命中的那一条：同一个源 + 同一个 ID，且歌名对得上（防同 ID 不同歌名误伤）。
 * 清空 ID 三个字段、留下 title/artist 供以后重新认领，并写明原因与时间。
 */
export function markTrackInvalid(source, keys = {}, reason = '') {
  const src = str(source);
  if (!src) return null;
  const id = str(keys.id);
  const hash = str(keys.hash).toUpperCase();
  const smid = str(keys.songmid);
  const mix = str(keys.mixSongId);
  const title = str(keys.title);
  const db = load();
  for (const [k, v] of Object.entries(db)) {
    if (!v || v.source !== src) continue;
    const idHit = (id && str(v.id) === id)
      || (hash && str(v.hash).toUpperCase() === hash)
      || (smid && str(v.songmid) === smid)
      || (mix && str(v.id) === mix);
    if (!idHit) continue;
    if (title && str(v.title) && str(v.title) !== title) continue;
    db[k] = {
      ...v,
      id: '',
      hash: '',
      songmid: '',
      mediaMid: '',
      verifyState: 'invalid',
      verifyNote: reason || 'invalid',
      verifyAt: new Date().toISOString(),
    };
    writeJson(FILE, db);
    return db[k];
  }
  return null;
}

/** 自测用：清空内存缓存，强制重读盘。 */
export function _resetTrackDbCache() {
  dbCache = null;
  pending.clear();
  failAt.clear();
}
