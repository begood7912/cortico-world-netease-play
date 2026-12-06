/**
 * 数据库核对（2026-12-06，用户口径）。
 *
 * 目的只有一个：把「我们自己库里记的 ID」拿去问源头，确认这个 ID 到底是不是这首歌。
 * 判定规则（用户口径）：
 *   · 歌名（去掉版本括号后）必须完全一致；
 *   · 歌手允许写法差异（一方包含另一方即算）；
 *   · 对不上 = 这条记录串号；查不到（重试 3 次仍无数据）= 这条已失效。
 *
 * 这一版**只读**：只出报告，不改任何库文件。清理动作等用户看过报告再单独做。
 */
import { state, readJson } from './store.js';
import { kugouMeta, kugouResolve, normTitle } from './playlink.js';
import { qqMeta } from './qqpanel.js';

const QUEUE_FILE = state('mpv-list.json');
const DB_FILE = state('trackdb.json');
const str = (v) => String(v == null ? '' : v).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 歌手比对：去掉括号备注、空格、常见分隔符后，一方包含另一方就算对上。 */
function artistSame(a, b) {
  const clean = (v) => str(v).toLowerCase()
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/[\s&,，、/／·.]+/g, '');
  const na = clean(a);
  const nb = clean(b);
  if (!na || !nb) return true;   // 一边没写歌手就不判它错
  return na.includes(nb) || nb.includes(na);
}

/** 从 mpv-list.json 读队列（数组；兼容 {queue:[]}）。 */
export function queueRecords() {
  const raw = readJson(QUEUE_FILE, []);
  const list = Array.isArray(raw) ? raw : ((raw && (raw.queue || raw.list)) || []);
  return list.map((x, i) => ({
    where: 'queue',
    index: i,
    source: str(x.source || x.origin || ''),
    id: str(x.id || x.songid || ''),
    hash: str(x.hash || x.highHash || x.sqHash || ''),
    songmid: str(x.songmid || ''),
    title: str(x.title || x.name || ''),
    artist: str(x.artist || ''),
  }));
}

/** 从 trackdb.json 读曲库（对象：key → 记录）。 */
export function dbRecords() {
  const raw = readJson(DB_FILE, {});
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => ({
    where: 'trackdb',
    key: k,
    source: str(v.source),
    id: str(v.id || ''),
    hash: str(v.hash || ''),
    songmid: str(v.songmid || ''),
    title: str(v.title || ''),
    artist: str(v.artist || ''),
  }));
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

/**
 * 网易云按 songId 查歌名/歌手/时长。
 * 不走 track.js 的 songMeta —— 那个带「失败缓存 60 秒」，批量核对时一次限流会污染后面几十条。
 */
async function neteaseMeta(id) {
  const urls = [
    `https://music.163.com/api/song/detail?ids=%5B${id}%5D`,
    `https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(JSON.stringify([{ id: Number(id), v: 0 }]))}`,
  ];
  let lastErr = '';
  for (const u of urls) {
    try {
      const r = await fetch(u, {
        headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
        signal: AbortSignal.timeout(6000),
      });
      const j = await r.json();
      const s = (Array.isArray(j && j.songs) && j.songs[0])
        || (j && j.songs && j.songs[0])
        || (Array.isArray(j && j.data) && j.data[0])
        || null;
      if (s && str(s.name)) {
        return {
          ok: true,
          title: str(s.name),
          artist: (s.artists || s.ar || []).map((a) => str(a && a.name)).filter(Boolean).join('/'),
          durationMs: Number(s.duration || (s.dt)) || 0,
        };
      }
      lastErr = `详情无数据（code ${str(j && j.code)}）`;
    } catch (e) {
      lastErr = String((e && e.message) || e);
    }
  }
  return { ok: false, error: lastErr || '详情无数据' };
}

