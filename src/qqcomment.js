/**
 * 卡④「别人怎么说」—— QQ 音乐「精彩评论」里的一条。
 *
 * 0.2.71 最终走的是**明文接口**（匿名，不需要登录、不需要浏览器）：
 *   POST https://u.y.qq.com/cgi-bin/musicu.fcg?format=json
 *   { comm:{ct:24,cv:4747474},
 *     req_0:{ module:'music.globalComment.CommentRead', method:'GetHotCommentList',
 *             param:{ BizType:1, BizId:<数字 songid>, LastCommentSeqNo:'', PageSize:25,
 *                     PageNum:0, HotType:1, WithAirborne:0, PicEnable:1 } } }
 *   返回 req_0.data.CommentList.Comments[]：Content / Nick / PraiseNum / Pic / RepliedComments…
 *   实测：告白气球（songid 107192078）Total 3964、一页 25 条、137KB，约 200~300ms，Cookie 为空。
 *
 * 同一模块下「这个歌手/这首歌的评论」有**两条**入口，别拿错：
 *   · 热评（我们用的）：method='GetHotCommentList'，ListType=1，告白气球 Total=3964，尾部点赞只剩 3；
 *   · 最新（全量）：   method='GetNewCommentList'，ListType=3，告白气球 Total=85313
 *     （== data.TotalCmNum == 页面上「评论共 85313 条」），点赞字段全是 0，翻页用 LastCommentSeqNo 游标；
 *   · 另外 GetHotCommentList 的 data.CommentList2 是「近期热评」小组（5 条、ListType=1、Total=0、
 *     时间是近几个月），**不在**主热评池里，页面上单独一栏。
 * 热评参数边界（实测）：PageSize 1~25，>25 直接 code 10000 空列表；HotType 必须 1（0/2/3 都空）；
 * 翻页用 PageNum，3964 条 = 158 整页 + 末页 14 条（HasMore=0），再往后空。
 *
 * 踩过的坑（别重复）：
 *   · `music.comment.CommentReadServer`（旧猜法）恒 500003/860100005 —— 模块名是错的，
 *     正确的是 `music.globalComment.CommentRead`；
 *   · BizId 只认**纯数字 songid**，给 songmid（003OUlho2HcRHC）返回 req_0.code=10000、0 条；
 *   · 详情页 HTML 里没有评论，是 SPA 用 `musics.fcg + sign + 双向加密` 拿的；
 *     那套要 sign + 请求体加密 + 响应解密，逆它不划算 —— 现在也不需要了。
 *
 * 浏览器抓 DOM 那条老路还留着（`scrapeHot`），只在接口取不到时兜底。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { cachePath, songKey, readJson, writeJson } from './store.js';
import { qqSearch } from './qqpanel.js';
import { songidOfMid, rememberMid } from './qqid.js';
import { childEnv } from './detach.js';

const FILE = cachePath('comments-qq.json');
const TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 30 * 60 * 1000;
const MAX_CHARS = 200;
/* 0.2.76：缓存版本。旧版会把「带图模式下一条都没有」记成 no-pic-comment 负缓存，
   那批条目会把卡④ 按住半小时 —— 版本对不上一律当没缓存，重新取。 */
const CMT_VER = 2;
const fresh = (c) => !!c && Number(c.ver) === CMT_VER;

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (v) => String(v == null ? '' : v).trim();

let cache = null;
const inflight = new Map();
const key = (title, artist) => songKey(title, artist);

function readCache() {
  if (!cache) cache = readJson(FILE, {});
  return cache;
}

function writeCache(obj) {
  cache = obj;
  writeJson(FILE, obj);
}

function usable(text) {
  const t = str(text);
  if (t.length < 8) return false;
  if (/https?:\/\/|www\.|\.com\b/i.test(t)) return false;
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(t)) return false;
  return true;
}

/** QQ 评论里的表情是 `[微笑]` 这种方括号标记，念出来很怪；换行也压成一行。 */
function flatten(text) {
  return str(text).replace(/\[[^\]]{1,8}\]/g, '').replace(/\s+/g, ' ').trim();
}

