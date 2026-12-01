/** 0.2.58：解析失败到阈值 → 删掉听歌流水里那条记录 */
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ncm-prune-'));
const LISTEN = join(dir, 'listening.jsonl');
const MISS = join(dir, 'songid-miss.json');
process.env.NCM_LISTENING_FILE = LISTEN;
process.env.NCM_SONGID_MISS_FILE = MISS;
process.env.NCM_SONGID_MISS_LIMIT = '3';

const JUNK = '测试垃圾条目 第4期';
const lines = [
  { t: JUNK, a: '', at: '2026-11-30T00:00:00Z', sec: 11, ok: true },
  { t: '童年', a: '罗大佑', at: '2026-11-30T00:00:01Z', sec: 200, ok: true },
  { t: JUNK, a: '', at: '2026-11-30T00:00:02Z', sec: 11, ok: true },
  { t: '起风了', a: '买辣椒也用券', at: '2026-11-30T00:00:03Z', sec: 300, ok: true },
];
writeFileSync(LISTEN, lines.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');

const { resolveId, missCount, _resetMissForTest } = await import('./src/songid.js');
const { filterListeningLines } = await import('./src/prune.js');

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass += 1; console.log('  ok', name); } else { fail += 1; console.log('  FAIL', name); } };

const emptyFetch = async () => ({ json: async () => ({ result: { songs: [] } }) });

// 1) 纯函数：只删同名那条，别的行不动
{
  const src = readFileSync(LISTEN, 'utf8');
  const r = filterListeningLines(src, { title: JUNK, artist: '' });
  ok(r.removed === 2, `纯函数删掉 2 行（实际 ${r.removed}）`);
  ok(r.text.split('\n').filter((x) => x.trim()).length === 2, '剩下的 2 行是正常的歌');
}

// 2) 失败不到阈值：不删
_resetMissForTest();
let r1 = await resolveId(JUNK, '', { fetcher: emptyFetch });
let r2 = await resolveId(JUNK, '', { fetcher: emptyFetch });
ok(r1 === '' && r2 === '', '查不到回空串');
ok(missCount(JUNK, '') === 2, `失败记了 2 次（实际 ${missCount(JUNK, '')}）`);
ok(readFileSync(LISTEN, 'utf8').includes(JUNK), '没到阈值时记录还在');

// 3) 第 3 次：到阈值 → 那条记录被删掉
const r3 = await resolveId(JUNK, '', { fetcher: emptyFetch });
const after = readFileSync(LISTEN, 'utf8');
ok(r3 === '', '第 3 次仍回空串');
ok(!after.includes(JUNK), '到阈值后这条记录被删掉了');
ok(after.includes('童年') && after.includes('起风了'), '正常的歌一行没少');
ok(missCount(JUNK, '') === 0, '删除后计数清零');

// 4) 记录没了就不用再查了：再查一次也不会再涨次数（说明源头已断）
const r4 = await resolveId(JUNK, '', { fetcher: emptyFetch });
ok(r4 === '' && missCount(JUNK, '') === 1, '记录删掉后重新计数从 1 开始（说明没有遗留黑名单）');

console.log(`\n${fail ? `失败 ${fail} 项` : `切歌清理自测全部通过（${pass} 项）`}`);
process.exit(fail ? 1 : 0);
