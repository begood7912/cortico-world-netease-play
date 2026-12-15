/**
 * 榜单池 —— 推荐卡与接力的候选来源。
 *
 * 0.16.60 起：不再是写死的「热歌榜 200 + 飙升榜 100」，
 * 改成**按设置里勾的榜取**（`chainCharts` 存逗号分隔的榜 id，目录在 `src/charts.js`）。
 * 默认仍是热歌 + 飙升，所以不勾的人行为一点没变。
 *
 * 取数时每榜都拿满 500（见 `charts.js` 的 `fetchTakeOf`），切分放在 `chartSongs()` 里：
 * 各榜条数加起来不超过 500 → **全取**；超过 500 → 每榜 500/n 首，某榜不够就有多少算多少，不从别的榜补。
 * 500 条约 20 秒首轮，向量落盘后只算新增。
 *
 * 榜单本身一天更新几次，取一次缓存 6 小时就够，别每个面板刷新都去 spawn 一个进程。
 * 取数走 `py/chart.js`（直接请求 music.163.com 的公开榜单接口，不依赖客户端）。
 */
import { cachePath } from './store.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseChartIds, FETCH_TAKE, POOL_CAP, perChartTake, fetchTakeOf } from './charts.js';
import { kugouParseIds, kugouChartById } from './kugoucharts.js';
import { qqParseIds, qqChartById } from './qqcharts.js';
import { qishuiChartTracks, qishuiChartIds, qishuiChartNames } from './qishui.js';
import { playerNeeds } from './playerpanel.js';
import { carryIds } from './playspec.js';
import { carrySong } from './playspec.js';
import { ensureSnap } from './chartsnap.js';
import { chartCatalogLive } from './chartcat.js';
import { runProc, payloadOf, parseLastJson, logParseFail, msgOf } from './proc.js';
/* 3.0.15（用户口径）：每次取到的榜要留两份 —— 「现在取的」快照 + 「历史见过的」只增账。 */
import { recordChart, warmVectors } from './vecstore.js';
import { hasEmbed } from './ollama.js';

const CHART_FILE = cachePath('chart.json');
/** 0.1.37：酷狗那套榜单独一份缓存 —— 两套榜 id 不同，混在一个文件里必然有一边老是「对不上」 */
const CHART_KG_FILE = cachePath('chart-kg.json');
/** 0.2.69：QQ 音乐那套再单独一份，理由同上。 */
const CHART_QQ_FILE = cachePath('chart-qq.json');
/** 4.0.30：汽水那 4 个官方榜同样单独一份缓存。 */
const CHART_QS_FILE = cachePath('chart-qishui.json');

