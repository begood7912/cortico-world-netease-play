/**
 * 「这首歌到底从哪儿拿音频」—— 两家音源的取链实现（0.1.37）。
 *
 * 网易云：`https://music.163.com/song/media/outer/url?id=<songId>.mp3`
 *   · 免登录、免 cookie、免签名，302 到 m10/m701.music.126.net 的直链；
 *   · 覆盖率实测 8/10：`fee=0/8` 基本都能拿到，`fee=1`（VIP）返回**固定 107,191 字节的 text/html**；
 *   · 音质只有标准 128k，要 320k/无损必须带登录 cookie 打加密 weapi（没做）。
 *
 * 酷狗：`https://wwwapi.kugou.com/play/songinfo`（要 userid + token + signature）
 *   · 匿名兜底 `trackercdn.kugou.com/i/v2` 只覆盖约六成；
 *   · 酷狗客户端那条路不用取链，直接给 `kugou://play/?p=<base64>` 让它自己放。
 */
import { kugouSign, kugouSearch, kugouToken, kugouUserid, kugouAutoRefresh } from './kugoupanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const str = (v) => String(v == null ? '' : v).trim();

/** 网易云坏链的指纹：VIP 歌统一回这一坨 HTML */
const BAD_BODY_SIZE = 107191;

/* ============ 挑版本打分（0.1.38，照抄 py/addplay.py score_song） ============
   用户口径：「酷狗搜歌打分照抄网易云那套」。规则一条不改，网易云独有的
   originCoverType / popularity 在酷狗没有对应字段，**跳过不编造**。
   分数和理由都要能回放到播放日志里，方便事后对账。 */
export const EARLY_STOP_SCORE = 75;
/* 0.1.45（用户口径）：插件不猜歌名。
   AI 必须先把「正式歌名 + 原唱」定准再交过来；插件只按字符串搜。
   搜不到完全对得上的，就把候选原样退回给 AI，绝不自己挑一个同名的硬放。 */
