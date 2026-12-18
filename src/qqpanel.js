/**
 * 「QQ 音乐」卡的后端（0.2.68）。
 *
 * 走的是**跟酷狗 MPV·酷狗同一套路子**：登录一次 → 拿直链 → 交给 mpv。
 * 不靠客户端命令行（那条路只够「能放」；要接 mpv、要跨源、要跟队列，就必须有直链）。
 *
 * 三块东西：
 *   1) 登录 —— 用独立 profile 的 Edge 带 --remote-debugging-port 打开 y.qq.com，
 *      用户在窗口里扫码/手机号登录，再从 CDP 的 Network.getAllCookies 里读 qm_keyst / uin / euin。
 *      只读自己开的那个 profile，不动用户日常浏览器的任何数据。
 *   2) 关键字段 —— 直链不是现成的，要拿 songmid 去换 vkey：
 *        POST https://u.y.qq.com/cgi-bin/musicu.fcg
 *        { req_0: { module:'vkey.GetVkeyServer', method:'CgiGetVkey',
 *                   param:{ filename:[...], guid, songmid:[...], songtype:[0], uin, loginflag:1, platform:'20' } } }
 *      返回里真正要用的就三个：sip[0]（CDN 前缀）、purl（相对路径）、vkey（校验串）。
 *      拼起来 `sip + purl` 就是 mpv 能直接放的 https 地址。
 *   3) 搜索 —— 公开接口，匿名可读，用来把「歌名」变成 songmid（以及歌手/专辑/时长/付费标记）。
 *
 * filename 的前缀决定音质，这是 vkey 唯一的「要什么档」的表达方式：
 *    M500 + mid + .mp3  → 128k
 *    M800 + mid + .mp3  → 320k
 *    F000 + mid + .flac → 无损
 *    A000 + mid + .ape  → APE
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { DATA_DIR, ensureDir } from './store.js';
import { mpvExe } from './kugoupanel.js';
import { markAuthLost, markAuthOk, authLostOf, authOkAt } from './authlost.js';
import { detachOpts } from './detach.js';
import { launchRecent, noteLaunch } from './launchgate.js';

const NET_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
/* 2026-12-14：老的 `c.y.qq.com/soso/*`（client_search_cp / search_for_qq_cp）已经整条 500、
   body 全空，彻底不用了；搜索只走 musicu.fcg 的 SearchCgiService（匿名也能搜）。 */
const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

const INSTALL_ROOTS = [
  'D:\\Program Files (x86)\\Tencent\\QQMusic',
  'C:\\Program Files (x86)\\Tencent\\QQMusic',
  'C:\\Program Files\\Tencent\\QQMusic',
  'D:\\Program Files\\Tencent\\QQMusic',
];

/* 登录窗口专用调试口 / profile（酷狗用的是 9223，这里避开）。 */
export const QQ_DEBUG_PORT = 9224;
export const QQ_PROFILE = join(process.env.LOCALAPPDATA || DATA_DIR, 'netease-play', 'qq-profile');
const QQ_HOME = 'https://y.qq.com/';
/** 验活用的那首：巷口（免费歌，128k 给整首，最适合当探针；会员歌只能拿 60 秒试听，验不出真本事）。 */
const PROBE = { mid: '004N1WI313yVZh', mediaMid: '004N1WI313yVZh', name: '巷口' };

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const str = (v) => String(v == null ? '' : v).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 跟 cloudpanel / kugoupanel 同一套：宿主有 ctx.persist 就用它写回 config。 */
function persist(ctx, cfg, patch) {
  const p = ctx && typeof ctx.persist === 'function' ? ctx.persist : null;
  if (p) { p(patch); return true; }
  Object.assign(cfg || {}, patch);
  return false;
}

/* 续票发生在 qqVkey 深处（播放链路里没有 ctx），所以由 world 构造时注入一个写回口。 */
let qqPersistHook = null;
export function setQqPersist(fn) {
  qqPersistHook = typeof fn === 'function' ? fn : null;
}

/* ------------------------------------------------------------------ */
/* 配置读取                                                            */
/* ------------------------------------------------------------------ */

export const qqUin = (cfg) => str(cfg && cfg.qqUin);
export const qqKeyst = (cfg) => str(cfg && cfg.qqKeyst);
export const qqEuIn = (cfg) => str(cfg && cfg.qqEuIn);
export const qqGuid = (cfg) => str(cfg && cfg.qqGuid);

/** 4.0.29（用户口径）：QQ 到底有没有登录（uin + qm_keyst 都在才算）。
 *  4.0.34 补充：票据存在不等于有效 —— 已经被判失效时也算没登录，起播层才会直接换源。 */
export function qqLoggedIn(cfg) {
  if (!qqUin(cfg) || !qqKeyst(cfg)) return false;
  try { if (authLostOf('qq')) return false; } catch { /* 读不到标记就按有票据算 */ }
  return true;
}

/** 音质 → filename 前缀。跟「MPV·酷狗」的音质下拉保持同一套档位。 */
export const QQ_TIERS = [
  { value: '320', label: '320k', prefix: 'M800', ext: '.mp3' },
  { value: '128', label: '128k', prefix: 'M500', ext: '.mp3' },
  { value: 'flac', label: '无损', prefix: 'F000', ext: '.flac' },
  { value: 'ape', label: 'APE', prefix: 'A000', ext: '.ape' },
];

/**
 * 试听档：非会员只能拿到这一档，固定 `RS02` + media_mid + .mp3。
 * 实测约 60 秒、960887 字节左右 —— 网页播放器给普通账号放的就是它。
 */
export const QQ_PREVIEW = { prefix: 'RS02', ext: '.mp3' };

/** 当前选的档位（归一过：不认识的一律回 320）。 */
export function qqTierOf(cfg) {
  const v = str(cfg && cfg.qqTier);
  return QQ_TIERS.some((t) => t.value === v) ? v : '320';
}

export function qqFilename(mid, tier) {
  const t = QQ_TIERS.find((x) => x.value === str(tier)) || QQ_TIERS[0];
  return `${t.prefix}${str(mid)}${t.ext}`;
}

/** 设备 guid：vkey 要求 10 位数字，随机生成一次就固定住（换 guid 会让风控重新认设备）。 */
function newGuid() {
  return String(Math.floor(1000000000 + Math.random() * 8999999999));
}

