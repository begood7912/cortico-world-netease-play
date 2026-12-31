/**
 * 汽水音乐（Qishui / Soda）第四音源 —— 客户端登录态 + 签名接口 + 流式解密代理。
 *
 * 口径（用户 2026-12-14）：只做成品能力，方案不进仓库文件。
 *
 * 链路全部走本机已装的汽水客户端：
 *   · 登录态：%APPDATA%\SodaMusic\Network\Cookies（Chromium v10/v11，AES-256-GCM）
 *     —— 密钥在 %APPDATA%\SodaMusic\Local State 的 os_crypt.encrypted_key，DPAPI 解一层。
 *   · 签名：客户端自带的 bdms.node，用 `SodaMusic.exe -e <垫片>`（ELECTRON_RUN_AS_NODE）跑。
 *   · 取链：POST /luna/pc/track_v2，返回 audio 档位里带 main_url 与 spade_a。
 *   · 播放：spade 解密后喂 MPV —— 起一个本地 http 代理按 Range 逐样本解，MPV 当普通 URL 播。
 *
 * 与别家的差别：汽水的会员曲必须登录才能整曲取链；掉登录时只有 30 秒 preview，
 * 这里只回整曲，拿不到就让调用方提示「去汽水客户端重新登录」。
 */
import { spawn } from 'node:child_process';
import { createHash, createDecipheriv, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, ensureDir } from './store.js';
import { PY_DIR, parseLastJson, runProc } from './proc.js';
import { childEnv } from './detach.js';

const API = 'https://api.qishui.com';
const UA = 'LunaPC/3.3.0(359450208)';

const CANDIDATES = [
  'D:\\Programs\\Soda Music',
  'C:\\Programs\\Soda Music',
  'D:\\Program Files\\Soda Music',
  'C:\\Program Files\\Soda Music',
  join(process.env.LOCALAPPDATA || '', 'SodaMusic'),
  join(process.env.ProgramFiles || '', 'Soda Music'),
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (v) => String(v == null ? '' : v).trim();

/* ---------------- 客户端定位 ---------------- */

let clientCache = null;      // { exe, bdms, dir }

function scanDir(dir) {
  if (!dir || !existsSync(dir)) return null;
  const versions = [dir];
  try {
    for (const name of readdirSyncSafe(dir)) {
      if (/^\d+\.\d+\.\d+/.test(name)) versions.push(join(dir, name));
    }
  } catch { /* 不是目录 */ }
  versions.sort((a, b) => (b.length > a.length ? 1 : 0));
  for (const v of versions) {
    const exe = join(v, 'SodaMusic.exe');
    const bdms = join(v, 'resources', 'app.asar.unpacked', 'bdms.node');
    if (existsSync(exe) && existsSync(bdms)) return { exe, bdms, dir: v };
  }
  return null;
}

function readdirSyncSafe(dir) {
  return readdirSync(dir);
}

export function clientOf() {
  if (clientCache) return clientCache;
  for (const d of CANDIDATES) {
    clientCache = scanDir(d);
    if (clientCache) return clientCache;
  }
  clientCache = null;
  return null;
}

export function clientPresent() {
  return Boolean(clientOf());
}

/* ---------------- 本机配置（device_id / 缓存） ---------------- */

function stateFile() {
  ensureDir(DATA_DIR);
  return join(DATA_DIR, 'qishui-state.json');
}

function stateRead() {
  try { return JSON.parse(readFileSync(stateFile(), 'utf8')) || {}; } catch { return {}; }
}

function stateWrite(patch) {
  const next = { ...stateRead(), ...patch };
  try { writeFileSync(stateFile(), JSON.stringify(next, null, 2), 'utf8'); } catch { /* 存不下不影响这次 */ }
  return next;
}

function deviceId() {
  const st = stateRead();
  if (st.deviceId) return String(st.deviceId);
  /* 优先沿用客户端自己的设备号：Cookies 同库的 device_id 就存在客户端网络层，
     直接抽 16 位以内数字容易误伤，所以只看 state 里有没有人家已经写下的。 */
  const dev = String(Date.now()).slice(-13);
  stateWrite({ deviceId: dev });
  return dev;
}

/* ---------------- 登录态 cookie ---------------- */

function cookiePath() {
  const base = join(process.env.APPDATA || '', 'SodaMusic', 'Network', 'Cookies');
  if (existsSync(base)) return base;
  // 有的版本放 Local Storage / Network 的路径不一样，扫一层
  const alt = join(process.env.APPDATA || '', 'SodaMusic', 'Cookies');
  return existsSync(alt) ? alt : '';
}

/** DPAPI 解 os_crypt.encrypted_key → 32 字节 AES key（十六进制）。 */
async function dpapiKeyHex() {
  const st = stateRead();
  const now = Date.now();
  if (st.cookieKey && st.cookieKeyAt && now - st.cookieKeyAt < 6 * 60 * 60 * 1000) return Promise.resolve(st.cookieKey);
  const localState = join(process.env.APPDATA || '', 'SodaMusic', 'Local State');
  if (!existsSync(localState)) return Promise.resolve('');
  const ps = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$j = Get-Content -LiteralPath '${localState.replace(/'/g, "''")}' -Raw | ConvertFrom-Json
