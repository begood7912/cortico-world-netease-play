/**
 * 「酷狗」页签的后端（0.1.32）。
 *
 * 这一页只做一件事：**从本机浏览器的登录态里把 userid / token 取出来存好**。
 *
 * 为什么不能自己算：酷狗网页的每个播放请求都带 `userid` + `token` 两个账号级参数，
 * token 由服务端签发、长期有效（实测退登、重登都不吊销，只会另发一个新的）。
 * 换到播放链上还要再算一个 `signature = md5(secret + 排列后的参数串 + secret)`，
 * 这一步是纯本地计算，密钥从前端 infSign.min.js 里能拿到 —— 所以只要拿到 token，
 * 后面取直链、交给 mpv 播放全都不需要浏览器了。
 *
 * 取 token 的办法：用**独立 profile** 启动 Edge/Chrome，带 `--remote-debugging-port`，
 * 打开酷狗歌曲页，再从页面自己的 `performance` 资源列表里读它发出的
 * `play/songinfo` 请求 URL，正则抠出 userid/token/mid/dfid。
 * 不读 cookie、不读 localStorage —— 只读页面自己公开发出去的请求地址。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync, rmSync, copyFileSync, readdirSync, readFileSync, writeFileSync, mkdirSync, accessSync, constants } from 'node:fs';
import { join, dirname } from 'node:path';
import { DATA_DIR, ensureDir } from './store.js';
import { detachOpts, childEnv } from './detach.js';
import { launchRecent, noteLaunch } from './launchgate.js';
import { kugouLocate } from './kugoulocate.js';
import { markAuthLost, markAuthOk, authLostOf, authOkAt } from './authlost.js';

export const KUGOU_DEBUG_PORT = 9223;

/* 4.0.29（用户口径）：酷狗 token 有效期基本是 24 小时整（每天都要重新登录一次）。
   过了这一天，取链必然被 30020 拒 —— 所以按「取到 token 的时间」先行判定，不必等失败。 */
export const KUGOU_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
/* profile 放 %LOCALAPPDATA%，不放 data\ —— 那是要打包备份的目录，浏览器缓存动辄一百多 MB。 */
export const KUGOU_PROFILE = join(
  process.env.LOCALAPPDATA || DATA_DIR,
  'netease-play',
  'kugou-profile',
);
const HOME_URL = 'https://www.kugou.com/';
/** 取 token 时打开的歌曲页：这页会自己发 play/songinfo，且 hash 正好是验活用的那条。 */
const SONG_URL = 'https://www.kugou.com/mixsong/14qm6jcf.html';
/** 拿这条歌（晴天 Live）验 token 是否真能用：能拿到 play_url 就算通。 */
const PROBE = { hash: 'EB2CD30DD7258994F008E6DBDCE79024', album: '2996504' };
const SIGN_SECRET = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function md5(s) {
  return createHash('md5').update(String(s), 'utf8').digest('hex');
}

function findBrowser() {
  for (const p of BROWSERS) if (existsSync(p)) return p;
  return '';
}

/** 跟 cloudpanel.js 同一套：宿主有 ctx.persist 就用它写回 config，没有就退回改对象。 */
function persist(ctx, cfg, patch) {
  const p = ctx && typeof ctx.persist === 'function' ? ctx.persist : null;
  if (p) { p(patch); return true; }
  Object.assign(cfg || {}, patch);
  return false;
}

const str = (v) => String(v == null ? '' : v).trim();

export function kugouToken(cfg) {
  return str(cfg && cfg.kugouToken);
}

export function kugouUserid(cfg) {
  return str(cfg && cfg.kugouUserid);
}

/** 陪听世界启动时把宿主 persist 挂进来，自动刷新 token 时才能真正写回配置。 */
let kugouPersistHook = null;
export function setKugouPersist(fn) {
  kugouPersistHook = typeof fn === 'function' ? fn : null;
}

/* ------------------------------------------------------------------ */
/* 0.2.59：登录态四态。30020 单看分不出「没登录」和「登录失效」，          */
/* 会员过期更是不报错（err_code=0 + is_free_part=1 + 128k 试听），        */
/* 所以统一由一次探针定态，文案直接告诉用户下一步做什么。                  */
/* ------------------------------------------------------------------ */

export const KUGOU_STATE = {
  ok: 'ok',
  vipExpired: 'vip-expired',
  loginExpired: 'login-expired',
  noLogin: 'no-login',
  error: 'error',
  net: 'net',
  unknown: 'unknown',
  // 0.2.59：30010 = 这一档音质在酷狗已经没有资源（返回 data:[]），高品/无损常见。
  unavailable: 'unavailable',
  // 0.2.59：err_code=0 但 play_url 是空串 —— 会员过期/付费歌，连试听都不给。
  needVip: 'need-vip',
  // 0.2.60：会员确认有效、但这首歌是付费数字专辑/单曲（要单独买）—— 跟会员无关。
  paid: 'paid',
  // 0.2.60：没直链，而且会员状态没查成（网络/探针失败）—— 不硬说「会员过期」。
  noLink: 'no-link',
};

/** 一句话说清「现在什么状态、你要做什么」。 */
export const KUGOU_STATE_TEXT = {
  ok: '酷狗登录正常，会员有效',
  'vip-expired': '酷狗会员已过期：目前只能取到 128k 试听片段（约 30 秒），续费后自动恢复，不用重新登录',
  'login-expired': '酷狗登录已失效：请重新扫码登录（设置 → 酷狗账号 → 登录并获取 ID）',
  'no-login': '还没登录酷狗：请先扫码登录（设置 → 酷狗账号 → 登录并获取 ID）',
  error: '酷狗接口返回异常，稍后重试',
  net: '连不上酷狗接口：检查网络或代理后重试',
  unknown: '已保存 token，还没验证：点「登录并获取 ID」验一次',
  unavailable: '酷狗没有这首歌的可播资源（可能已下架或没版权）：换一首，或在设置里换回网易云音源',
  'need-vip': '酷狗会员已过期：这首歌连试听都不给（会员/付费专享），续费后自动恢复；先换一首，或在设置里换回网易云音源',
  paid: '这首在酷狗要单独购买（付费数字专辑/单曲），会员也放不了：换一首，或在设置里换回网易云音源',
  'no-link': '酷狗没给这首歌直链（可能是付费专享，会员状态也没查成）：换一首，或在设置里换回网易云音源',
};

export function kugouStateText(state) {
  return KUGOU_STATE_TEXT[state] || KUGOU_STATE_TEXT.error;
}

