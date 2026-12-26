/**
 * 自己的 mpv 播放器（0.1.37）—— 无窗口 + 命名管道遥控。
 *
 * 为什么自己做一层、不复用 `酷狗本地点歌.ps1`：那个原型每次都起一个新进程、放完就退，
 * 面板要的是「一个常驻播放器 + 能暂停/切歌/调音量/看进度」，必须走 IPC。
 *
 * 实测要点（《酷狗控制协议备忘》第二十三章）：
 *   · 必须 `--ytdl=no`：否则 mpv 对 http(s) 会先起 yt-dlp 探测，白等 5.9 秒还刷 ERROR；
 *   · 必须 `--force-window=no --audio-display=no --no-video`：否则会弹一个空窗口；
 *   · IPC 是 `\\.\pipe\<name>`，一行一个 JSON，`{command:[...], request_id}`；
 *   · 同名管道同时只能有一个实例 —— 所以 pid 不存也行，先探管道通不通。
 */
import { spawn, execFile } from 'node:child_process';
import net from 'node:net';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { mpvExe, mpvHome } from './kugoupanel.js';
import { state as statePath } from './store.js';
import { external } from './log.js';
import { ensureTrack, getTrack, putTrack } from './trackdb.js';
import { songMeta } from './track.js';
import { detachOpts } from './detach.js';
import { isLocalPath } from './localplay.js';

/* 3.0.20：允许用环境变量指到另一条管道 —— 自测起独立 mpv 实例，不碰正在用的那只。 */
export const MPV_PIPE = process.env.MPVIO_PIPE || '\\\\.\\pipe\\netease-play-mpv';
const str = (v) => String(v == null ? '' : v).trim();
/* 0.2.47：酷狗队列行可能只有 mixSongId、没有 id；落盘/读盘时统一把它当 id。 */
const entryId = (it) => str(it && it.id) || str(it && it.mixSongId);

/** 0.2.16：MPV 当前曲目的歌手只在本进程队列里，面板/采集器在另一个进程时读不到，
 *  就会拿 SMTC 里同名歌的歌手来凑（实测《斑马，斑马》被凑成上一首的「石岩」）。
 *  这里把当前曲目落一份盘，任何进程都能按 MPV 自己这条记录读。 */
const NOW_FILE = statePath('mpv-now.json');
/** 0.2.18：整条 MPV 队列也落盘 —— 面板在另一个进程时，按 MPV 内部 playlist 对齐后取当前条目。
 *  0.2.30：`playlist-pos` 只是 MPV 内部下标；随机后不再等于原队列下标，必须按 playlist 条目对。 */
const LIST_FILE = statePath('mpv-list.json');
/* 0.2.53（用户口径）：播放模式（关闭 / 循环 / 随机 / 单曲）以前没落盘，MPV 一重启就回默认「关闭」。
   现在记一份，**默认值就是「随机」** —— 面板上「播放列表」后面那个按钮，冷启动后是「随机」。 */
const MODE_FILE = statePath('mpv-mode.json');

/* 0.2.54（用户口径）：音量也落盘。以前 `state.volume` 写死 20，只在 spawn 时用一次：
   手动调到 45 只改了当前进程，MPV 一重启（或被杀后重建）又回到 20，听着就是「有点小」。
   现在默认 100，调过就记住。 */
const VOL_FILE = statePath('mpv-vol.json');
const DEFAULT_VOLUME = 100;
const normVolume = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : DEFAULT_VOLUME;
};
function readVolume() {
  try {
    const j = JSON.parse(readFileSync(VOL_FILE, 'utf8')) || {};
    return normVolume(j.volume);
  } catch {
    return DEFAULT_VOLUME;
  }
}
function writeVolume(v) {
  try {
    writeFileSync(VOL_FILE, JSON.stringify({ volume: normVolume(v), at: Date.now() }), 'utf8');
  } catch { /* 写不下就只在本次进程里生效 */ }
}

/* 0.2.55（用户口径）：「复用对齐 + 空闲 10 分钟杀」。
   MPV 是常驻进程、管道又不是独占的（实测两只 mpv 能同时活着），所以：
   · 放歌前先看它活没活：活着就复用，但把音量/模式/队列拉回当前世界；
   · 管道不通就先清掉我们那只卡死的（别让第二只闷头跑）；
   · 空闲 10 分钟（且真的没加载任何文件）就让它自己退，下次点歌再起。 */
const IDLE_KILL_MS = 10 * 60 * 1000;
const IDLE_TICK_MS = 30 * 1000;
let lastActiveAt = Date.now();
let idleTimer = null;
/* 3.0.20（用户口径）：常驻开关。`mpvKeepAlive`（设置页可勾）为真时：
   · 宿主退出/插件停用不带走 MPV（world.stop 那边不再 quitMpv）；
   · 空闲 10 分钟也不自杀 —— 否则「常驻」只延命 10 分钟，等于没做。
   关掉这个开关就完整回到 3.0.17 的口径。 */
let keepAlive = true;
export function setKeepAlive(on) { keepAlive = on !== false; }
export function keepAliveOn() { return keepAlive; }

/* 4.0.43（用户口径 2026-12-26）：响度归一（EBU R128）—— 只挂在 MPV 这一侧。
   设置页「播放器」卡的「播放时统一音量（响度均衡）」开关（`mpvLoudNorm`），
   只管 MPV 网易云 / 酷狗 / QQ / 汽水 四档；网易云、酷狗客户端那两档插不进去。
   A/B 实测（音量 60、同一段 12 秒）：原声两首差 4.8~11.2 dB；loudnorm 后 0.03~0.9 dB；
   dynaudnorm 默认最大增益只有 10 dB，轻的那首补不满（差 7.6 dB），所以选 loudnorm。
   注意：loudnorm 内部升到 192 kHz 处理（输出也跟着变 192 kHz），比不加滤镜多花一点 CPU。 */
const LOUDNORM_AF = 'loudnorm=I=-16:TP=-1.5:LRA=11';
let loudNorm = false;
export function setLoudNorm(on) { loudNorm = on === true || on === 'true' || on === 1; return loudNorm; }
export function loudNormOn() { return loudNorm; }
/* 已知「那只 mpv 上现在是哪个 af」—— 起进程时写、改开关时写、复用旧进程前拿它比对。
   null = 不知道（刚启动宿主 / 进程刚被换掉），这时复用前先无条件推一次。
   为什么不读 mpv 的 `af` 属性：实测 idle 或没音轨时 get_property af 返回空，比不出来。 */
let afOnProc = null;
/** 任何「有意图的操作」都算活动：起播、入队、暂停、切歌、调音量、切模式。 */
function touch() { lastActiveAt = Date.now(); }
export function idleKillMs() { return IDLE_KILL_MS; }

/** 队列：{ title, artist, url, hash, albumId, source }，index 指向正在放的那首。
 *  3.0.20：`win` 是 MPV 里实际存在的那几项（顺序与 MPV playlist 一致），每项 `{ q, eid, url }`：
 *  q = 在我们队列里的下标，eid = MPV 的 playlist_entry_id。MPV 那边只留
 *  [上一首, 当前, 下一首]，不再持有整条队列 —— 队列的唯一真源在 `queue` 里。 */
const state = {
  queue: [],
  index: -1,
  win: [],
  volume: DEFAULT_VOLUME,
  startedAt: 0,
  lastErr: '',
};
/* 0.2.54：模块加载就读一次盘上的音量（`readVolume` 是函数声明，能提升）。 */
state.volume = readVolume();

/* 0.2.20：MPV 播放列表保留策略（配置由 playerplay 传进来）。 */
const LIST_MODES = ['clear', 'keep', 'limit'];
const normListMode = (v) => (LIST_MODES.includes(String(v)) ? String(v) : 'clear');
const normListLimit = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(1, Math.min(500, n)) : 20;
};

/* 0.2.53：播放模式的读写。默认「随机」—— 用户口径「播放列表后面那个默认选择是随机」。
   落盘是为了「他手动切过就记住」，下次 MPV 起来还是他选的那个。 */
const MODES = ['off', 'loop', 'shuffle', 'single'];
const DEFAULT_MODE = 'shuffle';
const normMode = (v) => (MODES.includes(String(v)) ? String(v) : DEFAULT_MODE);
function readMode() {
  try {
    const j = JSON.parse(readFileSync(MODE_FILE, 'utf8')) || {};
    return normMode(j.mode);
  } catch {
    return DEFAULT_MODE;
  }
}
function writeMode(mode) {
  try {
    writeFileSync(MODE_FILE, JSON.stringify({ mode: normMode(mode), at: Date.now() }), 'utf8');
  } catch { /* 写不下就只靠 MPV 的当前值 */ }
}
/** 4.0.38：给 panel 用 —— 加歌单前先看当前是哪种播放模式。 */
export function currentMode() { return readMode(); }

async function prop(name, timeout = 2000) {
  const r = await ipc(['get_property', name], timeout);
  return r && r.data != null ? r.data : null;
}

/* 进程刚起（或 MPV 被重启）时，从 mpv-list.json 恢复队列。
   3.0.20：MPV 不再持有整条队列 —— 只把「上次在听的那首」投进去并暂停，
   剩下的靠窗口（startWheel）在播起来之后自己补。 */
async function restoreSaved() {
  if (state.queue.length) return;
  const saved = readList();
  if (!saved.length) return;
  state.queue = saved;
  const want = readListIndex();
  state.index = Math.max(0, Math.min(saved.length - 1, want >= 0 ? want : 0));
  const count = Number(await prop('playlist-count')) || 0;
  if (count > 0) { await rebuildWin(); return; }
  const url = await urlFor(state.index);
  if (!url) return;
  const r = await ipc(['loadfile', url, 'replace'], 5000);
  if (!r || (r.error && r.error !== 'success')) return;
  await rebuildWin();
  await ensureNext();
  await ipc(['set_property', 'pause', true], 2000);
}

/* 3.0.20：队列上限只在**我们自己的队列**上裁，MPV 那边只有窗口，不参与。
   原来按 playlist-count 裁，窗口化之后那套会把整条队列删掉。 */
async function trimTo(limit) {
  const cap = normListLimit(limit);
  if (state.queue.length <= cap) return;
  let drop = state.queue.length - cap;
  /* 从最前面删，但绝不删掉正在播的那首（它一旦变成第 0 项就停手）。 */
  while (drop > 0 && state.index > 0) {
    state.queue.shift();
    state.index -= 1;
    drop -= 1;
  }
  /* 还在超，就动尾部（正在播的保住）。 */
  while (drop > 0 && state.queue.length > cap) {
    state.queue.pop();
    drop -= 1;
  }
  if (state.index >= state.queue.length) state.index = state.queue.length - 1;
  orderCache = null;
  try { unlinkSync(ORDER_FILE); } catch { /* 本来就没有 */ }
  saveList();
}

function saveNow(it) {
  if (!it || !it.title) return;
  try {
    writeFileSync(NOW_FILE, JSON.stringify({
      title: String(it.title || ''),
      artist: String(it.artist || ''),
      url: String(it.url || ''),
      hash: String(it.hash || ''),
      albumId: String(it.albumId || ''),
      id: entryId(it),
      // 0.2.71：mpv-now 是 current() 的最后一路兜底，QQ 的 mid 也要写进来
      songmid: String(it.songmid || ''),
      mediaMid: String(it.mediaMid || ''),
      /* 0.2.78：QQ 的数字 songid（评论区/留言数只认它）。有它就不用再从 songmid 换算、更不用搜。 */
      songid: String(it.songid || ''),
      source: String(it.source || ''),
      at: Date.now(),
    }), 'utf8');
  } catch { /* 面板读不到就退回空，不影响播放 */ }
}

function readNow() {
  try {
    const j = JSON.parse(readFileSync(NOW_FILE, 'utf8')) || {};
    return j && j.title ? j : null;
  } catch {
    return null;
  }
}

const listEntry = (it) => ({
  title: String(it.title || ''),
  artist: String(it.artist || ''),
  url: String(it.url || ''),
  hash: String(it.hash || ''),
  albumId: String(it.albumId || ''),
  id: entryId(it),
  // 0.2.69：QQ 那条队列要能凭 songmid 重新取链（链接 22 小时后失效，队列里的旧 URL 会 403）
  songmid: String(it.songmid || ''),
  mediaMid: String(it.mediaMid || ''),
  // 0.2.78：数字 songid —— 卡② 留言数、卡④ 评论拿它直查，省掉 mid→id 换算与搜索
  songid: String(it.songid || ''),
  source: String(it.source || ''),
  /* 3.0.20：这条 URL 是什么时候取的。投递前用它判「新不新鲜」——
     超过 8 小时一律当旧链重取，不再靠猜「22 小时过期」。 */
  urlAt: Number(it.urlAt) || 0,
});