/** `1.2万` / `429` / `1,024` → 数字。 */
function toCount(s) {
  const t = str(s).replace(/[,\s]/g, '');
  if (!t) return 0;
  const m = t.match(/^([\d.]+)\s*(万|w|W)?$/);
  if (!m) return Number(t.replace(/[^\d.]/g, '')) || 0;
  const n = Number(m[1]) || 0;
  return m[2] ? Math.round(n * 10000) : Math.round(n);
}

/* ------------------------------------------------------------------ */
/* 明文接口（首选）                                                    */
/* ------------------------------------------------------------------ */

const API = 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json';
const NET_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

/** 评论配图直链：字段 `Pic` 没图是 ""，有图是 url；老版本可能给对象。 */
function picOf(c) {
  const p = c && c.Pic;
  if (typeof p === 'string') return /^https?:\/\//.test(p.trim()) ? p.trim() : '';
  if (p && typeof p === 'object') return str(p.PicUrl || p.PicUrlBig || p.PicMid);
  return '';
}

/**
 * 按数字 songid 取「热评」一页。返回 { items, total, error }。
 * BizType：1 = 单曲（2 是专辑，3 是歌单）；HotType：1 = 热门。
 */
async function fetchHot(songId, { pageSize = 25, hotType = 1, bizType = 1 } = {}) {
  const sid = str(songId);
  if (!/^\d{4,}$/.test(sid)) return { items: [], error: '缺数字 songid' };
  const payload = {
    comm: { ct: 24, cv: 4747474 },
    req_0: {
      module: 'music.globalComment.CommentRead',
      method: 'GetHotCommentList',
      param: {
        BizType: Number(bizType) || 1,
        BizId: sid,
        LastCommentSeqNo: '',
        PageSize: Math.min(Math.max(Number(pageSize) || 25, 1), 50),
        PageNum: 0,
        HotType: Number(hotType) || 1,
        WithAirborne: 0,
        PicEnable: 1,
      },
    },
  };
  let j = null;
  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'User-Agent': NET_UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { items: [], error: `评论接口 HTTP ${res.status}` };
    j = await res.json();
  } catch (e) {
    return { items: [], error: String((e && e.message) || e) };
  }
  const r0 = (j && j.req_0) || null;
  const d = (r0 && r0.data) || null;
  if (!d) return { items: [], error: `评论接口返回 code=${(r0 && r0.code) ?? (j && j.code) ?? '?'}` };
  const cl = d.CommentList || {};
  const list = Array.isArray(cl.Comments) ? cl.Comments : [];
  const items = list.map((c) => ({
    text: String(c.Content || ''),
    nick: String(c.Nick || ''),
    /* Pic 有图时是直链字符串（https://music-file.y.qq.com/comment/...），没图是 ""；
       极少数版本会给对象，一并兼容。 */
    hasPic: picOf(c) !== '',
    pic: picOf(c),
    likes: toCount(c.PraiseNum || 0),
  }));
  return {
    items,
    total: Number(cl.Total) || 0,          // 热评池（约 4000）
    cmtTotal: Number(d.TotalCmNum) || 0,   // 全量留言数（== 页面「评论共 N 条」）
  };
}

/* 0.2.79：songmid→songid 的换算收进 qqid.js（客户端点歌也用同一份，落盘只此一处）。 */
const idFromMid = (songmid) => songidOfMid(songmid);

/* ------------------------------------------------------------------ */
/* 浏览器抓取（兜底，接口拿不到时才用）                                */
/* ------------------------------------------------------------------ */

async function debuggerUp(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(800) });
    return r.ok;
  } catch {
    return false;
  }
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiters = new Map();
  ws.addEventListener('message', (ev) => {
    let m = null;
    try { m = JSON.parse(String(ev.data)); } catch { return; }
    if (!m || m.method) return;
    const w = waiters.get(m.id);
    if (w) { waiters.delete(m.id); w(m); }
  });
  const ready = new Promise((res) => {
    ws.addEventListener('open', () => res(true));
    ws.addEventListener('error', () => res(false));
  });
  return {
    ready,
    send(method, params = {}) {
      id += 1;
      const myId = id;
      return new Promise((res) => {
        waiters.set(myId, res);
        try { ws.send(JSON.stringify({ id: myId, method, params })); } catch { res({}); }
      });
    },
    close() { try { ws.close(); } catch { /* 关不掉就算了 */ } },
  };
}

