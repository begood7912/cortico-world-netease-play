/**
 * 起播前「本源 ID 核名 + 回填」（4.0.41，用户口径 2026-12-25）。
 *
 * 一条链路，四家同一套：
 *   ① 判源（sourceid 的闸1 已做完，这里的 source 就是判出来的那一家）；
 *   ② 拿本源的这个 ID 去问本源「你是哪首歌」——名字对，直接取链；
 *   ③ 名字不对 / 没有 ID → 回填：先查本地曲库，命中就用；没命中再上网同源搜一次，
 *      搜到就顺手把这条补进曲库；
 *   ④ 回填结果交给调用方继续取链。
 *
 * 为什么不再做「播后核对」：MPV 除了 QQ 都不给 ID3 标签，歌名歌手本来就是我们自己回填的，
 * 播后拿它比等于自己证自己，只剩时长一条。判错的唯一可靠时机是**播前**——
 * 拿 ID 问本源拿到的是独立信息，便宜且准确。
 *
 * 超时策略：核名最多等 2 秒（PROBE_BUDGET_MS），没回来就按原 ID 直接播 ——
 * 宁可多放一次对的，也不许点歌卡在这里。
 */
import { neteaseMetaById, neteaseResolve, kugouMeta, kugouResolve, strictPair } from './playlink.js';
import { qqMeta, qqSearch } from './qqpanel.js';
import { getTrackByName, putTrack } from './trackdb.js';
import { fits } from './sourceid.js';

const str = (v) => String(v == null ? '' : v).trim();
const PROBE_BUDGET_MS = 2000;

/** 归一：去版本括号、空白、常见分隔符、大小写。 */
const loose = (v) => str(v).toLowerCase()
  .replace(/[（(][^)）]*[)）]/g, '')
  .replace(/[\s\-_·,.，。、/／&'"]/g, '');

/** 歌名同首判定：归一后相等或互相包含（「消愁」vs「消愁 (Live)」算同一首）。 */
export function nameMatches(want, got) {
  const a = loose(want);
  const b = loose(got);
  if (!a || !b) return true;
  return a === b || a.includes(b) || b.includes(a);
}

/** 歌手判定：多人串按分隔符拆开逐个比，有一对得上就算。 */
export function artistMatches(want, got) {
  const parts = (v) => loose(v).split(/[、/／&,，]/).filter(Boolean);
  const A = parts(want);
  const B = parts(got);
  if (!A.length || !B.length) return true;
  return A.some((x) => B.some((y) => x === y || x.includes(y) || y.includes(x)));
}

/** 给一个 promise 加预算，超了就当没结果（返回 null）。 */
async function withBudget(p, ms) {
  let timer = null;
  const budget = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(300, Number(ms) || PROBE_BUDGET_MS));
    if (timer.unref) timer.unref();
  });
  try { return await Promise.race([p, budget]); } finally { if (timer) clearTimeout(timer); }
}

/** 本源主键（形状已由闸1 净化过）。 */
export function primaryOf(source, keys = {}) {
  const src = str(source);
  if (src === 'kugou') return str(keys.hash) || str(keys.mixSongId) || str(keys.id);
  if (src === 'qq') return str(keys.songmid) || str(keys.id);
  return str(keys.id);
}

/**
 * 按 ID 问本源「这是哪首歌」。统一返回 { ok, title, artist, durationMs, missing, error }。
 * 只有「接口明确说查无此 ID」才算 missing；超时/报错一律当「核不了」，调用方保留原 ID。
 */
