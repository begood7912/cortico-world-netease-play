/**
 * 榜单池 —— 推荐卡与接力的候选来源。
 *
 * 0.16.60 起：不再是写死的「热歌榜 200 + 飙升榜 100」，
 * 改成**按设置里勾的榜取**（`chainCharts` 存逗号分隔的榜 id，目录在 `src/charts.js`）。
 * 默认仍是热歌 + 飙升，所以不勾的人行为一点没变。
 *
 * 取数时每榜先拿满（最多 300），切分放在 `chartSongs()` 里：勾 n 个榜就每榜 300/n 首、
 * 合计封顶 300；某榜不够配额时从别的榜续进来补满 —— bge-m3 实测 47ms/条，300 条约 14 秒。
 *
 * 榜单本身一天更新几次，取一次缓存 6 小时就够，别每个面板刷新都去 spawn 一个进程。
 * 取数走 `py/chart.js`（直接请求 music.163.com 的公开榜单接口，不依赖客户端）。
 */
import { cachePath } from './store.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseChartIds, FETCH_TAKE, POOL_CAP, perChartTake } from './charts.js';
import { kugouParseIds, kugouChartById } from './kugoucharts.js';
import { qqParseIds, qqChartById } from './qqcharts.js';
import { playerNeeds } from './playerpanel.js';
import { carrySong } from './playspec.js';
import { runProc, payloadOf, parseLastJson, logParseFail, msgOf } from './proc.js';

const CHART_FILE = cachePath('chart.json');
/** 0.1.37：酷狗那套榜单独一份缓存 —— 两套榜 id 不同，混在一个文件里必然有一边老是「对不上」 */
const CHART_KG_FILE = cachePath('chart-kg.json');
/** 0.2.69：QQ 音乐那套再单独一份，理由同上。 */
const CHART_QQ_FILE = cachePath('chart-qq.json');

/** 按音源挑缓存文件 —— 三家各一份，互不覆盖。 */
function chartFileOf(source) {
  if (source === 'kugou') return CHART_KG_FILE;
  if (source === 'qq') return CHART_QQ_FILE;
  return CHART_FILE;
}

/** 榜单 6 小时取一次 —— 热歌榜一天更新几次，取太勤只是白花一次 CDP 往返。 */
/**
 * 0.17.16（用户口径：「一个多小时了还没刷新」）：6 小时 → 1 小时。
 * 面板那句「歌单已于 X 刷新」显示的就是榜单缓存的拉取时刻，6 小时一拉的话，
 * 重算再多遍这个时间也一动不动，看着像坏了。榜单本身按小时更新，1 小时一拉正合适。
 */
const CHART_TTL_MS = 60 * 60 * 1000;
/** 取失败退避 20 分钟，别每 30 秒去撞一次。 */
const FAIL_TTL_MS = 20 * 60 * 1000;


function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

let inflight = null;

/**
 * 「这份缓存是不是我刚要的那几个榜」。
 * 用户勾了别的榜之后，6 小时里还拿旧榜的缓存算歌 —— 那种「设了没反应」最难查，
 * 所以换榜当过期处理，当场重取。缓存没记 ids（0.16.59 及以前的老文件）也当过期。
 */
function matchesIds(c, ids) {
  const got = Array.isArray(c && c.ids) ? c.ids.map(String) : [];
  if (!got.length) return false;
  return got.length === ids.length && ids.every((id) => got.includes(id));
}

/** 同步读缓存的榜单（面板、世界都用这个，不能等）。 */
export function peekChart(ids, source = 'netease') {
  const c = readJson(chartFileOf(source));
  if (!c) return null;
  if (Date.now() - (c.at || 0) > CHART_TTL_MS) return null;
  if (!c.ok) return null;
  if (ids && !matchesIds(c, ids)) return null;
  return c;
}

/**
 * 不管多旧，只要取到过就拿出来。
 * 客户端没开、榜单拉不到的时候，宁可拿几小时前那批榜单算，也别把候选池清空。
 * 但**必须**是同一批榜 —— 换了榜就不能拿旧榜顶。
 */
export function peekChartAny(ids, source = 'netease') {
  const c = readJson(chartFileOf(source));
  if (!c || !c.ok) return null;
  if (!Array.isArray(c.charts) || !c.charts.length) return null;
  if (ids && !matchesIds(c, ids)) return null;
  return c;
}

/**
 * 起一次 py/chart.js 取榜。
 * 外壳（spawn / 40 秒 / 末行 JSON / 失败留现场）都在 proc.js 的 `netease.chart` 里；
 * 这里只管「参数怎么拼、失败怎么回话」。
 */
