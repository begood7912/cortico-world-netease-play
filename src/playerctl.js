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
import * as mpvio from './mpvio.js';
// 0.1.39（测试3）：酷狗「下一首」先消耗插件小队列，队列空了才交给酷狗自己
import { playOnBackend } from './playerplay.js';
import { takeKugouQueue } from './kgqueue.js';
import { qqState, qqControl, qqSeek, qqVolume, qqMute } from './qqclient.js';
import { neteaseResolve, kugouResolve } from './playlink.js';
import { getTrack, ensureTrack } from './trackdb.js';
import { state, ensureDir } from './store.js';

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
    obj.source, obj.id, obj.hash, obj.mpvTitle, obj.mpvArtist,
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
    let id = '';
    let hash = '';
    // 0.2.33：标题/歌手仍以 MPV 为准，但 ID/hash 和曲库记录要按 hash 补齐；
    // 不再要求队列标题和 MPV 标题完全一致（英文歌差一个 (Explicit) 也要能入库）。
    const known = getTrack(source, { id: qId, hash: qHash });
    if (known) {
      id = str(known.id) || qId || qHash;
      hash = str(known.hash) || qHash;
    }
    if (!id && (qId || qHash)) {
      const verified = await ensureTrack(cfg, {
        source, id: qId, hash: qHash, albumId: qAlbumId,
        title: qTitle, artist: qArtist, timeoutMs: 3000,
      });
      if (verified) {
        id = str(verified.id) || qId || qHash;
        hash = str(verified.hash) || qHash;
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
    return { title: mdTitle, artist: mdArtist, id, hash, source, titleFromMpv: true, artistFromMpv: true };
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
    let db = getTrack(source, { id: qId, hash: qHash });
    if (!db && (qId || qHash)) {
      // 曲库没有就查官方；queueTitle 只当提示，标题不一致也照样按 hash/ID 查。
      db = await ensureTrack(cfg, {
        source, id: qId, hash: qHash, albumId: qAlbumId,
        title: qTitle, artist: qArtist, timeoutMs: 3000,
      });
    }
    if (db) {
      officialTitle = str(db.title);
      officialDurMs = Number(db.durationMs) || 0;
      artist = str(db.artist);
      id = str(db.id) || qId || qHash;
      hash = str(db.hash) || qHash;
    }
    // 曲库/官方没给歌手时，队列歌手兜底。
    if (!artist) artist = qArtist;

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
    return { title: mdTitle, artist, id, hash, source, titleFromMpv: true, artistFromMpv: false };
  }

  /* 分支三：MPV 只有歌手 —— 歌手信 MPV，歌名按队列 ID 从曲库/官方更正。 */
  if (mdArtist) {
    let title = '';
    let id = '';
    let hash = '';
    const known = getTrack(source, { id: qId, hash: qHash });
    if (known && str(known.title)) {
      title = str(known.title);
      id = str(known.id) || qId || qHash;
      hash = str(known.hash) || qHash;
    }
    if (!title && (qId || qHash)) {
      const verified = await ensureTrack(cfg, {
        source, id: qId, hash: qHash, albumId: qAlbumId,
        title: qTitle, artist: mdArtist, timeoutMs: 3000,
      });
      if (verified && str(verified.title)) {
        title = str(verified.title);
        id = str(verified.id) || qId || qHash;
        hash = str(verified.hash) || qHash;
      }
    }
    if (!title && qTitle) {
      const got = identityFor(qTitle, mdArtist, source);
      const hit = got.known ? got.val : null;
      if (hit && str(hit.title)) {
        title = str(hit.title);
        id = str(hit.id) || str(hit.hash);
        hash = str(hit.hash);
      }
    }
    return { title: title || qTitle, artist: mdArtist, id, hash, source, titleFromMpv: false, artistFromMpv: true };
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
  'cdp:netease': '网易云调试端口 CDP 9229',
};
const VIA_EN = {
  mpv: 'MPV named pipe (own player)',
  'smtc:kugou': 'Windows SMTC session (Kugou)',
  'smtc:qq': 'Windows SMTC session (QQ Music)',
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
  const needs = playerNeeds(cfg);
  const meta = playerMeta(cfg);
  const caps = playerCaps(cfg);
  const base = {
    ok: true,
    backend: needs.id,
    label: meta.label,
    labelEn: meta.labelEn,
    source: needs.source,
    kind: needs.backend,
    caps,
    playing: false,
    title: '', artist: '',
    trackId: '', trackHash: '', trackSource: '',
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
    if (!s) return { ...base, volume: mpvio.savedVolume(), detected: 'mpv', via: VIA.mpv, viaEn: VIA_EN.mpv, error: mpvio.mpvExists() ? 'MPV 没在跑' : '本机还没有 mpv' };
    /* 0.2.46：MPV 网易云的 obj%2F 标题里没有 ID；先按 playlist filename 的 songId
       查本地/官方，回填当前行的标题和歌手，再走后面的身份核对。idle 时没有当前曲目，
       不拿旧队列去回填。 */
    const cur = s.idle
      ? mpvio.current(s.playlistPos)
      : ((await mpvio.ensureCurrentIdentity(cfg, 3000)) || mpvio.current(s.playlistPos));
    const q = mpvio.queueSnapshot(s.playlistPos);
    const md = (s.metadata && typeof s.metadata === 'object') ? s.metadata : {};
    /* 0.2.29：MPV 的标签先定歌名/歌手。
       MPV 有歌名 → 标题绝对以 MPV 为准；有歌手 → 歌手也以 MPV 为准。
       队列/曲库/官方只补 ID 和缺的那一项，不能反盖 MPV 已经给出的字段。 */
    const ident = await mpvIdentity(md, cur, needs.source, cfg, s.duration);
    // 播放列表里当前这一行也按同一条身份结果显示；其它行没有 MPV 标签，保留队列原值。
    const shownTitle = ident.title || mpvio.cleanMpvTitle(s.title) || '';
    const shownArtist = ident.artist;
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
      trackSongmid: str(cur && cur.songmid),
      trackMediaMid: str(cur && cur.mediaMid),
      trackTitleFromMpv: ident.titleFromMpv === true,
      trackArtistFromMpv: ident.artistFromMpv === true,
      posSec: caps.progress ? s.timePos : null,
      durSec: caps.progress ? s.duration : null,
      volume: Math.round(s.volume || 0),
      mode: s.mode || 'off',
      queue: queueNow,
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

/** 动作分发。action: toggle/play/pause/next/prev/volume/mute/seek */export async function ctlDo(cfg, action, a = {}) {
  const needs = playerNeeds(cfg);
  const act = str(action).toLowerCase();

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
    const r = await ncm(['vol', String(Math.round(Number(a.volume) || 0))]);
    const j = parseLastJson(r.out);
    return j || { ok: Boolean(r && r.code === 0), error: r && r.timedOut ? '读客户端超时' : '' };
  }
  return { ok: false, error: `网易云客户端不知道怎么执行「${act}」` };
}

/** 面板那句「这首是谁在控」的文案（调试/自检用，前端用 ctlState 里的 label）。 */
export function ctlLabel(cfg) {
  const m = playerMeta(cfg);
  return { id: m.id, label: m.label, labelEn: m.labelEn, source: m.source, backend: m.backend };
}
