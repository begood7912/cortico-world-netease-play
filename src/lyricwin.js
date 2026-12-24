/**
 * 歌词窗（4.0.20）
 *
 * 为什么不用自编译 exe：Windows Smart App Control 会直接拒绝启动未签名的
 * LyricWindow.exe（代码完整性 3077/3118，进程都建不出来）。改由微软签名的
 * powershell.exe 宿主跑 WPF —— 整条链路在 SAC 信任范围内，不需要代码签名证书。
 *
 * 分工：
 *   py/lyricwin.ps1   画窗口、轮询文本、应用样式（穿透 / 层级 / 拖动缩放 / 几何记忆）
 *   本模块            起停进程、写配置文件、写两行文本、给面板提供快照
 *
 * 文本协议（data/lyric-line.txt，UTF-8，最多两行）：
 *   第 1 行 = 歌词      第 2 行 = 语音播报文字
 *   单行 __EXIT__ 退出   __HIDE__ 隐藏
 */
import { spawn, execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { PKG_ROOT } from './proc.js';
import { external } from './log.js';

const DATA_DIR = join(PKG_ROOT, 'data');
const CFG_PATH = join(DATA_DIR, 'lyricwin.json');
const TXT_PATH = join(DATA_DIR, 'lyric-line.txt');
const GEOM_PATH = join(DATA_DIR, 'lyricwin.geom.json');
const SCRIPT = join(PKG_ROOT, 'py', 'lyricwin.ps1');
const PS_EXE = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** 默认样式：只有一套字号 / 颜色（4.0.21 按用户口径彻底去掉按音源三套）。 */
export const LYRIC_DEFAULTS = {
  on: false,
  layout: 'bar',              // bar 横条 | column 竖条
  source: 'netease',          // 当前音源（只决定歌词从哪个客户端取，不再影响样式）
  zorder: 'top',              // top 置顶 | normal 普通 | bottom 沉到桌面
  clickThrough: true,         // true 穿透（点不到）| false 可拖可缩放
  x: null, y: null, width: 0, height: 0,
  background: 'transparent',
  radius: 10,
  padding: 12,
  shadowBlur: 10,
  showSpeak: true,
  lyricRows: 'double',        // double 三行（AI+歌词+下一句）| single 两行（AI+歌词）
  scrollAni: false,           // 换句时整块上滑动画（false = 原地换字）
  showAi: true,               // 第一行：AI 说的话
  showLyric: true,            // 歌词（含下一句）
  showBg: true,               // 是否显示背景块
  textBg: false,              // 不显示背景块时，给每行文字垫一小块半透明深色底
  textOpacity: 100,           // 歌词浓淡：0 完全看不见，100 满色
  aiOpacity: 100,             // AI 那一行的浓淡，和歌词分开
  themeFollow: false,         // 跟随宿主主题：颜色取客户端 theme.json 里的当前配色
  themeMap: { outline: 'ink', bg: 'sheet', lyric: 'accent', speak: 'chart-2', ai: 'accent-2' },
  opacity: 1,
  // 全局唯一的一套样式（不跟随时才用这些颜色）
  lyricSize: 20, lyricColor: '#7FE7FF',
  speakSize: 20, speakColor: '#B9F6CA',
  aiSize: 14, aiColor: '#FFE9A8',
};

/* 4.0.40：配置归一化 —— 一份 schema 收住所有键的类型/范围，读和写都过它。
   背景：themeMap 曾因「JSON 反序列化出的 PSCustomObject / 被转成有序字典」两种形态
   读不到，改了映射不生效；同类坑（数字写成字符串、枚举写歪、颜色写中文）不该再靠
   消费端各自兜。这里只收已知键，未知键原样保留（面板还会写 showBar / label 这类）。 */
const CONF_SOURCES = ['netease', 'kugou', 'qq', 'qishui'];
const CONF_LAYOUTS = ['bar', 'column'];
const CONF_ZORDERS = ['top', 'normal', 'bottom'];
const CONF_THEME_SLOTS = ['outline', 'bg', 'lyric', 'speak', 'ai'];
/* 主题色板的键形如 ink / sheet-2 / chart-2 / accent-2：字母数字加连字符 */
const CONF_THEME_KEY = /^[a-z0-9][a-z0-9-]*$/i;

const isHexColor = (v) => typeof v === 'string' && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim());

