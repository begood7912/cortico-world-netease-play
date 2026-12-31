/**
 * 4.0.0：把「陪听记忆」打包成一个能连本机真数据的网页。
 * 4.0.26（用户口径）：一个网页、顶部三颗标签 —— 此刻 / 记忆 / 榜单。
 *
 * 做法（不抄第二份 UI）：
 *   · 样式：直接内联 `webui/panel.css`（跟面板同一份）+ 标签条那一小段
 *   · 界面：直接内联 `webui/panel.js`（只把 `export default` 换成挂到 globalThis），
 *     用三个假的 ctx（root / language / ui / invoke / interval）分别 mount 三页，
 *     点哪颗标签就显示哪一页；没点过的页第一次点才 mount。
 *   · 数据：ctx.invoke → POST http://127.0.0.1:58123/api/invoke（src/webapi.js），
 *     每页带自己的 panel 名（now / rank / search）。
 * 好处：以后面板怎么改，重新跑一次本脚本，网页就跟着变，永远不会走样。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] || 'C:/Users/begoo/Doubao/chats/2026-11-11/new-chat/陪听-网页版.html';
const PORT = Number(process.env.NPR_WEB_PORT || 58123);

const css = readFileSync(join(HERE, 'webui', 'panel.css'), 'utf8');
let js = readFileSync(join(HERE, 'webui', 'panel.js'), 'utf8');
if (!js.includes('export default {')) throw new Error('panel.js 里找不到 `export default {`，先看结构再改');
js = js.replace('export default {', 'globalThis.__NPR_PANELS__ = {');

const WEB_CSS = `
html, body { margin: 0; height: 100%; background: #f7f8fa;
  font-family: -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif; }
#root { height: calc(100vh - 47px); overflow: hidden; }
#root .npr { height: 100%; }
/* 每页必须给足整屏高度：记忆/榜单页是 flex 纵向布局，底部播放条靠 height:100% 才挂得住；
   以前 pane 只有 min-height，内层 100% 算不出来，播放条被挤没了。 */
