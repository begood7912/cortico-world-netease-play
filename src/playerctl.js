/**
 * 控制层（0.1.37）—— 此刻页头部那一行按钮，按**当前选的播放器**落到不同地方。
 *
 *   netease-client → py/ncm.py（CDP 点播条，命令：toggle / play / pause / next / prev / vol N）
 *   kugou-client   → py/kugouctl.ps1（SMTC 控播 + Core Audio 按进程音量）
 *   mpv-*          → src/mpvio.js（命名管道的 set_property / seek / loadfile）
 *
 * 能力差别是硬事实，不是懒：
 *   · 客户端两档拿不到播放进度（SMTC 的 timeline 全 0；网易云页面里也没有可读的播放条）→ 不画进度条；
 *   · 酷狗没有播放列表接口 → 不画列表按钮；
 *   · MPV 全都是我们自己的，进度、拖动、队列都有。
 */
import { join } from 'node:path';
import { appendFileSync } from 'node:fs';
import { runProc, parseLastJson, PY_DIR, POWERSHELL } from './proc.js';
import { playerNeeds, playerMeta, playerCaps } from './playerpanel.js';
import { qishuiState, qishuiControl } from './qishui.js';
import * as mpvio from './mpvio.js';
// 0.1.39（测试3）：酷狗「下一首」先消耗插件小队列，队列空了才交给酷狗自己
import { playOnBackend } from './playerplay.js';
import { takeKugouQueue } from './kgqueue.js';
import { qqState, qqControl, qqSeek, qqVolume, qqMute } from './qqclient.js';
import { neteaseResolve, kugouResolve } from './playlink.js';
import { getTrack, ensureTrack, putTrack, markTrackInvalid, markVerifyOk, retargetTrack } from './trackdb.js';
import { rememberTrackDur } from './trackdur.js';
import { state, ensureDir } from './store.js';
import { event } from './log.js';
import { cachedCover, coverOnDisk } from './covers.js';
import { effectiveCfg } from './activebackend.js';
import { isLocalPath } from './localplay.js';

/* 4.0.0（用户口径）：此刻页的播放列表照记忆页那张抽屉做，行里要有封面。
   队列项本身只有歌名/歌手/音源，这里用封面索引同步补一枪（只读内存+磁盘，不联网）；
   没有就留空，前端退回「首字色块」。地址统一换成小图（行里只有 28px）。
   4.0.21（用户报障「播放队列读取非常缓慢」）：额外带一个 `coverLocal` —— 用
   `coverOnDisk()` 只 stat 磁盘（不联网、不读内容）判断这张图本机到底有没有。
   前端拿到 true 就走「本地立即读」通道（一屏 48 张并行读回来，几十毫秒）；
   false 的行不排队、不联网，直接显示首字色块。以前不管有没有都交给前端去「取」，
   于是缺图的 23 行按歌名现搜、每源 600ms 一条，看着就是列表一行一行慢慢长出来。 */
const thumbUrl = (u) => {
  let s = String(u || '');
  if (!s) return '';
  if (/music\.126\.net/.test(s)) {
    if (!/[?&]param=/.test(s)) s += '?param=120y120';
    return s;
  }
  s = s.replace('/stdmusic/240/', '/stdmusic/120/');
  s = s.replace(/T002R300x300M000/, 'T002R150x150M000');
  return s;
};
const withCover = (q, cfg = {}) => (Array.isArray(q)
  ? q.map((it) => {
    if (!it || it.cover) return it;
    const raw = cachedCover(it.title, it.artist);
    const url = thumbUrl(raw);
    if (!url) return { ...it, cover: '', coverLocal: false };
    /* 原始地址和缩略地址两种都查一次：磁盘文件名按请求时用的那个地址算，
       历史上两种都落过盘，命中任意一个都算「本机已有」。 */
    const onDisk = coverOnDisk(cfg, url) || (raw !== url && coverOnDisk(cfg, raw));
    return { ...it, cover: url, coverLocal: onDisk };
  })
  : q);

const str = (v) => String(v == null ? '' : v).trim();

/* 0.2.24：MPV 标签优先；标签和队列冲突时，按标签的歌名+歌手反查 ID，绝不直接借队列 ID。
   反查失败也不拿队列 ID 凑数 —— 宁可空着，也不再出现「Track5 挂着《大小孩》的 hash」。
   缓存正结果 24 小时、负结果 5 分钟，避免面板每 3 秒重复搜。 */
const IDENT_OK_MS = 24 * 60 * 60 * 1000;
const IDENT_FAIL_MS = 5 * 60 * 1000;
const identCache = new Map();
const identPending = new Map();
const looseName = (v) => str(v).toLowerCase().replace(/[\s/、,，.·_-]/g, '');
const artistParts = (v) => str(v).toLowerCase().split(/[/、,，&]+/).map(looseName).filter(Boolean);
/** 4.0.37：两个歌名是不是同一首（归一后相等，或一方更具体地包含另一方）。
    用来挡住「新曲名配旧曲歌手」那种半更新 —— 对不上就整对不用，不拆开拼。 */
