/** 验证「换一批」之后 10 秒自动挑歌 + 「我挑中了《X》」这条链路（离线，用真实推荐数据） */
import { readFileSync } from 'node:fs';
import { pickIdleSong } from './src/idle.js';
import { chainStateOf } from './src/chain.js';

const cfg = {
  playerBackend: 'mpv-kugou',
  chainChartsKg: ['8888', '51341'],
  embedModel: 'bge-m3:latest',
  ollamaUrl: 'http://127.0.0.1:11434',
};

const rec = JSON.parse(readFileSync('data/recommend.json', 'utf8'));
const items = (rec.items || []).map((x) => x.name);
console.log('当前推荐卡 5 首:', items.join(' / '));

let inTop = 0;
for (let i = 0; i < 10; i += 1) {
  const p = await pickIdleSong(cfg);
  const ok = p && items.includes(p.name);
  if (ok) inTop += 1;
  console.log(`  第${i + 1}次挑: ${p ? `${p.name} - ${p.artist}` : 'null'}${ok ? ' ✓在推荐里' : ' ✗'}`);
}
console.log(`10 次里落在推荐 5 首之内: ${inTop}/10`);

/* 状态机：换了榜之后 10 秒窗口 */
const base = { name: '晴天', artist: '周杰伦' };
const running = { origin: 'her-offer', base, count: 2, closed: null };
console.log('\n状态机：');
console.log('  刚点换一批（waitMs=10000）→', JSON.stringify(chainStateOf({ chain: running, offer: null, waitMs: 10000 })));
console.log('  10 秒后有预告           →', JSON.stringify(chainStateOf({ chain: running, offer: { name: '南山南', kind: 'preview' }, waitMs: 0 })));
console.log('  接力已停                 →', JSON.stringify(chainStateOf({ chain: { ...running, closed: { reason: 'startup' } }, offer: { name: '南山南', kind: 'preview' }, waitMs: 0 })));