/** 最近一次探针结果（卡片和失败提示共用，避免每屏都打一次接口）。 */
let kugouLastProbe = null;
export function kugouLastState() {
  return kugouLastProbe;
}

/**
 * 0.2.60：探针有有效期。以前探过一次就一直用那个结论 —— 用户续了会员，
 * 卡片上还挂着「会员已过期」，只能靠「登录并获取 ID」或重启才刷新。
 * 5 分钟内复用，过期就重打一次 songinfo（约 600ms）。
 */
export const PROBE_TTL_MS = 5 * 60 * 1000;

/** 只给测试用：清掉探针缓存，让下一次 ensure 一定真打接口。 */
export function _resetKugouProbe() { kugouLastProbe = null; }

export async function kugouEnsureProbe(cfg, maxAgeMs = PROBE_TTL_MS) {
  const p = kugouLastProbe;
  if (p && Number(p.at) && Date.now() - Number(p.at) < maxAgeMs) return p;
  return kugouProbeToken(cfg);
}

/**
 * 0.2.60：拿「真放出来的结果」当证据回写探针缓存 —— 不服的话以接口探针为准。
 * 只认两种硬证据：
 *   · 拿到 320k/无损且不是试听 → 会员有效（没会员不可能给 320k）；
 *   · is_free_part>0 → 会员过期（只给试听）。
 * 128k 且 free=0 什么都不说明（普通歌本来就给 128k），不动缓存。
 */
export function noteKugouEvidence({ bitrate, freePart } = {}) {
  const br = Number(bitrate) || 0;
  const fp = Number(freePart) || 0;
  if (fp > 0) {
    kugouLastProbe = { state: KUGOU_STATE.vipExpired, at: Date.now(), errCode: 0, bitrate: br, isFreePart: fp };
    return kugouStateText(KUGOU_STATE.vipExpired);
  }
  if (br >= 320) {
    kugouLastProbe = { state: KUGOU_STATE.ok, at: Date.now(), errCode: 0, bitrate: br, isFreePart: 0 };
    return kugouStateText(KUGOU_STATE.ok);
  }
  return '';
}

/** 页面第一屏要的全部信息。token 只回尾号，不把明文送到前端去。 */
export function kugouSnapshot(cfg) {
  const c = cfg || {};
  const token = kugouToken(c);
  const has = Boolean(token && kugouUserid(c));
  const probe = kugouLastProbe;
  const state = probe && probe.state ? probe.state : (has ? KUGOU_STATE.unknown : KUGOU_STATE.noLogin);
  return {
    ok: true,
    state,
    stateText: kugouStateText(state),
    probedAt: Number(probe && probe.at) || 0,
    ready: has,
    userid: kugouUserid(c),
    tokenSet: Boolean(token),
    tokenTail: token ? token.slice(-6) : '',
    mid: str(c.kugouMid),
    dfid: str(c.kugouDfid),
    at: Number(c.kugouTokenAt) || 0,
    port: KUGOU_DEBUG_PORT,
    profile: KUGOU_PROFILE,
    browser: findBrowser(),
    mpv: Boolean(existsSync(mpvExe())),
    mpvPath: mpvExe(),
    /* 4.0.37（2026-12-21 用户口径）：酷狗客户端路径也搬进这张卡最下面，要能回显。
       设置项 kugouExe 优先；没填就走 kugoulocate（注册表 AppPath/KuGou8 → 各盘 Program Files）。 */
    clientPath: kugouLocate({ manual: str(c.kugouExe) }).path,
    clientManual: str(c.kugouExe),
    /* 0.2.70：会员到期日（缓存里那份；没缓存就先空着，卡片上会写「点一下查」）。 */
    vip: has ? kugouVipCached(kugouUserid(c)) : null,
    vipReady: Boolean(str(c.kugouPwd)),
    /* 4.0.29（用户口径）：放歌时被判登录失效 —— 账号卡那一行要在会员日期后面说出来 */
    loginLost: Boolean(authLostOf('kugou')),
    /* 4.0.29（用户口径）：酷狗 token 基本是 24 小时整，到期就得重新登录。
       这里按「取到 token 的时间」先行判断，超过 24 小时就先标出来，不用等放歌被 30020 拒。 */
    loginStale: Boolean(has && Number(c.kugouTokenAt) > 0
      && Date.now() - Number(c.kugouTokenAt) >= KUGOU_TOKEN_TTL_MS),
    tokenAgeMs: has && Number(c.kugouTokenAt) > 0 ? Date.now() - Number(c.kugouTokenAt) : 0,
    /* 最近一次验活/取链成功的时间；没有就退回「存 token 那天验过的时间」 */
    loginOkAt: authOkAt('kugou') || (has ? (Number(c.kugouTokenAt) || 0) : 0),
  };
}

/* ------------------------------------------------------------------ */
/* 会员有效期（0.2.70）                                                */
/*                                                                     */
/* 酷狗 VIP 官网登录后右上角就写着「【会员到期日】2026-12-01」，那行字是    */
/* 这个接口给的：                                                       */
/*   GET https://vip.kugou.com/recharge/roleinfo                       */
/*   Cookie: kg_mid=..; kg_dfid=..; KuGoo=KugooID=<userid>&KugooPwd=<..> */
/* 注意鉴权靠 **KugooPwd**（登录时下发的 32 位大写十六进制），不是        */
/* songinfo 那个 token —— 实测把 KugooPwd 换掉直接 errno=105。           */
/* 所以取 token 的时候顺手把这串 cookie 一起读回来存进配置。               */
/* 回来的字段：vipEndTime '2026-12-01'（VIP 到期日）、                    */
/* rawVipEndTime '2026-12-01 23:59:49'（当天最后一秒）、                  */
/* musicEndTime（音乐包到期日）、vipRemains / isExpiredMember。            */
/* ------------------------------------------------------------------ */

const KG_VIP_FILE = join(DATA_DIR, 'kugou-vip.json');
const KG_VIP_TTL_MS = 30 * 60 * 1000;

function readKgVipCache() {
  try { return JSON.parse(readFileSync(KG_VIP_FILE, 'utf8')); } catch { return null; }
}

/** 面板第一屏用：只读本地缓存，不发请求。 */
export function kugouVipCached(userid) {
  const c = readKgVipCache();
  if (!c || !c.ok) return null;
  if (userid && String(c.userid) !== String(userid)) return null;
  return c;
}

