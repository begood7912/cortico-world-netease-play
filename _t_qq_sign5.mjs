/** 在页面里跑 module 362 得到 sign，再打 musics.fcg（不带 encoding）看是否明文 JSON。 */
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
const ev = async (expression) => { const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : (r.result && r.result.exceptionDetails ? 'EX:' + JSON.stringify(r.result.exceptionDetails).slice(0, 400) : undefined); };

const body = {
  comm: { ct: 24, cv: 0, uin: '104105', format: 'json', platform: 'yqq.json', needNewCode: 0, authst: '' },
  req: { module: 'comment.CommentReadServer', method: 'GetHotCommentList', param: { biztype: 1, topid: 107192078, offset: 0, pageSize: 15, cmd: 6, reqtype: 1, extdata: '{}', lasthotcommentid: '' } },
};

const out = await ev(`(async () => {
  const j = window.webpackJsonp || [];
  let f = null;
  for (let i = 0; i < j.length; i += 1) { const m = j[i][1]; const g = Array.isArray(m) ? m[362] : (m && m[362]); if (typeof g === 'function') { f = g; break; } }
  if (!f) return 'no module 362';
  const exp = {};
  const n = Object.assign(() => ({}), { r: (o) => { o.__esModule = true; }, n: (m) => m, d: (o, k, v) => { o[k] = v; } });
  try { f({ exports: exp }, exp, n); } catch (e) { return 'factory threw: ' + e.message; }
  const signer = exp.default || exp;
  if (typeof signer !== 'function') return 'no default fn: ' + Object.keys(exp).join(',');
  const body = ${JSON.stringify(body)};
  const sign = signer(body);
  // 试两种：带 encoding=ag-1 与不带
  const base = 'https://u6.y.qq.com/cgi-bin/musics.fcg?_=' + Date.now();
  const tries = [
    { name: 'nosign-enc', url: base, hdr: {} },
    { name: 'sign-noenc', url: base + '&sign=' + sign },
    { name: 'sign-enc', url: base + '&encoding=ag-1&sign=' + sign, ab: true },
  ];
  const rows = [];
  for (const t of tries) {
    try {
      const r = await fetch(t.url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
      if (t.ab) {
        const b = new Uint8Array(await r.arrayBuffer());
        rows.push(t.name + ' -> [' + b.length + '] ' + Array.from(b.slice(0, 24)).join(','));
      } else {
        const txt = await r.text();
        rows.push(t.name + ' -> ' + txt.slice(0, 260));
      }
    } catch (e) { rows.push(t.name + ' ERR ' + e.message); }
  }
  return 'sign=' + sign + '\\n' + rows.join('\\n');
})()`);
console.log(out);
c.close();