function saveList() {
  try {
    writeFileSync(LIST_FILE, JSON.stringify({
      queue: state.queue.map(listEntry),
      index: state.index,
      at: Date.now(),
    }), 'utf8');
  } catch { /* 读不到就退回内存，不影响播放 */ }
}

function readList() {
  try {
    const j = JSON.parse(readFileSync(LIST_FILE, 'utf8')) || {};
    return Array.isArray(j.queue) ? j.queue.filter((x) => x && (x.title || x.url)) : [];
  } catch {
    return [];
  }
}

function readListIndex() {
  try {
    const j = JSON.parse(readFileSync(LIST_FILE, 'utf8')) || {};
    return Number.isInteger(j.index) ? j.index : -1;
  } catch {
    return -1;
  }
}

/* 0.2.30：shuffle 打开后 MPV 会把内部 playlist 重排，`playlist-pos` 是「重排后」的下标，
   不再等于 mpv-list.json 里原来的队列下标。以前直接拿它取队列，就会出现
   「第 16 行显示《有何不可》，实际放《窝囊的前半生》」。
   这里每次读 MPV 状态时，把内部 playlist 按 URL/hash/ID 对回自己的队列条目，
   再用内部顺序重建 state.queue；面板、点播、上下首、删除都只认这一份对齐后的队列。 */
/** MPV 播网易云 outer/url 直链时，media-title 是 `obj%2F...mp3` 这种内部文件名。
 *  只挡明显不像歌名的值：obj%2f / obj/ 开头、http(s) URL、%2f + .mp3、或超过 96 字符。
 *  正常英文长歌名不会被这条拦；96 字符上限只用于 MPV 自己报的 media-title，不用于队列/用户歌名。 */
const MAX_MPV_TITLE_LEN = 96;
export function cleanMpvTitle(v) {
  const t = String(v == null ? '' : v).trim();
  if (!t) return '';
  const lower = t.toLowerCase();
  if (lower.startsWith('obj%2f') || lower.startsWith('obj/')) return '';
  if (/^https?:\/\//i.test(t)) return '';
  /* 0.2.69：QQ 音乐试听段没有 ID3，mpv 报的 media-title 是**相对文件名带签名串**——
     形如 `RS02003Qui1q2u1Zho.mp3?guid=...&vkey=...`，不像 0.2.45 那种 obj%2F 开头，
     以前漏过去了，面板就显示成长长一串「乱码」。带 vkey/guid 查询串的一律当文件名挡掉，
     让 status() 用队列里的真歌名兜底。 */
  if (/[?&](?:vkey|guid)=/i.test(t)) return '';
  /* 4.0.43（用户报障 2026-12-26）：汽水的本地代理 URL 把歌名放在路径末段（见 qishui.js），
     歌名里带「 / 」时（《当年情 - Live in Hong Kong / 1989-1990》），mpv 会把 URL 解码后
     按 / 切，只把最后一段「1989-1990.m4a」当 media-title 报上来。以前这条只拦 t.length > 28
     的长名字，15 个字符的「1989-1990.m4a」漏过去，压掉了队列里的正名，流水/聚合表就记成文件名。
     现在只要以音频扩展名结尾一律当「MPV 没给歌名」，让队列（本机记录）的真名兜底。 */
  if (/\.(?:mp3|m4a|flac|ogg|ape|aac)(?:\?|$)/i.test(t)) return '';
  if (/%2f/i.test(t) && /\.mp3(?:$|\?)/i.test(t)) return '';
  /* 2026-12-06（用户实际碰到的）：酷狗/QQ 那些「资源库」出来的 mp3/m4a，
     文件自带的是发行方的内部名，不是歌名 —— 形如 `2918406.china.female`
     （纯数字 + 点分小写英文，没有空格、没有中文、也不会是正常歌名）。
     面板以前照这个显示，就成了「正在放 2918406.china.female」。
     这类一律当「MPV 没给歌名」，让队列里的真歌名兜底。 */
  if (/^\d+\.(?:[a-z0-9]+\.)*[a-z0-9]+$/.test(lower) && /\d/.test(lower)) return '';
  if (t.length > MAX_MPV_TITLE_LEN) return '';
  return t;
}

const urlKey = (u) => String(u == null ? '' : u).trim();

/** MPV 当前项**实际加载**的地址。
    2026-12-06：队列里记的 url 可能已经换成新签名，MPV 内部那份还是旧的；
    要判断「这条链是不是真的装进去了」，只能问 MPV 的 playlist 当前项 filename。 */
async function currentLoadedUrl() {
  try {
    const pl = await prop('playlist');
    if (!Array.isArray(pl)) return '';
    const cur = pl.find((e) => e && e.current === true);
    return cur ? String(cur.filename || '') : '';
  } catch {
    return '';
  }
}
const hashFromUrl = (u) => {
  const m = String(u || '').match(/\/v3\/([0-9a-f]{32})\//i);
  return m ? m[1].toUpperCase() : '';
};
const idFromUrl = (u) => {
  const s = String(u || '');
  const n = s.match(/[?&]id=(\d{4,})/);
  if (n) return n[1];
  const k = s.match(/_mx(\d+)_/);
  return k ? k[1] : '';
};
const sourceFromUrl = (u) => {
  const s = String(u || '');
  if (/music\.163\.com/i.test(s)) return 'netease';
  if (/webfs\.kugou\.com|kugou\.com/i.test(s)) return 'kugou';
  // 0.2.69：QQ 音乐的直链都在 *.qq.com（aqqmusic.tc.qq.com / ws*.stream.qqmusic.qq.com）
  if (/qqmusic\.qq\.com|tc\.qq\.com/i.test(s)) return 'qq';
  return '';
};
/* 3.0.20：窗口对齐。MPV 里只有 2~3 项，按 entry_id / URL 认出它是队列里的哪一首，
   再用「当前」标记把 state.index 拉正。整条 playlist 反查队列的那套（syncQueueWithPlaylist）
   在窗口模式下已经没有意义，保留函数只给老路径兜底，status 不再调用它。 */
function applyPlaylist(playlist) {
  if (!Array.isArray(playlist) || !playlist.length) return;
  /* 2026-12-05：宿主刚起来时 state.queue 还是空的（只有盘上那一份），
     那时按 URL 反查一律 -1，窗口一项都认不出来，当前项永远是「没有」，
     轮子就每 1.5 秒补投一次。这里先把盘上队列读进来再对齐。 */
  if (!state.queue.length) {
    state.queue = readList();
    if (state.index < 0 && state.queue.length) {
      const want = readListIndex();
      state.index = Math.max(0, Math.min(state.queue.length - 1, want >= 0 ? want : 0));
    }
  }
  const win = [];
  /* 2026-12-05（用户报障：酷狗模式下每首都要点几次才播）：
     同一首在队列里本来就会有多份副本（以前每点一次就 append 一份），按 URL 反查时
     若都认成"第一个匹配的下标"，nextQ() 要的那一份就永远不在窗口里 ——
     wheelTick 每 1.5 秒判定"没有下一首"，再 append 一次同一首，实测连打 44 次，
     当前播放被反复顶掉，看着就是点了不播。这里用 used 让每个副本各认各的。 */
  const used = new Set();
  for (const e of playlist) {
    if (!e) continue;
    const eid = Number(e.id) || 0;
    const url = String(e.filename || '');
    const known = state.win.find((w) => w.eid && w.eid === eid);
    let q = known && !used.has(known.q) ? known.q : -1;
    if (q < 0) q = findQByUrl(url, used, e.title);
    if (q < 0) continue;
    used.add(q);
    win.push({ q, eid, url });
  }
  if (win.length) state.win = win;
  /* 认「当前」这一项按 eid 找，别用下标对 —— 上面 continue 过的条目会让两边下标错位。 */
  const curE = playlist.find((e) => e && e.current === true);
  if (curE) {
    const at = win.find((w) => w.eid === (Number(curE.id) || 0));
    if (at) state.index = at.q;
  }
}

let queueSig = '';

function syncQueueWithPlaylist(playlist, pos) {
  if (!Array.isArray(playlist) || !playlist.length) return;
  /* 0.2.45：面板是长驻进程，state.queue 可能停在「别人刚追加新歌之前」。
     只信内存会把新歌匹配成空标题，最后回退显示 MPV 的 obj%2F...mp3。
     这里把内存队列和落盘队列一起参与匹配；落盘队列里通常已经有新歌。 */
  const saved = state.queue.length ? state.queue.concat(readList()) : readList();
  const now = readNow();
  const byUrl = new Map();
  const byHash = new Map();
  const byId = new Map();
  const push = (map, key, it) => {
    const k = String(key || '').trim();
    if (!k) return;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(it);
  };
  for (const it of saved) {
    if (!it) continue;
    push(byUrl, urlKey(it.url), it);
    push(byHash, String(it.hash || '').toUpperCase() || hashFromUrl(it.url), it);
    push(byId, String(it.id || '') || idFromUrl(it.url), it);
  }
  const used = new Set();
  const take = (map, key) => {
    const arr = map.get(String(key || '').trim());
    if (!arr) return null;
    /* 0.2.45：同一条 URL 可能既有「标题被写空」的旧缓存，也有标题正常的记录。
       优先取有标题的，避免当前格一直显示空/编码串。 */
    let blank = null;
    for (let i = 0; i < arr.length; i += 1) {
      const it = arr[i];
      if (used.has(it)) continue;
      if (String(it.title || '').trim()) {
        used.add(it);
        return it;
      }
      if (!blank) blank = it;
    }
    if (blank) {
      used.add(blank);
      return blank;
    }
    return null;
  };
  const nowForUrl = (url) => (
    now && urlKey(now.url) === url && cleanMpvTitle(now.title)
      ? { ...listEntry(now), title: cleanMpvTitle(now.title) }
      : null
  );

  const next = [];
  for (const e of playlist) {
    const url = urlKey(e && (e.filename || e.url));
    const hit = take(byUrl, url) || take(byHash, hashFromUrl(url)) || take(byId, idFromUrl(url));
    if (hit) {
      let item = { ...hit, url: url || hit.url };
      /* 0.2.46：队列行可能只有 URL、没有 ID/source；当前 MPV 条目的 filename
         才是原始 outer/url，ID 要从这里补，不能从 obj%2F 标题里猜。 */
      if (!item.id) item.id = idFromUrl(url);
      if (!item.source) item.source = sourceFromUrl(url);
      if (!item.title) item = { ...item, ...(nowForUrl(url) || {}) };
      next.push(listEntry(item));
      continue;
    }
    const hash = hashFromUrl(url);
    const id = idFromUrl(url);
    const source = sourceFromUrl(url);
    const title = cleanMpvTitle(e && e.title);
    const item = { title, artist: '', url, hash, id, source };
    const fresh = nowForUrl(url);
    next.push(listEntry(fresh ? { ...item, ...fresh } : item));
  }

  let at = Number.isInteger(pos) && pos >= 0 && pos < next.length ? pos : -1;
  if (at < 0) {
    const cur = playlist.findIndex((e) => e && (e.current === true || e.playing === true));
    if (cur >= 0) at = cur;
  }
  if (at < 0) at = Math.max(0, Math.min(Number(state.index) || 0, next.length - 1));
  state.queue = next;
  state.index = at;
  const sig = next.map((it) => `${urlKey(it.url)}|${it.title}|${it.artist}|${it.hash}|${it.id}`).join('\n') + `#${at}`;
  if (sig !== queueSig) {
    queueSig = sig;
    saveList();
  }
}

/* 0.2.46：网易云 outer/url 在 MPV 里报的标题是 `obj%2F...mp3`，里面没有 songId。
   ID 只在同一条 playlist entry 的 `filename`（原始 outer/url?id=...）里。
   拿到 ID 后先查本地曲库；本地没有/字段不全才查官方详情，查到写回曲库。
   这里只解析，不碰队列；ensureCurrentIdentity() 负责把结果回填当前行/落盘。 */
export async function resolveNeteaseMeta(cfg = null, { id = '', title = '', artist = '', timeoutMs = 3000 } = {}) {
  const sid = str(id);
  if (!/^\d{4,}$/.test(sid)) return null;
  let meta = getTrack('netease', { id: sid });
  if (!meta || !str(meta.title)) {
    meta = await ensureTrack(cfg, {
      source: 'netease', id: sid, title: str(title), artist: str(artist), timeoutMs,
    });
  }
  /* ensureTrack 看到曲库里已有歌名就直接返回，不会刷新缺歌手/缺时长的旧记录；
     这里只对不完整的记录补一次详情。 */
  if (meta && (!str(meta.artist) || !Number(meta.durationMs))) {
    const m = await songMeta(sid);
    if (m && str(m.title)) {
      meta = putTrack({
        source: 'netease', id: sid, title: str(m.title),
        artist: str(m.artist), durationMs: Number(m.durationMs) || 0,
      }) || meta;
    }
  }
  if (!meta || !str(meta.title)) return null;
  return {
    source: 'netease',
    id: str(meta.id) || sid,
    title: str(meta.title),
    artist: str(meta.artist),
    durationMs: Number(meta.durationMs) || 0,
  };
}

/** 当前 MPV 行如果是网易云：按 ID 取本地/网络元数据，回填 title/artist，
 *  并写回 mpv-list.json、mpv-now.json。返回回填后的当前行；不是网易云就原样返回。 */
export async function ensureCurrentIdentity(cfg = null, timeoutMs = 3000) {
  const saved = readList();
  const mem = state.queue.length ? state.queue : saved;
  let at = Number.isInteger(state.index) && state.index >= 0 ? state.index : -1;
  if (at < 0 && !state.queue.length) at = readListIndex();
  if (at < 0 && mem.length) at = 0;
  const it = at >= 0 ? mem[at] : null;
  if (!it) return null;
  const source = str(it.source) || sourceFromUrl(it.url);
  if (source !== 'netease') return it;
  const id = str(it.id) || idFromUrl(it.url);
  if (!/^\d{4,}$/.test(id)) return it;
  const meta = await resolveNeteaseMeta(cfg, {
    id, title: it.title, artist: it.artist, timeoutMs,
  });
  if (!meta) return it;
  const next = listEntry({
    ...it,
    title: meta.title,
    artist: meta.artist || it.artist,
    id: meta.id || id,
    source: 'netease',
  });
  if (!state.queue.length) state.queue = mem;
  state.queue[at] = next;
  if (state.index < 0 || state.index >= state.queue.length) state.index = at;
  const changed = str(it.title) !== next.title
    || str(it.artist) !== next.artist
    || str(it.id) !== next.id
    || str(it.source) !== next.source;
  if (changed) saveList();
  const now = readNow();
  const nowChanged = !now
    || urlKey(now.url) !== urlKey(next.url)
    || str(now.title) !== next.title
    || str(now.artist) !== next.artist
    || str(now.id) !== next.id;
  if (nowChanged) saveNow(next);
  return next;
}

/** 面板用：整条队列 + 当前下标（另一个进程没有内存队列时读落盘文件）。 */
export function queueSnapshot(pos = -1) {
  const q = state.queue.length ? state.queue : readList();
  const at = Number.isInteger(pos) && pos >= 0 ? pos : state.index;
  return {
    queue: q.map((x) => ({ title: String(x.title || ''), artist: String(x.artist || ''), source: String(x.source || '') })),
    index: at,
  };
}


export function mpvDiag() {
  return { exe: mpvExe(), exists: existsSync(mpvExe()), pipe: MPV_PIPE, lastErr: state.lastErr };
}

export function mpvExists() {
  return existsSync(mpvExe());
}

export function mpvQueue() {
  return { queue: state.queue.map((s) => ({ title: s.title, artist: s.artist })), index: state.index };
}

/* ------------------------------------------------------------------ */
/* IPC                                                                  */
/* ------------------------------------------------------------------ */

function connect(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const sock = net.connect({ path: MPV_PIPE });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      if (!ok) { try { sock.destroy(); } catch { /* 已断 */ } }
      resolve(ok ? sock : null);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function rpcOnce(sock, commands, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const onData = (d) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s) continue;
        let msg;
        try { msg = JSON.parse(s); } catch { continue; }
        if (msg && msg.request_id === 1) { clearTimeout(timer); sock.off('data', onData); finish(msg); return; }
      }
    };
    sock.on('data', onData);
    sock.write(`${JSON.stringify({ command: commands, request_id: 1 })}\n`);
  });
}