const songLike = (a, b) => {
  const x = looseName(a);
  const y = looseName(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
};
/** 0.2.33：歌手按分隔符拆开比；只要求队列里的歌手都能在官方里找到，允许官方多列。 */
const sameArtist = (a, b) => {
  const A = artistParts(a);
  const B = artistParts(b);
  if (!A.length || !B.length) return false;
  return A.every((x) => B.some((y) => x === y || x.includes(y) || y.includes(x)));
};

/* 0.2.33：官方和本地曲库对不上时记一条错误流水 —— 单独文件，绝不污染主曲库。 */
const IDENTITY_ERR_FILE = state('identity-errors.jsonl');
const identErrSeen = new Set();
function logIdentityError(obj) {
  const key = [
    obj.phase || '', obj.source, obj.id, obj.hash, obj.mpvTitle, obj.mpvArtist,
    obj.queueTitle, obj.queueArtist, obj.officialTitle, obj.officialArtist,
    (obj.mismatch || []).join(','),
  ].join('|');
  if (identErrSeen.has(key)) return;
  if (identErrSeen.size > 500) identErrSeen.clear();
  identErrSeen.add(key);
  try {
    ensureDir(state(''));
    appendFileSync(IDENTITY_ERR_FILE, `${JSON.stringify({ at: new Date().toISOString(), ...obj })}\n`, 'utf8');
  } catch { /* 记错误不能影响播放/面板 */ }
}

/** 先读缓存；没有就起一次后台反查，本次先返回 known:false，绝不让面板卡在网络上。
 *  下一次 tick（3 秒后）就能拿到结果。 */
function identityFor(title, artist, source, timeoutMs = 6000) {
  const t = str(title);
  const a = str(artist);
  const src = str(source);
  if (!t || !a || !src) return { known: true, val: null };
  const key = `${src}|${t}|${a}`;
  const hit = identCache.get(key);
  if (hit && Date.now() - hit.at < (hit.val ? IDENT_OK_MS : IDENT_FAIL_MS)) {
    return { known: true, val: hit.val };
  }
  if (identPending.has(key)) return { known: false, val: null };
  const p = (async () => {
    try {
      if (src === 'kugou') {
        const r = await kugouResolve(t, a);
        if (r && r.ok) {
          return {
            id: str(r.mixSongId),
            hash: str(r.hash).toUpperCase(),
            title: str(r.name) || t,
            artist: str(r.artist) || a,
          };
        }
        return null;
      }
      if (src === 'netease') {
        const r = await neteaseResolve({ name: t, artist: a }, timeoutMs);
        if (r && r.ok) {
          return {
            id: str(r.id),
            hash: '',
            title: str(r.name) || t,
            artist: str(r.artist) || a,
          };
        }
        return null;
      }
    } catch {
      return null;
    }
    return null;
  })().catch(() => null);
  identPending.set(key, p);
  p.then((val) => {
    identPending.delete(key);
    identCache.set(key, { at: Date.now(), val });
  });
  return { known: false, val: null };
}

/** 2026-12-06（用户口径）：把曲库里这条记录的名字改成正名 —— 次数、时间格子都不动。
 *  这就是「本地有就本地回填」那一步：库里存着的名字不对，就地改过来，不新建条目。 */
function fixDbName(source, keys = {}, title = '', artist = '') {
  const t = str(title);
  if (!source || !t) return false;
  const cur = getTrack(source, keys);
  if (!cur) return false;
  /* 2026-12-06（用户口径：「歌名和歌手必须回填」，网易云/酷狗/QQ 三个源一样）：
     歌名或歌手任一跟正名不一样都要改回来 —— 以前只看歌名，歌手空着/写错的就一直空着。 */
  const a = str(artist);
  const titleSame = str(cur.title) === t;
  const artistSame = !a || str(cur.artist) === a;
  if (titleSame && artistSame) return false;
  try {
    retargetTrack(source, keys, {
      id: str(cur.id) || str(keys.id),
      hash: str(cur.hash) || str(keys.hash),
      songmid: str(cur.songmid) || str(keys.songmid),
      title: t,
      artist: a || str(cur.artist),
      durationMs: Number(cur.durationMs) || 0,
    });
    event('trackdb.name-fixed', {
      source, id: str(cur.id) || str(keys.id) || str(keys.hash),
      from: str(cur.title), to: t,
      artistFrom: str(cur.artist), artistTo: a || str(cur.artist),
      by: 'playerctl',
    });
    return true;
  } catch {
    return false;
  }
}

/** 0.2.29：MPV metadata 先定「歌名/歌手」，ID 只做账本和补齐，不能反盖 MPV 的标题。
 *  - 标签同时有歌名+歌手：两样都绝对信 MPV；ID 用队列/曲库/反查核对，但不改标题和歌手。
 *  - 只有歌名：先按 MPV 歌名显示；用队列 hash/ID 查曲库（没有才查官方）补歌手；
 *    再核歌手、时长（按秒取整，允许 ±1 秒），最后回判歌名 —— 三项都对才用官方歌名反盖，
 *    有任何一项不对就保留 MPV 当前歌名，并单独记一条 identity-errors。
 *  - 只有歌手：歌手信 MPV；歌名按队列 ID 查曲库/官方更正。
 *  - 标签全缺：整条用队列，ID 也来自同一条。
 *  - 返回 titleFromMpv / artistFromMpv，采集器据此决定哪些字段能落库、哪些不能反盖。
 */
export async function mpvIdentity(md, cur, fallbackSource, cfg, mpvDurSec = 0) {
  const mdTitle = mpvio.cleanMpvTitle(md && md.title);
  const mdArtist = str(md && md.artist);
  const qTitle = str(cur && cur.title);
  const qArtist = str(cur && cur.artist);
  const qId = str(cur && cur.id);
  const qHash = str(cur && cur.hash);
  const qAlbumId = str(cur && cur.albumId);
  const source = str(cur && cur.source) || str(fallbackSource);
  const sameTitle = (a, b) => !!a && !!b && looseName(a) === looseName(b);

  /* 分支一：MPV 同时有歌名 + 歌手 —— 标题、歌手都以 MPV 为准。
     ID/hash 只用于对账/落库：按队列 hash/ID 查曲库（没有才查官方）补齐；
     不再要求队列标题和 MPV 标题完全一致，但绝不拿官方标题反盖 MPV。 */
  if (mdTitle && mdArtist) {
    /* 2026-12-06（用户实际碰到的《消愁》）：酷狗那种「资源库」文件自带的是内部名
       （`2918406.china.female`），歌手却是真的 —— 以前「标题绝对信 MPV」，
       面板就显示成那一串。现在加一道守卫，按「谁更具体」取：
         · 队列名包含 MPV 名（`消愁 (Live)` ⊃ `消愁`）→ 用队列名 —— MPV 标签丢了版本标记，
           再信它就会把 Live 存成原版，库里两条同名，以后按名找全乱；
         · MPV 名包含队列名 → 用 MPV 的写法（MPV 更具体）；
         · 两边互不包含 → 认 MPV 标签不可信，用队列名。
       完全一样（归一后）就不动，照旧信 MPV。 */
    let shownTitle = mdTitle;
    let titleFromMpv = true;
    /* 4.0.37（用户 2026-12-21：后台切歌时前台没及时反应，有时动了歌名歌手没变、
       有时动了歌手歌名没变，库也被写脏）：队列这一行是**旧曲**时，它的名字、
       id/hash 和曲库里那条记录都不能拿来当本首的 —— 否则「库里旧曲名 + MPV 新歌手」
       就是混装，落库还会把新曲写成旧曲。队列名跟 MPV 名不是同一首，队列一律不认。 */
    const queueSame = !qTitle || songLike(mdTitle, qTitle);
    if (!queueSame) {
      logIdentityError({
        source, id: qId, hash: qHash,
        mpvTitle: mdTitle, mpvArtist: mdArtist,
        queueTitle: qTitle, queueArtist: qArtist,
        mismatch: ['queue-stale'],
        note: 'mpv-title-wins-over-queue',
      });
    }
    const lm = looseName(mdTitle);
    const lq = looseName(qTitle);
    if (queueSame && lq && lm && lm !== lq) {
      const queueWins = lq.includes(lm) || !lm.includes(lq);
      if (queueWins) {
        shownTitle = qTitle;
        titleFromMpv = false;
        logIdentityError({
          source, id: qId, hash: qHash,
          mpvTitle: mdTitle, mpvArtist: mdArtist,
          queueTitle: qTitle, queueArtist: qArtist,
          mismatch: ['title'],
          note: lq.includes(lm) ? 'mpv-title-lossy' : 'mpv-title-ignored',
        });
      }
    }
    let id = '';
    let hash = '';
    /* 2026-12-06（补 0.2.33 的「查到写回」在分支一上的缺口）：
       分支一以前只补 ID、从不回写歌名 —— 库里那条脏名（酷狗内部名）就永远留着。
       现在：只要判定 MPV 标题不可信、改用了队列名，而库里这条的名字跟正名不一样，
       就把正名写回曲库（retargetTrack 会覆盖 title/artist，次数不动）。
       这就是用户记得的那套「本地有就本地回填、本地没有就去网上取正确的回填」。 */
    const settleName = (recId, recHash) => {
      if (!queueSame || titleFromMpv || !shownTitle) return;
      fixDbName(source, { id: recId || qId, hash: recHash || qHash }, shownTitle, mdArtist);
    };
    settleName(qId, qHash);
    /* 0.2.33：标题/歌手仍以 MPV 为准，但 ID/hash 和曲库记录要按 hash 补齐；
       不再要求队列标题和 MPV 标题完全一致（英文歌差一个 (Explicit) 也要能入库）。
       2026-12-06：库里没有这条就查官方 —— 查到之后**名字照样按队列名收口**
       （官方也可能回同一个内部名，那就再改一次）。 */
    const known = queueSame ? getTrack(source, { id: qId, hash: qHash }) : null;
    if (known) {
      id = str(known.id) || qId || qHash;
      hash = str(known.hash) || qHash;
      /* 2026-12-06（用户报障：《晴天》显示的不是晴天，歌手还是周杰伦）：
         酷狗/QQ 资源里带的标题是「能过过滤器、但不是这首歌名」的那种（英文名、内部串）。
         只要按 ID/hash 查到了这条记录、曲库里有个能用的名字，就以**库里的名字为准** ——
         库里的名字是当初按要求回填进去的，比资源自带的标签可信。
         这里只在名字确实不同时改口，并把库改成一致（幂等）。 */
      const dbName = mpvio.cleanMpvTitle(known.title);
      if (titleFromMpv && dbName && looseName(dbName) !== looseName(shownTitle)) {
        logIdentityError({
          source, id: qId, hash: qHash,
          mpvTitle: mdTitle, mpvArtist: mdArtist,
          queueTitle: qTitle, queueArtist: qArtist,
          officialTitle: dbName,
          mismatch: ['title'],
          note: 'db-title-wins',
        });
        shownTitle = dbName;
        titleFromMpv = false;
      }
    }
    if (!id && queueSame && (qId || qHash)) {
      const verified = await ensureTrack(cfg, {
        source, id: qId, hash: qHash, albumId: qAlbumId,
        title: qTitle, artist: qArtist, timeoutMs: 3000,
      });
      if (verified) {
        id = str(verified.id) || qId || qHash;
        hash = str(verified.hash) || qHash;
        settleName(id, hash);
      }
    }
    if (!id) {
      const got = identityFor(mdTitle, mdArtist, source);
      const hit = got.known ? got.val : null;
      if (hit) {
        id = str(hit.id) || str(hit.hash);
        hash = str(hit.hash);
      }
    }
    return { title: shownTitle, artist: mdArtist, id, hash, source, titleFromMpv, artistFromMpv: true };
  }

  /* 分支二：MPV 只有歌名 —— 标题先按 MPV 显示；先查曲库/官方补歌手，
     再核歌手、时长，最后回判歌名。只有三项都对得上，才允许用官方歌名反盖。
     0.2.33（用户口径）：曲库优先；曲库没有才查官方，查到写回曲库。
     标题不同不再阻止按 hash/ID 查库 —— 否则 yongye1_2 永远查不到歌手，也永远纠正不了。 */
  if (mdTitle) {
    let artist = '';
    let id = '';
    let hash = '';
    let officialTitle = '';
    let officialDurMs = 0;
    /* 4.0.37（同分支一）：这一步 MPV 只给了歌名，歌手得从队列/曲库补。
       队列这一行要是旧曲，它的 ID、歌手、库里那条记录全都不能用 —— 否则
       就拼出「新歌名 + 旧歌手」，还会把新歌名写进旧曲那条库里（用户说的库被污染）。 */
    const queueSame = !qTitle || songLike(mdTitle, qTitle);
    let db = queueSame ? getTrack(source, { id: qId, hash: qHash }) : null;
    if (!db && queueSame && (qId || qHash)) {
      // 曲库没有就查官方；queueTitle 只当提示，标题不一致也照样按 hash/ID 查。
      db = await ensureTrack(cfg, {
        source, id: qId, hash: qHash, albumId: qAlbumId,
        title: qTitle, artist: qArtist, timeoutMs: 3000,
      });
    }
    /* 库里这条的名字必须也是同一首，才允许用它的歌手；
       按 ID 查回来的记录歌名差得远，说明 ID 指向的是别的歌（切歌瞬间的旧项）。 */
    if (db && !songLike(db.title, mdTitle)) db = null;
    if (db) {
      officialTitle = mpvio.cleanMpvTitle(db.title);
      officialDurMs = Number(db.durationMs) || 0;
      artist = str(db.artist);
      id = str(db.id) || qId || qHash;
      hash = str(db.hash) || qHash;
    }
    // 曲库/官方没给歌手、且队列这一行确实是这首时，队列歌手兜底。
    if (!artist && queueSame) artist = qArtist;

    /* 0.2.33 核对：歌手、时长（官方只精确到秒，按秒取整，允许 ±1 秒边界）。
       任何一项对不上，就不改 MPV 当前歌名，只记错误流水。 */
    const artistBad = !!(artist && qArtist && !sameArtist(artist, qArtist));
    const officialSec = officialDurMs > 0 ? Math.round(officialDurMs / 1000) : 0;
    const mpvSec = Number(mpvDurSec) > 0 ? Math.round(Number(mpvDurSec)) : 0;
    const durBad = !!(officialSec && mpvSec && Math.abs(officialSec - mpvSec) > 1);
    const titleBad = !!(officialTitle && !sameTitle(officialTitle, mdTitle));

    if (db && titleBad && !artistBad && !durBad) {
      // ID/hash、歌手、时长都对，只是 MPV 标题不对 → 用曲库/官方歌名。
      return {
        title: officialTitle, artist, id, hash, source,
        titleFromMpv: false, artistFromMpv: false,
      };
    }
    if (db && (artistBad || durBad)) {
      logIdentityError({
        source, id, hash,
        mpvTitle: mdTitle, mpvArtist: mdArtist,
        queueTitle: qTitle, queueArtist: qArtist,
        officialTitle, officialArtist: str(db.artist),
        mpvDurationSec: mpvSec, officialDurationSec: officialSec,
        mismatch: [artistBad ? 'artist' : '', durBad ? 'duration' : ''].filter(Boolean),
      });
    }
    /* 2026-12-06（用户口径）：MPV 显示什么，库里这条就该是什么 —— 名字或歌手不一致就地改。 */
    fixDbName(source, { id, hash }, mdTitle, artist);
    return { title: mdTitle, artist, id, hash, source, titleFromMpv: true, artistFromMpv: false };
  }

  /* 分支三：MPV 只有歌手 —— 歌手信 MPV，歌名按队列 ID 从曲库/官方更正。 */
  if (mdArtist) {
    /* 2026-12-06：酷狗官方/曲库里这条的名字也可能就是那串内部名
       （`2918406.china.female`）—— 落到歌名上照样是乱码。
       统一用 cleanMpvTitle 过滤：名字不可用就**只丢名字、ID 照收**，
       绝不因为名字脏就整条放弃、更不能转头去按歌名重解一个 ID
       （那会把《消愁》认成同名的《消愁 (Live)》）。 */
    const usable = (v) => mpvio.cleanMpvTitle(v);
    let title = '';
    let id = '';
    let hash = '';
    /* 4.0.37：只有歌手时，歌名只能从队列这一行/库里这条拿。若它们的歌手跟 MPV 报的
       不是同一个人，这条就不是本首（切歌瞬间队列还指着上一首）—— 名字宁缺不用，
       免得出现「歌手换了、歌名还是上一首」。 */
    const sameSinger = (v) => !!(str(v) && mdArtist && sameArtist(str(v), mdArtist));
    const known = getTrack(source, { id: qId, hash: qHash });
    const knownNameOk = !!(known && usable(known.title) && (!str(known.artist) || sameSinger(known.artist)));
    if (known && knownNameOk) {
      title = usable(known.title);
      id = str(known.id) || qId || qHash;
      hash = str(known.hash) || qHash;
    } else if (known) {
      id = str(known.id) || qId || qHash;
      hash = str(known.hash) || qHash;
    }
    if ((!title || !id) && (qId || qHash)) {
      const verified = await ensureTrack(cfg, {
        source, id: qId, hash: qHash, albumId: qAlbumId,
        title: qTitle, artist: mdArtist, timeoutMs: 3000,
      });
      if (verified) {
        if (!title && usable(verified.title) && (!str(verified.artist) || sameSinger(verified.artist))) title = usable(verified.title);
        id = str(verified.id) || id || qId || qHash;
        hash = str(verified.hash) || hash || qHash;
      }
    }
    /* 只有队列里连 ID 都没有时，才允许按歌名去反解一个（那次是真的没有别的办法）。 */
    if (!title && !id && !qId && !qHash && qTitle) {
      const got = identityFor(qTitle, mdArtist, source);
      const hit = got.known ? got.val : null;
      if (hit && usable(hit.title)) {
        title = usable(hit.title);
        id = str(hit.id) || str(hit.hash);
        hash = str(hit.hash);
      }
    }
    /* 2026-12-06：名字定了就把库改对 —— 这一支最容易留下脏名：
       MPV 只有歌手（标题被 cleanMpvTitle 挡成空），库里那条的名字如果也是内部名，
       以前就一直烂在库里，按名字永远搜不到它。 */
    if (title) fixDbName(source, { id: id || qId, hash: hash || qHash }, title, mdArtist);
    /* 名字确定不了就不填 —— 空着比挂上一首的名字好。 */
    return {
      title: title, artist: mdArtist,
      id: id || qId, hash: hash || qHash,
      source, titleFromMpv: false, artistFromMpv: true,
    };
  }
  /* 分支四：MPV 歌名/歌手全缺 —— 整条用队列；但酷狗队列可能只有 hash，
     0.2.47 起先按 hash 查本地/官方把 MixSongID 补回来，不能直接拿 hash 当歌曲 ID。 */
  let id = qId;
  let hash = qHash;
  const known = getTrack(source, { id: qId, hash: qHash });
  if (known) {
    id = str(known.id) || qId;
    hash = str(known.hash) || qHash;
  }
  const idIsHash = source === 'kugou' && /^[0-9A-F]{32}$/i.test(id);
  if ((!id || idIsHash) && (qId || qHash)) {
    const verified = await ensureTrack(cfg, {
      source, id: qId, hash: qHash, albumId: qAlbumId,
      title: qTitle, artist: qArtist, timeoutMs: 3000,
    });
    if (verified) {
      id = str(verified.id) || qId;
      hash = str(verified.hash) || qHash;
    }
  }
  /* 2026-12-06（用户口径）：标签全缺时整条都用队列的，库里这条就更该跟队列对齐。 */
  fixDbName(source, { id: id || qId || qHash, hash }, qTitle, qArtist);
  return {
    title: qTitle, artist: qArtist, id: id || qHash, hash, source,
    titleFromMpv: false, artistFromMpv: false,
  };
}

/* 「这首是从哪认出来的」—— 用户要能一眼看到识别来源，不能只写个播放器名字。
   via 是给人看的中文短句，detected 是给代码/日志看的标记。 */
const VIA = {
  mpv: 'MPV 命名管道（无窗口播放器自己报的）',
  'smtc:kugou': 'Windows 系统媒体会话（酷狗）',
  'smtc:qq': 'Windows 系统媒体会话（QQ 音乐）',
  'smtc:qishui': 'Windows 系统媒体会话（汽水音乐）',
  'cdp:netease': '网易云调试端口 CDP 9229',
};
const VIA_EN = {
  mpv: 'MPV named pipe (own player)',
  'smtc:kugou': 'Windows SMTC session (Kugou)',
  'smtc:qq': 'Windows SMTC session (QQ Music)',
  'smtc:qishui': 'Windows SMTC session (Qishui)',
  'cdp:netease': 'NetEase CDP port 9229',
};
const viaOf = (d) => VIA[d] || (d ? d : '还没认出来');

/* 酷狗那条状态读一次要起 PowerShell（约 0.8~1.2 秒），面板 3 秒刷一次 —— 缓存 5 秒，
   两边同屏时至少有一边能命中。 */
const KG_TTL = 5000;
let kgCache = { at: 0, data: null };
let kgInflight = null;

function kgRun(action, volume) {
  const script = join(PY_DIR, 'kugouctl.ps1');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action];
  if (action === 'volume') args.push('-Volume', String(Math.round(Number(volume) || 0)));
  return runProc('kugou.ctl', { args });
}

