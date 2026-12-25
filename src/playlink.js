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
import { kugouSign, kugouSearch, kugouToken, kugouUserid, kugouAutoRefresh, KUGOU_STATE, kugouStateText, kugouLastState, kugouEnsureProbe, noteKugouEvidence, kugouVipCached, KUGOU_TOKEN_TTL_MS } from './kugoupanel.js';
import { getNeteaseCookie, refreshNeteaseCookie, neteaseTierOf, neteaseTierParams, neteaseVipCached } from './neteasepanel.js';
import { altFromRecords, rememberAlt, forgetAlt, forgetBad, badOf } from './songalts.js';
import { cachedId } from './songid.js';
import { accountOf, freeTier } from './acctgate.js';
import { markAuthLost, markAuthOk } from './authlost.js';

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
    128k 只能走 m7/m8（m701 对 128k 会 400）。
    2026-12-06（用户报障：点《十年》「怎么都放不出来」）：新版会员链带 `vuutv=` 签名，
    签名和节点绑在一起 —— m1x 系（m10）的链换到 m701 一律 403，
    而 m70x/m80x 系的链换到 m701 照旧 206。所以 m1x 原样保留，其余照旧改写。 */
export function neteaseFastCdnUrl(raw, bitrate = 0) {
  const u = str(raw);
  const m = u.match(NETEASE_CDN_HOST_RE);
  if (!m) return u;
  const host = String(m[2] || '').toLowerCase();
  /* m10 / m101 / m102 … 这一族链的签名只在自己的节点上有效 */
  if (/^m1\d*$/.test(host)) return u;
  const br = Number(bitrate) || (host === 'm7' || host === 'm8' ? 128000 : 320000);
  if (br <= 192000) {
    if (NETEASE_CDN_128_HOSTS.has(host)) return u;
    return u.replace(NETEASE_CDN_HOST_RE, (_, proto) => `${proto}m8.music.126.net/`);
  }
  if (NETEASE_CDN_HIGH_HOSTS.has(host)) return u;
  return u.replace(NETEASE_CDN_HOST_RE, (_, proto) => `${proto}${NETEASE_CDN_PREFERRED_HOST}.music.126.net/`);
}

/** 探一条会员直链能不能真拉到音频。
    2026-12-06（重建取链判断）：坏节点很会装 —— m701 对过期签名会回
    **HTTP 403 + `content-type: audio/mpeg` + 150 字节 HTML**，只看 content-type 会被骗。
    所以这里要看**头几个字节**：`ID3` 或 MP3 frame sync（0xFF 0xEx）才算真音频，
    以 `<`（HTML）开头的一律判死。坏链在 MPV 那边表现为「打不开 → 立刻 EOF → 静默跳下一首」，
    用户看到的是「点了这首，放出来的是另一首」，所以取链时必须先探。 */
export async function neteaseLinkAlive(url, timeoutMs = 3500) {
  if (!url) return false;
  try {
    const r = await fetch(String(url), {
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Range: 'bytes=0-3' },
      signal: AbortSignal.timeout(Math.max(1200, Math.min(Number(timeoutMs) || 3500, 3500))),
    });
    if (!r.ok) return false;
    if (!/audio\//.test(str(r.headers.get('content-type')).toLowerCase())) return false;
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length < 2) return false;
    if (b[0] === 0x3C) return false;                       // '<' → HTML 错误页
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true;   // "ID3"
    if (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0) return true;           // MP3 frame sync
    return false;
  } catch {
    return false;
  }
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

/* 2026-12-06（用户口径）：多歌手按「重叠率」判，不按整串字面对。
   三个歌手对得上两个（66.7%）→ 同一首；只对一个（33%）→ 不是。
   分母取双方较大的歌手数，所以「周杰伦」对不上「周杰伦/李硕/张鑫」。 */
const ARTIST_SEP = /[\/\\、,，&＆丨|×]+|\b(?:feat|ft|vs)\.?\s*/i;