async function runChart(ids) {
  const payload = payloadOf({
    ids,
    take: FETCH_TAKE,
  });
  const msg = msgOf('chart');
  const r = await runProc('chart', { payload });
  if (r.spawnError) return { ok: false, error: `${msg.spawn}：${r.spawnError}` };
  if (r.timedOut) return { ok: false, error: msg.timeout };
  const j = parseLastJson(r.out);
  if (!j) logParseFail('netease.chart', r);
  return j || { ok: false, error: msg.parse };
}

/** 从 cfg 里读「要哪几个榜」，永远给一组非空的 id。
 *  0.1.37：跟着播放器音源走 —— 选酷狗就取 `chainChartsKg`，选网易云取 `chainCharts`。
 *  0.2.69：选 MPV·QQ 就取 `chainChartsQq`。 */
export function chartSourceOf(cfg) {
  const src = playerNeeds(cfg).source;
  if (src === 'kugou') return 'kugou';
  if (src === 'qq') return 'qq';
  return 'netease';
}

export function chartIdsOf(cfg) {
  const src = chartSourceOf(cfg);
  if (src === 'kugou') return kugouParseIds(cfg && cfg.chainChartsKg);
  if (src === 'qq') return qqParseIds(cfg && cfg.chainChartsQq);
  return parseChartIds(cfg && cfg.chainCharts);
}

/* ==========================================================================
 * 0.1.37：酷狗榜（匿名 HTTP 直取，不走 CDP —— 客户端没开也能取）
 *
 * 接口：GET http://mobilecdnbj.kugou.com/api/v3/rank/song
 *        ?rankid=<id>&page=<n>&pagesize=100&apiver=2&plat=2&version=20000
 * 每首给的字段够用：songname / authors[].author_name / album_id / hash / duration。
 * 注意它**不给播放路径**（topic_url* 三个全空），所以这里只当候选池，真播放另走取链。
 * ========================================================================== */
const KG_RANK_API = 'http://mobilecdnbj.kugou.com/api/v3/rank/song';
const KG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

