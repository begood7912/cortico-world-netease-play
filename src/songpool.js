/**
 * 候选池（0.1.38）——「今天听点什么」和「按天气听点什么」共用这一份，
 * 规则只写一遍，两个入口不许再各写各的。
 *
 * 用户口径（2026-11-29 口述，逐字落）：
 *   ① 每日推荐 30 首**全部必进**，不是随机抽、也不是每次优先挑它；
 *   ② 剩下 (300 - 30) = 270 首按勾选的榜**均分**（1 榜 270、2 榜各 135、3 榜各 90…），
 *      某榜不够就从别的榜续，凑不满就有多少算多少；
 *   ③ 榜单跟着**当前选的客户端**走：选酷狗就用酷狗榜，选网易云就用网易云榜，不写死；
 *     酷狗没有「每日推荐」这种接口 → 300 全按榜均分。
 *   ④ 每日推荐只有网易云客户端有登录态；MPV 模式不启动客户端，直接跳过，不硬等 CDP。
 *     网易云榜单本身已改走公开网络接口，客户端/MPV 都能取。
 *
 * 口径解释一下「不优先每日推荐」：它只是固定坐在池子里，挑歌时从整池随机/打分，
 * 不对这 30 首加权，也不会每次都先抽它。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { payloadOf, msgOf, parseLastJson, logParseFail, runProc } from './proc.js';
import { cachePath } from './store.js';
import { ensureChart, chartSongs, chartSourceOf } from './chart.js';
import { playerNeeds } from './playerpanel.js';

export const DAILY_TAKE = 30;
export const POOL_CAP = 300;
const DAILY_FILE = cachePath('daily.json');
const DAILY_TTL_MS = 3 * 60 * 60 * 1000;

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 子进程取每日推荐。外壳（20 秒 / 末行 JSON / 失败留现场）在 proc.js 的 `netease.daily`。 */
async function runDaily(cdpPort) {
  const payload = payloadOf({ cdpPort: Number(cdpPort) || 9229 });
  const msg = msgOf('daily');
  const r = await runProc('daily', { payload, cdpPort });
  if (r.spawnError) return { ok: false, error: `${msg.spawn}：${r.spawnError}` };
  if (r.timedOut) return { ok: false, error: msg.timeout };
  const j = parseLastJson(r.out);
  if (!j) logParseFail('netease.daily', r);
  return j || { ok: false, error: msg.parse };
}

/** 同步读缓存的每日推荐（面板用，不能等）。 */
export function peekDaily() {
  const c = readJson(DAILY_FILE);
  if (!c) return null;
  if (Date.now() - (c.at || 0) > DAILY_TTL_MS) return null;
  return c;
}

export async function ensureDaily(cfg) {
  const hit = peekDaily();
  if (hit && hit.ok) return hit;
  const r = await runDaily(cfg && cfg.cdpPort);
  // 取不到就用旧的那份（客户端没开时唯一还能算歌的办法）
  if (!r.ok) {
    const old = readJson(DAILY_FILE);
    if (old && old.ok && Array.isArray(old.songs) && old.songs.length) {
      return { ...old, stale: true, staleMs: Date.now() - (old.at || 0), error: String(r.error || '') };
    }
  }
  const rec = {
    at: Date.now(),
    ok: !!r.ok,
    songs: Array.isArray(r.songs) ? r.songs : [],
    error: String(r.error || ''),
  };
  try {
    writeFileSync(DAILY_FILE, JSON.stringify(rec), 'utf8');
  } catch { /* 写不了不影响本次 */ }
  return rec;
}

const keyOf = (title, artist) => `${String(title || '').trim()}|${String(artist || '').trim()}`.toLowerCase();

/** 打乱顺序，但不丢任何一首 —— 每日推荐 30 仍全在池里，只是不再固定坐最前面。 */
function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * 建池。返回 { ok, source, songs, dailyCount, chartCount, chartIds, error }。
 * 不做「避让/已听过」的过滤 —— 那是两个调用方各自的口径，放在这里会把天气和推荐搞混。
 */
export async function buildPool(cfg, { cap = POOL_CAP, wantDaily = true } = {}) {
  const needs = playerNeeds(cfg);
  const source = chartSourceOf(cfg);
  const limit = Math.max(1, Number(cap) || POOL_CAP);
  const chart = await ensureChart(cfg).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));

  // ① 每日推荐（只有网易云客户端有登录态；MPV 模式不启动客户端，直接跳过）
  //    用户口径：用网易云客户端时生效，用 MPV 时不生效。跳过也能避免白等 20 秒 CDP。
  let dailySongs = [];
  let dailyErr = '';
  let dailyAt = 0;
  if (wantDaily && source === 'netease' && needs.needsNeteaseClient) {
    try {
      const d = await ensureDaily(cfg);
      dailyAt = Number(d && d.at) || 0;
      if (d && d.ok && Array.isArray(d.songs)) dailySongs = d.songs.slice(0, DAILY_TAKE);
      else dailyErr = String((d && d.error) || '');
    } catch (e) { dailyErr = String((e && e.message) || e); }
  }

  const seen = new Set();
  const out = [];
  const push = (s, from) => {
    if (!s || !s.name) return;
    const k = keyOf(s.name, s.artist);
    const idk = s.id ? `id:${s.id}` : '';
    if (seen.has(k) || (idk && seen.has(idk))) return;
    seen.add(k);
    if (idk) seen.add(idk);
    out.push({
      name: String(s.name),
      artist: String(s.artist || ''),
      album: String(s.album || ''),
      id: String(s.id || ''),
      hash: String(s.hash || ''),
      albumId: String(s.albumId || ''),
      mixSongId: String(s.mixSongId || ''),
      durMs: Number(s.durMs) || 0,
      rank: Number(s.rank) || 0,
      rankOf: Number(s.rankOf) || 0,
      source,                       // 这条候选是哪个音源给的（网易云 / 酷狗）
      from: String(from || s.from || ''),
    });
  };

  for (const s of dailySongs) push(s, 'daily');

  // ② 剩下的名额按榜均分（1 榜就整榜，N 榜就 cap/N）
  const remain = Math.max(0, limit - out.length);
  if (remain > 0) {
    for (const s of chartSongs(chart, remain)) push(s, s.from || 'chart');
  }

  // ③ 打乱：用户口径「随机抽」—— 每日推荐 30 不再固定坐最前面，
  //    但整池容量和 daily 30 的入选数量不变（先 push 完再洗）。
  shuffleInPlace(out);

  return {
    ok: out.length > 0,
    source,
    songs: out,
    dailyCount: out.filter((s) => s.from === 'daily').length,
    chartCount: out.filter((s) => s.from !== 'daily').length,
    chartIds: (chart && chart.ids) || [],
    charts: (chart && Array.isArray(chart.charts)) ? chart.charts : [],
    at: Number(chart && chart.at) || 0,
    dailyAt: dailyAt,
    error: [(!chart || !chart.ok) ? String((chart && chart.error) || '榜单没取到') : '', dailyErr].filter(Boolean).join(' / '),
  };
}
