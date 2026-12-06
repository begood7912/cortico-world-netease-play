/* 2026-12-06 临时自测：曲库新口径（一 ID 一条 / 首记录定稿 / 计数只由播放累加）。
   用临时数据目录，不碰真实 trackdb.json。用法：node _t_rule.mjs */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pd-rule-'));
process.env.NETEASE_DATA_DIR = dir;
const m = await import('./src/trackdb.js?' + Date.now());
const { putTrack, bumpPlayCount, getTrack } = m;

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('  PASS  ' + name); }
  else { fail += 1; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

console.log('1) 第一次播 → 新建，playCount=1，名字照远端');
let r = bumpPlayCount({ source: 'netease', id: '111', title: '晴天', artist: '周杰伦', durationMs: 269000 });
ok('新建记录', !!r && r.title === '晴天' && r.artist === '周杰伦');
ok('playCount=1', Number(r.playCount) === 1, JSON.stringify(r && r.playCount));

console.log('2) 同 ID 再播 → +1，且名字一个字不改（远端给别的写法也不改）');
r = bumpPlayCount({ source: 'netease', id: '111', title: '晴天 (Live)', artist: '周杰伦' });
ok('playCount=2', Number(r.playCount) === 2, String(r && r.playCount));
ok('歌名仍是首次的「晴天」', r.title === '晴天', r.title);

console.log('3) 不同 ID、同名同歌手 → 两条，各自 1');
r = bumpPlayCount({ source: 'netease', id: '222', title: '晴天', artist: '周杰伦' });
ok('另一条 playCount=1', Number(r.playCount) === 1);
ok('两条互不影响', getTrack('netease', { id: '111' }).playCount === 2 && getTrack('netease', { id: '222' }).playCount === 1);

console.log('4) 不同 ID、Live 与非 Live → 两条');
r = bumpPlayCount({ source: 'netease', id: '333', title: '晴天 (Live)', artist: '周杰伦' });
ok('Live 版独立成条', getTrack('netease', { id: '333' }).title === '晴天 (Live)');
ok('非 Live 那条还在', getTrack('netease', { id: '111' }).title === '晴天');

console.log('5) 只补元数据（putTrack）不加计数');
const before = getTrack('netease', { id: '111' }).playCount;
putTrack({ source: 'netease', id: '111', title: '晴天', artist: '周杰伦', album: '叶惠美', durationMs: 269000 });
const after = getTrack('netease', { id: '111' });
ok('计数不变', after.playCount === before, `${before}→${after.playCount}`);
ok('专辑补上了', after.album === '叶惠美');

console.log('6) putTrack 不覆盖已有歌名');
putTrack({ source: 'netease', id: '111', title: '晴天（另一个写法）', artist: '周杰伦' });
ok('歌名仍为「晴天」', getTrack('netease', { id: '111' }).title === '晴天');

console.log('7) 没有 ID 时不计（不产生空记录）');
ok('返回 null', bumpPlayCount({ source: 'netease', title: '无名' }) === null);

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
