/* 临时联调：把网页产物改成「软件里」的行为（ctx.web=false），后端用真 src/panel.js，
   验证 dataURL 封面链路不需要重启宿主。用完即删。 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { panelInvoke } from './src/panel.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 58126;
const html = readFileSync(join(HERE, 'webui', 'web-search.html'), 'utf8')
  .replace('web: true', 'web: false')
  .replaceAll('127.0.0.1:58123', '127.0.0.1:58126');

http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/ping')) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, name: 'cortico-world-netease-play', version: 'test' }));
    return;
  }
  if (req.url.startsWith('/api/')) {
    let body = '';
    for await (const c of req) body += c;
    try {
      const q = JSON.parse(body || '{}');
      const out = await panelInvoke(null, q.panel, q.method, q.args);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(e && e.message) }));
    }
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}).listen(PORT, '127.0.0.1', () => console.log('dataui on', PORT));
