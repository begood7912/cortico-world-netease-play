/** 2026-12-05：验「点歌后补查一次」的三条路 ——
 *  A 正常：同一 ID、歌名歌手时长都对 → match，不动任何库；
 *  B ID 对不上（放的是另一条记录）→ id-mismatch，只写 identity-errors；
 *  C 库里这条 ID 的歌名被人写错 → 用实际播放的标题纠正回曲库（fix），账本只改名不加次数。
 *  跑之前宿主要在跑，且 web.html 已重建。
 */
import { verifyPlayed } from './src/playerctl.js';
import { getTrack, putTrack } from './src/trackdb.js';
import { readFileSync } from 'node:fs';

const API = 'http://127.0.0.1:58123/api/invoke';
const CFG = { playerBackend: 'mpv-kugou', kugouTier: 320, mpvListMode: 'keep' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const invoke = async (method, args = [{}]) => {
  const r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ panel: 'rank', method, args }) });
  return r.json();
};

const HASH = 'B99A444425F8E1A628D2F841D7A5E731';
const MID = '809462833';
const WANT = { title: '蜉蝣志', artist: '冀文刚', id: MID, hash: HASH, source: 'kugou', client: 'mpv-kugou' };

const p = await invoke('play', [{ title: '蜉蝣志', artist: '冀文刚', direct: true, hash: HASH, mixSongId: MID, id: MID }]);
console.log('点歌：', JSON.stringify({ ok: p.ok, title: p.title, message: p.message }));
await sleep(2600);
const ctl = await invoke('ctlState');
console.log('播放条：', JSON.stringify({ title: ctl.title, artist: ctl.artist, playing: ctl.playing, dur: ctl.durSec, id: ctl.trackId, hash: ctl.trackHash }));

const A = await verifyPlayed(CFG, WANT);
console.log('A 正常核对：', JSON.stringify(A), '库名=', getTrack('kugou', { id: MID, hash: HASH })?.title);

const B = await verifyPlayed(CFG, { ...WANT, id: '775667336', hash: '2E27A9FB138A63801D4BAE82FC0477E6' });
console.log('B ID 对不上：', JSON.stringify(B));

const before = getTrack('kugou', { id: MID, hash: HASH });
putTrack({ source: 'kugou', id: MID, hash: HASH, title: '污染测试错名', artist: '冀文刚', durationMs: before?.durationMs || 203000 });
console.log('C 前：库名被改成', getTrack('kugou', { id: MID, hash: HASH })?.title);
const C = await verifyPlayed(CFG, WANT);
const after = getTrack('kugou', { id: MID, hash: HASH });
console.log('C 纠正核对：', JSON.stringify(C));
console.log('C 后：库名=', after?.title, '歌手=', after?.artist, '时长ms=', after?.durationMs);

// 兜底恢复成正确名（不管 C 有没有纠正成功，都不留脏数据）
if (after && after.title !== '蜉蝣志') {
  putTrack({ source: 'kugou', id: MID, hash: HASH, title: '蜉蝣志', artist: '冀文刚', durationMs: after.durationMs || 0 });
  console.log('兜底已恢复库名');
}
await sleep(1200);
try {
  const lines = readFileSync('data/log/external.log', 'utf8').trim().split('\n').slice(-4);
  console.log('external.log 末尾：');
  for (const l of lines) console.log('  ', l);
} catch (e) { console.log('external.log 读不到', e.message); }
try {
  const errs = readFileSync('data/identity-errors.jsonl', 'utf8').trim().split('\n').slice(-2);
  console.log('identity-errors 末尾：');
  for (const l of errs) console.log('  ', l);
} catch { console.log('identity-errors 还没文件'); }
