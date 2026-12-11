/**
 * 「今天听点什么」的安静提议 —— 没放歌时主动开口的那一句。
 *
 * 场景（用户 0.0.1.6.8 提的）：网易云没在放、屋里安静了一阵，她自己开口问一句
 *   「现在太安静了。我想听《X》，因为……。要我帮你放吗？」
 * 先测 30 秒，后面他要改成 5 分钟 —— 所以阈值是配置项（`idleSec`），代码里不写死。
 *
 * 为什么句子是「模板 + 模型只写半句」：
 *   - 主句（想听哪首）必须由程序定。让 4B 自己挑歌，它十次有八次挑还没听过的热门歌，
 *     或者干脆编一个不存在的名字，念出来我没法点播。
 *   - 模型只负责「为什么此刻想听」那半句，20~35 字。这段即使写得平庸，整句也还立得住；
 *     写崩了（空、复读、超长）就直接不要，主句照样能说。
 *   - 结尾「要我帮你放吗？」固定 —— 用户要的就是这句邀请，不能被模型改写成别的问法。
 *
 * 提议要落盘（`data/idle.json`）：
 *   播报是我们自己出声的，宿主的 AI 听不见。用户回一句「放吧」时，AI 得知道
 *   「她刚才说的是哪首」—— 靠 `netease_quiet` 工具读这个文件。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { state, readJson, writeJson } from './store.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatAny, hasModel, modelLabel } from './ollama.js';
import { peekRecommend } from './recommend.js';
// 0.17.40（用户口径「随现在选择的卡片执行」）：安静时想听哪首，也跟来源开关走。
import { peekWxReco, peekNextWx } from './wxreco.js';
import { isWeatherActive } from './source.js';
import { readListens } from './listening.js';
/* 2026-12-09（用户口径）：安静推歌改成「从榜上突然往上冲的那首里挑 + 用当前天气写一句」。 */
import { risePicks, DEFAULT_MIN_RISE } from './risepick.js';
/* 2026-12-09（用户口径）：每小时榜单变动主动开口 —— 只比「上一整点 vs 这一整点」。 */
import { pickHourRiser, hourRisers } from './chartrise.js';
import { peekWeather, wxProbe } from './qweather.js';
// 0.16.86（第 132 节 A4）：歌名比对统一走接力那套 sameKey（归一化 + 允许包含），
// 不再自己用 toLowerCase 精确比 —— 播放条会把歌手拼进标题，精确比一定漏。
import { sameKey } from './chain.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = state('idle.json');

/* 4.0.39：每小时主动开口的「今天这个小时说过几次」要落盘 —— 软件重启还在同一小时，
   不落盘就会把刚报过的那版再报一遍。 */
const RISE_BEAT_FILE = state('chartrise.json');
export function readRiseBeat() {
  try { return readJson(RISE_BEAT_FILE) || {}; } catch { return {}; }
}
export function writeRiseBeat(obj) {
  try { writeJson(RISE_BEAT_FILE, obj || {}); } catch { /* 写不进就退回内存计数 */ }
}

/** 提议的有效期。两小时后还挂着「她刚才想听这首」，用户会以为坏了。 */
const HOLD_MS = 2 * 60 * 60 * 1000;
/** 确认条能挂多久：他离开电脑去吃饭、隔几个小时回来点也算数（一晚上不回来就算了）。 */
const ASK_HOLD_MS = 8 * 60 * 60 * 1000;
/** 补句的字数上下界（出口硬收）。 */
const MIN_FLAVOR = 12;
const MAX_FLAVOR = 34;
/**
 * 挑歌看推荐**前几首**里随机一首：老是同一首会显得像固定播报。
 * 第 125 节（用户口径：「从这 5 首里面随机选一个」）：3 → 5。
 * 原来只在前三晃，推荐池的第 4、5 首永远轮不到，他听到的就老是那几首。
 */
const PICK_TOP = 5;

/**
 * 0.17.61（用户口径）：开机后的「加载期」不发安静提示。
 *
 * 理由（用户原话）：开机要加载模型、算向量，1 分钟根本做不完 —— 这个点弹出来，
 * 歌是旧的、句子模型也还没热，问也白问。默认给 5 分钟，可配（0 = 不拦）。
 *
 * 按**整机开机时长**算（os.uptime），不是插件进程 —— 用户说的是「刚启动电脑」。
 */
export function bootedRecently(minutes) {
  const m = Number(minutes);
  if (!(m > 0)) return false;
  try {
    return uptime() < m * 60;
  } catch {
    return false; // 拿不到开机时长就不拦，别因为读不到系统信息把功能整个哑掉
  }
}

/** 0.16.86（第 132 节 A4）：退回「最近听过的」时，最近这么多首整体排除（刚放完的就在最前）。 */
const RECENT_SKIP = 10;

let cache = null;

function readCache() {
  // 0.16.99：读写都走 store；内存里那份仍在，命中就不碰盘
  if (!cache) cache = readJson(FILE, {});
  return cache;
}

function writeCache(obj) {
  cache = obj;
  writeJson(FILE, obj);
}

/**
 * 丢掉内存里那份，下一读重新从盘上取。
 * 生产里用不到（读写都经过 saveIdle/markIdle*）；自测脚本要先改盘再读，才需要它。
 */
export function reloadIdle() {
  cache = null;
}

/** 最近一次提议（两小时内）。没有返回 null。 */
export function peekIdle() {
  const c = readCache();
  if (!c || !c.at || !c.spoken) return null;
  if (Date.now() - Number(c.at) > HOLD_MS) return null;
  return c;
}