function clampNum(v, def, min, max, int = false) {
  if (v === null || v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  const c = Math.min(max, Math.max(min, n));
  return int ? Math.round(c) : c;
}

/* 布尔只认真布尔：写歪（'true'、1、null）一律回默认，不去猜。 */
function asBool(v, def) {
  return typeof v === 'boolean' ? v : def;
}

function asColor(v, def) {
  return isHexColor(v) ? String(v).trim().toUpperCase() : def;
}

/** themeMap：只认五个槽位，值必须像色板键；多余的槽位/空值/非字符串都回默认。 */
export function normalizeThemeMap(raw) {
  const out = { ...LYRIC_DEFAULTS.themeMap };
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!src) return out;
  for (const slot of CONF_THEME_SLOTS) {
    const v = src[slot];
    if (typeof v === 'string' && CONF_THEME_KEY.test(v.trim())) out[slot] = v.trim();
  }
  return out;
}

/** 归一化一份歌词窗配置：类型、枚举、范围、颜色、主题映射。未知键保留。 */
export function normalizeLyricConf(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = { ...src };
  delete out.sources;

  out.on = asBool(src.on, LYRIC_DEFAULTS.on);
  out.layout = CONF_LAYOUTS.includes(src.layout) ? src.layout : LYRIC_DEFAULTS.layout;
  out.source = CONF_SOURCES.includes(String(src.source || '').trim().toLowerCase())
    ? String(src.source).trim().toLowerCase()
    : LYRIC_DEFAULTS.source;
  out.zorder = CONF_ZORDERS.includes(src.zorder) ? src.zorder : LYRIC_DEFAULTS.zorder;
  out.clickThrough = asBool(src.clickThrough, LYRIC_DEFAULTS.clickThrough);
  out.showSpeak = asBool(src.showSpeak, LYRIC_DEFAULTS.showSpeak);
  out.showAi = asBool(src.showAi, LYRIC_DEFAULTS.showAi);
  out.showLyric = asBool(src.showLyric, LYRIC_DEFAULTS.showLyric);
  out.showBg = asBool(src.showBg, LYRIC_DEFAULTS.showBg);
  out.textBg = asBool(src.textBg, LYRIC_DEFAULTS.textBg);
  out.themeFollow = asBool(src.themeFollow, LYRIC_DEFAULTS.themeFollow);
  out.scrollAni = asBool(src.scrollAni, LYRIC_DEFAULTS.scrollAni);
  out.lyricRows = ['double', 'single'].includes(src.lyricRows) ? src.lyricRows : LYRIC_DEFAULTS.lyricRows;

  /* 几何：null = 没记过；宽度/高度 0 = 自动 */
  out.x = clampNum(src.x, null, -20000, 20000);
  out.y = clampNum(src.y, null, -20000, 20000);
  out.width = clampNum(src.width, 0, 0, 8000, true);
  out.height = clampNum(src.height, 0, 0, 4000, true);

  out.radius = clampNum(src.radius, LYRIC_DEFAULTS.radius, 0, 60, true);
  out.padding = clampNum(src.padding, LYRIC_DEFAULTS.padding, 0, 80, true);
  out.shadowBlur = clampNum(src.shadowBlur, LYRIC_DEFAULTS.shadowBlur, 0, 60, true);
  out.textOpacity = clampNum(src.textOpacity, LYRIC_DEFAULTS.textOpacity, 0, 100, true);
  out.aiOpacity = clampNum(src.aiOpacity, LYRIC_DEFAULTS.aiOpacity, 0, 100, true);
  out.opacity = clampNum(src.opacity, LYRIC_DEFAULTS.opacity, 0, 1);

  out.lyricSize = clampNum(src.lyricSize, LYRIC_DEFAULTS.lyricSize, 10, 80, true);
  out.speakSize = clampNum(src.speakSize, LYRIC_DEFAULTS.speakSize, 10, 80, true);
  out.aiSize = clampNum(src.aiSize, LYRIC_DEFAULTS.aiSize, 8, 60, true);

  out.lyricColor = asColor(src.lyricColor, LYRIC_DEFAULTS.lyricColor);
  out.speakColor = asColor(src.speakColor, LYRIC_DEFAULTS.speakColor);
  out.aiColor = asColor(src.aiColor, LYRIC_DEFAULTS.aiColor);
  out.background = String(src.background || '') === 'transparent'
    ? 'transparent'
    : asColor(src.background, LYRIC_DEFAULTS.background);

  out.themeMap = normalizeThemeMap(src.themeMap);
  return out;
}

