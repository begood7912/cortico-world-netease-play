/**
 * 4.0.34（用户口径 2026-12-16）：面板「歌单」页的后端。
 *
 * 四家各走各的公开接口，返回统一形状：
 *   搜索 → { cols: { netease / kugou / qq / qishui } }
 *   曲目 → { src, id, title, total, list }
 *
 * 只做「搜歌单 / 看曲目 / 点歌播放」三件事；播放本身仍走 panel.js 的 playTrack，
 * 这里只负责把歌单里的每一首整理成那边认得的字段。
 */
import { getNeteaseCookie } from './neteasepanel.js';
import { qqCookieHeader } from './qqpanel.js';
import { kugouVipCookie } from './kugoupanel.js';
import { cookieHeader } from './qishui.js';
import { accountOf } from './acctgate.js';
import { savePlaylistPage } from './playlistcache.js';
import { hotLabel, labelRule, genreOf } from './genre.js';
import { randomUUID } from 'node:crypto';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const PAGE = 20;
const TRACK_TTL = 15 * 60 * 1000;
const TRACK_CACHE_MAX = 60;

const str = (v) => (v === undefined || v === null ? '' : String(v));
/* QQ 歌单名常带 &#32; / &#124; 这类实体，直接落盘会在页面上原样显示。 */
const decodeEnt = (v) => str(v)
  .replace(/&#(\d+);/g, (m, n) => {
    const code = Number(n);
    return code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : m;
  })
  .replace(/&#x([0-9a-f]+);/gi, (m, n) => {
    const code = parseInt(n, 16);
    return code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : m;
  })
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'");
const trim = (v) => decodeEnt(str(v)).replace(/\s+/g, ' ').trim();
const https = (u) => str(u).replace(/^http:\/\//, 'https://');
const coverOf = (u, size = 240) => https(str(u).replace('{size}', String(size)));

/* 这几家的图床都支持 https；页面在 https 下打开时不至于被浏览器拦成空白。 */
function qishuiCover(v, size = 300) {
  if (!v) return '';
  const urls = (v && (v.urls || v.url_list)) || [];
  const base = Array.isArray(urls) && urls.length ? str(urls[0]) : '';
  const uri = str(v && v.uri);
  if (!base || !uri) return '';
  const tpl = str(v && v.template_prefix).replace(/^tplv-/, '');
  /* 4.0.35：旧的 ~c5_300x300.jpg 已被抖音图床挡成 403；模板前缀走 resize 才放行 */
  if (tpl) return https(`${base}${uri}~tplv-${tpl}-resize:${size}:${size}.jpeg`);
  return https(`${base}${uri}~c5_${size}x${size}.jpg`);
}

async function getJson(url, headers = {}, timeoutMs = 9000) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  try { return JSON.parse(text); } catch {
    /* QQ 少数接口会回 JSONP：callback({...}) */
    const m = text.trim().match(/^[^(]*\(([\s\S]*)\)[;]?$/);
    if (m) return JSON.parse(m[1]);
    throw new Error('返回不是 JSON');
  }
}

async function neteaseCookie(cfg) {
  try { return await getNeteaseCookie(cfg); } catch { return ''; }
}
function qqCookie(cfg) {
  try { return qqCookieHeader(cfg); } catch { return ''; }
}
function kugouCookie(cfg) {
  try { return kugouVipCookie(cfg); } catch { return ''; }
}
async function qishuiCookie() {
  try { return await cookieHeader(); } catch { return ''; }
}

/* ---------------- 搜索：四家各一条 ---------------- */

async function searchNetease(cfg, kw, page) {
  const cookie = await neteaseCookie(cfg);
  const j = await getJson(
    `https://music.163.com/api/search/get?s=${encodeURIComponent(kw)}&type=1000`
    + `&limit=${PAGE}&offset=${(page - 1) * PAGE}`,
    { Referer: 'https://music.163.com/', ...(cookie ? { Cookie: `MUSIC_U=${cookie}` } : {}) },
  );
  const list = ((j && j.result && j.result.playlists) || []).map((p) => ({
    src: 'netease',
    id: str(p.id),
    title: trim(p.name),
    cover: https(p.coverImgUrl),
    creator: trim(p.creator && p.creator.nickname),
    count: Number(p.trackCount) || 0,
    playCount: Number(p.playCount) || 0,
    desc: trim(p.description).slice(0, 80),
  })).filter((x) => x.id && x.title);
  return { ok: list.length > 0, total: Number(j && j.result && j.result.playlistCount) || list.length, list };
}

async function searchKugou(cfg, kw, page) {
  const cookie = kugouCookie(cfg);
  const j = await getJson(
    'http://mobilecdn.kugou.com/api/v3/search/special?'
    + `keyword=${encodeURIComponent(kw)}&platform=WebFilter&format=json&page=${page}&pagesize=${PAGE}&filter=0`,
    { Referer: 'https://www.kugou.com/', ...(cookie ? { Cookie: cookie } : {}) },
  );
  const info = (j && j.data && j.data.info) || [];
  const list = info.map((p) => ({
    src: 'kugou',
    id: str(p.specialid),
    title: trim(p.specialname),
    cover: coverOf(p.imgurl),
    creator: trim(p.nickname),
    count: Number(p.songcount) || 0,
    playCount: Number(p.playcount) || 0,
    desc: trim(p.intro).slice(0, 80),
  })).filter((x) => x.id && x.title);
  return { ok: list.length > 0, total: Number(j && j.data && j.data.total) || list.length, list };
}

async function searchQq(cfg, kw, page) {
  const cookie = qqCookie(cfg);
  const j = await getJson(
    'http://c.y.qq.com/soso/fcgi-bin/client_music_search_songlist?'
    + `query=${encodeURIComponent(kw)}&page_no=${page - 1}&num_per_page=${PAGE}`
    + '&format=json&remoteplace=txt.yqq.playlist&flag_qc=0',
    { Referer: 'https://y.qq.com/', ...(cookie ? { Cookie: cookie } : {}) },
  );
  const d = (j && j.data) || {};
  const list = (d.list || []).map((p) => ({
    src: 'qq',
    id: str(p.dissid),
    title: trim(p.dissname),
    cover: https(p.imgurl),
    creator: trim(p.creator && p.creator.name),
    count: Number(p.song_count) || 0,
    playCount: Number(p.listennum) || 0,
    desc: trim(String(p.introduction || '').replace(/&#10;/g, ' ')).slice(0, 80),
  })).filter((x) => x.id && x.title);
  return { ok: list.length > 0, total: Number(d.display_num) || list.length, list };
}

async function searchQishui(cfg, kw, page) {
  const cookie = await qishuiCookie();
  const j = await getJson(
    'https://api.qishui.com/luna/pc/search/playlist?'
    + `q=${encodeURIComponent(kw)}&cursor=${(page - 1) * PAGE}&count=${PAGE}`
    + `&search_id=${encodeURIComponent(randomUUID())}&search_method=input`
    + '&aid=386088&device_platform=web&channel=pc_web',
    { Referer: 'https://music.douyin.com/', ...(cookie ? { Cookie: cookie } : {}) },
  );
  const groups = (j && j.result_groups) || [];
  const g = groups.find((x) => x && x.id === 'playlists') || groups[0] || {};
  const list = (g.data || []).map((it) => {
    const p = (it && it.entity && it.entity.playlist) || (it && it.playlist) || {};
    const stats = p.stats || {};
    return {
      src: 'qishui',
      id: str(p.id),
      title: trim(p.title),
      cover: qishuiCover(p.url_cover),
      creator: trim(p.owner && p.owner.nickname),
      count: Number(p.count_tracks) || 0,
      playCount: Number(stats.count_collected) || 0,
      desc: trim(p.desc).slice(0, 80),
    };
  }).filter((x) => x.id && x.title);
  return { ok: list.length > 0, total: list.length, list };
}

/** 搜索四家：src 为空 / all 时四家并行；单源时只打那一家。 */
export async function searchPlaylists(cfg, { kw = '', src = 'all', page = 1 } = {}) {
  const key = str(kw).trim().slice(0, 60);
  const p = Math.max(1, Number(page) || 1);
  if (!key) return { ok: false, kw: '', page: p, cols: {}, error: '先打歌单关键词' };

  const one = String(src || 'all');
  const specs = {
    netease: searchNetease,
    kugou: searchKugou,
    qq: searchQq,
    qishui: searchQishui,
  };
  const names = one === 'all' || !specs[one] ? Object.keys(specs) : [one];

  const cols = {};
  await Promise.all(names.map(async (name) => {
    try {
      const r = await specs[name](cfg, key, p);
      cols[name] = { ...r, error: '' };
    } catch (e) {
      cols[name] = { ok: false, total: 0, list: [], error: str(e && e.message) || '搜索失败' };
    }
  }));

  for (const name of Object.keys(specs)) {
    if (!cols[name]) cols[name] = { ok: false, total: 0, list: [], error: '' };
  }
  return { ok: true, kw: key, page: p, cols };
}

/* ---------------- 歌单曲目 ---------------- */

const trackCache = new Map();

function rememberTracks(key, value) {
  trackCache.set(key, { at: Date.now(), value });
  if (trackCache.size > TRACK_CACHE_MAX) {
    for (const [k, v] of trackCache) {
      if (Date.now() - v.at > TRACK_TTL) trackCache.delete(k);
    }
    if (trackCache.size > TRACK_CACHE_MAX) {
      const oldest = trackCache.keys().next().value;
      if (oldest) trackCache.delete(oldest);
    }
  }
}

function cachedTracks(key) {
  const hit = trackCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TRACK_TTL) {
    trackCache.delete(key);
    return null;
  }
  return hit.value;
}

function neteaseTrack(it) {
  const fee = Number(it.fee) || 0;
  return {
    src: 'netease',
    name: trim(it.name),
    artist: (it.ar || it.artists || []).map((a) => trim(a && a.name)).filter(Boolean).join(' / '),
    album: trim(it.al && it.al.name),
    duration: Math.round((Number(it.dt || it.duration) || 0) / 1000),
    vip: fee === 1 || fee === 4,
    id: str(it.id),
    cover: https((it.al && it.al.picUrl) || ''),
  };
}

async function tracksNetease(cfg, id) {
  const cookie = await neteaseCookie(cfg);
  const headers = { Referer: 'https://music.163.com/', ...(cookie ? { Cookie: `MUSIC_U=${cookie}` } : {}) };
  const j = await getJson(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}`, headers);
  const pl = (j && j.playlist) || {};
  const ids = (pl.trackIds || []).map((x) => str(x && x.id ? x.id : x)).filter(Boolean);
  if (!ids.length) return { ok: false, error: '这个歌单是空的' };

  /* detail 只回前 10 首，其余必须按 id 批量补。批量接口一次 200 个 id 足够稳。 */
  const byId = new Map();
  for (const x of (pl.tracks || [])) byId.set(str(x.id), neteaseTrack(x));
  const miss = ids.filter((x) => !byId.has(x));
  for (let i = 0; i < miss.length; i += 200) {
    const part = miss.slice(i, i + 200);
    const c = JSON.stringify(part.map((x) => ({ id: x })));
    try {
      const s = await getJson(`https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(c)}`, headers);
      for (const x of (s && s.songs) || []) byId.set(str(x.id), neteaseTrack(x));
    } catch { /* 少几首也不挡整个歌单 */ }
  }
  const list = ids.map((x) => byId.get(x)).filter(Boolean);
  return {
    ok: list.length > 0,
    title: trim(pl.name),
    cover: https(pl.coverImgUrl),
    total: Number(pl.trackCount) || list.length,
    list,
  };
}

function kugouTrack(it) {
  const filename = trim(it.filename);
  const parts = filename.split(' - ');
  const artist = parts.length > 1 ? parts.shift().trim() : trim(it.singername);
  const name = parts.join(' - ').trim() || filename;
  const un = it.trans_param && it.trans_param.union_cover;
  return {
    src: 'kugou',
    name,
    artist,
    album: '',
    duration: Number(it.duration) || 0,
    vip: Number(it.pay_type) === 3 || Number(it.pay_type_320) === 3,
    id: str(it.hash),
    hash: str(it.hash),
    sqHash: str(it.sqhash),
    highHash: str(it['320hash']),
    albumId: str(it.album_id),
    mixSongId: str(it.album_audio_id),
    cover: coverOf(un),
  };
}

async function tracksKugou(cfg, id) {
  const cookie = kugouCookie(cfg);
  const headers = { Referer: 'https://www.kugou.com/', ...(cookie ? { Cookie: cookie } : {}) };
  let page = 1;
  let total = 0;
  let list = [];
  for (; page <= 4; page += 1) {
    const j = await getJson(
      `http://mobilecdn.kugou.com/api/v3/special/song?specialid=${encodeURIComponent(id)}`
      + `&page=${page}&pagesize=300&version=9108&area_code=1`,
      headers,
    );
    const d = (j && j.data) || {};
    total = Number(d.total) || total;
    const part = (d.info || []).map(kugouTrack).filter((x) => x.id && x.name);
    list = list.concat(part);
    if (!part.length || list.length >= total) break;
  }
  return { ok: list.length > 0, title: '', cover: '', total: total || list.length, list };
}