export function kugouVipCookie(cfg) {
  const c = cfg || {};
  const userid = kugouUserid(c);
  const pwd = str(c.kugouPwd);
  if (!userid || !pwd) return '';
  const parts = [];
  if (str(c.kugouMid)) parts.push(`kg_mid=${str(c.kugouMid)}`);
  if (str(c.kugouDfid)) parts.push(`kg_dfid=${str(c.kugouDfid)}`);
  parts.push(`KuGoo=KugooID=${userid}&KugooPwd=${pwd}`);
  return parts.join('; ');
}

/** 配置里没 KugooPwd 时，去 9223 那个登录窗口现读一次（窗口开着才有效，关着就当没有）。 */
async function harvestKugouPwd() {
  if (!(await debugUp(KUGOU_DEBUG_PORT))) return '';
  const targets = await listTargets(KUGOU_DEBUG_PORT);
  const page = (targets || []).find((t) => t && t.webSocketDebuggerUrl && /kugou\.com/.test(String(t.url || '')));
  if (!page) return '';
  const r = await evalInPage(page.webSocketDebuggerUrl, 'document.cookie', 4000);
  const m = (r && r.ok) ? /KugooPwd=([0-9A-Fa-f]{32})/.exec(String(r.value || '')) : null;
  return m ? m[1].toUpperCase() : '';
}

/**
 * 查酷狗会员到期日。
 * 返回 { ok, userid, endDate:'2026-12-01', endAt:'2026-12-01 23:59:49', musicEndDate, expired, role, at }
 */
export async function kugouVipInfo(cfg, opts = {}) {
  const c = cfg || {};
  const userid = kugouUserid(c);
  if (!userid) return { ok: false, error: '还没取到酷狗 ID（先在卡片里点「登录并获取 ID」）' };
  /* 0.2.70：配置里没凭据就去登录窗口现读一次，省得为了看个到期日再点一遍按钮；
     读到了顺手存进配置（下次窗口关着也能查）。 */
  if (!str(c.kugouPwd)) {
    const got = await harvestKugouPwd();
    if (got) {
      persist(opts.ctx, c, { kugouPwd: got });
      c.kugouPwd = got;
    }
  }
  const cookie = kugouVipCookie(c);
  if (!cookie) return { ok: false, error: '没有酷狗会员查询用的登录凭据 —— 再点一次「登录并获取 ID」就会补上' };

  const hit = readKgVipCache();
  if (!opts.force && hit && hit.ok && String(hit.userid) === String(userid)
    && Date.now() - (Number(hit.at) || 0) < KG_VIP_TTL_MS) {
    return hit;
  }

  let j = null;
  try {
    const r = await fetch(`https://vip.kugou.com/recharge/roleinfo?n=${Math.random()}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
        Referer: 'https://vip.kugou.com/',
        Cookie: cookie,
      },
      signal: AbortSignal.timeout(10000),
    });
    j = await r.json();
  } catch (e) {
    return { ok: false, error: `查会员信息失败：${String((e && e.message) || e)}` };
  }
  if (!j || Number(j.errno) !== 0) {
    return {
      ok: false,
      error: `会员接口拒绝了（errno=${(j && j.errno) || '?'}）—— 浏览器里重新登录一次再取 ID`,
    };
  }

  const endDate = str(j.vipEndTime);
  const rec = {
    ok: true,
    at: Date.now(),
    userid,
    endDate,
    endAt: str(j.rawVipEndTime) || endDate,
    musicEndDate: str(j.musicEndTime),
    expired: Boolean(j.isExpiredMember) || (endDate ? endDate < new Date().toISOString().slice(0, 10) : true),
    remains: Number(j.vipRemains) || 0,
    role: Number(j.role) || 0,
    userType: Number(j.user_type) || 0,
    svipEndAt: str(j.su_vip_end_time),
  };
  try {
    ensureDir(DATA_DIR);
    writeFileSync(KG_VIP_FILE, JSON.stringify(rec), 'utf8');
  } catch { /* 写不了不影响本次 */ }
  return rec;
}

/** 拼酷狗签名：参数按键名升序、`k=v` 直接空串连接，再前后各加一次密钥。 */export function kugouSign(params) {
  const raw = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('');
  return md5(`${SIGN_SECRET}${raw}${SIGN_SECRET}`);
}

/**
 * 用当前 token 真打一次 songinfo，确认这枚 token 还能用，并顺手定出四态。
 * 返回 { ok, state, text, errCode, bitrate, isFreePart }。失败不抛。
 */
export async function kugouProbeToken(cfg, timeoutMs = 8000) {
  const userId = kugouUserid(cfg);
  const token = kugouToken(cfg);
  if (!userId || !token) {
    kugouLastProbe = { state: KUGOU_STATE.noLogin, at: Date.now() };
    return { ok: false, state: KUGOU_STATE.noLogin, text: kugouStateText(KUGOU_STATE.noLogin), reason: 'no-token' };
  }
  const p = {
    srcappid: '2919',
    clientver: '20000',
    clienttime: String(Date.now()),
    mid: str(cfg && cfg.kugouMid),
    uuid: str(cfg && cfg.kugouMid),
    dfid: str(cfg && cfg.kugouDfid),
    appid: '1014',
    platid: '4',
    hash: PROBE.hash,
    album_id: PROBE.album,
    token,
    userid: userId,
  };
  p.signature = kugouSign(p);
  const qs = Object.keys(p)
    .map((k) => `${k}=${encodeURIComponent(p[k])}`)
    .join('&');
  try {
    const r = await fetch(`https://wwwapi.kugou.com/play/songinfo?${qs}`, {
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    const d = (j && j.data) || {};
    const errCode = Number(j && j.err_code) || 0;
    const bitrate = Number(d.bitrate) || 0;
    const isFreePart = Number(d.is_free_part) || 0;
    // 30020 = 登录态被拒（没登录、token 过期、假 token 都报这个码）；
    // err_code=0 但有直链且 is_free_part=1 = 登录没问题、只是没会员，只给 128k 试听。
    let state;
    if (errCode === 0 && d.play_url) state = isFreePart ? KUGOU_STATE.vipExpired : KUGOU_STATE.ok;
    else if (errCode === 30020) state = KUGOU_STATE.loginExpired;
    else state = KUGOU_STATE.error;
    kugouLastProbe = { state, at: Date.now(), errCode, bitrate, isFreePart };
    /* 4.0.29：验活本身就是判一次登录态 —— 通了撤标记，30020 就挂标记 */
    try {
      if (state === KUGOU_STATE.ok || state === KUGOU_STATE.vipExpired) markAuthOk('kugou');
      else if (state === KUGOU_STATE.loginExpired) markAuthLost('kugou', '验活 30020，登录态被拒');
    } catch { /* 标记写不进去不影响验活 */ }
    return {
      // ok 只表示「登录本身是通的」，会员过期也算通，取链层再按 freePart 决定说什么。
      ok: state === KUGOU_STATE.ok || state === KUGOU_STATE.vipExpired,
      state,
      text: kugouStateText(state),
      errCode,
      bitrate,
      isFreePart,
    };
  } catch (e) {
    kugouLastProbe = { state: KUGOU_STATE.net, at: Date.now() };
    return { ok: false, state: KUGOU_STATE.net, text: kugouStateText(KUGOU_STATE.net), reason: 'net', error: String((e && e.message) || e) };
  }
}

/* ------------------------------------------------------------------ */
/* 自动续登录态：播放取链碰到 30020 时，先用现有浏览器登录态重取一次 token。 */
/* ------------------------------------------------------------------ */

let kugouAutoRefreshPromise = null;
let kugouAutoRefreshFailUntil = 0;
let kugouAutoRefreshLastFail = null;

/**
 * 自动刷新一次酷狗 token。
 * - 成功：新 token 已验活并写回配置，返回 { ok:true }；
 * - 失败：返回 { ok:false, needLogin, error }，并在 15 分钟内不再重复开浏览器。
 */
export async function kugouAutoRefresh(cfg, opts = {}) {
  const now = Date.now();
  if (now < kugouAutoRefreshFailUntil && kugouAutoRefreshLastFail) return kugouAutoRefreshLastFail;
  if (kugouAutoRefreshPromise) return kugouAutoRefreshPromise;

  const waitMs = Math.min(Math.max(Number(opts.waitMs) || 6000, 3000), 30000);
  kugouAutoRefreshPromise = (async () => {
    try {
      const ctx = kugouPersistHook ? { persist: kugouPersistHook } : null;
      const r = await kugouFetchToken(ctx, cfg, { waitMs, headless: true });
      // 0.2.59：必须同时看 saved —— 光看 ok 会被旧的 snapshot 覆盖骗过，永远以为续上了。
      if (r && r.ok && r.saved) {
        kugouAutoRefreshFailUntil = 0;
        kugouAutoRefreshLastFail = null;
        return { ok: true, saved: true, state: r.state || KUGOU_STATE.ok, probe: r.probe, text: r.text || '' };
      }
      if (r && r.ok && !r.saved) {
        // 抓到了 token 但没能写回配置：当成失败，别让调用方以为可以重试取链。
        const out = {
          ok: false,
          needLogin: true,
          state: r.state || KUGOU_STATE.loginExpired,
          text: kugouStateText(r.state || KUGOU_STATE.loginExpired),
          error: '取到了 token 但没能写回配置，请点「登录并获取 ID」重试',
        };
        kugouAutoRefreshLastFail = out;
        kugouAutoRefreshFailUntil = Date.now() + 15 * 60 * 1000;
        return out;
      }
      const state = (r && r.state) || KUGOU_STATE.loginExpired;
      const out = {
        ok: false,
        needLogin: true,
        state,
        text: kugouStateText(state),
        error: String((r && (r.error || r.hint)) || kugouStateText(state)),
      };
      kugouAutoRefreshLastFail = out;
      kugouAutoRefreshFailUntil = Date.now() + 15 * 60 * 1000;
      return out;
    } catch (e) {
      const out = { ok: false, needLogin: false, error: String((e && e.message) || e) };
      kugouAutoRefreshLastFail = out;
      kugouAutoRefreshFailUntil = Date.now() + 15 * 60 * 1000;
      return out;
    } finally {
      kugouAutoRefreshPromise = null;
    }
  })();
  return kugouAutoRefreshPromise;
}

/* ------------------------------------------------------------------ */
/* 浏览器侧：CDP 读页面自己发出的请求                                    */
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

/** 最小 CDP 客户端：连上 target，按 id 收发一条 Runtime.evaluate。 */
function evalInPage(wsUrl, expression, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; try { ws.close(); } catch { /* 已经断了 */ } resolve(v); } };
    let ws;
    try { ws = new WebSocket(wsUrl); } catch (e) { return finish({ ok: false, error: String(e) }); }
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
      } catch (e) { clearTimeout(timer); finish({ ok: false, error: String(e) }); }
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id !== 1) return;
      clearTimeout(timer);
      const res = msg.result && msg.result.result;
      finish({ ok: true, value: res ? res.value : undefined, raw: msg });
    });
    ws.addEventListener('error', () => { clearTimeout(timer); finish({ ok: false, error: 'ws-error' }); });
    ws.addEventListener('close', () => { clearTimeout(timer); finish({ ok: false, error: 'ws-close' }); });
  });
}