.npr-pane { height: 100%; min-height: 100%; }
.npr-pane[hidden] { display: none; }
.npr-tabs { position: sticky; top: 0; z-index: 20; box-sizing: border-box; height: 47px;
  display: flex; align-items: center; gap: 6px; padding: 0 14px;
  background: #fff; border-bottom: 1px solid #eceef1; }
.npr-tabs .npr-tab { appearance: none; font: inherit; font-size: 13px; line-height: 1;
  padding: 8px 18px; border-radius: 999px; border: 1px solid #e4e8ee;
  background: #fff; color: #4a5058; cursor: pointer; }
.npr-tabs .npr-tab:hover { border-color: #31c27c; color: #1a9c5b; }
.npr-tabs .npr-tab.on { background: #31c27c; border-color: #31c27c; color: #fff; font-weight: 600; }
.npr-tabs .npr-tab.offline { opacity: .55; }
.npr-tip { position: fixed; left: 50%; top: 14px; transform: translateX(-50%); z-index: 99;
  display: flex; align-items: center; gap: 10px; max-width: min(92vw, 560px);
  padding: 10px 14px; border-radius: 10px; background: #fff;
  box-shadow: 0 8px 28px rgba(23,26,31,.14), 0 1px 4px rgba(23,26,31,.06);
  font-size: 12.5px; color: #1f2329; line-height: 1.5; }
.npr-tip.bad { border-left: 3px solid #d9584d; }
.npr-tip b { font-weight: 600; }
.npr-tip button { font: inherit; cursor: pointer; border: 1px solid #dfe3e8; background: #fff;
  color: #1f2329; padding: 3px 10px; border-radius: 999px; }
.npr-tip button:hover { border-color: #31c27c; color: #1a9c5b; }
.npr-tip[hidden] { display: none; }
`;

const BOOT = () => `
const LOCAL = /^(127\\.0\\.0\\.1|localhost|\\[::1\\])$/.test(location.hostname || '');
const API = location.protocol === 'http:' && LOCAL ? '' : 'http://127.0.0.1:${PORT}';
/* 4.0.45：本机接口要令牌 —— 由 src/webapi.js 回页面时注入，外部页面拿不到。
   注意这一份是从 disk 打开（file://）时令牌为空，接口会拒；正式入口只用 http://127.0.0.1:58123/。 */
const TOK = String(globalThis.__NPR_TOKEN__ || '');
const AUTH = TOK ? { 'x-cortico-token': TOK } : {};
/* 截图/排版验收用：加 ?still=1 就不开定时刷新，渲染一帧就停 */
const STILL = /[?&]still=1/.test(location.search);
const tipEl = document.getElementById('nprTip');
const showTip = (html, bad) => {
  const s = String(html || '');
  tipEl.hidden = !s;
  tipEl.classList.toggle('bad', !!bad);
  tipEl.textContent = '';
  if (!s) return;
  /* 4.0.46：整段走 DOM 构建，数据一律进 textContent（不解析 HTML，XSS 面不收）；
     结构只认两处固定写法：开头的 <b>粗体</b>、以及 <button id="nprRetry">重试</button>。
     这样「连不上本机陪听」的重试按钮还是真按钮，不会被当成源码文本显示。 */
  let rest = s;
  const mb = /^<b>([\\s\\S]*?)<\\/b>/.exec(rest);
  if (mb) {
    const b = document.createElement('b');
    b.textContent = mb[1];
    tipEl.append(b);
    rest = rest.slice(mb[0].length);
  }
  let btnText = '';
  const mBtn = /<button id="nprRetry"[^>]*>([\\s\\S]*?)<\\/button>/.exec(rest);
  if (mBtn) {
    btnText = mBtn[1].replace(/<[^>]*>/g, '').trim();
    rest = rest.slice(0, mBtn.index) + rest.slice(mBtn.index + mBtn[0].length);
  }
  rest = rest.replace(/<div[^>]*>/g, '\\n').replace(/<\\/div>/g, '').replace(/<[^>]*>/g, '');
  if (rest) tipEl.append(document.createTextNode(rest));
  if (btnText) {
    const btn = document.createElement('button');
    btn.id = 'nprRetry';
    btn.type = 'button';
    btn.textContent = btnText;
    tipEl.append(document.createTextNode(' '));
    tipEl.append(btn);
  }
};

/* 三颗标签：顺序就是用户要的 此刻 / 记忆 / 榜单；panel 名对应 panelInvoke 里的页 */
const TABS = [
  { id: 'now', label: '此刻', panel: 'now' },
  { id: 'rank', label: '记忆', panel: 'rank' },
  { id: 'search', label: '榜单', panel: 'search' },
  /* 4.0.34（用户口径 2026-12-16）：先只做网页版歌单页；World 面板等这版验收后再挂。 */
  { id: 'playlist', label: '歌单', panel: 'playlist' },
];
const paneOf = {};
let activeId = '';
let mountedAny = false;

async function invoke(panel, method, args) {
  const body = { panel, method, args: Array.isArray(args) ? args : (args == null ? [{}] : [args]) };
  const r = await fetch(API + '/api/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...AUTH },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return await r.json();
}

function mkPane(id) {
  const old = document.getElementById('pane-' + id);
  if (old) return old;
  const pane = document.createElement('div');
  pane.id = 'pane-' + id;
  pane.className = 'npr-pane';
  pane.hidden = true;
  document.getElementById('root').append(pane);
  paneOf[id] = pane;
  return pane;
}

function activate(id) {
  const tab = TABS.find((x) => x.id === id) || TABS[0];
  activeId = tab.id;
  for (const x of TABS) {
    const b = document.getElementById('tab-' + x.id);
    if (b) b.classList.toggle('on', x.id === tab.id);
    const p = document.getElementById('pane-' + x.id);
    if (p) p.hidden = x.id !== tab.id;
  }
  if (history.replaceState) history.replaceState(null, '', '#' + tab.id);
  return tab;
}

async function mountPane(tab) {
  if (paneOf[tab.id] && paneOf[tab.id].dataset.mounted === '1') return;
  const pane = mkPane(tab.id);
  const panels = globalThis.__NPR_PANELS__ && globalThis.__NPR_PANELS__.panels;
  const page = panels && panels[tab.panel];
  if (!page || typeof page.mount !== 'function') throw new Error('面板脚本没挂上（__NPR_PANELS__.panels.' + tab.panel + ' 缺失）');
  pane.dataset.mounted = '1';
  /* 先 activate 再 mount 时 pane 还不存在，创建出来要按当前激活页决定显不显示 */
  pane.hidden = tab.id !== activeId;
  const ctx = {
    root: pane,
    /* 告诉面板脚本「这是网页版」：时长拆三列，用户点哪列只切网页自己的看数口径 */
    web: true,
    language: 'zh',
    ui: {},
    invoke: (method, args) => invoke(tab.panel, method, args),
    interval: (fn, ms) => (STILL ? 0 : setInterval(fn, Math.max(500, Number(ms) || 3000))),
  };
  page.mount(ctx);
}

async function boot() {
  showTip('正在连本机的陪听…');
  try {
    const p = await (await fetch(API + '/api/ping', { cache: 'no-store', headers: AUTH })).json();
    if (!p || !p.ok) throw new Error('ping');
    showTip('');
    const hashTab = (location.hash || '').replace(/^#/, '');
    const pathTab = location.pathname === '/playlist' ? 'playlist'
      : location.pathname === '/search' ? 'search'
      : location.pathname === '/rank' ? 'rank'
        : location.pathname === '/now' ? 'now' : '';
    const tab = activate(hashTab || pathTab || 'now');
    await mountPane(tab);
    mountedAny = true;
  } catch (e) {
    const detail = String((e && (e.stack || e.message)) || e).slice(0, 400);
    showTip('<b>连不上本机陪听</b> 　豆包桌宠（Coopanion）开着才能读数据和点歌。'
      + '<button id="nprRetry" type="button">重试</button>'
      + '<div style="opacity:.65;margin-top:6px;font-size:11.5px">' + detail + '</div>', true);
    const rb = document.getElementById('nprRetry');
    if (rb) rb.addEventListener('click', () => { mountedAny = false; void boot(); });
  }
}

document.querySelectorAll('.npr-tab').forEach((b) => {
  b.addEventListener('click', async () => {
    const id = b.getAttribute('data-tab');
    const tab = activate(id);
    try { await mountPane(tab); } catch (e) {
      showTip('<b>这一页没挂上</b>　' + String((e && (e.message || e)) || '').slice(0, 300), true);
    }
  });
});
window.addEventListener('hashchange', () => {
  const id = (location.hash || '').replace(/^#/, '') || 'now';
  if (id === activeId) return;
  const tab = activate(id);
  void mountPane(tab).catch((e) => {
    showTip('<b>这一页没挂上</b>　' + String((e && (e.message || e)) || '').slice(0, 300), true);
  });
});
void boot();
`;

const TABS_HTML = `
<div class="npr-tabs">
  <button class="npr-tab on" type="button" data-tab="now" id="tab-now">此刻</button>
  <button class="npr-tab" type="button" data-tab="rank" id="tab-rank">记忆</button>
  <button class="npr-tab" type="button" data-tab="search" id="tab-search">榜单</button>
  <button class="npr-tab" type="button" data-tab="playlist" id="tab-playlist">歌单</button>
</div>`;

const htmlOf = (boot, title = '陪听') => `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${css}</style>
<style>${WEB_CSS}</style>
</head>
<body>
<div id="nprTip" class="npr-tip" hidden></div>
${TABS_HTML}
<div id="root"></div>
<script type="module">${js}</script>
<script type="module">${boot}</script>
</body>
</html>
`;

const html = htmlOf(BOOT(), '陪听');

writeFileSync(OUT, html, 'utf8');
console.log(`写出 ${OUT}  ${(html.length / 1024).toFixed(1)} KB`);

/* 再往仓库里放一份：src/webapi.js 用它做 http://127.0.0.1:58123/ 的首页，
   这样在本机浏览器直接开这个地址就是「同源」的网页版，不吃任何跨域/私有网络限制。 */
const IN_REPO = join(HERE, 'webui', 'web.html');
writeFileSync(IN_REPO, html, 'utf8');
console.log(`写出 ${IN_REPO}  ${(html.length / 1024).toFixed(1)} KB`);

/* 老链接 /search 继续可用：同一份内容，不再单独出第二张（4.0.26 用户口径「一个网页三颗标签」）。 */
const IN_REPO_SEARCH = join(HERE, 'webui', 'web-search.html');
writeFileSync(IN_REPO_SEARCH, html, 'utf8');
console.log(`写出 ${IN_REPO_SEARCH}  ${(html.length / 1024).toFixed(1)} KB`);
