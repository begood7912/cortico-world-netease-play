/**
 * 面板后端：两个页签的数据都由这里出。
 *
 * 契约（cortico world api 6）：
 *   webUi() 里给 panels 与 invoke；WebUI 调 ctx.invoke(method, args)
 *   → 这里 panelInvoke(panel, method, args)。
 *
 * rank 有两个口径，分得很清：
 *   「点歌次数」= 你开口点了几次（点歌账本 notes\点歌次数.json，只记非 auto 的点歌）
 *   「听歌次数」= 网易云实际放到它几次、共多少秒（data\listening.jsonl，常驻采集）
 */
import { readLedger, playSongs } from './python.js';
import { event } from './log.js';
import { playSong } from './play.js';
import { playOnBackend } from './playerplay.js';
import { setKugouQueue, clearKugouQueue } from './kgqueue.js';
import { artistMatches, artistParts, UNKNOWN } from './artists.js';
// 0.17.52（B3）：当前曲目走 track.js（CDP 优先，PowerShell 只兜底）
import { currentTrack } from './track.js';
/* 0.2.72：卡② 那行的人数不再走网易云 CDP 的「红心数」（已读不到），
   改成三家的评论总条数，见 ./comment.js 的 peekCommentTotal。 */
import { readListens, idleSecs, lastTrack } from './listening.js';
// 0.2.60（A）：点歌取到的时长落盘，排名页切页/重启后那一格还在
import { rememberTrackDur, fillDurByClient, trackDurOf } from './trackdur.js';
import { readWants, wantCount, clearWants, addWant } from './wants.js';
import { peekTake, peekFail, generateTake, peekFailError } from './take.js';
import { hearCardOn, likedRowOn, takeBodyOn } from './cards.js';
import { peekLike, peekLikeFail, generateLike, readPersonaNote, peekLikeFailError, rotateLike } from './like.js';
import { peekComment, peekCommentFail, generateComment, peekCommentTotal, commentTotal, commentCountLabel } from './comment.js';
/* #93：本地文件的评论 —— 先多源搜，有源的直接取，多家都有随机挑一家。 */
import { peekLocalComment, peekLocalCommentFail, generateLocalComment, localCommentTotal } from './localcomment.js';
import { carryIds } from './playspec.js';
import { peekReply, peekReplyFailError, generateReply } from './her-reply.js';
import { peekRecommend, peekRecommendStale, peekRecommendFail, generateRecommend, invalidateRecommend } from './recommend.js';
import { hasModel, hasEmbed, refresh as refreshOllama } from './ollama.js';
import { cloudPanelSnapshot, cloudPanelSetSource, cloudPanelSave, cloudPanelList } from './cloudpanel.js';
// 0.1.32：酷狗页签 —— 从本机浏览器登录态里取 userid / token
import { kugouSnapshot, kugouFetchToken, kugouOpenLogin, kugouProbeToken, kugouClear, kugouMpvStatus, kugouMpvDownload, kugouMpvProbe, kugouVipInfo } from './kugoupanel.js';
/* 0.2.68：QQ 音乐卡 —— 登录一次拿 qm_keyst，之后 songmid 换 vkey 直链交给 mpv。 */
import { qqSnapshot, qqSearch, qqPlay, qqControl, qqNowPlaying, qqOpenLogin, qqFetchLogin, qqProbe, qqClear, qqVkey, qqVipInfo } from './qqpanel.js';
/* 0.2.48/0.2.49：网易云账号卡 —— 从本机客户端 Cookies 里解 MUSIC_U；明文 session + 失效自动重读。 */
import { neteaseSnapshot, neteaseFetch, neteaseProbe, neteaseClear, neteaseSetTier, neteaseLogin, neteaseOpenWeb, neteaseWebFetch, neteaseVip } from './neteasepanel.js';
/* 0.2.87（用户口径）：「音乐搜索」页 —— 三家并行搜 + 四档相关度排序 + 搜索历史。 */
import { searchAll, searchOne, historyOf, pushHistory, clearHistory } from './searchpanel.js';
/* 4.0.38（用户口径 2026-12-22）：选哪一条（默认版/版本语境/没这个歌手）由陪听自己判 ——
   听歌技能只透传，不再在技能里做主动判断。 */
import { pickSongs, parseWant } from './pick.js';
/* 4.0.23（用户口径）：音乐搜索页照「陪听记忆」那套布局重做、主作用是看榜 ——
   需要三家的榜目录，以及「按 id 现取任意一个榜」 */
import { chartIdsOf, chartSourceOf } from './chart.js';
/* 4.0.43（用户口径 2026-12-26）：记忆页「播放记录」= 逐次播放流水账（只留最近 500 行）。 */
import { recent as playLogRecent, ver as playLogVer } from './playlog.js';
import { chartCatalogLive } from './chartcat.js';
import { catCoverDataUrl, coverDataUrls } from './chartcovers.js';
import { compareSnap, ensureSnap, snapStatus, snapshotAllCharts } from './chartsnap.js';
/* 4.0.24（用户口径 2026-12-10）：跨平台变化 —— 三源同升 / 今日涨幅 / 新歌 / 还可以听。
   同步轮结束自动算一份落盘，这里只读。 */
import { digestView, recomputeDigest, readDigest } from './crossup.js';
/* 4.0.34（用户口径 2026-12-16）：歌单页 —— 四源搜歌单 / 看曲目 / 整单排队。 */
import { searchPlaylists, playlistTracks, trackPlayArgs, pickArtistPlaylist, pickHotPlaylist, pickSrcPlaylist } from './playlistpanel.js';
import { startPlaylistPick } from './tools.js';
/* 4.0.36（用户口径 2026-12-16）：记住上次点开/播放的歌单（AI 热门歌单也写这一份）。 */
import { readLastPlaylist, rememberPlaylist } from './playlistlast.js';
import { readPlaylistPage, savePlaylistPage } from './playlistcache.js';
/* 3.0.5：此刻页进度条后面那个「下载」—— 直链下载 + ID3/FLAC 标签（把云主机 np_dl.mjs 搬进 src）。
   3.0.6：加「下载目录」设置与系统选目录对话框。 */
import { dlStart, dlStatus, dlOpen, dlDirOf } from './download.js';
/* 4.0.0 收尾第二步：封面落本地（下载目录/封面），按 URL 哈希去重，再转 data URL 给面板 */
import { coverBatch, coverDataUrl, coverLookupTracks, coversDirOf, rememberCover, cachedCover, coverOnDisk, localCovers } from './covers.js';
/* 4.0.2（用户口径 2026-12-06）：歌手头像 —— 一次取终身，记录在 data/artist-covers.json。
   哪端的歌先记录这个歌手，就先问哪端；拿到就永久用本地那张，取不到记 miss 不再重试。 */
import { artistCoverRec, artistCoverLookup } from './artistcover.js';
/* 2026-12-14：此刻页补封面节流表（歌名|歌手 → 上次补的时间），同曲 5 分钟内只补一次。 */
const nowCoverKick = new Map();
import { settingsSnapshot, settingsSet, settingsSetMany, aboutInfo, weatherSnapshot } from './settingspanel.js';
// 0.1.36：播放器卡 —— 歌从哪来（网易云 / 酷狗）× 谁来放（客户端 / MPV）
import { playerSnapshot, playerSet, playerSetCharts, playerNeeds } from './playerpanel.js';
import { clearActiveBackend, setActiveBackend } from './activebackend.js';
import { mpvExists } from './mpvio.js';
/* 0.1.37：此刻页头部控制条 —— 按当前播放器分发到 ncm.py / kugouctl.ps1 / mpvio。 */
import { ctlState, ctlDo } from './playerctl.js';
// 0.17.30：天气查询独立成模块，模型页与此刻页共用
import { weatherNow, fetchWeather, peekWeather } from './qweather.js';
/* 4.0.20：歌词窗 —— powershell 宿主跑 WPF，绕开 SAC 对自编译 exe 的拦截。
   设置项在「模型」页天气卡下面那一张（用户口径：就在天气窗口下面加一条）。 */
import { lyricSnapshot, lyricSet, lyricStart, lyricStop, lyricPreview, lyricSource, lyricText, lyricHide, lyricThemePalette } from './lyricwin.js';
// 0.17.30：卡片5 —— 按天气挑歌（此刻页，卡①下面那张）
import { peekWxReco, rerollWxPick, dropWxSong, peekNextWx, nextWxSong, takeWxCand, undoWxPick, resetWxReco, refreshWxReco, isWxRerollBusy } from './wxreco.js';
// 0.17.39：来源开关（设置里那个 2 选 1）—— 决定哪张卡有数据、哪张卡显示「已停用」。
import { activeSource, isHistoryActive, isWeatherActive } from './source.js';
// 0.17.43（A8）：用户动作统一入口
import { markUserAction } from './userAction.js';
export { weatherNow };
import { isIdleAsking, peekIdle } from './idle.js';
// #29：换播放器时采集器要「先关段再开段」，不能把旧后端的段接着算
import { startSampler, stopSampler } from './listening.js';
import { peekChain, syncOffer, displayOffer, markOrigin, beginUserTakeover, markClosed, saveChain, pickWaitLeft, chainStateOf } from './chain.js';
import { lastAlive, clientProcessRunning } from './client.js';
import { peekQuiet, setQuietForever } from './quiet.js';
import { clearQuiet } from './quiet.js';
import { DEFAULT_PLAYLIST } from './python.js';
// 0.16.62：推荐页点歌要不要落到「AI 推荐歌单」—— 单独一个文件，见 src\recoPick.js 开头
import { applyPick } from './recoPick.js';
// 0.17.4：排名页每行都要带歌曲 id（账本本来就按 id 记，流水补 id）
import { remember, resolveMany, cachedId } from './songid.js';
/* 0.2.71：此刻页要认得出「MPV 里正在放的其实是 QQ 的歌」—— 来源判到实际曲目，不只看设置。
   4.0.38：整单改成「灌元数据 + 用到才取链」，多要 resetQueue / playAt 两个口。 */
import { current as mpvCurrent, playUrl as mpvPlayUrl, resetQueue as mpvResetQueue, playAt as mpvPlayAt, currentMode as mpvCurrentMode, insertMeta as mpvInsertMeta } from './mpvio.js';
/* 4.0.33：判断「正在放的这条是不是本机文件」——卡④ 拿它决定评论去哪家查。 */
import { isLocalPath } from './localplay.js';


/**
 * 点歌手名 → 已记录曲目。
 * 用全量 rankSnapshot（临时把歌曲上限拉高），再按歌手精确过滤；
 * 不能只过滤快照里的前 100 首，否则小众歌手会被截断，数字看着就不对。
 */
/**
 * 4.0.0（用户口径）：「本地和下载」那一条 —— 直接扫下载目录（默认 D:\陪听MP3）。
 * 文件名约定 `歌手 - 歌名.mp3`（下载器就是这么写的），解析不出就整串当歌名。
 * 只读目录，不动文件；同一文件夹里可能有多份同名副本（`(2)` 后缀），原样列出来。
 */
async function rankLocalFiles(cfg = {}) {
  const dir = dlDirOf(cfg);
  const fs = await import('node:fs/promises');
  const { join } = await import('node:path');
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch (e) {
    return { ok: false, dir, error: String((e && e.message) || e), list: [] };
  }
  const list = [];
  for (const name of names) {
    if (!/\.(mp3|flac|m4a|wav|ogg|ape)$/i.test(name)) continue;
    let st = null;
    try { st = await fs.stat(join(dir, name)); } catch { st = null; }
    const base = name.replace(/\.[^.]+$/, '');
    const cut = base.indexOf(' - ');
    const title = cut > 0 ? base.slice(cut + 3).trim() : base.trim();
    const artist = cut > 0 ? base.slice(0, cut).trim() : '';
    /* 用户口径：列表上要看「歌曲时间」而不是文件大小 ——
       本地文件自己不带时长，就从曲库已有的时长表里按「歌名 + 歌手」借一条。 */
    const sec = trackDurOf('netease', title, artist)
      || trackDurOf('kugou', title, artist)
      || trackDurOf('qq', title, artist);
    list.push({
      title,
      artist,
      ext: String(name.split('.').pop() || '').toUpperCase(),
      sec,
      mb: st ? Math.round((st.size / 1048576) * 10) / 10 : 0,
      at: st ? st.mtimeMs : 0,
      file: name,
    });
  }
  list.sort((a, b) => b.at - a.at);
  return { ok: true, dir, count: list.length, list };
}

/**
 * 4.0.0（用户口径）：本地那几首要能点着放。
 * 只有 MPV 吃得了本地文件路径；客户端档（网易云/酷狗/QQ）不吃，所以这里直说，
 * 绝不偷偷再起一个 MPV —— 两个播放器一起响比放不出来更糟。
 */
async function rankPlayLocal(cfg = {}, a = {}) {
  const file = String((a && a.file) || '').trim();
  if (!file) return { ok: false, error: '没给文件' };
  const { join, isAbsolute } = await import('node:path');
  const fs = await import('node:fs');
  const full = isAbsolute(file) ? file : join(dlDirOf(cfg), file);
  if (!fs.existsSync(full)) return { ok: false, error: `文件不在了：${full}` };
  const needs = playerNeeds(cfg || {});
  if (needs.backend !== 'mpv') {
    return { ok: false, error: '本地文件只能走 MPV：先在「模型」页把播放器切到 MPV' };
  }
  const r = await mpvPlayUrl(full, {
    title: String((a && a.title) || ''),
    artist: String((a && a.artist) || ''),
    source: 'local',
    /* 用户口径：选本地歌曲不能把播放列表洗掉 —— keep 是「追加到队尾再播」。 */
    listMode: 'keep',
  });
  return r && r.ok !== false ? { ...r, ok: true, file: full } : { ...r, ok: false };
}

async function rankArtistTracks(artistName) {
  const raw = String(artistName || '').trim();
  if (!raw) return { ok: false, error: '没给歌手', artist: '', count: 0, tracks: [] };
  const unknown = raw === UNKNOWN;
  const snap = await rankSnapshot({ rankTracks: 100000, rankArtists: 1 });
  const byKey = new Map();
  const keyOfSong = (s) => `${String(s.title || '').trim()}|${String(s.artist || '').trim()}`.toLowerCase();
  for (const s of [...(snap.tracks || []), ...(snap.tracksByListen || [])]) {
    const k = keyOfSong(s);
    const old = byKey.get(k);
    byKey.set(k, old ? { ...old, ...s } : { ...s });
  }
  const tracks = [...byKey.values()]
    // 0.2.39：`陈奕迅/王菲` 点陈奕迅或王菲都能命中；完整串也照样能点。
    .filter((s) => (unknown ? !String(s.artist || '').trim() : artistMatches(s.artist, raw)))
    .sort((a, b) => (b.listens || 0) - (a.listens || 0)
      || (b.count || 0) - (a.count || 0)
      || String(b.lastListenAt || b.lastAt || '').localeCompare(String(a.lastListenAt || a.lastAt || '')))
    .map((s, i) => ({ ...s, artists: artistParts(s.artist), rank: i + 1 }));
  return {
    ok: true,
    artist: unknown ? UNKNOWN : raw,
    count: tracks.length,
    tracks,
    totalRequests: tracks.reduce((n, s) => n + (Number(s.count) || 0), 0),
    totalListens: tracks.reduce((n, s) => n + (Number(s.listens) || 0), 0),
    totalListenSec: tracks.reduce((n, s) => n + (Number(s.listenSec) || 0), 0),
  };
}

/** 榜单里这条记录算哪个音源；和前端 sourceOf 同一套判断。 */
function sourceOfTrack(s) {
  if (s && s.source) return String(s.source);
  const cs = [...new Set((s && s.clients) || [])];
  const kg = cs.some((c) => /kugou/i.test(c));
  const ne = cs.some((c) => /netease/i.test(c));
  if (kg && !ne) return 'kugou';
  if (ne) return 'netease';
  if (kg) return 'kugou';
  return '';
}

/**
 * 「播放全部」：按当前展开框这份列表（听歌次数降序）入队。
 *   · MPV：第一首 play，其余 enqueue；
 *   · 酷狗客户端：第一首交给酷狗，其余放进插件内存队列，下一首时接上；
 *   · 网易云客户端：走 playSongs 批量加歌单并从第一首连播。
 */
/* 4.0.43（用户口径 2026-12-26）：**大于一首就关掉接力点歌** —— 歌单 / 榜单 / 歌手全部
   一次排进来几百首，接力没意义，而且旧一轮 `her-offer` 会被 MPV 档的 recover 接回来、
   让「接力」看着自己开了。只放一首时不走这里，保持原来的规矩（她递的那首仍往下接）。 */
function closeChainForBatch(first) {
  try { beginUserTakeover(); } catch { /* 标记失败不影响播放 */ }
  try {
    markOrigin('user-ask', first
      ? { name: String(first.name || first.title || ''), artist: String(first.artist || '') }
      : null);
  } catch { /* 同上 */ }
}