/** 在页面里读它自己发过的 songinfo 请求地址（只读 performance 资源表）。 */
const READ_RESOURCES = `(() => {
  try {
    const list = performance.getEntriesByType('resource') || [];
    return JSON.stringify(list.map((e) => e.name).filter((n) => n.indexOf('play/songinfo') >= 0).slice(-6));
  } catch (e) { return JSON.stringify([]); }
})()`;

function parseAuth(urls) {
  const out = { userid: '', token: '', mid: '', dfid: '', songinfo: '' };
  for (const u of urls || []) {
    if (!/play\/songinfo/.test(u)) continue;
    const pick = (k) => {
      const m = new RegExp(`${k}=([^&]*)`).exec(u);
      return m ? decodeURIComponent(m[1]) : '';
    };
    const uid = pick('userid');
    const tok = pick('token');
    if (!tok || !uid) continue;
    out.userid = uid;
    out.token = tok;
    out.mid = pick('mid');
    out.dfid = pick('dfid');
    out.songinfo = u;
    break;
  }
  return out;
}

/**
 * 启动（或复用）带调试端口的浏览器。
 * 失败返回 { ok:false, error }，成功返回 { ok:true, launched }。
 */
export async function kugouOpenBrowser(url = HOME_URL, opts = {}) {
  if (await debugUp(KUGOU_DEBUG_PORT)) {
    if (url && opts.nav !== false) {
      const t = await listTargets(KUGOU_DEBUG_PORT);
      const pg = t.find((x) => x.type === 'page' && /kugou\.com/.test(String(x.url || ''))) || t.find((x) => x.type === 'page');
      if (pg && pg.webSocketDebuggerUrl) {
        await evalInPage(pg.webSocketDebuggerUrl, `location.href=${JSON.stringify(url)}; "nav"`, 5000);
      }
    }
    return { ok: true, launched: false };
  }
  const exe = findBrowser();
  if (!exe) return { ok: false, error: '没找到 Edge 或 Chrome' };
  /* 同一个 profile 刚被别的进程开过：只等端口通，不再起第二只。 */
  if (launchRecent('browser-kugou', 30000)) {
    for (let i = 0; i < 20; i += 1) {
      await sleep(400);
      if (await debugUp(KUGOU_DEBUG_PORT)) return { ok: true, launched: false, reused: true };
    }
    return { ok: false, error: '另一个进程刚打开了酷狗页，但这个调试口没通' };
  }
  noteLaunch('browser-kugou');
  ensureDir(KUGOU_PROFILE);
  let launchedPid = 0;
  try {
    const child = spawn(
      exe,
      [
        ...(opts.headless === true ? ['--headless=new', '--disable-gpu'] : []),
        `--remote-debugging-port=${KUGOU_DEBUG_PORT}`,
        `--user-data-dir=${KUGOU_PROFILE}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-features=Translate',
        /* 4.0.29（用户口径）：开登录窗口不要外放音乐 —— 整个进程静音 */
        '--mute-audio',
        url || HOME_URL,
      ],
      detachOpts(dirname(exe)),
    );
    launchedPid = Number(child.pid) || 0;
    child.unref();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  for (let i = 0; i < 20; i += 1) {
    await sleep(400);
    if (await debugUp(KUGOU_DEBUG_PORT)) return { ok: true, launched: true, exe, pid: launchedPid };
  }
  return { ok: false, error: '浏览器起来了但调试口没通（可能被别的进程占用）' };
}

/** 打开酷狗首页并把登录弹窗点出来（首页右上角那个「登录」）。 */
export async function kugouOpenLogin() {
  const open = await kugouOpenBrowser(HOME_URL);
  if (!open.ok) return { ok: false, error: open.error };
  await sleep(2500);
  const t = await listTargets(KUGOU_DEBUG_PORT);
  const pg = t.find((x) => x.type === 'page' && /kugou\.com/.test(String(x.url || ''))) || t.find((x) => x.type === 'page');
  if (!pg || !pg.webSocketDebuggerUrl) return { ok: true, clicked: false, note: '窗口开好了，请在窗口里自己点右上角「登录」' };
  /* 4.0.29（用户口径）：登录页别再一开就放歌 —— 只靠启动参数 `--mute-audio` 静音整个窗口。
     复用旧窗口那种情况不再管（用户口径：旧窗口不会一直开着，用完就关）。 */
  const click = `(() => {
    const txt = (e) => String((e.innerText || e.textContent || '')).trim();
    const cands = Array.from(document.querySelectorAll('a,button,span,div')).filter((e) => txt(e) === '登录');
    const hit = cands[cands.length - 1];
    if (!hit) return 'no-button';
    hit.click();
    return 'clicked';
  })()`;
  const r = await evalInPage(pg.webSocketDebuggerUrl, click, 6000);
  const clicked = Boolean(r && r.ok && String(r.value) === 'clicked');
  return {
    ok: true,
    clicked,
    note: clicked ? '登录窗口已弹出，请扫码或手机号登录' : '窗口开好了，请在窗口里自己点右上角「登录」',
  };
}

/**
 * 一次取 token 尝试：确保浏览器在、刷新页面、等它发出 songinfo、抠参数。
 *
 * 不阻塞太久（默认 ~14 秒）：抓不到就返回 needLogin，让用户在**那个窗口里**登录，
 * 再点一次「重新获取」——第二次通常 3 秒内就能拿到。
 */
export async function kugouFetchToken(ctx, cfg, opts = {}) {
  const waitMs = Math.min(Math.max(Number(opts.waitMs) || 14000, 3000), 30000);
  const open = await kugouOpenBrowser(SONG_URL, { headless: opts.headless === true });
  // 0.2.59：snapshot 必须放在最前面 —— 它写死 ok:true，放后面会把 ok:false/needLogin 全盖掉，
  // 结果「自动刷新」永远以为续上了、设置页失败也显示成功。
  if (!open.ok) return { ...kugouSnapshot(cfg), ok: false, error: open.error };
  const closeHeadless = () => {
    if (opts.headless === true && open.launched && open.pid) {
      try { process.kill(open.pid); } catch { /* 已经退了 */ }
    }
  };

  const targets = await listTargets(KUGOU_DEBUG_PORT);
  const page = targets.find((t) => t.type === 'page' && /kugou\.com/.test(String(t.url || ''))) ||
    targets.find((t) => t.type === 'page');
  if (!page || !page.webSocketDebuggerUrl) {
    closeHeadless();
    return { ...kugouSnapshot(cfg), ok: false, error: '浏览器里没找到酷狗页面' };
  }

  // 强制走一次歌曲页，保证 play/songinfo 是「现在」发的（复用的窗口可能停在首页）
  await evalInPage(page.webSocketDebuggerUrl, `location.href=${JSON.stringify(SONG_URL)}; "nav"`, 6000);
  await sleep(1500);

  const deadline = Date.now() + waitMs;
  let auth = { userid: '', token: '' };
  let urls = [];
  while (Date.now() < deadline) {
    await sleep(1200);
    const r = await evalInPage(page.webSocketDebuggerUrl, READ_RESOURCES, 6000);
    if (!r.ok) continue;
    try { urls = JSON.parse(String(r.value || '[]')); } catch { urls = []; }
    auth = parseAuth(urls);
    if (auth.token) break;
  }

  if (!auth.token) {
    closeHeadless();
    kugouLastProbe = { state: KUGOU_STATE.noLogin, at: Date.now() };
    return {
      ...kugouSnapshot(cfg),
      ok: false,
      saved: false,
      needLogin: true,
      state: KUGOU_STATE.noLogin,
      text: kugouStateText(KUGOU_STATE.noLogin),
      sawRequests: urls.length,
      hint: '没抓到登录态。请在刚打开的浏览器窗口里登录酷狗（扫码或手机号），登录后点「登录并获取 ID」。',
    };
  }

  const patch = {
    kugouUserid: auth.userid,
    kugouToken: auth.token,
    kugouMid: auth.mid || str(cfg && cfg.kugouMid),
    kugouDfid: auth.dfid || str(cfg && cfg.kugouDfid),
    kugouTokenAt: Date.now(),
  };
  /* 0.2.70：会员到期日那个接口只认 KuGoo cookie 里的 KugooPwd（登录时下发的 32 位十六进制）。
     取 token 是同一个浏览器窗口，顺手把这串读回来 —— 以后查会员到期就不用再开浏览器。 */
  const cookieRead = await evalInPage(page.webSocketDebuggerUrl, 'document.cookie', 4000);
  if (cookieRead && cookieRead.ok) {
    const m = /KugooPwd=([0-9A-Fa-f]{32})/.exec(String(cookieRead.value || ''));
    if (m) patch.kugouPwd = m[1].toUpperCase();
  }
  // 先拿新 token 做一次验活；验活通过才写配置。
  // 之前是先存再验，30020 的坏 token 也会落盘，面板还显示成功。
  const trialCfg = { ...(cfg || {}), ...patch };
  const probe = await kugouProbeToken(trialCfg);
  // 登录有效（含「会员过期但登录没问题」）才写配置；30020 的坏 token 不落盘。
  if (probe.ok) {
    persist(ctx, cfg, patch);
    Object.assign(cfg || {}, patch);
    /* 4.0.29（用户口径）：登录成功时自动把会员到期日刷新一次（不登录就不动缓存）。 */
    try { await kugouVipInfo(cfg, { force: true, ctx }); } catch { /* 查不到就用旧缓存 */ }
  }
  closeHeadless();
  const state = probe.state || KUGOU_STATE.error;
  return {
    ...kugouSnapshot(cfg),
    ok: Boolean(probe.ok),
    saved: Boolean(probe.ok),
    state,
    text: kugouStateText(state),
    probe,
    needLogin: state === KUGOU_STATE.loginExpired || state === KUGOU_STATE.noLogin,
    hint: probe.ok ? kugouStateText(state) : '',
    error: probe.ok ? '' : `token 取到了，但验证没过（err_code=${probe.errCode || probe.reason || state}）：${kugouStateText(state)}`,
  };
}

/** 忘掉本地存的 token（浏览器 profile 里的登录态不动）。 */
export function kugouClear(ctx, cfg) {
  const patch = { kugouUserid: '', kugouToken: '', kugouMid: '', kugouDfid: '', kugouPwd: '', kugouTokenAt: 0 };
  persist(ctx, cfg, patch);
  Object.assign(cfg || {}, patch);
  // 清掉登录态就把探针缓存一起清掉，别让卡片还挂着「登录失效/会员过期」的旧结论。
  kugouLastProbe = { state: KUGOU_STATE.noLogin, at: Date.now() };
  try { markAuthOk('kugou'); } catch { /* 同上 */ }
  return { ok: true, cleared: true, ...kugouSnapshot(cfg) };
}

/* ============================================================================
 * 0.1.35：两件事 —— (一) 一键下载 mpv（带进度）(二) 后台搜歌（不弹任何窗口）
 * ========================================================================== */

/* 3.0.5（用户口径）：mpv 落点在哪儿，全项目只在这里判一次。
   D 盘优先；没有 D（或 D:\Dev 建不出来 / 不可写）就落 C 盘的 C:\Dev\mpvx；
   连 C:\Dev 都不可写（标准用户被 UAC 拦）才退到 %LOCALAPPDATA%\netease-play\mpvx。
   判完存进 mpvHomeCache，同一个进程后面所有地方都读它，不再重复试探。 */
const MPV_HOME_CANDS = process.platform === 'win32'
  ? [
    'D:\\Dev\\mpvx',
    'C:\\Dev\\mpvx',
    join(process.env.LOCALAPPDATA || DATA_DIR, 'netease-play', 'mpvx'),
  ]
  : [join(process.env.HOME || DATA_DIR, '.netease-play', 'mpvx')];
let mpvHomeCache = '';

function mpvDirUsable(dir) {
  try { mkdirSync(dir, { recursive: true }); accessSync(dir, constants.W_OK); return true; } catch { return false; }
}

/** 唯一的 mpv 目录判定：返回 D:\Dev\mpvx 或回退目录，进程内只算一次。 */
export function mpvHome() {
  if (mpvHomeCache) return mpvHomeCache;
  const hit = MPV_HOME_CANDS.find((d) => mpvDirUsable(d));
  mpvHomeCache = hit || MPV_HOME_CANDS[MPV_HOME_CANDS.length - 1];
  return mpvHomeCache;
}

export function mpvExe() { return join(mpvHome(), 'mpv.exe'); }
/** 官方 Windows 64 位构建（shinchiro / mpv.io 指向的那个源）。 */
const MPV_RSS = 'https://sourceforge.net/projects/mpv-player-windows/rss?path=/64bit';
const NET_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const SEARCH_API = 'https://songsearch.kugou.com/song_search_v2';

let mpvRunning = false;
let mpvJob = { state: 'idle', got: 0, total: 0, pct: 0, file: '', note: '', error: '', at: 0, url: '' };

function mpvSize(exe) {
  try { return existsSync(exe) ? statSync(exe).size : 0; } catch { return 0; }
}

/** 卡上那行「MPV」读这里：本机有没有、多大、现在后台在干什么。 */
export function kugouMpvStatus() {
  const home = mpvHome();
  const exe = join(home, 'mpv.exe');
  const size = mpvSize(exe);
  return {
    ok: true,
    home,
    path: exe,
    exists: size > 0,
    size,
    busy: mpvRunning,
    job: { ...mpvJob },
  };
}

/** 起一个后台下载（立刻返回，进度靠 kugouMpvStatus 轮询）。 */
export function kugouMpvDownload(opts = {}) {
  /* opts.dir / opts.force 只给自测用，前端不会传。 */
  const dir = String(opts.dir || mpvHome());
  if (mpvRunning) return { ok: true, started: false, note: '已经在下载了', ...kugouMpvStatus() };
  const exe = join(dir, 'mpv.exe');
  if (existsSync(exe) && !opts.force) {
    mpvJob = { state: 'done', got: 0, total: 0, pct: 100, file: '', note: '本机已经有 mpv，没重复下载', error: '', at: Date.now(), url: '' };
    return { ok: true, started: false, note: '本机已经有 mpv', ...kugouMpvStatus() };
  }
  mpvRunning = true;
  mpvJob = { state: 'resolving', got: 0, total: 0, pct: 0, file: '', note: '正在找可用的下载源', error: '', at: Date.now(), url: '' };
  /* 前端先探过一遍，会把挑中的那条 url 传进来；没传就后端自己再探一遍（自动下载那条路）。 */
  const chosen = opts.url ? { url: String(opts.url), file: String(opts.file || sfFileOf(opts.url)) } : null;
  void runMpvDownload(dir, chosen)
    .then(() => { mpvJob = { ...mpvJob, state: 'done', pct: 100, note: '下载并安装完成', at: Date.now() }; })
    .catch((e) => { mpvJob = { ...mpvJob, state: 'error', error: String((e && e.message) || e), note: '下载失败', at: Date.now() }; })
    .finally(() => { mpvRunning = false; });
  return { ok: true, started: true, ...kugouMpvStatus() };
}

function runCmd(cmd, args) {
  return new Promise((resolve) => {
    try {
      const p = spawn(cmd, args, { stdio: 'ignore', cwd: DATA_DIR, windowsHide: true, env: childEnv() });
      p.on('error', () => resolve(-1));
      p.on('exit', (code) => resolve(code));
    } catch { resolve(-1); }
  });
}

/** 在解压目录里找 mpv.exe（官方 7z 里套了一层 mpv-x86_64-xxxx/）。 */
function findMpvExe(dir, depth = 0) {
  if (depth > 3) return '';
  let names = [];
  try { names = readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
  for (const d of names) {
    const p = join(dir, d.name);
    if (d.isFile() && /^mpv\.exe$/i.test(d.name)) return p;
    if (d.isDirectory()) {
      const hit = findMpvExe(p, depth + 1);
      if (hit) return hit;
    }
  }
  return '';
}

async function runMpvDownload(dir, src) {
  ensureDir(dir);
  const pick = src && src.url ? src : await bestMpvSource();
  const url = pick.url;
  const file = pick.file || sfFileOf(url);
  const archive = join(dir, file);

  /* SourceForge 会按 UA / 跳转链给 Node 的 fetch 返回一页 HTML 拦截页，curl 却能直接拿到 7z。
     所以下载交给系统自带的 curl.exe，进度就用临时文件的体积算（每 400ms stat 一次）。 */
  const total = await curlSize(url);
  mpvJob = { ...mpvJob, state: 'downloading', file, url, total, note: '正在下载' };

  const child = spawn('curl.exe', ['-L', '--fail', '--silent', '--show-error', '-o', archive, url], { stdio: 'ignore', cwd: dir, windowsHide: true });
  const poll = setInterval(() => {
    let got = 0;
    try { got = statSync(archive).size; } catch { got = 0; }
    mpvJob = {
      ...mpvJob,
      got,
      pct: total ? Math.min(99, Math.round((got * 100) / total)) : 0,
    };
  }, 400);
  try {
    await new Promise((resolve, reject) => {
      child.on('error', (e) => reject(new Error(`起不来 curl：${(e && e.message) || e}`)));
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`curl 退出码 ${code}`))));
    });
  } finally {
    clearInterval(poll);
  }

  const got = mpvSize(archive);
  if (!total && got < 1024 * 1024) throw new Error(`下回来的东西只有 ${got} 字节，不是压缩包`);
  if (total && Math.abs(got - total) > 1024) throw new Error(`下载不完整：${got}/${total} 字节`);

  mpvJob = { ...mpvJob, state: 'extracting', got, pct: 99, note: '正在解压' };
  const exDir = join(dir, '_extract');
  rmSync(exDir, { recursive: true, force: true });
  ensureDir(exDir);
  const code = await runCmd('tar', ['-xf', archive, '-C', exDir]);
  if (code !== 0) throw new Error(`解压失败（tar 退出码 ${code}）`);
  const found = findMpvExe(exDir);
  if (!found) throw new Error('解压完没找到 mpv.exe');
  copyFileSync(found, join(dir, 'mpv.exe'));

  rmSync(exDir, { recursive: true, force: true });
  rmSync(archive, { force: true });
  mpvJob = { ...mpvJob, got: total || got, pct: 100, note: '已装好' };
}

/** 用 curl -IL 读最后一个 content-length（SourceForge 的镜像头会带真实体积）。 */
function curlSize(url) {
  return new Promise((resolve) => {
    let buf = '';
    const p = spawn('curl.exe', ['-sIL', url], { stdio: ['ignore', 'pipe', 'ignore'], cwd: DATA_DIR, windowsHide: true });
    p.stdout.on('data', (d) => { buf += String(d); });
    p.on('error', () => resolve(0));
    p.on('exit', () => {
      const m = [...buf.matchAll(/content-length:\s*(\d+)/gi)];
      resolve(m.length ? Number(m[m.length - 1][1]) : 0);
    });
  });
}

/* ---------------- 4.0.29 MPV 下载源：先测连通，再挑一个下载 ---------------- */
/* 用户口径：「不用测速，只判断是否连通；连通就用返回的秒数判断哪个最快」。
   以前写死一条 SourceForge 的 RSS 链接，那条一失效整条下载就废。
   现在每次下载前三个源各要一小段（16 KB）—— 能拿到就算「通」，谁来回最快就用谁下。 */
const MPV_PROBE_BYTES = 16 * 1024;

/** RSS 里的链接 → 文件名（去掉 /download 尾巴）。 */
function sfFileOf(url) {
  const parts = String(url || '').split('?')[0].split('/').filter(Boolean);
  if (parts[parts.length - 1] === 'download') parts.pop();
  return decodeURIComponent(parts[parts.length - 1] || 'mpv.7z');
}

/** 三个下载源：① SourceForge 官方最新 ② GitHub 上的官方 Windows 构建 ③ SourceForge 直连镜像。 */
async function mpvSourceList() {
  const out = [];
  try {
    const r = await fetch(MPV_RSS, { headers: { 'User-Agent': NET_UA }, signal: AbortSignal.timeout(8000) });
    const rss = await r.text();
    const links = [...rss.matchAll(/<link>(https:\/\/sourceforge\.net[^<]*?\.7z\/download)<\/link>/g)].map((m) => m[1]);
    if (links.length) {
      const file = sfFileOf(links[0]);
      out.push({ key: 'sf', label: 'SourceForge 官方', url: links[0], file });
      out.push({
        key: 'sf-direct',
        label: 'SourceForge 直连',
        url: `https://downloads.sourceforge.net/project/mpv-player-windows/64bit/${encodeURIComponent(file)}`,
        file,
      });
    }
  } catch { /* RSS 拿不到就只剩 GitHub 那条 */ }
  try {
    const r = await fetch('https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest', {
      headers: { 'User-Agent': NET_UA, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json();
    const a = ((j && j.assets) || []).find((x) => /^mpv-x86_64-\d{8}-git-[0-9a-f]+\.7z$/i.test(String(x.name)));
    if (a && a.browser_download_url) {
      out.push({ key: 'gh', label: 'GitHub 官方构建', url: String(a.browser_download_url), file: String(a.name), size: Number(a.size) || 0 });
    }
  } catch { /* 拿不到就跳过 */ }
  return out;
}

/** 拉一小段判连通（不测速）：{ ok, ms }。ms 就是这条链的响应耗时，谁短谁快。 */
function probeMpvUrl(url, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tmp = join(DATA_DIR, '_mpvprobe.bin');
    let out = '';
    let p = null;
    try {
      p = spawn('curl.exe', [
        '-L', '--fail', '--silent', '--max-time', String(Math.max(3, Math.round(timeoutMs / 1000))),
        '-r', `0-${MPV_PROBE_BYTES - 1}`, '-o', tmp,
        '-w', '%{http_code} %{size_download} %{speed_download}', url,
      ], { stdio: ['ignore', 'pipe', 'ignore'], cwd: DATA_DIR, windowsHide: true });
    } catch {
      resolve({ ok: false, ms: Date.now() - t0, bytes: 0, speed: 0, note: '起不来 curl' });
      return;
    }
    const finish = (code) => {
      const ms = Date.now() - t0;
      try { rmSync(tmp, { force: true }); } catch { /* 删不掉无所谓 */ }
      const [st, bytes] = out.trim().split(/\s+/);
      const got = Number(bytes) || 0;
      if (code !== 0 || got < 1024) {
        resolve({ ok: false, ms, bytes: got, note: code !== 0 ? `curl ${code}` : '没拿到数据' });
        return;
      }
      resolve({ ok: true, ms, bytes: got, note: '' });
    };
    p.stdout.on('data', (d) => { out += String(d); });
    p.on('error', () => resolve({ ok: false, ms: Date.now() - t0, bytes: 0, speed: 0, note: 'curl 起不来' }));
    p.on('exit', finish);
  });
}