/** hash33：网页端算 g_tk 的算法，写接口都要它。 */
export function hash33(s) {
  let h = 5381;
  for (const ch of String(s)) h += (h << 5) + ch.codePointAt(0);
  return h & 0x7fffffff;
}

export function qqGtk(cfg) {
  const k = qqKeyst(cfg);
  return k ? hash33(k) : 0;
}

/** 登录态拼成请求头里的 Cookie。uin 在 cookie 里带 o 前缀是网页端自己的写法。 */
export function qqCookieHeader(cfg) {
  const uin = qqUin(cfg);
  const keyst = qqKeyst(cfg);
  const euin = qqEuIn(cfg);
  const at = Number(cfg && cfg.qqLoginAt) || Date.now();
  const parts = [
    `uin=o${uin}`,
    `qqmusic_uin=${uin}`,
    `qm_keyst=${keyst}`,
    `qqmusic_key=${keyst}`,
  ];
  if (euin) parts.push(`euin=${euin}`);
  parts.push(`psrf_musickey_createtime=${Math.floor(at / 1000)}`);
  parts.push('login_type=1');
  return parts.join('; ');
}

/* ------------------------------------------------------------------ */
/* 客户端发现（MPV 之外，客户端还在用时给「现在在放」兜底）              */
/* ------------------------------------------------------------------ */

let exeCache = { path: '', at: 0 };

export function qqExe(force = false) {
  const now = Date.now();
  if (!force && exeCache.path && existsSync(exeCache.path) && now - exeCache.at < 60000) return exeCache.path;
  for (const root of INSTALL_ROOTS) {
    if (!existsSync(root)) continue;
    const direct = join(root, 'QQMusic.exe');
    if (existsSync(direct)) { exeCache = { path: direct, at: now }; return direct; }
    let names = [];
    try { names = readdirSync(root, { withFileTypes: true }); } catch { names = []; }
    const dirs = names.filter((d) => d.isDirectory() && /^QQMusic/i.test(d.name)).map((d) => d.name).sort().reverse();
    for (const d of dirs) {
      const p = join(root, d, 'QQMusic.exe');
      if (existsSync(p)) { exeCache = { path: p, at: now }; return p; }
    }
  }
  exeCache = { path: '', at: now };
  return '';
}

/** 客户端明文 ini 里的 Uin —— 只当「这台机器登过谁的号」的旁证，不参与取链。 */
export function qqClientUin() {
  const p = join(process.env.APPDATA || '', 'Tencent', 'QQMusic', 'QQMusicServiceConfig.ini');
  try {
    if (!existsSync(p)) return '';
    const txt = readFileSync(p, 'utf8');
    const m = /Uin\s*=\s*(\d{4,12})/i.exec(txt);
    return m ? m[1] : '';
  } catch { return ''; }
}

function spawnSyncPowerShell(script, timeoutMs = 4000) {
  try {
    const p = spawnSync(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${script}`],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, cwd: DATA_DIR },
    );
    return str(p.stdout);
  } catch { return ''; }
}

/** 客户端窗口标题（「歌名 - 歌手」）。MPV 模式不靠它，留着给「客户端在放」时显示。 */
export function qqNowPlaying() {
  const SCRIPT = "$p = Get-Process QQMusic -ErrorAction SilentlyContinue | ForEach-Object { $_.MainWindowTitle }"
    + " | Where-Object { $_ } | Sort-Object { $_.Length } -Descending | Select-Object -First 1;"
    + " if ($p) { $p } else { '' }";
  const raw = str(spawnSyncPowerShell(SCRIPT));
  if (!raw) return { ok: true, title: '', name: '', singer: '', pending: false };
  if (!/\s-\s/.test(raw)) return { ok: true, title: '', name: '', singer: '', pending: true, note: raw };
  const parts = raw.split(/\s+-\s+/);
  return { ok: true, title: raw.trim(), name: str(parts[0]), singer: str(parts.slice(1).join(' - ')), pending: false };
}

/* ------------------------------------------------------------------ */
/* 登录态四态                                                          */
/* ------------------------------------------------------------------ */

export const QQ_STATE = {
  ok: 'ok',
  noLogin: 'no-login',
  expired: 'expired',
  net: 'net',
  error: 'error',
};

export const QQ_STATE_TEXT = {
  ok: 'QQ 音乐登录正常，能取到直链',
  'no-login': '还没登录 QQ 音乐：点「登录并获取」打开窗口，扫码后保存',
  expired: 'QQ 音乐登录已失效（cookie 过期或换设备）：重新点「登录并获取」',
  net: '连不上 QQ 音乐接口：检查网络或代理后重试',
  error: 'QQ 音乐接口返回异常，稍后重试',
};

export const qqStateText = (s) => QQ_STATE_TEXT[s] || QQ_STATE_TEXT.error;

/* ------------------------------------------------------------------ */
/* CDP：读自己开的那个 profile 的 cookie                                */
/* ------------------------------------------------------------------ */

async function debugUp(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) });
    return r.ok;
  } catch { return false; }
}

async function listTargets(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } catch { return []; }
}

/** 最小 CDP 客户端：连一个 target，发一条命令，等对应 id 的回复。 */
function cdp(wsUrl, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    let ws;
    const finish = (v) => { if (!done) { done = true; try { ws.close(); } catch { /* 已断 */ } resolve(v); } };
    try { ws = new WebSocket(wsUrl); } catch (e) { return finish({ ok: false, error: String(e) }); }
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
    ws.addEventListener('open', () => {
      try { ws.send(JSON.stringify({ id: 1, method, params })); } catch (e) { clearTimeout(timer); finish({ ok: false, error: String(e) }); }
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id !== 1) return;
      clearTimeout(timer);
      if (msg.error) return finish({ ok: false, error: JSON.stringify(msg.error) });
      finish({ ok: true, result: msg.result });
    });
    ws.addEventListener('error', () => { clearTimeout(timer); finish({ ok: false, error: 'ws-error' }); });
    ws.addEventListener('close', () => { clearTimeout(timer); finish({ ok: false, error: 'ws-close' }); });
  });
}

function evalInPage(wsUrl, expression, timeoutMs = 6000) {
  return cdp(wsUrl,
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    timeoutMs,
  ).then((r) => (r.ok ? { ok: true, value: r.result && r.result.result ? r.result.result.value : undefined } : r));
}

/** 打开（或复用）带调试口的浏览器窗口。 */
export async function qqOpenBrowser(url = QQ_HOME, opts = {}) {
  if (await debugUp(QQ_DEBUG_PORT)) {
    /* opts.nav === false：窗口已经开着时只复用、不导航。
       续票只读 cookie，导航会把页面刷一遍 —— 用户看到的就是「网页登录自己刷新了两三次」。 */
    if (url && opts.nav !== false) {
      const t = await listTargets(QQ_DEBUG_PORT);
      const pg = t.find((x) => x.type === 'page' && /qq\.com/.test(String(x.url || ''))) || t.find((x) => x.type === 'page');
      if (pg && pg.webSocketDebuggerUrl) {
        await evalInPage(pg.webSocketDebuggerUrl, `location.href=${JSON.stringify(url)}; "nav"`, 5000);
      }
    }
    return { ok: true, launched: false };
  }
  const exe = BROWSERS.find((p) => existsSync(p));
  if (!exe) return { ok: false, error: '没找到 Edge 或 Chrome' };
  /* 同一个 profile 刚被别的进程开过：等它的调试口通，别再起第二只（会抢焦点、甚至起不来）。 */
  if (launchRecent('browser-qq', 30000)) {
    for (let i = 0; i < 20; i += 1) {
      await sleep(400);
      if (await debugUp(QQ_DEBUG_PORT)) return { ok: true, launched: false, reused: true };
    }
    return { ok: false, error: '另一个进程刚打开了 QQ 登录窗，但这个调试口没通' };
  }
  noteLaunch('browser-qq');
  ensureDir(QQ_PROFILE);
  let pid = 0;
  try {
    const child = spawn(exe, [
      `--remote-debugging-port=${QQ_DEBUG_PORT}`,
      `--user-data-dir=${QQ_PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
      url || QQ_HOME,
    ], detachOpts(dirname(exe)));
    pid = Number(child.pid) || 0;
    child.unref();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  for (let i = 0; i < 20; i += 1) {
    await sleep(400);
    if (await debugUp(QQ_DEBUG_PORT)) return { ok: true, launched: true, exe, pid };
  }
  return { ok: false, error: '浏览器起来了但调试口没通（可能端口被占）' };
}

/** 打开登录窗口（这一步只是把窗口摆出来，登录动作由用户在窗口里做）。 */
export async function qqOpenLogin() {
  const r = await qqOpenBrowser(QQ_HOME);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, note: '窗口已打开：请在窗口里扫码或手机号登录 QQ 音乐，登录后点「保存登录态」' };
}

