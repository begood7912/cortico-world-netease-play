/**
 * 4.0.11（用户口径 2026-12-06）：听歌聚合表 `data/listen-stats.json`。
 *
 * 背景：以前「听过什么」只有一个来源 —— 流水 `data/listening.jsonl`（一行一段）。
 * 面板、最近听过、推荐权重、时间格子全都是**每次现算**这份流水，行数只会越来越多。
 * 现在改成一张一歌一行的表：写的时候顺手记，读的时候直接取，流水只写不读。
 *
 * 一行一首歌，主键 = `歌名|歌手`（小写归一化）。字段与原内存聚合 cell 一一对应：
 *   t / a            歌名 / 歌手（远端给什么记什么，不按 hash 反改）
 *   id / sid         主 ID / 专用 ID（酷狗 sid 是 hash，能直接换直链）
 *   qmid / qmmid     QQ 的 songmid / media_mid（「时间格子」换源直放要用）
 *   clients[]        这一首被哪些客户端放过（netease-client / mpv-kugou / qq-client …）
 *   listens          收听次数（一段听满 MIN_SEC=20 秒才算 1 次）
 *   sec              累计秒数（只累加计过数的段，与旧口径完全一致）
 *   lastAt           最近一次开播时间（ISO）—— 排名页「最近」列、最近听过候选
 *   byClient{}       每个客户端各听了多少秒 —— 面板「时长·源」两列
 *   durByClient{}    每个源自己的歌曲时长 + ID + at —— 时间格子换源、trackdur 补齐
 *   curAt/curSec/curCounted   当前这一段结算到哪（同一段分多次写盘也只会算 1 次）
 *
 * 丢失检查（对照旧实现）：
 *   - 不足 20 秒的段：不计数、不计秒 —— 旧口径一致（MIN_SEC）
 *   - 同一段被 120 秒切分成多次落盘：靠 curAt 认出同一段，只累加秒数 —— 不会重复计次
 *   - 迟到补上的 id / sid / qmid / qmmid：只补空位，不覆盖已有的
 *   - durByClient 同一源只留最新那条（带 ID），与旧代码「at 更大的赢」一致
 */
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { state } from './store.js';

export const FILE = state('listen-stats.json');
/** 4.0.18：老流水只在这一个地方被读一次（升级迁移），迁完改名归档，以后不再写。 */
export const SRC = state('listening.jsonl');
export const MIN_SEC = 20;
export const VERSION = 2;

/** 同一首歌合并用的键：歌名|歌手，小写。 */
export const statKey = (title, artist) => `${String(title || '')}|${String(artist || '')}`.toLowerCase();

/** 客户端 → 三列音源（网易云 / 酷狗 / QQ）。与 listening.js 的 clientKindOf 完全同口径。 */
export const kindOf = (client) => {
  const c = String(client || '');
  if (c === 'kugou-client' || c === 'mpv-kugou') return 'kugou';
  if (c === 'qq-client' || c === 'mpv-qq') return 'qq';
  if (c === 'qishui-client' || c === 'mpv-qishui') return 'qishui';
  if (c === 'netease-client' || c === 'mpv-netease') return 'netease';
  return '';
};

const emptyRow = () => ({
  t: '', a: '', id: '', sid: '', qmid: '', qmmid: '',
  clients: [], listens: 0, sec: 0, lastAt: '', clicks: 0,
  byClient: {}, durByClient: {},
  curAt: '', curSec: 0, curCounted: false,
});

function normalizeRow(r) {
  const out = { ...emptyRow(), ...(r || {}) };
  out.clients = Array.isArray(out.clients) ? out.clients.filter(Boolean) : [];
  out.byClient = { ...(out.byClient || {}) };
  out.durByClient = { ...(out.durByClient || {}) };
  out.listens = Number(out.listens) || 0;
  out.sec = Number(out.sec) || 0;
  out.clicks = Number(out.clicks) || 0;
  out.curSec = Number(out.curSec) || 0;
  out.curCounted = out.curCounted === true;
  return out;
}

const cloneRow = (r) => ({
  ...r,
  clients: [...r.clients],
  byClient: { ...r.byClient },
  durByClient: Object.fromEntries(Object.entries(r.durByClient).map(([k, v]) => [k, { ...(v || {}) }])),
});

/* ---------------- 内存表 ---------------- */