async function rankArtistPlayAll(cfg, artistName) {
  const r = await rankArtistTracks(artistName);
  if (!r.ok) return r;
  const tracks = Array.isArray(r.tracks) ? r.tracks : [];
  if (!tracks.length) return { ok: false, error: '这个歌手还没有记录歌曲', count: 0 };
  const needs = playerNeeds(cfg);
  const songs = tracks.map((t) => ({
    name: t.title,
    title: t.title,
    artist: t.artist,
    id: t.songId || t.id || '',
    songId: t.songId || t.id || '',
    hash: t.hash || '',
    albumId: t.albumId || '',
    mixSongId: t.mixSongId || '',
    source: sourceOfTrack(t),
  }));
  if (songs.length > 1) closeChainForBatch(songs[0]);

  if (needs.backend === 'mpv') {
    clearKugouQueue();
    const first = await playOnBackend(cfg, songs[0], 'user', needs.id, { enqueue: false });
    if (!first || first.ok === false) {
      return { ok: false, error: (first && (first.message || first.reason)) || '第一首没放成', count: tracks.length };
    }
    /* 4.0.41（用户口径 2026-12-24）：跟榜单/歌单「播放全部」一个口径 ——
       第一首起播，其余整批只把元数据插到「当前之后」，一条链都不取，
       切到哪首才由 mpvio 现取那一首。 */
    let queued = 0;
    const rest = songs.slice(1);
    if (rest.length) {
      try {
        const q = mpvInsertMeta(rest.map((x) => ({
          title: x.title || x.name || '',
          artist: x.artist || '',
          source: String(x.source || '').replace(/^mpv-/, ''),
          id: x.id || x.songId || '',
          hash: x.hash || '',
          albumId: x.albumId || '',
          mixSongId: x.mixSongId || '',
        })), { offset: 1 });
        queued = Number(q && q.count) || 0;
      } catch { queued = 0; }
    }
    const failed = songs.length - 1 - queued;
    return {
      ok: true,
      count: tracks.length,
      queued,
      failed,
      message: failed > 0
        ? `正在播放第 1 首，后面 ${queued} 首已入队，${failed} 首没排上`
        : `正在播放第 1 首，后面 ${queued} 首已入队`,
    };
  }

  if (needs.id === 'kugou-client') {
    clearKugouQueue();
    const first = await playOnBackend(cfg, songs[0], 'user', needs.id);
    if (!first || first.ok === false) {
      return { ok: false, error: (first && (first.message || first.reason)) || '第一首没放成', count: tracks.length };
    }
    const queued = setKugouQueue(songs.slice(1), 'user');
    return {
      ok: true,
      count: tracks.length,
      queued,
      message: `正在播放第 1 首，后面 ${queued} 首已排进队列`,
    };
  }

  // 网易云客户端：走它自己的「加进歌单 + 从第一首连播」。
  const out = await playSongs({
    playlist: (cfg && cfg.playlist) || '',
    songs: songs.map((s) => ({ name: s.name, artist: s.artist, id: s.id })),
    auto: false,
    dryRun: false,
    cdpPort: cfg && cfg.cdpPort,
    favAt: cfg && cfg.favThreshold,
    autoFav: !(cfg && cfg.autoFav === false),
    allowRestart: !!(cfg && cfg.allowRestart === true),
  });
  const j = out && out.result;
  if (!j) return { ok: false, error: '播放脚本没给结果', count: tracks.length };
  if (!j.ok) return { ok: false, error: j.error || '没放成', count: tracks.length };
  if (!j.played) return { ok: false, error: '加进歌单了，但没放起来', count: tracks.length };
  return { ok: true, count: tracks.length, queued: tracks.length, message: `正在播放第 1 首，后面 ${tracks.length - 1} 首已加入歌单` };
}

/**
 * 2026-12-09（用户口径）：排行榜页顶栏加「播放全部」——
 * 把当前这个榜的歌从第一首开始放，后面的全部排进队列。
 *
 * · 放哪一路：按歌所属的源（网易云→MPV·网易云 / 酷狗→MPV·酷狗 / QQ→MPV·QQ），
 *   榜里的 id 都是那一家自己的 id，直接按 id 放，不再按歌名重搜一遍。
 * · 顺序（4.0.41 起改口径）：整榜元数据一次性灌进队列，第 1 首现取链起播，
 *   之后切歌由 mpvio 只补「下一首」—— 不再一首一首预取链。
 */
async function rankBoardPlayAll(cfg, a) {
  const BACKEND_OF = { netease: 'mpv-netease', kugou: 'mpv-kugou', qq: 'mpv-qq', qishui: 'mpv-qishui' };
  const boardSrc = String((a && a.source) || 'netease').toLowerCase();
  const needs = playerNeeds(cfg);
  const songs = (Array.isArray(a && a.items) ? a.items : [])
    .map((it, i) => ({
      name: String((it && (it.name || it.title)) || '').trim(),
      title: String((it && (it.name || it.title)) || '').trim(),
      artist: String((it && it.artist) || '').trim(),
      id: String((it && it.id) || '').trim(),
      source: String((it && it.source) || boardSrc).toLowerCase(),
      rank: Number(it && it.rank) || i + 1,
      /* 4.0.41：榜里各家自己的取链键（酷狗 hash / QQ songmid / 汽水 id）跟着一起进来 */
      extra: (it && it.extra && typeof it.extra === 'object') ? it.extra : {},
    }))
    .filter((s) => s.name)
    .slice(0, 300);
  if (!songs.length) return { ok: false, error: '这个榜还没取到歌', count: 0 };
  if (songs.length > 1) closeChainForBatch(songs[0]);

  /* 客户端后端（网易云客户端）没有 enqueue 这条路：走 playSongs 一次加进歌单更稳 */
  if (needs.id === 'netease-client') {
    const out = await playSongs({
      playlist: (cfg && cfg.playlist) || '',
      songs: songs.map((s) => ({ name: s.name, artist: s.artist, id: s.id })),
      auto: false,
      dryRun: false,
      cdpPort: cfg && cfg.cdpPort,
      favAt: cfg && cfg.favThreshold,
      autoFav: !(cfg && cfg.autoFav === false),
      allowRestart: !!(cfg && cfg.allowRestart === true),
    });
    const j = out && out.result;
    if (!j || !j.ok) return { ok: false, error: (j && j.error) || '没放成', count: songs.length };
    return { ok: true, count: songs.length, queued: songs.length - 1, message: `正在播放第 1 首，后面 ${songs.length - 1} 首已加入歌单` };
  }

  /* 4.0.30（用户口径）：榜单「播放全部」和点单曲一个口径 —— 客户端档优先 MPV；
     没装 MPV 就退回客户端（别的源的歌丢掉 ID，按歌名搜）。
     客户端正在放的话先停，避免两路声音叠在一起。 */
  const clientMode = needs && needs.backend === 'client';
  const useMpv = !clientMode || mpvExists();
  if (clientMode && useMpv) {
    try {
      const st = await ctlState(cfg);
      if (st && st.playing === true) await ctlDo(cfg, 'pause');
    } catch { /* 停不下就照旧 */ }
  }

  /* 4.0.41（用户口径 2026-12-24）：照歌单页「播放全部」那套，不再一首一首现取链。
     原来这里是「第 1 首 playOnBackend，剩下 199 首逐个 enqueue」——每一次 enqueue 都要先取一条直链，
     等于点一下触发 200 次取链，既慢又容易被源站限流。
     现在：整榜元数据一次性灌进 MPV 队列（不取链、不碰 MPV），第 1 首现取链起播，
     之后每次切歌由 mpvio 的 ensureNext 只补「下一首」，取链全在后台静默。
     榜里各家自己的 id（酷狗 hash / QQ songmid / 汽水 id）跟着元数据一起带进队列，
     切歌时按 id 现取链，不用回头按歌名重搜。 */
  const items = songs.map((s) => {
    const ex = (s.extra && typeof s.extra === 'object') ? s.extra : {};
    const base = { title: s.name, artist: s.artist, source: s.source, id: s.id };
    if (s.source === 'kugou') {
      return { ...base, mixSongId: String(ex.mid || s.id || ''), hash: String(ex.h || ''), albumId: String(ex.aid || '') };
    }
    if (s.source === 'qq') {
      return { ...base, songmid: String(ex.sm || s.id || ''), mediaMid: String(ex.mm || ''), songid: String(ex.sid || '') };
    }
    if (s.source === 'qishui') return { ...base, qsId: String(s.id || '') };
    return base;
  });
  clearKugouQueue();
  const shuffled = mpvCurrentMode() === 'shuffle';
  const filled = mpvResetQueue(items, { shuffleOrder: shuffled });
  const total = (filled && filled.count) || items.length;
  const firstTitle = (filled && filled.first) || (items[0] && items[0].title) || '';
  let first = null;
  try {
    first = await mpvPlayAt(0);
  } catch (e) {
    first = { ok: false, error: String((e && e.message) || e) };
  }
  if (!first || first.ok === false) {
    return {
      ok: false,
      error: `已排好 ${total} 首，但第 1 首没放成：${(first && (first.error || first.reason)) || '取不到直链'}`,
      count: total,
    };
  }
  if (useMpv) setActiveBackend(BACKEND_OF[boardSrc] || 'mpv-netease'); else clearActiveBackend();
  event('play.boardAll', { total, queued: total - 1, failed: 0, bulk: true });
  return {
    ok: true,
    count: total,
    cleared: true,
    shuffled: Boolean(filled && filled.shuffled),
    message: shuffled
      ? `原播放列表已清空 · 已按随机顺序排好 ${total} 首，正在放《${firstTitle}》，其余边播边取链`
      : `原播放列表已清空 · 已排好 ${total} 首，正在放第 1 首《${firstTitle}》，其余边播边取链`,
  };
}

/** 账本里的时间格式是 "YYYY-MM-DD HH:MM"，浏览器解析不保证，统一转 ISO。 */
function toIso(savedAt) {
  const raw = String(savedAt || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) return raw;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw);
  if (!m) return raw;
  const [, y, mo, d, h, mi, s] = m;
  return `${y}-${mo}-${d}T${h}:${mi}:${s ?? '00'}`;
}

/**
 * 榜单：两套口径一起给。
 *
 *   count / countLastAt  —— 点歌次数（你开口点了几次，来自点歌账本）
 *   listens / listenSec  —— 听歌次数与累计秒数（网易云实际放到它，来自 listening.jsonl）
 *
 * 两套排序都排好再交给前端，前端切口径只是换个数组，不用自己重算名次。
 */
async function rankSnapshot(limits = { rankTracks: 100, rankArtists: 30 }, cfg = null) {
  const [led, listens] = await Promise.all([readLedger(), readListens()]);

  const raw = Object.entries(led.songs || {}).map(([key, v]) => {
    // #40：账本键是「client:sid」；老条目是纯数字 id，一律按 netease-client
    const cut = String(key).indexOf(':');
    const client = cut > 0 ? String(key).slice(0, cut) : 'netease-client';
    const id = cut > 0 ? String(key).slice(cut + 1) : String(key);
    // 账本的键就是歌曲 id —— 顺手记进 id 缓存，以后这首歌被听到时不用再查接口
    remember(String(v.name || '').trim(), String(v.artist || '').trim(), id);
    /* 封面地址 + 「本地磁盘上已经有了」的判断：前端把这两种分开排队，
       本地有的立即读出来画上（用户口径：不等那屏慢慢补）。 */
    const cvUrl = cachedCover(String(v.name || '').trim(), String(v.artist || '').trim());
    return {
      songId: id,
      client,
      title: String(v.name || '').trim(),
      artist: String(v.artist || '').trim(),
      artists: artistParts(v.artist),
      count: Number(v.count) || 0,
      lastAt: toIso(v.last),
      /* 封面：点过歌的才有记录（data/covers.json），没有就空，前端显示首字 */
      cover: cvUrl,
      coverLocal: cvUrl ? coverOnDisk(cfg || {}, cvUrl) : false,
    };
  }).filter((x) => x.title);

  // 账本按歌曲 id 记账，同一首歌的不同版本（原版 / Live / 翻唱）会分成几条。
  // 榜单按「歌名 + 歌手」合并，否则前三名里会出现两行一模一样的《永夜》。
  const bySong = new Map();
  for (const s of raw) {
    const k = `${s.title}|${s.artist}`.toLowerCase();
    const cur = bySong.get(k);
    if (cur) {
      cur.count += s.count;
      if (s.lastAt > cur.lastAt) cur.lastAt = s.lastAt;
      cur.versions = (cur.versions || 1) + 1;
      cur.clients = [...new Set([...(cur.clients || []), ...(s.clients || [])])];
    } else {
      bySong.set(k, { ...s, versions: 1, clients: [...new Set(s.clients || [])] });
    }
  }

  // 把听歌流水贴到同一批曲目上；只听过没点过的歌也补进来（它们同样是"常听"）。
  /* 0.17.52（B3 配套）：听歌流水的标题现在可能来自「官方详情接口」，和账本里的
     窗口标题（「歌名 - 歌手」）不一定一模一样 —— 所以先用 **id** 配，配不上再按歌名+歌手。
     否则同一首会被拆成两行。 */
  /* 4.0.20（用户口径 2026-12-08）：挂两把钥匙，id 一把、名字一把。
     以前每条流水只登记一把（有 id 就只登记 id），账本里的 id 和流水里的 id 不是
     同一个（QQ 老 songmid / 酷狗 MixSongID / 网易云旧 id 换了版）时，id 配不上、
     名字那把根本没登记 —— 「晴天」点了 11 次、流水听了 166 次，表里听歌次数却是 0。
     现在两条键都登记，谁先来谁占位，命中后两把一起删。 */
  const rest = new Map(); // key -> listen item（id / 名字都登记）
  const nmKeyOf = (t, a) => `nm:${String(t || '').trim()}|${String(a || '').trim()}`.toLowerCase();
  const idKeyOf = (sid) => (String(sid || '') ? `id:${String(sid)}` : '');
  const keyPair = (it) => [idKeyOf(it.id), nmKeyOf(it.title, it.artist)];
  for (const it of listens.items) {
    const rec = { ...it };
    for (const k of keyPair(it)) {
      if (k && !rest.has(k)) rest.set(k, rec);
    }
  }
  const takeFor = (s) => {
    const ik = idKeyOf(s.songId);
    if (ik && rest.has(ik)) {
      const hit = rest.get(ik);
      for (const k of keyPair(hit)) if (k) rest.delete(k);
      return hit;
    }
    const nk = nmKeyOf(s.title, s.artist);
    if (rest.has(nk)) {
      const hit = rest.get(nk);
      for (const k of keyPair(hit)) if (k) rest.delete(k);
      return hit;
    }
    return null;
  };
  /* 剩下的（只听过没点过）按记录去重：一条记录挂了两把钥匙，不能补两行。 */
  const seenRest = new Set();
  for (const s of bySong.values()) {
    const hit = takeFor(s);
    s.listens = hit ? hit.listens : 0;
    s.listenSec = hit ? hit.sec : 0;
    // 同一首在两个客户端听过时，各端累计时长分开留（统计用）；
    // 表里那两列是「歌曲本身时长」，用 durByClient，不用这两个累计秒数。
    s.byClient = hit ? { ...(hit.byClient || {}) } : {};
    s.durByClient = hit ? { ...(hit.durByClient || {}) } : {};
    s.lastListenAt = hit ? hit.lastAt : '';
    /* 0.2.71：QQ 的歌重播要靠 songmid（直链过期），流水里带的就跟着这一行走。 */
    if (hit && hit.qmid) s.qmid = String(hit.qmid);
    if (hit && hit.qmmid) s.qmmid = String(hit.qmmid);
    /* 2026-12-06（用户口径）：在「酷狗」那一栏点歌要按酷狗放 —— 流水里那 32 位 hash
       比 MixSongID 更能直接换直链，带上它前端就能标 direct 直放，不用再搜一版。 */
    if (hit && hit.sid && /^[0-9a-f]{32}$/i.test(String(hit.sid))) s.hash = String(hit.sid);
    s.clients = [...new Set([...(s.clients || []), ...((hit && hit.clients) || [])])];
  }
  for (const it of rest.values()) {
    if (seenRest.has(it)) continue;
    seenRest.add(it);
    const key = `${it.title}|${it.artist}`.toLowerCase();
    if (bySong.has(key)) continue;
    bySong.set(key, {
      songId: String(it.id || cachedId(it.title, it.artist) || ''),
      /* 只听过没点过的歌也带上酷狗 hash：这一栏点歌直接按 hash 放（同上面的账本分支）。 */
      hash: /^[0-9a-f]{32}$/i.test(String(it.sid || '')) ? String(it.sid) : '',
      title: it.title,
      artist: it.artist,
      artists: artistParts(it.artist),
      count: 0,
      lastAt: '',
      versions: 0,
      listens: it.listens,
      listenSec: it.sec,
      qmid: String(it.qmid || ''),
      qmmid: String(it.qmmid || ''),
      byClient: { ...(it.byClient || {}) },
      durByClient: { ...(it.durByClient || {}) },
      lastListenAt: it.lastAt,
      clients: [...new Set(it.clients || [])],
    });
  }

  /* 0.2.60（A）：流水里没有的那一列，从「点歌时取到的时长」（data\track-dur.json）补上。
     已有的不动 —— 流水那行带 at，是「真的听过这一版」的证据。 */
  for (const s of bySong.values()) fillDurByClient(s);

  const songs = [...bySong.values()];

  /* 2026-12-06（用户口径）：在「酷狗」那一栏点歌要按酷狗放 —— 把流水里记到的
     32 位酷狗 hash 按「歌名|歌手」补到每一行（账本那条可能压根没和流水配上对，
     以前只在 takeFor 里贴，漏掉的比贴上的多）。前端拿到 hash 就标 direct 直放。 */
  const kgHashOf = new Map();
  for (const it of listens.items) {
    if (!/^[0-9a-f]{32}$/i.test(String(it.sid || ''))) continue;
    const k = `${it.title}|${it.artist}`.toLowerCase();
    if (!kgHashOf.has(k)) kgHashOf.set(k, String(it.sid));
  }
  for (const s of songs) {
    if (s.hash) continue;
    const h = kgHashOf.get(`${s.title}|${s.artist}`.toLowerCase());
    if (h && (s.clients || []).some((c) => String(c).includes('kugou'))) s.hash = h;
  }

  // 账本里的行本来就有 id；只听没点过的行上面已查缓存。还差的（老流水、从没查过）
  // 后台慢慢查，查到进缓存，下一次快照自然就有了 —— 这里不 await，排名页不能等上百次网络往返。
  for (const s of songs) {
    if (!s.songId && s.title) s.songId = cachedId(s.title, s.artist);
  }
  const missing = songs.filter((s) => !s.songId && s.title);
  if (missing.length) {
    resolveMany(missing.map((s) => ({ title: s.title, artist: s.artist })), { concurrency: 3, timeoutMs: 5000 })
      .catch(() => { /* 查不到不影响排名 */ });
  }

  const byCount = (a, b) => b.count - a.count || b.listens - a.listens
    || String(b.lastAt).localeCompare(String(a.lastAt));
  const byListen = (a, b) => b.listens - a.listens || b.listenSec - a.listenSec
    || b.count - a.count;

  const trackView = (s, i) => ({ rank: i + 1, ...s });

  const tracks = [...songs].sort(byCount).slice(0, limits.rankTracks).map(trackView);
  const tracksByListen = songs.filter((s) => s.listens > 0)
    .sort(byListen).slice(0, limits.rankTracks).map(trackView);

  // 歌手聚合：点歌次数、听歌次数分别相加，最近时间取最大。
  /* 4.0.2（用户口径）：歌手卡要头像。规矩是「哪端的歌先记录这个歌手，就去哪端取图」——
     songs 的顺序就是账本写入顺序，所以第一次见到这个歌手时那首歌的客户端就是「先记录的那一端」。 */
  const srcOfClient = (c) => {
    const s = String(c || '').toLowerCase();
    if (s.includes('kugou') || s === 'kg') return 'kugou';
    if (s.includes('qq')) return 'qq';
    if (s.includes('netease') || s.includes('ncm')) return 'netease';
    return '';
  };
  const srcOfSong = (s) => {
    const list = Array.isArray(s && s.clients) ? s.clients : [];
    for (const c of list) {
      const k = srcOfClient(c);
      if (k) return k;
    }
    const keys = Object.keys((s && s.byClient) || {});
    for (const c of keys) {
      const k = srcOfClient(c);
      if (k) return k;
    }
    return '';
  };
  const aggArtists = (sortFn) => {
    const byArtist = new Map();
    for (const s of songs) {
      const name = s.artist || UNKNOWN;
      const cur = byArtist.get(name);
      if (cur) {
        cur.count += s.count;
        cur.listens += s.listens;
        cur.tracks += 1;
        if (s.lastAt > cur.lastAt) cur.lastAt = s.lastAt;
      } else {
        byArtist.set(name, {
          name, artists: artistParts(name), count: s.count, listens: s.listens, lastAt: s.lastAt, tracks: 1,
          /* 第一次遇到这个歌手时记下来源端，之后不再改 —— 头像只按这一端去取。 */
          src: srcOfSong(s),
        });
      }
    }
    return [...byArtist.values()].sort(sortFn).slice(0, limits.rankArtists)
      .map((a, i) => ({ rank: i + 1, ...a }));
  };

  /* 歌手头像：索引里有就带上（有图给 URL、本地已落盘标一下；取过但没取到标 miss，前端不再问）。 */
  const withArtistCovers = (arr) => arr.map((a) => {
    const rec = artistCoverRec(a.name);
    const url = String((rec && rec.url) || '');
    return {
      ...a,
      cover: url,
      coverLocal: url ? coverOnDisk(cfg || {}, url) : false,
      coverMiss: Boolean(rec && rec.miss),
    };
  });

  const artists = withArtistCovers(aggArtists(byCount));
  const artistsByListen = withArtistCovers(aggArtists(byListen).filter((a) => a.listens > 0));

  /* 封面：点过歌的曲目在 data/covers.json 里有记录，按 歌名|歌手 补到每一行，
     「点击 / 最近播放 / 按音源」列表就有图了；没记录过的仍是首字色块。 */
  for (const s of [...tracks, ...tracksByListen]) {
    if (!s.cover) s.cover = cachedCover(s.title, s.artist);
  }

  /* 4.0.7（用户口径 2026-12-06）：「歌手统计基本上都是错的」——
     歌手卡上的「N 首」是从**全量曲库**数出来的，可右边详情列表以前是拿前端那 300 行
     截断表来过滤的，于是「5 首」点开只有 2 首。这里给歌手详情单独一条：同样是全量，
     同一套「歌手名完全相等」的口径，所以两边数字一定对得上。 */
  const onlyArtist = String(limits.onlyArtist || '');
  if (onlyArtist) {
    const cap = Number(limits.limit) > 0 ? Number(limits.limit) : 500;
    const rows = songs
      .filter((s) => String(s.artist || UNKNOWN) === onlyArtist)
      .sort((x, y) => (y.listens || 0) - (x.listens || 0)
        || (y.count || 0) - (x.count || 0)
        || String(y.lastListenAt || y.lastAt || '').localeCompare(String(x.lastListenAt || x.lastAt || '')))
      .slice(0, cap)
      .map(trackView);
    return { ok: true, name: onlyArtist, total: rows.length, tracks: rows };
  }

  return {
    status: led.ok ? 'ok' : 'unavailable',
    error: led.ok ? '' : String(led.error || ''),
    totalRequests: songs.reduce((sum, s) => sum + s.count, 0),
    totalListens: listens.totalListens,
    totalListenSec: listens.totalSec,
    /* 4.0.43（用户口径 2026-12-26）：记忆页「播放记录」= 逐次播放流水账 ——
       一行一次起播（同一首播两次就是两行），最近的在前，只留 500 行。
       每行带出这首歌历史上的总次数（聚合表 listens，含 12-06 停写流水之前那段），
       所以「次数」会大于这首歌在列表里出现的行数，这是正常口径。 */
    plays: (() => {
      try {
        const byKey = new Map(songs.map((s) => [`${s.title}|${s.artist}`.toLowerCase(), s]));
        return playLogRecent(500).map((p) => {
          const hit = byKey.get(`${String(p.t || '').trim()}|${String(p.a || '').trim()}`.toLowerCase());
          return {
            at: String(p.at || ''),
            title: String(p.t || ''),
            artist: String(p.a || ''),
            client: String(p.client || ''),
            id: String(p.id || ''),
            sid: String(p.sid || ''),
            dur: Number(p.dur) || 0,
            listens: hit ? (Number(hit.listens) || 0) : 0,
          };
        });
      } catch { return []; }
    })(),
    listened: listens.exists === true,
    /* 4.0.18：首次升级正在重放老流水，前端要显示「正在整理历史记录」而不是空白榜单。 */
    migrating: listens.migrating === true,
    migrateProgress: listens.migrating ? listens.progress : null,
    storedTracks: songs.length,
    storedArtists: new Set(songs.map((s) => s.artist || '未知歌手')).size,
    limits,
    tracks,
    tracksByListen,
    artists,
    artistsByListen,
    ledgerUpdated: String(led.updated || ''),
    playerSource: playerNeeds(cfg || {}).source,
    at: Date.now(),
  };
}

