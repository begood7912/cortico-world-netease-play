/**
 * 预热向量缓存：把 CAPS 全部例句算好写进 data/intent-vec.json。
 * 新机器装好 Ollama + bge-m3 后跑一次，之后判句 0 请求。
 *
 * 用法：node tools/warm-vec.mjs [ollamaUrl] [model]
 * 默认 http://127.0.0.1:11434  /  bge-m3:latest
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPS } from '../src/intent.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const VEC_FILE = join(HERE, '..', 'data', 'intent-vec.json');

const base = (process.argv[2] || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const model = process.argv[3] || 'bge-m3:latest';
const sha = (s) => createHash('sha1').update(s).digest('hex');

const VEC = existsSync(VEC_FILE) ? (JSON.parse(readFileSync(VEC_FILE, 'utf8')) || {}) : {};
const texts = [...new Set(CAPS.flatMap((c) => c.examples))];
const keyOf = (s) => sha(`${model}|${s}`);

const miss = texts.filter((t) => !Array.isArray(VEC[keyOf(t)]));
console.log(`例句 ${texts.length} 条，已缓存 ${texts.length - miss.length}，待算 ${miss.length}`);

if (!miss.length) {
  console.log('无需补算。');
  process.exit(0);
}

const t0 = Date.now();
const r = await fetch(`${base}/api/embed`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model, input: miss }),
  signal: AbortSignal.timeout(600000),
});
if (!r.ok) {
  console.error(`失败：HTTP ${r.status}。先确认 Ollama 在跑、且已 ollama pull ${model}`);
  process.exit(1);
}
const j = await r.json();
const embs = (j && j.embeddings) || [];
if (!Array.isArray(embs) || embs.length !== miss.length) {
  console.error('返回条数不对，可能模型不支持 /api/embed（需要 Ollama 新版本）');
  process.exit(1);
}
for (let i = 0; i < miss.length; i++) {
  const v = embs[i];
  if (Array.isArray(v) && v.length) {
    VEC[sha(miss[i])] = v;
    VEC[keyOf(miss[i])] = v;
  }
}
writeFileSync(VEC_FILE, JSON.stringify(VEC));
console.log(
  `补齐 ${miss.length} 条，维度 ${embs[0].length}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s → ${VEC_FILE}`,
);