const EXTRACT_JS = `(() => {
  const items = [];
  const seen = new Set();
  for (const li of document.querySelectorAll('.comment__list_item')) {
    if (li.parentElement && li.parentElement.closest('.comment__list_item')) continue;
    const q = (sel) => li.querySelector(sel);
    const text = ((q('.comment__text') || {}).innerText || '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const img = q('.comment_media__img img, .comment_media img');
    items.push({
      text,
      nick: (((q('.comment__title') || {}).innerText) || '').trim(),
      likes: (((q('.comment__zan') || {}).innerText) || '').trim(),
      hasPic: !!(img && (img.getAttribute('src') || img.getAttribute('data-src'))),
    });
    if (items.length >= 30) break;
  }
  return JSON.stringify(items);
})()`;

/** 开一个无痕 headless，把这首歌的评论列表抠出来。失败返回 []（不抛）。 */
async function scrapeHot(songmid) {
  const exe = BROWSERS.find((p) => existsSync(p));
  if (!exe) return { items: [], error: '找不到可用的浏览器（Edge/Chrome）' };

  const port = 9410 + Math.floor(Math.random() * 300);
  let profile = '';
  let child = null;
  let conn = null;
  try {
    profile = mkdtempSync(join(tmpdir(), 'qqcmt-'));
    child = spawn(exe, [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--mute-audio',
      '--disable-extensions',
      '--window-size=1200,900',
      `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(songmid)}`,
    ], { stdio: 'ignore', windowsHide: true, cwd: dirname(exe), env: childEnv() });

    let up = false;
    for (let i = 0; i < 50; i += 1) {
      if (await debuggerUp(port)) { up = true; break; }
      await sleep(300);
    }
    if (!up) return { items: [], error: '浏览器没起来' };

    let target = null;
    for (let i = 0; i < 20 && !target; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json();
        target = (list || []).find((t) => t.type === 'page' && /songDetail/.test(String(t.url || '')))
          || (list || []).find((t) => t.type === 'page');
      } catch { /* 再等一轮 */ }
      if (!target) await sleep(300);
    }
    if (!target || !target.webSocketDebuggerUrl) return { items: [], error: '拿不到调试目标' };

    conn = connect(target.webSocketDebuggerUrl);
    if (!(await conn.ready)) return { items: [], error: '调试连接失败' };
    try { await conn.send('Page.enable'); } catch { /* 可选 */ }

    // 首屏评论 3 秒左右就渲染出来；最多等 20 秒（网络慢的时候）。
    for (let i = 0; i < 40; i += 1) {
      const r = await conn.send('Runtime.evaluate', {
        expression: EXTRACT_JS, returnByValue: true, awaitPromise: false,
      });
      const val = r && r.result && r.result.result && r.result.result.value;
      if (typeof val === 'string' && val.length > 2) {
        let arr = [];
        try { arr = JSON.parse(val); } catch { arr = []; }
        if (Array.isArray(arr) && arr.length) {
          return { items: arr.map((x) => ({ ...x, likes: toCount(x.likes) })) };
        }
      }
      await sleep(500);
    }
    return { items: [], error: '页面上没等到评论' };
  } catch (e) {
    return { items: [], error: String((e && e.message) || e) };
  } finally {
    if (conn) conn.close();
    if (child && child.pid) {
      try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, cwd: tmpdir() }); } catch { /* */ }
    }
    if (profile) {
      // 浏览器退出后句柄才释放，等一下再删；删不掉就留给人清临时目录。
      await sleep(300);
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); } catch { /* */ }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 选一条 + 对外接口                                                    */
/* ------------------------------------------------------------------ */