/** 0.1.37：天气卡标题行那句摘要 —— **只要「当时」这一份实况**，未来两天不拼进来。 */
function weatherLiveSummary() {
  const w = peekWeather();
  if (!w || w.ok === false) {
    return { ok: false, text: String((w && w.error) || '还没查过'), at: 0 };
  }
  const n = w.now || {};
  const place = String((w.place && w.place.name) || '');
  const temp = n.temp == null || n.temp === '' ? '' : `${Math.round(Number(n.temp))}°C`;
  const text = [n.text || '', temp, place].filter(Boolean).join(' · ');
  const at = Number(w.at) || 0;
  return {
    ok: Boolean(text),
    text: text || '还没查过',
    at,
    // 给前端一个「几点几分」的现成串，别让它自己算时区
    time: at ? new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' }) : '',
    place,
  };
}

/** 上一轮快照看到的是哪首 —— 换歌时缓存里那句是上一次听的答案，不能拿来显示。 */
let lastNowKey = '';// 0.17.54：上一遍看到的「世代号」—— 换歌/重播都算新的一遍，卡②③④ 只在它变的时候重算
let lastGen = null;
/* 4.0.5：单独刷时长格子 —— 听歌流水读到哪个字节、每个格子最新秒数（按版本号补齐） */
let durDeltaOff = -1;
const durCells = new Map();
let durCellsVer = 0;

/** 此刻：在放什么 + 她怎么听这首 + 她喜不喜欢 + 想听清单。 */
/* 4.0.46：宿主面板和本地网页会同时每 3 秒轮询 now snapshot；两次都读 ctlState 很占 CPU。
   快照请求（fresh=false）复用 1.5 秒内的同一份结果，refresh 仍强制新鲜。 */
let nowSnapCache = { at: 0, data: null };
async function nowSnapshotCached(cfg, ctx) {
  const t = Date.now();
  if (nowSnapCache.data && t - nowSnapCache.at < 1500) return nowSnapCache.data;
  const data = await nowSnapshot(cfg, ctx, false);
  nowSnapCache = { at: Date.now(), data };
  return data;
}

