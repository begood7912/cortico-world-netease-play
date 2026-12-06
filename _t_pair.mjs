/* 2026-12-06 临时自测：跨源/站内「按名字找歌」的严格判定。
   用法：node _t_pair.mjs */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NETEASE_DATA_DIR = mkdtempSync(join(tmpdir(), 'pd-pair-'));
const { strictPair } = await import('./src/playlink.js?' + Date.now());

let pass = 0, fail = 0;
const t = (name, got, want) => {
  if (got === want) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  期望 ${want} 实际 ${got}`); }
};

console.log('A. 歌名：去空格后必须完全相等');
t('完全一致', strictPair('晴天', '周杰伦', '晴天', '周杰伦'), true);
t('空格差异仍算同一首', strictPair('Take Me', 'A', 'TakeMe', 'A'), true);
t('大小写不敏感', strictPair('IF YOU', 'BIGBANG', 'if you', 'bigbang'), true);
t('带 Live 的是另一首', strictPair('消愁 (Live)', '毛不易', '消愁', '毛不易'), false);
t('全角括号 vs 半角括号只算写法差异，同一首', strictPair('消愁（Live）', '毛不易', '消愁(Live)', '毛不易'), true);

console.log('\nB. 歌手：重叠率 > 60% 才算同一首');
t('单对单相同', strictPair('歌', '周杰伦', '歌', '周杰伦'), true);
t('三对三重合两个（66.7%）', strictPair('歌', '周杰伦/李硕/王五', '歌', '周杰伦/李硕/张鑫'), true);
t('三对三只重合一个（33.3%）', strictPair('歌', '周杰伦/李硕/王五', '歌', '周杰伦/张鑫/赵六'), false);
t('二对二只重合一个（50%）', strictPair('歌', '周杰伦/李硕', '歌', '周杰伦/王五'), false);
t('三对一重合一个（33.3%）', strictPair('歌', '周杰伦', '歌', '周杰伦/李硕/张鑫'), false);
t('分隔符不同但人相同', strictPair('歌', '周杰伦、李硕', '歌', '周杰伦/李硕'), true);
t('feat. 也能拆', strictPair('歌', '周杰伦 feat. 李硕', '歌', '周杰伦/李硕'), true);
t('五对五重合三个（60%，不满足「大于」）', strictPair('歌', 'A/B/C/甲/乙', '歌', 'A/B/C/丙/丁'), false);
t('五对五重合四个（80%）', strictPair('歌', 'A/B/C/D/甲', '歌', 'A/B/C/D/乙'), true);

console.log('\nC. 我们这边没写歌手时放行（不拦）');
t('want 空', strictPair('歌', '任何人', '歌', ''), true);

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