function qqTrack(it) {
  const pay = it.pay || {};
  const albumMid = str(it.albummid);
  return {
    src: 'qq',
    name: trim(it.songname),
    artist: (it.singer || []).map((x) => trim(x && x.name)).filter(Boolean).join(' / '),
    album: trim(it.albumname),
    duration: Number(it.interval) || 0,
    vip: Number(pay.payplay) === 1,
    id: str(it.songid),
    songId: str(it.songid),
    songmid: str(it.songmid),
    mediaMid: str(it.strMediaMid || it.songmid),
    albumMid,
    cover: albumMid ? `https://y.qq.com/music/photo_new/T002R300x300M000${albumMid}.jpg` : '',
  };
}

async function tracksQq(cfg, id) {
  const cookie = qqCookie(cfg);
  const j = await getJson(
    'https://i.y.qq.com/qzone-music/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?'
    + `disstid=${encodeURIComponent(id)}&type=1&json=1&utf8=1&onlysong=0&format=json&g_tk=5381`,
    { Referer: 'https://y.qq.com/', ...(cookie ? { Cookie: cookie } : {}) },
  );
  const cd = ((j && j.cdlist) || [])[0] || {};
  const list = (cd.songlist || []).map(qqTrack).filter((x) => x.songmid && x.name);
  return {
    ok: list.length > 0,
    title: trim(cd.dissname),
    cover: https(cd.logo),
    total: Number(cd.songnum) || list.length,
    list,
  };
}

