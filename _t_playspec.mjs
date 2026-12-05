/**
 * 0.2.73 自测：点歌字段契约（playspec）。
 *
 * 覆盖：
 *   1. 三家「要哪几个键」的口径（单键 / 拼起来）
 *   2. deriveSong 的补齐：酷狗 id→hash、酷狗数字 id→MixSongID、QQ id→songmid、media_mid 缺失
 *   3. 空串不许冲掉 carry 里的真值（前端 `{...carry, songId}` 混着传）
 *   4. 卡①/卡⑤ 的实际链路：池子条目 → 快照 carry → 前端铺开 → 后端判定「键齐了」
 *
 * 跑：node _t_playspec.mjs
 */
import { SOURCES, carrySong, carryIds, deriveSong, readinessOf, keyText, sourceOfBackend, keyStateOf } from './src/playspec.js';

let bad = 0;
const ok = (m) => console.log('[ OK ] ' + m);
const fail = (m) => { console.log('[FAIL] ' + m); bad += 1; };
const eq = (a, b, m) => (JSON.stringify(a) === JSON.stringify(b)
  ? ok(`${m}（${JSON.stringify(a)}）`)
  : fail(`${m}：期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`));

// 1 口径
eq(SOURCES.netease.need, ['id'], '网易云单键');
eq(SOURCES.kugou.need, ['hash', 'albumId'], '酷狗两键');
eq(SOURCES.qq.need, ['songmid', 'mediaMid'], 'QQ 两键');
console.log('       ' + keyText('netease') + ' / ' + keyText('kugou') + ' / ' + keyText('qq'));
eq(sourceOfBackend('mpv-qq'), 'qq', '后端 mpv-qq → qq');
eq(sourceOfBackend('kugou-client'), 'kugou', '后端 kugou-client → kugou');
eq(sourceOfBackend('x'), '', '未知后端 → 空');

// 2 补齐
const KG_HASH = '0B3A8A2F1C6E4D5B9A7C1E2D3F4A5B6C';
const kgChart = { name: '稻香', artist: '周杰伦', id: KG_HASH, hash: KG_HASH, albumId: '123456', mixSongId: '987654' };
eq(readinessOf('kugou', kgChart).ok, true, '酷狗榜条目键齐（hash+albumId）');
eq(readinessOf('kugou', { name: 'x', id: kgChart.hash }).ok, false, '只有 hash 的旧条目：缺 albumId，判成要搜');
eq(deriveSong({ name: 'x', id: kgChart.hash }, 'kugou').hash, kgChart.hash, 'id 是 32 位 hex → 当 hash');
eq(deriveSong({ name: 'x', id: '987654', idSource: 'kugou' }, 'kugou').mixSongId, '987654', '酷狗数字 id（明确来源）→ MixSongID');
eq(deriveSong({ name: 'x', id: '254574', idSource: 'netease' }, 'kugou').mixSongId, '', '网易云数字 id 不许当酷狗 MixSongID');

const qqChart = { name: '晴天', artist: '周杰伦', id: '97773', songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho' };
eq(readinessOf('qq', qqChart).ok, true, 'QQ 榜条目键齐（songmid+mediaMid）');
eq(readinessOf('qq', { name: '晴天', id: '97773' }).ok, false, '只给数字 songid → 判成要搜（正是卡①以前的样子）');
eq(deriveSong({ name: 'x', id: '0039MnYb0qxYhV' }, 'qq').songmid, '0039MnYb0qxYhV', 'id 长得像 songmid → 当 songmid');
eq(deriveSong({ name: 'x', id: '0039MnYb0qxYhV' }, 'qq').mediaMid, '', 'media_mid 缺 → 不拿 songmid 顶（那会拿到服务端 320k 但 HTTP 404 的假链），留给 playerplay 补查');
eq(readinessOf('netease', { name: 'x', id: '186016' }).ok, true, '网易云数字 id 单键就够');

// 3 空串不冲掉 carry
const carriedItem = { songId: '97773', title: '晴天', songmid: '', mediaMid: '', carry: { songmid: '0039MnYb0qxYhV', mediaMid: '003Qui1q2u1Zho' } };
const mergedQQ = deriveSong(carriedItem, 'qq');
eq([mergedQQ.songmid, mergedQQ.mediaMid], ['0039MnYb0qxYhV', '003Qui1q2u1Zho'], 'carry 里的真值没被外层空串冲掉');
eq(readinessOf('qq', carriedItem).ok, true, '混着传也能判成「键齐」');

// 4 卡①/卡⑤ 链路：池子条目 → 快照（carryIds）→ 前端铺开 → 后端
const poolQQ = carrySong(qqChart, 'qq');
eq([poolQQ.songmid, poolQQ.mediaMid], ['0039MnYb0qxYhV', '003Qui1q2u1Zho'], '池子条目带着 QQ 两键');
const snapQQ = { name: poolQQ.name, artist: poolQQ.artist, id: poolQQ.id, songId: poolQQ.id, ...carryIds(poolQQ), carry: carryIds(poolQQ) };
const frontQQ = { ...(snapQQ.carry || {}), title: snapQQ.title || snapQQ.name, artist: snapQQ.artist, songId: snapQQ.songId || snapQQ.id, source: 'reco' };
eq(frontQQ.title, '晴天', '前端载荷有歌名（以前只传 title：undefined）');
eq(readinessOf('qq', frontQQ).ok, true, '卡① 点 QQ 榜歌：后端不用再搜');

const poolKG = carrySong(kgChart, 'kugou');
const snapKG = { ...carryIds(poolKG), carry: carryIds(poolKG) };
eq(readinessOf('kugou', snapKG).ok, true, '卡①/卡⑤ 点酷狗榜歌：hash+albumId 都到了');

// 5 keyStateOf 只说真话
const st = keyStateOf('qq', { name: '晴天', id: '97773' });
eq([st.ok, st.missing], [false, 'songmid,mediaMid'], '日志口径：缺哪几个键说清楚');

console.log('\n' + (bad ? `${bad} 项未通过` : '全部通过'));
process.exit(bad ? 1 : 0);
