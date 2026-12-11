/**
 * 「榜上突然往上冲的那首」—— 安静推歌的新取歌口径（用户口径 2026-12-09）。
 *
 * 用户原话：「根据排行榜的变化，有一首歌的排名突然上升了非常多……从里面挑出一首，
 * 挑出一首的时候挑出一首歌，然后进行推荐，然后再根据当前的天气生成一个句子」。
 *
 * 数据来源：就是 chartsnap 落在盘上的小时快照（`data/chartsnap/<源>/<榜id>.json`），
 * 不联网、不现取 —— 排行榜页看的是这份，这里挑歌也看这份，两边口径永远一致。
 *
 * 涨幅怎么算（沿用 `chartsnap.compareSnap` 已经算好的两种差）：
 *   dayDelta  = 昨天最后一版的位次 - 现在的位次（正数 = 今天往上冲）—— 主口径
 *   delta     = 上一整点版的位次 - 现在的位次（不够一天时兜底）
 *   取两者较大值当「涨幅」；没有基线（昨天/上一版都没记录）的**不算涨幅**，绝不当成上升。
 *
 * 只在**前 100 名**里找：第 400 名升到 390 名没人在乎，念出来也不像话。
 */
import { chartIdsOf, chartSourceOf } from './chart.js';
import { compareSnap } from './chartsnap.js';

/** 默认最小涨幅（位）：升 5 位才算「突然上来了」。 */
export const DEFAULT_MIN_RISE = 5;
/** 从涨幅最大的前几首里随机挑 —— 老是同一首会像固定播报。 */
const PICK_TOP = 6;
/** 只在前 N 名里找。 */
const TOP_N = 100;

/** 快照行 → 各家的取链键（跟 chartSongsFromSnap 的映射保持一致，别各写一套）。 */
function shapeRow(source, r) {
  const x = (r && r.extra) || {};
  const out = {
    name: String(r.name || ''),
    artist: String(r.artist || ''),
    album: String(r.album || ''),
    durMs: Number(r.durMs) || 0,
    vip: Number(r.vip) || 0,
    rank: Number(r.rank) || 0,
    rankOf: Number(r.rankOf) || 0,
    rise: Number(r.rise) || 0,
    fromRank: Number(r.fromRank) || 0,
    boardId: String(r.boardId || ''),
    boardName: String(r.boardName || ''),
    at: Number(r.at) || 0,
  };
  if (source === 'kugou') {
    out.id = String(x.h || '');
    out.hash = String(x.h || '');
    out.albumId = String(x.aid || '');
    out.mixSongId = String(x.mid || '');
  } else if (source === 'qq') {
    out.id = String(x.sm || '');
    out.songmid = String(x.sm || '');
    out.mediaMid = String(x.mm || '');
    out.songid = String(x.sid || '');
  } else {
    out.id = String(r.id || x.i || '');
  }
  return out;
}

/**
 * 扫一遍全部勾选的榜，返回涨幅表。
 * 返回 { ok, source, at, songs:[…], boards: n, considered: n, error? }
 */
export function risePicks(cfg, { minRise = DEFAULT_MIN_RISE, topN = TOP_N } = {}) {
  const c = cfg || {};
  const source = chartSourceOf(c);
  const ids = chartIdsOf(c) || [];
  if (!ids.length) return { ok: false, reason: 'no-chart', source, songs: [], boards: 0, considered: 0 };
  const floor = Math.max(1, Number(minRise) || DEFAULT_MIN_RISE);
  const best = new Map();
  let at = 0;
  let boards = 0;
  let considered = 0;
  for (const bid of ids) {
    let cmp = null;
    try { cmp = compareSnap(source, bid); } catch { cmp = null; }
    if (!cmp || !cmp.ok) continue;
    boards += 1;
    at = Math.max(at, Number(cmp.at) || 0);
    for (const r of cmp.rows || []) {
      considered += 1;
      const rank = Number(r.rank) || 0;
      if (!rank || rank > topN) continue;
      const day = Number(r.dayDelta) || 0;
      const hour = Number(r.delta) || 0;
      const from = day >= hour
        ? Number(r.dayRank) || 0
        : Number(r.prevRank) || 0;
      const rise = day >= hour ? day : hour;
      if (rise < floor || !from) continue;
      const row = shapeRow(source, {
        ...r,
        rise,
        fromRank: from,
        boardId: String(bid),
        boardName: String(cmp.name || ''),
        at: Number(cmp.at) || 0,
      });
      // 同一首可能在两个榜都涨：留涨幅更大的那条，榜名合并
      const k = `${row.name.toLowerCase()}|${row.artist.toLowerCase()}`;
      const old = best.get(k);
      if (!old || row.rise > old.rise) best.set(k, row);
      else if (old) {
        const names = new Set(String(old.boardName || '').split(' / ').filter(Boolean));
        if (row.boardName) names.add(row.boardName);
        old.boardName = [...names].join(' / ');
      }
    }
  }
  const songs = [...best.values()]
    .sort((a, b) => (b.rise - a.rise) || (a.rank - b.rank))
    .slice(0, 12);
  if (!songs.length) {
    return { ok: false, reason: 'no-rise', source, at, songs: [], boards, considered };
  }
  return { ok: true, source, at, songs, boards, considered };
}

/** 从涨幅榜里随机挑一首（前 PICK_TOP 首里挑，避免老是同首）。 */
export function pickRiseSong(cfg, opts = {}) {
  const r = risePicks(cfg, opts);
  if (!r.ok) return { ...r, pick: null };
  const sub = r.songs.slice(0, Math.min(PICK_TOP, r.songs.length));
  const pick = sub[Math.floor(Math.random() * sub.length)] || null;
  return { ...r, pick };
}
