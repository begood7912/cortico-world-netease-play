/* 0.2.81 跨源并行实测：
   ① mpv-qq 正常歌 —— 应 200~300ms 出结果（主源成功，另一家不该发搜索）
   ② mpv-qq 找不到的歌 —— 看最坏耗时（并行后应 ≈ 2~3s，而不是各家相加 4~5s） */
import { readFileSync } from 'node:fs';
import { playOnBackend } from './src/playerplay.js';

const CFG = JSON.parse(readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const w = (CFG.worlds || {})['netease-play'] || {};

async function run(label, song) {
  const t0 = Date.now();
  const r = await playOnBackend(w, song, 'probe', 'mpv-qq', { crossSource: true });
  console.log(`${label} ${Date.now() - t0}ms →`, JSON.stringify({
    ok: r && r.ok, title: r && r.title, message: r && (r.message || r.error), switchedTo: r && r.switchedFrom ? r.switchedTo : '',
  }));
  return r;
}

await run('[正常歌]', { title: '晴天', artist: '周杰伦', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho', id: '97773' });
await new Promise((r) => setTimeout(r, 1000));
await run('[查无此歌]', { title: '这个歌名根本不存在zzzq', artist: '没有人' });
process.exit(0);