async function kgCall(action, volume) {
  const r = await kgRun(action, volume);
  const j = r && !r.spawnError && !r.timedOut ? parseLastJson(r.out) : null;
  if (!j) {
    return {
      ok: false,
      error: r && r.timedOut ? '酷狗控制超时' : '酷狗控制没给结果（PowerShell 起不来？）',
      script: 'py/kugouctl.ps1',
    };
  }
  return j;
}

export async function kugouState({ fresh = false } = {}) {
  if (!fresh && kgCache.data && Date.now() - kgCache.at < KG_TTL) return kgCache.data;
  if (kgInflight) return kgInflight;
  kgInflight = kgCall('state').then((d) => {
    kgCache = { at: Date.now(), data: d };
    return d;
  }).finally(() => { kgInflight = null; });
  return kgInflight;
}

async function ncm(args) {
  const script = join(PY_DIR, 'ncm.py');
  const r = await runProc('netease.ncm', { args: [script, ...args], cdpPort: 9229 });
  return r;
}

/** 统一成面板要的形状：谁在控、能不能拖、现在放到哪。 */
export async function ctlState(cfg, nowIn) {
  /* 4.0.30（用户口径）：状态栏两颗标签分工要还原 ——
     第一颗是播放器卡里选的那一档，第二颗是这首实际在放的音源。
     从榜单/搜索点来的歌会临时接管成别的 MPV 档，所以先把原档位记下来。 */
  const cfgMeta = playerMeta(cfg);
  const cfgNeeds = playerNeeds(cfg);
  const cfgBackend = cfgNeeds.id;
  const cfgSource = cfgNeeds.source;
  cfg = effectiveCfg(cfg);
  const needs = playerNeeds(cfg);
  const meta = playerMeta(cfg);
  const caps = playerCaps(cfg);
  const base = {
    ok: true,
    backend: needs.id,
    label: meta.label,
    labelEn: meta.labelEn,
    cfgBackend,
    cfgLabel: cfgMeta.label,
    cfgLabelEn: cfgMeta.labelEn,
    cfgSource,
    source: needs.source,
    kind: needs.backend,
    caps,
    playing: false,
    title: '', artist: '',
    trackId: '', trackHash: '', trackSource: '',
    /* #77：这一首是不是直接从本机文件放的（下载目录命中就让面板标「MPV · 本地」）。 */
    localFile: false,
    /* 0.2.71：QQ 专用 —— 歌名+歌手对不上时，歌单/流水靠 songmid 认歌（直链 22 小时就废）。 */
    trackSongmid: '', trackMediaMid: '',
    trackTitleFromMpv: false, trackArtistFromMpv: false,
    posSec: null, durSec: null,
    volume: null, muted: false,
    mode: 'off', queue: [], queueIndex: -1,
    detected: '',
    via: '',
    viaEn: '',
    error: '',
  };

  if (needs.backend === 'mpv') {
    const s = await mpvio.status();
    /* 0.2.54（用户口径）：MPV 没在跑时状态条也别空着 —— 显示盘上记着的音量，
       它就是要起的那个值；这样「设好就一直保持」在没放歌的时候也看得见。 */
    if (!s) {
      /* 3.0.20（用户口径）：MPV 没在跑也要把队列读出来 —— 队列本来就落盘在
         `data/mpv-list.json`，`queueSnapshot()` 在没有内存队列时就读盘，纯 fs，不 spawn。
         以前这里直接给 base 里的空队列，所以「切到 MPV 档、还没点歌」时列表永远是空的。 */
      const q0 = mpvio.queueSnapshot(-1);
      return {
        ...base,
        volume: mpvio.savedVolume(),
        queue: withCover(q0.queue, cfg),
        queueIndex: -1,
        detected: 'mpv',
        via: VIA.mpv,
        viaEn: VIA_EN.mpv,
        error: mpvio.mpvExists() ? 'MPV 没在跑' : '本机还没有 mpv',
      };
    }
    /* 0.2.46：MPV 网易云的 obj%2F 标题里没有 ID；先按 playlist filename 的 songId
       查本地/官方，回填当前行的标题和歌手，再走后面的身份核对。idle 时没有当前曲目，
       不拿旧队列去回填。 */
    const cur = s.idle
      ? mpvio.current(s.playlistPos)
      : ((await mpvio.ensureCurrentIdentity(cfg, 3000)) || mpvio.current(s.playlistPos));
    const q = mpvio.queueSnapshot(s.playlistPos);
    /* #77：当前这一条如果是本机文件（下载目录命中直接放的那首），面板上的音源标签
       要标成「MPV · 本地」，不能还写着这个档位对应的音源。 */
    const localNow = s.idle ? false : isLocalPath(str(cur && cur.url));
    const md = (s.metadata && typeof s.metadata === 'object') ? s.metadata : {};
    /* 0.2.29：MPV 的标签先定歌名/歌手。
       MPV 有歌名 → 标题绝对以 MPV 为准；有歌手 → 歌手也以 MPV 为准。
       队列/曲库/官方只补 ID 和缺的那一项，不能反盖 MPV 已经给出的字段。 */
    const ident = await mpvIdentity(md, cur, needs.source, cfg, s.duration);
    /* 2026-12-06（用户报障）：显示也吃「切换即回填」定下的正名 —— 同一首（id/hash 对得上）
       就用它，MPV 那份标签只在没有正名时兜底。 */
    /* 4.0.37（用户 2026-12-21）：回填定的「正名」按 id/hash 认歌 —— 切歌那一瞬
       id 还指着上一首，就会把上一首的名字贴到新曲上（歌名变了、歌手没变）。
       正名跟 MPV 这次报的歌名不是同一首就不采用，宁可这一拍还显示 MPV 的写法。 */
    const rfName = refillNameFor(ident.source, ident.id, ident.hash);
    const mpvTitleNow = mpvio.cleanMpvTitle(s.title) || mpvio.cleanMpvTitle(md.title);
    const rfSame = !!(rfName && rfName.title && (!mpvTitleNow || songLike(rfName.title, mpvTitleNow)));
    if (rfName && rfName.title && rfSame) {
      ident.title = rfName.title;
      ident.artist = rfName.artist || ident.artist;
      ident.titleFromMpv = false;
    }
    // 播放列表里当前这一行也按同一条身份结果显示；其它行没有 MPV 标签，保留队列原值。
    /* 4.0.37：歌名、歌手必须整对来自同一首歌。ident 与 MPV 报的不是同一首时，
       说明这一拍拿到的是旧曲身份，整对退回 MPV 那一对（MPV 给的 title/artist 是同一次标签）。 */
    let shownTitle = ident.title || mpvTitleNow || '';
    let shownArtist = ident.artist;
    if (ident.title && mpvTitleNow && !songLike(ident.title, mpvTitleNow)) {
      shownTitle = mpvTitleNow;
      shownArtist = str(md.artist) || '';
    }
    const queueNow = q.queue.map((it, i) => (
      i === q.index
        ? { ...it, title: shownTitle || it.title, artist: shownArtist || it.artist }
        : it
    ));
    return {
      ...base,
      ok: true,
      detected: 'mpv',
      via: VIA.mpv,
      viaEn: VIA_EN.mpv,
      playing: s.playing,
      title: shownTitle,
      artist: shownArtist,
      trackId: ident.id,
      trackHash: ident.hash,
      trackSource: ident.source,
      localFile: localNow,
      trackSongmid: str(cur && cur.songmid),
      trackMediaMid: str(cur && cur.mediaMid),
      trackTitleFromMpv: ident.titleFromMpv === true,
      trackArtistFromMpv: ident.artistFromMpv === true,
      posSec: caps.progress ? s.timePos : null,
      durSec: caps.progress ? s.duration : null,
      volume: Math.round(s.volume || 0),
      mode: s.mode || 'off',
      queue: withCover(queueNow, cfg),
      queueIndex: q.index,
    };
  }

  if (needs.source === 'kugou') {
    const k = await kugouState();
    const det = k && k.smtc ? 'smtc:kugou' : '';
    return {
      ...base,
      detected: det,
      via: viaOf(det),
      viaEn: det ? VIA_EN[det] : '',
      playing: Boolean(k && k.playing),
      title: str(k && k.title),
      artist: str(k && k.artist),
      posSec: k && Number(k.pos) >= 0 ? Number(k.pos) : null,
      durSec: k && Number(k.dur) > 0 ? Number(k.dur) : null,
      volume: k && Number(k.volume) >= 0 ? Number(k.volume) : null,
      muted: Boolean(k && k.muted),
      error: str(k && k.error),
    };
  }

  /* 0.2.79：QQ 音乐。状态读 SMTC（py/qqctl.ps1），控制走它自己的命令行。
     SMTC 在播放时给得出 pos/end（实测 60.1/269.7），暂停时保留最后一个位置。 */
  if (needs.id === 'qq-client') {
    const q = await qqState();
    const det = q && q.smtc ? 'smtc:qq' : '';
    return {
      ...base,
      detected: det,
      via: viaOf(det),
      viaEn: det ? VIA_EN[det] : '',
      playing: Boolean(q && q.playing),
      title: str(q && q.title),
      artist: str(q && q.artist),
      posSec: q && Number(q.pos) >= 0 ? Number(q.pos) : null,
      durSec: q && Number(q.dur) > 0 ? Number(q.dur) : null,
      volume: q && Number(q.volume) >= 0 ? Number(q.volume) : null,
      muted: Boolean(q && q.muted),
      error: str(q && q.error) || (q && q.running === false ? 'QQ 音乐没打开' : ''),
    };
  }

  // 网易云客户端：复用 now 那份（不重复起进程）
  /* 4.0.30：汽水客户端。状态走系统媒体会话（会话名「汽水音乐」），
     没这一步点歌后复核永远读不到「已经放上了」，会被判失败。 */
  if (needs.id === 'qishui-client') {
    const q = await qishuiState();
    const det = q && q.smtc ? 'smtc:qishui' : '';
    const qsTit = str(q && q.title);
    const qsArt = str(q && q.artist);
    /* 4.0.30：客户端只给歌名/歌手，此刻页的封面靠起播时记下的「歌名|歌手 → 图」找回。 */
    const qsCover = thumbUrl(cachedCover(qsTit, qsArt));
    return {
      ...base,
      detected: det,
      via: viaOf(det) || '汽水客户端',
      viaEn: det ? VIA_EN[det] : '',
      playing: Boolean(q && q.playing),
      title: qsTit,
      artist: qsArt,
      trackSource: 'qishui',
      cover: qsCover,
      coverLocal: qsCover ? (coverOnDisk({}, qsCover) || coverOnDisk({}, cachedCover(qsTit, qsArt))) : false,
      posSec: q && Number(q.pos) >= 0 ? Number(q.pos) : null,
      durSec: q && Number(q.dur) > 0 ? Number(q.dur) : null,
      volume: q && Number(q.volume) >= 0 ? Number(q.volume) : null,
      muted: Boolean(q && q.muted),
      error: str(q && q.error) || (q && q.running === false ? '汽水音乐没打开' : ''),
    };
  }

  const now = nowIn || {};
  return {
    ...base,
    detected: 'cdp:netease',
    via: VIA['cdp:netease'],
    viaEn: VIA_EN['cdp:netease'],
    playing: now.playing === true,
    title: str(now.title),
    artist: str(now.artist),
    volume: null,          // ncm.py status 里才有，等真有需要再读（面板先不显示具体值）
  };
}

