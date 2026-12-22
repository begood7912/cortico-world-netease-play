/**
 * 0.2.87（用户口径）：面板「音乐搜索」页的后端。
 *
 * 一次搜索三家并行：网易云 / 酷狗 / QQ 音乐，各出一栏。
 *   · 搜歌名：栏内按「完全一致 → 开头一致 → 包含 → 其他」四档重排（表 3）。
 *   · 搜歌手：歌名档全落空、歌手命中多时切到歌手模式 —— 他的歌排前，合唱次之，
 *     歌名里恰好含这个词的排第三，其余排最后并淡化（表 8）。
 * 排序只影响先后、不删结果：冷门版本常出现在最后一档。
 *
 * 直放在这一页是「点哪栏用哪栏」，ID 全部原样带回前端（网易云 id / 酷狗 hash 三档 /
 * QQ songmid+mediaMid），点击时按 ID 指定后端播，完全不经过模糊匹配 —— 不会串歌。
 */

import { neteaseSearch, neteaseCoverUrls } from './neteasepanel.js';
import { kugouSearch } from './kugoupanel.js';
import { qqSearch } from './qqpanel.js';
import { qishuiSearch } from './qishui.js';

const PAGE = 60;  // 三栏各自内部滚动（4.0.0），一屏放不下就往下滚，所以一次多取一些
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const norm = (s) => str(s).toLowerCase()
  .replace(/（/g, '(').replace(/）/g, ')')
  .replace(/\s+/g, '')
  .trim();

/** 歌手串拆开：网易云给「A / B」，酷狗/QQ 可能给「A、B」或「A & B」。 */
const artistList = (s) => str(s).split(/[\/、,&]/).map((x) => norm(x)).filter(Boolean);

/**
 * 相关度档位（1 最高、4 最低）。
 * title 模式：歌名完全一致 1 / 开头一致 2 / 含关键词 3 / 其余 4。
 * artist 模式：第一歌手就是他 1 / 参与合唱 2 / 歌名含关键词 3 / 其余 4。
 */
function tierOf(item, key, mode) {
  const k = norm(key);
  if (!k) return 4;
  const title = norm(item.name);
  /* 网易云给 artist，酷狗/QQ 给 singer —— 少读一处，歌手模式整栏都会掉到最后一档。 */
  const ars = artistList(item.artist || item.singer);
  if (mode === 'artist') {
    if (ars[0] === k) return 1;
    if (ars.some((a) => a === k) || ars.some((a) => a.includes(k))) return 2;
    if (title.includes(k)) return 3;
    return 4;
  }
  if (title === k) return 1;
  if (title.startsWith(k)) return 2;
  if (title.includes(k)) return 3;
  return 4;
}

/** 去重：同名同歌手同时长只留一条（网易云歌手页会有重复版本）。 */
function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const it of list) {
    const k = `${norm(it.name)}|${norm(it.artist)}|${Number(it.duration) || 0}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  return out;
}

function sortByRelevance(list, key, mode) {
  return dedupe(list.map((it) => ({ ...it, rel: tierOf(it, key, mode) })))
    .map((it, i) => ({ it, i }))
    .sort((a, b) => (a.it.rel - b.it.rel) || (a.i - b.i))
    .map((x) => x.it);
}

/** 网易云：先按歌手搜到 id，再拉他的歌（关键词搜歌手会把合唱、翻唱混一屏）。 */
async function neteaseArtistSongs(keyword, page) {
  const kw = str(keyword).trim().slice(0, 40);
  const pick = await fetch(`https://music.163.com/api/search/get?s=${encodeURIComponent(kw)}&type=100&limit=5`, {
    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
    signal: AbortSignal.timeout(8000),
  });
  if (!pick.ok) throw new Error(`歌手搜索 HTTP ${pick.status}`);
  const pj = await pick.json();
  const artists = (pj && pj.result && pj.result.artists) || [];
  if (!artists.length) throw new Error('网易云没有这位歌手');
  const want = norm(kw);
  const hit = artists.find((a) => norm(a.name) === want) || artists[0];
  const off = (Math.max(1, Number(page) || 1) - 1) * PAGE;
  const r = await fetch(`https://music.163.com/api/v1/artist/songs?id=${hit.id}&limit=${PAGE}&offset=${off}&order=hot`, {
    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`歌手歌单 HTTP ${r.status}`);
  const j = await r.json();
  const songs = Array.isArray(j.songs) ? j.songs : [];
  const list = songs.map((it) => {
    const fee = Number(it.fee) || 0;
    return {
      name: str(it.name),
      artist: (it.artists || []).map((a) => str(a.name)).filter(Boolean).join(' / '),
      album: str(it.album && it.album.name),
      duration: Math.round((Number(it.duration) || 0) / 1000),
      vip: fee === 1 || fee === 4,
      id: str(it.id),
      artistId: str(hit.id),
    };
  });
  /* 歌手页的封面：同样一次批量详情把 picUrl 补上（不补的话「搜歌手」整栏没图） */
  try {
    const pic = await neteaseCoverUrls(list.map((x) => x.id));
    for (const x of list) if (pic[x.id]) x.cover = pic[x.id];
  } catch { /* 图不是必需品 */ }
  return { ok: true, total: Number(j.total) || list.length, list, artistName: str(hit.name), artistId: str(hit.id) };
}

