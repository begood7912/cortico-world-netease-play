/** 临时诊断 2：读 vip.kugou.com 的 roleinfo 接口，看字段、看鉴权靠 cookie 还是 token。 */
import { kugouOpenBrowser, KUGOU_DEBUG_PORT } from './src/kugoupanel.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
      return new Promise((res) => { waiters.set(myId, res); ws.send(JSON.stringify({ id: myId, method, params })); });
    },
    close() { try { ws.close(); } catch { /* ignore */ } },
  };
}

const ev = async (c, expression) => {
  const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
};

await kugouOpenBrowser('https://vip.kugou.com/');
await sleep(4000);
const pages = (await (await fetch(`http://127.0.0.1:${KUGOU_DEBUG_PORT}/json/list`)).json()).filter((t) => t.type === 'page');
const page = pages.find((p) => /vip\.kugou\.com/.test(p.url)) || pages[0];
const c = cdp(page.webSocketDebuggerUrl);
await c.ready;

const body = await ev(c, `(async () => {
  const r = await fetch('/recharge/roleinfo?n=' + Math.random(), { credentials: 'include' });
  return (await r.text()).slice(0, 1500);
})()`);
console.log('--- roleinfo 响应 ---');
console.log(body);

const cookies = await ev(c, `JSON.stringify({ cookie: document.cookie.slice(0, 400), keys: document.cookie.split('; ').map((x) => x.split('=')[0]) })`);
console.log('--- cookie ---');
console.log(cookies);

const noCookie = await ev(c, `(async () => {
  const r = await fetch('https://vip.kugou.com/recharge/roleinfo?n=' + Math.random(), { credentials: 'omit' });
  return r.status + ' :: ' + (await r.text()).slice(0, 300);
})()`);
console.log('--- 不带 cookie ---');
console.log(noCookie);

c.close();
