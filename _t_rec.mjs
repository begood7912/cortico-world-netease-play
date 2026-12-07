/**
 * 一次性排查：听歌流水在「入库」这一段的质量。
 * 只读，不改任何数据。用法：node _t_rec.mjs [最近多少行，默认 600]
 *
 * 4.0.18：流水已迁进 data/listen-stats.json 并把原文件改名归档（listening.migrated-*.jsonl）。
 * 这里不再写死 listening.jsonl —— 找不到就自动挑最新的归档文件；归档也没有就直接说明退出。
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, 'data');
const N = Math.max(50, Number(process.argv[2]) || 600);

function pickFlowFile() {
  const live = join(DATA, 'listening.jsonl');
  if (existsSync(live)) return live;
  const arch = readdirSync(DATA)
    .filter((f) => /^listening\.migrated-.*\.jsonl$/.test(f))
    .sort()
    .pop();
  return arch ? join(DATA, arch) : '';
}
const FILE = pickFlowFile();
if (!FILE) {
  console.log('没有流水文件（data/listening.jsonl 与 listening.migrated-*.jsonl 都不在）——4.0.18 起听歌事实已在 listen-stats.json，这个脚本无从检查。');
  process.exit(0);
}
console.log(`流水文件：${FILE.replace(HERE, '.')}`);

const raw = readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
const rows = raw.slice(-N).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const hasId = (r) => !!(String(r.sid || '').trim() || String(r.id || '').trim() || String(r.qmid || '').trim());
const byClient = new Map();
for (const r of rows) {
  const c = String(r.client || 'netease-client');
  const one = byClient.get(c) || { n: 0, noId: 0 };
  one.n += 1;
  if (!hasId(r)) one.noId += 1;
  byClient.set(c, one);
}

console.log(`读 ${raw.length} 行，取最近 ${rows.length} 行`);
console.log('\n按客户端：');
for (const [c, v] of [...byClient].sort((a, b) => b[1].n - a[1].n)) {
  console.log(`  ${c.padEnd(15)} ${String(v.n).padStart(4)} 行，缺 ID ${String(v.noId).padStart(4)} 行（${Math.round((v.noId / v.n) * 100)}%）`);
}

// 同一个 at（同一遍）分组的质量
const groups = new Map();
for (const r of rows) {
  const k = String(r.at || '');
  if (!k) continue;
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(r);
}
let multi = 0;
let secDup = 0;
let idSplit = 0;
let idMissFirst = 0;
const badSamples = [];
for (const [at, g] of groups) {
  if (g.length > 1) multi += 1;
  const secs = new Set();
  let dup = false;
  for (const r of g) {
    const s = String(r.sec);
    if (secs.has(s)) dup = true;
    secs.add(s);
  }
  if (dup) { secDup += 1; if (badSamples.length < 5) badSamples.push([at, 'sec 重复', g.map((x) => x.sec).join(',')]); }
  const ids = new Set(g.map((r) => String(r.sid || r.id || '').trim()).filter(Boolean));
  if (ids.size > 1) { idSplit += 1; if (badSamples.length < 5) badSamples.push([at, '同遍 ID 不一致', [...ids].join(' / ')]); }
  if (!hasId(g[0]) && g.some(hasId)) { idMissFirst += 1; if (badSamples.length < 5) badSamples.push([at, '头几行缺 ID、后面才有', `${g[0].t}`]); }
}

console.log(`\n按「一遍」（at 相同）分 ${groups.size} 组：`);
console.log(`  多行组：${multi}`);
console.log(`  组内 sec 有重复：${secDup}`);
console.log(`  组内 ID 不一致：${idSplit}`);
console.log(`  头行缺 ID 但后面补上了：${idMissFirst}`);

if (badSamples.length) {
  console.log('\n样例：');
  for (const [at, why, detail] of badSamples) console.log(`  ${at}  ${why}  ${detail}`);
}

// 最近 30 行的原样形状（看一眼字段）
console.log('\n最近 3 行：');
for (const r of rows.slice(-3)) console.log('  ' + JSON.stringify(r));