/** 面板方法：只判连通，返回按「先通、再按响应毫秒最短」排好的清单。 */
export async function kugouMpvProbe(opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) || 8000;
  const list = await mpvSourceList();
  if (!list.length) return { ok: false, error: '一个下载源都没取到（RSS/GitHub 都连不上）', list: [] };
  const probed = await Promise.all(list.map(async (x) => ({ ...x, ...(await probeMpvUrl(x.url, timeoutMs)) })));
  probed.sort((a, b) => (b.ok === true) - (a.ok === true) || (Number(a.ms) || 1e9) - (Number(b.ms) || 1e9));
  const best = probed.find((x) => x.ok) || null;
  return {
    ok: Boolean(best),
    at: Date.now(),
    list: probed.map((x) => ({ key: x.key, label: x.label, url: x.url, file: x.file, ok: x.ok, ms: x.ms, bytes: x.bytes, note: x.note || '' })),
    best,
  };
}

/** 下载前自己测一遍；一个都不通就明说，不去瞎撞 URL。 */
async function bestMpvSource() {
  const r = await kugouMpvProbe({ timeoutMs: 8000 });
  if (!r.ok || !r.best) throw new Error('三个下载源都连不上，先检查网络或稍后再试');
  mpvJob = { ...mpvJob, note: `连通检测完成，用 ${r.best.label}（${r.best.ms}ms）` };
  return r.best;
}