/** 点赞最高的 5 条里随机挑 1 条（和网易云/酷狗同一套规则）；带图模式取点赞最高的图评论。 */
/* 4.0.37（用户口径 2026-12-21）：一次存 5 条池子，6 小时内每遍从池子里抽一条（不再联网）。 */
const POOL_SIZE = 5;

function pickPool(items, withPic = false) {
  const all = (Array.isArray(items) ? items : [])
    .map((c) => ({ text: flatten(c.text), likes: Math.max(0, Number(c.likes) || 0), nick: str(c.nick), hasPic: c.hasPic === true, pic: str(c.pic) }))
    .filter((c) => usable(c.text));
  const pool = withPic ? all.filter((c) => c.hasPic) : all;
  if (!pool.length) return [];
  const sorted = pool.slice().sort((a, b) => b.likes - a.likes);
  return sorted.slice(0, Math.min(POOL_SIZE, sorted.length)).map((p) => ({
    ...p, text: p.text.length > MAX_CHARS ? `${p.text.slice(0, MAX_CHARS - 2)}…` : p.text,
  }));
}

function pickOne(items, withPic = false) {
  const pool = pickPool(items, withPic);
  if (!pool.length) return null;
  /* 带图模式以前固定取第一条（点赞最高的图评论），保持原口径 */
  if (withPic) return pool[0];
  return pool[Math.floor(Math.random() * pool.length)];
}

async function findSongmid(title, artist) {
  const r = await qqSearch(`${title} ${artist || ''}`.trim(), { pagesize: 10 });
  const list = (r && r.ok && Array.isArray(r.list)) ? r.list : [];
  if (!list.length) return null;
  const norm = (s) => str(s).toLowerCase().replace(/[\s·・,.\-_()（）\[\]【】]/g, '');
  const t = norm(title);
  const a = norm(artist);
  /* 只有「歌名完全对得上」的候选才要：宁可判没找到，也不拿别人的评论凑数。
     歌名对得上、歌手也对得上的优先；版本名 / 合唱会让歌手串不完全一致，所以歌名相等就算过。 */
  const hit = list
    .map((x, i) => {
      const n = norm(x.name);
      const sameTitle = n === t || (t.length >= 4 && (n.startsWith(t) || n.includes(t)) && n.length <= t.length + 6);
      const sameArtist = !!a && norm(x.singer).includes(a);
      const s = (n === t ? 4 : sameTitle ? 2 : 0) + (sameArtist ? 1 : 0);
      return { x, s, ok: sameTitle, art: !a || sameArtist, i };
    })
    /* 4.0.33（实测）：以前只要歌名对得上就收，歌手对不上也照收 ——
       《晴天》王杰 被接到了周杰伦那首（songid 97773）的评论区。
       有歌手名时就必须同歌手，宁可判没找到也不念别人的评论。 */
    .filter((o) => o.ok && o.art && !!str(o.x.songid))
    .sort((p, q) => q.s - p.s || p.i - q.i);
  if (!hit.length) return null;
  /* 搜到一次就把 mid↔id 记住，下次这首歌（或同一位歌手换歌）直接查，不再搜。 */
  rememberMid(hit[0].x.songmid, hit[0].x.songid);
  return hit[0].x;
}

/** 串行闸：同一时刻只允许一个抓取任务在跑（每个任务都要起一次浏览器）。 */
let gate = Promise.resolve();
function serial(fn) {
  const run = gate.then(fn, fn);
  gate = run.catch(() => { /* 队列别被一次失败卡死 */ });
  return run;
}

/**
 * QQ「一批」可用热评（默认 10 条），给本地文件每次播放随机抽一条用。
 * 只走明文接口，不打开浏览器抓 DOM 兜底（本地评论是后台预热，不值得为它起一次浏览器）。
 */