/* 0.2.100（用户口径）：「现在到底是哪家在出声」这一段（原 ctlActual）已删。
   它每轮对酷狗、QQ 各起一次 PowerShell 查 SMTC（530 + 606ms 串行），只为控制条一行小字；
   此刻页现在只认当前后端，歌名兜底见 panel.js 的 nowSnapshot。 */

/* 4.0.40（用户口径）：读当前音量（0-100）。读不到给 null。
   只有「大一点 / 小一点」这种相对说法需要它 —— 没有基准就没法换算成绝对值。
   网易云客户端走 CDP 读界面，那里没有音量数值，所以固定给 null，交给 py/ncm.py 的 vol up/down。 */
async function curVolumeOf(needs) {
  try {
    if (needs.backend === 'mpv') {
      const s = await mpvio.status();
      if (s && Number.isFinite(Number(s.volume))) return Number(s.volume);
      const sv = Number(mpvio.savedVolume());
      return Number.isFinite(sv) ? sv : null;
    }
    if (needs.source === 'kugou') {
      const k = await kugouState();
      return k && Number.isFinite(Number(k.volume)) && Number(k.volume) >= 0 ? Number(k.volume) : null;
    }
    if (needs.id === 'qq-client') {
      const q = await qqState();
      return q && Number.isFinite(Number(q.volume)) && Number(q.volume) >= 0 ? Number(q.volume) : null;
    }
    if (needs.id === 'qishui-client') {
      const q = await qishuiState({ fresh: true });
      return q && Number.isFinite(Number(q.volume)) && Number(q.volume) >= 0 ? Number(q.volume) : null;
    }
  } catch { /* 读不到就当不知道，别把一条音量命令拖挂 */ }
  return null;
}