function qishuiTrack(it) {
  const t = (it && it.entity && it.entity.track_wrapper && it.entity.track_wrapper.track)
    || (it && it.entity && it.entity.track) || (it && it.track) || it;
  const album = (t && t.album) || {};
  const li = (t && t.label_info) || {};
  return {
    src: 'qishui',
    name: trim(t && (t.name || t.title)),
    artist: ((t && (t.artists || t.singer_list || t.author_list)) || [])
      .map((a) => trim(a && (a.name || a.nickname))).filter(Boolean).join(' / '),
    album: trim(album.name || album.title),
    duration: Math.round((Number(t && t.duration) || 0) / 1000),
    vip: li.only_vip_playable === true || Number(li.playable_range) === 2,
    id: str(t && t.id),
    qsId: str(t && t.id),
    cover: qishuiCover(album.url_cover || (t && t.url_cover)),
  };
}

async function tracksQishui(cfg, id) {
  const cookie = await qishuiCookie();
  const headers = { Referer: 'https://music.douyin.com/', ...(cookie ? { Cookie: cookie } : {}) };
  let cursor = '0';
  let list = [];
  let title = '';
  let cover = '';
  let total = 0;
  for (let i = 0; i < 5; i += 1) {
    const j = await getJson(
      'https://api.qishui.com/luna/pc/playlist/detail?'
      + `playlist_id=${encodeURIComponent(id)}&cursor=${encodeURIComponent(cursor)}&cnt=500`
      + '&aid=386088&device_platform=web&channel=pc_web',
      headers,
    );
    const p = (j && j.playlist) || {};
    title = title || trim(p.title);
    cover = cover || qishuiCover(p.url_cover);
    total = Number(p.count_tracks) || total;
    const got = (j && j.media_resources) || [];
    const part = got.map(qishuiTrack).filter((x) => x.id && x.name);
    if (!part.length) break;
    const seen = new Set(list.map((x) => x.id));
    for (const x of part) if (!seen.has(x.id)) { seen.add(x.id); list.push(x); }
    const next = str(j && j.next_cursor);
    if (!next || next === cursor || list.length >= (total || Infinity)) break;
    cursor = next;
  }
  return { ok: list.length > 0, title, cover, total: total || list.length, list };
}

