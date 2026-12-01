/** 0.2.71 自测：QQ 歌词（有/无 songmid）+ QQ 精彩评论抓取耗时。 */
import { readQQLyric } from './src/qqlyric.js';
import { generateQqComment } from './src/qqcomment.js';

const ly1 = await readQQLyric({ title: '告白气球', artist: '周杰伦', songmid: '003OUlho2HcRHC' });
console.log('歌词(有mid):', ly1.ok, '行', ly1.lines, '时间轴', Array.isArray(ly1.timed) ? ly1.timed.length : 0, '|', String(ly1.text || ly1.error).slice(0, 60).replace(/\n/g, ' / '));
if (ly1.timed && ly1.timed.length) console.log('   第一句:', JSON.stringify(ly1.timed[0]), '| 60 秒附近:', JSON.stringify(ly1.timed.filter((r) => r.t <= 60).slice(-1)[0]));

const ly2 = await readQQLyric({ title: '晴天', artist: '周杰伦' });
console.log('歌词(搜索):', ly2.ok, ly2.songmid, '行', ly2.lines, '|', String(ly2.text || ly2.error).slice(0, 40).replace(/\n/g, ' / '));

const t0 = Date.now();
const cm = await generateQqComment({ title: '告白气球', artist: '周杰伦', songmid: '003OUlho2HcRHC', gen: 1 });
console.log('评论', `${Date.now() - t0}ms`, cm.ok, '赞', cm.likes, '|', String(cm.nick || ''), '|', String(cm.text || cm.error).slice(0, 120));