/** 按音源挑缓存文件 —— 各家各一份，互不覆盖。 */
function chartFileOf(source) {
  if (source === 'kugou') return CHART_KG_FILE;
  if (source === 'qq') return CHART_QQ_FILE;
  if (source === 'qishui') return CHART_QS_FILE;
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

/* ==========================================================================
 * 3.0.15（用户口径）：榜单缓存留两代 ——
 *   「以前旧的第一份不丢，旧的第一份再往前的（第二份）丢掉」。
 *
 * 也就是说：每次取成功，先把现在这份退成「上一份」（.prev.json），
 * 更早的那份直接被覆盖掉。磁盘上永远只有 current 与 prev 两份，不会越攒越多。
 * 取失败时先拿 current，current 不合格（过期/换了榜/坏）再拿 prev —— 兜底从一代变两代。
 * 每份都带 gen 标记（cur / prev），返回给上层时再补 via，卡上就能看出这批是现取的还是兜底的。
 * ========================================================================== */
function prevFileOf(file) {
  return String(file).replace(/\.json$/, '.prev.json');
}

/** 一份缓存「能不能用」：ok、有歌、还是那批榜。 */
function usable(c, ids) {
  if (!c || !c.ok) return null;
  if (!Array.isArray(c.charts) || !c.charts.length) return null;
  if (ids && !matchesIds(c, ids)) return null;
  return c;
}

/**
 * 写一代缓存：旧的成功份退成 prev（覆盖再往前那份 = 丢掉第二份旧），再写新的 cur。
 * 失败记录（ok:false）不占 prev 位，只盖 cur —— 这样 prev 永远是「最后一次成功的榜」。
 */
export function saveChart(file, rec) {
  const cur = readJson(file);
  if (cur && cur.ok) {
    try { writeFileSync(prevFileOf(file), JSON.stringify({ ...cur, gen: 'prev' }), 'utf8'); } catch { /* 存不下 prev 就只能留 cur */ }
  }
  try { writeFileSync(file, JSON.stringify({ ...rec, gen: 'cur' }), 'utf8'); } catch { /* 写不了不影响本次 */ }
}

/** 读上一份（第一份旧）。 */
export function readPrevChart(file) {
  try { return JSON.parse(readFileSync(prevFileOf(file), 'utf8')); } catch { return null; }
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
  const file = chartFileOf(source);
  const cur = usable(readJson(file), ids);
  if (cur) return { ...cur, via: 'cur', gen: 'cur' };
  const prev = usable(readPrevChart(file), ids);
  if (prev) return { ...prev, via: 'prev', gen: 'prev', prevAt: Number(prev.at) || 0 };
  return null;
}

/**
 * 起一次 py/chart.js 取榜。
 * 外壳（spawn / 40 秒 / 末行 JSON / 失败留现场）都在 proc.js 的 `netease.chart` 里；
 * 这里只管「参数怎么拼、失败怎么回话」。
 */
async function runChart(ids) {
  const payload = payloadOf({
    ids,
    // 3.0.15：总量 500 按勾选数平均（1 榜 500、2 榜 250、3 榜 166）
    take: fetchTakeOf(ids.length),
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
  if (src === 'qishui') return 'qishui';
  return 'netease';
}

export function chartIdsOf(cfg) {
  const src = chartSourceOf(cfg);
  if (src === 'kugou') return kugouParseIds(cfg && cfg.chainChartsKg);
  if (src === 'qq') return qqParseIds(cfg && cfg.chainChartsQq);
  if (src === 'qishui') return qishuiChartIds(cfg && cfg.chainChartsQs);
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
        /* 2026-12-08（用户口径）：把榜单自带的付费/会员标识一起存下来，留给「没会员只推免费歌」用。
           原始接口每个 item 都有这些字段，以前只取名字/hash，全扔了。
           pay320 = x.pay_type_320（0 免费 / 1 ? / 3 会员付费）；priv = privilege（0/8/10）。
           语义以实测为准，这里只负责原样保留，不做判断。 */
        pay320: Number(x.pay_type_320) || 0,
        paySq: Number(x.pay_type_sq) || 0,
        priv: Number(x.privilege) || 0,
        priv320: Number(x['320privilege']) || 0,
        privSq: Number(x.sqprivilege) || 0,
        price: Number(x.price) || 0,
        priceSq: Number(x.price_sq) || 0,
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
     拿来当「固定 ID」会全是空串，所以旧缓存直接作废重取。
     2026-12-08：版本 3 —— v2 没存付费字段（pay320/paySq/priv/…），旧缓存同样作废。 */
  if (!force) {
    const hit = peekChart(ids, 'kugou');
    if (hit && hit.version === 3) return hit;
    const bad = readJson(CHART_KG_FILE);
    if (bad && !bad.ok && matchesIds(bad, ids) && Date.now() - (bad.at || 0) < FAIL_TTL_MS) return bad;
  }
  if (kgInflight) return kgInflight;
  kgInflight = (async () => {
    const charts = [];
    const errors = [];
    const takeEach = fetchTakeOf(ids.length);
    for (const id of ids) {
      const r = await kgFetchRank(id, takeEach);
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
      if (old) return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: '酷狗榜没取到', fallback: true };
    }
    const rec = {
      at: Date.now(),
      version: 3,
      ok,
      source: 'kugou',
      ids,
      take: takeEach,
      charts,
      updateTime: 0,
      error: ok ? '' : '酷狗榜没取到',
      errors,
    };
    saveChart(CHART_KG_FILE, rec);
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
    const takeEach = fetchTakeOf(ids.length);
    for (const id of ids) {
      const r = await qqFetchRank(id, takeEach);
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
      if (old) return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: 'QQ 榜单没取到', fallback: true };
    }
    const rec = {
      at: Date.now(),
      version: 1,
      ok,
      source: 'qq',
      ids,
      take: takeEach,
      charts,
      updateTime: 0,
      error: ok ? '' : 'QQ 榜单没取到',
      errors,
    };
    saveChart(CHART_QQ_FILE, rec);
    return rec;
  })().finally(() => { qqInflight = null; });
  return qqInflight;
}

let qsInflight = null;

/** 4.0.30 汽水：4 个官方榜，走客户端签名接口（未登录也能拿 50 首）。 */
async function ensureQishuiChart(cfg, ids, { force = false } = {}) {
  if (!force) {
    const hit = peekChart(ids, 'qishui');
    if (hit) return hit;
    const bad = readJson(CHART_QS_FILE);
    if (bad && !bad.ok && matchesIds(bad, ids) && Date.now() - (bad.at || 0) < FAIL_TTL_MS) return bad;
  }
  if (qsInflight) return qsInflight;
  qsInflight = (async () => {
    const charts = [];
    const errors = [];
    const takeEach = fetchTakeOf(ids.length);
    const names = qishuiChartNames(ids);
    for (const id of ids) {
      try {
        const r = await qishuiChartTracks(id, { limit: Math.min(50, takeEach) });
        const songs = (r.list || []).map((x) => ({
          name: x.name,
          artist: x.artist,
          album: x.album,
          id: x.id,
          qsId: x.id,
          durMs: (Number(x.duration) || 0) * 1000,
          cover: x.cover,
          needPay: Boolean(x.vip),
          rank: Number(x.rank) || 0,
          rankOf: r.list.length,
        }));
        charts.push({ id, name: r.title || names[ids.indexOf(id)] || '', songs, total: songs.length });
      } catch (e) {
        errors.push({ id, error: String((e && e.message) || e).slice(0, 120) });
      }
    }
    const ok = charts.length > 0;
    if (!ok) {
      const old = peekChartAny(ids, 'qishui');
      if (old) return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: '汽水榜单没取到', fallback: true };
    }
    const rec = {
      at: Date.now(),
      version: 1,
      ok,
      source: 'qishui',
      ids,
      take: takeEach,
      charts,
      updateTime: 0,
      error: ok ? '' : '汽水榜单没取到',
      errors,
    };
    saveChart(CHART_QS_FILE, rec);
    return rec;
  })().finally(() => { qsInflight = null; });
  return qsInflight;
}

