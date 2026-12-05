/**
 * 全量回归：发版前准备那一步跑这一个就够。
 * 平时改一行不用跑 —— 只跑改动涉及的那个 _t_xxx.mjs。
 *
 *   node _t_all.mjs                # 跑 MPV 链路 + 网页版 + 纯逻辑（客户端组默认跳过）
 *   node _t_all.mjs kugou          # 只跑文件名含 kugou 的（点名就跑，含客户端组）
 *   node _t_all.mjs --with-client  # 连客户端那一组一起跑
 *   node _t_all.mjs --list         # 只列清单，不跑
 *
 * 2026-12-05 用户口径：客户端那一套（网易云 / 酷狗 / QQ 客户端本身 + CDP/UI 点击）
 * 不进全量 —— 那块代码一直稳定、也不再研究，真出问题再说。全量只覆盖
 * MPV（三源直链/队列/封面）、网页版（127.0.0.1:58123）和纯逻辑。
 */
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/* 依赖音乐客户端软件本身（开着它、点它的 UI、读它的窗口/CDP）的测试。
   留在这里不删 —— 以后要碰客户端代码，先单个跑通再 --with-client 跑这组。 */
const CLIENT = new Set([
  '_t_addplay.mjs',        /* 网易云客户端 playSongs，走 CDP 9229 */
  '_t_fast.mjs',           /* 网易云客户端 fastPlay，走 CDP 9229 */
  '_t_smoke.mjs',          /* 读客户端状态：nowplaying / progress / liked / lyric / playlists / chart */
  '_t_kugou_vip.mjs',      /* 开酷狗浏览器 dump 会员中心 */
  '_t_kugou_vip2.mjs',     /* 酷狗浏览器打 roleinfo */
  '_t_kugou_vip3.mjs',     /* 用配置里的酷狗客户端凭据打 roleinfo */
  '_t_kugou_vip4.mjs',     /* 用客户端 cookie 离线打 roleinfo */
  '_t_qq.mjs',             /* 开 QQ 登录窗口 */
  '_t_qq_wait.mjs',        /* 等一次 QQ 登录（开/复用窗口） */
  '_t_qq_client.mjs',      /* 真让 QQ 音乐客户端放歌 */
  '_t_qq_client_fix.mjs',  /* QQ 客户端在跑时点歌 */
  '_t_qq_playlist.mjs',    /* 歌单交给 QQ 客户端放 */
  '_t_qq_sign3.mjs',       /* QQ 页面 CDP 抓 webpack 签名 */
  '_t_qq_sign4.mjs',       /* 同上 */
  '_t_qq_sign5.mjs',       /* 同上 */
]);

const argv = process.argv.slice(2);
const flags = argv.filter((a) => a.startsWith('--')).map((a) => a.toLowerCase());
const withClient = flags.includes('--with-client');
const listOnly = flags.includes('--list');
const filter = argv.filter((a) => !a.startsWith('--')).join('').toLowerCase();
const here = dirname(fileURLToPath(import.meta.url));

let files = readdirSync(here)
  .filter((f) => /^_t_.*\.mjs$/.test(f) && f !== '_t_all.mjs')
  .filter((f) => !filter || f.toLowerCase().includes(filter))
  .sort();

/* 点名（带过滤词）就按点名的来；默认把客户端组摘掉 */
let skipped = [];
if (!withClient && !filter) {
  skipped = files.filter((f) => CLIENT.has(f));
  files = files.filter((f) => !CLIENT.has(f));
}

if (!files.length) {
  console.log(filter ? `没有匹配「${filter}」的测试文件` : '没找到任何 _t_*.mjs');
  process.exit(1);
}

if (listOnly) {
  console.log(`将跑 ${files.length} 个：`);
  for (const f of files) console.log(`  ${f}`);
  if (skipped.length) {
    console.log(`\n跳过 ${skipped.length} 个（客户端组，--with-client 可跑）：`);
    for (const f of skipped) console.log(`  ${f}`);
  }
  process.exit(0);
}

const t0 = Date.now();
const fails = [];
for (const f of files) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [join(here, f)], { cwd: here, encoding: 'utf8' });
  const ms = Date.now() - t;
  if (r.status === 0) {
    console.log(`✓ ${f.padEnd(24)} ${ms}ms`);
    continue;
  }
  fails.push(f);
  console.log(`✗ ${f.padEnd(24)} ${ms}ms  (exit ${r.status})`);
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n');
  for (const line of out.slice(-15)) console.log(`    ${line}`);
}

const total = ((Date.now() - t0) / 1000).toFixed(1);
const skipNote = skipped.length ? `，跳过 ${skipped.length} 个客户端组` : '';
console.log(`\n${files.length} 个文件${skipNote}，${fails.length ? `${fails.length} 个失败：${fails.join(', ')}` : '全部通过'}，共 ${total}s`);
process.exit(fails.length ? 1 : 0);
