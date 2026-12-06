/* 临时验证：有 ID 时会不会被搜索换成另一个版本（形态2）。只读，不播放。 */
import { kugouUrl } from './src/playlink.js';

const HASH = 'C4904D4E3BBA872D41D3BDBF597E2B18';
const MIX = '39930117';

const s = { name: '晴天', artist: '周杰伦', hash: HASH, mixSongId: MIX, id: MIX };

for (const [label, opts] of [['A 不传 direct（live/AI 那条路）', {}], ['B 传 direct（页面点记录/时长格）', { direct: true }]]) {
  try {
    const r = await kugouUrl({}, s, 10000, opts);
    console.log(`\n${label}`);
    console.log(JSON.stringify({
      ok: r.ok, state: r.state, error: r.error,
      pick: r.pick ? { via: r.pick.via, score: r.pick.score, idHit: r.pick.idHit, mixSongId: r.pick.mixSongId, name: r.pick.name } : null,
      outHash: r.hash, outMix: r.mixSongId,
    }, null, 1));
  } catch (e) {
    console.log(`\n${label} ERR: ${e && e.message}`);
  }
}
