/**
 * 听歌次数采集器（常驻）。
 *
 * 和「点歌次数」是两码事：
 *   点歌 = 老大开口点了哪首（`notes\点歌次数.json`）
 *   听歌 = 网易云实际放到哪首、听了多久（这里，`data\listening.jsonl`）
 *
 * 采样：每 10 秒读一次当前曲目（0.17.52 起走 track.js：CDP + 详情接口，PowerShell 只兜底）。
 *
 * 落盘方式（2026-11-22 改过一版）：
 *   原来只在「换曲 / 停止」时结算，结果面板数字十几分钟不动，看着像坏了。
 *   现在**每次采样都把这一段的增量写一行**，同一段共享同一个 `at`（段开始时间），
 *   面板那边按 `at` 合并 → 时长相加、次数按段算。落盘最多晚 10 秒。
 *
 * 几个必须守住的细节：
 *   - 单次读不到不算换曲。要连续 3 次（约 30 秒）读不到才关段 ——
 *     否则窗口标题一闪空，同一首歌就会被劈成两段、记成两次（这个坑踩过了）。
 *   - 暂停不清段：暂停半小时再继续，仍算同一次收听（暂停期间不累计时长）。
 *   - 4.0.10：满 5 分钟（SEG_MAX_SEC）只切「时长」，不再算第二次收听；
 *     只有这一段一次都没读到过进度（酷狗客户端 pos=null）时，才按 5 分钟当又听了一遍。
 *   - 每次间隔按 3×采样周期封顶：机器休眠回来时间戳会跳很远，不封顶会凭空多记几小时。
 */
import {
  applySeg as statApplySeg, project as statProject, load as statsLoad, flushNow as statsFlush,
  isMigrating as statsMigrating, migrationState as statsMigration,
} from './listenstats.js';
import { stat, open } from 'node:fs/promises';
import { state } from './store.js';
// 0.17.52（B3）：当前曲目统一走 track.js（CDP + 详情接口），PowerShell 只做兜底
import { currentTrack } from './track.js';
// 0.16.66（第 94/95 节）：播报时机改成看「这一遍放到哪」，得读一次播放进度
import { readProgress } from './progress.js';
import { clearQuiet } from './quiet.js';
// 0.17.4：听歌流水也记歌曲 id —— 账本本来就按 id 记，流水只有歌名/歌手，排名页对不上号
import { cachedId, resolveId } from './songid.js';
import { external } from './log.js';
// 0.1.38（#29）：采集器跟当前播放器走 —— 非网易云客户端用 ctlState 统一读取
import { ctlState, onPlayEvent, ensurePlayEvents } from './playerctl.js';
import { playerNeeds } from './playerpanel.js';
// 0.1.39（测试1）：酷狗 SMTC 不给 MixSongID，段落开始时按歌名+歌手补一次
import { kugouResolve } from './playlink.js';
import { bumpPlayCount, ensureTrack, getTrack, getTrackByName, putTrack } from './trackdb.js';
// 0.2.39：未知歌手反查 —— 只对空歌手按歌名查一次，结果落 artist-fixes.json
import { applyArtistFix, ensureArtistFix } from './artistfix.js';
// 0.2.41：系统输出端点探测 —— 有任何声卡在出声就不算安静（输入/麦克风不参与）
import { audioOutput } from './audioout.js';
/* 4.0.43（用户口径 2026-12-26）：逐次播放流水账（只留最近 500 行）——
   记忆页「播放记录」的数据源，一行一次起播。 */
import { append as playLogAppend } from './playlog.js';

const FILE = state('listening.jsonl');

import {
  SAMPLE_MS, IDLE_MS, MISS_TO_CLOSE, MIN_SEC, SEG_MAX_SEC, REWIND_SEC, REWIND_GUARD_SEC,
  SAY_AFTER_SEC, LIKE_AFTER_SEC, COMMENT_AFTER_SEC, CONFIRM_MS,
  GATE_WIN_SEC, IDLE_MIN_SEC, IDLE_REPEAT_DEFAULT_SEC,
} from './constants.js';
import { stripPreviewTitle, isPreviewTitle } from './playspec.js';

/** 单次间隔的上限：机器休眠回来时间戳会跳很远，不封顶会凭空多记几小时。 */
const MAX_GAP = Math.max(SAMPLE_MS * 6, 60_000);

/** 当前这一段：同一首歌、同一段开始时间。 */
let seg = null;              // { title, artist, key, startAt, sec, t0, lastT, checking, said, likeChecking, liked, commentChecking, commentSaid }
/** 采样器要读播放进度（CDP 端口），由 World 启动时传进来（第 94/95 节）。没传就只按听歌时长算。 */
let samplerPort = null;
/** 当前配置快照 —— 采集器据此判断该读哪家播放器（#29）。 */
let samplerCfg = null;
let timer = null;
/* 4.0.13（用户口径 2026-12-06）：没在放就完全不采样。
   睡着时定时器拉长到 SLEEP_GUARD_MS 兜底（防事件管道掉线睡死），
   播放器一发「开播」事件就立刻醒（onWake）并把间隔复位。 */
let sleeping = false;
const SLEEP_GUARD_MS = 20_000;
let wakeHooked = false;
let lastTickAt = 0;
let misses = 0;
let flushing = false;
let announcer = null;
let warmer = null;
let likeSayer = null;
let commentSayer = null;
let idleSayer = null;
let idleSecGetter = null;
let idleRepeatGetter = null;
/** 注入「上一次开口/作答的时刻」的取值函数 —— 冷却是配置项，得活过重启（0.0.1.6.29）。 */
let idleAnchorGetter = null;
let chainGate = null;
/** 接力点歌：听满这么久才开始问「快放完了吗」（太早去读进度没意义）。 */
const CHAIN_AFTER_SEC = 10;
/**
 * 同一首最多每 3 秒问一次闸 —— 闸里面会起子进程读进度，不能每跳都问。
 * 从 12 秒降到 3 秒（0.0.1.6.11）：递歌窗口从「剩 35 秒」收窄到「剩 5 秒」，
 * 窗口比 12 秒的节流短，不加密就会整首漏过去。
 */
const CHAIN_GATE_MS = 3_000;
/** 不在播放状态是从什么时候开始的（毫秒）。在放歌就清成 null。 */
let idleSince = null;
/** 上一次提过的时刻。 */
let idleAskedAt = 0;
/** 最近一次「真在播放」的时刻 —— 面板/工具要看「安静多久了」时用得上。 */
let lastLiveAt = 0;
/** 4.0.19：探测不可用退回「只看窗口」这件事只记一次日志，别每个采样点刷。 */
let audioFallbackLogged = false;

/**
 * 注册「没放歌且安静够久，主动问一句要不要听」的回调（卡① 的互动段）。
 * 阈值由 getIdleSec() 每次现取：这是配置项，用户在设置页改完要立刻生效，不能存一份旧的。
 */
export function setIdleSayer(fn) {
  idleSayer = typeof fn === 'function' ? fn : null;
}

/** 注入「安静多少秒才开口」的取值函数。返回 0 表示关掉。 */
export function setIdleSec(fn) {
  idleSecGetter = typeof fn === 'function' ? fn : null;
}

/** 注入「开过一次口之后，隔多少秒才允许再开口」的取值函数。返回 0 用默认（1 小时）。 */
export function setIdleRepeat(fn) {
  idleRepeatGetter = typeof fn === 'function' ? fn : null;
}

/**
 * 注册「上一次开口/作答时刻」的取值函数（返回毫秒，0 = 没记录）。
 * 采样器重启时拿它把 `idleAskedAt` 补回来，不然一重启冷却就归零、一分钟又开口一次。
 */
export function setIdleAnchor(fn) {
  idleAnchorGetter = typeof fn === 'function' ? fn : null;
}

/**
 * 注册「接力点歌」的闸（卡① 的第二段互动）。
 * 采样器只管到点问一声「这首放的是她给的歌吗」，判断、读进度、挑下一首全在 world 里。
 * 这样采集器不用知道她给过谁什么，也不会因为读进度失败而影响记时。
 */
export function setChainGate(fn) {
  chainGate = typeof fn === 'function' ? fn : null;
}

function idleSecNow() {
  if (!idleSecGetter) return 0;
  try {
    const n = Number(idleSecGetter());
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n >= IDLE_MIN_SEC ? n : IDLE_MIN_SEC;
  } catch {
    return 0;
  }
}

/**
 * 两次开口之间至少隔多少秒。返回 0 = 只问第一次，以后都不再问（设置项填 0，用户 0.0.1.6.15）。
 */
function idleRepeatSecNow() {
  if (!idleRepeatGetter) return IDLE_REPEAT_DEFAULT_SEC;
  try {
    const n = Number(idleRepeatGetter());
    if (!Number.isFinite(n)) return IDLE_REPEAT_DEFAULT_SEC;
    if (n <= 0) return 0;
    return Math.max(IDLE_MIN_SEC, n);
  } catch {
    return IDLE_REPEAT_DEFAULT_SEC;
  }
}

