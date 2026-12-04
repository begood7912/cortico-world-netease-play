/**
 * 3.0.15 增量向量自测（假 Ollama，不依赖真模型）：
 *   新榜和旧榜比出差额 → 只对差额编码，旧歌一条不发。
 * 跑法：node _t_warm.mjs
 */
import { createServer } from 'node:http';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { warmVectors, songKeyOf, VEC_FILE } from './src/vecstore.js';

let fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.log('✗', m, JSON.stringify(a), '!=', JSON.stringify(b)); fail++; } else console.log('✓', m); };

/* 假 Ollama：记录每次收到哪些文本 */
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
    res.end(JSON.stringify({ embeddings: Array.from({ length: n }, (_, i) => [0.1 + i / 100, 0.2, 0.3, 0.4]) }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

/* 库里先放两首旧歌（假的 4 维） */
rmSync(VEC_FILE, { force: true });
const enc = (a) => Buffer.from(new Float32Array(a).buffer).toString('base64');
const rows = [
  { k: songKeyOf({ name: '晴天', artist: '周杰伦' }), m: 'fake-model', d: 4, v: enc([0.5, 0.5, 0.5, 0.5]), t: 1 },
  { k: songKeyOf({ name: '稻香', artist: '周杰伦' }), m: 'fake-model', d: 4, v: enc([0.6, 0.6, 0.6, 0.6]), t: 2 },
].map((r) => JSON.stringify(r)).join('\n') + '\n';
writeFileSync(VEC_FILE, rows, 'utf8');

const cfg = { embedModel: 'fake-model', ollamaUrl: url };
const batch = [
  { name: '晴天', artist: '周杰伦', source: 'qq', songmid: 'm1', mediaMid: 'm1' },  // 旧 → 不该编码
  { name: '稻香', artist: '周杰伦', source: 'qq', songmid: 'm2', mediaMid: 'm2' },  // 旧 → 不该编码
  { name: '夜曲', artist: '周杰伦', source: 'qq', songmid: 'm3', mediaMid: 'm3' },  // 新 → 只编这条
];

const r1 = await warmVectors(cfg, batch);
eq(r1.hit, 2, '两首旧歌命中，不重编码');
eq(r1.miss, 1, '差额只有 1 首');
eq(r1.n, 1, '只算了 1 首');
eq(got, ['夜曲 周杰伦'], '发给 Ollama 的只有差额那条');
eq(readFileSync(VEC_FILE, 'utf8').trim().split('\n').length, 3, '库从 2 条增到 3 条（只增差额）');

const r2 = await warmVectors(cfg, batch);
eq(r2.n, 0, '再跑一轮：没有新歌，一条都不算');
eq(got.length, 1, '第二次没再请求 Ollama');

/* 全部命中路径：库里已有 → 直接 0 */
const r3 = await warmVectors({ embedModel: 'fake-model', ollamaUrl: 'http://127.0.0.1:1' }, batch);
eq(r3.n, 0, '端点不可达也不需要算（全命中）');

rmSync(VEC_FILE, { force: true });
server.close();
console.log(fail ? `\n失败 ${fail} 项` : '\n全部通过');
process.exit(fail ? 1 : 0);