const TRACK_FNS = {
  netease: tracksNetease,
  kugou: tracksKugou,
  qq: tracksQq,
  qishui: tracksQishui,
};

/** 取一个歌单的全部曲目（带 15 分钟缓存，翻来翻去不重复打接口）。 */
export async function playlistTracks(cfg, { src = '', id = '' } = {}) {
  const s = str(src);
  const pid = str(id);
  if (!TRACK_FNS[s]) return { ok: false, error: '未知音源' };
  if (!pid) return { ok: false, error: '缺歌单 id' };
  const key = `${s}:${pid}`;
  const hit = cachedTracks(key);
  if (hit) return { ok: true, ...hit, cached: true };
  try {
    const r = await TRACK_FNS[s](cfg, pid);
    rememberTracks(key, r);
    return { ok: true, src: s, id: pid, ...r };
  } catch (e) {
    return { ok: false, src: s, id: pid, error: str(e && e.message) || '取歌单失败' };
  }
}

/** 给 panel.js 拼点播参数：歌单里的这一首是具体版本，按 ID 直放，不再按歌名搜。 */
export function trackPlayArgs(item, src) {
  const s = str(src || (item && item.src));
  const it = item || {};
  const backend = s === 'qq' ? 'mpv-qq'
    : s === 'kugou' ? 'mpv-kugou'
      : s === 'qishui' ? 'mpv-qishui' : 'mpv-netease';
  return {
    src: s,
    name: str(it.name || it.title),
    title: str(it.name || it.title),
    artist: str(it.artist),
    album: str(it.album),
    duration: Number(it.duration) || 0,
    id: str(it.id),
    hash: str(it.hash),
    sqHash: str(it.sqHash),
    highHash: str(it.highHash),
    albumId: str(it.albumId),
    mixSongId: str(it.mixSongId),
    songId: str(it.songId || it.id),
    songmid: str(it.songmid),
    mediaMid: str(it.mediaMid),
    albumMid: str(it.albumMid),
    qsId: str(it.qsId),
    cover: str(it.cover),
    source: backend,
    forceBackend: backend,
    direct: true,
    localFile: false,
    origin: 'db',
  };
}

