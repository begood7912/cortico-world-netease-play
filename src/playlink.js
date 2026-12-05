/**
 * 「这首歌到底从哪儿拿音频」—— 两家音源的取链实现（0.2.50）。
 *
 * 网易云：保存的 MUSIC_U → `song/enhance/player/url/v1`（会员可 320k/无损）；
 *   失效（-110/-460/301）时自动丢掉 session、重读本地 Cookies 再试一次。
 *   0.2.50：会员直链的 CDN 主机节点可能鉴权失败（m704/m804 实测 403），
 *   拿链后直接换成 m701 等可用节点，保留 path/query/authSecret，不额外探测。
 *   没有本地登录态时回退 `https://music.163.com/song/media/outer/url?id=<songId>.mp3`
 *   · outer 免登录、免 cookie、免签名，302 到 m10/m701.music.126.net 的直链；
 *   · outer 覆盖率实测 8/10：`fee=0/8` 基本都能拿到，`fee=1`（VIP）返回**固定 107,191 字节的 text/html**；
 *   · outer 音质只有标准 128k，所以会员歌优先走 v1 接口。
 *
 * 酷狗：`https://wwwapi.kugou.com/play/songinfo`（要 userid + token + signature）
 *   · 匿名兜底 `trackercdn.kugou.com/i/v2` 只覆盖约六成；
 *   · 酷狗客户端那条路不用取链，直接给 `kugou://play/?p=<base64>` 让它自己放。
 */
import { kugouSign, kugouSearch, kugouToken, kugouUserid, kugouAutoRefresh, KUGOU_STATE, kugouStateText, kugouLastState, kugouEnsureProbe, noteKugouEvidence } from './kugoupanel.js';
import { getNeteaseCookie, refreshNeteaseCookie, neteaseTierOf, neteaseTierParams } from './neteasepanel.js';
import { altFromRecords, rememberAlt, forgetAlt, forgetBad, badOf } from './songalts.js';
import { cachedId } from './songid.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const str = (v) => String(v == null ? '' : v).trim();

/** 网易云坏链的指纹：VIP 歌统一回这一坨 HTML */
const BAD_BODY_SIZE = 107191;

/* 0.2.50：网易云会员接口返回的 CDN 直链，主机节点不一定可用。
   实测 m704/m804 在用户当前网络下 403（X-AUTH-MSG: auth failed - origin failed），
   同一串 path/query/authSecret 换到 m701/m702/m703/m801/m802/m803 就能 206；
   128k 的 m8 链换到 m701 反而 400，所以按码率分别选节点。
   这里不做网络探测：拿链后直接换到已知可用节点，额外耗时 0ms；
   原来那次 HEAD 打在坏节点上只会白等约 80ms，所以一并去掉。 */
const NETEASE_CDN_HIGH_HOSTS = new Set(['m701', 'm702', 'm703', 'm801', 'm802', 'm803']);
const NETEASE_CDN_128_HOSTS = new Set(['m7', 'm8']);
const NETEASE_CDN_PREFERRED_HOST = 'm701';
const NETEASE_CDN_HOST_RE = /^(https?:\/\/)(m\d+)\.music\.126\.net\//i;

/** 把网易云 CDN 直链的主机换到当前网络可用的节点；path/query/authSecret 全部保留。
    节点可用性和码率有关：320k/无损走 m701 系（m704/m804 会 403），
    128k 只能走 m7/m8（m701 对 128k 会 400）。 */