async function kgFetchRank(rankid, take) {
  const out = [];
  let total = 0;
  const pageSize = 100;
  const pages = Math.max(1, Math.ceil(take / pageSize));
  for (let page = 1; page <= pages; page += 1) {
    const q = `rankid=${encodeURIComponent(rankid)}&page=${page}&pagesize=${pageSize}`
      + '&apiver=2&plat=2&version=20000';
    let j = null;
    try {
      const r = await fetch(`${KG_RANK_API}?${q}`, {
        headers: { 'User-Agent': KG_UA, Referer: 'https://www.kugou.com/' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      j = await r.json();
    } catch (e) {
      return { ok: false, songs: out, total, error: String((e && e.message) || e) };
    }
    const d = (j && j.data) || {};
    total = Number(d.total) || total;
    const info = Array.isArray(d.info) ? d.info : [];
    if (!info.length) break;
    for (const x of info) {
      const name = String(x.songname || x.filename || '').replace(/<[^>]+>/g, '').trim();
      if (!name) continue;
      const artist = (x.authors || []).map((a) => String(a.author_name || '').trim()).filter(Boolean).join(' / ');
      out.push({
        name,
        artist,
        album: String(x.album_name || ''),
        id: String(x.hash || ''),
        hash: String(x.hash || ''),
        albumId: String(x.album_id || ''),
        // 跨音质不变的「歌曲 ID」（搜索接口里叫 MixSongID，榜单里叫 album_audio_id）
        mixSongId: String(x.album_audio_id || ''),
        durMs: Number(x.duration) ? Number(x.duration) * 1000 : 0,
        rank: out.length + 1,
        rankOf: total,
      });
      if (out.length >= take) break;
    }
    if (out.length >= take) break;
  }
  return { ok: out.length > 0, songs: out, total, error: '' };
}

let kgInflight = null;

async function ensureKugouChart(cfg, ids, { force = false } = {}) {
  /* 0.1.38：缓存版本 2 —— v1 的榜单歌曲没有 mixSongId（album_audio_id），
     拿来当「固定 ID」会全是空串，所以旧缓存直接作废重取。 */
  if (!force) {
    const hit = peekChart(ids, 'kugou');
    if (hit && hit.version === 2) return hit;
    const bad = readJson(CHART_KG_FILE);
    if (bad && !bad.ok && matchesIds(bad, ids) && Date.now() - (bad.at || 0) < FAIL_TTL_MS) return bad;
  }
  if (kgInflight) return kgInflight;
  kgInflight = (async () => {
    const charts = [];
    const errors = [];
    for (const id of ids) {
      const r = await kgFetchRank(id, FETCH_TAKE);
      if (r.ok) {
        charts.push({
          id,
          name: kugouChartById(id) ? kugouChartById(id).name : '',
          songs: r.songs,
          total: r.total,
        });
      } else errors.push({ id, error: r.error });
    }
    const ok = charts.length > 0;
    if (!ok) {
      const old = peekChartAny(ids, 'kugou');
      if (old) return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: '酷狗榜没取到' };
    }
    const rec = {
      at: Date.now(),
      version: 2,
      ok,
      source: 'kugou',
      ids,
      take: FETCH_TAKE,
      charts,
      updateTime: 0,
      error: ok ? '' : '酷狗榜没取到',
      errors,
    };
    try { writeFileSync(CHART_KG_FILE, JSON.stringify(rec), 'utf8'); } catch { /* 写不了不影响本次 */ }
    return rec;
  })().finally(() => { kgInflight = null; });
  return kgInflight;
}

/* ==========================================================================
 * 0.2.69：QQ 音乐榜（匿名可读，客户端没开也能取）
 *
 * 接口：GET https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg
 *        ?topid=<topid>&format=json&page=detail&type=top&song_begin=<n>&song_num=50&tpl=3
 * **单次硬顶 50**，要更多只能翻 song_begin。返回的 songlist[] 里每首挂在 .data 下，
 * 字段跟搜索接口不同一班：size128 / size320 / sizeflac 是平的，媒体 mid 叫 strMediaMid。
 * 这些字段正好够后面取链（media_mid + 体积对比），所以取榜时一次带回来，别再搜一遍。
 * ========================================================================== */
const QQ_TOP_API = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg';
const QQ_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const QQ_PAGE_MAX = 50;

const cleanText = (v) => String(v || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();

async function qqFetchRank(topid, take) {
  const out = [];
  let total = 0;
  let listName = '';
  const pages = Math.max(1, Math.ceil(take / QQ_PAGE_MAX));
  for (let page = 0; page < pages; page += 1) {
    const begin = page * QQ_PAGE_MAX;
    const q = `topid=${encodeURIComponent(topid)}&format=json&page=detail&type=top`
      + `&song_begin=${begin}&song_num=${QQ_PAGE_MAX}&tpl=3`;
    let j = null;
    try {
      const r = await fetch(`${QQ_TOP_API}?${q}`, {
        headers: { 'User-Agent': QQ_UA, Referer: 'https://y.qq.com/' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      j = await r.json();
    } catch (e) {
      return { ok: out.length > 0, songs: out, total, listName, error: String((e && e.message) || e) };
    }
    const info = (j && j.topinfo) || {};
    if (!listName) listName = cleanText(info.ListName || info.listName);
    total = Number(j && j.total_song_num) || total;
    const list = Array.isArray(j && j.songlist) ? j.songlist : [];
    if (!list.length) break;
    for (const item of list) {
      const d = (item && item.data) || {};
      const name = cleanText(d.songname || d.songorig);
      const mid = String(d.songmid || '').trim();
      if (!name || !mid) continue;
      out.push({
        name,
        artist: (d.singer || []).map((x) => String((x && x.name) || '').trim()).filter(Boolean).join(' / '),
        album: cleanText(d.albumname),
        // 曲库/记账用 songid（纯数字），取链用 songmid —— 两个都留着，别互相顶替
        id: String(d.songid || '') || mid,
        songmid: mid,
        mediaMid: String(d.strMediaMid || '').trim() || mid,
        durMs: Number(d.interval) ? Number(d.interval) * 1000 : 0,
        size128: Number(d.size128) || 0,
        size320: Number(d.size320) || 0,
        sizeFlac: Number(d.sizeflac) || 0,
        needPay: Number((d.pay || {}).payplay) === 1,
        // 名次按本次取回的先后；rankOf 是这个榜的总长度（跨榜比百分位用）
        rank: out.length + 1,
        rankOf: total,
      });
      if (out.length >= take) break;
    }
    if (out.length >= take) break;
    if (total && out.length >= total) break;
  }
  return { ok: out.length > 0, songs: out, total, listName, error: '' };
}

let qqInflight = null;

async function ensureQQChart(cfg, ids, { force = false } = {}) {
  if (!force) {
    const hit = peekChart(ids, 'qq');
    if (hit) return hit;
    const bad = readJson(CHART_QQ_FILE);
    if (bad && !bad.ok && matchesIds(bad, ids) && Date.now() - (bad.at || 0) < FAIL_TTL_MS) return bad;
  }
  if (qqInflight) return qqInflight;
  qqInflight = (async () => {
    const charts = [];
    const errors = [];
    for (const id of ids) {
      const r = await qqFetchRank(id, FETCH_TAKE);
      if (r.ok) {
        const meta = qqChartById(id);
        charts.push({
          id,
          name: (meta && meta.name) || r.listName || '',
          songs: r.songs,
          total: r.total,
        });
      } else errors.push({ id, error: r.error });
    }
    const ok = charts.length > 0;
    if (!ok) {
      const old = peekChartAny(ids, 'qq');
      if (old) return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: 'QQ 榜单没取到' };
    }
    const rec = {
      at: Date.now(),
      version: 1,
      ok,
      source: 'qq',
      ids,
      take: FETCH_TAKE,
      charts,
      updateTime: 0,
      error: ok ? '' : 'QQ 榜单没取到',
      errors,
    };
    try { writeFileSync(CHART_QQ_FILE, JSON.stringify(rec), 'utf8'); } catch { /* 写不了不影响本次 */ }
    return rec;
  })().finally(() => { qqInflight = null; });
  return qqInflight;
}

/** 取一次榜单（有缓存就用缓存；失败也落盘，下一轮别急着再撞）。 */
export async function ensureChart(cfg, { force = false } = {}) {
  const source = chartSourceOf(cfg);
  const ids = chartIdsOf(cfg);
  if (source === 'kugou') return ensureKugouChart(cfg, ids, { force });
  if (source === 'qq') return ensureQQChart(cfg, ids, { force });
  if (!force) {
    const hit = peekChart(ids, source);
    if (hit) return hit;
    const bad = readJson(CHART_FILE);
    if (bad && !bad.ok && matchesIds(bad, ids) && Date.now() - (bad.at || 0) < FAIL_TTL_MS) return bad;
  }
  if (inflight) return inflight;
  inflight = runChart(ids)
    .then((r) => {
      // 这一轮没取到，但手里有同一批榜的旧缓存 → 用旧的，别把候选池清空
      if (!r.ok) {
        const old = peekChartAny(ids, 'netease');
        if (old) return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: String(r.error || '') };
      }
      const rec = {
        at: Date.now(),
        ok: !!r.ok,
        source: 'netease',
        ids,
        take: FETCH_TAKE,
        charts: Array.isArray(r.charts) ? r.charts : [],
        updateTime: Number(r.updateTime) || 0,
        error: String(r.error || ''),
        errors: Array.isArray(r.errors) ? r.errors : [],
      };
      try { writeFileSync(CHART_FILE, JSON.stringify(rec), 'utf8'); } catch { /* 写不了不影响本次 */ }
      return rec;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/**
 * 榜单池的曲目合并（0.16.62 改成两轮切法）。
 *
 * 用户口径：「总共凑满 300 首做推荐」——
 *   - 只勾 1 个榜 → 整榜全取（有 300 取 300，只有 180 就给 180）；
 *   - 勾多个 → 先按均分（2 个各 150、3 个各 100…）切第一轮，
 *     某个榜本身不够配额就由第二轮从别的榜续进来，补到 300 为止；
 *   - 所有榜加起来都不够 300 → 全取，就用它们的实际合计，不硬凑。
 *
 * 为什么必须有第二轮：几个榜常年大面积重合（同一首既在热歌又在新歌），
 * 去重会吃掉很多 —— 勾两个同质榜时第一轮切完可能只剩 180 首，不补就永远凑不满。
 * 补的顺序按勾选顺序，勾的第一个榜优先，不想被摊薄就把它放第一个。
 */
export function chartSongs(chart, cap = POOL_CAP) {
  const limit = Math.max(0, Number(cap) || 0) || POOL_CAP;
  if (!chart || !chart.ok) return [];
  const charts = (chart.charts || []).filter(Boolean);
  const per = perChartTake(charts.length || 1, limit);
  const seen = new Set();
  const out = [];

  const take = (c, start, end) => {
    const from = String((c && c.name) || '') || String((c && c.id) || '');
    const songs = (c && c.songs) || [];
    for (const s of songs.slice(start, end)) {
      if (!s || !s.name) continue;
      const k = `${String(s.name).trim()}|${String(s.artist || '').trim()}`.toLowerCase();
      const idk = s.id ? `id:${s.id}` : '';
      if (seen.has(k) || (idk && seen.has(idk))) continue;
      seen.add(k);
      if (idk) seen.add(idk);
      // 第 111 节：durMs 是歌单原始 dt，取榜时就带回来的，白拿
      /* 0.2.73：字段表不再在这里抄一遍 —— 由 playspec 的 SOURCES 统一给出。
         以后加平台只要在 SOURCES 里登记它带哪些字段，这里自动透传。 */
      out.push({ ...carrySong(s, chart.source || s.source), from });
      if (out.length >= limit) return true;
    }
    return false;
  };

  // 第一轮：每榜按配额 cut 前 per 首（单榜时 per 是 Infinity，等于整榜全取）
  for (const c of charts) if (take(c, 0, per)) return out;
  // 第二轮：还没到 300 就把各榜配额之后剩下的续进来（不足配额的榜在这里被取光）
  const cut = Number.isFinite(per) ? per : 0;
  for (const c of charts) {
    const left = ((c && c.songs) || []).slice(cut);
    if (!left.length) continue;
    if (take(c, cut)) return out;
  }
  return out;
}

export const PATHS = { CHART_FILE, CHART_KG_FILE, CHART_QQ_FILE };