/** 动作分发。action: toggle/play/pause/next/prev/volume/mute/seek */export async function ctlDo(cfg, action, a = {}) {
  cfg = effectiveCfg(cfg);
  const needs = playerNeeds(cfg);
  const act = str(action).toLowerCase();

  /* 4.0.40（用户口径）：相对音量 —— 「声音大一点」没数字，先现读一次当前音量，
     再按 ±step 换成绝对值。读不到时：网易云客户端交给 ncm 的 vol up/down，其余直接说清做不到。 */
  if (act === 'volume' && a.volume == null && Number.isFinite(Number(a.step))) {
    const step = Number(a.step) || 10;
    const cur = await curVolumeOf(needs);
    if (Number.isFinite(cur)) {
      a = { ...a, volume: Math.max(0, Math.min(100, Math.round(cur + step))) };
    } else if (needs.backend === 'mpv' || needs.source === 'kugou' || needs.id === 'qq-client' || needs.id === 'qishui-client') {
      return { ok: false, error: '读不到当前音量，直接给个数（比如「音量 40」）' };
    }
    /* 剩下的就是网易云客户端：下面那块会走 ncm vol up/down */
  }

  if (needs.backend === 'mpv') {
    switch (act) {
      case 'toggle': return mpvio.toggle();
      case 'play': return mpvio.setPause(false);
      case 'pause': return mpvio.setPause(true);
      case 'next': return mpvio.next();
      case 'prev': return mpvio.prev();
      case 'volume': return mpvio.setVolume(a.volume);
      case 'seek': return mpvio.seekTo(a.sec);
      case 'mode': return mpvio.setMode(a.mode || a.value);
      case 'jump': return mpvio.jumpToIndex(a.index);
      case 'remove': return mpvio.removeAt(a.index);
      case 'stop': return mpvio.stop();
      default: return { ok: false, error: `MPV 不知道怎么执行「${act}」` };
    }
  }

  if (needs.source === 'kugou') {
    // 0.1.39（测试3）：队列里有下一首就优先放它；没有才走酷狗自己的「下一首」
    if (act === 'next') {
      const q = takeKugouQueue();
      if (q) {
        /* 0.1.40：队列里的歌也可能带着 AI 给的 alt（「浮游志」/「蜉蝣志」），
           按 name → alt 依次试，别因为错名把排队这首丢掉。 */
        const names = [q.name];
        for (const a of (q.alt || [])) {
          let cand = String(a || '').trim();
          if (cand && q.artist && cand.toLowerCase().endsWith(q.artist.toLowerCase())) {
            cand = cand.slice(0, cand.length - q.artist.length).trim();
          }
          if (cand && !names.includes(cand)) names.push(cand);
        }
        let r = null;
        for (const nm of names) {
          r = await playOnBackend(cfg, { ...q, name: nm }, q.by || 'user', 'kugou-client');
          if (r && r.ok) break;
        }
        kgCache = { at: 0, data: null };
        return { ok: !!r && r.ok === true, error: (r && r.ok) ? '' : String((r && (r.message || r.reason)) || '队列这首没放成'), title: (r && r.title) || '', message: (r && r.message) || '' };
      }
    }
    switch (act) {
      case 'toggle': case 'play': case 'pause': case 'next': case 'prev': case 'mute': {
        const r = await kgCall(act);
        kgCache = { at: 0, data: null };
        return r;
      }
      case 'volume': {
        const r = await kgCall('volume', a.volume);
        kgCache = { at: 0, data: null };
        return r;
      }
      default: return { ok: false, error: `酷狗客户端不知道怎么执行「${act}」` };
    }
  }

  /* 4.0.30：汽水客户端 —— 没有命令行，但 SMTC 支持暂停/继续、上下一首、拖进度；
     音量/静音走按进程混音器。实测全部可用，且不会拉起新实例（不触发它的「异常诊断」）。 */
  if (needs.id === 'qishui-client') {
    switch (act) {
      case 'toggle': {
        const st = await qishuiState({ fresh: true });
        return qishuiControl(st && st.playing ? 'pause' : 'play');
      }
      case 'play': case 'pause': case 'next': case 'prev': case 'mute': {
        return qishuiControl(act);
      }
      case 'seek': return qishuiControl('seek', { sec: a.sec });
      case 'volume': return qishuiControl('volume', { volume: a.volume });
      default: return { ok: false, error: `汽水客户端不知道怎么执行「${act}」` };
    }
  }

  /* 0.2.79：QQ 音乐 —— 全走它自己的命令行（实测不抢焦点、约 0.9 秒一条）。
     toggle 由 qqControl 里先读一次播放状态再决定发 play 还是 pause。 */
  if (needs.id === 'qq-client') {
    switch (act) {
      case 'toggle': case 'play': case 'pause': case 'next': case 'prev': {
        const r = await qqControl(cfg, act);
        return { ok: r.ok === true, action: r.action || act, ms: r.ms, error: r.error || '' };
      }
      case 'seek': {
        const r = await qqSeek(cfg, a.sec);
        return { ok: r.ok === true, ms: r.ms, error: r.error || '' };
      }
      case 'volume': {
        const r = await qqVolume(cfg, a.volume);
        return { ok: r.ok === true, volume: r.volume, error: r.error || '' };
      }
      case 'mute': {
        const r = await qqMute(cfg);
        return { ok: r.ok === true, muted: r.muted, error: r.error || '' };
      }
      default: return { ok: false, error: `QQ 音乐不知道怎么执行「${act}」` };
    }
  }

  // 网易云客户端
  const cmdMap = { toggle: 'toggle', play: 'play', pause: 'pause', next: 'next', prev: 'prev' };
  if (cmdMap[act]) {
    const r = await ncm([cmdMap[act]]);
    const j = parseLastJson(r.out);
    return j || { ok: Boolean(r && r.code === 0), error: r && r.timedOut ? '读客户端超时' : '' };
  }
  if (act === 'volume') {
    /* 4.0.40：相对音量（大一点/小一点）走客户端自己的步进，不用先知道数值。 */
    if (a.volume == null && Number.isFinite(Number(a.step))) {
      const r = await ncm(['vol', Number(a.step) > 0 ? 'up' : 'down']);
      const j = parseLastJson(r.out);
      return j || { ok: Boolean(r && r.code === 0), error: r && r.timedOut ? '读客户端超时' : '' };
    }
    const r = await ncm(['vol', String(Math.round(Number(a.volume) || 0))]);
    const j = parseLastJson(r.out);
    return j || { ok: Boolean(r && r.code === 0), error: r && r.timedOut ? '读客户端超时' : '' };
  }
  return { ok: false, error: `网易云客户端不知道怎么执行「${act}」` };
}

