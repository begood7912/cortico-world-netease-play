import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const html = readFileSync('webui/web.html', 'utf8');
const blocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
let bad = 0;
blocks.forEach((b, i) => {
  if (!b.trim()) return;
  try { new vm.Script(b, { filename: `web.html#script${i}` }); }
  catch (e) { bad++; console.log(`script#${i} 语法错误: ${e.message}`); }
});
console.log(`script 块 ${blocks.length} 个，语法错误 ${bad} 个`);