/** 从 CDP 读出整站 cookie。 */
async function readCookies() {
  const t = await listTargets(QQ_DEBUG_PORT);
  const pg = t.find((x) => x.type === 'page' && /qq\.com/.test(String(x.url || ''))) || t.find((x) => x.type === 'page');
  if (!pg || !pg.webSocketDebuggerUrl) return { ok: false, error: '窗口里没有 QQ 音乐页面' };
  const r = await cdp(pg.webSocketDebuggerUrl, 'Network.getAllCookies', {}, 10000);
  if (!r.ok) return { ok: false, error: r.error };
  const all = (r.result && r.result.cookies) || [];
  const qq = all.filter((c) => /(^|\.)qq\.com$/.test(String(c.domain || '')));
  const map = {};
  for (const c of qq) map[c.name] = c.value;
  return { ok: true, cookies: map, count: qq.length };
}

/**
 * 续票：从 QQ 登录窗口的 profile 里重读一遍 cookie，把可能已经滚新的 qm_keyst 换掉。
 *
 * 为什么要这一步：qm_keyst 是会话票据，腾讯会滚动刷新，配置里存的那份过一阵就废了。
 * 废了之后服务端按「未登录」处理 —— 会员歌只给 RS02 试听，但免费歌 128k 照样能取，
 * 于是「验活」看不出来（见 qqPreviewRecheck）。
 *
 * opts.allowOpen=false 时只在窗口已经开着的情况下顺手读一次，不主动弹窗。
 */
export async function qqRefreshLogin(cfg, opts = {}) {
  const c = cfg || {};
  const oldUin = qqUin(c);
  const oldKeyst = qqKeyst(c);
  let r = await readCookies();
  if (!r.ok && opts.allowOpen !== false) {
    /* 只读票据，不导航：窗口本来就开着时不要刷页面。 */
    const open = await qqOpenBrowser(QQ_HOME, { nav: false });
    if (open.ok) {
      await sleep(1200);
      r = await readCookies();
    }
  }
  if (!r.ok) return { ok: false, error: r.error };
  const m = r.cookies || {};
  const keyst = str(m.qm_keyst || m.qqmusic_key);
  const uin = str(m.uin);
  if (!uin || !keyst) return { ok: false, error: '窗口里没有登录态（可能已经退出登录）' };
  const patch = {
    qqUin: uin,
    qqKeyst: keyst,
    qqEuIn: str(m.euin || qqEuIn(c)),
    qqGuid: qqGuid(c) || newGuid(),
    qqLoginAt: Date.now(),
  };
  const changed = keyst !== oldKeyst || uin !== oldUin;
  Object.assign(c, patch);
  const saved = qqPersistHook ? Boolean(qqPersistHook(patch)) : false;
  return { ok: true, changed, saved, uin, keystLen: keyst.length, count: r.count };
}

/* ------------------------------------------------------------------ */
/* 关键字段：songmid → vkey → 直链                                      */
/* ------------------------------------------------------------------ */

/**
 * 换直链。cfg 里必须已经有 uin + qm_keyst（登录时存下的那两个）。
 * 返回里 mpv 只吃 url；其余字段留给排查用（出问题时能一眼看出是「没登录」还是「没版权」）。
 */
/**
 * 按 songmid 查官方歌名/歌手/时长（2026-12-06，数据库核对用）。
 * 走 musicu.fcg 的 pf_song_detail_svr，匿名可读，不需要登录。
 * 返回 { ok, source:'qq', songmid, title, artist, durationMs } 或 { ok:false, error }
 */
