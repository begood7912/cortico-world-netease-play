/**
 * 取一首歌的歌词正文（给「此刻」页第一张卡用）。
 *
 * 为什么不在这个进程里直接联网：cookie 里的 MUSIC_U 是 HttpOnly，
 * 只有 CDP 的 Network.getCookies 能读到，而 CDP 要 WebSocket —— 宿主是 Electron，
 * 它的 Node 不一定有全局 WebSocket。所以按 fastplay 的老办法：spawn 一个
 * `D:\Dev\node\node.exe` 去跑 `py\lyric.js`，用它拿 cookie、搜歌、取歌词。
 *
 * 缓存放在 data\lyrics\（一首一个文件，取一次就留着，见 lyricstore.js）。
 */
import { runProc, payloadOf, parseLastJson, logParseFail, msgOf } from './proc.js';
// 0.1.48：卡②/③ 歌词跟当前播放器音源走；酷狗只走酷狗，不回退网易云。
import { readKgLyric } from './kugoulyric.js';
// 0.2.71：QQ 同理 —— QQ 的歌只走 QQ 歌词（songmid 由 MPV 队列或搜索给）。
import { readQQLyric } from './qqlyric.js';
// 4.0.39：汽水歌词（逐字 krc + 单独的译文 LRC）
import { readQsLyric } from './qishui.js';
import { playerNeeds } from './playerpanel.js';
import { current as mpvCurrent } from './mpvio.js';
import { DATA_DIR } from './store.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// 4.0.20（用户口径）：歌词单独一个缓存夹，一首一个文件，取一次就留着。
import { getCached, putCached, migrateLegacy } from './lyricstore.js';

/* 老的单文件缓存（data\lyric-cache.json）在第一次用到歌词时搬到 data\lyrics\，
   之后就不再读它了。搬完改名 .bak-migrated，想回退还有一遍。 */
let migrated = false;
function ensureMigrated(cfg) {
  if (migrated) return;
  migrated = true;
  try { migrateLegacy(cfg); } catch { /* 搬家失败就当没缓存，重新取就是 */ }
}

/** 同步读缓存（面板渲染要的是同步值）。没缓存返回 null。 */export function peekLyric(title, artist, source = 'netease', cfg = null) {
  ensureMigrated(cfg);
  return getCached(source, title, artist, cfg);
}

/* 4.0.21（用户报障「网易云这边不显示歌词」）：根因是网易云取词链第一步就去 CDP 抠 MUSIC_U，
   MPV·网易云 播放时客户端根本没开（9229 没监听），于是整条链断在「取 cookie 失败」。
   这里直接把 data\netease-session.json 里现成的 MUSIC_U 透给脚本，客户端开不开都不影响取词；
   队列里已有网易云 id 时再直接按 id 取词，省掉「按歌名搜第一条」的贴错风险。 */
const SESSION_FILE = process.env.NETEASE_SESSION_FILE || join(DATA_DIR, 'netease-session.json');
function sessionMusicU() {
  try {
    const j = JSON.parse(readFileSync(SESSION_FILE, 'utf8').replace(/^\uFEFF/, ''));
    return String((j && j.musicU) || '');
  } catch {
    return '';
  }
}

/* ---------- 4.0.39 双语：译文 LRC 贴到每一行 ----------
   网易云 tlyric / QQ trans / 汽水 translations.cn 都是 LRC；酷狗是 KRC 里按行号对齐的
   纯文本（kugoulyric.js 自己贴好 tr 再回来）。这里统一做「按时间就近挂 tr」。 */
const TR_STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

export function transRows(raw) {
  const rows = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const stamps = [...line.matchAll(TR_STAMP)];
    if (!stamps.length) continue;
    const text = line.replace(TR_STAMP, '').trim();
    if (!text) continue;
    for (const m of stamps) {
      const ms = m[3] ? Number(`0.${String(m[3]).padEnd(3, '0')}`) : 0;
      rows.push({ t: Number(m[1]) * 60 + Number(m[2]) + ms, text });
    }
  }
  rows.sort((a, b) => a.t - b.t);
  return rows;
}

/** 把译文按时间贴到 timed 的每一行（row.tr）；查不到对应译文就不加这行。 */
export function attachTrans(timed, raw) {
  if (!Array.isArray(timed) || !timed.length) return timed;
  const tr = transRows(raw);
  if (!tr.length) return timed;
  for (const row of timed) {
    const t = Number(row.t) || 0;
    let best = null; let bestD = Infinity;
    for (const x of tr) { const d = Math.abs(x.t - t); if (d < bestD) { bestD = d; best = x; } }
    if (best && bestD <= 1.2 && best.text !== String(row.text || '').trim()) row.tr = best.text;
  }
  return timed;
}

/**
 * 取歌词。先看缓存，否则跑一次脚本。 *
 * `wantTimed`：卡② 要引用「播放到 60 秒时正在唱的那一句」，必须带时间轴。
 * 早先的缓存只有正文（cache 里 29452 字节那批），拿来定位不了，所以这种老记录要重取一次。
 */