const NET_FIELDS = (it) => ({ id: str(it.id), cover: str(it.cover) });
const KG_FIELDS = (it) => ({
  hash: str(it.hash), sqHash: str(it.sqHash), highHash: str(it.highHash),
  albumId: str(it.albumId), mixSongId: str(it.mixSongId),
  cover: str(it.cover),
  /* 2026-12-11：酷狗搜索结果带语种（国语/粤语/英语/日语…），一路带到列表与选播里，
     这样才能「搜粤语歌」并只留粤语那几条。 */
  ...(it.lang ? { lang: str(it.lang) } : {}),
});
const QS_FIELDS = (it) => ({
  id: str(it.id),
  qsId: str(it.qsId || it.id),
  cover: str(it.cover),
});
const QQ_FIELDS = (it) => ({
  songmid: str(it.songmid), mediaMid: str(it.mediaMid), songid: str(it.songid),
  albumMid: str(it.albumMid),
  /* QQ 没有现成封面地址，按专辑 mid 拼（实测 300×300 直接回 jpg，14~45KB） */
  cover: str(it.cover) || (it.albumMid ? `https://y.qq.com/music/photo_new/T002R300x300M000${it.albumMid}.jpg` : ''),
});

function tidy(list, key, mode, fields, vipOf, dropUnrelated = false) {
  let rows = sortByRelevance(list, key, mode);
  /* 4.0.30（用户口径）：QQ 的检索会把「相关但不同名」的歌排在后面（搜《月照入心头》
     后面全是《孤城》）。这一栏只留歌名/歌手真对得上的，一条都不剩时再退回原样，
     宁可少显示，也不要让整栏看着像搜错了。 */
  if (dropUnrelated) {
    const hit = rows.filter((it) => (Number(it.rel) || 4) < 4);
    if (hit.length) rows = hit;
  }
  return rows.map((it) => ({
    name: str(it.name),
    artist: str(it.artist || it.singer),
    album: str(it.album),
    duration: Number(it.duration) || 0,
    /* 三家的付费标记不是同一套数：网易云 1/4、酷狗 3、QQ pay_play。这里按来源判，
       不再拿一张通用表套三家（那正是酷狗/QQ 以前都不亮的原因）。 */
    vip: Boolean(it.vip) || Boolean(vipOf && vipOf(it)),
    rel: Number(it.rel) || 4,
    /* 搜歌手时把合唱单独标出来：他的歌排前，但不装作是他一个人唱的。 */
    chorus: mode === 'artist' && artistList(it.artist || it.singer).length > 1,
    ...fields(it),
  }));
}

/* 每家的「要不要会员」各认各的字段：
   网易云 fee 1=会员 / 4=付费专辑（8 是免费低音质，不算）；酷狗 PayType 3=付费；QQ pay_play=1。 */
const VIP_NET = (it) => {
  const f = Number(it.fee) || 0;
  return f === 1 || f === 4;
};
const VIP_KG = (it) => Number(it.fee) === 3;
const VIP_QQ = (it) => it.needPay === true || Number(it.payplay) === 1;
const VIP_QS = (it) => it.vip === true;

/**
 * 三家并行搜。
 * @returns {{ok:boolean, kw:string, page:number, mode:'title'|'artist', cols:object}}
 */