/** 连上管道发一批命令，返回最后一响；管道不通返回 null。 */
export async function ipc(commands, timeoutMs = 3000) {
  const sock = await connect(1500);
  if (!sock) return null;
  try {
    const r = await rpcOnce(sock, commands, timeoutMs);
    return r;
  } finally {
    try { sock.end(); sock.destroy(); } catch { /* 已断 */ }
  }
}

/** 4.0.43：正在跑的那只 mpv 当场换音频滤镜（`af` 是选项属性，改完立刻重建音频链）。
    没在跑就什么都不做 —— 下次起播会按 `--af=` 带上。返回是否真的发出去且没报错。 */
export async function applyLoudNormNow() {
  const s = await statusRetry();
  if (!s) return false;
  try {
    const r = await ipc(['set_property', 'af', loudNorm ? LOUDNORM_AF : ''], 2500);
    if (!(r && r.error)) afOnProc = loudNorm ? LOUDNORM_AF : '';
    return !(r && r.error);
  } catch { return false; }
}

/** 读一组属性（数组），返回 {pause, mediaTitle, timePos, duration, volume, idle} */
export async function status() {
  const get = async (prop) => {
    const r = await ipc(['get_property', prop], 2000);
    return r && r.data != null ? r.data : null;
  };
  // 串联发包更稳（一次性发多条会拿到一堆响应，解析要按 request_id 分，这里图省事串着来）
  const pause = await get('pause');
  if (pause === null) return null;
  const title = await get('media-title');
  const timePos = await get('time-pos');
  const duration = await get('duration');
  const volume = await get('volume');
  const idle = await get('idle-active');
  const playlistPos = await get('playlist-pos');
  const loop = await get('loop-playlist');
  const loopFile = await get('loop-file');
  const shuffle = await get('shuffle');
  const metadata = await get('metadata');
  const playlist = await get('playlist');
  const on = (v) => v === true || v === 'inf' || v === 'yes' || (typeof v === 'number' && v > 0);
  const pos = Number.isInteger(playlistPos) ? playlistPos : -1;
  /* 3.0.20：窗口只有 2~3 项，按 MPV 的 current 标记认「当前」是哪一首，
     再用它把我们队列里的 index 对齐。不再按整条 playlist 反查队列（那套随窗口退役）。 */
  if (Array.isArray(playlist) && playlist.length) applyPlaylist(playlist);
  /* 4.0.27（用户报障 2026-12-12「后台点了《晴天》，此刻页名字还是前一首」）：
     窗口模式里 MPV 的 entry_id 与队列下标会错位（本地文件插进来 / 窗口重建之后尤其明显），
     applyPlaylist 按 eid 对出来的当前项就不一定是**真在放的那一个**：
     实测 MPV 放的是本地《晴天》（时长 269.7s），界面却挂着上一条《我还想她》。
     这里再拿「MPV 当前项实际加载的 filename」按 URL/hash/id 反查队列，
     认出来就以它为准 —— 显示、上下首、进度全都跟着真在放的那一首。 */
  if (idle !== true && Array.isArray(playlist) && playlist.length) {
    const curE = playlist.find((e) => e && e.current === true);
    const loadedUrl = curE ? String(curE.filename || '') : '';
    if (loadedUrl) {
      const qByUrl = findQByUrl(loadedUrl, null, '');
      if (qByUrl >= 0) state.index = qByUrl;
    }
  }
  /* 4.0.37（2026-12-21 实测：点《晴天》时此刻页一度显示《偏爱》，曲库里《偏爱》那条也被写成周杰伦）：
     点歌是「插到当前项之后并立即播放」，切歌那一瞬间 MPV 的窗口列表还没把 current 指到新项，
     loadedUrl 也命中旧项；而 media-title 已经是新曲。下标留在旧项就会出现
     「标题=新曲、ID/歌手=旧项」的混装，落库时还会把新曲歌手写进旧曲的库里。
     兜底：media-title 与当前项的歌名不符时，按名字在队列里找**唯一**同名片，把下标挪过去；
     同名多首（不同歌手/版本）认不出唯一，就不挪，宁可慢一拍也不乱认。 */
  if (idle !== true) {
    const nameKey = (v) => String(cleanMpvTitle(v) || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const mt = nameKey(title);
    const ct = nameKey((current(-1) || {}).title);
    if (mt && ct && mt !== ct) {
      const q = state.queue.length ? state.queue : readList();
      const hits = [];
      for (let i = 0; i < q.length; i += 1) {
        if (nameKey(q[i] && q[i].title) === mt) hits.push(i);
      }
      if (hits.length === 1) state.index = hits[0];
    }
  }
  const mode = on(loopFile) ? 'single' : readMode();
  /* 0.2.45：MPV 对 outer/url 报的是 obj%2F...mp3；先清洗，再用队列里对齐后的当前条目兜底。 */
  const curTitle = String((current(-1) || {}).title || '').trim();
  /* 4.0.37（用户 2026-12-21：后台切歌时前台没及时反应，「有时动了歌名歌手没变，
     有时动了歌手歌名没变」）：media-title 和 metadata 是两次独立读的，切歌那一瞬
     会一新一旧。metadata 一次读回来整块是自洽的一对，只要它跟 media-title 明显
     不是同一首，就整块当旧的丢掉 —— 免得上层把新歌名配旧歌手拼成一条。 */
  const metaTitle = cleanMpvTitle(metadata && metadata.title);
  const keyOf = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const mtKey = keyOf(cleanMpvTitle(title));
  const mdKey = keyOf(metaTitle);
  const metaStale = !!(mtKey && mdKey && mtKey !== mdKey && !mtKey.includes(mdKey) && !mdKey.includes(mtKey));
  return {
    ok: true,
    pause: pause === true,
    playing: pause !== true && idle !== true,
    /* 4.0.43（用户口径 2026-12-25 定稿，2026-12-26 重申「不再相信 MPV」）：
       歌名只认本机记录 —— 队列里那一份（它是各源搜索/取回后灌进去的正名）。
       MPV 自己报的 media-title 一律只当兜底（队列空 / 队列项还没对上时），
       并且只用于「位置对位」（上面按 mpv 名找唯一同名片挪下标）。
       以前是 mpv 优先：汽水代理 URL 末段被 mpv 解码按 / 切，报上「1989-1990.m4a」，
       就把队列里的《当年情…》盖掉了 —— 卡片先对后错、流水记成文件名，都是一个原因。
       这条对四个 MPV 档（网易云/酷狗/QQ/汽水）一视同仁，不按源分叉。 */
    title: curTitle || cleanMpvTitle(title),
    timePos: Number(timePos) || 0,
    duration: Number(duration) || 0,
    volume: Number(volume) || 0,
    idle: idle === true,
    /* 队列下标（我们的真源），不是 MPV 窗口内的位置。 */
    playlistPos: state.index,
    mpvPos: pos,
    mode,
    metadata: (!metaStale && metadata && typeof metadata === 'object') ? metadata : {},
    metaStale,
  };
}

/** 0.2.55：连三次都不通才算「没在跑」—— 单次失败可能只是 mpv 刚起来还没挂上管道。 */
async function statusRetry(times = 3, gap = 350) {
  for (let i = 0; i < times; i += 1) {
    const s = await status();
    if (s) return s;
    if (i < times - 1) await new Promise((r) => setTimeout(r, gap));
  }
  return null;
}

/* 0.2.56（用户口径）：不用 PowerShell 清点进程 —— 它就是「哪只 mpv 是我起的」这个问题的答案，
   而我们自己 spawn 的时候本来就有 pid。记下来，杀的时候直接 `process.kill(pid)`（TerminateProcess），
   既不起新进程也没有内存波动。实测：PS+CIM 每次 ~480ms CPU / ~60MB 峰值，process.kill 几微秒。 */
const PID_FILE = statePath('mpv-pid.json');
function readPid() {
  try {
    const j = JSON.parse(readFileSync(PID_FILE, 'utf8')) || {};
    const n = Math.round(Number(j.pid));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}
function writePid(pid) {
  try { writeFileSync(PID_FILE, JSON.stringify({ pid: Math.round(Number(pid)) || 0, at: Date.now() }), 'utf8'); } catch { /* 记不下就退回只靠管道 */ }
}
/** 只有记的还是这只才清，别把后来那只的 pid 抹掉。 */
function clearPid(pid) {
  try {
    if (!pid || readPid() === Math.round(Number(pid))) unlinkSync(PID_FILE);
  } catch { /* 本来就没有 */ }
}
/** pid 还在不在（纯系统调用，0.002ms/次）。 */
function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
/** 确认这个 pid 现在还是 mpv.exe（防 PID 被系统回收后误杀别的程序）。
 *  只有真要强杀时才问一次，走原生 tasklist（15ms），不用 PowerShell。 */
function pidIsMpv(pid) {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 8000, cwd: mpvHome() }, (err, stdout) => {
      if (err) return resolve(false);
      const hit = String(stdout || '').match(/"([^"]+)"/);
      resolve(Boolean(hit) && hit[1].toLowerCase() === 'mpv.exe');
    });
  });
}
/** 结束我们记着的那只 mpv：先确认还是 mpv.exe，再 process.kill。 */
async function killRecordedMpv() {
  const pid = readPid();
  if (!pid) return { ok: true, killed: [] };
  if (!pidAlive(pid)) { clearPid(pid); return { ok: true, killed: [] }; }
  if (!(await pidIsMpv(pid))) { clearPid(pid); return { ok: true, killed: [] }; }
  try {
    process.kill(pid);
    clearPid(pid);
    afOnProc = null;
    return { ok: true, killed: [pid] };
  } catch (e) {
    return { ok: false, killed: [], error: String((e && e.message) || e) };
  }
}