/** 取一次榜单（有缓存就用缓存；失败也落盘，下一轮别急着再撞）。 */
export async function ensureChart(cfg, { force = false } = {}) {
  const rec = await ensureChartInner(cfg, { force });
  /* 3.0.15：同一份榜（at 相同）只记一次，面板反复刷新不会重复写盘。 */
  try {
    const r = recordChart(rec);
    /* 4.0.29（用户口径）：没向量模型就一次都不补 —— 否则每拉一次榜都白跑一遍 404。
       3.0.15：新榜和旧榜比出来的差额才做向量，后台补算、不挡面板。兜底那份（prev）不预热。 */
    if (r && Array.isArray(r.addedSongs) && r.addedSongs.length && !rec.stale && !rec.fallback && hasEmbed(cfg)) {
      void warmVectors(cfg, r.addedSongs).catch(() => { /* 端点不可用就算了，下次再补 */ });
    }
  } catch { /* 记账失败不影响本次取榜 */ }
  return rec;
}

async function ensureChartInner(cfg, { force = false, source = '', ids = [] } = {}) {
  /* 4.0.23：允许调用方指定「看哪个源、哪几个榜」—— 音乐搜索页要能点开任意一个榜，
     不是只看设置里勾的那批。不传就还是老口径（跟当前音源 + 设置里勾选的榜）。 */
  const src = String(source || '') || chartSourceOf(cfg);
  const list = (Array.isArray(ids) && ids.length ? ids.map(String) : chartIdsOf(cfg));
  if (src === 'kugou') return ensureKugouChart(cfg, list, { force });
  if (src === 'qq') return ensureQQChart(cfg, list, { force });
  if (src === 'qishui') return ensureQishuiChart(cfg, list, { force });
  if (!force) {
    const hit = peekChart(list, src);
    /* 2026-12-08：网易云缓存版本 2 —— v1 的榜单歌曲没存 fee（付费标识），旧缓存作废重取。 */
    if (hit && Number(hit.version) >= 2) return hit;
    const bad = readJson(CHART_FILE);
    if (bad && !bad.ok && matchesIds(bad, list) && Date.now() - (bad.at || 0) < FAIL_TTL_MS) return bad;
  }
  if (inflight) return inflight;
  inflight = runChart(list)
    .then((r) => {
      // 这一轮没取到，但手里有同一批榜的旧缓存 → 用旧的，别把候选池清空
      if (!r.ok) {
        const old = peekChartAny(list, 'netease');
        if (old) {
          return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: String(r.error || ''), fallback: true };
        }
      }
      const rec = {
        at: Date.now(),
        version: 2,
        ok: !!r.ok,
        source: 'netease',
        ids: list,
        take: fetchTakeOf(list.length),
        charts: Array.isArray(r.charts) ? r.charts : [],
        updateTime: Number(r.updateTime) || 0,
        error: String(r.error || ''),
        errors: Array.isArray(r.errors) ? r.errors : [],
      };
      saveChart(CHART_FILE, rec);
      return rec;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/**
 * 4.0.23（用户口径 2026-12-09）：卡①（今天听点什么）/ 卡⑤（按天气听点什么）的候选池
 * 改从 chartsnap 的小时快照取 —— 榜、曲目、各家的取链字段（酷狗 hash/albumId/mixSongId、
 * QQ songmid/mediaMid/songid）快照里都存全了，不用再单独跑一遍取榜接口。
 *
 * 只读盘上已有快照（ensureSnap 超过 1 小时才会现取），取不到就返回 null，
 * 调用方自己退回老的 ensureChart 现取路径。
 */
export async function chartSongsFromSnap(cfg, cap = POOL_CAP) {
  const source = chartSourceOf(cfg);
  const ids = chartIdsOf(cfg);
  if (!ids || !ids.length) return null;
  let cat = null;
  try { cat = await chartCatalogLive({}); } catch { cat = null; }
  const srcInfo = ((cat && cat.sources) || []).find((s) => s.key === source) || {};
  const infoOf = (bid) => {
    for (const g of (srcInfo.groups || [])) {
      const hit = (g.items || []).find((it) => String(it.id) === String(bid));
      if (hit) return hit;
    }
    return null;
  };
  const charts = [];
  let at = 0;
  for (const bid of ids) {
    const info = infoOf(bid) || {};
    try {
      const snap = await ensureSnap(source, { id: bid, name: info.name || '', cover: info.cover || '', freq: info.freq || '', count: Number(info.count) || 0 }, { force: false });
      const items = (snap && snap.items) || [];
      if (!items.length) continue;
      at = Math.max(at, Number(snap.at) || 0);
      const songs = items.map((x) => {
        const xs = (x.x && typeof x.x === 'object') ? x.x : {};
        const s = {
          name: x.n, artist: x.a, album: x.al, durMs: x.d,
          rank: Number(x.r) || 0, rankOf: Number(snap.of) || 0, source,
        };
        if (source === 'kugou') {
          s.id = String(x.i || '');
          s.mixSongId = String(xs.mid || x.i || '');
          s.hash = String(xs.h || '');
          s.albumId = String(xs.aid || '');
        } else if (source === 'qq') {
          s.id = String(x.i || '');
          s.songmid = String(xs.sm || x.i || '');
          s.mediaMid = String(xs.mm || '');
          s.songid = String(xs.sid || '');
        } else if (source === 'qishui') {
          s.id = String(x.i || '');
          s.qsId = String(x.i || '');
          s.cover = String(xs.c || '');
        } else {
          s.id = String(x.i || '');
        }
        /* 4.0.27（用户口径 2026-12-12「点击时先看当前音源有没有 ID，有就直接用，没有才搜索」）：
           榜单项把这一家自己的点歌键一并带上，榜单页点一行就是榜上那一条，
           不再退回去按「歌名+歌手」重搜、搜出另一版（实测《演员》搜成 128k 的别版）。 */
        s.carry = carryIds(s);
        return s;
      });
      charts.push({ id: bid, name: info.name || '', songs });
    } catch { /* 单榜失败不影响别的 */ }
  }
  if (!charts.length) return null;
  return { ok: true, source, charts, at, ids };
}

/** 4.0.23：取某一个（或几个）榜，不管设置里勾了什么 —— 给音乐搜索页浏览榜用。 */
export async function chartBoardOf(cfg, { source = '', ids = [], force = false } = {}) {
  const rec = await ensureChartInner(cfg, { force, source, ids });
  return rec;
}

/**
 * 榜单池的曲目合并（0.16.62 改成两轮切法）。
 *
 * 用户口径（3.0.15 起）：「总共凑满 500 首做推荐」——
 *   - 只勾 1 个榜 → 整榜全取（有 500 取 500，只有 180 就给 180）；
 *   - 勾多个 → 先按均分（2 个各 250、3 个各 166…）切第一轮，
 *     某个榜本身不够配额就由第二轮从别的榜续进来，补到 500 为止；
 *   - 所有榜加起来都不够 500 → 全取，就用它们的实际合计，不硬凑。
 *
 * 为什么必须有第二轮：几个榜常年大面积重合（同一首既在热歌又在新歌），
 * 去重会吃掉很多 —— 勾两个同质榜时第一轮切完可能只剩 180 首，不补就永远凑不满。
 * 补的顺序按勾选顺序，勾的第一个榜优先，不想被摊薄就把它放第一个。
 */
export function chartSongs(chart, cap = POOL_CAP) {
  const limit = Math.max(0, Number(cap) || 0) || POOL_CAP;
  if (!chart || !chart.ok) return [];
  const charts = (chart.charts || []).filter(Boolean);
  /* 2026-12-04（用户口径）：先把勾的榜**全取下来**（各榜按接口实给条数），合并去重；
     去重后不超过 cap 就全进池（QQ 热歌 299 + 抖音 100 → 306 全要）；
     超过 cap 就从合并结果里取 cap 首 —— 按**名次交错**取（各榜第 1 名、再各榜第 2 名……），
     保证每个榜的前段都进得来，不会因为某榜排在前面把别的榜整条挤掉。 */
  const seen = new Set();
  const out = [];
  const pushOne = (c, s) => {
    if (!s || !s.name) return;
    const k = `${String(s.name).trim()}|${String(s.artist || '').trim()}`.toLowerCase();
    const idk = s.id ? `id:${s.id}` : '';
    if (seen.has(k) || (idk && seen.has(idk))) return;
    seen.add(k);
    if (idk) seen.add(idk);
    const from = String((c && c.name) || '') || String((c && c.id) || '');
    // 第 111 节：durMs 是歌单原始 dt，取榜时就带回来的，白拿
    /* 0.2.73：字段表不再在这里抄一遍 —— 由 playspec 的 SOURCES 统一给出。 */
    out.push({ ...carrySong(s, chart.source || s.source), from });
  };

  const maxLen = charts.reduce((a, c) => Math.max(a, (((c && c.songs) || []).length)), 0);
  for (let i = 0; i < maxLen; i += 1) {
    for (const c of charts) {
      const s = ((c && c.songs) || [])[i];
      if (s) pushOne(c, s);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export const PATHS = {
  CHART_FILE, CHART_KG_FILE, CHART_QQ_FILE,
  CHART_PREV_FILE: prevFileOf(CHART_FILE),
  CHART_KG_PREV_FILE: prevFileOf(CHART_KG_FILE),
  CHART_QQ_PREV_FILE: prevFileOf(CHART_QQ_FILE),
};