export async function probeById(cfg, source, keys = {}, timeoutMs = 3000) {
  const src = str(source);
  const id = str(keys.id);
  const hash = str(keys.hash).toUpperCase();
  const songmid = str(keys.songmid);
  const mixSongId = str(keys.mixSongId);
  try {
    if (src === 'netease') {
      if (!fits('netease', id)) return { ok: false, error: '不是网易云 ID' };
      const m = await neteaseMetaById(id, timeoutMs);
      if (!m) return { ok: false, error: '无返回' };
      if (m.missing) return { ok: false, missing: true, error: '网易云查无此 ID' };
      return {
        ok: true, title: str(m.name), artist: str(m.artist), durationMs: Number(m.duration) * 1000,
        /* 4.0.41：这源对这首歌没有播放权（st=-200）—— ID 是对的，但注定取不到链。 */
        noCopy: m.noCopy === true,
      };
    }
    if (src === 'kugou') {
      if (!hash && !mixSongId) return { ok: false, error: '缺酷狗 hash / MixSongID' };
      const m = await kugouMeta(cfg, { hash, mixSongId, albumId: str(keys.albumId) }, timeoutMs);
      if (!m || !m.ok) return { ok: false, missing: !!(m && m.missing), error: str(m && m.error) || '酷狗详情无数据' };
      return { ok: true, title: str(m.title), artist: str(m.artist), durationMs: Number(m.durationMs) || 0 };
    }
    if (src === 'qq') {
      if (!songmid) return { ok: false, error: '缺 QQ songmid' };
      const m = await qqMeta(songmid, timeoutMs);
      /* 4.0.41：QQ 明确说查无此 songmid（code 400）时透传 missing，让上层清 ID 再回填；
         其它错误（网络/未登录）不算查无，保留原 ID。 */
      if (!m || !m.ok) return { ok: false, missing: !!(m && m.missing), error: str(m && m.error) || 'QQ 详情无数据' };
      return { ok: true, title: str(m.title), artist: str(m.artist), durationMs: Number(m.durationMs) || 0 };
    }
    if (src === 'qishui') {
      if (!fits('qishui', id)) return { ok: false, error: '不是汽水 ID' };
      const { trackDetail } = await import('./qishui.js');
      const d = await trackDetail(id);
      if (!d || !str(d.name)) return { ok: false, missing: true, error: '汽水详情无数据' };
      return { ok: true, title: str(d.name), artist: str(d.artist), durationMs: Number(d.duration) * 1000 };
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 120) };
  }
  return { ok: false, error: `未知音源 ${src}` };
}

/** 同一个源里按「歌名 + 歌手」上网找一条；名字必须对得上才收。 */
async function pickByName(cfg, src, want = {}, timeoutMs = 4000) {
  const name = str(want.title);
  const artist = str(want.artist);
  if (!name) return null;
  try {
    if (src === 'netease') {
      const r = await neteaseResolve({ name, artist }, timeoutMs);
      if (!r || !r.ok || !fits('netease', str(r.id))) return null;
      if (!nameMatches(name, str(r.name))) return null;
      return {
        ok: true, id: str(r.id), title: str(r.name) || name, artist: str(r.artist) || artist,
        durationMs: Number(r.duration) * 1000,
      };
    }
    if (src === 'kugou') {
      const r = await kugouResolve(name, artist);
      if (!r || !r.ok || (!str(r.hash) && !str(r.mixSongId))) return null;
      if (!nameMatches(name, str(r.name))) return null;
      return {
        ok: true, hash: str(r.hash).toUpperCase(), mixSongId: str(r.mixSongId),
        title: str(r.name) || name, artist: str(r.artist) || artist, durationMs: Number(r.duration) * 1000,
      };
    }
    if (src === 'qq') {
      const hit = await qqSearch(`${name} ${artist}`.trim(), {
        pagesize: 10, uin: cfg && cfg.qqUin, keyst: cfg && cfg.qqKeyst,
      });
      const list = (hit && hit.list) || [];
      const cand = list.filter((x) => strictPair(x.name, x.singer, name, artist));
      if (!cand.length) return null;
      const one = cand[0];
      return {
        ok: true, songmid: str(one.songmid), title: str(one.name) || name,
        artist: str(one.singer) || artist, durationMs: Number(one.duration) * 1000,
      };
    }
    if (src === 'qishui') {
      const { qishuiResolve } = await import('./playlink.js');
      const r = await qishuiResolve({ name, artist }, timeoutMs);
      if (!r || !r.ok || !fits('qishui', str(r.id))) return null;
      if (!nameMatches(name, str(r.name))) return null;
      return { ok: true, id: str(r.id), title: str(r.name) || name, artist: str(r.artist) || artist, durationMs: 0 };
    }
  } catch { /* 搜不到就当没有，调用方按老路径试 */ }
  return null;
}

/**
 * 起播前总收口：核名 → 不对就回填（库 → 网，搜到补库）。
 *
 * keys 必须已经过 sourceid 的闸1（形状净化），这里只管身份。
 * 返回 { id, hash, songmid, mixSongId, title, artist, durationMs, primary, via, mismatch }
 *   via: ''（原 ID 就是对的）/ 'db'（库里找回）/ 'web'（网上搜到并补了库）
 *   mismatch: 原 ID 指向的不是这首歌时，记下它实际是谁（只用于日志）
 */