let rows = new Map();
let loaded = false;
let dirty = false;
let saveTimer = null;
let saving = null;
let booting = null;

/**
 * 4.0.18：表的来源标记。判定「要不要迁移」只看这里，不看文件在不在 ——
 * 用户把旧流水拷回来也不能让历史被重复算一遍。
 *   src: 'jsonl'     从老流水重放建表（0.8 → 新版升级）
 *        'table-v1'  4.0.11~4.0.17 已经建过表，只是版本号补齐
 *        'new'       新装用户，两边都没有，建空表
 */
let meta = { v: 0, src: '', srcBytes: 0, srcLines: 0, migratedAt: '' };

/** 迁移进度（面板与 AI 读它，迁移中不要显示「一首都没听过」）。 */
let migration = { running: false, phase: '', lines: 0, songs: 0, listens: 0, sec: 0, error: '' };
export const isMigrating = () => migration.running;
export const migrationState = () => ({ ...migration });

/** 读表；表不存在或版本旧时才按判定去迁移。并发调用共用同一个 promise。 */
export async function load() {
  if (booting) return booting;
  booting = (async () => {
    loaded = true;
    let hasTable = false;
    try {
      const raw = await readFile(FILE, 'utf8');
      const j = JSON.parse(raw);
      const src = (j && j.rows) || {};
      for (const [k, v] of Object.entries(src)) rows.set(k, normalizeRow(v));
      meta = {
        v: Number(j && j.v) || 1,
        src: String((j && j.src) || ''),
        srcBytes: Number((j && j.srcBytes) || 0),
        srcLines: Number((j && j.srcLines) || 0),
        migratedAt: String((j && j.migratedAt) || ''),
      };
      hasTable = true;
    } catch { /* 文件不存在 / 坏了：走下面的判定 */ }

    if (!hasTable) await bootstrap();
    else if (Number(meta.v || 0) < VERSION) await upgradeTable();

    /* 点歌次数：账本才是权威，每次启动按账本覆盖一遍（幂等，不累加）。 */
    await refreshClicks();
    /* 迁移 / 点歌次数都落一次盘再交出去：面板与 AI 第一次读就是完整的。 */
    await save();
    return rows;
  })();
  return booting;
}

/* ---------------- 4.0.18 升级迁移 ---------------- */

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

/** 老流水一行 → 一段。字段口径与 4.0.11 回填脚本完全一致。 */
function segFromLine(line, fixArtist) {
  const s = String(line || '').trim();
  if (!s) return null;
  let r = null;
  try { r = JSON.parse(s); } catch { return null; }
  if (!r || !r.t) return null;
  const title = String(r.t);
  const rawArtist = String(r.a || '').trim();
  return {
    title,
    artist: rawArtist || (fixArtist ? String(fixArtist(title, rawArtist) || '') : ''),
    client: String(r.client || 'netease-client'),
    id: String(r.id || r.sid || ''),
    sid: String(r.sid || r.id || ''),
    qmid: String(r.qmid || ''),
    qmmid: String(r.qmmid || ''),
    at: String(r.at || ''),
    sec: Number(r.sec) || 0,
    dur: Number(r.dur) || 0,
  };
}

