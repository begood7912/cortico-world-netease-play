/** 0.2.79 回归：QQ 客户端档（命令行点歌 + 控制 + 状态）跑通一遍。
 *  会真的让 QQ 音乐客户端放歌，跑完停在暂停。
 *  用法：node _t_qq_client.mjs [--live]
 */
import { qqExe, qqState, qqControl, qqSeek, qqPlaySongid } from './src/qqclient.js';
import { readinessFor } from './src/playspec.js';
import { playOnBackend } from './src/playerplay.js';
import { playerNeeds, playerCaps } from './src/playerpanel.js';

const live = process.argv.includes('--live');
const cfg = { playerBackend: 'qq-client' };
const ms = async (label, fn) => {
  const t0 = Date.now();
  const r = await fn();
  console.log(`${label.padEnd(26)} ${String(Date.now() - t0).padStart(5)}ms  ${JSON.stringify(r).slice(0, 180)}`);
  return r;
};

console.log('exe            =', qqExe(cfg) || '(没找到)');
console.log('needs          =', JSON.stringify(playerNeeds(cfg)));
console.log('caps           =', JSON.stringify(playerCaps(cfg)));
console.log('readiness(songid)', JSON.stringify(readinessFor('qq-client', { id: '97773', source: 'qq' })));
console.log('readiness(只有 songmid)', JSON.stringify(readinessFor('qq-client', { songmid: '0039MnYb0qxYhV', source: 'qq' })));

const st = await ms('state', () => qqState({ fresh: true }));
console.log('  →', st.title, '-', st.artist, '| playing=', st.playing, '|', st.pos, '/', st.dur, '| vol=', st.volume, st.error || '');

if (!live) {
  console.log('\n（只读部分完成；加 --live 才会真的点歌/切歌）');
  process.exit(0);
}

await ms('control next', () => qqControl(cfg, 'next'));
await ms('control pause', () => qqControl(cfg, 'pause'));
await ms('control play', () => qqControl(cfg, 'play'));
await ms('seek 30', () => qqSeek(cfg, 30));
const st2 = await qqState({ fresh: true });
console.log('  seek 之后 pos =', st2.pos, '/', st2.dur);

/* 走完整点歌链路：只带数字 id（榜单条目就是这种形状） */
const r = await ms('playOnBackend(id=449205)', () => playOnBackend(cfg, { name: '稻香', artist: '周杰伦', id: '449205', source: 'qq' }, 'user', 'qq-client'));
console.log('  →', r.ok ? r.message : r.message || r.reason);
const st3 = await qqState({ fresh: true });
console.log('  QQ 现在放 =', st3.title, '-', st3.artist, '| playing=', st3.playing);

/* 只带 songmid（走换算，不再搜索） */
const r2 = await ms('playOnBackend(只有 songmid)', () => playOnBackend(cfg, { name: '晴天', artist: '周杰伦', songmid: '0039MnYb0qxYhV', source: 'qq' }, 'user', 'qq-client'));
console.log('  →', r2.ok ? r2.message : r2.message || r2.reason);

await qqControl(cfg, 'pause');
console.log('\n已暂停收尾');