function artistNames(text) {
  return str(text)
    /* 2026-12-10：QQ 的歌手常带别名括号「邱振哲 (Qiu Pika)」，
       原来括号里的英文会把整串拼成 qiupika 一整块，跟「邱振哲」一个字都对不上，
       于是明明搜到同一首也报「没有这首歌」。这里先把括号/方括号里的别名扔掉。 */
    .replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ')
    .split(ARTIST_SEP)
    .map((x) => normArtist(x))
    .filter(Boolean);
}

function artistHit(candArtist, wantArtist) {
  const w = artistNames(wantArtist);
  const c = artistNames(candArtist);
  if (!w.length) return true;      // 我们这边没歌手，无从比，不拦
  if (!c.length) return false;
  const set = new Set(c);
  const hit = w.filter((a) => set.has(a)).length;
  const max = Math.max(w.length, c.length);
  if (hit / max > 0.6) return true;
  /* 去掉别名后仍整串不等时，再给一次「包含」的机会（名字≥3 个字，避免短名乱撞） */
  return w.some((a) => a.length >= 3 && c.some((x) => x.includes(a) || a.includes(x)));
}
/**
 * 0.2.85（用户口径）：点歌名必须**歌名完全一致 + 歌手对得上**才算这一首。
 * 起因（2026-12-01 现场）：点《雪霁天光》/世界之外，MPV·QQ 那边按「同名 10 分 / 同歌手 6 分」打分，
 * 列表里根本没有这首歌，结果「歌手命中 +6」过线，把同一歌手的《重写宇宙》放了出来。
 */
/* 4.0.27（用户报障 2026-12-11《花妖》）：选项里选的是「女生版」，模型交给插件的是
   歌名=花妖、歌手=小秋雅，而网易云那条的正式标题是「花妖 (女生版)」/小秋雅 ——
   严格等名把唯一对得上的那条挡在外面，连搜 6 次全报「没有完全对得上的版本」，
   最后退回去放刀郎原唱。这里放宽一条很窄的口子：**歌手整组完全同名**时，
   允许候选标题 = 查询标题 + 一个版本后缀（括号可有可无）。 */
const VERSION_TAIL_RE = /^[（(【\[]?(?:女生版|女声版|女版|男生版|男声版|男版|甜美女声版|女声|男声|吴语版|粤语版|闽南语版|方言版|dj版|dj|伴奏|纯音乐|翻唱|重制版|新版|原唱版|live|现场|演唱会|livehouse|unplugged|remix)[)）】\]]?$/i;

/** 歌手整组同名（不是 0.6 重叠）：小秋雅 vs 小秋雅 → true；小秋雅 vs 小秋雅/某某 → false。 */
function artistSame(candArtist, wantArtist) {
  const w = artistNames(wantArtist);
  const c = artistNames(candArtist);
  if (!w.length || !c.length) return false;
  return w.length === c.length && w.every((a) => c.includes(a));
}

/** 4.0.27（用户报障 2026-12-11 榜单点歌）：版本后缀不止那十来个词。
    实测《我好想你 (苏打绿版)》/苏打绿 —— QQ 列表里这条叫《我好想你》、专辑叫
    《秋：故事（苏打绿版）》，后缀「苏打绿版」不在词表里，于是点歌回「没有这首歌」。
    这里统一认「括号里以『版』结尾、8 字以内」的写法（苏打绿版/演唱会版/重制版…）。 */
function isVersionTail(tail) {
  const raw = str(tail).trim();
  if (!raw) return false;
  if (VERSION_TAIL_RE.test(raw)) return true;
  const t = raw.replace(/^[（(【\[]+/, '').replace(/[)）】\]]+$/, '').replace(/\s+/g, '').toLowerCase();
  return t.length > 0 && t.length <= 8 && t.endsWith('版');
}

/** 候选名与查询名之一 = 另一个 + 版本后缀（两个方向都认：
    「花妖 (女生版)」对「花妖」、「我好想你」对「我好想你 (苏打绿版)」）。 */
function titleWithVersion(candName, wantName) {
  const c = normTitleText(candName).toLowerCase().replace(/\s+/g, '');
  const w = normTitleText(wantName).toLowerCase().replace(/\s+/g, '');
  if (!c || !w || c === w) return false;
  if (c.startsWith(w)) return isVersionTail(c.slice(w.length));
  if (w.startsWith(c)) return isVersionTail(w.slice(c.length));
  return false;
}