async function nowSnapshot(cfg, ctx, fresh = true) {
  const c = cfg || {};
  const pid = String(c.playlist || '').trim();
  const needsNow = playerNeeds(c);
  /* 卡④ 评论跟**实际在放的这一首**走，而不是只看设置里选了哪个音源：
     MPV 队列里混着三家的歌，同一台 MPV 上一首网易云、下一首 QQ 很正常。
     0.2.71（用户口径）：QQ 的歌在 MPV 里播时，卡④ 必须去 QQ 评论区，
     不能再按配置里的网易云/酷狗走。 */
  let csrc = needsNow.source;
  let qqMid = '';
  /* 0.2.78：QQ 数字 songid —— 评论/留言数有它直查，省掉换算与搜索（用户口径「先用 ID 去查」）。 */
  let qqSid = '';
  /* 4.0.38：汽水的 trackId —— 卡④ 评论与卡② 留言数都靠它直查自己的评论区。
     优先取客户端状态里的 trackId（客户端档才给），退回 MPV 队列项里的 id。 */
  let qsSid = '';
  let qsTrackId = '';
  /* #93：本地文件没有源，卡④ 改走 localcomment（四源搜完再取）。 */
  let localNow = false;
  if (needsNow.backend === 'mpv') {
    const cur = mpvCurrent() || null;
    const curSrc = String((cur && cur.source) || '').trim().toLowerCase();
    if (curSrc === 'qq' || curSrc === 'kugou' || curSrc === 'netease' || curSrc === 'qishui') csrc = curSrc;
    /* 4.0.33：判据跟面板那个「MPV · 本地」标签同一个 —— 队列里这条 URL 是不是本机路径。
       （localFile 只有 playerctl 的输出里有，mpvio 的队列项没这个字段，照它判永远不成立。） */
    if (cur && isLocalPath(String(cur.url || ''))) {
      localNow = true;
      csrc = 'netease'; // 留言数/兜底用的占位，真正的源由 localcomment 搜出来
    }
    if (csrc === 'qq') {
      qqMid = String((cur && cur.songmid) || '');
      qqSid = /^\d{4,}$/.test(String((cur && cur.songid) || '')) ? String(cur.songid) : '';
    }
    /* 汽水：队列项的 id 就是 trackId（点歌时透传下来的 qsId）。 */
    if (csrc === 'qishui') {
      qsSid = String((cur && (cur.id || cur.qsId)) || '');
    }
  }
  const clientBackend = needsNow.id === 'netease-client';
  /* 0.2.58：`fresh` 终于接上了。前端 3 秒一轮的轮询走 snapshot（吃 track 5s / nowplaying 8s 缓存），
     只有面板「刷新」和用户动作后才传 true。原来这里写死 fresh: true，等于每 3 秒都把
     CDP → SMTC → 后台 PowerShell 那条 600ms 的链路完整跑一遍，此刻页一进去 CPU 就上去了。 */
  let now;
  let ctlNow;
  if (clientBackend) {
    now = await currentTrack({ cdpPort: c.cdpPort, fresh });
    /* 0.1.48：客户端后端的 ctlState 读的就是 currentTrack 给的这几个字段，照旧传进去。 */
    ctlNow = await ctlState(c, now).catch(() => null);
  } else {
    /* 0.2.58（实测 641~953ms → 14ms）：MPV / 酷狗 后端的歌名、歌手、在播状态 ctlState 一次全给
       （MPV 走管道 14ms）；再花 600ms 走 currentTrack（CDP → SMTC → 后台 PowerShell）纯属白做 ——
       那一趟本来也拿不到进度，还容易把别的会话的歌手借过来（0.2.16 的教训）。 */
    ctlNow = await ctlState(c).catch(() => null);
    now = { ok: !!(ctlNow && ctlNow.ok !== false), app: '', source: csrc };
  }
  /* 汽水的 trackId 到这里才能定（客户端状态优先，其次队列项 id）。 */
  qsTrackId = String((ctlNow && ctlNow.trackId) || qsSid || '');
  /* 0.17.39（用户口径）：来源开关选哪张卡，就只有哪张卡算数、有数据；
     另一张卡显示「已停用」。快照只向 active 那一路要数据，不 kick 另一路。 */
  const src = activeSource(c);
  const wxOn = src === 'weather';
  const wxSnap = wxOn ? peekWxReco(c) : { ok: false, reason: 'inactive', items: [], pool: [], at: 0 };
  let title = String(now.title || '');
  let artist = String(now.artist || '');
  let playing = now.playing === true;
  if (!clientBackend) {
    /* 非客户端后端：标题/歌手/在播状态一律以 ctlState 为准（MPV 的歌手只认 mpvio 落盘那份，
       绝不再从 SMTC 凑）；ctlState 失败就当没在放，不要拿上一首的字段凑数。 */
    const ok = !!(ctlNow && ctlNow.ok !== false);
    title = ok ? String(ctlNow.title || '').trim() : '';
    artist = ok ? String(ctlNow.artist || '').trim() : '';
    playing = !!(ok && ctlNow.playing === true);
  }

  /* 0.16.42：没在放歌时，卡②③④ 不该是三张空卡 —— 用户口径「第一次启动还是会出错」，
     说的就是重启后客户端没开、面板下面三张只剩「—」「还没说过」「没找到评论」，看着像坏了。
     做法：拿「今天听点什么」第一首当这次说的对象，只喂给这三张卡的内容；
     头部由前端按 playing=false 显示成「没在放」，另外用小字注明「先按《X》说」。
     设置页的 cardsPreview 关掉就退回原来的空状态。 */
  let preview = null;
  if (!playing) {
    /* 0.17.39：预览对象也跟来源走 —— 选了天气就别拿历史推荐第一首去喂这三张卡。 */
    const rec0 = wxOn ? wxSnap : (peekRecommend(c) || peekRecommendStale());
    const it0 = rec0 && Array.isArray(rec0.items) ? rec0.items[0] : null;
    if (it0 && it0.name && c.cardsPreview !== false) {
      preview = { title: String(it0.name), artist: String(it0.artist || '') };
      title = preview.title;
      artist = preview.artist;
    }
  }
  // 卡② 要用她的性格：从宿主 config.json 的 self-awareness.personaNote 读，读不到就退回无性格版
  const persona = readPersonaNote(ctx && ctx.botDir);

  /* 0.16.44（用户口径）：设置页一个总开关 + 卡②③④ 各一个勾。
     关掉的卡**真的不算**：不调模型、不拉评论、不写缓存，也不在到点后出声 ——
     面板上只留一行「这张卡在设置里关掉了」，四张卡的布局不动。
     默认全开；总开关关掉时三个单项一律无效（它们无法单独绕过总开关）。
     0.16.56：卡② 的勾拆成两段（sayHead / sayBody），两个都不勾就等于这张卡关掉。 */
  const cardsOn = c.cardsOn !== false;
  const cardHear = hearCardOn(c);

  /* 0.16.53：卡② 顶上那行「歌手《歌名》· 多少人…」。
     0.2.72（用户口径）：这行不再是「多少人喜欢」—— 酷狗换网页后收藏数查不到、
     网易云的红心数也读不到了，三家只剩评论接口还稳定给总数。所以统一成
     「多少条留言」：网易云 total / 酷狗 count / QQ TotalCmNum（= 页面「评论共 N 条」）/ 汽水 total。
     数字先读缓存，没有就让后台补一次（不 await，快照不能卡）。 */
  let liked = '';
  if (playing && title && likedRowOn(c)) {
    if (localNow) {
      /* 本地文件：评论与留言数都在 localcomment 那份缓存里，源是它搜出来随机的。 */
      const hit = peekLocalComment(title, artist);
      const n = localCommentTotal(title, artist);
      const lbl = commentCountLabel(n);
      if (lbl) liked = `${artist ? `${artist} ` : ''}《${title}》 · ${lbl}`;
      else if (!hit && !peekLocalCommentFail(title, artist)) {
        generateLocalComment({ cfg: c, title, artist, withPic: c.cardCommentPic === true }).catch(() => { /* 下次刷新再显示 */ });
      }
    } else {
      /* 4.0.38：汽水的 trackId 已在上面的 qsTrackId 里备好（客户端 trackId → 队列 id）。 */
      const n = peekCommentTotal(title, artist, csrc, qsTrackId);
      const lbl = commentCountLabel(n);
      if (lbl) liked = `${artist ? `${artist} ` : ''}《${title}》 · ${lbl}`;
      else if (csrc) {
        /* 网易云匿名搜歌基本搜不到原唱（《告白气球》只回翻唱版），有正在放的 songId 就一定带上。
           0.2.78：QQ 同理 —— 队列里带数字 songid 就直接查，没带才让 qqcomment 去换算/搜。
           4.0.38：汽水同理 —— 有 trackId 直查它自己的评论区，没有才回汽水搜索找同名。 */
        const sidNum = csrc === 'netease'
          ? String((ctlNow && ctlNow.trackId) || '')
          : (csrc === 'qq' ? qqSid : '');
        commentTotal({ title, artist, source: csrc, songmid: qqMid, songid: sidNum, trackId: qsTrackId }).catch(() => { /* 下次刷新再显示 */ });
      }
    }
  }

  /* 卡①、卡② 都是「换歌就重算，同一首才读缓存」。
     生成要几秒，绝对不能 await —— 快照卡住的话整个面板都不动了。 */
  let take = null;
  let takeState = 'no-playing';
  let like = null;
  let likeState = 'no-playing';
  let comment = null;
  let commentState = 'no-playing';
  let reply = null;
  let replyState = 'no-playing';
  /* 0.16.44（用户口径）：设置页一个总开关 + 卡②③④ 各一个勾。
     关掉的卡**真的不算**：不调模型、不拉评论、不写缓存，也不在到点后出声 ——
     面板上只留一行「这张卡在设置里关掉了」，四张卡的布局不动。
     默认全开；总开关关掉时三个单项一律无效（它们无法单独绕过总开关）。 */
  const cardFeel = cardsOn && c.cardFeel !== false;
  const cardComment = cardsOn && c.cardComment !== false;
  // 0.1.47 / 0.2.77（用户口径）：这个勾**只对酷狗生效** —— 选「酷狗客户端」或「MPV · 酷狗」时才起作用；
  // 网易云、QQ 一律不做带图过滤（QQ 热评几乎没有 Pic，一过滤就整条空白）。
  const commentPic = cardComment && c.cardCommentPic === true && csrc === 'kugou';
  if (title) {
    const k = `${title}|${artist}`.toLowerCase();
    // 0.17.54：世代号只认「采样器已经看到这首」的时候（标题一致），避免新歌刚切、
    // 采样器还没到，就拿上一遍的 gen 去比。
    const lt = lastTrack();
    const sameSeen = !!(lt && String(lt.title || '').trim() === title);
    const gen = sameSeen ? (Number(lt.gen) || 0) : null;
    const genChanged = gen != null && lastGen != null && gen !== lastGen;
    if (gen != null && lastGen == null) lastGen = gen;
    if (gen != null) lastGen = gen;
    const switched = k !== lastNowKey || genChanged;
    lastNowKey = k;
    const modelOk = hasModel(c);

    /* 她听这首歌时：两个勾各管一件事 —— 只关正文那一勾时，卡还在（顶上人数照显示） */
    if (!cardHear) {
      takeState = 'off';
    } else if (!takeBodyOn(c)) {
      takeState = 'body-off';
      take = null;
    } else if (!modelOk) {
      takeState = 'no-model';
      // 没模型也别把上一遍的旧句顶上来，那样看着像「这首歌也是这句」
    } else if (switched) {
      // 换歌：先显示「她在听…」，后台重算完下一轮刷新就是新答案
      takeState = 'pending';
      generateTake({
        title,
        artist,
        cdpPort: c.cdpPort,
        cfg: c,
        gen,
      }).catch(() => { /* 失败会自己落到负缓存，下次刷新显示原因 */ });
    } else {
      const hit = peekTake(title, artist, c, gen);
      if (hit) {
        take = hit;
        takeState = 'ready';
      } else {
        const failed = peekFail(title, artist);
        if (failed) {
          takeState = failed;
        } else {
          takeState = 'pending';
          generateTake({
            title,
            artist,
            cdpPort: c.cdpPort,
            cfg: c,
            gen,
          }).catch(() => { /* 失败会自己落到负缓存，下次刷新显示原因 */ });
        }
      }
    }

    /* 她的感觉 —— 换成另一首歌第一眼就该有东西看。
       池子里存着这首歌以前算过的几条（每条引的是不同的歌词句子），换歌时只做「抽签」，
       不花模型调用；池子空（这首歌第一次听）才现算两条。 */
    if (!cardFeel) {
      likeState = 'off';
    } else if (!modelOk) {
      likeState = 'no-model';
    } else if (switched) {
      const rotated = rotateLike(title, artist, c, gen);
      if (rotated) {
        like = rotated;
        likeState = 'ready';
      } else {
        likeState = 'pending';
        generateLike({
          title,
          artist,
          cdpPort: c.cdpPort,
          persona,
          cfg: c,
          gen,
        }).catch(() => { /* 失败会自己落到负缓存，下次刷新显示原因 */ });
      }
    } else {
      const hit = peekLike(title, artist, c, gen);
      if (hit) {
        like = hit;
        likeState = 'ready';
      } else {
        const failed = peekLikeFail(title, artist);
        if (failed) {
          likeState = failed;
        } else {
          likeState = 'pending';
          generateLike({
            title,
            artist,
            cdpPort: c.cdpPort,
            persona,
            cfg: c,
            gen,
          }).catch(() => { /* 失败会自己落到负缓存，下次刷新显示原因 */ });
        }
      }
    }

    /* 别人怎么说 —— 评论区热评，不需要模型，也不依赖客户端（纯 HTTP） */
    if (!cardComment) {
      commentState = 'off';
    } else if (localNow) {
      /* #93：本地文件 —— 多源搜完随机挑一家，评论正文与源一起缓存。 */
      const hit = peekLocalComment(title, artist, gen);
      if (hit) {
        comment = hit;
        commentState = 'ready';
      } else {
        const failed = peekLocalCommentFail(title, artist);
        if (failed) {
          commentState = failed;
        } else {
          commentState = 'pending';
          generateLocalComment({ cfg: c, title, artist, gen, withPic: c.cardCommentPic === true }).catch(() => { /* 失败会落到负缓存 */ });
        }
      }
    } else if (switched) {
      commentState = 'pending';
      generateComment({ title, artist, gen, source: csrc, withPic: commentPic, songmid: qqMid, songid: qqSid, trackId: qsTrackId }).catch(() => { /* 失败会落到负缓存 */ });
    } else {
      const hit = peekComment(title, artist, gen, csrc, commentPic, qsTrackId);
      if (hit) {
        comment = hit;
        commentState = 'ready';
      } else {
        const failed = peekCommentFail(title, artist, csrc, commentPic, qsTrackId);
        if (failed) {
          commentState = failed;
        } else {
          commentState = 'pending';
          generateComment({ title, artist, gen, source: csrc, withPic: commentPic, songmid: qqMid, songid: qqSid, trackId: qsTrackId }).catch(() => { /* 失败会落到负缓存 */ });
        }
      }
    }
    /* 她看完这条评论说几句 —— 评论先到手才能评价，所以总比卡④ 正文慢一拍。
       原文已经在上面整段引着，这里只出她自己的看法，不再替她复述一遍。 */
    if (!cardComment) {
      replyState = 'off';
    } else if (!modelOk) {
      /* 4.0.29：没模型就不评价。评论照取照显（卡④ 本来不依赖模型），
         但「她看完这条评论说几句」是模型生成，没模型时一次都不发。 */
      replyState = 'no-model';
    } else if (comment && comment.text) {
      const hitReply = peekReply(title, artist, c, comment.text, gen);
      if (hitReply) {
        reply = hitReply;
        replyState = 'ready';
      } else {
        replyState = 'pending';
        generateReply({
          title,
          artist,
          comment: comment.text,
          persona,
          cfg: c,
          gen,
        }).catch(() => { /* 失败会落到负缓存 */ });
      }
    } else if (commentState === 'pending') {
      replyState = 'pending';
    } else {
      // 评论都拿不到（没评论 / 接口挂），评价也就无从谈起
      replyState = commentState;
    }
  } else {
    // 没在放就忘掉上一首，免得下次播同一首时误判成「没换歌」
    lastNowKey = '';
  }

  /* 推荐卡「今天听点什么」—— 跟当前放的是哪首没关系，翻的是历史和每日推荐。
     30 分钟才重算一次，失败退避 20 分钟，别让面板每 3 秒去 spawn 一次子进程。 */
  let recommend = null;
  let recommendState = 'pending';
  let recommendError = '';
  if (!wxOn) {
    /* 4.0.29（用户口径）：没向量模型，这一路一次都不算 —— 推荐本来就是「历史向量 vs 候选池
       余弦相似度」，没向量模型必失败。以前没有模型也要每轮 spawn 一次子进程去试，
       在新机器上等于空转。旧结果照显，只是不再发起新的计算。 */
    if (!hasEmbed(c)) {
      const hit = peekRecommend(c);
      if (hit) {
        recommend = hit;
        recommendState = 'ready';
      } else {
        recommendState = 'no-embed';
      }
    } else {
      const hit = peekRecommend(c);
      if (hit) {
        recommend = hit;
        recommendState = 'ready';
      } else {
        const failed = peekRecommendFail(c);
        if (failed) {
          recommendState = failed.reason;
          recommendError = failed.error;
        } else {
          generateRecommend(c).catch(() => { /* 失败会落到负缓存 */ });
        }
      }
    }
  } else {
    // 0.17.39：另一张卡是当前来源 → 这一路彻底不算，卡片显示「已停用」。
    recommendState = 'inactive';
  }

  // 0.17.45（B2）：进程探测改成异步，先 await 一次再拼快照（30 秒缓存，不会每帧起进程）
  const clientRunning = await clientProcessRunning();

  /* 0.1.37（用户口径）：此刻页头部那一行控制条 —— 「现在放的是哪首、谁在控、能控什么」。
     MPV / 酷狗 各读自己那份；网易云客户端复用上面已拿到的 now，不重复起进程。
     失败不影响整页：给一个 ok:false 的壳，前端照旧画标题、控制条变灰。 */
  let playerCtl = null;
  if (!clientBackend) {
    /* 4.0.46：MPV / 酷狗 的 ctlState 上面已经取过一次（ctlNow），这里直接复用 ——
       网页「此刻」首屏不再串行再走一遍（实测能省 0.6~2 秒）。 */
    playerCtl = ctlNow || { ok: false, error: 'ctl-state-unavailable', playing: false, caps: {} };
  } else {
    try {
      playerCtl = await ctlState(c, { playing, title, artist });
    } catch (e) {
      playerCtl = { ok: false, error: String((e && e.message) || e), playing: false, caps: {} };
    }
  }
  /* 0.1.37（用户口径）：头部那行「现在放的是哪首」必须跟**当前播放器**一致 ——
     选了 MPV / 酷狗之后，网易云那边「上次放的是什么」不能拿来当门面。
     控制条里的 title/artist 就是从对应后端读的：MPV 读管道、酷狗读 SMTC。 */
  if (playerCtl && playerNeeds(c).id !== 'netease-client' && playerCtl.ok !== false) {
    playing = playerCtl.playing === true;
    if (playerCtl.title) {
      title = String(playerCtl.title);
      artist = String(playerCtl.artist || '');
    } else if (!playing) {
      title = '';
      artist = '';
    }
  }

  /* 0.2.100（用户口径）：「谁在出声」那一路整段拆了 —— 响应它的是这三十来行里的三层兜底。
     以前这里跑 ctlActual：对酷狗、QQ 各起一次 PowerShell 查 SMTC（530 + 606 毫秒**串行**，
     3 秒轮询会在 5 秒 TTL 到期时轮流穿透），换来的只有控制条上一行小字「实际在出声 · X」。
     用户口径：响不响音箱里听得见；只认当前后台选中的那个客户端，MPV 在响时他自己手动切过去。
     所以卡②③④ 的歌只认**当前后端**，按三层兜底取，越往下越便宜：
     ① 上面 ctlState 已经给了（MPV 走管道 ~20ms、客户端后端走 SMTC）；
     ② 它没给（管道这一拍不通、客户端还没回）→ 采集器 lastTrack()：
        同一个后端的上一拍（10 秒一次采），纯内存，0 毫秒；
     ③ 还没有、且当前后端不是 MPV → 读一次 MPV 落盘的当前曲目（同步读内存/文件，几毫秒）。
     都不行才回落到「今天听点什么」第一首（上面 preview 已经算好了）。 */
  let objFrom = '';
  if (!title) {
    const lt2 = lastTrack();
    if (lt2 && String(lt2.title || '').trim()) {
      title = String(lt2.title).trim();
      artist = String(lt2.artist || '');
      objFrom = 'sampler';
    }
  }
  if (!title && needsNow.backend !== 'mpv') {
    const curMpv = mpvCurrent() || null;
    if (curMpv && String(curMpv.title || '').trim()) {
      title = String(curMpv.title).trim();
      artist = String(curMpv.artist || '');
      objFrom = 'mpv';
    }
  }
  if (objFrom) {
    /* 认出了对象但没在放：把「先按《X》说」也指到这首 ——
       否则头部写「先按《推荐第一首》」，下面三张卡说的却是另一首。 */
    preview = { title, artist };
  }

  /* 0.1.19（007）：天气卡要显示「自动播放会放的那一首」——现在它是**下一句算出来的那首**。
     重算一次只要 20 毫秒（本轮 100 首向量早就在内存里），且结果按句子缓存，
     真递歌时用的就是同一份，不会再出现「预告 A、实际放 B」。 */
  let wxNext = null;
  if (wxOn) {
    const ch = peekChain() || {};
    const ex = [
      playing ? title : '',
      (ch.base && ch.base.name) || '',
      (ch.offer && ch.offer.name) || '',
      (ch.next && ch.next.name) || '',
    ].filter(Boolean);
    try {
      const p = await peekNextWx(cfg, { exclude: ex });
      if (p) wxNext = { name: p.name, artist: p.artist || '', id: p.id || '', cands: p.cands || [] };
    } catch { wxNext = null; }
  }

  /* 4.0.0（用户口径）：「此刻」页头部也要跟陪听记忆一样显示封面。
     地址来自 data/covers.json（点过的、补过的都有）；磁盘上已有的顺手标出来，
     前端就能直接读盘画上，不用等联网。 */
  const coverNow = title ? cachedCover(title, artist) : '';
  /* 2026-12-14（用户口径）：自动连播到的新歌常常「没封面要切页才出来」——
     因为补图只挂在「点歌」那条路上，MPV 自己往下放时没人去取。
     这里在快照里顺手补一次（异步、不阻塞、同曲 5 分钟内只补一次），
     下一轮 6 秒轮询就能从 covers.json 读到，不用用户切页。 */
  if (!coverNow && title) {
    const k = `${title}|${artist}`.toLowerCase();
    const at = nowCoverKick.get(k) || 0;
    if (Date.now() - at > 5 * 60 * 1000) {
      nowCoverKick.set(k, Date.now());
      if (nowCoverKick.size > 300) nowCoverKick.clear();
      const srcNow = String((playerCtl && playerCtl.trackSource) || '');
      void coverLookupTracks(cfg || {}, [{ title, artist, source: srcNow }], { limit: 1 }).catch(() => {});
    }
  }

  return {
    ok: now.ok !== false,
    playing,
    // 0.17.17（用户口径）：面板抬头写「{她的名字}此刻在陪听」——
    // 名字取宿主给的这个字段（重命名后立刻跟上），取不到才退回「她」。
    herName: String((ctx && ctx.botName) || '').trim(),
    title,
    artist,
    /* 4.0.0（用户口径）：此刻页头部也要跟陪听记忆一样显示封面。 */
    cover: coverNow,
    coverLocal: coverNow ? coverOnDisk(cfg || {}, coverNow) : false,
    /* 4.0.0（用户口径 2026-12-05）：这首**实际**是哪家的 —— 前端补图时就近这一家找，不跨家兜底。 */
    trackSource: String((playerCtl && playerCtl.trackSource) || ''),
    app: now.app || '',
    source: now.source || 'none',
    // 0.1.37：此刻页头部控制条（按钮能力 + 当前放的是什么 + 是哪个播放器在控）
    playerCtl,
    // 0.2.100：这一格保留成空数组（协议不破）—— 不再探「实际在出声」，前端那句小字自然不画
    playerActual: [],
    /** 0.17.39：当前推荐来源（history / weather），前端据此禁用另一张卡。 */
    recoSource: src,
    // 0.16.42：没在放歌时，这三张卡说的是哪一首（前端用它写「先按《X》说」）
    preview: preview ? { title: preview.title, artist: preview.artist } : null,
    // 0.16.53：卡② 顶上那行「歌手《歌名》· 100 多万人喜欢」；读不到就给空串，前端不显示
    liked,
    // 0.16.44：三张卡各自的开关状态（前端要把「关掉的那张」写清楚，而不是留一句怪话）
    cards: { on: cardsOn, hear: cardHear, feel: cardFeel, comment: cardComment },
    error: now.error || '',
    // 进度读不到 —— 网易云既不上报 SMTC 进度，页面里也没有播放条。
    // 这里如实给 null，不要编一个数字出来。
    posSec: null,
    durSec: null,
    take: take ? { text: take.text, songId: take.songId || '', at: take.at } : null,
    takeState,
    like: like ? { line: like.line, feel: like.feel, verdict: like.verdict, at: like.at, persona: !!like.persona } : null,
    likeState,
    // 失败时的原始错误（云端 401/402 这类），前端在 model-error 时显示成一行小字
    takeError: title ? peekFailError(title, artist) : '',
    likeError: title ? peekLikeFailError(title, artist) : '',
    comment: comment
      ? { text: comment.text, likes: comment.likes, nick: comment.nick, total: comment.total || 0, at: comment.at }
      : null,
    commentState,
    reply: reply ? { text: reply.text, at: reply.at } : null,
    replyState,
    replyError: title ? peekReplyFailError(title, artist) : '',
    recommend: recommend
      ? {
        items: (recommend.items || []).map((it) => ({
          name: it.name,
          artist: it.artist,
          album: it.album || '',
          // 第 104.4 / 111 节：id 必须透出去 —— 前端播放靠 item.songId || item.id，
          // 以前在这里被剥掉，推荐点播只能退化成「靠歌名搜」，也是 fastplay.log 里 id=EMPTY 的根子。
          id: it.id || '',
          songId: it.id || '',
          // 0.2.73：酷狗 hash+albumId、QQ songmid+mediaMid 以前全在这一层被剥掉，
          // 于是卡① 点歌白跑一次搜索（QQ 多 1~1.5 秒且可能挑错版本）。
          ...carryIds(it),
          carry: carryIds(it),
          durMs: Number(it.durMs) || 0,
          from: it.from || '',
          /* 4.0.33（用户口径）：榜名小格要按源上色，这里把源透出去（以前被剥掉，
             前端只能一律画成灰的） */
          source: it.source || '',
          basis: it.basis ? { title: it.basis.title, sim: Number(it.basis.sim) || 0 } : null,
        })),
        historyCount: Number(recommend.historyCount) || 0,
        candidateCount: Number(recommend.candidateCount) || 0,
        /* 4.0.33：整池属于哪家（兜底给榜名小格上色用） */
        source: recommend.source || '',
    poolSize: Number(recommend.poolSize) || 0,
        at: recommend.at,
        // 0.17.6：候选数据是什么时候从网易云拉下来的 —— 页面文案该显示这个，
        // 而不是「这批推荐什么时候算的」（重算会被打开页面/改勾/递歌触发，看着像打开时间）
        poolAt: Number(recommend.poolAt) || 0,
        dailyAt: Number(recommend.dailyAt) || 0,
      }
      : null,
    recommendState,
    recommendError,
    // 0.17.30：卡片5 —— 按天气挑的那几首（只取第一名那首是后端口径里的 TAKE=5 展示，
    // 首推仍是第一名；前端照卡①的版式画）
    // 0.17.43（B5）：pool（30 条接力顺位）只给服务端用，不进每帧快照 ——
    // 卡片只显示 2 条，每 3 秒回传 30 条纯浪费。
    wxReco: (() => {
      const { pool, ...pub } = wxSnap;
      return { ...pub, pool: [], next: wxNext };
    })(),
    // 0.17.39：当前来源（history / weather）—— 前端据此把另一张卡画成「已停用」
    // 她最近一次在安静时主动开的口（面板上显示成推荐卡下面的一行）
    idle: (() => {
      const it = peekIdle();
      if (!it) return null;
      // 「还在等他回应」只看有没有答过，不看时间 —— 他没点就说明人不在，一直挂着等（0.0.1.6.13）
      const ask = isIdleAsking();
      return {
        spoken: it.spoken,
        pick: it.pick ? { name: it.pick.name, artist: it.pick.artist || '', id: it.pick.id || '' } : null,
        at: it.at,
        asking: !!ask,
      };
    })(),
    // 已经安静多少秒（在放歌就是 0）—— 面板可以显示「还要多久她才会开口」
    idleSec: playing ? 0 : idleSecs(),
    // 网易云客户端在不在（0.0.1.6.34）。没开时她会「不开口、不接歌」，
    // 面板得说明这件事，否则用户看到的只是「怎么今天一句话都没有」。
    clientOpen: !!(lastAlive() && lastAlive().ok),
    // 0.16.42：进程在、只是没开调试端口时不能一口咬定「网易云没开」——用户截图那次的困惑就是这个
    clientRunning,
    /* 0.2.51（用户口径）：上面那两句提示只对「网易云客户端」这条路有意义。
       选了 MPV·网易云 / MPV·酷狗 / 酷狗客户端时，网易云窗口开没开跟她能不能放歌毫无关系，
       再挂一行「网易云没开」只会让人以为出故障了 —— 前端据此决定要不要显示。 */
    clientGate: playerNeeds(cfg || {}).needsNeteaseClient === true,
    // 「一直保持安静」（0.0.1.6.36）：她这会儿不主动开口，面板要写明，并且给一个「恢复」的入口
    quiet: peekQuiet(cfg),
    // 接力点歌：她递过来的下一首（播放中也会出现，这是它的主场景）
    chain: (() => {
      // 0.0.1.6.33：这块要跟「今天听点什么」走，不能一直挂着上一次真放歌时的旧歌
      // （用户实测《捕风》挂了一上午都没换）。0.16.58 起 syncOffer 只写 preview，
      // 不再冒充「接力进行中」，所以刷推荐也不会把接力状态洗掉。
      try {
        /* 0.17.39：预告（「我挑中了《X》」）必须来自**当前来源**。
           以前死取 peekRecommend：选了天气也会挂一首历史推荐的歌，
           于是面板说我挑中了 A、接力实际放的是 B。 */
        /* 0.16.61（用户第 12 条）：不能挂「正在放的」和「他刚点/她刚推的那首」。 */
        const st0 = peekChain() || {};
        const exclude = [
          playing ? title : '',
          (st0.base && st0.base.name) || '',
          // 第 147 节：已递出去（offer）/ 已挑好（next）的那首也要排掉，别让新预告正好挑成它
          (st0.offer && st0.offer.name) || '',
          (st0.next && st0.next.name) || '',
        ];
        /* 0.17.47：天气模式下「下一首」是**顺位第一首没被排除的**（见 pickWxSong），
           不是随机抽的。以前这里把 5 首全丢给 syncOffer 随机取，于是面板预告
           《冷夜》、实际会放《颜色》。现在只喂那一首。 */
        let rc;
        if (wxOn) {
          // 0.1.19（007）：天气这一路不再有「5 首候选」，预告就是下一句算出来的那一首
          rc = wxNext ? { at: wxSnap.at || 0, items: [wxNext] } : null;
        } else {
          rc = peekRecommend(cfg);
        }
        if (rc && Array.isArray(rc.items) && rc.items.length) {
          // 第 125 节：拿「这一批推荐」的时间戳当种子 —— 同一批挑到同一首
          syncOffer(rc.items, { exclude, seed: rc.at });
        }
      } catch { /* 面板换不动也不该影响别的 */ }
      const of = displayOffer();
      if (!of || !of.name) return null;
      const st = peekChain() || {};
      return {
        name: of.name,
        artist: of.artist || '',
        id: of.id || '',
        count: Number(st.count) || 0,
        // 0.16.58：不再有「最多 6 首」，所以不给 max
        at: of.at || st.at,
        // 这是推荐刷出来的预告（不是接力真递的那首）
        idle: of.kind === 'preview',
        // 这一轮从哪首开始接的、来源是什么（面板上用来显示「接力已开始／还没接」
        origin: st.origin || '',
        baseName: (st.base && st.base.name) || '',
      };
    })(),
    // 第 128 节：点了「换一批」之后还有几秒才挑（>0 时面板显示「正在为你挑选歌曲中…」）
    pickWaitLeft: Math.ceil(pickWaitLeft() / 1000),
    // 第 131 节（用户口径）：接力点歌那块**只有三种状态**，后端一次算完，前端照着投影文字，
    // 不再让前端拿一堆字段自己拼条件（拼错过两次：v99 没显示「挑选中」、手动切歌没显示「已停止」）。
    //
    //   picking → 「正在为你挑选歌曲中…」
    //   picked  → 「我挑中了《X》」
    //   stopped → 「接力点歌已停止」
    //
    // 判定顺序也是固定的：正在挑 > 挑出来了 > 已停止。谁在前谁说话，不会两头抢。
    //     判定本身在 `chain.js` 的 `chainStateOf()` 里（纯函数、可自测），这里只负责取数据。
    chainState: chainStateOf({
      chain: peekChain() || {},
      offer: displayOffer(),
      waitMs: pickWaitLeft(),
    }),
    // 0.16.58：这一轮接力是从哪首开始的（点中推荐那首之后，面板要立刻给一句提示，不出声）
    chainRound: (() => {
      const st = peekChain();
      if (!st || st.origin !== 'her-offer' || !st.base || !st.base.name) return null;
      return {
        baseName: st.base.name,
        count: Number(st.count) || 0,
        at: st.at,
      };
    })(),
    // 0.16.58：播报出去了却没放成的那首（面板要显眼地写出来，别只在语音里说一句）
    chainFail: (() => {
      const st = peekChain();
      if (!st || !st.fail || !st.fail.name) return null;
      if (Date.now() - Number(st.fail.at || 0) > 10 * 60 * 1000) return null;
      return String(st.fail.name);
    })(),
    wants: readWants(10),
    wantTotal: wantCount(),
    config: {
      playlistId: pid,
      playlistName: DEFAULT_PLAYLIST,
      port: Number((cfg && cfg.cdpPort) || 9229),
    },
    at: Date.now(),
  };
}

