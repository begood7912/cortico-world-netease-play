/**
 * 歌曲向量持久库（3.0.15）—— **个人数据，不随 npm 包发布**。
 *
 * 为什么单独一个模块（用户口径 2026-12-04）：
 *   以前向量只放进程内 Map（embed.js 0.17.43「改为存入内存，不写文件」），
 *   结果每次宿主重启，300 多首歌名+歌手要重新编码一遍（bge-m3 约 15 秒）。
 *   而「歌名 + 歌手」这段文本**永远不变**，向量算一次就该永久有效 ——
 *   每次重算的都是本来不用算的东西，这是错的。
 *
 * 三层数据分清楚：
 *   1. 语料向量（本文件）：歌名+歌手 → 向量。只增不减，永久存。
 *   2. 音源身份：同一首歌在网易云/酷狗/QQ 各有各的 ID，挂在同一条向量下面。
 *   3. 查询向量（天气那 5 句）：**绝不入库**，只在内存里活一轮，算完即丢。
 *
 * 落盘方式刻意做成 **append-only JSONL**：
 *   老做法 `embed-cache.json` 是 5.7MB 整份重写，每 8 秒一次，磁盘和 CPU 尖峰都来自它；
 *   现在只追一行，永远不全量重写，那个尖峰不会再回来。
 *
 * 向量用 base64(Float32) 存：
 *   1024 维若按 JSON 数字存约 8KB/条，5000 条 40MB；
 *   base64 后约 5.5KB/条，且解码只需几十毫秒。精度也不丢（本来就是 float32）。
 *
 * 文件布局（都在 data/vectors/ 下）：
 *   songvec.jsonl              语料向量库（只增，一行一条）
 *   chart-current-<source>.json 最近一次取下来的榜单快照（覆盖写，300 首）
 *   chart-history.json          历史上见过的歌（只增，按 key 索引）
 *
 * 模型换了怎么办：库里的向量跟 model 绑死，模型一变整仓作废 ——
 *   老文件改名成 `songvec.<旧模型>.jsonl` 留档，新建一份，绝不混着用两个空间。
 */
import { existsSync, readFileSync, writeFileSync, renameSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, LOG_DIR, ensureDir, readJson, writeJson, logPath } from './store.js';
import { embedTexts } from './embed.js';
import { SOURCES } from './playspec.js';

export const VEC_DIR = join(DATA_DIR, 'vectors');
export const VEC_FILE = join(VEC_DIR, 'songvec.jsonl');
export const CHART_HIST_FILE = join(VEC_DIR, 'chart-history.json');
export const chartCurrentFile = (source) => join(VEC_DIR, `chart-current-${source || 'netease'}.json`);

/** 每条最多留多少条历史；超了按 last 从旧到新淘汰，防止文件无限长。 */
const MAX_ITEMS = 20000;
/** 历史榜单同理。 */
const MAX_HIST = 20000;

/* ------------------------------------------------------------------ */
/* 文本归一化：同一首歌必须落到同一个键，否则去重就是假的                */
/* ------------------------------------------------------------------ */