let child = null;          // 当前窗口进程
let lastText = { lyric: '', speak: '', ai: '' };

function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(path, obj) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(path, JSON.stringify(obj, null, 2), 'utf8');
    return true;
  } catch (e) {
    external('lyricwin', 'write-failed', { path, error: String((e && e.message) || e) });
    return false;
  }
}

/** 当前配置（data/lyricwin.json + 默认值兜底）。旧版的 sources 三套在这里并成一套。 */
export function lyricConfig() {
  const saved = readJson(CFG_PATH, null) || {};
  const flat = { ...saved };
  /* 迁移：老配置里有 sources[音源]{lyricSize,lyricColor,...}，取当前音源那一套铺平；
     已经写了平铺键的以平铺为准。 */
  if (saved.sources && typeof saved.sources === 'object') {
    const legacy = saved.sources[saved.source] || saved.sources.netease || {};
    for (const k of ['lyricSize', 'lyricColor', 'speakSize', 'speakColor', 'aiSize', 'aiColor']) {
      if (flat[k] === undefined && legacy[k] !== undefined) flat[k] = legacy[k];
    }
    delete flat.sources;
  }
  /* 所有读出口都过同一份归一化：类型/范围/枚举写歪的一律回默认，不等消费端兜 */
  return normalizeLyricConf(flat);
}

/* 4.0.40：起窗守卫。
   宿主重启、面板调用、独立脚本都可能来起窗，而真正只有那一个 powershell 进程能活。
   以前 alive() 只看本进程的 child：别的入口 child=null，于是盲起一个替身，替身立刻退出 0，
   叠起来就是「每秒一条 start / exit(0)」的重启风暴（存档日志里 12-18 一小时 3071 连）。
   这里补两件事：
     ① lock 文件（data\lyricwin.pid）：起窗后写 pid，退出时删；任何进程靠它认出现有窗口，不再重复起。
     ② 退避：起窗后 4 秒内就退出的算失败，一分钟内失败 3 次就冷却一分钟，别无限补窗。 */
const PID_PATH = join(DATA_DIR, 'lyricwin.pid');
const SPAWN_FAIL_MS = 4000;      // 起窗后多久内退出算「没起来」
const FAIL_WINDOW_MS = 60000;    // 失败计数的统计窗口
const FAIL_LIMIT = 3;            // 窗口内失败几次就冷却
const COOLDOWN_MS = 60000;
let failAt = [];
let cooldownUntil = 0;

function pidAlive(pid) {
  const n = Number(pid);
  if (!n || !Number.isFinite(n)) return false;
  try { process.kill(n, 0); return true; } catch { return false; }
}

function lockPid() {
  try { return Number(readFileSync(PID_PATH, 'utf8').trim()) || 0; } catch { return 0; }
}

function writeLock(pid) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(PID_PATH, String(pid), 'utf8');
  } catch { /* 写不进就退化成只看 child */ }
}

function clearLock(want) {
  try {
    const cur = lockPid();
    if (!cur) return;
    if (want === undefined || Number(want) === cur) unlinkSync(PID_PATH);
  } catch { /* 没锁文件就算了 */ }
}

/** 进程在不在：本进程起的那个，或者 lock 里记着且 pid 还活着（别的入口起的）。 */
function alive() {
  if (child && child.exitCode === null && !child.killed) return true;
  const p = lockPid();
  if (p && pidAlive(p)) return true;
  if (p) clearLock();          // 锁里的 pid 已经没了：清掉，下次能起
  return false;
}

/**
 * 宿主主题文件在哪。客户端把配色写在 <客户端 data>\home\companion\theme.json，
 * 但插件自己的 data 目录不等于客户端 data，所以候选路径挨个试。
 */