/* ---------------- 热门歌单：按会员与登录状态选源 ---------------- */

const HOT_SRC_NAME = { qq: 'QQ 音乐', netease: '网易云', kugou: '酷狗', qishui: '汽水' };
/* 会员优先：QQ 有会员就 QQ 先，其余按网易、酷狗、汽水。 */
const HOT_VIP_ORDER = ['qq', 'netease', 'kugou', 'qishui'];
/* 全都没会员：先在网易、酷狗里比免费曲目，QQ 只做最后兜底；汽水不做免费兜底。 */

function hotQueryOf(q) {
  /* 4.0.33：曲风是一级，经典/最新只是二级。genre.js 里统一认，避免这里再写死「经典→老歌」。
     认不出的主体（吴语、评弹、沪语…）原样当搜索词，不再一律塞回「热门歌曲」。 */
  const label = hotLabel(str(q));
  /* 4.0.33：各平台标题更常用「英文歌」；「英语歌」原词会漏掉一大批大歌单，统一按英文搜。 */
  if (label) return label.replace(/英语歌/g, '英文歌').replace(/英语/g, '英文');
  const raw = str(q).trim().replace(/[。！？!?，,]/g, '').slice(0, 20);
  return raw || '热门歌曲';
}

function hotShuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function hotAccount(cfg, src) {
  try {
    if (src === 'netease') {
      const cookie = await neteaseCookie(cfg);
      return accountOf('netease', cfg, { cookie });
    }
    return accountOf(src, cfg);
  } catch {
    return { login: null, vip: null, endDate: '', src };
  }
}

function hotRanked(list, query) {
  const rule = labelRule(query);
  const raw = str(query);
  const generic = !rule && (raw === '热门歌曲' || raw === '抖音热歌');
  const terms = rule ? rule.terms : generic ? ['热门', '歌曲'] : [raw];
  const need = rule ? rule.need
    : generic ? null
      : new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const avoid = rule ? rule.avoid : null;
  /* 4.0.33：经典/最新只是二级口味，能加分但不作硬门槛；没有带口味的歌单时照样按一级曲风/语言选。 */
  const flavorWant = rule && rule.flavor === '经典' ? /经典|怀旧|金曲|老歌/
    : rule && rule.flavor === '最新' ? /最新|新歌|2026|热播/ : null;
  const score = (p) => {
    const title = str(p && p.title);
    if (need && !need.test(title)) return -1e9;
    const hit = terms.reduce((n, t) => n + (title.includes(t) ? 1 : 0), 0);
    const play = Number(p && p.playCount) || 0;
    const cnt = Number(p && p.count) || 0;
    /* 标题命中优先，其次播放量；播放量取对数，避免一个 10 亿的标题党压掉贴题歌单。 */
    let s = Math.min(hit, 3) * 100 + Math.log10(play + 1) * 3;
    if (flavorWant && flavorWant.test(title)) s += 40;
    /* 4.0.33：歌单太薄（40 多首就自称「经典大全」）不加分；100~150 首给足权重；
       上千首的搬运合集通常杂，压一档，避免把真的精选单挤掉。 */
    s += Math.min(cnt, 150) / 10;
    if (cnt > 800) s -= 250;
    /* 戏曲别被「古风戏曲 / 戏腔流行」冒充；这种降权但仍可用，避免真没货时硬失败。 */
    if (avoid && avoid.test(title)) s -= 60;
    return s;
  };
  return list.slice()
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s > -1e8)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.p);
}

/** 戏曲最容易踩坑：标题写「戏曲」，里面全是古风流行。抽查曲目名/歌手/专辑，
 *  至少三成带戏曲特征才认；不够就换下一张候选，别拿流行歌冒充。 */
const OPERA_TRACK_RE = /剧|戏|腔|唱段|选段|折子|梆子|皮黄|昆曲|京剧|越剧|黄梅|评剧|豫剧|秦腔|川剧|粤剧/;
function looksOpera(list) {
  if (!Array.isArray(list) || !list.length) return false;
  const hit = list.filter((x) => OPERA_TRACK_RE.test(`${str(x && x.name)}${str(x && x.artist)}${str(x && x.album)}`)).length;
  return hit >= Math.max(3, Math.ceil(list.length * 0.3));
}

