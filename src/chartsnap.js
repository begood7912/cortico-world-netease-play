/**
 * 4.0.23（用户口径 2026-12-09）：榜单快照。
 *
 * 三家（网易云 / 酷狗 / QQ）全部榜，每榜每小时取一次，盘上留三代：
 *   items（现在取的） / prevItems（上次） / prev2Items（上上次）
 * 这样后面算「涨跌 / 新进 / 掉榜」不用再回头抓历史。
 *
 * 体积：单首约 140–310 B，全部榜三代加起来大概 20 MB 上下（用户已确认可接受）。
 * 目录来自 chartcat.js（同一套实时目录，不额外请求）。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './store.js';
import { chartCatalogLive } from './chartcat.js';

const DIR = join(DATA_DIR, 'chartsnap');
const TTL_MS = 60 * 60 * 1000;          // 一小时一轮
const CONCURRENCY = 4;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

let timer = null;
let running = null;
let lastRun = null;

const srcDir = (source) => {
  const d = join(DIR, source);
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
  return d;
};
const fileOf = (source, id) => join(srcDir(source), `${String(id).replace(/[^\w-]/g, '_')}.json`);

const readJson = (f) => {
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
};

/** 一首歌压成一行，字段短一点，三代存下来也小；封面只存 CDN 直链（浏览器自己去取） */
const row = (it, rank) => ({
  r: rank,
  i: String(it.id || ''),
  n: String(it.name || ''),
  a: String(it.artist || ''),
  d: Number(it.durMs) || 0,
  c: String(it.cover || '').replace(/^http:\/\//, 'https://'),
});

/* ---------------- 三家取单个榜 ---------------- */
async function fetchNetease(id, take = 500) {
  const url = `https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=${take}`;
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Accept: 'application/json,text/plain,*/*' },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  const tracks = (j && ((j.playlist && j.playlist.tracks) || j.tracks)) || [];
  if (!Array.isArray(tracks) || !tracks.length) throw new Error('没歌');
  return tracks.slice(0, take).map((t, idx) => row({
    id: t.id,
    name: t.name,
    artist: ((t.ar || t.artists || []).map((x) => x.name).filter(Boolean).join(' / ')),
    durMs: t.dt || t.duration,
    cover: (t.al && t.al.picUrl) || (t.album && t.album.picUrl) || '',
  }, idx + 1));
}