/** 0.2.55：复用一只已经在跑的 MPV 时，把它拉回「当前世界」：
 *  音量按状态条记着的值、模式按盘上的值；队列只在空闲且条数对不上时按盘上重建。 */
async function alignExisting(s, { alignQueue = false } = {}) {
  try {
    if (Math.abs((Number(s.volume) || 0) - state.volume) >= 1) {
      await ipc(['set_property', 'volume', state.volume], 2000);
    }
  } catch { /* 设不上就按它自己的，不影响出声 */ }
  /* 4.0.43：复用旧那只 mpv 时，把响度归一也拉回当前设置 ——
     它可能是开关关着的时候起的，或者上一轮开关状态不同（宿主刚启动时 afOnProc 还是 null，先推一次）。 */
  try {
    const wantAf = loudNorm ? LOUDNORM_AF : '';
    if (afOnProc !== wantAf) {
      const r = await ipc(['set_property', 'af', wantAf], 2000);
      if (!(r && r.error)) afOnProc = wantAf;
    }
  } catch { /* 设不上不影响出声 */ }
  try {
    const wantMode = readMode();
    if (String(s.mode || '') !== wantMode) await setMode(wantMode);
  } catch { /* 同上 */ }
  if (!alignQueue || !s.idle) return s;
  const saved = readList();
  if (!saved.length) return s;
  try {
    if (!state.queue.length) state.queue = saved;
    if (state.index < 0) {
      const want = readListIndex();
      state.index = Math.max(0, Math.min(state.queue.length - 1, want >= 0 ? want : 0));
    }
    const count = Number(await prop('playlist-count')) || 0;
    if (count > 0) { await rebuildWin(); return s; }
    /* 3.0.20：只投「当前这首」，不再把整条队列 append 进去。 */
    const url = await urlFor(state.index);
    if (!url) return s;
    await ipc(['loadfile', url, 'replace'], 3000);
    await rebuildWin();
    await ensureNext();
    saveList();
  } catch { /* 重建失败就让它保持原样，playUrl 那边还有兜底 */ }
  return s;
}