/** 全角转半角、压空白、去首尾、转小写 —— 只为一件事：让键稳定。 */
export function normText(s) {
  return String(s == null ? '' : s)
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** 一首歌的库内键：`歌名 歌手`。卡① 的 title 与卡⑤ 的 name 都归一到同一个键。 */
export function songKeyOf(s) {
  const name = (s && (s.name || s.title)) || '';
  const artist = (s && s.artist) || '';
  return normText(`${name} ${artist}`);
}

/* ------------------------------------------------------------------ */
/* float32 ↔ base64                                                     */
/* ------------------------------------------------------------------ */

function enc(v) {
  const f = new Float32Array(v);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');
}

function dec(str) {
  const buf = Buffer.from(String(str || ''), 'base64');
  if (!buf.length || buf.length % 4) return null;
  return Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
}

/* ------------------------------------------------------------------ */
/* 音源身份：这一家点歌要的键，从 SOURCES 里取，不在这里再抄一遍            */
/* ------------------------------------------------------------------ */

/** 从一首歌里抽出「各家要的那几个 ID」，只留校验通过的。 */
export function idsOf(song) {
  const src = String((song && (song.source || song.from)) || '').trim();
  const spec = SOURCES[src];
  if (!spec || !song) return null;
  const out = {};
  for (const f of spec.fields || []) {
    const v = song[f];
    if (v == null || v === '') continue;
    const test = spec.test && spec.test[f];
    if (test && !test(v)) continue;
    out[f] = String(v);
  }
  for (const f of spec.need || []) if (!out[f]) return null; // 缺必要键就不登记，免得点歌时白失败
  return Object.keys(out).length ? out : null;
}

/* ------------------------------------------------------------------ */
/* 库的加载 / 追加                                                      */
/* ------------------------------------------------------------------ */

let lib = null; // {model, dim, items: Map, file}

/* ------------------------------------------------------------------ */
/* 换模型：旧库备份、换回来时再取回（用户口径 2026-12-04）                  */
/* ------------------------------------------------------------------ */

/** 某个模型家族的备份路径：songvec.<家族>.jsonl（家族里含 @ 也照样当文件名）。 */
export function backupPathOf(family) {
  return join(VEC_DIR, `songvec.${String(family || 'unknown').replace(/[^a-zA-Z0-9@._-]/g, '_')}.jsonl`);
}

/** 读一个库文件第一行的模型（按家族名归一），空文件或坏文件返回 ''. */
function activeFamilyOf(file) {
  try {
    const raw = readFileSync(file, 'utf8');
    const first = raw.split(/\r?\n/).find((l) => l.trim());
    if (!first) return '';
    const r = JSON.parse(first);
    return modelFamily(r && r.m) || '';
  } catch {
    return '';
  }
}

/**
 * 把 src 库合并进 target 备份：同为该模型，按「歌名 歌手」键去重，
 * 同键取 last 更新的那一行（t2 大者）。合并是并集，绝不丢老条目。
 */
function mergeInto(target, src) {
  const rows = new Map();
  const readAll = (f) => {
    if (!existsSync(f)) return;
    let raw = '';
    try { raw = readFileSync(f, 'utf8'); } catch { return; }
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (!r || !r.k) continue;
      const prev = rows.get(r.k);
      if (!prev || (Number(r.t2) || Number(r.t) || 0) >= (Number(prev.t2) || Number(prev.t) || 0)) rows.set(r.k, r);
    }
  };
  readAll(target);
  readAll(src);
  ensureDir(VEC_DIR);
  const out = [...rows.values()].map((r) => JSON.stringify(r)).join('\n') + '\n';
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, out, 'utf8');
  renameSync(tmp, target);
}

/**
 * 换模型时切库：
 *   1. 当前活跃库（内容属于 from）先**合并备份**成 songvec.<from>.jsonl —— 增量不丢；
 *   2. 再把 to 的备份复制回来当活跃库；没有 to 的备份就清空，从零开始算。
 * 之后新模型的增量照旧 append 到活跃库；等哪天换回来，第一步会把它合并进它自己的备份。
 */
export function switchModel(from, to) {
  const fromF = modelFamily(from) || String(from || 'unknown');
  const toF = modelFamily(to) || String(to || 'unknown');
  if (!fromF || !toF || fromF === toF) return;
  try {
    if (existsSync(VEC_FILE)) mergeInto(backupPathOf(fromF), VEC_FILE);
    const src = backupPathOf(toF);
    if (existsSync(src)) {
      const tmp = `${VEC_FILE}.tmp`;
      writeFileSync(tmp, readFileSync(src), 'utf8');
      renameSync(tmp, VEC_FILE);
    } else if (existsSync(VEC_FILE)) {
      rmSync(VEC_FILE, { force: true });
    }
  } catch { /* 切库失败就当空库重来，别把进程带崩 */ }
}
let appendCount = 0;
let lastSizeWarn = 0;

/**
 * 3.0.15（用户口径，2026-12-03 实测）：模型按**家族名**归一类，不按完整名字。
 *   bge-m3 的 CPU 版与 GPU 版是同一套权重，同一句文本两边输出逐位相同 ——
 *   所以 `bge-m3:latest` 与 `bge-m3-cpu:latest` 必须算同一个模型、用同一个库，
 *   切后端不该把几百条向量白扔重算。
 * 做法：取冒号前当家族、冒号后当 tag，家族里剥掉 -cpu / -gpu 这类后端后缀。
 *   bge-m3:latest      → bge-m3@latest
 *   bge-m3-cpu:latest  → bge-m3@latest   （同一个）
 *   bge-m3:q8_0        → bge-m3@q8_0     （量化不同，仍分开）
 *   bge-small-zh:latest→ bge-small-zh@latest（真换了权重，才作废）
 */
export function modelFamily(model) {
  const raw = String(model || '').trim();
  if (!raw) return '';
  const i = raw.indexOf(':');
  const base = (i >= 0 ? raw.slice(0, i) : raw).replace(/[-_](cpu|gpu)$/i, '');
  const tag = i >= 0 ? raw.slice(i + 1) : '';
  return tag ? `${base}@${tag}` : base;
}