/** 歌名里带括号的版本标记（「苏打绿版」「女生版」「Live」…），用来在候选里挑对应那一版。 */
export function versionTokens(text) {
  const out = [];
  const raw = str(text);
  const re = /[（(【\[]([^）)】\]]+)[)）】\]]/g;
  let m = null;
  while ((m = re.exec(raw))) {
    const inside = str(m[1]).trim();
    if (inside && isVersionTail(inside)) out.push(inside.toLowerCase().replace(/\s+/g, ''));
  }
  return out;
}

export function strictPair(candName, candArtist, wantName, wantArtist) {
  if (exactTitle(candName, wantName) && artistHit(candArtist, wantArtist)) return true;
  return titleWithVersion(candName, wantName) && artistSame(candArtist, wantArtist);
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

/* 2026-12-06（用户口径）：版本词不再是「同一首」的理由。
   歌名去空格后必须完全相等（`消愁` ≠ `消愁 (Live)`），歌手按重叠率 > 60% 判。
   以前那套「剥掉括号和 Live 标记再比」（softPair）已删除。 */

/** 去掉歌名尾部的版本括号：「我好想你 (苏打绿版)」→「我好想你」，「消愁 (Live)」→「消愁」。
    只在括号内容确实是版本标记时才剥，`蜉蝣志 (DJ版)` 这类剥掉会变成另一首歌的，也不剥。 */
export function baseTitleOf(name) {
  const raw = str(name).trim();
  const m = raw.match(/^(.*?)\s*[（(【\[](.*?)[)）】\]]\s*$/);
  if (!m) return raw;
  const base = m[1].trim();
  if (!base) return raw;
  if (!isVersionTail(m[2])) return raw;
  return base;
}

/** 同一首里挑最优的那条：版本词吻合 > 字面完全一致 > 时长更长。 */
export function rankCandidate(cand, wantName) {
  const wantTags = versionTags(wantName);
  const toks = versionTokens(wantName);
  const candText = `${str(cand && cand.name)} ${str(cand && cand.album)}`.toLowerCase();
  /* 4.0.27：歌名带「苏打绿版」这类后缀时，候选的**专辑名**里带同一个后缀的那条优先
     （《我好想你》/《秋：故事（苏打绿版）》对《我好想你 (苏打绿版)》）。 */
  const tokHit = toks.some((t) => candText.replace(/\s+/g, '').includes(t));
  const candTags = versionTags(candText);
  const hit = tokHit || [...wantTags].some((t) => candTags.has(t));
  const exact = exactTitle(str(cand && cand.name), str(wantName));
  /* 4.0.27：点的是普通版（歌名不带任何版本词）时，别再挑到「Live/翻唱」那条 ——
     以前只按时长，演唱会版比录音室长，会被排到前面（实测《晴天》挑中 2004 演唱会 Live）。 */
  const offVer = (!wantTags.size && !toks.length && candTags.size) ? 500 : 0;
  /* 4.0.38（用户口径 2026-12-22）：超过 360 秒的（加长版/整轨/串烧，《不醉不会》QQ 437 秒那条）
     不再靠「越长越优先」占便宜；360 秒以内照旧按长度做细微区分。 */
  const durPart = Number(cand && cand.duration) > 360 ? 0 : Math.min(999, (Number(cand && cand.duration) || 0) / 100);
  return (hit ? 10000 : 0) + (exact ? 1000 : 0) - offVer + durPart;
}

function exactTitle(candName, wantName) {
  // 只归「写法」（全角括号、全角空格），不剥括号里的内容：
  // `蜉蝣志 (DJ版)` 不是 `蜉蝣志`，两者仍是两首歌。
  const c = normTitleText(candName).toLowerCase().replace(/\s+/g, '');
  const w = normTitleText(wantName).toLowerCase().replace(/\s+/g, '');
  return !!c && c === w;
}
const BAD_WORDS = ['cover', '翻唱', '翻自', '片段', '伴奏', '钢琴', '纯音乐', '吉他', '口琴',
  'dj', 'remix', '女声', '男声', '慢速', '降调', '升调', 'live', '现场',
  '铃声', '消音', '和声', '八音盒', '童声', '变调', '加速', '电音', '抖音',
  'acoustic', 'instrumental', 'karaoke', 'demo', '伴奏版', '纯享'];
const OTHER_VERSION_WORDS = BAD_WORDS.filter((w) => w !== 'live' && w !== '现场');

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
  /* 4.0.38（用户口径 2026-12-22）：超过 360 秒只轻减 3 分，不当第一选择；
     歌名+歌手都对的长曲（本来就 6 分多钟）加分仍在，不会因此被翻唱挤掉。 */
  if (dur > 360) { pts -= 3; reasons.push(`时长 ${Math.round(dur)}s 偏长 -3`); }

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

/**
 * 2026-12-06（用户口径）：网易云登录失效时该说什么。
 * 靠**历史会员到期日**（data/netease-vip.json）分清是「只是登录掉了」还是「会员真过期」，
 * 别把「会员还有效、只是要重新登录」说成没会员。opts.vip 可注入（自测用）。
 */
export function neteaseLoginHint(cfg, opts = {}) {
  let vip = opts.vip || null;
  if (!vip) {
    try { vip = neteaseVipCached(); } catch { /* 读不到缓存 */ }
  }
  const today = new Date().toISOString().slice(0, 10);
  const endDate = vip && vip.expireAt ? String(vip.expireAt).slice(0, 10) : '';
  const live = Boolean(vip && vip.vip === true) || (endDate ? endDate >= today : false);
  /* 4.0.29（用户口径）：放歌查出来的「登录已失效」要落到账号卡那一行，不能只弹一条提示 */
  if (live) {
    markAuthLost('netease', `会员到 ${endDate || '未过期'} 仍有效，直链要重新登录才给`);
    return {
      needLogin: true,
      vipEnd: endDate,
      live: true,
      text: `网易云登录已失效（会员到 ${endDate || '未过期'} 仍有效）：直链拿不到了，请重新登录（设置 → 网易云账号）`,
    };
  }
  markAuthLost('netease', '直链要重新登录才给');
  return {
    needLogin: true,
    vipEnd: endDate,
    live: false,
    text: '网易云登录已失效，请重新登录（设置 → 网易云账号）',
  };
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

  /* 4.0.29（用户口径）：「放歌前先做一个总的判断」。登录态和会员分两条看：
     已登录但明确没会员 → 只试 128k 这一档（免费歌照样给整首，VIP 歌本来也只会给试听/空链，
     先打 320/无损只是白等）；会员/未知 → 照老样子逐档试。 */
  const acct = accountOf('netease', cfg, { cookie });

  if (cookie) {
    /* 0.2.83（用户口径）：能显示出时长 = 这一版以前在这家放过；现在放不了多半是掉档就没会员了。
       所以从配置档开始一级一级往下试（sq → 320 → 128），全试完才落到匿名 outer。 */
    const tiers0 = tierLadder(['sq', '320', '128'], opts.tier || neteaseTierOf(cfg));
    const tiers = (opts.free === true || freeTier(acct)) ? ['128'] : tiers0;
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
             2026-12-06（用户报障：点《十年》怎么都放不出来）：光按节点名猜不够 ——
             新版链的签名和节点绑定，换错就是 403 + 150 字节 HTML，MPV 打不开就静默跳下一首。
             这里改成「候选链先探一下，能拉到 audio 才用」，全都不行就降一档继续试。 */
          const rawUrl = str(d.url);
          const bitrate = Number(d.br) || 0;
          const fast = neteaseFastCdnUrl(rawUrl, bitrate);
          const cands = [];
          const push = (u) => { if (u && !cands.includes(u)) cands.push(u); };
          push(fast);
          push(rawUrl);
          /* 兜底：同一串 path/query 换两个最常可用的节点再试。
             （有的签名跨节点有效；全都不行就是这一家真放不了，交给上层提示「请选其他源」。） */
          for (const h of ['m10', 'm701']) {
            push(rawUrl.replace(NETEASE_CDN_HOST_RE, (_, proto) => `${proto}${h}.music.126.net/`));
          }
          let picked = '';
          for (const c of cands) {
            if (await neteaseLinkAlive(c, timeoutMs)) { picked = c; break; }
          }
          if (!picked) {
            memberError = `会员接口给了链，但节点拉不到音频（403，试到 ${params.tier}）`;
            continue;
          }
          /* 网易云 4.0.29：取链成功 = 登录此刻是通的，撤掉账号卡上「登录已失效」那条 */
          try { markAuthOk('netease', { touch: false }); } catch { /* 不影响取链 */ }
          return {
            ok: true,
            url: picked,
            rawUrl,
            bytes: Number(d.size) || 0,
            bitrate,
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

  /* 2026-12-06（用户口径）：网易云跟酷狗同一套口径 —— 登录态失效（-110/-460/301、或根本没有 MUSIC_U）
     时，先用**历史会员到期日**（data/netease-vip.json，以前查过就一直在）分清：
     会员还有效 = 只是登录掉了（重新登录）；会员确实过期 = 续费。 */
  const authDead = !cookie || /-110|-460|301|MUSIC_U 已失效|没有本地网易云 MUSIC_U/.test(memberError || '');
  const authHint = async () => neteaseLoginHint(cfg);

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
      if (authDead) {
        const h = await authHint();
        return { ok: false, vip: true, needLogin: h.needLogin, vipEnd: h.vipEnd, error: h.text };
      }
      /* 4.0.5（用户报障：《光年之外》怎么点都不能播，隔十几秒又能播）：
         会员档逐档都返回 code=200 但没给链 → 这是接口这次限流没给，不是没会员、也不是没版权。
         标 retryable 让上层退避重试；别压成「要 VIP」把人引去会员那边。
         4.0.29：明确没会员时只试了 128k 免费档，code=200 空链就是「这首要会员」，不该说限流。 */
      const freeTried = opts.free === true || freeTier(acct);
      if (/code=200/.test(memberError || '') && !freeTried) {
        return { ok: false, retryable: true, error: '网易云这次没给链（接口 code=200 未返回直链，多半是限流）' };
      }
      return {
        ok: false,
        vip: true,
        error: `这首是 VIP / 版权受限：网易云直链只返回试听页/404${freeTried ? '（当前账号没会员，只试了 128k 免费档）' : ''}${memberError ? `（${memberError}）` : ''}`,
      };
    }
    if (!r.ok) {
      if (authDead) {
        const h = await authHint();
        return { ok: false, needLogin: h.needLogin, vipEnd: h.vipEnd, error: h.text };
      }
      return { ok: false, error: `HTTP ${r.status}` };
    }
    if (!/audio\//.test(type)) {
      if (authDead) {
        const h = await authHint();
        return { ok: false, needLogin: h.needLogin, vipEnd: h.vipEnd, error: h.text };
      }
      return { ok: false, error: `拿到的是 ${type || '未知类型'}` };
    }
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
        exact: strictPair(it.name, it.singer, nm, ar),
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
    const code = str(j && (j.err_code != null ? j.err_code : j.error));
    /* 4.0.41（用户口径 2026-12-25）：补 missing 语义 —— 酷狗 songinfo 对「这个 hash 不存在」
       明确回 err_code=30000（实测：真 hash 对得上歌名，假 hash 一律 30000）。
       只有这一种算「查无此 ID」，其它非 0（登录失效 / 限流 / 参数不全）都只是「核不了」，
       调用方保留原 ID 先播，不能把能放的歌当错 ID 清掉。 */
    if (code === '30000') {
      return { ok: false, missing: true, error: '酷狗查无此 hash' };
    }
    if (!j || j.err_code !== 0 || !str(d.song_name)) {
      return { ok: false, error: `酷狗详情失败（${code || '无数据'}）` };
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
  /* 4.0.29（用户口径）：明确不是会员就只拿 128k 的 hash —— 要 sq/320 只会回 30010 或 30 秒试听，
     先白等一轮。免费歌在 128k 就是整首，照样能放。 */
  const kgAcct = accountOf('kugou', cfg);
  const wantTier = opts.tier === false ? '' : str(opts.tier || (cfg && cfg.kugouTier) || '');
  const tier = (opts.free === true || freeTier(kgAcct)) ? '128' : wantTier;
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
      // 2026-12-06（用户口径）：页面上点的记录、当前源搜不到严格对得上的 → 就是「当前源没有这首歌」。
      error: direct
        ? '当前源没有这首歌'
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
  /* 4.0.29：这一档（用户选的音质）确实没资源 → 后面就算落到匿名 128k，也要说明「自动降到 128k」，
     不能悄悄降档还不吭声。 */
  let tierNoRes = false;
  /* 4.0.29（用户口径）：酷狗 token 是 24 小时整过期，过点之后会员歌必然被 30020 拒。
     所以在真去取链之前先判一次：票超龄 + 这首是付费/会员歌 → 直接把「登录已失效、请重新登录」回上去，
     省掉一轮白等，也让人提前知道要去扫码。免费歌不受影响（匿名 128k 照样整首）。 */
  const kgTokenAt = Number(cfg && cfg.kugouTokenAt) || 0;
  const kgStale = kgTokenAt > 0 && Date.now() - kgTokenAt >= KUGOU_TOKEN_TTL_MS;
  const paidSong = (Number(s.fee) || 0) > 0 || (hit && (Number(hit.fee) || 0) > 0);
  if (userId && token && kgStale && paidSong
    /* 已经明确没会员 / 这趟只要免费档：本来就不指望会员票，别拦下来 */
    && opts.free !== true && !freeTier(kgAcct)) {
    const vip = kugouVipCached(userId);
    const today = new Date().toISOString().slice(0, 10);
    const vipLive = !!(vip && vip.endDate && vip.endDate >= today && vip.expired !== true);
    markAuthLost('kugou', 'token 已满 24 小时，会员歌提前判失效');
    return {
      ok: false, hash, albumId, pick, mixSongId,
      needLogin: true, authExpired: true, preJudge: true,
      state: KUGOU_STATE.loginExpired,
      vipEnd: vipLive ? vip.endDate : (vip && vip.endDate) || '',
      error: vipLive
        ? `酷狗登录已满 24 小时自动失效（会员本身到 ${vip.endDate} 仍有效）：这首是会员歌，请重新扫码登录后再放`
        : '酷狗登录已满 24 小时自动失效：这首是会员歌，请重新扫码登录后再放',
    };
  }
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
        if (useHash === tierHash) tierNoRes = true;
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
      /* 4.0.29：拿链成功且登录态是好的 → 把「登录已失效」标记撤掉 */
      if (!authState || authState === KUGOU_STATE.ok) {
        try { markAuthOk('kugou'); } catch { /* 不影响取链 */ }
      }
      return {
        ok: true, url: str(urls[0]), bitrate: 128, hash, albumId, name, artist, via, pick, mixSongId,
        durationMs: Number(hit && hit.duration) > 0 ? Number(hit.duration) * 1000 : 0,
        downgraded: tierNoRes || downgraded,
        state: authState || KUGOU_STATE.ok,
        note: authState
          ? '酷狗登录已失效，这条是匿名 128k 直链'
          : ((tierNoRes || downgraded) ? '这首歌的高品/无损已没有资源，自动降到 128k' : ''),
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
      markAuthLost('kugou', '30020 拒了 token，重取也没成功');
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
      markAuthLost('kugou', '30020 拒了 token');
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
      /* 2026-12-06（用户口径）：本地连 userid/token 都没有时，先回后台登录态再取一次 ID；
         还是取不到，就用**历史记录的会员到期日**（data/kugou-vip.json，不会丢）来分辨：
           · 会员还没到期 → 取不到直链不是因为没会员，而是登录态掉了 → 提示重新扫码登录；
           · 会员已过期   → 提示续费（不用重新登录）；
           · 从没记录过   → 按登录失效提示（保守，别硬说会员过期）。 */
      if (opts.autoRefresh) {
        try {
          const rf = await kugouAutoRefresh(cfg);
          if (rf && rf.ok && rf.saved) {
            const retry = await kugouUrl(cfg, s, timeoutMs, { ...opts, autoRefresh: false });
            return { ...retry, autoRefresh: true };
          }
        } catch { /* 取不到就按会员时间判断 */ }
      }
      const vip = kugouVipCached(kugouUserid(cfg));
      const today = new Date().toISOString().slice(0, 10);
      const vipLive = !!(vip && vip.endDate && vip.endDate >= today && vip.expired !== true);
      if (vipLive) {
        const state = KUGOU_STATE.loginExpired;
        markAuthLost('kugou', `会员到 ${vip.endDate} 仍有效，登录态掉了`);
        return {
          ok: false, hash, albumId, pick,
          needLogin: true, authExpired: true, state,
          vipEnd: vip.endDate,
          error: `酷狗登录已失效（会员到 ${vip.endDate} 仍有效）：酷狗不给直链了，请重新扫码登录（设置 → 酷狗账号 → 登录并获取 ID）`,
        };
      }
      if (vip) {
        const state = KUGOU_STATE.vipExpired;
        return {
          ok: false, hash, albumId, pick,
          needLogin: false, authExpired: false, state,
          vipEnd: vip.endDate || '',
          error: `酷狗会员已于 ${vip.endDate || '之前'} 到期：续费后自动恢复（还取不到再重新扫码登录）`,
        };
      }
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

/* 4.0.5（用户报障：《光年之外》怎么点都不能播，而网易云明明有这首歌）：
   前端从「记录」那一行点歌时，会把行上的 ID 原样递过来 —— 那条记录的 ID 是酷狗的
   MixSongID（53214003，正好也是 8 位纯数字），到了网易云分支被当成网易云 songId，
   取链自然三档全空、还误报「要 VIP」。
   这里按 ID 查一次官方信息，用来确认「这个数字 ID 到底是哪首歌」。 */
export async function neteaseMetaById(songId, timeoutMs = 4000) {
  const id = str(songId);
  if (!/^\d{4,}$/.test(id)) return null;
  const hdrs = { 'User-Agent': UA, Referer: 'https://music.163.com/' };
  /* 4.0.41（用户口径 2026-12-25）：改成 v3 详情接口 —— 老接口只给歌名/歌手，不给版权位，
     所以《晴天》这种「条目在、但没有播放权」的歌非得等取链失败才发现，还把原因说成限流。
     v3 顺带返回 privileges：`st = -200` 就是「这源没这首歌的版权」（下架/无授权），
     只有这一种算无版权；`pl = 0` 不能当判据（未登录/非会员时 VIP 歌也是 0，会误杀）。 */
  try {
    const body = new URLSearchParams({ c: JSON.stringify([{ id }]) });
    const r = await fetch('https://music.163.com/api/v3/song/detail', {
      method: 'POST',
      headers: { ...hdrs, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    const s = j && j.songs && j.songs[0];
    /* 接口通了、但是这个 ID 在网易云根本不存在 → 明确告诉调用方「查无此号」，
       不能和「网络失败、不知道」混成同一个 null。 */
    if (!s) return { id, missing: true };
    const pv = (j.privileges && j.privileges[0]) || {};
    const st = Number(pv.st);
    return {
      id,
      name: str(s.name),
      artist: (s.artists || []).map((a) => str(a.name)).join('/'),
      duration: Math.round((Number(s.duration) || 0) / 1000),
      noCopy: st === -200,
      fee: Number(s.fee) || 0,
    };
  } catch {
    return null;
  }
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
        exact: strictPair(it.name, candArtist, nm, ar),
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
        // 2026-12-06（用户口径）：跨源也只认「歌名完全相等 + 歌手重叠 > 60%」的那条，不猜最像的。
        const c = r.candidates.find((x) => strictPair(x.name, x.artist, nm, ar));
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

  // 网易云放不了 → 找酷狗那一版：歌名完全相等 + 歌手重叠 > 60%，最多验 3 条
  const r = await kugouCandidates(nm, ar);
  const list = Array.isArray(r && r.list) ? r.list : [];
  const pool = list
    .filter((c) => strictPair(c.name, c.singer, nm, ar))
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

/* ==========================================================================
 * 4.0.30 汽水（Qishui）
 *
 * 汽水只有一条键：数字 track_id。取链走客户端签名 + spade 解密，最终交给 MPV 的是
 * 本机 127.0.0.1 的解密代理地址（`qishui.js` 里的 audioUrlFor）。
 * 会员曲必须汽水客户端保持登录；掉登录只有 30 秒试听，这里直接报「去客户端登录」。
 * ========================================================================== */

/** 按歌名+歌手在汽水里挑一版（只认歌名完全相等 / 开头一致 / 包含，取分最高那条）。 */
export async function qishuiResolve(s = {}, timeoutMs = 8000) {
  const { qishuiSearch } = await import('./qishui.js');
  const name = str(s.name || s.title);
  const artist = str(s.artist || s.singer);
  if (!name) return { ok: false, error: '没给歌名' };
  const key = artist ? `${name} ${artist}` : name;
  const r = await qishuiSearch(key, { page: 1, pagesize: 20 });
  const list = (r.list || []).map((x) => ({ ...x, score: scoreSong(x, { name, artist }) }));
  list.sort((a, b) => b.score - a.score);
  const hit = list.find((x) => strictPair(x.name, x.artist, name, artist)) || null;
  return {
    ok: Boolean(hit),
    id: hit ? hit.id : '',
    name: hit ? hit.name : '',
    artist: hit ? hit.artist : '',
    cover: hit ? hit.cover : '',
    vip: Boolean(hit && hit.vip),
    score: hit ? hit.score : 0,
    candidates: list.slice(0, 6).map((x) => ({
      name: x.name, artist: x.artist, duration: x.duration, id: x.id, qsId: x.id, cover: x.cover, vip: x.vip, score: x.score,
    })),
    error: hit ? '' : '汽水没有完全对得上的版本',
  };
}

/**
 * 汽水：{id} 或 {name, artist} → 可播地址（本机解密代理）。
 * 返回 { ok, url, id, title, artist, album, durationMs, quality, lyric, via, error }
 */
export async function qishuiUrl(cfg, s = {}, timeoutMs = 15000, opts = {}) {
  const { audioUrlFor, trackDetail, clientPresent } = await import('./qishui.js');
  if (!clientPresent()) return { ok: false, error: '没找到汽水客户端（SodaMusic.exe）' };
  let id = str(s.id || s.qsId);
  let title = str(s.name || s.title);
  let artist = str(s.artist);
  let via = 'id';
  let pick = null;
  const direct = opts.direct === true;
  /* 4.0.41 闸1：汽水 track_id 是 17~20 位纯数字。以前这里只要求「6 位以上数字」，
     网易云 10 位 id、酷狗 8 位 MixSongID 都能混进来，trackDetail 查回空记录 →
     报「汽水没给可用音频档」，其实压根没走搜索。形状不对就当没有 id，走搜索。 */
  if (!/^\d{17,20}$/.test(id)) {
    const r = await qishuiResolve({ name: title, artist }, timeoutMs);
    if (!r.ok || !r.id) {
      return { ok: false, error: direct ? '当前源没有这首歌' : (r.error || '汽水搜不到这首歌'), candidates: r.candidates || [] };
    }
    id = str(r.id);
    title = str(r.name) || title;
    artist = str(r.artist) || artist;
    pick = { name: r.name, score: r.score, via: 'search', idHit: false };
    via = 'search';
  }
  try {
    const d = await trackDetail(id, { fresh: true });
    const url = await audioUrlFor(id, { prefer: str(opts.tier) });
    return {
      ok: true,
      source: 'qishui',
      id,
      qsId: id,
      url,
      title: str(d.name) || title,
      artist: str(d.artist) || artist,
      album: str(d.album),
      cover: str(d.cover),
      durationMs: (Number(d.duration) || 0) * 1000,
      quality: str((d.streams.find((x) => x.url) || {}).quality),
      lyric: str(d.lyric),
      vip: Boolean(d.vip),
      via,
      pick,
    };
  } catch (e) {
    const msg = str(e && e.message);
    return {
      ok: false,
      error: /HTTP 4\d\d|未登录|登录/.test(msg) ? '汽水取链失败，去汽水客户端重新登录后再试' : `汽水取链失败：${msg}`,
      candidates: [],
    };
  }
}
