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
import { createDecipheriv, createCipheriv, createHash } from 'node:crypto';
import {
  existsSync, readFileSync, readdirSync, statSync, copyFileSync,
  mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { POWERSHELL } from './proc.js';
import { detachOpts, childEnv } from './detach.js';
import { DATA_DIR, ensureDir } from './store.js';
import { launchRecent, noteLaunch } from './launchgate.js';
import { markAuthLost, markAuthOk, authLostOf, authOkAt } from './authlost.js';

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
      env: childEnv({ ...process.env, ...env }),
      cwd: DATA_DIR,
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
  /* 3.0.2：网页登录来的凭据 source 保持 'web'，别被 session 覆盖掉（卡片上要显示来源）。 */
  lastRead = {
    ...r,
    source: r.source === 'web' ? 'web' : (saved ? 'session' : (r.source || 'local')),
    saved,
  };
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
    /* 4.0.29（用户口径）：会员到期只给缓存，卡片打开时不再自己去问（登录成功时才刷新） */
    vip: neteaseVipCached(),
    localAvailable: neteaseProfiles().length > 0,
    clientFound: Boolean(neteaseClientPath(cfg)),
    /* 4.0.37（用户口径 2026-12-21）：客户端路径两项从「设置 → 听歌设置」搬到账号卡，
       卡里那行输入框回显已存的值，下面一行报「这次找到的是哪个 exe」。 */
    clientPath: neteaseClientPath(cfg),
    clientManual: str(cfg && cfg.clientExe),
    error: r && !r.ok ? r.error : '',
    /* 4.0.29（用户口径）：放歌时被判登录失效 —— 账号卡那一行要在会员日期后面说出来 */
    loginLost: Boolean(authLostOf('netease')),
    /* 最近一次验活/登录成功的时间；没有就退回「这份 session 读进来的时间」 */
    loginOkAt: authOkAt('netease') || (ready ? (Number(r && r.at) || 0) : 0),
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
    /* 4.0.29：验活通过 = 登录又通了，把「登录已失效」标记撤掉 */
    try { markAuthOk('netease'); } catch { /* 不影响登录 */ }
    /* 4.0.29（用户口径）：读/保存登录态成功时自动刷新一次会员到期日（平时打开卡不动缓存）。 */
    try { await neteaseVip(cfg, { force: true }); } catch { /* 查不到就沿用旧缓存 */ }
    return {
      ...snapshotBase(cfg), ok: true, saved: true, needLogin: false, error: '',
    };
  }

  lastAccount = acct;
  if (isAuthError(acct)) {
    markInvalid(acct.error);
    try { markAuthLost('netease', acct.error); } catch { /* 不影响验活结果 */ }
  }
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
    /* 4.0.29：验活通过 = 登录又通了，把「登录已失效」标记撤掉 */
    try { markAuthOk('netease'); } catch { /* 不影响登录 */ }
    /* 4.0.29（用户口径）：读/保存登录态成功时自动刷新一次会员到期日（平时打开卡不动缓存）。 */
    try { await neteaseVip(cfg, { force: true }); } catch { /* 查不到就沿用旧缓存 */ }
    return {
      ...snapshotBase(cfg), ok: true, saved: true, needLogin: false, error: '',
    };
  }

  lastAccount = acct;
  if (isAuthError(acct)) {
    markInvalid(acct.error);
    try { markAuthLost('netease', acct.error); } catch { /* 不影响验活结果 */ }
  }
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
  /* 刚被任一条播放流程冷启过就别再起第二只（单实例会互相抢焦点）。 */
  if (launchRecent('netease', 45000)) return { ok: true, path: exe, reused: true };
  noteLaunch('netease');
  try {
    const p = spawn(exe, [], { detached: true, stdio: 'ignore', cwd: dirname(exe) });
    p.unref();
    return { ok: true, path: exe };
  } catch (e) {
    return { ok: false, error: `启动网易云失败：${String((e && e.message) || e)}` };
  }
}

/* ------------------------------------------------------------------ *
 * 3.0.2（用户口径）：MUSIC_U 改成「从网页拿」
 *
 * 用户原话：「把网易云这块的 MUSIC_U 获取方式改成从网页获取，网页获取的时候
 * 直接要求用户自行登录，不管用什么方式，只要登录以后再获取就可以了。」
 *
 * 做法：开一个**独立 profile** 的 Edge/Chrome（带 --remote-debugging-port），
 * 把 music.163.com 摆出来，登录动作全部交给用户（扫码 / 手机号 / 密码都行，
 * 我们不碰密码，也不碰验证码）；登录完从调试口 `Network.getAllCookies`
 * 读出 MUSIC_U + __csrf —— 浏览器里这两个是明文，不需要 DPAPI、不需要解密。
 *
 * 好处：跨机器一致（云主机 Linux 也能走），并且跟「客户端 Cookies」那条老路
 * 完全解耦；老路（readNeteaseCookie）保留当兜底，本机客户端登录着就还能用。
 * ------------------------------------------------------------------ */
