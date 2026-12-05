/** 2026-12-05：验 src/webapi.js 的端口处理 —— 起、改配置搬家、端口占用恢复。
 *  只用 58199/58200/58198 这几个冷门端口，不碰宿主正在用的 58123。 */
import { startWebApi, noteCfg } from './src/webapi.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ping = async (port) => {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(2000) });
    const j = await r.json();
    return j && j.ok ? j.port : `bad:${r.status}`;
  } catch (e) { return `fail:${e.message}`; }
};

let bad = 0;
const check = (label, got, want) => {
  const ok = String(got) === String(want);
  console.log(`${ok ? '✔' : '✗'} ${label}  →  ${got}${ok ? '' : `（期望 ${want}）`}`);
  if (!ok) bad++;
};

/* 1) 起在 58199 */
const r1 = startWebApi({ webPort: 58199 }, {});
check('startWebApi 返回端口', r1.port, 58199);
await sleep(500);
check('58199 可 ping', await ping(58199), 58199);

/* 2) 重复调用不该起第二份 */
const r2 = startWebApi({ webPort: 58199 }, {});
check('重复 start 仍是 58199', r2.port, 58199);
check('58199 仍只有一份在服务', await ping(58199), 58199);

/* 3) 改配置换端口 → 不用重启就搬过去 */
noteCfg({ webPort: 58200 }, {});
await sleep(600);
check('改配置后 58200 可 ping', await ping(58200), 58200);
const old = await ping(58199);
check('旧端口 58199 已放开', String(old).startsWith('fail') ? 'fail' : old, 'fail');

/* 4) 目标端口被占 → 不崩、不留半死状态；放开后再调能起 */
const net = await import('node:net');
const blocker = net.createServer();
await new Promise((res) => blocker.listen(58198, '127.0.0.1', res));
noteCfg({ webPort: 58198 }, {});
await sleep(600);
const blocked = await ping(58198);      /* 打到占用者身上，不是我们的 */
check('端口被占时我们的服务没起来（58200 也已关）', String(await ping(58200)).startsWith('fail') ? 'fail' : 'still-up', 'fail');
/* 占用者要先把接进来的连接掐掉，否则 close 会等 keep-alive 连接 */
try { blocker.closeAllConnections(); } catch { /* 老 Node 没有 */ }
blocker.close();
await sleep(300);
noteCfg({ webPort: 58198 }, {});        /* 再递一次配置，应自动起来 */
await sleep(700);
check('占用解除后自动恢复', await ping(58198), 58198);

console.log(bad ? `\n✗ ${bad} 项不符` : '\n✔ 全过');
process.exit(bad ? 1 : 0);