/** 存一条提议。`pick` 里带 id 的话，AI 拿它点歌能精确到那一版。 */
export function saveIdle(rec) {
  writeCache({
    at: Date.now(),
    spoken: String(rec.spoken || ''),
    flavor: String(rec.flavor || ''),
    pick: rec.pick || null,
    idleSec: Number(rec.idleSec) || 0,
    model: String(rec.model || ''),
    // 用户 0.0.1.6.13：确认条不超时。他没点，说明人不在电脑前 —— 就一直挂着等，
    // 不能替他默认「否」。所以「问过没有」只由这个字段说了算，跟时间无关。
    answeredAt: 0,
  });
}

/**
 * 他按了「是」或「不用了」—— 这一次开口的确认条就收起来。
 * 记 `answeredAt` 而不是删掉提议：AI 之后还得能查到「她当时说的是哪首」。
 */
export function markIdleAnswered() {
  const c = readCache();
  if (!c || !c.at) return null;
  c.answeredAt = Date.now();
  writeCache(c);
  return c;
}

/**
 * 0.17.65（用户口径）：记下他**点「放《X》」这个动作**的时刻。
 *
 * 为什么要单独记（0.17.64 之前的毛病）：接受判定原来是「她开口 → 现在 ≤ 30 秒」，
 * 可他常常过十来分钟才回头点那一项 —— 一超 30 秒就判成 user-ask，接力被掐。
 * 用户口径：「等待很久之后才点的放」也要算，锚点改成**点放那一刻**。
 *
 * `at` 用宿主事件的时间戳（比我们扫到它的时刻准 1~2 秒）。`name` 是选项里那首歌。
 */
export function markIdlePlayClick({ at = 0, name = '' } = {}) {
  const c = readCache();
  if (!c || !c.at) return null;
  const when = Number(at) || Date.now();
  // 只认「这一次」的点击：早于她开口的、或者比上次记的更早的，都不覆盖
  if (when < Number(c.at)) return c;
  c.clickAt = when;
  c.clickName = String(name || '').slice(0, 80);
  writeCache(c);
  return c;
}

/**
 * 0.17.60/0.17.65：这一次「安静提示」刚推过去的歌是什么 —— 只认「还没作答」的那条。
 *
 * 用途：宿主 AI 收到气泡回答后用 `netease_play` 放歌时，靠它判断
 * 「这是不是她刚才提议的那首」。是 → 按 her-offer 处理（接力接得上、歌单走推荐歌单）；
 * 不是 → 仍按用户点歌（user-ask，不接）。
 *
 * 2026-12-06（用户口径，改）：**只认「他亲手点了气泡里的『放《X》』」这一条**。
 * 用户原话：「以前那个触发的气泡不点的话是绝对不会放的，这个你放心，不用接受提议。」
 * 所以原先那条「她开口起 30 秒内，AI 自主调工具放同名歌也算接受」的兜底整条删掉 ——
 * 没有点击就一律不认，AI 自己放的一律走 user-ask（不接力）。
 *
 * 唯一的窗口：`now - clickAt ≤ withinMs`，从**点击那一刻**起算（他隔十分钟才回头点也算）。
 * `answeredAt` 非 0 说明这次提议已经被回应过（面板确认条/「等一会」），不再认领。
 */
export function recentIdleOffer(withinMs = 30_000, now = Date.now()) {
  const c = readCache();
  if (!c || !c.at || !c.spoken) return null;
  if (!c.pick || !String(c.pick.name || '').trim()) return null;
  if (Number(c.answeredAt || 0)) return null;
  // 提议本身也不能放到天荒地老（点击只是锚点，不是免死金牌）
  const age = now - Number(c.at);
  if (!(age >= 0 && age <= ASK_HOLD_MS)) return null;
  const clickAt = Number(c.clickAt || 0);
  const sinceClick = clickAt ? now - clickAt : Infinity;
  const byClick = clickAt > 0 && clickAt >= Number(c.at) && sinceClick >= 0 && sinceClick <= Number(withinMs);
  if (!byClick) return null;
  return {
    /* 2026-12-06（用户口径）：**提议这里是我们唯一的权威底账** ——
       给宿主 AI 的气泡选项只带歌名，AI 回传时也只回歌名；
       所以 ID 必须原样留在这儿（网易 id / 酷狗 hash+albumId+mixSongId），
       AI 回同名时后台直接拿这份 ID 去放，不再拿歌名去搜一遍。 */
    pick: {
      name: String(c.pick.name),
      artist: String(c.pick.artist || ''),
      id: String(c.pick.id || ''),
      hash: String(c.pick.hash || ''),
      albumId: String(c.pick.albumId || ''),
      mixSongId: String(c.pick.mixSongId || ''),
    },
    at: Number(c.at),
    ageMs: age,
    clickAt,
    clickName: String(c.clickName || ''),
    via: 'click',
    sinceMs: sinceClick,
    spoken: String(c.spoken || ''),
  };
}

/**
 * 上一次「跟她有过一次互动」的时刻 —— 开口时刻和作答时刻里更晚的那个。
 *
 * 为什么要落盘（0.0.1.6.29）：
 * 采样器里的 `idleAskedAt` 是进程内变量，重启就清零。用户每按一次重启键，
 * 安静满 1 分钟就立刻又开口一次 —— 宿主那边的 AI 于是看到「一两分钟一条」，
 * 认定这个事件很吵，从此习惯性跳过（它连笔记都写了）。
 * 冷却是配置项，就得跟着配置活过重启。
 */
export function lastAskAnchor() {
  const c = readCache();
  if (!c) return 0;
  return Math.max(Number(c.at || 0), Number(c.answeredAt || 0));
}