export function hostThemeFile() {
  const cands = [];
  const walk = (d) => { for (let i = 0; i < 6; i += 1) { cands.push(join(d, 'home', 'companion', 'theme.json')); const up = join(d, '..'); if (up === d) break; d = up; } };
  // 1) 宿主 exe 旁边的 data（Electron 里 process.execPath 就是 Coopanion.exe）
  try {
    const base = join(process.execPath || '', '..');
    cands.push(join(base, 'data', 'home', 'companion', 'theme.json'));
  } catch { /* 忽略 */ }
  // 2) 环境变量 / 从插件 data 目录往上爬
  if (process.env.COOPANION_DATA) cands.push(join(process.env.COOPANION_DATA, 'home', 'companion', 'theme.json'));
  walk(DATA_DIR);
  return cands.find((p) => { try { return existsSync(p); } catch { return false; } }) || '';
}

/** 当前主题的两套色板（浅色 / 深色），外加「现在是深色吗」。 */
export function lyricThemePalette() {
  const file = hostThemeFile();
  const out = { ok: false, file: file || '', name: '', id: '', dark: false, light: {}, darkPal: {} };
  if (!file) return out;
  const p = readJson(file, null);
  if (!p) return out;
  let dark = String(p.mode || '') === 'dark';
  if (String(p.mode || '') !== 'dark' && String(p.mode || '') !== 'light') {
    // system（或没写）：跟系统「应用浅色/深色」走（读注册表，和 py 那侧同一口径）
    try {
      const out = execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize" /v AppsUseLightTheme', { encoding: 'utf8', timeout: 4000 });
      dark = /AppsUseLightTheme\s+REG_DWORD\s+0x0/.test(out);
    } catch { dark = false; }
  }
  const sel = Array.isArray(p.custom) ? p.custom.find((s) => String(s && s.id) === String(p.selectedId)) : null;
  const norm = (o) => {
    const h = {};
    for (const k of Object.keys(o || {})) if (!k.startsWith('_')) h[k] = `#${String(o[k]).replace(/^\s*#+/, '')}`;
    return h;
  };
  return {
    ok: true,
    file,
    name: (sel && sel.name) || '',
    id: String(p.selectedId || ''),
    dark,
    light: norm(sel && sel.palettes && sel.palettes.light),
    darkPal: norm(sel && sel.palettes && sel.palettes.dark),
  };
}

/**
 * 4.0.33（用户口径「主题色从『当前歌词』那一格取」）：把歌词窗**现在真正在显示**的
 * 那几个字色交出去，网页版拿它当主题色（--accent），跟歌词窗保持一个色。
 * 口径和歌词窗完全一致：勾了「跟随宿主主题」就按 themeMap 去宿主配色里取，
 * 没勾就用自己存的那几个颜色。
 */
export function lyricThemeColors() {
  const cfg = lyricConfig();
  const pal = lyricThemePalette();
  const p = pal.ok ? (pal.dark ? pal.darkPal : pal.light) : {};
  const pick = (slot, fallback) => {
    if (cfg.themeFollow) {
      const key = (cfg.themeMap || {})[slot];
      if (key && p[key]) return p[key];
    }
    return fallback;
  };
  return {
    ok: pal.ok,
    name: pal.name,
    id: pal.id,
    dark: !!pal.dark,
    follow: !!cfg.themeFollow,
    themeMap: cfg.themeMap || {},
    /* 网页版要的是这一格：「当前歌词」 */
    lyric: pick('lyric', cfg.lyricColor),
    speak: pick('speak', cfg.speakColor),
    ai: pick('ai', cfg.aiColor),
    outline: pick('outline', cfg.lyricColor),
    bg: pick('bg', '#000000'),
    /* 顺带把整份配色也交了，网页要描边/文字色时可以按需取 */
    accent: p.accent || '',
    accent2: p['accent-2'] || '',
    ink: p.ink || '',
    inkSoft: p['ink-soft'] || '',
    inkDim: p['ink-dim'] || '',
    line: p.line || '',
    paper: p.paper || '',
    sheet: p.sheet || '',
    onAccent: p['on-accent'] || '',
  };
}

