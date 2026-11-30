/**
 * 「网易云」本地凭据（0.2.49）。
 *
 * 和酷狗不一样：酷狗存的是明文 token，每次请求还要算签名；
 * 网易云存的是 Chromium 加密 Cookie `MUSIC_U`，只要在**本机**把它解出来，
 * 后面请求直接带 `Cookie: MUSIC_U=...` 就行，不需要签名，也不需要客户端在线。
 *
 * 解密链：
 *   LocalPrefs.json 的 os_crypt.encrypted_key
 *     → 去掉 `DPAPI` 前缀 → Windows DPAPI（当前用户）解出 32 字节 AES key
 *   Cookies SQLite 里 .music.163.com 的 MUSIC_U（v10）
 *     → AES-256-GCM（nonce 12 字节，tag 16 字节）→ 明文 Cookie
 *
 * 0.2.49（用户口径）：解出来的 MUSIC_U 明文存 `data\netease-session.json`，
 * 下次启动直接复用；取链返回 -110/-460 时自动丢掉旧值、重新从本地 Cookies 解密一次。
 * 前端只回尾号和状态，不回明文；但 session 文件会跟 data\ 一起被备份，别外发。
 */
import { spawn } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import {
  existsSync, readFileSync, readdirSync, statSync, copyFileSync,
  mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { POWERSHELL } from './proc.js';
import { DATA_DIR, ensureDir } from './store.js';

const str = (v) => String(v == null ? '' : v).trim();

export const NETEASE_TIERS = [
  { id: 'sq', label: '无损 SQ', labelEn: 'Lossless (SQ)' },
  { id: '320', label: '高品质 320k', labelEn: 'High (320k)' },
  { id: '128', label: '标准 128k', labelEn: 'Standard (128k)' },
];

export function neteaseTierOf(cfg) {
  const v = str(cfg && cfg.neteaseTier);
  return NETEASE_TIERS.some((t) => t.id === v) ? v : '320';
}

/** 网易云 v1 接口的 level / encodeType 对应表。 */
export function neteaseTierParams(tier) {
  const id = NETEASE_TIERS.some((t) => t.id === tier) ? tier : '320';
  if (id === 'sq') return { tier: 'sq', level: 'lossless', encodeType: 'flac' };
  if (id === '128') return { tier: '128', level: 'standard', encodeType: 'mp3' };
  return { tier: '320', level: 'exhigh', encodeType: 'mp3' };
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const LOCAL_APP = process.env.LOCALAPPDATA || join(process.env.USERPROFILE || '', 'AppData', 'Local');
const CLOUD_ROOT = join(LOCAL_APP, 'NetEase', 'CloudMusic');
/** 0.2.49：明文会话只存这一份；跟 data\ 一起备份，不做二次加密。测试可用环境变量改路径。 */
const SESSION_FILE = process.env.NETEASE_SESSION_FILE || join(DATA_DIR, 'netease-session.json');

const CLIENT_PATHS = [
  'C:\\Program Files\\Netease\\CloudMusic\\cloudmusic.exe',
  'C:\\Program Files (x86)\\Netease\\CloudMusic\\cloudmusic.exe',
  'C:\\Program Files\\NetEase\\CloudMusic\\cloudmusic.exe',
  'C:\\Program Files (x86)\\NetEase\\CloudMusic\\cloudmusic.exe',
];

/** 找本机网易云客户端 exe；配置里 clientExe 优先。 */
export function neteaseClientPath(cfg) {
  const custom = str(cfg && cfg.clientExe);
  if (custom && existsSync(custom)) return custom;
  return CLIENT_PATHS.find((p) => existsSync(p)) || '';
}

/** 找本机所有带 Cookies + LocalPrefs 的 webapp 配置目录，最近改过的排前面。 */
export function neteaseProfiles() {
  const out = [];
  try {
    for (const d of readdirSync(CLOUD_ROOT, { withFileTypes: true })) {
      if (!d.isDirectory() || !/^webapp/i.test(d.name)) continue;
      const dir = join(CLOUD_ROOT, d.name);
      const cookies = join(dir, 'Cookies');
      const prefs = join(dir, 'LocalPrefs.json');
      if (!existsSync(cookies) || !existsSync(prefs)) continue;
      let mtime = 0;
      try { mtime = statSync(cookies).mtimeMs; } catch { /* 读不到就不排 */ }
      out.push({ dir, cookies, prefs, mtime });
    }
  } catch { /* 没装网易云 / 没登录过 */ }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/* ---------- 0.2.49：明文会话文件 ----------
   只存 MUSIC_U 和取链需要的元信息；不存账号密码。
   文件坏了 / 没写权限就当没有，下一次重新从本地 Cookies 解密。 */
function readSessionFile() {
  try {
    if (!existsSync(SESSION_FILE)) return null;
    const raw = readFileSync(SESSION_FILE, 'utf8').replace(/^\uFEFF/, '');
    const j = JSON.parse(raw);
    const musicU = str(j && j.musicU);
    if (!musicU) return null;
    return {
      musicU,
      at: str(j.at),
      expiresAt: str(j.expiresAt),
      account: j.account && typeof j.account === 'object' ? {
        nickname: str(j.account.nickname),
        vipType: Number(j.account.vipType) || 0,
        userId: Number(j.account.userId) || 0,
      } : null,
    };
  } catch {
    return null;
  }
}

function writeSessionFile(data) {
  try {
    ensureDir(DATA_DIR);
    writeFileSync(SESSION_FILE, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function dropSessionFile() {
  try { rmSync(SESSION_FILE, { force: true }); } catch { /* 没有就算了 */ }
}

function sessionRead(s) {
  return {
    ok: true,
    cookie: s.musicU,
    profile: '',
    source: 'session',
    saved: true,
    expiresAt: s.expiresAt,
    at: Date.parse(s.at) || 0,
  };
}

function sessionAccount(s) {
  if (!s || !s.account || !s.account.nickname) return null;
  return {
    ok: true,
    nickname: s.account.nickname,
    vipType: s.account.vipType,
    userId: s.account.userId,
    code: 200,
  };
}

function expiredAt(iso) {
  const t = Date.parse(str(iso));
  return t > 0 && t <= Date.now();
}


function readPrefsKey(prefsPath) {
  const raw = readFileSync(prefsPath, 'utf8').replace(/^\uFEFF/, '');
  const j = JSON.parse(raw);
  const key = str(j && j.os_crypt && j.os_crypt.encrypted_key);
  if (!key) throw new Error('LocalPrefs.json 里没有 os_crypt.encrypted_key');
  return Buffer.from(key, 'base64');
}

function runPowerShell(script, env, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, out) => {
      if (done) return;
      done = true;
      if (err) reject(err); else resolve(out);
    };
    const p = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += String(d); });
    p.stderr.on('data', (d) => { err += String(d); });
    p.on('error', (e) => finish(e));
    p.on('close', (code) => {
      if (code === 0) finish(null, out.trim());
      else finish(new Error(err.trim() || `PowerShell 退出码 ${code}`));
    });
    const timer = setTimeout(() => {
      try { p.kill(); } catch { /* 已经退出 */ }
      finish(new Error('DPAPI 解密超时'));
    }, timeoutMs);
    p.on('close', () => clearTimeout(timer));
  });
}

let cachedKey = null;
let cachedKeyRaw = '';

/** DPAPI 解出 32 字节 AES key。同一个进程里缓存，配置没变就不重复起 PowerShell。 */
async function aesKeyFromPrefs(prefsPath) {
  const wrapped = readPrefsKey(prefsPath);
  const b64 = wrapped.toString('base64');
  if (cachedKey && cachedKeyRaw === b64) return cachedKey;
  if (wrapped.length < 6 || wrapped.subarray(0, 5).toString('latin1') !== 'DPAPI') {
    throw new Error('LocalPrefs.json 的密钥不是 DPAPI 格式');
  }
  const payload = wrapped.subarray(5).toString('base64');
  const ps = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$b=[Convert]::FromBase64String($env:NCM_DPAPI_B64)
$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($p)`;
  const out = await runPowerShell(ps, { NCM_DPAPI_B64: payload });
  const key = Buffer.from(out, 'base64');
  if (key.length !== 32) throw new Error(`DPAPI 解出来的 AES key 长度是 ${key.length}，不是 32`);
  cachedKey = key;
  cachedKeyRaw = b64;
  return key;
}

function decodeCookieValue(encrypted, key) {
  const enc = Buffer.from(encrypted || []);
  if (!enc.length) throw new Error('MUSIC_U 的 encrypted_value 是空的');
  const prefix = enc.subarray(0, 3).toString('latin1');
  if (prefix !== 'v10' && prefix !== 'v11') {
    throw new Error(`不认识的 Cookie 加密前缀：${prefix || '(空)'}`);
  }
  const nonce = enc.subarray(3, 15);
  const tag = enc.subarray(enc.length - 16);
  const body = enc.subarray(15, enc.length - 16);
  const d = createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(tag);
  const plain = Buffer.concat([d.update(body), d.final()]).toString('utf8');
  return plain.startsWith('MUSIC_U=') ? plain.slice(8) : plain;
}

function expiresAtFromUtc(expiresUtc) {
  try {
    const n = BigInt(String(expiresUtc || '0'));
    if (n <= 0n) return '';
    const ms = Number(n / 1000n - 11644473600000n);
    return ms > 0 ? new Date(ms).toISOString() : '';
  } catch { return ''; }
}

/** 读一次 SQLite；客户端正在写导致锁库时，复制一份到临时目录再读。 */
async function readCookieRow(cookiesPath) {
  const { DatabaseSync } = await import('node:sqlite');
  const query = `SELECT host_key, name, value, encrypted_value,
      CAST(expires_utc AS TEXT) AS expires_utc
    FROM cookies
    WHERE name='MUSIC_U'
    ORDER BY CASE WHEN host_key='.music.163.com' THEN 0 ELSE 1 END
    LIMIT 1`;
  let tempDir = '';
  let db = null;
  try {
    try {
      db = new DatabaseSync(cookiesPath, { readOnly: true });
    } catch {
      tempDir = mkdtempSync(join(tmpdir(), 'ncm-cookie-'));
      for (const name of ['Cookies', 'Cookies-wal', 'Cookies-shm']) {
        const src = join(dirname(cookiesPath), name);
        if (existsSync(src)) copyFileSync(src, join(tempDir, name));
      }
      db = new DatabaseSync(join(tempDir, 'Cookies'), { readOnly: true });
    }
    const row = db.prepare(query).get();
    return row || null;
  } finally {
    try { db && db.close(); } catch { /* 已关 */ }
    if (tempDir) {
      try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* 临时目录 */ }
    }
  }
}

let lastRead = null;
let lastAccount = null;
let autoReadOff = false;

/**
 * 从本地网易云数据里解出 MUSIC_U。
 * 返回 { ok, cookie, profile, expiresAt, at, error }；cookie 只给后端内部用。
 */
export async function readNeteaseCookie(opts = {}) {
  const now = Date.now();
  if (!opts.force && lastRead && now - lastRead.at < 15000) return lastRead;
  const errors = [];
  for (const p of neteaseProfiles()) {
    try {
      const key = await aesKeyFromPrefs(p.prefs);
      const row = await readCookieRow(p.cookies);
      if (!row) { errors.push(`${p.dir}: 没有 MUSIC_U`); continue; }
      const encrypted = row.encrypted_value;
      const plainValue = str(row.value);
      const cookie = encrypted && encrypted.length
        ? decodeCookieValue(encrypted, key)
        : plainValue.replace(/^MUSIC_U=/, '');
      if (!cookie) { errors.push(`${p.dir}: MUSIC_U 解出来是空的`); continue; }
      const expiresAt = expiresAtFromUtc(row.expires_utc);
      if (expiredAt(expiresAt)) {
        errors.push(`${p.dir}: 本地 MUSIC_U 已过期（${expiresAt}）`);
        continue;
      }
      lastRead = {
        ok: true,
        cookie,
        profile: p.dir,
        source: 'local',
        saved: false,
        host: str(row.host_key),
        expiresAt,
        at: now,
      };
      return lastRead;
    } catch (e) {
      errors.push(`${p.dir}: ${String((e && e.message) || e)}`);
    }
  }
  lastRead = {
    ok: false,
    cookie: '',
    profile: '',
    expiresAt: '',
    at: now,
    source: '',
    saved: false,
    error: errors.length
      ? `读不到网易云本地登录态：${errors[0]}`
      : '没找到网易云本地 Cookies；请先打开网易云客户端并登录一次',
  };
  return lastRead;
}

function rememberSession(r, acct) {
  const old = readSessionFile();
  const data = {
    musicU: r.cookie,
    at: new Date(r.at || Date.now()).toISOString(),
    expiresAt: r.expiresAt || '',
    account: acct && acct.ok
      ? { nickname: acct.nickname, vipType: acct.vipType, userId: acct.userId }
      : (old && old.account && old.musicU === r.cookie ? old.account : null),
  };
  const saved = writeSessionFile(data);
  lastRead = { ...r, source: saved ? 'session' : (r.source || 'local'), saved };
  if (data.account) {
    lastAccount = { ok: true, code: 200, ...data.account };
  }
  return saved;
}

function markInvalid(message) {
  dropSessionFile();
  lastRead = {
    ok: false,
    cookie: '',
    profile: '',
    expiresAt: '',
    at: Date.now(),
    source: '',
    saved: false,
    error: str(message) || '保存的 MUSIC_U 已失效，自动重读也没拿到新的',
  };
  lastAccount = null;
}

async function readLocalAndSave(cfg, acct = null, force = true) {
  const r = await readNeteaseCookie({ force });
  if (r.ok) rememberSession(r, acct);
  else lastRead = r;
  return r;
}

async function ensureRead(cfg, opts = {}) {
  if (!opts.force && lastRead && lastRead.ok && !expiredAt(lastRead.expiresAt)) return lastRead;

  const s = readSessionFile();
  if (s && !opts.force && !expiredAt(s.expiresAt)) {
    lastRead = sessionRead(s);
    lastAccount = sessionAccount(s) || lastAccount;
    return lastRead;
  }
  if (s && expiredAt(s.expiresAt)) dropSessionFile();

  if (autoReadOff && !opts.force) {
    lastRead = lastRead && !lastRead.ok ? lastRead : {
      ok: false, cookie: '', profile: '', expiresAt: '', at: Date.now(), source: '', saved: false, error: '',
    };
    return lastRead;
  }
  return readLocalAndSave(cfg, null, false);
}

export async function getNeteaseCookie(cfg, opts = {}) {
  if (opts.refresh) return (await refreshNeteaseCookie(cfg)).cookie || '';
  const r = await ensureRead(cfg, opts);
  return r.ok ? r.cookie : '';
}

/** 0.2.49：丢掉旧会话，重新从本地 Cookies 解一次；成功就立即覆盖 session 文件。 */
export async function refreshNeteaseCookie(cfg) {
  autoReadOff = false;
  dropSessionFile();
  lastRead = null;
  lastAccount = null;
  return readLocalAndSave(cfg, null);
}

async function fetchAccount(cookie, timeoutMs = 6000) {
  if (!cookie) return { ok: false, code: 0, error: '没有 MUSIC_U' };
  try {
    const r = await fetch('https://music.163.com/api/nuser/account/get', {
      headers: {
        'User-Agent': UA,
        Referer: 'https://music.163.com/',
        Cookie: `MUSIC_U=${cookie}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    if (j && j.code === 200 && j.profile) {
      return {
        ok: true,
        nickname: str(j.profile.nickname),
        vipType: Number(j.profile.vipType) || 0,
        userId: Number(j.account && j.account.id) || 0,
        code: j.code,
      };
    }
    return { ok: false, code: Number(j && j.code) || 0, error: '网易云账号接口没返回 profile（Cookie 可能失效）' };
  } catch (e) {
    return { ok: false, code: 0, error: String((e && e.message) || e) };
  }
}

