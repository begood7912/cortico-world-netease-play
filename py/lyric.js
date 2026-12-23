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
    // 平台没词时给的是占位行（"[00:00.00]暂无歌词"），不能当正文
    if (/^(暂无歌词|无歌词|纯音乐|请欣赏)$/.test(t)) continue;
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

/* 4.0.29（用户报障「网易云没会员时歌词取不出来」）：
   单条接口的空结果分不清「票过期挡了」「接口抽风」还是「真没词」，所以多端点轮着取，
   再把空结果按账号态归因：匿名取不到 → 提示「登录后能取」；带票也取不到 → 才是真没词。 */

/** v1 接口的歌词是逐行 JSON（{t,c:[{tx}]}），转成 LRC 明文，后面的 clean/parseTimed 才认 */
function v1ToLrc(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  if (t[0] !== '{' && t[0] !== '[') return t; // 本来就是 LRC
  const rows = [];
  for (const line of t.split(/\r?\n/)) {
    try {
      const o = JSON.parse(line);
      const text = (o.c || []).map((x) => x.tx || '').join('').trim();
      if (!text) continue;
      const sec = Number(o.t) || 0;
      rows.push({ sec, text });
    } catch { /* 跳过坏行 */ }
  }
  if (!rows.length) return '';
  return rows.map((r) => {
    const m = Math.floor(r.sec / 60);
    const s2 = (r.sec % 60).toFixed(3).padStart(6, '0');
    return `[${String(m).padStart(2, '0')}:${s2}]${r.text}`;
  }).join('\n');
}

/** 一次取词：老接口 → os=pc → v1；返回 {raw, trans, flags}
 *  trans 是网易云给的整段译文 LRC（`tlyric.lyric`，英文歌才有） */
async function lyric(cj, songId) {
  const flags = { nolyric: false, uncollected: false, code: 0, blocked: false };
  const urls = [
    `https://music.163.com/api/song/lyric?id=${songId}&lv=-1&kv=-1&tv=-1`,
    `https://music.163.com/api/song/lyric?os=pc&id=${songId}&lv=-1&kv=-1&tv=-1`,
  ];
  for (const url of urls) {
    try {
      const r = await fetch(url, { headers: headers(cj) });
      if (r.status === 403 || r.status === 460) flags.blocked = true;
      const j = await r.json();
      if (j && j.nolyric) flags.nolyric = true;
      if (j && typeof j.uncollected === 'boolean') flags.uncollected = j.uncollected;
      if (j && j.code && ![200, 0].includes(Number(j.code))) flags.code = Number(j.code);
      const lrc = (j && j.lrc && j.lrc.lyric) || '';
      const trans = (j && j.tlyric && j.tlyric.lyric) || '';
      if (lrc) return { raw: lrc, trans, flags };
    } catch { /* 换下一个端点 */ }
  }
  // v1：老接口空但逐字接口有词的歌，也在这条兜住
  try {
    const r = await fetch(`https://music.163.com/api/song/lyric/v1?id=${songId}&cp=false&lv=0&kv=0&tv=1&rv=0&yv=0&ytv=0&yrv=0`, { headers: headers(cj) });
    const j = await r.json();
    const lyr = j && j.lrc && j.lrc.lyric;
    if (lyr) {
      const raw = v1ToLrc(lyr);
      const trans = (j && j.tlyric && j.tlyric.lyric) || '';
      if (raw) return { raw, trans, flags };
    }
  } catch { /* 就这样了 */ }
  return { raw: '', trans: '', flags };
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
  let transRaw = '';
  let flags = { nolyric: false, uncollected: false, code: 0, blocked: false };
  try {
    let got = await lyric(cj, songId);
    // 票可能是过期的：带票取不到就再匿名取一遍（公开歌词接口匿名本来就能取）
    if (!got.raw && MUSIC_U) {
      const anon = await lyric({}, songId);
      if (anon.raw) got = anon;
      else flags = { ...anon.flags };
    }
    raw = got.raw;
    transRaw = got.trans || '';
    if (got.raw) flags = got.flags;
  } catch (e) {
    return out({ ok: false, songId, error: `取歌词失败：${e.message}` });
  }

  const { text, lines } = clean(raw);
  if (!lines) {
    /* 空结果按账号态分因：分得清「需登录」和「真没歌词」 */
    if (flags.nolyric) {
      return out({ ok: false, songId, name: hitName, nolyric: true, needLogin: false, error: '这首歌没有歌词（纯音乐或平台没提供）' });
    }
    if (flags.uncollected) {
      return out({ ok: false, songId, name: hitName, nolyric: true, needLogin: false, error: '这首歌网易云没提供歌词（可能限会员或无版权）' });
    }
    if (!MUSIC_U) {
      return out({ ok: false, songId, name: hitName, needLogin: true, nolyric: false, error: '这首的歌词要登录网易云后才能取到（登录后会自动重试）' });
    }
    if (flags.blocked || flags.code) {
      return out({ ok: false, songId, name: hitName, needLogin: true, nolyric: false, error: '网易云这次没放歌词（可能要登录或稍后重试）' });
    }
    return out({ ok: false, songId, name: hitName, needLogin: false, nolyric: true, error: '这首歌没有歌词（版权受限或纯音乐）' });
  }

  return out({
    ok: true,
    songId,
    name: hitName,
    artist: hitArtist,
    lines,
    text,
    timed: parseTimed(raw),
    /* 译文（英文歌才有）：整段 LRC，宿主按时间对齐挂到每一行上 */
    trans: transRaw,
  });
}

main().catch((e) => out({ ok: false, error: String((e && e.message) || e) }));