async function ensureRunning(volume, restore = true, alignQueue = false) {
  /* 0.2.55：活着就复用（不新开），但先对齐音量 / 模式 / 队列 —— 只复用不校，
     旧那只 mpv 上的随机、20% 音量、上一轮队列会原样带进新世界。 */  const s = await statusRetry();
  if (s) {
    touch();
    await alignExisting(s, { alignQueue });
    return true;
  }
  if (!mpvExists()) return false;
  /* 管道不通但进程还在：先清掉我们自己记着的那只（卡死的 / 多出来的），再起一只干净的。
     不清的话第二只 mpv 会闷头跑 —— 命名管道不是独占的，实测能同时活两个。 */
  await killRecordedMpv();
  const args = [
    // 关键一条：没有 `--idle=yes` 时，mpv 一启动发现"没文件可放、也不建窗口"就立刻退出
    // （日志停在 osc Destroying client handle，退出码 0，管道根本没建出来）。
    '--idle=yes',
    '--keep-open=no',
    '--no-video',
    '--force-window=no',
    '--audio-display=no',
    '--terminal=no',
    '--no-border',
    /* 4.0.43（用户口径 2026-12-26）：响度归一开着就把 loudnorm 挂进音频链。
       起进程时带上，播放中改开关走 `af` 属性（applyLoudNormNow）。 */
    ...(loudNorm ? [`--af=${LOUDNORM_AF}`] : []),
    // 起播音量给个下限：传 0 会让 mpv 静音启动，看起来像"没声"的 bug（真静音走 mute）
    `--volume=${Math.max(5, Math.min(100, Number(volume) || state.volume))}`,
    '--ytdl=no',
    /* 2026-12-06（用户报障：点《十年》《永夜》「怎么都放不出来」）：
       网易云/酷狗直链是长连接渐进的流，中间被 CDN 断一次就 `EOF reached`，
       mpv 以为这首放完了，接着播队列里的下一首 —— 界面上就是「点了这首，响的是别的歌」。
       lavf 自带重连，打开它（同一 URL 重连，不会换成别的歌）。 */
    '--stream-lavf-o=reconnect=1,reconnect_streamed=1,reconnect_delay_max=2',
    '--demuxer-lavf-o=reconnect=1',
    `--input-ipc-server=${MPV_PIPE}`,
    '--msg-level=all=error',
  ];
  try {
    /* 3.0.17（用户口径）：MPV 与插件/宿主彻底脱钩 —— 工作目录落在 mpv 自己的目录，
       不继承宿主 Electron 的 `resources\app`（否则进程一直锁着 resources，
       Coopanion 升级改名必失败）；环境也剥掉 ELECTRON_* 那套。 */
    const child = spawn(mpvExe(), args, detachOpts(mpvHome()));
    /* 4.0.43：新起的这只身上是什么 af，记下来给下次复用比对用。 */
    afOnProc = loudNorm ? LOUDNORM_AF : '';
    // 0.2.56：自己记 pid —— 以后要杀就是 process.kill 一下，不用再去问系统「哪只是我们的」。
    if (child && child.pid) writePid(child.pid);
    /* 4.0.40（用户口径）：不再让 mpv 把 verbose 流水写进 `mpv.log`
       （实测 18MB/小时、一天约 400MB，代码里也没人读）。
       只在「起不来 / 非零退出」时往统一日志记一条，带歌名与退出码。 */
    const who = () => {
      const cur = state.queue[state.index];
      return cur ? `${cur.name || ''} / ${cur.artist || ''}` : '';
    };
    child.on('error', (e) => {
      const msg = String((e && e.message) || e);
      state.lastErr = `spawn: ${msg}`;
      clearPid(child.pid);
      try { external('mpv', 'spawn', { err: msg, song: who() }); } catch { /* 记不上不影响播放 */ }
    });
    child.on('exit', (code) => {
      if (code !== 0) state.lastErr = `exit ${code}`;
      clearPid(child.pid);
      if (code !== 0) {
        try { external('mpv', 'exit', { code, song: who() }); } catch { /* 记不上不影响播放 */ }
      }
    });
    child.unref();
  } catch (e) {
    state.lastErr = `throw: ${String((e && e.message) || e)}`;
    try { external('mpv', 'throw', { err: String((e && e.message) || e) }); } catch { /* 记不上不影响播放 */ }
    return false;
  }
  // 等管道起来（实测 200~600ms）
  for (let i = 0; i < 24; i += 1) {
    await new Promise((r) => setTimeout(r, 120));
    if (await status()) {
      if (restore) await restoreSaved();
      /* 0.2.53：管道刚通就把播放模式设回去（默认「随机」）。
         以前不设，MPV 每次重启都回落到 mpv 自己的默认值，面板上显示「关闭」。 */
      try { await setMode(readMode()); } catch { /* 设不上就照 MPV 默认，不影响出声 */ }
      touch();
      return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 对外动作                                                             */
/* ------------------------------------------------------------------ */

/** 起播一首。clear = 替换当前；keep / limit = 插到当前这首后面并直接切过去。 */
export async function playUrl(url, meta = {}) {
  if (!url) return { ok: false, error: '没有可播地址' };
  const startVol = Number.isFinite(Number(meta.volume)) ? Number(meta.volume) : state.volume;
  const mode = normListMode(meta.listMode);
  const limit = normListLimit(meta.listLimit);
  const up = await ensureRunning(startVol, mode !== 'clear', true);
  if (!up) {
    return {
      ok: false,
      reason: 'no-mpv',
      error: mpvExists() ? 'mpv 起不来（管道没通）' : `没找到 ${mpvExe()}，先在「播放器」卡里下载 MPV`,
      home: mpvHome(),
    };
  }
  const item = listEntry({
    title: meta.title || '', artist: meta.artist || '', url, hash: meta.hash || '',
    albumId: meta.albumId || '', id: meta.id || '', mixSongId: meta.mixSongId || '',
    /* 0.2.71：QQ 的两个 mid 必须跟着队列走 —— 卡②/③ 找词、卡④ 找评论、流水记 qmid
       都要从 current() 里读到它们，丢了就只能退回按歌名搜（同名另一首就串了）。 */
    songmid: meta.songmid || '', mediaMid: meta.mediaMid || '',
    source: meta.source || '',
    /* 3.0.20：记下这条链是什么时候取的，投递前据此判新旧。 */
    urlAt: Date.now(),
  });
  /* 2026-12-05（用户报障）：同一首不再重复入队。以前每点一次就 append 一份，
     队列里攒出「蜉蝣志 ×24、晴天 ×11」，窗口映射跟着乱，表现为点了不播。
     队列里已经有同一地址就直接切到那一条；正在放的就是它，从头重放。 */
  if (mode !== 'clear') {
    if (!state.queue.length) state.queue = readList();
    /* 和窗口对齐用同一套认法（URL → hash → id → 同名唯一），
       直链签名换了、甚至换了音源，也认得出是同一首。 */
    const dupQ = findQByUrl(url, null, item.title, item.id || item.mixSongId || '');
    if (dupQ >= 0) {
      /* 同一首、但直链/来源换了（换音源、签名过期）：就地更新这一条，
         不能因为 URL 变了就再攒一份副本 —— 那正是队列涨到 111 首的来源。 */
      const prev = state.queue[dupQ] || {};
      const merged = { ...prev };
      for (const k of ['url', 'urlAt', 'id', 'hash', 'mixSongId', 'songmid', 'mediaMid',
        'source', 'cover', 'title', 'artist', 'albumId', 'highHash', 'sqHash']) {
        const v = item[k];
        if (v !== undefined && v !== null && String(v) !== '') merged[k] = v;
      }
      state.queue[dupQ] = merged;
      state.win = state.win.map((w) => (w.q === dupQ ? { ...w, url } : w));
      saveList();
      /* 2026-12-06（重建，用户口径：「把这个判断重建一次，不合理的地方去掉」）：
         判断标准只留一条 —— **MPV 现在加载的是不是这条地址**。
         以前这里按我们自己的账判断（urlAt/队列里的 url），可队列里更新过、MPV 内部
         那份还是旧签名：切过去放的是过期链，拉不动就静默跳下一首（《十年》实测跳到
         《街角的晚风》、《永夜》跳到《平凡之路》）。直接问 MPV 的当前项 filename，
         一致才算「已经在放」：
           · 一致 → 从头重放（等同再点一遍）
           · 不一致 / 根本不在放 → 用这次的新地址 replace 重放 */
      const curUrl = await currentLoadedUrl();
      if (curUrl && urlKey(curUrl) === urlKey(url) && dupQ === state.index) {
        await ipc(['set_property', 'pause', false], 2000);
        try { await ipc(['seek', 0, 'absolute'], 2000); } catch { /* 认不出就算了，接着往下走 */ }
        if (meta.volume) await ipc(['set_property', 'volume', Number(meta.volume)]);
        state.startedAt = Date.now();
        return { ok: true, index: dupQ, reused: true, restart: true };
      }
      /* 4.0.37（用户口径）：点到的这首已经在队列更前面/更后面时，也搬到「当前这首」的
         后面再切过去 —— 不能按它原来的位置播，否则中间那些歌会被跳过，后面的老顺序就断了。 */
      const targetQ = dupQ === state.index ? dupQ : moveQToAfterCurrent(dupQ);
      const pr = await playAt(targetQ);
      if (pr && pr.ok) {
        if (meta.volume) await ipc(['set_property', 'volume', Number(meta.volume)]);
        return { ok: true, index: targetQ, reused: true, moved: targetQ !== dupQ };
      }
      return { ok: false, error: (pr && pr.error) || '这首没放成' };
    }
  }
  let r;
  if (mode === 'clear') {
    r = await ipc(['loadfile', String(url), 'replace'], 5000);
    if (!r || (r.error && r.error !== 'success')) {
      return { ok: false, error: `mpv 不收这个地址：${String((r && r.error) || '无响应').slice(0, 120)}` };
    }
    state.queue = [item];
    state.index = 0;
    state.win = [];
    orderCache = null;
    try { unlinkSync(ORDER_FILE); } catch { /* 本来就没有 */ }
    await rebuildWin();
    await ensureNext();
  } else {
    if (!state.queue.length) state.queue = readList();
    /* 4.0.37（用户口径）：单独点一首不再排到队尾 —— 插到「当前这首」的后面，
       直接切过去播放；这首播完仍按原来的队列/随机顺序往下走。 */
    if (state.index >= 0 && state.queue.length) {
      const qNew = insertAfterCurrent(item);
      const pr = await playAt(qNew);
      if (!pr || !pr.ok) return { ok: false, error: (pr && pr.error) || '插进来这首没放成' };
      if (mode === 'limit') await trimTo(limit);
    } else {
      /* 3.0.20：窗口模式不再把整条旧队列塞进 MPV —— 只追加这一首，
         切过去之后再补「下一首」，前面多余的由 pruneWin 收掉。 */
      state.queue.push(item);
      const qNew = state.queue.length - 1;
      r = await ipc(['loadfile', String(url), 'append'], 5000);
      if (!r || (r.error && r.error !== 'success')) {
        state.queue.pop();
        return { ok: false, error: `mpv 不收这个地址：${String((r && r.error) || '无响应').slice(0, 120)}` };
      }
      await rebuildWin();
      const pl = await prop('playlist');
      const at = Array.isArray(pl) ? pl.length - 1 : -1;
      /* 4.0.0：这里以前是「发了就不管」—— 实测点《平凡之路》出现过
         「条目进了队列、MPV 还在放上一首、界面却报成功」（流水里三条 ok:true，
         playlist-pos 从来没切过去）。playlist-play-index 有可能在上一首仍在预加载时被吞掉，
         所以看一眼回执，失败了重试一次；两次都不成就如实回失败，别让上层以为在放。 */
      let sw = null;
      if (at >= 0) {
        sw = await ipc(['playlist-play-index', at], 3000);
        if (!sw || (sw.error && sw.error !== 'success')) {
          await ipc(['playlist-play-index', at], 3000).then((x) => { sw = x; }, () => {});
        }
      }
      if (!sw || (sw.error && sw.error !== 'success')) {
        saveList();
        return {
          ok: false,
          reason: 'no-switch',
          error: 'MPV 没接住这次切歌（这条已经进队列，可以在「播放队列」里手动点）',
        };
      }
      state.index = qNew;
      await rebuildWin();
      await ensureNext();
      await pruneWin();
      if (mode === 'limit') await trimTo(limit);
    }
  }
  /* 0.2.18：不再全局设置 force-media-title —— 它会在切歌/自动下一首后变成上一首的残留。
     歌名/歌手由面板优先读 MPV 的 metadata，缺了再用队列兜底。 */
  try { await ipc(['set_property', 'force-media-title', ''], 2000); } catch { /* 清不掉也不影响播放 */ }
  state.startedAt = Date.now();
  if (!state.queue.length) {
    state.queue = [item];
    state.index = 0;
  }
  saveList();
  saveNow(state.queue[state.index] || item);
  if (meta.volume) await ipc(['set_property', 'volume', Number(meta.volume)]);
  // 替换播的时候如果之前是暂停态，要显式开播
  await ipc(['set_property', 'pause', false]);
  return { ok: true, index: state.index };
}

/** 往队列尾巴上加一首（不打断当前）。
 *  `meta.insertOffset`（4.0.27 用户口径）：给了就**插队** —— 放到「当前这首 + insertOffset」的位置，
 *  也就是第 2 首插到正在播的后面、第 3 首插到第 2 首后面，按这个次序一首接一首往下走，
 *  不等前面那些老队列放完。随机模式也一样：把这几个下标按插入顺序接在当前之后。 */
export async function enqueueUrl(url, meta = {}) {
  if (!url) return { ok: false, error: '没有可播地址' };
  const mode = normListMode(meta.listMode);
  const limit = normListLimit(meta.listLimit);
  const wantInsert = Number.isInteger(Number(meta.insertOffset)) && Number(meta.insertOffset) > 0
    && state.queue.length > 0 && state.index >= 0;
  const up = await ensureRunning(state.volume, mode !== 'clear');
  if (!up) return { ok: false, reason: 'no-mpv', error: 'mpv 起不来' };
  const r = await ipc(['loadfile', String(url), 'append'], 5000);
  if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不收这个地址' };
  const item = listEntry({
    title: meta.title || '', artist: meta.artist || '', url, hash: meta.hash || '',
    albumId: meta.albumId || '', id: meta.id || '', mixSongId: meta.mixSongId || '',
    /* 0.2.71：同 playUrl，QQ 队列也要留住 songmid / media_mid。 */
    songmid: meta.songmid || '', mediaMid: meta.mediaMid || '',
    source: meta.source || '',
    urlAt: Date.now(),
  });
  let insertedAt = -1;
  if (wantInsert) {
    const cur = state.index;
    const p = Math.min(state.queue.length, Math.max(0, cur + Number(meta.insertOffset)));
    if (p > cur) {
      state.queue.splice(p, 0, item);
      /* 队列下标整体后移：窗口映射与随机顺序表要一起挪，不然窗口会认错「下一首」。 */
      state.win = state.win.map((w) => (w.q >= p ? { ...w, q: w.q + 1 } : w));
      if (orderCache && orderCache.length === state.queue.length - 1) {
        const shifted = orderCache.map((i) => (i >= p ? i + 1 : i));
        /* 插在「上一首刚插进来的那首」后面；还没有就接在当前之后。 */
        const anchorNew = (p - 1 > cur && shifted.includes(p - 1)) ? p - 1 : cur;
        const at = shifted.indexOf(anchorNew);
        shifted.splice(at >= 0 ? at + 1 : shifted.length, 0, p);
        orderCache = shifted;
        writeOrder(orderCache);
      }
      insertedAt = p;
    }
  }
  if (insertedAt < 0) state.queue.push(item);
  if (state.index < 0) {
    state.index = 0;
    saveNow(state.queue[0]);
  }
  if (mode === 'limit') await trimTo(limit);
  await rebuildWin();
  saveList();
  return { ok: true, queued: state.queue.length, insertAt: insertedAt };
}

/**
 * 4.0.38（用户口径 2026-12-21）：整张歌单「播放全部」不再逐首取链再入队。
 * 这里一次把元数据（歌名/歌手/源/ID/hash）写进队列，**一条链接都不取**，
 * 也不往 MPV 里塞 —— 随后由 playAt(0) 现取第一首的链起播，之后每次切歌
 * 由 ensureNext 只补「下一首」。这样点「全部」是瞬间完成，取链全在后台静默进行。
 */
export function resetQueue(items = [], { shuffleOrder = false } = {}) {
  let list = (Array.isArray(items) ? items : [])
    .filter((x) => x && (x.title || x.name))
    .map((x) => listEntry({
      ...x,
      title: x.title || x.name,
      url: '',
      urlAt: 0,
    }));
  /* 4.0.38（用户口径 2026-12-21）：加歌单时先看播放模式 ——
     随机模式下就把整批先洗成随机顺序再排进队列（并落一张恒等 order 表，
     让「这一遍的顺序」固定下来，不再被下一次 ensureOrder 重洗）；
     顺序 / 循环 / 单曲这些模式按歌单原顺序一口气排进去。 */
  const n = list.length;
  const ordered = shuffleOrder && n > 1;
  if (ordered) {
    for (let i = n - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = list[i]; list[i] = list[j]; list[j] = t;
    }
  }
  state.queue = list;
  state.index = -1;
  state.win = [];
  if (ordered) {
    orderCache = Array.from({ length: n }, (_, i) => i);
    writeOrder(orderCache);
  } else {
    orderCache = null;
    try { unlinkSync(ORDER_FILE); } catch { /* 本来就没有 */ }
  }
  saveList();
  return { ok: true, count: list.length, shuffled: ordered, first: (list[0] && list[0].title) || '' };
}

/** 4.0.38（用户口径 2026-12-21）：AI 点歌「一口气加全部」——
 *  只把元数据追加到队列尾部（不取链、不碰 MPV、一次落盘），之后由 ensureNext 逐首现取链。
 *  随机模式下新追加的歌按排进来的先后接在随机顺序表后面（沿用 ensureOrder 的既有口径）。 */
export function appendMeta(items = []) {
  const add = (Array.isArray(items) ? items : [])
    .filter((x) => x && (x.title || x.name))
    .map((x) => listEntry({ ...x, title: x.title || x.name, url: '', urlAt: 0 }));
  if (!add.length) return { ok: true, count: 0, total: state.queue.length };
  state.queue = state.queue.concat(add);
  saveList();
  if (readMode() === 'shuffle') ensureOrder();
  /* 追加完就静默把「下一首」投进窗口（取不到链会自己删歌继续），别等第一首播完才现取。 */
  void ensureNext().catch(() => {});
  return { ok: true, count: add.length, total: state.queue.length };
}

/** 4.0.41（用户口径 2026-12-24）：AI「全都放 / 多首一起排」也不逐首取链了 ——
 *  第一首由调用方取链起播，剩下这一批**只把元数据插到「当前之后」**（紧跟当前、再往后依次），
 *  之后每次切歌由 ensureNext 现取那一首的链。
 *  offset=1 就是「插在当前这首后面」，多首按传入顺序排成一串，和老队列里后面的歌一起往后挪。 */
export function insertMeta(items = [], { offset = 1 } = {}) {
  const add = (Array.isArray(items) ? items : [])
    .filter((x) => x && (x.title || x.name))
    .map((x) => listEntry({ ...x, title: x.title || x.name, url: '', urlAt: 0 }));
  if (!add.length) return { ok: true, count: 0, total: state.queue.length, at: -1 };
  let at = -1;
  if (state.index >= 0) {
    at = Math.min(state.queue.length, state.index + Math.max(1, Number(offset) || 1));
  }
  if (at < 0) {
    state.queue = state.queue.concat(add);
  } else {
    state.queue.splice(at, 0, ...add);
    /* 插进来以后：窗口里排在插入点之后的下标整体后移，随机顺序表也一起重排。 */
    state.win = state.win.map((w) => (w.q >= at ? { ...w, q: w.q + add.length } : w));
    if (orderCache) {
      const shifted = orderCache.map((i) => (i >= at ? i + add.length : i));
      orderCache = [
        ...shifted.filter((i) => i < at),
        ...add.map((_, k) => at + k),
        ...shifted.filter((i) => i >= at),
      ];
      writeOrder(orderCache);
    }
  }
  saveList();
  /* 插完静默把「下一首」投进窗口（取不到链会自己删歌继续），别等当前这首放完才现取。 */
  void ensureNext().catch(() => {});
  return { ok: true, count: add.length, total: state.queue.length, at };
}

export async function toggle() {  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  if (s.idle) return { ok: false, error: 'mpv 没在放歌' };
  touch();
  const target = !s.pause;
  await ipc(['set_property', 'pause', target]);
  return { ok: true, pause: target, title: s.title };
}

export async function setPause(on) {
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  touch();
  await ipc(['set_property', 'pause', on === true]);
  return { ok: true, pause: on === true };
}

/** 0.2.54：盘上记着的音量（MPV 没跑时，状态条就显示这个 —— 它就是下次起播用的值）。 */
export function savedVolume() {
  return readVolume();
}

export async function setVolume(v) {
  const n = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  const s = await status();
  /* 0.2.54（用户口径）：状态条上的音量就是唯一标准 —— 没在放歌的时候拖滑杆，
     只记下来、别为了一个音量把 mpv 拉起来（那只会在下次起播时按这个值设）。 */
  if (!s) {
    state.volume = n;
    writeVolume(n);
    touch();
    return { ok: true, volume: n, saved: true, started: false };
  }
  touch();
  await ipc(['set_property', 'volume', n]);
  state.volume = n;
  /* 0.2.54：调过就记住，MPV 下次重建还是这个音量（默认 100）。 */
  writeVolume(n);
  const after = await status();
  return { ok: true, volume: after ? Math.round(after.volume) : n };
}

export async function seekTo(sec) {
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  const t = Math.max(0, Number(sec) || 0);
  touch();
  await ipc(['seek', t, 'absolute']);
  return { ok: true, timePos: t };
}

/** 从播放列表里删掉指定位置（面板上的叉）。
 *  3.0.20：`index` 是**我们队列的下标**，窗口里只有 2~3 项，所以先换算成 MPV 里的位置。
 *  删当前这首：按用户口径「立即打断、直接放下一首」—— mpv 后面还有项时它自己切，
 *  没有就由我们补投并开播。 */
export async function removeAt(index) {
  if (!state.queue.length) state.queue = readList();
  await rebuildWin();
  const target = Number(index);
  if (!Number.isInteger(target) || target < 0 || target >= state.queue.length) return { ok: false, error: '队列里没有这一首' };
  const wasCurrent = target === state.index;
  const it = state.queue[target];
  const up = await ensureRunning(state.volume);
  if (up) {
    const w = state.win.find((x) => x.q === target);
    if (w) {
      const pl = await prop('playlist');
      const at = Array.isArray(pl) ? pl.findIndex((e) => Number(e && e.id) === w.eid) : -1;
      if (at >= 0) {
        const r = await ipc(['playlist-remove', at], 3000);
        if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不删这一首' };
      }
    }
  }
  state.queue.splice(target, 1);
  fixOrderAfterRemove(target);
  if (target < state.index) state.index -= 1;
  state.win = state.win
    .filter((x) => x.q !== target)
    .map((x) => (x.q > target ? { ...x, q: x.q - 1 } : x));
  if (wasCurrent) {
    if (state.index >= state.queue.length) state.index = state.queue.length - 1;
    /* 删当前项时 mpv 会停住（实测：后面有项它会自动切，没有就进 idle）。
       统一按用户口径处理：立刻放下一首。 */
    if (state.index >= 0) await playAt(state.index);
  } else {
    await ensureNext();
    await pruneWin();
  }
  if (!state.queue.length) {
    state.index = -1;
    try { unlinkSync(NOW_FILE); } catch { /* 本来就没有 */ }
  } else if (state.index >= state.queue.length) {
    state.index = state.queue.length - 1;
  }
  saveList();
  if (state.index >= 0 && state.queue[state.index]) saveNow(state.queue[state.index]);
  return { ok: true, index: state.index, title: it.title, queue: state.queue.map((x) => ({ title: x.title, artist: x.artist })) };
}

export async function stop() {
  const s = await status();
  if (!s) return { ok: true, note: '本来就没在跑' };
  await ipc(['quit']);
  /* 3.0.20（用户口径）：队列是我们的真源，MPV 只是播放器 ——
     收掉播放器不等于清空队列，所以 mpv-list.json / mpv-now.json 都保留。 */
  state.win = [];
  state.startedAt = 0;
  return { ok: true };
}

/** 当前正在放的这一首（队列里记的那条，带 url/hash，切歌时要用）。 */
export function current(pos = -1) {
  const mem = state.queue.length ? state.queue : readList();
  const at = Number.isInteger(pos) && pos >= 0 ? pos : state.index;
  if (at >= 0 && mem[at]) {
    const hit = mem[at];
    /* 0.2.45：队列里这一格标题被清空（例如别的进程刚追加新歌）时，
       用 mpv-now 补回来，但必须先核对 URL，绝不能把上一首的歌名贴过来。 */
    if (!String(hit.title || '').trim()) {
      const now = readNow();
      if (now && urlKey(now.url) === urlKey(hit.url) && cleanMpvTitle(now.title)) {
        return { ...hit, ...listEntry({ ...now, title: cleanMpvTitle(now.title) }) };
      }
    }
    return hit;
  }
  /* 0.2.24：调用方明确给了 MPV playlist-pos，但内存/落盘队列里没有这一格时，
     宁可返回空，也不能退回上一首的 mpv-now —— 那会把上一首的 ID 配到当前歌名上。 */
  if (Number.isInteger(pos) && pos >= 0) return null;
  return readNow();
}

/** 设置播放模式：off / loop（列表循环）/ shuffle（随机）/ single（单曲循环）。
 *  3.0.20（用户口径）：MPV 的播放列表由我们控 —— 除「单曲」用 MPV 的 loop-file，
 *  其余模式**都不让 MPV 自己随机/循环**（它只有窗口里的 2~3 项，一循环就锁在那几首上）。
 *  随机顺序由 ensureOrder() 在本地洗一次并固定。 */
export async function setMode(mode) {
  const m = ['off', 'loop', 'shuffle', 'single'].includes(String(mode)) ? String(mode) : 'off';
  const s = await status();
  if (!s) return { ok: false, error: 'mpv 没在跑' };
  touch();
  try {
    if (m === 'single') {
      await ipc(['set_property', 'loop-file', 'inf'], 2000);
      await ipc(['set_property', 'loop-playlist', 'no'], 2000);
      await ipc(['set_property', 'shuffle', false], 2000);
    } else {
      await ipc(['set_property', 'loop-file', 'no'], 2000);
      await ipc(['set_property', 'loop-playlist', 'no'], 2000);
      await ipc(['set_property', 'shuffle', false], 2000);
      /* 第一次切进随机（或从别的模式切回来）重新洗一次；
         一直停在随机上就不洗 —— 用户口径「不动它就是这个顺序」。 */
      if (m === 'shuffle') {
        const prev = readMode();
        if (prev !== 'shuffle') reshuffle();
        else ensureOrder();
      }
    }
    /* 0.2.53：他切过就记住，MPV 下次起来按这个来；默认是随机（见 DEFAULT_MODE） */
    writeMode(m);
    /* 模式变了「下一首是谁」就变了，窗口里那一首可能不再该是下一首：
       先撤掉旧预投，再按新模式重排窗口。 */
    if (m !== 'single') { await dropNextInWindow(); await ensureNext(); await pruneWin(); }
    return { ok: true, mode: m };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 0.2.53：插件启动时补一次播放模式。
 *  MPV 是常驻进程，往往关掉 Coopanion 也不退出 —— 只在 `ensureRunning` 里设的话，
 *  一直开着的那个 MPV 永远轮不到「默认随机」。这里探一下：在跑就按盘上的模式设一遍。 */
export async function ensureMode() {
  const s = await status();
  if (!s) return { ok: false, reason: 'no-mpv' };
  return setMode(readMode());
}

/** 0.2.55 / 0.2.56（用户口径）：让 MPV 退出。
 *  先 IPC `quit` 让它自己收尾（复用已有管道连接，不起任何新进程）；
 *  1.2 秒还不退，才按自己记的 PID `process.kill` 强杀（几微秒，先确认还是 mpv.exe）。 */
export async function quitMpv(reason = 'idle') {
  const alive = await status();
  const pid = readPid();
  if (!alive) {
    clearPid(pid);
    return { ok: true, reason, note: '本来就没在跑', killed: [] };
  }
  try { await ipc(['quit'], 1500); } catch { /* 管道这时候已经断了也正常 */ }
  await new Promise((r) => setTimeout(r, 1200));
  let killed = [];
  if (await status()) {
    const r = await killRecordedMpv();
    killed = r.killed || [];
    await new Promise((r2) => setTimeout(r2, 400));
  } else {
    clearPid(pid);
  }
  state.startedAt = 0;
  afOnProc = null;
  return { ok: true, reason, killed };
}

/** 0.2.55（用户口径）：空闲 10 分钟就把 MPV 收掉 —— 判据是「真没加载任何文件」（idle），
 *  暂停在中途的不算：那还算在听，杀了他会丢位置。 */
async function idleTick() {
  /* 3.0.20：常驻模式下不判空闲（只在关掉「不随宿主」时才恢复 10 分钟自收）。 */
  if (keepAlive) return { ok: true, skipped: 'keepalive' };
  const s = await status();
  if (!s) return { ok: true, skipped: 'no-mpv' };
  if (!s.idle) { touch(); return { ok: true, skipped: 'busy' }; }
  const idleFor = Date.now() - lastActiveAt;
  if (idleFor < IDLE_KILL_MS) return { ok: true, skipped: 'young', idleFor };
  return quitMpv('idle');
}

export function startIdleWatch() {
  if (idleTimer) return;
  idleTimer = setInterval(() => { idleTick().catch(() => {}); }, IDLE_TICK_MS);
  if (idleTimer.unref) idleTimer.unref();
}

export function stopIdleWatch() {
  if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
}

/** 自测用：立刻跑一次空闲判定（不等到 30 秒的 tick）。 */
export async function idleCheckNow() { return idleTick(); }

/** 队列里切到指定下标（播放列表点击用）。3.0.20 起走窗口：窗口里有的直接切，没有就重新投。 */
export async function jumpToIndex(index) {
  if (!state.queue.length) state.queue = readList();
  return jumpToIndexNew(index);
}

/** 队列里切到下一首 / 上一首（3.0.20：由我们的顺序决定，不再让 MPV 随机跳）。 */
async function jumpTo(delta) {
  if (!state.queue.length) state.queue = readList();
  await rebuildWin();
  const target = delta > 0 ? nextQ(state.index) : prevQ(state.index);
  if (target < 0) return { ok: false, error: delta > 0 ? '队列里没有下一首了' : '已经是第一首了' };
  return jumpToIndexNew(target);
}

/** 随机模式：从队列里随机挑一首，不按顺序、不走到头就停。 */
async function jumpRandom() {
  if (!state.queue.length) state.queue = readList();
  const s = await status();
  if (s && Number.isInteger(s.playlistPos) && s.playlistPos >= 0) state.index = s.playlistPos;
  const len = state.queue.length;
  if (!len) return { ok: false, error: '队列是空的' };
  if (len === 1) return jumpToIndex(0);
  let target = Math.floor(Math.random() * len);
  if (target === state.index) target = (target + 1) % len;
  return jumpToIndex(target);
}

/* 3.0.20：上下首一律按我们排好的顺序走（随机走 order，循环走环形），
   不再让 MPV 的 shuffle 自己摇 —— 那会打破「序列固定」的语义。 */
export async function next() {
  if (!state.queue.length) state.queue = readList();
  await rebuildWin();
  const target = nextQ(state.index);
  if (target < 0) return { ok: false, error: '队列里没有下一首了' };
  return jumpToIndexNew(target);
}

export async function prev() {
  if (!state.queue.length) state.queue = readList();
  await rebuildWin();
  const target = prevQ(state.index);
  if (target < 0) return { ok: false, error: '已经是第一首了' };
  return jumpToIndexNew(target);
}

/* ================================================================== */
/* 3.0.20 播放窗口（事件驱动）                                          */
/*                                                                     */
/* 用户口径：MPV 的播放列表完全由我们控制，它只当播放器。              */
/*   · 窗口固定 [上一首, 当前, 下一首]，队列的唯一真源在 state.queue；  */
/*   · URL 临投现取 + 投前验活（Range: bytes=0-0），不靠猜过期时间；    */
/*   · 当前是谁只认 MPV 的事件（start-file / end-file），不靠轮询猜；   */
/*   · MPV 侧 shuffle / loop-playlist 全关，随机与循环由我们排。        */
/* ================================================================== */

const WIN_SIZE = 3;
const PRELOAD_SEC = 60;                 // 剩多少秒把下一首投进去
const URL_FRESH_MS = 8 * 3600 * 1000;   // 链超过 8 小时当旧链，重投前重取
const WHEEL_TICK_MS = 1500;
const ORDER_FILE = statePath('mpv-order.json');

/** URL 来源：由 world.js 注入（按 source 走 neteaseUrl / kugouUrl / qqVkey）。
 *  返回 '' 表示取不到。mpvio 自己不引 playlink，避免循环依赖。 */
let urlProvider = null;
export function setUrlProvider(fn) { urlProvider = fn || null; }

/* ---------------- 顺序（随机由我们排） ---------------- */

let orderCache = null;
function readOrder() {
  try {
    const j = JSON.parse(readFileSync(ORDER_FILE, 'utf8')) || {};
    if (Array.isArray(j.order)) return j.order.filter((n) => Number.isInteger(n));
    return null;
  } catch { return null; }
}
function writeOrder(order) {
  try {
    writeFileSync(ORDER_FILE, JSON.stringify({ order, at: Date.now() }), 'utf8');
  } catch { /* 记不下就这轮用内存的 */ }
}
/** 洗牌一次并固定：队列长度没变就沿用盘上同长的顺序。
 *  用户口径「点了随机只打乱一次，不动它就一直这个顺序」。 */
function ensureOrder(force = false) {
  const n = state.queue.length;
  if (!n) return [];
  if (!force && orderCache && orderCache.length === n) return orderCache;
  const disk = readOrder();
  if (!force && disk && disk.length === n) { orderCache = disk; return orderCache; }
  /* 4.0.27（用户实测「把热歌榜前十名都放」）：随机模式下只要队列长度变了，
     这里就整队重洗 —— 新排进来的 10 首全被打乱，「后面一首接一首」就变成了乱序。
     口径：随机只对**原来那一批**生效一次；后来追加的歌按排进来的先后接在后面。 */
  if (!force) {
    const base = (orderCache && orderCache.length) ? orderCache : (disk || null);
    if (base && base.length && base.length < n) {
      const seen = new Set(base);
      const tail = [];
      for (let i = 0; i < n; i += 1) if (!seen.has(i)) tail.push(i);
      if (base.every((i) => Number.isInteger(i) && i >= 0 && i < n) && tail.length === n - base.length) {
        orderCache = base.concat(tail);
        writeOrder(orderCache);
        return orderCache;
      }
    }
  }
  const idx = Array.from({ length: n }, (_, i) => i);
  for (let i = idx.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
  }
  orderCache = idx;
  writeOrder(idx);
  return idx;
}
export function reshuffle() {
  orderCache = null;
  return ensureOrder(true);
}

/** 队列里删掉第 target 项后，把随机顺序里的下标一起修正。 */
function fixOrderAfterRemove(target) {
  if (!orderCache) return;
  const n = state.queue.length;                 // 调用方已 splice 过，这里拿到的是删后的长度
  const next = orderCache
    .filter((q) => q !== target)
    .map((q) => (q > target ? q - 1 : q));
  if (next.length !== n || next.some((q) => q < 0 || q >= n)) {
    orderCache = null;
    try { unlinkSync(ORDER_FILE); } catch { /* 本来就没有 */ }
    return;
  }
  orderCache = next;
  writeOrder(next);
}

/** 4.0.37（用户口径）：把一条插到「当前这首」的后面，窗口下标与随机顺序表一起对齐。
 *  返回插进去之后的下标。 */
function insertAfterCurrent(item) {
  const cur = state.index;
  const p = Math.min(state.queue.length, Math.max(0, cur + 1));
  state.queue.splice(p, 0, item);
  state.win = state.win.map((w) => (w.q >= p ? { ...w, q: w.q + 1 } : w));
  if (orderCache && orderCache.length === state.queue.length - 1) {
    const shifted = orderCache.map((i) => (i >= p ? i + 1 : i));
    const atCur = shifted.indexOf(cur);
    shifted.splice(atCur >= 0 ? atCur + 1 : shifted.length, 0, p);
    orderCache = shifted;
    writeOrder(orderCache);
  }
  return p;
}

/** 4.0.37：同一首已经排在别的位置 —— 先摘出来，再插到当前这首后面。
 *  这样队列中间的歌不会因为「跳到那一首」被整段跳过。 */
function moveQToAfterCurrent(dupQ) {
  const cur = state.index;
  const item = state.queue.splice(dupQ, 1)[0];
  state.win = state.win.filter((w) => w.q !== dupQ).map((w) => (w.q > dupQ ? { ...w, q: w.q - 1 } : w));
  if (cur > dupQ) state.index = cur - 1;
  fixOrderAfterRemove(dupQ);
  return insertAfterCurrent(item);
}

/** 下一首在队列里的下标（按当前模式算）。-1 = 没有下一首。 */
function nextQ(q) {
  const n = state.queue.length;
  if (!n) return -1;
  const m = readMode();
  if (m === 'single') return q >= 0 ? q : 0;      // 单曲：同一首（MPV loop-file 也开着）
  if (m === 'shuffle') {
    const ord = ensureOrder();
    const at = ord.indexOf(q);
    if (at < 0) return ord[0] === undefined ? -1 : ord[0];
    if (at + 1 < ord.length) return ord[at + 1];
    /* 4.0.37（用户口径）：随机一轮放到最后一首就重新洗牌，接着放下一轮 ——
       原来这里直接返回 -1，兜底又把当前歌重播一遍，听感就是「卡在这首不停放」。 */
    if (n <= 1) return -1;
    const rest = [];
    for (let i = 0; i < n; i += 1) if (i !== q) rest.push(i);
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = rest[i]; rest[i] = rest[j]; rest[j] = t;
    }
    /* 刚播完的这首排在新一轮的开头（= 当前位置），下一首只从其余的歌里出。 */
    orderCache = [q].concat(rest);
    writeOrder(orderCache);
    return rest[0];
  }
  if (m === 'loop') return (q + 1) % n;
  return q + 1 < n ? q + 1 : -1;                  // off
}

/** 上一首在队列里的下标（按当前模式算）。-1 = 没有上一首。 */
function prevQ(q) {
  const n = state.queue.length;
  if (!n) return -1;
  const m = readMode();
  if (m === 'single') return q >= 0 ? q : 0;
  if (m === 'shuffle') {
    const ord = ensureOrder();
    const at = ord.indexOf(q);
    if (at <= 0) return -1;
    return ord[at - 1];
  }
  if (m === 'loop') return (q - 1 + n) % n;
  return q > 0 ? q - 1 : -1;
}

/* ---------------- 取链 + 验活 ---------------- */

/** 投前验活：只取 1 字节，200/206 且像音频就算可用。 */
async function probeUrl(url) {
  /* #77：本地文件不能走 HTTP —— 判一下文件还在就算可用（删了就当失效，让上层去重取）。 */
  if (isLocalPath(url)) {
    try { return existsSync(url); } catch { return false; }
  }
  try {
    const r = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-0', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    const ct = String(r.headers.get('content-type') || '').toLowerCase();
    try { await r.body?.cancel(); } catch { /* 不读正文 */ }
    if (r.status !== 200 && r.status !== 206) return false;
    if (!ct) return true;                                   // CDN 不给类型时不卡
    return /audio|mpeg|octet-stream|mp4|flac/.test(ct);
  } catch { return false; }
}

/** 拿一首可用的直链：新鲜的直接用，旧的/失败的现取并验活。写回队列。 */
async function urlFor(q) {
  const it = state.queue[q];
  if (!it) return '';
  const fresh = it.url && Date.now() - (Number(it.urlAt) || 0) < URL_FRESH_MS;
  let url = '';
  if (fresh && await probeUrl(it.url)) return it.url;
  if (urlProvider) {
    try { url = String((await urlProvider(it)) || ''); } catch { url = ''; }
  }
  if (!url) url = String(it.url || '');
  if (!url) return '';
  if (!(await probeUrl(url))) return '';
  it.url = url;
  it.urlAt = Date.now();
  state.queue[q] = it;
  saveList();
  return url;
}

/* ---------------- 窗口 ---------------- */

function findQByUrl(url, skip = null, title = '', wantId = '') {
  const u = urlKey(url);
  if (!u) return -1;
  /* 2026-12-05（用户报障：酷狗模式下每首都要点几次才播）：
     酷狗/QQ 直链带时效签名（`/202612051411/<sig>/v3/<32 位 hash>/…`），
     过一段时间签名换了，完整 URL 就比不上了 —— 队列里明明有这一首，
     却认不出来，当前项和下一首都跟着错位。先按完整 URL，再按 32 位 hash，
     最后按 id 认。 */
  const h = hashFromUrl(u);
  const i0 = idFromUrl(u);
  let byHash = -1;
  let byId = -1;
  for (let i = 0; i < state.queue.length; i += 1) {
    if (skip && skip.has(i)) continue;
    const it = state.queue[i] || {};
    if (urlKey(it.url) === u) return i;
    if (byHash < 0 && h) {
      const ih = String(it.hash || '').toUpperCase();
      if (ih ? ih === h : hashFromUrl(it.url) === h) byHash = i;
    }
    if (byId < 0 && i0) {
      const iid = String(it.id || it.mixSongId || '');
      if (iid ? iid === i0 : idFromUrl(it.url) === i0) byId = i;
    }
  }
  if (byHash >= 0) return byHash;
  if (byId >= 0) return byId;
  /* 2026-12-06（用户报障 2026-12-06：点《十年》「怎么都放不出来」）：
     网易云直链是 `m701.music.126.net/<时间>/<hex>/ymusic/...`，URL 里既没有 id= 也没有
     32 位 hash，前三层全认不出来；一旦队列里同名攒了两条以上，「同名唯一」也不命中，
     于是每点一次就再 append 一条（实测队列里同一首攒了 7 条），旧条目那条过期的
     直链又被 MPV 拿去放，播不动就自动跳下一首。
     调用方手里有 meta id（网易 songId / 酷狗 MixSongID）时，直接按 id 认。 */
  const wid = String(wantId == null ? '' : wantId).trim();
  if (wid) {
    for (let i = 0; i < state.queue.length; i += 1) {
      if (skip && skip.has(i)) continue;
      const it = state.queue[i] || {};
      if (String(it.id || '') === wid || String(it.mixSongId || '') === wid) return i;
    }
  }
  /* 最后一级：同名且队列里只此一条，就认它。
     典型场景是「同一首歌换了音源」——队列里是网易的晴天，MPV 放的是酷狗的晴天，
     直链、hash、id 全都不一样，只有歌名能对上；要求唯一命中，同名多版本不猜。 */
  const t = String(cleanMpvTitle(title) || '').replace(/\s+/g, ' ').trim();
  if (t) {
    let hit = -1;
    let cnt = 0;
    for (let i = 0; i < state.queue.length; i += 1) {
      if (skip && skip.has(i)) continue;
      const it = state.queue[i] || {};
      const same = String(it.title || '').replace(/\s+/g, ' ').trim() === t;
      if (same) { cnt += 1; hit = i; }
    }
    if (cnt === 1) return hit;
  }
  return -1;
}

/** 按 MPV 实际的 playlist 重建 `state.win` / `state.index`。
 *  窗口只有 2~3 项，按 eid 认项，不再用 URL 反查整条队列。 */
async function rebuildWin() {
  const pl = await prop('playlist');
  if (!Array.isArray(pl)) return state.win;
  applyPlaylist(pl);
  const it = state.queue[state.index];
  if (it) saveNow(it);
  return state.win;
}

/** 窗口超长就删掉「当前之前」最早的那一项。永远不动正在播的。 */
async function pruneWin() {
  let guard = 0;
  while (state.win.length > WIN_SIZE && guard < 8) {
    guard += 1;
    const curAt = state.win.findIndex((w) => w.q === state.index);
    if (curAt <= 0) break;
    const r = await ipc(['playlist-remove', 0], 3000);
    if (!r || (r.error && r.error !== 'success')) break;
    state.win.shift();
  }
}

/** 4.0.37：切换播放模式时，把当前之后预投的那首从 MPV 窗口里撤掉。
 *  不撤的话从「列表循环」切到「随机」，MPV 里已经排好的旧顺序下一首仍会先播，
 *  随机等于没立刻生效（实测 5 → 6，而不是新顺序的 7）。 */
async function dropNextInWindow() {
  const pl = await prop('playlist');
  if (!Array.isArray(pl) || !pl.length) return;
  const curPos = pl.findIndex((e) => e && e.current === true);
  if (curPos < 0) return;
  let guard = 0;
  while (pl.length > curPos + 1 && guard < 8) {
    guard += 1;
    const r = await ipc(['playlist-remove', pl.length - 1], 3000);
    if (!r || (r.error && r.error !== 'success')) break;
    pl.pop();
  }
  await rebuildWin();
}

/** 保证窗口里有「下一首」。没有就现取链、验活、append。
 *  4.0.38（用户口径 2026-12-21）：整张歌单现在只灌元数据、不预取链，
 *  所以这里必须扛住「这一首取不到链」—— 删掉它、接着试下一首，全程不出声。
 *  以前只返 no-url，队列就此停住，用户在整单播放时会「放着放着没歌了」。 */
async function ensureNext() {
  if (state.index < 0) return { ok: false, reason: 'no-current' };
  let skipped = 0;
  while (skipped < 3) {
    /* 先跟 MPV 对一次账：enqueueUrl / 外部按键都可能让窗口变了，
       不做这一步会重复 append 同一首（实测出过 count=3）。 */
    await rebuildWin();
    const nq = nextQ(state.index);
    if (nq < 0) return { ok: false, reason: 'no-next' };
    if (state.win.some((w) => w.q === nq)) return { ok: true, already: true, q: nq };
    const url = await urlFor(nq);
    if (url) {
      /* 2026-12-05：最后一道闸。win 的映射偶尔认不出（同一首多副本、URL 带时序参数），
         只要 MPV 的 playlist 里已经有这条地址就绝不再 append —— 否则 1.5 秒一轮，
         同一首能被灌几十次，当前播放一直被顶掉。 */
      const pl0 = await prop('playlist');
      if (Array.isArray(pl0)) {
        const u = urlKey(url);
        if (pl0.some((e) => e && urlKey(e.filename) === u)) {
          await rebuildWin();
          return { ok: true, already: true, q: nq };
        }
      }
      const r = await ipc(['loadfile', url, 'append'], 5000);
      if (!r || (r.error && r.error !== 'success')) return { ok: false, reason: 'mpv-reject', q: nq };
      await rebuildWin();
      return { ok: true, q: nq };
    }
    /* 取不到链：从队列里彻底去掉这首，随机顺序与窗口下标一起修正，再试下一首。 */
    const gone = state.queue.splice(nq, 1)[0] || null;
    fixOrderAfterRemove(nq);
    state.win = state.win.map((w) => (w.q > nq ? { ...w, q: w.q - 1 } : w));
    saveList();
    if (gone) state.lastErr = `跳过取不到链的：${gone.title || gone.id || ''}`;
    skipped += 1;
  }
  return { ok: false, reason: 'no-url' };
}

/** 直接让某一首开始播：投它 + 投下一首 + 删掉多余的。用于点歌/切歌。 */
export async function playAt(q, { autoPlay = true } = {}) {
  const target = Number(q);
  if (!Number.isInteger(target) || target < 0 || target >= state.queue.length) {
    return { ok: false, error: '队列里没有这一首' };
  }
  const up = await ensureRunning(state.volume);
  if (!up) return { ok: false, error: 'mpv 没在跑' };
  const url = await urlFor(target);
  if (!url) return { ok: false, error: '取不到可用直链' };
  /* 清空窗口重投，保证顺序干净：当前 + 下一首。 */
  await ipc(['playlist-clear'], 3000);
  state.win = [];
  const r = await ipc(['loadfile', url, 'replace'], 5000);
  if (!r || (r.error && r.error !== 'success')) return { ok: false, error: 'mpv 不收这个地址' };
  state.index = target;
  state.queue[target].url = url;
  state.queue[target].urlAt = Date.now();
  saveList();
  saveNow(state.queue[target]);
  state.startedAt = Date.now();
  await ipc(['set_property', 'pause', false], 2000);
  await rebuildWin();
  await ensureNext();
  return { ok: true, index: state.index, title: state.queue[target].title };
}

/** 队列里切到指定下标（面板点击用）。 */
export async function jumpToIndexNew(index) {
  const target = Number(index);
  if (!Number.isInteger(target) || target < 0 || target >= state.queue.length) {
    return { ok: false, error: '队列里没有这一首' };
  }
  /* 目标已经在窗口里：直接让 MPV 切过去，不用重新取链。 */
  const hit = state.win.find((w) => w.q === target);
  if (hit) {
    const pl = await prop('playlist');
    const idx = Array.isArray(pl) ? pl.findIndex((e) => Number(e && e.id) === hit.eid) : -1;
    if (idx >= 0) {
      const r = await ipc(['playlist-play-index', idx], 5000);
      if (r && (!r.error || r.error === 'success')) {
        state.index = target;
        saveNow(state.queue[target]);
        saveList();
        await ipc(['set_property', 'pause', false], 2000);
        return { ok: true, index: target, title: state.queue[target].title };
      }
    }
  }
  return playAt(target);
}

/* ---------------- 事件长连接 ---------------- */

let evSock = null;
let evReconnect = null;
let evSeq = 0;
const evPending = new Map();
const evQ = [];
let evBusy = false;
let wheelTimer = null;
let lastIdleAt = 0;
/* 4.0.16（用户口径 2026-12-06）：确认 MPV 是暂停/空闲 → 滚轮不工作，等播放事件再叫醒。
   暂停时它本来就没活可干（不算剩余、不投歌），1.5 秒空问一次纯浪费。 */
let wheelAsleep = false;
let wheelAsleepAt = 0;
const WHEEL_GUARD_MS = 20_000;   // 睡着时的兜底探测，防事件管道掉线睡死
const END_HISTORY_MAX = 20;

/* 4.0.13（用户口径 2026-12-06）：「没在放就不采样」。
   采样器睡着以后靠 MPV 自己的事件叫醒 —— 不轮询，省掉空闲时的全部查询开销。
   start-file：换歌/自动续播；property-change(pause=false)：点播放/暂停恢复。 */
const wakeCbs = [];
export function onWake(cb) {
  if (typeof cb !== 'function') return () => {};
  if (!wakeCbs.includes(cb)) wakeCbs.push(cb);
  return () => {
    const i = wakeCbs.indexOf(cb);
    if (i >= 0) wakeCbs.splice(i, 1);
  };
}

/* 2026-12-06（用户口径）：「直接用 MPV 的命令判断有没有切换和播放」——
   start-file 就是「切歌了」这一刻，比面板轮询准，也不看是谁点的。
   onSwitch 只报切换（不同于 onWake 还包含暂停后恢复）。 */
const switchCbs = [];
export function onSwitch(cb) {
  if (typeof cb !== 'function') return () => {};
  if (!switchCbs.includes(cb)) switchCbs.push(cb);
  return () => {
    const i = switchCbs.indexOf(cb);
    if (i >= 0) switchCbs.splice(i, 1);
  };
}
function fireSwitch(info) {
  for (const cb of switchCbs.slice()) {
    try { cb(info); } catch { /* 回填失败不影响播放 */ }
  }
}
function fireWake(why) {
  /* 4.0.16：播放事件到了 → 滚轮立刻复工（先醒，再补一次读，接上预投节奏）。 */
  if (wheelAsleep) {
    wheelAsleep = false;
    wheelAsleepAt = 0;
    if (wheelTimer) wheelTick().catch(() => {});
  }
  for (const cb of wakeCbs.slice()) {
    try { cb(why); } catch { /* 叫醒失败不影响播放 */ }
  }
}

function evLog(...a) {
  if (process.env.MPVIO_DEBUG) console.log('[mpvio]', ...a);
}

/** 长连接上发一条命令（比每条新开 socket 便宜得多）。 */
function evCmd(commands, timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!evSock || evSock.destroyed) return resolve(null);
    const id = ++evSeq;
    const timer = setTimeout(() => { evPending.delete(id); resolve(null); }, timeoutMs);
    evPending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    try {
      evSock.write(`${JSON.stringify({ command: commands, request_id: id })}\n`);
    } catch {
      clearTimeout(timer); evPending.delete(id); resolve(null);
    }
  });
}

async function evGet(name, timeoutMs = 3000) {
  const r = await evCmd(['get_property', name], timeoutMs);
  return r && r.error === 'success' ? r.data : null;
}

/** 事件入口：串行处理，避免两次 refill 撞在一起。 */
function pushEvent(e) {
  evQ.push(e);
  if (!evBusy) pumpEvents();
}

async function pumpEvents() {
  if (evBusy) return;
  evBusy = true;
  try {
    while (evQ.length) {
      const e = evQ.shift();
      try { await handleEvent(e); } catch (err) {
        state.lastErr = `ev:${String((err && err.message) || err).slice(0, 120)}`;
      }
    }
  } finally { evBusy = false; }
}

async function handleEvent(e) {
  const ev = String(e.event || '');
  if (ev === 'property-change' && String(e.name || '') === 'pause') {
    if (e.data === false) fireWake('resume');
    return;
  }
  if (ev === 'start-file') {
    fireWake('start-file');
    /* 2026-12-06（用户口径）：切歌这一刻先通知「回填」，再走窗口维护。
       回填是异步的、不 await —— 不能让它把 refill/预投的节奏拖慢。 */
    fireSwitch({ at: Date.now(), entry: Number(e.playlist_entry_id) || 0 });
    await rebuildWin();
    await ensureNext();
    await pruneWin();
    return;
  }
  if (ev === 'end-file') {
    const reason = String(e.reason || '');
    const eid = Number(e.playlist_entry_id) || 0;
    evLog('end-file', reason, eid);
    if (reason === 'eof') {
      /* 正常播完：MPV 会自己接窗口里的下一项（实测零间隙）。
         如果窗口里没有下一项（预投没赶上，播完就停住），这里补投并开播。 */
      await rebuildWin();
      await ensureNext();
      const idleNow = await prop('idle-active');
      if (idleNow === true && state.queue.length) {
        /* 4.0.37（用户口径）：没有下一首就停在这里，不再回第 0 首、也不重播当前——
           原来那两句兜底正是「随机放到最后一首后一直放同一首」的来源。 */
        const nq = nextQ(state.index);
        if (nq >= 0 && nq !== state.index) await playAt(nq);
      }
      return;
    }
    if (reason === 'error') {
      /* 这首打不开（403 / 链过期）：重取链替换掉这一项，重试一次。 */
      const w = state.win.find((x) => x.eid === eid) || state.win.find((x) => x.q === state.index);
      if (!w) return;
      const it = state.queue[w.q];
      if (!it) return;
      it.urlAt = 0;                     // 强制重取
      const url = await urlFor(w.q);
      if (!url) {
        state.lastErr = `bad-url:${String(it.title || '').slice(0, 40)}`;
        return;
      }
      const pl = await prop('playlist');
      const idx = Array.isArray(pl) ? pl.findIndex((x) => Number(x && x.id) === eid) : -1;
      if (idx < 0) return;
      await ipc(['loadfile', url, 'append'], 5000);
      await rebuildWin();
      const pl2 = await prop('playlist');
      const newIdx = Array.isArray(pl2) ? pl2.length - 1 : -1;
      if (newIdx >= 0) {
        await ipc(['playlist-move', newIdx, idx], 3000);
        await ipc(['playlist-play-index', idx], 3000);
      }
      await rebuildWin();
      return;
    }
    /* stop：我们主动切/删引起的，状态已由调用方维护，这里只对齐。 */
    if (reason === 'stop') await rebuildWin();
    return;
  }
  if (ev === 'idle') {
    /* 窗口播空进 idle：循环/随机模式下接着放下一首；off 模式到头就停。
       防抖 3 秒，避免一次 idle 被重复处理成多次 playAt。 */
    const now = Date.now();
    if (now - lastIdleAt < 3000) return;
    lastIdleAt = now;
    if (!state.queue.length || state.index < 0) return;
    const nq = nextQ(state.index);
    if (nq < 0) return;
    await playAt(nq);
    return;
  }
}

function attachEvents() {
  if (evSock && !evSock.destroyed) return;
  if (evReconnect) return;
  const sock = net.connect({ path: MPV_PIPE });
  evSock = sock;
  let buf = '';
  sock.on('connect', () => {
    evLog('events connected');
    /* 4.0.13：订阅 pause —— 事件一来就知道用户点了播放/暂停，采样器据此起停。 */
    void evCmd(['observe_property', 1, 'pause'], 3000);
  });
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      let msg;
      try { msg = JSON.parse(s); } catch { continue; }
      if (msg && msg.request_id && evPending.has(msg.request_id)) {
        const cb = evPending.get(msg.request_id);
        evPending.delete(msg.request_id);
        cb(msg);
        continue;
      }
      if (msg && msg.event) pushEvent(msg);
    }
  });
  sock.on('error', () => { /* 交给 close 处理 */ });
  sock.on('close', () => {
    if (evSock === sock) evSock = null;
    for (const [, cb] of evPending) cb(null);
    evPending.clear();
    scheduleReconnect();
  });
}

