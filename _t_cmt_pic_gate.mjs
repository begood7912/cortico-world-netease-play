/** 0.2.77 回归： 「只看带图」必须带音源判断（只对酷狗生效）。
 *  这条口径已经错过一次（QQ 被连带过滤，卡④ 全空），用源码断言把它钉住。 */
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const cases = [
  { file: 'src/panel.js', need: "c.cardCommentPic === true && csrc === 'kugou'", what: '卡②/④ 快照与生成' },
  { file: 'src/world.js', need: "cc.cardCommentPic === true && srcNow === 'kugou'", what: '预热 generateComment' },
  { file: 'src/world.js', need: "c.cardCommentPic === true && csrc === 'kugou'", what: 'sayComment 播报' },
  { file: 'src/strings.js', need: '只对酷狗生效', what: '设置项描述' },
];

let bad = 0;
for (const c of cases) {
  const ok = read(c.file).includes(c.need);
  if (!ok) bad += 1;
  console.log(`${ok ? '[ OK ]' : '[FAIL]'} ${c.what}（${c.file}）`);
}

// 反例：三处都不许再出现「裸判」的写法
const bare = [
  { file: 'src/panel.js', pattern: /const commentPic = cardComment && c\.cardCommentPic === true;/ },
  { file: 'src/world.js', pattern: /const picOnly = c\.cardCommentPic === true;/ },
];
for (const b of bare) {
  const hit = b.pattern.test(read(b.file));
  if (hit) bad += 1;
  console.log(`${hit ? '[FAIL]' : '[ OK ]'} 没有裸判 ${b.file}`);
}

console.log(bad === 0 ? '\n全部通过：带图过滤只对酷狗生效' : `\n失败 ${bad} 项`);
process.exit(bad === 0 ? 0 : 1);