export async function settleSourceKey(cfg, source, keys = {}, want = {}, opts = {}) {
  const src = str(source);
  let id = str(keys.id);
  let hash = str(keys.hash).toUpperCase();
  let songmid = str(keys.songmid);
  let mixSongId = str(keys.mixSongId);
  const wantTitle = str(want.title);
  const wantArtist = str(want.artist);
  let title = wantTitle;
  let artist = wantArtist;
  let durationMs = Number(want.durationMs) || 0;
  let via = '';
  let mismatch = null;
  /* 'copyright' = ID 与歌名都对，但本源明确标记这一源没有播放权（网易云 st=-200）。 */
  let blocked = '';

  const has = () => !!primaryOf(src, { id, hash, songmid, mixSongId });
  /* 进来时本源到底有没有 ID。没有 ID 的（AI 按名字点歌）只查库、不在这儿上网搜 ——
     下面各源分支本来就要搜一次，这里再搜一遍就是双倍网络请求（用户要求省资源）。 */
  const hadId = has();

  /* ② 核名：ID 在就先问本源这是哪首歌 */
  if (has() && wantTitle) {
    const probe = await withBudget(
      probeById(cfg, src, { id, hash, songmid, mixSongId, albumId: keys.albumId }, Number(opts.timeoutMs) || 3000),
      Number(opts.budgetMs) || PROBE_BUDGET_MS,
    );
    if (probe && probe.missing) {
      /* 本源明确说「查无此 ID」＝ 这个 ID 指的不是任何一首歌，必须丢。
         只有超时/网络错才保留原 ID 先播（见下面那段），两者不能混。 */
      mismatch = { id: primaryOf(src, { id, hash, songmid, mixSongId }), title: '', artist: '', missing: true };
      id = ''; hash = ''; songmid = ''; mixSongId = '';
    } else if (probe && probe.ok && str(probe.title)) {
      if (!nameMatches(wantTitle, probe.title)) {
        mismatch = { id: primaryOf(src, { id, hash, songmid, mixSongId }), title: probe.title, artist: probe.artist };
        id = ''; hash = ''; songmid = ''; mixSongId = '';
      } else {
        /* 名字对上了，顺手用本源回的歌手/时长补全（歌手只补空的，绝不覆盖记录自己的） */
        if (!artist && str(probe.artist)) artist = str(probe.artist);
        if (!durationMs && Number(probe.durationMs) > 0) durationMs = Number(probe.durationMs);
        /* 4.0.41（用户口径 2026-12-25）：ID 对、名字也对，但本源标记「这源没有这首歌的版权」
           （网易云 st=-200，《晴天》就是这种）→ 不是错 ID，不能清、不能回填，
           直接告诉调用方「这一源放不了」，连取链都别去试。 */
        if (probe.noCopy) blocked = 'copyright';
      }
    }
  }

  /* ③-a 回填第一档：本地曲库按名找 */
  if (!has() && wantTitle) {
    let rec = null;
    try { rec = getTrackByName(src, wantTitle, wantArtist); } catch { rec = null; }
    if (rec) {
      const recId = str(rec.id);
      const recHash = str(rec.hash).toUpperCase();
      const recMid = str(rec.songmid);
      const recMix = str(rec.mixSongId) || (src === 'kugou' ? recId : '');
      const usable = src === 'kugou'
        ? (fits('kugou', recHash) || fits('kugou', recMix))
        : (src === 'qq' ? fits('qq', recMid) || fits('qq', recId) : fits(src, recId));
      if (usable) {
        id = fits(src, recId) ? recId : '';
        hash = fits('kugou', recHash) ? recHash : '';
        songmid = fits('qq', recMid) ? recMid : '';
        mixSongId = fits('kugou', recMix) ? recMix : '';
        if (str(rec.artist)) artist = artist || str(rec.artist);
        if (Number(rec.durationMs) > 0 && !durationMs) durationMs = Number(rec.durationMs);
        via = 'db';
      }
    }
  }

  /* ③-b 回填第二档：网上同源搜一次，搜到就补库。只有「本来有 ID 但被否掉」才搜 ——
     本来就没 ID 的交给各源分支自己去搜，避免同一首歌搜两遍。 */
  if (!has() && wantTitle && (hadId || opts.webSearchWhenNoId === true)) {
    const hit = await withBudget(
      pickByName(cfg, src, { title: wantTitle, artist: wantArtist }, Number(opts.timeoutMs) || 4000),
      Number(opts.searchBudgetMs) || 5000,
    );
    if (hit && hit.ok) {
      id = str(hit.id) || id;
      hash = str(hit.hash).toUpperCase() || hash;
      songmid = str(hit.songmid) || songmid;
      mixSongId = str(hit.mixSongId) || mixSongId;
      if (str(hit.title)) title = str(hit.title);
      if (str(hit.artist)) artist = str(hit.artist);
      if (Number(hit.durationMs) > 0) durationMs = Number(hit.durationMs);
      via = 'web';
      try { putTrack({ source: src, id, hash, songmid, mixSongId, title, artist, durationMs }); } catch { /* 补库失败不影响播放 */ }
    }
  }

  return {
    id, hash, songmid, mixSongId, title, artist, durationMs, via, mismatch, blocked,
    primary: primaryOf(src, { id, hash, songmid, mixSongId }),
  };
}