export async function qqCommentPool({ title, artist, songmid = '', songid = '', withPic = false, count = 10 } = {}) {
  let mid = str(songmid);
  let sid = str(songid);
  if (!sid && mid) sid = await idFromMid(mid);
  if (!sid) {
    const hit = await findSongmid(title, artist);
    if (hit) {
      sid = str(hit.songid);
      mid = mid || str(hit.songmid);
    }
  }
  if (!sid) return { ok: false, reason: 'not-found', error: 'QQ 音乐搜不到这首歌' };
  if (mid) rememberMid(mid, sid);

  const got = await fetchHot(sid);
  const seen = new Set();
  let all = (Array.isArray(got.items) ? got.items : [])
    .map((c) => ({
      text: flatten(c.text),
      likes: Math.max(0, Number(c.likes) || 0),
      nick: str(c.nick),
      hasPic: c.hasPic === true,
      pic: str(c.pic),
    }))
    .filter((c) => usable(c.text))
    .filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)));
  if (withPic) {
    const withPics = all.filter((c) => c.hasPic);
    if (withPics.length) all = withPics;
  }
  if (!all.length) return { ok: false, reason: 'no-comment', error: str(got.error) || '' };
  const items = all
    .sort((a, b) => b.likes - a.likes)
    .slice(0, Math.max(1, Number(count) || 10))
    .map((c) => ({ ...c, text: c.text.length > MAX_CHARS ? `${c.text.slice(0, MAX_CHARS - 2)}…` : c.text }));
  return { ok: true, items, total: Number(got.cmtTotal) || 0, songId: sid, songmid: mid };
}

async function run({ title, artist, songmid = '', songid = '', withPic = false }) {
  let mid = str(songmid);
  let sid = str(songid);
  /* 评论接口只认数字 songid。
     顺序（用户口径「先用 ID 去查，没有再走搜索」）：songid → songmid 换 id → 都空才搜索。 */
  if (!sid && mid) sid = await idFromMid(mid);
  if (!sid) {
    const hit = await findSongmid(title, artist);
    if (hit) {
      sid = str(hit.songid);
      mid = mid || str(hit.songmid);
    }
  }
  if (!sid) return { ok: false, reason: 'not-found', error: 'QQ 音乐搜不到这首歌' };
  if (mid) rememberMid(mid, sid);

  let got = await fetchHot(sid);
  let items = got.items || [];
  /* 接口空手而归（极少见：无热评 / 接口改版）时，才回退到打开页面截 DOM。 */
  if (!items.length && mid) {
    const pageGot = await serial(() => scrapeHot(mid));
    if ((pageGot.items || []).length) { got = pageGot; items = pageGot.items; }
    else if (!str(got.error)) got = pageGot;
  }
  if (!items.length) return { ok: false, reason: 'no-comment', error: str(got.error) || '这首歌还没有精彩评论' };
  /* 0.2.76（用户口径「每一条评论都读不到」）：开了「只看带图评论」时，
     QQ 热评几乎全是没有 Pic 的纯文字 —— 以前这里直接判 no-pic-comment，卡④ 就整条空白。
     现在的规矩：**有图优先，没图也要有字**（只在这一首完全没有带图评论时回退，不拿图凑数）。 */
  let one = pickOne(items, withPic);
  const picFellBack = withPic && !one;
  if (!one && withPic) one = pickOne(items, false);
  if (!one) return { ok: false, reason: 'no-comment', error: '' };
  /* 4.0.37：池子按「这次实际用的那套」（带图 / 纯文字）整批存下去。 */
  const pool5 = pickPool(items, withPic && one.hasPic === true);
  return {
    ok: true,
    text: one.text,
    likes: one.likes,
    nick: one.nick,
    hasPic: one.hasPic === true,
    pic: one.pic || '',
    pool: pool5.length ? pool5 : [one],
    songId: sid,
    songmid: mid,
    songArtist: str(artist),
    total: items.length,
    /* 卡② 那行「多少条留言」用的全量条数（热评池不是它，别混）。页面截取兜底拿不到，给 0。 */
    cmtTotal: Number(got.cmtTotal) || 0,
    /* 0.2.76：这次是「要带图但没图、退成纯文字」—— 面板不用解释，日志里能看出来就够了。 */
    picFellBack,
    source: 'qq',
  };
}

