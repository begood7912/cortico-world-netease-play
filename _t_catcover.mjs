import { chartCatalogLive } from './src/chartcat.js';
import { warmCatCovers, CAT_COVER_DIR, readCatCover } from './src/chartcovers.js';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const cat = await chartCatalogLive({});
const t0 = Date.now();
const r = await warmCatCovers(cat);
console.log('warm', JSON.stringify(r), `${Date.now() - t0}ms`, CAT_COVER_DIR);

let n = 0;
let bytes = 0;
for (const s of ['netease', 'kugou', 'qq']) {
  let c = 0;
  try {
    for (const f of readdirSync(join(CAT_COVER_DIR, s))) { c += 1; bytes += statSync(join(CAT_COVER_DIR, s, f)).size; }
  } catch { /* 没有目录 */ }
  console.log(s, c);
  n += c;
}
console.log('文件', n, '总大小', (bytes / 1024).toFixed(0) + ' KB');
const one = readCatCover('netease', '3778678');
console.log('抽查 heat:', one ? `${one.mime} ${one.buf.length}B` : '没有');