/**
 * 后台搜歌：只发一个 song_search_v2 请求，不弹窗口、不需要登录。
 * 返回每首的四个关键字段：歌名 / 歌手 / album_id / 三档 hash（128k、无损、hash_high=母带或320k）。
 */
export async function kugouSearch(keyword, opts = {}) {
  const kw = String(keyword || '').trim().slice(0, 60);
  if (!kw) return { ok: false, error: '先填歌名再搜' };
  const page = Math.max(1, Number(opts.page) || 1);
  const pagesize = Math.min(Math.max(Number(opts.pagesize) || 10, 1), 60);
  const q = `keyword=${encodeURIComponent(kw)}&page=${page}&pagesize=${pagesize}`
    + '&platform=WebFilter&tag=em&filter=2&iscorrection=1&privilege_filter=0';
  let j = null;
  try {
    const res = await fetch(`${SEARCH_API}?${q}`, {
      headers: { 'User-Agent': NET_UA, Referer: 'https://www.kugou.com/' },
    });
    if (!res.ok) return { ok: false, error: `搜索接口 HTTP ${res.status}` };
    j = await res.json();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  const d = (j && j.data) || {};
  const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').trim();
  const list = (d.lists || []).map((x) => ({
    name: strip(x.SongName),
    singer: (x.Singers || []).map((s) => strip(s.name)).filter(Boolean).join(' / '),
    album: strip(x.AlbumName),
    albumId: String(x.AlbumID || ''),
    // 酷狗没有独立的 live 布尔字段；OriOtherName / Suffix 会给出 "(Live)" 这类版本备注。
    otherName: strip(x.OriOtherName),
    suffix: strip(x.Suffix),
    duration: Number(x.Duration) || 0,
    hash: String(x.FileHash || ''),
    sqHash: String(x.SQFileHash || ''),
    highHash: String(x.HQFileHash || ''),
    size: Number(x.FileSize) || 0,
    sqSize: Number(x.SQFileSize) || 0,
    bitrate: Number(x.Bitrate) || 0,
    mixSongId: String(x.MixSongID || ''),
    mvHash: String(x.MvHash || ''),
    fee: Number(x.PayType != null ? x.PayType : x.Fee) || 0,
    /* 0.2.87：酷狗的付费标记是 PayType/Fee === 3（会员/付费），0 是免费。
       以前只有网易云认 1/4、酷狗这一格谁都没管，搜索页的 VIP 标就永远不亮。 */
    vip: Number(x.PayType != null ? x.PayType : x.Fee) === 3,
    /* 封面：酷狗给的是带 {size} 占位的地址，换成 240 就是现成 jpg（实测 200 / image/jpeg） */
    cover: String(x.Image || x.AlbumImage || '').replace('{size}', '240'),
    /* 语种（2026-12-11）：song_search_v2 每条也带 trans_param.language，
       取值就是「国语 / 粤语 / 英语 / 日语 / 韩语 / 泰语 / 纯音乐…」这种中文标签。
       搜「粤语歌」时用它把混进来的国语剔掉。 */
    lang: strip(((x.trans_param || {}).language) || ''),
  }));
  return { ok: true, keyword: kw, page, total: Number(d.total) || 0, list };
}


