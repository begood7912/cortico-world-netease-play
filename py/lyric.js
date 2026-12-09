/**
 * 拿一首歌的歌词正文。给「此刻」页的第一张卡用。
 *
 * 流程（4.0.21 用户口径：只走网页接口，不碰客户端 CDP）：
 *   队列里有网易云 songId 就直接按 id 取词，没有才用「歌名 + 歌手」搜；
 *   cookie 只用宿主透来的 MUSIC_U（data\netease-session.json），没有就匿名 ——
 *   网易云公开歌词接口匿名本来就能取，绝大多数歌都有词。
 *   客户端那边只管发歌（发 ID），取词完全由网页接口完成，客户端开不开都一样。
 *
 * 用法：node py/lyric.js <base64 的 {title,artist,songId,musicU}>
 * 输出：{"ok":true,"songId":"...","name":"...","artist":"...","text":"...","lines":48}
 */
const P = (() => {
  try {
    return JSON.parse(Buffer.from(process.argv[2] || '', 'base64').toString('utf8'));
  } catch {
    return {};
  }
})();

const TITLE = String(P.title || '').trim();
const ARTIST = String(P.artist || '').trim();
/* 4.0.21（用户报障「网易云这边不显示歌词」，用户口径：只走网页接口）：
   以前唯一的路是「用 CDP 去网易云客户端偷 MUSIC_U」，客户端没开（MPV·网易云 播放时就是这样）
   就整条歌词链断掉。现在不做任何 CDP：
   ① 宿主把 data\netease-session.json 里的 MUSIC_U 透过 payload 传进来，直接走网页接口；
   ② 没有 MUSIC_U 就匿名取（公开歌词接口本来就允许匿名，绝大多数歌都有词）。
   另外队列里已有网易云 songId，给了就直接按 id 取，不再「按歌名搜第一条」——同名歌贴错词也没了。 */
const SONG_ID = /^\d{4,}$/.test(String(P.songId || '')) ? String(P.songId) : '';
const MUSIC_U = String(P.musicU || '').trim();

function out(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

/** 元信息行：不是歌词正文，剔掉 */
const META = /^(作词|作曲|编曲|制作人|和声|吉他|贝斯|鼓|键盘|弦乐|混音|母带|录音|监制|出品|统筹|企划|发行|词|曲|演唱|原唱|OP|SP|Rap|rap)\s*[:：]/;
/** 英文制作名单，例如 "Arragement : 朴树"、"Mixing Engineer : 李军" */
const META_EN = /^[A-Za-z][A-Za-z0-9 .&/()\-]{0,40}\s*[:：]/;
/** 没有冒号的英文制作行，例如 "Mixed by Simon Li at nOiz"；只在整行没有中文时才当元信息 */
const CJK = /[\u4e00-\u9fa5]/;
const META_KW = /(mixed|arrang|produc|record|written|compos|engineer|program|master|supervis|photograph|artwork|stylist|makeup|manager|guitar|bass|drum|keyboard|harmon|chorus|string|vocal|lyricist|director)/i;

/** 一行是不是制作名单。只在头尾用 —— 正文里万一有带冒号的歌词句，不能被误伤。 */
function isMeta(t) {
  return META.test(t) || META_EN.test(t) || /ISRC/i.test(t)
    || /(recorded|mixed|mastered|produced|arranged)[^\n]{0,50}\b(at|by)\b/i.test(t)
    || (!CJK.test(t) && META_KW.test(t))
    || (/^[^:：]{1,14}[:：]/.test(t) && t.length < 70);
}

function clean(raw) {
  const seen = new Set();
  const lines = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const t = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!t) continue;
    if (/^[\d:.\-\s]+$/.test(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    lines.push(t);
  }
  // 头尾各剥一遍：制作名单既可能排在歌词前（「潮尔 : 潮洛蒙」），也可能压到最后。
  while (lines.length > 0 && isMeta(lines[0])) lines.shift();
  while (lines.length > 0 && isMeta(lines[lines.length - 1])) lines.pop();

  let text = lines.join('\n');
  if (text.length > 1600) text = `${text.slice(0, 1600)}…`;
  return { text, lines: lines.length };
}

/**
 * 带时间轴的歌词：卡② 要引用「播放到 60 秒时正在唱的那一句」，
 * 光有正文没用，必须知道每一句在几分几秒。
 *
 * 一行可能挂多个时间戳（副歌重复），每个都算一条 —— 取句时按时间从小到大找最后一条。
 * 这里不过滤重复：同一个句子在不同时间出现是正常的。
 */
function parseTimed(raw) {
  const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const rows = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const stamps = [...line.matchAll(STAMP)];
    if (!stamps.length) continue;
    const t = line.replace(STAMP, '').trim();
    if (!t) continue;
    if (/^[\d:.\-\s]+$/.test(t)) continue;
    if (isMeta(t)) continue;
    if (t.length > 40) continue;
    for (const m of stamps) {
      const ms = m[3] ? Number(`0.${String(m[3]).padEnd(3, '0')}`) : 0;
      const sec = Number(m[1]) * 60 + Number(m[2]) + ms;
      rows.push({ t: Math.round(sec * 10) / 10, text: t });
    }
  }
  rows.sort((a, b) => a.t - b.t);
  return rows.slice(0, 200);
}

