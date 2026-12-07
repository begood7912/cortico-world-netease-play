/**
 * 4.0.11：把历史听歌流水一次性回填进聚合表 `data/listen-stats.json`。
 *
 * 用法（仓库根目录）：
 *   node scripts/backfill-listen-stats.mjs            # 真跑，写表
 *   node scripts/backfill-listen-stats.mjs --dry      # 只算不写，并和旧口径逐首对账
 *
 * 口径与旧代码 readListens() 完全一致：
 *   - 同一段（歌名#歌手#at）的多行先合并；
 *   - 段听满 20 秒（MIN_SEC）才算 1 次、才累加秒数；
 *   - 歌手为空先套 artistfix 的修正；
 *   - 歌曲时长优先流水里的 dur，没有再查曲库（trackdb）；
 *   - durByClient 同一个源只留 at 最新的那条（带 ID）。
 */
import { readFile } from 'node:fs/promises';
import { state } from '../src/store.js';
import { applyArtistFix } from '../src/artistfix.js';
import { getTrack, getTrackByName } from '../src/trackdb.js';
import { applySeg, flushNow, load, project, kindOf, statKey, MIN_SEC } from '../src/listenstats.js';

const DRY = process.argv.includes('--dry');
const SRC = state('listening.jsonl');

const keyOf = (t, a) => `${String(t || '')}|${String(a || '')}`.toLowerCase();

function parseLine(line) {
  const s = String(line || '').trim();
  if (!s) return null;
  try {
    const r = JSON.parse(s);
    if (!r || !r.t) return null;
    const title = String(r.t);
    const rawArtist = String(r.a || '').trim();
    return {
      title,
      artist: applyArtistFix(title, rawArtist),
      client: String(r.client || 'netease-client'),
      sid: String(r.sid || r.id || ''),
      id: String(r.id || r.sid || ''),
      at: String(r.at || ''),
      sec: Number(r.sec) || 0,
      dur: Number(r.dur) || 0,
      qmid: String(r.qmid || ''),
      qmmid: String(r.qmmid || ''),
    };
  } catch {
    return null;
  }
}

function trackDurOf(it, kind) {
  if (it.dur > 0) return Math.round(it.dur);
  const known = kind
    ? (getTrack(kind, { id: it.id, hash: it.sid }) || getTrackByName(kind, it.title, it.artist))
    : null;
  const ms = Number(known && known.durationMs) || 0;
  return ms > 0 ? Math.round(ms / 1000) : 0;
}

async function main() {
  const raw = await readFile(SRC, 'utf8');
  const lines = raw.split('\n');
  const segs = new Map();   // key#at -> 段

  for (const line of lines) {
    const it = parseLine(line);
    if (!it) continue;
    const kind = kindOf(it.client);
    const trackDur = trackDurOf(it, kind);
    const k = `${keyOf(it.title, it.artist)}#${it.at}`;
    const cell = segs.get(k);
    if (cell) {
      cell.sec += it.sec;
      if (!cell.id && it.id) cell.id = it.id;
      if (!cell.sid && it.sid) cell.sid = it.sid;
      if (!cell.qmid && it.qmid) cell.qmid = it.qmid;
      if (!cell.qmmid && it.qmmid) cell.qmmid = it.qmmid;
      cell.clients.add(it.client);
      cell.byClient[it.client] = (Number(cell.byClient[it.client]) || 0) + it.sec;
      if (kind && trackDur > 0) {
        const old = cell.durByClient[kind];
        if (!old || it.at >= old.at) {
          cell.durByClient[kind] = { sec: trackDur, at: it.at, id: it.id, sid: it.sid, qmid: it.qmid, qmmid: it.qmmid };
        }
      }
    } else {
      segs.set(k, {
        title: it.title, artist: it.artist, client: it.client, clients: new Set([it.client]),
        id: it.id, sid: it.sid, qmid: it.qmid, qmmid: it.qmmid,
        at: it.at, sec: it.sec,
        byClient: { [it.client]: it.sec },
        durByClient: kind && trackDur > 0
          ? { [kind]: { sec: trackDur, at: it.at, id: it.id, sid: it.sid, qmid: it.qmid, qmmid: it.qmmid } }
          : {},
      });
    }
  }

  const list = [...segs.values()].sort((a, b) => a.at.localeCompare(b.at) || statKey(a.title, a.artist).localeCompare(statKey(b.title, b.artist)));

  // 旧口径参考表（自算一遍，用来逐首对账）
  const ref = new Map();
  for (const s of list) {
    const k = statKey(s.title, s.artist);
    const good = s.sec >= MIN_SEC;
    const c = ref.get(k) || { listens: 0, sec: 0, byClient: {}, lastAt: '' };
    if (good) { c.listens += 1; c.sec += s.sec; }
    if (s.at > c.lastAt) c.lastAt = s.at;
    for (const [cl, sec] of Object.entries(s.byClient || {})) {
      if (cl) c.byClient[cl] = (Number(c.byClient[cl]) || 0) + (Number(sec) || 0);
    }
    ref.set(k, c);
  }

  await load();
  if (!DRY) {
    for (const s of list) {
      applySeg({
        title: s.title, artist: s.artist, at: s.at, sec: s.sec,
        client: s.client, clients: [...s.clients],
        id: s.id, sid: s.sid, qmid: s.qmid, qmmid: s.qmmid,
        byClient: s.byClient, durByClient: s.durByClient,
      });
    }
    await flushNow();
  }

  const got = project();
  const gotMap = new Map(got.items.map((x) => [statKey(x.title, x.artist), x]));

  let miss = 0; let diffL = 0; let diffS = 0; let diffBy = 0;
  const samples = [];
  for (const [k, r] of ref) {
    const g = gotMap.get(k);
    if (!g) { miss += 1; if (samples.length < 5) samples.push(`缺：${k}`); continue; }
    if (g.listens !== r.listens) { diffL += 1; if (samples.length < 5) samples.push(`次数字 ${k} 旧${r.listens} 新${g.listens}`); }
    if (Math.abs(g.sec - r.sec) > 0) { diffS += 1; if (samples.length < 5) samples.push(`秒差 ${k} 旧${r.sec} 新${g.sec}`); }
    const keys = new Set([...Object.keys(r.byClient), ...Object.keys(g.byClient)]);
    for (const cl of keys) {
      if ((r.byClient[cl] || 0) !== (g.byClient[cl] || 0)) { diffBy += 1; break; }
    }
  }
  const refL = [...ref.values()].reduce((n, x) => n + x.listens, 0);
  const refS = [...ref.values()].reduce((n, x) => n + x.sec, 0);

  console.log(`流水行数 ${lines.length}，合并成段 ${list.length}`);
  console.log(`旧口径：${ref.size} 首 / ${refL} 次 / ${refS} 秒 / ${(refS / 3600).toFixed(2)} 小时`);
  console.log(`聚合表：${got.items.length} 首 / ${got.totalListens} 次 / ${got.totalSec} 秒 / ${(got.totalSec / 3600).toFixed(2)} 小时`);
  console.log(`对账：缺行 ${miss}，次数不一致 ${diffL}，秒数不一致 ${diffS}，分源秒数不一致 ${diffBy}`);
  if (samples.length) console.log('样例：\n  ' + samples.join('\n  '));
  console.log(DRY ? '（--dry 未写盘）' : `已写入 ${state('listen-stats.json')}`);
}

void main();
