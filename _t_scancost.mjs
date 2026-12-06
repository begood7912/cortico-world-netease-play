/* 基准：播放时拿一个 ID 去全库扫一遍，到底要多久。
   三种口径都测：① 内存里线性扫 ② 内存里先建索引再查 ③ 冷启动读盘+解析+扫。 */
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

const FILE = './data/trackdb.json';
const rawText = readFileSync(FILE, 'utf8');
const db = JSON.parse(rawText);
const keys = Object.keys(db);
const vals = keys.map((k) => db[k]);
console.log(`记录数：${keys.length}，文件 ${(Buffer.byteLength(rawText) / 1024).toFixed(1)} KB\n`);

const TARGET = '27987399';

/* ① 线性扫：每个字段都看一眼（id / hash / songmid） */
function linearScan(target) {
  const hit = [];
  for (const k of keys) {
    const v = db[k];
    if (!v) continue;
    if (v.id === target || v.hash === target || v.songmid === target) hit.push(k);
  }
  return hit;
}

/* ② 建索引：Map<id 值, key[]>，之后 O(1) */
function buildIndex() {
  const m = new Map();
  for (const k of keys) {
    const v = db[k];
    if (!v) continue;
    for (const f of [v.id, v.hash, v.songmid]) {
      const s = String(f || '').trim();
      if (!s) continue;
      const up = s.toUpperCase();
      let arr = m.get(up);
      if (!arr) m.set(up, (arr = []));
      arr.push(k);
    }
  }
  return m;
}

function bench(name, fn, rounds = 200) {
  fn(); // 预热
  const t0 = performance.now();
  for (let i = 0; i < rounds; i++) fn();
  const total = performance.now() - t0;
  console.log(`${name.padEnd(34)} 单次 ${(total / rounds).toFixed(3)} ms（${rounds} 次共 ${total.toFixed(1)} ms）`);
  return total / rounds;
}

console.log('—— 热态（库已在内存）——');
const a = bench('① 线性扫 id/hash/songmid', () => linearScan(TARGET));
bench('② 每次重建索引', () => buildIndex());
const idx = buildIndex();
const b = bench('③ 建好后按 ID 查（O(1)）', () => idx.get(TARGET));

console.log('\n—— 冷态（从磁盘读一次 + 解析）——');
const cold = [];
for (let i = 0; i < 20; i++) {
  const t0 = performance.now();
  const txt = readFileSync(FILE, 'utf8');
  const o = JSON.parse(txt);
  const k2 = Object.keys(o);
  for (const k of k2) {
    const v = o[k];
    if (v && (v.id === TARGET || v.hash === TARGET)) { /* hit */ }
  }
  cold.push(performance.now() - t0);
}
cold.sort((x, y) => x - y);
console.log(`④ 冷读盘+解析+线性扫           中位 ${cold[10].toFixed(2)} ms，最慢 ${cold[19].toFixed(2)} ms`);

console.log(`\n结论：热态 ${Math.max(a, b).toFixed(3)} ms 级；最坏（每次冷读盘）约 ${cold[10].toFixed(1)} ms`);
console.log(`命中示例：${JSON.stringify(linearScan(TARGET))}`);
