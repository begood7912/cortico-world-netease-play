/** 诊断：进 QQ 音乐歌曲详情页，抓评论区真实请求。 */
import { spawn } from 'node:child_process';

const PORT = 9224;
const PROFILE = `${process.env.LOCALAPPDATA}\\netease-play\\qq-profile`;
const EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MID = process.argv[2] || '003OUlho2HcRHC';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function up() {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1200) }); return r.ok; } catch { return false; }
}
async function targets() {
  try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((t) => t.type === 'page'); } catch { return []; }
}
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiters = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.method) { events.push(m); return; }
    const w = waiters.get(m.id);
    if (w) { waiters.delete(m.id); w(m); }
  });
  const ready = new Promise((res) => ws.addEventListener('open', res));
  return {
    ready, events,
    send(method, params = {}) {
      id += 1; const myId = id;
      return new Promise((res) => { waiters.set(myId, res); ws.send(JSON.stringify({ id: myId, method, params })); });
    },
    close() { try { ws.close(); } catch { /* ignore */ } },
  };
}

if (!(await up())) {
  const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', 'https://y.qq.com/'], { detached: true, stdio: 'ignore' });
  child.unref();
  for (let i = 0; i < 25; i += 1) { await sleep(400); if (await up()) break; }
}
const page = (await targets())[0];
const c = cdp(page.webSocketDebuggerUrl);
await c.ready;
await c.send('Network.enable');
const ev = async (expression) => {
  const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
};

await c.send('Page.navigate', { url: `https://y.qq.com/n/ryqq/songDetail/${MID}` });
await sleep(8000);
console.log('页面:', String(await ev('location.href + " | " + document.title')).slice(0, 200));

// 尽量把评论区点出来：找含「评论」的 tab/a
console.log('Tab:', String(await ev(`(() => {
  const all = [...document.querySelectorAll('a,div,span,li')].filter((e) => /评论/.test(e.textContent || '') && (e.textContent || '').length < 12);
  return all.slice(0, 6).map((e) => e.tagName + ':' + (e.textContent || '').trim()).join(' | ');
})()`)).slice(0, 300));

/* 直接滚到底，评论区通常懒加载 */
await ev('window.scrollTo(0, document.body.scrollHeight)');
await sleep(6000);

const urls = [...new Set(c.events
  .filter((m) => m.method === 'Network.requestWillBeSent')
  .map((m) => m.params.request.url)
  .filter((u) => /comment|cmt/i.test(u)))];
console.log('--- comment 请求', urls.length, '条 ---');
for (const u of urls.slice(-12)) console.log('  ', u.slice(0, 500));

const body = await ev(`(() => {
  const t = document.body ? document.body.innerText : '';
  const i = t.indexOf('评论');
  return t.slice(Math.max(0, i - 100), i + 600).replace(/\\s+/g, ' ');
})()`);
console.log('--- 页面评论区文本 ---');
console.log(String(body).slice(0, 800));
c.close();
