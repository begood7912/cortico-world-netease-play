/**
 * QQ 音乐歌词（0.2.71）—— 卡②/卡③ 跟当前音源走。
 *
 * 接口（实测匿名可读，不需要登录、不需要 cookie）：
 *   GET https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg
 *       ?songmid=<mid>&format=json&nobase64=1&g_tk=5381&loginUin=0&hostUin=0
 *       &inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0
 *   headers: 普通 Chrome UA + Referer: https://y.qq.com/
 *   成功：{"retcode":0,"code":0,"subcode":0,"lyric":"[ti:…]\n[00:23.59]塞纳河畔 左岸的咖啡…"}
 *
 * 两个坑：
 *   · 不带 `nobase64=1` 时 `lyric` 是 base64，解出来才是 LRC —— 这里两条都兼容；
 *   · 有的歌词带 `&#58;` 这类 HTML 实体，先解码再解析，不然正文里会留一串 `&#`。
 *
 * 和酷狗那套一样：只走 QQ 自己的词，搜不到就空着，绝不拿网易云兜底。
 */
import { qqSearch } from './qqpanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const LYRIC_API = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg';

const str = (v) => String(v == null ? '' : v).trim();
const norm = (s) => str(s).toLowerCase().replace(/\s+/g, '');

/** 歌词里的元信息行：只剥头尾，正文里带冒号的歌词不误伤。 */
const META = /^(作词|作曲|编曲|制作人|制作|监制|出品人|出品|统筹|企划|发行|词|曲|演唱|原唱|和声|合声|和音|配唱|人声|录音|录音师|录音助理|录音工程|混音|混音助理|母带|母带后期|吉他|贝斯|鼓|键盘|弦乐|弦乐编写|编写|OP|SP)\s*[:：]/;
const META_EN = /^[A-Za-z][A-Za-z0-9 .&/()\-]{0,40}\s*[:：]/;
const CJK = /[\u4e00-\u9fa5]/;

function isMeta(t) {
  return META.test(t) || META_EN.test(t) || /ISRC/i.test(t)
    /* QQ 的词头也有带时间轴的元信息行（「合声编写：周杰伦」「混音工程：杨大纬」），
       所以除了固定词表，还要按「关键词 + 短后缀 + 冒号」兜一层。 */
    || /^(作词|作曲|编曲|合声|和声|混音|录音|母带|弦乐|制作|监制|出品|配唱|人声|吉他|贝斯|鼓|键盘)[^：:]{0,8}[：:]/.test(t)
    || (!CJK.test(t) && /(mixed|arrang|produc|record|written|compos|engineer|master|guitar|vocal|lyricist)/i.test(t));
}

function decodeEntities(s) {
  return str(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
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

/** 歌名 + 歌手 → songmid：歌名完全一致的优先，其次歌手对得上的。 */
async function findSongmid(title, artist) {
  const r = await qqSearch(`${title} ${artist || ''}`.trim(), { pagesize: 10 });
  const list = (r && r.ok && Array.isArray(r.list)) ? r.list : [];
  if (!list.length) return null;
  const score = (x) => (norm(x.name) === norm(title) ? 2 : 0)
    + (artist && norm(x.singer).includes(norm(artist)) ? 1 : 0);
  const best = list
    .map((x, i) => ({ x, s: score(x), i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)[0];
  return best ? best.x : null;
}

function looksBase64(s) {
  const t = str(s);
  return t.length > 40 && !t.includes('[') && /^[A-Za-z0-9+/=\s]+$/.test(t);
}

async function fetchLrc(songmid) {
  const q = `songmid=${encodeURIComponent(songmid)}&format=json&nobase64=1&g_tk=5381`
    + '&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0';
  const res = await fetch(`${LYRIC_API}?${q}`, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return { ok: false, error: `QQ 歌词接口 HTTP ${res.status}` };
  const j = await res.json();
  let lyric = str(j && j.lyric);
  if (!lyric) return { ok: false, error: 'QQ 这首歌没有歌词（纯音乐或版权受限）' };
  if (looksBase64(lyric)) {
    try { lyric = Buffer.from(lyric, 'base64').toString('utf8'); } catch { /* 保持原样 */ }
  }
  return { ok: true, lyric: decodeEntities(lyric), trans: decodeEntities(str(j && j.trans)) };
}

/**
 * 取 QQ 歌词。songmid 可由 MPV 队列直接给（`current().songmid`）；没有就按歌名+歌手搜一次。
 * 返回 { ok, text, lines, timed, songId, songmid, name, artist, source:'qq', error }
 */
export async function readQQLyric({ title, artist, songmid = '' } = {}) {
  const t = str(title);
  const a = str(artist);
  if (!t) return { ok: false, error: '没给歌名', source: 'qq' };

  let mid = str(songmid);
  let hit = null;
  if (!mid) {
    hit = await findSongmid(t, a);
    if (!hit || !hit.songmid) return { ok: false, error: 'QQ 音乐搜不到这首歌', source: 'qq' };
    mid = hit.songmid;
  }

  let got;
  try {
    got = await fetchLrc(mid);
  } catch (e) {
    return { ok: false, error: `QQ 歌词接口失败：${String((e && e.message) || e)}`, source: 'qq' };
  }
  if (!got.ok) return { ok: false, error: got.error, source: 'qq' };

  const { text: rawText, lines: rawLines } = clean(got.lyric, t, a);
  if (!rawLines) return { ok: false, error: 'QQ 这首歌没有歌词（纯音乐或版权受限）', source: 'qq' };
  const timed = parseTimed(got.lyric, t, a);
  /* QQ 的词头常挂一长串「合声：…／录音助理：…」，元信息表列不全。
     真正的歌词行都带时间轴，所以有时间轴时**只用带轴的行**拼正文 —— 干净且不会漏剥。 */
  let text = rawText;
  let lines = rawLines;
  if (timed.length >= 5) {
    const seen = new Set();
    const arr = [];
    for (const r of timed) {
      const s = r.text.trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      arr.push(s);
    }
    if (arr.length >= 5) {
      text = arr.join('\n');
      if (text.length > 1600) text = `${text.slice(0, 1600)}…`;
      lines = arr.length;
    }
  }
  return {
    ok: true,
    text,
    lines,
    timed,
    /* 4.0.39 双语：QQ 的译文单独给一段 LRC（英文歌才有），宿主按时间挂 tr */
    trans: str(got.trans),
    songId: str((hit && hit.songid) || ''),
    songmid: mid,
    name: str((hit && hit.name) || t),
    artist: str((hit && hit.singer) || a),
    source: 'qq',
  };
}
