/** 临时诊断：逐个试 QQ 音乐会员页地址，抓「到期」数据来自哪个请求。 */
import { spawn } from 'node:child_process';

const PORT = 9224;
const PROFILE = `${process.env.LOCALAPPDATA}\\netease-play\\qq-profile`;
const EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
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
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    const w = waiters.get(m.id);
    if (w) { waiters.delete(m.id); w(m); }
  });
  const ready = new Promise((res) => ws.addEventListener('open', res));
  return {
    ready,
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
const ev = async (expression) => {
  const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
};

const urls = [
  'https://y.qq.com/vip/index.html',
  'https://y.qq.com/my/vip/index.html',
  'https://y.qq.com/portal/vip.html',
];
for (const u of urls) {
  await c.send('Page.navigate', { url: u });
  await sleep(6500);
  const dump = await ev(`JSON.stringify({
    url: location.href, title: document.title,
    res: (performance.getEntriesByType('resource') || []).map((e) => e.name).filter((n) => /fcg|musicu|vip|user/i.test(n)).slice(-14),
    text: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').slice(0, 400),
  })`);
  console.log('=================', u);
  console.log(String(dump).slice(0, 1800));
}
c.close();
