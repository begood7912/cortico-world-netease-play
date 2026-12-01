/**
 * 0.2.87 探针：音乐搜索页后端（三源并行 + 相关度排序 + 歌手模式）
 * 跑法：node _t_searchpage.mjs
 */
import { readFileSync } from 'node:fs';
import { searchAll } from './src/searchpanel.js';

const raw = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const cfg = (raw.worlds && raw.worlds['netease-play']) || {};

const show = (r) => {
  if (!r.ok) return console.log('  ! 失败:', r.error);
  console.log(`  模式=${r.mode}  主题=${r.kw}  第${r.page}页`);
  for (const c of ['netease', 'kugou', 'qq']) {
    const col = r.cols[c];
    console.log(`  [${c}] ok=${col.ok} total=${col.total} error=${col.error || '-'}${col.artistName ? ` artist=${col.artistName}` : ''}`);
    for (const it of col.list.slice(0, 5)) {
      console.log(`    ${it.rel} ${it.name} / ${it.artist} / ${it.duration}s${it.vip ? ' VIP' : ''}`
        + ` ids=${JSON.stringify({ id: it.id, hash: it.hash, songmid: it.songmid, mediaMid: it.mediaMid })}`);
    }
  }
};

for (const kw of ['晴天', '周杰伦', '雪霁天光']) {
  const t0 = Date.now();
  const r = await searchAll(cfg, { kw, page: 1 });
  console.log(`\n== ${kw}  ${Date.now() - t0}ms`);
  show(r);
}

const t1 = Date.now();
const r2 = await searchAll(cfg, { kw: '晴天', page: 2 });
console.log(`\n== 晴天 第2页  ${Date.now() - t1}ms`);
show(r2);
