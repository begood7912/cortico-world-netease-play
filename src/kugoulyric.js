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
import { inflateSync } from 'node:zlib';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const str = (v) => String(v == null ? '' : v).trim();
const norm = (s) => str(s).toLowerCase().replace(/\s+/g, '');

/** 歌词里的元信息行：只剥头尾，正文里带冒号的歌词不误伤。 */
const META = /^(作词|作曲|编曲|制作人|和声|合声|吉他|贝斯|鼓|键盘|弦乐|混音|母带|录音|监制|出品|统筹|企划|发行|词|曲|演唱|原唱|OP|SP)(编写|助理|制作|演奏|录音|混音|工程|总监|指导|设计|校对)?\s*[:：]/;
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

  // 4.0.39 双语：先走 KRC（同一个 download 接口换 fmt=krc，译文就藏在里面），解不开再退回 LRC
  const krcRows = await kgKrcTimed(cand, t, a);
  if (krcRows) {
    return {
      ok: true,
      text: krcRows.map((x) => x.text).join('\n'),
      lines: krcRows.length,
      timed: krcRows,
      trans: '',
      songId: str(cand.id),
      name: str(cand.song || t),
      artist: str(cand.singer || a),
      source: 'kugou',
    };
  }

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

/* ---------- 4.0.39 双语：酷狗 KRC（译文在文件尾 [language:] 的 base64 JSON 里） ---------- */

/** KRC 解密密钥（实测 Shape of You id=228214803 通过）：去 4 字节头 → 按 i%16 异或 → zlib。 */
const KRC_KEY = Buffer.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);

export function krcDecode(b64) {
  const raw = Buffer.from(str(b64), 'base64');
  if (raw.length < 8 || raw.slice(0, 4).toString('latin1') !== 'krc1') return '';
  const body = raw.slice(4);
  const dec = Buffer.allocUnsafe(body.length);
  for (let i = 0; i < body.length; i += 1) dec[i] = body[i] ^ KRC_KEY[i % 16];
  try {
    return inflateSync(dec).toString('utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

/**
 * 解析 KRC 明文：原文行 `[起点ms,时长ms]<字级…>句子`，译文按「行号一一对应」贴 tr。
 * 译文块形如 `[language:<base64 JSON>]`，content[0] = {type:1, language:0, lyricContent:[[句子],…]}。
 */
export function parseKrc(plain) {
  const rows = [];
  let trTexts = [];
  const src = str(plain);
  const langM = /\[language:([A-Za-z0-9+/=]+)\]/i.exec(src);
  const body = src.replace(/\[language:[^\]]+\]/gi, '');
  for (const line of body.split(/\r?\n/)) {
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(line.trim());
    if (!m) continue;
    rows.push({ t: Number(m[1]) / 1000, text: m[3].replace(/<\d+,\d+,\d+>/g, '').trim() });
  }
  if (langM) {
    try {
      const j = JSON.parse(Buffer.from(langM[1], 'base64').toString('utf8'));
      const blocks = Array.isArray(j && j.content) ? j.content : [];
      const blk = blocks.find((b) => Number(b.type) === 1 && Number(b.language) === 0)
        || blocks.find((b) => Array.isArray(b && b.lyricContent));
      if (blk && Array.isArray(blk.lyricContent)) {
        trTexts = blk.lyricContent.map((x) => (Array.isArray(x) ? str(x[0]) : str(x)));
      }
    } catch { /* 译文格式变了就当没有 */ }
  }
  for (let i = 0; i < rows.length; i += 1) {
    const tr = str(trTexts[i]);
    if (tr && tr !== rows[i].text) rows[i].tr = tr;
  }
  return rows;
}

/** 先试 KRC（带译文）；解不开/没词就返回 null，让调用方退回老 LRC 路径。 */
async function kgKrcTimed(cand, title = '', artist = '') {
  const u = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(cand.id)}`
    + `&accesskey=${encodeURIComponent(cand.accesskey)}&fmt=krc&charset=utf8`;
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) });
    if (!r.ok) return null;
    const jj = await r.json();
    const plain = krcDecode(jj && jj.content);
    if (!plain) return null;
    const rows = parseKrc(plain).filter((x) => x.text && !isMeta(x.text));
    // 头一行常是「歌手 - 歌名」（KRC 不带头也能有），不是歌词，剔掉
    const t = norm(title);
    const a = norm(artist);
    const head = rows[0] ? norm(rows[0].text) : '';
    if (head && (head === `${a}-${t}` || head === `${t}-${a}`
      || (/ - /.test(rows[0].text) && t && head.includes(t)))) {
      rows.shift();
    }
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}
