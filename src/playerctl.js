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
import { runProc, parseLastJson, PY_DIR } from './proc.js';
import { playerNeeds, playerMeta, playerCaps } from './playerpanel.js';
import { qishuiState, qishuiControl } from './qishui.js';
import * as mpvio from './mpvio.js';
// 0.1.39（测试3）：酷狗「下一首」先消耗插件小队列，队列空了才交给酷狗自己
import { playOnBackend } from './playerplay.js';
import { takeKugouQueue } from './kgqueue.js';
import { qqState, qqControl, qqSeek, qqVolume, qqMute } from './qqclient.js';
import { neteaseResolve, kugouResolve } from './playlink.js';
import { getTrack, ensureTrack, retargetTrack } from './trackdb.js';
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

/* 0.2.33：官方和本地曲库对不上时记一条核对流水 —— 绝不污染主曲库。
   4.0.40：改为进统一日志 `data/log/app.log`（scope=play，type=play.identity）。 */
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
    event('play.identity', { ...obj });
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

/**
 * 4.0.41（用户口径 2026-12-25）：歌名/歌手只认「本机搜索与实际取回来的那一份」。
 * 四个源走同一套：判源（source 在起播时已由闸1 定好）→ 本地曲库 → 库里没有的新歌，
 * 按 ID 找一次官方（只有网易云/酷狗有这种查法）→ 查到就回填进库。MPV 自己报的标签
 * （文件内嵌的 ID3）一律不可信，只在完全拿不到名字时才兜底。
 * 命中返回 { title, artist, id, hash }；没命中返回 null，交给下面老的分支兜底。
 */
async function canonicalFor(cfg, source, cur, hint = {}) {
  const src = str(source);
  const qId = str(cur && cur.id);
  const qHash = str(cur && cur.hash);
  const qTitle = str(cur && cur.title);
  const qArtist = str(cur && cur.artist);
  const usable = (v) => mpvio.cleanMpvTitle(v);
  if (!src || (!qId && !qHash)) return null;

  let rec = getTrack(src, { id: qId, hash: qHash });
  if ((!rec || !usable(rec.title)) && (src === 'netease' || src === 'kugou')) {
    /* 库里没有（新歌）→ 按 ID 查一次官方，查到就落库。
       ensureTrack 内部有 30 秒负缓存，ctlState 3 秒刷一次不会把网打穿。 */
    rec = await ensureTrack(cfg, {
      source: src, id: qId, hash: qHash, albumId: str(cur && cur.albumId),
      title: qTitle || str(hint.title), artist: qArtist || str(hint.artist), timeoutMs: 3000,
    });
  }
  if (!rec) return null;
  const title = usable(rec.title);
  if (!title) return null;
  return {
    title,
    artist: str(rec.artist) || qArtist || '',
    id: str(rec.id) || qId || qHash,
    hash: str(rec.hash) || qHash,
  };
}

/** 0.2.29：MPV metadata 先定「歌名/歌手」，ID 只做账本和补齐，不能反盖 MPV 的标题。
 *  - 标签同时有歌名+歌手：两样都绝对信 MPV；ID 用队列/曲库/反查核对，但不改标题和歌手。
 *  - 只有歌名：先按 MPV 歌名显示；用队列 hash/ID 查曲库（没有才查官方）补歌手；
 *    再核歌手、时长（按秒取整，允许 ±1 秒），最后回判歌名 —— 三项都对才用官方歌名反盖，
 *    有任何一项不对就保留 MPV 当前歌名，并单独记一条 play.identity。
 *  - 只有歌手：不信 MPV（4.0.44 用户口径 2026-12-28「用 ID 去核查具体的歌名歌手，不要相信 MPV」）：
 *    按队列 ID 查曲库/官方核对，库那条歌手跟 MPV 对得上才用它整对显示；对不上（切歌瞬间
 *    队列还是上一首）歌名留空，绝不把上一首的歌名挂过来。歌手沿用 MPV 报的那位。
 *  - 标签全缺：整条用队列，ID 也来自同一条。
 *  - 返回 titleFromMpv / artistFromMpv，采集器据此决定哪些字段能落库、哪些不能反盖。
 */
