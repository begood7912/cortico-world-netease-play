/**
 * 4.0.0：给「陪听记忆」网页版用的本机 HTTP 接口。
 *
 * 4.0.0（2026-12-05 检查后修）：早前这页还发布到公网（doubao.link）当样式预览，
 * 为那个场景开的 `Access-Control-Allow-Origin: *` + `Private-Network: true` 已经收回 ——
 * 现在入口只有 `http://127.0.0.1:58123/`（用户口径：「以后只有这个」），
 * 页面与本接口同源，不再需要任何跨域头；留着 `*` 等于让**任意网站**都能读你的听歌数据、
 * 控你的播放器。公网那份仅作样式参考，不再连这里。
 *
 * 所有能力本来就在 `panelInvoke` 里 —— 所以这里只做一层薄薄的 HTTP 转发，
 * 一条 `/api/invoke` 就能调面板的任意方法（snapshot / play / ctl / netQuery / cover …），
 * 网页那边跟面板用同一套方法名，逻辑不用抄第二份。
 *
 * 安全口径：**只绑 127.0.0.1**，不监听外部网卡。
 * 端口：cfg.webPort，默认 58123。
 */

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { panelInvoke } from './panel.js';
import { lyricThemeColors } from './lyricwin.js';
import { startChartSnap, setSnapCfg } from './chartsnap.js';
import { chartCatalogLive } from './chartcat.js';
import { ensureCatCover, readCatCover } from './chartcovers.js';

const PORT_DEFAULT = 58123;
/* 网页版首页：_build_web.mjs 生成的同款单文件（与面板同一套 CSS/JS）。
   从这里打开就是同源，跨域、混合内容、私有网络预检全都不用管。 */
const PAGE = fileURLToPath(new URL('../webui/web.html', import.meta.url));
let srv = null;
let lastCfg = null;
let lastCtx = null;
/* 4.0.33（用户口径「网页版『换一批』没反应」）：now 面板的 recoRefresh / wxRecoRefresh
   这类方法要拿世界实例（world.recoRefresh），以前 webapi 只传 cfg/ctx，世界一栏给的是
   null，于是网页点「换一批」永远回「世界还没就绪」。这里把世界本身也记下来。 */
let lastWorld = null;
let boundPort = 0;
/** 正在 listen 的端口（0 = 没在起）。挡住同一端口被重复 createServer。 */
let pendingPort = 0;

const wantPort = () => Number(lastCfg && lastCfg.webPort) || PORT_DEFAULT;

function applyCfg(cfg, ctx, world) {
  if (cfg && typeof cfg === 'object') lastCfg = cfg;
  if (ctx && typeof ctx === 'object') lastCtx = ctx;
  if (world) lastWorld = world;
}

/** 宿主每次调面板前把最新 cfg / ctx 递进来（配置改了不用重启网页服务）。
 *  4.0.0：顺带盯住 `cfg.webPort` —— 配置里换了端口，下一次面板调用就搬过去，
 *  不用重启宿主（以前只认第一次的端口，改了配置等于没改）。 */
export function noteCfg(cfg, ctx, world) {
  applyCfg(cfg, ctx, world);
  ensureServer();
}

/* 跨域头只发给**本机来源**（127.0.0.1 / localhost 任意端口）：
   页面通常与本接口同源，压根用不到；留这一档只是方便本机别的端口/文件调试。
   公网网站拿不到 CORS 头，浏览器就不许它读数据、更不许它控播放。 */
const LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
function corsOf(req) {
  const o = String((req.headers && req.headers.origin) || '');
  if (!LOCAL_ORIGIN.test(o)) return {};
  return {
    'Access-Control-Allow-Origin': o,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function send(res, code, obj, type = 'application/json; charset=utf-8') {
  const body = type.startsWith('application/json') ? JSON.stringify(obj) : String(obj);
  res.writeHead(code, { ...(res._cors || {}), 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    let over = false;
    req.on('data', (d) => {
      if (over) return;
      raw += d;
      if (raw.length > 4 * 1024 * 1024) { over = true; raw = ''; }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

const ver = () => {
  try { return String(process.env.npm_package_version || ''); } catch { return ''; }
};

/* 4.0.23：封面转一手（照 go-music-dl 的 /cover_proxy）。
   宿主面板的 webview 不许直连外网图，所以浏览器要图时先问本机这一条：
   /img?u=<原图地址> → 后端现场去 CDN 取、按来源带 UA/Referer、直接回字节。
   不做任何磁盘缓存/歌名匹配，只给浏览器回 Cache-Control 让它自己存 6 小时。 */
const IMG_HOST = /(^|\.)(music\.126\.net|126\.net|imge\.kugou\.com|y\.gtimg\.cn)$/i;
const IMG_REF = (h) => (/126\.net$/i.test(h) ? 'https://music.163.com/'
  : /kugou\.com$/i.test(h) ? 'https://www.kugou.com/'
    : 'https://y.qq.com/');
const IMG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

async function sendImg(res, raw) {
  let target = null;
  try { target = new URL(String(raw || '')); } catch { target = null; }
  if (!target || !/^https?:$/.test(target.protocol) || !IMG_HOST.test(target.hostname)) {
    send(res, 400, { ok: false, error: '只转这三家的封面' });
    return;
  }
  try {
    const r = await fetch(target.href, {
      headers: { 'User-Agent': IMG_UA, Referer: IMG_REF(target.hostname), Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    const ct = String(r.headers.get('content-type') || '');
    if (!r.ok || !ct.startsWith('image/')) {
      send(res, 502, { ok: false, error: `图没取到（${r.status}${ct ? ' ' + ct : ''}）` });
      return;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) {
      send(res, 502, { ok: false, error: '图太大或为空' });
      return;
    }
    res.writeHead(200, {
      ...(res._cors || {}),
      'Content-Type': ct,
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=21600',
    });
    res.end(buf);
  } catch (e) {
    send(res, 502, { ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

async function handle(req, res) {
  const url = new URL(req.url || '/', `http://127.0.0.1:${boundPort || PORT_DEFAULT}`);
  res._cors = corsOf(req);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, res._cors);
    res.end();
    return;
  }
  /* 首页：本机浏览器直接打开 http://127.0.0.1:58123/ 就是「陪听」网页版 ——
     4.0.26（用户口径）：一张网页、顶部三颗标签（此刻 / 记忆 / 榜单），
     4.0.34：加第四颗「歌单」；老地址 /rank、/search、/now 都指向同一张，只是落到对应标签。 */
  if (url.pathname === '/' || url.pathname === '/index.html'
    || url.pathname === '/rank' || url.pathname === '/now'
    || url.pathname === '/playlist'
    || url.pathname === '/search' || url.pathname === '/search.html') {
    try {
      const html = readFileSync(PAGE, 'utf8');
      send(res, 200, html, 'text/html; charset=utf-8');
    } catch (e) {
      send(res, 404, `<h1>还没生成网页</h1><p>先跑一次 <code>_build_web.mjs</code>。</p>`
        + `<p style="opacity:.6">${PAGE}</p>`, 'text/html; charset=utf-8');
    }
    return;
  }
  if (url.pathname === '/search-old') {
    try {
      const html = readFileSync(PAGE_SEARCH, 'utf8');
      send(res, 200, html, 'text/html; charset=utf-8');
    } catch (e) {
      send(res, 404, `<h1>还没生成搜索页</h1><p>先跑一次 <code>_build_web.mjs</code>。</p>`
        + `<p style="opacity:.6">${PAGE_SEARCH}</p>`, 'text/html; charset=utf-8');
    }
    return;
  }
  /* 封面转一手：宿主 webview 直连不了外网图，走同源本机这一条 */
  if (url.pathname === '/img' || url.pathname === '/cover_proxy') {
    await sendImg(res, url.searchParams.get('u') || url.searchParams.get('url'));
    return;
  }
  /* 榜单目录封面：榜名基本不变，图早就存本地了（data/chartcovers/<源>/<榜>.img），
     这里只负责读盘回字节；万一本地没有，才现取一张存下来。 */
  if (url.pathname === '/catimg') {
    const s = String(url.searchParams.get('s') || '');
    const id = String(url.searchParams.get('id') || '');
    let hit = readCatCover(s, id);
    if (!hit && s && id) {
      const cat = await chartCatalogLive({}).catch(() => null);
      let coverUrl = '';
      for (const src of ((cat && cat.sources) || [])) {
        if (src.key !== s) continue;
        for (const g of (src.groups || [])) {
          const it = (g.items || []).find((x) => String(x.id) === id);
          if (it && it.cover) { coverUrl = String(it.cover); break; }
        }
        if (coverUrl) break;
      }
      if (coverUrl) hit = await ensureCatCover(s, id, coverUrl).catch(() => null);
    }
    if (!hit) { send(res, 404, { ok: false, error: '这个榜的封面没存到' }); return; }
    res.writeHead(200, {
      ...(res._cors || {}),
      'Content-Type': hit.mime,
      'Content-Length': hit.buf.length,
      'Cache-Control': 'public, max-age=604800',
    });
    res.end(hit.buf);
    return;
  }
  if (url.pathname === '/api/ping') {    send(res, 200, { ok: true, world: 'netease-play', web: 'tabs', tabs: ['now', 'rank', 'search', 'playlist'], port: boundPort, ver: ver() });
    return;
  }
  /* 4.0.33（用户口径「主题色从『当前歌词』那一格取」）：网页跟歌词窗一个色。
     lyricThemeColors() 已经把「现在真正在显示的那几个字色」算好了（跟随宿主主题时
     走 themeMap，否则用自己存的颜色），这里原样交出去，前端写成 CSS 变量。 */
  if (url.pathname === '/api/theme') {
    let t = null;
    try { t = lyricThemeColors(); } catch { t = null; }
    const safe = t || {};
    send(res, 200, {
      ok: !!safe.ok,
      name: safe.name || '',
      id: safe.id || '',
      dark: !!safe.dark,
      follow: !!safe.follow,
      themeMap: safe.themeMap || {},
      /* 这是「当前歌词」那一格 —— 网页的主色就用它 */
      lyric: safe.lyric || '',
      accent: safe.lyric || safe.accent || '',
      accent2: safe.ai || safe.accent2 || '',
      ink: safe.outline || safe.ink || '',
      inkSoft: safe.speak || safe.inkSoft || '',
      inkDim: safe.inkDim || '',
      line: safe.line || '',
      paper: safe.paper || '',
      sheet: safe.bg || safe.sheet || '',
      onAccent: safe.onAccent || '',
    });
    return;
  }
  /* 主入口：{ panel, method, args } —— args 必须给数组（宿主协议就是这么要求） */
  if (url.pathname === '/api/invoke') {
    const q = url.searchParams;
    const body = req.method === 'POST' ? await readBody(req) : {};
    const panel = String(body.panel || q.get('panel') || 'rank');
    const method = String(body.method || q.get('method') || 'snapshot');
    let args = body.args;
    if (!Array.isArray(args)) {
      /* GET 调试用：所有参数塞在 args 这个 JSON 串里 */
      const raw = q.get('args');
      if (raw) { try { args = JSON.parse(raw); } catch { args = []; } }
    }
    if (!Array.isArray(args)) args = [{}];
    try {
      const r = await panelInvoke(lastCfg || {}, panel, method, args, lastCtx, lastWorld);
      send(res, 200, r === undefined ? { ok: true } : r);
    } catch (e) {
      send(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  send(res, 404, { ok: false, error: 'not found' });
}

/** 放掉当前服务（换端口、或上一个半死不活时用）。 */
function closeSrv() {
  const s = srv;
  srv = null;
  boundPort = 0;
  pendingPort = 0;
  if (!s) return;
  try { s.close(); } catch { /* 已经关了 */ }
  try { if (s.closeAllConnections) s.closeAllConnections(); } catch { /* 老 Node 没这个 */ }
}

function listenOn(port) {
  pendingPort = port;
  const s = createServer((req, res) => { void handle(req, res); });
  srv = s;
  s.on('error', (e) => {
    /* 端口被占（多半是上一次进程还没退干净）就别把宿主搞挂，面板照用；
       清干净后下一次面板调用还能再试 —— 以前置空不干净，占过一次就永远起不来。 */
    console.error(`[webapi] ${e && e.code === 'EADDRINUSE' ? `端口 ${port} 被占` : e}`);
    try { s.close(); } catch { /* 已经关了 */ }
    if (srv === s) { srv = null; boundPort = 0; pendingPort = 0; }
  });
  s.on('listening', () => {
    if (srv !== s) return;
    boundPort = port;
    pendingPort = 0;
    console.log(`[webapi] 陪听记忆网页接口 http://127.0.0.1:${port}/api/ping`);
  });
  try {
    s.listen(port, '127.0.0.1');
    if (s.unref) s.unref();
  } catch (e) {
    console.error('[webapi] 起不来：', e);
    if (srv === s) { srv = null; boundPort = 0; pendingPort = 0; }
    try { s.close(); } catch { /* 无所谓 */ }
  }
  return { ok: true, port };
}

/** 保证服务跑在 `cfg.webPort`（默认 58123）上。
 *  · 已经在目标端口 → 什么都不做；
 *  · 端口和当前绑的不一样 → 先关旧再起新（改配置立刻生效，不用重启宿主）；
 *  · 上一次没起来（端口被占）→ 再试一次。 */
function ensureServer() {
  const want = wantPort();
  if (srv && srv.listening) {
    if (want === boundPort) return { ok: true, port: boundPort };
    console.log(`[webapi] 端口 ${boundPort} → ${want}，跟着配置搬`);
    closeSrv();
  } else if (srv && pendingPort === want) {
    return { ok: true, port: want };      /* 同一端口正在起，别重复 createServer */
  } else if (srv) {
    closeSrv();                            /* 半死不活的，放掉重来 */
  }
  return listenOn(want);
}

/** 起服务（重复调用无副作用）。宿主 start() 里调一次即可。 */
export function startWebApi(cfg, ctx, world) {
  applyCfg(cfg, ctx, world);
  /* 4.0.23（用户口径）：全部榜每小时取一次，盘上按四段留存（今日 24 时版 / 近 7 日 / 上周 7 日 / 更早每周 4 版） */
  /* 4.0.27：顺带把「配置怎么读」交给取榜那边 —— 整轮同步完要看 vecAutoAll 决定要不要补全部向量。 */
  try { setSnapCfg(() => cfg); } catch { /* 没塞进去就退化成不自动补 */ }
  try { startChartSnap(); } catch (e) { console.error('[chartSnap] start failed', e); }
  return ensureServer();
}