export async function searchAll(cfg, { kw = '', page = 1, capMs = 0 } = {}) {
  const key = str(kw).trim().slice(0, 60);
  const p = Math.max(1, Number(page) || 1);
  if (!key) return { ok: false, kw: '', page: p, mode: 'title', error: '先打歌名或歌手名', cols: {} };

  const grab = async (fn, tag, extra) => {
    try {
      const r = await fn(key, { page: p, pagesize: PAGE, ...(extra || {}) });
      const list = Array.isArray(r && r.list) ? r.list : [];
      return { tag, ok: true, total: Number(r && r.total) || list.length, list, error: list.length ? '' : '没搜到' };
    } catch (e) {
      return { tag, ok: false, total: 0, list: [], error: str(e && e.message) || '搜索失败' };
    }
  };

  /* 4.0.38（用户口径 2026-12-22）：点歌挑版四源最多等 1 秒——哪个源（通常汽水，0.9s 左右）
     超过 1 秒还没回来就不等了，先拿已有结果挑版；但**已回来的源全都空**（比如这首歌只在汽水有，
     或者刚封顶时汽水还没吐数据）时不能就此收手，要继续等剩下的源真正回来，免得因为封顶反而搜不到。
     搜索页不传 capMs，行为不变（由各源自己的 AbortSignal 8 秒兜底）。 */
  const jobs = [
    ['netease', () => grab(neteaseSearch, 'netease')],
    ['kugou', () => grab(kugouSearch, 'kugou')],
    /* 0.2.89：QQ 搜索改成必须带登录凭据（musicu.fcg），不带只能拿到空列表或旧接口 500。 */
    ['qq', () => grab(qqSearch, 'qq', { uin: cfg && cfg.qqUin, keyst: cfg && cfg.qqKeyst })],
    ['qishui', () => grab(qishuiSearch, 'qishui')],
  ];
  const got = new Map();
  const emptyOf = (tag) => ({ tag, ok: false, total: 0, list: [], error: '超时没回来' });
  const runs = jobs.map(([tag, run]) => Promise.resolve()
    .then(run)
    .then((v) => { got.set(tag, v); return v; })
    .catch(() => { const v = { tag, ok: false, total: 0, list: [], error: '搜索失败' }; got.set(tag, v); return v; }));
  if (capMs > 0) {
    /* 计时起点是「第一个源出结果」，不是发请求那一刻（用户口径 2026-12-22 补充）：
       高峰期网速慢时四源都可能要等到 8 秒，这时候不该把 1 秒算在等待前面白跑掉。
       所以先等第一个源回来 → 从那刻起再给 1 秒 → 到点有结果就走，没结果就接着等剩下的。 */
    if (runs.length) await Promise.race(runs);
    let timer = null;
    const soft = new Promise((res) => { timer = setTimeout(res, capMs); if (timer.unref) timer.unref(); });
    await Promise.race([Promise.all(runs), soft]);
    if (timer) clearTimeout(timer);
    const hit = [...got.values()].some((v) => v.list && v.list.length);
    if (!hit && got.size < jobs.length) await Promise.all(runs);
  } else {
    await Promise.all(runs);
  }
  const ne0 = got.get('netease') || emptyOf('netease');
  const kg0 = got.get('kugou') || emptyOf('kugou');
  const qq0 = got.get('qq') || emptyOf('qq');
  const qs0 = got.get('qishui') || emptyOf('qishui');

  /* 搜的是歌手还是歌名：把「歌名里含这个词」和「歌手名里含这个词」比一下。
     搜歌名时标题命中占多数；搜歌手时几乎每条的歌手都命中、标题基本不含词。 */
  const all = [...(ne0.list || []), ...(kg0.list || []), ...(qq0.list || []), ...(qs0.list || [])];
  let titleHit = 0;
  let artistHit = 0;
  for (const it of all) {
    if (norm(it.name).includes(norm(key))) titleHit += 1;
    if (artistList(it.artist || it.singer).some((a) => a.includes(norm(key)))) artistHit += 1;
  }
  const mode = (artistHit >= 3 && artistHit > titleHit) ? 'artist' : 'title';

  let ne = ne0;
  if (mode === 'artist') {
    try {
      ne = await neteaseArtistSongs(key, p);
    } catch (e) {
      ne = { ok: false, total: 0, list: [], error: str(e && e.message) || '网易云歌手搜索失败' };
    }
  }

  return {
    ok: true,
    kw: key,
    page: p,
    mode,
    cols: {
      netease: {
        ok: ne.ok && Boolean((ne.list || []).length),
        total: Number(ne.total) || 0,
        error: ne.error || '',
        artistName: ne.artistName || '',
        list: tidy(ne.list || [], key, mode, NET_FIELDS, VIP_NET),
      },
      kugou: {
        ok: kg0.ok && Boolean((kg0.list || []).length),
        total: Number(kg0.total) || 0,
        error: kg0.error || '',
        list: tidy(kg0.list || [], key, mode, KG_FIELDS, VIP_KG),
      },
      qishui: {
        ok: qs0.ok && Boolean((qs0.list || []).length),
        total: Number(qs0.total) || 0,
        error: qs0.error || '',
        list: tidy(qs0.list || [], key, mode, QS_FIELDS, VIP_QS),
      },
      qq: {
        ok: qq0.ok && Boolean((qq0.list || []).length),
        total: Number(qq0.total) || 0,
        error: qq0.error || '',
        list: tidy(qq0.list || [], key, mode, QQ_FIELDS, VIP_QQ, true),
      },
    },
  };
}

