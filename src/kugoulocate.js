/* 4.0.37（2026-12-21 用户口径）：酷狗客户端 KuGou.exe 定位。
 *
 * 原来只有 playerplay.js 里一张硬编码表（C/D 盘 Program Files\KuGou\KGMusic），
 * 注册表里明明有安装路径也没人读。现在跟 QQ 那套对齐：
 *   ① 设置项 kugouExe（exe 或目录都行）
 *   ② 注册表 HKCU\Software\KuGou 的 AppPath / LastInstallDirX64 / KuGou8
 *      —— 本机实测 `AppPath = d:\Program Files\KuGou\KGMusic`、`KuGou8 = ...\KGMusic\20.1.61.28014`
 *   ③ 所有盘符 ×（Program Files / Program Files (x86) / KuGou）下的 KuGou\KGMusic
 *   ④ %LOCALAPPDATA% 下的 KuGou\KGMusic
 * 每个根先看直接的 KuGou.exe，再扫一层带版本号的子目录。命中缓存 60 秒。
 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const env = (k) => String(process.env[k] || '').trim();
const WIN = process.env.SystemRoot || 'C:\\Windows';

const REG_KEYS = [
  'HKCU\\Software\\KuGou',
  'HKLM\\SOFTWARE\\KuGou',
  'HKLM\\SOFTWARE\\WOW6432Node\\KuGou',
];

let cache = { at: 0, path: '', via: '' };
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

/** 注册表里像安装路径的值。 */
export function kugouRegistryPaths() {
  const out = [];
  for (const key of REG_KEYS) {
    const txt = regQuery(key);
    for (const line of txt.split(/\r?\n/)) {
      const m = /^\s+(\S+)\s+REG_[A-Z_]+\s+(.*)$/.exec(line);
      if (!m) continue;
      const name = m[1];
      const val = m[2].trim().replace(/^"|"$/g, '');
      if (!val) continue;
      if (!/(KuGou|KGMusic)/i.test(val)) continue;
      if (/appdata|temp|log|cache/i.test(name)) continue;
      if (!/(app|install|path|dir|exe|home|location|kugou)/i.test(name)) continue;
      out.push(val);
    }
  }
  return out;
}

function toExe(p) {
  const raw = String(p || '').trim().replace(/^"|"$/g, '');
  if (!raw) return '';
  if (/\.exe$/i.test(raw)) return existsSync(raw) ? raw : '';
  const direct = join(raw, 'KuGou.exe');
  if (existsSync(direct)) return direct;
  /* 注册表那条 `KuGou8` 给的是 ...\KGMusic\20.1.61.28014 这种带版本号的目录 */
  const up = dirname(raw);
  const inUp = join(up, 'KuGou.exe');
  return existsSync(inUp) ? inUp : '';
}

function scanRoot(root) {
  if (!existsSync(root)) return '';
  const direct = join(root, 'KuGou.exe');
  if (existsSync(direct)) return direct;
  let dirs = [];
  try { dirs = readdirSync(root, { withFileTypes: true }); } catch { return ''; }
  const subs = dirs
    .filter((d) => d.isDirectory() && /^\d+(\.\d+)+/.test(d.name))
    .map((d) => d.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const s of subs) {
    const f = join(root, s, 'KuGou.exe');
    if (existsSync(f)) return f;
  }
  return '';
}

export function kugouRoots() {
  const list = [];
  for (let c = 65; c <= 90; c += 1) {
    const d = String.fromCharCode(c);
    if (!existsSync(`${d}:\\`)) continue;
    list.push(join(`${d}:`, 'Program Files', 'KuGou', 'KGMusic'));
    list.push(join(`${d}:`, 'Program Files (x86)', 'KuGou', 'KGMusic'));
    list.push(join(`${d}:`, 'KuGou', 'KGMusic'));
  }
  const base = env('LOCALAPPDATA');
  if (base) list.push(join(base, 'KuGou', 'KGMusic'));
  return list;
}

/** 找 KuGou.exe。返回 { path, via }；path 为空即没找到。 */
export function kugouLocate({ manual = '', force = false } = {}) {
  const now = Date.now();
  const m0 = String(manual || '').trim();
  if (m0) lastManual = m0;
  if (!force && cache.path && now - cache.at < 60000 && existsSync(cache.path)) return cache;

  const manualPath = m0 || lastManual;
  if (manualPath) {
    const f = toExe(manualPath) || scanRoot(manualPath);
    if (f) { cache = { at: now, path: f, via: '设置项' }; return cache; }
  }
  for (const v of kugouRegistryPaths()) {
    const f = toExe(v);
    if (f) { cache = { at: now, path: f, via: '注册表' }; return cache; }
  }
  for (const root of kugouRoots()) {
    const f = scanRoot(root);
    if (f) { cache = { at: now, path: f, via: '扫描' }; return cache; }
  }
  cache = { at: now, path: '', via: '' };
  return cache;
}

export const KUGOU_MISS_HINT = '找不到酷狗客户端 KuGou.exe（已查设置项、注册表 AppPath、各盘 Program Files 下的 KuGou\\KGMusic；模型页酷狗卡最下面可填完整路径）';
