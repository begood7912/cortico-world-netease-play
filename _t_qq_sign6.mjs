/**
 * 0.2.71 探针：抓页面真正发出的评论请求（musics.fcg），看能不能只用 songid 复现。
 * 只读，匿名，不登录，起完就杀。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((p) => existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiters = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    let m = null;
    try { m = JSON.parse(String(ev.data)); } catch { return; }
    if (!m) return;
    if (m.method) { events.push(m); return; }
    const w = waiters.get(m.id);
    if (w) { waiters.delete(m.id); w(m); }
  });
  const ready = new Promise((res) => {
    ws.addEventListener('open', () => res(true));
    ws.addEventListener('error', () => res(false));
  });
  return {
    ready,
    events,
    send(method, params = {}) {
      id += 1;
      const myId = id;
      return new Promise((res) => {
        waiters.set(myId, res);
        try { ws.send(JSON.stringify({ id: myId, method, params })); } catch { res({}); }
      });
    },
    close() { try { ws.close(); } catch { /* */ } },
  };
}

const port = 9800 + Math.floor(Math.random() * 90);
const profile = mkdtempSync(join(tmpdir(), 'qqsig-'));
const child = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio',
  '--window-size=1200,900', 'about:blank',
], { stdio: 'ignore', windowsHide: true });

let conn = null;
try {
  let up = false;
  for (let i = 0; i < 50; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(600) });
      if (r.ok) { up = true; break; }
    } catch { /* */ }
    await sleep(300);
  }
  if (!up) throw new Error('浏览器没起来');

  let target = null;
  for (let i = 0; i < 20 && !target; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json();
      target = (list || []).find((t) => t.type === 'page');
    } catch { /* */ }
    if (!target) await sleep(300);
  }
  if (!target) throw new Error('没调试目标');

  conn = connect(target.webSocketDebuggerUrl);
  if (!(await conn.ready)) throw new Error('连不上调试口');
  await conn.send('Network.enable');
  await conn.send('Page.enable');
  await conn.send('Page.navigate', { url: 'https://y.qq.com/n/ryqq/songDetail/003OUlho2HcRHC' });

  await sleep(12000);

  const reqs = conn.events.filter((e) => e.method === 'Network.requestWillBeSent'
    && /musics?\.fcg|musicu\.fcg/.test(String(e.params && e.params.request && e.params.request.url)));
  console.log('抓到相关请求', reqs.length, '条');
  for (const e of reqs) {
    const q = e.params.request;
    console.log('\n=== ', q.method, q.url.slice(0, 300));
    if (q.postData) console.log('POST:', q.postData.slice(0, 800));
    console.log('headers:', JSON.stringify({
      cookie: (q.headers.Cookie || q.headers.cookie || '').slice(0, 120),
      referer: q.headers.Referer || q.headers.referer,
      'content-type': q.headers['Content-Type'] || q.headers['content-type'],
    }));
    const sign = (q.url.match(/[?&]sign=([^&]+)/) || [])[1];
    if (sign) console.log('sign:', sign, '(len', sign.length + ')');
  }

  // 试图找签名函数
  const probe = await conn.send('Runtime.evaluate', {
    expression: `JSON.stringify({
      keys: Object.keys(window).filter(k => /sign|Sign|secret|sec/i.test(k)).slice(0, 20),
      hasWp: Array.isArray(window.webpackJsonp) || !!window.__NUXT__,
      ua: navigator.userAgent.slice(0, 60)
    })`, returnByValue: true,
  });
  console.log('\n页面侧:', probe && probe.result && probe.result.result && probe.result.result.value);
} catch (e) {
  console.log('探针失败:', String(e && e.message));
} finally {
  if (conn) conn.close();
  if (child && child.pid) {
    try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* */ }
  }
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); } catch { /* */ }
  process.exit(0);
}