export async function readLyric({ title, artist, cdpPort, wantTimed = false, source = '', cfg = null, hash = '', songmid = '', songId = '' } = {}) {
  const needs = cfg ? playerNeeds(cfg) : null;
  let src = String(source || (needs && needs.source) || 'netease');
  /* 0.2.71：MPV 一条队列里能混三家的歌，歌词得跟**正在放的这一首**走。
     调用方没显式指定 source 时，先看 mpvio 落盘的那一格。 */
  if (!source && needs && needs.backend === 'mpv') {
    const curSrc = String(((mpvCurrent() || {}).source) || '').trim().toLowerCase();
    if (curSrc === 'qq' || curSrc === 'kugou' || curSrc === 'netease') src = curSrc;
  }
  const kgHash = strHash(hash) || (
    src === 'kugou' && needs && needs.backend === 'mpv'
      ? strHash(mpvCurrent() && mpvCurrent().hash)
      : ''
  );
  /* 0.2.71：QQ 取词要 songmid。优先用调用方给的，其次 MPV 队列里那一格
     （mpvio 的 listEntry 已经把 songmid 透传下来了），都没有就让搜索兜底。 */
  const qqMid = String(songmid || '').trim() || (
    src === 'qq' && needs && needs.backend === 'mpv'
      ? String((mpvCurrent() || {}).songmid || '')
      : ''
  );
  /* 网易云同理：MPV 队列里带着 songId，直接按 id 取词，不再按歌名搜。
     但必须先核对「队列里正在放的那首」跟要取词的这首是同一条 —— 调用方给的
     可能是画面上的另一首（或队列刚跳下一首），拿错 id 就会把别人的歌词贴过来。 */
  const wantId = String(songId || '').trim();
  let neId = '';
  if (/^\d{4,}$/.test(wantId)) {
    neId = wantId;
  } else if (src === 'netease') {
    const cur = mpvCurrent() || {};
    const n = (s) => String(s || '').replace(/\s/g, '').toLowerCase();
    const same = n(cur.title) && n(cur.title) === n(title);
    const sameArtist = !String(cur.artist || '').trim() || !String(artist || '').trim()
      || n(cur.artist).includes(n(artist)) || n(artist).includes(n(cur.artist));
    if (same && sameArtist) neId = String(cur.id || '').trim();
  }

  const hit = peekLyric(title, artist, src, cfg);
  if (hit && (!wantTimed || (Array.isArray(hit.timed) && hit.timed.length > 0))) {
    return hit;
  }

  // 0.1.48（用户口径）：酷狗音源只走酷狗歌词；搜不到就空着，不拿网易云兜底。
  if (src === 'kugou') {
    const kg = await readKgLyric({ title, artist, hash: kgHash });
    if (kg && kg.ok && kg.text) { attachTrans(kg.timed, kg.trans); putCached(src, title, artist, kg, cfg); }
    return kg || { ok: false, error: '酷狗歌词没返回' };
  }

  /* 0.2.71：QQ 音源走 QQ 歌词 —— 匿名接口，songmid 直接取，不拿网易云兜底
     （同名另一首的歌词贴过来比没有更糟）。 */
  if (src === 'qq') {
    const qq = await readQQLyric({ title, artist, songmid: qqMid });
    if (qq && qq.ok && qq.text) { attachTrans(qq.timed, qq.trans); putCached(src, title, artist, qq, cfg); }
    return qq || { ok: false, error: 'QQ 音乐歌词没返回' };
  }

  /* 4.0.39：汽水音源走汽水歌词（track_v2 里 lyric.content 是 krc 逐字，
     lyric.translations.cn 是现成的中文 LRC）；没有再退回网易云搜同名。 */
  if (src === 'qishui') {
    const qsId = String(songId || '').trim() || String(((mpvCurrent() || {}).id) || '').trim();
    if (qsId) {
      try {
        const qs = await readQsLyric(qsId);
        if (qs && qs.ok && qs.text) { attachTrans(qs.timed, qs.trans); putCached(src, title, artist, qs, cfg); return qs; }
      } catch { /* 退回网易云 */ }
    }
  }

  // 外壳（18 秒 / NCM_CDP_PORT / 末行 JSON / 失败留现场）在 proc.js 的 `netease.lyric`
  const payload = payloadOf({
    title: String(title || ''),
    artist: String(artist || ''),
    cdpPort: Number(cdpPort) || 9229,
    musicU: sessionMusicU(),
    songId: String(neId || ''),
  });
  const msg = msgOf('lyric');
  const r = await runProc('lyric', { payload, cdpPort });

  let data;
  if (r.spawnError) data = { ok: false, error: `${msg.spawn}：${r.spawnError}` };
  else if (r.timedOut) data = { ok: false, error: msg.timeout };
  else {
    data = parseLastJson(r.out);
    if (!data) {
      logParseFail('netease.lyric', r);
      data = { ok: false, error: msg.parse };
    }
  }

  if (data && data.ok && data.text) {
    data.source = 'netease';
    // 4.0.39 双语：网易云的 tlyric（整段 LRC）按时间贴到每一行
    attachTrans(data.timed, data.trans);
    putCached('netease', title, artist, data, cfg);
  }
  return data || { ok: false, error: '没返回' };
}

function strHash(v) {
  const h = String(v == null ? '' : v).trim();
  return /^[0-9A-Fa-f]{32}$/.test(h) ? h.toUpperCase() : '';
}
