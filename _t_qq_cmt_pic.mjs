/** 0.2.76 自测：开了「只看带图评论」时，QQ 没图的纯文字热评也要读得出来（回退，不空白）。 */
import { generateQqComment, peekQqComment, peekQqCommentFail } from './src/qqcomment.js';

const cases = [
  { title: '七里香', artist: '周杰伦' },
  { title: '无人之岛', artist: '任然' },
  { title: '在雨中', artist: '刘家昌' },
  { title: '晴天', artist: '周杰伦' },
];

let bad = 0;
for (const c of cases) {
  for (const withPic of [true, false]) {
    const t0 = Date.now();
    const r = await generateQqComment({ ...c, gen: 1, withPic });
    const ms = Date.now() - t0;
    const ok = r && r.ok === true;
    if (!ok) bad += 1;
    console.log(`${String(c.title).padEnd(8)} withPic=${withPic ? 'Y' : 'N'} ${String(ms).padStart(4)}ms`
      + ` ok=${ok} fellBack=${r && r.picFellBack === true} hasPic=${r && r.hasPic === true}`
      + ` cmtTotal=${r && r.cmtTotal}`
      + ` | ${ok ? String(r.text).slice(0, 26) : (r && (r.reason || r.error))}`);
  }
}
console.log('\npeek（应无失败缓存）:', cases.map((c) => `${c.title}=${peekQqCommentFail(c.title, c.artist) || 'ok'}`).join(' | '));
console.log(bad === 0 ? '\n全部通过：带图模式下 QQ 评论不再空白' : `\n失败 ${bad} 条`);
process.exit(bad === 0 ? 0 : 1);