export async function qqMeta(mid, timeoutMs = 6000) {
  const m = str(mid);
  if (!m) return { ok: false, error: '缺 songmid' };
  const body = {
    comm: { ct: 24, cv: 0, format: 'json' },
    req_1: {
      module: 'music.pf_song_detail_svr',
      method: 'get_song_detail',
      param: { song_mid: m },
    },
  };
  try {
    const r = await fetch(MUSICU, {
      method: 'POST',
      headers: {
        'User-Agent': NET_UA,
        Referer: 'https://y.qq.com/',
        Origin: 'https://y.qq.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    const ti = (j && j.req_1 && j.req_1.data && j.req_1.data.track_info) || null;
    if (!ti || !str(ti.name)) return { ok: false, error: `QQ 详情无数据（${str(j && j.req_1 && j.req_1.code) || '空'}）` };
    return {
      ok: true,
      source: 'qq',
      songmid: m,
      title: str(ti.name),
      artist: (ti.singer || []).map((s) => str(s && s.name)).filter(Boolean).join('/'),
      durationMs: Number(ti.interval) > 0 ? Number(ti.interval) * 1000 : 0,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

export async function qqVkey(cfg, mid, opts = {}) {
  const m = str(mid);
  if (!m) return { ok: false, error: '缺 songmid' };
  const uin = qqUin(cfg);
  const keyst = qqKeyst(cfg);
  if (!uin || !keyst) {
    /* 4.0.29（用户口径）：没登录时 QQ 换不出任何直链（会员档、128k 免费档、试听档都回 invalidq）。
       所以这里如实回 noLogin，同时带上 crossAny —— 上层据此**立刻换源**，让免费歌照样能播。 */
    return {
      ok: false, state: QQ_STATE.noLogin, noLogin: true, needLogin: true, crossAny: true,
      error: qqStateText(QQ_STATE.noLogin),
    };
  }
  const guid = qqGuid(cfg) || newGuid();
  const tier = str(opts.tier || (cfg && cfg.qqTier)) || '320';
  /* 关键：filename 用的是 media_mid（搜索结果 file.media_mid），不是 songmid。
     很多歌两者不同（晴天 songmid=0039MnYb0qxYhV、media_mid=003Qui1q2u1Zho），
     拿 songmid 去拼只会得到一句 fnameHitCache_200 —— 这就是之前 purl 一直空的原因。
     `let`：老搜索接口回退时 mediaMid 是空的，落到试听档后还会按 songmid 补查一次。 */
  let media = str(opts.mediaMid) || m;

  /** 打一次 vkey，返回原始字段。 */
  async function call(filename) {
    /* 续票会就地改 cfg，所以 uin 每次现取 —— 别用闭包里那份旧的。 */
    const u = qqUin(cfg) || uin;
    const body = {
      comm: { uin: u, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' },
      req_0: {
        module: 'vkey.GetVkeyServer',
        method: 'CgiGetVkey',
        param: { filename: [filename], guid, songmid: [m], songtype: [0], uin: u, loginflag: 1, platform: '20' },
      },
    };
    let j = null;
    try {
      const r = await fetch(`${MUSICU}?g_tk=${qqGtk(cfg)}&g_tk_new_20200303=${qqGtk(cfg)}&format=json`, {
        method: 'POST',
        headers: {
          'User-Agent': NET_UA,
          Referer: 'https://y.qq.com/',
          Origin: 'https://y.qq.com',
          'Content-Type': 'application/json',
          Cookie: qqCookieHeader(cfg),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      j = await r.json();
    } catch (e) {
      return { net: true, error: String((e && e.message) || e) };
    }
    const d = (j && j.req_0 && j.req_0.data) || {};
    const info = (d.midurlinfo && d.midurlinfo[0]) || {};
    const sip = (d.sip && d.sip[0]) || '';
    const purl = str(info.purl);
    return {
      code: Number((j && j.req_0 && j.req_0.code) || 0) || Number(j && j.code) || 0,
      uin: str(d.uin),
      msg: str(d.msg),
      filename,
      sip,
      purl,
      vkey: str(info.vkey),
      expiration: Number(d.expiration) || 0,
      payplay: Number(info.payplay) || 0,
      tips: str(info.tips),
      url: purl ? (sip ? `${sip}${purl}` : purl) : '',
    };
  }

  /* 顺序：要的档 → 128k → 试听档。
     实测：免费歌 128k 就是整首（巷口 3712919 字节 = size_128 的 100%）；
     会员歌只有 RS02 这一档给链接，且是 60 秒片段（960887 字节）。 */
  const buildAttempts = () => {
    const list = [];
    const want = QQ_TIERS.find((t) => t.value === tier) || QQ_TIERS[0];
    list.push({ value: want.value, label: want.label, filename: qqFilename(media, want.value) });
    if (want.value !== '128') list.push({ value: '128', label: '128k', filename: qqFilename(media, '128') });
    list.push({ value: 'preview', label: '试听 60 秒', filename: `${QQ_PREVIEW.prefix}${media}${QQ_PREVIEW.ext}` });
    return list;
  };

  /**
   * 4.0.29（用户口径）：「用会员状态判断，没会员别先去取 VIP 链」。
   *
   * 先读本地会员缓存（不发请求）；缓存还没建时补查一次（qqVipInfo 自己带 30 分钟缓存）。
   * 明确不是会员 → 直接从 128k 免费档起手，一个会员档都不打：
   *   · 免费歌 128k 就是整首，照样能放；
   *   · 会员歌反正只给 RS02 试听，先打 320/无损只是白等几百毫秒。
   */
  let vipNow = qqVipLive(cfg);
  if (!vipNow.known) {
    try {
      const r = await qqVipInfo(cfg);
      if (r && r.ok) {
        const endDate = String(r.endDate || '');
        vipNow = {
          known: true,
          live: !r.expired && Boolean(endDate) && endDate >= new Date().toISOString().slice(0, 10),
          endDate,
        };
      }
    } catch { /* 查不出来就按「不知道」处理，还是走原来的档位顺序 */ }
  }
  const freeRoute = vipNow.known && !vipNow.live;
  const buildFreeAttempts = () => ([
    { value: '128', label: '128k', filename: qqFilename(media, '128') },
    { value: 'preview', label: '试听 60 秒', filename: `${QQ_PREVIEW.prefix}${media}${QQ_PREVIEW.ext}` },
  ]);
  const planAttempts = () => (freeRoute ? buildFreeAttempts() : buildAttempts());
  let attempts = planAttempts();
  const routeExtra = { freeRoute, vipEnd: vipNow.endDate || '' };

  /* 一轮 = 要的档 → 128k → 试听档。续票之后要能再跑一轮，所以抽成函数。 */
  let first = null;
  let hit = null;
  let netErr = null;
  async function runAll() {
    hit = null;
    netErr = null;
    for (const a of attempts) {
      const r = await call(a.filename);
      if (r.net) { netErr = r; return; }
      if (!first) first = r;
      if (r.url) { hit = { a, r }; return; }
    }
  }

  const pack = (h, extra = {}) => ({
    ok: true,
    state: QQ_STATE.ok,
    songmid: m,
    mediaMid: media,
    guid,
    tier: h.a.value,
    tierLabel: h.a.label,
    preview: h.a.value === 'preview',
    filename: h.r.filename,
    sip: h.r.sip,
    purl: h.r.purl,
    vkey: h.r.vkey,
    expiration: h.r.expiration,
    url: h.r.url,
    code: h.r.code,
    msg: h.r.msg,
    /* 4.0.34 补充：服务端回执里的 uin —— 登录失效时它会缺省/为 0，用来区分「没版权」还是「登录掉了」。 */
    uin: h.r.uin,
    tried: attempts.map((x) => x.filename),
    ...routeExtra,
    ...extra,
  });

  await runAll();
  if (netErr) return { ok: false, state: QQ_STATE.net, error: netErr.error, guid, songmid: m, mediaMid: media };
  /* 4.0.29：拿到直链（含试听档）= QQ 登录此刻有效，撤掉账号卡上「登录已失效」那条 */
  if (hit && hit.r && hit.r.url) { try { markAuthOk('qq', { touch: false }); } catch { /* 不影响取链 */ } }

  /* 要到档就交差；只有落到试听档才往下自治。 */
  if (hit && hit.a.value !== 'preview') return pack(hit);

  if (hit) {
    /* 第一层：media_mid 缺口。musicu 列表一般带 media_mid，但老记录/老缓存里的条目
       只有 songmid，调用方拿 songmid 拼 filename，服务端命中不了就只回 RS02。
       这里按 songmid 查一次详情把 media_mid 补上，能补出别的值就重取一轮。 */
    let mediaFix = '';
    if (media === m) {
      mediaFix = await qqSongMediaMid(m);
      if (mediaFix && mediaFix !== media) {
        media = mediaFix;
        attempts = planAttempts();
        await runAll();
        if (netErr) {
          return { ok: false, state: QQ_STATE.net, error: netErr.error, guid, songmid: m, mediaMid: media };
        }
        if (hit && hit.a.value !== 'preview') return pack(hit, { mediaFix });
      }
    }
    /* 第二层：还是只有试听 → 核会员。到期就不折腾；没到期（或票据废到查不出来）→ 续票重试。 */
    /* 4.0.29（用户口径）：明确没会员的账号，别再去查会员/续票 —— 会员歌本来就只给这 60 秒。 */
    const recheck = freeRoute
      ? { vip: { ok: true, expired: true, endDate: vipNow.endDate || '', at: 0 }, relogin: null, retried: false, needLogin: false }
      : await qqPreviewRecheck(cfg);
    if (recheck.retried) {
      await runAll();
      if (netErr) {
        return { ok: false, state: QQ_STATE.net, error: netErr.error, guid, songmid: m, mediaMid: media, recheck };
      }
    }
    return pack(hit, { recheck, mediaFix, needLogin: recheck.needLogin === true });
  }

  /* 一条都没换出来：把原因说清楚。
     · uin 空 / msg 带 invalidq → cookie 过期
     · 其余 → 这首没给链接（下架、地区限制、要单独购买） */
  const base = {
    ok: false,
    songmid: m,
    mediaMid: media,
    guid,
    tier,
    filename: first ? first.filename : '',
    sip: (first && first.sip) || '',
    purl: (first && first.purl) || '',
    vkey: (first && first.vkey) || '',
    expiration: (first && first.expiration) || 0,
    code: (first && first.code) || 0,
    msg: (first && first.msg) || '',
    tried: attempts.map((x) => x.filename),
  };
  if (!base.purl && (!first || !first.uin || /invalidq/i.test(base.msg) || base.code === 104009)) {
    /* 2026-12-06（用户口径）：登录失效要带上会员有效期 ——
       会员还写着有效却取不到链，那问题就是登录态掉了，不是没会员。 */
    const h = qqLoginExpiredHint(cfg);
    return { ...base, state: h.state, needLogin: true, vipEnd: h.vipEnd, error: h.text };
  }
  return { ...base, state: QQ_STATE.ok, error: '这首没给直链（没版权、地区限制或要单独购买）' };
}

/**
 * 按 songmid 查详情，只为拿 media_mid。
 * 列表或老记录里没有这个字段时，只能拿 songmid 拼 filename，
 * 服务端命中不了 → 会员歌只回 60 秒试听。这个详情接口匿名可用。
 */
async function qqSongMediaMid(mid) {
  const m = str(mid);
  if (!m) return '';
  try {
    const body = {
      comm: { ct: 24, cv: 0, format: 'json' },
      req_1: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_mid: m, song_type: 0 } },
    };
    const r = await fetch(MUSICU, {
      method: 'POST',
      headers: { 'User-Agent': NET_UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json();
    const ti = ((((j.req_1 || {}).data) || {}).track_info) || {};
    return str((ti.file && (ti.file.media_mid || ti.file.mediaMid)) || ti.strMediaMid);
  } catch {
    return '';
  }
}

/**
 * 2026-12-06（用户口径）：QQ 登录失效时该说什么 —— 带上**历史会员到期日**，
 * 让人一眼看出是「只是登录掉了」还是「会员也没了」。opts.vip 可注入（自测用）。
 */
export function qqLoginExpiredHint(cfg, opts = {}) {
  let v = opts.vip || null;
  if (!v) {
    try { v = qqVipCached(qqUin(cfg || {})); } catch { /* 读不到缓存就按原来的提示 */ }
  }
  const endDate = v && v.ok && v.endDate ? String(v.endDate) : '';
  const live = Boolean(endDate) && v.expired !== true && endDate >= new Date().toISOString().slice(0, 10);
  if (live) {
    markAuthLost('qq', `会员到 ${endDate} 仍有效，cookie 过期或换设备`);
    return {
      state: QQ_STATE.expired,
      needLogin: true,
      vipEnd: endDate,
      live: true,
      text: `QQ 音乐登录已失效（会员到 ${endDate} 仍有效）：cookie 过期或换设备了，重新点「登录并获取」`,
    };
  }
  markAuthLost('qq', 'cookie 过期或换设备');
  return {
    state: QQ_STATE.expired,
    needLogin: true,
    live: false,
    text: qqStateText(QQ_STATE.expired),
  };
}

/**
 * 落到试听档时的自救：先核一次会员有效期。
 *
 * · 会员明确到期（vip.ok && vip.expired）→ 账号本来就只有 60 秒，不做任何多余动作。
 * · 其余（会员还有效，或者票据已经废到连会员都查不出来）→ 认定是 qm_keyst 失效，
 *   从 QQ 登录窗口重读 cookie 续票；票据真换了才重试取链，没换就不折腾。
 *
 * 实测背景：票据失效时会员接口返回 code=1000，而免费歌 128k 匿名也能取到，
 * 所以「验活通过」不能证明票据有效 —— 只能靠这里按会员接口的结果反向判。
 */
let qqRefreshCoolAt = 0;
const QQ_REFRESH_COOL_MS = 60 * 1000;

async function qqPreviewRecheck(cfg) {
  const out = { vip: null, relogin: null, retried: false, needLogin: false };
  try {
    out.vip = await qqVipInfo(cfg, { force: true });
  } catch (e) {
    out.vip = { ok: false, error: String((e && e.message) || e) };
  }
  const vip = out.vip || {};
  if (vip.ok && vip.expired) return out;
  /* 冷却：连点几次歌都掉到试听时，别再反复开窗口。 */
  const now = Date.now();
  if (now < qqRefreshCoolAt) return out;
  qqRefreshCoolAt = now + QQ_REFRESH_COOL_MS;
  /* 用户口径（2026-12-05）：**不许主动弹浏览器**。原来这里 allowOpen:true，
     票据一失效就拉起一个可见的 y.qq.com 窗口——放一次歌弹一次，非常吵。
     现在只在登录窗本来就开着时顺手读 cookie；没开就标记 needLogin，
     由面板给一句文字 + 语音提示，要重新登录由用户自己点。 */
  out.relogin = await qqRefreshLogin(cfg, { allowOpen: false });
  const ok = Boolean(out.relogin && out.relogin.ok && out.relogin.changed);
  out.retried = ok;
  /* 4.0.34：会员接口能读到「未到期」，只说明票据有效，不等于这首有完整版权。
     QQ 对没版权的歌也会给 RS02 的 60 秒试听；这种不能再说成登录失效。 */
  out.needLogin = !ok && !(vip.ok && !vip.expired);
  return out;
}

/** 用「巷口」验一次：免费歌能拿到整首，才说明登录态和取链都通。 */
export async function qqProbe(cfg) {
  const r = await qqVkey(cfg, PROBE.mid, { mediaMid: PROBE.mediaMid, tier: '128' });
  return {
    ok: Boolean(r.ok),
    state: r.state || (r.ok ? QQ_STATE.ok : QQ_STATE.error),
    text: qqStateText(r.state || (r.ok ? QQ_STATE.ok : QQ_STATE.error)),
    song: PROBE.name,
    full: Boolean(r.ok && !r.preview),
    preview: Boolean(r.ok && r.preview),
    detail: r,
  };
}

/**
 * 保存登录态：把窗口里读到的 cookie 写进配置，并当场验活（验不过不落盘）。
 */
export async function qqFetchLogin(ctx, cfg, opts = {}) {
  const waitMs = Math.min(Math.max(Number(opts.waitMs) || 20000, 3000), 120000);
  const open = await qqOpenBrowser(QQ_HOME);
  if (!open.ok) return { ok: false, error: open.error };
  const deadline = Date.now() + waitMs;
  let got = null;
  while (Date.now() < deadline) {
    const r = await readCookies();
    if (r.ok) {
      const m = r.cookies || {};
      if (m.qm_keyst && m.uin) { got = m; break; }
    }
    await sleep(1500);
  }
  if (!got) {
    return {
      ok: false,
      state: QQ_STATE.noLogin,
      error: '窗口里还没读到登录态',
      hint: '请在刚打开的窗口里完成登录（扫码或手机号），登录成功后点「保存登录态」',
    };
  }
  const patch = {
    qqUin: str(got.uin),
    qqKeyst: str(got.qm_keyst || got.qqmusic_key),
    qqEuIn: str(got.euin || ''),
    qqGuid: qqGuid(cfg) || newGuid(),
    qqLoginAt: Date.now(),
  };
  const trial = { ...(cfg || {}), ...patch };
  const probe = await qqProbe(trial);
  if (probe.ok) {
    persist(ctx, cfg, patch);
    Object.assign(cfg || {}, patch);
    /* 4.0.29：验活通过 = 登录又通了，把账号卡上的「登录已失效」撤掉 */
    try { markAuthOk('qq'); } catch { /* 不影响登录 */ }
    /* 4.0.29（用户口径）：登录成功时自动把会员到期日刷新一次（不登录就不动缓存）。 */
    try { await qqVipInfo(trial, { force: true }); } catch { /* 查不到就用旧缓存 */ }
  }
  return {
    ok: probe.ok,
    saved: probe.ok,
    state: probe.state,
    text: probe.text,
    uin: patch.qqUin,
    keystLen: patch.qqKeyst.length,
    guid: patch.qqGuid,
    probe,
    error: probe.ok ? '' : `读到 cookie 了，但换直链没通过：${probe.text}`,
  };
}

export function qqClear(ctx, cfg) {
  const patch = { qqUin: '', qqKeyst: '', qqEuIn: '', qqLoginAt: 0 };
  persist(ctx, cfg, patch);
  Object.assign(cfg || {}, patch);
  try { markAuthOk('qq'); } catch { /* 清掉登录态顺带撤标记 */ }
  return { ok: true, cleared: true };
}

/* ------------------------------------------------------------------ */
/* 会员有效期（0.2.70）                                                */
/*                                                                     */
/* 0.2.68 那会儿的结论是「取不到」—— 试的那些 GetVipInfo / GetVipUserInfo /  */
/* fcg_v8_userinfo 全被拒（40000 / 500003）。0.2.70 在 VIP 门户页的网络面板   */
/* 里看到它自己发的这条，才是真接口：                                     */
/*   POST musicu.fcg  { vip: { module:'userInfo.VipQueryServer',         */
/*                            method:'SRFVipQuery_V2',                   */
/*                            param:{ uin_list:[uin] } } }               */
/* 回来 data.infoMap[uin].sOverDateTime = 「2026-12-02 00:00:00」，         */
/* iCurLevel / iSuperVip / iYearFlag 也在同一个对象里。                    */
/* 只要 cookie（qm_keyst）没过期，就不用开浏览器。                          */
/* ------------------------------------------------------------------ */

const QQ_VIP_FILE = join(DATA_DIR, 'qq-vip.json');
const QQ_VIP_TTL_MS = 30 * 60 * 1000;

function readVipCache() {
  try { return JSON.parse(readFileSync(QQ_VIP_FILE, 'utf8')); } catch { return null; }
}

/** 面板第一屏用：只读本地缓存，不发请求（取不到就返回 null）。 */
export function qqVipCached(uin) {
  const c = readVipCache();
  if (!c || !c.ok) return null;
  if (uin && String(c.uin) !== String(uin)) return null;
  return c;
}

/**
 * 4.0.29（用户口径「用 QQ 会员判断，没会员只走免费链」）：
 * 只读本地会员缓存，不发请求 —— 播放链路要在**开头**就知道该不该去碰 VIP 档。
 * 返回 { known, live, endDate }：known=false 表示还没查过（不能当成没会员）。
 */
export function qqVipLive(cfg) {
  let v = null;
  try { v = qqVipCached(qqUin(cfg || {})); } catch { v = null; }
  if (!v || !v.ok) return { known: false, live: false, endDate: '' };
  const endDate = String(v.endDate || '');
  const live = Boolean(endDate) && v.expired !== true
    && endDate >= new Date().toISOString().slice(0, 10);
  return { known: true, live, endDate };
}

/**
 * 查 QQ 音乐会员有效期。
 * 返回 { ok, uin, endAt:'2026-12-02 00:00:00', endDate:'2026-12-02', expired, level, superVip, yearVip, startAt, at }
 * 会员到期是按天算的：sOverDateTime 就是那天 00:00:00，也就是「最后一天是前一天」。
 */
export async function qqVipInfo(cfg, opts = {}) {
  const c = cfg || {};
  const uin = qqUin(c);
  const keyst = qqKeyst(c);
  if (!uin || !keyst) return { ok: false, error: '还没登录 QQ 音乐（先在卡片里登录一次）' };

  const hit = readVipCache();
  if (!opts.force && hit && hit.ok && String(hit.uin) === String(uin)
    && Date.now() - (Number(hit.at) || 0) < QQ_VIP_TTL_MS) {
    return hit;
  }

  const body = {
    comm: { ct: 24, cv: 0, format: 'json', uin, platform: 'yqq.json' },
    vip: {
      module: 'userInfo.VipQueryServer',
      method: 'SRFVipQuery_V2',
      param: { uin_list: [uin] },
    },
  };
  let j = null;
  try {
    const r = await fetch(MUSICU, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Referer: 'https://y.qq.com/',
        'User-Agent': NET_UA,
        Cookie: qqCookieHeader(c),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    j = await r.json();
  } catch (e) {
    return { ok: false, error: `查会员信息失败：${String((e && e.message) || e)}` };
  }

  const info = j && j.vip && j.vip.data && j.vip.data.infoMap
    ? (j.vip.data.infoMap[String(uin)] || Object.values(j.vip.data.infoMap)[0])
    : null;
  if (!info) {
    const code = (j && j.vip && j.vip.code) || (j && j.code) || '';
    return { ok: false, error: `会员接口没给数据（code=${code}），登录态可能过期了` };
  }

  /* sOverDate 平时是空的，到期时刻只在 sOverDateTime 里；两个都读，谁有算谁。 */
  const endAt = str(info.sOverDateTime) || str(info.sOverDate);
  const endDate = endAt.slice(0, 10);
  const endMs = endAt ? Date.parse(endAt.replace(' ', 'T')) : 0;
  const rec = {
    ok: true,
    at: Date.now(),
    uin,
    endAt,
    endDate,
    expired: Boolean(endMs) ? endMs <= Date.now() : true,
    startAt: str(info.sStartDateTime),
    level: Number(info.iCurLevel) || 0,
    vipFlag: Number(info.iVipFlag) || 0,
    superVip: Number(info.iSuperVip) || 0,
    yearVip: Number(info.iYearFlag) || 0,
    superEndAt: str(info.superEndTime),
    canRenew: Number(info.canRenew) || 0,
    payWay: Number(info.iPayWay) || 0,
  };
  try {
    ensureDir(DATA_DIR);
    writeFileSync(QQ_VIP_FILE, JSON.stringify(rec), 'utf8');
  } catch { /* 写不了不影响本次 */ }
  return rec;
}

/* ------------------------------------------------------------------ */
/* 卡片第一屏                                                          */
/* ------------------------------------------------------------------ */

export function qqSnapshot(cfg) {
  const c = cfg || {};
  const keyst = qqKeyst(c);
  const uin = qqUin(c);
  const has = Boolean(keyst && uin);
  const state = has ? QQ_STATE.ok : QQ_STATE.noLogin;
  return {
    ok: true,
    state,
    /* 有 cookie ≠ 现在还能用：这里只报「存着」，能不能取链要按「验一次」。 */
    stateText: has
      ? '登录态已保存：点「验一次」看还能不能换出直链'
      : qqStateText(state),
    ready: has,
    uin,
    keystSet: Boolean(keyst),
    keystTail: keyst ? keyst.slice(-6) : '',
    euin: qqEuIn(c),
    guid: qqGuid(c),
    at: Number(c.qqLoginAt) || 0,
    tier: str(c.qqTier) || '320',
    tiers: QQ_TIERS.map((t) => ({ value: t.value, label: t.label })),
    installed: Boolean(qqExe()),
    exe: qqExe(),
    clientUin: qqClientUin(),
    port: QQ_DEBUG_PORT,
    profile: QQ_PROFILE,
    browser: BROWSERS.find((p) => existsSync(p)) || '',
    mpv: Boolean(existsSync(mpvExe())),
    mpvPath: mpvExe(),
    /* 0.2.70：会员到期（只读缓存，面板收起时也要能一眼看到；真去查走 qqVip 命令）。 */
    vip: has ? qqVipCached(uin) : null,
    /* 4.0.29（用户口径）：放歌时被服务端拒过登录态 —— 账号卡那一行要挂「登录已失效」 */
    loginLost: Boolean(authLostOf('qq')),
    /* 最近一次验活/登录成功的时间；没有就退回「保存登录态那天验过的时间」 */
    loginOkAt: authOkAt('qq') || (has ? (Number(c.qqLoginAt) || 0) : 0),
  };
}

/* ------------------------------------------------------------------ */
/* 搜索：歌名 → songmid + 展示字段                                      */
/* ------------------------------------------------------------------ */

/* 0.2.89（2026-12-01 现场）：搜「周杰伦」QQ 栏空白、点了也只有「没搜到，点这里重试」。
   根因不在面板：老的 client_search_cp 接口整条返 500（实测 3 次全是 5.1s + HTTP 500），
   四家并行的这一栏必然空。现在只走 musicu.fcg 的 SearchCgiService（够用：匿名 GET 也能搜，
   实测 ~200ms；带 uin + authst 就是登录态），new_json 结构，media_mid / pay.pay_play 都在，
   点歌不用再补搜。老的 soso 公共口已整条删除，不再兜底。 */
function mapMusicu(s) {
  const pay = s.pay || {};
  return {
    songid: String(s.id || s.songid || ''),
    songmid: str(s.mid || s.songmid),
    mediaMid: str((s.file && (s.file.media_mid || s.file.mediaMid)) || s.strMediaMid),
    name: str(s.name || s.title || s.songname),
    singer: (s.singer || []).map((x) => str(x && x.name ? x.name : x)).filter(Boolean).join(' / '),
    album: str((s.album && (s.album.name || s.album.title)) || s.albumname || ''),
    duration: Number(s.interval) || 0,
    needPay: Number(pay.pay_play != null ? pay.pay_play : pay.payplay) === 1,
    payplay: Number(pay.pay_play != null ? pay.pay_play : pay.payplay) || 0,
    /* 封面靠专辑 mid 拼：https://y.qq.com/music/photo_new/T002R300x300M000<albumMid>.jpg */
    albumMid: str((s.album && (s.album.mid || s.album.albumMid)) || s.albummid || ''),
  };
}

async function musicuOnce(kw, page, n, uin, authst) {
  /* 2026-12-14 实测：老的公共口 c.y.qq.com/soso/* 全挂（三条路径都 HTTP 500，返空），
     而 musicu 的 SearchCgiService **不带凭据也能搜**（ct:11 + cv:1003006，10 条/45507 总量）。
     空 uin/authst 不能塞进 comm（塞了会回 code 2001），所以有凭据才带。 */
  const comm = { ct: 11, cv: '1003006', v: '1003006', format: 'json' };
  if (str(uin)) { comm.uin = str(uin); comm.qq = str(uin); }
  if (str(authst)) comm.authst = str(authst);
  const payload = {
    comm,
    req_1: { module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop', param: { query: kw, num_per_page: n, page_num: page, search_type: 0 } },
  };
  /* 没凭据只能走 GET：同一份 body 用 POST 发会回 code 2001（实测）。 */
  const anon = !str(uin);
  const res = anon
    ? await fetch(`${MUSICU}?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`, {
      headers: { 'User-Agent': NET_UA, Referer: 'https://y.qq.com/' },
      signal: AbortSignal.timeout(8000),
    })
    : await fetch(MUSICU, {
      method: 'POST',
      headers: { 'User-Agent': NET_UA, Referer: 'https://y.qq.com/', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
  if (!res.ok) throw new Error(`搜索接口 HTTP ${res.status}`);
  const j = await res.json();
  const code = Number(j && j.req_1 && j.req_1.code);
  if (code !== 0) throw new Error(`搜索接口 code ${code}`);
  const d = (j.req_1 && j.req_1.data) || {};
  const song = (d.body && d.body.song) || {};
  const list = (song.list || []).map(mapMusicu).filter((x) => x.songmid);
  return { total: Number(d.meta && d.meta.estimate_sum) || list.length, list };
}

/* 2026-12-14：只留 musicu 一条链路（老的 soso 公共口已删）。
   QQ 对匿名请求有随机风控（同一份请求间或回 code 2001），所以空结果就换个间隔重试两次。 */
async function searchMusicu(kw, page, n, uin, authst) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const r = await musicuOnce(kw, page, n, uin, authst);
      if (r.list.length || attempt === 3) return r;
    } catch (e) {
      lastErr = e;
      if (attempt === 3) break;
    }
    await new Promise((x) => setTimeout(x, attempt === 1 ? 400 : 1200));
  }
  if (lastErr) throw lastErr;
  return { total: 0, list: [] };
}

export async function qqSearch(keyword, opts = {}) {
  const kw = str(keyword).slice(0, 60);
  if (!kw) return { ok: false, error: '先填歌名再搜' };
  const page = Math.max(1, Number(opts.page) || 1);
  const n = Math.min(Math.max(Number(opts.pagesize) || 10, 1), 60);
  const uin = str(opts.uin || opts.qqUin);
  const authst = str(opts.keyst || opts.qqKeyst);

  /* 只走 musicu（有凭据走登录态，没凭据匿名 GET）；老的 soso 公共口已删。 */
  try {
    const r = await searchMusicu(kw, page, n, uin, authst);
    if (r.list.length) return { ok: true, keyword: kw, page, total: r.total, list: r.list };
    return { ok: false, error: '没搜到（QQ 侧可能刚好风控，稍后再试）', keyword: kw, page, total: r.total, list: [] };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ------------------------------------------------------------------ */
/* 客户端命令行（MPV 不通时的兜底；也用于暂停/下一首）                   */
/* ------------------------------------------------------------------ */

export function qqPlayArgs(songid) {
  const id = Number(songid);
  if (!Number.isFinite(id) || id <= 0) return '';
  return `cmd_count==1&&id_0==${id}&&songtype_0==0`;
}

export function qqPlay(songid) {
  const exe = qqExe(true);
  if (!exe) return { ok: false, error: '没找到 QQ 音乐（QQMusic.exe）' };
  const arg = qqPlayArgs(songid);
  if (!arg) return { ok: false, error: 'songid 不对' };
  try {
    const child = spawn(exe, ['/playbysongid', arg], detachOpts(dirname(exe)));
    child.unref();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  return { ok: true, songid: String(Number(songid)), arg };
}

export function qqControl(action) {
  const exe = qqExe(true);
  if (!exe) return { ok: false, error: '没找到 QQ 音乐' };
  const map = { pause: ['/playcontrol', 'pause'], resume: ['/playcontrol', 'play'], next: ['/playcontrol', 'next'], prev: ['/playcontrol', 'prev'], stop: ['/stopplay'] };
  const args = map[str(action).toLowerCase()];
  if (!args) return { ok: false, error: `不认识的动作：${action}` };
  try {
    const child = spawn(exe, args, detachOpts(dirname(exe)));
    child.unref();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  return { ok: true, action: str(action).toLowerCase() };
}