/** 安静了多久（秒）。没在放歌时才算得出来，在放歌返回 0。 */
export function idleSecs() {
  if (idleSince == null) return 0;
  return Math.max(0, Math.round((Date.now() - idleSince) / 1000));
}

/** 最近一次「真在播放」的时刻（毫秒）。没放过返回 0。 */
export function lastPlayedAt() {
  return lastLiveAt;
}

/** 0.17.54：这一「遍」的世代号 —— 换歌 / 重播都会 +1，卡②③④ 靠它判断要不要重算。
    4.0.10：满 5 分钟的切段（SEG_MAX_SEC）只切时长、不算新的一遍，gen 不变。 */
let playGen = 0;

/** 当前这一遍的世代号（没在放时是上一遍的值）。 */
export function trackGen() {
  return playGen;
}

/** 最近一段在放的曲目（停了也还留着，用来跟宿主说「上次停在哪首」）。 */
export function lastTrack() {
  return seg ? { title: seg.title, artist: seg.artist, id: seg.id || '', gen: Number(seg.gen) || playGen } : null;
}

/**
 * 把盘上的「上次开口/作答」补进进程内冷却基准（0.0.1.6.29 加的）。
 *
 * 0.0.1.6.41 起**不再恢复** —— 用户实测后明确要的是：
 * 「重启以后，默认的一分钟计时不存在」是 bug，重启就该从 0 重新计时，满 `idleFirstMin` 分钟就问。
 * 6.29 那时恢复基准，是为了治「反复按重启键 → 一分钟又问一次」；现在这个「毛病」正是用户要的行为，
 * 所以这里保留函数（world.js 还在调），但不再往回填 `idleAskedAt`。
 */
function restoreIdleAnchor() {
  /* no-op：重启后冷却从 0 算起，见上面那段。 */
}

/**
 * 注册「换歌了就重算那句」的回调（World.start 时注入）。
 * 采集器只负责发现换歌这件事，重算交给 world.js —— 它才知道模型怎么配。
 */
export function setWarmer(fn) {
  warmer = typeof fn === 'function' ? fn : null;
}

/**
 * 注册「听满 30 秒说一句」的回调（World.start 时注入）。
 * 这里只负责判断时机，说什么、怎么说由 world.js 决定 —— 采集器不该知道桌宠的事。
 */
export function setAnnouncer(fn) {
  announcer = typeof fn === 'function' ? fn : null;
}

/**
 * 注册「听满一分钟说喜不喜欢」的回调（卡② 用）。
 * 和上面那个分开：一个是听感，一个是判断，时间点也不同（30 秒 / 60 秒）。
 */
export function setLikeSayer(fn) {
  likeSayer = typeof fn === 'function' ? fn : null;
}

/**
 * 注册「听满一分半念一条评论」的回调（卡④ 用）。
 * 三个闸分开走：30 秒听感、60 秒喜不喜欢、90 秒念评论 —— 一句一句往外蹦，不挤在一起。
 */
export function setCommentSayer(fn) {
  commentSayer = typeof fn === 'function' ? fn : null;
}

const keyOf = (title, artist) => `${title}|${artist}`.toLowerCase();
const strSource = (v) => String(v == null ? '' : v).trim().toLowerCase();

/* 酷狗 MixSongID 解析结果（按歌名+歌手缓存）—— SMTC 每首歌只查一次，
   搜不到也缓存空值，别每跳都去打搜索接口。 */
const kgSidCache = new Map();
/* 酷狗 SMTC 的进度上一跳（判断「状态说暂停、进度却在走」） */
let kgLast = { key: '', pos: null };

function resolveKugouSid(title, artist, wantKey, gen) {
  const cacheKey = keyOf(title, artist);
  if (kgSidCache.has(cacheKey)) {
    const hit = kgSidCache.get(cacheKey);
    if (hit && seg && seg.key === wantKey && seg.gen === gen && !seg.sid) {
      seg.sid = hit.mixSongId || '';
      seg.id = hit.mixSongId || seg.id || '';
    }
    return;
  }
  kgSidCache.set(cacheKey, null);
  kugouResolve(title, artist)
    .then((hit) => {
      const val = hit && hit.ok ? hit : { ok: false };
      kgSidCache.set(cacheKey, val);
      if (val.ok && val.mixSongId && seg && seg.key === wantKey && seg.gen === gen && !seg.sid) {
        seg.sid = val.mixSongId;
        seg.id = val.mixSongId;
      }
    })
    .catch(() => { /* 查不到不影响记时 */ });
}

/* 4.0.18（用户口径 2026-12-06）：流水作废 —— 只写聚合表，不再写 listening.jsonl。
   老用户的流水在首次启动时由 listenstats 重放建表并改名归档；这里保持空函数，
   万一还有别处调到也不会再生成新流水文件。 */
async function append(rec) {
  void rec;
}

/* 4.0.9（用户口径 2026-12-06）：同段不再每 10 秒写一行。
   采样仍按 SAMPLE_MS 走、target.sec 照旧实时累加（面板读的是内存，不受影响），
   但落盘改成「攒够 FLUSH_SEC，或这一段结束 / 暂停 / 退出时才写一行」。
   同段行数降到原来的 1/12 左右；万一进程被杀，最多丢 FLUSH_SEC 秒。 */
const FLUSH_SEC = 120;
let pend = null;   // { key, rec, acc } —— 还没落盘的那一段

async function flushPending() {
  const p = pend;
  if (!p) return;
  pend = null;
  const n = Math.round(p.acc);
  if (n <= 0) return;
  await append({ ...p.rec, sec: n });
  /* 4.0.11：这段同时并进聚合表 —— 以后面板 / 最近听过 / 推荐都读表，流水只写不读。 */
  const kind = clientKindOf(p.rec.client);
  const dur = Number(p.rec.dur) || 0;
  try {
    /* 歌手为空时套修正映射 —— 与旧读取口径一致，否则同一首会因空歌手另起一行。 */
    const artist = applyArtistFix(p.rec.t, p.rec.a);
    statApplySeg({
      title: p.rec.t, artist, at: p.rec.at, sec: n,
      client: p.rec.client,
      id: p.rec.id || '', sid: p.rec.sid || '', qmid: p.rec.qmid || '', qmmid: p.rec.qmmid || '',
      byClient: { [p.rec.client]: n },
      durByClient: kind && dur > 0
        ? { [kind]: { sec: dur, at: p.rec.at, id: p.rec.id || '', sid: p.rec.sid || '', qmid: p.rec.qmid || '', qmmid: p.rec.qmmid || '' } }
        : {},
    });
  } catch { /* 表写失败不影响记时 */ }
}

/** 把这一段的增量写一行。同一段的所有行 at 相同，读取时合并。
 *  #40（用户口径）：一条记录固定四位 —— t 歌名 / a 演唱者 / client 客户端 / sid 专用 id，
 *  另带 at/sec/ok；旧行没有 client 一律按 netease-client 读。 */
async function emit(seconds, target = seg) {
  if (!target) return;
  if (!(Number(seconds) > 0)) return;
  /* 2026-12-06（用户口径）：远端给什么就记什么。
     歌名/歌手一律照当前这一段写入，不再按「hash 串歌」反过来改歌手。 */
  /* 0.2.39：歌手为空时异步反查一次；查到了以后读流水时用修正映射补上，
     原始这行仍保持空歌手，不事后改历史文件。 */
  if (!String(target.artist || '').trim() && target.title) {
    try { ensureArtistFix(target.title); } catch { /* 反查失败不影响记时 */ }
  }
  const at = new Date(target.startAt).toISOString();
  const client = target.client || 'netease-client';
  /* 4.0.41：本地文件播放不留任何一家的 ID —— 否则这一格会被当成「某源点了这首」。 */
  const isLocalSeg = target.local === true || client === 'local';
  const sid = isLocalSeg ? '' : (target.sid || target.id || '');
  const pkey = `${keyOf(target.title, target.artist)}#${at}#${client}#${sid}`;
  if (!pend || pend.key !== pkey) {
    await flushPending();
    pend = {
      key: pkey,
      acc: 0,
      rec: {
        t: target.title,
        a: target.artist,
        client,
        sid,
        id: isLocalSeg ? '' : (target.id || ''),
        at,
        // 0.2.28：这一遍的歌曲本身有多长（秒），不是听了多久。
        // 两个客户端的同一首时长可能不同，排名页按客户端各显示各的。
        dur: Math.max(0, Math.round(Number(target.d) || 0)),
        ok: true,
        // 0.2.71：QQ 专用 —— songmid / media_mid。别的音源没有就不写，流水别多两列空串。
        ...(target.songmid ? { qmid: String(target.songmid) } : {}),
        ...(target.mediaMid ? { qmmid: String(target.mediaMid) } : {}),
      },
    };
  }
  pend.acc += seconds;
  // 时长晚一拍才读到时补上，别让这一行带着 0
  if (!(pend.rec.dur > 0) && Number(target.d) > 0) pend.rec.dur = Math.round(Number(target.d));
  /* 2026-12-06：曲库计数只在这一段第一次真写进流水时加一次。
     已有这条 → +1 且名字不动；没有 → 按远端这次给的名字新建一条。 */
  if (!target.counted) {
    target.counted = true;
    try {
      bumpPlayCount({
        source: clientKindOf(target.client),
        id: target.id || target.sid || '',
        hash: target.hash || '',
        title: target.title,
        artist: target.artist,
        songmid: target.songmid,
        mediaMid: target.mediaMid,
        durationMs: Math.max(0, Math.round(Number(target.d) || 0)) * 1000,
      });
    } catch { /* 计数失败不影响记时 */ }
  }
  target.sec += seconds;
  if (pend && pend.acc >= FLUSH_SEC) await flushPending();
}

