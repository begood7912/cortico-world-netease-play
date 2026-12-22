/**
 * 4.0.24（用户口径 2026-12-10）：跨平台「变化」计算。
 *
 * 背景：四源（网易云 / 酷狗 / QQ / 汽水）全部榜每小时落一版快照（data/chartsnap/<源>/<榜id>.json），
 * 平时只有「点开某个榜」时才比对一次，全局是散的。这一层把四源全部读一遍、
 * 按「歌名 + 歌手」归一化合并同一首歌，按**三个时间窗**各产四类清单：
 *
 *   crossUp  两个平台以上同时往上走（单平台刷榜刷不出来的那种）
 *   risers   涨幅最大（按榜长归一化，长榜升 200 位不等于真火）
 *   newSongs 这个窗里新进榜、且进了前排
 *   steady   多榜在榜且名次稳的（「还有什么能听」兜底池，只按日窗算）
 *
 * 三个窗对的是快照里已经存好的三套基线：
 *   h   上一小时（compareSnap 的 prevRank / delta）
 *   day 昨自然日最后一版（dayRank / dayDelta）
 *   week 上周同一天（weekRank / weekDelta）
 *
 * 一次算完约 0.3 秒（四源约 155 榜 / 约 1 万条），同步轮结束就重算一份落盘，
 * AI 问话和网页标签都读这一份，不重复算。
 *
 * 逐字比对的前提：四家 id 体系互不相通，只能靠归一化名字匹配；
 * 同名翻唱/Remix 可能被并成一首 —— 结果里带 `plats` 明细，让人自己看得见。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { compareSnap } from './chartsnap.js';

/* 仓库根（本文件在 <根>/src 下）—— 用 fileURLToPath 而不是 import.meta.dirname，
   老一点的 node 也认。 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAP_DIR = path.join(ROOT, 'data', 'chartsnap');
const OUT_FILE = path.join(ROOT, 'data', 'crossup.json');
const SOURCES = ['netease', 'kugou', 'qq', 'qishui'];
/** 四源里「全平台同升」的阈值：四家都升才算全网同升（原来三源时是三家里都升）。 */
export const PLAT_TOTAL = SOURCES.length;
/** 三个时间窗。面板上是「小时 / 日 / 周」三个标签，顺序也按这个。 */
export const WINDOWS = ['h', 'day', 'week'];

/** 权重集中放这里：改口径只动这一块，别散到各处。 */
export const WEIGHTS = {
  /* 跨平台：每多一个平台上升加多少分（两平台=1 份，三平台=2 份） */
  perPlat: 40,
  /* 单平台升幅：按榜长归一化后的百分点 × 这个系数 */
  perPct: 1.6,
  /* 名次本身（越靠前越值钱）：前 10 额外加分 */
  top10: 25,
  top50: 10,
  /* 跨平台时「各平台名次都很靠前」的加成 */
  crossTop50: 15,
  /* 时长过滤：低于 90 秒的片段/试听不推荐 */
  minDurMs: 90000,
  /* 榜长过滤：少于 50 首的小榜不算（噪声太大） */
  minBoardLen: 50,
  /* 涨幅门槛：名次差至少这么多、且占榜长至少这么多百分点，才进 risers */
  riserMinDelta: 10,
  riserMinPct: 2,
  /* 新进只留前排 */
  freshMaxRank: 50,
  /* 全榜变化（小时窗）的门槛：名次差至少这么多才进榜 */
  moverMinDelta: 10,
};