$b = [Convert]::FromBase64String($j.os_crypt.encrypted_key)
$blob = $b[5..($b.Length-1)]
$k = [Security.Cryptography.ProtectedData]::Unprotect($blob, $null, 'CurrentUser')
($k | ForEach-Object { $_.ToString('x2') }) -join ''
`;
  try {
    const out = await spawnSyncPowerShell(ps);
    const hex = out.trim();
    if (/^[0-9a-f]{32,}$/i.test(hex)) {
      stateWrite({ cookieKey: hex, cookieKeyAt: now });
      return hex;
    }
  } catch { /* 解不出就按未登录处理 */ }
  return '';
}

function spawnSyncPowerShell(script) {
  /* 4.0.30：必须剥掉宿主 Electron 的环境变量 —— 带着 ELECTRON_RUN_AS_NODE 去 ShellExecute
     协议时，汽水被协议拉起来的实例会当 Node 跑、界面不出现也不接歌（实测）。 */
  const r = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, env: childEnv() });
  let out = '';
  r.stdout.on('data', (d) => { out += d; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { r.kill(); } catch { /* noop */ } reject(new Error('dpapi timeout')); }, 15000);
    r.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error('dpapi fail')); });
    r.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

/* ---------------- 签名 ---------------- */

const BRIDGE = `
const fs = require('fs');
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  try {
    const req = JSON.parse(input || '{}');
    const bdmsPath = String(process.env.QISHUI_BDMS_PATH || '').trim();
    if (!bdmsPath || !fs.existsSync(bdmsPath)) throw new Error('missing bdms.node');
    const deviceId = String(process.env.QISHUI_DEVICE_ID || '').trim();
    if (!deviceId) throw new Error('missing device id');
    const bdms = require(bdmsPath);
    bdms.init({ deviceId });
    const source = req.headers || {};
    const names = Object.keys(source).filter((n) => n && source[n] !== undefined && source[n] !== null);
    const headerLines = names.map((n) => n + '\\r\\n' + String(source[n])).join('\\r\\n');
    const raw = String(bdms.generateHttpSignatureHeaders(String(req.url || ''), headerLines) || '');
    const fields = raw.split('\\r\\n').filter((i) => i.trim());
    const headers = {};
    for (let i = 0; i + 1 < fields.length; i += 2) headers[fields[i]] = fields[i + 1];
    process.stdout.write(JSON.stringify({ headers }));
  } catch (e) {
    process.stderr.write(String((e && e.message) || e));
    process.exit(1);
  }
});
`;

function signHeaders(method, url, body, headers) {
  const c = clientOf();
  if (!c) return Promise.reject(new Error('没找到汽水客户端（SodaMusic.exe / bdms.node）'));
  return new Promise((resolve, reject) => {
    const p = spawn(c.exe, ['-e', BRIDGE], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        QISHUI_BDMS_PATH: c.bdms,
        QISHUI_DEVICE_ID: deviceId(),
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`签名失败：${err.slice(0, 200) || code}`));
      try { resolve(JSON.parse(out).headers || {}); } catch (e) { reject(new Error(`签名返回异常：${out.slice(0, 120)}`)); }
    });
    p.on('error', (e) => reject(e));
    p.stdin.end(JSON.stringify({ url, method, body, headers }));
  });
}

function pcParams() {
  const dev = deviceId();
  return new URLSearchParams({
    aid: '386088', app_name: 'luna_pc', region: 'cn', geo_region: 'cn', os_region: 'cn', sim_region: '',
    device_id: dev, cdid: '', iid: dev, version_name: '3.3.0', version_code: '30030000',
    channel: 'official', build_mode: 'master', network_carrier: '', ac: 'wifi', tz_name: 'Asia/Shanghai',
    resolution: '', device_platform: 'windows', device_type: 'Windows', os_version: 'Windows 11', fp: dev,
  }).toString();
}

/** 带签名的请求。path 不带域名；query 对象会被拼上，最后统一补 pcParams。 */
async function api(method, path, { query = {}, body = null, timeoutMs = 12000, signed = true } = {}) {
  const q = new URLSearchParams(query).toString();
  const url = `${API}${path}?${[q, pcParams()].filter(Boolean).join('&')}`;
  const text = body ? JSON.stringify(body) : '';
  const headers = {
    'User-Agent': UA,
    'Content-Type': 'application/json; charset=utf-8',
    'x-luna-background-type': 'foreground',
    'x-luna-is-background-req': '0',
    'x-luna-is-local-user': '1',
    Accept: 'application/json',
    Cookie: await cookieHeader(),
  };
  if (text) headers['X-SS-STUB'] = createHash('md5').update(text).digest('hex').toUpperCase();
  if (signed) Object.assign(headers, await signHeaders(method, url, text, { ...headers }));
  const r = await fetch(url, {
    method,
    headers,
    body: method === 'GET' ? undefined : (text || undefined),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(`汽水接口 HTTP ${r.status}（${path}）`);
  try { return JSON.parse(raw); } catch { throw new Error(`汽水接口返回非 JSON（${path}）`); }
}

/* ---------------- cookie 读取（Chromium v10/v11 + DPAPI） ---------------- */

let cookieMemo = { at: 0, header: '' };

/* 4.0.40（用户口径）：cookie 中转文件全盘只留一个固定名，读完把内容改写成空（不删文件）；
 * 老版本按 pid 拷出的空壳（qishui-cookies-<pid>.db）启动时清一次。 */
const COOKIE_TMP = join(DATA_DIR, 'qishui-cookies.tmp.db');
let cookieSwept = false;
function sweepCookieShells() {
  if (cookieSwept) return;
  cookieSwept = true;
  try {
    for (const n of readdirSync(DATA_DIR)) {
      if (/^qishui-cookies-.*\.db$/.test(n) && n !== 'qishui-cookies.tmp.db') {
        try { unlinkSync(join(DATA_DIR, n)); } catch { /* 被占用就下次再说 */ }
      }
    }
  } catch { /* 目录读不了就算了，别拖住主流程 */ }
}

/* 并发只读一次：多个请求同时要 cookie 时排成一队，共用一个中转文件。 */
let cookiePending = null;
export function cookieHeader(force = false) {
  if (!force && cookieMemo.header && Date.now() - cookieMemo.at < 60 * 1000) return Promise.resolve(cookieMemo.header);
  if (cookiePending) return cookiePending;
  cookiePending = doCookieHeader(force).finally(() => { cookiePending = null; });
  return cookiePending;
}

async function doCookieHeader(force = false) {
  if (!force && cookieMemo.header && Date.now() - cookieMemo.at < 60 * 1000) return cookieMemo.header;
  const file = cookiePath();
  if (!file) return cacheHeader();
  const keyHex = await dpapiKeyHex();
  if (!keyHex) return cacheHeader();
  const key = Buffer.from(keyHex, 'hex');
  let rows = [];
  try {
    const { DatabaseSync } = await import('node:sqlite');
    ensureDir(DATA_DIR);
    sweepCookieShells();
    /* 4.0.30：客户端在跑时会把 Cookies 独占锁住（EBUSY），等一会儿再试两次。 */
    let raw = null;
    for (let i = 0; i < 10 && !raw; i += 1) {
      try { raw = readFileSync(file); } catch {
        if (i < 9) await new Promise((r) => setTimeout(r, 400));
      }
    }
    if (!raw) return cacheHeader();
    /* 4.0.40：中转文件固定一个名，读完把内容改写成空 —— 磁盘上只留这一个文件，不留明文 cookie。 */
    writeFileSync(COOKIE_TMP, raw);
    try {
      const db = new DatabaseSync(COOKIE_TMP, { readOnly: true });
      try {
        rows = db.prepare('select host_key,name,value,encrypted_value,length(encrypted_value) as len from cookies').all();
      } finally { db.close(); }
    } finally {
      try { writeFileSync(COOKIE_TMP, ''); } catch { /* 写不动就下次覆盖 */ }
    }
  } catch { return cacheHeader(); }
  const parts = [];
  for (const row of rows) {
    if (!/qishui|douyin/.test(String(row.host_key || ''))) continue;
    let val = String(row.value || '');
    if (!val && row.encrypted_value) {
      const buf = Buffer.from(row.encrypted_value);
      if (buf.slice(0, 3).toString() === 'v10' || buf.slice(0, 3).toString() === 'v11') {
        try {
          const iv = buf.slice(3, 15);
          const tag = buf.slice(buf.length - 16);
          const data = buf.slice(15, buf.length - 16);
          const dec = createDecipheriv('aes-256-gcm', key, iv);
          dec.setAuthTag(tag);
          val = Buffer.concat([dec.update(data), dec.final()]).toString('utf8');
        } catch { val = ''; }
      }
    }
    if (val) parts.push(`${row.name}=${val}`);
  }
  const header = parts.join('; ');
  if (header) {
    cookieMemo = { at: Date.now(), header };
    /* 客户端独占锁住 cookie 库时读不到，留一份上次读到的，播放不受影响。 */
    try { writeFileSync(join(DATA_DIR, 'qishui-cookie-cache.json'), JSON.stringify({ at: Date.now(), header })); } catch { /* 写不进就算了 */ }
    return header;
  }
  return cacheHeader();
}

/** 上次读到的那份 cookie（客户端锁库时兜底）。 */
function cacheHeader() {
  try {
    const p = join(DATA_DIR, 'qishui-cookie-cache.json');
    if (!existsSync(p)) return '';
    const j = JSON.parse(readFileSync(p, 'utf8'));
    const at = Number(j && j.at) || 0;
    const h = String((j && j.header) || '');
    /* 只留 7 天：太老的登录态基本已经废了，别拿来发请求。 */
    if (!h || Date.now() - at > 7 * 86400000) return '';
    cookieMemo = { at: Date.now(), header: h, cached: true };
    return h;
  } catch { return ''; }
}

/** 登录态在不在：有 sid / passport 且有 odin_tt 就算登录。 */
export async function loginState() {
  const h = await cookieHeader(true);
  if (!h) return { ok: false, loggedIn: false, reason: '没读到汽水客户端的登录态' };
  const has = (n) => new RegExp(`(^|; )${n}=`).test(h);
  const loggedIn = has('odin_tt') || has('d_ticket') || has('sid_guard');
  return { ok: true, loggedIn, reason: loggedIn ? '' : '汽水客户端当前未登录' };
}

/* ---------------- 搜索 ---------------- */

export async function qishuiSearch(keyword, { page = 1, pagesize = 20 } = {}) {
  const kw = str(keyword).slice(0, 60);
  if (!kw) throw new Error('先打歌名或歌手名');
  const j = await api('GET', '/luna/pc/search/track', {
    query: {
      q: kw,
      cursor: Math.max(0, (Number(page) || 1) - 1) * (Number(pagesize) || 20),
      search_id: '', search_method: '', from_search_id: '', search_scene: '',
    },
  });
  const groups = Array.isArray(j.result_groups) ? j.result_groups : [];
  const g = groups.find((x) => x && x.id === 'tracks') || null;
  const items = (g && (g.items || g.data || g.tracks)) || [];
  const list = [];
  for (const it of items) {
    const t = (it && (it.entity && it.entity.track)) || (it && it.track) || it;
    if (!t || !t.id) continue;
    list.push(trackItemOf(t));
  }
  return { ok: true, total: list.length, list, keyword: kw };
}

function pickArtist(t) {
  const ars = (t.artists || t.singer_list || t.author_list || []);
  return ars.map((a) => str(a.name || a.nickname)).filter(Boolean).join(' / ');
}

function pickCover(t) {
  const cover = (t.album && t.album.url_cover) || t.url_cover || null;
  return coverUrl(cover, 300, 300);
}

function coverUrl(cover, w = 300, h = 300) {
  if (!cover) return '';
  const urls = cover.urls || cover.url_list || [];
  const base = Array.isArray(urls) && urls.length ? String(urls[0]) : '';
  const uri = str(cover.uri);
  if (!base || !uri) return '';
  return `${base}${uri}~c5_${w}x${h}.jpg`;
}

function vipFlag(t) {
  const li = t.label_info || {};
  return li.only_vip_playable === true || Number(li.playable_range) === 2;
}

/* 汽水搜索结果和详情里的 name 常把歌手拼在标题尾部：`空空如也 - 任然`。
    UI 已经有独立的 artist 列，匹配又只认「歌名完全相等」，所以这里统一把
   ` - 歌手` 尾巴剥掉，避免 AI 点歌时被严格匹配挡在外面。 */
function cleanTrackName(name, artist) {
  let n = str(name);
  const ar = str(artist);
  if (!n || !ar) return n;
  for (const a of ar.split(/\s*\/\s*/).map(str).filter(Boolean)) {
    for (const sep of [' - ', ' – ', ' — ']) {
      const tail = `${sep}${a}`;
      if (n.endsWith(tail)) return n.slice(0, -tail.length).trim();
    }
  }
  return n;
}

function trackItemOf(t) {
  const artist = pickArtist(t);
  return {
    name: cleanTrackName(t.name || t.title, artist),
    artist,
    album: str(t.album && (t.album.name || t.album.title)),
    duration: Math.round((Number(t.duration) || 0) / 1000),
    vip: vipFlag(t),
    id: str(t.id),
    cover: pickCover(t),
    /* 汽水的 4 个榜 / 详情都只认这一个数字 id，别的键一律不带 */
    qsId: str(t.id),
  };
}

/* ---------------- 取链 / 歌词 / 评论 ---------------- */

const trackCache = new Map();  // trackId -> { at, data }

function unwrapVideoModel(vm) {
  let v = vm;
  for (let i = 0; i < 4 && typeof v === 'string'; i++) {
    try { v = JSON.parse(v); } catch { return null; }
  }
  return v || null;
}

function gearName(des) {
  const s = str(des);
  if (/flac|lossless/i.test(s)) return '无损';
  if (/hi_res/i.test(s)) return 'Hi-Res';
  if (/spatial|boost/i.test(s)) return '空间音频';
  if (/highest/i.test(s)) return '最高';
  if (/higher/i.test(s)) return '320k';
  if (/medium/i.test(s)) return '128k';
  return '标准';
}

export async function trackDetail(trackId, { fresh = false } = {}) {
  const id = str(trackId);
  if (!id) throw new Error('缺汽水曲目 id');
  const memo = trackCache.get(id);
  if (!fresh && memo && Date.now() - memo.at < 30 * 60 * 1000) return memo.data;

  const j = await api('POST', '/luna/pc/track_v2', {
    body: { track_id: id, media_type: 'track', queue_type: 'favorite_track_playlist', scene_name: 'library' },
    timeoutMs: 15000,
  });
  const track = (j.track) || (j.track_info) || {};
  const player = (j.track_player) || {};
  const vm = unwrapVideoModel(player.video_model);
  const streams = [];
  for (const item of ((vm && vm.video_list) || [])) {
    const info = (item.encrypt_info) || {};
    if (!item.main_url || !info.spade_a) continue;
    streams.push({
      quality: gearName(item.gear_des_key),
      gear: str(item.gear_des_key),
      url: str(item.main_url),
      auth: str(info.spade_a),
      encrypted: String(info.encrypt || '') !== '' || String(info.encryption_method || '').includes('cenc'),
      bitrate: Number(item.bit_rate) || 0,
      size: Number(item.video_size) || 0,
    });
  }
  /* 同一首歌会回多档 multi 逻辑：按「无损 > 最高 > 320 > 128」排一次，调用方按下标降档 */
  const order = { 无损: 0, 'Hi-Res': 1, 空间音频: 2, 最高: 3, '320k': 4, '128k': 5, 标准: 6 };
  streams.sort((a, b) => (order[a.quality] ?? 9) - (order[b.quality] ?? 9));

  const durMs = Number(track.duration) || 0;
  const durSec = Number(vm && vm.video_duration) || 0;

  const data = {
    id,
    name: cleanTrackName(track.name || track.title, pickArtist(track)),
    artist: pickArtist(track),
    album: str(track.album && (track.album.name || track.album.title)),
    duration: durMs ? Math.round(durMs / 1000) : Math.round(durSec),
    vip: vipFlag(track),
    cover: coverUrl((track.album && track.album.url_cover) || null, 750, 750),
    lyric: lyricToLrc((j.lyric && j.lyric.content) || (track.lyric && track.lyric.content) || ''),
    lyricRaw: (j.lyric && j.lyric.content) || '',
    /* 4.0.39 双语：汽水把译文单独放在 lyric.translations（键通常 cn），内容是现成的 LRC */
    transRaw: (() => {
      const t = j.lyric && j.lyric.translations;
      if (!t) return '';
      if (typeof t === 'string') return t;
      return str(t.cn || t['zh-CN'] || Object.values(t)[0] || '');
    })(),
    commentCount: Number(track.stats && track.stats.count_comment) || 0,
    streams,
    at: Date.now(),
  };
  trackCache.set(id, { at: Date.now(), data });
  return data;
}

/** 汽水歌词是「krc」逐字：[17670,1690]<0,330,0>那… 这里只取每行开头时间 + 去掉逐字标记。 */export function lyricToLrc(krc) {
  const src = str(krc);
  if (!src) return '';
  const out = [];
  for (const line of src.split('\n')) {
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(line.trim());
    if (!m) continue;
    const ms = Number(m[1]);
    const body = m[3].replace(/<\d+,\d+,\d+>/g, '').trim();
    if (!body) continue;
    const mm = String(Math.floor(ms / 60000)).padStart(2, '0');
    const ss = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
    out.push(`[${mm}:${ss}]${body}`);
  }
  return out.join('\n');
}

/**
 * 4.0.39 双语：汽水取词（timed + 译文）。
 * 原文是逐字 krc（`[起点ms,时长ms]<字级…>`），译文是单独的 `translations.cn`（标准 LRC）。
 */
export async function readQsLyric(trackId) {
  const d = await trackDetail(trackId);
  const raw = str(d && d.lyricRaw);
  if (!raw) return { ok: false, error: '汽水这首没有歌词', source: 'qishui' };
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(line.trim());
    if (!m) continue;
    const body = m[3].replace(/<\d+,\d+,\d+>/g, '').trim();
    if (!body) continue;
    rows.push({ t: Number(m[1]) / 1000, text: body });
  }
  if (!rows.length) return { ok: false, error: '汽水这首没有时间轴歌词', source: 'qishui' };
  rows.sort((a, b) => a.t - b.t);
  return {
    ok: true,
    text: rows.map((r) => r.text).join('\n'),
    lines: rows.length,
    timed: rows,
    trans: str(d.transRaw),
    songId: str(trackId),
    name: str(d.name),
    artist: str(d.artist),
    source: 'qishui',
  };
}

function imageUrl(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  const urls = v.url_list || v.urls || [];
  return Array.isArray(urls) && urls.length ? String(urls[0]) : '';
}

export async function trackComments(trackId, { count = 20, cursor = 0 } = {}) {
  const j = await api('GET', '/luna/pc/comments', {
    query: { group_id: str(trackId), cursor: String(cursor || 0), count: String(count || 20), group_type: '0' },
  });
  const list = (j.comments || j.data || []).map((c) => ({
    user: str((c.user && (c.user.nickname || c.user.name)) || ''),
    avatar: imageUrl(c.user && (c.user.medium_avatar_url || c.user.avatar_url || c.user.avatar_thumb)),
    content: str(c.content || c.text),
    likes: Number(c.count_digged) || 0,
    at: Number(c.time_created) || 0,
  }));
  /* 4.0.38 修：全量评论数在 `count`（字符串，如 "18923"），`total` 字段根本不存在。
     以前 `Number(j.total) || list.length` 等于把列表条数当总数（30 条就写 30），
     卡②「N 条留言」和卡④ 都读到的是这一批的条数。改成先读 count。 */
  return { ok: true, list, total: Number(j.count) || Number(j.total) || list.length, hasMore: j.has_more === true };
}

/* ---------------- 榜单（4 个官方榜） ---------------- */

export const QISHUI_CHARTS = [
  { id: '7036274230471712007', name: '热歌榜', group: 'official', period: 'daily' },
  { id: '7060812597884869927', name: '新歌榜', group: 'official', period: 'daily' },
  { id: '7061475546400005410', name: '欧美榜', group: 'official', period: 'weekly' },
  { id: '7415959718721494311', name: '音乐人歌曲榜', group: 'official', period: 'weekly' },
];

export function qishuiChartOptions() {
  return [{ key: 'official', label: '汽水官方榜', labelEn: 'Qishui official', items: QISHUI_CHARTS.map((c) => ({ value: c.id, label: c.name })) }];
}

export function qishuiChartIds(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(',');
  const known = new Set(QISHUI_CHARTS.map((c) => c.id));
  const out = raw.map((x) => str(x)).filter((x) => known.has(x));
  return out.length ? out : QISHUI_CHARTS.slice(0, 2).map((c) => c.id);
}

export function qishuiChartNames(ids) {
  return (ids || []).map((id) => (QISHUI_CHARTS.find((c) => c.id === str(id)) || {}).name || '');
}

export async function qishuiChartTracks(chartId, { limit = 50 } = {}) {
  const id = str(chartId);
  const j = await api('GET', `/luna/pc/charts/${id}`, { query: {}, signed: false, timeoutMs: 12000 });
  const chart = j.chart || j.playlist || null;
  if (!chart) throw new Error('这个汽水榜单没数据');
  const raw = chart.track_ranks || chart.tracks || chart.items || [];
  const list = [];
  for (const it of raw) {
    const t = (it && (it.entity && it.entity.track)) || (it && it.track) || it;
    if (!t || !t.id) continue;
    list.push({ ...trackItemOf(t), rank: list.length + 1 });
    if (list.length >= limit) break;
  }
  return {
    ok: true,
    chartId: id,
    title: str(chart.title || chart.name),
    period: str(chart.period),
    list,
  };
}

/* ---------------- spade 解密 ---------------- */

function bitcount(n) {
  let u = n >>> 0;
  u = u - ((u >> 1) & 0x55555555);
  u = (u & 0x33333333) + ((u >> 2) & 0x33333333);
  return ((((u + (u >> 4)) & 0xf0f0f0f) * 0x1010101) >> 24) & 0xff;
}

function b36(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 97 && c <= 122) return c - 97 + 10;
  return -1;
}

function spadeKey(auth) {
  const bin = Buffer.from(str(auth), 'base64');
  if (bin.length < 3) throw new Error('spade 授权串太短');
  const pad = (bin[0] ^ bin[1] ^ bin[2]) - 48;
  const inner = bin.slice(1, bin.length - pad);
  if (!inner.length) throw new Error('spade 授权串异常');
  const buff = Buffer.concat([Buffer.from([0xfa, 0x55]), inner]);
  const tmp = Buffer.alloc(inner.length);
  for (let i = 0; i < inner.length; i++) {
    let v = (inner[i] ^ buff[i]) - bitcount(i) - 21;
    while (v < 0) v += 255;
    tmp[i] = v & 0xff;
  }
  const skip = b36(tmp[0]);
  const end = 1 + (bin.length - pad - 2) - skip;
  if (end > tmp.length || end < 1) throw new Error('spade 密钥下标越界');
  return tmp.slice(1, end).toString();
}

function boxes(buf) {
  let p = 0;
  const arr = [];
  while (p + 8 <= buf.length) {
    const s = buf.readUInt32BE(p);
    if (s < 8) break;
    arr.push({ type: buf.slice(p + 4, p + 8).toString('latin1'), off: p, size: s });
    p += s;
  }
  return arr;
}

function findBox(d, t, s, e) {
  e = Math.min(e, d.length);
  let p = s;
  while (p + 8 <= e) {
    const sz = d.readUInt32BE(p);
    if (sz < 8) return null;
    if (d.slice(p + 4, p + 8).toString('latin1') === t) return { offset: p, size: sz, data: d.slice(p + 8, p + sz) };
    p += sz;
  }
  return null;
}

function findDeep(d, t, s, e) {
  e = Math.min(e, d.length);
  let p = s;
  while (p + 8 <= e) {
    let sz = d.readUInt32BE(p);
    let hs = 8;
    if (sz === 1) {
      if (p + 16 > e) break;
      sz = Number(d.readBigUInt64BE(p + 8));
      hs = 16;
    }
    if (sz < hs || p + sz > e) break;
    const ty = d.slice(p + 4, p + 8).toString('latin1');
    if (ty === t) return { offset: p, size: sz, data: d.slice(p + hs, p + sz) };
    const kids = { moov: 1, trak: 1, mdia: 1, minf: 1, stbl: 1, sinf: 1, schi: 1, stsd: 9, enca: 29, mp4a: 29 };
    if (kids[ty]) {
      const base = hs + (kids[ty] === 9 ? 8 : 0) + (kids[ty] === 29 ? 28 : 0);
      const r = findDeep(d.slice(p + base, p + sz), t, 0, sz - base);
      if (r) return { ...r, offset: r.offset + p + base };
    }
    p += sz;
  }
  return null;
}

/**
 * 流式解密播放服务：一个端口可挂多首歌，路径 /p/<key>，key 由 prepareStream 生成。
 * MPV 当普通 http URL 播，Range / seek 都按样本解，不会整曲落内存。
 */
const proxies = new Map();   // key -> { remote, auth, total, head, samples, mdatStart, cache, at }
const PORTS = [58301, 58302, 58303];
/** 4.0.46：每次启动随机 secret 混进 key，URL 不再能被算出；不是持久化令牌。 */
const PROXY_SECRET = randomBytes(16).toString('hex');

let proxyServer = null;
let proxyPort = 0;

function proxyKey(trackId, streamUrl) {
  return createHash('md5').update(`${trackId}|${streamUrl}|${PROXY_SECRET}`).digest('hex').slice(0, 16);
}

function startProxy() {
  if (proxyServer) return Promise.resolve(proxyPort);
  const tryPort = (i) => {
    if (i >= PORTS.length) return Promise.resolve(0);
    return new Promise((resolve) => {
      const srv = createServer(handleProxy);
      srv.once('error', () => { try { srv.close(); } catch { /* noop */ } resolve(tryPort(i + 1)); });
      srv.listen(PORTS[i], '127.0.0.1', () => {
        proxyServer = srv;
        proxyPort = PORTS[i];
        resolve(PORTS[i]);
      });
    });
  };
  return tryPort(0);
}

async function handleProxy(req, res) {
  try {
    /* 4.0.46：只给本机 MPV/ffmpeg 用。Host 必须是本机；浏览器来的跨站/跨端口请求一律 403。 */
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) { res.writeHead(403); res.end(); return; }
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site === 'cross-site' || site === 'same-site') { res.writeHead(403); res.end(); return; }
    const origin = String(req.headers.origin || '');
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/i.test(origin)) { res.writeHead(403); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    const url = new URL(req.url, 'http://127.0.0.1');
    const key = (url.pathname.split('/')[2] || '').trim();
    const st = proxies.get(key);
    if (!st) { res.writeHead(404); res.end(); return; }
    await proxyInit(st);
    const range = req.headers.range;
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': st.mime, 'Accept-Ranges': 'bytes', 'Content-Length': st.total });
      res.end();
      return;
    }
    if (!range) {
      res.writeHead(200, { 'Content-Type': st.mime, 'Accept-Ranges': 'bytes', 'Content-Length': st.total });
      await streamRange(st, res, 0, st.total);
      res.end();
      return;
    }
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const s = m[1] ? Number(m[1]) : 0;
    /* 4.0.37 2026-12-21：尾端不给时以前只回 s+500000，Content-Range 也跟着截断。
       MPV（ffmpeg）只发一次 `Range: bytes=0-` 就靠它播，于是每首只播到 ~300KB（约 20~30 秒）
       就 EOF、自动跳下一首。现在缺省给到文件末尾，按 1MB 分块边解密边写。 */
    const e = m[2] ? Math.min(st.total - 1, Number(m[2])) : st.total - 1;
    res.writeHead(206, {
      'Content-Type': st.mime,
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${s}-${e}/${st.total}`,
      'Content-Length': e - s + 1,
    });
    await streamRange(st, res, s, e + 1);
    res.end();
  } catch (e) {
    try { res.writeHead(500); res.end(); } catch { /* 连接已断 */ }
  }
}