/**
 * 没在放歌时的计时与「主动问一句」。
 *
 * 几个刻意的处理：
 *   - 在放歌就清掉起点（idleSince = null），安静从「刚停下」那一刻算起；
 *   - `gap > MAX_GAP`（机器休眠/采样断过）时重新计时 —— 否则合盖一夜回来，
 *     第一次采样就会立刻说「现在太安静了」，那是在骂人；
 *   - 提过一次后重算起点，并且冷却 `idleRepeatSecNow()`（默认 1 小时，可配）。
 */
async function checkIdle(t, gap, live) {
  if (live) {
    idleSince = null;
    return;
  }

  /* 0.2.41：只要任意输出端点还有音频，就不算安静。
     系统探测缓存 2 分钟，这里每个采样点先读缓存；真正到点要开口前再 fresh 确认一次，
     避免缓存里的旧状态把“已经在看视频/打游戏”误判成安静。

     4.0.19：探测通道可能整条不可用（系统策略拦掉自编译 exe、pwsh 兜底也起不来）。
     那种情况下退回**老口径：只看窗口/播放状态** —— 没读到在放歌就当安静，
     绝不把“探不到”当成“确定很安静”去反复开口。 */
  let out = null;
  try { out = await audioOutput(); } catch { out = null; }
  const probeDown = !out || out.ok !== true;
  if (probeDown && !audioFallbackLogged) {
    audioFallbackLogged = true;
    external('listening', 'idle-fallback-window', {
      error: (out && out.error) || '音频输出探测无结果',
      note: '探测不可用，安静判断退回只看窗口',
    });
  }
  if (!probeDown && out.audible) {
    idleSince = null;
    return;
  }

  // 重启后的第一次判定：把盘上的冷却基准补回来（0.0.1.6.29）
  restoreIdleAnchor();
  // 在放歌又停了：从停的那一刻重新计时，别拿刚才的起点接着算
  if (idleSince == null || gap > MAX_GAP) idleSince = t;
  const want = idleSecNow();
  if (!idleSayer || want <= 0) return;
  const sec = (t - idleSince) / 1000;
  if (sec < want) return;

  // 到点问之前再确认一次：2 分钟缓存可能已经过时（探测不可用时这条自然跳过，退回老口径）
  try { out = await audioOutput({ fresh: true }); } catch { out = null; }
  if (out && out.ok === true && out.audible) {
    idleSince = null;
    return;
  }

  // 两次开口的间隔（用户口径：发一次就不管它，等够时间再问第二次）
  // 间隔设成 0 = 只问第一次，往后一律不问
  if (idleAskedAt) {
    const repeatSec = idleRepeatSecNow();
    if (repeatSec <= 0) return;
    if (t - idleAskedAt < repeatSec * 1000) return;
  }
  idleAskedAt = t;
  idleSince = t;
  const snapSec = Math.round(sec);
  // 不 await：生成 + 合成要三四秒，等它就把采样循环堵住了。
  Promise.resolve()
    .then(() => idleSayer({ idleSec: snapSec }))
    .catch(() => { /* 说不出来就算了，下一轮再来 */ });
}