const WEB_HOME = 'https://music.163.com/';
const WEB_DEBUG_PORT = Number(process.env.NETEASE_WEB_PORT) || 9321;
const WEB_PROFILE = process.env.NETEASE_WEB_PROFILE
  || join(LOCAL_APP || tmpdir(), 'netease-play', 'netease-profile');
const WEB_BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/microsoft-edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function webDebugUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${WEB_DEBUG_PORT}/json/version`, { signal: AbortSignal.timeout(1200) });
    return r.ok;
  } catch { return false; }
}

async function webTargets() {
  try {
    const r = await fetch(`http://127.0.0.1:${WEB_DEBUG_PORT}/json`, { signal: AbortSignal.timeout(2000) });
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } catch { return []; }
}

/** 一个极简 CDP 调用（只要发一条命令、等回包）。Node 22 自带 WebSocket。 */
function cdpCall(wsUrl, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let ws = null;
    try { ws = new WebSocket(wsUrl); } catch (e) { resolve({ ok: false, error: String((e && e.message) || e) }); return; }
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { ws.close(); } catch { /* 已关 */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, error: '调试口超时' }), timeoutMs);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method, params })));
    ws.addEventListener('message', (ev) => {
      let msg = null;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (!msg || msg.id !== 1) return;
      clearTimeout(timer);
      if (msg.error) finish({ ok: false, error: JSON.stringify(msg.error) });
      else finish({ ok: true, result: msg.result });
    });
    ws.addEventListener('error', () => { clearTimeout(timer); finish({ ok: false, error: 'ws 连接失败' }); });
    ws.addEventListener('close', () => { clearTimeout(timer); finish({ ok: false, error: 'ws 已断开' }); });
  });
}

function neteasePageTarget(targets) {
  return targets.find((x) => x.type === 'page' && /music\.163\.com/.test(String(x.url || '')))
    || targets.find((x) => x.type === 'page');
}