/** 面板那句「这首是谁在控」的文案（调试/自检用，前端用 ctlState 里的 label）。 */
/** 4.0.13：播放器「开播」事件（目前只有 MPV 后端有真事件）。采样器睡着时靠它叫醒。 */
export function onPlayEvent(cb) {
  try { return mpvio.onWake(cb); } catch { return () => {}; }
}

/** 4.0.13：把 MPV 事件长连接挂上（没挂的话只能等一分钟兜底）。 */
export function ensurePlayEvents() {
  try { return mpvio.ensureEvents(); } catch { return false; }
}

/* ---------------------------------------------------------------------------
   2026-12-06（用户口径）：「歌曲直接有 MPV 的命令判断有没有切换和播放；
   收到切换命令以后，不看来源，直接执行回填和查询动作。」

   以前回填是「读播放条」时顺带做的（3 秒轮询，只有面板被看着才发生），
   而且事后核对那条链还按 origin 分（只有 origin==='db' 才去核对）。
   现在改成 **MPV 的 start-file 事件驱动**：谁点的都算 —— 用户点的、AI 点的、
   接力递的、队列自动续的，一律在同一时刻做同一件事：
     1. 拿当前项的 ID/hash 查曲库（有就本地回填）；
     2. 库里没有 → 去对应平台官方查，查到写回曲库并带上 ID；
     3. 歌名/歌手跟正名不一致 → fixDbName 就地改（次数不动）。
   一次切换只做一次（同一首 8 秒内的重复事件直接丢掉）。
   --------------------------------------------------------------------------- */
let refillLastAt = 0;
let refillLastKey = '';
let refillKeyAt = 0;
let refillBusy = false;
/* 最近一次「切换即回填」定下来的正名 —— 面板显示直接用它，MPV 标签只当兜底。
   为什么要有这一份：MPV 的 metadata 是资源文件自带的，名字不可信（用户报的《晴天》），
   而回填那一刻我们已经知道正名了，没必要让显示再去猜一遍。 */
let refillName = null;
const REFILL_NAME_TTL = 30 * 60 * 1000;
const qAlbumIdOf = (cur) => str(cur && cur.albumId);

/** 取「最近一次回填定下的正名」，只在同一首（id 或 hash 对得上）时给。 */
export function refillNameFor(source, id, hash) {
  if (!refillName) return null;
  if (Date.now() - refillName.at > REFILL_NAME_TTL) return null;
  const s = str(source);
  if (s && refillName.source && s !== refillName.source) return null;
  const i = str(id);
  const h = str(hash).toUpperCase();
  const sameId = i && refillName.id && i === refillName.id;
  const sameHash = h && refillName.hash && h === refillName.hash;
  if (!sameId && !sameHash) return null;
  return refillName;
}

export async function refillCurrent(cfg, meta = {}) {
  const now = Date.now();
  if (refillBusy) return null;
  if (now - refillLastAt < 800) return null;   // 连切几首时只认最新那次，别排队
  refillLastAt = now;
  refillBusy = true;
  try {
    const s = await mpvio.status();
    if (!s) return null;
    const md = (s.metadata && typeof s.metadata === 'object') ? s.metadata : {};
    const cur = (await mpvio.ensureCurrentIdentity(cfg, 3000)) || mpvio.current(s.playlistPos);
    if (!cur) return null;
    const src = str(cur.source) || str(meta.source) || playerNeeds(cfg || {}).source;
    const key = [src, str(cur.id), str(cur.hash).toUpperCase(), str(cur.title), md.title].join('|');
    if (key === refillLastKey && now - refillKeyAt < 8000) return null;
    refillLastKey = key;
    refillKeyAt = now;
    /* 这一步里已经包含：本地查库 → 官方查 → 写回 ID/名字/歌手（fixDbName / ensureTrack）。 */
    const ident = await mpvIdentity(md, cur, src, cfg, s.duration);
    /* 2026-12-06（用户报障）：「放《晴天》显示的不是晴天，歌手还是周杰伦」——
       歌名不能由 MPV 的标签说了算（酷狗资源库那次给的就是一串能过过滤器的怪名字）。
       触发这一刻就把**权威名**定下来：本地曲库 → 官方，谁给得出来用谁；
       拿到之后既写回曲库（fixDbName），也留一份给面板显示用（refillName）。
       本机查库是纯内存/纯文件，官方一次网络，实测都在毫秒~几百毫秒。 */
    let authTitle = '';
    let authArtist = '';
    let nameFrom = '';
    /* 4.0.37：查回来的「权威名」必须跟 MPV 这次报的歌名是同一首才收 ——
       id/hash 在切歌那一瞬可能还指着上一首，直接采用就会把上一首的名字贴到新曲上
       （用户 2026-12-21 说的「有时动了歌名歌手没变」就是这一条）。 */
    const refTitleNow = mpvio.cleanMpvTitle(md && md.title) || str(ident.title);
    if (ident.id || ident.hash) {
      const rec = getTrack(ident.source, { id: ident.id, hash: ident.hash });
      const okName = (v) => mpvio.cleanMpvTitle(v);
      const nameOk = (v) => { const t = okName(v); return !!t && (!refTitleNow || songLike(t, refTitleNow)); };
      if (rec && nameOk(rec.title)) { authTitle = okName(rec.title); authArtist = str(rec.artist); nameFrom = 'db'; }
      if (!authTitle) {
        try {
          const v = await ensureTrack(cfg, {
            source: ident.source, id: ident.id, hash: ident.hash, albumId: qAlbumIdOf(cur),
            title: str(cur.title) || str(ident.title), artist: str(cur.artist) || str(ident.artist), timeoutMs: 3000,
          });
          if (v && nameOk(v.title)) {
            authTitle = okName(v.title);
            authArtist = str(v.artist) || authArtist;
            nameFrom = 'official';
          }
        } catch { /* 查不到就沿用 mpvIdentity 的结论 */ }
      }
    }
    if (authTitle) {
      ident.title = authTitle;
      ident.artist = authArtist || ident.artist;
      ident.titleFromMpv = false;
      fixDbName(ident.source, { id: ident.id, hash: ident.hash }, authTitle, authArtist || ident.artist);
    }
    refillName = {
      at: Date.now(), source: ident.source, id: str(ident.id), hash: str(ident.hash).toUpperCase(),
      title: str(ident.title), artist: str(ident.artist), via: nameFrom || 'mpv',
    };
    event('play.refill', {
      source: ident.source, id: str(ident.id), hash: str(ident.hash),
      title: str(ident.title), artist: str(ident.artist),
      fromMpv: ident.titleFromMpv === true, nameFrom: refillName.via,
      by: str(meta.why) || 'mpv-switch',
    });
    return ident;
  } catch (e) {
    event('play.refill', { ok: false, error: String((e && e.message) || e).slice(0, 160) });
    return null;
  } finally {
    refillBusy = false;
  }
}