/** -110 未登录 / -460 风控 / 301 未登录 / 200 但没 profile，都按「该重读」处理。 */
function isAuthError(acct) {
  return Boolean(acct) && !acct.ok
    && (acct.code === -110 || acct.code === -460 || acct.code === 301 || acct.code === 200);
}

function snapshotBase(cfg) {
  const r = lastRead;
  const ready = Boolean(r && r.ok && r.cookie);
  return {
    ok: true,
    ready,
    needLogin: !ready,
    cookieSet: ready,
    cookieTail: r && r.ok && r.cookie ? r.cookie.slice(-6) : '',
    profile: r && r.ok ? r.profile : '',
    source: r && r.ok ? (r.source || '') : '',
    saved: Boolean(r && r.ok && r.saved),
    expiresAt: r && r.ok ? r.expiresAt : '',
    at: r ? r.at : 0,
    account: lastAccount && lastAccount.ok
      ? { nickname: lastAccount.nickname, vipType: lastAccount.vipType, userId: lastAccount.userId }
      : null,
    tier: neteaseTierOf(cfg),
    tiers: NETEASE_TIERS.map((t) => ({ ...t })),
    localAvailable: neteaseProfiles().length > 0,
    clientFound: Boolean(neteaseClientPath(cfg)),
    error: r && !r.ok ? r.error : '',
  };
}