export function lyricSnapshot() {
  const cfg = lyricConfig();
  return {
    ok: true,
    platform: process.platform,
    script: existsSync(SCRIPT),
    running: alive(),
    conf: cfg,
    geom: readJson(GEOM_PATH, null),
    lastText,
    style: {
      lyricSize: cfg.lyricSize, lyricColor: cfg.lyricColor,
      speakSize: cfg.speakSize, speakColor: cfg.speakColor,
      aiSize: cfg.aiSize, aiColor: cfg.aiColor,
    },
  };
}

/** 合并写回。旧调用方还传 sources 的话，按当前音源并成平铺键，不再存三套。 */
export function lyricSet(patch) {
  const cfg = lyricConfig();
  const raw = { ...cfg, ...(patch || {}) };
  if (patch && patch.sources) {
    const legacy = patch.sources[cfg.source] || patch.sources.netease || {};
    for (const k of ['lyricSize', 'lyricColor', 'speakSize', 'speakColor', 'aiSize', 'aiColor']) {
      if (legacy[k] !== undefined) raw[k] = legacy[k];
    }
    delete raw.sources;
  }
  /* 写入端也过同一份归一化：写歪的值当场纠回来，并把改过的键报给调用方 */
  const next = normalizeLyricConf(raw);
  const fixed = Object.keys(raw).filter((k) => JSON.stringify(raw[k]) !== JSON.stringify(next[k]));
  /* 纠成默认值＝这条根本不合法（比如字号写成「巨大」）。这种情况保留用户原来的值，
     别把设置清回默认 —— 前端控件正常不会送出这种值，能走到这里的都是异常调用。 */
  for (const k of fixed) {
    if (JSON.stringify(next[k]) === JSON.stringify(LYRIC_DEFAULTS[k]) && cfg[k] !== undefined) next[k] = cfg[k];
  }

  if (!writeJson(CFG_PATH, next)) return { ok: false, error: '写配置失败' };
  /* 横版、竖排各是一套窗口：换版式＝关掉旧窗，过一会儿按另一套记下的几何重开。
     两个窗口不并存，也不共用位置记录。 */
  if (next.layout !== cfg.layout) {
    lyricStop();
    external('lyricwin', 'layout-switch', { from: cfg.layout, to: next.layout });
    if (next.on) {
      const t = setTimeout(() => { try { lyricStart(); } catch { /* 下一轮 snapshot 会重试 */ } }, 400);
      if (t && typeof t.unref === 'function') t.unref();
    }
    return { ok: true, conf: lyricConfig(), fixed };
  }
  if (next.on && !alive()) lyricStart();
  if (!next.on && alive()) lyricStop();
  external('lyricwin', 'set', { keys: Object.keys(patch || {}), fixed });
  return { ok: true, conf: lyricConfig(), fixed };
}

export function lyricStart() {
  if (process.platform !== 'win32') return { ok: false, error: '歌词窗只支持 Windows' };
  if (!existsSync(SCRIPT)) return { ok: false, error: `脚本不存在：${SCRIPT}` };
  if (alive()) return { ok: true, running: true, already: true };
  if (Date.now() < cooldownUntil) {
    return { ok: false, running: false, error: '窗口连续起不来，冷却中', cooldownSec: Math.ceil((cooldownUntil - Date.now()) / 1000) };
  }
  writeJson(CFG_PATH, lyricConfig());
  /* 关键：lyricStop 会往文本文件写 __EXIT__，新窗口一起来就读到它自杀（表现为"关了再打开打不开"）。
     起窗前先把文件重置成当前三行文本。 */
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(TXT_PATH, `${lastText.lyric}\n${lastText.speak}\n${lastText.ai}\n${lastText.aiMs || 0}\n${lastText.tr || ''}\n${lastText.aiDelay || 0}`, 'utf8'); } catch { /* 写不进就算了 */ }
  const startedAt = Date.now();
  try {
    child = spawn(
      PS_EXE,
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT,
        '-TextFile', TXT_PATH, '-ConfigFile', CFG_PATH],
      /* detached 不能用：实测 detached + stdio ignore 时 powershell 起不到 70ms 就 exit 0，窗口根本没画。
         但也不能只 spawn：不 unref 的话子进程会把 node 的事件循环一直撑住（脚本跑完不退）。
         正解＝不 detach + stdio ignore + unref：窗口独立活着，父进程照常退出。 */
      { stdio: 'ignore', windowsHide: true, cwd: PKG_ROOT },
    );
    const pid = child.pid;
    child.on('error', (e) => {
      external('lyricwin', 'spawn-error', { error: String((e && e.message) || e) });
    });
    child.on('exit', (code) => {
      const lived = Date.now() - startedAt;
      external('lyricwin', 'exit', { code, lived });
      clearLock(pid);
      child = null;
      if (lived < SPAWN_FAIL_MS) {
        /* 起来就退：算一次失败。攒到上限就冷却一分钟，挡住「每秒补窗」的风暴。 */
        failAt = failAt.filter((t) => Date.now() - t < FAIL_WINDOW_MS).concat(Date.now());
        if (failAt.length >= FAIL_LIMIT) {
          failAt = [];
          cooldownUntil = Date.now() + COOLDOWN_MS;
          external('lyricwin', 'spawn-cooldown', { seconds: Math.round(COOLDOWN_MS / 1000), lastCode: code });
        }
      } else {
        failAt = [];
      }
    });
    child.unref();
    writeLock(pid);
    external('lyricwin', 'start', { pid });
    return { ok: true, running: true, pid };
  } catch (e) {
    external('lyricwin', 'spawn-failed', { error: String((e && e.message) || e) });
    return { ok: false, error: String((e && e.message) || e) };
  }
}

