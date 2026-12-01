/** 从 window.webpackJsonp 的模块数组里挖 module 362（签名函数）。 */
const PORT = 9224;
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

console.log(await ev(`(() => {
  const j = window.webpackJsonp || [];
  const rows = [];
  for (let i = 0; i < j.length; i += 1) {
    const item = j[i];
    rows.push({ i, ids: item[0], modType: Array.isArray(item[1]) ? 'array' : typeof item[1], len: item[1] && item[1].length, has362: Array.isArray(item[1]) ? typeof item[1][362] : (item[1] && typeof item[1][362]), third: typeof item[2] });
  }
  return JSON.stringify(rows);
})()`));

const src = await ev(`(() => {
  const j = window.webpackJsonp || [];
  for (let i = 0; i < j.length; i += 1) {
    const m = j[i][1];
    const f = Array.isArray(m) ? m[362] : (m && m[362]);
    if (typeof f === 'function') return 'FOUND@' + i + '\\n' + f.toString();
  }
  return 'not in jsonp';
})()`);
console.log(String(src).slice(0, 4000));
c.close();
