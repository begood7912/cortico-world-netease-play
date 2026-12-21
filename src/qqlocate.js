/* 4.0.37（2026-12-21 网友反馈口径）：QQMusic.exe 定位。
 *
 * 背景：网友面板底部弹「找不到 QQMusic.exe（设置里可以填 QQ 音乐路径）」，
 * 但歌明明在 QQ 音乐里放着。旧实现只认 C/D 盘 Program Files 下 Tencent\QQMusic
 * 这 4~5 个位置，而且 src/qqclient.js 与 src/qqpanel.js 各抄了一份，
 * 装在 E 盘 / 自定义目录 / 绿色版 / 商店版一律漏。
 *
 * 现在的顺序（找到就停，命中缓存 60 秒，文件不见了自动失效）：
 *   ① 设置项 qqClientPath：给 .exe 直接用，只给目录就补 QQMusic.exe
 *   ② 注册表安装路径：本机实测 HKLM\SOFTWARE\WOW6432Node\Tencent\QQMusic 的
 *      Install = d:\Program Files (x86)\Tencent\QQMusic\QQMusic2282.10.44.10\，
 *      别的机器同键同样有值，是最稳的来源
 *   ③ 所有盘符 ×（Program Files / Program Files (x86) / Tencent）下的 Tencent\QQMusic
 *   ④ %LOCALAPPDATA%、%APPDATA%、%ProgramData% 下的 Tencent\QQMusic
 * 每个根先看直接的 QQMusic.exe，再扫一层「QQMusic<版本号>」取版本最高的。
 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const env = (k) => String(process.env[k] || '').trim();
const WIN = process.env.SystemRoot || 'C:\\Windows';

/* 会写 Install / InstallPath / InstallDir 的几个键，64 位和 32 位视图都查。 */
const REG_KEYS = [
  'HKLM\\SOFTWARE\\WOW6432Node\\Tencent\\QQMusic',
  'HKLM\\SOFTWARE\\Tencent\\QQMusic',
  'HKCU\\SOFTWARE\\Tencent\\QQMusic',
  'HKCU\\Software\\WOW6432Node\\Tencent\\QQMusic',
];

let cache = { at: 0, path: '', via: '' };
/* 设置项里的手动路径：qqclient 带 cfg 调过一次后，qqpanel 那些无 cfg 的调用也能用上。 */
let lastManual = '';

function regQuery(key) {
  const exe = join(WIN, 'System32', 'reg.exe');
  try {
    const r = spawnSync(exe, ['query', key], {
      encoding: 'utf8', timeout: 2500, windowsHide: true, cwd: dirname(exe),
    });
    return String((r && r.stdout) || '');
  } catch { return ''; }
}

/** 注册表里所有像安装路径的值（含目录或 exe）。只认 Install/Path/Exe 这类值名，
    别把 AppData（用户数据目录）当安装目录 —— 本机实测那个键里就有一条。 */
export function qqRegistryPaths() {
  const out = [];
  for (const key of REG_KEYS) {
    const txt = regQuery(key);
    for (const line of txt.split(/\r?\n/)) {
      const m = /^\s+(\S+)\s+REG_[A-Z_]+\s+(.*)$/.exec(line);
      if (!m) continue;
      const name = m[1];
      const val = m[2].trim().replace(/^"|"$/g, '');
      if (!val || !/QQMusic/i.test(val)) continue;
      if (!/(install|path|dir|exe|location|home)/i.test(name)) continue;
      out.push(val);
    }
  }
  return out;
}

/** 目录 → QQMusic.exe；给的就是 exe 就原样验存在。 */
function toExe(p) {
  const raw = String(p || '').trim().replace(/^"|"$/g, '');
  if (!raw) return '';
  if (/\.exe$/i.test(raw)) return existsSync(raw) ? raw : '';
  const f = join(raw, 'QQMusic.exe');
  return existsSync(f) ? f : '';
}

/** 一个安装根：先直接的 exe，再扫一层 QQMusic<版本号>。 */
function scanRoot(root) {
  if (!existsSync(root)) return '';
  const direct = join(root, 'QQMusic.exe');
  if (existsSync(direct)) return direct;
  let dirs = [];
  try { dirs = readdirSync(root, { withFileTypes: true }); } catch { return ''; }
  const subs = dirs
    .filter((d) => d.isDirectory() && /^QQMusic/i.test(d.name))
    .map((d) => d.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const s of subs) {
    const f = join(root, s, 'QQMusic.exe');
    if (existsSync(f)) return f;
  }
  return '';
}

/** 候选安装根：所有盘符的 Program Files*、Tencent，加三个用户数据目录。 */
export function qqRoots() {
  const list = [];
  for (let c = 65; c <= 90; c += 1) {
    const d = String.fromCharCode(c);
    if (!existsSync(`${d}:\\`)) continue;
    list.push(join(`${d}:`, 'Program Files', 'Tencent', 'QQMusic'));
    list.push(join(`${d}:`, 'Program Files (x86)', 'Tencent', 'QQMusic'));
    list.push(join(`${d}:`, 'Tencent', 'QQMusic'));
  }
  for (const k of ['LOCALAPPDATA', 'APPDATA', 'ProgramData']) {
    const base = env(k);
    if (base) list.push(join(base, 'Tencent', 'QQMusic'));
  }
  return list;
}

/**
 * 找 QQMusic.exe。返回 { path, via }；path 为空即没找到。
 * via 只用于日志：设置项 / 注册表 / 扫描 / 缓存。
 */
export function qqLocate({ manual = '', force = false } = {}) {
  const now = Date.now();
  const m0 = String(manual || '').trim();
  if (m0) lastManual = m0;
  if (!force && cache.path && now - cache.at < 60000 && existsSync(cache.path)) return cache;

  const manualPath = m0 || lastManual;
  if (manualPath) {
    /* 设置项里可以直接填 exe，也可以只填安装根目录 —— 后者也要扫带版本号的子目录。 */
    const f = /\.exe$/i.test(manualPath) ? toExe(manualPath) : scanRoot(manualPath);
    if (f) { cache = { at: now, path: f, via: '设置项' }; return cache; }
  }
  for (const v of qqRegistryPaths()) {
    const f = toExe(v);
    if (f) { cache = { at: now, path: f, via: '注册表' }; return cache; }
  }
  for (const root of qqRoots()) {
    const f = scanRoot(root);
    if (f) { cache = { at: now, path: f, via: '扫描' }; return cache; }
  }
  cache = { at: now, path: '', via: '' };
  return cache;
}

/** 找不到时给人看的文案（带「已经找过哪几处」和下一步）。 */
export const QQ_MISS_HINT = '找不到 QQMusic.exe（已查设置项、注册表安装路径、各盘 Program Files 与 %LOCALAPPDATA%；设置 →「听歌设置」→ QQ 客户端路径 可填 ...\\QQMusic.exe）';