/** 面板第一屏：优先用 session 文件；没有就自动从本地解一次并保存。只回尾号，不回明文。 */
export async function neteaseSnapshot(cfg) {
  if ((!lastRead || !lastRead.ok) && !autoReadOff) {
    const s = readSessionFile();
    if (s && !expiredAt(s.expiresAt)) {
      lastRead = sessionRead(s);
      lastAccount = sessionAccount(s) || lastAccount;
    } else {
      if (s) dropSessionFile();
      await readLocalAndSave(cfg, null, false);
    }
  }
  return snapshotBase(cfg);
}

/** 点「读取并保存」：强制重读本地 Cookies，验一次账号，成功就写明文 session。 */
export async function neteaseFetch(ctx, cfg) {
  autoReadOff = false;
  let r = await readLocalAndSave(cfg, null);
  if (!r.ok) {
    return { ...snapshotBase(cfg), ok: false, saved: false, needLogin: true, error: r.error };
  }

  let acct = await fetchAccount(r.cookie);
  if (isAuthError(acct)) {
    const fresh = await readLocalAndSave(cfg, null);
    if (fresh.ok) {
      r = fresh;
      acct = await fetchAccount(r.cookie);
    }
  }

  if (acct.ok) {
    rememberSession(r, acct);
    lastAccount = acct;
    return {
      ...snapshotBase(cfg), ok: true, saved: true, needLogin: false, error: '',
    };
  }

  lastAccount = acct;
  if (isAuthError(acct)) markInvalid(acct.error);
  return {
    ...snapshotBase(cfg), ok: false, saved: Boolean(r.saved),
    needLogin: isAuthError(acct), error: acct.error,
  };
}