async function tick() {
  if (flushing) return;
  flushing = true;
  try {
    /* 4.0.18：首次升级要先等老流水重放完再采样 —— 否则新段会并进表，
       随后重放把表整体替换掉，刚听的几分钟会被吞。 */
    await statsLoad();
    const t = Date.now();
    let gap = lastTickAt ? t - lastTickAt : 0;
    /* 4.0.14：睡着时的兜底探测只是「看看醒没醒」，这一跳不能算成在听 —— 否则暂停 60 秒
       会被整段记成播放（实测暂停 30 秒 + 播 15 秒，账上多了 45 秒就是这里漏的）。 */
    if (sleeping) gap = 0;
    if (gap > MAX_GAP) gap = SAMPLE_MS;    // 休眠/卡顿回来的大跳，按一次采样算
    lastTickAt = t;

    let tr = null;
    const needs = samplerCfg ? playerNeeds(samplerCfg) : null;
    if (needs && needs.id !== 'netease-client') {
      // #29：换后端就跟当前后端读 —— 酷狗走 SMTC、MPV 走命名管道（都在 ctlState 里统一了）
      try {
        const st = await ctlState(samplerCfg);
        if (st && st.ok) {
          let artist = String(st.artist || '').trim();
          // 0.1.48：ctlState 只有歌名、没有歌手时，用同一首的 currentTrack 歌手补齐；
          // 否则卡④ 会拿空歌手去酷狗搜，命中同名别的版本，评论就和面板对不上。
          // 0.2.16：MPV 自己的当前曲目由 mpvio 落盘提供；同名歌（《斑马，斑马》宋冬野/石岩）
          // 标题一样也不能从 SMTC 借歌手，读不到就留空，避免把上一首的歌手记进流水。
          if (!artist && needs.backend !== 'mpv') {
            try {
              const sm = await currentTrack({ cdpPort: samplerPort, fresh: true });
              if (sm && String(sm.title || '').trim() === String(st.title || '').trim()) {
                artist = String(sm.artist || '').trim();
              }
            } catch { /* 读不到就不补 */ }
          }
          tr = {
            title: st.title, artist, playing: !!st.playing,
            // 0.2.24：ctlState 已经把「歌名/歌手/ID」合成同一条记录；这里不再另行取 mpvio.current，
            // 否则标题来自标签、ID 来自队列，又会分裂。
            id: String(st.trackId || st.trackHash || ''),
            hash: String(st.trackHash || ''),
            source: String(st.trackSource || ''),
            // 0.2.71：QQ 的两个 mid（直链会过期，将来重播/换源都要靠它们找歌）
            songmid: String(st.trackSongmid || ''),
            mediaMid: String(st.trackMediaMid || ''),
            // 0.2.29：记录这个字段是不是 MPV 自己给的。后续落库/补字段时不能反盖 MPV。
            titleFromMpv: st.trackTitleFromMpv === true,
            artistFromMpv: st.trackArtistFromMpv === true,
            /* 4.0.41（用户口径）：这个名字只是 MPV 自己报的兜底写法，不是我们搜回来的 ——
               显示可以用，落库一律不许（否则脏名又回写进库）。 */
            mpvOnly: st.trackMpvOnly === true,
            /* 4.0.41：这一遍是不是在放本地文件（MPV 当前 url 是本地路径，由 ctlState 判好）。
               MPV 队列里这条可能带着某家的元数据（点歌时灌进去的 source=netease），
               光看 source 会把本地播放记成那一家 —— 音源列就多出个假音源。 */
            localFile: st.localFile === true,
            queueIndex: Number.isInteger(st.queueIndex) ? Number(st.queueIndex) : null,
            pos: st.posSec, dur: st.durSec,
          };
        }
      } catch {
        tr = null;
      }
    } else {
      try {
        tr = await currentTrack({ cdpPort: samplerPort, fresh: true });
      } catch {
        tr = null;
      }
    }

    /* 0.2.29：MPV 的歌名/歌手以 ctlState 产出的同一条记录为准。
       MPV 同时给了歌名+歌手：计数时顺手把这两个字段写回曲库（只改同一条 ID，不新增、不删旧账）；
       MPV 只给歌名：标题不能被曲库反盖，歌手由 ctlState 按歌名+ID 补；
       MPV 只给歌手：歌名由 ctlState 按 ID 从曲库更正。
       非 MPV 后端仍保留原来的按 ID 核对逻辑。 */
    if (tr && needs && (tr.id || tr.hash || tr.songmid)) {
      const rawSource = strSource(tr.source);
      /* 4.0.41（用户报障 2026-12-25）：白名单漏了汽水 —— MPV 队列里放汽水的歌时
         trackSource='qishui' 不在名单里，就回退成「当前所选后端」，
         于是汽水放的歌全被记成 mpv-netease（音源列显示网易云）。 */
      const src = (rawSource === 'netease' || rawSource === 'kugou' || rawSource === 'qq' || rawSource === 'qishui')
        ? rawSource : strSource(needs.source);
      if (src === 'netease' || src === 'kugou' || src === 'qq' || src === 'qishui') {
        if (needs.backend === 'mpv') {
          tr.source = src;
          /* 4.0.0：MPV 报上来的标题可能是「xxx（试听 60 秒）」—— 这版只有 60 秒，
             标题后缀和 60 秒时长都不能写进曲库（写进去以后补查/展示全跟着错）。 */
          const prevTitle = isPreviewTitle(tr.title);
          const libTitle = stripPreviewTitle(tr.title);
          /* 4.0.43（用户报障 2026-12-26）：队列项的 name 有时是下载文件名（`当年情….m4a`），
             照着它写流水/聚合表就成了「文件名当歌名」。曲库里这条已有正名就直接换回来。 */
          if (/\.(?:mp3|m4a|flac|wav|ape|ogg|aac|opus|wma)$/i.test(libTitle) && (tr.id || tr.hash || tr.songmid)) {
            const kn = getTrack(src, { id: tr.id, hash: tr.hash, songmid: tr.songmid });
            const knT = String((kn && kn.title) || '').trim();
            const knA = String((kn && kn.artist) || '').trim();
            if (knT && !/\.(?:mp3|m4a|flac|wav|ape|ogg|aac|opus|wma)$/i.test(knT)) {
              tr.title = knT;
              if (knA) tr.artist = knA;
              tr.titleFromMpv = false;
            }
          }
          if (tr.titleFromMpv && tr.artistFromMpv && tr.title && tr.artist && !tr.mpvOnly) {
            const known = getTrack(src, { id: tr.id, hash: tr.hash, songmid: tr.songmid });
            const sameTitle = known && String(known.title || '').trim() === String(libTitle).trim();
            const sameArtist = known && String(known.artist || '').trim() === String(tr.artist).trim();
            /* 4.0.37（2026-12-21 实测：曲库里《偏爱》被写成周杰伦）：
               切歌那一瞬间当前项的下标可能还指着上一首 —— 这时 MPV 报的是新曲名/新曲歌手，
               配上旧曲的 id 落库，就等于把新曲歌手写进旧曲记录。名字跟库里这条完全是两首歌、
               而 MPV 名又不是内部资源名（全 ASCII）时，宁可不写库（下一跳下标对齐后自然会补正）。 */
            const looksInternal = /^[\x20-\x7E]+$/.test(libTitle) && !/[\u3400-\u9FFF]/.test(libTitle);
            const nameConflict = !!known && !sameTitle && !looksInternal;
            if ((!known || !sameTitle || !sameArtist) && !nameConflict) {
              putTrack({
                source: src, id: tr.id, hash: tr.hash,
                songmid: tr.songmid, mediaMid: tr.mediaMid,
                title: libTitle, artist: tr.artist,
                durationMs: (!prevTitle && Number(tr.dur) > 0) ? Number(tr.dur) * 1000 : (known ? Number(known.durationMs) || 0 : 0),
              });
            }
          } else if (src === 'qq' && tr.title && tr.songmid) {
            /* 0.2.71：QQ 的歌 MPV 不一定报歌手（排行榜塞进来的居多），
               只要有歌名 + songmid 就先落一条，别等三样齐了才记 —— 记录页要能看见它。 */
            putTrack({
              source: 'qq', id: tr.id, hash: '',
              songmid: tr.songmid, mediaMid: tr.mediaMid,
              title: libTitle, artist: tr.artist,
              durationMs: (!prevTitle && Number(tr.dur) > 0) ? Number(tr.dur) * 1000 : 0,
            });
          }
        } else {
          const known = getTrack(src, { id: tr.id, hash: tr.hash, songmid: tr.songmid });
          if (known && String(known.title || '').trim()) {
            tr.title = String(known.title).trim();
            tr.artist = String(known.artist || '').trim();
            tr.id = String(known.id || tr.id || '');
            tr.hash = String(known.hash || tr.hash || '');
            tr.source = src;
          } else {
            const meta = await ensureTrack(samplerCfg, {
              source: src, id: tr.id, hash: tr.hash,
              title: tr.title, artist: tr.artist, timeoutMs: 3000,
            });
            if (meta && String(meta.title || '').trim()) {
              tr.title = String(meta.title).trim();
              tr.artist = String(meta.artist || '').trim();
              tr.id = String(meta.id || tr.id || '');
              tr.hash = String(meta.hash || tr.hash || '');
              tr.source = src;
            }
          }
        }
      }
    }

    let title = String((tr && tr.title) || '').trim();
    let artist = (tr && tr.artist ? String(tr.artist) : '').trim();
    let key = keyOf(title, artist);
    const queueIndex = Number.isInteger(tr && tr.queueIndex) && tr.queueIndex >= 0 ? Number(tr.queueIndex) : null;

    /* 0.1.39（测试1）：酷狗 SMTC 实测会出现歌在响、status 仍是 Paused（5）。
       用时间线进度兜底：同一首、进度比上一跳前进 0.4~20 秒，就按在放算。
       暂停时进度不动；手动拖进度跳得太大，不认。 */
    if (title && needs && needs.backend === 'kugou-client' && tr && tr.pos != null) {
      const delta = kgLast.key === key && Number.isFinite(kgLast.pos) ? tr.pos - kgLast.pos : 0;
      if (!tr.playing && delta > 0.4 && delta < 20) tr.playing = true;
      kgLast = { key, pos: Number(tr.pos) };
    }

    // 「在放」= 有曲目 且 状态是 playing。客户端没开、暂停、放完了都算没在放。
    const live = !!(title && tr && tr.playing === true);
    if (live) { sleeping = false; lastLiveAt = t; }
    // 0.0.1.6.40：SMTC 真的看到网易云在放歌了 → 「先安静着」这个临时开关立刻放开。
    // 用户口径：「如果检测到网易云在播的东西，就自动放开。」
    if (live) clearQuiet('smtc-playing');
    await checkIdle(t, gap, live);

    if (!title) {
      // 一次读不到很常见（切歌间隙、窗口标题闪空、客户端刚开）。
      // 连吃 3 次才认定真的没在放，才把段关掉。
      misses += 1;
      if (misses >= MISS_TO_CLOSE) {
        seg = null;
        await flushPending();
        /* 4.0.13：连吃三次都没读到在放 → 认定停了，停采样等事件。 */
        sleepNow();
      }
      return;
    }
    misses = 0;

    // 0.16.66（第 94/95 节）：顺手读一次「这一遍放到哪」。
    // 以前播报只按「这一段听了多久」算，而同一首不切歌的时候那个数字永远不会回到 0 ——
    // 单曲循环第二遍起就彻底静音（94）；它跟实际播放位置也对不上，于是会出现
    // 「歌都放到两分多钟了才念那句 30 秒」的错位（95）。进度读不到就退回旧口径。
    let pt = null;
    let pd = 0;
    let pid = '';
    let pplaying = false;
    // 0.1.43（用户实测）：卡④ 在酷狗下只显示不出声 —— 采样器还拿网易云 CDP 的进度条当「这一遍放到哪」，
    // 酷狗客户端/MPV 下那里读到的是 0 或别的歌，`inBand(90)` 永远不成立，到点那句评论就不念。
    // 只有网易云客户端才读 CDP；其余后端用 ctlState 带回来的 pos/dur，读不到 pos 就当没有，
    // 让下面退回「听了多久」的老口径，至少不会整段静音。
    const useCdpProgress = !needs || needs.backend === 'netease-client';
    if (useCdpProgress && samplerPort != null) {
      try {
        const p = await readProgress({ cdpPort: samplerPort });
        if (p && p.ok && Number.isFinite(p.t)) pt = Math.max(0, Number(p.t));
        if (p && p.ok && Number.isFinite(p.d) && p.d > 0) pd = Number(p.d);
        // 0.17.46：播放条里的歌曲 id + 在播状态（同一次 CDP 调用带回来的）
        if (p && p.id) pid = String(p.id);
        if (p && typeof p.playing === 'boolean') pplaying = p.playing;
      } catch {
        /* 读不到就当没有，按听歌时长算 */
      }
    } else if (tr) {
      // 非网易云后端：进度由 ctlState 带回来（MPV time-pos / 酷狗读不到就 null）
      // 0 秒在酷狗客户端里通常就是「读不到」，不要拿它当这一遍的起点。
      const pos = Number(tr.pos);
      if (Number.isFinite(pos) && pos > 0) pt = pos;
      if (Number.isFinite(tr.dur) && Number(tr.dur) > 0) pd = Number(tr.dur);
      pplaying = tr.playing === true;
    }

    /* 0.2.29：MPV 已经给出的字段不能被迟到反查反盖。
       只补：MPV 没给的歌手、MPV 没给的歌名、还没有的 ID。 */
    const fixTitle = String((tr && tr.title) || '').trim();
    const fixArtist = String((tr && tr.artist) || '').trim();
    const fixId = String((tr && tr.id) || '').trim();
    const needFix = !!seg && (
      (!seg.titleFromMpv && fixTitle) ||
      (!seg.artistFromMpv && fixArtist) ||
      (fixId && !seg.id)
    );
    if (
      seg && seg.pendingIdentity && needFix &&
      queueIndex != null && seg.queueIndex === queueIndex
    ) {
      if (!seg.titleFromMpv && fixTitle) seg.title = fixTitle;
      if (!seg.artistFromMpv && fixArtist) seg.artist = fixArtist;
      // 2026-12-06：已经有 ID 就不再改写。迟到的反查只允许补空位，
      // 以前这里会把下一首的 ID 覆盖进来，造成「歌名是这首、ID 是那首」。
      if (fixId && !seg.id && !seg.local) {
        seg.id = fixId;
        seg.sid = fixId;
      }
      title = seg.title || title;
      artist = seg.artist || artist;
      key = keyOf(title, artist);
      seg.key = key;
      seg.pendingIdentity = false;
    }

    const keyChanged = !seg || seg.key !== key;
    /* 4.0.43（用户报障 2026-12-26）：新起播的头 3 秒（REWIND_GUARD_SEC）不看「回跳」。
       换源切歌那一瞬，ctlState 给的是「新歌身份 + 上一首的 time-pos」（队列下标已跳到新的一首、
       MPV 还在放旧文件），建段时就把旧进度当成新歌起点；下一跳真起播进度≈1 秒，
       被 REWIND_SEC 判成「拖回开头＝又放一遍」→ 一次起播写两行流水（实测两行差 1.07 秒）。
       用 bornAt（真建段时刻），不用 startAt：5 分钟切段会把 startAt 重置，不该顺带封掉回跳判定。 */
    const segYoung = !!seg && (t - Number(seg.bornAt || seg.startAt || 0)) < REWIND_GUARD_SEC * 1000;
    // 同一首、进度往回跳 → 又放了一遍（单曲循环重播、或他拖回开头）。这一遍必须重新算。
    const rewound = !!(seg && !keyChanged && !segYoung && pt != null && seg.lastT != null && pt < seg.lastT - REWIND_SEC);
    /* 0.1.39（测试1）：这一段上一跳还在放。切歌/停下的那一跳的 gap 先记给**旧段**，
       以前 seg 先被换掉再 emit，最后这 10 秒会算到新歌头上，旧歌永远少一截。 */
    const priorPlaying = !!(seg && seg.playing === true);
    let flushedGap = false;

    if (keyChanged || rewound) {
      if (seg && priorPlaying && gap > 0) {
        await emit(gap / 1000, seg);
        await flushPending();
        flushedGap = true;
      }
      // 换曲 / 重播 = 新的一遍：世代号 +1（同一首歌重放，gen 也会变）
      playGen += 1;
      // 换曲 / 重放：开一段新的，播报和互动那几个「说过了」标记全部归零
      // 0.2.24：来源也跟当前这首歌走，不再只看所选后端。MPV 队列里混了酷狗歌时，
      // 听歌记录必须记成 mpv-kugou + 酷狗 ID，不能挂在网易云账下。
      const rawTrSource = strSource(tr && tr.source);
      /* 4.0.41（用户报障 2026-12-25）：本地 mp3 由 MPV 放时，ctlState 给的 trackSource 是 `local`，
         以前这个值不在白名单里 → 回退成「当前所选音源」，于是本地歌被记成 mpv-netease / mpv-kugou…
         听歌排名上同一首本地歌就挂到好几个音源下面（《晴天》《句号》都中招）。
         本地文件没有音源，这里单列成 `local`：客户端记「本地」，不写任何源的时长格。 */
      const isLocal = rawTrSource === 'local' || (tr && tr.localFile === true);
      const src = (rawTrSource === 'kugou' || rawTrSource === 'netease' || rawTrSource === 'qq'
        || rawTrSource === 'qishui' || isLocal)
        ? rawTrSource
        : (needs ? needs.source : 'netease');
      const client = isLocal
        ? 'local'
        : (needs
          ? (needs.backend === 'mpv' && src === 'kugou' ? 'mpv-kugou'
            : needs.backend === 'mpv' && src === 'netease' ? 'mpv-netease'
              : needs.backend === 'mpv' && src === 'qq' ? 'mpv-qq'
                : needs.backend === 'mpv' && src === 'qishui' ? 'mpv-qishui'
                : needs.id)
          : 'netease-client');
      /* 本地曲不带任何一家的 ID —— 它的 id 只可能从同名的网络记录里「借」过来，
         借来就会串源（实测《晴天》酷狗那格记的正是网易云 id）。 */
      const segId = isLocal ? '' : ((tr && tr.id) || pid || (src === 'netease' ? cachedId(title, artist) : ''));
      seg = {
        title, artist, key, startAt: t, sec: 0, t0: pt, lastT: pt, d: pd,
        // 4.0.43：真正的建段时刻（5 分钟切段不重置）—— 回跳判定的保护窗口按它算。
        bornAt: t,
        // 4.0.10：这一段有没有读到过进度。读到过 → 5 分钟只切时长、不算新的一遍。
        ptSeen: pt != null,
        id: segId,
        /* 4.0.41：本地文件这一路，任何一家的 ID / hash / mid 都不许带进来
           （MPV 队列里那条可能还留着点歌时灌的元数据，借来就串源）。 */
        local: isLocal,
        // 2026-12-06：曲库按「源 + ID」记，酷狗的 hash 也带上，ID 缺失时还能认。
        hash: isLocal ? '' : String((tr && (tr.hash || tr.sqHash)) || ''),
        client,
        sid: segId || '',
        // 0.2.71：QQ 的两个 mid 跟着这一段走，落流水时写进 qmid / qmmid
        songmid: isLocal ? '' : String((tr && tr.songmid) || ''),
        mediaMid: isLocal ? '' : String((tr && tr.mediaMid) || ''),
        playing: pplaying, gen: playGen,
        queueIndex,
        // 0.2.29：记下这两项是不是 MPV 给的；迟到补齐时不许反盖。
        titleFromMpv: !!(tr && tr.titleFromMpv),
        artistFromMpv: !!(tr && tr.artistFromMpv),
        pendingIdentity: !!(needs && needs.backend === 'mpv' && (!segId || !title || !artist)),
      };
      /* 4.0.37（用户口径 2026-12-21）：MPV 换歌那一跳常常报不出时长（durSec=0），
         这一遍就整段没有「歌曲时长」，播放记录那一格一直空着。先按曲库里这条
         （源 + ID，找不到再按歌名+歌手）补上，后面 MPV 报到真时长还会再盖一次。 */
      if (!(seg.d > 0)) {
        try {
          const known = (src === 'netease' || src === 'kugou' || src === 'qq' || src === 'qishui')
            ? (getTrack(src, { id: seg.id, hash: seg.hash, songmid: seg.songmid })
              || getTrackByName(src, title, artist))
            : null;
          const ms = Number(known && known.durationMs) || 0;
          if (ms > 0) seg.d = Math.round(ms / 1000);
        } catch { /* 曲库读不到不影响记时 */ }
      }
      /* 4.0.43（用户口径 2026-12-26）：起播那一刻就往「播放流水账」写一行 ——
         记忆页「播放记录」读的就是这份（一行一次起播，只留最近 500 行）。
         不在 flushPending 里写：那里攒够 120 秒才落盘，时间会偏差，短段还可能整段不留痕。
         5 分钟切段会把 plogged 一起带过去，同一遍只写一行。 */
      if (!seg.plogged) {
        seg.plogged = true;
        try {
          playLogAppend({
            at: new Date(seg.startAt).toISOString(),
            t: seg.title, a: seg.artist, client: seg.client,
            id: seg.id || '', sid: seg.sid || '',
            dur: Number(seg.d) || 0,
            qmid: seg.songmid || '', qmmid: seg.mediaMid || '',
          });
        } catch { /* 写不成不影响记时 */ }
      }
      // 只有网易云的歌才值得去查网易云 id；酷狗/MPV 的歌查了也是错号
      if (!seg.id && src === 'netease') {
        const wantKey = seg.key;
        const durationMs = seg.d ? seg.d * 1000 : 0;
        resolveId(title, artist, { durationMs, timeoutMs: 5000 })
          .then((sid) => { if (sid && seg && seg.key === wantKey && !seg.id) seg.id = sid; })
          .catch(() => { /* 查不到不影响记时 */ });
      }
      // 0.1.39（测试1）：酷狗只有 SMTC 歌名时，MixSongID 得按名字补；
      // 补到后 emit 的 sid 才是用户口径里的「酷狗专用 id」。
      if (needs && (needs.backend === 'kugou-client' || (needs.backend === 'mpv' && src === 'kugou')) && !seg.sid) {
        resolveKugouSid(title, artist, seg.key, playGen);
      }
      // 换歌就重算卡①那句 —— 上一首的答案不能拿来给这一首用。
      if (warmer) {
        try { warmer({ title, artist, gen: playGen }); } catch { /* 重算失败不影响记时 */ }
      }
    } else if (seg && pt != null) {
      // 同一遍里接着往前走。t0 是这一遍（这一段）的进度起点，没有就补上。
      if (seg.t0 == null) seg.t0 = pt;
      seg.ptSeen = true;   // 4.0.10：读到过进度 → 这段不再按 5 分钟切段计数
      seg.lastT = pt;
      // 0.2.28：时长晚一拍才读到时补进当前段，下一行流水就能带上歌曲时长。
      if (pd > 0) seg.d = pd;
      // 0.17.46：换歌瞬间 id 可能晚一拍才读到，补上；playing 每跳刷新
      if (pid && !seg.id) seg.id = pid;
      seg.playing = pplaying;
    }

    // 暂停期间不累计时长，但段不关 —— 接着播还是同一次
    if (!tr || tr.playing !== true) {
      // 刚停/刚暂停的这一跳：把上一跳到现在这段补进旧段（最多一个采样间隔）
      if (!flushedGap && seg && priorPlaying && gap > 0) await emit(gap / 1000, seg);
      await flushPending();   // 暂停/停下：这一段的零头先落盘，别留在内存里等
      /* 4.0.13（用户口径）：暂停/停下 → 停止采样，播放器报开播再起。
         只有 MPV 有真事件（start-file / pause 变化）；客户端后端没事件源，仍按间隔轮询。 */
      if (needs && needs.backend === 'mpv') sleepNow();
      return;
    }

    // 切歌那一跳的 gap 已经记给旧段了，这里不能再记给新段
    if (!flushedGap) await emit(gap / 1000);

    // 播报/互动的闸统一看「这一遍放到哪」：
    //   读得到进度 → 用 pt 减掉这一遍的起点（t0），落在 阈值 ~ 阈值+25 秒 才开口；
    //     段起点本来就已经越过这个阈值（中途接进来 / 重启时这首已在 1:26）→ 这一遍跳过不念，
    //     而不是拖到两分多钟才开口（第 95 节）。
    //   读不到进度 → 退回「听了多久」（老口径），至少不会完全不响。
    const bandBase = seg && Number.isFinite(seg.t0) ? seg.t0 : 0;
    const inBand = (snapSec) => {
      if (pt != null) {
        if (bandBase > snapSec) return false;
        const pos = pt - bandBase;
        return pos >= snapSec && pos <= snapSec + GATE_WIN_SEC;
      }
      return seg ? seg.sec >= snapSec : false;
    };

    // 这一遍放到 30 秒处说一句：先挂个「待说」，4 秒后再确认一次还在放同一首才真说。
    // 不马上说是因为切歌常常就发生在这一刻，提前开口会变成给上一首送别。
    if (announcer && seg && !seg.said && !seg.checking && inBand(SAY_AFTER_SEC)) {
      seg.checking = true;
      const snap = { key: seg.key, title: seg.title, artist: seg.artist, gen: seg.gen || playGen };
      setTimeout(() => void confirmSay(snap), CONFIRM_MS);
    }

    // 这一遍放到一分钟说喜不喜欢（卡②）。
    // 不到一分钟就切走 → 进度到不了 60 那一带，这句自然就不读了。
    if (likeSayer && seg && !seg.liked && !seg.likeChecking && inBand(LIKE_AFTER_SEC)) {
      seg.likeChecking = true;
      const snap2 = { key: seg.key, title: seg.title, artist: seg.artist, gen: seg.gen || playGen };
      setTimeout(() => void confirmLike(snap2), CONFIRM_MS);
    }

    // 这一遍放到一分半念评论（卡④）。
    // 不到一分半就切走 → 够不到 90，这条自然就不念了。
    if (commentSayer && seg && !seg.commentSaid && !seg.commentChecking && inBand(COMMENT_AFTER_SEC)) {
      seg.commentChecking = true;
      const snap3 = { key: seg.key, title: seg.title, artist: seg.artist, gen: seg.gen || playGen };
      setTimeout(() => void confirmComment(snap3), CONFIRM_MS);
    }

    // 接力点歌：听满 10 秒后每 12 秒问一次外部闸（world 里判断「是不是她给的歌」，
    // 是的话再去读播放进度 —— 读进度要起一次子进程，所以先在 gate 里挡掉大部分调用）。
    if (chainGate && seg && seg.sec >= CHAIN_AFTER_SEC) {
      if (t - (seg.chainAt || 0) >= CHAIN_GATE_MS) {
        seg.chainAt = t;
        const snap4 = { title: seg.title, artist: seg.artist, id: seg.id || '', playing: pplaying || live, sec: seg.sec };
        Promise.resolve()
          .then(() => chainGate(snap4))
          .catch(() => { /* 接力出错不影响记时 */ });
      }
    }

    // 4.0.10（用户口径 2026-12-06）：满 5 分钟只切「时长」，不再算成第二次收听。
    //   这段进度读得到（MPV / 网易云客户端）→ 长歌就是一遍，不切，sec 继续累加；
    //   这段进度一次都没读到（酷狗客户端 pos=null）→ 没法用「进度回跳」判重播，
    //   才退回老办法：满 5 分钟当又听了一遍。
    // 0.16.66：播报/互动的标记跟着段一起带过去 —— 不能因为切段就把三句全重新念一遍；
    // 进度基准 t0 也保持不变，新段里的 pos 继续往前算。
    if (seg && seg.sec >= SEG_MAX_SEC && !seg.ptSeen) {
      seg = {
        ...seg,
        startAt: t,
        sec: 0,
      };
    }
  } catch (e) {
    /* 0.17.53：采样器出错不能让整条链静默断掉 —— 记一条现场，下一跳继续。
       教训：B3 换变量时漏了一处 `now`，每跳都抛 ReferenceError，
       结果听歌流水不写、接力闸不进，面板看起来像"没判切歌"。 */
    try { external('listening', 'tick', { ok: false, error: String((e && e.message) || e).slice(0, 300) }); } catch { /* 日志失败不影响下一跳 */ }
  } finally {
    flushing = false;
    schedule();
  }
}

