/**
 * 歌词窗喂数据：把「现在放到第几秒」翻译成「该显哪一句」。
 *
 * 口径（用户逐轮拍板）：
 *   · 三行 = 上：AI 说的话（小字）｜中：当前歌词｜下：下一句歌词
 *   · 跟着当前音源走：网易云客户端读 CDP 进度，酷狗/QQ 客户端读各自 SMTC 进度，
 *     MPV 读 mpv 的 time-pos —— 都是「正在放这一首」的真进度，不做墙钟估算
 *   · 切歌就换词（取一次进 data\lyrics\，之后不再联网）
 *   · 暂停/停止：整个歌词窗收掉（界面上消失）；继续播放自动开回来、接着这一句
 *
 * 这个模块只做「读进度 + 挑行 + 写文本文件」，窗口那边照旧每 200ms 读文件重画。
 */
import { readProgress } from './progress.js';
import { readNow, cachedNow } from './nowplaying.js';
import * as mpvio from './mpvio.js';
import { kugouState } from './playerctl.js';
import { qqState } from './qqclient.js';
import { playerNeeds } from './playerpanel.js';
import { readLyric } from './lyric.js';
import { lyricText, lyricSet, lyricConfig, lyricStart, lyricStop, lyricSnapshot } from './lyricwin.js';

const TICK_MS = 500;
const AI_HOLD_MS = 9000;      // AI 那句在窗口上停留多久
const LYRIC_RETRY_MS = 15000; // 这首没取到词，隔一会儿再试（别每 500ms 打一次接口）

let timer = null;
let inFlight = false;
let getCfg = () => ({});

let track = '';         // 当前曲目键（源|歌名|歌手|id）
let lines = [];         // timed: [{t, text}]
let lyricAt = 0;        // 上次取词时间（失败退避用）
let lyricTried = '';    // 上次试过的曲目键
let lyricDead = '';     // 平台明确「这首没词」的曲目键：不再每 15 秒白跑一次接口
let aiText = '';      // 整句（逐字投递时这里不动）
let aiMs = 0;         // 这句话念多久（毫秒），窗口按它铺打字进度
let aiDelay = 0;      // 写完到真的出声之间那段静音/起播延迟（毫秒）
let aiUntil = 0;
let lastCur = '';
let lastNext = '';
let lastSrc = '';
let lastError = '';
let lastWrite = '';
let hiddenForPause = false;   // 暂停/停止时把歌词窗收起来，恢复播放再开回来
let startedAt = 0;

/**
 * AI 说的那句话 → 窗口第一行。
 * 播报、回答、任何「她开口了」的地方都可以直接调，过期自动消失。
 */
export function lyricAi(text, holdMs = AI_HOLD_MS, speakMs = 0, delayMs = 0) {
  const t = String(text == null ? '' : text).replace(/[\r\n]+/g, ' ').trim();
  /* 4.0.40：不再截断。120 字上限是「AI 行只有一行、不换页」那会儿的保险；
     现在已经按宽度切屏逐屏替换，整句多长都能吐完。语音本来也不截，
     文字截了就会出现「声音还在念、字到 120 字就没了」的假不同步。 */
  aiText = t;
  const hold = Math.max(1000, Number(holdMs) || AI_HOLD_MS);
  aiMs = aiText ? Math.max(0, Math.round(Number(speakMs) || 0)) : 0;
  aiDelay = aiText ? Math.max(0, Math.min(8000, Math.round(Number(delayMs) || 0))) : 0;
  aiUntil = aiText ? Date.now() + hold : 0;
  return { ok: true, ai: aiText, until: aiUntil, ms: aiMs, delay: aiDelay };
}

/** 清掉 AI 那一行（换歌、关窗时用）。 */
export function lyricAiClear() {
  aiText = '';
  aiMs = 0;
  aiDelay = 0;
  aiUntil = 0;
}

/** 调试快照。 */
export function feedState() {
  return { running: !!timer, track, lines: lines.length, src: lastSrc, error: lastError, write: lastWrite, since: startedAt };
}

/** 起喂数据（幂等）。cfgFn 每次 tick 都会调，拿到的是最新设置。 */
export function startLyricFeed(cfgFn) {
  if (typeof cfgFn === 'function') getCfg = cfgFn;
  if (timer) return { ok: true, already: true };
  startedAt = Date.now();
  timer = setInterval(() => { void tick(); }, TICK_MS);
  if (typeof timer.unref === 'function') timer.unref();
  void tick();
  return { ok: true };
}

