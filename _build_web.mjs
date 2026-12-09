/**
 * 4.0.0：把「陪听记忆」打包成一个能连本机真数据的网页。
 *
 * 做法（不抄第二份 UI）：
 *   · 样式：直接内联 `webui/panel.css`（跟面板同一份）
 *   · 界面：直接内联 `webui/panel.js`（只把 `export default` 换成挂到 globalThis），
 *     然后用一个假的 ctx（root / language / ui / invoke / interval）把 rank 页 mount 起来
 *   · 数据：ctx.invoke → POST http://127.0.0.1:58123/api/invoke（src/webapi.js）
 * 好处：以后面板怎么改，重新跑一次本脚本，网页就跟着变，永远不会走样。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] || 'C:/Users/begoo/Doubao/chats/2026-11-11/new-chat/陪听记忆-网页版.html';
const PORT = Number(process.env.NPR_WEB_PORT || 58123);

const css = readFileSync(join(HERE, 'webui', 'panel.css'), 'utf8');
let js = readFileSync(join(HERE, 'webui', 'panel.js'), 'utf8');
if (!js.includes('export default {')) throw new Error('panel.js 里找不到 `export default {`，先看结构再改');
js = js.replace('export default {', 'globalThis.__NPR_PANELS__ = {');

const WEB_CSS = `
html, body { margin: 0; height: 100%; background: #f7f8fa;
  font-family: -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif; }
#root { height: 100vh; }
#root .npr { height: 100%; }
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

const BOOT = (PANEL) => `
const LOCAL = /^(127\\.0\\.0\\.1|localhost|\\[::1\\])$/.test(location.hostname || '');
const API = location.protocol === 'http:' && LOCAL ? '' : 'http://127.0.0.1:${PORT}';
/* 截图/排版验收用：加 ?still=1 就不开定时刷新，渲染一帧就停 */
const STILL = /[?&]still=1/.test(location.search);
const tipEl = document.getElementById('nprTip');
const showTip = (html, bad) => {
  tipEl.hidden = !html;
  tipEl.classList.toggle('bad', !!bad);
  tipEl.innerHTML = html || '';
};
async function invoke(method, args) {
  const body = { panel: '${PANEL}', method, args: Array.isArray(args) ? args : (args == null ? [{}] : [args]) };
  const r = await fetch(API + '/api/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return await r.json();
}
let mounted = false;
async function boot() {
  showTip('正在连本机的陪听…');
  try {
    const p = await (await fetch(API + '/api/ping', { cache: 'no-store' })).json();
    if (!p || !p.ok) throw new Error('ping');
    showTip('');
    if (mounted) return;
    const panels = globalThis.__NPR_PANELS__ && globalThis.__NPR_PANELS__.panels;
    const page = panels && panels['${PANEL}'];
    if (!page || typeof page.mount !== 'function') throw new Error('面板脚本没挂上（__NPR_PANELS__.panels.' + PANEL + ' 缺失）');
    mounted = true;
    const ctx = {
      root: document.getElementById('root'),
      /* 告诉面板脚本「这是网页版」：时长拆三列，用户点哪列只切网页自己的看数口径 */
      web: true,
      language: 'zh',
      ui: {},
      invoke,
      interval: (fn, ms) => (STILL ? 0 : setInterval(fn, Math.max(500, Number(ms) || 3000))),
    };
    page.mount(ctx);
  } catch (e) {
    const detail = String((e && (e.stack || e.message)) || e).slice(0, 400);
    showTip('<b>连不上本机陪听</b> 　豆包桌宠（Coopanion）开着才能读数据和点歌。'
      + '<button id="nprRetry" type="button">重试</button>'
      + '<div style="opacity:.65;margin-top:6px;font-size:11.5px">' + detail + '</div>', true);
    const rb = document.getElementById('nprRetry');
    if (rb) rb.addEventListener('click', () => { mounted = false; void boot(); });
  }
}
void boot();
`;

const htmlOf = (boot, title = '陪听记忆') => `<!doctype html>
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
<div id="root"></div>
<script type="module">${js}</script>
<script type="module">${boot}</script>
</body>
</html>
`;

/* 4.0.23（用户口径）：「前端只是链接，后面全部是网页内容」——
   除了记忆页，音乐搜索页也出一张同源的网页（webui/web-search.html，路由 /search）。 */
const html = htmlOf(BOOT('rank'), '陪听记忆');
const htmlSearch = htmlOf(BOOT('search'), '陪听音乐搜索');

writeFileSync(OUT, html, 'utf8');
console.log(`写出 ${OUT}  ${(html.length / 1024).toFixed(1)} KB`);

/* 再往仓库里放一份：src/webapi.js 用它做 http://127.0.0.1:58123/ 的首页，
   这样在本机浏览器直接开这个地址就是「同源」的网页版，不吃任何跨域/私有网络限制。 */
const IN_REPO = join(HERE, 'webui', 'web.html');
writeFileSync(IN_REPO, html, 'utf8');
console.log(`写出 ${IN_REPO}  ${(html.length / 1024).toFixed(1)} KB`);

const IN_REPO_SEARCH = join(HERE, 'webui', 'web-search.html');
writeFileSync(IN_REPO_SEARCH, htmlSearch, 'utf8');
console.log(`写出 ${IN_REPO_SEARCH}  ${(htmlSearch.length / 1024).toFixed(1)} KB`);
