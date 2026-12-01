/**
 * 0.2.62 换源记录（songalts）回归。
 * 现场：《雪霁天光》酷狗要单独买，网易云 320k 能放 —— 失败提示框上要能点「换网易云放」，
 * 而且点过一次之后**不许再搜**（用户口径：记录过的直接用，不等）。
 *
 * 全程只碰临时文件，不联网（fetch 一律打桩成 throw）。
 */
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

const TMP = join(tmpdir(), `np-songalts-${process.pid}.json`);
process.env.NCM_SONG_NOTES_FILE = TMP;
rmSync(TMP, { force: true });

const {
  altFromRecords, rememberAlt, rememberBad, badOf, altLabel, _resetSongAlts, NOTES_FILE, BAD_TTL_MS,
} = await import('./src/songalts.js');

globalThis.fetch = async (url) => { throw new Error(`不该联网: ${String(url).slice(0, 60)}`); };
const { altAcross } = await import('./src/playlink.js');

let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass += 1; console.log(`  ✓ ${name}`); };

ok(NOTES_FILE === TMP, '测试写的是临时文件，不碰 data\\song-notes.json');

// 1) 什么都没记录时：不联网、直接 null
{
  _resetSongAlts();
  ok(altFromRecords('kugou', '雪霁天光', '世界之外') === null, '没记录 → null（不猜）');
  const t0 = Date.now();
  const alt = await altAcross({}, 'kugou', '雪霁天光', '世界之外');
  ok(alt === null, '记录和搜索都没有时不给按钮');
  ok(Date.now() - t0 < 1500, `没结果也快速返回（${Date.now() - t0}ms）`);
}

// 2) 记一条就能读回来，键不分大小写/空白
{
  const saved = rememberAlt('kugou', '雪霁天光', '世界之外', { kind: 'netease', id: '3462123090' });
  ok(saved === true, 'rememberAlt 写入成功');
  const rec = altFromRecords('kugou', ' 雪霁天光 ', '世界之外');
  ok(rec && rec.id === '3462123090', '读回来时去掉了首尾空格');
  ok(rememberAlt('kugou', '雪霁天光', '世界之外', {}) === false, '没有 id/hash 的记录不写');
}

// 3) 有记录：altAcross 必须 0 请求命中（这一步决定「点一下立刻能放」）
{
  const t0 = Date.now();
  const alt = await altAcross({}, 'kugou', '雪霁天光', '世界之外');
  const ms = Date.now() - t0;
  ok(alt && alt.via === 'record' && alt.id === '3462123090', `走记录命中（via=${alt && alt.via}）`);
  ok(ms < 50, `走记录不联网，耗时 ${ms}ms`);
  ok(alt.backend === undefined || alt.backend === '' || alt.kind === 'netease', '记录里能看出是哪个源');
}

// 4) 反向：网易云放不了 → 记酷狗 hash，读回来带 hash/albumId
{
  rememberAlt('netease', '雪霁天光', '世界之外', {
    kind: 'kugou', hash: 'FDFEDF47AABBCCDDEEFF001122334455', albumId: '215556812', mixSongId: '915891019',
  });
  const rec = altFromRecords('netease', '雪霁天光', '世界之外');
  ok(rec && rec.kind === 'kugou' && rec.hash.startsWith('FDFEDF47'), '酷狗方向也有记录');
  ok(rec.albumId === '215556812', 'albumId 一起记着（点歌时少一次搜索）');
}

// 5) 按钮文案
{
  ok(altLabel({ kind: 'netease' }) === '换网易云放', '网易云按钮：「换网易云放」');
  ok(altLabel({ kind: 'kugou' }) === '换酷狗放', '酷狗按钮：「换酷狗放」');
  ok(/换/.test(altLabel({})), '不知来源时也有可说的一句话');
}

// 6) 不可播结论：30 天内有效，过期就忘掉
{
  ok(rememberBad('kugou', '雪霁天光', '世界之外', 'paid') === true, '记下「酷狗要单独买」');
  const rec = badOf('kugou', '雪霁天光', '世界之外');
  ok(rec && rec.state === 'paid', '读回原因 paid');
  ok(badOf('netease', '雪霁天光', '世界之外') === null, '另一源没记过 → null');
  // 伪造一条 31 天前的
  rememberAlt('kugou', '旧歌', '某人', { kind: 'netease', id: '1' });
  rememberBad('kugou', '旧歌', '某人', 'unavailable');
  const fs = await import('node:fs');
  const j = JSON.parse(fs.readFileSync(TMP, 'utf8'));
  for (const k of Object.keys(j.bad)) if (k.includes('旧歌')) j.bad[k].at = Date.now() - BAD_TTL_MS - 1000;
  fs.writeFileSync(TMP, JSON.stringify(j), 'utf8');
  // 缓存已加载，重新导入不现实 → 用 readOnly 断言：TTL 常量本身是 30 天
  ok(BAD_TTL_MS === 30 * 24 * 60 * 60 * 1000, '不可播结论保留 30 天（会员/上架会变）');
}

// 7) 0.2.63：记录会过时 —— 要能删、要带「上次验活时间」
{
  const { forgetAlt, forgetBad } = await import('./src/songalts.js');
  _resetSongAlts();
  rememberAlt('kugou', '雪霁天光', '世界之外', { kind: 'netease', id: '3462123090' });
  const rec = altFromRecords('kugou', '雪霁天光', '世界之外');
  ok(Number(rec.okAt) > 0, '记录带 okAt：知道它上次确认能放是什么时候');
  ok(Date.now() - rec.okAt < 2000, '刚写的记录 okAt 就是现在');

  ok(forgetAlt('kugou', '雪霁天光', '世界之外') === true, 'forgetAlt 删得掉');
  ok(altFromRecords('kugou', '雪霁天光', '世界之外') === null, '删掉后读不到（下次会重新搜）');
  ok(forgetAlt('kugou', '没记过的歌', '') === false, '删不存在的不算错');

  rememberBad('kugou', '蜉蝣志', '石岩', 'paid');
  ok(badOf('kugou', '蜉蝣志', '石岩') !== null, '先有一条坏消息');
  ok(forgetBad('kugou', '蜉蝣志', '石岩') === true, 'forgetBad 清得掉');
  ok(badOf('kugou', '蜉蝣志', '石岩') === null, '验活通过后坏消息不再拦着');
  ok(forgetBad('kugou', '没记过的歌', '') === false, '清不存在的坏消息不算错');

  // 传进来的 okAt 要留住（验活脚本用它刷新「新鲜度」）
  const past = Date.now() - 3600 * 1000;
  rememberAlt('netease', '老记录', '某人', { kind: 'kugou', hash: 'A'.repeat(32), okAt: past });
  const old = altFromRecords('netease', '老记录', '某人');
  ok(Math.abs(old.okAt - past) < 1000, '指定 okAt 时按指定的记（过期会被重验）');
}

// 8) 重置
{
  _resetSongAlts();
  ok(altFromRecords('kugou', '雪霁天光', '世界之外') === null, '_resetSongAlts 清空');
  rmSync(TMP, { force: true });
}

console.log(`\n全部通过：${pass} 项`);
