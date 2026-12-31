/**
 * 4.0.23（用户口径 2026-12-09）：榜单目录的封面基本不会变 —— 直接存本地，别再每次现取。
 *
 * · 存哪儿：`data/chartcovers/<source>/<id>.img`（二进制原样，不带后缀，取的时候按头判类型）
 * · 什么时候存：后端拿榜单目录时顺手在后台把 149 张全下一遍（并发 4，单张 8 MB 上限）
 * · 什么时候刷新：文件不存在、或空文件才重下；已经有了就一直用本地的
 * · 前端怎么拿：`/catimg?s=netease&id=3778678` → webapi 直接读盘回字节
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './store.js';

export const CAT_COVER_DIR = join(DATA_DIR, 'chartcovers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

const refOf = (host) => (/126\.net$/i.test(host) ? 'https://music.163.com/'
  : /kugou\.com$/i.test(host) ? 'https://www.kugou.com/'
    : 'https://y.qq.com/');

/* 4.0.45：`.` 也一起挡掉。原来保留点号，`..` 能整段活下来 ——
   /catimg?s=.. 就会往上跳一级到 data 目录读 `<id>.img`。
   榜单源和 id 全是字母数字，去掉点不影响任何正常文件名。 */
const safe = (s) => String(s || '').replace(/[^\w-]/g, '_');
/* 4.0.46：封面抓取不再自动跟跳转；每一跳都校验协议 + 公网主机（挡 localhost/内网 SSRF），
   并且只接受位图（同一个 /img 的口径）。 */
const COVER_RASTER = /^image\/(jpeg|jpg|png|gif|webp|avif|bmp)$/i;
function privateHost(h) {
  const x = String(h || '').toLowerCase();
  return x === 'localhost' || x === '::1' || x === '[::1]'
    || /^127\./.test(x) || /^10\./.test(x) || /^192\.168\./.test(x)
    || /^169\.254\./.test(x) || /^172\.(1[6-9]|2\d|3[01])\./.test(x) || /^0\./.test(x);
}
function coverUrlOk(raw, base) {
  let u = null;
  try { u = base ? new URL(String(raw || ''), base) : new URL(String(raw || '')); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || privateHost(u.hostname)) return null;
  return u;
}
async function fetchCoverUrl(u, { timeoutMs = 15000 } = {}) {
  let cur = coverUrlOk(u);
  if (!cur) return null;
  for (let hop = 0; hop <= 2; hop += 1) {
    let r = null;
    try {
      r = await fetch(cur.href, {
        headers: { 'User-Agent': UA, Referer: refOf(cur.hostname), Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch { return null; }
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      try { await r.body?.cancel(); } catch { /* 放掉 3xx body */ }
      if (!loc) return null;
      cur = coverUrlOk(loc, cur.href);
      if (!cur) return null;
      continue;
    }
    return r;
  }
  return null;
}
function ctOk(r) {
  if (!r || !r.ok) return false;
  const ct = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  return COVER_RASTER.test(ct);
}


export function catCoverPath(source, id) {
  return join(CAT_COVER_DIR, safe(source), `${safe(id)}.img`);
}

/** 按文件头判类型，给浏览器正确的 Content-Type */
export function mimeOf(buf) {
  if (!buf || !buf.length) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49) return 'image/webp';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  return 'image/jpeg';
}

/** 本地已经存过就返回字节（含类型），没有就返回 null */
export function readCatCover(source, id) {
  const p = catCoverPath(source, id);
  try {
    if (!existsSync(p)) return null;
    if (statSync(p).size < 200) return null;      // 抓下来是半截/空文件，当没有
    const buf = readFileSync(p);
    return { buf, mime: mimeOf(buf) };
  } catch {
    return null;
  }
}

/** 一张榜封面：有本地文件就用本地的；没有就现取一张存下来。
 *  网易云的目录图是原尺寸 PNG（一张 150 KB），存本地前先让它给 120×120 的小图。 */
export async function ensureCatCover(source, id, url) {
  const hit = readCatCover(source, id);
  if (hit) return hit;
  let u = String(url || '');
  if (!/^https?:/i.test(u)) return null;
  const u0 = coverUrlOk(u);
  if (!u0) return null;
  if (/music\.126\.net$/i.test(u0.hostname)) {
    u += `${u.includes('?') ? '&' : '?'}param=120y120`;
  }
  try {
    const r = await fetchCoverUrl(u);
    if (!ctOk(r)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) return null;
    const p = catCoverPath(source, id);
    mkdirSync(join(CAT_COVER_DIR, safe(source)), { recursive: true });
    writeFileSync(p, buf);
    return { buf, mime: mimeOf(buf) };
  } catch {
    return null;
  }
}

/** 单张 CDN 图取成 dataURL（宿主面板的 webview 断外网时，前端就靠这个显示封面）。
 *  失败返回空串；返回体超过 1 MB 的不要（列表里用不上那么大的）。 */
export async function coverDataUrlOf(url) {
  const u = String(url || '');
  if (!/^https?:/i.test(u)) return '';
  try {
    const u0 = coverUrlOk(u);
    if (!u0) return '';
    const host = u0.hostname;
    /* 网易云原图动辄几百 KB（转成 dataURL 更大），列表里只要小图 */
    const fetchUrl = (host.includes('music.126.net') && !/[?&]param=/.test(u))
      ? `${u}${u.includes('?') ? '&' : '?'}param=90y90`
      : u;
    const r = await fetchCoverUrl(fetchUrl, { timeoutMs: 12000 });
    if (!ctOk(r)) return '';
    const ct = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 1024 * 1024) return '';
    return `data:${ct};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

/** 一批图转 dataURL：并发 4，最多 40 张（够一屏用，别把对端打急） */
export async function coverDataUrls(urls, { limit = 40, concurrency = 4 } = {}) {
  const list = [...new Set((Array.isArray(urls) ? urls : []).map(String).filter(Boolean))].slice(0, limit);
  const out = {};
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const url = list[next++];
      const data = await coverDataUrlOf(url);
      if (data) out[url] = data;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()));
  return out;
}

/** 本地已有的榜封面读成 dataURL（不联网，给面板用） */
export function catCoverDataUrl(source, id) {
  const hit = readCatCover(source, id);
  if (!hit) return '';
  return `data:${hit.mime};base64,${hit.buf.toString('base64')}`;
}

/** 后台把目录里所有榜的封面下一遍（已经有本地文件的跳过）。不阻塞调用方。 */export function warmCatCovers(cat) {
  const jobs = [];
  for (const s of (cat && cat.sources) || []) {
    for (const g of (s.groups || [])) {
      for (const it of (g.items || [])) {
        if (!it || !it.cover) continue;
        jobs.push([s.key, String(it.id), String(it.cover)]);
      }
    }
  }
  if (!jobs.length) return Promise.resolve({ total: 0, got: 0 });

  let next = 0;
  let got = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [src, id, url] = jobs[next++];
      if (readCatCover(src, id)) { done += 1; got += 1; continue; }
      const r = await ensureCatCover(src, id, url).catch(() => null);
      done += 1;
      if (r) got += 1;
    }
  };
  const n = Math.min(4, jobs.length);
  return Promise.all(Array.from({ length: n }, () => worker()))
    .then(() => ({ total: jobs.length, got }))
    .catch(() => ({ total: jobs.length, got }));
}