export function stopLyricFeed() {
  if (timer) clearInterval(timer);
  timer = null;
  hiddenForPause = false;
  return { ok: true };
}

/* ---------- 读「现在放到哪」 ---------- */

/**
 * 统一形状：{ playing, pos, title, artist, source }
 * 读不到给 null，且不抛。
 */
async function readPlayhead(cfg) {
  const needs = playerNeeds(cfg || {});
  const sn = (v) => String(v == null ? '' : v).trim();

  if (needs.backend === 'mpv') {
    const s = await mpvio.status();
    if (!s) return { playing: false, pos: null, title: '', artist: '', source: sn((mpvio.current() || {}).source) || needs.source };
    const cur = mpvio.current(s.playlistPos) || {};
    return {
      playing: !!s.playing,
      pos: Number.isFinite(Number(s.timePos)) ? Number(s.timePos) : null,
      title: sn(cur.title) || mpvio.cleanMpvTitle(s.title),
      artist: sn(cur.artist),
      source: sn(cur.source) || needs.source,
      dur: Number(s.duration) || 0,
    };
  }

  if (needs.id === 'kugou-client') {
    const k = await kugouState();
    if (!k) return null;
    return {
      playing: !!k.playing,
      pos: Number(k.pos) >= 0 ? Number(k.pos) : null,
      title: sn(k.title), artist: sn(k.artist), source: 'kugou',
      dur: Number(k.dur) || 0,
    };
  }

  if (needs.id === 'qq-client') {
    const q = await qqState();
    if (!q) return null;
    return {
      playing: !!q.playing,
      pos: Number(q.pos) >= 0 ? Number(q.pos) : null,
      title: sn(q.title), artist: sn(q.artist), source: 'qq',
      dur: Number(q.dur) || 0,
    };
  }

  // 网易云客户端：CDP 进度条最准；歌名歌手走 SMTC（8 秒缓存，不重复起进程）
  const [p, now] = await Promise.all([
    readProgress({ cdpPort: Number((cfg && cfg.cdpPort) || 9229) }),
    cachedNow() ? Promise.resolve(cachedNow()) : readNow().catch(() => null),
  ]);
  const n = now || {};
  return {
    playing: !!(p && p.playing) || !!n.playing,
    pos: p && Number.isFinite(Number(p.t)) ? Number(p.t) : null,
    title: sn(n.title), artist: sn(n.artist), source: 'netease',
    dur: p && Number(p.d) > 0 ? Number(p.d) : 0,
  };
}

/* ---------- 挑行 ---------- */

/* 制作人员名单（合声编写：xxx / 录音助理：xxx）常被平台当成歌词行，歌里不该出现。
   四源取词各自也会剔，这里再兜一层：带这类角色词 + 冒号的短行一律不当歌词。 */
const CREDIT = /(作词|作曲|编曲|制作人|和声|合声|吉他|贝斯|键盘|弦乐|混音|母带|录音|监制|出品|统筹|企划|发行|演唱|原唱|助理|工程|编写|总监|指导|设计|校对)\s*[:：]/

/** 播到第 sec 秒该显哪一句；顺带给出下一句和当前句的译文（跳过空行）。 */
export function pickLines(timed, sec) {
  const arr = Array.isArray(timed)
    ? timed.filter((x) => x && typeof x.text === 'string' && x.text.trim() && !CREDIT.test(x.text.trim()))
    : [];
  if (!arr.length) return { cur: '', next: '', tr: '' };
  const p = Number(sec);
  if (!Number.isFinite(p)) return { cur: arr[0].text.trim(), next: (arr[1] || {}).text || '', tr: String(arr[0].tr || '') };
  let idx = 0;
  for (let i = 0; i < arr.length; i += 1) {
    if (Number(arr[i].t) <= p + 0.3) idx = i; else break;
  }
  return {
    cur: arr[idx].text.trim(),
    next: String((arr[idx + 1] || {}).text || '').trim(),
    tr: String(arr[idx].tr || ''),
  };
}

/* ---------- 主循环 ---------- */

