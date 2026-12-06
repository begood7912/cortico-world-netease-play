/* 自测：一周节流 + 串号就地改库。临时数据目录，不碰真库。 */
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'verify-'));
process.env.NETEASE_DATA_DIR = dir;
const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();

writeFileSync(join(dir, 'trackdb.json'), JSON.stringify({
  /* 新入库：没有任何核对标记 */
  'netease:254574': { source: 'netease', id: '254574', title: '后来', artist: '刘若英', durationMs: 341000, playCount: 5 },
  /* 三天前核过 */
  'netease:111111': { source: 'netease', id: '111111', title: '甲', artist: 'A', durationMs: 200000, verifyOkAt: ago(3) },
  /* 八天前核过 */
  'netease:222222': { source: 'netease', id: '222222', title: '乙', artist: 'B', durationMs: 200000, verifyOkAt: ago(8) },
  /* 串号样本：key 与 id 一致，但 ID 指的是别的歌 */
  'netease:28815250': { source: 'netease', id: '28815250', title: '后来', artist: '刘若英', durationMs: 341000, playCount: 7, at: '2026-11-01T00:00:00.000Z' },
}, null, 2));
writeFileSync(join(dir, 'track-dur.json'), '{}');
writeFileSync(join(dir, 'dur-killed.json'), '{}');

const { needsVerify, markVerifyOk, retargetTrack } = await import('./src/trackdb.js');

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const read = () => JSON.parse(readFileSync(join(dir, 'trackdb.json'), 'utf8'));

console.log('\n[一] 一周节流');
ok(needsVerify('netease', { id: '254574' }).need === true, '新入库的没核对标记 → 要查');
ok(needsVerify('netease', { id: '111111' }).need === false, '三天前核过 → 跳过');
ok(needsVerify('netease', { id: '222222' }).need === true, '八天前核过 → 再查');
ok(needsVerify('netease', { id: '999999' }).need === true, '库里没有 → 要查');

console.log('\n[二] 核过记时间，之后一周内不再查');
markVerifyOk('netease', { id: '254574' });
ok(needsVerify('netease', { id: '254574' }).need === false, '标记后立刻变「不用查」');
ok(!!read()['netease:254574'].verifyOkAt, 'verifyOkAt 已落盘');
ok(read()['netease:254574'].playCount === 5, '播放次数没被动');

console.log('\n[三] 串号就地改：旧 ID 抹掉、新 ID 写回同一条');
const r = retargetTrack('netease', { id: '28815250' }, {
  id: '254574', title: '后来', artist: '刘若英', durationMs: 341000,
});
const db = read();
ok(!!r && r.oldKey === 'netease:28815250', '找到的是旧 key', JSON.stringify(r && r.oldId));
ok(!db['netease:28815250'], '旧 key 已删除', JSON.stringify(Object.keys(db)));
ok(!!db['netease:254574'], '新 key 已写入');
ok(db['netease:254574'].id === '254574', '库里 ID 换成新的');
ok(db['netease:254574'].title === '后来' && db['netease:254574'].durationMs === 341000, '歌名与时长保持正确值');
ok(db['netease:254574'].playCount === 12, '换条记录时次数合并（旧 7 + 新 key 上原有 5）', String(db['netease:254574'].playCount));
ok(String(db['netease:254574'].verifyNote || '').includes('串号已改正'), '写了改正说明', String(db['netease:254574'].verifyNote));
ok(!!db['netease:254574'].verifyOkAt, '改完即记为已核对（一周内不再查）');
ok(needsVerify('netease', { id: '254574' }).need === false, '改完这一周不会再核');

console.log('\n[四] 旧 key 与新 key 相同时，次数不能翻倍');
const r2 = retargetTrack('netease', { id: '254574' }, {
  id: '254574', title: '后来', artist: '刘若英', durationMs: 341000,
});
const db2 = read();
ok(!!r2 && r2.oldKey === 'netease:254574', '命中的就是同一条', JSON.stringify(r2 && r2.oldKey));
ok(db2['netease:254574'].playCount === 12, '次数保持 12（没有自己加自己）', String(db2['netease:254574'].playCount));

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