/**
 * 「点一下这首歌」的公共实现 —— 榜单面板和「此刻」页的推荐卡共用。
 * 实现搬到了 src\play.js（0.0.1.6.12：连播也要用它），这里只留个薄壳，
 * 走的是「用户自己点的」那条口径（进点歌次数）。
 *
 * 0.16.58 起这里还要判断**这一轮准不准接力**；0.16.62 起多传一个 `fromPanel`
 * （`'now'` 此刻页 / `'rank'` 点歌排名页）。
 *
 * **0.16.65 改了口径**：起点只看**从哪一页点的**，不再拿歌名去推荐清单里反查。
 *   - 1 号窗口（`now` 此刻页，就是推荐那一页）点的任何一首 → `'her-offer'`，
 *     立即立一轮，接力闸进入「装填中」，等这首真落到播放条上就开始盯进度；
 *   - 其他页（`'rank'` 等）→ `'user-ask'`，不接力、走默认歌单（默认歌单永不删）。
 * 反查靠不住：推荐清单每 30 分钟重算、面板每 3 秒同步，清单里一刷新就对不上了。
 * 目标歌单仍由 `fromPanel` + `chainPlaylist` 那个勾一起决定，规则收在 `src\recoPick.js`。
 */

/* 4.0.0（用户口径）：放歌出问题时给「文字 + 语音」，三家口径在这里统一。
   为什么放后端：人可能不在面板那一页，文字看不到，但语音是全局的。
   同一首歌同一种问题 30 秒内只念一次（连点几首不至于念个没完）。 */
