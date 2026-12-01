/** 在 y.qq.com 页面里直接发评论请求 —— 看是「签名」问题还是「cookie/g_tk」问题。 */
import { spawn } from 'node:child_process';
const PORT = 9224;
const PROFILE = `${process.env.LOCALAPPDATA}\\netease-play\\qq-profile`;
const EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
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

const body = {
  comm: { ct: 24, cv: 0, format: 'json', uin: '104105', platform: 'yqq.json', needNewCode: 0 },
  req: { module: 'comment.CommentReadServer', method: 'GetHotCommentList', param: { biztype: 1, topid: 107192078, offset: 0, pageSize: 15, cmd: 6, reqtype: 1, lasthotcommentid: '', extdata: '{}' } },
};
const expr = `(async () => {
  try {
    const r = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} });
    const t = await r.text();
    return t.slice(0, 700);
  } catch (e) { return 'ERR ' + e.message; }
})()`;
console.log('页面内 musicu:', String(await ev(expr)).slice(0, 700));

/* 顺便看页面里有没有现成的签名函数：搜 window 上的可疑名字 */
console.log('g_tk:', String(await ev(`(() => {
  const m = document.cookie.match(/p_skey=([^;]+)/);
  return 'p_skey=' + (m ? m[1].slice(0, 8) + '…' : 'none') + ' | keys=' + document.cookie.split(';').map(s=>s.trim().split('=')[0]).join(',');
})()`)).slice(0, 400));
c.close();