export function neteaseFastCdnUrl(raw, bitrate = 0) {
  const u = str(raw);
  const m = u.match(NETEASE_CDN_HOST_RE);
  if (!m) return u;
  const host = String(m[2] || '').toLowerCase();
  const br = Number(bitrate) || (host === 'm7' || host === 'm8' ? 128000 : 320000);
  if (br <= 192000) {
    if (NETEASE_CDN_128_HOSTS.has(host)) return u;
    return u.replace(NETEASE_CDN_HOST_RE, (_, proto) => `${proto}m8.music.126.net/`);
  }
  if (NETEASE_CDN_HIGH_HOSTS.has(host)) return u;
  return u.replace(NETEASE_CDN_HOST_RE, (_, proto) => `${proto}${NETEASE_CDN_PREFERRED_HOST}.music.126.net/`);
}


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
/**
 * 0.2.85（用户口径）：点歌名必须**歌名完全一致 + 歌手对得上**才算这一首。
 * 起因（2026-12-01 现场）：点《雪霁天光》/世界之外，MPV·QQ 那边按「同名 10 分 / 同歌手 6 分」打分，
 * 列表里根本没有这首歌，结果「歌手命中 +6」过线，把同一歌手的《重写宇宙》放了出来。
 */
export function strictPair(candName, candArtist, wantName, wantArtist) {
  return exactTitle(candName, wantName) && artistHit(candArtist, wantArtist);
}

/* 0.3.0（用户口径）：版本词不是硬门槛 ——
   歌名带 (Live) 的，同版 Live 优先；没有 Live 版就放普通版；
   歌名没带 Live 的，只有 Live 版也放（播报里说清）。 */
const VERSION_WORDS = ['live', '现场', '演唱会', 'livehouse', '氛围版', '伴奏版', 'dj', 'remix',
  '翻唱', 'cover', 'acoustic', 'instrumental', 'karaoke', 'demo', '纯享', '钢琴', '纯音乐',
  '女声', '男声', '慢速', '降调', '升调', '铃声', '消音', '和声', '八音盒', '童声', '变调', '加速', '电音'];

/** 把一段文字里的版本词归成一个集合（现场/演唱会/livehouse 统一记成 live）。 */
export function versionTags(text) {
  const low = str(text).toLowerCase();
  const out = new Set();
  for (const w of VERSION_WORDS) {
    if (low.includes(w)) out.add(w === '现场' || w === '演唱会' || w === 'livehouse' ? 'live' : w);
  }
  return out;
}

/**
 * 版本词不硬判：底名（去括号、去 Live/现场标记）相同 + 歌手对得上，就算这一首。
 * 用它取代 strictPair 之后，Live/伴奏/氛围版不再是"放不了"，只是排序上的偏好。
 */
export function softPair(candName, candArtist, wantName, wantArtist) {
  const cb = liveBaseTitle(candName);
  const wb = liveBaseTitle(wantName);
  return !!cb && cb === wb && artistHit(candArtist, wantArtist);
}

