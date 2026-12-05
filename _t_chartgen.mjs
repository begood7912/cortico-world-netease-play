/**
 * 3.0.15 榜单缓存两代自测（不联网、不 spawn）：
 *   「以前旧的第一份不丢，更早的第二份丢掉」，外加 cur/prev 标记与换榜不兜底。
 * 跑法：node _t_chartgen.mjs
 */
import { saveChart, readPrevChart, peekChartAny, PATHS } from './src/chart.js';
import { readFileSync, rmSync, existsSync } from 'node:fs';

let fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.log('✗', m, JSON.stringify(a), '!=', JSON.stringify(b)); fail++; } else console.log('✓', m); };

const FILE = PATHS.CHART_QQ_FILE;
const PREV = PATHS.CHART_QQ_PREV_FILE;
for (const f of [FILE, PREV]) rmSync(f, { force: true });

const ids = ['26', '62'];
const mk = (at, ok = true) => ({
  at, version: 1, ok, source: 'qq', ids, take: 300,
  charts: ok ? [{ id: '26', name: '飙升榜', songs: [{ name: `歌${at}`, artist: 'A', songmid: 'm1', mediaMid: 'm1', source: 'qq', rank: 1 }] }] : [],
  updateTime: 0, error: ok ? '' : '没取到', errors: ok ? [] : [{ id: '26', error: 'x' }],
});

/* 1 第一次成功：只有 cur，没有 prev（第一份旧还不存在） */
saveChart(FILE, mk(1000));
eq(existsSync(PREV), false, '第一代没有 prev');
eq(JSON.parse(readFileSync(FILE, 'utf8')).gen, 'cur', 'cur 带 gen=cur 标记');

/* 2 第二次成功：旧的第一份退成 prev，不丢 */
saveChart(FILE, mk(2000));
eq(JSON.parse(readFileSync(FILE, 'utf8')).at, 2000, 'cur 换新');
eq(readPrevChart(FILE).at, 1000, '第一份旧进 prev（没丢）');
eq(readPrevChart(FILE).gen, 'prev', 'prev 带 gen=prev 标记');

/* 3 第三次成功：第一份旧变第二份旧 → 丢掉；prev 只剩上一个 */
saveChart(FILE, mk(3000));
eq(readPrevChart(FILE).at, 2000, 'prev 只留上一份（1000 被丢掉）');

/* 4 取失败：不占 prev 位，只盖 cur */
saveChart(FILE, mk(4000, false));
eq(JSON.parse(readFileSync(FILE, 'utf8')).ok, false, 'cur 是失败记录');
// 失败前 cur 里是成功份 3000 → 它必须被保住，退进 prev（否则这份就没了）
eq(readPrevChart(FILE).at, 3000, '失败前把最后一次成功份保住到 prev');

/* 5 兜底：cur 不合格 → 自动退 prev，并标 via=prev */
const got = peekChartAny(ids, 'qq');
eq(got && got.at, 3000, '兜底拿到 prev 那份（最后一次成功）');
eq(got && got.via, 'prev', '兜底标记 via=prev');
eq(got && got.gen, 'prev', '兜底标记 gen=prev');

/* 6 换榜不兜底：prev 是旧榜，不许拿来顶 */
eq(peekChartAny(['26'], 'qq'), null, '换了榜 → 不给旧榜');

/* 7 正常命中：cur 合格时优先 cur */
saveChart(FILE, mk(5000));
const cur = peekChartAny(ids, 'qq');
eq(cur && cur.at, 5000, '优先拿 cur');
eq(cur && cur.via, 'cur', '标记 via=cur');

for (const f of [FILE, PREV]) rmSync(f, { force: true });
console.log(fail ? `\n失败 ${fail} 项` : '\n全部通过');
process.exit(fail ? 1 : 0);