function scheduleReconnect() {
  if (evReconnect) return;
  evReconnect = setTimeout(() => {
    evReconnect = null;
    attachEvents();
  }, 3000);
  if (evReconnect.unref) evReconnect.unref();
}

/** 每 1.5 秒维护一次窗口：剩 60 秒就补投下一首。 */
async function wheelTick(force) {
  if (!evSock || evSock.destroyed) { attachEvents(); return { ok: false, reason: 'no-events' }; }
  /* 睡着：只每 20 秒探一次，其余 tick 直接返回，一个 IPC 都不发。 */
  if (wheelAsleep && !force && Date.now() - wheelAsleepAt < WHEEL_GUARD_MS) return { ok: true, asleep: true };
  const idle = await evGet('idle-active');
  if (idle === null) return { ok: false, reason: 'no-mpv' };
  if (idle === true) {
    if (state.queue.length && state.index >= 0) {
      const nq = nextQ(state.index);
      if (nq >= 0) await playAt(nq);
    }
    wheelAsleep = true; wheelAsleepAt = Date.now();
    return { ok: true, idle: true };
  }
  /* 暂停 = 没有"剩余时长"可言，也没歌可投 → 睡。恢复靠 property-change(pause=false)。 */
  if (await evGet('pause') === true) {
    wheelAsleep = true; wheelAsleepAt = Date.now();
    return { ok: true, paused: true };
  }
  const dur = Number(await evGet('duration')) || 0;
  const pos = Number(await evGet('time-pos')) || 0;
  if (dur > 0 && dur - pos <= PRELOAD_SEC) await ensureNext();
  else if (!state.win.some((w) => w.q === nextQ(state.index))) await ensureNext();
  await pruneWin();
  return { ok: true, remain: dur > 0 ? Math.max(0, dur - pos) : -1 };
}

/** 4.0.13：确保事件长连接挂着（采样器靠它听「开播」）。幂等，管道没起来会自动重连。 */
export function ensureEvents() {
  attachEvents();
  return !!(evSock && !evSock.destroyed);
}

export function startWheel() {
  attachEvents();
  if (wheelTimer) return;
  wheelTimer = setInterval(() => { wheelTick().catch(() => {}); }, WHEEL_TICK_MS);
  if (wheelTimer.unref) wheelTimer.unref();
}

export function stopWheel() {
  if (wheelTimer) { clearInterval(wheelTimer); wheelTimer = null; }
  wheelAsleep = false; wheelAsleepAt = 0;
  if (evReconnect) { clearTimeout(evReconnect); evReconnect = null; }
  if (evSock) { try { evSock.destroy(); } catch { /* 已断 */ } evSock = null; }
}

/** 自测用：立刻跑一次窗口维护。 */
export async function wheelCheckNow() {
  attachEvents();
  await new Promise((r) => setTimeout(r, 400));
  return wheelTick();
}