async function fetchKugou(id, take = 500) {
  const out = [];
  const pageSize = 100;
  const pages = Math.max(1, Math.ceil(take / pageSize));
  for (let page = 1; page <= pages; page += 1) {
    const q = `rankid=${encodeURIComponent(id)}&page=${page}&pagesize=${pageSize}&apiver=2&plat=2&version=20000`;
    const r = await fetch(`http://mobilecdnbj.kugou.com/api/v3/rank/song?${q}`, {
      headers: { 'User-Agent': MOBILE_UA, Referer: 'https://www.kugou.com/' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const info = (j && j.data && Array.isArray(j.data.info)) ? j.data.info : [];
    if (!info.length) break;
    for (const x of info) {
      const name = String(x.songname || x.filename || '').replace(/<[^>]+>/g, '').trim();
      if (!name) continue;
      out.push(row({
        id: String(x.album_audio_id || x.hash || ''),
        name,
        artist: (x.authors || []).map((a) => String(a.author_name || '').trim()).filter(Boolean).join(' / '),
        durMs: Number(x.duration) ? Number(x.duration) * 1000 : 0,
        cover: String(x.album_sizable_cover || x.album_cover || '').replace('{size}', '240'),
      }, out.length + 1));
      if (out.length >= take) break;
    }
    if (out.length >= take) break;
  }
  if (!out.length) throw new Error('没歌');
  return out;
}

async function fetchQQ(id, take = 300) {
  const out = [];
  const pageSize = 50;
  const pages = Math.max(1, Math.ceil(take / pageSize));
  for (let page = 0; page < pages; page += 1) {
    const q = `topid=${encodeURIComponent(id)}&format=json&page=detail&type=top&song_begin=${page * pageSize}&song_num=${pageSize}&tpl=3`;
    const r = await fetch(`https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?${q}`, {
      headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const list = (j && Array.isArray(j.songlist)) ? j.songlist : [];
    if (!list.length) break;
    for (const x of list) {
      const d = (x && x.data) || {};
      const name = String(d.songname || '').trim();
      if (!name) continue;
      out.push(row({
        id: String(d.songmid || ''),
        name,
        artist: Array.isArray(d.singer) ? d.singer.map((s) => String(s.name || '')).filter(Boolean).join(' / ') : '',
        durMs: Number(d.interval) ? Number(d.interval) * 1000 : 0,
        /* QQ 封面照 gmdl 的拼法：专辑 mid → T002R300x300M000<mid>.jpg，浏览器直连 y.gtimg.cn */
        cover: d.albummid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${d.albummid}.jpg` : '',
      }, out.length + 1));
      if (out.length >= take) break;
    }
    if (out.length >= take) break;
  }
  if (!out.length) throw new Error('没歌');
  return out;
}

const FETCH = { netease: fetchNetease, kugou: fetchKugou, qq: fetchQQ };

/** 给自测用：取单个榜的曲目 */
export async function fetchBoard(source, id) {
  const fn = FETCH[source];
  if (!fn) throw new Error(`不认识的音源 ${source}`);
  return fn(String(id));
}

/* ---------------- 存一代（滚动 prev / prev2） ---------------- */
function saveSnap(source, board, items) {
  const file = fileOf(source, board.id);
  const old = readJson(file);
  const rec = {
    source,
    id: String(board.id),
    name: String(board.name || ''),
    cover: String(board.cover || ''),
    freq: String(board.freq || ''),
    at: Date.now(),
    items,
    // 上次 / 上上次原样搬过来（不重排、不改字段）
    prevAt: old && old.at ? old.at : 0,
    prevItems: (old && Array.isArray(old.items)) ? old.items : [],
    prev2At: old && old.prevAt ? old.prevAt : 0,
    prev2Items: (old && Array.isArray(old.prevItems)) ? old.prevItems : [],
  };
  writeFileSync(file, JSON.stringify(rec), 'utf8');
  return rec;
}

const pool = async (tasks, limit) => {
  const queue = tasks.slice();
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const fn = queue.shift();
      try { await fn(); } catch { /* 单榜失败不影响别的 */ }
    }
  });
  await Promise.all(workers);
};

/**
 * 把所有榜取一遍。force=true 时不管缓存时间都取（每小时定时就是 force）。
 * 返回 { at, ok, fail, boards }。
 */
export async function snapshotAllCharts({ force = false } = {}) {
  if (running && !force) return running;
  running = (async () => {
    const startedAt = Date.now();
    const cat = await chartCatalogLive({ force: false });
    const tasks = [];
    const stat = { ok: 0, fail: 0, boards: 0, errors: [] };
    for (const s of cat.sources) {
      for (const g of s.groups) {
        for (const b of g.items) {
          stat.boards += 1;
          tasks.push(async () => {
            const file = fileOf(s.key, b.id);
            const old = readJson(file);
            const fresh = Boolean(old && old.items && old.items[0] && 'c' in old.items[0])
              && Date.now() - Number(old.at || 0) < TTL_MS;
            if (!force && fresh) return;   // 一小时内不重复取
            const items = await FETCH[s.key](b.id);
            saveSnap(s.key, b, items);
            stat.ok += 1;
          });
        }
      }
    }
    await pool(tasks, CONCURRENCY);
    stat.fail = stat.boards - stat.ok;
    lastRun = { at: Date.now(), ms: Date.now() - startedAt, ...stat };
    return lastRun;
  })().finally(() => { running = null; });
  return running;
}

/** 取一个榜的快照（含三代），给面板算涨跌用 */
export function readSnap(source, id) {
  return readJson(fileOf(source, id));
}

/**
 * 面板点开一个榜时用：盘上有新鲜的快照（1 小时内）就直接给，
 * 没有再当场取一次并落盘（force=true 就是点「刷新」）。
 */
export async function ensureSnap(source, board, { force = false } = {}) {
  const id = String(board && board.id || '');
  if (!id) throw new Error('没给榜 id');
  const old = readJson(fileOf(source, id));
  /* v1（4.0.23 早一版）没存封面 c，当过期处理，重取一次 */
  const hasCoverField = Boolean(old && Array.isArray(old.items) && old.items[0] && 'c' in old.items[0]);
  if (!force && old && Array.isArray(old.items) && old.items.length && hasCoverField
      && Date.now() - Number(old.at || 0) < TTL_MS) return old;
  const items = await FETCH[source](id);
  return saveSnap(source, { id, name: (board && board.name) || '', cover: (board && board.cover) || '', freq: (board && board.freq) || '' }, items);
}

/** 现在这份 vs 上次 / 上上次：涨跌、新进、掉榜 */
export function compareSnap(source, id) {
  const s = readSnap(source, id);
  if (!s || !Array.isArray(s.items) || !s.items.length) return { ok: false, error: '这个榜还没快照' };
  const prev = Array.isArray(s.prevItems) ? s.prevItems : [];
  const prev2 = Array.isArray(s.prev2Items) ? s.prev2Items : [];
  const keyOf = (x) => `${x.n}|${x.a}`;
  const prevRank = new Map(prev.map((x) => [keyOf(x), x.r]));
  const prev2Rank = new Map(prev2.map((x) => [keyOf(x), x.r]));
  const rows = s.items.map((x) => {
    const p = prevRank.get(keyOf(x));
    const p2 = prev2Rank.get(keyOf(x));
    return {
      rank: x.r,
      id: x.i,
      name: x.n,
      artist: x.a,
      durMs: x.d,
      prevRank: p || 0,
      prev2Rank: p2 || 0,
      delta: p ? p - x.r : 0,          // 正数 = 名次上升
      state: p ? (p === x.r ? 'same' : (p > x.r ? 'up' : 'down')) : 'new',
    };
  });
  const nowKeys = new Set(rows.map((r) => `${r.name}|${r.artist}`));
  const dropped = prev.filter((x) => !nowKeys.has(keyOf(x))).map((x) => ({
    name: x.n, artist: x.a, prevRank: x.r, prev2Rank: prev2Rank.get(keyOf(x)) || 0,
  }));
  const counts = {
    total: rows.length,
    up: rows.filter((r) => r.state === 'up').length,
    down: rows.filter((r) => r.state === 'down').length,
    same: rows.filter((r) => r.state === 'same').length,
    fresh: rows.filter((r) => r.state === 'new').length,
    dropped: dropped.length,
  };
  return {
    ok: true,
    source: s.source,
    id: s.id,
    name: s.name,
    cover: s.cover,
    freq: s.freq,
    at: s.at,
    prevAt: s.prevAt,
    prev2At: s.prev2At,
    counts,
    rows,
    dropped,
  };
}

export function snapStatus() {
  return lastRun || { at: 0, ok: 0, fail: 0 };
}

/** 起每小时一轮（宿主启动时调一次；已经有定时就不重复起） */
export function startChartSnap() {
  if (timer) return timer;
  const tick = () => { void snapshotAllCharts({ force: true }).catch(() => {}); };
  setTimeout(tick, 30 * 1000);                 // 启动 30 秒后先跑一轮，别跟启动抢
  timer = setInterval(tick, TTL_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}
