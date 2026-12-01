/**
 * 0.2.60（A）：点歌时长落盘 —— `src/trackdur.js` 的用例。
 *
 * 为什么要有：切页/重启后那句「4 分 14 秒」会消失（之前只画在内存里），
 * 而流水按「歌名+歌手」归一，两边歌手写法一变就对不上。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'np-trackdur-'));
const file = join(dir, 'track-dur.json');
process.env.NCM_TRACKDUR_FILE = file;

const { rememberTrackDur, trackDurOf, fillDurByClient, _resetTrackDurCache, TRACKDUR_FILE } =
  await import('./src/trackdur.js');

let pass = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); return; }
  console.log(`  ✗ ${name}`);
  process.exitCode = 1;
};

ok(TRACKDUR_FILE === file, `走的是测试文件（${TRACKDUR_FILE}）`);

// 1) 记一条、查得到
ok(rememberTrackDur('kugou', '失眠了', '吴琳珂（莫斯珂）', 254, { id: '842804525' }) === true, '记一条 → 写盘成功');
ok(trackDurOf('kugou', '失眠了', '吴琳珂（莫斯珂）') === 254, '按「音源+歌名+歌手」查回来 254 秒');

// 2) 键归一：首尾空白、大小写不算区别
ok(trackDurOf('kugou', ' 失眠了 ', '吴琳珂（莫斯珂）') === 254, '歌名前后空格不影响命中');
_resetTrackDurCache();
ok(trackDurOf('kugou', '失眠了', '吴琳珂（莫斯珂）') === 254, '清掉内存副本后仍从文件读到（真的落盘了）');

// 3) 另一音源互不串
ok(trackDurOf('netease', '失眠了', '吴琳珂（莫斯珂）') === 0, '酷狗的记录不会串到网易云那一列');
ok(trackDurOf('kugou', '十年', '陈奕迅') === 0, '没记过的歌给 0');

// 4) 脏输入不写
ok(rememberTrackDur('kugou', '十年', '陈奕迅', 0) === false, '0 秒不记');
ok(rememberTrackDur('kugou', '', '陈奕迅', 200) === false, '没歌名不记');
ok(rememberTrackDur('', '十年', '陈奕迅', 200) === false, '没音源不记');
ok(trackDurOf('kugou', '十年', '陈奕迅') === 0, '脏输入没有留下记录');

// 5) 补空列：已有的不动、缺的补上
{
  // 真实场景：点的是「吴琳珂Moske」那一行，酷狗放成功后就用这一行的歌手名记下来
  rememberTrackDur('kugou', '失眠了', '吴琳珂Moske', 254);
  const item = { title: '失眠了', artist: '吴琳珂Moske', durByClient: { netease: { sec: 254, at: '2026-11-30T04:53:19.388Z' } } };
  fillDurByClient(item);
  ok(item.durByClient.kugou && item.durByClient.kugou.sec === 254, '缺的酷狗列补上了');
  ok(item.durByClient.netease.at === '2026-11-30T04:53:19.388Z', '已有的网易云列保持原样（带 at 的流水更权威）');
}
{
  const item = { title: '从没听过的歌', artist: '某人', durByClient: {} };
  fillDurByClient(item);
  ok(Object.keys(item.durByClient).length === 0, '查不到就什么都不加，不写 0');
}

// 6) 文件内容长这样
{
  const j = JSON.parse(readFileSync(file, 'utf8'));
  const k = 'kugou|失眠了|吴琳珂（莫斯珂）';
  ok(!!j[k] && j[k].sec === 254, `文件里键是「${k}」`);
  ok(typeof j[k].at === 'string' && j[k].at.length > 10, '带写入时间 at');
  ok(j[k].id === '842804525', '带专用 id（排查用）');
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n全部通过：${pass} 项`);
