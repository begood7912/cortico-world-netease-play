/* 用真实库的**副本**验证跨源清理会清掉哪一条（不改真库）。 */
import { mkdtempSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'purge-real-'));
process.env.NETEASE_DATA_DIR = dir;
copyFileSync('./data/trackdb.json', join(dir, 'trackdb.json'));
copyFileSync('./data/track-dur.json', join(dir, 'track-dur.json'));
writeFileSync(join(dir, 'dur-killed.json'), '{}');

const { putTrack } = await import('./src/trackdb.js');
const { listKilled } = await import('./src/durkill.js');

const before = JSON.parse(readFileSync(join(dir, 'trackdb.json'), 'utf8'));
console.log('清理前 —— id=27987399 的记录：');
for (const [k, v] of Object.entries(before)) {
  if (String(v.id) === '27987399') console.log(`  ${k}  ${v.title} / ${v.artist}  ${Math.round((v.durationMs || 0) / 1000)}s  play=${v.playCount || 0}`);
}

/* 模拟「酷狗《十年》刚播完，拿它的 ID 入库」 */
const out = putTrack({ source: 'kugou', id: '27987399', title: '十年', artist: '韩红/陈奕迅', durationMs: 307000 });

const after = JSON.parse(readFileSync(join(dir, 'trackdb.json'), 'utf8'));
console.log('\n清理后 —— 同一个 ID 的两条：');
for (const [k, v] of Object.entries(after)) {
  if (k.endsWith(':27987399')) console.log(`  ${k}  id="${v.id}"  hash="${v.hash}"  ${v.title} / ${v.artist}  ${v.verifyState || '-'}`);
}
console.log('\n本次入库这条：', JSON.stringify({ id: out && out.id, title: out && out.title }));
console.log('拉黑的时间格子：', JSON.stringify(listKilled(), null, 1));
