/**
 * 酷狗歌词（0.1.48）—— 卡②/卡③ 跟当前音源走。
 *
 * 酷狗公开歌词接口，不需要客户端、登录或 token：
 *   search   https://lyrics.kugou.com/search?ver=1&client=pc&keyword=...&hash=...&duration=...
 *   download https://lyrics.kugou.com/download?ver=1&client=pc&id=...&accesskey=...&fmt=lrc&charset=utf8
 *
 * 实测要点：
 *   - search 只带 keyword / keyword+duration 都是 0 条，必须带 32 位 hash；
 *   - download 的 content 是 base64，解出来是带 [mm:ss.xx] 的 LRC；
 *   - 卡② 要 timed，这里直接解析时间轴。
 */
import { kugouResolve } from './playlink.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const str = (v) => String(v == null ? '' : v).trim();
const norm = (s) => str(s).toLowerCase().replace(/\s+/g, '');

/** 歌词里的元信息行：只剥头尾，正文里带冒号的歌词不误伤。 */
const META = /^(作词|作曲|编曲|制作人|和声|吉他|贝斯|鼓|键盘|弦乐|混音|母带|录音|监制|出品|统筹|企划|发行|词|曲|演唱|原唱|OP|SP)\s*[:：]/;
const META_EN = /^[A-Za-z][A-Za-z0-9 .&/()\-]{0,40}\s*[:：]/;
const CJK = /[\u4e00-\u9fa5]/;

function isMeta(t) {
  return META.test(t) || META_EN.test(t) || /ISRC/i.test(t)
    || (!CJK.test(t) && /(mixed|arrang|produc|record|written|compos|engineer|master|guitar|vocal|lyricist)/i.test(t));
}

function clean(raw, title = '', artist = '') {
  const seen = new Set();
  const lines = [];
  for (const line of str(raw).split(/\r?\n/)) {
    const t = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!t || /^[\d:.\-\s]+$/.test(t)) continue;
    if (isMeta(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    lines.push(t);
  }
  // 第一行常是「歌手 - 歌名」的标题，不是歌词。
  if (lines.length && /[-–—]/.test(lines[0])) {
    const n = norm(lines[0]);
    if ((title && n.includes(norm(title))) || (artist && n.includes(norm(artist)))) lines.shift();
  }
  while (lines.length && isMeta(lines[0])) lines.shift();
  while (lines.length && isMeta(lines[lines.length - 1])) lines.pop();
  let text = lines.join('\n');
  if (text.length > 1600) text = `${text.slice(0, 1600)}…`;
  return { text, lines: lines.length };
}

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

function parseTimed(raw, title = '', artist = '') {
  const rows = [];
  for (const line of str(raw).split(/\r?\n/)) {
    const stamps = [...line.matchAll(STAMP)];
    if (!stamps.length) continue;
    const t = line.replace(STAMP, '').trim();
    if (!t || /^[\d:.\-\s]+$/.test(t) || isMeta(t) || t.length > 40) continue;
    if (/[-–—]/.test(t)) {
      const n = norm(t);
      if ((title && n.includes(norm(title))) || (artist && n.includes(norm(artist)))) continue;
    }
    for (const m of stamps) {
      const ms = m[3] ? Number(`0.${String(m[3]).padEnd(3, '0')}`) : 0;
      const sec = Number(m[1]) * 60 + Number(m[2]) + ms;
      rows.push({ t: Math.round(sec * 10) / 10, text: t });
    }
  }
  rows.sort((a, b) => a.t - b.t);
  return rows.slice(0, 200);
}

function pickCandidate(j, title, artist) {
  const list = Array.isArray(j && j.candidates) ? j.candidates : [];
  if (!list.length) return null;
  const exact = list.find((c) => norm(c.song) === norm(title)
    && (!artist || norm(c.singer).includes(norm(artist))));
  // 没有完全对得上的就退第一条；酷狗这里返回的通常就是同名歌曲的官方词。
  return exact || list[0];
}

/**
 * 取酷狗歌词。hash 可由 MPV 队列直接给；没有就按歌名+歌手搜一次补 hash。
 * 返回 { ok, text, lines, timed, songId, name, artist, source:'kugou', error }
 */
export async function readKgLyric({ title, artist, hash = '' } = {}) {
  const t = str(title);
  const a = str(artist);
  if (!t) return { ok: false, error: '没给歌名', source: 'kugou' };

  let h = /^[0-9A-Fa-f]{32}$/.test(str(hash)) ? str(hash).toUpperCase() : '';
  let dur = 0;
  if (!h) {
    const hit = await kugouResolve(t, a);
    if (!hit || !hit.ok || !hit.hash) {
      return { ok: false, error: (hit && hit.error) || '酷狗搜不到这首歌的 hash', source: 'kugou' };
    }
    h = hit.hash;
    dur = Number(hit.duration) || 0;
  }

  const q = `https://lyrics.kugou.com/search?ver=1&client=pc&keyword=${encodeURIComponent(`${t} ${a}`.trim())}`
    + `&hash=${encodeURIComponent(h)}${dur ? `&duration=${Math.round(dur * 1000)}` : ''}`;
  let j;
  try {
    const r = await fetch(q, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) });
    if (!r.ok) return { ok: false, error: `酷狗歌词搜索 HTTP ${r.status}`, source: 'kugou' };
    j = await r.json();
  } catch (e) {
    return { ok: false, error: `酷狗歌词搜索失败：${String((e && e.message) || e)}`, source: 'kugou' };
  }
  const cand = pickCandidate(j, t, a);
  if (!cand) return { ok: false, error: '酷狗没有这首歌的歌词', source: 'kugou' };

  const u = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(cand.id)}`
    + `&accesskey=${encodeURIComponent(cand.accesskey)}&fmt=lrc&charset=utf8`;
  let content = '';
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) });
    if (!r.ok) return { ok: false, error: `酷狗歌词下载 HTTP ${r.status}`, source: 'kugou' };
    const jj = await r.json();
    content = Buffer.from(str(jj && jj.content), 'base64').toString('utf8').replace(/^\uFEFF/, '');
  } catch (e) {
    return { ok: false, error: `酷狗歌词下载失败：${String((e && e.message) || e)}`, source: 'kugou' };
  }

  const { text, lines } = clean(content, t, a);
  if (!lines) return { ok: false, error: '酷狗这首歌没有歌词（纯音乐或版权受限）', source: 'kugou' };
  return {
    ok: true,
    text,
    lines,
    timed: parseTimed(content, t, a),
    songId: str(cand.id),
    name: str(cand.song || t),
    artist: str(cand.singer || a),
    source: 'kugou',
  };
}
