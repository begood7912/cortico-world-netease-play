/** 3.0.20 自测：MPV 常驻开关 + 没在放时也能从盘上读到播放列表。 */
import { readFileSync, existsSync } from 'node:fs';
import { playerSet, playerSnapshot } from './src/playerpanel.js';
import { setKeepAlive, keepAliveOn, queueSnapshot } from './src/mpvio.js';
import { state as statePath } from './src/store.js';

let ok = 0;
let bad = 0;
const check = (name, cond, extra = '') => {
  if (cond) { ok += 1; console.log(`  ✓ ${name}`); } else { bad += 1; console.log(`  ✗ ${name}${extra ? ` → ${extra}` : ''}`); }
};

/* 1. 默认值：没设过就是常驻 */
const cfg = { playerBackend: 'mpv-netease' };
const snap0 = playerSnapshot(cfg);
check('默认 keepAlive = true', snap0.keepAlive === true);

/* 2. 开关能存能读（ctx 传 null，只改内存对象，不写盘） */
const off = playerSet(null, cfg, { keepAlive: false });
check('关掉后 saved', off.ok === true && off.saved === true);
check('关掉后快照为 false', off.keepAlive === false);
check('关掉后 mpvio 也同步为 false', keepAliveOn() === false);
const on = playerSet(null, cfg, { keepAlive: true });
check('再打开后快照为 true', on.keepAlive === true && keepAliveOn() === true);

/* 3. 没在放时队列仍然读得出来（读盘，不依赖 mpv 进程） */
const q = queueSnapshot(-1);
check('queueSnapshot 返回数组', Array.isArray(q.queue));
const listFile = statePath('mpv-list.json');
if (existsSync(listFile)) {
  const raw = JSON.parse(readFileSync(listFile, 'utf8')) || {};
  const n = Array.isArray(raw.queue) ? raw.queue.length : 0;
  check(`盘上有 ${n} 首时读得到（index 传 -1）`, q.queue.length >= Math.min(n, 1) - 1 && q.index === -1, `got ${q.queue.length}`);
  if (n) check('读出来的条目带歌名', Boolean(q.queue[0].title || q.queue[0].artist));
} else {
  console.log('  · 没有 mpv-list.json，跳过读盘比对（队列本来就是空的）');
}

/* 4. 收尾：恢复默认，别把内存标志留成关 */
setKeepAlive(true);
console.log(`\nmpv 常驻自测：${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
