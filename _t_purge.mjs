/* 自测：跨源同 ID 自动清理 + 时间格子抹除。用临时数据目录，不碰真库。 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'purge-'));
process.env.NETEASE_DATA_DIR = dir;
/* 造一份假库：网易云那条记的是 QQ/酷狗的 ID（历史串号），另有同源两条、短 ID 等干扰项 */
writeFileSync(join(dir, 'trackdb.json'), JSON.stringify({
  'netease:27987399': { source: 'netease', id: '27987399', hash: '', title: 'My Only Love', artist: 'Death By Fame', durationMs: 194000, playCount: 3, at: '2026-11-01T00:00:00.000Z' },
  'kugou:27987399': { source: 'kugou', id: '27987399', hash: '', title: '十年', artist: '韩红/陈奕迅', durationMs: 307000, playCount: 1, at: '2026-11-02T00:00:00.000Z' },
  'netease:1': { source: 'netease', id: '1', hash: '', title: '短ID歌', artist: '某人', durationMs: 100000 },
  'qq:000mvdhJ0oXejQ': { source: 'qq', id: '', songmid: '000mvdhJ0oXejQ', hash: '', title: '蜉蝣志', artist: '石岩', durationMs: 341000 },
}, null, 2));
writeFileSync(join(dir, 'track-dur.json'), JSON.stringify({
  'netease|myonlylove|deathbyfame': { sec: 194, at: '2026-11-01T00:00:00.000Z', title: 'My Only Love', artist: 'Death By Fame', id: '27987399' },
  'kugou|十年|韩红陈奕迅': { sec: 307, at: '2026-11-02T00:00:00.000Z', title: '十年', artist: '韩红/陈奕迅', id: '27987399' },
}));
writeFileSync(join(dir, 'dur-killed.json'), '{}');

const { putTrack, _resetTrackDbCache } = await import('./src/trackdb.js');
const { listKilled } = await import('./src/durkill.js');
const { fillDurByClient, rememberTrackDur } = await import('./src/trackdur.js');

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const read = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));

console.log('\n[一] 酷狗新入库一条同 ID 的歌 → 网易云那条（不同歌）应被清 ID，记录留着等认领');
/* 用 putTrack 走真实入库路径（内部会扫库） */
putTrack({ source: 'kugou', id: '27987399', hash: '', title: '十年', artist: '韩红/陈奕迅', durationMs: 307000 });

let db = read('trackdb.json');
ok(!!db['netease:27987399'], '不同歌的记录不整条删');
ok(db['netease:27987399'].id === '', '网易云那条的 id 被清空', JSON.stringify(db['netease:27987399']));
ok(db['netease:27987399'].hash === '' && db['netease:27987399'].songmid === '', 'hash/songmid 一并清空');
ok(db['netease:27987399'].verifyState === 'id-mismatch', '标成 id-mismatch');
ok(db['netease:27987399'].title === 'My Only Love', '歌名保留（等重新认领）');
ok(db['kugou:27987399'].id === '27987399', '同源这条不受影响');
ok(db['netease:1'].id === '1', '短 ID（长度 1）不参与判断，未被误伤');
ok(db['qq:000mvdhJ0oXejQ'].songmid === '000mvdhJ0oXejQ', 'QQ 的 songmid 记录不受牵连');

console.log('\n[二] 时间格子应被抹掉');
const killed = listKilled();
ok(Object.keys(killed).some((k) => k.startsWith('netease|') && killed[k].id === '27987399'), '网易云那格进了拉黑名单', JSON.stringify(killed));
const song = { title: 'My Only Love', artist: 'Death By Fame', durByClient: { netease: { sec: 194, at: 'x', id: '27987399' }, kugou: { sec: 307, at: 'y', id: '27987399' } } };
fillDurByClient(song);
ok(!song.durByClient.netease, '流水里的网易云格子被删掉', JSON.stringify(song.durByClient));
ok(!!song.durByClient.kugou, '酷狗那格留着（不同音源、是它自己的）');
ok(rememberTrackDur('netease', 'My Only Love', 'Death By Fame', 194, { id: '27987399' }) === false, '想再写回网易云那格会被拒');

console.log('\n[三] 同名但 ID 不同的另一版不受牵连');
const other = { title: 'My Only Love', artist: 'Death By Fame', durByClient: { netease: { sec: 200, at: 'z', id: '99999999' } } };
fillDurByClient(other);
ok(!!other.durByClient.netease, '同歌名歌手、但格子 ID 不同 → 不算被抹', JSON.stringify(other.durByClient));

console.log('\n[四] 反向：网易云新入库同 ID → 酷狗那条被清');
putTrack({ source: 'netease', id: '27987399', hash: '', title: 'My Only Love', artist: 'Death By Fame', durationMs: 194000 });
db = read('trackdb.json');
ok(db['kugou:27987399'].id === '', '酷狗那条的 id 被清空', JSON.stringify(db['kugou:27987399']));
ok(db['netease:27987399'].id === '27987399', '这次网易云这条是自己，不被误清');

console.log('\n[五] 同名 + 同 ID 的重复记录 → 整条删掉，只留当前源');
writeFileSync(join(dir, 'trackdb.json'), JSON.stringify({
  'netease:555666777': { source: 'netease', id: '555666777', hash: '', title: '光年之外', artist: 'G.E.M.邓紫棋', durationMs: 235505, playCount: 5, at: '2026-11-01T00:00:00.000Z' },
}, null, 2));
_resetTrackDbCache();
putTrack({ source: 'kugou', id: '555666777', hash: '', title: '光年之外', artist: 'G.E.M. 邓紫棋', durationMs: 235000 });
db = read('trackdb.json');
ok(!db['netease:555666777'], '同名那条被整条删掉', Object.keys(db).join(','));
ok(!!db['kugou:555666777'], '当前源这条留着');

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