/** 2026-12-06（用户口径）：订阅 MPV「切歌」事件 → 不看来源直接回填。返回取消函数。 */
export function onTrackSwitch(cfg) {
  try {
    return mpvio.onSwitch((info) => { void refillCurrent(cfg, { why: 'mpv-switch', entry: info && info.entry }); });
  } catch { return () => {}; }
}

export function ctlLabel(cfg) {
  const m = playerMeta(cfg);
  return { id: m.id, label: m.label, labelEn: m.labelEn, source: m.source, backend: m.backend };
}

/* ---------------------------------------------------------------------------
   4.0.0（用户口径 2026-12-05）：「歌曲播放之后要补查一次；如果放的不对，就重新核对
   一次歌名 —— 这是防止数据库的污染。」

   跟 0.2.33 的 mpvIdentity 分工不同：那条是**读播放条**时核对（3 秒一跳、被动）；
   这里补的是**点歌那一刻**没人管的那一段 ——
     · finish() 里 recordPick 是按「请求的那条」写的账本，实际放出来的是不是同一首、
       歌名对不对，只有放起来之后才知道；
     · direct 之后更是如此：页面点歌只认 ID，ID 万一指错，账本和曲库就跟着错。

   核对口径（2026-12-06 更新，旧标准已删除）：
     先用 ID/hash/songmid 查曲库，没有才查官方（ensureTrack，查到写回曲库）；
     再对歌手、按时长（按秒取整，±1 秒）、最后回判歌名 ——
     歌名对不上但歌手、时长都对 → 只写 verify.name-diff 日志，**不改曲库、不改账本**
     （曲库的名字第一次入库就定稿）；
     歌手或时长也对不上 → 保留当前标题，只写 identity-errors，一律不动曲库。
   ID 都对不上（放出来的是另一条）→ 只记现场，曲库和账本都不碰。
   --------------------------------------------------------------------------- */

/* 4.0.0（2026-12-05 检查后修）：原来只等 1.8 秒看一次就下结论，实测会误报 ——
   点歌返 ok 只代表命令被收下，那时 MPV 往往还在放上一首（预加载/排队/被接力顶掉），
   1.8 秒看到的还是旧歌，于是「点《巷口》→ 看到《珊瑚海》」被记成 id-mismatch，
   防污染的功能自己往 identity-errors 里写了 4 条假记录。现在改成轮询：
   先等 1.5 秒，再每 0.6 秒看一次，最多等到 9 秒；
   · 看到目标 ID（后端没有 ID 时按歌名）→ 那一刻才做核对；
   · 一直没看到 → 只写一条 play.verify（not-reached），**不记 identity-errors、不动曲库账本**。 */
const VERIFY_DELAY_MS = 1500;
const VERIFY_POLL_MS = 600;
const VERIFY_MAX_MS = 9000;
/* 只核对「最后一次点歌」：连点两首时，前一次的核对直接作废，免得把后点的那首记成放错了。 */
let verifyToken = 0;

/** 点歌成功后挂一次延迟核对（不 await、不阻塞播放；定时器 unref，不拖住进程退出）。 */
export function schedulePlayVerify(cfg, backendId, want = {}, delayMs = VERIFY_DELAY_MS) {
  const w = {
    title: str(want && want.title),
    artist: str(want && want.artist),
    id: str(want && want.id),
    hash: str(want && want.hash).toUpperCase(),
    songmid: str(want && want.songmid),
    mixSongId: str(want && want.mixSongId),
    source: str(want && want.source),
    client: str(want && want.client) || str(backendId),
    preview: !!(want && want.preview),
    /* 4.0.4（用户口径）：这条记录**自己声明的**时长与歌手，才是核对时的期望值 ——
       不能拿「按 ID 查回来的官方信息」当期望（那等于拿错 ID 查到的那首歌自证清白）。 */
    wantSec: Number(want && want.wantSec) || 0,
  };
  if (!w.title) return;
  const my = (verifyToken += 1);
  const t = setTimeout(() => { verifyAfterPlay(cfg, w, my).catch(() => { /* 核对失败不影响播放 */ }); },
    Math.max(400, Number(delayMs) || VERIFY_DELAY_MS));
  if (t && typeof t.unref === 'function') t.unref();
}

const idEq = (a, b) => {
  const A = str(a).toUpperCase();
  const B = str(b).toUpperCase();
  return !!A && !!B && A === B;
};
/** 歌名松比对：去大小写/空白/分隔符后相等或互相包含（「蜉蝣志」vs「蜉蝣志 (Live)」算同一首）。 */
function titleHit(a, b) {
  const A = looseName(a);
  const B = looseName(b);
  if (!A || !B) return false;
  return A === B || A.includes(B) || B.includes(A);
}

/** 取「现在真正在放什么」——MPV 走原始标签（不能用 ctlState：那条标题会被曲库错名反盖，
   一盖就看不出库错了）；其它后端走 ctlState（SMTC 给的就是标签原文）。 */
async function currentRaw(cfg) {
  const needs = playerNeeds(cfg);
  if (needs.backend === 'mpv') {
    const s = await mpvio.status();
    if (!s || !s.playing) return null;
    const cur = mpvio.current(s.playlistPos) || {};
    const md = (s.metadata && typeof s.metadata === 'object') ? s.metadata : {};
    return {
      title: mpvio.cleanMpvTitle(md.title) || mpvio.cleanMpvTitle(s.title),
      artist: str(md.artist),
      durSec: Number(s.duration) || 0,
      id: str(cur.id), hash: str(cur.hash), songmid: str(cur.songmid),
      mediaMid: str(cur.mediaMid), source: str(cur.source),
    };
  }
  const st = await ctlState(cfg);
  if (!st || st.ok === false || !st.playing) return null;
  return {
    title: str(st.title), artist: str(st.artist),
    durSec: Number(st.durSec) || 0,
    id: str(st.trackId), hash: str(st.trackHash), songmid: str(st.trackSongmid),
    mediaMid: str(st.trackMediaMid), source: str(st.trackSource) || str(st.source),
  };
}

/** 现在放的这条是不是这次点的那首（有 ID 就比 ID；都拿不到 ID 才按歌名认）。 */
function reachedTarget(now, w) {
  const actualIds = [now.id, now.hash, now.songmid].filter(Boolean);
  const wantIds = [w.id, w.hash, w.mixSongId, w.songmid].filter(Boolean);
  if (actualIds.length && wantIds.length) return actualIds.some((a) => wantIds.some((b) => idEq(a, b)));
  return titleHit(now.title, w.title);
}

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

/** 轮询到目标真起来为止，再核对。到不了就只记一条日志，绝不写 identity-errors。 */
async function verifyAfterPlay(cfg, w, token) {
  const t0 = Date.now();
  await sleep(Math.max(400, VERIFY_DELAY_MS));
  let last = null;
  for (;;) {
    if (token != null && token !== verifyToken) return { ok: false, why: 'superseded' };
    try { last = await currentRaw(cfg); } catch { last = null; }
    if (last && str(last.title) && reachedTarget(last, w)) {
      return verifyPlayed(cfg, w, token);
    }
    if (Date.now() - t0 >= VERIFY_MAX_MS) {
      event('play.verify', {
        ok: false, reason: 'not-reached', client: w.client, source: w.source,
        want: w.title, wantId: w.id || w.mixSongId || w.songmid,
        saw: last ? str(last.title) : '', sawId: last ? (last.id || last.songmid || last.hash) : '',
        waitedMs: Date.now() - t0,
      });
      return { ok: false, why: 'not-reached', saw: last ? str(last.title) : '' };
    }
    await sleep(VERIFY_POLL_MS);
  }
}

/**
 * 4.0.4（用户口径 2026-12-06）：串号自修复。
 *
 * 触发场景：库里有这条记录（有 ID、有时长、有时间格子），点它播放，放出来的却是另一首歌。
 * 用户定的四步，顺序不能变：
 *   ① 立即停 —— 不能让错的歌继续放；
 *   ② 同源按「记录里的歌名 + 歌手」硬准入找回（底名一致 + 歌手对得上才算）；
 *   ③ 播起来 —— 先让他听到对的那首；
 *   ④ 改库 —— 旧 ID 抹掉、新 ID 写回**同一条**记录、时长换成新版本的（retargetTrack），
 *      时间格子按新 ID + 新时长覆盖写一格。
 * 找不到正确版本：停在原地，只记一条现场，不放任何别的版本顶替。
 */