async function hotCandidate(cfg, src, query) {
  const r = await searchPlaylists(cfg, { kw: query, src, page: 1 });
  const list = (r && r.cols && r.cols[src] && r.cols[src].list) || [];
  const rule = labelRule(query);
  const picks = hotRanked(list, query).slice(0, rule && rule.genre === '戏曲' ? 4 : 1);
  for (const pick of picks) {
    const t = await playlistTracks(cfg, { src, id: pick.id });
    if (!t || !t.ok || !(t.list || []).length) continue;
    if (rule && rule.genre === '戏曲' && !looksOpera(t.list)) continue;
    return {
      src,
      playlist: pick,
      tracks: t.list,
      total: Number(t.total) || Number(pick.count) || t.list.length,
    };
  }
  return null;
}

function hotResult(cand, limit, freeOnly, kw = '', startSong = '') {
  const pool = freeOnly ? cand.tracks.filter((x) => x.vip !== true) : cand.tracks;
  if (!pool.length) return null;
  /* 4.0.38（用户口径）：不传 limit / limit 无效 → 整张歌单全部加进来。 */
  const take = Number(limit) > 0 ? Math.max(1, Math.min(Number(limit), pool.length)) : pool.length;
  const startIdx = startSong ? findTrackIndex(pool, startSong) : -1;
  const startItem = startIdx >= 0 ? pool[startIdx] : null;
  const others = startItem ? pool.filter((_, i) => i !== startIdx) : pool;
  const shuffled = hotShuffle(others);
  const picked = startItem
    ? [startItem].concat(shuffled.slice(0, Math.max(0, take - 1)))
    : shuffled.slice(0, take);
  const rest = startItem ? shuffled.slice(Math.max(0, take - 1)) : shuffled.slice(take);
  return {
    ok: true,
    kw: str(kw),
    src: cand.src,
    srcName: HOT_SRC_NAME[cand.src] || cand.src,
    playlistId: str(cand.playlist.id),
    playlistTitle: str(cand.playlist.title),
    playlistCover: str(cand.playlist.cover),
    playlistCreator: str(cand.playlist.creator),
    playlistCount: Number(cand.playlist.count) || cand.total,
    playCount: Number(cand.playlist.playCount) || 0,
    total: cand.total,
    poolCount: pool.length,
    freeOnly,
    startSong: str(startSong),
    startFound: !startSong || !!startItem,
    startTitle: startItem ? trackNameOf(startItem) : '',
    tracks: cand.tracks,
    songs: picked.map((x) => trackPlayArgs(x, cand.src)),
    rest: rest.map((x) => trackPlayArgs(x, cand.src)),
  };
}

/**
 * 4.0.31（用户口径 2026-12-16）：点名某位歌手的歌，也直接走歌单。
 * 选单规则：标题或创建者必须真的含这位歌手；官方/热门/精选/合集优先，
 * 翻唱/伴奏/DJ/钢琴/铃声这类降权，避免把「XX翻唱合集」当成原唱歌单。
 */
function artistRanked(list, artist) {
  const norm = (s) => str(s).toLowerCase().replace(/[\s·.,，。:：'"“”()（）[\]【】\-_/]/g, '');
  const key = norm(artist);
  if (!key) return [];
  const score = (p) => {
    const title = str(p && p.title);
    const creator = str(p && p.creator);
    const nt = norm(title);
    const nc = norm(creator);
    if (!nt.includes(key) && !nc.includes(key)) return -1e9;
    let n = nt.includes(key) ? 100 : 0;
    if (/官方|艺人精选|云音乐艺人/.test(creator)) n += 25;
    if (/热门|精选|歌曲|合集|大全|经典|全部|无损|专辑|作品|单曲|歌单/.test(title)) n += 12;
    if (/翻唱|cover|伴奏|dj|铃声|钢琴|吉他|纯音乐|remix|改编|教学|片段|试听|播客|电台/i.test(title)) n -= 80;
    if (/live|现场|演唱会/i.test(title)) n -= 20;
    n += Math.log10((Number(p && p.playCount) || 0) + 1) * 4;
    if ((Number(p && p.count) || 0) >= 30) n += 5;
    return n;
  };
  return list.map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s > -1e8)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.p);
}

function artistBestOf(list, artist) {
  return artistRanked(list, artist)[0] || null;
}