const SPOKEN_AT = new Map();
const sayable = (s) => String(s || '')
  .replace(/[《》「」『』（）()【】\[\]·•]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function noticeOf(r, a) {
  if (!r) return null;
  const t0 = sayable(String((a && (a.title || a.name)) || r.title || '').trim());
  const st = String(r.state || '');
  /* 优先读 message —— 那是给人看的一句（酷狗/QQ 都会写「要单独购买 / VIP 到期」），
     error 往往是「取不到直链」这种接口话，念出来没用。 */
  const err = String(r.message || r.error || '').trim();
  if (r.needLogin) {
    /* 会员还有效却只给试听 = 票据失效（不是没会员）—— 把会员到期日念出来，别让人以为要续费。 */
    const ve = String(r.vipEnd || '').trim();
    /* 4.0.27（用户口径）：QQ 只给试听、但已经换到别的源整首放时，提示要两样都说 ——
       「会员登录已失效，请重新登录」+「已用其他源播放」，不能再说「只能放 60 秒试听」。 */
    const switched = String(r.switchedTo || '');
    const toCn = switched === 'mpv-kugou' ? '酷狗' : switched === 'mpv-netease' ? '网易云' : '';
    const tail = switched && r.ok !== false
      ? `，这首已用${toCn || '其他源'}整首播放`
      : `${t0 ? `，《${t0}》` : ''}只能放 60 秒试听 —— 到「模型 → QQ 音乐账号」点「登录并获取」重新登录一次`;
    return {
      key: 'qq-login',
      text: `QQ 音乐会员登录已失效，请重新登录${ve ? `（会员本身到 ${ve} 仍有效）` : ''}${tail}`,
      spoken: `QQ 音乐的登录状态过期了${ve ? `，会员本身到${ve}还有效` : ''}，你去重新登录一下就好。${switched && r.ok !== false ? `这首我先用${toCn || '别的源'}放整首了。` : ''}`,
    };
  }
  if (r.vipExpired || st === 'vipExpired' || st === 'need-vip') {
    return {
      key: 'vip',
      text: err || `《${t0}》要会员才能完整播放，只能试听 60 秒`,
      spoken: `${t0 || '这首歌'}要会员才能完整播放，现在只能试听。`,
    };
  }
  if (r.ok === false) {
    /* 链接取不到 / MPV 没放起来 / 后台通道出错：把原因念出来（太长的截一段） */
    const short = sayable(err.replace(/^《[^》]*》/, ''));
    return {
      key: 'fail',
      text: err || `《${t0}》没放起来`,
      spoken: short ? `${t0 || '这首'}没放起来。${short.slice(0, 40)}` : `${t0 || '这首'}没放起来。`,
    };
  }
  if (r.preview) {
    return {
      key: 'preview',
      text: `《${t0}》只拿到试听片段`,
      spoken: `${t0 || '这首'}只拿到试听片段。`,
    };
  }
  return null;
}

const playTrack = async (c, a, fromPanel, opts = {}) => {  /* 4.0.0：点歌时把封面地址记进 data/covers.json（歌名|歌手 → URL），
     之后播放条、队列、历史列表都能按这首歌找回图，不用再搜一次。
     同时把图下到本地（下载目录/封面）——「先看本地有没有，没有就去网上取回来」。
     coverMode：
       'sync'  —— 用户主动点歌（陪听记忆页），等图回来一起返回，播放条当场出图；
       'async' —— 推荐/接力/工具点歌，不拖慢播放，后台补图（补完下一次 tick 就有）。
     拿不到图不影响播放。 */
  const coverSync = opts && opts.coverMode === 'sync';
  const coverLater = async () => {
    const title = String((a && (a.title || a.name)) || '').trim();
    if (!title) return '';
    const artist = String((a && a.artist) || '').trim();
    const given = String((a && a.cover) || '').trim();
    if (given) {
      rememberCover(title, artist, given);
      return coverDataUrl(c, given);
    }
    const hit = cachedCover(title, artist);
    if (hit) return coverDataUrl(c, hit);
    /* 4.0.0（用户口径 2026-12-05）：哪家的歌就去哪家取图。
       音源只认 forceBackend（mpv-xxx）或本身就是 netease/kugou/qq 的 source；
       卡名 'reco' / 'wx' 不在其中，落到「没音源 → 网易云」的历史口径。 */
    const srcRaw = String((a && (a.forceBackend || a.source)) || '').replace(/^mpv-/, '').toLowerCase();
    const src = (srcRaw === 'netease' || srcRaw === 'kugou' || srcRaw === 'qq') ? srcRaw : '';
    const m = await coverLookupTracks(c, [{ title, artist, source: src }], { limit: 1 });
    return Object.values(m)[0] || '';
  };
  let coverOut = '';
  /* sync 的等到**播放已经发出去之后**再取图（见下面 return 前那一段），不能卡在播放前面 */
  if (!coverSync && a && (a.cover || a.title || a.name)) {
    void coverLater().catch(() => {});
  }
  try {
    // 0.16.65：起点只看「从哪一页点的」——用户 0.16.64 提的就这条：
    // 1 号窗口（此刻页 `now`，就是推荐那一页）点的歌 → 立刻立一轮 `her-offer`，
    // 接力闸随即进入「装填中」，等这首真的落到播放条上就开始盯进度，不用再读时间猜。
    // 其他页（点歌排名 `rank` 等）→ `user-ask`，不接力，走默认歌单。
    // 以前是拿歌名去推荐清单里反查 —— 反查靠不住：清单每 30 分钟重算，歌名还可能带后缀。
    const origin = fromPanel === 'now' ? 'her-offer' : 'user-ask';
    // 0.17.33：前端会把「这次点的是哪张卡」的 source 带上来（reco 卡① / wx 卡片5）。
    // 只决定这一轮播报垫什么；自动接力挑哪一路看设置里的 chainSource。
    // 0.17.43（A1）：这里仍要先立一轮 —— 快/慢路径 1.4~10 秒里播放条还是上一首，
    // 不先挂 pending 的话闸门会把它判成「他切歌了」。但**失败要回滚**（见下面）。
    markOrigin(origin, a && (a.title || a.name)
      ? {
        name: a.title || a.name, artist: a.artist || '',
        id: a.songId || a.id || '', hash: a.hash || '',
        albumId: a.albumId || '', mixSongId: a.mixSongId || '',
      }
      : null, a && a.source);
    // 0.17.43（A8）：面板点歌也是用户动作
    markUserAction('play', String((a && (a.title || a.name)) || '').slice(0, 80));
  } catch { /* 标记失败就当 user-ask，宁可不接也不乱接 */ }
  // 0.16.62：推荐页 + 勾着「接力点歌歌单」→ 目标歌单换成「AI 推荐歌单」（二选一，不叠加默认歌单）
  /* 0.17.44（用户口径）：**此刻页点的不算「用户点歌」** —— 那是接受她的推荐（和接力同性质），
     不进点歌次数、不进「我喜欢的音乐」；只有「点歌排名」页点击、或工具里用户明确点了歌名才记。 */
  /* 0.2.87：搜索页点歌只记播放 —— `noCount` 是那一页专用的内部开关，
     这里按 search 记账（playSong 见到 by='search' 就不进点歌账本）。
     4.0.0（用户口径 2026-12-05 改）：**搜索页手动点的歌现在两边都记**
     （听歌流水 + 点歌账本），前端那一页不再带 `noCount`；这个开关只剩
     AI「搜一下」替你挑的那两路在用（`pickSearchPlay` / `pickSearchPlayAll`），
     程序挑的不算你点的。 */
  const by = (a && a.noCount === true) ? 'search'
    : (fromPanel === 'now' ? 'auto' : 'user');
  const r = await playSong(applyPick(c, fromPanel), a, by);
  /* 0.2.60（A）：把「这首歌有多长」落盘。以前只有前端把 durationMs 画进当前页那一格，
     切页/重启就没了；流水又按「歌名+歌手」归一，两边歌手写法一变（吴琳珂Moske /
     吴琳珂（莫斯珂））就对不上。这里按音源各记一份，排名页缺哪列补哪列。 */
  if (r && r.ok && Number(r.durationMs) > 0) {
    const ds = String(r.durationSource || '').toLowerCase();
    const kind = ds === 'kugou' ? 'kugou' : ds === 'netease' ? 'netease' : ds === 'qq' ? 'qq' : '';
    const title = String((a && (a.title || a.name)) || '').trim();
    if (kind && title) {
      try {
        rememberTrackDur(kind, title, String((a && a.artist) || ''), Number(r.durationMs) / 1000, {
          id: (a && (a.songId || a.id)) || '',
        });
      } catch { /* 记不上不该影响这次播放的返回 */ }
    }
  }
  /* 0.17.43（A1）：点歌没成 → 把刚才立的那一轮收掉。
     以前失败也留着 `her-offer` + pending，面板就显示「接力从《X》开始」，
     而实际上什么都没放 —— 用户以为接力在跑，下一轮还会按错的前提接歌。 */
  if (!r || r.ok === false) {
    try {
      saveChain({ pending: null, next: null, nextAt: 0, offer: null, offeredBaseKey: '', fail: null });
      markClosed('play-failed');
    } catch { /* 收不掉也不影响这次返回 */ }
  }
  /* 播放已经发出去，这里再取图（用户主动点歌时才会等这一步，最多 ~1.5 秒） */
  if (coverSync && !coverOut && a && (a.cover || a.title || a.name)) {
    /* 4.0.46：封面只是回执里的附图，不能拖住“点歌已返回/已播放”的感觉；
       等最多 1.2 秒，慢的图继续在后台补，下一轮快照会读到。 */
    try {
      coverOut = await Promise.race([
        coverLater(),
        new Promise((resolve) => {
          const t = setTimeout(() => resolve(''), 1200);
          if (t.unref) t.unref();
        }),
      ]);
    } catch { /* 拿不到就首字 */ }
  }
  /* 4.0.0（用户口径）：放歌出错 / 只能试听 / 登录态失效时，**文字 + 语音**一起给。
     三家的口径统一在这里判：
       · needLogin（QQ 票据被拒）→ 让他去重新登录
       · vipExpired / need-vip（酷狗、QQ 会员档落试听）→ 说清只能试听
       · ok === false（链接取不到、MPV 没放起来、后台通道出问题）→ 把错误念出来
     前端拿 notice 弹一条 toast；这里同时念一句（没配 TTS 就只留文字）。
     同一首歌同一种问题 30 秒内只念一次，别连点几首就念个没完。 */
  let notice = null;
  try {
    notice = noticeOf(r, a);
    if (notice && notice.spoken) {
      const nk = `${notice.key}|${String((a && (a.title || a.name)) || '').trim()}`;
      const last = SPOKEN_AT.get(nk) || 0;
      if (Date.now() - last > 30000) {
        SPOKEN_AT.set(nk, Date.now());
        if (SPOKEN_AT.size > 200) SPOKEN_AT.clear();
        void (async () => {
          try {
            const m = await import('./speak.js');
            await m.speak({ text: notice.spoken, url: c.ttsUrl, engine: c.ttsEngine, voice: c.ttsVoice });
          } catch { /* 没配语音就只留文字 */ }
        })();
      }
    }
  } catch { notice = null; }
  if (coverOut || notice) {
    return { ...r, ...(coverOut ? { cover: coverOut } : {}), ...(notice ? { notice } : {}) };
  }
  return r;
};

export async function panelInvoke(cfg, panel, method, args, ctx, worldIn) {
  // 宿主协议要求 args 必须是 JSON 数组（传对象会被它直接拒掉：「args 必须是 JSON 数组」）。
  // 我们所有方法都只取一个参数对象，所以统一拿数组第 0 项；也兼容直接传对象的老调用。
  const list = Array.isArray(args) ? args : [args];
  const raw = list.length > 0 ? list[0] : undefined;
  const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const c = cfg || {};

  // 0.0.1.6.38：「先安静着」是临时开关 —— 他在面板上按任何东西都算「有动作」，
  // 就解除。轮询用的 snapshot / refresh 不算。
  if (panel === 'now' && method !== 'snapshot' && method !== 'refresh') {
    clearQuiet(`panel:${method}`);
    // 0.17.43（A8）：记一条面板动作（'panel' 不在拦截名单里，只记不改行为）
    markUserAction('panel', String(method || ''));
  }

  /* 封面取图**不分页**（4.0.0 用户口径：「此刻」页也要图，而且优先级最高）。
     以前只写在 rank 分支里，此刻页调过来会落到「now 没有 cover 这个方法」——
     图永远不显示（本轮就是这个）。priority=true 的那一路会插队，不等批量补图。 */
  if (method === 'cover') {
    const map = await coverBatch(c, (a && a.urls) || [], { priority: Boolean(a && a.priority) });
    const items = Array.isArray(a && a.items) ? a.items : [];
    const byKey = items.length ? await coverLookupTracks(c, items, { priority: Boolean(a && a.priority) }) : {};
    return { ok: true, map, byKey, dir: coversDirOf(c) };
  }
  /* 本地已有的图专用通道：只读磁盘上已经在的文件，不联网、不降速、不写失败记录 */
  if (method === 'coverLocal') {
    const map = await localCovers(c, (a && a.urls) || []);
    return { ok: true, map, dir: coversDirOf(c) };
  }
  /* 4.0.21：队列缺封面的后台补图 —— 前端打开队列时按 sig 记一次账、调一次，
     后端按歌名现搜（每源 600ms 限速，别跟播放抢），补到的写进 covers.json 并落盘。 */
  if (method === 'coverFill') {
    const items = (Array.isArray(a && a.items) ? a.items : []).slice(0, 40);
    const byKey = await coverLookupTracks(c, items, { limit: items.length || 12 });
    return { ok: true, byKey, dir: coversDirOf(c) };
  }
  /* 4.0.2（用户口径 2026-12-06）：歌手头像 —— 一个歌手只取一次，取到就记进
     data/artist-covers.json 并落到「封面」目录，以后走 coverLocal/cover 直接读盘。
     取不到的记 miss，之后再来问也立刻返回，不再联网。 */
  if (method === 'artistCover') {
    const items = (Array.isArray(a && a.items) ? a.items : [])
      .filter((x) => x && String(x.name || '').trim())
      .slice(0, 12);
    const r = await artistCoverLookup(c, items);
    return { ok: true, map: r.map, rec: r.rec };
  }

  /* 3.0.14（真凶）：下载这三个方法以前只写在 `panel === 'now'` 分支里。
     搜索页点「下载」时 panel 是 'search'，先走到上面 search 那段就被当成
     「search 没有 dlStart 这个方法」退回去了 —— 于是框弹出来、永远 0%、
     后台一行日志都没有（dlStart 根本没执行）。
     下载与当前在哪一页无关，放在所有 panel 分支之前统一处理。 */
  if (method === 'dlStart') {
    /* 2026-12-08（用户报障：记忆页那个下载图标点了没反应，日志里是「没有 id 也没有歌名」）：
       记忆页的下载图标 invoke 时本来就不带参数（它下的是**此刻正在放的这首**）——
       以前库里恰好有同名记录才蒙对，最近这次直接 abort。
       这里统一补一手：没给歌名就从 ctlState 读当前曲目（歌名/歌手/ID/hash/songmid 一并带上）。 */
    let args = a && typeof a === 'object' ? a : {};
    if (!String(args.title || args.name || '').trim() && !args.id && !args.songmid) {
      try {
        const st = await ctlState(c);
        if (st && String(st.title || '').trim()) {
          args = {
            title: String(st.title),
            artist: String(st.artist || ''),
            id: String(st.trackId || ''),
            hash: String(st.trackHash || ''),
            songmid: String(st.trackSongmid || ''),
            mediaMid: String(st.trackMediaMid || ''),
            source: String(st.trackSource || ''),
          };
        }
      } catch { /* 读不到就按原样走，让 dlStart 报它自己的错 */ }
    }
    return dlStart(c, args);
  }
  if (method === 'dlStatus') return dlStatus(c);
  if (method === 'dlOpen') return dlOpen(c);

  /* 0.2.91 / 0.2.96（用户口径）：AI「搜一下」选播的两个动作 —— 不属于任何一页。
     0.2.96 起面板不再弹浮层（他要 AI 直接在对话里给选项、不必开面板），
     所以 get / close 两个路由连同前端轮询一起删了；这里只留「放第几条 / 全放」。 */
  if (method === 'pickSearchPlay') {
    const src = String((a && a.src) || '');
    /* 点哪一栏就用哪一栏的后端：网易云→mpv-netease、酷狗→mpv-kugou、QQ→mpv-qq。 */
    const backend = src === 'qq' ? 'mpv-qq' : (src === 'kugou' ? 'mpv-kugou' : (src === 'qishui' ? 'mpv-qishui' : 'mpv-netease'));
    const one = {
      ...a,
      title: String((a && (a.name || a.title)) || ''),
      source: backend,
      forceBackend: backend,
      /* 4.0.27：AI 从搜索结果里替你挑的这一条也是具体一版 —— 本地同名文件别顶上来。 */
      localFile: false,
      noCount: true,
    };
    /* 2026-12-16：批量第二首起要真的 append 进队列。原来 enqueue 没往下传，
       每次 pickSearchPlay 都走 replace，几首连点会一路顶掉当前播放。 */
    /* 4.0.44（用户口径 2026-12-28「随机的时候插歌要插到随机后面，这几首播完才继续随机」）：
       批量入队要把「第几首」透给 mpvio 的 insertOffset，才会插在当前这首之后、
       按 1、2、3… 的顺序接着放；不透就落到队尾，随机模式里等于彻底听不到。 */
    const ins = Number(a && a.insertOffset) > 0 ? Math.round(Number(a.insertOffset)) : 0;
    const r = (a && a.enqueue === true)
      ? await playOnBackend(c, one, 'search', backend, { enqueue: true, ...(ins ? { insertOffset: ins } : {}) })
      : await playTrack(c, one, 'search');
    if (worldIn) worldIn._aiPick = null;
    return r;
  }
  /* 0.2.93：清单里 9 首全放 —— 第 1 首现在就放，其余按顺序 append 进 MPV 队列。
     9 首要挨个取直链，全部 await 完再返回会把面板 invoke 拖到超时，所以先返回、后台继续排。 */
  if (method === 'pickSearchPlayAll') {
    const p = worldIn && worldIn._aiPick;
    const items = (p && Array.isArray(p.items)) ? p.items.slice() : [];
    if (!items.length) return { ok: false, message: '这边还没有搜到的清单，先说要搜什么。' };
    const playOne = (it, i) => {
      const src = String(it.src || '');
      const backend = src === 'qq' ? 'mpv-qq' : (src === 'kugou' ? 'mpv-kugou' : (src === 'qishui' ? 'mpv-qishui' : 'mpv-netease'));
      return playTrack(c, {
        ...it,
        title: String(it.name || it.title || ''),
        source: backend,
        forceBackend: backend,
        localFile: false,
        noCount: true,
        enqueue: i > 0,
      }, 'search');
    };
    const first = await playOne(items[0], 0).catch((e) => ({ ok: false, message: String((e && e.message) || e) }));
    if (worldIn) worldIn._aiPick = null;
    if (!first || !first.ok) return { ok: false, message: (first && first.message) || '第一首没放成' };
    void (async () => {
      for (let i = 1; i < items.length; i += 1) {
        try { await playOne(items[i], i); } catch { /* 单条失败就跳过，别把后面的队列断掉 */ }
      }
    })();
    return {
      ok: true,
      count: items.length,
      message: `先放第 1 首《${items[0].name || ''}》，剩下 ${items.length - 1} 首正在按顺序排进 MPV 队列。`,
    };
  }

  if (panel === 'playlist') {
    /* 4.0.34（用户口径 2026-12-16）：网页版「歌单」页。
       四源搜歌单，点开看曲目，点某首按那一家的 ID 直放；「播放全部」第一首立刻起播，
       其余在后台按顺序 append 进队列，不把这次 invoke 挂十几秒。 */
    if (method === 'search') return searchPlaylists(c, { kw: a.kw, src: a.src, page: a.page });
    if (method === 'tracks') return playlistTracks(c, { src: a.src, id: a.id });
    /* 4.0.36：歌单页开页先问上次点开/播放的那张；点开和播放各记一次（AI 热门歌单在 tools.js 也记）。 */
    if (method === 'last') return { ok: true, last: readLastPlaylist() };
    if (method === 'remember') return { ok: true, last: rememberPlaylist(a) };
    if (method === 'page') return { ok: true, page: readPlaylistPage() };
    if (method === 'savePage') return { ok: true, page: savePlaylistPage(a) };
    if (method === 'play') return playTrack(c, a, panel, { coverMode: 'sync' });
    if (method === 'ctl') {
      const r = await ctlDo(c, String(a.action || ''), a);
      return { ...r, ctl: await ctlState(c) };
    }
    if (method === 'ctlState') return ctlState(c);
    /* 软件页签连不上外网封面：四宫格封面也走同一套 dataURL 代理 */
    if (method === 'coverData') {
      const urls = Array.isArray(a && a.urls) ? a.urls : [];
      const byUrl = await coverDataUrls(urls, { limit: Number(a && a.limit) || 40 });
      return { ok: true, byUrl };
    }
    if (method === 'hotPlay') {
      const query = String((a && a.query) || '抖音热歌');
      /* 4.0.38（用户口径）：不传 limit 就是整张歌单全部加进来。 */
      const limit = Number(a.limit) > 0 ? Math.max(1, Number(a.limit)) : Infinity;
      const src = String((a && a.src) || '').trim();
      /* 用户点名音源时只从该源挑歌单；没点名才走原来的会员/免费自动选源。 */
      const got = src
        ? await pickSrcPlaylist(c, { query, src, limit })
        : await pickHotPlaylist(c, { query, limit });
      if (!got || !got.ok) return { ok: false, message: (got && got.error) || '没挑到合适的热门歌单' };
      const out = {};
      const message = await startPlaylistPick(c, got, { out, strictSrc: Boolean(src) });
      const used = (out && out.used) || got;
      return {
        ok: true,
        message,
        src: used.src,
        playlistTitle: used.playlistTitle,
        total: used.total,
        count: (out && out.added) || used.songs.length,
        first: (out && out.firstTitle) || (used.songs[0] && used.songs[0].name),
      };
    }
    if (method === 'artistPlay') {
      const artist = String((a && a.artist) || '').trim();
      if (!artist) return { ok: false, message: '没给歌手名' };
      const src = String((a && a.src) || '').trim();
      const got = await pickArtistPlaylist(c, {
        artist,
        /* 4.0.38（用户口径）：不传 limit 就是整张歌单全部加进来。 */
        limit: Number(a.limit) > 0 ? Math.max(1, Number(a.limit)) : Infinity,
        startSong: String((a && a.startSong) || '').trim(),
        src,
      });
      if (!got || !got.ok) return { ok: false, message: (got && got.error) || '没挑到合适的歌手歌单' };
      const out = {};
      const message = await startPlaylistPick(c, got, { out, strictSrc: Boolean(src) });
      const used = (out && out.used) || got;
      return {
        ok: true,
        message,
        src: used.src,
        playlistTitle: used.playlistTitle,
        total: used.total,
        count: (out && out.added) || used.songs.length,
        first: (out && out.firstTitle) || (used.songs[0] && used.songs[0].name),
      };
    }
    if (method === 'playAll') {
      const src = String(a.src || '');
      const got = await playlistTracks(c, { src, id: a.id });
      if (!got || got.ok === false) return { ok: false, message: (got && got.error) || '这个歌单没取到曲目' };
      /* 4.0.38（用户口径 2026-12-21）：歌单有多少首就加多少首 —— 队列里只有元数据，
         几百上千首也就几十 KB，不做 500 封顶。只有显式传 limit 时才按它截。 */
      const cap = Number(a.limit) > 0 ? Math.max(1, Number(a.limit)) : Infinity;
      const list = (got.list || []).filter((x) => x && (x.name || x.title)).slice(0, cap);
      if (!list.length) return { ok: false, message: '这个歌单是空的' };

      const oneOf = (item) => trackPlayArgs(item, src);
      /* 4.0.38（用户口径 2026-12-21）：播放全部不再逐首预取链。
         一次把整单元数据灌进队列（不取链、不碰 MPV），第 1 首现取链起播，
         之后每次切歌由 mpvio 的 ensureNext 只补「下一首」—— 取链全在后台静默；
         某首解析失败就从队列里删掉、接着投下一首。单首点播仍现取链，不变。 */
      const items = list.map((item) => {
        const one = oneOf(item);
        return {
          title: one.title || one.name || '',
          artist: one.artist || '',
          source: src,
          id: one.id || one.qsId || '',
          hash: one.hash || '',
          albumId: one.albumId || '',
          mixSongId: one.mixSongId || '',
          songmid: one.songmid || '',
          mediaMid: one.mediaMid || '',
          songid: one.songId || '',
        };
      });
      /* 4.0.38（用户口径 2026-12-21）：加歌单时先看一眼播放模式 ——
         随机模式把这批歌先洗成随机顺序再排进队列；顺序 / 循环 / 单曲按原顺序一口气排。 */
      if (items.length > 1) closeChainForBatch(items[0]);
      const shuffled = mpvCurrentMode() === 'shuffle';
      const filled = mpvResetQueue(items, { shuffleOrder: shuffled });      const total = (filled && filled.count) || items.length;
      /* 随机模式下队列已经被打乱 —— 起播的第 1 首要从实际队列里取，不能用原歌单第 1 首。 */
      const firstTitle = (filled && filled.first) || (items[0] && items[0].title) || '';
      const first = await mpvPlayAt(0);
      if (!first || first.ok === false) {
        return {
          ok: false,
          message: `已排好 ${total} 首，但第 1 首没放成：${(first && (first.error || first.reason)) || '取不到直链'}`,
        };
      }
      return {
        ok: true,
        count: total,
        shuffled: Boolean(filled && filled.shuffled),
        first: firstTitle,
        message: shuffled
          ? `已按随机顺序排好 ${total} 首，正在放《${firstTitle}》，其余边播边取链。`
          : `已排好 ${total} 首，正在放第 1 首《${firstTitle}》，其余边播边取链。`,
      };
    }
    return { ok: false, error: `playlist 没有 ${String(method)} 这个方法` };
  }

  if (panel === 'search') {
    /* 0.2.87（用户口径）：「听歌排名」后面那页「音乐搜索」。
       三家并行搜、各成一栏；排序与字段归一化都在 searchpanel 里，这里只做路由。 */
    /* 点行就播：和「听歌排名」同一条路（playTrack），前端带的是那一栏自己的 source。 */
    if (method === 'play') return playTrack(c, a, panel);
    if (method === 'query') {
      /* 0.2.90：前端一栏一发（带 src），谁先回来谁先画；不带 src 时仍走三家合搜（兼容旧调用）。 */
      if (a && a.src) return searchOne(c, { kw: a.kw, page: a.page, src: a.src });
      return searchAll(c, { kw: a.kw, page: a.page });
    }
    /* 2026-12-06（用户口径）：「全网搜索点下去放不了，就要说清是哪个源没给，并当场停住」——
       停住和 1.6 秒核对都要读播放器，所以 ctl / ctlState 在这里也开一条。
       以前只有 rank 有这两个方法，搜索页调过来直接「search 没有 ctl 这个方法」，停不了。 */
    if (method === 'ctl') {
      const r = await ctlDo(c, String(a.action || ''), a);
      return { ...r, ctl: await ctlState(c) };
    }
    if (method === 'ctlState') {
      const st = await ctlState(c);
      try {
        if (st && st.title && !st.cover) st.cover = cachedCover(st.title, st.artist);
      } catch { /* 补不上就用首字 */ }
      return st;
    }
    /* 2026-12-09（用户口径）：排行榜页顶栏「播放全部」——整榜从第一首开始放，其余排队 */
    if (method === 'boardPlayAll') return rankBoardPlayAll(c, a);
    if (method === 'history' || method === 'snapshot') return { list: historyOf(c) };
    if (method === 'histPush') return { list: pushHistory(c, a.kw, ctx && ctx.persist) };
    if (method === 'histClear') return { list: clearHistory(c, ctx && ctx.persist) };
    /* 4.0.23（用户口径）：音乐搜索页照「陪听记忆」那套布局重做，主作用是看榜。
       catalog 给前端左栏的榜目录（三家的分组 + 榜名 + id），board 按 id 现取一个榜。 */
    /* 4.0.23（用户口径）：榜单快照 —— 全部榜每小时一轮，盘上按四段留存（今日 24 时版 / 近 7 日 / 上周 7 日 / 更早每周 4 版） */
    if (method === 'chartSnapStatus') {
      return { ok: true, ...snapStatus() };
    }
    if (method === 'chartSnapRun') {
      /* 立刻跑一轮（后台跑，别把这次调用挂几分钟）；返回「已开始」 */
      void snapshotAllCharts({ force: true }).catch(() => {});
      return { ok: true, started: true };
    }
    if (method === 'chartCompare') {
      const src = String((a && a.source) || '') || chartSourceOf(c);
      const id = String((a && a.id) || '').trim();
      if (!id) return { ok: false, error: '没给榜 id' };
      return compareSnap(src, id);
    }
    /* 4.0.24（用户口径 2026-12-10）：跨平台变化。
       kind = crossUp（两平台以上同升）/ risers（今日涨幅，按榜长归一化）/
              newSongs（昨天不在、今天进前排）/ steady（还可以听）/ all（四类都给）
       数据是同步轮结束时算好的 data\crossup.json，这里只读，不再重复算。 */
    if (method === 'crossUp') {
      const kind = String((a && a.kind) || 'all');
      const limit = Number((a && a.limit) || 16);
      /* win = h / day / week：面板上「小时 / 日 / 周」三个标签，默认日窗 */
      const win = String((a && a.win) || 'day');
      return { ok: true, ...digestView(kind, limit, win) };
    }
    if (method === 'crossUpRun') {
      /* 手动重算一次（改权重后自测用） */
      const d = recomputeDigest();
      return { ok: true, at: d.at, ms: d.ms, counts: d.counts };
    }
    if (method === 'crossUpAt') {
      const d = readDigest();
      /* counts 现在是三窗各自的；顶层给「日」窗那份，另附 all 让网页切标签时有数可标 */
      const dayCounts = (d.counts && d.counts.day) || d.counts || {};
      return {
        ok: true,
        at: d.at,
        ms: d.ms,
        boards: d.boards,
        tracks: d.tracks,
        songs: d.songs,
        counts: dayCounts,
        countsAll: d.counts || {},
      };
    }
    if (method === 'chartCatalog') {
      /* 4.0.23：目录照 go-music-dl 走三家的实时接口（带封面 / 更新周期 / 曲目数），
         拿不到才退回静态目录（charts.js 等）。三家各自独立，谁也不拖累谁。 */
      const rec = await chartCatalogLive({ force: Boolean(a && a.force) });
      return {
        ok: true,
        at: Number(rec.at || 0),
        sources: (rec.sources || []).map((s) => ({
          key: s.key,
          label: s.label,
          live: Boolean(s.live),
          error: String(s.error || ''),
          groups: s.groups || [],
        })),
        defaults: {
          netease: chartIdsOf(c),
          kugou: chartIdsOf(c),
          qq: chartIdsOf(c),
        },
        current: chartSourceOf(c),
      };
    }
    if (method === 'chartBoard') {
      /* 4.0.23（用户口径）：这一页照 go-music-dl —— 榜、歌、封面全部现取，
         封面只给 CDN 直链，由浏览器自己加载（不做本地封面缓存/匹配）。
         数据源改成 chartsnap 的小时快照：盘上有新鲜的直接用，没有就当场取一次。 */
      const src = String((a && a.source) || '') || chartSourceOf(c);
      const ids = Array.isArray(a && a.ids) && a.ids.length ? a.ids.map(String) : [];
      const id = String((a && a.id) || '').trim();
      const list = ids.length ? ids : (id ? [id] : []);
      if (!list.length) return { ok: false, error: '没给榜 id' };
      const cat = await chartCatalogLive({});
      const catSrc = (cat.sources || []).find((s) => s.key === src);
      const infoOf = (bid) => {
        for (const g of ((catSrc && catSrc.groups) || [])) {
          const hit = (g.items || []).find((it) => String(it.id) === String(bid));
          if (hit) return hit;
        }
        return null;
      };
      const force = Boolean(a && a.force);
      const boards = [];
      const songs = [];
      let err = '';
      for (const bid of list) {
        const info = infoOf(bid) || {};
        const board = { id: bid, name: info.name || '', cover: info.cover || '', freq: info.freq || '', count: Number(info.count) || 0 };
        try {
          const snap = await ensureSnap(src, board, { force });
          const items = (snap && snap.items) || [];
          /* 三列名次（用户口径 2026-12-09）：上一小时 / 昨天 / 上周同一天，各自一条基线；
             缺哪段就留 0，前端显示「—」 */
          const cmp = compareSnap(src, bid);
          const cmap = new Map();
          if (cmp && cmp.ok && Array.isArray(cmp.rows)) for (const r of cmp.rows) cmap.set(String(r.id), r);
          for (const x of items) {
            const c0 = cmap.get(String(x.i)) || {};
            songs.push({
              id: x.i,
              name: x.n,
              artist: x.a,
              album: x.al || '',
              durMs: x.d,
              cover: x.c,
              vip: Number(x.v) || 0,
              extra: (x.x && typeof x.x === 'object') ? x.x : {},
              rank: x.r,
              rankOf: Number(snap.of) || 0,
              prevRank: Number(c0.prevRank) || 0,
              prev2Rank: Number(c0.prev2Rank) || 0,
              firstRank: Number(c0.firstRank) || 0,
              rank6h: Number(c0.rank6h) || 0,
              rank6hAt: Number(c0.rank6hAt) || 0,
              dayRank: Number(c0.dayRank) || 0,
              weekRank: Number(c0.weekRank) || 0,
              rankState: String(c0.state || 'unknown'),
              board: board.name,
            });
          }
          boards.push({
            id: bid,
            name: board.name,
            count: items.length,
            cover: board.cover,
            freq: board.freq,
            total: Number(info.count) || 0,
            play: Number(info.play) || 0,
            group: String(info.group || ''),
            at: Number((snap && snap.at) || 0),
          });
        } catch (e) {
          err = String((e && e.message) || e);
        }
      }
      return {
        ok: Boolean(songs.length),
        source: src,
        sourceLabel: (catSrc && catSrc.label) || src,
        at: boards.length ? Number(boards[0].at || 0) : 0,
        updateTime: 0,
        stale: false,
        fallback: false,
        error: err,
        boards,
        songs,
      };
    }
    /* 4.0.23（用户口径 2026-12-09）：软件里的页签连不上外网图 —— 这些行只给 dataURL。
       · coverData：给一批 CDN 地址，后端并发 4 现取、转 dataURL 回（一屏 40 张）
       · catCoverData：左栏榜封面早就存本地了，直接读盘转 dataURL              */
    if (method === 'coverData') {
      const urls = Array.isArray(a && a.urls) ? a.urls : [];
      const byUrl = await coverDataUrls(urls, { limit: Number(a && a.limit) || 40 });
      return { ok: true, byUrl };
    }
    if (method === 'catCoverData') {
      const src = String((a && a.source) || 'netease');
      const ids = (Array.isArray(a && a.ids) ? a.ids : []).map(String).slice(0, 80);
      const byKey = {};
      for (const id of ids) {
        const d = catCoverDataUrl(src, id);
        if (d) byKey[`${src}|${id}`] = d;
      }
      return { ok: true, byKey };
    }
    return { error: `search 没有 ${method} 这个方法` };
  }

  if (panel === 'rank') {
    /* 4.0.11（用户口径 2026-12-06）：时间格子的秒数改从聚合表读（durByClient），
       不再读 listening.jsonl —— 表里每个源已经带好「歌曲时长 + at + 自己的 ID」。
       版本号照旧：值变了才 +1，前端带 since 来做增量补齐。 */
    if (method === 'durDelta') {
      const listens = await readListens();
      for (const it of (listens.items || [])) {
        for (const [kind, d] of Object.entries(it.durByClient || {})) {
          const dur = Math.round(Number(d && d.sec) || 0);
          if (!(dur > 0) || !kind) continue;
          const key = `${kind}|${String(it.title || '').trim().toLowerCase()}|${String(it.artist || '').trim().toLowerCase()}`;
          const prev = durCells.get(key);
          if (prev && prev.sec === dur) continue;
          durCellsVer++;
          durCells.set(key, { sec: dur, ver: durCellsVer });
        }
      }
      const a0 = (args && args[0]) || {};
      const since = Number(a0.since) || 0;
      const changes = [];
      for (const [k, v] of durCells) if (v.ver > since) changes.push({ k, sec: v.sec });
      const probe = a0.probe;
      if (probe) {
        try {
          event('panel.durs', { v: durCellsVer, since, changes: changes.length, roff: durDeltaOff, ...probe });
        } catch { /* 记不上不影响刷新 */ }
      }
      return { v: durCellsVer, changes };
    }
    /* 4.0.41（用户口径 2026-12-25）：全库 ID 核对整块下线 —— 起播前的闸1（形状归源）+
       settleSourceKey（本源核名 + 回填）已经覆盖判错，全库巡检既占资源又抓不住新问题。
       dbverify.js 已删；这里原来那条 dbCheck 路由一并去掉。 */
    if (method === 'artistTracks') {
      /* 4.0.7：歌手详情走全量曲库，跟歌手卡上的「N 首」同口径 —— 不再受前端 300 行截断影响。 */
      return rankSnapshot({ onlyArtist: String(a.name || ''), limit: Number(a.limit) || 500 }, c);
    }
    if (method === 'snapshot') {
      return rankSnapshot({
        rankTracks: Number(a.rankTracks) > 0 ? Number(a.rankTracks) : 100,
        rankArtists: Number(a.rankArtists) > 0 ? Number(a.rankArtists) : 30,
      }, c);
    }
    // 榜单上点歌名就播那一首 —— 实现见 playTrack()，跟「此刻」页的推荐卡是同一套。
    // 用户主动点，等封面一起回来（本地命中就秒回），播放条当场出图。
    if (method === 'play') return playTrack(c, a, panel, { coverMode: 'sync' });
    // 点歌手名 → 这个歌手已经记录过的全部曲目与数量。
    if (method === 'artist') return rankArtistTracks(a.artist);
    // 展开框旁边「播放全部」：按当前列表顺序整批入队。
    if (method === 'artistPlayAll') return rankArtistPlayAll(c, a.artist);
    /* 4.0.0（用户口径）：「陪听记忆」页搬成 QQ 那套布局后，多出三样东西——
       本地和下载（扫下载目录）、底部播放条的控制、搜索切「全网」时借用搜索页的后端。 */
    if (method === 'ctl') {
      const r = await ctlDo(c, String(a.action || ''), a);
      return { ...r, ctl: await ctlState(c) };
    }
    /* 顺手补封面：播放条、队列、历史列表都按 歌名|歌手 从 data/covers.json 回查，
       点过一次的歌以后都有图；查不到就留空，前端显示首字。 */
    if (method === 'ctlState') {
      const st = await ctlState(c);
      try {
        if (st && st.title && !st.cover) st.cover = cachedCover(st.title, st.artist);
        if (st && Array.isArray(st.queue)) {
          for (const x of st.queue) if (x && !x.cover) x.cover = cachedCover(x.title, x.artist);
        }
        /* 4.0.43c（用户口径 2026-12-26）：把流水的版本号搭在 3 秒一跳的 ctlState 上 ——
           前端只要看到它变了就说明「流水又多了一条」，直接重取快照，不再靠切歌去猜动作。 */
        if (st) st.playVer = playLogVer();
      } catch { /* 补不上就用首字 */ }
      return st;
    }
    if (method === 'local') return rankLocalFiles(c);
    if (method === 'playLocal') return rankPlayLocal(c, a);
    if (method === 'netQuery') {
      if (a && a.src) return searchOne(c, { kw: a.kw, page: a.page, src: a.src });
      return searchAll(c, { kw: a.kw, page: a.page });
    }
    /* 4.0.38：四源并搜 + 陪听自己挑版本 —— AI/技能只说「歌名 + 歌手 + 原话」，
       挑哪条、为什么、有没有这个版本，都在这里定，返回 pick/queue/message。 */
    if (method === 'pickSong') {
      const S = (v) => (v === undefined || v === null ? '' : String(v));
      const t = S(a && a.text);
      const kw = parseWant(S((a && a.kw) || (a && a.name) || t)).clean;
      if (!kw) return { ok: false, error: '先给歌名' };
      /* 4.0.38（用户口径）：点歌最多等四源 1 秒，慢的那家（通常汽水）不等了直接出结果。 */
      const r = await searchAll(c, { kw, capMs: 1000 });
      const res = pickSongs(r && r.cols, {
        name: kw,
        artist: S(a && a.artist),
        text: t,
        lang: S(a && a.lang),
        form: S(a && a.form),
      });
      return { ...res, kw };
    }
    /* 封面相关的 cover / coverLocal 已经提到所有 panel 分支之前统一处理
       （此刻页也要图，写在 rank 里它调不到 —— 那就是「此刻页没图」的真凶）。 */
    return { error: `rank 没有 ${method} 这个方法` };
  }

  // 「模型」页签：本机 / 云端开关、云端地址、Key（密文）、模型清单。
  // 为什么单独做一页，见 src/cloudpanel.js 开头那段。
  if (panel === 'model') {
    /* 0.1.36：这一页多了「播放器」卡（在酷狗卡上方），快照里带一份它要的东西 ——
       四种落法、榜单目录、已勾的榜、以及哪几张卡该变灰。 */
    if (method === 'snapshot') {
      return {
        ...cloudPanelSnapshot(c),
        about: aboutInfo(ctx),
        weather: weatherSnapshot(c),
        // 0.1.37（用户口径）：天气卡收起时要在标题行显示「当时」那份实况 ——
        // 只读缓存，不抓远端；前端只取 now 那一组，未来两天不往摘要上拼。
        weatherLive: weatherLiveSummary(),
        player: playerSnapshot(c),
        // 4.0.20：歌词窗 —— 天气卡下面那一张要的当前值（配置 / 进程在不在 / 几何记忆）
        lyric: lyricSnapshot(),
      };
    }
    /* 4.0.20：歌词窗四件事 —— 存设置、起、停、试一句。
       设置写进 data/lyricwin.json（不是宿主 config）：窗口进程 200ms 轮询热重载，
       所以勾一下不重启就能看到效果。 */
    if (method === 'lyricSet') return lyricSet(a && a.patch ? a.patch : a);
    if (method === 'lyricStart') return lyricStart();
    if (method === 'lyricStop') return lyricStop();
    if (method === 'lyricPreview') return lyricPreview(a && a.text, a && a.next, a && a.ai);
    if (method === 'lyricSource') return lyricSource(a && a.source);
    if (method === 'lyricText') return lyricText(a && a.lyric, a && a.next, a && a.ai);
    if (method === 'lyricHide') return lyricHide();
    /* 4.0.30：汽水账号卡 —— 读客户端/登录态，音质档存 qishuiTier。 */
    if (method === 'qishuiCard') {
      const qs = await import('./qishui.js');
      const s = await qs.qishuiSnapshot();
      return { ...s, ok: true, tier: String(c.qishuiTier || 'auto') };
    }
    if (method === 'qishuiOpen') {
      const qs = await import('./qishui.js');
      return qs.openClient();
    }
    if (method === 'qishuiSet') {
      const tier = String((a && a.tier) || 'auto');
      settingsSet(ctx, c, { qishuiTier: tier });
      const qs = await import('./qishui.js');
      const s = await qs.qishuiSnapshot();
      return { ...s, ok: true, saved: true, tier };
    }
    if (method === 'lyricSnapshot') return lyricSnapshot();
    /* 跟随宿主题：面板要「看到颜色再挑」，所以把当前主题的两套色板整包给前端。 */
    if (method === 'lyricThemePalette') return lyricThemePalette();
    if (method === 'playerSet') {
      const r = playerSet(ctx, c, a);
      if (r && r.ok) {
        /* 用户自己换了播放器 —— 撤掉榜单/搜索点的临时 MPV 接管，状态栏回到设置里那一档。 */
        clearActiveBackend();
        /* 0.1.40（用户口径）：换播放器/音源后卡① 和卡片5 要立即重新读，不能沿用旧一批。
           ① 推荐：作废缓存，当前来源是历史就立刻重算；
           ⑤ 天气：清掉内存里的上一轮 + 换池文件，当前来源是天气就立刻开新一轮。
           另一路保持「已停用」，但缓存也作废，切回来时一定重读。 */
        invalidateRecommend();
        resetWxReco(c);
        if (isWeatherActive(c)) void refreshWxReco(c, { explicit: true }).catch(() => { /* 失败落 state.error */ });
        else if (isHistoryActive(c)) void generateRecommend(c).catch(() => { /* 失败落到负缓存 */ });
        // 换后端 = 换读取源：先把旧段结算关掉，再按新配置开采样
        stopSampler().then(() => startSampler({ cdpPort: c.cdpPort, cfg: c })).catch(() => { /* 起不来下次启动会开 */ });
      }
      return r;
    }
    if (method === 'playerCharts') {
      const r = playerSetCharts(ctx, c, a);
      if (r && r.ok) {
        /* 0.2.2（用户口径）：改了榜就当场作废旧候选，不能等 3 小时。
           推荐缓存和天气池都作废；当前哪一路在用就立刻重算。 */
        invalidateRecommend();
        resetWxReco(c);
        if (isWeatherActive(c)) void refreshWxReco(c, { explicit: true }).catch(() => { /* 失败落 state.error */ });
        else if (isHistoryActive(c)) void generateRecommend(c).catch(() => { /* 失败落到负缓存 */ });
      }
      return r;
    }
    /* 4.0.27（用户口径 2026-12-12）：歌单选择下面那行 ——
       「全部向量化」= 把盘上所有榜的歌一次补成向量（后台跑、这里立刻返回进度），
       同时把这个选择记下来：以后每轮取榜完自动补全部差额。
       `vecAutoAll` 只改开关，不触发任务（用来关掉自动补）。 */
    if (method === 'vecWarmAll' || method === 'vecAutoAll') {
      const vecwarm = await import('./vecwarm.js');
      if (method === 'vecAutoAll') {
        vecwarm.setAutoAll(ctx, c, a && a.on === true);
        return { ...playerSnapshot(c), ok: true, saved: true };
      }
      vecwarm.setAutoAll(ctx, c, true);
      vecwarm.startWarmAll(c);
      return { ...playerSnapshot(c), ok: true, started: true };
    }
    if (method === 'set') return settingsSet(ctx, c, a);
    if (method === 'weatherNow') return weatherNow(c, { force: a.force === true });
    /* 0.17.43（D2，用户口径）：「天气面板只看缓存，另给一个刷新按钮，点了才去抓远端，
       抓完把成功/失败写回文字。」这个入口只给那个按钮用，不参与自动刷新。 */
    if (method === 'weatherFetch') {
      return fetchWeather(c)
        .then((r) => ({ ok: !!(r && r.ok), error: String((r && r.error) || ''), at: Date.now() }))
        .catch((e) => ({ ok: false, error: String((e && e.message) || e), at: Date.now() }));
    }
    if (method === 'setSource') return cloudPanelSetSource(ctx, c, a.source);
    if (method === 'saveCloud') return cloudPanelSave(ctx, c, a);
    if (method === 'listModels') return cloudPanelList(ctx, c, a);
    /* 0.1.34（用户口径）：酷狗从独立页签挪进「模型」页，做成一张卡。
       方法名统一加 kugou 前缀，免得和这一页自己的 snapshot 撞车。 */
    if (method === 'kugouSnapshot') return kugouSnapshot(c);
    if (method === 'kugouLogin') return kugouOpenLogin();
    if (method === 'kugouFetchToken') return kugouFetchToken(ctx, c, a);
    if (method === 'kugouProbe') return kugouProbeToken(c);
    if (method === 'kugouClear') return kugouClear(ctx, c);
    /* 0.2.70：会员到期日 —— vip.kugou.com/recharge/roleinfo，靠 KuGoo cookie 里的 KugooPwd。 */
    if (method === 'kugouVip') return kugouVipInfo(c, { ...a, ctx });
    /* 0.1.35：酷狗卡下面这两块 —— 下载 mpv（后台跑、能看进度）、后台搜歌。 */
    if (method === 'kugouMpvStatus') return kugouMpvStatus();
    if (method === 'kugouMpvDownload') return kugouMpvDownload(a);
    /* 4.0.29：下载前判三个源通不通，按响应毫秒挑最快（前端按钮先调这个，再带 url 下载） */
    if (method === 'kugouMpvProbe') return kugouMpvProbe(a);
    /* 0.2.87：酷狗卡里那个旧搜歌框（连 kugouPlay 一起）已删 —— 搜歌统一走「音乐搜索」页。 */
    /* 0.2.68（用户口径）：酷狗下面加一张 QQ 音乐卡。字段从网页接口取，播放交给客户端命令行。
       这几条不经过 playTrack —— QQ 这边没有 mpv 直链，也没有客户端歌单，点歌就是发一条命令。 */
    if (method === 'qqSnapshot') return qqSnapshot(c);
    if (method === 'qqSearch') return qqSearch(a.keyword, { ...a, uin: c.qqUin, keyst: c.qqKeyst });
    if (method === 'qqNow') return qqNowPlaying();
    if (method === 'qqLogin') return qqOpenLogin();
    if (method === 'qqFetchLogin') return qqFetchLogin(ctx, c, a);
    if (method === 'qqProbe') return qqProbe(c);
    if (method === 'qqClear') return qqClear(ctx, c);
    /* 0.2.68：关键字段那一步 —— songmid 换 sip/purl/vkey，顺手把拼好的 url 给你看。
       播放本身下一步才接 mpv，这里先只做「能不能取到直链」。 */
    if (method === 'qqVkey') return qqVkey(c, a.songmid, a);
    /* 0.2.70：QQ 会员到期日 —— userInfo.VipQueryServer / SRFVipQuery_V2（musicu.fcg）。 */
    if (method === 'qqVip') return qqVipInfo(c, a);
    /* 4.0.37：带上设置项里的 QQ 客户端路径，别让面板自己那两条命令瞎找。 */
    if (method === 'qqPlay') return qqPlay(a.songid, c.qqClientPath);
    if (method === 'qqControl') return qqControl(a.action, c.qqClientPath);
    /* 0.2.48/0.2.49：网易云账号卡 —— 本地 Cookies 解密 + 明文 session；失效自动重读。 */
    if (method === 'neteaseSnapshot') return neteaseSnapshot(c);
    if (method === 'neteaseFetch') return neteaseFetch(ctx, c);
    if (method === 'neteaseProbe') return neteaseProbe(c);
    if (method === 'neteaseClear') return neteaseClear(ctx, c);
    if (method === 'neteaseLogin') return neteaseLogin(c);
    if (method === 'neteaseOpenWeb') return neteaseOpenWeb();
    if (method === 'neteaseWebFetch') return neteaseWebFetch(ctx, c);
    if (method === 'neteaseVip') return neteaseVip(c, a || {});
    if (method === 'neteaseSetTier') return neteaseSetTier(ctx, c, a.tier);
    /* 0.2.87：网易云卡里那个旧搜歌框（和 neteasePlay）已删 —— 搜歌统一走「音乐搜索」页。 */
    return { error: `model 没有 ${method} 这个方法` };
  }

  // 「设置」页签（0.16.50）：四张折叠卡的开关全在这一页里读写，宿主设置页那份先留着。
  if (panel === 'settings') {
    if (method === 'snapshot') return settingsSnapshot(c, ctx && ctx.language, ctx);
    if (method === 'set') return settingsSet(ctx, c, a);
    if (method === 'setMany') return settingsSetMany(ctx, c, a.items);
    /* 4.0.29（用户口径）：设置页「重新检测本机模型」按钮。
       以前换机器 / 刚装完模型都得重启宿主才认得上新清单（缓存只在启动时预热一次）。
       这里现场重跑一遍 /api/tags + /api/show，写完缓存后直接回一份新快照，
       下拉里的 chat / embed 选项立刻跟着变，不用重启。 */
    if (method === 'refreshModels') {
      const r = await refreshOllama(c.ollamaUrl);
      return { ...settingsSnapshot(c, ctx && ctx.language, ctx), ok: r && r.ok !== false, modelRefresh: r || {} };
    }
    return { error: `settings 没有 ${method} 这个方法` };
  }

  if (panel === 'now') {
    /* 0.2.58：snapshot = 3 秒轮询（吃缓存），refresh = 面板「刷新」/用户动作后（强制探一次）。
       两个方法名早就分开了，只是 nowSnapshot 以前不认这个参数 —— 这次接上。 */
    if (method === 'snapshot') return nowSnapshotCached(cfg, ctx);
    if (method === 'refresh') return nowSnapshot(cfg, ctx, true);
    /* 3.0.5（用户口径）：「下载」按钮放在此刻页播放进度条后面 —— 存本机 MP3/FLAC。
       3.0.14：dlStart / dlStatus / dlOpen 已提到所有分支之前统一处理（搜索页也要用）。 */
    /* 0.1.37（用户口径）：头部控制条 —— 播放/暂停、上一首/下一首、音量、拖动进度。
       一律按**当前选的播放器**分发（netease-client / kugou-client / mpv-*）。 */
    if (method === 'ctl') {
      const r = await ctlDo(c, String(a.action || ''), a);
      return { ...r, ctl: await ctlState(c) };
    }
    // 「今天听点什么」卡上点歌名 / 点「像《X》」就直接播 —— 同一套实现，也记点歌次数。
    if (method === 'play') {
      const job = playTrack(c, a, panel);
      /* 0.17.39：天气卡点歌 → 只把这首从当前名单划掉并补位（O(30)），
         不再整批重算（那要模型写一句 + 100 条向量，点一下机器转几秒）。 */
      if (isWeatherActive(c) && String(a.source || '') === 'wx') {
        try { dropWxSong(a.title || a.name); } catch { /* 划不掉不影响播放 */ }
      }
      return job;
    }
    // 确认条：她问「要我帮你放吗」之后按「是 / 否」（30 秒不按等于否，倒计时在前端走）
    if (method === 'answerIdle') {
      const world = worldIn || (ctx && ctx.world);
      if (!world || typeof world.answerIdle !== 'function') return { ok: false, error: '世界还没就绪' };
      return world.answerIdle(a.yes !== false);
    }
    // 0.17.30：卡片5「按天气听点什么」的「换一批」
    // 0.1.19（用户口径）：不再是整批重开 —— 点一下丢掉当前这一句 + 它配的那首，
    // 用下一句重算一首；划到第 4 句时后台备料照旧启动，点满一轮再点才开新一轮。
    if (method === 'wxRecoRefresh') {
      // 0.17.39：来源不是天气 → 这张卡已经「已停用」，不许再把它叫醒。
      if (!isWeatherActive(c)) return { ok: false, reason: 'inactive' };
      /* 0.2.100（与卡① 同步）：上一轮还在算就直接回 busy ——
         别为了拿一个「现在在放什么」再跑一趟 currentTrack（约 600ms），
         前端看到 busy 会保持按钮灰着、隔 1.2 秒再问。 */
      if (isWxRerollBusy()) return { ok: false, reason: 'busy' };
      // 正在放的那首要排掉，别换出来又是同一条
      let playing = '';
      try { const nw = await currentTrack(); playing = String((nw && nw.playing && nw.title) || ''); } catch { playing = ''; }
      return rerollWxPick(c, { exclude: playing ? [playing] : [] });
    }
    /* 0.1.19（用户口径「句子出来了、歌没出来」补的）：面板空列表里那行「下一首」点一下 =
       真把这句投出去并开始放（消耗一句、这首进列表）。和自动接力递歌走同一个 nextWxSong，
       所以不会出现「点了这首，结果放的还是别的」。 */
    if (method === 'wxNextPlay') {
      if (!isWeatherActive(c)) return { ok: false, reason: 'inactive' };
      /* 0.2.87（用户实测）：卡片5 比卡①慢一大截。两个原因：
         ① 这里原来跑 currentTrack()（CDP → SMTC → 后台 PowerShell，约 600ms）只为拿一个「现在在放什么」，
            改用 ctlState（MPV/酷狗走管道 ~14ms）；
         ② 交接给 playTrack 时只给了 songId，QQ 的 songmid/mediaMid 被丢掉 —— mpv-qq 只能拿歌名
            再搜一次（1~2 秒）。这里按 playspec 把这一家的键整组铺开，和卡① 一样直接起播。 */
      let playing = '';
      try { const nw = await ctlState(c); playing = String((nw && nw.title) || ''); } catch { playing = ''; }
      const s = await nextWxSong(c, { exclude: playing ? [playing] : [] });
      if (!s) return { ok: false, error: '这一轮没有可播的下一首' };
      const rr = await playTrack(c, {
        title: s.name, artist: s.artist, songId: s.id,
        ...carryIds(s),
        source: 'wx',
      }, panel);
      // 0.1.20：点了没放出来 → 这次投递撤回去，这句/这首留着重试（不再「没放成还少一首」）
      if (!rr || rr.ok === false) {
        const back = undoWxPick(c, { name: s.name, artist: s.artist });
        return { ...(rr || { ok: false, error: '没放出来' }), undone: back };
      }
      return rr;
    }
    /* 0.1.19（用户口径「以前不是还有五首候选吗」）：点候选列表里的某一首 =
       就用当前这一句把它投出去并播放（和自动接力一样消耗一句、进已投列表）。 */
    if (method === 'wxTakeCand') {
      if (!isWeatherActive(c)) return { ok: false, reason: 'inactive' };
      /* 同 wxNextPlay：别跑 600ms 的 currentTrack，键也整组带上（QQ 少搜一次）。 */
      let playing = '';
      try { const nw = await ctlState(c); playing = String((nw && nw.title) || ''); } catch { playing = ''; }
      const s = await takeWxCand(c, {
        id: String((a && a.id) || ''),
        name: String((a && a.name) || ''),
        exclude: playing ? [playing] : [],
      });
      if (!s) return { ok: false, error: '这一句没有可选的歌了' };
      const rr = await playTrack(c, {
        title: s.name, artist: s.artist, songId: s.id,
        ...carryIds(s),
        source: 'wx',
      }, panel);
      if (!rr || rr.ok === false) {
        const back = undoWxPick(c, { name: s.name, artist: s.artist });
        return { ...(rr || { ok: false, error: '没放出来' }), undone: back };
      }
      return rr;
    }
    // 「重新推荐」按钮：AI 也能通过 netease_reco_refresh 触发同一条
    if (method === 'recoRefresh') {
      // 0.17.39：来源不是历史 → 同上。
      if (!isHistoryActive(c)) return { ok: false, reason: 'inactive', count: 0, items: [] };
      const world = worldIn || (ctx && ctx.world);
      if (!world || typeof world.recoRefresh !== 'function') return { ok: false, error: '世界还没就绪' };
      return world.recoRefresh();
    }
    // 「一直保持安静」的开关（0.0.1.6.36）：他在气泡里选了第二条 / 点了叉以后，
    // 面板上要能看见这件事，也得能一句话放开。
    if (method === 'quietSet') {
      const on = a.on !== false;
      setQuietForever(on);
      return { ok: true, quiet: peekQuiet(c) };
    }
    if (method === 'clearWants') return { ok: clearWants(), wants: readWants(10), wantTotal: wantCount() };
    // 面板上手动记一首想听的。歌名 + 歌手（可选），重复的不会再加。
    if (method === 'addWant') {
      const name = String(a.name || '').trim();
      if (!name) return { ok: false, error: '没给歌名', wants: readWants(10), wantTotal: wantCount() };
      const r = addWant({ name, artist: String(a.artist || '').trim(), why: '面板手记' });
      return { ok: r.added !== false, added: r.added, error: r.error, wants: readWants(10), wantTotal: wantCount() };
    }
    return { error: `now 没有 ${method} 这个方法` };
  }

  return { error: `未知面板 ${panel}` };
}

// 0.17.30：weatherNow 挪到 src/qweather.js（此刻页的天气推荐也用它）



