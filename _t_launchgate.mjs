/** launchgate 自测：闸本身 + 跨进程可见性。 */
import { spawnSync } from 'node:child_process';
import { launchRecent, noteLaunch, clearLaunch } from './src/launchgate.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0;
let bad = 0;
function check(name, cond) {
  if (cond) { ok += 1; console.log(`  ✓ ${name}`); } else { bad += 1; console.log(`  ✗ ${name}`); }
}

clearLaunch('__t_a__');
check('没记录过 → 不挡', launchRecent('__t_a__') === false);

noteLaunch('__t_a__');
check('记过 → 挡', launchRecent('__t_a__', 45000) === true);
await sleep(5); // 1ms 窗口：同一毫秒内记账会算「还在窗口内」，先隔开再判
check('窗口很短时也不算挡', launchRecent('__t_a__', 1) === false);

clearLaunch('__t_a__');
check('清掉 → 不挡', launchRecent('__t_a__') === false);

/* 跨进程：子进程写，父进程读 */
const child = spawnSync(process.execPath, [
  '-e',
  "import('./src/launchgate.js').then(m => { m.clearLaunch('__t_b__'); m.noteLaunch('__t_b__'); })",
], { cwd: process.cwd(), encoding: 'utf8' });
check('子进程写入成功', child.status === 0);
check('父进程读得到（跨进程有效）', launchRecent('__t_b__', 45000) === true);
clearLaunch('__t_b__');

await sleep(60);
check('冷却随时间失效', launchRecent('__t_a__') === false);

console.log(`\nlaunchgate 自测：${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