/** 流式重放老流水：逐行并进一张临时表，每 2000 行让出一次事件循环。 */
async function replayJsonl(target) {
  /* 歌手修正 / 曲库时长都按需动态加载：只在老流水真有缺的时候才把重模块拖进来。 */
  let fixArtist = null;
  let trackdb = null;
  try { ({ applyArtistFix: fixArtist } = await import('./artistfix.js')); } catch { fixArtist = null; }

  let lines = 0;
  const rl = createInterface({ input: createReadStream(SRC, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    lines += 1;
    const seg = segFromLine(line, fixArtist);
    if (seg) {
      const kind = kindOf(seg.client);
      if (kind && seg.dur > 0) {
        seg.durByClient = { [kind]: { sec: Math.round(seg.dur), at: seg.at, id: seg.id, sid: seg.sid, qmid: seg.qmid, qmmid: seg.qmmid } };
      } else if (kind && !trackdb) {
        /* 老行没带 dur：翻一次曲库补上（只影响「时长」列，不影响次数与秒数）。 */
        try { trackdb = await import('./trackdb.js'); } catch { trackdb = { none: true }; }
        const known = trackdb && !trackdb.none
          ? (trackdb.getTrack(kind, { id: seg.id, hash: seg.sid }) || trackdb.getTrackByName(kind, seg.title, seg.artist))
          : null;
        const ms = Number(known && known.durationMs) || 0;
        if (ms > 0) {
          seg.durByClient = { [kind]: { sec: Math.round(ms / 1000), at: seg.at, id: seg.id, sid: seg.sid, qmid: seg.qmid, qmmid: seg.qmmid } };
        }
      } else if (kind && trackdb && !trackdb.none && seg.dur <= 0) {
        const known = trackdb.getTrack(kind, { id: seg.id, hash: seg.sid }) || trackdb.getTrackByName(kind, seg.title, seg.artist);
        const ms = Number(known && known.durationMs) || 0;
        if (ms > 0) {
          seg.durByClient = { [kind]: { sec: Math.round(ms / 1000), at: seg.at, id: seg.id, sid: seg.sid, qmid: seg.qmid, qmmid: seg.qmmid } };
        }
      }
      applyTo(target, {
        title: seg.title, artist: seg.artist, at: seg.at, sec: seg.sec,
        client: seg.client, id: seg.id, sid: seg.sid, qmid: seg.qmid, qmmid: seg.qmmid,
        byClient: { [seg.client]: seg.sec },
        durByClient: seg.durByClient || {},
      });
    }
    if (lines % 2000 === 0) {
      migration.lines = lines;
      await new Promise((r) => setImmediate(r));
    }
  }
  return lines;
}

/** 把老流水改名归档（不删）：表哪天坏了，这是唯一的第二来源。 */
async function archiveJsonl(bytes) {
  try {
    const to = join(dirname(SRC), `listening.migrated-${stamp()}.jsonl`);
    await rename(SRC, to);
    return to;
  } catch {
    return '';
  }
}

/** 表不存在：有老流水就重放，没有就是新装用户。 */
async function bootstrap() {
  migration.running = true;
  migration.phase = 'checking';
  try {
    let bytes = 0;
    try { bytes = (await stat(SRC)).size; } catch { bytes = 0; }

    if (bytes > 0) {
      migration.phase = 'replaying';
      const target = new Map();
      const lines = await replayJsonl(target);
      /* 重放成功才换表：中途崩掉 = 没写标记，下次开机整份重来（覆盖式，不会翻倍）。 */
      rows = target;
      meta = { v: VERSION, src: 'jsonl', srcBytes: bytes, srcLines: lines, migratedAt: new Date().toISOString() };
      const t = totals();
      migration.lines = lines;
      migration.songs = t.songs;
      migration.listens = t.listens;
      migration.sec = t.sec;
      migration.phase = 'archiving';
      await archiveJsonl(bytes);
    } else {
      meta = { v: VERSION, src: 'new', srcBytes: 0, srcLines: 0, migratedAt: new Date().toISOString() };
    }

    dirty = true;
    migration.phase = 'saving';
    await save();
    migration.phase = 'done';
  } catch (error) {
    migration.error = String((error && error.message) || error).slice(0, 300);
    try { const { external } = await import('./log.js'); external('listenstats', 'migrate', { ok: false, error: migration.error }); } catch { /* 日志失败不影响启动 */ }
  } finally {
    migration.running = false;
  }
}

/** 已有表、但版本号是旧的：数据不再重放（表就是权威），只补版本号并归档老流水。 */
async function upgradeTable() {
  migration.running = true;
  migration.phase = 'upgrade';
  try {
    let bytes = 0;
    try { bytes = (await stat(SRC)).size; } catch { bytes = 0; }
    const t = totals();
    meta = {
      v: VERSION,
      src: meta.src || 'table-v1',
      srcBytes: bytes,
      srcLines: meta.srcLines || 0,
      migratedAt: meta.migratedAt || new Date().toISOString(),
    };
    migration.songs = t.songs;
    migration.listens = t.listens;
    migration.sec = t.sec;
    if (bytes > 0 && t.songs > 0) {
      migration.phase = 'archiving';
      await archiveJsonl(bytes);
    }
    dirty = true;
    await save();
    migration.phase = 'done';
  } catch (error) {
    migration.error = String((error && error.message) || error).slice(0, 300);
  } finally {
    migration.running = false;
  }
}

/** 点歌次数：按「歌名|歌手」从账本聚合，覆盖写（跑多少次结果都一样）。 */
async function refreshClicks() {
  let ledger = null;
  try {
    const { WORK_DIR } = await import('./proc.js');
    const raw = await readFile(join(WORK_DIR, 'notes', '点歌次数.json'), 'utf8');
    ledger = JSON.parse(raw);
  } catch {
    return; /* 账本不在：不动 clicks */
  }
  const songs = (ledger && ledger.songs) || {};
  const agg = new Map();
  for (const v of Object.values(songs)) {
    if (!v || !v.name) continue;
    const key = statKey(v.name, v.artist);
    const o = agg.get(key) || { name: String(v.name), artist: String(v.artist || ''), count: 0, last: '' };
    o.count += Number(v.count) || 0;
    if (String(v.last || '') > o.last) o.last = String(v.last || '');
    agg.set(key, o);
  }
  let changed = false;
  for (const [key, o] of agg) {
    let row = rows.get(key);
    if (!row) {
      row = emptyRow();
      row.t = o.name;
      row.a = o.artist;
      /* 从没听满过 20 秒但被点过的歌：只记点歌与最近时间，item 仍按 listens 过滤。 */
      row.lastAt = o.last;
      rows.set(key, row);
      changed = true;
    }
    if (row.clicks !== o.count) { row.clicks = o.count; changed = true; }
  }
  if (changed) markDirty();
}

export function isLoaded() { return loaded; }

/** 已加载多少首（队列用）。 */
export function size() { return rows.size; }

/**
 * 把「一段」并进一张表（可传 clone 做预览）。seg 形状：
 *   { title, artist, at, sec, client, clients?, id, sid, qmid, qmmid, byClient?, durByClient? }
 */
function applyTo(map, seg) {
  if (!seg || !seg.title) return;
  const key = statKey(seg.title, seg.artist);
  let row = map.get(key);
  if (!row) {
    row = emptyRow();
    row.t = String(seg.title);
    row.a = String(seg.artist || '');
    map.set(key, row);
  }
  const at = String(seg.at || '');
  if (at !== row.curAt) {
    row.curAt = at;
    row.curSec = 0;
    row.curCounted = false;
  }

  const sec = Math.max(0, Number(seg.sec) || 0);
  row.curSec += sec;
  if (!row.curCounted && row.curSec >= MIN_SEC) {
    row.curCounted = true;
    row.listens += 1;
    row.sec += row.curSec;
  } else if (row.curCounted) {
    row.sec += sec;
  }

  if (at && at > row.lastAt) row.lastAt = at;
  if (!row.id && seg.id) row.id = String(seg.id);
  if (!row.sid && seg.sid) row.sid = String(seg.sid);
  if (!row.qmid && seg.qmid) row.qmid = String(seg.qmid);
  if (!row.qmmid && seg.qmmid) row.qmmid = String(seg.qmmid);

  const cs = seg.clients && seg.clients.length ? seg.clients : [seg.client];
  for (const c of cs) {
    if (!c) continue;
    const s = String(c);
    if (!row.clients.includes(s)) row.clients.push(s);
  }
  const by = seg.byClient && Object.keys(seg.byClient).length
    ? seg.byClient
    : (seg.client ? { [seg.client]: sec } : {});
  for (const [c, s] of Object.entries(by)) {
    if (!c) continue;
    row.byClient[c] = (Number(row.byClient[c]) || 0) + (Number(s) || 0);
  }
  const dur = seg.durByClient && Object.keys(seg.durByClient).length ? seg.durByClient : null;
  if (dur) {
    for (const [kind, d] of Object.entries(dur)) {
      if (!d || !(Number(d.sec) > 0)) continue;
      const old = row.durByClient[kind];
      if (!old || String(d.at || '') >= String(old.at || '')) {
        row.durByClient[kind] = {
          sec: Number(d.sec) || 0,
          at: String(d.at || ''),
          id: String(d.id || ''),
          sid: String(d.sid || ''),
          qmid: String(d.qmid || ''),
          qmmid: String(d.qmmid || ''),
        };
      }
    }
  }
}

export function applySeg(seg) {
  applyTo(rows, seg);
  markDirty();
}

/** 记一笔「这首歌被点了一次」—— 点歌次数仍以 ledger 为准，这里只是镜像列。 */
export function bumpClicks(title, artist) {
  const key = statKey(title, artist);
  let row = rows.get(key);
  if (!row) { row = emptyRow(); row.t = String(title); row.a = String(artist || ''); rows.set(key, row); }
  row.clicks += 1;
  markDirty();
}

/** 表里所有行（深拷贝）。 */
export function rowsCopy() {
  const out = [];
  for (const [key, r] of rows) out.push({ key, ...cloneRow(r) });
  return out;
}

/**
 * 4.0.18：从表里删掉一首（解析不到 id 的垃圾记录，见 prune.js）。
 * 流水作废之后，表就是唯一记录 —— 删表行 = 以前删流水行。
 */
export function purgeRow(title, artist = '') {
  const t = String(title || '').trim();
  if (!t) return 0;
  const want = statKey(t, artist);
  let removed = 0;
  for (const key of [...rows.keys()]) {
    if (key === want) { rows.delete(key); removed += 1; continue; }
    /* 没给歌手时只按歌名删（与 filterListeningLines 的「给了歌手才比」一致）。 */
    if (!String(artist || '').trim() && key.startsWith(`${t.toLowerCase()}|`)) {
      rows.delete(key); removed += 1;
    }
  }
  if (removed) markDirty();
  return removed;
}

/**
 * 预览：表 + 额外几段（比如还没落盘的 pend），算出一份前端要的形状。
 * 返回结构就是 readListens() 的返回，字段与旧实现逐一对应。
 */
export function project(extra = []) {
  const map = new Map();
  for (const [k, r] of rows) map.set(k, cloneRow(r));
  for (const seg of extra) applyTo(map, seg);

  let totalListens = 0;
  let totalSec = 0;
  const items = [];
  for (const r of map.values()) {
    if (r.listens > 0) { totalListens += r.listens; totalSec += r.sec; }
    if (r.listens <= 0) continue;
    items.push({
      title: r.t,
      artist: r.a,
      id: r.id,
      sid: r.sid,
      qmid: r.qmid,
      qmmid: r.qmmid,
      listens: r.listens,
      sec: r.sec,
      lastAt: r.lastAt,
      clients: [...r.clients],
      byClient: { ...r.byClient },
      durByClient: Object.fromEntries(Object.entries(r.durByClient).map(([k, v]) => [k, { ...(v || {}) }])),
    });
  }
  items.sort((a, b) => b.listens - a.listens || b.sec - a.sec);
  return { ok: true, exists: true, items, totalListens, totalSec, rawSegments: map.size };
}

/**
 * 4.0.17（用户口径 2026-12-06）：给 AI 的「听歌事实」数据包 —— 只给计数与排序，
 * 谁是「最喜欢」由对面的模型自己判断，插件不下结论。
 * 口径固定的原因：AI 侧「固定用最少的」，最近只听 5 首且只要歌名。
 */
export function tastePack(opts = {}) {
  const kw = String((opts && opts.keyword) || '').trim().toLowerCase();
  /* 4.0.18：单曲追问（「这首我听过吗 / 听了多久 / 上次啥时候听的」）——
     只在表里找，找不到就如实说没有，不要拿别的歌顶上去。 */
  if (kw) {
    const hits = rowsCopy()
      .filter((r) => (r.listens > 0 || r.sec > 0 || r.clicks > 0)
        && (`${r.t}`.toLowerCase().includes(kw) || `${r.a}`.toLowerCase().includes(kw)))
      .sort((a, b) => b.sec - a.sec)
      .slice(0, 5);
    if (!hits.length) {
      return `表里没有名字含「${kw}」的歌 —— 可能没听满 20 秒（不够 20 秒不计数），`
        + '也可能从没在这几个播放器里放过。若只是问「点过几次」，用 netease_ledger 查账本。';
    }
    const fmtAt = (s) => (s ? String(s).slice(0, 16).replace('T', ' ') : '没记到');
    const lines = hits.map((r) => `- ${r.t}${r.a ? ` / ${r.a}` : ''}｜听 ${r.listens} 次｜`
      + `${Math.round(r.sec / 60)} 分${r.listens > 0 ? '' : '（不足 20 秒，不计次）'}｜`
      + `点过 ${r.clicks} 次｜最近 ${fmtAt(r.lastAt)}`);
    return `[查歌] 表里名字含「${kw}」的有 ${hits.length} 首：\n${lines.join('\n')}`
      + '\n（口径：满 20 秒才算一次；表里只有每首最后听到的时间，没有逐日明细。）';
  }
  const list = rowsCopy().filter((r) => r.listens > 0 || r.sec > 0);
  if (!list.length) return '听歌记录还是空的，一首都没听满过 20 秒。';
  let sec = 0;
  let listens = 0;
  for (const r of list) { sec += r.sec; listens += r.listens; }
  const at = list.map((r) => String(r.lastAt || '')).filter(Boolean).sort();
  const span = at.length ? `${at[0].slice(0, 10)}~${at[at.length - 1].slice(0, 10)}` : '未知';
  const recent = [...list]
    .sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')))
    .slice(0, 5);
  /* 点歌次数还没从账本回填全（历史 666 次仍是 0），有才列，免得 AI 误读成「一次没点过」。 */
  const hasClicks = list.some((r) => r.clicks > 0);
  const line = (r) => `${r.t}${r.a ? `-${r.a}` : ''}｜${Math.round(r.sec / 60)}分｜${r.listens}次`
    + `${hasClicks ? `｜${r.clicks}点` : ''}`;
  const top = (arr, n) => arr.slice(0, n).map(line).join('\n');
  const bySec = [...list].sort((a, b) => b.sec - a.sec);
  const byCnt = [...list].sort((a, b) => b.listens - a.listens || b.sec - a.sec);
  const byClick = list.filter((r) => r.clicks > 0).sort((a, b) => b.clicks - a.clicks || b.sec - a.sec);
  const art = new Map();
  for (const r of list) {
    const k = r.a || '未知';
    const o = art.get(k) || { sec: 0, songs: 0 };
    o.sec += r.sec; o.songs += 1;
    art.set(k, o);
  }
  const topArt = [...art.entries()].sort((a, b) => b[1].sec - a[1].sec).slice(0, 8)
    .map(([k, o]) => `${k}｜${(o.sec / 3600).toFixed(1)}小时｜${o.songs}首`);
  const out = [];
  out.push(`[汇总] 近一次收听跨 ${span}｜听过 ${list.length} 首 / ${(sec / 3600).toFixed(1)} 小时 / ${listens} 次`
    + '（表里只有每首「最后听到」的时间，没有逐日明细，所以别推算哪天听了多久）');
  out.push(`[最近听的 5 首] ${recent.map((r) => r.t).join('、')}`);
  out.push(`[按时长前 10]
${top(bySec, 10)}`);
  out.push(`[按次数前 10]
${top(byCnt, 10)}`);
  if (byClick.length) out.push(`[按点歌前 10]
${top(byClick, 10)}`);
  out.push(`[常听歌手前 8]
${topArt.join('\n')}`);
  out.push('口径：时长 / 次数 / 点歌三套计数并列，互不换算；哪一套代表「最喜欢」由你判断。');
  return out.join('\n\n');
}

export function totals() {
  let listens = 0;
  let sec = 0;
  for (const r of rows.values()) { listens += r.listens; sec += r.sec; }
  return { songs: rows.size, listens, sec };
}

/* ---------------- 落盘 ---------------- */

function markDirty() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void save();
  }, 3000);
  if (saveTimer.unref) saveTimer.unref();
}

/** 落盘：先写临时文件再 rename，断电/被杀不会留半个 JSON。 */
export async function save() {
  if (!dirty) return;
  if (saving) { await saving; return save(); }
  dirty = false;
  const payload = {
    v: VERSION,
    src: meta.src,
    srcBytes: meta.srcBytes,
    srcLines: meta.srcLines,
    migratedAt: meta.migratedAt,
    updated: new Date().toISOString(),
    rows: Object.fromEntries(rows),
  };
  saving = (async () => {
    try {
      await mkdir(dirname(FILE), { recursive: true });
      const tmp = `${FILE}.tmp`;
      await writeFile(tmp, JSON.stringify(payload), 'utf8');
      await rename(tmp, FILE);
    } catch {
      dirty = true;
    } finally {
      saving = null;
    }
  })();
  await saving;
}

/** 立刻落盘（退出 / 重启 / 回填后）。 */
export async function flushNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  await save();
}
