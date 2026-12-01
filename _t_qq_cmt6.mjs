/** 诊断：抓 QQ 歌曲页所有带 comment 字样的请求（含 POST body）。 */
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
await sleep(7000);
// 点一下「评论」tab，逼它加载
console.log('click:', await ev(`(() => {
  const a = [...document.querySelectorAll('a,div,span')].find((e) => /^评论\\(/.test((e.textContent || '').trim()));
  if (a) { a.click(); return 'clicked ' + a.tagName; }
  return 'not found';
})()`));
await sleep(6000);

const reqs = c.events.filter((m) => m.method === 'Network.requestWillBeSent').map((m) => m.params.request);
const hits = reqs.filter((r) => /comment|Comment/.test(r.url + (r.postData || '')));
console.log('--- 命中', hits.length, '条 ---');
for (const r of hits.slice(-10)) {
  console.log('URL:', r.url.slice(0, 300));
  if (r.postData) console.log('BODY:', String(r.postData).slice(0, 600));
  console.log('---');
}
if (!hits.length) {
  console.log('没抓到，全部 XHR（后 15）:');
  for (const r of reqs.filter((x) => /fcg|musicu|cgi-bin/.test(x.url)).slice(-15)) {
    console.log(' ', r.method, r.url.slice(0, 220), r.postData ? `BODY=${String(r.postData).slice(0, 300)}` : '');
  }
}
c.close();