/** 同一首里挑最优的那条：版本词吻合 > 字面完全一致 > 时长更长。 */
export function rankCandidate(cand, wantName) {
  const wantTags = versionTags(wantName);
  const candTags = versionTags(`${str(cand && cand.name)} ${str(cand && cand.album)}`);
  const hit = [...wantTags].some((t) => candTags.has(t));
  const exact = exactTitle(str(cand && cand.name), str(wantName));
  return (hit ? 10000 : 0) + (exact ? 1000 : 0) + Math.min(999, (Number(cand && cand.duration) || 0) / 100);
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
  /* 0.3.0：版本词按「目标要不要」判 —— 对得上 +18，对不上只轻扣 8（不再一票否决）。 */
  const wantTags = versionTags(str(want.name));
  const candTags = versionTags(`${rawName} ${str(cand && cand.album)}`);
  const tagHit = [...wantTags].some((t) => candTags.has(t));
  const extraTags = [...candTags].filter((t) => !wantTags.has(t));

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

  /* 0.3.0：命中的版本词不扣；对不上的版本词只扣 8 一次（封顶 24），
     这样"目标不带 Live、候选只有 Live 版"仍然能过线被放出来。 */
  const hits = extraTags.length ? extraTags : [];
  if (hits.length) {
    const penalty = Math.min(24, 8 * hits.length);
    pts -= penalty;
    reasons.push(`版本不同(${hits.join(',')}) -${penalty}`);
  } else if (wantTags.size && !tagHit) {
    pts -= 6;
    reasons.push('没拿到要的版本 -6');
  }
  if (tagHit) {
    const same = [...wantTags].filter((t) => candTags.has(t));
    pts += 18;
    reasons.push(`版本吻合(${same.join(',')}) +18`);
  }
  if (/[\(\（\[\【]/.test(rawName) && !tagHit && !hits.length) { pts -= 8; reasons.push('带括号版本备注 -8'); }

  if (cand && cand.mv) { pts += 6; reasons.push('有 MV +6'); }
  if (cand && Number(cand.fee) === 8) { pts -= 5; reasons.push('付费/无版权(fee=8) -5'); }

  return { score: Math.round(pts * 10) / 10, reasons };
}

/**
 * 网易云 songId → 可播直链。
 *
 * 0.2.48：优先用本地网易云客户端的 MUSIC_U 调会员接口（320k / 无损）；
 * 0.2.49：MUSIC_U 明文 session 优先；-110/-460/301 自动重读本地 Cookies 再试一次。
 * 没有本地登录态、接口失败或这首本身没版权时，再回退原来的匿名 outer/url。
 * 参数顺序改成 (cfg, songId)，因为取链要知道音质档和本地 Cookie。
 * 返回 { ok, url, bytes, bitrate, level, tier, via, error }
 */
/** 0.2.83：从「配置的那一档」开始往下排（含自己），库里没有就整条都试。 */
export function tierLadder(order, start) {
  const list = (order || []).filter(Boolean);
  const i = list.indexOf(str(start));
  return i < 0 ? list.slice() : list.slice(i);
}

export async function neteaseUrl(cfg, songId, timeoutMs = 8000, opts = {}) {
  const id = str(songId);
  if (!/^\d{4,}$/.test(id)) return { ok: false, error: `不是网易云歌曲 id：${id || '(空)'}` };
  let memberError = '';
  let cookie = '';
  try {
    cookie = await getNeteaseCookie(cfg);
  } catch (e) {
    memberError = `读本地登录态失败：${String((e && e.message) || e)}`;
  }

  if (cookie) {
    /* 0.2.83（用户口径）：能显示出时长 = 这一版以前在这家放过；现在放不了多半是掉档就没会员了。
       所以从配置档开始一级一级往下试（sq → 320 → 128），全试完才落到匿名 outer。 */
    const tiers = tierLadder(['sq', '320', '128'], opts.tier || neteaseTierOf(cfg));
    let authRetried = false;
    for (const tierId of tiers) {
      const params = neteaseTierParams(tierId);
      try {
        const q = `ids=${encodeURIComponent(JSON.stringify([id]))}`
          + `&level=${encodeURIComponent(params.level)}`
          + `&encodeType=${encodeURIComponent(params.encodeType)}`;
        const r = await fetch(`https://music.163.com/api/song/enhance/player/url/v1?${q}`, {
          headers: {
            'User-Agent': UA,
            Referer: 'https://music.163.com/',
            Cookie: `MUSIC_U=${cookie}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const j = await r.json();
        const d = (j && j.data && j.data[0]) || null;
        if (j && j.code === 200 && d && str(d.url)) {
          /* 0.2.50：API 返回的主机节点可能 403（m704/m804 实测），直接换成可用节点。
             `d.size` 已经是完整文件大小（实测和 m701 返回的 Content-Range 一致），
             不再对原链接做 HEAD，避免白等约 80ms。 */
          const rawUrl = str(d.url);
          const url = neteaseFastCdnUrl(rawUrl, Number(d.br) || 0);
          return {
            ok: true,
            url,
            rawUrl,
            bytes: Number(d.size) || 0,
            bitrate: Number(d.br) || 0,
            level: str(d.level) || params.level,
            tier: params.tier,
            via: 'member',
          };
        }

        /* 0.2.49：保存的 MUSIC_U 失效 → 丢掉 session，重新从本地 Cookies 解一次，再试一遍。
           只重试一次，避免接口一直 -110 时递归。 */
        const authFail = j && (j.code === -110 || j.code === -460 || j.code === 301);
        if (authFail && !opts.retried && !authRetried) {
          authRetried = true;
          const fresh = await refreshNeteaseCookie(cfg);
          if (fresh.ok && fresh.cookie) {
            return neteaseUrl(cfg, id, timeoutMs, { ...opts, retried: true });
          }
          memberError = '保存的 MUSIC_U 已失效，自动重读本地 Cookies 也没拿到新的';
          break;
        }
        memberError = authFail && j.code === -110
          ? '本地 MUSIC_U 已失效（-110）'
          : `会员接口没给直链（code=${str(j && j.code) || '空'}，试到 ${params.tier}）`;
      } catch (e) {
        memberError = `会员接口请求失败：${String((e && e.message) || e)}`;
      }
    }
  } else if (!memberError) {
    memberError = '没有本地网易云 MUSIC_U';
  }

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
        error: `这首是 VIP / 版权受限：网易云直链只返回试听页/404${memberError ? `（${memberError}）` : ''}`,
      };
    }
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    if (!/audio\//.test(type)) return { ok: false, error: `拿到的是 ${type || '未知类型'}` };
    return { ok: true, url, bytes: len, bitrate: 128, tier: '128', via: 'outer' };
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
    // 0.3.0：Live 只在排序上优先（下面 kugouLookup 用），不再决定"能不能算同一首"。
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
        // 0.3.0（用户口径）：版本词不再当「两首歌」——底名相同 + 歌手对得上就算同一首，
        // 版本只影响排序（kugouLookup 里 Live 优先、字面一致优先）。
        exact: softPair(it.name, it.singer, nm, ar),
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
  /* 0.3.0（用户口径）：版本词只排先后，不再一票否决 ——
     目标标了 Live 的，Live 版排前面；没标 Live 的，字面一致的排前面；
     再往后按时长取最长。所以这里统一用 rankCandidate 排序。 */
  if (exact.length) {
    const best = exact.slice().sort((a, b) => rankCandidate(b, name) - rankCandidate(a, name))[0];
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
  /* 0.2.83：允许调用方显式指定这一趟要哪一档（降档链要用），`tier: false` 仍表示「客户端自己定」 */
  const tier = opts.tier === false ? '' : str(opts.tier || (cfg && cfg.kugouTier) || '');
  let hash = hashByTier(s, tier || '320');
  let albumId = str(s.albumId);
  let name = str(s.name || s.title);
  let artist = str(s.artist);
  let pick = null;
  let via = 'songinfo';
  let candidates = [];
  let hit = null;
  /* 4.0.0（用户口径 2026-12-05）：`direct` = 这一条是页面上「按记录点」的（搜索页/记忆页/
     此刻页/队列都带明确 ID）。那就只按传进来的 ID 放，绝不再拿歌名去搜一版出来 ——
     「版本对不上就回候选」这套只留给 AI 报名字（没有 ID）那一条路。
     以前的毛病：有 hash、只是 albumId 空，也会被拖去 kugouLookup 打分，打不过就回
     「没有完全对得上的版本，请按候选定准歌名/歌手」—— 那是给 AI 看的话，却弹给了用户。 */
  const direct = opts.direct === true;

  if ((!hash || !albumId) && !(direct && hash)) {
    const look = await kugouLookup(name, artist, str(s.mixSongId), str(hash));
    hit = look.hit;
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
      error: direct
        ? '这一版没有可播的酷狗 hash（放不了）'
        : (candidates.length ? '没有完全对得上的版本，请按候选定准歌名/歌手' : '不知道这首歌的 hash（搜不到）'),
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
  let authState = '';
  // 0.2.59：err_code=0、data 也有，但 play_url 是空串 —— 会员过期/付费歌，酷狗一条直链都不给。
  let sawEmptyUrl = false;
  // 0.2.59：30010 = 这一档音质的 hash 在酷狗已经没有资源了（返回 data:[]）。
  // 高品/无损常有、但默认 128k 还在 —— 所以按「高→低」依次降级，别把整首歌判死。
  const tierHash = hash;
  const spareHash = [str(hit && hit.hash), str(s.hash)]
    .find((h) => h && h.toUpperCase() !== tierHash.toUpperCase()) || '';
  const hashPlan = [tierHash, spareHash].filter(Boolean);
  let downgraded = false;
  if (userId && token) {
    try {
      // 0.2.1：songinfo 偶发超时/被重置时只打一次会直接掉到匿名兜底，
      // 付费歌（fee=3）兜底又没有直链，面板就会报「取链失败（）」并停掉接力。
      // 这里对同一首歌再用同一枚 token 重试一次；仍是失败才走兜底。
      let j = null;
      for (const useHash of hashPlan) {
        const p = {
          srcappid: '2919',
          clientver: '20000',
          clienttime: String(Date.now()),
          mid: str(cfg && cfg.kugouMid),
          uuid: str(cfg && cfg.kugouMid),
          dfid: str(cfg && cfg.kugouDfid),
          appid: '1014',
          platid: '4',
          hash: useHash,
          album_id: albumId,
          token,
          userid: userId,
        };
        p.signature = kugouSign(p);
        const qs = Object.keys(p).map((k) => `${k}=${encodeURIComponent(p[k])}`).join('&');
        let gotNoRes = false;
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
            const freePart = Number(d.is_free_part) || 0;
            const br = Number(d.bitrate) || 0;
            // 0.2.59：会员过期时接口不报错，只给一段 128k 试听 —— 必须说清楚，不能当「正常播」。
            // 只认服务端的 is_free_part：用户自己把音质设成 128 时，128k 是正常结果，不能误判成会员过期。
            const vipExpired = freePart > 0;
            // 0.2.60：真放出来的结果当证据回写探针缓存（拿到 320k → 会员有效；
            // 只给试听 → 会员过期），卡片上的「登录状态」跟着立刻改口。
            try { noteKugouEvidence({ bitrate: br, freePart }); } catch { /* 回写失败不影响这次播放 */ }
            return {
              ok: true, url: str(d.play_url), bitrate: br,
              hash: useHash, albumId, name, artist, via, pick, mixSongId, freePart,
              durationMs: Number(d.timelength) || 0,
              vipExpired,
              downgraded: downgraded || useHash !== tierHash,
              state: vipExpired ? KUGOU_STATE.vipExpired : KUGOU_STATE.ok,
              note: vipExpired
                ? kugouStateText(KUGOU_STATE.vipExpired)
                : (useHash !== tierHash ? '这首歌的高品/无损已没有资源，自动降到 128k' : ''),
            };
          }
          // 这一档没资源：换下一档，不用再重试同一档
          if (j && Number(j.err_code) === 30010) { gotNoRes = true; break; }
          if (j && Number(j.err_code) === 0 && !d.play_url) sawEmptyUrl = true;
          if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
        }
        if (!gotNoRes) break; // 不是「没资源」（超时/网络），别盲目降级
        if (useHash !== spareHash) downgraded = true;
      }
    } catch { /* 落匿名兜底 */ }
    via = 'trackercdn';
  } else {
    authState = KUGOU_STATE.noLogin;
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
      return {
        ok: true, url: str(urls[0]), bitrate: 128, hash, albumId, name, artist, via, pick, mixSongId,
        durationMs: Number(hit && hit.duration) > 0 ? Number(hit.duration) * 1000 : 0,
        state: authState || KUGOU_STATE.ok,
        note: authState ? '酷狗登录已失效，这条是匿名 128k 直链' : '',
      };
    }
    if (opts.autoRefresh && lastErrCode === 30020) {
      // 30020 = 登录态被拒：先拿浏览器里的登录态重取一次 token，取到就重试取链。
      const rf = await kugouAutoRefresh(cfg);
      if (rf && rf.ok && rf.saved) {
        const retry = await kugouUrl(cfg, s, timeoutMs, { ...opts, autoRefresh: false });
        return { ...retry, autoRefresh: true };
      }
      // 用户口径：走到这里说明「本地有 token，但被 30020 拒了」，重取又没成功 ——
      // 无论内部是没抓到还是抓到不能用，对用户一律是「登录已失效，请重新扫码登录」。
      const state = KUGOU_STATE.loginExpired;
      return {
        ok: false,
        hash,
        albumId,
        pick,
        authExpired: true,
        needLogin: true,
        state,
        errCode: 30020,
        refreshError: String((rf && (rf.error || rf.text)) || ''),
        error: kugouStateText(state),
      };
    }
    if (lastErrCode === 30020) {
      return {
        ok: false,
        hash,
        albumId,
        pick,
        authExpired: true,
        needLogin: true,
        state: KUGOU_STATE.loginExpired,
        errCode: 30020,
        error: kugouStateText(KUGOU_STATE.loginExpired),
      };
    }
    if (authState === KUGOU_STATE.noLogin) {
      return {
        ok: false, hash, albumId, pick,
        needLogin: true, authExpired: false, state: KUGOU_STATE.noLogin,
        error: kugouStateText(KUGOU_STATE.noLogin),
      };
    }
    // 降级到最低档还是 30010 → 这首歌在酷狗真没有可播资源了（下架/没版权），跟登录无关。
    if (lastErrCode === 30010) {
      return {
        ok: false, hash, albumId, pick,
        state: KUGOU_STATE.unavailable, errCode: 30010,
        error: kugouStateText(KUGOU_STATE.unavailable),
      };
    }
    // 登录通、err_code 也是 0，但两档 hash 都没给 play_url。
    // 0.2.60：以前一律说「会员过期」—— 会员续上以后《雪霁天光》这类付费数字专辑
    // 照样没直链，提示就错了。这里先确认会员到底有没有（探针 5 分钟内复用），再分三种说法：
    //   会员有效 → 这首要单独买；会员过期 → 会员过期；查不成 → 中性说法。
    if (sawEmptyUrl && !lastErrCode) {
      let probe = null;
      try { probe = await kugouEnsureProbe(cfg, 90 * 1000); } catch { /* 探针失败按「查不成」说 */ }
      const st = String((probe && probe.state) || (kugouLastState() && kugouLastState().state) || '');
      if (st === KUGOU_STATE.ok) {
        return {
          ok: false, hash, albumId, pick,
          state: KUGOU_STATE.paid, errCode: 0,
          error: kugouStateText(KUGOU_STATE.paid),
        };
      }
      if (st === KUGOU_STATE.vipExpired) {
        return {
          ok: false, hash, albumId, pick,
          state: KUGOU_STATE.needVip, errCode: 0, vipExpired: true,
          error: kugouStateText(KUGOU_STATE.needVip),
        };
      }
      return {
        ok: false, hash, albumId, pick,
        state: KUGOU_STATE.noLink, errCode: 0,
        error: kugouStateText(KUGOU_STATE.noLink),
      };
    }
    const why = lastErrCode
      ? `err_code=${lastErrCode}`
      : (str(j && (j.error || j.msg || j.err_code)) || 'trackercdn 没返回直链');
    return { ok: false, error: `取链失败（${why}）`, hash, albumId, pick, state: KUGOU_STATE.error };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), hash, albumId, state: authState || KUGOU_STATE.error };
  }
}

/**
 * 网易云：搜一次，返回排好序的候选（不替 AI 做最终选择）。
 * 0.1.45：AI 先把正式歌名+原唱定准；这里只认「歌名完全一致 + 歌手对得上」的候选。
 */
/** 0.2.51：歌名只归一「写法」（全角括号/全角空格），**不动 (Live)/(伴奏) 这类版本标记**。 */
function normTitleText(t) {
  return str(t)
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function neteaseCandidates(name, artist, timeoutMs = 8000) {
  /* 0.2.51：全角括号/全角空格会让「完全一致」永远对不上（`消愁（Live）` 实测 exact=0）。
     这里只归一**写法**，版本标记 (Live)/(伴奏) 原样保留 —— 版本不同仍是两首歌。 */
  const nm = normTitleText(name);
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
        exact: softPair(it.name, candArtist, nm, ar),
      };
    }).sort((a, b) => b.score - a.score);
    return { ok: true, total: list.length, list };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), list: [] };
  }
}

/** 0.3.0：底名 + 歌手对得上就认这一首；有多版时按 rankCandidate 取最优，不再要求唯一。 */
export async function neteasePickByName(name, artist, timeoutMs = 8000) {
  const r = await neteaseCandidates(name, artist, timeoutMs);
  if (!r.ok) return null;
  const exact = r.list.filter((c) => c.exact);
  if (!exact.length) return null;
  return exact.slice().sort((a, b) => rankCandidate(b, name) - rankCandidate(a, name))[0];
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
  if (exact.length) {
    const hit = exact.slice().sort((a, b) => rankCandidate(b, name) - rankCandidate(a, name))[0];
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

/**
 * 0.2.62：这首歌在**另一个音源**里能不能放 —— 失败提示框上那个「换网易云放」按钮的数据来源。
 *
 * 用户口径：换源就走 MPV，不经客户端；数据库里记过的直接用，不要每次重搜。
 *   1. 先查本地记录（`songalts.altFromRecords`），命中就 0 请求返回；
 *   2. 没记录：网易云侧按「歌名 + 歌手」搜一次，拿到 id 后**真打一次 neteaseUrl 验活**
 *      （实测 158ms），验不过就不给按钮 —— 免得点了又失败；
 *   3. 酷狗侧按「歌名」搜一次，取同名同歌手那条的 hash / albumId / MixSongID；
 *   4. 拿到就落记录，下次同一首秒回。
 *
 * 只返回「另一源」那一个最靠谱的版本，不做多版本列表（提示框就那么大）。
 * 返回 null 表示另一源也没戏，调用方只显示原因。
 */
/** 0.2.63：换源记录多久算「还是新鲜的」——10 分钟内直接用，超过就花 250ms 重验一次。 */
const ALT_RECORD_TTL_MS = 10 * 60 * 1000;

/**
 * 0.2.63：这条「另一源」的结论现在还能不能真放。
 * 真打一次取链接口 —— 宁可多花 250ms，也不能给一个点了必失败的按钮。
 * 128k 试听（vipExpired）不算「能放」：用户要听整首，不是听 30 秒。
 */
async function altPlayable(cfg, alt, timeoutMs = 10000) {
  try {
    if (alt.kind === 'netease') {
      if (!str(alt.id)) return false;
      const u = await neteaseUrl(cfg, alt.id);
      return Boolean(u && u.ok && !u.vipExpired);
    }
    if (alt.kind === 'kugou') {
      if (!/^[0-9A-Fa-f]{32}$/.test(str(alt.hash))) return false;
      const m = await kugouUrl(cfg, {
        title: str(alt.title), artist: str(alt.artist), hash: str(alt.hash),
        albumId: str(alt.albumId), mixSongId: str(alt.mixSongId),
      }, timeoutMs);
      return Boolean(m && m.ok && !m.vipExpired);
    }
  } catch { /* 网络问题就当验不过，不给按钮 */ }
  return false;
}

/**
 * 0.2.62：这首歌在**另一个音源**里能不能放 —— 失败提示框上那个「换网易云放 / 换酷狗放」按钮的数据来源。
 *
 * 用户口径：换源就走 MPV，不经客户端；数据库里记过的直接用，不要每次重搜。
 *   1. 先查本地记录（`songalts.altFromRecords`），命中且没过期就 0 请求返回；
 *      记录超过 7 天、或者这一源出过「放不了」的坏消息 → 重验一次，验不过就删记录重新搜；
 *   2. 网易云侧按「歌名 + 歌手」搜一次，拿到 id 后真打 neteaseUrl 验活；
 *   3. 酷狗侧按「歌名」搜一次，取同名那几条的 hash，**并发验活最多 3 条**，第一条真能放的胜出
 *      （0.2.63：以前只取第一条不验活，结果常常推回去的还是付费版）；
 *   4. 拿到就落记录，下次同一首秒回。
 *
 * 只返回「另一源」那一个最靠谱的版本，不做多版本列表（提示框就那么大）。
 * 返回 null 表示另一源也没戏，调用方只显示原因。
 */
export async function altAcross(cfg, kind, title, artist, timeoutMs = 4000) {
  const k = str(kind).toLowerCase();
  const nm = str(title);
  const ar = str(artist);
  if (!nm || (k !== 'kugou' && k !== 'netease')) return null;

  const rec = altFromRecords(k, nm, ar);
  if (rec && (rec.id || rec.hash)) {
    const fresh = Date.now() - (Number(rec.okAt || rec.at) || 0) < ALT_RECORD_TTL_MS;
    const bad = badOf(rec.kind, nm, ar);
    if (fresh && !bad) return { ...rec, via: 'record' };
    if (await altPlayable(cfg, rec)) {
      if (bad) { try { forgetBad(rec.kind, nm, ar); } catch { /* 清不掉不影响 */ } }
      try { rememberAlt(k, nm, ar, { ...rec, okAt: Date.now() }); } catch { /* 刷不上不影响这次 */ }
      return { ...rec, via: 'record-verified' };
    }
    try { forgetAlt(k, nm, ar); } catch { /* 删不掉也会被下次验活拦住 */ }
  }

  if (k === 'kugou') {
    let id = cachedId(nm, ar);
    let name = nm;
    let singer = ar;
    if (!id) {
      let r = await neteaseResolve({ name: nm, artist: ar }, timeoutMs);
      if (!r.ok && Array.isArray(r.candidates) && r.candidates.length) {
        // 同名多版时 neteaseResolve 会拒；这里只要「歌名完全相等」的第一条
        const c = r.candidates.find((x) => str(x.name) === nm);
        if (c && c.id) r = { ok: true, id: c.id, name: c.name, artist: c.artist };
      }
      if (!r.ok || !r.id) return null;
      id = str(r.id);
      name = str(r.name) || nm;
      singer = str(r.artist) || ar;
    }
    const u0 = await neteaseUrl(cfg, id);
    if (!u0.ok || u0.vipExpired) return null;
    const alt = {
      kind: 'netease', id, title: name, artist: singer,
      bitrate: Number(u0.bitrate) || 0, backend: 'mpv-netease', via: 'search',
      fee: Number(r.fee) || 0,
    };
    rememberAlt(k, nm, ar, alt);
    return alt;
  }

  // 网易云放不了 → 找酷狗那一版：先同名，再 exact，最多验 3 条
  const r = await kugouCandidates(nm, ar);
  const list = Array.isArray(r && r.list) ? r.list : [];
  const same = list.filter((c) => str(c.name) === nm);
  const pool = (same.length ? same : list.filter((c) => c.exact))
    .filter((c) => /^[0-9A-Fa-f]{32}$/.test(str(c.hash)))
    .slice(0, 3);
  if (!pool.length) return null;
  const checked = await Promise.all(pool.map(async (hit) => {
    const alt = {
      kind: 'kugou',
      hash: str(hit.hash), highHash: str(hit.highHash), sqHash: str(hit.sqHash),
      albumId: str(hit.albumId), mixSongId: str(hit.mixSongId),
      title: str(hit.name) || nm, artist: str(hit.singer) || ar,
      backend: 'mpv-kugou', via: 'search',
      fee: Number(hit.fee) || 0,
    };
    return { alt, ok: await altPlayable(cfg, alt) };
  }));
  const found = checked.find((x) => x.ok);
  if (!found) return null;
  rememberAlt('netease', nm, ar, found.alt);
  return found.alt;
}
