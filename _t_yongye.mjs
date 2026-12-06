import { neteaseUrl } from './src/playlink.js';
const r = await neteaseUrl({}, '1321617438', 10000);
console.log(JSON.stringify({ ok: r.ok, host: r.url ? new URL(r.url).host : '', url: r.url }));