/** 0.1.44：确认“还在放同一首”必须跟当前后端读。
 *  以前三处确认都走 `currentTrack({cdpPort})`，那只读网易云；MPV/酷狗下读回来的是别的歌，
 *  4 秒后一比对就判成“切走了”，评论/感觉/播报全部放弃。 */
async function readSamplerTrack() {
  const needs = samplerCfg ? playerNeeds(samplerCfg) : null;
  if (needs && needs.id !== 'netease-client') {
    try {
      const st = await ctlState(samplerCfg);
      if (st && st.ok && String(st.title || '').trim()) {
        let artist = String(st.artist || '').trim();
        // 0.1.48：MPV 队列里没写歌手/酷狗 SMTC 偶尔空歌手时，用 currentTrack 的
        // SMTC 歌手兜底 —— 否则评论会按“空歌手”去搜，搜到同名另一版，念出来就和面板不是一首。
        if (!artist) {
          try {
            const sm = await currentTrack({ cdpPort: samplerPort, fresh: true });
            if (sm && String(sm.title || '').trim() === String(st.title || '').trim()) {
              artist = String(sm.artist || '').trim();
            }
          } catch { /* 读不到就不补 */ }
        }
        return { title: st.title, artist, playing: st.playing === true };
      }
    } catch { /* 读不到就当这一跳没确认 */ }
    return null;
  }
  try {
    return await currentTrack({ cdpPort: samplerPort, fresh: true });
  } catch {
    return null;
  }
}

