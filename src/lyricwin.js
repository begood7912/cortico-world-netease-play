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
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
  const cfg = { ...LYRIC_DEFAULTS, ...saved };
  /* 迁移：老配置里有 sources[音源]{lyricSize,lyricColor,...}，取当前音源那一套铺平；
     已经写了平铺键的以平铺为准。 */
  if (saved.sources && typeof saved.sources === 'object') {
    const legacy = saved.sources[saved.source] || saved.sources.netease || {};
    for (const k of ['lyricSize', 'lyricColor', 'speakSize', 'speakColor', 'aiSize', 'aiColor']) {
      if (saved[k] === undefined && legacy[k] !== undefined) cfg[k] = legacy[k];
    }
  }
  delete cfg.sources;
  if (!['bar', 'column'].includes(cfg.layout)) cfg.layout = 'bar';
  if (!['top', 'normal', 'bottom'].includes(cfg.zorder)) cfg.zorder = 'top';
  if (!['netease', 'kugou', 'qq'].includes(cfg.source)) cfg.source = 'netease';
  return cfg;
}

/** 进程在不在（只看我们自己起的那一个）。 */
function alive() {
  return !!(child && child.exitCode === null && !child.killed);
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
  const next = { ...cfg, ...(patch || {}) };
  if (patch && patch.sources) {
    const legacy = patch.sources[cfg.source] || patch.sources.netease || {};
    for (const k of ['lyricSize', 'lyricColor', 'speakSize', 'speakColor', 'aiSize', 'aiColor']) {
      if (legacy[k] !== undefined) next[k] = legacy[k];
    }
    delete next.sources;
  }

  if (!writeJson(CFG_PATH, next)) return { ok: false, error: '写配置失败' };
  /* 横版、竖排各是一套窗口：换版式＝关掉旧窗，过一会儿按另一套记下的几何重开。
     两个窗口不并存，也不共用位置记录。 */
  if (patch && patch.layout && patch.layout !== cfg.layout) {
    lyricStop();
    external('lyricwin', 'layout-switch', { from: cfg.layout, to: patch.layout });
    if (next.on) {
      const t = setTimeout(() => { try { lyricStart(); } catch { /* 下一轮 snapshot 会重试 */ } }, 400);
      if (t && typeof t.unref === 'function') t.unref();
    }
    return { ok: true, conf: lyricConfig() };
  }
  if (next.on && !alive()) lyricStart();
  if (!next.on && alive()) lyricStop();
  external('lyricwin', 'set', { keys: Object.keys(patch || {}) });
  return { ok: true, conf: lyricConfig() };
}

export function lyricStart() {
  if (process.platform !== 'win32') return { ok: false, error: '歌词窗只支持 Windows' };
  if (!existsSync(SCRIPT)) return { ok: false, error: `脚本不存在：${SCRIPT}` };
  if (alive()) return { ok: true, running: true, already: true };
  writeJson(CFG_PATH, lyricConfig());
  /* 关键：lyricStop 会往文本文件写 __EXIT__，新窗口一起来就读到它自杀（表现为"关了再打开打不开"）。
     起窗前先把文件重置成当前三行文本。 */
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(TXT_PATH, `${lastText.lyric}\n${lastText.speak}\n${lastText.ai}\n${lastText.aiMs || 0}\n${lastText.tr || ''}\n${lastText.aiDelay || 0}`, 'utf8'); } catch { /* 写不进就算了 */ }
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
    child.on('error', (e) => {
      external('lyricwin', 'spawn-error', { error: String((e && e.message) || e) });
    });
    child.on('exit', (code) => {
      external('lyricwin', 'exit', { code });
      child = null;
    });
    child.unref();
    external('lyricwin', 'start', { pid: child.pid });
    return { ok: true, running: true, pid: child.pid };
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
  const s = ['netease', 'kugou', 'qq'].includes(String(source)) ? String(source) : 'netease';
  return lyricSet({ source: s });
}

/** 试一句：塞测试歌词 + 播报，方便调样式。 */
export function lyricPreview(text, next, ai) {
  const r = lyricText(text || '越过谎言去拥抱你', next || '人海里弄丢了自己', ai || '她说：这句先放这儿，调好看不好看');
  if (!alive()) lyricStart();
  return { ok: true, ...r, running: alive() };
}