export function lyricStop() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(TXT_PATH, '__EXIT__', 'utf8');
  } catch { /* 写不进去就让进程自己留着 */ }
  const pid = child && child.pid;
  child = null;
  /* lock 不在这里删：窗口读到 __EXIT__ 还会活一小会儿，等它真退了由 exit 回调按 pid 清；
     别的进程来收窗时也交给 alive() 发现 pid 没了再清。 */
  external('lyricwin', 'stop', { pid: pid || 0 });
  return { ok: true, running: false };
}

/** 写两行文本：歌词 + 语音播报。窗口自己轮询，200ms 内上屏。 */
function rx(v) { return String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim(); }

/**
 * 三行文字：上面小字是 AI 说的话，下面一行或两行是歌词。
 * lyric = 当前歌词，next = 下一句（可为空，空就只有一行歌词）。
 */
export function lyricText(lyric, next, ai, aiMs, tr, aiDelay = 0) {
  const l = rx(lyric), n = rx(next), a = rx(ai), t5 = rx(tr);
  // 第四行 = 这句 AI 话念多久（毫秒），窗口拿它铺打字进度，做到字音同步
  // 第五行 = 当前句的译文（4.0.39 双语；没有就空行，窗口不占高）
  // 第六行 = 写完到真的出声之间的延迟（起播 + 句首静音），窗口先空着等这段
  const ms = a ? Math.max(0, Math.round(Number(aiMs) || 0)) : 0;
  const dl = a ? Math.max(0, Math.min(8000, Math.round(Number(aiDelay) || 0))) : 0;
  if (l === lastText.lyric && n === lastText.speak && a === lastText.ai
    && ms === (lastText.aiMs || 0) && t5 === (lastText.tr || '') && dl === (lastText.aiDelay || 0)) return { ok: true, unchanged: true };
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(TXT_PATH, `${l}\n${n}\n${a}\n${ms}\n${t5}\n${dl}`, 'utf8');
    lastText = { lyric: l, speak: n, ai: a, aiMs: ms, tr: t5, aiDelay: dl };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

export function lyricHide() {
  try { writeFileSync(TXT_PATH, '__HIDE__', 'utf8'); lastText = { lyric: '', speak: '' }; return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/** 只改当前音源（跟播放器切换时调）。 */
export function lyricSource(source) {
  const s = CONF_SOURCES.includes(String(source)) ? String(source) : 'netease';
  return lyricSet({ source: s });
}

/** 试一句：塞测试歌词 + 播报，方便调样式。 */
export function lyricPreview(text, next, ai) {
  const r = lyricText(text || '越过谎言去拥抱你', next || '人海里弄丢了自己', ai || '她说：这句先放这儿，调好看不好看');
  if (!alive()) lyricStart();
  return { ok: true, ...r, running: alive() };
}
