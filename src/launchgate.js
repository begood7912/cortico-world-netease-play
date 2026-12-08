/**
 * 跨进程的「冷启动闸」。
 *
 * 为什么需要：各音源客户端（网易云 / QQ 音乐 / 酷狗）的「最近一次启动时间」以前只记在
 * 模块级变量里，进程一换就清零 —— 陪听每重启一次宿主、或者跑一串会碰播放的测试，
 * 每个进程都会把同一个客户端再拉一遍，用户看到的就是「同一个客户端连着弹两三次」。
 * 把时间戳落到 data 目录，跨进程共享，几十秒内同一个音源只允许冷启一次。
 *
 * 只挡「冷启」：已经跑着的客户端该用就用，不受这个闸影响。
 */
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, ensureDir } from './store.js';

/* 一个音源一个文件（data\.launch-gate\<音源>.json）。
   以前是一张总表 .launch-gate.json，谁写都整份覆盖：并行跑测试时几个进程互相把别人的
   记录刷掉，跨进程闸就时灵时不灵。改成按音源分文件，各写各的，不再互相踩。 */
const GATE_DIR = join(DATA_DIR, '.launch-gate');

function fileOf(name) {
  const key = str(name).replace(/[^\w\-.]/g, '_') || '_';
  return join(GATE_DIR, `${key}.json`);
}

/** 这个音源最近 ms 毫秒内被冷启过没有（看落盘时间戳，跨进程有效）。 */
export function launchRecent(name, ms = 45000) {
  let at = 0;
  try { at = Number(JSON.parse(readFileSync(fileOf(name), 'utf8')).at || 0); } catch { at = 0; }
  return at > 0 && Date.now() - at < ms;
}

/** 记一笔冷启时间。 */
export function noteLaunch(name) {
  try {
    ensureDir(GATE_DIR);
    writeFileSync(fileOf(name), JSON.stringify({ at: Date.now() }), 'utf8');
  } catch { /* 记不下就退回「没闸」，不影响启动 */ }
}

/** 清掉某个音源的记录（用户手动重启客户端后想立刻再拉一次时用）。 */
export function clearLaunch(name) {
  try { unlinkSync(fileOf(name)); } catch { /* 没有就不挡 */ }
}

function str(v) {
  return String(v == null ? '' : v).trim();
}
