/**
 * 0.2.71 探针：从打开歌曲页 → 点开评论 → 评论渲染，全程抓 XHR。
 * 输出：每条请求的时间点 / method / URL / 请求体长度 / 响应长度 / 状态。
 * 只读、匿名、用完即杀。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9860 + Math.floor(Math.random() * 30);
const profile = mkdtempSync(join(tmpdir(), 'qqflow-'));
const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio', '--window-size=1280,1000', 'about:blank'],
{ stdio: 'ignore', windowsHide: true });

const t0 = Date.now();
const stamp = () => `+${String(Date.now() - t0).padStart(5)}ms`;
let ws = null;
try {
  for (let i = 0; i < 50; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(600) })).ok) break; } catch { /* */ }
    await sleep(300);
  }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res) => { ws.addEventListener('open', res, { once: true }); });

  let id = 0;
  const waiters = new Map();
  const reqs = new Map(); // requestId -> { at, method, url, postLen, ctype, cookie }
  const resDone = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.method === 'Network.requestWillBeSent') {
      const q = m.params.request;
      const type = m.params.type;
      if (type === 'XHR' || type === 'Fetch') {
        reqs.set(m.params.requestId, {
          at: stamp(), method: q.method,
          url: q.url,
          postLen: q.postData ? q.postData.length : 0,
          ctype: (q.headers['Content-Type'] || q.headers['content-type'] || ''),
          cookie: (q.headers.Cookie || q.headers.cookie || '') ? '有' : '空',
          referer: q.headers.Referer || q.headers.referer || '',
        });
      }
    }
    if (m.method === 'Network.loadingFinished' || m.method === 'Network.responseReceived') {
      const rid = m.params.requestId;
      if (reqs.has(rid) && !reqs.get(rid).done) {
        reqs.get(rid).done = true;
        reqs.get(rid).bytes = m.params.encodedDataLength ?? (m.params.response && m.params.response.headers && '');
        resDone.push(stamp());
      }
    }
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => { id += 1; waiters.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r && r.result && r.result.result ? r.result.result.value : undefined;
  };

  await send('Network.enable');
  await send('Page.enable');

  console.log('① 打开详情页', stamp());
  await send('Page.navigate', { url: 'https://y.qq.com/n/ryqq/songDetail/003OUlho2HcRHC' });
  await sleep(7000);

  const before = await evaluate(`(() => {
    const n = document.querySelectorAll('.comment__list_item').length;
    const tips = [...document.querySelectorAll('[class*=comment]')].slice(0, 12).map(e => e.className + ' :: ' + (e.innerText || '').slice(0, 24).replace(/\\s+/g, ' '));
    return JSON.stringify({ items: n, tips });
  })()`);
  console.log('② 首屏（未点击）评论条目数 / 评论区元素：', before);

  console.log('③ 找评论入口并点击', stamp());
  const clicked = await evaluate(`(() => {
    const cands = [...document.querySelectorAll('[class*=comment]')].filter(e => /评论|Comment/i.test(e.innerText || '') && e.offsetParent !== null);
    const target = cands.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
    if (!target) return 'no-target';
    target.click();
    return 'clicked: ' + target.className + ' / ' + (target.innerText || '').slice(0, 30).replace(/\\s+/g, ' ');
  })()`);
  console.log('   ', clicked);

  for (let i = 0; i < 24; i += 1) {
    const n = await evaluate(`document.querySelectorAll('.comment__list_item').length`);
    if (n > 0) { console.log(`④ ${stamp()} 评论出现：${n} 条`); break; }
    await sleep(500);
  }

  // 再滚一下，看会不会触发第二页
  await evaluate(`(() => { const box = document.querySelector('.mod_comment, .mod_hot_comment'); if (box) box.scrollIntoView(); window.scrollBy(0, 800); return 1; })()`);
  await sleep(3000);

  console.log('\n⑤ XHR/Fetch 时间线（' + reqs.size + ' 条）');
  for (const [, r] of reqs) {
    const u = r.url.replace(/^https:\/\//, '');
    console.log(`${r.at} ${r.method.padEnd(7)} post=${String(r.postLen).padStart(5)}B cookie=${r.cookie} ${r.ctype} | ${u.slice(0, 150)}`);
    if (r.postLen && r.postLen < 400 && r.url.includes('fcg')) console.log('        postData:', '见下');
  }
} catch (e) {
  console.log('失败', String(e && e.message));
} finally {
  try { ws && ws.close(); } catch { /* */ }
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* */ }
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); } catch { /* */ }
  process.exit(0);
}
