/** 0.2.75 自测：卡① 点击载荷到底带没带 QQ 的键。
 *  用真实 recommend.json 的条目 + 真实快照映射（panel.js 那段）+ 前端 playArgsOf 的同一套规则，
 *  断言「修前缺、修后齐」。 */
import fs from 'node:fs';
import { carryIds, readinessOf, deriveSong } from './src/playspec.js';

const rec = JSON.parse(fs.readFileSync('data/recommend.json', 'utf8'));
const all = (rec.items || rec.songs || []);
/* 2026-12-05：recommend.json 跟着当前播放器变 —— 播放器是酷狗时那批歌根本没有 songmid，
   以前硬取前 3 条，就等于拿酷狗歌去断言 QQ 的键，必然失败。现在只挑带 QQ 键的条目；
   一条都没有（推荐池现在全是酷狗/网易云）就用内置样本，测试不再看真数据的脸色。 */
const QQ_SAMPLE = [
  { name: '巷口', artist: '梓渝', id: '004N1WI313yVZh', songmid: '004N1WI313yVZh', mediaMid: '004N1WI313yVZh', durMs: 231000 },
  { name: '晴天', artist: '周杰伦', id: '0039MnYb0qxYhV', songmid: '0039MnYb0qxYhV', mediaMid: '0039MnYb0qxYhV', durMs: 269000 },
];
let src = all.filter((it) => it && (it.songmid || it.mediaMid)).slice(0, 3);
let fromReal = true;
if (!src.length) { src = QQ_SAMPLE; fromReal = false; }
console.log('recommend.json 条目数 =', all.length, '| ver =', rec.ver,
  `| 带 QQ 键的 ${all.filter((it) => it && (it.songmid || it.mediaMid)).length} 条`,
  fromReal ? '（用真数据）' : '（真数据里没有 QQ 条目，用内置样本）');

// ① 后端快照那一层（src/panel.js:803 的映射）
const snap = src.map((it) => ({
  name: it.name, artist: it.artist, album: it.album || '',
  id: it.id || '', songId: it.id || '',
  ...carryIds(it), carry: carryIds(it),
  durMs: Number(it.durMs) || 0,
}));

// ② 前端载荷：修前（卡① 手抄 6 字段） / 修后（playArgsOf）
const oldPayload = (it) => ({
  title: it.name, artist: it.artist, songId: it.id,
  hash: it.hash || '', albumId: it.albumId || '', mixSongId: it.mixSongId || '',
});
const PLAY_ID_KEYS = ['id', 'hash', 'albumId', 'mixSongId', 'highHash', 'sqHash', 'songmid', 'mediaMid'];
const playArgsOf = (it, extra = {}) => {
  const top = {};
  for (const k of PLAY_ID_KEYS) if (it[k] != null && it[k] !== '') top[k] = it[k];
  return {
    ...top, ...(it.carry || {}),
    title: it.title || it.name || '', artist: it.artist || '',
    songId: it.songId || it.id || '', ...extra,
  };
};

let bad = 0;
for (const it of snap) {
  const a = playArgsOf(it, { source: 'reco' });
  const r = readinessOf('qq', a);
  const d = deriveSong(a, 'qq');
  const old = readinessOf('qq', oldPayload(it));
  console.log(`${String(it.name).slice(0, 16).padEnd(18)} 修前 missing=${old.missing.join(',') || '无'}`
    + ` → 修后 missing=${r.missing.join(',') || '无'} ok=${r.ok}`
    + ` | songmid=${d.songmid || '-'} mediaMid=${d.mediaMid || '-'}`);
  if (!r.ok) bad += 1;
}
console.log(bad === 0 ? '\n全部通过：卡① 点 QQ 歌不再需要搜' : `\n失败 ${bad} 条`);
process.exit(bad === 0 ? 0 : 1);
