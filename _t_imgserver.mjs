/** 临时联调：58125 上把网页和 /img 起起来，/api/invoke 转给真宿主 58123。
 *  只为验收封面能不能出来，跑完就退。 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readCatCover } from './src/chartcovers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const IMG_HOST = /(^|\.)(music\.126\.net|126\.net|imge\.kugou\.com|y\.gtimg\.cn)$/i;
const REF = (h) => (/126\.net$/i.test(h) ? 'https://music.163.com/'
  : /kugou\.com$/i.test(h) ? 'https://www.kugou.com/' : 'https://y.qq.com/');
const PAGE = readFileSync(new URL('./webui/web-search.html', import.meta.url), 'utf8');

createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1:58125');
  if (url.pathname === '/search' || url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(PAGE);
    return;
  }
  if (url.pathname === '/img') {
    const raw = url.searchParams.get('u') || '';
    let t = null;
    try { t = new URL(raw); } catch { t = null; }
    if (!t || !IMG_HOST.test(t.hostname)) { res.writeHead(400); res.end('bad'); return; }
    const r = await fetch(t.href, {
      headers: { 'User-Agent': UA, Referer: REF(t.hostname), Accept: 'image/*,*/*' },
      redirect: 'follow', signal: AbortSignal.timeout(15000),
    });
    const buf = Buffer.from(await r.arrayBuffer());
    res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'public, max-age=21600' });
    res.end(buf);
    return;
  }
  if (url.pathname === '/catimg') {
    const hit = readCatCover(url.searchParams.get('s') || '', url.searchParams.get('id') || '');
    if (!hit) { res.writeHead(404); res.end('no'); return; }
    res.writeHead(200, { 'Content-Type': hit.mime, 'Cache-Control': 'public, max-age=604800' });
    res.end(hit.buf);
    return;
  }
  if (url.pathname === '/api/invoke') {
    let body = '';
    for await (const c of req) body += c;
    const r = await fetch('http://127.0.0.1:58123/api/invoke', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body || '{}',
    });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  if (url.pathname === '/api/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }
  res.writeHead(404);
  res.end('nope');
}).listen(58125, '127.0.0.1', () => console.log('mock up on 58125'));