/** 4 秒后确认：还在放同一首才说喜不喜欢。切走了就静默放弃，这一首不再提。 */
async function confirmLike(snap) {
  if (!likeSayer) return;
  const now = await readSamplerTrack();
  if (!now || now.playing !== true) return;
  const k = keyOf(String(now.title || '').trim(), String(now.artist || '').trim());
  if (k !== snap.key) return;
  // 同一首歌重放也算新的一遍：旧那一遍的确认不能拿去说新一遍
  if (snap.gen != null && Number(snap.gen) !== playGen) return;
  if (!seg || seg.key !== snap.key) return;
  seg.liked = true;
  try {
    await likeSayer({ title: snap.title, artist: snap.artist, gen: snap.gen });
  } catch {
    /* 说失败不影响记时 */
  }
}

async function confirmSay(snap) {
  if (!announcer) return;
  const now = await readSamplerTrack();
  if (!now || now.playing !== true) return;
  const k = keyOf(String(now.title || '').trim(), String(now.artist || '').trim());
  if (k !== snap.key) return;
  // 同一首歌重放也算新的一遍
  if (snap.gen != null && Number(snap.gen) !== playGen) return;
  // 段被换掉了（换曲 / 单曲循环开了新段），这句话就没意义了
  if (!seg || seg.key !== snap.key) return;
  seg.said = true;
  try {
    await announcer({ title: snap.title, artist: snap.artist, gen: snap.gen });
  } catch {
    /* 说失败不影响记时 */
  }
}

/** 4 秒后确认：还在放同一首才念评论。切走了就这条不念了。 */
async function confirmComment(snap) {
  if (!commentSayer) return;
  const now = await readSamplerTrack();
  if (!now || now.playing !== true) return;
  const k = keyOf(String(now.title || '').trim(), String(now.artist || '').trim());
  if (k !== snap.key) return;
  // 同一首歌重放也算新的一遍
  if (snap.gen != null && Number(snap.gen) !== playGen) return;
  if (!seg || seg.key !== snap.key) return;
  try {
    const r = await commentSayer({ title: snap.title, artist: snap.artist, gen: snap.gen });
    // 0.1.43：上一句（卡③）还在出声时 speak 会返回 busy；以前这里先把 commentSaid 标掉，
    // 结果这条评论永远不再补念。只有真的发出去（或明确停用/失败）才算说过，busy 放回来重试。
    if (r && r.reason === 'busy') seg.commentChecking = false;
    else seg.commentSaid = true;
  } catch {
    seg.commentChecking = false;
  }
}

