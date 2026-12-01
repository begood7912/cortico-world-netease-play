/** 抓页面所有已加载的 chunk（含懒加载），找 sign 生成函数（'zzc' 前缀）。 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const PORT = 9224;
const PROFILE = `${process.env.LOCALAPPDATA}\\netease-play\\qq-profile`;
const EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = `${process.env.TEMP}\\qqjs2`;
const MID = process.argv[2] || '003OUlho2HcRHC';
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

await c.send('Page.navigate', { url: `https://y.qq.com/n/ryqq/songDetail/${MID}` });
await sleep(7000);
await ev(`(() => { const a = [...document.querySelectorAll('a,div,span')].find((e) => /^评论\\(/.test((e.textContent || '').trim())); if (a) a.click(); })()`);
await sleep(6000);

const urls = JSON.parse(String(await ev(`JSON.stringify([...new Set((performance.getEntriesByType('resource') || []).map((e) => e.name).filter((n) => /\\.js(\\?|$)/.test(n)))])`)));
console.log('脚本数:', urls.length);
mkdirSync(OUT, { recursive: true });
let n = 0;
for (const u of urls) {
  n += 1;
  try {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(20000) });
    const t = await r.text();
    if (!/zzc|CJBPACr|musics/.test(t)) continue;
    writeFileSync(`${OUT}\\${String(n).padStart(2, '0')}.js`, t, 'utf8');
    const at = Math.max(t.indexOf('zzc'), t.indexOf('CJBPACr'));
    console.log('命中', u.slice(0, 100), t.length);
    console.log('上下文:', t.slice(Math.max(0, at - 700), at + 700).replace(/\s+/g, ' ').slice(0, 1400));
  } catch (e) { console.log('ERR', u.slice(0, 80), String(e.message)); }
}
c.close();