/** 用保存的 Cookie 验一次；失效就自动重读本地，再验一次。 */
export async function neteaseProbe(cfg) {
  autoReadOff = false;
  let r = await ensureRead(cfg);
  if (!r.ok) return { ...snapshotBase(cfg), ok: false, needLogin: true, error: r.error };

  let acct = await fetchAccount(r.cookie);
  if (isAuthError(acct)) {
    r = await refreshNeteaseCookie(cfg);
    if (r.ok) acct = await fetchAccount(r.cookie);
  }

  if (acct.ok) {
    rememberSession(r, acct);
    lastAccount = acct;
    return {
      ...snapshotBase(cfg), ok: true, saved: true, needLogin: false, error: '',
    };
  }

  lastAccount = acct;
  if (isAuthError(acct)) markInvalid(acct.error);
  return {
    ...snapshotBase(cfg), ok: false, saved: Boolean(r.saved),
    needLogin: isAuthError(acct), error: acct.error,
  };
}

/** 忘记保存的 MUSIC_U；不删客户端本地 Cookies。下一次点「读取并保存」会重新解密。 */
export function neteaseClear(ctx, cfg) {
  autoReadOff = true;
  dropSessionFile();
  lastRead = {
    ok: false, cookie: '', profile: '', expiresAt: '', at: Date.now(), source: '', saved: false, error: '',
  };
  lastAccount = null;
  return { ok: true, cleared: true, needLogin: true, ...snapshotBase(cfg) };
}

