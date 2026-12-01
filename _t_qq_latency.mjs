/** 0.2.74 诊断：QQ 点歌「点击→出声」各段耗时（只测网络与取链，不碰 mpv，不影响正在放的歌）。 */
import fs from 'node:fs';
import { qqVkey, qqTierOf, qqSearch } from './src/qqpanel.js';

const host = JSON.parse(fs.readFileSync('D:/Programs/Coopanion/data/home/companion/config.json', 'utf8'));
const cfg = { ...(host.worlds?.['netease-play'] || {}), playerBackend: 'mpv-qq' };
console.log('qqTier 配置 =', JSON.stringify(cfg.qqTier), '| qqTierOf =', qqTierOf(cfg));

const pool = JSON.parse(fs.readFileSync('data/reco-pool-qq.json', 'utf8'));
const songs = (pool.songs || pool).slice(0, 6);

for (const s of songs) {
  const t0 = Date.now();
  const got = await qqVkey(cfg, s.songmid, { mediaMid: s.mediaMid || s.songmid, tier: qqTierOf(cfg) });
  const t1 = Date.now();
  const tried = (got && got.tried) ? got.tried.length : 0;
  console.log(
    `${String(s.name).padEnd(18)} vkey ${String(t1 - t0).padStart(4)}ms | 请求次数=${tried} | 档=${got.tierLabel || '-'}`
    + ` | preview=${got.preview} | ok=${got.ok}${got.ok ? '' : ' err=' + (got.error || got.msg)}`,
  );
  // 首字节：直链 HEAD 能不能秒回（mpv 要等这段才会出声）
  if (got.ok) {
    const t2 = Date.now();
    try {
      const r = await fetch(got.url, { method: 'GET', headers: { Range: 'bytes=0-1', 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
      await r.arrayBuffer();
      console.log(`   首字节 ${Date.now() - t2}ms | HTTP ${r.status} | ${r.headers.get('content-length') || '?'}B`);
    } catch (e) { console.log(`   首字节失败 ${Date.now() - t2}ms ${e.message}`); }
  }
}

// 没有 songmid 时的兜底：搜歌要多久
for (const s of songs.slice(0, 2)) {
  const t3 = Date.now();
  const hit = await qqSearch(`${s.name} ${s.artist}`.trim(), { pagesize: 10 });
  console.log(`搜索「${s.name} ${s.artist}」 ${Date.now() - t3}ms | 结果 ${((hit && hit.list) || []).length} 首`);
}
