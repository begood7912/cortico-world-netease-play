/**
 * 4.0.23（用户口径 2026-12-09）：榜单快照。
 *
 * 三家（网易云 / 酷狗 / QQ）全部榜，每榜每小时取一次，盘上按「自然日基线」分四段：
 *   items  ：最新一版（完整行，带封面）
 *   hours  ：今日 24 个整点版（滚动，同一小时只留一份）
 *   days   ：近 7 个自然日，每天留当天最后一版
 *   week   ：上一周 7 个自然日，各留当天最后一版
 *   weeks  ：每个自然周留一版（该周第一份），留 4 周
 *
 * 老段只存「id → 名次」的对照表（不存封面 / 歌名），所以体积小：
 * 单榜约 200 KB，149 榜约 30 MB。
 * 某天没开机就不写这一版；取用时按日期找，缺就标缺，不补、不匀。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { uptime } from 'node:os';

import { DATA_DIR } from './store.js';
import { chartCatalogLive } from './chartcat.js';

const DIR = join(DATA_DIR, 'chartsnap');
const TTL_MS = 60 * 60 * 1000;          // 一小时一轮
const CONCURRENCY = 4;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

const HOURS_KEEP = 24;
/* 日粒度留 10 天：周对比要取「7 天前」，多留 3 天冗余——中途 1~2 天没开电脑也能退一格取到基线 */
const DAYS_KEEP = 10;
const WEEK_KEEP = 7;
const WEEKS_KEEP = 4;

let timer = null;
let running = null;
/** 4.0.27：整轮同步完之后要知道「要不要顺带补全部向量」，配置由宿主启动时塞进来。 */
let cfgGetter = null;
export function setSnapCfg(fn) { if (typeof fn === 'function') cfgGetter = fn; }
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

/** 一首歌压成一行，字段短一点；封面只存 CDN 直链（浏览器自己去取）
 *  v = 要不要会员/付费才能听：0 免费 / 1 会员（VIP）可听 / 2 数字专辑另购
 *  al = 专辑名；x = 各家原始取链/付费字段（照 2026-12-08「榜单字段补齐」的口径存全，不留白） */