function modelOf(cfg) {
  return modelFamily((cfg && cfg.embedModel) || '');
}

function load(cfg) {
  const model = modelOf(cfg);
  if (lib && lib.model === model) return lib;

  ensureDir(VEC_DIR);

  /* 3.0.15：活跃库里装的不是这个模型的向量 → 先备份旧库，再把本模型的库取回来。 */
  const curFam = existsSync(VEC_FILE) ? activeFamilyOf(VEC_FILE) : '';
  if (curFam && model && curFam !== model) {
    switchModel(curFam, model);
    lib = null;
  }
  const items = new Map();
  let dim = 0;
  let bad = 0;
  let foreign = 0;

  if (existsSync(VEC_FILE)) {
    let raw = '';
    try { raw = readFileSync(VEC_FILE, 'utf8'); } catch { raw = ''; }
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let r;
      try { r = JSON.parse(line); } catch { bad++; continue; }
      if (!r || !r.k) continue;
      if (r.m && model && modelFamily(r.m) !== model) {
        // 异模型的行不读也不删（正常情况下 switchModel 已把它们换走），只记一笔
        foreign++;
        continue;
      }
      const v = dec(r.v);
      if (!v) { bad++; continue; }
      if (!dim) dim = v.length;
      if (v.length !== dim) { bad++; continue; }
      items.set(String(r.k), {
        v,
        src: r.src && typeof r.src === 'object' ? r.src : {},
        seen: Array.isArray(r.seen) ? r.seen : [],
        first: Number(r.t) || 0,
        last: Number(r.t2) || Number(r.t) || 0,
      });
    }
  }


  lib = { model, dim, items, bad };
  return lib;
}