function schedule() {
  if (timer === null) return;
  /* 睡着（没在放）→ 只留一分钟一次的兜底；在放 → 按采样间隔走。 */
  const wait = sleeping ? SLEEP_GUARD_MS : (misses >= MISS_TO_CLOSE ? IDLE_MS : SAMPLE_MS);
  timer = setTimeout(() => void tick(), wait);
}

/** 4.0.13：没在放 → 停采样，等播放器事件叫醒（只有 MPV 后端有事件源）。 */
function sleepNow() {
  if (sleeping) return;
  sleeping = true;
}

/** 4.0.13：播放器报「开播」→ 立刻醒一次。 */
function wakeNow() {
  if (!sleeping) return;
  sleeping = false;
  /* 4.0.14：睡的那段时间不是播放时间，把计时基准清掉，醒来第一跳 gap = 0。 */
  lastTickAt = 0;
  if (timer === null) return;
  clearTimeout(timer);
  timer = setTimeout(() => void tick(), 30);
}

/** 起采样器（幂等）。World 启动时调。opts.cdpPort = 读播放进度用的 CDP 端口（第 94/95 节）。 */
/**
 * 0.17.45（C2）：端口热更。
 * 采样器只在 `startSampler()` 那一刻收一次端口，以前改设置里的 `cdpPort` 要重启才生效 ——
 * 三张卡的到点判断、接力读进度就一直打在旧端口上。这里只换变量，下一次 tick 就用新端口。
 */
export function setSamplerPort(port) {
  const n = Number(port);
  samplerPort = Number.isFinite(n) && n > 0 ? n : null;
  return samplerPort;
}

export function startSampler(opts = {}) {
  if (opts && opts.cdpPort != null) samplerPort = Number(opts.cdpPort) || null;
  // #29：换后端时先停掉旧段再按新后端重开（world 传 cfg 进来）
  if (opts && opts.cfg) samplerCfg = opts.cfg;
  /* 4.0.13：注册一次「播放器开播」回调 —— 睡着时被叫醒，立刻补一次采样。 */
  if (!wakeHooked) {
    wakeHooked = true;
    try { onPlayEvent(() => wakeNow()); } catch { /* 事件挂不上不影响定时采样 */ }
    try { ensurePlayEvents(); } catch { /* 管道没起来：一分钟兜底会补上 */ }
  }
  if (timer !== null) return;
  restoreIdleAnchor();
  /* 0.16.43（用户实测根因）：重启后第一次开口的「一分钟」必须从**世界启动那一刻**算。
     以前第一次 tick 要等 SAMPLE_MS（10 秒），而探针本身还要一两秒 —— 计时起点被推后十几秒，
     再加上生成那句 + TTS，「设 1 分钟」实际要 1 分 40 秒才出声（data/idle.json 里 `idleSec: 82` 就是这么来的）。
     现在：启动即记安静起点，并且 300 毫秒后就采样一次（真在放歌会立刻把起点清掉，不影响正常判定）。 */
  if (idleSince == null) idleSince = Date.now();
  timer = setTimeout(() => void tick(), 300);
}

/** 停采样器。增量已经实时落盘，这里不用补写。 */
export async function stopSampler() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  await flushPending();   // 4.0.9：内存里没攒够 FLUSH_SEC 的那一段，退出前补写一次
  try { await statsFlush(); } catch { /* 4.0.11：聚合表也落一次盘 */ }
  seg = null;
  sleeping = false;
  lastTickAt = 0;
  misses = 0;
  idleSince = null;
  idleAskedAt = 0;
}

/**
 * 读听歌流水并汇总。
 * 同一段（at 相同）的多行合并成一条：时长相加，算一次收听。
 * 听满 MIN_SEC 才算一次，不够的那段既不计次数也不计时长（切歌一闪而过的噪音）。
 */
/**
 * 0.17.43（B7）：5 秒内存缓存。
 * 「点歌排名」页每 5 秒轮询一次，每次都把 `listening.jsonl`（700+KB）整份解析一遍 ——
 * 纯读、不调模型，但很吃 CPU。5 秒内复用同一份结果；采样器写盘后最多晚 5 秒看到，
 * 面板本来就是 5 秒刷一次，感知不到。
 */
let listensCache = { at: 0, data: null };

/** 把两层缓存都清掉，下一次一定从文件头重算（文件被外部替换/自检用）。 */
export function resetListensCache() {
  listensCache = { at: 0, data: null };
  inc = null;
}

export async function readListens() {
  /* 4.0.18：首次升级正在重放老流水 —— 不能返回空表，否则老用户会看到「一首都没听过」。
     给一个明确的 migrating 标记，面板据此显示「正在整理历史记录」。 */
  if (statsMigrating()) {
    return {
      ok: true, exists: true, migrating: true,
      progress: statsMigration(),
      items: [], totalListens: 0, totalSec: 0, rawSegments: 0,
    };
  }
  if (listensCache.data && Date.now() - listensCache.at < 5000) return listensCache.data;
  /* 4.0.11（用户口径 2026-12-06）：不再现算流水，直接读聚合表 listen-stats.json。
     表在内存里，读一次就是几次对象拷贝；刚听、还没落盘的那一段（pend）现并进去，
     面板仍然是秒级可见。返回结构、字段与以前完全一致，消费方一行都不用改。 */
  await statsLoad();
  const extra = [];
  if (pend && pend.acc >= 1) {
    const rec = pend.rec;
    const kind = clientKindOf(rec.client);
    const dur = Number(rec.dur) || 0;
    extra.push({
      title: rec.t, artist: rec.a, at: rec.at, sec: pend.acc,
      client: rec.client,
      id: rec.id || '', sid: rec.sid || '', qmid: rec.qmid || '', qmmid: rec.qmmid || '',
      byClient: { [rec.client]: pend.acc },
      durByClient: kind && dur > 0
        ? { [kind]: { sec: dur, at: rec.at, id: rec.id || '', sid: rec.sid || '', qmid: rec.qmid || '', qmmid: rec.qmmid || '' } }
        : {},
    });
  }
  const data = statProject(extra);
  listensCache = { at: Date.now(), data };
  return data;
}

/* 4.0.2（用户口径 2026-12-06）：听歌流水改成「字节偏移增量读」。
   以前每次快照都把整份 listening.jsonl 重新 split + JSON.parse（现在 3.5MB / 2.7 万行），
   只靠外面 5 秒缓存挡一下；行数只会越来越多，迟早拖到几百毫秒。
   现在只解析上次之后**新增的完整行**；已经结算过的段直接折进 frozen 汇总，
   内存也不随流水增长（只留「最新那个 at」附近、还在长的几段在 tail 里）。 */
let inc = null;

function incReset(file) {
  inc = { file, offset: 0, frozen: new Map(), frozenListens: 0, frozenSec: 0, tail: new Map() };
}

/** 把客户端后端归到「网易云 / 酷狗 / QQ」三列；前端只认这三个来源。 */
export const clientKindOf = (client) => {
  const c = String(client || '');
  if (c === 'kugou-client' || c === 'mpv-kugou') return 'kugou';
  /* 0.2.79：QQ 客户端也记在 QQ 账下 */
  if (c === 'qq-client' || c === 'mpv-qq') return 'qq';
  if (c === 'qishui-client' || c === 'mpv-qishui') return 'qishui';
  if (c === 'netease-client' || c === 'mpv-netease') return 'netease';
  /* 4.0.41：本地 mp3 也算一路「来源」，但它的时长格只用来判「最近一次是哪路放的」，不能换链。 */
  if (c === 'local') return 'local';
  return '';
};

/** 这一行对应的歌曲时长（秒）：优先流水里的 dur，再查自己的曲库。 */
function rowTrackDurOf(it, kind) {
  if (it.dur > 0) return Math.round(it.dur);
  const known = kind
    ? (getTrack(kind, { id: it.id, hash: it.sid }) || getTrackByName(kind, it.title, it.artist))
    : null;
  const ms = Number(known && known.durationMs) || 0;
  return ms > 0 ? Math.round(ms / 1000) : 0;
}

/** 一行流水 → 结构化；坏行/半行返回 null。 */
function parseListenLine(line) {
  const s = String(line || '').trim();
  if (!s) return null;
  try {
    const r = JSON.parse(s);
    if (!r || !r.t) return null;
    const title = String(r.t);
    const rawArtist = String(r.a || '').trim();
    const rawSid = String(r.sid || r.id || '');
    // 2026-12-06：不再按「hash 串歌」反查改歌手、也不再清掉 ID —— 远端记了什么就读什么。
    // 0.2.39：空歌手先套「歌名 → 正确歌手」修正；还没有修正就排一次异步反查。
    const artist = applyArtistFix(title, rawArtist);
    if (!rawArtist) {
      try { ensureArtistFix(title); } catch { /* 反查失败不影响读取 */ }
    }
    return {
      title,
      artist,
      // #40：旧行没有 client 一律按 netease-client 读；sid 取 sid，再退回老 id
      client: String(r.client || 'netease-client'),
      sid: rawSid,
      id: String(r.id || r.sid || ''),
      at: String(r.at || ''),
      sec: Number(r.sec) || 0,
      // 0.2.28：新流水带 dur（歌曲时长，不是听歌时长）；旧行没有就回退查曲库
      dur: Number(r.dur) || 0,
      // 0.2.71：QQ 专用字段（songmid / media_mid），老行没有就是空
      qmid: String(r.qmid || ''),
      qmmid: String(r.qmmid || ''),
    };
  } catch {
    return null;   /* 半行 / 坏行跳过 */
  }
}

