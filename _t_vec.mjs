/**
 * 3.0.15 向量持久库自测（不联网、不依赖 Ollama）。
 * 跑法：node _t_vec.mjs
 * 只验证纯逻辑与读写路径；真实 embedding 由宿主启动后的第一轮自然完成。
 */
import { normText, songKeyOf, idsOf, modelFamily, recordChart, vecStats, embedSongs, CHART_HIST_FILE, chartCurrentFile, VEC_FILE } from './src/vecstore.js';
import { readFileSync, writeFileSync, rmSync, existsSync, copyFileSync, renameSync } from 'node:fs';

let fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.log('✗', m, JSON.stringify(a), '!=', JSON.stringify(b)); fail++; } else console.log('✓', m); };

/* 自测隔离：宿主同时在跑，会往同一份榜单历史里写真实数据（比如榜里真有《夜曲》），
   那「差额只给新歌」的断言就会假失败。跑之前把运行时那两份挪成 .testbak，跑完原样放回。 */
const BAK_H = CHART_HIST_FILE + '.testbak';
const BAK_C = chartCurrentFile('qq') + '.testbak';
for (const [f, b] of [[CHART_HIST_FILE, BAK_H], [chartCurrentFile('qq'), BAK_C]]) {
  try {
    rmSync(b, { force: true });
    if (existsSync(f)) { copyFileSync(f, b); rmSync(f, { force: true }); }
  } catch { /* 挪不动就按原文件跑 */ }
}

/* 1–4 键归一化：一首歌只能有一个键 */
eq(songKeyOf({ name: '晴天 (Live)', artist: '周杰伦' }), '晴天 (live) 周杰伦', '小写归一');
eq(songKeyOf({ name: '　晴天　', artist: '周杰伦' }), '晴天 周杰伦', '全角/多余空格压平');
eq(songKeyOf({ title: '晴天', artist: '周杰伦' }), songKeyOf({ name: '晴天', artist: '周杰伦' }), 'title 与 name 同键');
eq(normText('ＡＢＣ'), 'abc', '全角字母转半角');

/* 5–7 模型判定：CPU/GPU 后端归一类，量化不同才分开 */
eq(modelFamily('bge-m3:latest'), modelFamily('bge-m3-cpu:latest'), 'CPU 版与 GPU 版同库');
eq(modelFamily('bge-m3:latest'), 'bge-m3@latest', '家族@tag');
eq(modelFamily('bge-m3:q8_0') === modelFamily('bge-m3:latest'), false, '量化不同仍分开');
eq(modelFamily('bge-small-zh:latest') === modelFamily('bge-m3:latest'), false, '换权重才作废');

/* 8–11 三源身份：缺必要键宁可不登记 */
eq(idsOf({ source: 'netease', id: '186016' }), { id: '186016' }, '网易云 id');
eq(idsOf({ source: 'kugou', hash: 'ABCDEF0123456789ABCDEF0123456789', albumId: '123' })?.hash, 'ABCDEF0123456789ABCDEF0123456789', '酷狗 hash+albumId');
eq(idsOf({ source: 'kugou', hash: 'ABCDEF0123456789ABCDEF0123456789' }), null, '酷狗缺 albumId 不登记');
eq(idsOf({ source: 'qq', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho' })?.mediaMid, '003Qui1q2u1Zho', 'QQ songmid+mediaMid');

/* 9–15 榜单两份：当前快照覆盖写、历史只增、同批不重记 */
const chart = { ok: true, at: 1764800000000, source: 'qq', charts: [{ name: '飙升榜', songs: [
  { name: '晴天', artist: '周杰伦', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho', source: 'qq', rank: 3 },
  { name: '稻香', artist: '周杰伦', songmid: '001BLpXF2DyJe2', mediaMid: '003Qui1q2u1Zho', source: 'qq', rank: 9 },
] }] };
const r1 = recordChart(chart);
eq(r1.total, 2, '当前快照 2 首');
eq(r1.added, 2, '历史新增 2');
const snap = JSON.parse(readFileSync(chartCurrentFile('qq'), 'utf8'));
eq(snap.songs[0].rank, 3, '快照保留榜内名次');
eq(snap.songs[0].ids.songmid, '0039MnYb0qxYhV', '快照保留音源 ID');
eq(recordChart(chart).added, 0, '同一 at 不重复记');
const chart2 = { ...chart, at: 1764800000001, charts: [{ name: '飙升榜', songs: [
  { name: '晴天', artist: '周杰伦', source: 'qq', songmid: '0039MnYb0qxYhV' },
  { name: '夜曲', artist: '周杰伦', source: 'qq', songmid: '001T5oXy0Zz1Qq', mediaMid: '003Qui1q2u1Zho' },
] }] };
const r3 = recordChart(chart2);
eq(r3.added, 1, '历史只增（新批只加 1）');
eq(r3.addedSongs.map((x) => x.name), ['夜曲'], '差额清单只给新歌（旧歌不进预编码）');
eq(r3.addedSongs[0].songmid, '001T5oXy0Zz1Qq', '差额清单带音源 ID');
eq(Object.keys(JSON.parse(readFileSync(CHART_HIST_FILE, 'utf8')).items).length, 3, '历史共 3 条');

/* 16–20 语料向量：命中不重复编码；跨源补身份要落盘 */
rmSync(VEC_FILE, { force: true });
const v = [0.1, 0.2, 0.3, 0.4];
const enc = (a) => Buffer.from(new Float32Array(a).buffer).toString('base64');
const key = songKeyOf({ name: '晴天', artist: '周杰伦' });
writeFileSync(VEC_FILE, JSON.stringify({ k: key, m: 'fake-model', d: 4, v: enc(v), t: 1, src: { netease: { id: '186016' } }, seen: ['netease'] }) + '\n', 'utf8');

const got = await embedSongs({ embedModel: 'fake-model' }, [
  { name: '晴天', artist: '周杰伦', source: 'netease', id: '186016' },
  { name: '晴天', artist: '周杰伦', source: 'qq', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho' },
]);
eq(got.length, 2, '同一首歌两个音源都拿到向量');
eq(got[0] === got[1], true, '同键共用同一向量对象（不重复编码）');
eq(Math.round(got[0][0] * 10) / 10, 0.1, '向量值从库里读回');
eq(readFileSync(VEC_FILE, 'utf8').trim().split('\n').length, 2, '补 QQ 身份后追加一行');
eq(!!JSON.parse(readFileSync(VEC_FILE, 'utf8').trim().split('\n')[1]).src.qq, true, '更新行带 qq 身份');

/* 清掉自测写进去的假数据，别污染真库；再把跑之前挪开的运行时历史放回去 */
rmSync(VEC_FILE, { force: true });
for (const [f, b] of [[CHART_HIST_FILE, BAK_H], [chartCurrentFile('qq'), BAK_C]]) {
  try {
    rmSync(f, { force: true });
    if (existsSync(b)) renameSync(b, f);
  } catch { /* 放不回去就留着 .testbak，下次再放 */ }
}

console.log(vecStats({ embedModel: 'bge-m3' }).file);
console.log(fail ? `\n失败 ${fail} 项` : '\n全部通过');
process.exit(fail ? 1 : 0);