/** 打开本机网易云客户端，让用户在里面登录；登录后前端再点「读取并保存」。 */
export function neteaseLogin(cfg) {
  const exe = neteaseClientPath(cfg);
  if (!exe) {
    return { ok: false, error: '没找到网易云客户端 exe；先在「听歌设置」里填客户端路径' };
  }
  try {
    const p = spawn(exe, [], { detached: true, stdio: 'ignore', cwd: dirname(exe) });
    p.unref();
    return { ok: true, path: exe };
  } catch (e) {
    return { ok: false, error: `启动网易云失败：${String((e && e.message) || e)}` };
  }
}

/** 网易云账号卡上的音质选择：写 neteaseTier，下一次 MPV·网易云取链按这一档。 */
export function neteaseSetTier(ctx, cfg, tier) {
  const id = str(tier);
  if (!NETEASE_TIERS.some((t) => t.id === id)) {
    return { ...(lastRead ? snapshotBase(cfg) : { ok: true, ready: false }), ok: false, error: `不认识的音质档：${id || '(空)'}` };
  }
  const p = ctx && typeof ctx.persist === 'function' ? ctx.persist : null;
  if (p) p({ neteaseTier: id });
  Object.assign(cfg || {}, { neteaseTier: id });
  return { ok: true, saved: true, ...(lastRead ? snapshotBase(cfg) : {
    ok: true, ready: false, needLogin: true, cookieSet: false, cookieTail: '', profile: '',
    source: '', saved: false, expiresAt: '', at: 0, account: null, tier: id,
    tiers: NETEASE_TIERS.map((t) => ({ ...t })), localAvailable: neteaseProfiles().length > 0,
    clientFound: Boolean(neteaseClientPath(cfg)), error: '',
  }) };
}

