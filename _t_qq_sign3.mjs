/** 在页面里找 webpack runtime，抓 module 362（签名函数）源码。 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const PORT = 9224;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function up() { try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1200) }); return r.ok; } catch { return false; } }
async function targets() { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((t) => t.type === 'page'); } catch { return []; } }
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const waiters = new Map();
  ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.method) return; const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } });
  const ready = new Promise((res) => ws.addEventListener('open', res));
  return { ready, send(method, params = {}) { id += 1; const myId = id; return new Promise((res) => { waiters.set(myId, res); ws.send(JSON.stringify({ id: myId, method, params })); }); }, close() { try { ws.close(); } catch { /* */ } } };
}

const page = (await targets())[0];
const c = cdp(page.webSocketDebuggerUrl); await c.ready;
const ev = async (expression) => { const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : (r.result && r.result.exceptionDetails ? 'EX:' + r.result.exceptionDetails.text : undefined); };

console.log('webpack keys:', await ev(`JSON.stringify(Object.keys(window).filter((k) => /webpack/i.test(k)))`));
console.log('typeof __webpack_require__:', await ev(`typeof __webpack_require__`));
console.log('jsonp len:', await ev(`(window.webpackJsonp || []).length`));
// 用 webpackJsonp 钩子惰性拿 runtime：先看已有 chunk 是否带 runtime 参数
console.log('jsonp0:', await ev(`(() => { const a = window.webpackJsonp && window.webpackJsonp[0]; return JSON.stringify({ hasArray: Array.isArray(a), len: (a || []).length, third: typeof (a && a[2]) }); })()`));
const probe = await ev(`(() => {
  // 常见 webpack4：window.webpackJsonp.push([[id], modules, runtime]) 里第三个参数就是 require
  const j = window.webpackJsonp;
  if (!j) return 'no jsonp';
  for (let i = j.length - 1; i >= 0; i -= 1) {
    const item = j[i];
    if (item && typeof item[2] === 'function') return 'found runtime at ' + i + ' keys=' + (item[2].c ? Object.keys(item[2].c).length : -1);
  }
  // 也可能是 window.webpackJsonp 本身被替换成 push 函数
  return 'none, push type=' + typeof j.push;
})()`);
console.log('probe:', probe);
c.close();