/** 打开（或复用）登录窗口。只摆窗口，登录动作由用户在窗口里做。 */
export async function neteaseOpenWeb(opts = {}) {
  if (await webDebugUp()) {
    const pg = neteasePageTarget(await webTargets());
    if (pg && pg.webSocketDebuggerUrl && opts.nav !== false) {
      await cdpCall(pg.webSocketDebuggerUrl, 'Runtime.evaluate', {
        expression: `location.href=${JSON.stringify(WEB_HOME)}; "nav"`, returnByValue: true,
      }, 5000);
    }
    return { ok: true, launched: false, note: '登录窗口已经开着，直接在里面登录即可' };
  }
  const exe = WEB_BROWSERS.find((p) => existsSync(p));
  if (!exe) return { ok: false, error: '没找到 Edge 或 Chrome，装一个再点' };
  /* 同一个 profile 刚被别的进程开过：等它的调试口，不再起第二只。 */
  if (launchRecent('browser-ne', 30000)) {
    for (let i = 0; i < 25; i += 1) {
      await sleep(400);
      if (await webDebugUp()) return { ok: true, launched: false, reused: true, note: '另一个进程刚打开了网易云登录窗' };
    }
    return { ok: false, error: '另一个进程刚打开了网易云登录窗，但这个调试口没通' };
  }
  noteLaunch('browser-ne');
  try { ensureDir(WEB_PROFILE); } catch { /* 建不出来就用默认目录 */ }
  try {
    const child = spawn(exe, [
      `--remote-debugging-port=${WEB_DEBUG_PORT}`,
      `--user-data-dir=${WEB_PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
      WEB_HOME,
    ], detachOpts(dirname(exe)));
    child.unref();
  } catch (e) {
    return { ok: false, error: `启动浏览器失败：${String((e && e.message) || e)}` };
  }
  for (let i = 0; i < 25; i += 1) {
    await sleep(400);
    if (await webDebugUp()) {
      return { ok: true, launched: true, exe, profile: WEB_PROFILE, note: '窗口已打开：在窗口里登录网易云（扫码/手机号/密码都行），登录完点「已登录，读取凭据」' };
    }
  }
  return { ok: false, error: '浏览器起来了但调试口没通（端口被占？换个 NETEASE_WEB_PORT 试试）' };
}

/** 从调试口把网易云那几个 cookie 读出来。 */
async function webCookies() {
  const targets = await webTargets();
  const pg = neteasePageTarget(targets);
  if (!pg || !pg.webSocketDebuggerUrl) return { ok: false, error: '没找到网易云窗口；先点「网页登录」' };
  const r = await cdpCall(pg.webSocketDebuggerUrl, 'Network.getAllCookies', {}, 10000);
  if (!r.ok) return { ok: false, error: r.error };
  const all = (r.result && r.result.cookies) || [];
  const mine = all.filter((x) => /(^|\.)163\.com$/.test(String(x.domain || '')));
  const pick = (name) => mine.find((x) => x.name === name) || null;
  const u = pick('MUSIC_U');
  const csrf = pick('__csrf');
  if (!u || !u.value) return { ok: false, error: '窗口里还没有登录态：先在窗口里登录一次' };
  const expiresAt = u.expires > 0 ? new Date(u.expires * 1000).toISOString() : '';
  return {
    ok: true,
    musicU: u.value,
    csrf: csrf ? csrf.value : '',
    expiresAt,
    count: mine.length,
    profile: WEB_PROFILE,
  };
}

/** 点「已登录，读取凭据」：从网页窗口读 cookie → 验账号 → 存 session。 */
export async function neteaseWebFetch(ctx, cfg) {
  autoReadOff = false;
  const ck = await webCookies();
  if (!ck.ok) return { ...snapshotBase(cfg), ok: false, saved: false, needLogin: true, error: ck.error };

  const acct = await fetchAccount(ck.musicU);
  if (!acct.ok) {
    lastAccount = acct;
    return {
      ...snapshotBase(cfg), ok: false, saved: false, needLogin: true,
      error: `读到 MUSIC_U 但验证不过：${acct.error}`,
    };
  }
  const saved = rememberSession({
    ok: true,
    cookie: ck.musicU,
    profile: ck.profile,
    source: 'web',
    expiresAt: ck.expiresAt,
    at: Date.now(),
  }, acct);
  lastAccount = acct;
  /* 4.0.29（用户口径）：网页登录/取到 cookie 成功时也自动刷新一次会员到期日。 */
  try { await neteaseVip(cfg, { force: true }); } catch { /* 查不到就沿用旧缓存 */ }
  return {
    ...snapshotBase(cfg), ok: true, saved, needLogin: false, error: '',
    account: { nickname: acct.nickname, vipType: acct.vipType, userId: acct.userId },
  };
}

/* ---------- 会员到期（3.0.2，对齐酷狗 / QQ 那一行） ----------
   POST /api/music-vip-membership/front/vip/info，必须 weapi 加密，body {userId:''}。
   返回 data.associator.expireTime（毫秒）、data.musicPackage.expireTime、redVipLevel。
   匿名直接 301「用户未登录」；没 cookie 就不发请求。 */
const VIP_NONCE = '0CoJUm6Qyw8W8jud';
const VIP_IV = Buffer.from('0102030405060708');
const VIP_PUB = '010001';
const VIP_MOD = '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';

function vipAes(text, key) {
  const c = createCipheriv('aes-128-cbc', Buffer.from(key), VIP_IV);
  return Buffer.concat([c.update(text), c.final()]).toString('base64');
}

function vipRsa(hexText) {
  const m = BigInt(`0x${VIP_MOD}`);
  let e = BigInt(`0x${VIP_PUB}`);
  let x = BigInt(`0x${hexText}`);
  let r = 1n;
  while (e > 0n) {
    if (e & 1n) r = (r * x) % m;
    x = (x * x) % m;
    e >>= 1n;
  }
  return r.toString(16).padStart(256, '0');
}

/** weapi 那套固定打包：AES 两轮 + 倒序密钥 RSA。 */
export function weapiBody(obj) {
  const key = createHash('sha256').update(String(Date.now())).digest('hex').slice(0, 16);
  return new URLSearchParams({
    params: vipAes(vipAes(JSON.stringify(obj), VIP_NONCE), key),
    encSecKey: vipRsa(Buffer.from(key.split('').reverse().join('')).toString('hex')),
  }).toString();
}

let vipCache = null;

/**
 * 会员到期：{ ok, vip, expireAt, level, annual, left }。
 * 60 秒内重复问就用缓存（卡片折叠/展开会连着问好几次）。
 */
/* 2026-12-06（用户口径）：会员到期日要落盘。登录态掉了以后还能靠这份**历史记录**
   分清「登录失效」和「会员过期」—— 不会把「会员还有效、只是要重新登录」说成没会员。 */
const NET_VIP_FILE = join(DATA_DIR, 'netease-vip.json');

/** 只读本地缓存，不发请求；没有就返回 null。 */
export function neteaseVipCached() {
  try {
    const c = JSON.parse(readFileSync(NET_VIP_FILE, 'utf8'));
    return c && c.ok ? c : null;
  } catch { return null; }
}

export async function neteaseVip(cfg, opts = {}) {
  const now = Date.now();
  if (!opts.force && vipCache && now - vipCache.at < 60000) return vipCache.value;
  const cookie = await getNeteaseCookie(cfg);
  if (!cookie) {
    const value = { ok: false, needLogin: true, error: '没有 MUSIC_U，先登录', vip: false, expireAt: '', level: 0, annual: 0 };
    vipCache = { at: now, value };
    return value;
  }
  let j = null;
  try {
    const r = await fetch('https://music.163.com/weapi/music-vip-membership/front/vip/info', {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        Referer: 'https://music.163.com/',
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: `MUSIC_U=${cookie}`,
      },
      body: weapiBody({ userId: '' }),
      signal: AbortSignal.timeout(8000),
    });
    const text = await r.text();
    j = text ? JSON.parse(text) : null;
  } catch (e) {
    const value = { ok: false, error: String((e && e.message) || e), vip: false, expireAt: '', level: 0, annual: 0 };
    vipCache = { at: now, value };
    return value;
  }
  if (!j || j.code !== 200 || !j.data) {
    const value = {
      ok: false,
      code: Number(j && j.code) || 0,
      error: (j && j.message) || '会员接口没返回数据',
      vip: false, expireAt: '', level: 0, annual: 0,
    };
    vipCache = { at: now, value };
    return value;
  }
  const d = j.data || {};
  const assoc = d.associator || {};
  const pkg = d.musicPackage || {};
  const ms = Math.max(Number(assoc.expireTime) || 0, Number(pkg.expireTime) || 0);
  const value = {
    ok: true,
    vip: ms > now,
    expireAt: ms ? new Date(ms).toISOString() : '',
    level: Number(d.redVipLevel) || 0,
    annual: Number(d.redVipAnnualCount) || 0,
    vipCode: Number(assoc.vipCode) || 0,
    left: ms ? Math.floor((ms - now) / 86400000) : null,
  };
  /* 落盘一份历史会员时间（登录态失效后仍可读）。 */
  try { writeFileSync(NET_VIP_FILE, JSON.stringify({ ...value, at: now }), 'utf8'); } catch { /* 写不上只影响提示精度 */ }
  vipCache = { at: now, value };
  return value;
}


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
  const limit = Math.min(Math.max(Number(opts.pagesize) || Number(opts.limit) || 10, 1), 60);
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
  /* 顺手把封面补上（一次批量详情请求）；失败就当没有，前端退回首字色块 */
  try {
    const pic = await neteaseCoverUrls(list.map((x) => x.id));
    for (const x of list) if (pic[x.id]) x.cover = pic[x.id];
  } catch { /* 图不是必需品 */ }
  return { ok: true, keyword: kw, page, total: Number(res.songCount) || list.length, list };
}

/**
 * 封面：搜索接口只给 album.picId（拿不到现成 URL），一次批量查详情把 picUrl 补上。
 * 60 首一次请求，失败就算了 —— 没图照样能放，前端会退回首字色块。
 */
export async function neteaseCoverUrls(ids = []) {
  const map = {};
  const nums = ids.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0).slice(0, 80);
  if (!nums.length) return map;
  /* 2026-12-05：老的 `api/song/detail?ids=[...]` 开始回 `code 405 / songs: []`（一开始还能用，
     调多了就变 405，用户那边表现是「列表到第 113 行以后全没图」）。
     `api/v3/song/detail?c=[{id,v:0}]` 照样 code 200，图在 `al.picUrl` —— 改走这个，老接口留作兜底。 */
  try {
    const c = JSON.stringify(nums.map((id) => ({ id, v: 0 })));
    const r = await fetch(`https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(c)}`, {
      headers: { 'User-Agent': NET_UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) {
      const j = await r.json();
      for (const s of (j && j.songs) || []) {
        const u = str(s && s.al && s.al.picUrl) || str(s && s.album && s.album.picUrl);
        if (u) map[str(s.id)] = u;
      }
    }
  } catch { /* 落到下面的老接口 */ }
  if (Object.keys(map).length) return map;
  try {
    const r = await fetch(`https://music.163.com/api/song/detail?ids=${encodeURIComponent(JSON.stringify(nums))}`, {
      headers: { 'User-Agent': NET_UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return map;
    const j = await r.json();
    for (const s of (j && j.songs) || []) {
      const u = str(s && s.album && s.album.picUrl);
      if (u) map[str(s.id)] = u;
    }
  } catch { /* 拿不到就算了 */ }
  return map;
}