/* ------------------------------------------------------------------ *
 * 0.2.51（用户口径）：网易云账号卡下面加一个和酷狗一样的「搜歌」框。
 * 只发一次 `api/search/get`，不打分、不替你选版本；点结果直接播。
 * 歌名只归一半角、版本标记（Live/伴奏）原样保留 —— 带 Live 和不带 Live 是两首歌。
 * ------------------------------------------------------------------ */
const NET_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function tidyKeyword(t) {
  return str(t)
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 后台搜歌：只要一个 search 请求，不需要 MUSIC_U、不弹窗。
 * 返回 { ok, keyword, page, total, list:[{id,name,artist,album,duration,fee,vip}] }
 * duration 是秒；vip=true 表示接口标了付费（fee=1）或版权试听（fee=4）。
 */
export async function neteaseSearch(keyword, opts = {}) {
  const kw = tidyKeyword(keyword).slice(0, 60);
  if (!kw) return { ok: false, error: '先填歌名再搜' };
  const limit = Math.min(Math.max(Number(opts.pagesize) || Number(opts.limit) || 10, 1), 20);
  const page = Math.max(1, Number(opts.page) || 1);
  const offset = (page - 1) * limit;
  const url = `https://music.163.com/api/search/get?s=${encodeURIComponent(kw)}`
    + `&type=1&limit=${limit}&offset=${offset}`;
  let j = null;
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': NET_UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { ok: false, error: `搜索接口 HTTP ${r.status}` };
    j = await r.json();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  const res = (j && j.result) || {};
  const songs = Array.isArray(res.songs) ? res.songs : [];
  if (!songs.length) return { ok: false, error: '搜不到这首歌', keyword: kw, page, total: 0, list: [] };
  const list = songs.map((it) => {
    const fee = Number(it.fee) || 0;
    return {
      id: str(it.id),
      name: str(it.name),
      artist: (it.artists || []).map((a) => str(a.name)).filter(Boolean).join(' / '),
      album: str(it.album && it.album.name),
      duration: Math.round((Number(it.duration) || 0) / 1000),
      fee,
      vip: fee === 1 || fee === 4,
    };
  });
  return { ok: true, keyword: kw, page, total: Number(res.songCount) || list.length, list };
}
