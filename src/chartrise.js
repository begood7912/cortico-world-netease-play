/**
 * 2026-12-09（用户口径）：每小时榜单变动 → 挑「这一小时里往上冲得最凶的那首」。
 *
 * 只读盘上的小时快照（data/chartsnap/<源>/<榜>.json 的 hours 段），不联网：
 *   hours[0] = 最新整点，hours[1] = 上一个整点；
 *   比的是「上一整点的名次 - 现在的名次」，只看前 TOP_N 名里原本就在榜上的歌
 *   （新进榜没有基线，不算涨幅）。
 *
 * 口径：同一首歌跨多榜都有涨幅，取涨幅大的那榜，榜名合并；结果按涨幅倒序。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './store.js';
import { chartIdsOf } from './chart.js';

const SNAP_DIR = join(DATA_DIR, 'chartsnap');
const TOP_N = 100;
const PICK_TOP = 6;

function loadSnap(source, id) {
  const f = join(SNAP_DIR, source, `${id}.json`);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/** 同一条小时段（按整点小时去重，避免同一小时写了两份误当两段） */
function hourKey(at) {
  return Math.floor(Number(at) / (60 * 60 * 1000));
}

/**
 * @returns {{ok:boolean, reason?:string, at?:number, risers?:Array, boards?:number, min?:number}}
 */
export function hourRisers(cfg, { min = 10, topN = TOP_N, source = '', boards: boardList = null, enterTop = 0 } = {}) {
  let plan = [];
  if (Array.isArray(boardList) && boardList.length) {
    plan = boardList.map((b) => ({ source: String(b.source || 'netease'), id: String(b.id || '') })).filter((b) => b.id);
  } else {
    const ids = chartIdsOf(cfg || {}).map(String).filter(Boolean);
    const sources = source ? [source] : ['netease', 'kugou', 'qq'];
    for (const s of sources) for (const id of ids) plan.push({ source: s, id });
  }
  if (!plan.length) return { ok: false, reason: 'no-boards' };
  const rows = [];
  let best = 0;
  let boards = 0;

  for (const { source: s, id } of plan) {
    {
      const snap = loadSnap(s, id);
      if (!snap) continue;
      const hours = Array.isArray(snap.hours) ? snap.hours : [];
      if (hours.length < 2) continue;
      const now = hours[0] || null;
      /* 找上一段：必须是不同的小时桶，同一小时写了两份的不算 */
      const prev = hours.find((h) => h && now && hourKey(h.at) !== hourKey(now.at)) || null;
      if (!now || !prev) continue;
      boards += 1;
      if (Number(now.at) > best) best = Number(now.at);
      const rNow = now.r || {};
      const rPrev = prev.r || {};
      for (const key in rNow) {
        const to = Number(rNow[key]);
        if (!Number.isFinite(to) || to <= 0 || to > topN) continue;
        const from = Number(rPrev[key]);
        const enter = !Number.isFinite(from);
        /* 上一段没有这首歌：只有「新进前 N」才算变动，榜尾新进的不值一提 */
        if (enter && !(enterTop > 0 && to <= enterTop)) continue;
        const up = enter ? 0 : from - to;
        if (!enter && up <= 0) continue;
        const items = Array.isArray(snap.items) ? snap.items : (Array.isArray(snap.prevItems) ? snap.prevItems : []);
        const it = items.find((x) => String(x.i || x.id || '') === String(key).replace(/^#/, ''));
        if (!it || !it.n) continue;
        rows.push({
          source: s,
          boardId: id,
          boardName: String(snap.name || id),
          key,
          name: String(it.n),
          artist: String(it.a || ''),
          from: enter ? 0 : from,
          to,
          up,
          enter,
          at: Number(now.at) || 0,
        });
      }
    }
  }

  if (!rows.length) return { ok: true, at: best, risers: [], boards, min };
  /* 跨榜同名取涨幅大的那首，其余榜名并入 */
  const byName = new Map();
  for (const r of rows) {
    const k = `${r.name}|${r.artist}`.toLowerCase();
    const old = byName.get(k);
    if (!old) { byName.set(k, { ...r, boards: [r.boardName] }); continue; }
    if (r.up > old.up) {
      const merged = [...new Set([...(old.boards || []), r.boardName])];
      byName.set(k, { ...r, boards: merged });
    } else if (r.up === old.up) {
      old.boards = [...new Set([...(old.boards || []), r.boardName])];
    }
  }
  const list = [...byName.values()]
    .filter((x) => x.enter || x.up >= Math.max(1, Number(min) || 10))
    /* 先按升幅排；新进（up=0）按进榜位置排，前十的排前面 */
    .sort((a, b) => b.up - a.up || a.to - b.to);

  return { ok: true, at: best, risers: list, boards, min: Number(min) || 10 };
}

/** 从这里随机挑一首（前 PICK_TOP 里挑，避免永远同一个冠军） */
export function pickHourRiser(cfg, opts = {}) {
  const r = hourRisers(cfg, opts);
  if (!r.ok || !r.risers.length) return { ...r, pick: null };
  const sub = r.risers.slice(0, Math.min(PICK_TOP, r.risers.length));
  const pick = sub[Math.floor(Math.random() * sub.length)];
  return { ...r, pick };
}
