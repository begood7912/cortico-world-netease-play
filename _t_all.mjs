/**
 * 全量回归：发版前准备那一步跑这一个就够。
 * 平时改一行不用跑 —— 只跑改动涉及的那个 _t_xxx.mjs。
 *
 *   node _t_all.mjs            # 跑全部
 *   node _t_all.mjs kugou      # 只跑文件名含 kugou 的
 */
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const filter = String(process.argv[2] || '').toLowerCase();

const files = readdirSync(here)
  .filter((f) => /^_t_.*\.mjs$/.test(f) && f !== '_t_all.mjs')
  .filter((f) => !filter || f.toLowerCase().includes(filter))
  .sort();

if (!files.length) {
  console.log(filter ? `没有匹配「${filter}」的测试文件` : '没找到任何 _t_*.mjs');
  process.exit(1);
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
console.log(`\n${files.length} 个文件，${fails.length ? `${fails.length} 个失败：${fails.join(', ')}` : '全部通过'}，共 ${total}s`);
process.exit(fails.length ? 1 : 0);