function normArtist(text) {
  return str(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
function artistHit(candArtist, wantArtist) {
  const c = normArtist(candArtist);
  const w = normArtist(wantArtist);
  if (!w) return true;
  if (!c) return false;
  return c === w || c.includes(w) || w.includes(c);
}
function exactTitle(candName, wantName) {
  // 只去空白，不剥括号：`蜉蝣志 (DJ版)` 不是 `蜉蝣志`，不能当原唱放。
  const c = str(candName).toLowerCase().replace(/\s+/g, '');
  const w = str(wantName).toLowerCase().replace(/\s+/g, '');
  return !!c && c === w;
}
const BAD_WORDS = ['cover', '翻唱', '翻自', '片段', '伴奏', '钢琴', '纯音乐', '吉他', '口琴',
  'dj', 'remix', '女声', '男声', '慢速', '降调', '升调', 'live', '现场',
  '铃声', '消音', '和声', '八音盒', '童声', '变调', '加速', '电音', '抖音',
  'acoustic', 'instrumental', 'karaoke', 'demo', '伴奏版', '纯享'];
const OTHER_VERSION_WORDS = BAD_WORDS.filter((w) => w !== 'live' && w !== '现场');

/** 去掉括号、空格和 LIVE/现场标记，得到可用于同名比较的底名。 */
function liveBaseTitle(text) {
  return str(text).toLowerCase()
    .replace(/[\(\（\[\【].*?[\)\）\]\】]/g, '')
    .replace(/(?:^|[^a-z])live(?:[^a-z]|$)/g, '')
    .replace(/现场|演唱会|livehouse|live\s*版|live版/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 歌名里除 Live/现场外还带 DJ、翻唱、伴奏等版本词。 */
function hasOtherVersionWord(text) {
  const low = str(text).toLowerCase();
  return OTHER_VERSION_WORDS.some((w) => low.includes(w));
}

/** 去括号内容、空格、大小写，只留字母数字和汉字（与 addplay.py norm 一致）。 */
export function normTitle(text) {
  return str(text).toLowerCase()
    .replace(/[\(\（\[\【].*?[\)\）\]\】]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 歌名/专辑里有没有 LIVE 标识；酷狗搜索没有独立 live 字段，只能认这些词。 */
export function isLiveText(...parts) {
  const s = parts.map(str).join(' ').toLowerCase();
  return /(?:^|[^a-z])live(?:[^a-z]|$)/.test(s)
    || /现场|演唱会|livehouse|live\s*版|live版/.test(s);
}

/**
 * 给一条候选打分。cand 字段：{name, artist(可 "A / B"), album, live, duration(秒), mv(mvid), fee}
 * opts.preferLive：酷狗链路专用，同名有 LIVE 标识时优先 Live 版本。
 * 返回 { score, reasons: [] }
 */
export function scoreSong(cand, want = {}, opts = {}) {
  const reasons = [];
  let pts = 0;
  const rawName = str(cand && cand.name);
  const nameN = normTitle(rawName);
  const wantN = normTitle(want.name);
  const preferLive = !!(opts && opts.preferLive)
    && ((cand && cand.live === true) || isLiveText(rawName, cand && cand.album))
    && !hasOtherVersionWord(rawName);

  if (nameN && nameN === wantN) { pts += 45; reasons.push('歌名一致 +45'); }
  else if (wantN && nameN.includes(wantN)) { pts += 20; reasons.push('歌名包含 +20'); }
  else { pts -= 60; reasons.push('歌名不一致 -60'); }

  const artist = str(cand && cand.artist).toLowerCase();
  const wantArtist = str(want.artist).toLowerCase();
  if (wantArtist) {
    if (artist.includes(wantArtist)) { pts += 25; reasons.push('歌手命中 +25'); }
    else { pts -= 20; reasons.push(`歌手不对(${str(cand && cand.artist)}) -20`); }
  }

  const dur = Number(cand && cand.duration) || 0;
  if (dur && dur < 60) { pts -= 35; reasons.push(`时长 ${Math.round(dur)}s 太短 -35`); }
  else if (dur && dur < 150) { pts -= 25; reasons.push(`时长 ${Math.round(dur)}s 疑似片段 -25`); }
  else if (dur >= 150) { pts += 8; reasons.push('时长正常 +8'); }

  const low = rawName.toLowerCase();
  const hits = BAD_WORDS.filter((w) => low.includes(w)
    && !(preferLive && (w === 'live' || w === '现场')));
  if (hits.length) {
    const penalty = Math.min(45, 15 * hits.length);
    pts -= penalty;
    reasons.push(`版本词(${hits.join(',')}) -${penalty}`);
  }
  if (/[\(\（\[\【]/.test(rawName) && !preferLive) { pts -= 8; reasons.push('带括号版本备注 -8'); }
  if (preferLive) { pts += 18; reasons.push('LIVE 优先 +18'); }

  if (cand && cand.mv) { pts += 6; reasons.push('有 MV +6'); }
  if (cand && Number(cand.fee) === 8) { pts -= 5; reasons.push('付费/无版权(fee=8) -5'); }

  return { score: Math.round(pts * 10) / 10, reasons };
}

/**
 * 网易云 songId → 可播直链。先用 HEAD 验一次（mpv 收到坏链不会自己退出）。
 * 返回 { ok, url, bytes, error }
 */
export async function neteaseUrl(songId, timeoutMs = 8000) {
  const id = str(songId);
  if (!/^\d{4,}$/.test(id)) return { ok: false, error: `不是网易云歌曲 id：${id || '(空)'}` };
  const url = `https://music.163.com/song/media/outer/url?id=${id}.mp3`;
  try {
    const r = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const type = str(r.headers.get('content-type')).toLowerCase();
    const len = Number(r.headers.get('content-length')) || 0;
    /* 0.2.24：先认 VIP / 版权受限，再看状态码和 Content-Type。
       这批 VIP 歌实测是 200 + `text/html;charset=utf8` + 跳到 `/404`，而且因为 br 压缩
       HEAD 里没有 content-length；以前先判 type，只会报「拿到的是 text/html」，看不出是 VIP。 */
    const htmlBlocked = /text\/html/.test(type) || /\/404(?:\?|$)/.test(r.url);
    if (htmlBlocked || len === BAD_BODY_SIZE) {
      return {
        ok: false,
        vip: true,
        error: '这首是 VIP / 版权受限：网易云直链只返回试听页/404，换酷狗或客户端播放',
      };
    }
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    if (!/audio\//.test(type)) return { ok: false, error: `拿到的是 ${type || '未知类型'}` };
    return { ok: true, url, bytes: len };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 搜一次，把候选按分数排好（不替 AI 做最终选择）。
 *  返回 { ok, total, list }，list 每条都带 name/artist/duration/id/hash/score/reasons。 */
export async function kugouCandidates(name, artist, wantMixId = '') {
  const nm = str(name);
  const ar = str(artist);
  if (!nm) return { ok: false, error: '没给歌名', list: [] };
  const kw = [nm, ar].filter(Boolean).join(' ');
  try {
    const r = await kugouSearch(kw, { pagesize: 10 });
    if (!r || !r.ok || !Array.isArray(r.list) || !r.list.length) {
      return { ok: false, error: '搜不到这首歌', total: Number(r && r.total) || 0, list: [] };
    }
    const want = { name: nm, artist: ar };
    const list = r.list.map((it) => {
      const mixId = str(it.mixSongId);
      const live = isLiveText(it.name, it.album, it.otherName, it.suffix);
      // 知道固定 ID（MixSongID）时优先认这一条，这是用户口径里的「ID 对齐」
      const idHit = !!(wantMixId && mixId && mixId === str(wantMixId));
      const s = scoreSong({
        name: it.name, artist: it.singer, album: it.album, live, duration: Number(it.duration),
        mv: it.mvHash, fee: it.fee,
      }, want, { preferLive: true });
      const score = s.score + (idHit ? 40 : 0);
      const reasons = idHit ? [...s.reasons, 'MixSongID 命中 +40'] : s.reasons;
      return {
        ...it,
        id: mixId,
        mixSongId: mixId,
        hash: str(it.hash),
        highHash: str(it.highHash),
        sqHash: str(it.sqHash),
        live,
        score,
        reasons,
        idHit,
        // 普通版仍按原来的「去空白后完全一致」；LIVE 版歌名常带 (Live)/现场，
        // 去掉 Live/现场标记后与点歌名一致就算同名，才能进 liveExact 优先池。
        exact: (exactTitle(it.name, nm) && artistHit(it.singer, ar))
          || (live && !hasOtherVersionWord(it.name)
            && liveBaseTitle(it.name) === normTitle(nm) && artistHit(it.singer, ar)),
      };
    }).sort((a, b) => b.score - a.score);
    return { ok: true, total: Number(r.total) || list.length, list };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), list: [] };
  }
}

/** 一次搜索的结果：命中 + 原始候选都带回来，失败时不再重复搜第二遍。 */
async function kugouLookup(name, artist, wantMixId = '', wantHash = '') {
  const r = await kugouCandidates(name, artist, wantMixId);
  if (!r.ok || !r.list.length) return { hit: null, candidates: [], error: r.error || '搜不到这首歌' };
  // ID 对齐最硬，直接认
  const idHit = r.list.find((c) => c.idHit);
  if (idHit) return { hit: idHit, candidates: r.list.slice(0, 5) };
  // 0.2.17：只有 hash（接力条目常这样）时也按 hash 对齐，别因为同名同歌手直接回候选。
  const want = str(wantHash).toUpperCase();
  const hashHit = want ? r.list.find((c) => str(c.hash).toUpperCase() === want) : null;
  if (hashHit) return { hit: hashHit, candidates: r.list.slice(0, 5) };
  const exact = r.list.filter((c) => c.exact);
  /* 0.2.32（用户口径）：歌名 + 歌手完全对上就直接放，不再要求「只能有一条」。
     同名同歌手有多个版本时，取时长最长的那条；时长相同保留搜索顺序最前的。
     用户截图里的《后来》刘若英 5:38 会因此排到第一条。 */
  if (exact.length) {
    // 0.2.37（用户口径）：酷狗同名同歌手有 LIVE 标识时，优先 LIVE（现场版通常音质/氛围更好）；
    // LIVE 里再按旧规则取时长最长的那条，时长相同保留搜索顺序最前。
    const liveExact = exact.filter((c) => c.live);
    const pool = liveExact.length ? liveExact : exact;
    const best = pool.reduce((a, b) => {
      const da = Number(a.duration) || 0;
      const db = Number(b.duration) || 0;
      return db > da ? b : a;
    });
    return { hit: best, candidates: r.list.slice(0, 5) };
  }
  return { hit: null, candidates: r.list.slice(0, 5) };
}

/**
 * 只按歌名+歌手解析酷狗歌曲（不取链）—— 采集器要把 MixSongID 补进 sid 时用。
 * 返回 { ok, mixSongId, hash, name, artist, duration, score }
 */
export async function kugouResolve(name, artist, wantMixId = '', wantHash = '') {
  const nm = str(name);
  if (!nm) return { ok: false, error: '没给歌名' };
  try {
    const look = await kugouLookup(nm, str(artist), str(wantMixId), str(wantHash));
    const hit = look.hit;
    if (!hit) {
      // 0.1.45：不再说“搜不到”掩盖真实候选 —— 把前 5 条退回给 AI 定名。
      return {
        ok: false,
        error: look.candidates.length ? '没有完全对得上的版本，请按候选定准歌名/歌手' : (look.error || '搜不到这首歌'),
        candidates: (look.candidates || []).map((c) => ({
          name: c.name, artist: c.singer, duration: Number(c.duration) || 0,
          id: c.mixSongId, hash: c.hash, score: c.score,
          // 0.2.15：候选必须带全「按 ID 重调」需要的字段，否则同名同歌手两条永远只回候选。
          albumId: str(c.albumId), mixSongId: str(c.mixSongId), highHash: str(c.highHash), sqHash: str(c.sqHash),
          album: str(c.album), fee: Number(c.fee) || 0, live: !!c.live,
        })),
      };
    }
    return {
      ok: true,
      mixSongId: str(hit.mixSongId),
      hash: str(hit.hash || hit.highHash || hit.sqHash).toUpperCase(),
      name: str(hit.name || nm),
      artist: str(hit.singer || artist),
      duration: Number(hit.duration) || 0,
      score: Number(hit.score) || 0,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 按 cfg.kugouTier 选 hash（拿不到降一档，绝不空手回）。 */
function hashByTier(s, tier) {
  // 0.1.39：`id` 只有在真的是 32 位 hash 时才能当 hash 用。
  // AI 点歌时常把网易云的数字 songId 塞在 id 里，以前会被当成酷狗 hash 直接发，
  // 酷狗当然“搜索不到”——先排除纯数字，下面才会走按名搜索。
  const idHex = /^[0-9A-Fa-f]{32}$/.test(str(s && s.id)) ? str(s && s.id) : '';
  const sq = str(s && (s.sqHash || s.sqhash)).toUpperCase();
  const high = str(s && (s.highHash || s['320hash'])).toUpperCase();
  const base = str((s && s.hash) || idHex).toUpperCase();
  const order = tier === 'sq' ? [sq, high, base] : tier === '128' ? [base, high, sq] : [high, base, sq];
  return order.find(Boolean) || '';
}

/**
 * 酷狗：按 hash 查官方 songinfo，拿正式歌名/歌手/专辑/时长。
 * 这是「用 ID 核对」的酷狗半边；不取直链，也不按歌名搜。
 * 返回 { ok, source:'kugou', id, hash, title, artist, album, durationMs, error }
 */
export async function kugouMeta(cfg, s = {}, timeoutMs = 6000) {
  const hash = str(s.hash || s.id).toUpperCase();
  const albumId = str(s.albumId);
  if (!/^[0-9A-F]{32}$/.test(hash)) return { ok: false, error: '不是酷狗 hash' };
  const userId = kugouUserid(cfg);
  const token = kugouToken(cfg);
  if (!userId || !token) return { ok: false, error: '酷狗没登录，查不了官方信息' };
  const p = {
    srcappid: '2919',
    clientver: '20000',
    clienttime: String(Date.now()),
    mid: str(cfg && cfg.kugouMid),
    uuid: str(cfg && cfg.kugouMid),
    dfid: str(cfg && cfg.kugouDfid),
    appid: '1014',
    platid: '4',
    hash,
    album_id: albumId,
    token,
    userid: userId,
  };
  p.signature = kugouSign(p);
  const qs = Object.keys(p).map((k) => `${k}=${encodeURIComponent(p[k])}`).join('&');
  try {
    const r = await fetch(`https://wwwapi.kugou.com/play/songinfo?${qs}`, {
      headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    const d = (j && j.data) || {};
    if (!j || j.err_code !== 0 || !str(d.song_name)) {
      return { ok: false, error: `酷狗详情失败（${str(j && (j.err_code || j.error)) || '无数据'}）` };
    }
    return {
      ok: true,
      source: 'kugou',
      id: str(d.album_audio_id || d.audio_id || s.mixSongId),
      hash,
      title: str(d.song_name),
      artist: str(d.author_name),
      album: str(d.album_name),
      durationMs: Number(d.timelength) || 0,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * 酷狗：{hash, albumId, name, artist, mixSongId} → 可播直链。
 * 没有 hash / albumId 时先搜一次补齐；有 MixSongID 无 hash 时按歌名搜一次并核对 ID（#41）。
 * 返回 { ok, url, bitrate, hash, albumId, via, pick, error }
 */
export async function kugouUrl(cfg, s = {}, timeoutMs = 10000, opts = {}) {
  const tier = opts.tier === false ? '' : str((cfg && cfg.kugouTier) || '');
  let hash = hashByTier(s, tier || '320');
  let albumId = str(s.albumId);
  let name = str(s.name || s.title);
  let artist = str(s.artist);
  let pick = null;
  let via = 'songinfo';
  let candidates = [];

  if (!hash || !albumId) {
    const look = await kugouLookup(name, artist, str(s.mixSongId), str(hash));
    const hit = look.hit;
    candidates = look.candidates || [];
    if (hit) {
      const h = hashByTier(hit, tier || '320');
      hash = hash || h;
      albumId = albumId || str(hit.albumId);
      // 选版可能选中 LIVE/现场版；回填实际选中版本，队列和回执才不会仍显示普通版名。
      name = str(hit.name) || name;
      artist = str(hit.singer) || artist;
      pick = { name: hit.name, score: hit.score, reasons: hit.reasons, idHit: !!hit.idHit, via: 'search', mixSongId: str(hit.mixSongId) };
      via = h ? 'search' : via;
    }
  }
  if (!hash) {
    return {
      ok: false,
      error: candidates.length ? '没有完全对得上的版本，请按候选定准歌名/歌手' : '不知道这首歌的 hash（搜不到）',
      pick,
      candidates: candidates.map((c) => ({
        name: c.name, artist: c.singer, duration: Number(c.duration) || 0,
        id: c.mixSongId, hash: c.hash, score: c.score,
        // 0.2.15：同上，按候选 ID 重调时这些字段一个都不能丢。
        albumId: str(c.albumId), mixSongId: str(c.mixSongId), highHash: str(c.highHash), sqHash: str(c.sqHash),
        album: str(c.album), fee: Number(c.fee) || 0, live: !!c.live,
      })),
    };
  }
  const mixSongId = str(pick && pick.mixSongId) || str(s.mixSongId);

  const userId = kugouUserid(cfg);
  const token = kugouToken(cfg);
  let lastErrCode = 0;
  if (userId && token) {
    const p = {
      srcappid: '2919',
      clientver: '20000',
      clienttime: String(Date.now()),
      mid: str(cfg && cfg.kugouMid),
      uuid: str(cfg && cfg.kugouMid),
      dfid: str(cfg && cfg.kugouDfid),
      appid: '1014',
      platid: '4',
      hash,
      album_id: albumId,
      token,
      userid: userId,
    };
    p.signature = kugouSign(p);
    const qs = Object.keys(p).map((k) => `${k}=${encodeURIComponent(p[k])}`).join('&');
    try {
      // 0.2.1：songinfo 偶发超时/被重置时只打一次会直接掉到匿名兜底，
      // 付费歌（fee=3）兜底又没有直链，面板就会报「取链失败（）」并停掉接力。
      // 这里对同一首歌再用同一枚 token 重试一次；仍是失败才走兜底。
      let j = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetch(`https://wwwapi.kugou.com/play/songinfo?${qs}`, {
            headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/' },
            signal: AbortSignal.timeout(timeoutMs),
          });
          j = await r.json();
        } catch {
          j = null;
        }
        if (j && j.err_code && j.err_code !== 0) lastErrCode = Number(j.err_code) || lastErrCode;
        const d = (j && j.data) || {};
        if (j && j.err_code === 0 && d.play_url) {
          return {
            ok: true, url: str(d.play_url), bitrate: Number(d.bitrate) || 0,
            hash, albumId, name, artist, via, pick, mixSongId, freePart: Number(d.is_free_part) || 0,
          };
        }
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
      }
    } catch { /* 落匿名兜底 */ }
    via = 'trackercdn';
  } else {
    via = 'trackercdn';
  }

  // 匿名 128k 兜底：key = md5(hash + "kgcloudv2")
  try {
    const key = (await import('node:crypto')).createHash('md5').update(`${hash}kgcloudv2`).digest('hex');
    const q = `key=${key}&hash=${hash}&br=hq&appid=1005&pid=2&cmd=25&behavior=play`;
    const r = await fetch(`http://trackercdn.kugou.com/i/v2/?${q}`, {
      headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    const urls = (j && j.url) || [];
    if (Array.isArray(urls) && urls.length) {
      return { ok: true, url: str(urls[0]), bitrate: 128, hash, albumId, name, artist, via, pick, mixSongId };
    }
    if (opts.autoRefresh && lastErrCode === 30020) {
      const rf = await kugouAutoRefresh(cfg);
      if (rf && rf.ok) {
        const retry = await kugouUrl(cfg, s, timeoutMs, { ...opts, autoRefresh: false });
        return { ...retry, autoRefresh: true };
      }
      return {
        ok: false,
        hash,
        albumId,
        pick,
        authExpired: true,
        needLogin: Boolean(rf && rf.needLogin),
        error: rf && rf.needLogin
          ? '酷狗登录已失效，请在「酷狗账号」卡点「登录并获取 ID」重新登录'
          : `酷狗 token 自动刷新失败：${(rf && rf.error) || '未知原因'}`,
      };
    }
    const why = str(j && (j.error || j.msg || j.err_code)) || 'trackercdn 没返回直链';
    return { ok: false, error: `取链失败（${why}）`, hash, albumId, pick };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), hash, albumId };
  }
}

/**
 * 网易云：搜一次，返回排好序的候选（不替 AI 做最终选择）。
 * 0.1.45：AI 先把正式歌名+原唱定准；这里只认「歌名完全一致 + 歌手对得上」的候选。
 */
export async function neteaseCandidates(name, artist, timeoutMs = 8000) {
  const nm = str(name);
  const ar = str(artist);
  const kw = [nm, ar].filter(Boolean).join(' ');
  if (!kw) return { ok: false, error: '没给歌名', list: [] };
  const url = `https://music.163.com/api/search/get?s=${encodeURIComponent(kw)}&type=1&limit=10&offset=0`;
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    const songs = (j && j.result && j.result.songs) || [];
    if (!Array.isArray(songs) || !songs.length) return { ok: false, error: '搜不到这首歌', list: [] };
    const list = songs.map((it) => {
      const candArtist = (it.artists || []).map((a) => a.name).filter(Boolean).join(' / ');
      const s = scoreSong({
        name: it.name,
        artist: candArtist,
        duration: Number(it.duration) / 1000,
        mv: it.mvid,
        fee: it.fee,
      }, { name: nm, artist: ar });
      return {
        id: str(it.id), name: str(it.name), artist: candArtist,
        duration: Number(it.duration) / 1000,
        score: s.score, reasons: s.reasons,
        exact: exactTitle(it.name, nm) && artistHit(candArtist, ar),
      };
    }).sort((a, b) => b.score - a.score);
    return { ok: true, total: list.length, list };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), list: [] };
  }
}

/** 只接受唯一一条「歌名完全一致 + 歌手对得上」；有多条就交给 AI。 */
export async function neteasePickByName(name, artist, timeoutMs = 8000) {
  const r = await neteaseCandidates(name, artist, timeoutMs);
  if (!r.ok) return null;
  const exact = r.list.filter((c) => c.exact);
  return exact.length === 1 ? exact[0] : null;
}

/** 歌词条目的 id 是否已经是可用的网易云 songId；不是就按歌名搜一次。
 *  0.1.45：没有完全对得上的版本时，返回候选，不硬放同名错歌。 */
export async function neteaseResolve(s = {}, timeoutMs = 8000) {
  const id = str(s.songId || s.id);
  if (/^\d{4,}$/.test(id)) return { ok: true, id, via: 'id' };
  const name = str(s.name || s.title);
  const artist = str(s.artist);
  const r = await neteaseCandidates(name, artist, timeoutMs);
  const exact = (r.list || []).filter((c) => c.exact);
  if (exact.length === 1) {
    const hit = exact[0];
    return {
      ok: true, id: hit.id, name: hit.name, artist: hit.artist, via: 'search',
      duration: Number(hit.duration) || 0,
      pick: { score: hit.score, reasons: hit.reasons },
    };
  }
  return {
    ok: false,
    error: r.list.length ? '没有完全对得上的版本，请按候选定准歌名/歌手' : (r.error || '搜不到这首歌'),
    candidates: (r.list || []).slice(0, 5).map((c) => ({
      id: c.id, name: c.name, artist: c.artist, duration: c.duration, score: c.score,
    })),
  };
}

/**
 * 酷狗客户端点歌：直接把协议地址丢给它（payload 最小只要 filename + hash）。
 * 实测（2026-11-28，见《酷狗控制协议备忘》第一～三节）：
 *   · payload 必须是 `{"Files":[{filename,hash}]}`，不是平铺的 `{filename,hash,type}`；
 *   · filename 用半角 `歌手-歌名.mp3`，不带空格；
 *   · 单实例转发只认 `kugou://play/?p=` 这种形态。
 */
export function kugouClientUrl({ hash, name, artist }) {
  const title = str(name).replace(/\.[A-Za-z0-9]{2,5}$/, '');
  const singer = str(artist);
  const filename = `${singer ? `${singer}-` : ''}${title}.mp3`;
  const payload = Buffer.from(JSON.stringify({
    Files: [{
      filename,
      hash: str(hash).toUpperCase(),
    }],
  }), 'utf8').toString('base64');
  return `kugou://play/?p=${payload}`;
}