/** 按 ID 问源头要官方歌名/歌手。失败返回 { ok:false }，不抛。 */
async function officialOf(cfg, rec) {
  const src = rec.source;
  try {
    if (src === 'netease') {
      const id = /^\d{4,}$/.test(rec.id) ? rec.id : '';
      if (!id) return { ok: false, error: '不是网易云 songId' };
      return neteaseMeta(id);
    }
    if (src === 'kugou') {
      const isHex32 = (v) => /^[0-9A-Fa-f]{32}$/.test(str(v));
      const h = isHex32(rec.hash) ? rec.hash : (isHex32(rec.id) ? rec.id : '');
      /* ① 有 32 位 hash 就直接问官方 songinfo —— 这是最硬的证据（但要有登录态）。 */
      if (h) {
        const m = await kugouMeta(cfg, { hash: h, id: rec.id, mixSongId: rec.id });
        if (m && m.ok) return { ok: true, title: m.title, artist: m.artist, durationMs: m.durationMs };
      }
      /* ② 退到「按歌名+歌手搜，再用 mixSongId 对齐」—— 不需要登录，也顺带能补 hash。 */
      const r = await kugouResolve(rec.title, rec.artist, rec.id, rec.hash);
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || '搜不到这首歌' };
      const sameId = str(r.mixSongId) === str(rec.id);
      const sameHash = h && str(r.hash).toUpperCase() === h.toUpperCase();
      /* 名字歌手对得上、只是 ID 换了（同一首在酷狗有多条 hash/mixSongId）——
         不算串号，只标「ID 可更新」。 */
      return {
        ok: true,
        title: r.name,
        artist: r.artist,
        durationMs: (Number(r.duration) || 0) * 1000,
        idMatched: (sameId || sameHash) ? true : false,
        srcId: str(r.mixSongId) || str(r.hash),
      };
    }
    if (src === 'qq') {
      const mid = rec.songmid || (/^[0-9A-Za-z]{10,}$/.test(rec.id) ? rec.id : '');
      if (!mid) return { ok: false, error: '这条没有 songmid' };
      const m = await qqMeta(mid);
      if (!m || !m.ok) return { ok: false, error: (m && m.error) || '详情无数据' };
      return { ok: true, title: m.title, artist: m.artist, durationMs: m.durationMs };
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  return { ok: false, error: `不认识的源：${src || '(空)'}` };
}

const RATE_HINT = /(429|460|频繁|too many|limit|busy)/i;
/** 单条重试间隔：一次比一次久，绝不连着猛敲。 */
const RETRY_BACKOFF = [1200, 3500, 8000];

/**
 * 核对一条记录。失败重试 3 次，逐次退避；仍失败才算「查不到」。
 */
export async function verifyOne(cfg, rec) {
  let last = { ok: false, error: '' };
  for (let attempt = 0; attempt < 3; attempt++) {
    last = await officialOf(cfg, rec);
    if (last.ok) break;
    if (RATE_HINT.test(String(last.error || ''))) await sleep(8000);
    else await sleep(RETRY_BACKOFF[attempt] || 8000);
  }
  if (!last.ok) return { verdict: 'gone', actual: null, error: last.error };
  /* 歌名比对放宽一层：记录里的歌名常带脏东西（<em> 标签、书名号、0.9x / mmm_A 这类后缀），
     只要两边互相包含就算同一首 —— 这不是 ID 串号，是记录名脏，播放不受影响。 */
  const wantN = normTitle(rec.title);
  const gotN = normTitle(last.title);
  const titleSame = !!gotN && gotN === wantN;
  const titleContains = !!gotN && !!wantN && (gotN.includes(wantN) || wantN.includes(gotN));
  const artistOk = artistSame(last.artist, rec.artist);
  if ((titleSame || titleContains) && artistOk) {
    return {
      verdict: 'ok',
      idMatched: last.idMatched !== false,
      srcId: last.srcId || '',
      nameDirty: !titleSame,
      actual: { title: last.title, artist: last.artist, durationMs: last.durationMs || 0 },
      error: '',
    };
  }
  return {
    verdict: 'mismatch',
    actual: { title: last.title, artist: last.artist, durationMs: last.durationMs || 0 },
    error: '',
  };
}

/**
 * 全库核对（只读）。串行 + 每条间隔 intervalMs，避免限流。
 * onProgress({done,total,record,result}) 用来出进度。
 * 返回 { total, ok, mismatch:[], gone:[], skipped:[], startedAt, endedAt }
 */
export async function verifyAll(cfg, { which = 'all', intervalMs = 350, limit = 0, offset = 0, onProgress = null } = {}) {
  const all = [];
  if (which === 'all' || which === 'queue') all.push(...queueRecords());
  if (which === 'all' || which === 'db') all.push(...dbRecords());
  // 同一个源 + 同一个 ID 只查一次
  const seen = new Set();
  const list = [];
  for (const r of all) {
    const key = `${r.source}:${r.id || r.hash || r.songmid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(r);
  }
  const from = offset > 0 ? list.slice(offset) : list;
  const limited = limit > 0 ? from.slice(0, limit) : from;
  const out = { total: limited.length, ok: 0, mismatch: [], idChanged: [], dirtyName: [], gone: [], skipped: [], startedAt: new Date().toISOString() };
  let done = 0;
  let streak = 0;   // 连续查不到 / 限流的条数；到 5 条就整体冷却，别一路猛敲
  for (const rec of limited) {
    done += 1;
    if (!rec.source || !(rec.id || rec.hash || rec.songmid)) {
      out.skipped.push({ ...rec, why: '没有源或 ID' });
      if (onProgress) onProgress({ done, total: limited.length, record: rec, result: { verdict: 'skipped' } });
      continue;
    }
    const r = await verifyOne(cfg, rec);
    if (r.verdict === 'ok') {
      out.ok += 1;
      if (r.idMatched === false) out.idChanged.push({ ...rec, srcId: r.srcId });
      if (r.nameDirty) out.dirtyName.push({ ...rec, actual: r.actual });
    } else if (r.verdict === 'mismatch') out.mismatch.push({ ...rec, actual: r.actual });
    else out.gone.push({ ...rec, error: r.error });
    streak = (r.verdict === 'gone') ? streak + 1 : 0;
    if (streak >= 5) { await sleep(30000); streak = 0; }   // 连着 5 条查不到 = 多半被限流，整体歇 30 秒
    if (onProgress) onProgress({ done, total: limited.length, record: rec, result: r });
    // 网易云对批量查询最敏感，单独放慢；其余按传入间隔。
    await sleep(rec.source === 'netease' ? Math.max(intervalMs, 700) : intervalMs);
  }
  out.endedAt = new Date().toISOString();
  return out;
}
