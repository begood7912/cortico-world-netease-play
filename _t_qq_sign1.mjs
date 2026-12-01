/** 把 y.qq.com 的 JS 抓下来，找 musics.fcg 的签名算法（zzc 前缀）。 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const PORT = 9224;
const PROFILE = `${process.env.LOCALAPPDATA}\\netease-play\\qq-profile`;
const EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = `${process.env.TEMP}\\qqjs`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function up() { try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1200) }); return r.ok; } catch { return false; } }
async function targets() { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((t) => t.type === 'page'); } catch { return []; } }
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const waiters = new Map();
  ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.method) return; const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } });
  const ready = new Promise((res) => ws.addEventListener('open', res));
  return { ready, send(method, params = {}) { id += 1; const myId = id; return new Promise((res) => { waiters.set(myId, res); ws.send(JSON.stringify({ id: myId, method, params })); }); }, close() { try { ws.close(); } catch { /* */ } } };
}

if (!(await up())) {
  const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', 'https://y.qq.com/'], { detached: true, stdio: 'ignore' });
  child.unref(); for (let i = 0; i < 25; i += 1) { await sleep(400); if (await up()) break; }
}
const page = (await targets())[0];
const c = cdp(page.webSocketDebuggerUrl); await c.ready;
const ev = async (expression) => { const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : undefined; };

const srcs = JSON.parse(String(await ev(`JSON.stringify([...document.scripts].map((s) => s.src).filter(Boolean))`)));
console.log('脚本数:', srcs.length);
mkdirSync(OUT, { recursive: true });

const hits = [];
for (const [i, u] of srcs.entries()) {
  if (!/^https?:/.test(u)) continue;
  try {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(15000) });
    const t = await r.text();
    writeFileSync(`${OUT}\\${String(i).padStart(2, '0')}.js`, t, 'utf8');
    for (const kw of ['zzc', 'CJBPACr', 'musics.fcg', 'encoding=ag-1']) {
      let at = t.indexOf(kw);
      while (at >= 0 && hits.length < 40) {
        hits.push({ file: i, kw, ctx: t.slice(Math.max(0, at - 300), at + 300).replace(/\s+/g, ' ') });
        at = t.indexOf(kw, at + 1);
      }
    }
    console.log(i, u.slice(0, 90), t.length);
  } catch (e) { console.log(i, 'ERR', String(e.message)); }
}
console.log('--- 命中', hits.length);
for (const h of hits.slice(0, 12)) console.log(`[${h.file}] ${h.kw} ::`, h.ctx.slice(0, 520));
c.close();