/* 「从《告白气球》开始」：在歌单全量曲目里找这首，歌名做宽松比对。 */
const songNorm = (s) => str(s).toLowerCase().replace(/[\s·.,，。:：'"“”()（）[\]【】\-_/]/g, '');
function trackNameOf(x) {
  return str((x && (x.name || x.title)) || '');
}
function findTrackIndex(tracks, want) {
  const key = songNorm(want);
  if (!key || !Array.isArray(tracks)) return -1;
  const names = tracks.map(trackNameOf);
  let idx = names.findIndex((n) => songNorm(n) === key);
  if (idx >= 0) return idx;
  return names.findIndex((n) => {
    const k = songNorm(n);
    return k && (k.includes(key) || key.includes(k));
  });
}

async function artistCandidate(cfg, src, artist, wantSong = '') {
  const r = await searchPlaylists(cfg, { kw: artist, src, page: 1 });
  const list = (r && r.cols && r.cols[src] && r.cols[src].list) || [];
  const ranked = artistRanked(list, artist);
  if (!ranked.length) return null;
  const tries = wantSong ? ranked.slice(0, 4) : ranked.slice(0, 1);
  let fallback = null;
  for (const pick of tries) {
    const t = await playlistTracks(cfg, { src, id: pick.id });
    if (!t || !t.ok || !(t.list || []).length) continue;
    const cand = {
      src,
      playlist: pick,
      tracks: t.list,
      total: Number(t.total) || Number(pick.count) || t.list.length,
    };
    if (!wantSong || findTrackIndex(t.list, wantSong) >= 0) return cand;
    if (!fallback) fallback = cand;
  }
  return fallback;
}

export async function pickArtistPlaylist(cfg, { artist = '', limit = 0, startSong = '', src = '' } = {}) {
  const name = str(artist).trim().slice(0, 20);
  if (!name) return { ok: false, error: '没听清是哪位歌手' };
  /* 4.0.38：默认 0 = 整张歌单全部（不再封顶 300）。 */
  const lim = Number(limit) > 0 ? Math.max(1, Number(limit)) : Infinity;
  const wantSong = str(startSong).trim().slice(0, 40);

  /* 4.0.35：点名音源时只在这家找这位歌手的歌单，不跨源。 */
  if (src) {
    let free = true;
    try {
      const acct = await hotAccount(cfg, src);
      if (acct && acct.login === true && acct.vip === true) free = false;
    } catch { /* 查不到会员就按免费挑 */ }
    const cand = await artistCandidate(cfg, src, name, wantSong);
    if (!cand) return { ok: false, error: `${HOT_SRC_NAME[src] || src}没找到${name}的歌单` };
    const got = hotResult(cand, lim, free, name, wantSong);
    return got || { ok: false, error: `${HOT_SRC_NAME[src] || src}这张歌单没有可播放的曲目` };
  }

  const accts = {};
  for (const src of HOT_VIP_ORDER) accts[src] = await hotAccount(cfg, src);
  const vipSrcs = HOT_VIP_ORDER.filter((src) => accts[src] && accts[src].login === true && accts[src].vip === true);

  for (const src of vipSrcs) {
    const cand = await artistCandidate(cfg, src, name, wantSong);
    if (!cand) continue;
    const got = hotResult(cand, lim, false, name, wantSong);
    if (got) return got;
  }

  let best = null;
  for (const src of ['netease', 'kugou']) {
    const cand = await artistCandidate(cfg, src, name, wantSong);
    if (!cand) continue;
    const freeCount = cand.tracks.filter((x) => x.vip !== true).length;
    if (!freeCount) continue;
    if (!best || freeCount > best.freeCount) best = { cand, freeCount };
  }
  if (!best) {
    const cand = await artistCandidate(cfg, 'qq', name, wantSong);
    if (cand) {
      const freeCount = cand.tracks.filter((x) => x.vip !== true).length;
      if (freeCount) best = { cand, freeCount };
    }
  }
  if (best) return hotResult(best.cand, lim, true, name, wantSong);
  return { ok: false, error: `没找到${name}的歌单` };
}

/**
 * 热门歌单选源与抽样。
 * 规则（用户口径 2026-12-16）：
 *   · 有会员且登录未过期 → 用会员源；QQ 有资格时 QQ 优先。
 *   · 全都没会员 → 只在免费歌里挑，优先免费曲目更多的源（网易/酷狗），QQ 最后。
 *   · 一次默认抽 100 首，随机取，第一首立即起播，其余交给调用方后台入队。
 */
export async function pickHotPlaylist(cfg, { query = '', limit = 0 } = {}) {
  const q = hotQueryOf(query);
  /* 4.0.38：默认 0 = 整张歌单全部（不再封顶 300）。 */
  const lim = Number(limit) > 0 ? Math.max(1, Number(limit)) : Infinity;

  const accts = {};
  for (const src of HOT_VIP_ORDER) accts[src] = await hotAccount(cfg, src);
  const vipSrcs = HOT_VIP_ORDER.filter((src) => accts[src] && accts[src].login === true && accts[src].vip === true);

  for (const src of vipSrcs) {
    const cand = await hotCandidate(cfg, src, q);
    if (!cand) continue;
    const got = hotResult(cand, lim, false, q);
    if (got) return got;
  }

  /* 没会员，或会员源都取不到歌单：先在网易/酷狗里比免费曲目数量，谁多就用谁；两家都凑不出来才看 QQ。 */
  let best = null;
  for (const src of ['netease', 'kugou']) {
    const cand = await hotCandidate(cfg, src, q);
    if (!cand) continue;
    const freeCount = cand.tracks.filter((x) => x.vip !== true).length;
    if (!freeCount) continue;
    if (!best || freeCount > best.freeCount) best = { cand, freeCount };
  }
  if (!best) {
    const cand = await hotCandidate(cfg, 'qq', q);
    if (cand) {
      const freeCount = cand.tracks.filter((x) => x.vip !== true).length;
      if (freeCount) best = { cand, freeCount };
    }
  }
  if (best) return hotResult(best.cand, lim, true, q);

  return { ok: false, error: '这几个源都没取到可播放的免费歌单' };
}

/**
 * 4.0.33：大模型只标了「要一批歌」，主体词可能是曲风（戏曲）、方言（吴语、评弹）、
 * 也可能是歌手。这里做第二级分派：
 *   · 已登记的曲风 → 走曲风歌单；
 *   · 没登记的主体 → 先按歌手找歌单（找得到说明确实有这张单），找不到再按这个词搜歌单；
 *   · 带「从某首开始」时只对歌手生效，曲风歌单不硬拆。
 */
/** 指定音源挑热门歌单（4.0.34 补充）：QQ 登录失效/整张放不出来时，按用户口径直接换酷狗，
 *  酷狗也不行再换网易云。会员有效就用整张，没有会员才只在免费曲目里抽。 */
export async function pickSrcPlaylist(cfg, { query = '', src = '', limit = 0, freeOnly = null } = {}) {
  const s = str(src);
  if (!s) return { ok: false, error: '没给音源' };
  const q = hotQueryOf(query);
  const cand = await hotCandidate(cfg, s, q);
  if (!cand) return { ok: false, error: `${HOT_SRC_NAME[s] || s}没找到合适的歌单` };
  let free = freeOnly === null || freeOnly === undefined
    ? true
    : freeOnly !== false;
  if (freeOnly === null || freeOnly === undefined) {
    try {
      const acct = await hotAccount(cfg, s);
      if (acct && acct.login === true && acct.vip === true) free = false;
    } catch { /* 查不到会员就按免费挑，至少不会全落 VIP */ }
  }
  const got = hotResult(cand, Number(limit) > 0 ? Math.max(1, Number(limit)) : Infinity, free, q);
  return got || { ok: false, error: `${HOT_SRC_NAME[s] || s}这张歌单没有可播放的曲目` };
}

export async function pickSubjectPlaylist(cfg, { subject = '', flavor = '', start = '', src = '' } = {}) {
  const s = str(subject).trim().slice(0, 20);
  if (!s) return { ok: false, error: '没听清想听哪一类' };
  const g = genreOf(s);
  if (g) {
    const query = flavor ? (hotLabel(`${flavor}${s}`) || s) : s;
    return src
      ? pickSrcPlaylist(cfg, { query, src })
      : pickHotPlaylist(cfg, { query });
  }
  try {
    const ar = await pickArtistPlaylist(cfg, { artist: s, startSong: start, src });
    if (ar && ar.ok) return ar;
  } catch { /* 不是歌手就往下走 */ }
  return src
    ? pickSrcPlaylist(cfg, { query: s, src })
    : pickHotPlaylist(cfg, { query: s });
}

/** AI 播完歌单后，把「搜什么 + 四家结果 + 已打开歌单 + 曲目」写进歌单页快照，
 *  让页面下次轮询时直接切到这次的选择，不再停留在上一次的搜索词。 */
export async function savePickPage(cfg, got) {
  const pick = got && got.ok ? got : null;
  if (!pick) return null;
  const kw = str(pick.kw).trim().slice(0, 60);
  const opened = {
    src: pick.src,
    id: pick.playlistId,
    title: pick.playlistTitle,
    creator: pick.playlistCreator,
    cover: pick.playlistCover,
    count: Number(pick.playlistCount) || Number(pick.total) || 0,
  };
  const tracks = {
    ok: true,
    title: pick.playlistTitle,
    cover: pick.playlistCover,
    total: Number(pick.total) || Number(pick.playlistCount) || 0,
    list: Array.isArray(pick.tracks) ? pick.tracks : [],
  };
  let cols = null;
  if (kw) {
    try {
      const r = await searchPlaylists(cfg, { kw, src: 'all', page: 1 });
      cols = (r && r.cols) || {};
    } catch { cols = null; }
  }
  const patch = { kw: kw || pick.playlistTitle, opened, tracks };
  if (cols) patch.cols = cols;
  try {
    return savePlaylistPage(patch);
  } catch {
    return null;
  }
}