/** 同一段（歌名#歌手#at）合并进 tail —— 段还没长完之前只有它会变。 */
function mergeTail(it) {
  const k = `${keyOf(it.title, it.artist)}#${it.at}`;
  const kind = clientKindOf(it.client);
  const trackDur = rowTrackDurOf(it, kind);
  const cell = inc.tail.get(k);
  if (cell) {
    cell.sec += it.sec;
    // 同一段里越靠后的行越可能已经查到 id（段刚开时可能还没查到）
    if (!cell.id && it.id) cell.id = it.id;
    if (!cell.sid && it.sid) cell.sid = it.sid;
    if (!cell.client) cell.client = it.client;
    cell.clients.add(it.client);
    if (!cell.qmid && it.qmid) cell.qmid = it.qmid;
    if (!cell.qmmid && it.qmmid) cell.qmmid = it.qmmid;
    cell.byClient[it.client] = (Number(cell.byClient[it.client]) || 0) + it.sec;
    if (kind && trackDur > 0) {
      const old = cell.durByClient[kind];
      if (!old || it.at >= old.at) {
        /* 2026-12-06（用户口径）：时长格要能直接换链 —— 记时长时顺手把**这一路自己的 ID**带上
           （酷狗 hash/MixSongID、网易云 id、QQ songmid）。点时间标签就靠它直放，不再按名字搜。 */
        cell.durByClient[kind] = {
          sec: trackDur, at: it.at,
          id: it.id || '', sid: it.sid || '', qmid: it.qmid || '', qmmid: it.qmmid || '',
        };
      }
    }
    return;
  }
  inc.tail.set(k, {
    title: it.title, artist: it.artist, client: it.client, clients: new Set([it.client]),
    id: it.id, sid: it.sid, at: it.at, sec: it.sec,
    qmid: it.qmid || '', qmmid: it.qmmid || '',
    byClient: { [it.client]: it.sec },
    durByClient: kind && trackDur > 0
      ? { [kind]: { sec: trackDur, at: it.at, id: it.id || '', sid: it.sid || '', qmid: it.qmid || '', qmmid: it.qmmid || '' } }
      : {},
  });
}

/** 一个段并进汇总表；返回它对「收听次数 / 秒数」的贡献。 */
function addSegTo(map, s) {
  const k = keyOf(s.title, s.artist);
  const good = s.sec >= MIN_SEC;
  const cell = map.get(k);
  if (cell) {
    if (good) { cell.listens += 1; cell.sec += s.sec; }
    if (!cell.id && s.id) cell.id = s.id;
    /* 2026-12-06：酷狗那一路的 `sid` 是 32 位 hash，比 id（MixSongID）更能直接换直链，
       排名页「在酷狗那一栏点歌」要靠它直放，别在段合并时丢掉。 */
    if (!cell.sid && s.sid) cell.sid = s.sid;
    if (!cell.qmid && s.qmid) cell.qmid = s.qmid;
    if (!cell.qmmid && s.qmmid) cell.qmmid = s.qmmid;
    if (s.at > cell.lastAt) cell.lastAt = s.at;
    for (const c of (s.clients || [s.client])) if (c) cell.clients.add(c);
    for (const [c, sec] of Object.entries(s.byClient || {})) {
      if (!c) continue;
      cell.byClient[c] = (Number(cell.byClient[c]) || 0) + (Number(sec) || 0);
    }
    for (const [kind, d] of Object.entries(s.durByClient || {})) {
      if (!d || !(d.sec > 0)) continue;
      const old = cell.durByClient[kind];
      if (!old || d.at >= old.at) cell.durByClient[kind] = { ...d };
    }
    return good ? { listens: 1, sec: s.sec } : { listens: 0, sec: 0 };
  }
  map.set(k, {
    title: s.title, artist: s.artist, id: s.id || '', sid: s.sid || '',
    qmid: s.qmid || '', qmmid: s.qmmid || '',
    clients: new Set(s.clients || [s.client]),
    listens: good ? 1 : 0,
    sec: good ? s.sec : 0,
    lastAt: s.at,
    byClient: { ...(s.byClient || {}) },
    durByClient: { ...(s.durByClient || {}) },
  });
  return good ? { listens: 1, sec: s.sec } : { listens: 0, sec: 0 };
}

/* 只有「不会再长」的段才冻结：比最新那段旧，而且已经过了 30 分钟。
   采样器是顺序追加的，30 分钟内同一段还可能被继续写；过了就一定能结了。 */
const FREEZE_AGE_MS = 30 * 60 * 1000;
function freezeTail() {
  if (inc.tail.size <= 1) return;
  let maxAt = '';
  for (const s of inc.tail.values()) if (s.at > maxAt) maxAt = s.at;
  const now = Date.now();
  for (const [k, s] of [...inc.tail]) {
    if (s.at >= maxAt) continue;
    const t = Date.parse(s.at);
    if (Number.isFinite(t) && now - t < FREEZE_AGE_MS) continue;
    const d = addSegTo(inc.frozen, s);
    inc.frozenListens += d.listens;
    inc.frozenSec += d.sec;
    inc.tail.delete(k);
  }
}

function emptyListens() {
  return { ok: true, exists: false, items: [], totalListens: 0, totalSec: 0, rawSegments: 0 };
}

/** 汇总成前端要的形状：frozen 打一份副本，再并入还没冻结的 tail。 */
function buildListens() {
  const map = new Map();
  for (const [k, c] of inc.frozen) {
    map.set(k, {
      ...c,
      clients: new Set(c.clients || []),
      byClient: { ...(c.byClient || {}) },
      durByClient: { ...(c.durByClient || {}) },
    });
  }
  let totalListens = inc.frozenListens;
  let totalSec = inc.frozenSec;
  for (const s of inc.tail.values()) {
    const d = addSegTo(map, s);
    totalListens += d.listens;
    totalSec += d.sec;
  }
  /* 4.0.9：内存里还没落盘的那一段也要算进来 —— 否则面板要等 FLUSH_SEC 才看见刚听的那首。
     只并进这次调用的副本，不动 inc；落盘之后 pend 清空，不会重复。 */
  if (pend && pend.acc >= 1) {
    const kind = clientKindOf(pend.rec.client);
    const dur = Number(pend.rec.dur) || 0;
    const d = addSegTo(map, {
      title: pend.rec.t, artist: pend.rec.a, client: pend.rec.client,
      id: pend.rec.id || '', sid: pend.rec.sid || '',
      qmid: pend.rec.qmid || '', qmmid: pend.rec.qmmid || '',
      at: pend.rec.at, sec: pend.acc,
      byClient: { [pend.rec.client]: pend.acc },
      durByClient: kind && dur > 0
        ? { [kind]: { sec: dur, at: pend.rec.at, id: pend.rec.id || '', sid: pend.rec.sid || '', qmid: pend.rec.qmid || '', qmmid: pend.rec.qmmid || '' } }
        : {},
    });
    totalListens += d.listens;
    totalSec += d.sec;
  }
  // Set 不能直出 JSON：排名页每条记录都带一个 client 小标记（#34）
  const out = [...map.values()]
    .filter((x) => x.listens > 0)
    .map((x) => ({
      ...x,
      clients: [...(x.clients || [])].filter(Boolean),
      byClient: { ...(x.byClient || {}) },
      durByClient: { ...(x.durByClient || {}) },
    }))
    .sort((a, b) => b.listens - a.listens || b.sec - a.sec);
  return {
    ok: true,
    exists: true,
    items: out,
    totalListens,
    totalSec,
    rawSegments: inc.frozen.size + inc.tail.size,
  };
}

async function readListensRaw() {
  let size = -1;
  try { size = (await stat(FILE)).size; } catch { return emptyListens(); }
  if (!inc || inc.file !== FILE || size < inc.offset) incReset(FILE);
  if (size > inc.offset) {
    let text = '';
    try {
      const fh = await open(FILE, 'r');
      try {
        const len = size - inc.offset;
        const buf = Buffer.allocUnsafe(len);
        await fh.read(buf, 0, len, inc.offset);
        /* 只吃到最后一个换行：采样器可能正写着一半，剩下的留到下次 */
        const cut = buf.lastIndexOf(0x0a);
        if (cut >= 0) {
          text = buf.subarray(0, cut + 1).toString('utf8');
          inc.offset += cut + 1;
        }
      } finally { await fh.close(); }
    } catch { return buildListens(); }
    if (text) {
      for (const line of text.split('\n')) {
        const it = parseListenLine(line);
        if (it) mergeTail(it);
      }
      freezeTail();
    }
  }
  return buildListens();
}

export const PATHS = { FILE, MIN_SEC, SAMPLE_MS, SEG_MAX_SEC };