const norm = (s) => String(s || '')
  .toLowerCase()
  /* 去掉括号里的版本说明：Live / 烟嗓版 / Remix … */
  .replace(/[（(\[【].{0,30}[）)\]】]/g, '')
  .replace(/[\s·・\-—_.,'"!?:;&/\\+*~|]/g, '')
  .replace(/[^\p{L}\p{N}]/gu, '');

const songKey = (name, artist) =>
  norm(name) + '|' + norm(String(artist || '').split(/[、,/&]/)[0]);

function snapshotFiles() {
  const out = [];
  for (const src of SOURCES) {
    const dir = path.join(SNAP_DIR, src);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.json')) out.push({ source: src, id: f.replace(/\.json$/, '') });
    }
  }
  return out;
}

/** 三套基线的取法：base=那个窗里的旧名次（0 表示当时不在榜），d=名次差 */
const BASE_OF = {
  h: (row) => ({ base: row.prevRank || 0, d: row.delta || 0 }),
  day: (row) => ({ base: row.dayRank || 0, d: row.dayDelta || 0 }),
  week: (row) => ({ base: row.weekRank || 0, d: row.weekDelta || 0 }),
};

/**
 * 算一遍（纯计算，不写盘）。返回 digest 对象。
 */
export function computeDigest() {
  const T0 = process.hrtime.bigint();
  const files = snapshotFiles();
  const songs = new Map();     // key -> { name, artist, durMs, plats:{h/day/week:{源:{...}}}, boards, best… }
  const fresh = { h: [], day: [], week: [] };   // 各窗的新进
  let tracks = 0;

  /* 4.0.27（用户报障 2026-12-12）：跨平台页点「整行」和点某一家小图标，要落到**同一版**。
     榜单快照里每行带 `extra`（酷狗 hash/albumId/mixSongId、QQ songid/songmid/mediaMid），
     这里原样带着往下传；前端点歌时把它铺成点歌参数，哪一家点哪一条就是榜上那一条，
     不会退回去按「歌名+歌手」重搜、搜出另一版录音。 */
  const carryOf = (row, source) => {
    const ex = (row && row.extra) || {};
    if (source === 'qq') {
      return {
        songid: String(row.id || ''),
        songmid: String(ex.sm || ''),
        mediaMid: String(ex.mm || ''),
      };
    }
    if (source === 'kugou') {
      return {
        hash: String(ex.h || ''),
        albumId: String(ex.aid || ''),
        mixSongId: String(ex.mid || row.id || ''),
      };
    }
    /* 4.0.38：汽水那 4 个官方榜也进跨平台算了，它的 id 就是 trackId（playspec 认 qsId / id） */
    if (source === 'qishui') {
      const sid = String((row && row.id) || '');
      return { id: sid, qsId: sid };
    }
    return { id: String((row && row.id) || '') };
  };

  for (const f of files) {
    let r = null;
    try { r = compareSnap(f.source, f.id); } catch { continue; }
    if (!r || !r.ok) continue;
    const boardLen = r.rows.length || 0;
    if (boardLen < WEIGHTS.minBoardLen) continue;

    for (const row of r.rows) {
      tracks += 1;
      const k = songKey(row.name, row.artist);
      let e = songs.get(k);
      if (!e) {
        e = {
          key: k,
          name: row.name,
          artist: row.artist,
          durMs: row.durMs || 0,
          plats: { h: {}, day: {}, week: {} },
          big: { h: {}, day: {}, week: {} },
          boards: 0,
          best: 1e9,
          bestBoard: '',
          bestOf: 0,
          bestId: '',
          bestSource: '',
          bestCarry: {},
        };
        songs.set(k, e);
      }
      e.boards += 1;
      if ((row.durMs || 0) > e.durMs) e.durMs = row.durMs || 0;
      if (row.rank < e.best) {
        e.best = row.rank;
        e.bestBoard = r.name;
        e.bestOf = row.rankOf || boardLen;
        e.bestId = row.id;
        e.bestSource = f.source;
        e.bestCarry = carryOf(row, f.source);
      }

      for (const w of WINDOWS) {
        const { base, d } = BASE_OF[w](row);
        /* 这个窗里当时不在榜：算新进（只留前排） */
        if (!base) {
          if (row.rank <= WEIGHTS.freshMaxRank) {
            fresh[w].push({
              name: row.name,
              artist: row.artist,
              source: f.source,
              board: r.name,
              rank: row.rank,
              of: row.rankOf || boardLen,
              id: row.id,
              carry: carryOf(row, f.source),
            });
          }
          continue;
        }
        /* 同平台多榜：取「这个窗里升幅最大的那一版」作为这个平台代表（crossUp/risers 用） */
        const p = e.plats[w][f.source];
        if (!p) {
          e.plats[w][f.source] = { d, rank: row.rank, of: row.rankOf || boardLen, board: r.name, id: row.id, carry: carryOf(row, f.source) };
        } else if (d > p.d) {
          p.d = d;
          p.rank = row.rank;
          p.of = row.rankOf || boardLen;
          p.board = r.name;
          p.id = row.id;
          p.carry = carryOf(row, f.source);
        }
        /* 另记一份「变化绝对值最大的那一版」，给小时窗的全榜变化用（升跌都算） */
        const b = e.big[w][f.source];
        if (!b || Math.abs(d) > Math.abs(b.d)) {
          e.big[w][f.source] = { d, rank: row.rank, of: row.rankOf || boardLen, board: r.name, id: row.id, carry: carryOf(row, f.source) };
        }
      }
    }
  }

  const usable = (e) => e.durMs === 0 || e.durMs >= WEIGHTS.minDurMs;

  /** 一个窗的四类清单（steady 只在 day 窗算一次，三个窗共用） */
  const listsOf = (w) => {
    /* 一）跨平台同升：两个平台以上（四源里任意 2 家都升就算；4 家全升才是「全网同升」） */
    const crossUp = [];
    for (const e of songs.values()) {
      if (!usable(e)) continue;
      const plats = Object.entries(e.plats[w] || {}).filter(([, p]) => p.d > 0);
      if (plats.length < 2) continue;
      let score = (plats.length - 1) * WEIGHTS.perPlat;
      for (const [, p] of plats) {
        score += (p.d / Math.max(1, p.of)) * 100 * WEIGHTS.perPct;
        if (p.rank <= 10) score += WEIGHTS.top10;
        else if (p.rank <= 50) score += WEIGHTS.top50;
      }
      if (plats.every(([, p]) => p.rank <= 50)) score += WEIGHTS.crossTop50;
      crossUp.push({
        name: e.name,
        artist: e.artist,
        up: plats.length,
        score: Math.round(score),
        plats: Object.fromEntries(plats.map(([s, p]) => [s, { d: p.d, rank: p.rank, of: p.of, board: p.board, id: p.id, carry: p.carry || {} }])),
      });
    }
    crossUp.sort((a, b) => b.up - a.up || b.score - a.score);

    /* 二）涨幅最大（单平台也算，但按榜长归一化） */
    const risers = [];
    for (const e of songs.values()) {
      if (!usable(e)) continue;
      for (const [src, p] of Object.entries(e.plats[w] || {})) {
        if (p.d < WEIGHTS.riserMinDelta) continue;
        const pct = (p.d / Math.max(1, p.of)) * 100;
        if (pct < WEIGHTS.riserMinPct) continue;
        risers.push({
          name: e.name,
          artist: e.artist,
          source: src,
          board: p.board,
          from: p.rank + p.d,
          to: p.rank,
          delta: p.d,
          of: p.of,
          pct: Number(pct.toFixed(1)),
          id: p.id,
          carry: p.carry || {},
          score: Math.round(pct * WEIGHTS.perPct * 10 + (p.rank <= 10 ? WEIGHTS.top10 : 0)),
        });
      }
    }
    risers.sort((a, b) => b.score - a.score);

    /* 三）新进：这个窗里不在榜、进了前排；多榜同时新进优先 */
    const freshBy = new Map();
    for (const f of fresh[w]) {
      const k = songKey(f.name, f.artist);
      let e = freshBy.get(k);
      if (!e) { e = { ...f, hits: 0, boards: [] }; freshBy.set(k, e); }
      e.hits += 1;
      e.boards.push({ source: f.source, board: f.board, rank: f.rank, of: f.of });
      if (f.rank < e.rank) { e.rank = f.rank; e.of = f.of; e.source = f.source; e.board = f.board; e.id = f.id; }
    }
    const newSongs = [...freshBy.values()]
      .map((e) => ({ ...e, score: e.hits * 20 + Math.max(0, 60 - e.rank) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 40);

    /* 三·五）全榜变化：不分平台、不挑方向，按「变化绝对值」排前面（小时窗专用视图）。
       升 200 位和掉 200 位一样显眼，用户要看的就是谁动得最猛。 */
    const movers = [];
    for (const e of songs.values()) {
      if (!usable(e)) continue;
      for (const [src, p] of Object.entries(e.big[w] || {})) {
        const abs = Math.abs(p.d);
        if (abs < WEIGHTS.moverMinDelta) continue;
        movers.push({
          name: e.name,
          artist: e.artist,
          source: src,
          board: p.board,
          from: p.rank + p.d,
          to: p.rank,
          delta: p.d,
          abs,
          of: p.of,
          id: p.id,
          carry: p.carry || {},
        });
      }
    }
    movers.sort((a, b) => b.abs - a.abs);

    return {
      crossUp: crossUp.slice(0, 60),
      risers: risers.slice(0, 60),
      newSongs,
      movers: movers.slice(0, 60),
      counts: { crossUp: crossUp.length, risers: risers.length, newSongs: newSongs.length, movers: movers.length },
    };
  };

  /* 四）还可以听：多榜在榜 + 名次靠前 + 当天没往下掉（兜底推荐池；三个窗共用一份） */
  const steady = [];
  for (const e of songs.values()) {
    if (!usable(e)) continue;
    if (e.boards < 2 || e.best > 60) continue;
    const worst = Object.values(e.plats.day || {}).reduce((m, p) => Math.min(m, p.d), 0);
    if (worst < -5) continue;
    steady.push({
      name: e.name,
      artist: e.artist,
      source: e.bestSource || Object.keys(e.plats.day || {})[0] || 'netease',
      boards: e.boards,
      best: e.best,
      bestBoard: e.bestBoard,
      of: e.bestOf,
      id: e.bestId,
      carry: e.bestCarry || {},
      score: Math.round(Math.min(e.boards, 8) * 12 + Math.max(0, 60 - e.best)),
    });
  }
  steady.sort((a, b) => b.score - a.score);

  const w = {};
  for (const win of WINDOWS) w[win] = listsOf(win);

  const digest = {
    at: Date.now(),
    ms: Number((process.hrtime.bigint() - T0) / 1000000n),
    boards: files.length,
    tracks,
    songs: songs.size,
    windows: WINDOWS,
    platsTotal: PLAT_TOTAL,
    /* 三个窗各自的计数（面板徽标按「日」窗显示，其余给 AI/网页切换用） */
    counts: {
      h: { ...w.h.counts, steady: steady.length },
      day: { ...w.day.counts, steady: steady.length },
      week: { ...w.week.counts, steady: steady.length },
    },
    weights: WEIGHTS,
    /* 三个窗的清单。为了别让缓存文件太大，每类压到 60 条 */
    w,
    /* 兼容老读法：顶层这几个 = 「日」窗 */
    crossUp: w.day.crossUp,
    risers: w.day.risers,
    newSongs: w.day.newSongs,
    steady: steady.slice(0, 40),
  };
  return digest;
}

let memo = null;        // { digest, at }
let writing = false;

/** 读盘上那一份（没有就当场算一份并落盘）。 */
export function readDigest() {
  if (memo) return memo.digest;
  try {
    const j = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    if (j && j.at && j.w) { memo = { digest: j, at: Number(j.at) }; return j; }
  } catch { /* 还没有就算了 */ }
  return recomputeDigest();
}

/** 算一份、落盘、进内存。同步轮结束后调它。 */
export function recomputeDigest() {
  const digest = computeDigest();
  memo = { digest, at: digest.at };
  if (!writing) {
    writing = true;
    try { fs.writeFileSync(OUT_FILE, JSON.stringify(digest), 'utf8'); } catch { /* 写不进就算了，内存里还有 */ }
    writing = false;
  }
  return digest;
}

/**
 * 同步后调用：快照比 digest 新才重算，避免一小时里反复算。
 * 返回 { recomputed, at, ms }。
 */
export function refreshAfterSync({ force = false } = {}) {
  let newest = 0;
  for (const f of snapshotFiles()) {
    try {
      const p = path.join(SNAP_DIR, f.source, f.id + '.json');
      const t = fs.statSync(p).mtimeMs;
      if (t > newest) newest = t;
    } catch { /* 单榜 stat 失败无关 */ }
  }
  const cur = memo ? memo.at : 0;
  if (!force && cur && newest <= cur) return { recomputed: false, at: cur };
  const d = recomputeDigest();
  return { recomputed: true, at: d.at, ms: d.ms };
}

/**
 * 给面板/AI 用的精简视图。
 *   win = h / day / week（默认日），对应面板上「小时 / 日 / 周」三个标签
 */
export function digestView(kind = 'all', limit = 16, win = 'day') {
  const d = readDigest();
  const n = Math.max(1, Math.min(60, Number(limit) || 16));
  const W = String(win || 'day');
  const box = (d.w && d.w[W]) || (d.w && d.w.day) || { crossUp: [], risers: [], newSongs: [], counts: {} };
  const steady = d.steady || [];
  const base = { at: d.at, win: (d.w && d.w[W]) ? W : 'day' };

  if (kind === 'crossUp') return { ...base, kind, list: box.crossUp.slice(0, n) };
  if (kind === 'risers') return { ...base, kind, list: box.risers.slice(0, n) };
  if (kind === 'movers') return { ...base, kind, list: (box.movers || []).slice(0, n) };
  if (kind === 'newSongs') return { ...base, kind, list: box.newSongs.slice(0, n) };
  if (kind === 'steady') return { ...base, kind, list: steady.slice(0, n) };
  return {
    ...base,
    kind: 'all',
    counts: { ...(box.counts || {}), steady: steady.length },
    crossUp: box.crossUp.slice(0, n),
    risers: box.risers.slice(0, n),
    newSongs: box.newSongs.slice(0, n),
    /* 小时窗的主视图：全榜变化，变化最大排前面 */
    movers: (box.movers || []).slice(0, n),
    steady: steady.slice(0, n),
  };
}