async function tick() {
  if (inFlight) return;
  inFlight = true;
  try {
    const cfg = getCfg() || {};
    const lc = lyricConfig();
    if (!lc.on) { hiddenForPause = false; return; }  // 窗口没开，不干活（省掉 CDP/MPV 查询）
    if (!hiddenForPause && !lyricSnapshot().running) lyricStart(); // 窗口意外没了就补起来

    const head = await readPlayhead(cfg);
    if (!head) { lastError = '读不到播放状态'; return; }
    lastError = '';

    // 暂停 / 停止：歌词窗整个收掉，界面上看不到；恢复播放再开回来
    if (!head.playing) {
      if (!hiddenForPause) {
        hiddenForPause = true;
        lastWrite = '';
        try { lyricStop(); } catch (e) { lastError = String((e && e.message) || e); }
      }
      return;
    }
    if (hiddenForPause) {
      hiddenForPause = false;
      lastWrite = '';
      if (!lyricSnapshot().running) { try { lyricStart(); } catch (e) { lastError = String((e && e.message) || e); } }
    }

    // 音源跟着播放器走（窗口配色按音源分三套）
    const src = String(head.source || 'netease').toLowerCase();
    if (src !== lastSrc) {
      lastSrc = src;
      if (lc.source !== src) lyricSet({ source: src });
      lastWrite = '';
    }

    const title = String(head.title || '').trim();
    const artist = String(head.artist || '').trim();
    if (!title) {
      // 没歌在放：三行都空（窗口留着但不显示旧词）
      lastCur = ''; lastNext = '';
      const a0 = aiLine();
      push('', '', a0, a0 ? aiMs : 0, '', a0 ? aiDelay : 0);
      return;
    }

    const key = `${src}|${title}|${artist}`;
    if (key !== track) {
      track = key;
      lines = [];
      lyricDead = '';
      lastWrite = '';
      lyricAiClear();  // 换歌就把上一首的 AI 话清掉
    }

    // 取词（命中缓存是纯本地读，几乎不花时间）
    if (!lines.length && lyricDead !== key && Date.now() - lyricAt > LYRIC_RETRY_MS) {
      lyricAt = Date.now();
      if (lyricTried !== key) lyricTried = key;
      try {
        const ly = await readLyric({
          title, artist,
          cdpPort: Number(cfg.cdpPort) || 9229,
          wantTimed: true,
          source: src,
          cfg,
          hash: String(head.hash || ''),
          songmid: String(head.songmid || ''),
        });
        if (ly && ly.ok && Array.isArray(ly.timed) && ly.timed.length) lines = ly.timed;
        else {
          lastError = (ly && ly.error) || '这首没有时间轴歌词';
          // 平台明确「这首没词」就不再隔 15 秒重打接口；「要登录」这类可恢复的照旧重试
          if (ly && ly.nolyric) lyricDead = key;
        }
      } catch (e) {
        lastError = String((e && e.message) || e);
      }
    }

    const { cur, next, tr } = lines.length
      ? pickLines(lines, head.playing ? head.pos : null)
      : { cur: '', next: '', tr: '' };
    // 有词但还没进第一句（前奏）：显示第一句，别空着
    const showCur = cur || (lines.length && Number(head.pos) >= 0 ? String((lines[0] || {}).text || '').trim() : '');
    const showTr = showCur ? (tr || String((lines[0] || {}).tr || '')) : '';
    lastCur = showCur; lastNext = next;
    const ai = aiLine();
    push(showCur, next, ai, ai ? aiMs : 0, showTr, ai ? aiDelay : 0);
  } catch (e) {
    lastError = String((e && e.message) || e);
  } finally {
    inFlight = false;
  }
}

function aiLine() {
  // 停留时间到了再多留 8 秒，给窗口把最后几个字吐完；之后回空，避免窗口重开时重播旧话
  return aiText && Date.now() < aiUntil + 8000 ? aiText : '';
}

function push(cur, next, ai, aiMsSend = 0, tr = '', aiDelaySend = 0) {
  const sig = `${cur}\u0001${next}\u0001${ai}\u0001${aiMsSend}\u0001${tr}\u0001${aiDelaySend}`;
  if (sig === lastWrite) return;
  lastWrite = sig;
  try { lyricText(cur, next, ai, aiMsSend, tr, aiDelaySend); } catch (e) { lastError = String((e && e.message) || e); }
}