/** 追加一批到文件（只追，不重写）。 */
function appendLines(rows) {
  if (!rows.length) return;
  try {
    appendFileSync(VEC_FILE, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  } catch { /* 写不进去只影响下次重启要不要重算 */ }
}

/** 把一条向量写进内存库 + 落盘。已存在的只补音源身份，不重写向量。 */
function putOne(key, vec, song, extra) {
  const L = lib;
  const now = Date.now();
  const prev = L.items.get(key);
  const ids = idsOf(song);
  const src = String((song && (song.source || song.from)) || '').trim();

  if (!prev) {
    const item = {
      v: vec,
      src: ids && src ? { [src]: ids } : {},
      seen: src ? [src] : [],
      first: now,
      last: now,
    };
    L.items.set(key, item);
    const row = { k: key, m: L.model, d: vec.length, v: enc(vec), t: now };
    if (ids && src) row.src = { [src]: ids };
    if (src) row.seen = [src];
    if (extra) row.x = extra;
    appendCount++;
    return row;
  }

  // 已存在：只合并音源身份 / seen，不动向量（向量是文本的函数，文本没变就不用改）
  if (ids && src) {
    prev.src = prev.src || {};
    prev.src[src] = ids;
    if (!prev.seen.includes(src)) prev.seen.push(src);
  }
  prev.last = now;
  return null; // 没有新行要写
}

/* ------------------------------------------------------------------ */
/* 对外：批量取向量（缺的才算）                                           */
/* ------------------------------------------------------------------ */

/**
 * 给一批歌拿向量：命中的直接返回，没命中的调一次 embedTexts，算完写库。
 * @param {object} cfg 设置（要 embedModel / 向量端点）
 * @param {Array} songs [{name|title, artist, source, id/hash/albumId/songmid/mediaMid…}]
 * @returns {Promise<Array<number[]|null>>} 与 songs 等长
 */
export async function embedSongs(cfg, songs) {
  const list = Array.isArray(songs) ? songs : [];
  if (!list.length) return [];

  const L = load(cfg);
  const out = new Array(list.length).fill(null);
  const miss = [];
  const upd = []; // 命中但补了新音源身份 → 也要追一行，否则重启就丢

  list.forEach((s, i) => {
    const k = songKeyOf(s);
    const it = k ? L.items.get(k) : null;
    if (it && Array.isArray(it.v) && it.v.length) {
      out[i] = it.v;
      // 命中时也顺手补身份：老条目可能只记过网易云，这次从 QQ 来就加上
      const ids = idsOf(s);
      const src = String((s && (s.source || s.from)) || '').trim();
      if (ids && src && (!it.src || !it.src[src])) {
        it.src = it.src || {};
        it.src[src] = ids;
        if (!it.seen.includes(src)) it.seen.push(src);
        it.last = Date.now();
        upd.push({ k, m: L.model, d: it.v.length, v: enc(it.v), t: it.first, t2: it.last, src: it.src, seen: it.seen });
      }
    } else if (k) {
      miss.push({ i, k, text: `${(s.name || s.title) || ''} ${s.artist || ''}`.trim() });
    }
  });

  if (!miss.length) {
    if (upd.length) appendLines(upd);
    trimIfNeeded(L);
    return out;
  }

  let vecs;
  try {
    vecs = await embedTexts(cfg, miss.map((m) => m.text));
  } catch (e) {
    throw e; // 交给调用方在卡上显示「向量模型不可用」
  }

  const rows = [];
  miss.forEach((m, j) => {
    const v = vecs && vecs[j];
    if (!v || !v.length) return;
    if (!L.dim) L.dim = v.length;
    if (v.length !== L.dim) return; // 维度不一致的一定是坏了，宁可不收
    out[m.i] = v;
    const song = list[m.i];
    const row = putOne(m.k, v, song);
    if (row) rows.push(row);
  });

  appendLines(rows);
  trimIfNeeded(L);
  return out;
}

/** 容量兜底：超过上限时按 last 淘汰最久没出现的，避免文件无限长。 */
function trimIfNeeded(L) {
  if (!L || L.items.size <= MAX_ITEMS) return;
  const arr = [...L.items.entries()].sort((a, b) => a[1].last - b[1].last);
  const drop = arr.slice(0, L.items.size - MAX_ITEMS);
  for (const [k] of drop) L.items.delete(k);
  // 淘汰后重写一份（罕见动作，可以接受一次全量）
  try {
    const lines = [];
    for (const [k, it] of L.items) {
      const row = { k, m: L.model, d: it.v.length, v: enc(it.v), t: it.first, t2: it.last, seen: it.seen, src: it.src };
      lines.push(JSON.stringify(row));
    }
    writeFileSync(VEC_FILE, lines.join('\n') + '\n', 'utf8');
  } catch { /* 写不了下次再缩 */ }
}

/* ------------------------------------------------------------------ */
/* 对外：榜单两份（当前 + 历史）                                          */
/* ------------------------------------------------------------------ */

let hist = null; // Map key → {name, artist, src, seen, first, last}

function loadHist() {
  if (hist) return hist;
  hist = new Map();
  const j = readJson(CHART_HIST_FILE, null);
  if (j && j.items && typeof j.items === 'object') {
    for (const [k, v] of Object.entries(j.items)) if (v) hist.set(k, v);
  }
  return hist;
}

function saveHist() {
  const H = loadHist();
  if (H.size > MAX_HIST) {
    const arr = [...H.entries()].sort((a, b) => (a[1].last || 0) - (b[1].last || 0));
    for (const [k] of arr.slice(0, H.size - MAX_HIST)) H.delete(k);
  }
  writeJson(CHART_HIST_FILE, { v: 1, at: Date.now(), items: Object.fromEntries(H) });
}

/**
 * 一次取榜之后调用：
 *   1. 「现在取的」覆盖写 `chart-current-<源>.json`（300 首，快照，随时可查）
 *   2. 「历史的」并进 `chart-history.json`（只增，按 歌名+歌手 去重）
 * 同一份榜单（at 相同）重复调用直接跳过，面板每 30 秒刷一次也不会反复写盘。
 */
export function recordChart(chart) {
  if (!chart || !chart.ok) return null;
  const source = String(chart.source || 'netease');
  const at = Number(chart.at) || 0;
  const curFile = chartCurrentFile(source);
  const prev = readJson(curFile, null);
  if (prev && Number(prev.at) === at && at && !chart.stale && !chart.fallback) {
    return { ...prev, added: 0 }; // 同一批，已经记过
  }

  const songs = [];
  for (const c of chart.charts || []) {
    const chartName = String((c && (c.name || c.id)) || '');
    const rows = (c && c.songs) || [];
    rows.forEach((s, idx) => {
      if (!s || !s.name) return;
      const ids = idsOf(s) || null;
      const artist = String(s.artist || '');
      songs.push({
        name: String(s.name),
        artist,
        rank: Number(s.rank) > 0 ? Number(s.rank) : idx + 1,
        chart: chartName,
        durMs: Number(s.durMs) || 0,
        ...(ids ? { ids } : {}),
      });
    });
  }

  /* 3.0.15：来源标记 —— 这批榜是「现取的 cur」还是「退到上一份 prev 兜底的」。
     兜底不走快照覆盖：那是几小时前的榜，不该把刚取到的新快照盖掉，只记进历史。 */
  const fallback = !!(chart.stale || chart.fallback);
  const via = String(chart.via || (fallback ? 'prev' : 'cur'));
  const snapshot = {
    v: 1,
    at,
    source,
    gen: via,
    via,
    stale: fallback,
    staleMs: Number(chart.staleMs) || 0,
    error: String(chart.error || ''),
    updateTime: Number(chart.updateTime) || 0,
    total: songs.length,
    songs,
  };
  if (!fallback) {
    try { writeJson(curFile, snapshot); } catch { /* 写不了不影响本次 */ }
  } else {
    // 兜底：现有快照保持不动，只在返回里带标记
    try {
      const keep = readJson(curFile, null);
      if (keep) { snapshot.at = keep.at; snapshot.total = keep.total; snapshot.songs = keep.songs; }
    } catch { /* 读不到就只记历史 */ }
  }

  // 历史：只增
  const H = loadHist();
  const now = Date.now();
  let added = 0;
  const addedSongs = []; // 与旧榜比出来的差额 —— 只对这些做向量
  for (const s of songs) {
    const k = songKeyOf(s);
    if (!k) continue;
    const prev2 = H.get(k);
    if (!prev2) {
      H.set(k, { name: s.name, artist: s.artist, src: source, first: now, last: now, seen: [source] });
      addedSongs.push({ name: s.name, artist: s.artist, source, ...(s.ids || {}) });
      added++;
    } else {
      prev2.last = now;
      prev2.artist = s.artist || prev2.artist;
      if (!Array.isArray(prev2.seen)) prev2.seen = [prev2.src || source];
      if (!prev2.seen.includes(source)) prev2.seen.push(source);
    }
  }
  if (added) {
    try { saveHist(); } catch { /* 写不了下次再补 */ }
  }

  return { ...snapshot, added, addedSongs };
}

/* ------------------------------------------------------------------ */
/* 取榜后预热：只对「与旧榜比出来的差额」编码                              */
/* ------------------------------------------------------------------ */

let warmInflight = null;
let warmKey = '';

/**
 * 3.0.15（用户口径）：新榜取来 → 和旧榜（chart-history）比出差额 →
 * **只对这些新歌** 算向量并落库，旧歌一条不碰。
 * 首次取榜会一次补 300 首（约 15 秒），之后每轮通常只有几十首甚至 0 首。
 * 后台跑、不挡面板；同一批不重复起。
 * @returns {Promise<{n:number, ms:number, hit:number}>}
 */
export async function warmVectors(cfg, songs) {
  const list = (songs || []).filter((s) => s && (s.name || s.title));
  if (!list.length) return { n: 0, ms: 0, hit: 0 };

  const L = load(cfg);
  const miss = [];
  let hit = 0;
  for (const s of list) {
    const k = songKeyOf(s);
    if (!k) continue;
    if (L.items.has(k)) { hit++; continue; }
    miss.push(s);
  }
  if (!miss.length) return { n: 0, ms: 0, hit };

  const key = `${L.model}|${miss.map((s) => songKeyOf(s)).sort().join('\u0001')}`;
  if (warmInflight && warmKey === key) return warmInflight;

  const t0 = Date.now();
  warmKey = key;
  warmInflight = (async () => {
    let n = 0;
    try {
      const vecs = await embedSongs(cfg, miss);
      n = vecs.filter(Boolean).length;
    } catch (e) {
      n = -1; // 端点不可用：下次再补，不算错误
    }
    const ms = Date.now() - t0;
    try {
      ensureDir(LOG_DIR);
      appendFileSync(logPath('vec.log'),
        `${new Date().toISOString()} warm 差额=${miss.length} 已算=${n} 命中=${hit} 用时=${ms}ms\n`, 'utf8');
    } catch { /* 日志写不了无所谓 */ }
    return { n, ms, hit, miss: miss.length };
  })().finally(() => { warmInflight = null; warmKey = ''; });

  return warmInflight;
}

/* ------------------------------------------------------------------ */
/* 诊断                                                                */
/* ------------------------------------------------------------------ */

/** 面板/排查用：库里多少条、维度、模型、文件多大。 */
export function vecStats(cfg) {
  const L = load(cfg);
  let bytes = 0;
  try { bytes = existsSync(VEC_FILE) ? readFileSync(VEC_FILE).length : 0; } catch { bytes = 0; }
  return {
    model: L.model,
    dim: L.dim || 0,
    items: L.items.size,
    bytes,
    file: VEC_FILE,
    bad: L.bad || 0,
    hist: existsSync(CHART_HIST_FILE) ? loadHist().size : 0,
  };
}

export const PATHS = { VEC_DIR, VEC_FILE, CHART_HIST_FILE };
