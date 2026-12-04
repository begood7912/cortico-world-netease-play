/**
 * 3.0.15 换模型备份/回切自测（假 Ollama）：旧库备份 → 换回 → 旧向量回来 → 继续增量。
 * 跑法：node _t_modelswitch.mjs
 */
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { embedSongs, warmVectors, backupPathOf, VEC_DIR, VEC_FILE } from './src/vecstore.js';

let fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.log('✗', m, JSON.stringify(a), '!=', JSON.stringify(b)); fail++; } else console.log('✓', m); };
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).length : 0);

const got = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let j = {};
    try { j = JSON.parse(body); } catch { j = {}; }
    if (Array.isArray(j.input)) got.push(...j.input);
    const n = Array.isArray(j.input) ? j.input.length : 0;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ embeddings: Array.from({ length: n }, () => [0.1, 0.2, 0.3, 0.4]) }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

for (const f of (existsSync(VEC_DIR) ? readdirSync(VEC_DIR) : [])) rmSync(`${VEC_DIR}/${f}`, { force: true });

const A = { embedModel: 'model-a:latest', ollamaUrl: url };
const B = { embedModel: 'model-b:latest', ollamaUrl: url };
const song = (n, a = 'X') => ({ name: n, artist: a });

/* 1 模型 A 算两首 */
await embedSongs(A, [song('甲'), song('乙')]);
eq(lines(VEC_FILE), 2, 'A 库 2 条');
eq(JSON.parse(readFileSync(VEC_FILE, 'utf8').split('\n')[0]).m, 'model-a@latest', '行里记家族名');

/* 2 切到 B：A 自动备份，B 从空开始 */
await embedSongs(B, [song('丙')]);
eq(lines(backupPathOf('model-a@latest')), 2, 'A 备份 2 条');
eq(lines(VEC_FILE), 1, '活跃库换成 B（1 条）');

/* 3 切回 A：B 自动备份，A 的库原样取回 */
const hit = await embedSongs(A, [song('甲'), song('乙')]);
eq(hit.length, 2, '切回后 A 两首都拿到');
eq(got.filter((t) => t === '甲 X' || t === '乙 X').length, 2, '甲/乙只各编码过一次（切回不重算）');
eq(lines(VEC_FILE), 2, '活跃库恢复成 A 的 2 条');
eq(lines(backupPathOf('model-b@latest')), 1, 'B 也备份了 1 条');

/* 4 在 A 上继续增量 */
await embedSongs(A, [song('丁')]);
eq(lines(VEC_FILE), 3, 'A 库继续增长到 3 条');

/* 5 再切 B，B 的旧向量回来，并能继续加 */
await embedSongs(B, [song('丙')]);
eq(lines(VEC_FILE), 1, 'B 库恢复 1 条');
await embedSongs(B, [song('戊')]);
eq(lines(VEC_FILE), 2, 'B 库继续增长到 2 条');
eq(lines(backupPathOf('model-a@latest')), 3, 'A 的 3 条在备份里完好');

for (const f of readdirSync(VEC_DIR)) rmSync(`${VEC_DIR}/${f}`, { force: true });
server.close();
console.log(fail ? `\n失败 ${fail} 项` : '\n全部通过');
process.exit(fail ? 1 : 0);