/** 这一次开口还在等他回应（没答过、且在有效期内）。 */
export function isIdleAsking() {
  const c = readCache();
  if (!c || !c.at || !c.spoken) return null;
  if (Number(c.answeredAt || 0)) return null;
  if (Date.now() - Number(c.at) > ASK_HOLD_MS) return null;
  return c;
}

/**
 * 挑一首「她此刻想听」的。
 * 优先推荐卡（向量算过、跟她的听歌史最近），挑不到就退回「最近实际听过的那几首」。
 * 都挑不到返回 null —— 那就只说「我想听点什么」，不硬编一个歌名。
 *
 * `exclude`：接力点歌时要把「正在放的」和「刚递过去的」排除掉，免得递回来同一首。
 */
export async function pickIdleSong(cfg, { exclude = [] } = {}) {
  // 0.16.86（第 132 节 A4）：以前拿 toLowerCase 精确比，播放条常把歌手拼进标题
  //（「好想好想古巨基」）→ 精确比漏掉，同一首又挑回来。统一走 sameKey（允许包含）。
  const skip = exclude.map((x) => String(x || '').trim()).filter(Boolean);
  const isSkip = (name) => skip.some((s) => sameKey(s, name));
  const shape = (it) => ({
    name: String(it.name),
    artist: String(it.artist || ''),
    // 0.2.17：接力不是只有 id —— 酷狗要 hash/albumId/MixSongID 才能稳定取链；
    // 以前这里只回 id，榜单里同名同歌手的条目就会在接力时又掉回候选。
    id: String(it.id || ''),
    hash: String(it.hash || ''),
    albumId: String(it.albumId || ''),
    mixSongId: String(it.mixSongId || ''),
  });
  const take = (pool) => {
    const rest = pool.filter((x) => x && x.name && !isSkip(x.name));
    if (!rest.length) return null;
    const sub = rest.slice(0, Math.min(PICK_TOP, rest.length));
    const it = sub[Math.floor(Math.random() * sub.length)];
    return shape(it);
  };

  /* 0.17.40：来源是「按天气」时，先挑**下一句会配的那首**（0.1.19 起列表里是"已投过的"，
     再用它就是又推一遍刚放的那首）。算不出来才退回本轮已投名单，再退回听歌历史 ——
     不能让安静提议因为天气没算完就哑掉。 */
  if (isWeatherActive(cfg)) {
    let nx = null;
    try { nx = await peekNextWx(cfg, { exclude: skip }); } catch { nx = null; }
    if (nx && nx.name && !isSkip(nx.name)) return { name: nx.name, artist: nx.artist || '', id: nx.id || '', hash: nx.hash || '', albumId: nx.albumId || '', mixSongId: nx.mixSongId || '' };
    const w = peekWxReco(cfg, { kick: false });
    const wxItems = (w && w.ok && Array.isArray(w.items)) ? w.items.filter((x) => x && x.name) : [];
    const fromWx = take(wxItems);
    if (fromWx) return fromWx;
  }

  const rec = peekRecommend(cfg);
  const items = (rec && Array.isArray(rec.items)) ? rec.items.filter((x) => x && x.name) : [];
  const fromRec = take(items);
  if (fromRec) return fromRec;

  let listens = null;
  try {
    listens = await readListens();
  } catch {
    listens = null;
  }
  const rows = ((listens && listens.items) || [])
    .filter((x) => x && x.title && x.lastAt)
    .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)))
    .map((x) => ({ name: x.title, artist: x.artist, id: '' }));
  // 回退路按时间倒序，刚放完的那首永远排第一 —— 直接挑就是「重复放同一首」。
  // 这里把最近 RECENT_SKIP 首整体排除；真被排空就返回 null（只说「我想听点什么」，不硬凑）。
  for (const r of rows.slice(0, RECENT_SKIP)) skip.push(r.name);
  return take(rows);
}