export async function mpvIdentity(md, cur, fallbackSource, cfg, mpvDurSec = 0, mpvHint = {}) {
  const mdTitle = mpvio.cleanMpvTitle(md && md.title);
  const mdArtist = str(md && md.artist);
  const qTitle = str(cur && cur.title);
  const qArtist = str(cur && cur.artist);
  const qId = str(cur && cur.id);
  const qHash = str(cur && cur.hash);
  const qAlbumId = str(cur && cur.albumId);
  const source = str(cur && cur.source) || str(fallbackSource);
  const sameTitle = (a, b) => !!a && !!b && looseName(a) === looseName(b);
  /* MPV 播放器标题也算它自己报的名字（ctlState 会把它一起传进来）。 */
  const shownMpvTitle = mdTitle || mpvio.cleanMpvTitle(str(mpvHint.title));
  /* 队列这一行是不是当前这首 —— 切歌那一瞬队列还指着上一首时，它的名字、ID、库记录
     一个都不能用（4.0.37 用户报过「歌名换了歌手没换」就是这里漏的）。 */
  /* 4.0.44（用户口径 2026-12-28）：MPV 只报了歌手、没报歌名时，不许走下面「库里的正名优先」
     这条捷径 —— 那等于拿队列那一行（切歌瞬间还是上一首）的 ID 查库、把上一首的歌名歌手
     整对端出来（`偏好/张芸京`），正是用户说的「歌名还挂上一首」。这种情形必须落到分支三：
     按队列 ID 查库/官方核对，库那条的歌手跟 MPV 报的歌手对不上就不填歌名。 */
  const mpvArtistOnly = !!mdArtist && !mdTitle;
  const queueSameAll = !mpvArtistOnly && (!qTitle || !shownMpvTitle || songLike(shownMpvTitle, qTitle));

  /* 4.0.41（本轮统一点）：库里的正名优先 —— 它就是上次「判源 → 查库 → 没有就上网取」
     拿回来的结果。命中就直接用它显示，MPV 那份标签不参与。 */
  if (queueSameAll) {
    const canon = await canonicalFor(cfg, source, cur, { title: qTitle || shownMpvTitle, artist: qArtist || mdArtist });
    if (canon) {
      return {
        title: canon.title,
        artist: canon.artist || qArtist || mdArtist,
        id: canon.id, hash: canon.hash, source,
        titleFromMpv: false, artistFromMpv: false, fromDb: true,
      };
    }
  }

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
    return {
      title: shownTitle, artist: mdArtist, id, hash, source,
      titleFromMpv, artistFromMpv: true,
      /* 4.0.41：title 仍是 MPV 报的那串（库里/官方都拿不到名字）→ 只许显示、不许落库。 */
      mpvOnly: titleFromMpv,
    };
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
    /* 4.0.41（用户口径）：MPV 名不再可信 —— 不再拿它去改曲库名，库里那条保持原样。
       （旧注释：2026-12-06 是「MPV 显示什么库里就该是什么」，已被本轮口径推翻。） */
    return {
      title: mdTitle, artist, id, hash, source,
      titleFromMpv: true, artistFromMpv: false,
      mpvOnly: true,
    };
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
    trackTitleFromMpv: false, trackArtistFromMpv: false, trackMpvOnly: false,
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
    /* 4.0.41（用户口径）：MPV 报的标签不再可信 —— 名字只认库里的正名（上次搜索/取回的结果）。
       mpvIdentity 内部已经做了「判源 → 库 → 库里没有就按 ID 找官方」的统一前置。 */
    const mpvTitleNow = mpvio.cleanMpvTitle(s.title) || mpvio.cleanMpvTitle(md.title);
    const ident = await mpvIdentity(md, cur, needs.source, cfg, s.duration, { title: mpvTitleNow, artist: str(md.artist) });
    /* 2026-12-06（用户报障）：显示也吃「切换即回填」定下的正名 —— 同一首（id/hash 对得上）
       就用它，MPV 那份标签只在没有正名时兜底。
       4.0.41：ident 已经来自库里正名时（fromDb）不再让别的来源覆盖它。 */
    /* 4.0.37（用户 2026-12-21）：回填定的「正名」按 id/hash 认歌 —— 切歌那一瞬
       id 还指着上一首，就会把上一首的名字贴到新曲上（歌名变了、歌手没变）。
       正名跟 MPV 这次报的歌名不是同一首就不采用，宁可这一拍还显示 MPV 的写法。 */
    const rfName = refillNameFor(ident.source, ident.id, ident.hash);
    const rfSame = !!(rfName && rfName.title && (!mpvTitleNow || songLike(rfName.title, mpvTitleNow)));
    if (!ident.fromDb && rfName && rfName.title && rfSame) {
      ident.title = rfName.title;
      ident.artist = rfName.artist || ident.artist;
      ident.titleFromMpv = false;
    }
    // 播放列表里当前这一行也按同一条身份结果显示；其它行没有 MPV 标签，保留队列原值。
    /* 4.0.37：歌名、歌手必须整对来自同一首歌。ident 与 MPV 报的不是同一首时，
       说明这一拍拿到的是旧曲身份，整对退回 MPV 那一对（MPV 给的 title/artist 是同一次标签）。
       4.0.41：ident 来自库里正名时不退回 —— 库名才是可信值。 */
    let shownTitle = ident.title || mpvTitleNow || '';
    let shownArtist = ident.artist;
    if (!ident.fromDb && ident.title && mpvTitleNow && !songLike(ident.title, mpvTitleNow)) {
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
      /* 4.0.41：true = 这个歌名只是 MPV 自己报的兜底写法，显示可以、落库不行。 */
      trackMpvOnly: ident.mpvOnly === true,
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
          /* 4.0.42（用户口径 2026-12-25）：队列自动切下一首不算「点歌」——
             账本只该记用户开口点的那一下，不然点击次数会远超播放次数。 */
          r = await playOnBackend(cfg, { ...q, name: nm }, 'auto', 'kugou-client');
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
    /* 4.0.43（2026-12-26 用户口径「不再相信 MPV」）：拿哪一份当比对基准也按同一条来 ——
       本机记录（队列名）优先，然后是身份结论；MPV 的 metadata 只兜底。 */
    const refTitleNow = mpvio.cleanMpvTitle(str(cur && cur.title)) || str(ident.title)
      || mpvio.cleanMpvTitle(md && md.title);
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
     歌手或时长也对不上 → 保留当前标题，只写一条 play.identity，一律不动曲库。
   ID 都对不上（放出来的是另一条）→ 只记现场，曲库和账本都不碰。
   --------------------------------------------------------------------------- */


/* 4.0.41（用户口径 2026-12-25）：播后核对这条链路整套删掉 —— schedulePlayVerify / verifyAfterPlay /
   reachedTarget / verifyPlayed / healIdMismatch / VERIFY_* / verifyToken / idEq / titleHit / sleep。
   原因：MPV 除 QQ 都不给 ID3 标签，播后读到的歌名歌手本来就是我们自己回填进去的，比不出对错；
   判错改到起播前的 settleSourceKey（songcheck.js，四家统一核名 + 回填）。currentRaw 留给别的读取用。 */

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

