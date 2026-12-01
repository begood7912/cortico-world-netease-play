/** 用无痕 headless Edge 打开 QQ 歌曲页，看能不能读到「精彩评论」的 DOM。 */
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9333;
const MID = process.argv[2] || '003OUlho2HcRHC';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function up() { try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) }); return r.ok; } catch { return false; } }
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const waiters = new Map();
  ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.method) return; const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } });
  const ready = new Promise((res) => ws.addEventListener('open', res));
  return { ready, send(method, params = {}) { id += 1; const myId = id; return new Promise((res) => { waiters.set(myId, res); ws.send(JSON.stringify({ id: myId, method, params })); }); }, close() { try { ws.close(); } catch { /* */ } } };
}

const profile = mkdtempSync(join(tmpdir(), 'qqcmt-'));
const child = spawn(EXE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio',
  `https://y.qq.com/n/ryqq/songDetail/${MID}`,
], { stdio: 'ignore' });

for (let i = 0; i < 40 && !(await up()); i += 1) await sleep(400);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page');
console.log('目标页:', page && page.url);
const c = cdp(page.webSocketDebuggerUrl); await c.ready;
const ev = async (expression) => {
  const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) return 'EX:' + JSON.stringify(r.result.exceptionDetails).slice(0, 300);
  return r.result && r.result.result ? r.result.result.value : null;
};

for (const wait of [3000, 4000, 5000]) {
  await sleep(wait);
  const info = await ev(`(() => {
    const t = document.body ? document.body.innerText : '';
    const cls = new Set();
    document.querySelectorAll('[class]').forEach((e) => { const k = String(e.className || ''); if (/comment/i.test(k)) cls.add(k.slice(0, 40)); });
    return JSON.stringify({ len: t.length, hasJc: t.indexOf('精彩评论'), hasCmt: t.indexOf('评论'), classes: [...cls].slice(0, 12), tail: t.slice(0, 200) });
  })()`);
  console.log('等待后:', info);
  if (String(info).includes('"hasJc":-1')) continue;
  break;
}

const dump = await ev(`(() => {
  const boxes = [...document.querySelectorAll('[class*="comment"]')].slice(0, 30).map((e) => ({ cls: String(e.className).slice(0, 60), txt: (e.innerText || '').replace(/\\s+/g, ' ').slice(0, 160) }));
  return JSON.stringify(boxes, null, 1).slice(0, 4000);
})()`);
console.log(dump);
c.close();
try { child.kill(); } catch { /* */ }