/** 把模型输出收成一句能念的话：去引号、单行、收字数、去尾部停顿。 */
function cleanFlavor(raw, pickName) {
  let t = String(raw || '').trim();
  t = t.replace(/^[\s"'“”「」『』]+/, '').replace(/[\s"'“”「」『』]+$/, '');
  t = t.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || '';
  // 模型会把「我想听」又写一遍（主句里已经有了），剥掉，免得一句里说两遍
  t = t.replace(/^我?想听[^，。！？]{0,10}[，,。]?\s*/, '');
  // 又点了一次歌名 —— 换成「它」，主句已经说过是哪首了
  if (pickName) {
    t = t.replace(new RegExp(`《${pickName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}》`, 'g'), '它');
    t = t.replace(new RegExp(pickName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '它');
  }
  t = t.replace(/\s*\n+\s*/g, ' ');
  // 中间的引号也去掉：TTS 不念引号，但面板上显示「她说“别怕”」会多一层括号感
  t = t.replace(/["“”「」『』]/g, '');
  if (t.length > MAX_FLAVOR) {
    const cut = t.match(/^.{8,34}?[，。！？、；,.!?;]/);
    t = cut ? cut[0] : t.slice(0, MAX_FLAVOR);
  }
  t = t.replace(/[，、；：,。.!！？?]+$/g, '');
  return t;
}

/**
 * 让模型写「为什么此刻想听」那半句。没有模型、失败、太短 → 返回空串（不阻塞播报）。
 * 刻意不给例句：给过一次，本机 4B 就原样复读（这事已经踩过两回）。
 */
async function writeFlavor({ cfg, pick, persona }) {
  if (!hasModel(cfg)) return '';
  const who = persona ? `${persona}\n\n` : '';
  const target = pick
    ? `《${pick.name}》${pick.artist ? `（${pick.artist}）` : ''}`
    : '随便什么歌';
  const sys = `${who}你现在没在放歌，屋里安静了一阵，你打算一会儿听${target}。`
    + '用一句话说说此刻为什么想听这个：你想起什么、现在是什么状态、想听到什么。'
    + `只输出这一句，${MIN_FLAVOR}到${MAX_FLAVOR}个字，不加引号，不要问句，`
    + '不要说「推荐」这类字眼，不要提歌名，用「它」或「这个」指代。'
    // 4B 一松就写「抚平疲惫」「治愈」「温柔的回声」这一类空词，三句里有两句同一个模子。
    // 不用例句去纠正（给例句它会原样复读），只把这些词点出来让它绕开。
    + '不要用「治愈」「抚平」「温柔」「拥抱」这几个词，具体一点，说人话。'
    // 开头也别一律「它像……」—— 实测连跑三句全是一个句型，念出来像复读。
    + '不要用「它像」开头。';
  const user = pick
    ? `歌：${target}\n（就这一首，不要换成别的歌）`
    : '（没有具体目标，就说你此刻想听什么样的歌）';
  try {
    const raw = await chatAny(cfg, [
      { role: 'system', content: sys },
      { role: 'user', content: user },
    ], { temperature: 0.8, numPredict: 60, timeoutMs: 20000 });
    const t = cleanFlavor(raw, pick && pick.name);
    if (!t) return '';
    if (t.length < MIN_FLAVOR) return '';
    return t;
  } catch {
    return '';
  }
}

/**
 * 组一句完整的话。
 *
 * 句式（三段，缺一段也能活）：
 *   <开场>。<我想听《X》| 想放《X》听听>[, 为什么]。要我帮你放吗？
 *
 * 0.16.86（第 132 节 A3）：以前整句一字不差地重复（首次 5 分钟、之后每 60 分钟一次），
 * 听着像卡带。现在开场和主句各给几种说法、避开上一句用过的词；
 * **结尾那句问法仍然固定** —— 宿主 AI 靠它对接「放吧 / 好啊」，换了问法它就对不上了。
 */
const OPENERS = [
  '现在太安静了。',
  '安静了一阵。',
  '屋里没什么声音。',
  '这会儿静下来了。',
  '好一会儿没动静了。',
];

const mainsFor = (name) => [
  `我想听《${name}》`,
  `有点想听《${name}》`,
  `想放《${name}》听听`,
  `这会儿想听《${name}》`,
];

/** 从几种说法里挑一句，尽量避开上一句已经用过的（`prev` 里含这句就不选它）。 */
function pickOne(list, prev) {
  const rest = list.filter((x) => !String(prev || '').includes(x));
  const pool = rest.length ? rest : list;
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * 0.17.62（用户口径）：第一次开口的等待秒数。
 *
 * 选了「按天气听点什么」以后，最少 5 分钟 —— 天气名单、向量都还没算完，早问就是拿旧名单凑；
 * 填了 1~4 一律按 5 算（设置页也会把它顶到 5）。其他来源仍按用户填的分钟数走。
 * 关掉「她自己开口」时返回 0（采样器据此当停用）。
 */
export function firstAskSec(cfg) {
  const c = cfg || {};
  if (c.selfPick === false || c.idleSay === false) return 0;
  const raw = Number(c.idleFirstMin);
  let min = Number.isFinite(raw) && raw > 0 ? raw : 5;
  if (isWeatherActive(c) && min < 5) min = 5;
  return min * 60;
}

/* 0.17.64（用户口径）：安静时间到的这一刻，**直接拿当前天气数据现写句子**，不读旧缓存 ——
   一次调用出两样东西：
     line  —— 她开口前半句（≤26 字，念出来的那句）
     brief —— 给宿主 AI 的事实（20~60 字，不然它会只看到「雾，4.3 度…」这种数据串）
   以前按天气串缓存、只写 brief；现在每次开口都按眼前的实况重写。 */
const BRIEF_MIN = 20;
const BRIEF_MAX = 60;

function trimLine(s, max = 26) {
  let t = String(s || '').replace(/[\r\n]+/g, ' ').replace(/[～~]/g, '').trim();
  t = t.replace(/^["“「『]+|["”」』]+$/g, '').replace(/\s+/g, ' ').trim();
  if ([...t].length > max) {
    const cut = Math.max(t.lastIndexOf('。'), t.lastIndexOf('，'), t.lastIndexOf('！'), t.lastIndexOf('？'));
    t = cut > 8 ? t.slice(0, cut + 1) : [...t].slice(0, max - 2).join('');
  }
  return t;
}

async function writeWxWords({ cfg, persona, probe }) {
  const out = { line: '', brief: '' };
  if (!probe || !hasModel(cfg)) return out;
  const who = persona ? `${persona}\n\n` : '';
  const sys = `${who}下面给你一条此刻的天气实况。按眼前的实况写两样东西，只输出 JSON：`
    + `{"line":"…","brief":"…"}。`
    + 'line 是你开口说的前半句：不超过 26 字，写你看到的画面或感觉，口语，不提歌、不追问句。'
    + `brief 是给旁边助手的事实：${BRIEF_MIN}~${BRIEF_MAX} 字，你自己的一句话，说明此刻外面到底什么样。`
    + '两个都不抄数字、不要「多穿点/注意保暖」这类套话、不要「据观测」这种播报腔。';
  try {
    const raw = await chatAny(cfg, [
      { role: 'system', content: sys },
      { role: 'user', content: probe },
    ], { temperature: 0.8, numPredict: 160, timeoutMs: 20000 });
    const s = String(raw || '').trim();
    let j = null;
    try { j = JSON.parse(s); } catch {
      try { j = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); } catch { j = null; }
    }
    if (j && typeof j === 'object') {
      out.line = trimLine(j.line || '');
      let b = trimLine(j.brief || '', 120);
      /* 实测 4B 会偷懒把「气温低至 4.3 度」抄进来 —— 按分句剔掉带数字的那一小句，
         剩下的还够 20 字就用；不够就宁可不要（调用方退回天气串）。 */
      if (/[0-9]/.test(b)) {
        b = b.split(/(?<=[，。；、])/).filter((x) => !/[0-9]/.test(x)).join('').replace(/[，、；]\s*$/, '。').trim();
      }
      const bl = [...b].length;
      if (bl >= BRIEF_MIN && bl <= BRIEF_MAX) out.brief = b;
    }
    return out;
  } catch {
    return out;
  }
}

/**
 * 2026-12-09（用户口径）：涨幅推歌 —— 从「榜上今天突然往上冲」的那几首里挑一首，
 * 再拿当前天气写一句开场，接上歌名和涨幅，最后仍然是固定的「要我帮你放吗？」
 *
 * 数据全来自盘上的小时快照（跟排行榜页同一份），不联网现取。
 * 开关：`idleRise`（false/0 = 关，退回老的推荐池口径）；大档门槛：`idleRiseMin`（默认 5 位）。
 *
 * 两档语气（用户口径 2026-12-09）：
 *   涨 1~4 位 = 小档 —— 不动声色，躲在被窝里取暖/空调下乘凉，那首「也好像只是翻了个身」；
 *   涨 ≥5 位 = 大档 —— 猛烈往上冲，配一句半开玩笑的反问。
 */
async function writeRiseLine({ cfg, persona, probe, avoid = '', mode = 'big', rise = 0, fromRank = 0, toRank = 0, scene = '' }) {
  if (!hasModel(cfg) || !probe) return '';
  const who = persona ? `${persona}\n\n` : '';
  const prev = String(avoid || '').trim();
  const small = mode === 'small';
  const SCN_DEFAULT = '这次按你看着顺眼的一类来写：刚从外面回来、在家刚做完一件事、或者闲着的时候。';
  const SCN = {
    A: '这次必须写「刚从外面回来」这一类：我出去干了什么、外面怎么对我、回来怎么缓过来。',
    B: '这次必须写「在家刚做完一件事」这一类：我现在做的是什么、天气让这件事更难受还是更舒服、做完歇下来。',
    C: '这次必须写「闲着的时候」这一类：我本来就没在忙，天气让身体有了什么具体感觉。',
  }[String(scene || '').toUpperCase()] || SCN_DEFAULT;
  const sys = `${who}外面此刻是：${probe}。\n`
    + `眼下有一首歌，从第 ${fromRank || '?'} 名挪到了第 ${toRank || '?'} 名，动了 ${rise || 1} 位。\n`
    + '别干巴巴只说一句它涨了几位——先给我一小段生活场景，让这句话有来头、有身体感。\n'
    + SCN + '\n'
    + '场景里的天气必须有具体回敬，和上面的气温风力对得上；'
    + '**不许套用任何成句的身体形容**（手冻得发紫、风灌进领口、耳朵嗡嗡响、后颈发紧这种都不许），'
    + '按这份气温自己现想一个别人没怎么说过的细节。\n'
    + (small
      ? '这一档它只挪了一点点，场景就要小而松，不要写出门、来回折腾那种大动静。\n'
      : '这一档它冲得挺猛，场景就得有来回的力气，别只写瘫着。\n')
    + '然后场景收尾时我顺手瞄了一眼大家最近在听什么，咦一下，发现这首正往上走 —— 用它当话头的转折。\n'
    + '你只管写这前半段（生活场景 + 咦那一下 + 往上走的形容）。\n'
    + '歌名、第几名、要不要放，后面会由我固定接上，你**一句都别写**；也别写「榜」「排行」「排名」「热搜」「热度」。\n'
    + '口语、不分行、不加引号、合计不超过 80 字；写的是我自己的视角，自称「我」；'
    + (prev ? `上次说过「${prev.slice(0, 30)}」，这次换个说法。\n` : '');
  try {
    const raw = await chatAny(cfg, [
      { role: 'system', content: sys },
      { role: 'user', content: '就写这几句。' },
    ], { temperature: small ? 0.8 : 0.9, numPredict: 180, timeoutMs: 20000 });
    // 「咦？」会被念成两个问句，统一压成「咦，」（只留结尾那一个问号）；
    // 后面还要接「要我帮你放吗？」，所以「咋样/怎么样/如何？」这类追问一并去掉
    const out = trimLine(raw, 82)
      /* 模型常把提示词里的「动了 N 位」抄成台词，开头整句剥掉（位置数字后面固定那句会报） */
      .replace(/^.*?动了\s*\d+\s*位[，。；—\s]*/, '')
      .replace(/^.*?动作[要得]够[猛劲][，。；—\s]*/, '')
      .replace(/^[它这那][一]?口气/, '')
      /* 名次数字只能由后面固定那句报，前半段里冒出来的数字句整段切掉 */
      .replace(/[，。；？]?[^，。；？！]*\d[^，。；？！]*/g, '')
      /* 中文数字写的名次也剥掉（「刚从第六挪到第五」这种） */
      .replace(/[，。；？]?[^，。；？！]*(从)?第[一二三四五六七八九十百零]+名?[^，。；？！]*(挪|窜|升|冲|跑|滑|跳|爬)(到|至)[^，。；？！]*第[一二三四五六七八九十百零]+名?[^，。；？！]*/g, '')
      .replace(/榜单|热榜|排行榜|榜上|歌榜|音乐榜|新歌榜/g, '歌单')
      .replace(/^[，、；：。\s]+/, '')
      .replace(/咦？/g, '咦，')
      .replace(/[，,]?\s*(咋样|怎么样|如何)？/g, '')
      .replace(/[，,]?\s*你猜[^。？！]*？/g, '')
      .replace(/[，,]?\s*猜猜看[^。？！]*？/g, '')
      .replace(/[，,]?\s*问号[。，]?/g, '。')
      .replace(/哪首/g, '一首')
      .replace(/[，,]?\s*(天气|气温|外面)[^，。；！？]*(不凑热闹|可有可无|冷不冷[^，。；！？]*|管不着)[，。；]?/g, '')
      .replace(/[，,]?\s*天气(不凑热闹|可有可无)[，。]?/g, '')
      .replace(/[，,。；]?\s*咦[，。]?$/,'')
      .replace(/[，,。；—\-、]\s*$/,'')
      .replace(/^[，,。；—\-、\s]+/, '');
    /* 模型要是没写出「往上走」那半句，代码补一句，保证后面接名次时有话头；
       但补的时候别再叠一个「咦」—— 上面已经压过一次，重复会念成两句怪话 */
    const riseWord = small ? '挪了几位' : '冲上去了';
    let out2 = out;
    /* 跑偏的（跑到「点歌/想听/推荐/帮你放」去了）整句作废，宁可用固定话头 */
    if (/点歌|想听|推荐|建议听|帮你放/.test(out2)) out2 = '';
    if (out2 && /往上|上冲|上去|上位|一位|往前|名次|窜|蹿|冲|挪|爬|升/.test(out2)) return out2;
    if (out2) return /咦/.test(out2) ? `${out2.replace(/[，,。；—、]+$/g, '')}，一首歌正${riseWord}` : `${out2}，咦，一首歌正${riseWord}`;
    return '';
  } catch {
    return '';
  }
}

export async function buildRiseOffer({ cfg, persona, idleSec } = {}) {
  const c = cfg || {};
  if (c.idleRise === false || c.idleRise === 0 || c.idleRise === '0') return { ok: false, reason: 'off' };
  const bigMin = c.idleRiseMin == null || c.idleRiseMin === ''
    ? DEFAULT_MIN_RISE
    : Math.max(1, Number(c.idleRiseMin) || DEFAULT_MIN_RISE);
  const all = risePicks(c, { minRise: 1 });
  if (!all.ok) return { ok: false, reason: all.reason || 'no-rise', source: all.source, songs: all.songs || [] };
  /* 有钱就按大档说，没有就按小档淡淡地说（涨 1~4 位） */
  const big = all.songs.filter((x) => Number(x.rise) >= bigMin);
  const group = big.length ? big : all.songs.filter((x) => Number(x.rise) < bigMin);
  if (!group.length) return { ok: false, reason: 'no-rise', source: all.source, songs: all.songs };
  const mode = big.length ? 'big' : 'small';
  const sub = group.slice(0, Math.min(6, group.length));
  const pick = sub[Math.floor(Math.random() * sub.length)];
  const probe = wxProbe(peekWeather());
  const prevSpoken = String((peekIdle() || {}).spoken || '');
  /* 场景类别由代码随机定（小档只在家/闲着，大档才带出门来回），避免每轮都写成同一套 */
  const scene = mode === 'small'
    ? pickOne(['B', 'C', 'C'], '')
    : pickOne(['A', 'B', 'A'], '');
  const headRaw = await writeRiseLine({
    cfg: c, persona, probe, avoid: prevSpoken, mode, scene,
    rise: Number(pick.rise) || 0, fromRank: pick.fromRank, toRank: pick.rank,
  });
  /* 兜底照同一骨架；小档也淡淡地说，不喊「猛」 */
  const cold = probe.includes('冷') || Number((peekWeather() || {}).now && peekWeather().now.temp) < 12;
  const fallback = !probe
    ? '顺手翻了翻，咦，有一首歌悄悄往上挪了几位，好像只是翻了个身'
    : mode === 'small'
      ? `${cold ? '这么冷的天，索性钻进被窝里取暖' : '这么热的天，干脆躲在空调底下乘凉'}；`
        + '躺了一会儿顺手翻了翻，咦，有一首歌悄悄往上挪了几位，好像也只是翻了个身'
      : `${cold ? '刚想出门，一伸脚就被冷风顶回来，缩回屋里裹紧外套' : '刚想出门，一股热气扑上来，只好退回屋里'}；`
        + '闲着翻了翻，咦，一首歌正猛烈地往上冲，它这么猛，也是为了活动取暖吗';
  const head = headRaw || pickOne([fallback, ...OPENERS.map((x) => x.replace(/。$/, ''))], prevSpoken);
  const headText = /[。！？!?]$/.test(head) ? head : `${head}。`;
  /* 用户口径（2026-12-09）：口头不再报「从第 A 名窜到 B 名」这类具体数字，
     前半段已经把「往上走」说过了，这里只平平地报个歌名；数字留在 brief 里给宿主 */
  const spoken = `${headText}是《${pick.name}》。要我帮你放吗？`;
  const brief = `${pick.boardName || '排行榜'}里《${pick.name}》`
    + `${pick.artist ? `（${pick.artist}）` : ''}从第 ${pick.fromRank} 名升到第 ${pick.rank} 名`
    + `（升了 ${pick.rise} 位，${mode === 'small' ? '只算小挪' : '算明显上冲'}），她这会儿想听这首。`;
  return {
    ok: true,
    mode,
    pick,
    spoken,
    flavor: head,
    flavorFrom: 'rise',
    weather: probe,
    brief,
    rise: Number(pick.rise) || 0,
    board: String(pick.boardName || ''),
    at: Number(all.at) || 0,
    candidates: all.songs || [],
    model: modelLabel(c),
    idleSec: Number(idleSec) || 0,
  };
}

/**
 * 2026-12-09（用户口径）：每一小时榜单换版后，看「这一小时里谁往上冲得最狠」，
 * 冲过门槛（`chartRiseMin`，默认 10 位）就主动开口问要不要听 —— 不管当前有没有在放歌。
 * 开关：`chartRise`（没写 = 关，只有 true 才开口）。
 */
export async function buildHourRiseOffer({ cfg, persona, idleSec, min, pick: given = null, boards: boardList = null, enterTop = 0 } = {}) {
  const c = cfg || {};
  if (c.chartRise !== true && c.chartRise !== '1' && c.chartRise !== 1) return { ok: false, reason: 'off' };
  const threshold = Number(min) > 0 ? Number(min) : (Number(c.chartRiseMin) > 0 ? Number(c.chartRiseMin) : 10);
  let pick = given || null;
  let at = 0;
  let candidates = [];
  if (!pick) {
    const all = pickHourRiser(c, {
      min: threshold,
      enterTop,
      boards: boardList || [
        { source: 'netease', id: '19723756' },
        { source: 'kugou', id: '6666' },
        { source: 'qq', id: '62' },
      ],
    });
    if (!all.ok) return { ok: false, reason: all.reason || 'no-boards' };
    if (!all.pick) return { ok: false, reason: 'no-rise', at: all.at, candidates: all.risers || [] };
    pick = all.pick;
    at = Number(all.at) || 0;
    candidates = all.risers || [];
  }
  const probe = wxProbe(peekWeather());
  const prevSpoken = String((peekIdle() || {}).spoken || '');
  let headRaw = '';
  if (pick.enter) {
    const lines = [
      '刚翻了下榜单，前十的位置上多了个新面孔',
      '刷了一眼榜单，前十里头冒出个新名字',
      '顺手看了眼榜单，前十刚换进来一首',
    ];
    headRaw = lines[Math.floor(Math.random() * lines.length)];
  } else {
    headRaw = await writeRiseLine({
      cfg: c, persona, probe, avoid: prevSpoken, mode: 'big',
      rise: pick.up, fromRank: pick.from, toRank: pick.to,
    });
  }
  const head = headRaw || (pick.enter ? '刚翻了下榜单，前十的位置上多了个新面孔' : '翻手机的时候瞥到，咦，有一首歌这一小时往上冲得挺猛');
  const headText = /[。！？!?]$/.test(head) ? head : `${head}。`;
  const spoken = `${headText}是《${pick.name}》。要我帮你放吗？`;
  const boards = ((pick.boards && pick.boards.length) ? pick.boards : [pick.boardName || '']).filter(Boolean).join('、');
  const brief = pick.enter
    ? `${boards}里《${pick.name}》${pick.artist ? `（${pick.artist}）` : ''}是新进榜的，现在排第 ${pick.to} 名。`
    : `${boards}里《${pick.name}》${pick.artist ? `（${pick.artist}）` : ''}`
      + `这一小时从第 ${pick.from} 名升到第 ${pick.to} 名（升了 ${pick.up} 位），她是这一小时里往上冲得最凶的那首。`;
  return {
    ok: true,
    mode: 'hour',
    pick: {
      name: String(pick.name),
      artist: String(pick.artist || ''),
      // 快照行里 id 是带 '#' 的键；接力 / 播放都按纯数字 id 找
      id: String(pick.key || '').replace(/^#/, ''),
      hash: '',
      albumId: '',
      mixSongId: '',
    },
    spoken,
    flavor: head,
    flavorFrom: 'hour-rise',
    weather: probe,
    brief,
    rise: pick.enter ? 0 : pick.up,
    enter: Boolean(pick.enter),
    board: String(pick.boardName || ''),
    at: at || Number(pick.at) || 0,
    min: threshold,
    candidates,
    model: modelLabel(c),
    idleSec: Number(idleSec) || 0,
  };
}

/**
 * 榜动一次报**多首**（2026-12-09 用户口径）：
 * 「变动大的，如果有大于 20 的几首、或者大于 10 的，有几首就报几首；然后可以挑名字说，
 * 或者说全都放（语音说就行）」。
 *
 * 和 buildHourRiseOffer 的区别：那个只挑一首、只报一首；这个把这一小时
 * **所有过线的**都念出来（最多 limit 首），结尾让用户「报名字」或「全都放」。
 * 口头一样不报具体名次，名次和涨幅只留在 brief 里给宿主看。
 */
export async function buildRiseMultiOffer({ cfg, persona, idleSec, min, boards: boardList = null, enterTop = 0, skip = null, limit = 5 } = {}) {
  const c = cfg || {};
  if (c.chartRise !== true && c.chartRise !== '1' && c.chartRise !== 1) return { ok: false, reason: 'off' };
  const threshold = Number(min) > 0 ? Number(min) : (Number(c.chartRiseMin) > 0 ? Number(c.chartRiseMin) : 10);
  const all = hourRisers(c, {
    min: threshold,
    enterTop,
    boards: boardList || [
      { source: 'netease', id: '19723756' },
      { source: 'kugou', id: '6666' },
      { source: 'qq', id: '62' },
    ],
  });
  if (!all.ok) return { ok: false, reason: all.reason || 'no-boards' };
  const skipSet = skip instanceof Set ? skip : null;
  const list = (all.risers || [])
    .filter((x) => x && x.name)
    .filter((x) => !skipSet || !skipSet.has(`${String(x.name)}|${String(x.artist || '')}`.toLowerCase()))
    .slice(0, Math.max(1, Math.min(8, Number(limit) || 5)));
  if (!list.length) return { ok: false, reason: 'no-rise', at: all.at, risers: all.risers || [] };

  const picks = list.map((x) => ({
    name: String(x.name),
    artist: String(x.artist || ''),
    // 快照行里的 id 带 '#'；播放要纯数字 id
    id: String(x.key || '').replace(/^#/, ''),
    hash: '',
    albumId: '',
    mixSongId: '',
    up: x.enter ? 0 : Number(x.up) || 0,
    from: Number(x.from) || 0,
    to: Number(x.to) || 0,
    enter: Boolean(x.enter),
    board: String(x.boardName || ''),
    // 歌所属的那个源：放的时候按源直放，别一律塞网易云
    source: String(x.source || ''),
  }));

  const names = picks.map((p) => `《${p.name}》`);
  const heads = [
    '刚翻了下榜单',
    '刷了一眼榜单',
    '顺手看了下榜单',
  ];
  const head = heads[Math.floor(Math.random() * heads.length)];
  const spoken = picks.length === 1
    ? `${head}，${names[0]}这一小时往上窜得挺猛。想听就说一声，我这就放。`
    : `${head}，${names.join('、')}这几首都往上窜。想听哪首跟我说名字，或者说一句「全都放」，我就一起给你排上。`;
  const boardsText = picks.map((p) => p.board).filter(Boolean);
  const brief = picks.length === 1
    ? `${boardsText[0] || ''}里${names[0]}${picks[0].artist ? `（${picks[0].artist}）` : ''}`
      + `${picks[0].enter ? `新进榜，现在第 ${picks[0].to} 名` : `从第 ${picks[0].from} 名升到第 ${picks[0].to} 名（升 ${picks[0].up} 位）`}。`
    : `这一小时过 ${threshold} 位门槛的一共 ${picks.length} 首：`
      + picks.map((p) => `${p.name}${p.artist ? `（${p.artist}）` : ''}`
        + `${p.enter ? `[${p.board}] 新进榜 第 ${p.to} 名` : `[${p.board}] 第 ${p.from}→${p.to} 名（升 ${p.up}）`}`).join('；')
      + '。';
  return {
    ok: true,
    mode: picks.length > 1 ? 'hour-multi' : 'hour',
    picks,
    pick: picks[0],
    spoken,
    flavor: head,
    flavorFrom: 'hour-rise',
    weather: wxProbe(peekWeather()),
    brief,
    rise: picks[0].up,
    enter: picks[0].enter,
    board: picks[0].board,
    at: Number(all.at) || 0,
    min: threshold,
    risers: all.risers || [],
    model: modelLabel(c),
    idleSec: Number(idleSec) || 0,
  };
}

export async function buildIdle({ cfg, persona, idleSec } = {}) {
  const c = cfg || {};
  const pick = await pickIdleSong(c);

  /* 0.17.61（用户口径）：来源是天气时，这句改成
       「<此刻天气那句>。突然想到一首歌《X》。要我帮你放吗？」
     天气在前、歌在后；不要「我想听《X》」那套开场，也不用模型再写「为什么想听」
     —— 少一次模型调用，开机/刚热起来的机器也能立刻说出口。 */
  if (isWeatherActive(c)) {
    let snap = null;
    try { snap = peekWxReco(c, { kick: false }); } catch { snap = null; }
    const snapLine = String((snap && snap.ok && snap.line) || '').trim();
    const probe = String((snap && snap.weather) || '').trim();
    /* 0.17.64（用户口径）：这一刻直接拿当前天气数据现写句子，不读旧缓存。
       模型写不出（没模型/超时/JSON 崩）才退回天气卡那句 —— 但那样就没有 AI 版事实了。 */
    const words = await writeWxWords({ cfg: c, persona, probe });
    const wxLine = words.line || snapLine;
    if (wxLine) {
      const head = /[。！？!?]$/.test(wxLine) ? wxLine : `${wxLine}。`;
      const spoken = pick
        ? `${head}突然想到一首歌《${pick.name}》。要我帮你放吗？`
        : `${head}突然想到一首歌，一下想不起名字了。要我帮你放一首吗？`;
      return {
        ok: true,
        pick,
        flavor: wxLine,
        flavorFrom: 'wx',
        weather: probe,
        brief: words.brief || probe,
        spoken,
        model: modelLabel(c),
        idleSec: Number(idleSec) || 0,
      };
    }
  }

  const flavorText = await writeFlavor({ cfg: c, pick, persona });
  const prevSpoken = String((peekIdle() || {}).spoken || '');
  const opener = pickOne(OPENERS, prevSpoken);
  const main = pick ? pickOne(mainsFor(pick.name), prevSpoken) : '我想听点什么';
  const spoken = `${opener}${main}${flavorText ? `，${flavorText}` : ''}。要我帮你放吗？`;
  return {
    ok: true,
    pick,
    flavor: flavorText,
    flavorFrom: flavorText ? 'model' : '',
    spoken,
    model: modelLabel(c),
    idleSec: Number(idleSec) || 0,
  };
}

/** 给 `netease_quiet` 工具用的纯文本说明。 */
export function describeIdle() {
  const c = peekIdle();
  if (!c) return '';
  const mins = Math.max(0, Math.round((Date.now() - Number(c.at)) / 60000));
  const when = mins <= 0 ? '刚刚' : `${mins} 分钟前`;
  const pick = c.pick && c.pick.name
    ? `《${c.pick.name}》${c.pick.artist ? `（${c.pick.artist}）` : ''}`
    : '（她当时没点名具体哪首）';
  return `她${when}在没放歌的时候主动开过口，说想听${pick}。原话：「${c.spoken}」`;
}

export const PATHS = { FILE };