const row = (it, rank) => {
  const r = {
    r: rank,
    i: String(it.id || ''),
    n: String(it.name || ''),
    a: String(it.artist || ''),
    al: String(it.album || ''),
    d: Number(it.durMs) || 0,
    c: String(it.cover || '').replace(/^http:\/\//, 'https://'),
    v: Number(it.vip) || 0,
    x: (it.x && typeof it.x === 'object') ? it.x : {},
  };
  /* 语种（2026-12-11 用户口径）：只有酷狗给得出来（`trans_param.language`，已是
     「国语/粤语/英语/日语/韩语/泰语…」这种中文标签）；网易云、QQ 的单曲里没有语种，
     留空由调用方按「出自哪个榜」去推。空着就不写键，省几千条的空字符串。 */
  if (it.lang) r.l = String(it.lang);
  return r;
};

/* ---------------- 日期与名次表 ---------------- */
const pad2 = (n) => String(n).padStart(2, '0');
const dateKey = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const addDays = (d, n) => { const c = new Date(d.getTime()); c.setDate(c.getDate() + n); return c; };
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** 周一作为一周的键（本地时区） */
const weekKeyOf = (d = new Date()) => {
  const c = dayStart(d);
  const w = (c.getDay() + 6) % 7;          // 0 = 周一
  return dateKey(addDays(c, -w));
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 对照表键：优先用各源稳定 id，没有 id 才退回 歌名|歌手 */
const rowKey = (x) => (x && String(x.i || '') ? `#${x.i}` : `~${(x && x.n) || ''}|${(x && x.a) || ''}`);
const rankMapOf = (items) => {
  const o = {};
  for (const x of items || []) {
    if (!x) continue;
    const r = Number(x.r) || 0;
    if (r) o[rowKey(x)] = r;
  }
  return o;
};
/** 一段历史 → 名次表；缺这段返回 null（调用方据此标「缺 xx-xx」） */
const mapOfSeg = (seg) => {
  if (!seg) return null;
  if (seg.r && typeof seg.r === 'object') return seg.r;
  if (Array.isArray(seg.items)) return rankMapOf(seg.items);   // 兼容老格式
  return null;
};

function pruneSegments(rec, now = new Date()) {
  const hours = Array.isArray(rec.hours) ? rec.hours : [];
  rec.hours = hours
    .filter((h) => h && mapOfSeg(h))
    .sort((a, b) => Number(b.at) - Number(a.at))
    .slice(0, HOURS_KEEP);

  /* 近 10 天（DAYS_KEEP）：今天往前连算 10 个自然日，周对比的 7 天前那天必须留在里面 */
  const days = (rec.days && typeof rec.days === 'object') ? rec.days : {};
  const today = dateKey(now);
  const from = dateKey(addDays(dayStart(now), -(DAYS_KEEP - 1)));
  const keepDays = {};
  for (const k of Object.keys(days).sort()) {
    if (!DATE_RE.test(k)) continue;
    if (k >= from && k <= today && mapOfSeg(days[k])) keepDays[k] = days[k];
  }
  const extra = Object.keys(keepDays).sort().slice(0, Math.max(0, Object.keys(keepDays).length - DAYS_KEEP));
  for (const k of extra) delete keepDays[k];
  rec.days = keepDays;

  /* 上周：以「本周一」为界，只留上一周 7 天；更早的交给 weeks */
  const wk = weekKeyOf(now);
  const lo = dateKey(addDays(new Date(wk), -7));
  const hi = dateKey(addDays(new Date(wk), -1));
  const days2 = (rec.week && typeof rec.week === 'object') ? rec.week : {};
  const keepWeek = {};
  for (const k of Object.keys(days2).sort()) {
    if (!DATE_RE.test(k)) continue;
    if (k >= lo && k <= hi && mapOfSeg(days2[k])) keepWeek[k] = days2[k];
  }
  if (Object.keys(keepWeek).length > WEEK_KEEP) {
    const extra2 = Object.keys(keepWeek).sort().slice(0, Object.keys(keepWeek).length - WEEK_KEEP);
    for (const k of extra2) delete keepWeek[k];
  }
  rec.week = keepWeek;

  /* 更早：每个自然周留一版，只留 4 周 */
  const wks = (rec.weeks && typeof rec.weeks === 'object') ? rec.weeks : {};
  const keepWks = {};
  for (const k of Object.keys(wks).filter((x) => DATE_RE.test(x) && mapOfSeg(wks[x])).sort().slice(-WEEKS_KEEP)) {
    keepWks[k] = wks[k];
  }
  rec.weeks = keepWks;
}

/**
 * 按 song id 批量取完整歌曲对象（POST /api/v3/song/detail，一次最多 100 个）。
 *
 * 为什么要这一步：2026-12-11 实测 `playlist/detail` 对多数榜（车友榜、合伙人榜、
 * 欧美 R&B、黑胶限免等 43 个）只回前 **10 首**，而 `playlist.trackIds` 是完整的
 * （标称 100 就给 100 个 id）。以前直接拿 tracks 落快照，这些榜等于只存了 10 首，
 * 40 多个榜的曲库被砍掉九成 —— 这是真丢数据，不是接口没歌。
 */
async function neteaseSongsByIds(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const body = new URLSearchParams({ c: JSON.stringify(chunk.map((x) => ({ id: x }))) });
    const r = await fetch('https://music.163.com/api/v3/song/detail', {
      method: 'POST',
      headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) continue;
    const j = await r.json().catch(() => null);
    for (const s of ((j && j.songs) || [])) if (s && s.id) out.push(s);
  }
  return out;
}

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
  /* tracks 被截到 10 首时（见上面注释），用完整 trackIds 按序补齐；补不到就退回原 tracks */
  const ids = ((j && j.playlist && Array.isArray(j.playlist.trackIds)) ? j.playlist.trackIds : [])
    .map((x) => (x && x.id) || x).filter(Boolean).slice(0, take);
  let list = tracks.slice(0, take);
  if (ids.length > tracks.length) {
    const full = await neteaseSongsByIds(ids);
    if (full.length > tracks.length) {
      const byId = new Map(full.map((s) => [String(s.id), s]));
      const ordered = ids.map((i) => byId.get(String(i))).filter(Boolean);
      if (ordered.length > tracks.length) list = ordered.slice(0, take);
    }
  }
  return list.map((t, idx) => row({
    id: t.id,
    name: t.name,
    artist: ((t.ar || t.artists || []).map((x) => x.name).filter(Boolean).join(' / ')),
    album: (t.al && t.al.name) || (t.album && t.album.name) || '',
    durMs: t.dt || t.duration,
    cover: (t.al && t.al.picUrl) || (t.album && t.album.picUrl) || '',
    /* 网易云 fee：0 免费 / 1 会员 / 4 数字专辑 / 8 低音质免费、高音质会员 */
    vip: Number(t.fee) === 1 ? 1 : (Number(t.fee) === 4 ? 2 : 0),
    x: { f: Number(t.fee) || 0 },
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
        album: String(x.album_name || ''),
        durMs: Number(x.duration) ? Number(x.duration) * 1000 : 0,
        cover: String(x.album_sizable_cover || x.album_cover || '').replace('{size}', '240'),
        /* 酷狗：实测（2026-12-09，无登录取链）privilege 8 = 免费能听整首，
           privilege ≥ 10 = 取链回「需要付费」，才标会员；pay_type 3 在榜里是常数，不能当依据。 */
        vip: Number(x.privilege) >= 10 ? 1 : 0,
        /* 语种（2026-12-11）：酷狗 rank/song 每首都带 trans_param.language，
           取值就是中文标签（国语 / 粤语 / 英语 / 日语 / 韩语 / 泰语 / 纯音乐…） */
        lang: String((x.trans_param && x.trans_param.language) || ''),
        /* 照 2026-12-08 那张表的字段存全：hash / albumId / mixSongId / 各音质付费位 / 价格 */
        x: {
          h: String(x.hash || ''),
          aid: String(x.album_id || ''),
          mid: String(x.album_audio_id || ''),
          pay: Number(x.pay_type) || 0,
          p320: Number(x.pay_type_320) || 0,
          psq: Number(x.pay_type_sq) || 0,
          pv: Number(x.privilege) || 0,
          pv320: Number(x['320privilege']) || 0,
          pvsq: Number(x.sqprivilege) || 0,
          pr: Number(x.price) || 0,
          prsq: Number(x.price_sq) || 0,
        },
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
        album: String(d.albumname || ''),
        durMs: Number(d.interval) ? Number(d.interval) * 1000 : 0,
        /* QQ 封面照 gmdl 的拼法：专辑 mid → T002R300x300M000<mid>.jpg，浏览器直连 y.gtimg.cn */
        cover: d.albummid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${d.albummid}.jpg` : '',
        /* QQ pay：payalbum=1 数字专辑另买；payplay=1 会员可播 */
        vip: Number((d.pay || {}).payalbum) === 1 ? 2 : (Number((d.pay || {}).payplay) === 1 ? 1 : 0),
        /* 照 QQ 那张表的字段存全：songid / songmid / mediaMid / 三档体积 / 付费位 */
        x: {
          sid: String(d.songid || ''),
          sm: String(d.songmid || ''),
          mm: String(d.strMediaMid || '').trim() || String(d.songmid || ''),
          s128: Number(d.size128) || 0,
          s320: Number(d.size320) || 0,
          sfl: Number(d.sizeflac) || 0,
          pp: Number((d.pay || {}).payplay) || 0,
          pa: Number((d.pay || {}).payalbum) || 0,
        },
      }, out.length + 1));
      if (out.length >= take) break;
    }
    if (out.length >= take) break;
  }
  if (!out.length) throw new Error('没歌');
  return out;
}

/** 4.0.30 汽水：4 个官方榜，走客户端签名接口，最多 50 首/榜。 */
async function fetchQishui(id, take = 50) {
  const { qishuiChartTracks } = await import('./qishui.js');
  const r = await qishuiChartTracks(id, { limit: Math.min(50, take) });
  const out = [];
  for (const x of (r.list || [])) {
    out.push(row({
      id: String(x.id || ''),
      name: x.name,
      artist: x.artist,
      album: x.album,
      durMs: (Number(x.duration) || 0) * 1000,
      cover: x.cover,
      vip: x.vip ? 1 : 0,
      x: { c: String(x.cover || '') },
    }, out.length + 1));
    if (out.length >= take) break;
  }
  if (!out.length) throw new Error('没歌');
  return out;
}

const FETCH = { netease: fetchNetease, kugou: fetchKugou, qq: fetchQQ, qishui: fetchQishui };

/** 给自测用：取单个榜的曲目 */
export async function fetchBoard(source, id) {
  const fn = FETCH[source];
  if (!fn) throw new Error(`不认识的音源 ${source}`);
  return fn(String(id));
}

/* ---------------- 落一版（四段一起滚） ---------------- */
function saveSnap(source, board, items) {
  const file = fileOf(source, board.id);
  const old = readJson(file) || {};
  const now = Date.now();
  const d = new Date(now);
  const rec = {
    source,
    id: String(board.id),
    name: String(board.name || ''),
    cover: String(board.cover || ''),
    freq: String(board.freq || ''),
    /* 这个榜的总曲目数（老表里的 rankOf），跨榜比百分位用 */
    of: Number(board.count) || (Number((readJson(file) || {}).of) || 0),
    at: now,
    items,
    /* 上一版整份留着（只留一代）：掉榜的歌还得知道歌名/歌手，光有名次表说不出是谁 */
    prevAt: Number(old.at) || 0,
    prevItems: Array.isArray(old.items) ? old.items : [],
    hours: Array.isArray(old.hours) ? old.hours.slice() : [],
    days: (old.days && typeof old.days === 'object') ? { ...old.days } : {},
    week: (old.week && typeof old.week === 'object') ? { ...old.week } : {},
    weeks: (old.weeks && typeof old.weeks === 'object') ? { ...old.weeks } : {},
  };
  const seg = { at: now, r: rankMapOf(items) };

  /* 今日段：同一小时只留一份（一小时内点多次刷新不会把 24 格挤满） */
  const hourKey = Math.floor(now / (60 * 60 * 1000));
  const sameHour = rec.hours.findIndex((h) => Math.floor(Number(h && h.at) / (60 * 60 * 1000)) === hourKey);
  if (sameHour >= 0) rec.hours[sameHour] = seg;
  else rec.hours.push(seg);

  /* 近 7 天：同一天覆盖成「当天最后一版」 */
  rec.days[dateKey(d)] = seg;

  /* 上周：落在上一周范围里就记（等价于上周每天最后一版） */
  const wk = weekKeyOf(d);
  const lo = dateKey(addDays(new Date(wk), -7));
  const hi = dateKey(addDays(new Date(wk), -1));
  const dk = dateKey(d);
  if (dk >= lo && dk <= hi) rec.week[dk] = seg;

  /* 更早：这一周第一份就记成周版（该周第一个可用自然日） */
  if (!rec.weeks[wk]) rec.weeks[wk] = seg;

  pruneSegments(rec, d);
  writeFileSync(file, JSON.stringify(rec), 'utf8');
  return rec;
}

/** 落一版快照（四段一起滚）。给定时任务和自测用。 */
export function saveSnapshot(source, board, items) {
  return saveSnap(source, board, items);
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
    const stat = { ok: 0, fail: 0, skip: 0, boards: 0, errors: [] };
    for (const s of cat.sources) {
      for (const g of s.groups) {
        for (const b of g.items) {
          stat.boards += 1;
          tasks.push(async () => {
            const file = fileOf(s.key, b.id);
            const old = readJson(file);
            const fresh = Boolean(old && old.items && old.items[0] && 'c' in old.items[0] && 'v' in old.items[0] && 'x' in old.items[0])
              && Date.now() - Number(old.at || 0) < TTL_MS;
            if (!force && fresh) { stat.skip += 1; return; }   // 一小时内不重复取
            const items = await FETCH[s.key](b.id);
            saveSnap(s.key, b, items);
            stat.ok += 1;
          });
        }
      }
    }
    await pool(tasks, CONCURRENCY);
    stat.fail = stat.boards - stat.ok - stat.skip;
    /* 4.0.24（用户口径 2026-12-10）：整轮同步完就把「跨平台变化」重算一遍。
       算一次约 0.2 秒（149 榜 / 约 1 万条），网页标签与 AI 问话直接读这份结果，
       不再等用的时候现算。动态导入，避免 chartsnap ↔ crossup 的循环依赖。 */
    try {
      const crossup = await import('./crossup.js');
      stat.digest = crossup.refreshAfterSync();
    } catch { /* 算不出来不影响取榜本身 */ }
    /* 4.0.27（用户口径 2026-12-12）：播放器卡点了「全部向量化」之后，每轮同步完
       就按全部快照补一次差分向量（后台跑，不挡这里）。没点就什么都不做。 */
    try {
      if (cfgGetter) {
        const vecwarm = await import('./vecwarm.js');
        vecwarm.autoWarmAfterSync(cfgGetter());
      }
    } catch { /* 补向量失败不影响取榜 */ }
    lastRun = { at: Date.now(), ms: Date.now() - startedAt, ...stat };
    return lastRun;
  })().finally(() => { running = null; });
  return running;
}

/** 取一个榜的快照（含四段历史） */
export function readSnap(source, id) {
  return readJson(fileOf(source, id));
}

/**
 * 面板点开一个榜时用：盘上有快照就直接给，**读的时候不再查时间** ——
 * 新鲜度只交给每小时的整轮同步；只有盘上没有这份快照（或 force=true 手动刷新）
 * 才当场取一次并落盘。以前这里按 1 小时 TTL 再判一次，宿主重启把定时器相位
 * 打乱后会留出一个空档：榜还在盘上、但刚过 1 小时，读一次就要现场拉整榜。
 */
export async function ensureSnap(source, board, { force = false } = {}) {
  const id = String(board && board.id || '');
  if (!id) throw new Error('没给榜 id');
  const old = readJson(fileOf(source, id));
  /* v1（4.0.23 早一版）没存封面 c / 付费标记 v / 各家原始字段 x，当过期处理，重取一次 */
  const hasCoverField = Boolean(old && Array.isArray(old.items) && old.items[0] && 'c' in old.items[0] && 'v' in old.items[0] && 'x' in old.items[0]);
  if (!force && old && Array.isArray(old.items) && old.items.length && hasCoverField) return old;
  const items = await FETCH[source](id);
  return saveSnap(source, { id, name: (board && board.name) || '', cover: (board && board.cover) || '', freq: (board && board.freq) || '' }, items);
}

/**
 * 现在这份 vs 基线：涨跌、新进、掉榜。
 *   prev  = 上一小时（hours[1]）
 *   prev2 = 上上一小时（hours[2]）
 *   day   = 昨自然日最后一版（days[昨天]）；缺就 day='' 
 *   week  = 上周同一天（days / week 段里 7 天前那版）；缺就 week=''
 * 基线缺失时 state=unknown，绝不把「没上一版」当成「新进」。
 */
export function compareSnap(source, id) {
  const s = readSnap(source, id);
  if (!s || !Array.isArray(s.items) || !s.items.length) return { ok: false, error: '这个榜还没快照' };

  const at = Number(s.at) || Date.now();
  const base = dayStart(new Date(at));
  const dayKey = dateKey(addDays(base, -1));
  const weekKey = dateKey(addDays(base, -7));

  const hours = Array.isArray(s.hours) ? s.hours : [];
  const prevSeg = hours[1] || null;
  const prev2Seg = hours[2] || null;
  const days = (s.days && typeof s.days === 'object') ? s.days : {};
  const week = (s.week && typeof s.week === 'object') ? s.week : {};

  const prevFull = Array.isArray(s.prevItems) ? s.prevItems : [];
  /* 上一版基线：整点版优先，没有整点版就退回「上一次取的那份」（一小时内点刷新也能算涨跌） */
  const prevMap = mapOfSeg(prevSeg) || rankMapOf(prevFull);
  const prev2Map = mapOfSeg(prev2Seg);
  const dayMap = mapOfSeg(days[dayKey]);
  /* 上周（用户口径）：一周前最后一次记录 —— days / week 里日期 ≤ 7 天前的那批，取最新一版 */
  const weekCands = [...Object.keys(days), ...Object.keys(week)]
    .filter((k) => DATE_RE.test(k) && k <= weekKey && mapOfSeg(days[k] || week[k]))
    .sort((a, b) => (a < b ? 1 : -1));
  const weekLastKey = weekCands[0] || '';
  const weekMap = weekLastKey ? mapOfSeg(days[weekLastKey] || week[weekLastKey]) : null;
  /* 今天第一张表（今天最早的整点版），用于「今天对比今天开局」 */
  const todayKey = dateKey(new Date(at));
  let firstSeg = null;
  for (const h of hours) {
    if (!h || !mapOfSeg(h)) continue;
    if (dateKey(new Date(Number(h.at) || 0)) === todayKey) firstSeg = h;
  }
  const firstMap = mapOfSeg(firstSeg);
  /* 6H（用户口径 2026-12-09）：今天 6 小时前那张表；没有就用今天第一张表；
     再没有就用昨天最后一张表 */
  const sixCut = at - 6 * 3600 * 1000;
  let sixSeg = null;
  for (const h of hours) {
    const t = Number(h && h.at) || 0;
    if (!h || !mapOfSeg(h)) continue;
    if (dateKey(new Date(t)) === todayKey && t <= sixCut) { sixSeg = h; break; }
  }
  if (!sixSeg) sixSeg = firstSeg || null;
  if (!sixSeg) sixSeg = days[dayKey] || null;
  const sixMap = mapOfSeg(sixSeg);
  const sixAt = Number(sixSeg && sixSeg.at) || 0;

  const rows = s.items.map((x) => {
    const k = rowKey(x);
    const p = (prevMap && prevMap[k]) || 0;
    const p2 = (prev2Map && prev2Map[k]) || 0;
    const y = (dayMap && dayMap[k]) || 0;
    const w = (weekMap && weekMap[k]) || 0;
    const f = (firstMap && firstMap[k]) || 0;
    const s6 = (sixMap && sixMap[k]) || 0;
    let st = 'unknown';
    if (p) st = p === x.r ? 'same' : (p > x.r ? 'up' : 'down');
    else if (dayMap) st = y ? (y === x.r ? 'same' : (y > x.r ? 'up' : 'down')) : 'new';
    return {
      rank: x.r,
      id: x.i,
      name: x.n,
      artist: x.a,
      album: x.al || '',
      durMs: x.d,
      vip: Number(x.v) || 0,
      extra: (x.x && typeof x.x === 'object') ? x.x : {},
      rankOf: Number(s.of) || 0,
      prevRank: p,
      prev2Rank: p2,
      delta: p ? p - x.r : 0,          // 正数 = 名次上升
      state: st,
      dayRank: y,
      dayDelta: y ? y - x.r : 0,
      weekRank: w,
      weekDelta: w ? w - x.r : 0,
      firstRank: f,
      firstDelta: f ? f - x.r : 0,
      rank6h: s6,
      rank6hAt: sixAt,
    };
  });

  const nowKeys = new Set(rows.map((r) => (r.id ? `#${r.id}` : `~${r.name}|${r.artist}`)));
  const nameOf = new Map(prevFull.map((x) => [rowKey(x), x]));
  const prevItemMap = rankMapOf(prevFull);
  const droppedOf = (m) => (m ? Object.keys(m).filter((k) => !nowKeys.has(k)).map((k) => {
    const x = nameOf.get(k) || {};
    return { key: k, name: x.n || '', artist: x.a || '', prevRank: m[k] };
  }) : []);
  /* 掉榜按「上一版整份」算（同一小时里点两次刷新也算一版），比只看整点版更准 */
  const dropped = droppedOf(prevItemMap);

  const counts = {
    total: rows.length,
    up: rows.filter((r) => r.state === 'up').length,
    down: rows.filter((r) => r.state === 'down').length,
    same: rows.filter((r) => r.state === 'same').length,
    fresh: rows.filter((r) => r.state === 'new').length,
    unknown: rows.filter((r) => r.state === 'unknown').length,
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
    prevAt: prevSeg ? Number(prevSeg.at) || 0 : 0,
    prev2At: prev2Seg ? Number(prev2Seg.at) || 0 : 0,
    /* 基线到底用到了哪天；空字符串 = 这段缺数据 */
    base: { day: dayMap ? dayKey : '', week: weekMap ? weekKey : '' },
    /* 四段各留了几版，前端/AI 可以据此说明「这周没有对比数据」 */
    have: {
      hours: hours.length,
      days: Object.keys(days).length,
      week: Object.keys(week).length,
      weeks: Object.keys(s.weeks || {}).length,
    },
    counts,
    rows,
    dropped,
  };
}

export function snapStatus() {
  return lastRun || { at: 0, ok: 0, fail: 0 };
}

/** 起每小时一轮（宿主启动时调一次；已经有定时就不重复起）
 *  开机 30 秒先补一轮：只补「超过 1 小时没取」的榜，新鲜的不重取（等于用户说的「过期的才补」）。
 */
const hourHooks = new Set();
/** 2026-12-09（用户口径）：每小时快照落盘后，通知订阅者（用于「榜动主动开口」）。 */
export function onChartHour(fn) {
  if (typeof fn === 'function') hourHooks.add(fn);
  return hourHooks;
}
function fireHourHooks() {
  for (const fn of hourHooks) {
    try { void Promise.resolve(fn()).catch(() => {}); } catch { /* 单个订阅出错不影响别人 */ }
  }
}

/* 2026-12-09（用户口径）：开机 10 分钟以内不取榜、不报榜。
   算的是**整机开机时长**（os.uptime），不是插件进程 —— 重启几次不该每次都把这一轮全量取榜
   重新挤到开机头上（149 个榜 + 三家接口，最容易在开机时和别的东西抢资源）。 */
const BOOT_GUARD_MS = 10 * 60 * 1000;
function bootLeftMs() {
  try {
    return Math.max(0, BOOT_GUARD_MS - Number(uptime() || 0) * 1000);
  } catch {
    return 0;
  }
}

export function startChartSnap() {
  if (timer) return timer;
  // 开机还不到 10 分钟：等这一轮开机忙完再取，别跟开机的任务挤一起
  setTimeout(() => { void snapshotAllCharts({ force: false }).catch(() => {}); }, 30 * 1000 + bootLeftMs());
  timer = setInterval(() => {
    if (bootLeftMs() > 0) return;   // 整点正好撞在开机头 10 分钟里：这一轮跳过，下一个整点再来
    void snapshotAllCharts({ force: true })
      .then(() => { fireHourHooks(); })
      .catch(() => {});
  }, TTL_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}