/** 按 1MB 一块把 [start,end) 解密后写给客户端；客户端断开就停。 */
async function streamRange(st, res, start, end) {
  const CHUNK = 1048576;
  for (let cur = start; cur < end; cur += CHUNK) {
    const stop = Math.min(end, cur + CHUNK);
    const buf = await readRange(st, cur, stop);
    if (!buf.length) break;
    if (!res.write(buf)) await new Promise((r) => res.once('drain', r));
    if (res.destroyed) return;
  }
}

async function remoteRange(st, start, end) {
  const r = await fetch(st.remote, { headers: { Range: `bytes=${start}-${end}`, 'user-agent': 'Mozilla/5.0' } });
  if (r.status !== 206 && r.status !== 200) throw new Error(`汽水音频 HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function proxyInit(st) {
  if (st.inited) return st.inited;
  st.inited = (async () => {
    const probe = await fetch(st.remote, { headers: { Range: 'bytes=0-0', 'user-agent': 'Mozilla/5.0' } });
    const cr = probe.headers.get('content-range') || '';
    st.total = Number((cr.split('/')[1]) || probe.headers.get('content-length') || 0);
    if (!st.total) throw new Error('取不到汽水音频长度');
    st.head = await remoteRange(st, 0, 300000);
    const top = boxes(st.head);
    const moovBox = top.find((x) => x.type === 'moov');
    if (!moovBox) throw new Error('汽水音频缺 moov（可能不是加密 m4a）');
    const moov = st.head.slice(moovBox.off, moovBox.off + moovBox.size);
    const mdatBox = top.find((x) => x.type === 'mdat');
    st.mdatStart = mdatBox ? mdatBox.off + 8 : moovBox.off + moovBox.size;

    const stbl = findDeep(moov, 'stbl', 0, moov.length);
    const stsz = findBox(stbl.data, 'stsz', 0, stbl.data.length);
    const stsc = findBox(stbl.data, 'stsc', 0, stbl.data.length);
    const stco = findBox(stbl.data, 'stco', 0, stbl.data.length);
    const senc = findBox(stbl.data, 'senc', 0, stbl.data.length) || findBox(moov, 'senc', 0, moov.length);
    const tenc = findDeep(stbl.data, 'tenc', 0, stbl.data.length);
    let ivSize = 8;
    if (tenc && tenc.data.length >= 8 && (tenc.data[7] === 8 || tenc.data[7] === 16)) ivSize = tenc.data[7];

    const sizes = [];
    const fixed = stsz.data.readUInt32BE(4);
    const cnt = stsz.data.readUInt32BE(8);
    for (let i = 0; i < cnt; i++) sizes.push(fixed || stsz.data.readUInt32BE(12 + i * 4));

    const sc = [];
    for (let i = 0; i < stsc.data.readUInt32BE(4); i++) {
      const o = 8 + i * 12;
      sc.push({ first: stsc.data.readUInt32BE(o), per: stsc.data.readUInt32BE(o + 4) });
    }
    const chunks = [];
    for (let i = 0; i < stco.data.readUInt32BE(4); i++) chunks.push(stco.data.readUInt32BE(8 + i * 4));

    const ivs = [];
    let ptr = 8;
    const sencCnt = senc.data.readUInt32BE(4);
    const hasSub = (senc.data.readUInt32BE(0) & 2) !== 0;
    for (let i = 0; i < sencCnt; i++) {
      const iv = Buffer.from(senc.data.slice(ptr, ptr + ivSize));
      ptr += ivSize;
      let subs = [];
      if (hasSub) {
        const n = senc.data.readUInt16BE(ptr);
        ptr += 2;
        for (let j = 0; j < n; j++) {
          subs.push({ clear: senc.data.readUInt16BE(ptr), enc: senc.data.readUInt32BE(ptr + 2) });
          ptr += 6;
        }
      }
      ivs.push({ iv, subs });
    }

    st.samples = [];
    let idx = 0;
    for (let ci = 0; ci < chunks.length && idx < sizes.length; ci++) {
      let per = sc.length ? sc[0].per : 1;
      for (let k = sc.length - 1; k >= 0; k--) { if (sc[k].first <= ci + 1) { per = sc[k].per; break; } }
      let off = chunks[ci];
      for (let s = 0; s < per && idx < sizes.length; s++) {
        st.samples.push({ off, size: sizes[idx], ...ivs[idx] });
        off += sizes[idx];
        idx += 1;
      }
    }
    st.mime = st.remote.includes('.flac') || /lossless/i.test(st.quality || '') ? 'audio/flac' : 'audio/mp4';
    return true;
  })();
  return st.inited;
}

function decryptSample(st, i, enc) {
  const memo = st.cache.get(i);
  if (memo) return memo;
  const s = st.samples[i];
  const dst = Buffer.alloc(s.size);
  if (!s.iv || !s.iv.length) {
    enc.copy(dst);
    st.cache.set(i, dst);
    return dst;
  }
  let iv = s.iv;
  if (iv.length < 16) {
    const p = Buffer.alloc(16);
    Buffer.from(iv).copy(p, 0);
    iv = p;
  }
  const dec = createDecipheriv(st.algo, st.key, Buffer.from(iv));
  if (!s.subs || !s.subs.length) {
    Buffer.concat([dec.update(enc), dec.final()]).copy(dst);
  } else {
    let pos = 0;
    for (const sub of s.subs) {
      pos += Math.min(sub.clear, s.size - pos);
      if (pos >= s.size) break;
      const n = Math.min(sub.enc, s.size - pos);
      dec.update(enc.slice(pos, pos + n)).copy(dst, pos);
      pos += n;
      if (pos >= s.size) break;
    }
    if (pos < s.size) enc.copy(dst, pos, pos, s.size);
  }
  /* 单曲缓存别无限涨：超过 24MB 就丢掉一半 */
  if (st.cache.size > 3000) st.cache.clear();
  st.cache.set(i, dst);
  return dst;
}

async function readRange(st, start, end) {
  await proxyInit(st);
  const out = Buffer.alloc(end - start);
  let written = 0;
  let cur = start;
  if (cur < st.mdatStart) {
    const he = Math.min(end, st.mdatStart);
    st.head.copy(out, 0, cur, he);
    written = he - cur;
    cur = he;
  }
  while (cur < end) {
    let lo = 0;
    let hi = st.samples.length - 1;
    let hit = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = st.samples[mid];
      if (cur < s.off) hi = mid - 1;
      else if (cur >= s.off + s.size) lo = mid + 1;
      else { hit = mid; break; }
    }
    if (hit < 0) {
      let nextOff = st.total;
      for (const s of st.samples) { if (s.off > cur) { nextOff = s.off; break; } }
      const stop = Math.min(end, nextOff, cur + 262144);
      if (stop <= cur) break;
      const raw = await remoteRange(st, cur, stop - 1);
      raw.copy(out, written);
      written += raw.length;
      cur += raw.length;
      continue;
    }
    let last = hit;
    while (last + 1 < st.samples.length && st.samples[last + 1].off + st.samples[last + 1].size <= cur + 400000) last += 1;
    const enc = await remoteRange(st, st.samples[hit].off, st.samples[last].off + st.samples[last].size - 1);
    let rel = 0;
    for (let i = hit; i <= last; i++) {
      const s = st.samples[i];
      const a = Math.max(cur, s.off) - s.off;
      const b = Math.min(end, s.off + s.size) - s.off;
      if (b <= 0) { rel += s.size; continue; }
      const dec = decryptSample(st, i, enc.slice(rel, rel + s.size));
      dec.copy(out, written, a, b);
      written += b - a;
      cur = s.off + b;
      rel += s.size;
      if (cur >= end) break;
    }
  }
  return out.slice(0, written);
}

/**
 * 播一首汽水：返回本地代理 URL（MPV 直接收）。
 * 拿不到整曲（未登录 / 会员曲试听）时抛错，调用方据此提示用户去客户端登录。
 */
export async function audioUrlFor(trackId, { prefer = '' } = {}) {
  const d = await trackDetail(trackId, { fresh: true });
  if (!d.streams.length) throw new Error('汽水没给可用音频档');
  const pick = pickStream(d.streams, prefer);
  if (!pick) throw new Error('汽水没有这一档音质');
  if (!pick.encrypted) return pick.url;

  const port = await startProxy();
  if (!port) throw new Error('汽水解密端口起不来');
  const key = proxyKey(trackId, pick.url);
  if (!proxies.has(key)) {
    const kb = Buffer.from(spadeKey(pick.auth), 'hex');
    proxies.set(key, {
      remote: pick.url,
      key: kb,
      algo: kb.length === 32 ? 'aes-256-ctr' : kb.length === 24 ? 'aes-192-ctr' : 'aes-128-ctr',
      cache: new Map(),
      quality: pick.quality,
      at: Date.now(),
      inited: null,
    });
    /* 只留最近 6 首，别的把缓存放掉（云盘不占，只是省内存） */
    while (proxies.size > 6) proxies.delete(proxies.keys().next().value);
  }
  /* 末尾带上歌名：MPV 的 media-title 直接取 URL 末段，不带就是一段哈希（用户看到「标题乱码」）。
     4.0.43（用户报障 2026-12-26）：歌名里的「 / 」（《当年情 - Live in Hong Kong / 1989-1990》）
     会让 mpv 解码后按 / 切，只报最后一段「1989-1990.m4a」。路径里不放斜杠。 */
  const safeName = str(d.name).replace(/[\\/]/g, '-');
  const tail = safeName ? `/${encodeURIComponent(safeName)}.m4a` : '';
  return `http://127.0.0.1:${port}/p/${key}${tail}`;
}

function pickStream(streams, prefer) {
  const want = str(prefer);
  if (want) {
    const hit = streams.find((s) => s.quality === want || s.gear.includes(want));
    if (hit) return hit;
  }
  return streams[0];
}

export function stopProxy() {
  if (proxyServer) {
    try { proxyServer.close(); } catch { /* noop */ }
    proxyServer = null;
    proxyPort = 0;
  }
  proxies.clear();
}

/* ---------------- 客户端起播 ---------------- */

/** 让汽水客户端自己播这首：luna://luna.com/playing（实测窗口会前置，这是它自己的行为）。 */
export async function openInClient(trackId) {
  const c = clientOf();
  if (!c) return { ok: false, error: '没找到汽水客户端' };
  const url = `luna://luna.com/playing?track_id=${encodeURIComponent(str(trackId))}&media_type=track`;
  /* 4.0.30：同一首 20 秒内不重复发 —— 每次深链都会拉起一个短命实例，连点算「多次启动」。 */
  const idStr = str(trackId);
  if (lastLaunch.id === idStr && Date.now() - lastLaunch.at < 20000) {
    return { ok: true, url, reused: false, dedup: true };
  }
  /* 4.0.30（实测）：客户端在 %TEMP%\SodaMusic_Launch_Records 里按启动次数记文件，
     10 分钟内满 4 次就弹「异常诊断 / 进入安全模式」。我们每次深链都会拉起一次，
     所以发链接前先把这 10 分钟内的记录清掉，别把它自己的诊断弹窗逼出来。 */
  pruneLaunchRecords();
  /* 4.0.30（实测）：必须是**前台** PowerShell 同步把协议交出去才生效。
     之前 detached + WindowStyle Hidden 那条起子进程立即返回，客户端收不到链接，
     表现就是「点了没反应、也不换歌」。这里改成等 PowerShell 走完（1~2 秒），
     失败再退到「直接拿 exe 带参数起一个」。 */
  const ps = `
$ErrorActionPreference='Stop'
$s=New-Object -ComObject WScript.Shell
$null=$s.AppActivate('汽水音乐')
Start-Sleep -Milliseconds 250
Start-Process '${url.replace(/'/g, "''")}'
`;
  lastLaunch = { id: idStr, at: Date.now() };
  try {
    await spawnSyncPowerShell(ps);
    return { ok: true, url };
  } catch (e) {
    try {
      spawn(c.exe, ['--', url], { detached: true, stdio: 'ignore', env: childEnv() }).unref();
      return { ok: true, url, fallback: 'exe-args' };
    } catch (e2) {
      return { ok: false, error: str(e2 && e2.message) || '起播失败' };
    }
  }
}

let lastLaunch = { id: '', at: 0 };

function pruneLaunchRecords() {
  try {
    const dir = join(process.env.TEMP || join(process.env.LOCALAPPDATA || '', 'Temp'), 'SodaMusic_Launch_Records');
    if (!existsSync(dir)) return;
    const now = Date.now();
    for (const f of readdirSync(dir)) {
      const t = Number(f);
      if (Number.isFinite(t) && now - t <= 10 * 60 * 1000) {
        try { unlinkSync(join(dir, f)); } catch { /* 删不掉就算了 */ }
      }
    }
  } catch { /* 目录读不到不影响起播 */ }
}

/** 把客户端拉起来（没有歌就只开窗口），给账号卡的按钮用。 */
export function openClient() {
  const c = clientOf();
  if (!c) return { ok: false, error: '没找到汽水客户端' };
  try {
    spawn(c.exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: str(e && e.message) || '起不来' };
  }
}
/* ---------------- 客户端播放状态（SMTC） ------------- */

/* 汽水在系统媒体会话里的名字就是「汽水音乐」；状态只能从 PowerShell 5.1 的 WinRT 读，
   和 QQ 那档共用 py/qqctl.ps1，换进程名与会话名即可。 */
let stateCache = { at: 0, data: null };
let stateInflight = null;

function psState() {
  const script = join(PY_DIR, 'qqctl.ps1');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-Action', 'state', '-ProcessName', 'SodaMusic', '-AumidMatch', '汽水音乐'];
  return runProc('qishui.ctl', { args });
}

export async function qishuiState({ fresh = false } = {}) {
  if (!fresh && stateCache.data && Date.now() - stateCache.at < 3000) return stateCache.data;
  if (stateInflight) return stateInflight;
  stateInflight = (async () => {
    const r = await psState();
    const j = r && !r.spawnError && !r.timedOut ? parseLastJson(r.out) : null;
    if (!j) return stateCache.data || { ok: false, playing: false, error: '读不到汽水客户端状态' };
    const data = {
      ok: true,
      running: j.running === true,
      smtc: j.smtc === true,
      playing: j.playing === true,
      title: str(j.title),
      artist: str(j.artist),
      pos: Number(j.pos),
      dur: Number(j.dur),
      volume: Number(j.volume),
      muted: j.muted === true,
      error: str(j.error),
    };
    stateCache = { at: Date.now(), data };
    return data;
  })();
  try { return await stateInflight; } finally { stateInflight = null; }
}

/* 4.0.30：SMTC 控制（暂停/继续、上下一首、拖进度、音量/静音）。
   汽水没有命令行接口，但它的系统媒体会话这几样全支持，且不需要再拉起实例。 */
export async function qishuiControl(action, { sec = 0, volume = -1 } = {}) {
  const act = str(action).toLowerCase();
  if (!['play', 'pause', 'next', 'prev', 'seek', 'volume', 'mute'].includes(act)) {
    return { ok: false, error: `汽水客户端不知道怎么执行「${act}」` };
  }
  if (!clientOf()) return { ok: false, error: '没找到汽水客户端' };
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(PY_DIR, 'qqctl.ps1'),
    '-ProcessName', 'SodaMusic', '-AumidMatch', '汽水音乐'];
  if (act === 'seek') args.push('-Action', 'seek', '-SeekSec', String(Math.round(Number(sec) || 0)));
  else if (act === 'volume') args.push('-Action', 'volume', '-Volume', String(Math.round(Number(volume) || 0)));
  else args.push('-Action', act);
  let r = null;
  try { r = await runProc('qishui.ctl', { args }); } catch (e) {
    return { ok: false, error: str(e && e.message) || '汽水控制失败' };
  }
  const j = r && !r.spawnError && !r.timedOut ? parseLastJson(r.out) : null;
  if (!j) return { ok: false, error: r && r.timedOut ? '汽水控制超时' : '读不到汽水客户端状态' };
  stateCache = { at: 0, data: null };
  return {
    ok: j.ok === true,
    action: act,
    playing: j.playing === true,
    posSec: Number(j.pos) >= 0 ? Number(j.pos) : null,
    durSec: Number(j.dur) > 0 ? Number(j.dur) : null,
    volume: Number(j.volume) >= 0 ? Number(j.volume) : null,
    muted: j.muted === true,
    error: str(j.error),
  };
}

/** 面板卡片要的一句状态。 */
export async function qishuiSnapshot() {
  const c = clientOf();
  if (!c) {
    return { ok: true, client: false, loggedIn: false, state: '未装汽水客户端', dir: '', cookieOk: false };
  }
  let login = { loggedIn: false, reason: '读不到登录态' };
  try { login = await loginState(); } catch { /* 读 cookie 失败按未登录显示 */ }
  return {
    ok: true,
    client: true,
    dir: c.dir,
    loggedIn: Boolean(login.loggedIn),
    state: login.loggedIn ? '已登录' : (login.reason || '未登录'),
    cookieOk: Boolean(login.ok),
  };
}