export function peekQqComment(title, artist, gen = null) {
  const all = readCache();
  const c = all[key(title, artist)];
  if (!fresh(c) || !c.text) return null;
  if (Date.now() - (c.at || 0) > TTL_MS) return null;
  /* 4.0.37（用户口径）：一次存 5 条、6 小时内每遍 5 选 1，不联网重抓。 */
  const pool5 = Array.isArray(c.pool) ? c.pool.filter((p) => p && p.text) : [];
  if (pool5.length > 1) {
    if (gen != null && Number(c.drawGen) !== Number(gen)) {
      const p = pool5[Math.floor(Math.random() * pool5.length)];
      c.text = p.text;
      c.likes = p.likes;
      c.nick = p.nick;
      c.hasPic = p.hasPic === true;
      c.pic = p.pic || '';
      c.drawGen = Number(gen);
      c.gen = Number(gen);
      writeCache(all);
    }
    return c;
  }
  if (gen != null && Number(c.gen) !== Number(gen)) return null;
  return c;
}

export function peekQqCommentFail(title, artist) {
  const c = readCache()[key(title, artist)];
  if (!fresh(c) || c.text) return null;
  if (Date.now() - (c.at || 0) > FAIL_TTL_MS) return null;
  return String(c.reason || 'fail');
}

/** 卡②「多少条留言」：读缓存里的全量条数（没有就 0，调用处自己决定要不要补）。 */
export function peekQqCommentTotal(title, artist) {
  const c = readCache()[key(title, artist)];
  if (!fresh(c) || !c.text) return 0;
  if (Date.now() - (c.at || 0) > TTL_MS) return 0;
  return Number(c.cmtTotal) || 0;
}

/**
 * 只取「这首歌有多少条留言」—— 卡② 用，不挑评论。
 * 走同一个热评接口，PageSize=1 就够（TotalCmNum 在 data 上，跟 PageSize 无关）。
 */
export async function qqCommentTotal({ title, artist, songmid = '', songid = '' } = {}) {
  let mid = str(songmid);
  let sid = str(songid);
  /* 同样「先用 ID，没有再搜」：调用处把数字 songid 带上来就直接打接口。 */
  if (!sid && mid) sid = await idFromMid(mid);
  if (!sid) {
    const hit = await findSongmid(title, artist);
    if (hit) { sid = str(hit.songid); mid = mid || str(hit.songmid); }
  }
  if (!sid) return { ok: false, total: 0, error: 'QQ 音乐搜不到这首歌' };
  if (mid) rememberMid(mid, sid);
  const got = await fetchHot(sid, { pageSize: 1 });
  if (!got.cmtTotal) return { ok: false, total: 0, error: str(got.error) || '没读到留言数' };
  return { ok: true, total: got.cmtTotal, songmid: mid, songId: sid };
}

export function isQqCommentPending(title, artist) {
  return inflight.has(key(title, artist));
}

export function generateQqComment({ title, artist, gen = null, songmid = '', songid = '', withPic = false } = {}) {
  const k = key(title, artist);
  const running = inflight.get(k);
  if (running) return running;

  const p = (async () => {
    let r;
    try {
      r = await run({ title, artist, songmid, songid, withPic });
    } catch (e) {
      r = { ok: false, reason: 'unavailable', error: String((e && e.message) || e) };
    }
    const c = readCache();
    c[k] = r.ok
      ? {
        at: Date.now(), ver: CMT_VER, text: r.text, likes: r.likes, nick: r.nick,
        songId: r.songId, songmid: r.songmid, songArtist: r.songArtist || '',
        total: r.total, hasPic: r.hasPic === true, pic: r.pic || '', cmtTotal: r.cmtTotal || 0, gen: Number(gen) || 0,
        /* 4.0.37：5 条池子 + 这次抽签用的 gen */
        pool: Array.isArray(r.pool) ? r.pool : [],
        drawGen: Number(gen) || 0,
      }
      : { at: Date.now(), ver: CMT_VER, text: '', reason: r.reason || 'fail', error: r.error || '', gen: Number(gen) || 0 };
    writeCache(c);
    return r;
  })().finally(() => inflight.delete(k));

  inflight.set(k, p);
  return p;
}
