/**
 * 升级自检（给从旧版升上来的机器用）：一条命令看清新入口能不能用、还差什么。
 * 用法：node tools/upgrade-check.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, accessSync, constants } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DATA = join(ROOT, 'data');
const sha = (s) => createHash('sha1').update(s).digest('hex');

const ok = (s) => console.log('  ✅ ' + s);
const bad = (s) => console.log('  ❌ ' + s);
const warn = (s) => console.log('  ⚠️  ' + s);

console.log('\n=== 陪听升级自检 ===\n');

/* 1) 工具声明 */
console.log('1) 工具声明 describe.json');
let decl = null;
try {
  decl = JSON.parse(readFileSync(join(ROOT, 'describe.json'), 'utf8'));
  const names = (decl.tools || []).map((t) => t.name);
  if (names.length === 2 && names.includes('netease_do') && names.includes('netease_help')) {
    ok(`两个入口就位：${names.join(' / ')}`);
  } else {
    bad(`工具数是 ${names.length}（${names.join(', ')}），不是新版的两入口 —— 包没换成功，或宿主还在跑旧缓存，重启宿主再试`);
  }
} catch (e) {
  bad('describe.json 读不出来：' + e.message);
}

/* 2) 用法提示词 */
console.log('\n2) 用法提示词');
const envFile = join(ROOT, 'ENV_PROMPT.md');
const envTxt = existsSync(envFile) ? readFileSync(envFile, 'utf8').trim() : '';
const declTxt = String(((decl && decl.prompts && decl.prompts[0]) || {}).content || '').trim();
if (!envTxt) bad('ENV_PROMPT.md 不见了');
else {
  ok(`ENV_PROMPT.md ${envTxt.length} 字`);
  if (declTxt === envTxt) ok('describe.json 里的提示词与 ENV_PROMPT.md 一致');
  else bad('describe.json 提示词没跟 ENV_PROMPT.md 同步 —— 跑一次 node _gen_describe.mjs');
  if (/netease_do/.test(envTxt) && /netease_help/.test(envTxt)) ok('提示词里教的是新入口');
  else bad('提示词里没教 netease_do / netease_help，模型会不知道调谁');
  if (/netease_chart|netease_play|netease_cross/.test(envTxt)) warn('提示词里还留着旧工具名，会钓模型去调不存在的工具');
}

/* 3) 数据目录可写 */
console.log('\n3) 数据目录');
try {
  accessSync(DATA, constants.W_OK);
  ok(`可写：${DATA}`);
} catch {
  bad(`不可写或不存在：${DATA}（向量缓存写不进去，每次都要重算）`);
}

/* 4) 向量缓存 */
console.log('\n4) 向量缓存');
const vecFile = join(DATA, 'intent-vec.json');
const model = 'bge-m3:latest';
let vecCount = 0;
if (existsSync(vecFile)) {
  try {
    const vec = JSON.parse(readFileSync(vecFile, 'utf8')) || {};
    vecCount = Object.keys(vec).length;
    ok(`intent-vec.json 有 ${vecCount} 个向量（${(readFileSync(vecFile).length / 1048576).toFixed(1)} MB）`);
  } catch { bad('intent-vec.json 坏了（不是合法 JSON），删掉它会自动重建'); }
} else warn('还没有 intent-vec.json —— 第一次判句时自动补，或现在跑 node tools/warm-vec.mjs');

/* 5) 向量模型 */
console.log('\n5) 向量模型（bge-m3，1024 维）');
const base = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
let up = false, dim = 0;
try {
  const r = await fetch(`${base}/api/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: ['自检'] }),
    signal: AbortSignal.timeout(15000),
  });
  if (r.ok) {
    const j = await r.json();
    dim = (j.embeddings && j.embeddings[0] && j.embeddings[0].length) || 0;
    up = dim > 0;
    if (up && dim === 1024) ok(`Ollama 在跑，${model} 返回 ${dim} 维`);
    else if (up) bad(`模型返回 ${dim} 维，不是 1024 —— 换模型了？缓存键对不上`);
  } else {
    bad(`Ollama 有回应但 HTTP ${r.status}（多半是没这个模型）`);
  }
} catch {
  bad(`连不上 ${base}`);
}
if (!up) {
  console.log('\n    两种做法：');
  console.log('    A. 装模型（完整能力，新说法也能判）：');
  console.log('       1) 装 Ollama，确认服务在 ' + base);
  console.log('       2) ollama pull bge-m3      # 1.2 GB，出标签 bge-m3:latest');
  console.log('       3) node tools/warm-vec.mjs  # 195 条例句一次算完，约 2 秒');
  console.log('    B. 不装模型（只拷缓存，老句子能判、新说法判不了）：');
  console.log('       把别的机器上的 data/intent-vec.json 复制到本机 data/ 即可');
}

/* 6) 结论 */
console.log('\n=== 结论 ===');
const ready = !!decl && (decl.tools || []).length === 2 && declTxt === envTxt && envTxt.length > 0;
if (ready && up) console.log('全部就绪：重启一次宿主导入新声明，之后直接说「放晴天」这类话就行。');
else if (ready) console.log('入口已就位，但向量模型没通：点歌类（书名号/点歌/放 X）照常能用，口语化新说法会判不出来。');
else console.log('入口没换成功：先确认包已更新到新版，再重启宿主（旧进程里的旧声明不会自己刷新）。');
console.log('');