/**
 * 0.2.90（用户口径「哪边出了结果直接显示，不等其他的」）：按单家搜一栏。
 * 前端三家各发一次，谁先回来谁先画；模式（歌名 / 歌手）由这一栏自己的 20 条自判 ——
 * 以前要等三家凑齐再统计，慢的那家一卡整页都空着。
 */
export async function searchOne(cfg, { kw = '', page = 1, src = '' } = {}) {
  const key = str(kw).trim().slice(0, 60);
  const p = Math.max(1, Number(page) || 1);
  if (!key) return { ok: false, kw: '', page: p, src, mode: 'title', error: '先打歌名或歌手名' };
  const spec = {
    netease: { fn: neteaseSearch, fields: NET_FIELDS, vip: VIP_NET, extra: null },
    kugou: { fn: kugouSearch, fields: KG_FIELDS, vip: VIP_KG, extra: null },
    qq: {
      fn: qqSearch, fields: QQ_FIELDS, vip: VIP_QQ,
      extra: { uin: cfg && cfg.qqUin, keyst: cfg && cfg.qqKeyst },
    },
    qishui: { fn: qishuiSearch, fields: QS_FIELDS, vip: VIP_QS, extra: null },
  }[src];
  if (!spec) return { ok: false, kw: key, page: p, src, mode: 'title', error: '未知来源' };

  let raw;
  try {
    raw = await spec.fn(key, { page: p, pagesize: PAGE, ...(spec.extra || {}) });
  } catch (e) {
    return {
      ok: true, kw: key, page: p, src, mode: 'title',
      col: { ok: false, total: 0, error: str(e && e.message) || '搜索失败', list: [] },
    };
  }
  const list = Array.isArray(raw && raw.list) ? raw.list : [];
  let mode = modeOfList(list, key);
  let got = raw;
  if (src === 'netease' && mode === 'artist') {
    try { got = await neteaseArtistSongs(key, p); } catch { /* 取不到就用关键词那批，别把整栏弄空 */ }
  }
  const rows = Array.isArray(got && got.list) ? got.list : list;
  return {
    ok: true,
    kw: key,
    page: p,
    src,
    mode,
    artistName: str(got && got.artistName),
    col: {
      ok: Boolean(rows.length),
      total: Number(got && got.total) || rows.length,
      error: rows.length ? '' : '没搜到',
      artistName: str(got && got.artistName),
      list: tidy(rows, key, mode, spec.fields, spec.vip, src === 'qq'),
    },
  };
}

/** 单栏自判：标题命中和歌手命中比一下（同一套口径，只是样本换成这一栏自己的 20 条）。 */
function modeOfList(list, key) {
  const k = norm(key);
  let titleHit = 0;
  let artistHit = 0;
  for (const it of list) {
    if (norm(it.name).includes(k)) titleHit += 1;
    if (artistList(it.artist || it.singer).some((a) => a.includes(k))) artistHit += 1;
  }
  return (artistHit >= 3 && artistHit > titleHit) ? 'artist' : 'title';
}

/* ---------------- 搜索历史（最多 10 个，最近的排最左） ---------------- */

export const HISTORY_MAX = 10;

export function historyOf(cfg) {
  const raw = cfg && Array.isArray(cfg.searchHistory) ? cfg.searchHistory : [];
  return raw.map((x) => str(x).trim()).filter(Boolean).slice(0, HISTORY_MAX);
}

export function pushHistory(cfg, kw, persist) {
  const word = str(kw).trim().slice(0, 60);
  if (!word) return historyOf(cfg);
  const next = [word, ...historyOf(cfg).filter((x) => x !== word)].slice(0, HISTORY_MAX);
  if (typeof persist === 'function') {
    try { persist({ searchHistory: next }); } catch { /* 存不下也不挡这次搜索 */ }
  }
  if (cfg && typeof cfg === 'object') cfg.searchHistory = next;
  return next;
}

export function clearHistory(cfg, persist) {
  if (typeof persist === 'function') {
    try { persist({ searchHistory: [] }); } catch { /* 同上 */ }
  }
  if (cfg && typeof cfg === 'object') cfg.searchHistory = [];
  return [];
}


