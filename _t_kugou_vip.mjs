/** 临时诊断：在酷狗登录态浏览器里打开会员中心，dump 页面自己发的请求 + 「到期」附近的文字。 */
import { kugouOpenBrowser, KUGOU_DEBUG_PORT } from './src/kugoupanel.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listTargets() {
  const r = await fetch(`http://127.0.0.1:${KUGOU_DEBUG_PORT}/json/list`);
  return (await r.json()).filter((t) => t.type === 'page');
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiters = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    const w = waiters.get(m.id);
    if (w) { waiters.delete(m.id); w(m); }
  });
  const ready = new Promise((res) => ws.addEventListener('open', res));
  return {
    ready,
    send(method, params = {}) {
      id += 1;
      const myId = id;
      return new Promise((res) => {
        waiters.set(myId, res);
        ws.send(JSON.stringify({ id: myId, method, params }));
      });
    },
    close() { try { ws.close(); } catch { /* ignore */ } },
  };
}

const open = await kugouOpenBrowser('https://vip.kugou.com/');
console.log('browser:', JSON.stringify(open));
await sleep(6000);

const pages = await listTargets();
console.log('pages:', pages.map((p) => p.url).join(' | '));
const page = pages.find((p) => /vip\.kugou\.com/.test(p.url)) || pages[0];
const c = cdp(page.webSocketDebuggerUrl);
await c.ready;

const r = await c.send('Runtime.evaluate', {
  expression: `JSON.stringify({
    url: location.href,
    title: document.title,
    res: (performance.getEntriesByType('resource') || []).map((e) => e.name).filter((n) => /api|vip|user|info/i.test(n)).slice(-40),
    text: (document.body ? document.body.innerText : '').slice(0, 1200),
  })`,
  returnByValue: true,
});
const v = r.result && r.result.result && r.result.result.value;
let j = {};
try { j = JSON.parse(String(v || '{}')); } catch { j = { raw: v }; }
console.log('url:', j.url, '| title:', j.title);
console.log('--- 相关请求 ---');
for (const n of (j.res || [])) console.log('  ', n.slice(0, 220));
console.log('--- 页面文字（前 1200）---');
console.log(j.text || j.raw || '（空）');
c.close();