function headers(cj) {
  return {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    Referer: 'https://music.163.com/',
    Cookie: Object.entries(cj).map(([k, v]) => `${k}=${v}`).join('; '),
  };
}

async function search(cj, keyword) {
  const H = { ...headers(cj), 'Content-Type': 'application/x-www-form-urlencoded' };
  const q = encodeURIComponent(keyword);
  const csrf = cj.__csrf || '';
  // 三个接口轮着试：`POST /api/search/get` 会突然回 405（限流），只靠它一首歌都搜不到。
  const routes = [
    { url: 'https://music.163.com/api/cloudsearch/pc', method: 'POST', body: `s=${q}&type=1&offset=0&limit=8&csrf_token=${csrf}` },
    { url: `https://music.163.com/api/search/get/web?s=${q}&type=1&offset=0&limit=8`, method: 'GET' },
    { url: 'https://music.163.com/api/search/get', method: 'POST', body: `s=${q}&type=1&offset=0&limit=8&csrf_token=${csrf}` },
  ];
  for (const r of routes) {
    try {
      const res = await fetch(r.url, { method: r.method, headers: H, body: r.body });
      if (!res.ok) continue;
      const j = await res.json();
      const songs = (j && j.result && (j.result.songs || j.result.list)) || [];
      if (songs.length) return songs;
    } catch { /* 换下一个接口 */ }
  }
  return [];
}

async function lyric(cj, songId) {
  const r = await fetch(`https://music.163.com/api/song/lyric?id=${songId}&lv=-1&kv=-1&tv=-1`, { headers: headers(cj) });
  const j = await r.json();
  return (j && j.lrc && j.lrc.lyric) || '';
}

async function main() {
  if (!TITLE && !SONG_ID) return out({ ok: false, error: '没给歌名' });

  /* 4.0.21 用户口径：只走网页接口，不再连客户端 CDP。
     MUSIC_U 由宿主透传（data\netease-session.json），没有就匿名。 */
  const cj = MUSIC_U ? { MUSIC_U } : {};

  let songs = [];
  let songId = SONG_ID;
  let hitName = '';
  let hitArtist = '';
  if (!songId) {
    // 先「歌名 + 歌手」精确一点，搜不到再只搜歌名
    try {
      songs = await search(cj, `${TITLE} ${ARTIST}`.trim());
      if (!songs.length) songs = await search(cj, TITLE);
    } catch (e) {
      return out({ ok: false, error: `搜歌失败：${e.message}` });
    }
    if (!songs.length) {
      return out({ ok: false, error: '搜不到这首歌' });
    }

    // 歌手对得上就优先，否则第一条
    const norm = (s) => String(s || '').replace(/\s/g, '').toLowerCase();
    const hit = songs.find((s) => {
      const names = (s.artists || []).map((a) => a.name).join('/');
      return norm(names).includes(norm(ARTIST)) && norm(s.name).includes(norm(TITLE));
    }) || songs[0];
    songId = String(hit.id);
    hitName = String(hit.name || '');
    hitArtist = (hit.artists || []).map((a) => a.name).join('/');
  }

  let raw = '';
  try {
    raw = await lyric(cj, songId);
  } catch (e) {
    return out({ ok: false, songId, error: `取歌词失败：${e.message}` });
  }

  const { text, lines } = clean(raw);
  if (!lines) {
    return out({ ok: false, songId, name: hitName, error: '这首歌没有歌词（纯音乐或版权受限）' });
  }

  return out({
    ok: true,
    songId,
    name: hitName,
    artist: hitArtist,
    lines,
    text,
    timed: parseTimed(raw),
  });
}

main().catch((e) => out({ ok: false, error: String((e && e.message) || e) }));
