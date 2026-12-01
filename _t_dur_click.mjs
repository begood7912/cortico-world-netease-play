/* 验证 0.2.82：点时长那一列 = 强制用那一家的 MPV 后端放（不动默认档）。
   等价于前端 playKind 的载荷：playArgsOf(t, { source: 'mpv-xxx' })。
   用法：node _t_dur_click.mjs [netease|kugou|qq] */
import { readFileSync } from 'node:fs';
import { playOnBackend } from './src/playerplay.js';
import { status } from './src/mpvio.js';

const CFG_PATH = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const readCfg = () => JSON.parse(readFileSync(CFG_PATH, 'utf8')).worlds['netease-play'] || {};
const w0 = readCfg();
console.log('点击前 默认档 =', w0.playerBackend);

const kinds = process.argv[2] ? [process.argv[2]] : ['netease', 'kugou', 'qq'];
for (const kind of kinds) {
  const backend = `mpv-${kind}`;
  const t0 = Date.now();
  const r = await playOnBackend(w0, { title: '晴天', artist: '周杰伦', needDuration: false }, 'probe', backend, { crossSource: false });
  const ms = Date.now() - t0;
  console.log(`[${kind}] → ${backend} ${ms}ms ok=${r.ok} title=${r.title || ''} artist=${r.artist || ''} msg=${(r.reason || r.message || r.error || '').slice(0, 80)}`);
  await new Promise((x) => setTimeout(x, 900));
  const s = await status();
  console.log(`     MPV 现在：playing=${s.playing} ${s.title || ''} / ${s.artist || ''}`);
  await new Promise((x) => setTimeout(x, 1800));
}
const w1 = readCfg();
console.log('点击后 默认档 =', w1.playerBackend, w1.playerBackend === w0.playerBackend ? '（未变，符合预期）' : '（被改了，有问题！）');
process.exit(0);