async function healIdMismatch(cfg, w, now, src) {
  const backendId = str(w.client) || '';
  const wantTitle = str(w.title);
  const wantArtist = str(w.artist);
  const wrong = {
    id: str(w.id), hash: str(w.hash), mixSongId: str(w.mixSongId), songmid: str(w.songmid),
    sawTitle: str(now && now.title), sawArtist: str(now && now.artist),
    sawId: str(now && (now.id || now.songmid || now.hash)),
    sawSec: Number(now && now.durSec) || 0,
    wantSec: Number(w.wantSec) || 0,
  };

  /* ① 立即停 */
  try { await ctlDo(cfg, 'stop'); } catch { try { await mpvio.stop(); } catch { /* 停不了也往下走 */ } }

  /* ② 同源按名字找正确版本（硬准入：底名一致 + 歌手对得上） */
  let found = null;
  try {
    if (src === 'netease') {
      const r = await neteaseResolve({ name: wantTitle, artist: wantArtist });
      if (r && r.ok && /^\d{4,}$/.test(str(r.id))) {
        found = {
          source: 'netease', id: str(r.id), title: str(r.name) || wantTitle, artist: str(r.artist) || wantArtist,
          durationSec: Number(r.duration) || 0,
        };
      }
    } else if (src === 'kugou') {
      const r = await kugouResolve(wantTitle, wantArtist);
      if (r && r.ok && (str(r.mixSongId) || str(r.hash))) {
        found = {
          source: 'kugou', id: str(r.mixSongId), hash: str(r.hash),
          title: str(r.name) || wantTitle, artist: str(r.artist) || wantArtist,
          durationSec: Number(r.duration) || 0,
        };
      }
    } else if (src === 'qq') {
      const { qqSearch } = await import('./qqpanel.js');
      const r = await qqSearch(`${wantTitle} ${wantArtist}`.trim(), { pagesize: 20 });
      const hit = ((r && r.list) || []).find((x) => titleHit(str(x.name), wantTitle)
        && sameArtist(str(x.singer || x.artist), wantArtist));
      if (hit && str(hit.songmid)) {
        found = {
          source: 'qq', songmid: str(hit.songmid), id: str(hit.songid || ''),
          title: str(hit.name) || wantTitle, artist: str(hit.singer || hit.artist) || wantArtist,
          durationSec: Number(hit.duration) || 0,
        };
      }
    }
  } catch (e) {
    return { ok: false, why: 'search-error', error: String((e && e.message) || e), wrong };
  }
  if (!found) {
    event('heal.id-mismatch', { ok: false, reason: 'not-found', source: src, backend: backendId, ...wrong });
    return { ok: false, why: 'not-found', wrong };
  }

  /* ③ 播起来（先让用户听上，库的事放后面） */
  let out = null;
  try {
    out = await playOnBackend(cfg, {
      ...found,
      title: found.title,
      artist: found.artist,
      source: found.source,
      id: str(found.id),
      hash: str(found.hash),
      songmid: str(found.songmid),
      mixSongId: found.source === 'kugou' ? str(found.id) : '',
      direct: true,
    }, 'heal', backendId, {});
  } catch (e) {
    out = { ok: false, error: String((e && e.message) || e) };
  }

  /* ④ 改库：旧 ID 抹掉、新 ID 写回同一条、时长换成新版本的；时间格子按新 ID 覆盖写一格。 */
  let fixed = null;
  try {
    const sec = Number(found.durationSec) > 0
      ? Number(found.durationSec)
      : (Number(now && now.durSec) > 0 ? Number(now.durSec) : 0);
    fixed = retargetTrack(src, {
      id: wrong.id, hash: wrong.hash, songmid: wrong.songmid, mixSongId: wrong.mixSongId,
    }, {
      id: str(found.id), hash: str(found.hash), songmid: str(found.songmid),
      title: found.title, artist: found.artist,
      durationMs: sec > 0 ? Math.round(sec * 1000) : 0,
    });
    if (sec > 0) {
      rememberTrackDur(src, wantTitle, wantArtist, sec, { id: str(found.id || found.songmid) });
    }
  } catch { /* 改库/改格子失败不影响已经播起来的正确版本 */ }

  event('heal.id-mismatch', {
    ok: !!(out && out.ok), source: src, backend: backendId,
    ...wrong, newId: str(found.id || found.songmid || found.hash), newTitle: found.title,
    newSec: Number(found.durationSec) || 0,
    oldKey: fixed && fixed.oldKey, newKey: fixed && fixed.newKey,
  });
  return { ok: !!(out && out.ok), why: (out && out.ok) ? 'healed' : 'play-failed', found, wrong, fixed };
}

export async function verifyPlayed(cfg, w, token = null) {
  if (token != null && token !== verifyToken) return { ok: false, why: 'superseded' };
  const now = await currentRaw(cfg);
  if (!now) return { ok: false, why: 'not-playing' };
  const aTitle = str(now.title);
  const aArtist = str(now.artist);
  if (!aTitle) return { ok: false, why: 'no-title' };

  const src = str(now.source) || w.source;
  const actualIds = [now.id, now.hash, now.songmid].filter(Boolean);
  const wantIds = [w.id, w.hash, w.mixSongId, w.songmid].filter(Boolean);
  const idKnown = actualIds.length > 0 && wantIds.length > 0;
  const idHit = idKnown && actualIds.some((a) => wantIds.some((b) => idEq(a, b)));
  const sameSongName = titleHit(aTitle, w.title);

  /* ① 放出来的是另一条 ID：点了 A 放成 B，同样是 ID 指错 → 走同一条修复。
     （连点两首的误报已由 verifyToken 挡掉，这里看到的一定是最后那次点歌的结果。） */
  if (idKnown && !idHit) {
    logIdentityError({
      phase: 'verify', source: src,
      id: now.id, hash: now.hash, songmid: now.songmid,
      wantId: w.id, wantHash: w.hash, wantMixSongId: w.mixSongId,
      mpvTitle: aTitle, mpvArtist: aArtist,
      queueTitle: w.title, queueArtist: w.artist,
      officialTitle: '', officialArtist: '',
      mpvDurationSec: now.durSec, officialDurationSec: 0,
      mismatch: ['id'],
    });
    return healIdMismatch(cfg, w, now, src);
  }
  /* 拿不到 ID 的后端只能按歌名认；不是同一首就不归这次核对管。 */
  if (!idKnown && !sameSongName) return { ok: false, why: 'other-track' };

  /* ② 期望值只用「这条记录自己声明的」：歌名 w.title、歌手 w.artist、时长 w.wantSec。
     4.0.4 改这一点：以前拿「按 ID 查回来的官方」当期望 —— ID 一旦指错，
     官方就是错的那首歌，两边一比对反而判成完全正确（实测放《平凡之路》被判 match）。 */
  const nowSec = Number(now.durSec) > 0 ? Math.round(Number(now.durSec)) : 0;
  const wantSec = Number(w.wantSec) || 0;
  /* MPV 读出来的 ID3 歌手可能是乱码（实测 `ზულ÷`），那不是判据，只当「读不到歌手」。 */
  const artistReadable = (v) => /[\u4e00-\u9fa5A-Za-z]/.test(str(v));
  const titleBadQ = !!(aTitle && !titleHit(aTitle, w.title));
  const artistBadQ = !!(w.artist && artistReadable(aArtist) && !sameArtist(w.artist, aArtist));
  const durBadQ = !!(wantSec > 0 && nowSec > 0 && !w.preview && Math.abs(wantSec - nowSec) > 1);

  if (!titleBadQ && !artistBadQ && !durBadQ) {
    /* 核过 → 记时间，一周内不再核（用户口径）。 */
    try { markVerifyOk(src, { id: now.id || w.id, hash: now.hash || w.hash, songmid: now.songmid || w.songmid }); } catch { /* 记不上不影响播放 */ }
    /* 一项都判不了（没时长、ID3 也读不到）就不算核过，下次播放再试 —— 不写标记。 */
    if (!wantSec) return { ok: false, why: 'no-baseline' };
    return { ok: true, why: 'match' };
  }

  /* ③ 对不上 = 这条记录指的 ID 不是这首歌：立即停、同源找回、播对、改库。 */
  logIdentityError({
    phase: 'verify', source: src,
    id: now.id, hash: now.hash, songmid: now.songmid,
    wantId: w.id, wantHash: w.hash, wantMixSongId: w.mixSongId,
    mpvTitle: aTitle, mpvArtist: aArtist,
    queueTitle: w.title, queueArtist: w.artist,
    officialTitle: '', officialArtist: '',
    mpvDurationSec: nowSec, officialDurationSec: wantSec,
    mismatch: [titleBadQ ? 'title' : '', artistBadQ ? 'artist' : '', durBadQ ? 'duration' : ''].filter(Boolean),
  });
  return healIdMismatch(cfg, w, now, src);
}
