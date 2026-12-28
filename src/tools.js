/**
 * 四个工具：
 *   netease_play    — 点歌（搜歌 + 排到歌单最前 + 从第一首连播 + 记次数）
 *   netease_ledger  — 查点歌次数账本
 *   netease_quiet   — 查她现在静着说了什么 / 递过来的下一首
 *   netease_reco    — 看推荐（今天听点什么），要换一批就 refresh=true
 *
 * 描述刻意写短：工具声明每轮都进上下文，每个字都要反复付钱。
 */
import { playSongs, readLedger } from './python.js';
import { refresh as refreshPlaylists } from './playlists.js';
import { describeIdle, markIdleAnswered, peekIdle, recentIdleOffer } from './idle.js';
import { peekChain, markOrigin, beginUserTakeover, sameKey } from './chain.js';
import { stopSpeaking } from './speak.js';
import { peekRecommend } from './recommend.js';
// 0.17.39：来源开关 —— 工具读的、刷的必须是当前生效的那一路
import { isWeatherActive } from './source.js';
import { peekWxReco, rerollWxPick, peekNextWx } from './wxreco.js';
// 0.17.43（A8）：用户点歌 = 用户动作，接力静默（chainGate 用同一个判断）
import { markUserAction } from './userAction.js';
import { idleSecs } from './listening.js';
// 0.17.52（B3）：当前曲目走 track.js（CDP 优先，PowerShell 只兜底）
import { currentTrack } from './track.js';
import { clearQuiet } from './quiet.js';
import { cdpAlive, ensureClient } from './client.js';
// 0.1.38（用户口径）：AI 点的歌也必须走**当前选的播放器**，不能一律塞网易云。
import { playOnBackend } from './playerplay.js';
import { sourceOfBackend } from './playspec.js';
import { setListing, findListing } from './lastsongs.js';
import { playerNeeds, playerMeta, playerSet, playerSnapshot } from './playerpanel.js';
import { ctlDo } from './playerctl.js';
import { queueSnapshot, appendMeta as mpvAppendMeta } from './mpvio.js';
// 4.0.17（用户口径）：听歌事实给 AI，判断由 AI 自己下
import { tastePack, load as loadStats } from './listenstats.js';
// 0.1.39（测试3）：酷狗客户端只弹第一首，其余进插件小队列，按「下一首」依次放
import { clearKugouQueue, setKugouQueue, kugouQueueLen } from './kgqueue.js';
// 0.17.60（A 方案）：接受她的提议时，歌单按「此刻页」那套算（可能换成 AI 推荐歌单）
import { pickTargetPlaylist } from './recoPick.js';
// 4.0.20（用户口径）：歌词窗的开关全部交给 AI —— 显示/关闭、字号、AI 字号、单双行、横竖排、不透明度
import { lyricSet, lyricSnapshot } from './lyricwin.js';
import { kugouSearch } from './kugoupanel.js';
/* 4.0.38（用户口径 2026-12-09）：榜单交给 AI —— 读榜 / 直接放榜上的歌。 */
import { chartCatalogCached } from './chartcat.js';
import { ensureSnap, compareSnap, readSnap } from './chartsnap.js';
/* 4.0.41（用户口径 2026-12-24）：榜名归一 —— 酷狗 TOP500 就是它的热歌榜，靠别名命中，不开语法特例 */
import { aliasesFor, aliasHit } from './chartalias.js';
/* 4.0.24（用户口径 2026-12-10）：跨平台变化 —— 同步轮算好的 digest，工具只读 */
import { digestView } from './crossup.js';
/* 4.0.38：「建议听什么」在没有涨幅时退到「榜前未听过」，要读听歌记录 */
import { readListens } from './listening.js';
import { chartSourceOf, chartIdsOf } from './chart.js';
/* 4.0.38：「现在建议听什么」走这条 —— 小时涨幅优先，没基线退回日涨幅 */
import { pickHourRiser } from './chartrise.js';
import { risePicks } from './risepick.js';
import { pickHotPlaylist, pickArtistPlaylist, pickSubjectPlaylist, pickSrcPlaylist, savePickPage } from './playlistpanel.js';
import { qqLoggedIn } from './qqpanel.js';
import { rememberPlaylist } from './playlistlast.js';

/**
 * 0.17.60（用户口径，A 方案）：她刚提议完的 30 秒内，用工具放的那首如果就是她提议的那首，
 * 算「他接受了她的提议」——接力接得上、歌单走推荐歌单；否则仍是「他自己叫她放的」(user-ask)。
 */
export const OFFER_WINDOW_MS = 30_000;

/* 热门歌单批次：记住上一次选中的歌单和还没入队的尾巴，供「全部加进来」续上。 */
const HOT_BATCH_TTL = 2 * 60 * 60 * 1000;
let HOT_BATCH = null;

const hotPause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* 4.0.38（用户口径 2026-12-21）：AI 点歌的歌单也改成「一口气加全部」——
   只把歌名 / 歌手 / 音源 / 平台 ID 灌进队列，不再逐首取链；链留到切歌时现取。 */
async function queueHotRest(c, rest, backend) {
  const items = (Array.isArray(rest) ? rest : []).map((s) => {
    const one = s || {};
    return {
      title: one.title || one.name || '',
      artist: one.artist || '',
      source: String(one.src || String(one.source || '').replace(/^mpv-/, '')),
      id: one.id || one.qsId || '',
      hash: one.hash || '',
      albumId: one.albumId || '',
      mixSongId: one.mixSongId || '',
      songmid: one.songmid || '',
      mediaMid: one.mediaMid || '',
      songid: one.songId || '',
    };
  });
  try { mpvAppendMeta(items); } catch { /* 排不进去也不影响正在放的那首 */ }
}

function hotPickLine(n, freeOnly, firstTitle) {
  return `这张歌单 ${n} 首${freeOnly ? '免费歌' : ''}已经全部排进队列，第一首《${firstTitle}》已经在放，其余边播边取链。`;
}

/* 4.0.31：热门歌单 / 歌手歌单共用同一条起播与入队链路。
   4.0.34 补充（2026-12-18，用户口径）：QQ 登录失效或某首被版权挡住时，不再整张停下来：
   先跳过这一首，仍放不出来就整张换酷狗，酷狗也不行再换网易云。 */
export async function startPlaylistPick(c, got, opts = {}) {
  const r = await startPlaylistPickOnce(c, got, opts);
  if (opts.out && typeof opts.out === 'object') Object.assign(opts.out, r);
  return r.message;
}

async function startPlaylistPickOnce(c, got, opts = {}) {
  const depth = Number(opts.depth) || 0;
  const strict = opts.strictSrc === true;
  if (!got || !got.ok || !got.songs.length) {
    return { ok: false, message: `${got && got.error ? got.error : '没挑到合适的歌单'}，换一句话再喊我一次。` };
  }
  /* 先把这次 AI 选择的搜索词、四家结果、已打开歌单和曲目写进页面快照，
     再写「上次歌单」；这样页面轮询看到上次变了时，快照已经是对的，
     搜索框会变成这次的关键词，左栏也直接跳到这张歌单。 */
  const src = String(got.src || '');
  /* QQ 没登录时连取链都不用试，直接换源，省掉一轮 60 秒试听的误判。 */
  const qqDead = src === 'qq' && !qqLoggedIn(c);
  if (!qqDead) {
    try { await savePickPage(c, got); } catch { /* 快照失败不挡起播 */ }
    rememberPlaylist({
      src: got.src, id: got.playlistId, title: got.playlistTitle,
      cover: got.playlistCover, creator: got.playlistCreator, count: got.playlistCount,
      kw: got.kw,
    });
  }
  const backend = `mpv-${got.src}`;
  /* 4.0.43（用户报障 2026-12-26）：「叫他播放什么民谣之类的以后，接力点歌自动打开了」。
     放整张歌单（曲风 / 热歌 / 歌手歌单）是他自己的动作，得跟点单曲一样先把接力掐掉 ——
     否则上一轮 `her-offer` 的接力会以为「他切走了」→ MPV 档的 recover 又把它接回来、
     base 换成歌单里的这首，接着就往下递推荐歌，看着就是接力自己开了。
     掐完再照旧在起播成功后标 `user-ask`（这一轮有 base，闸判「不是她的歌」→ 收场）。 */
  try { stopSpeaking(); } catch { /* 没在播就无所谓 */ }
  try { beginUserTakeover(); } catch { /* 标记失败就靠下面那次 markOrigin */ }
  let first = null;
  let firstTitle = '';
  let usedIdx = 0;
  /* 先试 3 首：某首被版权/试听挡住就跳过它继续试下一首；
     同时允许跨源找整首，别把「QQ 只给 60 秒」当成整张歌单都放不了。 */
  const tryMax = Math.min(3, got.songs.length);
  let tried = qqDead ? 1 : 0;
  for (let i = 0; i < tryMax && !qqDead; i += 1) {
    tried = i + 1;
    const oldMode = c.mpvListMode;
    c.mpvListMode = 'clear';
    try {
      first = await playOnBackend(c, { ...got.songs[i], origin: 'db' }, 'ai', backend, {
        enqueue: false, listMode: 'clear', crossSource: !strict,
      });
    } finally {
      c.mpvListMode = oldMode;
    }
    if (first && first.ok) {
      /* 4.0.34 补充：单首虽然放出来了，但实际是跨源换到别家播的（switchedFrom 指向当前后端），
         说明这张 QQ/酷狗歌单本身放不了；别继续拿它的曲目入队，整张换源。 */
      if (first.switchedFrom === backend && (src === 'qq' || src === 'kugou')) {
        first = { ...first, ok: false, playlistSwitch: true };
        break;
      }
      usedIdx = i;
      firstTitle = String(got.songs[i].name || got.songs[i].title || '');
      break;
    }
  }
  if (!first || !first.ok) {
    const why = (first && first.message) || (qqDead ? 'QQ 音乐登录已失效' : '取链失败');
    /* 用户点名音源：放不出来就报这个源，不偷偷换到别家。 */
    if (strict) return { ok: false, message: `${src} 源前 ${tried} 首都没放出来（${why}），没有换到别家。` };
    /* QQ 放不出来：整张换酷狗；酷狗再失败会由下面的递归继续换网易云。 */
    if (!qqDead && depth < 2 && src === 'qq') {
      const alt = await pickSrcPlaylist(c, { query: got.kw, src: 'kugou' });
      if (alt && alt.ok) {
        const rr = await startPlaylistPickOnce(c, alt, { depth: depth + 1 });
        if (rr.ok) return { ok: true, message: `QQ 音乐这次放不出来，已换到酷狗。\n\n${rr.message}`, used: rr.used };
        /* 酷狗那层已经继续试过网易云了，不再在 QQ 这层重复试。 */
        return rr;
      }
    }
    /* 酷狗放不出来（或 QQ 换酷狗也没换成）：再换网易云。 */
    if (depth < 2 && (src === 'qq' || src === 'kugou')) {
      const alt = await pickSrcPlaylist(c, { query: got.kw, src: 'netease' });
      if (alt && alt.ok) {
        const rr = await startPlaylistPickOnce(c, alt, { depth: depth + 1 });
        if (rr.ok) return { ok: true, message: `这张歌单放不出来，已换到网易云。\n\n${rr.message}`, used: rr.used };
      }
    }
    return { ok: false, message: `前 ${tried} 首都没放出来（${why}），换一句话再喊我一次。` };
  }
  /* 起播成功：把这一轮标成「他自己点的」（user-ask）—— 接力闸见到的就是「不是她的歌」，正常收场，
     不会再从推荐里往歌单中间塞歌。 */
  try {
    const f0 = got.songs[usedIdx] || {};
    markOrigin('user-ask', { name: firstTitle || String(f0.name || f0.title || ''), artist: String(f0.artist || '') });
  } catch { /* 标记失败不影响播放 */ }
  const picked = got.songs.slice();
  const rest = got.rest.slice();
  HOT_BATCH = {
    at: Date.now(),
    src: got.src,
    backend,
    playlistId: got.playlistId,
    playlistTitle: got.playlistTitle,
    total: got.total,
    freeOnly: got.freeOnly,
    firstTitle,
    added: picked.length,
    rest,
  };
  /* 跳过前面放不出来的那些，只把当前这首之后的排进队列（只灌元数据，取链留到切歌时）。 */
  void queueHotRest(c, picked.slice(usedIdx + 1), backend);
  const wantStart = String(got.startSong || '').trim();
  const skipLine = usedIdx > 0 ? `前 ${usedIdx} 首因版权或只给试听放不了，已跳过，` : '';
  const startLine = wantStart && got.startFound
    ? `${picked.length} 首已经全部排进队列，按你说的从《${firstTitle}》开始放，其余边播边取链。`
    : `${wantStart ? `这张歌单里没找到《${wantStart}》，` : ''}${hotPickLine(picked.length, got.freeOnly, firstTitle)}`;
  return { ok: true, message: `这张歌单一共 ${got.total} 首。\n\n` + skipLine + startLine, used: got, firstTitle, added: picked.length };
}


/**
 * 纯函数：这一批歌是不是「她刚提议的那一首」。
 *
 * 2026-12-06（用户口径，最终版）：**只比歌名**。
 *
 * 链路是：后台算好一首 → 把「歌名 + 一句话」交给宿主 AI → AI 用气泡说出来（选项里只有歌名）
 * → 他点「放《X》」→ AI 调这个接口，把那个歌名原样传回来。
 * 这个歌名是我们自己定的，AI 只是转述，所以**歌名对得上就一定是同一首**，
 * 不需要再比歌手、也不需要 AI 带 ID —— ID 由后台补（见 adoptOfferIds），播放直接用我们那份 ID。
 */
export function isOfferAccept(songs, offer) {
  if (!offer || !offer.pick || !String(offer.pick.name || '').trim()) return false;
  const list = Array.isArray(songs) ? songs.filter((s) => s && (s.name || s.title)) : [];
  if (list.length !== 1) return false;
  const one = list[0];
  return sameKey(String(one.name || one.title), offer.pick.name);
}

/**
 * 2026-12-06（用户口径）：**AI 回来的只有歌名，ID 一律用后台记的那份**。
 *
 * 歌名对上，就把提议里的 ID 写成这一首的 ID（网易数字 id / 酷狗 hash+albumId+mixSongId）——
 * 哪怕 AI 自己塞了个同名另一版的 ID，也不采信：歌名是我们定的，版本就得按我们定的那版放。
 * 歌名对不上，一个字都不动。
 */
export function adoptOfferIds(songs, offer) {
  if (!offer || !offer.pick) return songs;
  const list = Array.isArray(songs) ? songs.filter((s) => s && (s.name || s.title)) : [];
  if (list.length !== 1) return songs;
  const one = songs.find((s) => s && (s.name || s.title));
  if (!one || typeof one !== 'object') return songs;
  if (!sameKey(String(one.name || one.title || ''), offer.pick.name)) return songs;
  const p = offer.pick;
  if (p.id) { one.id = p.id; one.songId = p.id; }
  if (p.hash) one.hash = p.hash;
  if (p.albumId) one.albumId = p.albumId;
  if (p.mixSongId) one.mixSongId = p.mixSongId;
  return songs;
}

/**
 * 0.17.44（用户口径）：默认不许她操作电脑，但**对方明确要求她亲自去操作界面时例外**。
 * 这段同时写进工具描述 —— 即使设置里的「前置语句」被改掉，约束仍然会追加（见 playDesc）。
 */
const CUA_RULE = '放歌、搜歌、切歌、看推荐一律走工具；默认不要用 pet_cua_* / 鼠标 / 键盘 / 截图或任何控制桌面的工具去操作网易云。'
  + '唯一例外：对方明确要求你亲自去操作界面（例如「你去点那个按钮」「你帮我点开歌单」）时，只做他点名的那一件事，做完回到工具路线；没有明确要求时一律不许。';

/* 0.1.45（用户口径）：这段必须**追加**在自定义文案后面。
   设置里存的是旧版默认文案（aiPlayPrompt），如果只改 PLAY_DECL.description，
   实际发给 AI 的还是旧文案，插件就又会在同名歌里猜。 */
const NAME_RULE = '【点歌定名】点歌前你必须先确认「正式歌名 + 原唱」再传，不要把这个判断交给插件。'
  + '插件只按你给的字符串搜，不会同音纠错、也不会在同名歌里替你挑；'
  + '单首如果返回「候选」，必须按候选里的正式歌名/歌手/id 重调，或直接问对方确认，不准自己挑一首同名的硬放。'
  + '同名同歌手有多条候选时（比如原版和现场版），单首必须把选中的那一条的 id 放进 songs[].id 再调；酷狗的这个 id 就是 MixSongID，只重复歌名+歌手会一直回到候选。'
  + '一次给多首时走批量通道：插件会自动选能放的版本（可以是翻唱），不再把候选丢回给你，只回总数、原唱/翻唱数量、最多 5 个歌名。';

/* 0.2.34（用户实测）：自定义 aiPlayPrompt 还写着「放好以后一句现在为你播放《X》」，
   批量点 5 首时 AI 就只报第一首，后面已排队的 4 首一个名字都不念。
   这条必须追加在自定义文案后面，明确要求批量回执把队列歌名逐首报出来。 */
const BATCH_RULE = '【批量回执】一次点两首及以上时，第一首正在播放，其余都进了队列。'
  + '回话必须先说第一首「现在为你播放{实际歌手}的《{第一首歌名}》」，'
  + '然后**必须**把队列里接下来的歌名逐首报出来（总共最多列 5 个歌名，超过就报「其余 N 首」）。'
  + '不能只报第一首。推荐格式：「现在播放《A》；接下来排队：B、C、D、E。」'
  + '**热门歌单（hotPlaylist）例外**：回执已经是两段，按工具返回的两段原样说，不要列排队歌名、不要合并成一段。';

export const PLAY_DECL = {
  name: 'netease_play',
  description:
    '点歌。按歌名搜，把这批歌排到歌单最前面，然后从这批的第一首开始连续播放。'
    + '对方明确说"放某首歌""听某首歌"时用它（auto=false，会记次数，同一首点两次会自动加进"我喜欢的音乐"）。'
    + '他说"放几首"但没给歌名时，你自己先挑好再调，并传 auto=true（歌是你选的，不记账）。'
    + '你自己主动挑的歌也必须传 auto=true。'
    + '一次可以给一到多首：多首时第一首起播、其余进 MPV 队列，按批量通道自动选版本（允许非原唱），不再逐首回候选。'
    + '**他说「想听经典老歌 / 热歌 / 戏曲 / 经典戏曲 / 最新戏曲 / DJ / 经典DJ / 翻唱 / 民谣 / 摇滚」这种没点具体歌名的，用顶层 hotPlaylist:{query:"他说的那个类别"}**：'
    + '曲风是一级，经典/最新只是二级口味（如「经典戏曲」=戏曲里的经典，不是经典老歌）。'
    + '插件自己挑对应曲风的歌单，默认随机 100 首、清空当前队列、第一首立刻起播；不要自己凑歌名，也不要走 random。'
    + '播完回执照它给的两段原样说，不要合成一段。'
    + '批量回执最多列 5 个歌名，其余只报数量；原唱/翻唱只报数字。'
    + '他说出来的歌名经常是错的（同音字、只记得大意、语音听错）：**你必须先自己认准正式歌名**'
    + '（先用你手头的 DeepSeek/模型把名字定准，不要把这个判断交给插件）。名字拿不准就把两三种**你确认过的正式写法**放进 alt。'
    + '**他没说谁唱的，artist 就留空**，插件会把这一首的 5 个版本列出来让他挑；他点名了歌手才填 artist，填了才按严格匹配直接放。'
    + '插件只按你给的字符串搜，不会自己纠错、也不会在同名歌里替你挑；'
    + '如果返回「候选」，必须按候选里的正式歌名/歌手/id 重新调，或直接问对方确认，**不准自己挑一首同名的硬放**。'
    + '同名同歌手有多条候选时（原版/现场版/重录版等），把选中的那一条的 id 放进 songs[].id 再调；'
    + '酷狗的这个 id 就是 MixSongID，只重复歌名+歌手会一直回到候选。'
    + '**只说歌名、没说谁唱的（单曲）走另一条路**：artist 留空直接调，插件会搜出这首歌 5 个不同歌手的版本，'
    + '按回执用 pet_ask 弹三选一让他挑（说清总共几个版本、是谁唱的），他挑完再用 name + artist 调一次就放；'
    + '**只有他点名了固定歌手（「放周杰伦的晴天」）才照旧直接放**，别自己替他选版本。'
    + '版本只有一个时插件会直接放，不会再来问你；只有两个版本时弹的是两选一（一、二），没有「全部都放」。'
    + '**他点名了歌手、但没说歌名（「放周杰伦的歌」）**：songs 留空，把歌手填进顶层的 artist，插件直接打开这位歌手的歌单起播。'
    + '他说「周杰伦的歌，从告白气球开始」时，再填 startSong:「告白气球」，插件会把这首排到歌单第一位起播。'
    + '**「随便来一首」**：songs 留空、random: true、count 不填或 1。插件现场取一首（按天气 / 今天听什么，没算好就现场算），'
    + '取到直接放，**不要再问他要不要放**。'
    + '**「随便来几首」**：同上但 count 填 5（或他说的数，1~5），插件给一批，第一首起播、其余排队，'
    + '回话只报「现在放《A》；接下来排队：B、C、D、E」。他说「来十首」这种超出的数量就别硬凑，按 5 首给，剩下的话里说明。'
    + '放好以后按**实际放出来的歌手**回话：单首时一句「现在为你播放{歌手}的《{歌名}》」；'
    + '一次多首时按末尾【批量回执】办，第一首之外还要把排队歌名逐首报出来。'
    + '不是原唱（翻唱、别人的版本、搬运号）必须当场说清「没找到{原唱}的原唱，现在放的是{实际歌手}的版本《{歌名}》」，不要用原唱的名字冒充。'
    + '判断依据是工具返回里写的「实际歌手」，不要自己猜哪个是原唱。'
    + '**换源要交代**：如果工具回执里出现「已用{某源}放」「换了音源」这类话，'
    + '回话必须先说「{原音源}没有这首（或没有对得上的版本），已用{实际音源}放的」，'
    + '不能只说「现在为你播放」就带过 —— 用户要知道听的是哪个源。默认音源没变，别顺口说「已经切到{某源}」。'
    + '**QQ 音乐档（qq-client）**：插件会把歌直接交给客户端；客户端没开时顺手拉起，'
    + '首次要多等 3~5 秒（回执里的 ok 只是命令送达，是否真放由插件自己复核）。'
    + '客户端必须已登录：回执若是「没开始播放（多半是没登录）」，把这句原话告诉对方、让她在客户端左上角登录后再点一次，'
    + '**不要自己再重试一遍**，也不要说「已经放上了」。'
    + CUA_RULE,
  parameters: {
    type: 'object',
    properties: {
      songs: {
        type: 'array',
        description: '要放的歌，按想听的顺序排',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '歌名' },
            artist: {
              type: 'string',
              description: '原唱歌手（不是翻唱的人）。他点名了谁唱的就填；只说了歌名、没说谁唱的，就留空 —— '
                + '留空时插件返回这一首的 5 个版本让他挑，不会直接放。',
            },
            id: {
              type: 'string',
              description: '候选里给出的 id（酷狗是 MixSongID）。同名同歌手有多版时，必须用它把选中的那一版带回来；'
                + '普通点歌可以不填。**从搜索结果 / 清单里点中的那一条，id 和 source 两个都要照抄带回来**。',
            },
            source: {
              type: 'string',
              enum: ['netease', 'kugou', 'qq'],
              description: '这一条是从哪个源搜到/点中的（网易云 netease、酷狗 kugou、QQ qq）。'
                + '**必须和 id 一起填**：那个版本只在那个源有，拿别的源按歌名重搜一定搜不到'
                + '（「QQ 独有的版本用酷狗放」就是上次点不上的原因）。普通报名字点歌不用填。',
            },
            alt: {
              type: 'array',
              items: { type: 'string' },
              description: '备选正式写法（同音字里你确认过的那个、常见简写），最多 3 个；不要放没确认的猜测',
            },
            lang: {
              type: 'string',
              description: '只在对方点名要某个语种的版本时填（「放《富士山下》粤语版」「来首粤语歌」），'
                + '填「粤语 / 国语 / 英语 / 日语 / 韩语 / 泰语 / 越南语 / 俄语」。'
                + '填了以后后台会在酷狗按语种标签筛，混进来的国语版会被剔掉；不点语种就别填。',
            },

          },
          required: ['name'],
        },
      },
      playlist: { type: 'string', description: '歌单名，默认"小菱的歌单"' },
      artist: {
        type: 'string',
        description: '他点名了歌手但没说歌名时填这里（「放周杰伦的歌」），songs 留空。'
          + '插件会打开这位歌手的歌单直接起播；不要拿它去替代 songs[].artist。',
      },
      startSong: {
        type: 'string',
        description: '他说「周杰伦的歌，从告白气球开始」这种：artist 填周杰伦，startSong 填告白气球。'
          + '插件会打开该歌手歌单，把这首排在第一位起播，其余仍按歌单排队。',
      },
      count: {
        type: 'integer',
        description: '「随便来几首」时填几首（1~10，默认 1），只和 random 一起用。',
      },
      source: {
        type: 'string',
        enum: ['netease', 'kugou', 'qq', 'qq-client', 'mpv-netease', 'mpv-kugou', 'mpv-qq'],
        description: '只这一批歌换音源放（对方说「用网易云放这首」「这首从酷狗放」「这首用 QQ 音乐放」时传），'
          + '播完默认音源不变。整批都换的话传一次就行。要改默认请用 netease_source，别用这个。'
          + '**QQ 音乐默认走 MPV**：说「用 QQ 音乐放」就传 qq（= mpv-qq）；'
          + '只有对方明确说「用 QQ 客户端放」「在 QQ 音乐客户端里放」才传 qq-client。',
      },
      /* 0.2.84：只给面板「点时长格」用的内部开关 —— 只放整首，降到只剩试听就不放、只报一句。
         模型不要传：AI 点歌仍旧「该试听就试听」，失败照常跨源。 */
      fullOnly: {
        type: 'boolean',
        description: '内部开关（面板点时长格用）：只接受整首，不拿 60 秒试听片段。AI 不要传',
      },
      /* 0.2.87：搜索页点歌用 —— 只记播放、不记点歌次数（不进点歌账本）。AI 不要传。 */
      noCount: {
        type: 'boolean',
        description: '内部开关（搜索页点歌用）：只记播放流水，不记点歌次数。AI 不要传',
      },
      auto: {
        type: 'boolean',
        description: '你自己挑的歌传 true：照常播放但不记次数。对方开口点的歌传 false 或不传',
      },
      random: {
        type: 'boolean',
        description: '随机播放请求：对方只说「随便放一首 / 随机播放」时传 true。会按「今天听点什么」第一首放，并打开接力点歌，不用再给 songs',
      },
      hotPlaylist: {
        type: 'object',
        description: '「想听经典老歌 / 热歌 / 戏曲 / 经典戏曲 / 最新戏曲 / DJ / 翻唱 / 民谣」这种没点具体歌名时用：插件按曲风挑歌单、随机 100 首、清空队列、第一首起播。',
        properties: {
          query: { type: 'string', description: '类别原话，例如「戏曲」「经典戏曲」「最新戏曲」「经典DJ」「经典老歌」「抖音热歌」' },
          limit: { type: 'integer', description: '先加多少首，默认 100，最多 300' },
        },
        required: ['query'],
      },
      playlistMore: {
        type: 'boolean',
        description: '上一句 hotPlaylist 之后，对方说「全部加进来」时传 true：只补没入队的剩余曲目，不清空已排好的。',
      },
    },
    required: [],
  },
  tags: ['act'],
};

/** 发给 AI 的前置语句默认版（设置页当占位符，也当「还原默认」的底）。 */
export const DEFAULT_PLAY_PROMPT = PLAY_DECL.description;

/**
 * 0.2.91（用户口径）：AI 侧的「搜一下」，只搜不点歌。
 * 触发窄：对方只是要看、要挑、要问版本时用；他明确说"放某首"仍旧走 netease_play。
 * 结果四家各取前 3 条（共 12 条），同时在他面板上弹出选择框 —— 他点哪条就按那一栏的音源放。
 */
/**
 * 4.0.38（用户口径 2026-12-09）：把榜单交给 AI ——
 * 他说「热歌榜上都有什么」「酷狗飙升榜前十念一下」「放热歌榜第八首」「帮我放热歌榜里那首 XX」，
 * 走这一个工具：`board` 只给榜名关键词，`play` 直接放（配 index 或 keyword）。
 */
/**
 * 4.0.24（用户口径 2026-12-10）：跨平台变化 —— 三源一起看的那一层。
 *
 * 用户原话：「三平台都上升了、上升幅度最大的，就可以直接推荐这首」。
 * 数据是每小时同步后算好的 digest（data\crossup.json），这里只取不发请求。
 * kind 四个视角分别对应四类问法，别混着回答：
 *   crossUp  两平台以上同升（单平台刷榜刷不出来的那种）
 *   risers   今日涨幅最大（按榜长归一，长榜升 200 位未必真火）
 *   newSongs 昨天不在榜、今天进前排（「有什么新歌好听」走它）
 *   steady   多榜在榜且稳（「还有什么歌能听」兜底）
 */
export const CROSS_DECL = {
  name: 'netease_cross',
  description:
    '跨平台变化：把网易云 / 酷狗 / QQ / 汽水四家约 155 个榜的今日变动合起来看。**这三类问法用它，别用 netease_chart：**'
    + '「三个平台都上升的歌 / 哪些歌在多平台一起涨 / 全网都在涨的是哪首」→ `kind: "crossUp"`；'
    + '「今天涨得最猛的 / 上升幅度最大」→ `kind: "risers"`；'
    + '「有什么新歌好听 / 最近有什么新歌上榜」→ `kind: "newSongs"`；'
    + '「还有什么歌可以听 / 有什么歌好听」→ `kind: "steady"`（多榜在榜、名次稳的那批），'
    + '或者 `kind: "all"` 一次拿四类。'
    + '数据每小时随榜同步重算一次，回执带「统计时间」和他问的类别；回执里每首自带音源，'
    + '他要放就按那首的音源放：用 netease_do 写 [S]歌名|歌手，原话里带上那首的音源（「用酷狗放」），别换源。'
    + '**问「这一小时谁动得最猛 / 全榜什么变化最大」用 `kind: "movers"` + `win: "h"`**：'
    + '这是不分平台、升跌都算的全榜变化榜，按名次变化绝对值排序。'
    + '**判读口径要照实说**：`crossUp` 是根据 `up` 数说的 —— 2 家算「两平台同升」，3 家算「三家同升」，'
    + '4 家（网易云 / 酷狗 / QQ / 汽水 全升）才说「全网同升」；'
    + '升幅是榜内名次差，不是播放量。',
  parameters: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['crossUp', 'risers', 'movers', 'newSongs', 'steady', 'all'],
        description: 'crossUp=两平台以上同升；risers=涨幅最大；movers=全榜变化（升跌都算，按变化绝对值排，小时窗主视图）；newSongs=这个时间窗里新进榜且进前排；steady=多榜稳定可听；all=全都要。',
      },
      win: {
        type: 'string',
        enum: ['h', 'day', 'week'],
        description: '看哪个时间窗：h=近一小时，day=比昨天（默认），week=比上周同一天。他说「这小时」「今天」「这一周」时对应填。',
      },
      limit: { type: 'integer', description: '每类列多少条，默认 12（最多 30）。' },
      lang: {
        type: 'string',
        enum: ['zh', 'all'],
        description: '默认 zh：只比中文歌（欧美/日韩榜的条目不进结果）。'
          + '只有对方明确说了「英文歌 / 欧美 / 外语 / 日语 / 韩语」才传 all。',
      },
    },
    required: [],
  },
  tags: ['read'],
};


export const CHART_DECL = {
  name: 'netease_chart',
  description:
    '读榜单上的歌，也能直接放榜里的某一首。**他说的话和要看的东西这样对：**'
    + '「现在有什么好听的歌 / 有什么歌好听 / 有什么歌可以听」→ 不给 board，直接调它，'
    + '回执是「播放器卡里选中的三个榜」各前 3 名（热歌榜那一类），挑三条推荐就行；'
    + '「有什么新歌好听 / 新歌榜 / 最近出新歌了没」→ `board: "新歌"`；'
    + '「你现在建议我听什么 / 有什么值得一听的 / 今天听什么」→ `view: "rise"`（这一小时往上冲得最狠的那批，'
    + '没整点基线时自动退回日涨幅），挑三条讲理由；'
    + '「酷狗飙升榜前十念一下」「放热歌榜第 8 首」→ `board` 只给关键词（「飙升」「热歌」「酷狗热歌」「QQ 新歌」）。'
    + '榜单目录有四家（网易云 / 酷狗 / QQ / 汽水）共 155 个榜。**「听热歌榜」= 只读热歌榜这一张榜**，'
    + '不说源就按当前音源那家（酷狗它叫 TOP500，说「酷狗热歌榜」也命中）；'
    + '新歌榜 / 飙升榜 / 欧美榜 / 日语榜 / 粤语榜 / 韩语榜这些同样一个说法一张榜 —— '
    + '哪家没这张榜就自动落到有的那家（「听粤语榜」落酷狗粤语金曲榜），播放按歌所属那家走；'
    + '整张榜的歌全排进队列给 `whole: true`（榜单 100-500 首，一次入队、切到哪首才取链，很快）；'
    + '只要前 N 首给 `take: N`，要随机就从整榜抽再加 `random: true`。'
    + '**「听 X 榜」这种话只给 `board` + `play: true` 也够** —— 没给 index/keyword、也没给 take/whole 时，'
    + '这边会自己按「整榜排上」处理，不用你补 `whole`。'
    + '`limit` 默认 10，多榜时按榜均分（不再「每家只 3 条」）。'
    + '**别用 do 的 [Q] 去搜榜上有什么**，那边只搜不读榜。'
    + '没点名榜时，这边会自己弹一个「放还是不放」的确认框给用户（三项：放第一首 / 全都放 / 等一会再说），'
    + '这三项都由这边自己执行 —— 你**不要再说「要不要我放」**，也不用调工具接手；'
    + '只说句「弹了个框，想听哪首点一下」就够了。'
    + '**要放时**给 `play: true`，再配 `index`（榜上第几名，1 起）或 `keyword`（歌名片段）；'
    + '他听完一口气报的几首说「全都放」时，用 `play: true` + `all: true` —— 这批一起排上；'
    + '回执已经说清放没放成，你照它讲一句就行，**不要再说「我去搜一下」**。',
  parameters: {
    type: 'object',
    properties: {
      view: { type: 'string', enum: ['top', 'new', 'rise'], description: 'top=读榜（默认）；new=新歌榜（等价于 board:"新歌"）；rise=这一小时涨幅最狠的那批（「建议我听什么」走它）。' },
      board: { type: 'string', description: '榜名关键词，如「热歌」「飙升」「新歌」「粤语」「酷狗 TOP500」；一张榜就填这个。不给就读选中的三个榜，或按 view 走。' },
      charts: {
        type: 'array',
        description: '这次要读哪几张榜（点名列了多家时才填）：每项 { source, board }，source 可省（省了按当前音源）。'
          + '只有一句话提一张榜时不要用它，直接给 board。',
        items: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'netease / kugou / qq / qishui' },
            board: { type: 'string', description: '榜名关键词，如「热歌」「TOP500」「飙升」' },
          },
        },
      },
      scope: {
        type: 'string',
        enum: ['one', 'all'],
        description: 'one=就读那一张榜（默认）；all=四家所有榜都读 —— 只有他明说「所有榜 / 全部榜」才用，量很大。',
      },
      take: { type: 'integer', description: '排多少首（「前十首」给 10、「随机 50 首」给 50）。多榜时默认是合计、按榜均分；perChart:true 才是每榜各 take 首。' },
      whole: { type: 'boolean', description: 'true = 整张榜的歌全排进队列（他说「听热歌榜 / 把热歌榜的歌都放上」时用，整榜 200-500 首）。与 take 二选一。' },
      perChart: { type: 'boolean', description: 'true = 多榜时每张榜各 take 首；默认 false（take 是合计）。' },
      random: { type: 'boolean', description: 'true = 从整个榜里随机抽，不按名次取前几（「热歌榜随机 50 首」）。' },
      source: { type: 'string', description: 'netease / kugou / qq / qishui；只在同名榜分不清、或要指定某一家时填。' },
      limit: { type: 'integer', description: '列多少条，默认 10（最多 30）。多榜时按榜均分。' },
      play: { type: 'boolean', description: 'true = 直接放：配 index / keyword 放一首，配 take / whole 整批排上。' },
      all: { type: 'boolean', description: '他刚听完一口气报的几首，说「全都放 / 这几首都放」时：配 play:true 用它，把这一批一起排上（先放第一首，后面进队列）。' },
      index: { type: 'integer', description: '榜上的名次（1 起），配合 play 用。' },
      keyword: { type: 'string', description: '歌名片段，配合 play 用；他只说歌名时填这个。' },
    },
    required: [],
  },
  tags: ['read', 'act'],
};

export const SEARCH_DECL = {
  name: 'netease_search',
  description:
    '搜歌，兼管「从搜到的里面挑一条放」。对方说「搜一下 X」「帮我找找 X」「有没有这首歌」「有哪些版本」「谁唱的」时用它。'
    + '**他明确说「放某首歌」就别用它**，那走 netease_play（按歌名直接点，会记次数）。'
    + '它会并发搜网易云 / 酷狗 / QQ 音乐 / 汽水，**凑满 12 条**（每家 3 条；哪家挂了就由另外几家补到 12 条）。'
    + '**选项要用 `pet_ask` 弹出来（气泡里那个三选一的弹窗），不要只念文字、不要让他开面板：**'
    + '① 先说一句：「我给你找了 12 首歌：A、B、C、D、E 等等。」（只报回执给的 5 个歌名，别念 12 条）'
    + '② 立刻调 `pet_ask`：question「你想听哪一首？」，options 正好三条 ——「一、X」「二、Y」「全部都放」。'
    + '③ 等他选：选「一」→ 带 index: 1；选「二」→ index: 2；选「全部都放」→ all: true；'
    + '他自己写字回答的，按意思对上哪条就走哪条。'
    + '**不要自己挑一条就放**；他关了弹窗没选、或只是问「搜到了吗」，就什么都别做，不要重复搜。'
    + '（万一 `pet_ask` 不可用，就把这三条直接说出来让他讲一句，别退回面板。）',
  parameters: {
    type: 'object',
    properties: {
      keyword: {
        type: 'string',
        description: '要搜的词：歌名或歌手名，原样传（不要自己补原唱、不要改成"正式写法"）。'
          + '第一次搜必填；之后用 index / all 选播时可以不带。',
      },
      index: {
        type: 'integer',
        description: '回执那 12 条里的序号（1 起，1-12）。他说放第几条、或说「酷狗那个」你知道是第几条时用。',
      },
      all: {
        type: 'boolean',
        description: 'true = 把这 9 首按顺序全放进 MPV 队列（先放第 1 首）。他说「都放 / 全部放」时用。',
      },
      lang: {
        type: 'string',
        description: '语种版搜索：他说「单独搜粤语歌」「就要粤语版的」「搜几首粤语歌」时填「粤语」'
          + '（也可填 国语 / 英语 / 日语 / 韩语 / 泰语 / 越南语 / 俄语）。'
          + '只有酷狗搜索结果带语种标签，筛完通常只剩酷狗那一栏，这是正常的；不点语种就别填。',
      },
    },
    required: [],
  },
  tags: ['act'],
};

export const LEDGER_DECL = {
  name: 'netease_ledger',
  description:
    '看点歌次数账本。对方问"这首我点过几次""我最近常点什么"，或你想判断某首是不是快够两次（两次会进"我喜欢的音乐"）时用。',
  parameters: {
    type: 'object',
    properties: {
      keyword: { type: 'string', description: '只看名字里含这个词的歌，不填看全部' },
      limit: { type: 'integer', description: '最多列几首，默认 12' },
    },
  },
  tags: ['read'],
};

/**
 * 4.0.17（用户口径 2026-12-06）：AI 问「我喜欢什么 / 最近听什么」时的唯一入口。
 * 插件只给事实（计数、排序、最近 5 首歌名），不下结论。
 */
export const TASTE_DECL = {
  name: 'netease_taste',
  description:
    '看她听歌的事实：一共听过多少首、多少小时、总共多少次、最近在听的 5 首（只给歌名）、'
    + '按时长/按次数/按点歌三套 Top10、常听歌手 Top8。'
    + '**凡是问「我听过什么、听了多久、口味怎么样」，先调它，不要凭印象答。** 常见口吻都算：'
    + '「我最近听了什么歌」「我这阵子都在听啥」「我常听谁的歌」「我最喜欢听哪首」「我的口味是不是很杂」'
    + '「我是不是老单曲循环」「我听歌算多吗」「我最近是不是总听某个人」「你还记得我上次听的那首吗」。'
    + '问具体某一首（「《晴天》我听过吗」「这首我听了多久」「上次什么时候听的」）就填 keyword，别只看 Top10 猜。'
    + '**它只给计数和排序，不给结论**：谁算「最喜欢」你自己判断，用三套数字说明理由，别说成插件给的答案。'
    + '回话报歌名就好，别把表格整段念出来。'
    + '三处边界要分清：① 问「某首歌我点过几次」「我最近常点什么」→ 点歌账本 4.0.38 起不对外，直说现在不记这个；'
    + '② 问「给我推荐点我可能爱听的」「随便来几首符合我口味的」→ 先调它看口味，再由你自己挑 2~3 首写成 [B] 调 netease_do（自己挑的不记账），'
    + '或者让对方点「换一批」走 netease_reco，别把 Top10 当推荐单直接念；'
    + '③ 表里只有每首歌「最后听到的时间」，没有逐日明细 —— 问「我昨天/今天听了多久」就直说没记这么细，别推算。',
  parameters: {
    type: 'object',
    properties: {
      keyword: {
        type: 'string',
        description: '只查某一首（歌名或歌手片段）。问「《X》我听过吗 / 听过几次 / 听了多久 / 上次什么时候听的」时填，'
          + '例如 keyword="晴天"；不填就给整体口味。',
      },
    },
  },
  tags: ['read'],
};

export const QUIET_DECL = {
  name: 'netease_quiet',
  description:
    '看她刚才在安静时主动说了想听什么。对方回「放吧」「好啊」「就你说的那首」却没说歌名，'
    + '或者问「你刚才说想听什么」时，先用它拿到是哪首（带歌曲 id），再用 netease_do 的 [S]歌名|歌手 放它。'
    + '她没开过口时这里会如实说没有，不要自己编一首顶上去。',
  parameters: {
    type: 'object',
    properties: {},
  },
  tags: ['read'],
};

export const CHAIN_DECL = {
  name: 'netease_chain',
  description:
    '开关「自动点歌 / 自动推荐（接力点歌）」。对方说「打开自动点歌 / 把自动推荐开起来 / 开启接力点歌」→ on=true；'
    + '说「关掉自动点歌 / 别自动接了」→ on=false；只说「自动点歌还开着吗 / 接力在跑吗」就不填 on，只报当前状态。'
    + '这条命令**只改本次运行、不动设置页的勾也不写盘**，重启后回到设置页原样。打开时她会**马上按卡片现在口径（来源/榜/歌单）挑一首放出来**，'
    + '之后这首快放完时先报一句「即将播放……」，剩约 10 秒直接接下一首；'
    + '关掉就只放他点的歌，不再自己挑下一首。'
    + '它只管接力开关，点歌走 netease_do。',
  parameters: {
    type: 'object',
    properties: {
      on: { type: 'boolean', description: 'true = 打开自动点歌；false = 关掉；不填只报当前开关状态' },
    },
  },
  tags: ['write'],
};

export const RECO_DECL = {
  name: 'netease_reco',
  description:
    '看她现在推荐了什么，或者重算一批。推荐来源由设置里的「接力按哪张卡挑」决定（按天气 / 按听歌历史），'
    + '返回里会写清是哪一种，不要自己换一路去读。对方说「换一批」「再推几首」「这首不像我会听的」，'
    + '就把 refresh 填 true 重算。'
    + '填了 refresh 之后这个工具会立刻返回、不等算完 —— 不要再调第二次等结果，'
    + '也不要自己去点网易云的界面或者移动鼠标（除非对方明确要求你亲自操作那个界面）：算完她会自己把歌名报出来。'
    + '不填只读当前推荐，不重算。'
    + '**他要把推荐里的歌放出来时**：别一首一首点，挑 2~5 首写成一行 [B]歌名1|歌手1;歌名2|歌手2 一次调 netease_do，'
    + '走批量通道（自动选版本，第 1 首起播、其余排队），回话报第一首 + 排队歌名。',
  parameters: {
    type: 'object',
    properties: {
      refresh: { type: 'boolean', description: 'true = 重算一批推荐；不填只读现在的' },
    },
  },
  tags: ['read'],
};

/** 0.2.39：AI 播放控制。`stop` 统一按暂停处理，不退出客户端/MPV。 */
export const PLAYER_CTL_DECL = {
  name: 'netease_ctl',
  description:
    '控制当前播放器。对方说「停止播放 / 别放了 / 先停一下」时用 action=stop；'
    + 'stop 只暂停出声，不退出客户端、也不关 MPV。也支持 pause / play / toggle / next / prev / volume。'
    /* 2026-12-18（用户口径）：上一首 / 下一首 / 暂停 / 继续是硬控制 —— 说「下一首」就直接切播放器，
       不交给自动推荐（自动推荐只在歌自然放完后接力）。文案必须跟实现一致，别让模型说成「推荐下一首」。 */
    + '对方说「下一首 / 换一首」时一律用 action=next：直接切播放器队列的下一首，跟自动推荐开没开无关；'
    + '自动推荐（接力点歌）只在歌自然放完后接着挑，不接管显式切歌。别自己另外去点歌，也别改口说成「推荐下一首」。'
    + '队列（只有 MPV 那三档有）：action=list 报队列和播到第几首；jump 跳到第 N 首（index 从 1 数）；'
    + 'remove 删掉第 N 首；mode 切播放模式（off 顺序 / loop 列表循环 / shuffle 随机 / single 单曲循环）。'
    + '当前是 QQ 音乐档时，这五个动作都走它自己的命令行（约 0.2 秒）；'
    + '客户端没开着会回「QQ 音乐没打开」——**别为了暂停去点歌把客户端拉起来**，把这句话原样告诉对方即可。'
    + '它只管播放器，点歌走 netease_do。',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['stop', 'pause', 'play', 'toggle', 'next', 'prev', 'volume', 'list', 'jump', 'remove', 'mode'],
        description: 'stop 和 pause 都是暂停；play 继续；toggle 切换；next 下一首（直接切播放器，不走推荐）、prev 上一首；volume 需要给 volume（0-100 绝对值）或 step（±10 这种相对加减，用于「大一点/小一点」）；'
          + 'list 读队列；jump/remove 需要同时给 index（第几首，从 1 数）；mode 需要同时给 mode',
      },
      volume: { type: 'number', description: 'action=volume 时的目标音量 0-100' },
      step: {
        type: 'number',
        description: 'action=volume 时的相对步进（正数调大、负数调小，一般 ±10）。对方只说「声音大一点/小一点」没给数字时用这个，后端会先读当前音量再加减',
      },
      index: { type: 'number', description: 'action=jump/remove 时第几首，从 1 数（队列里第一首是 1）' },
      mode: {
        type: 'string',
        enum: ['off', 'loop', 'shuffle', 'single'],
        description: 'action=mode 时的模式：off 顺序、loop 列表循环、shuffle 随机、single 单曲循环',
      },
    },
    required: ['action'],
  },
  tags: ['act'],
};

/**
 * 0.2.53（用户口径，方案 A）：换播放器 —— 歌从哪个音源来（网易云 / 酷狗）× 谁来放（客户端 / MPV）。
 *
 * 为什么单独一个工具而不是让 AI 自己动配置：模型碰不到配置，以前说「换到酷狗」只能嘴上答应，
 * 歌还从网易云出。这个工具只做一件事：把 `playerBackend` 改成一个确定的 id，改完立刻回读。
 *
 * 不传 target = 只报现状 + 可选清单（她要问「切哪个」时用这个，不用瞎猜）。
 * 切换**不会**把正在放的这首搬到新后端 —— 要接着听就再调 netease_play 重放一遍。
 */
export const SOURCE_DECL = {
  name: 'netease_source',
  description:
    '换播放器 / 换音源 / 换个来源：歌从哪个音源来（网易云 / 酷狗 / QQ 音乐）× 谁来放（客户端 / MPV）：'
    + 'netease-client（网易云客户端）、kugou-client（酷狗客户端）、qq-client（QQ 音乐）、'
    + 'mpv-netease（MPV 放网易云的歌）、mpv-kugou（MPV 放酷狗的歌）、mpv-qq（MPV 放 QQ 音乐的歌）。'
    + '对方说「换到酷狗」「用 MPV 放」「切回网易云客户端」时用。'
    + '**这个工具会改「以后默认用哪个」**：只有对方明确要改默认（「以后都从酷狗放」「默认换成 MPV」）才调它。'
    + '如果只是**这一首要**从网易云 / 酷狗放（「用网易云放这首」「这首从酷狗放」），'
    + '**不要**用这个工具 —— 只要在 netease_do 的原话里带上「用酷狗放」「用网易云放」，播完默认音源一个字都不变。'
    + '不传 target 只报现在用的是哪个、有哪些可选，不切换。'
    + '切源不会把正在放的这首带过去；要接着听就在切完之后再让 netease_do 放一遍同一首。',
  parameters: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        enum: ['netease-client', 'kugou-client', 'qq-client', 'mpv-netease', 'mpv-kugou', 'mpv-qq'],
        description: '要换到哪一档；不给就只报现状和可选清单',
      },
    },
    required: [],
  },
  tags: ['act'],
};

/**
 * 4.0.20（用户口径）：歌词窗的每一个开关都给 AI。
 * 一个工具管全部：显示/关闭、歌词字号、AI 字号、单行/双行、横排/竖排、不透明度。
 * 不传参数 = 只报现状。
 */
export const LYRIC_DECL = {
  name: 'netease_lyric',
  description:
    '管桌面歌词窗（浮在桌面上的那行歌词）。能做的：'
    + '开/关歌词窗（on）、歌词字号（lyricSize）、AI 那句的字号（aiSize）、'
    + '单行还是双行（rows：single 只有当前句，double 当前句+下一句）、'
    + '横排还是竖排（layout：bar 横条，column 竖排）、歌词不透明度（opacity 0-100，0 等于看不见、100 满色）、AI 那一行的不透明度（aiOpacity 0-100）。'
    + '对方说「把歌词关掉 / 打开歌词 / 字小一点 / 字大一点 / 只显示一句 / 加上下一句 / 换个竖的 / 淡一点」这类话时用。'
    + '字号只给数字（比如 20、24、28），不要给「小一点」这种相对说法；他说「小一点」就按现在的字号减 2 再传。'
    + '不传任何参数就只报现在的状态，不做改动。',
  parameters: {
    type: 'object',
    properties: {
      on: { type: 'boolean', description: 'true 显示歌词窗，false 关掉歌词窗' },
      lyricSize: { type: 'number', description: '歌词字号（像素），常用 14-40，默认 20' },
      aiSize: { type: 'number', description: 'AI 那句的字号（像素），常用 12-40，默认 20' },
      rows: { type: 'string', enum: ['single', 'double'], description: 'single 只显示当前一句；double 当前句 + 下一句' },
      layout: { type: 'string', enum: ['bar', 'column'], description: 'bar 横排横条；column 竖排放在屏幕边' },
      opacity: { type: 'number', description: '歌词不透明度 0-100，0 完全看不见，100 满色' },
      aiOpacity: { type: 'number', description: 'AI 那一行的不透明度 0-100，和歌词分开' },
    },
    required: [],
  },
  tags: ['act'],
};

/** 0.2.66：一次性指定音源 → MPV 后端 id。认不出就回空串（走默认音源）。 */
export function perCallBackend(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return {
    netease: 'mpv-netease',
    kugou: 'mpv-kugou',
    qq: 'mpv-qq',
    qishui: 'mpv-qishui',
    /* 0.2.87（用户口径）：QQ 默认走 MPV；只有明确说「用 QQ 客户端放」才落到客户端档。 */
    'qq-client': 'qq-client',
    'mpv-netease': 'mpv-netease',
    'mpv-kugou': 'mpv-kugou',
    'mpv-qq': 'mpv-qq',
    'mpv-qishui': 'mpv-qishui',
  }[v] || '';
}

/** 口语 / 缩写 → 四个正式 id。模型偶尔会把中文或简写塞进 target，这里兜一层。
 *  比对前统一去空格、连字符和间隔号（「MPV · 酷狗」「酷狗MPV」「mpv-kugou」认成同一个）。 */
const normSourceKey = (v) => String(v || '').trim().toLowerCase().replace(/[\s·_\-]+/g, '');
const SOURCE_ALIASES = {
  netease: 'netease-client',
  neteaseclient: 'netease-client',
  clientnetease: 'netease-client',
  网易云: 'netease-client',
  网易: 'netease-client',
  网易云客户端: 'netease-client',
  客户端网易云: 'netease-client',
  kugou: 'kugou-client',
  kugouclient: 'kugou-client',
  clientkugou: 'kugou-client',
  酷狗: 'kugou-client',
  酷狗客户端: 'kugou-client',
  客户端酷狗: 'kugou-client',
  mpvnetease: 'mpv-netease',
  neteasempv: 'mpv-netease',
  网易云mpv: 'mpv-netease',
  mpv网易云: 'mpv-netease',
  mpvkugou: 'mpv-kugou',
  kugoumpv: 'mpv-kugou',
  酷狗mpv: 'mpv-kugou',
  mpv酷狗: 'mpv-kugou',
  /* 0.2.80 改名后：「QQ 音乐」= 客户端档（面板里就叫「QQ 音乐」）；
     MPV 那一档要明确带「MPV」才认。 */
  qq: 'qq-client',
  qqmusic: 'qq-client',
  音乐qq: 'qq-client',
  qq音乐: 'qq-client',
  mpvqq: 'mpv-qq',
  qqmpv: 'mpv-qq',
  qq音乐mpv: 'mpv-qq',
  mpvqq音乐: 'mpv-qq',
  qqclient: 'qq-client',
  clientqq: 'qq-client',
  qq客户端: 'qq-client',
  客户端qq: 'qq-client',
  qq音乐客户端: 'qq-client',
  qqmusic客户端: 'qq-client',
  /* 汽水只有 MPV 后端，没有客户端档。 */
  qishui: 'mpv-qishui',
  汽水: 'mpv-qishui',
  汽水音乐: 'mpv-qishui',
  mpvqishui: 'mpv-qishui',
  qishuimpv: 'mpv-qishui',
  汽水mpv: 'mpv-qishui',
  mpv汽水: 'mpv-qishui',
};

function fmtReco(items, source) {  const tag = source === 'weather' ? '（按天气）' : '（按听歌历史）';
  if (!items || !items.length) return `现在还没有推荐结果${tag}。`;
  return [`推荐${tag}（前五）：`, ...items.slice(0, 5).map((x, i) => `${i + 1}. ${x.name}${x.artist ? ` / ${x.artist}` : ''}`)].join('\n');
}

/** 0.1.45：搜不到完全匹配时，把候选原样交给 AI；插件不替它挑。 */
function fmtCandidates(bad) {
  const seen = new Set();
  const lines = [];
  for (const b of bad) {
    for (const c of (b.candidates || [])) {
      const key = `${c.id || ''}|${c.name || ''}|${c.artist || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const id = c.id ? `，id=${c.id}` : '';
      const hash = c.hash ? `，hash=${c.hash}` : '';
      const album = c.album ? `，专辑=${c.album}` : '';
      const fee = Number(c.fee) === 3 ? '，付费/无版权' : '';
      lines.push(`${lines.length + 1}. ${c.name || '?'} / ${c.artist || c.singer || '?'}${album}${id}${hash}${fee}`);
      if (lines.length >= 5) break;
    }
    if (lines.length >= 5) break;
  }
  return lines.length ? `\n候选（请按这里的正式歌名/歌手/ID 重调，或问对方确认）：\n${lines.join('\n')}` : '';
}

function fmtPlay(r) {
  const j = r.result;
  if (!j) {
    const tail = String(r.out || '').trim().split(/\r?\n/).slice(-4).join('\n');
    return `点歌脚本没有给出结果（退出码 ${r.code}）。最后的输出：\n${tail || '（空）'}`;
  }
  if (!j.ok) {
    const why = j.error || '没搜到合格的歌';
    const resolveFail = (j.failed || []).map((f) => f.name).filter(Boolean);
    const addFail = (j.addFailed || []).map((f) => f.name).filter(Boolean);
    const parts = [];
    if (resolveFail.length) parts.push(`没搜到：${resolveFail.join('、')}`);
    if (addFail.length) parts.push(`没加进歌单：${addFail.join('、')}`);
    // 0.17.42：加歌失败时把 stage 也带出来（del / add / play），别只说一句「没点成」
    const stages = (j.errors || []).map((e) => e.stage).filter(Boolean);
    const where = stages.length ? `（卡在 ${[...new Set(stages)].join('/')}）` : '';
    return `没点成：${why}${where}${parts.length ? `\n${parts.join('\n')}` : ''}`;
  }
  const lines = [];
  // 0.17.42：`added` 已经是「真的加进歌单的」，不再是解析数
  const added = j.added || j.resolved || [];
  if (added.length) {
    const nAll = Number(j.counts?.requested) > added.length ? `（共点了 ${j.counts.requested} 首）` : '';
    lines.push(`已加入「${j.playlist || '歌单'}」${added.length} 首${nAll}，从第一首开始连播：`);
    for (const a of added) {
      const nm = a.name || a.title || '?';
      const ar = a.matched_artist || a.artist || a.artists || '';
      const cnt = a.count ?? j.ledger?.counts?.[String(a.id)];
      const sus = String(a.suspect || '').trim();
      lines.push(`- ${nm}${ar ? ` / ${ar}` : ''}${cnt ? `（第 ${cnt} 次）` : ''}${sus ? `　${sus}` : ''}`);
    }
  } else {
    lines.push('一首都没加进去。');
  }
  const failed = j.failed || [];
  if (failed.length) {
    lines.push(`没搜到：${failed.map((f) => f.name).filter(Boolean).join('、')}`);
  }
  // 0.17.42：解析到了、但没加进歌单的那些 —— 以前会被混进「已加入」里
  const addFailed = j.addFailed || [];
  if (addFailed.length) {
    lines.push(`没加进歌单：${addFailed.map((f) => f.name).filter(Boolean).join('、')}`);
  }
  const played = j.played;
  if (played) {
    const nm = played.name || played.title || '';
    if (nm) lines.push(`现在在放：${nm}`);
  } else if (added.length) {
    // 加进去了却没响：以前这种情况会静默变成「没点成」，现在单独说
    lines.push('加进去了，但没放起来（播放器那边没确认）。');
  }
  // 0.0.1.6.37：直接把回话的句式摆给它 —— 免得它自己编一句「这就给你放上了，应该挺对味的」。
  const first = added[0] || played || null;
  if (first) {
    const nm = String(first.name || first.title || '').trim();
    const ar = String(first.matched_artist || first.artists || '').trim();
    const asked = String(first.artist || '').trim();
    const sus = String(first.suspect || '').trim();
    // 标题/歌手里带这些词，一看就不是原版
    const VERSION_WORDS = /翻唱|cover|live|现场|dj|伴奏|纯音乐|remix|烟嗓|女声|男声|童声|钢琴|吉他|抖音|片段|demo|remake/i;
    const OTHER_VERSION_WORDS = /翻唱|cover|dj|伴奏|纯音乐|remix|烟嗓|女声|男声|童声|钢琴|吉他|抖音|片段|demo|remake/i;
    const aLow = ar.toLowerCase();
    const askedLow = asked.toLowerCase();
    const nmAr = nm + ' ' + ar;
    // 同歌手的 LIVE/现场版仍是他本人的版本，不要回成「没找到原唱」；
    // 但如果同时带翻唱/DJ/伴奏等词，仍按非原版处理。
    const liveOnly = /live|现场/i.test(nmAr) && !OTHER_VERSION_WORDS.test(nmAr);
    const looksOriginal = !!askedLow && aLow.includes(askedLow)
      && (!VERSION_WORDS.test(nmAr) || liveOnly);
    if (nm && looksOriginal) {
      lines.push(`回他一句就行：现在为你播放${ar}的《${nm}》。`);
    } else if (nm) {
      // 说不准是不是原唱 → 把「实际放出来的这首」摆出来，由模型自己判断怎么说
      lines.push(`实际放出来的是：${nm}${ar ? ` - ${ar}` : ''}${sus ? `；${sus}` : ''}`);
      lines.push(`你报的原唱：${asked || '（没说）'}`);
      lines.push(`回他时按**实际放出来的这首**说：是原唱就只说「现在为你播放${ar || ''}的《${nm}》」；`
        + `不是原唱（翻唱、别人的版本、搬运号）必须说「没找到${asked || '原唱'}的原唱，现在放的是${ar || '别人'}的版本《${nm}》」，不要用原唱的名字冒充。判断不了是不是原唱时，按「不是原唱」说 —— 宁多说一句，也不要冒充原唱。`);
    }
  }
  if (j.ledger?.fav_added?.length) {
    lines.push(`这两首点满两次，已加进「我喜欢的音乐」：${j.ledger.fav_added.map((x) => x.name || x).join('、')}`);
  }
  if (j.ledger?.fav_err) lines.push(`加进我喜欢的音乐时出问题：${j.ledger.fav_err}`);
  return lines.join('\n');
}

function fmtLedger(j, limit) {
  if (!j.ok) return `读账本失败：${j.error}`;
  const all = Object.entries(j.songs)
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => (b.count || 0) - (a.count || 0) || String(b.last || '').localeCompare(String(a.last || '')));
  if (!all.length) return '账本还是空的，一首都没点过。';
  const shown = all.slice(0, limit);
  const lines = [`账本更新于 ${j.updated || '未知'}，共 ${all.length} 首点过。`];
  for (const s of shown) {
    lines.push(`- ${s.name}${s.artist ? ` / ${s.artist}` : ''}：${s.count} 次${s.count >= 2 ? '（已在喜欢里）' : ''}　最后 ${s.last || ''}`);
  }
  return lines.join('\n');
}

export function makeTools(world) {
  const cfg = () => (world && world.ctx && world.ctx.cfg) || {};
  /**
   * 0.17.10：发给 AI 的前置语句（工具说明）改成可写 —— 设置页「AI 设置」里那段 textarea。
   * 留空就走 PLAY_DECL.description 这份默认；用户改了就整段替换。
   */
  const playDesc = () => {
    const v = String(cfg().aiPlayPrompt || '').trim();
    /* 0.17.44：自定义文案只替换"怎么说"，**安全约束始终追加**，不能被改没。
       0.2.34：批量回执规则也必须追加，否则旧自定义文案会让 AI 只报第一首。 */
    return v ? `${v}\n${CUA_RULE}\n${NAME_RULE}\n${BATCH_RULE}` : `${PLAY_DECL.description}\n${NAME_RULE}\n${BATCH_RULE}`;
  };
  return [
    {
      ...PLAY_DECL,
      get description() { return playDesc(); },
      handler: async (args) => {
        let songs = Array.isArray(args.songs) ? args.songs : [];
        let randomTakeover = false;
        /* 3.0.0（用户口径）：「随便来一首 / 几首」是他明确下的命令 —— 不管 aiRandomChain 开关，
           歌都要取到、都要放；那个开关只管「顺带把接力打开、当她递的」这一层。 */
        let randomPick = false;
        const c = cfg();
        /* 4.0.35（用户口径 2026-12-16）：没有具体歌名，只说「想听经典老歌 / 热歌 / 热门歌」——
           直接挑一张热门歌单，默认随机 100 首，清空当前队列，第一首立刻起播。 */
        /* 4.0.33：大模型第一级只标了「要一批歌」+ 主体词。后台二级分派：
           已登记的曲风走曲风歌单，没登记的主体先按歌手找、再按这个词搜歌单（吴语/评弹也能走）。 */
        if (args.playlistSubject && typeof args.playlistSubject === 'object') {
          const subject = String(args.playlistSubject.subject || '').trim();
          const flavor = String(args.playlistSubject.flavor || '').trim();
          const start = String(args.playlistSubject.start || '').trim();
          /* 4.0.38：整张歌单全部加进来，不再按 100/300 截断。 */
          const pickSrc = String(args.playlistSubject.src || args.source || '').trim();
          const got = await pickSubjectPlaylist(c, { subject, flavor, start, src: pickSrc });
          if (!got || !got.ok) {
            return `没找到「${subject}」的歌单，换个说法或者说一首具体的歌名。`;
          }
          return startPlaylistPick(c, got, { strictSrc: Boolean(pickSrc) });
        }
        if (args.hotPlaylist && typeof args.hotPlaylist === 'object') {
          const want = String(args.hotPlaylist.query || '热门歌曲');
          /* 4.0.38（用户口径）：不传 limit 就是整张歌单全部加进来。 */
          const limit = Number(args.hotPlaylist.limit) > 0 ? Math.max(1, Number(args.hotPlaylist.limit)) : Infinity;
          const pickSrc = String(args.hotPlaylist.src || args.source || '').trim();
          const got = pickSrc
            ? await pickSrcPlaylist(c, { query: want, src: pickSrc, limit })
            : await pickHotPlaylist(c, { query: want, limit });
          return startPlaylistPick(c, got, { strictSrc: Boolean(pickSrc) });
        }
        /* 「全部加进来」：只补上一次没入队的尾巴，不再清空已经排好的那 100 首。 */
        if (args.playlistMore === true) {
          const st = HOT_BATCH;
          if (!st || Date.now() - st.at > HOT_BATCH_TTL) {
            return '还没有正在播的热门歌单；先说一句「我想听经典老歌」或「来点热歌」再全部加。';
          }
          if (!st.rest.length) return '这张歌单已经全部加进来了。';
          const rest = st.rest.slice();
          st.rest = [];
          void queueHotRest(c, rest, st.backend);
          return `剩下的 ${rest.length} 首正在往队列里加，第一首还在放。`;
        }

        /* 3.0.0（用户口径）：「放周杰伦的歌」—— 只点名了歌手、没说歌名。
           取他 5 首让他挑（一、二、全部都放），不直接放。 */
        const onlyArtist = String(args.artist || '').trim();
        const startSong = String(args.startSong || '').trim();
        const onlyArtistSrc = String(args.source || '').trim();
        if (!songs.filter((x) => x && (x.name || x.title)).length && onlyArtist) {
          /* 4.0.31（用户口径）：大模型判断「一首周杰伦的歌」时只放一首，
             不打开整张歌单；取这位歌手的第一首直接起播。 */
          if (args.one === true) {
            let top = null;
            try { top = await world.searchArtistTop({ artist: onlyArtist, limit: 5, src: onlyArtistSrc }); } catch { top = null; }
            if (!top || !top.ok || !top.items.length) {
              return `没搜到${onlyArtist}的歌（${onlyArtistSrc ? '这个源' : '四家都没对上'}），换个写法或者给首歌名。`;
            }
            const it = top.items[0];
            songs = [{
              name: it.name,
              artist: it.artist || onlyArtist,
              ...(it.id ? { id: String(it.id) } : {}),
              ...(it.src ? { source: it.src } : {}),
            }];
          } else {
            /* 4.0.31（用户口径 2026-12-16）：只点名歌手时，先找这位歌手的（原唱/热门/精选）歌单，
               直接整单起播；找不到歌单才退回原来的「取 5 首让他挑」。 */
            try {
              const pl = await pickArtistPlaylist(c, { artist: onlyArtist, startSong, src: onlyArtistSrc });
              if (pl && pl.ok && pl.songs && pl.songs.length) {
                return startPlaylistPick(c, pl, { strictSrc: Boolean(onlyArtistSrc) });
              }
            } catch { /* 歌单取不到就退回单曲挑选 */ }
            let top = null;
            try { top = await world.searchArtistTop({ artist: onlyArtist, limit: 5, src: onlyArtistSrc }); } catch { top = null; }
            if (!top || !top.ok || !top.items.length) {
              return `没搜到${onlyArtist}的歌（${onlyArtistSrc ? '这个源' : '四家都没对上'}），换个写法或者给首歌名。`;
            }
            const NAME = { netease: '网易云', kugou: '酷狗', qq: 'QQ', qishui: '汽水' };
            const rows = top.items.map((it, i) => `${i + 1}. 《${it.name}》`
              + `${it.artist && it.artist !== onlyArtist ? ` — ${it.artist}` : ''}`
              + `${NAME[it.src] ? `（${NAME[it.src]}）` : ''}`);
            const heads = ['一', '二'];
            const opts = top.items.slice(0, 2).map((it, i) => `${heads[i]}、《${it.name}》`).concat('全部都放');
            return `找到了${onlyArtist}的 ${top.items.length} 首：\n${rows.join('\n')}\n照这个做：`
              + `\n1）说一句：「找到了${onlyArtist}的 ${top.items.length} 首：`
              + `${top.items.map((x) => `《${x.name}》`).join('、')}。」`
              + `\n2）马上调 **pet_ask**：question「你想听哪首？」，options 就这三条：「${opts.join('」「')}」。`
              + `\n3）选一 / 二 → 用 netease_do 写「[S]他选的那首|${onlyArtist}」再调一次（这次直接放）；`
              + `选全部都放 → 用 netease_do 写一行「[B]歌1|歌手;歌2|歌手…」，把这 ${top.items.length} 首按顺序放进去（第 1 首起播，其余排队）。`
              + `\n**别自己替他挑，也别把这 ${top.items.length} 首当歌单念一遍。**`;
          }
        }
        // 0.17.2：随机播放请求 —— 「随便来一首 / 随便来几首」，现场取，不等预热
        if (args.random === true || !songs.length) {
          /* 3.0.0（用户口径）：不是读缓存就完事 —— 天气下一首 → 天气这批 → 今天听什么（空就现场算）→ 听歌历史。
             count 只管「随便来几首」的条数，默认 1；显式说了十首这类不特判，按 5 首给。 */
          const wantN = Math.max(1, Math.min(10, Math.trunc(Number(args.count) || 1)));
          let picks = [];
          try { picks = await world.drawRandomSongs({ count: wantN }); } catch { picks = []; }
          if (!picks.length) return '这会儿没取到歌（设置里选的那个池子——按天气 / 今天听什么——还没算好），等一下再喊我一次。';
          songs = picks;
          randomPick = true;
          // aiRandomChain 关着 = 「别顺手接管接力」；歌照样放，只是不把接力打开
          /* 4.0.43（用户口径 2026-12-26）：①「播放一首，接力点歌就不关；只要大于一首，接力点歌都关掉」——
             随机「来几首」按批量处理 → 不接管接力（歌照放，接力这一轮收场）。
             ②「只关这一轮的接力，设置不动」—— 要接管时**不再把设置里的 `chainPick` 写成 true**
             （以前会偷偷把开关拨开）；开关本身关着就照开关走（闸那边直接判 off）。 */
          if (c.aiRandomChain !== false && songs.length <= 1) {
            randomTakeover = c.chainPick !== false;
          }
        }
        if (!songs.length) return '没给歌名。';
        /* 4.0.43（用户口径 2026-12-26）：**大于一首就关掉接力点歌**（几百首排着队，接力没意义），
           只放一首时才让它按原来的规矩（她递的那首 / 他点的）走。 */
        const manySongs = songs.filter((s) => s && (s.name || s.title)).length > 1;
        // 0.1.38：当前播放器 —— 后面所有「要不要拉网易云」的判断都看它
        /* 0.2.66（用户实测）：AI 为了「这首用网易云放」去调了 netease_source，
           结果把**默认音源**也改了（现场：playerBackend 从 mpv-kugou 变成 mpv-netease）。
           现在支持一次性指定：source:'netease'/'kugou' 只影响这一次播放，配置一个字不动。 */
        /* 2026-12-10（用户口径）：榜单里点的歌，源在列榜那一刻就已经定了 ——
           preferSource 就是那个源。当前后端正好是同一家的客户端就继续用客户端，
           否则走这一家的 MPV。这样点「第二首」不用再去三家搜，也不会串源。 */
        let backendOverride = perCallBackend((args && args.source));
        const preferSrc = String((args && args.preferSource) || '').trim().toLowerCase();
        if (!backendOverride && preferSrc) {
          const curId = String(c.playerBackend || 'netease-client');
          const curSrc = /-client$/.test(curId) ? sourceOfBackend(curId) : '';
          backendOverride = curSrc === preferSrc ? curId : `mpv-${preferSrc}`;
        }
        /* 0.2.84（用户口径）：只有「点听歌排名那三列时长」这一次要严格 —— 降档后只剩试听片段就不放。
           点歌名、AI 点歌那些地方一律走老路：该试听就试听。 */
        const fullOnly = Boolean(args && args.fullOnly === true);
        /* 0.2.87（用户口径）：搜索页点歌「只记播放不记点歌」。
           playerplay 只在 by === 'user' 或 undefined 时才写点歌账本，这里给个自己的 by 就跳过了；
           听歌流水由采样器照常记，排名里还是看得到。 */
        const noCount = Boolean(args && args.noCount === true);
        /* 2026-12-15（用户现场「播放隐形的翅膀」放成了《翅膀》/林俊杰）：
           intent 那边把「A的B」切成「歌手 A / 歌名 B」，但歌名本身可能带「的」。
           切过的一律先拿**完整短语**搜一遍：搜到同名歌（隐形的翅膀）就按这一首放；
           搜不到（周杰伦的晴天）才保留「歌手 A / 歌名 B」的原判断。 */
        if (!randomTakeover && songs.length === 1 && songs[0].fromDe === true && !String(songs[0].id || '').trim()) {
          const full = String(songs[0].full || '').trim();
          if (full) {
            let v = null;
            try { v = await world.searchVersions({ title: full, limit: 5 }); } catch { v = null; }
            const hit = (v && v.ok && Array.isArray(v.items))
              ? v.items.find((it) => it && sameKey(it.name, full))
              : null;
            if (hit) {
              const src = String(hit.src || '');
              const id = String(src === 'qq'
                ? (hit.songmid || hit.id || '')
                : src === 'kugou'
                  ? (hit.mixSongId || hit.hash || hit.id || '')
                  : (hit.id || ''));
              songs = [{ name: hit.name || full, artist: hit.artist || '', id, source: src }];
              if (src && !backendOverride) {
                const curId = String(c.playerBackend || 'netease-client');
                const curSrc = /-client$/.test(curId) ? sourceOfBackend(curId) : '';
                backendOverride = curSrc === src ? curId : `mpv-${src}`;
              }
            }
          }
        }
        let backend = backendOverride || playerNeeds(c).id;
        /* 0.17.65：先认「这一次是不是接受她刚才的安静提议」。
           判据两样：这条提议还没作答、而且这次要放的就是她提议的那一首（单曲、歌名归一化比）。
           时间锚点两选一（见 recentIdleOffer）：他点了「放《X》」就按**点击时刻**算 30 秒（0.17.65 主路径，
           等十分钟后才点也算）；没拿到点击（AI 自主调工具）退回「她开口 + 30 秒」的老口径。 */
        const offer = recentIdleOffer(OFFER_WINDOW_MS);
        /* 2026-12-06（用户口径）：AI 回来的只有歌名 → 先把后台记的 ID 补进这一首，
           后面播放就是「按 ID 直接放」，判断和播放都靠 ID，不再靠歌名去搜。 */
        if (offer && !randomTakeover) adoptOfferIds(songs, offer);
        const acceptOffer = !randomTakeover && isOfferAccept(songs, offer);
        /* 0.2.98（用户口径）：只说了歌名、没说谁唱的（也没给 id）→ 不直接放，
           先在这首歌的 5 个版本里让他挑；只有点名了固定歌手，才走原来的严格匹配直接放。
           接受她刚才的安静提议时不算（那首是她点的，直接接上）。 */
        if (!randomTakeover && !acceptOffer && songs.length === 1
          && !String(songs[0].artist || '').trim() && !String(songs[0].id || '').trim()) {
          const want = String(songs[0].name || songs[0].title || '').trim();
          if (want) {
            let v = null;
            try { v = await world.searchVersions({ title: want, limit: 5 }); } catch { v = null; }
            /* 4.0.27（《花妖》现场）：这份「版本候选」也要连源+ID 记下来。
               他点「女生版」以后，模型只会再报一次歌名+歌手 —— 有了这条登记，
               就能按候选里那一条的源和 ID 直放（网易云 2079414313），
               不会再去当前后端（QQ）按名字搜、然后连着失败。 */
            if (v && v.ok && Array.isArray(v.items) && v.items.length) {
              try {
                setListing(v.items.map((it) => ({
                  name: it.name,
                  artist: it.artist,
                  source: String(it.src || ''),
                  id: String(it.src === 'qq'
                    ? (it.songmid || it.id || '')
                    : it.src === 'kugou'
                      ? (it.mixSongId || it.hash || it.id || '')
                      : (it.id || '')),
                  board: 'versions',
                })));
              } catch { /* 记不上就退回按名字搜 */ }
            }
            /* 3.0.0（用户口径）：按版本条数分档 ——
               1 条：不弹窗，直接放这一版（下面继续走正常播放）；
               2 条：两选一（一、二），没有「全部都放」；
               3 条及以上：三选一。 */
            /* 2026-12-10（用户口径）：跨源搜索一次就全发了，回来先看「共识」——
               两家及以上的第一名是同一个「歌名+歌手」→ 直接认定这一版放，不再问他选哪个。
               各家报的歌手不一样时才退回弹选项。 */
            const top = v && v.ok && v.items && v.items[0];
            if (top && (Number(top.top1) || 0) >= 2) {
              songs = [{ ...songs[0], name: top.name || want, artist: top.artist || '' }];
              const tsrc = String(top.src || '');
              if (tsrc && !backendOverride) {
                const curId2 = String(c.playerBackend || 'netease-client');
                const curSrc2 = /-client$/.test(curId2) ? sourceOfBackend(curId2) : '';
                backendOverride = curSrc2 === tsrc ? curId2 : `mpv-${tsrc}`;
                backend = backendOverride;
              }
            } else if (v && v.ok && v.items.length === 1) {
              const only = v.items[0];
              songs = [{ ...songs[0], name: only.name || want, artist: only.artist || '' }];
            } else if (v && v.ok && v.items.length) {
              const NAME = { netease: '网易云', kugou: '酷狗', qq: 'QQ', qishui: '汽水' };
              const rows = v.items.map((it, i) =>
                `${i + 1}. ${it.artist || '未知歌手'}${NAME[it.src] ? `（${NAME[it.src]}）` : ''}`);
              const optChars = ['一', '二', '三'];
              const pickN = Math.min(3, v.items.length);
              const opts = v.items.slice(0, pickN).map((it, i) => `${optChars[i]}、${it.artist || '未知歌手'}`);
              const howMany = pickN === 2 ? '这两条' : '这三条';
              return `没指定谁唱的，先别放。找到了「${want}」的 ${v.items.length} 个版本：\n${rows.join('\n')}`
                + `\n照这个做：`
                + `\n1）说一句：「找到了《${want}》，这 ${v.items.length} 个版本：${v.items.map((it) => it.artist || '未知歌手').join('、')}。」`
                + `\n2）马上调 **pet_ask**：question「你想听哪个版本？」，options 就${howMany}：「${opts.join('」「')}」。`
                + `\n3）他选一 / 二${pickN === 3 ? ' / 三' : ''}（或自己写了后面几个的名字）→ 用 netease_do 写「[S]${want}|他选的那位歌手」`
                + ` 再调一次，这次会直接放。`
                + `\n**不要自己挑一个版本就放，也不要把 ${v.items.length} 条全念成歌单。**`;
            }
          }
        }
        // 0.0.1.6.38：他有动作了（开口点歌）→ 「先安静着」这个临时开关就解除
        clearQuiet('play-tool');
        // 0.17.60：接受提议不算「用户自己点歌」——不记 BLOCK 类动作，别让接力在 45 秒里被挡；
        // 只留一条 'offer-accept' 的记录（不在 userAction 的 BLOCK 名单里）。
        if (acceptOffer) {
          markUserAction('offer-accept', String(songs[0].name || songs[0].title || '').slice(0, 80));
          // 0.17.65：认领即收口 —— 写 answeredAt，免得同一条提议在 30 秒里被第二首歌再认领一次
          markIdleAnswered();
        } else {
          markUserAction('play', songs.map((x) => x && (x.name || x.title)).filter(Boolean).join('、').slice(0, 80));
        }
        const explicitPlaylist = (typeof args.playlist === 'string' && args.playlist.trim())
          ? args.playlist.trim()
          : '';
        // 0.17.60：接受提议时歌单按「此刻页」同一套规则（勾了「接力点歌歌单」才换成 AI 推荐歌单）；
        // 他自己点名给歌单的，仍然听他的。
        const plFromOffer = (!explicitPlaylist && acceptOffer) ? pickTargetPlaylist(c, 'now') : '';
        const playlist = explicitPlaylist || plFromOffer;
        // 接受提议 = 她选的歌，不记点歌次数（和「此刻页点歌」同一口径）
        const auto = args.auto === true || randomTakeover || randomPick || acceptOffer;
        // 0.0.1.6.39：走到这一步就是「确定要放歌」了 —— 客户端没开就这时候拉起来，
        // 别在开口询问的时候拉（用户口径：只有确定放歌才拉起）。
        if (backend === 'netease-client' && !(await cdpAlive(c.cdpPort))) {
          const up = await ensureClient(c, { timeoutMs: 25000 });
          if (!up.ok) {
            return up.reason === 'no-exe'
              ? '网易云没开，也找不到它的安装位置，放不了。'
              : '网易云没开，我试着拉了一下但没起来，放不了。';
          }
        }
        // 0.17.18（方案 A）：他开口的这一刻先把接力掐掉 —— 后面 `playSongs` 要跑 1.4~10 秒，
        // 等它回来再标 user-ask 就晚了：上一轮「已播报」的承诺会抢在这几秒里把歌换掉。
        // 0.17.60：接受她的提议时**不许掐**（那正是要接着跑的这一轮）。
        if (manySongs || (!randomTakeover && !acceptOffer)) {
          // 顺带把已经出口/正在合成的那句「即将播放《X》」撤掉 ——
          // 不然会出现「接力已停止，却又念了一句，歌没换」。
          try { stopSpeaking(); } catch { /* 没在播就无所谓 */ }
          try { beginUserTakeover(); } catch { /* 标记失败就退回老路子，末尾那次 markOrigin 仍然会标 */ }
        }
        // 0.17.60：接受提议时，先把「这首是她递的」标上去，再开播 ——
        // 跟 `answerIdle` 一样抢在 `playSongs` 那几秒之前占位，免得上一轮接力把歌换掉。
        if (acceptOffer) {
          try {
            const f = songs[0] || {};
            markOrigin('her-offer', { name: f.name || f.title || '', artist: f.artist || '' });
          } catch { /* 标记失败不影响这次点歌，末尾那次还会再标一次 */ }
        }
        // 0.1.38（用户口径）：AI 发来的歌名也按**当前选的客户端**确定 ——
        // 非网易云客户端不再碰 CDP / 100% 走 playOnBackend；网易云客户端那条一行不改。
        if (backend !== 'netease-client') {
          if (manySongs || (!randomTakeover && !acceptOffer)) {
            try { stopSpeaking(); } catch { /* 没在播就无所谓 */ }
            try { beginUserTakeover(); } catch { /* 同上 */ }
          }
          if (acceptOffer) {
            try {
              const f = songs[0] || {};
              markOrigin('her-offer', { name: f.name || f.title || '', artist: f.artist || '' });
            } catch { /* 不影响这次点歌 */ }
          }
          const okd = [];
          const bad = [];
          const by = noCount ? 'search' : ((randomTakeover || acceptOffer) ? 'her' : 'user');
          // 新点歌一律清掉上一批没放完的队列（换后端、换歌都不该被旧队列插队）
          clearKugouQueue();
          const isMpv = backend === 'mpv-kugou' || backend === 'mpv-netease' || backend === 'mpv-qq';
          const isBatch = isMpv && songs.length > 1;
          /* 0.1.39（测试3，用户口径）：酷狗客户端只弹第一首，其余排队。
             酷狗没有批量入队接口，每发一次 kugou://play 就抢一次前台；
             剩下的进插件小队列，按控制条「下一首」时优先消耗。 */
          const onlyFirst = backend === 'kugou-client' && songs.length > 1;
          const playList = onlyFirst ? songs.slice(0, 1) : songs;
          for (let i = 0; i < playList.length; i += 1) {
            const one = typeof playList[i] === 'string' ? { name: playList[i] } : (playList[i] || {});
            const nm = String(one.name || one.title || '').trim();
            if (!nm) continue;
            /* 0.1.40（用户实测）：AI 会把拿不准的写法放进 alt（「浮游志」「蜉蝣志」）。
               以前只拿 name 搜，错名在酷狗一条都搜不到；现在按 name → alt 依次试，
               第一个放成了就停，避免多弹一次窗。 */
            const names = [nm];
            const rawAlt = Array.isArray(one.alt) ? one.alt : (one.alt ? [one.alt] : []);
            for (const a of rawAlt) {
              let cand = String(a || '').trim();
              const ar = String(one.artist || '').trim();
              // alt 里可能写成「蜉蝣志 石岩」，把尾巴上的歌手去掉，别拼成两个歌手
              if (cand && ar && cand.toLowerCase().endsWith(ar.toLowerCase())) {
                cand = cand.slice(0, cand.length - ar.length).trim();
              }
              if (cand && !names.includes(cand)) names.push(cand);
            }
            const base = {
              artist: String(one.artist || ''),
              id: String(one.id || one.songId || ''),
              hash: String(one.hash || ''),
              albumId: String(one.albumId || ''),
              mixSongId: String(one.mixSongId || ''),
              highHash: String(one.highHash || ''),
            };
            /* 4.0.27（用户口径）：从搜索结果里点中的那条，**源和 ID 要一起传**。
               只报名字的话，插件只能拿当前后端重搜，那个版本不在这个源就永远搜不到
               （《花妖》女生版只在网易云有、当前后端是 QQ，连试 6 次全落空）。
               规则：本条自带 source + ID → 直接切到那个源的后端按 ID 放，且不再跨源；
               只报名字没带 ID → 先查「刚才搜过的清单」（lastsongs），命中就把源和 ID 补回来。 */
            const songSrcOf = (v) => {
              const s = String(v || '').trim().toLowerCase();
              return (s === 'netease' || s === 'kugou' || s === 'qq' || s === 'qishui') ? s : '';
            };
            let songSource = songSrcOf(one.source);
            const hasId = Boolean(base.id || base.hash || base.songmid || base.mixSongId);
            if (!songSource) {
              /* 模型没给 source：按 id 形状反推（QQ songmid 像 8 位字母数字、酷狗 hash 32 位 hex）。 */
              if (!hasId && !String(one.songId || '').trim()) {
                try {
                  const rec = findListing(nm, String(one.artist || ''));
                  if (rec && rec.id) {
                    base.id = String(rec.id);
                    if (rec.source) songSource = songSrcOf(rec.source);
                    if (rec.artist && !base.artist) base.artist = String(rec.artist);
                    if (String(rec.source) === 'qq') base.songmid = String(rec.id);
                    if (String(rec.source) === 'kugou') base.mixSongId = String(rec.id);
                  }
                } catch { /* 缓存查不到就按老路走 */ }
              } else if (base.songmid || /^[0-9a-zA-Z]{8}$/.test(base.id) && /^[0-9a-zA-Z]+$/.test(base.id) && !/^\d+$/.test(base.id)) {
                /* 8 位串且不是纯数字 → QQ 的 songmid */
                songSource = songSource || 'qq';
              }
            }
            const songBackend = (isMpv && songSource && !backendOverride && backend !== 'kugou-client')
              ? `mpv-${songSource}` : backend;
            /* 2026-12-11（用户口径）：点名要「粤语版 / 日语版」这类版本时，先走酷狗搜索按语种标签筛，
               命中了就把那一版的 id/hash 直接带上，后面的匹配就不再靠猜。
               ——「放《富士山下》就放它的国语版」这种坑，靠的就是这一步。
               没点名语种、或筛不到，就保持原来的按名字搜。 */
            let langPick = null;
            const wantLang = String(one.lang || '').trim();
            if (wantLang) {
              try {
                const lk = await kugouSearch(`${nm} ${wantLang}`, { pagesize: 30 });
                if (lk && lk.ok && Array.isArray(lk.list)) {
                  const flat = (s) => String(s || '').replace(/[\s　]/g, '').toLowerCase();
                  const want = flat(nm);
                  const cands = lk.list.filter((x) => String(x.lang || '') === wantLang);
                  const score = (x) => {
                    const n = flat(x.name).replace(/\s*(live|伴奏|纯音乐|dj版|remix)\b/gi, '');
                    if (n === want) return 3;
                    if (n.includes(want) || want.includes(n)) return 2;
                    return 0;
                  };
                  cands.sort((a, b) => score(b) - score(a));
                  const best = cands.find((x) => score(x) > 0) || cands[0] || null;
                  if (best) {
                    langPick = {
                      name: String(best.name || nm),
                      artist: String(best.singer || ''),
                      hash: String(best.hash || ''),
                      albumId: String(best.albumId || ''),
                      mixSongId: String(best.mixSongId || ''),
                      highHash: String(best.highHash || ''),
                    };
                  }
                }
              } catch { /* 搜不到语种版就退回按名字放 */ }
            }
            /* 2026-12-11（用户口径）：有特定语种就**先走酷狗**（语种标签只有酷狗有），
               那一版放不成，再按正常三源对比放原曲；没点名语种时一切照旧。
               酷狗 id（hash / MixSongID）只在酷狗后端有效：当前是 MPV·网易云/QQ 时，
               先临时切到 MPV·酷狗试这一版，不把它塞进别的源去搜。 */
            const tries = [];
            if (langPick) {
              const kgBackend = backend === 'mpv-kugou' || backend === 'kugou-client'
                ? backend
                : (isMpv ? 'mpv-kugou' : '');
              if (kgBackend) {
                tries.push({
                  song: {
                    ...langPick, name: String(langPick.name || nm), lang: wantLang, origin: 'ai',
                  },
                  backend: kgBackend,
                  crossSource: false,
                });
              }
            }
            for (const name of names) {
              /* 4.0.27：这条自带源+ID 时，就用那个源的后端放，不跨源（跨源就只能拿名字重搜，必错）。 */
              tries.push({
                song: { ...base, name, ...(songSource ? { source: songSource } : {}) },
                backend: songBackend,
                crossSource: songSource ? false : (isMpv && !backendOverride),
              });
            }
            let r = null;
            for (const t of tries) {
              r = await playOnBackend(c, t.song, by, t.backend, {
                // 0.2.18：批量时第一首真起播，其余进 MPV 队列，不再一首顶掉一首。
                // 4.0.27（用户口径）：进队列的是插队 —— 第 2 首紧跟当前、第 3 首紧跟第 2 首。
                enqueue: isBatch && okd.length > 0,
                insertOffset: (isBatch && okd.length > 0) ? okd.length : 0,
                fullOnly,
                /* 0.2.64（用户口径）：AI 点歌直接跨源 —— 当前源没有对得上的版本，
                   就去另一个 MPV 源找同一首（歌名+歌手对上）放，并提示用了哪个源。 */
                crossSource: t.crossSource,
              });
              if (r.ok) break;
            }
            /* 0.2.18（用户口径）：批量通道自动选版 —— 同名多版本时不再把候选丢回模型，
               按当前候选顺序再试几首，选到能放的那一版就算了；单首点歌保持原行为。 */
            if (isBatch && (!r || !r.ok) && r && Array.isArray(r.candidates)) {
              for (const cand of r.candidates.slice(0, 4)) {
                const oneTry = {
                  name: String(cand.name || nm), artist: String(cand.artist || one.artist || ''),
                  id: String(cand.id || ''), hash: String(cand.hash || ''), albumId: String(cand.albumId || ''),
                  mixSongId: String(cand.mixSongId || ''), highHash: String(cand.highHash || ''),
                };
                r = await playOnBackend(c, { ...oneTry, origin: 'ai' }, by, backend, { enqueue: okd.length > 0, crossSource: isMpv && !backendOverride, fullOnly });
                if (r.ok) break;
              }
            }
            if (r && r.ok) okd.push({ ...r, wantArtist: String(one.artist || '') }); else bad.push({
              name: nm,
              why: String((r && (r.message || r.reason)) || '没放成'),
              candidates: (r && Array.isArray(r.candidates)) ? r.candidates : [],
            });
            // 一次只让一家客户端接一首；交给酷狗客户端会弹窗，留点时间别打架
            if (i < playList.length - 1) await new Promise((res) => setTimeout(res, 1200));
          }
          // 第一首真放起来了才排队；第一首就没放成，排了也没人接
          const queued = (onlyFirst && okd.length) ? setKugouQueue(songs.slice(1), by) : 0;
          try {
            const first = songs.find((x) => x && (x.name || x.title)) || songs[0] || null;
            if (okd.length) markOrigin(((randomTakeover || acceptOffer) && !manySongs) ? 'her-offer' : 'user-ask', first
              ? { name: first.name || first.title || '', artist: first.artist || '' }
              : null);
          } catch { /* 标记失败不影响这次点歌 */ }
          if (!okd.length) {
            const shown = bad.slice(0, 5).map((b) => `${b.name}（${b.why}）`).join('；');
            const rest = bad.length > 5 ? `；其余 ${bad.length - 5} 首没放成` : '';
            return `没点成：${shown || '当前播放器放不了'}${rest}${isBatch ? '' : fmtCandidates(bad)}`;
          }
          /* 0.2.18（用户口径）：批量回执最多列 5 首，超过只报剩余数量；
             原唱/翻唱只报数字，不把候选、URL、完整队列回传给模型。 */
          if (isBatch) {
            let orig = 0;
            let cover = 0;
            let unknown = 0;
            for (const x of okd) {
              const want = String(x.wantArtist || '').trim();
              if (!want) unknown += 1;
              else if (sameKey(x.artist, want)) orig += 1;
              else cover += 1;
            }
            /* 0.2.34：先明确第一首在放、后面几首在排队，再把歌名列出来；
               AI 回话只报第一首时，多半是把上一版「一句现在为你播放」直接照抄了。 */
            const shown = okd.slice(0, 5).map((x) => `《${x.title}》`).join('、');
            const rest = Math.max(0, okd.length - 1);
            const lines = [
              `本批 ${okd.length} 首：第一首《${okd[0].title}》正在播放，其余 ${rest} 首已排队。`
              + `原唱 ${orig} 首，翻唱 ${cover} 首${unknown ? `，未标注 ${unknown} 首` : ''}。`,
            ];
            if (shown) lines.push(`按顺序：${shown}${okd.length > 5 ? `；其余 ${okd.length - 5} 首未列` : ''}`);
            if (bad.length) {
              const bshown = bad.slice(0, 5).map((b) => `${b.name}（${b.why}）`).join('；');
              const brest = bad.length > 5 ? `；其余 ${bad.length - 5} 首没放成` : '';
              lines.push(`没放成：${bshown}${brest}`);
            }
            if (randomTakeover && c.chainPick !== false) lines.push('（随机接管：接力点歌已开启。）');
            if (acceptOffer) lines.push('（这是他接受了她刚才的提议。）');
            if (backendOverride) lines.push('（这次只是这批指定了音源，默认音源没改。）');
            /* 0.2.67：批量里也有换源的，逐首点出来，别让 AI 只报「都在放」。 */
            const sw = okd.filter((x) => x.switchedTo);
            for (const x of sw) lines.push(String(x.message || `《${x.title}》换了音源放`) + '。');
            if (sw.length) lines.push('【必须交代】有歌换了音源，回话时要说清换了哪个源，默认音源没变。');
            return lines.join('\n');
          }
          /* 0.2.66：临时指定音源时，回执要说**这次用的是哪个**，
             并且点明默认音源没动 —— 否则 AI 容易顺口说「已经切到网易云了」。
             0.2.67（用户实测）：跨源之后回执必须**明说换了源** ——
             原来的「已在MPV·网易云播放」让 AI 以为一切照常，一句都没跟用户交代，
             用户看到的是「歌换了源放，但没人告诉我」。 */
          const switched = okd.filter((x) => x.switchedTo);
          const label = backendOverride
            ? (((playerSnapshot(c).players || []).find((p) => p.id === backend) || {}).label || backend)
            : playerMeta(c).label;
          const lines = switched.length === okd.length
            ? [`已播放：${okd.map((x) => `《${x.title}》`).join('、')}`]
            : [`已在${label}播放：${okd.map((x) => `《${x.title}》`).join('、')}`];
          for (const x of switched) {
            // 这句就是给人看的那句（《X》网易云没有对得上的版本 · 已用酷狗放）
            lines.push(String(x.message || `《${x.title}》当前源放不了，已换源播放`) + '。');
          }
          if (switched.length) {
            lines.push('【必须交代】上面这几首改用了别的音源，回话时要说清「{原音源}没有，已用{实际音源}放」，'
              + '不能只说「现在为你播放」。默认音源没有变。');
          }
          if (backendOverride) lines.push('（这次只是这首指定了音源，默认音源没改。）');
          if (randomTakeover && c.chainPick !== false) lines.push('（随机接管：接力点歌已开启。）');
          if (acceptOffer) lines.push('（这是他接受了她刚才的提议。）');
          if (queued) lines.push(`其余 ${queued} 首已排队；按控制条「下一首」会依次放（不自动抢下一首）。`);
          if (bad.length) lines.push(`没放成：${bad.map((b) => `${b.name}（${b.why}）`).join('；')}${fmtCandidates(bad)}`);
          return lines.join('\n');
        }
        const r = await playSongs({
          playlist: playlist || c.playlist || '',
          songs,
          auto,
          dryRun: false,
          cdpPort: c.cdpPort,
          favAt: c.favThreshold,
          autoFav: c.autoFav !== false,
          allowRestart: c.allowRestart === true,
        });
        // 0.16.58：这是**他自己叫她放的歌** → 打 user-ask，接力点歌一律不许顺着往下接。
        // 用户口径：「我让她点几首歌、播放几首，这种不要触发 AI 接力。」
        try {
          const first = songs.find((x) => x && (x.name || x.title)) || songs[0] || null;
          // 随机接管 / 接受她的提议 → 这首算「她递的」，接力才会顺着往下接；他自己点的一律 user-ask
          if (r && r.ok !== false) markOrigin(((randomTakeover || acceptOffer) && !manySongs) ? 'her-offer' : 'user-ask', first
            ? { name: first.name || first.title || '', artist: first.artist || '' }
            : null);
        } catch { /* 标记失败不影响这次点歌 */ }
        // 点歌可能会新建歌单，顺手刷一次下拉缓存（后台，不等）
        refreshPlaylists(c.cdpPort).catch(() => {});
        if (randomTakeover) {
          const f = songs[0] || {};
          if (r && r.ok !== false) {
            return `正在为你播放${f.artist ? `${f.artist}的` : ''}《${f.name || ''}》，接力点歌接着往下接（设置没动）。`;
          }
          return fmtPlay(r);
        }
        // 0.17.60：接受提议这条路上，告诉 AI「接力已开、歌单按此刻页规则」——它回话时不必再解释。
        if (acceptOffer && r && r.ok !== false) {
          return `${fmtPlay(r)}\n（这是他接受了她刚才的提议：接力点歌已开启，歌单按「此刻页」的规则。）`;
        }
        return fmtPlay(r);
      },
    },
    {
      ...CROSS_DECL,
      /* 4.0.24（用户口径 2026-12-10）：跨平台变化只读 digest，不发请求。
         回执写成「一行一首」，AI 直接念；每首带音源，要放按那个源走 netease_play。 */
      handler: async (args) => {
        const kind = String(args.kind || 'all').trim();
        const win = String(args.win || 'day').trim();
        const WINNAME = { h: '近一小时', day: '对比昨天', week: '对比上周同一天' };
        const limit = Math.min(30, Math.max(1, Math.trunc(Number(args.limit) || 12)));
        const NAME = { netease: '网易云', kugou: '酷狗', qq: 'QQ', qishui: '汽水' };
        let d = null;
        /* digestView 按 kind 只回 `list` 一个字段；这里四个分支都要读，
           所以固定取 'all' 那份（crossUp / risers / newSongs / movers / steady 全在）。 */
        try { d = digestView('all', 60, win); } catch { d = null; }
        if (!d) return '跨平台变化还没算出来（四家榜还没同步过一轮）。';
        const at = d.at ? new Date(Number(d.at)).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        /* 2026-12-10（用户口径）：默认只看中文歌 —— 欧美/日韩榜的条目先剔掉，
           对方明确说了「英文歌 / 欧美榜」才由 intent 传 lang:'all' 放回来。 */
        const hasHan = (s) => /[\u4e00-\u9fa5]/.test(String(s || ''));
        const foreign = (x) => /欧美|英文|英语|日语|日文|韩语|韩文|泰语|越南|俄语/.test(String(x.board || ''))
          || (!hasHan(x.name) && !hasHan(x.artist));
        const KEYS = ['crossUp', 'risers', 'newSongs', 'movers', 'steady'];
        const filterDigest = (v) => {
          const o = { ...v };
          for (const k of KEYS) if (Array.isArray(v[k])) o[k] = v[k].filter((x) => !foreign(x));
          return o;
        };
        const onlyZh = String(args.lang || 'zh').trim().toLowerCase() !== 'all';
        let winEff = win;
        let kindEff = kind;
        let lim = limit;
        let note = '';
        const rawMovers = (d.movers || []).length;
        if (onlyZh) d = filterDigest(d);
        /* 2026-12-10（用户口径）：这个小时的变化如果全是英文歌 —— 默认排除后就没得说了。
           先在回执里交代一句，再退到「对比昨天」，从涨幅最大的里面挑 3 首。 */
        if (onlyZh && win === 'h' && rawMovers > 0 && (d.movers || []).length === 0) {
          d = filterDigest(digestView('all', 60, 'day'));
          winEff = 'day';
          kindEff = 'risers';
          lim = 3;
          note = '这个小时的变化全是英文歌（默认已排除）。改看昨天的涨幅，挑涨幅最大的 3 首：';
        }
        const line = (i, s) => `${i + 1}. ${s}`;

        const plats = (pl) => Object.entries(pl || {})
          .map(([k, p]) => `${NAME[k] || k}↑${p.d}（第${p.rank}）`)
          .join(' · ');

        const out = [];
        if (note) out.push(note);
        /* 2026-12-10（用户口径）：这些条目本来就带着榜单的 id 和源 ——
           报出去的同时记下来，下一句「放两个我」直接按 id 取，不用再去三家搜。 */
        try {
          const reg = [];
          for (const [k, rankBase] of [['risers', 1], ['newSongs', 1], ['movers', 1], ['crossUp', 1]]) {
            (d[k] || []).forEach((x, i) => {
              if (x && x.name) reg.push({ name: x.name, artist: x.artist, id: x.id, source: x.source, board: x.board, rank: i + rankBase });
            });
          }
          if (reg.length) setListing(reg);
        } catch { /* 记不住不影响这次诵读 */ }
        if (kindEff === 'movers' || (kindEff === 'all' && winEff === 'h')) {
          const list = d.movers || [];
          out.push(`【全榜变化 · ${WINNAME[winEff] || WINNAME.day}（升跌都算，按变化绝对值排）】${list.length} 首（${at} 统计）`);
          list.slice(0, lim).forEach((x, i) => {
            const dir = x.delta > 0 ? '↑' : '↓';
            out.push(line(i, `${x.artist}《${x.name}》 ${NAME[x.source] || x.source} · ${x.board} 第${x.from}→第${x.to}（${dir}${Math.abs(x.delta)}，榜长 ${x.of}）`));
          });
        }
        if (kindEff === 'crossUp' || kindEff === 'all') {
          const list = d.crossUp || [];
          out.push(`【两平台以上同升 · ${WINNAME[winEff] || WINNAME.day}】${list.length} 首（${at} 统计）`);
          list.slice(0, lim).forEach((x, i) => {
            out.push(line(i, `${x.artist}《${x.name}》 ${x.up}个平台：${plats(x.plats)}`));
          });
        }
        if (kindEff === 'risers' || kindEff === 'all') {
          const list = d.risers || [];
          out.push(`【涨幅最大 · ${WINNAME[winEff] || WINNAME.day}（按榜长归一）】`);
          list.slice(0, lim).forEach((x, i) => {
            out.push(line(i, `${x.artist}《${x.name}》 ${NAME[x.source] || x.source} · ${x.board} 第${x.from}→第${x.to}（↑${x.delta}，榜长 ${x.of}）`));
          });
        }
        if (kindEff === 'newSongs' || kindEff === 'all') {
          const list = d.newSongs || [];
          out.push(`【这个窗里新进榜且进前排 · ${WINNAME[winEff] || WINNAME.day}】`);
          list.slice(0, lim).forEach((x, i) => {
            out.push(line(i, `${x.artist}《${x.name}》 ${NAME[x.source] || x.source} · ${x.board} 第${x.rank}${(x.boards && x.boards.length > 1) ? `（同时 ${x.boards.length} 个榜）` : ''}`));
          });
        }
        if (kindEff === 'steady' || kindEff === 'all') {
          const list = d.steady || [];
          out.push(`【还可以听：多榜在榜、今日没掉】`);
          list.slice(0, lim).forEach((x, i) => {
            out.push(line(i, `${x.artist}《${x.name}》 ${x.boards} 个榜在榜，最好第 ${x.best}（${x.bestBoard}）`));
          });
        }
        return out.join('\n');
      },
    },
    {
      ...CHART_DECL,
      /* 4.0.38（用户口径 2026-12-09）：读榜 + 直接放榜里的歌。
         榜目录与小时快照都在盘上，不联网也读得到；快照过期才补一次。 */
            handler: async (args) => {
        const c = cfg();
        const wantSrc = String(args.source || '').trim().toLowerCase();
        const view = String(args.view || '').trim().toLowerCase();
        /* 4.0.41：AI 有时会说 view:"new" 而不给 board —— 等价成「新歌」，别让它跑去读四家热歌榜。 */
        const key = String(args.board || '').trim() || (view === 'new' ? '新歌' : '');
        const limit = Math.min(30, Math.max(1, Math.trunc(Number(args.limit) || 10)));
        const SRC = { netease: '网易云', kugou: '酷狗', qq: 'QQ', qishui: '汽水' };
        const home = wantSrc || (() => { try { return chartSourceOf(c); } catch { return 'netease'; } })();
        /* 2026-12-10（用户口径）：语种榜「跨源取」——三家谁有这个榜就用谁的；
           播放按**这首歌所属的那个源**走（MPV 三档都能放）。
           但如果播放器是客户端（*-client），客户端只认自己家的歌：
           就只用当前客户端那一路的榜，没有就直说「没有」。 */
        const backendId = String(c.playerBackend || 'netease-client');
        const clientSrc = /-client$/.test(backendId) ? sourceOfBackend(backendId) : '';
        const langKey = String(args.lang || '').trim();
        const hhmm = (t) => new Date(Number(t) || Date.now()).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
        /* 语音「全都放」（2026-12-09 用户口径）：不用他去点界面，说一句就这几首一起排上。
           第一首真放，后面进队列，接力接着走。
           4.0.41（2026-12-24）：整张榜入队要 200/500 首，原来的 20 上限改成 600；回执别把 500 个歌名念完。 */
        const playBatch = async (list, max = 600) => {
          const clean = (list || []).filter((x) => x && x.name).slice(0, max);
          if (!clean.length) return '这会儿没有可排的歌。';
          if (!world || typeof world.playAskAll !== 'function') return '这边没法批量排歌。';
          let r = null;
          try { r = await world.playAskAll(clean, { max }); } catch { r = { ok: false }; }
          const names = clean.map((x) => `《${x.name}》`);
          const brief = names.length > 8 ? `${names.slice(0, 3).join('、')} 等 ${names.length} 首` : names.join('、');
          return r && r.ok
            ? `都排上了：${brief}，先放《${clean[0].name}》，后面一首接一首往下走。`
            : `第一首《${clean[0].name}》都没放出来，这批先算了。`;
        };

        /* ① 上升视角：只看「飙升」榜（日更的热歌榜一小时基本不动），再不行就给「榜前未听过」 */
        if (view === 'rise') {
          const min = Number(c.chartRiseMin) > 0 ? Number(c.chartRiseMin) : 5;
          const RISE_BOARDS = [
            { source: 'netease', id: '19723756' },
            { source: 'kugou', id: '6666' },
            { source: 'qq', id: '62' },
          ];
          let up = null;
          try { up = pickHourRiser(c, { min, boards: RISE_BOARDS }); } catch { up = null; }
          if (up && up.ok && up.risers && up.risers.length) {
            if (args.all === true) return playBatch(up.risers.slice(0, 6));
            const lines = up.risers.slice(0, limit).map((x, i) => `${i + 1}. 《${x.name}》${x.artist ? ` — ${x.artist}` : ''}`
              + `　第 ${x.from} → ${x.to} 名（升 ${x.up} 位 · ${x.boardName}）`);
            return `这一小时冲得最狠的（${lines.length} 条，门槛升 ${min} 位，${hhmm(up.at)} 这一版）：\n${lines.join('\n')}`
              + '\n（回话挑 3 条讲理由，别念全部；他要放就带 play:true，board 用上面那个榜名，index 用榜上的名次，不是列表序号。）';
          }
          let day = null;
          try { day = risePicks(c, { minRise: Math.min(min, 5) }); } catch { day = null; }
          if (day && day.ok && day.songs && day.songs.length) {
            if (args.all === true) return playBatch(day.songs.slice(0, 6));
            const lines = day.songs.slice(0, limit).map((x, i) => `${i + 1}. 《${x.name}》${x.artist ? ` — ${x.artist}` : ''}`
              + `　升 ${Number(x.rise) || 0} 位（${x.boardName || ''}）`);
            return `今天涨幅靠前的（还没有整点基线，先按日涨幅）：\n${lines.join('\n')}`
              + '\n（回话挑 3 条讲理由；他要放就带 play:true + board + keyword。）';
          }
          /* 真没有大跳位时别哑着：给「飙升榜最前面、他还没听过」的几首 */
          let heardSet = new Set();
          const nk = (x) => String(x || '').trim().toLowerCase().replace(/[\s\u3000·・,，.。'"“”‘’《》()（）[\]【】\-—_]/g, '');
          try {
            const rr = await readListens();
            const arr = (rr && (rr.items || rr.songs)) || [];
            heardSet = new Set(arr.map((x) => nk(x.title || x.name)).filter(Boolean));
          } catch { heardSet = new Set(); }
          const picks = [];
          for (const b of RISE_BOARDS) {
            let snap = null;
            try { snap = readSnap(b.source, b.id); } catch { snap = null; }
            const rows = (snap && Array.isArray(snap.items)) ? snap.items : [];
            for (const it of rows.slice(0, 60)) {
              const key = nk(it.n);
              if (!it.n || heardSet.has(key)) continue;
              if (picks.some((p) => nk(p.name) === key)) continue;
              picks.push({
                name: String(it.n),
                artist: String(it.a || ''),
                rank: Number(it.r) || 0,
                board: String(snap.name || b.id),
                source: b.source,
              });
              if (picks.length >= 6) break;
            }
            if (picks.length >= 6) break;
          }
          if (picks.length) {
            if (args.all === true) return playBatch(picks.slice(0, 6));
            const lines = picks.slice(0, limit).map((x, i) => `${i + 1}. 《${x.name}》${x.artist ? ` — ${x.artist}` : ''}`
              + `　第 ${x.rank} 名（${SRC[x.source] || x.source}·${x.board}）`);
            return `这一小时榜上没有大跳位，那就听这个 —— 榜单最前面、你还没听过的：\n${lines.join('\n')}`
              + '\n（回话挑 3 条讲理由；他要放就带 play:true + board + keyword。）';
          }
          return '这会儿没有明显往上冲的歌，榜单最前面那几首你也都听过了（等下个整点再问）。';
        }

        let cat = [];
        try { cat = await chartCatalogCached(); } catch { cat = []; }
        /* chartCatalogCached 是「每家一块 + 里面分组」的形状，这里摊平成「每榜一条」 */
        const flat = [];
        for (const src of (Array.isArray(cat) ? cat : [])) {
          const sKey = String((src && src.key) || '');
          for (const g of ((src && src.groups) || [])) {
            const bs = (g && g.items) || (g && g.boards) || [];
            for (const b of bs) {
              if (b && b.id) {
                flat.push({
                  source: sKey,
                  group: String((g && (g.name || g.label)) || ''),
                  id: String(b.id),
                  name: String(b.name || b.id),
                  /* 4.0.41：目录里是接口给的官方名（酷狗叫 TOP500），口语叫法靠别名表补上 */
                  aliases: aliasesFor(sKey, String(b.id)),
                  cover: String(b.cover || ''),
                  freq: String(b.freq || ''),
                });
              }
            }
          }
        }
        if (!flat.length) return '榜单目录还没取到（面板打开一次「排行榜」页就会落盘），过一会儿再试。';

        /* 2026-12-15：ASR 会把「热歌」听成「乐歌/恶歌」，硬规则又把整段当榜名传进来。
           这里不再只做 includes，按「互相包含 + 最长公共子串 + 一字之差」给榜名打分，
           让「乐歌热歌」「恶歌」都能落回「热歌」。 */
        const strip = (s) => String(s || '')
          .replace(/排行榜|榜单|榜|音乐|歌曲|歌单|的歌/g, '')
          .trim();
        const lcs = (a, b) => {
          let best = 0;
          for (let i = 0; i < a.length; i += 1) {
            for (let j = 0; j < b.length; j += 1) {
              let k = 0;
              while (a[i + k] && b[j + k] && a[i + k] === b[j + k]) k += 1;
              if (k > best) best = k;
            }
          }
          return best;
        };
        const lev = (a, b) => {
          const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
          for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
          for (let i = 1; i <= a.length; i += 1) {
            for (let j = 1; j <= b.length; j += 1) {
              d[i][j] = Math.min(
                d[i - 1][j] + 1,
                d[i][j - 1] + 1,
                d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
              );
            }
          }
          return d[a.length][b.length];
        };
        /* 4.0.41：先按「正名 / 别名」算精确度，再退回原来的模糊分（ASR 听错也得落得回去）。
           同档不硬判输赢 —— 交给下面的 tie（当前音源优先 → 名字含「热歌」优先）。 */
        const boardScore = (kw, name, aliases) => {
          const ah = aliasHit(kw, name, aliases);
          if (ah >= 1000) return 14;   // 整串相等（正名或别名）
          if (ah >= 500) return 12;    // 前缀 / 后缀命中
          if (ah >= 100) return 10;    // 中间包含
          const a = strip(kw);
          const b = strip(name);
          if (!a || !b) return 0;
          if (a === b) return 14;
          if (a.includes(b) || b.includes(a)) return 6 + Math.min(a.length, b.length);
          const l = lcs(a, b);
          let s = l >= 2 ? l : 0;
          if (Math.abs(a.length - b.length) <= 1 && lev(a, b) <= 1) s = Math.max(s, 5);
          return s;
        };
        const resolve = (kw, preferSrc) => {
          if (!kw) return null;
          let pool = flat;
          if (preferSrc) {
            const own = flat.filter((b) => b.source === preferSrc);
            if (own.length) pool = own;
          }
          let best = null;
          let bestScore = 0;
          for (const b of pool) {
            const s = boardScore(kw, b.name, b.aliases);
            if (!s) continue;
            const tie = best && s === bestScore
              ? ((b.source === home) - (best.source === home))
                || ((/热歌/.test(b.name) ? 1 : 0) - (/热歌/.test(best.name) ? 1 : 0))
              : 0;
            if (s > bestScore || (s === bestScore && tie > 0)) {
              best = b;
              bestScore = s;
            }
          }
          return bestScore >= 2 ? best : null;
        };

        /* ② 找要读的榜。4.0.41（用户口径 2026-12-24）：
           一个说法 = **一张榜**（「听热歌榜」就读热歌榜那一张，整榜 200/500 首一起入队），
           只有明说「所有榜 / 全部榜」或句子里点了好几家，才多榜。
           `charts` 是「这次要读哪几张」的清单，每项 { source?, board }；source 空就按当前音源找。 */
        const chartsIn = Array.isArray(args.charts)
          ? args.charts.filter((x) => x && (x.board || x.keyword))
          : [];
        const scopeIn = String(args.scope || '').trim().toLowerCase();
        let boards = [];
        if (chartsIn.length) {
          for (const ch of chartsIn) {
            const kw = String(ch.board || ch.keyword || '').trim();
            if (!kw) continue;
            const one = resolve(kw, String(ch.source || '').trim().toLowerCase() || wantSrc);
            if (one && !boards.some((b) => b.source === one.source && b.id === one.id)) boards.push(one);
          }
          if (!boards.length) {
            return `没找到${chartsIn.map((x) => `「${x.board || x.keyword}」`).join('、')}这样的榜，`
              + '先说清楚是哪家的哪张榜（如「网易云热歌榜」「酷狗TOP500」）。';
          }
        } else if (scopeIn === 'all' || /^(全部|所有|全部榜单|所有榜单)$/.test(key)) {
          /* 只有明说「所有榜 / 全部榜」才四家全上；这是极端说法，曲目量很大，交给下面的 take 均分 */
          boards = flat.slice();
        } else if (key) {
          let one = resolve(key, wantSrc);
          /* 客户端播放器：语种榜只认自己家那一路，别拿酷狗的粤语榜去喂 QQ 客户端 */
          if (one && clientSrc && langKey) {
            const own = resolve(key, clientSrc);
            /* resolve 找不到会回落成「任意源」的那一个，所以这里必须再核一遍源 */
            if (!own || own.source !== clientSrc) {
              return `现在是${SRC[clientSrc] || clientSrc}客户端，客户端只放得了自己家的歌 —— `
                + `${langKey}这类榜只有${SRC[one.source] || one.source}有，这边没有能放的${langKey}歌。`;
            }
            one = own;
          }
          if (!one) return `没找到叫「${key}」的榜。可以说成「网易云热歌榜」「酷狗飙升榜」「QQ 新歌榜」这种，或者只给「热歌」「飙升」「新歌」。`;
          boards = [one];
        } else {
          /* 没点名榜 = 「现在有什么好听的歌」：四家各取一个「热歌」榜（酷狗没有就叫 TOP500），每家前 3 名 */
          for (const src of ['netease', 'kugou', 'qq', 'qishui']) {
            const pool = flat.filter((b) => b.source === src);
            /* 酷狗没有「热歌榜」这种叫法，TOP500 才是它的总榜，优先它 */
            const top = (src === 'kugou'
              ? (pool.find((b) => /TOP\s*500/i.test(b.name)) || pool.find((b) => /热歌/.test(b.name)) || null)
              : (pool.find((b) => /热歌/.test(b.name)) || null));
            if (top) boards.push(top);
          }
          if (!boards.length) {
            const one = resolve('热歌', '') || flat.find((b) => b.source === home) || flat[0];
            if (one) boards = [one];
          }
        }
        if (!boards.length) return '这边还不知道该读哪个榜，先说一个榜名。';

        /* ③ 逐个榜取快照 + 名次差值 */
        const rowsOf = async (board) => {
          let snap = null;
          try { snap = await ensureSnap(board.source, board, { force: false }); } catch { snap = null; }
          if (!snap || !Array.isArray(snap.items) || !snap.items.length) return null;
          let rows = [];
          try { rows = (compareSnap(board.source, String(board.id)) || {}).rows || []; } catch { rows = []; }
          if (!rows.length) rows = snap.items.map((x) => ({ rank: x.r, id: x.i, name: x.n, artist: x.a, delta: 0, state: '' }));
          return { snap, rows };
        };
        const texts = [];
        const first = { rows: [], board: null, snap: null };
        /* 4.0.41：每个榜的整份 rows 都留着 —— 整榜入队要的是全量，不能只拿第一个榜 */
        const perBoards = [];
        /* 每个榜的第一名 —— 弹框第二项「全都放」排的就是这几首 */
        const tops = [];
        /* 2026-12-10（用户口径）：报出来的歌把 id + 源一起记下 ——
           下一句「放第一首 / 放两个我」直接按这一条放，不再拿歌名去三家重搜。 */
        const listed = [];
        for (const board of boards) {
          const got = await rowsOf(board);
          if (!got) { texts.push(`${SRC[board.source] || board.source} · ${board.name}：这会儿没取到歌单`); continue; }
          perBoards.push({ board, rows: got.rows });
          if (!first.rows.length) { first.rows = got.rows; first.board = board; first.snap = got.snap; }
          const t1 = got.rows[0];
          if (t1 && t1.name) tops.push({ name: String(t1.name), artist: String(t1.artist || ''), id: String(t1.id || ''), source: String(board.source || ''), board: String(board.name || '') });
          for (const x of got.rows) {
            if (x && x.name) listed.push({ name: String(x.name), artist: String(x.artist || ''), id: String(x.id || ''), source: String(board.source || ''), board: String(board.name || ''), rank: Number(x.rank) || 0 });
          }
          /* 4.0.41：多榜时不再「每家只 3 条」—— 总数就是 limit，按榜均分（至少 1 条），
             perChart 才每榜各给 limit 条。原来 min(3, limit) 是「几家一起问每家只 3 首」的根源。 */
          const per = boards.length > 1 && args.perChart !== true
            ? Math.max(1, Math.floor(limit / boards.length))
            : limit;
          const lines = got.rows.slice(0, per).map((x) => {
            const d = Number(x.delta) || 0;
            const mark = x.state === 'new' ? '　NEW' : (d > 0 ? `　▲${d}` : (d < 0 ? `　▼${-d}` : ''));
            return `${x.rank}. 《${x.name}》${x.artist ? ` — ${x.artist}` : ''}${mark}`;
          });
          texts.push(`${SRC[board.source] || board.source} · ${board.name}（快照 ${hhmm(got.snap.at)}）\n${lines.join('\n')}`);
        }
        try { if (listed.length) setListing(listed); } catch { /* 记不住不影响这次诵读 */ }

        /* ④ 点名放某一首：在第一个榜（或他给的那个榜）里找 */
        if (args.play === true) {
          /* 语音「全都放」：他说一句「全都放」，不用点界面 —— 刚报的那批一起排上 */
          if (args.all === true) {
            const list = tops.length
              ? tops
              : (first.rows || []).slice(0, 3).map((x) => ({ name: x.name, artist: x.artist, id: String(x.id || ''), source: String((first.board && first.board.source) || '') }));
            return playBatch(list);
          }
          /* 4.0.41（用户口径 2026-12-24）：整张榜 / 每榜 N 首 —— 整批灌元数据，一次入队。
             「听热歌榜」= whole（整榜全量，网易云 200、酷狗 500 首都排上）；
             「热歌榜前十首都放」= take:10；
             「热歌榜随机 50 首」= take:50 + random。
             多榜时默认合计 take 首（按榜均分），perChart 才每榜各 take 首。 */
          const whole = args.whole === true
            /* 4.0.41：他说「听 X 榜」时，AI 可能只给 board + play:true（忘了 whole）——
               既没点名某一首（index/keyword）也没给 take，就按整榜排上，别退化成「只报不排」。 */
            || (!Number(args.index) && !String(args.keyword || '').trim() && !Number(args.take));
          const take = whole ? 0 : Math.min(500, Math.max(1, Math.trunc(Number(args.take) || 0)));
          if (whole || take) {
            const use = perBoards.length
              ? perBoards
              : (first.rows.length ? [{ board: first.board || boards[0], rows: first.rows }] : []);
            if (!use.length) return `「${(boards[0] && boards[0].name) || ''}」这会儿没数据，放不了。`;
            const shuf = (arr) => [...arr].sort(() => Math.random() - 0.5);
            const picked = [];
            /* 快照里酷狗的 32 位 hash、专辑 id、时长都在 extra / durMs 上 ——
               带上它们，切到那一首就不用再去搜一遍（取链快一截），hash 空也照样能按 MixSongID 搜。 */
            const take1 = (x, board) => ({
              name: String(x.name || ''),
              artist: String(x.artist || ''),
              id: String(x.id || ''),
              source: String(board.source || ''),
              board: String(board.name || ''),
              hash: String((x.extra && (x.extra.h || x.extra.hash)) || ''),
              highHash: String((x.extra && (x.extra.hh || '')) || ''),
              albumId: String((x.extra && x.extra.aid) || ''),
              mixSongId: String(board.source === 'kugou' ? (x.id || '') : ((x.extra && x.extra.mid) || '')),
              durationMs: Number(x.durMs) || 0,
            });
            if (whole || args.perChart === true) {
              for (const pb of use) {
                const rows = args.random === true ? shuf(pb.rows) : pb.rows;
                const part = whole ? rows : rows.slice(0, take);
                for (const x of part) {
                  if (!x || !x.name) continue;
                  picked.push(take1(x, pb.board));
                }
              }
            } else {
              const cnt = use.length;
              const base = Math.floor(take / cnt);
              let rest = take - base * cnt;
              for (const pb of use) {
                const quota = base + (rest > 0 ? 1 : 0);
                if (rest > 0) rest -= 1;
                if (quota <= 0) continue; // 「全部榜 + 合计 30 首」时，排在后面的榜就不取
                let rows = pb.rows;
                if (args.random === true) rows = shuf(rows);
                for (const x of rows.slice(0, quota)) {
                  if (!x || !x.name) continue;
                  picked.push(take1(x, pb.board));
                }
              }
            }
            const uniq = [];
            const seen = new Set();
            for (const p of picked) {
              const k = `${p.source}:${p.name}`;
              if (seen.has(k)) continue;
              seen.add(k);
              uniq.push(p);
            }
            if (!uniq.length) return `「${use[0].board.name}」这会儿没可排的歌。`;
            return playBatch(uniq, 600);
          }
          /* 单首：在第一个榜里按名次 / 歌名找（原来的路径，不动） */
          const rows = first.rows;
          const board = first.board || boards[0];
          if (!rows.length) return `「${board.name}」这会儿没数据，放不了。`;
          const i = Math.trunc(Number(args.index) || 0);
          const kw = String(args.keyword || '').trim();
          let it = null;
          if (i) it = rows.find((x) => Number(x.rank) === i) || rows[i - 1] || null;
          else if (kw) it = rows.find((x) => String(x.name || '').includes(kw)) || null;
          if (!it) {
            return `没在「${board.name}」里找到${i ? `第 ${i} 名` : `「${kw}」`}。前五首是：`
              + rows.slice(0, 5).map((x) => `《${x.name}》`).join('、') + '。';
          }
          /* 放的时候必须走**当前播放器**，而且按「歌所属的那个源」直放 ——
             原来这里固定调 playSongs（那是网易云客户端那条 python 链路），
             播放器是 MPV 时等于把歌塞进客户端歌单，用户什么也听不到
             —— 2026-12-09 实测踩到：《一眼万年》报了名次、AI 说放上了，MPV 一声不出。 */
          const BACKEND_OF = { netease: 'mpv-netease', kugou: 'mpv-kugou', qq: 'mpv-qq' };
          /* 客户端只放自家的歌：跨源取来的这首，源不对就直接说没有，别硬塞 */
          const songSrc = String((board && board.source) || '').trim();
          if (clientSrc && songSrc && songSrc !== clientSrc) {
            return `现在是${SRC[clientSrc] || clientSrc}客户端，《${it.name}》来自${SRC[songSrc] || songSrc}，`
              + `客户端放不了这一首 —— 这边没有能放的这首。`;
          }
          const sid = String(it.id == null ? '' : it.id).trim();
          const passedId = /^\d{4,}$/.test(sid) || /^[0-9A-Za-z]{10,}$/.test(sid) ? sid : '';
          let r = null;
          try {
            r = await playOnBackend(c, {
              title: String(it.name || ''),
              artist: String(it.artist || ''),
              id: passedId,
              direct: false,
            }, 'user', BACKEND_OF[board.source] || 'mpv-netease');
          } catch (e) {
            r = { ok: false, message: String((e && e.message) || e) };
          }
          try { markOrigin('user-ask', { name: String(it.name || ''), artist: String(it.artist || '') }); } catch { /* 标记失败不影响播放 */ }
          try { markUserAction('play', String(it.name || '')); } catch { /* 记不上不影响播放 */ }
          refreshPlaylists(c.cdpPort).catch(() => {});
          if (r && r.ok) return `已放${board.name}上第 ${it.rank} 名：《${it.name}》${it.artist ? ` — ${it.artist}` : ''}${r.message ? `（${r.message}）` : ''}。`;
          return `${board.name}上第 ${it.rank} 名《${it.name}》没放成：${String((r && (r.message || r.reason)) || '播放链路没响应')}。`;
        }

        /* ⑤ 「有什么好听的歌」这种通问：报完歌就弹一个「放还是不放」的框（用户口径 2026-12-09）。
           三个选项：① 放《第一首》 ② 全都放（把各家榜的第一名一起排上） ③ 等一会再说。
           只有两家以上拿到第一名才给「全都放」，否则退回「放 / 先安静着 / 等一会」那版。
           点名榜的时候不弹，免得查个榜也来问。 */
        let asked = false;
        if (!key && args.play !== true) {
          const top = tops[0] || (first.rows || [])[0];
          if (top && top.name && world && typeof world.pushAskBubble === 'function') {
            try {
              const r0 = await world.pushAskBubble({
                pick: { name: String(top.name), artist: String(top.artist || '') },
                allList: tops.length >= 2 ? tops.map((t) => ({ name: t.name, artist: t.artist, id: t.id, source: t.source })) : [],
                minutes: 60,
                flavorFrom: 'chart-top',
                brief: `他说想听点好听的，我报了 ${boards.map((b) => b.name).join('、')} 各前几首；`
                  + `三个榜的第一名分别是 ${tops.map((t) => `《${t.name}》（${t.board}）`).join('、')}。`,
                say: `先放《${top.name}》吗？还是这几首都排上？`,
              });
              asked = Boolean(r0 && r0.ok);
            } catch { asked = false; }
          }
        }

        return `${texts.join('\n\n')}`
          + (asked ? '\n（已经弹了确认框问她要不要放第一首；他点「放」就直接播，不用再问，也别再弹第二个窗口。）' : '')
          + '\n（回话只挑最值得说的几条，别把榜念完；他要放就带 play:true + board + 第几名 / 歌名。）';
      },
    },
    {
      ...SEARCH_DECL,
      /* 0.2.91：搜；0.2.93：同一个工具负责「从这 9 条里挑一条放 / 全放」。
         搜索本身只搜不放；只有他明确说「放第几条 / 都放」时，才带 index 或 all 再调一次。 */
      handler: async (args) => {
        const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : '';
        const lang = typeof args.lang === 'string' ? args.lang.trim() : '';
        const all = args.all === true;
        const idx = Number.isFinite(Number(args.index)) ? Math.trunc(Number(args.index)) : 0;

        /* 选播：先用上次搜索的 9 条，不再重搜（重搜会换一批，序号就对不上了）。 */
        if (all || idx) {
          const cached = world._aiPick && Array.isArray(world._aiPick.items) && world._aiPick.items.length;
          if (!cached) return '这边还没有搜到的清单，先说要搜什么。';
          try {
            if (all) {
              const r = await world.searchPickPlayAll();
              return (r && r.message) || '开始按顺序放这 9 首。';
            }
            const r = await world.searchPickPlay(idx);
            return (r && r.message) || `放第 ${idx} 首。`;
          } catch (e) {
            return `没放成：${String((e && e.message) || e)}`;
          }
        }

        if (!keyword) return '没给要搜的词。';
        let r = null;
        try {
          r = await world.searchPick({ keyword, limit: 3, lang });
        } catch (e) {
          return `搜索失败了：${String((e && e.message) || e)}`;
        }
        if (!r || !r.ok) {
          return lang
            ? `「${keyword}」没搜到${lang}版。语种标签只有酷狗那一路有，可以换个写法（歌名 / 歌手），或者干脆说明是哪个榜。`
            : `「${keyword}」四家都没搜到。换个写法（歌名可能记错了 / 用歌手名）再试。`;
        }
        const NAME = { netease: '网易云', kugou: '酷狗', qq: 'QQ', qishui: '汽水' };
        /* 4.0.27（用户口径）：搜出来的这份清单要连「源 + ID」一起记下来 ——
           之后他只报歌名（哪怕是点选项卡里的「女生版」），也能按当初那一条的源和 ID 放，
           不用再拿当前后端按名字重搜（那个版本不在当前源就永远搜不到）。 */
        try {
          setListing(r.items.map((it) => ({
            name: it.name,
            artist: it.artist,
            id: String(it.src === 'qq'
              ? (it.songmid || it.id || '')
              : it.src === 'kugou'
                ? (it.mixSongId || it.hash || it.id || '')
                : (it.id || it.hash || '')),
            source: String(it.src || ''),
            board: 'search',
          })));
        } catch { /* 记不上不影响这次搜索 */ }
        const lines = r.items.map((it, i) =>
          `${i + 1}. ${NAME[it.src] || it.src}《${it.name}》${it.artist || ''}${it.lang ? `（${it.lang}）` : ''}${it.vip ? '（VIP）' : ''}`.trim());
        /* 0.2.94（用户口径）：先说总数 → 报 5 首歌名 → 只给两首让他挑 → 第三个选项全部放。 */
        const HEAD = 5;
        const head = [];
        const headSeen = new Set();
        for (const it of r.items) {
          const k = String(it.name || '');
          if (!k || headSeen.has(k)) continue;
          headSeen.add(k);
          head.push(`《${it.name}》`);
          if (head.length >= HEAD) break;
        }
        const sugIdx = Array.isArray(r.suggest) ? r.suggest.slice(0, 2) : [];
        const picks = sugIdx.map((i) => r.items[i]).filter(Boolean);
        return `已搜「${keyword}」，一共 ${r.items.length} 条。`
          + `\n照这三步做：`
          + `\n1）先说一句：「我给你找了 ${r.items.length} 首歌：${head.map((x) => x.replace(/[《》]/g, '')).join('、')}${r.items.length > head.length ? '等等' : ''}。」`
          + `\n2）马上调 **pet_ask** 弹三选一：question「你想听哪一首？」，`
          + `options 就这三条，一字不差：「一、${picks[0] ? picks[0].name : '第一首'}」「二、${picks[1] ? picks[1].name : '第二首'}」「全部都放」。`
          + `\n3）他选一 → 带 index: 1；选二 → index: 2；选全部都放 → all: true。写字回答的按意思对上哪条走哪条。`
          + `\n**就报这 ${head.length} 个名字，不要把 ${r.items.length} 条全念完；也不要自己先放、不要叫他去开面板点。**`
          + '\n完整清单（只给你自己对齐序号用）：\n' + lines.join('\n');
      },
    },
    {
      ...LEDGER_DECL,
      handler: async (args) => {
        const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : '';
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(50, args.limit)) : 12;
        const j = await readLedger();
        if (keyword) {
          /* 2026-12-22：歌手词也要能查 —— 「邓紫棋我点过哪些歌」原来只匹配歌名，查不到 */
          const hits = Object.entries(j.songs || {}).filter(([, v]) => String(v.name || '').includes(keyword)
            || String(v.artist || '').includes(keyword));
          if (!hits.length) return `账本里没有名字含「${keyword}」的歌，也没有这个名字的歌手。`;
          const lines = [`含「${keyword}」的点歌记录：`];
          for (const [id, v] of hits) lines.push(`- ${v.name}${v.artist ? ` / ${v.artist}` : ''}：${v.count} 次　最后 ${v.last || ''}　id ${id}`);
          /* 2026-12-22：同一首歌在不同音源各占一条 id（光年之外 就散成 5 条 4+1+18+2+1），
             模型自己加容易加错 —— 这里直接给一份跨源合计，「点得最多的是哪首」才有准数。 */
          if (hits.length > 1) {
            const merged = new Map();
            for (const [, v] of hits) {
              const key = `${String(v.name || '').trim()}|${String(v.artist || '').trim()}`;
              const cur = merged.get(key) || { name: v.name, artist: v.artist, count: 0, n: 0 };
              cur.count += Number(v.count || 0);
              cur.n += 1;
              merged.set(key, cur);
            }
            const sum = [...merged.values()].sort((a, b) => b.count - a.count);
            lines.push('');
            lines.push(`合计（同名跨音源相加，共 ${hits.length} 条记录）：`);
            for (const s of sum.slice(0, 8)) lines.push(`- ${s.name}${s.artist ? ` / ${s.artist}` : ''}：${s.count} 次（${s.n} 条）`);
          }
          return lines.join('\n');
        }
        return fmtLedger(j, limit);
      },
    },
    {
      ...TASTE_DECL,
      handler: async (args = {}) => {
        try { await loadStats(); } catch { /* 表没加载成功也照常返回空表口径 */ }
        return tastePack({ keyword: String((args && args.keyword) || '') });
      },
    },
    {
      ...QUIET_DECL,
      handler: async () => {
        let now = null;
        try {
          now = await currentTrack();
        } catch {
          now = null;
        }
        const lines = [];
        if (now && now.playing === true && now.title) {
          lines.push(`现在正在放《${now.title}》${now.artist ? `（${now.artist}）` : ''}，已经不是安静状态了。`);
        } else {
          const sec = idleSecs();
          lines.push(sec > 0
            ? `现在没在放歌，已经安静了 ${sec >= 60 ? `${Math.round(sec / 60)} 分钟` : `${sec} 秒`}。`
            : '现在没在放歌。');
        }
        const say = describeIdle();
        if (say) lines.push(say);
        else lines.push('她还没在安静时主动开过口（或者那句已经过去两小时了）。');
        // 接力点歌：她递过来的下一首她自己就接着放了（0.0.1.6.22 的口径：只语音报一声，不弹窗、不问）
        const st = peekChain();
        if (st && st.offer && st.offer.name) {
          lines.push(`另外，她趁刚才那首快放完时接了一首：《${st.offer.name}》${st.offer.artist ? `（${st.offer.artist}）` : ''}（这一轮第 ${st.count || 1} 首，没有上限）。`);
          lines.push('这一首她报完歌名就自己放了，不用你调工具，也不要再问她要不要放。');
        }
        const idle = peekIdle();
        const next = (idle && idle.pick) || null;
        if (next && next.name && !(st && st.offer && st.offer.name)) {
          lines.push(`要放的话：用 netease_do 写「[S]${next.name}${next.artist ? `|${next.artist}` : '|'}」`);
        }
        // 0.16.86（第 132 节 A8）：这里原来会报"这一轮是自动连播第 n/5 首" —— 队列删了，这段一起去掉
        return lines.join('\n');
      },
    },
    {
      ...RECO_DECL,
      handler: async (args) => {
        const c = cfg();
        const weatherOn = isWeatherActive(c);
        if (args && args.refresh === true) {
          /* 0.17.39：重算的必须是当前来源那一路；另一路已经停刷，不能再把它叫醒。 */
          if (weatherOn) {
            const old = peekWxReco(c, { kick: false });
            const after = await rerollWxPick(c, {});
            /* 0.2.100：上一轮还在算（面板那边点了「换一批」）→ 老实说在忙，别谎报换好了。 */
            if (after && after.ok === false && after.reason === 'busy') {
              return '上一批还在算，等我算完再换这一首。';
            }
            const prev = old && old.ok && Array.isArray(old.items) && old.items.length
              ? `\n这一轮已投：${old.items.map((x) => `《${x.name}》`).join('、')}`
              : '';
            const nx = after && after.ok ? `\n这一轮还剩 ${Math.max(0, Number(after.left) || 0)} 首。` : '';
            return '已经把这一首换掉了（丢掉这一句和它配的那首，下一句重算一首）。'
              + nx + prev;
          }
          // 0.0.1.6.31：不再同步等重算（冷态 15 秒，宿主等不住会自己去点界面）。
          // 立刻回一句，算完她报歌名。
          const cfgNow = c;
          const old = peekRecommend(cfgNow);
          const job = typeof world.startRecoRefresh === 'function'
            ? world.startRecoRefresh()
            : { busy: true };
          const hint = '正在重算新的一批，大约十几秒，算完她会自己把歌名报出来。'
            + '这期间不要去点界面、不要用鼠标操作屏幕，也不要再调这个工具等结果。';
          if (job && job.busy) return `已经在算了，再等她就报。${hint}`;
          if (old && Array.isArray(old.items) && old.items.length) {
            return `上一批是这样的：\n${fmtReco(old.items, 'history')}\n${hint}`;
          }
          return hint;
        }
        if (weatherOn) {
          /* 0.1.19（007）：天气这一路是「一句配一首」，列表里是**这一轮已经投出去的**，
             所以先说下一首（就是下一句算出来的那首），再报这一轮已投了几首。 */
          const w = peekWxReco(c, { kick: false });
          let nx = null;
          try { nx = await peekNextWx(c); } catch { nx = null; }
          const done = (w && w.ok && Array.isArray(w.items)) ? w.items.filter((x) => x && x.name) : [];
          const head = nx ? `下一首（按天气）：《${nx.name}》${nx.artist ? ` / ${nx.artist}` : ''}` : '';
          const tail = done.length
            ? `这一轮已投 ${done.length} 首：${done.map((x) => `《${x.name}》`).join('、')}`
            : '';
          if (head) return tail ? `${head}\n${tail}` : head;
          if (tail) return tail;
          return `现在还没有按天气算出来的推荐。${w && w.reason ? `（状态：${w.reason}）` : ''}`;
        }
        const rec = peekRecommend(c);
        return fmtReco(rec && rec.items, 'history');
      },
    },
    {
      ...PLAYER_CTL_DECL,
      handler: async (args) => {
        const c = cfg();
        const raw = String((args && args.action) || '').trim().toLowerCase();
        if (!raw) return '没说控制什么动作。';
        // 用户口径：stop 就是暂停，不退出客户端、不关 MPV。
        const action = raw === 'stop' ? 'pause' : raw;
        if (!['pause', 'play', 'toggle', 'next', 'prev', 'volume', 'list', 'jump', 'remove', 'mode'].includes(action)) {
          return `不认识的控制动作：${raw}`;
        }
        /* 队列只有 MPV 那三档有：客户端播放是它自己的列表，我们改不了。 */
        const mpvNow = () => String((playerSnapshot(c).backend || '')).startsWith('mpv');
        if (action === 'list') {
          const q = queueSnapshot();
          const list = Array.isArray(q.queue) ? q.queue : [];
          if (!list.length) return 'MPV 队列是空的。';
          const cur = (q.index >= 0 && list[q.index]) ? list[q.index] : null;
          const near = list
            .map((x, i) => ({ i, x }))
            .filter(({ i }) => i >= Math.max(0, q.index - 2) && i <= Math.min(list.length - 1, q.index + 3))
            .map(({ i, x }) => `${i + 1}.《${x.title || '没名字'}》${x.artist ? ' - ' + x.artist : ''}${i === q.index ? '（在放）' : ''}`)
            .join('；');
          return `MPV 队列共 ${list.length} 首`
            + (cur ? `，现在第 ${q.index + 1} 首《${cur.title || '没名字'}》` : '，现在没在放')
            + `。附近：${near}。`;
        }
        if (action === 'jump' || action === 'remove') {
          if (!mpvNow()) return '现在不是 MPV 档，客户端播放没有插件队列，跳/删只对 MPV 那三档有用。';
          const n = Number(args && args.index);
          if (!Number.isInteger(n) || n < 1) return '要给第几首（从 1 数），例如 3。';
          const q = queueSnapshot();
          const len = (q.queue || []).length;
          if (n > len) return `队列只有 ${len} 首，没有第 ${n} 首。`;
          const r = await ctlDo(c, action, { index: n - 1 });
          if (!r || r.ok === false) return `没${action === 'jump' ? '跳成' : '删成'}：${(r && r.error) || 'MPV 没响应'}`;
          if (action === 'jump') return `已跳到第 ${n} 首${r.title ? `《${r.title}》` : ''}。`;
          return `已删掉第 ${n} 首${r.title ? `《${r.title}》` : ''}，现在在第 ${Number(r.index) + 1} 首。`;
        }
        if (action === 'mode') {
          if (!mpvNow()) return '现在不是 MPV 档，播放模式只对 MPV 那三档有用。';
          const m = String((args && args.mode) || '').trim().toLowerCase();
          if (!['off', 'loop', 'shuffle', 'single'].includes(m)) return '模式只认 off / loop / shuffle / single。';
          const r = await ctlDo(c, 'mode', { mode: m });
          if (!r || r.ok === false) return `没切成：${(r && r.error) || 'MPV 没响应'}`;
          return `播放模式已切成${{ off: '顺序', loop: '列表循环', shuffle: '随机', single: '单曲循环' }[m]}。`;
        }
        if (action === 'volume') {
          const v = Number(args && args.volume);
          const st = Number(args && args.step);
          const hasV = Number.isFinite(v);
          const hasStep = Number.isFinite(st) && st !== 0;
          if (!hasV && !hasStep) return '调音量要给 0-100 的数字（比如「音量 40」），或者给 step（相对加减，比如 10 / -10）。';
          const r = await ctlDo(c, 'volume', hasV
            ? { volume: Math.max(0, Math.min(100, Math.round(v))) }
            : { step: st });
          if (r && r.ok === false) return `没调成：${r.error || '播放器没响应'}`;
          const nowV = Number(r && r.volume);
          const tail = Number.isFinite(nowV) && nowV >= 0 ? `（现在 ${Math.round(nowV)}）` : '';
          return hasV ? `音量已调到 ${Math.round(v)}${tail}。` : `音量已${st > 0 ? '调大' : '调小'}一点${tail}。`;
        }
        /* 2026-12-18（用户口径）：上一首 / 下一首 / 暂停 / 继续 是硬控制命令，
           直接切播放器，不再被「自动推荐（接力点歌）」截成推荐。
           自动推荐只在歌自然放完后的接力闸里走，不接管显式切歌。 */
        const r = await ctlDo(c, action, args || {});
        if (r && r.ok === false) return `没控制成：${r.error || r.message || '播放器没响应'}`;
        const label = {
          pause: '已暂停播放。',
          play: '已继续播放。',
          toggle: '已切换播放状态。',
          next: '已切到下一首。',
          prev: '已切到上一首。',
        }[action] || '已执行。';
        return label;
      },
    },
    {
      ...CHAIN_DECL,
      handler: async (args) => {
        const c = cfg();
        const hasOn = Boolean(args && typeof args.on === 'boolean');
        /* 4.0.28（用户口径 2026-12-12）：他问「自动点歌还开着吗」→ 只报状态，不动设置。 */
        if (!hasOn) return `自动点歌（自动推荐 / 接力点歌）现在是${c.chainPick === false ? '关着' : '开着'}的。`;
        const on = args.on === true;
        /* 4.0.28（用户口径 2026-12-12 第三版）：**不碰设置**（不写盘、不动设置页里的勾），
           只在这一轮的运行态里把接力闸打开/关上；重启后回到设置页原样。打开就顺手挑一首放出来。 */
        c.chainPick = on;
        if (on) {
          /* 4.0.28（用户口径 2026-12-12 最终版）：打开自动点歌＝立刻放开闸并按卡片挑一首放出去。
             挑歌这一手走 her-offer 线（markOrigin），她的歌不判成「你切走了」，接力照样往下接。
             「没挑出来」不作为最终结局 —— 池子还没暖好 / 模型刚起，就等一会儿再挑，
             挑到真放上了才回话（首挑和最坏情况的总预算都是几十秒级）。 */
          const waitMs = Math.max(300, Number((world && world.ctx && world.ctx.chainRetryMs) || 2500));
          const budget = Math.max(1, Number((world && world.ctx && world.ctx.chainTries) || 12));
          const cur = (typeof playerSnapshot === 'function' ? playerSnapshot(c) : null) || {};
          const curTitle = String(cur.title || '').trim();
          const exclude = curTitle ? [curTitle] : [];
          let nr = null;
          for (let i = 0; i < budget && !nr; i += 1) {
            if (i) await new Promise((res) => setTimeout(res, waitMs));
            if (!world || typeof world.playNextRecommend !== 'function') break;
            try { nr = await world.playNextRecommend({ exclude }); } catch { nr = null; }
            if (nr && !nr.ok) nr = null;
          }
          if (nr) {
            return `自动点歌已经打开，先按现在卡片的口径给你挑了一首《${nr.name}》${nr.artist ? ` / ${nr.artist}` : ''}，放上了；`
              + `这首之后她接着按卡片往下接。`;
          }
          /* 兜底（等满预算仍未挑到）：闸已打开，说清还在挑，别假装放上了。 */
          return '自动点歌已经打开了，歌还在挑（池子还没暖好或模型没在），你点一首，她马上从这首往后接。';
        }
        return `已经关掉自动点歌：以后只放你点的歌，她不再自己接着挑下一首。`;
      },
    },
    {
      ...SOURCE_DECL,
      handler: async (args) => {
        const c = cfg();
        const snap = playerSnapshot(c);
        const curLabel = (snap.meta && snap.meta.label) || snap.backend || '?';
        const list = (snap.players || [])
          .map((p) => `${p.label}（${p.id}）`)
          .join('、');
        const raw = String((args && args.target) || '').trim().toLowerCase();
        if (!raw) return `现在用的是「${curLabel}」。可以换到：${list}。要换哪个？`;
        const id = SOURCE_ALIASES[normSourceKey(raw)] || raw;
        if (!(snap.players || []).some((p) => p.id === id)) {
          return `没有这个播放器：${raw}。能选的是：${list}。`;
        }
        /* 切 MPV 前先确认 exe 在 —— 切过去才发现没装，会比不切更糟（她还会说「换好了」）。 */
        if (id.startsWith('mpv-') && snap.ready && snap.ready.mpv === false) {
          return '这台机器上没找到 mpv.exe，「播放器」卡里有下载入口 —— 先把 MPV 装上，再切 MPV。';
        }
        if (id === 'qq-client' && snap.ready && snap.ready.qqClient === false) {
          return '这台机器上没找到 QQMusic.exe（「模型」页的 QQ 音乐卡里可以填客户端路径）—— 先装好或填对路径，再切 QQ 音乐。';
        }
        if (id === snap.backend) return `本来就用的「${curLabel}」，没动。`;
        const r = playerSet((world && world.ctx) || {}, c, { backend: id });
        if (!r || r.ok === false) return `没切成功：${(r && r.error) || '配置没写进去'}`;
        const label = (r.meta && r.meta.label) || id;
        const tail = id === 'qq-client'
          ? 'QQ 音乐没开着的话，点歌时会自动把它拉起来（首次多等 3~5 秒），记得客户端要处于登录状态。'
          : '';
        return `已切到「${label}」。正在放的那首不会跟着换播放器 —— 要接着听，我再用新的播放器放一遍同一首。${tail}`;
      },
    },
    {
      ...LYRIC_DECL,
      handler: async (args) => {
        const a = args || {};
        const has = (...ks) => ks.some((k) => a[k] !== undefined && a[k] !== null && a[k] !== '');
        const snap0 = lyricSnapshot();
        const c0 = snap0.conf || {};
        if (!has('on', 'lyricSize', 'aiSize', 'rows', 'layout', 'opacity', 'aiOpacity')) {
          const st0 = c0;
          return '歌词窗现在' + (c0.on ? '开着' : '关着')
            + '：' + (c0.layout === 'column' ? '竖排' : '横排')
            + '、' + (c0.lyricRows === 'double' ? '双行' : '单行')
            + '，歌词 ' + st0.lyricSize + ' 号、AI ' + st0.aiSize + ' 号'
            + '，歌词不透明度 ' + c0.textOpacity + '、AI 不透明度 ' + (c0.aiOpacity === undefined ? 100 : c0.aiOpacity) + '。';
        }
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v))));
        const patch = {};
        if (a.on !== undefined) patch.on = !!a.on;
        if (a.rows !== undefined) {
          if (a.rows !== 'single' && a.rows !== 'double') return '单行/双行只认 single 或 double。';
          patch.lyricRows = a.rows;
        }
        if (a.layout !== undefined) {
          if (a.layout !== 'bar' && a.layout !== 'column') return '横排/竖排只认 bar 或 column。';
          patch.layout = a.layout;
        }
        if (a.opacity !== undefined) {
          const v = Number(a.opacity);
          if (!Number.isFinite(v)) return '不透明度要给 0-100 的数字。';
          patch.textOpacity = clamp(v, 0, 100);
        }
        if (a.aiOpacity !== undefined) {
          const v = Number(a.aiOpacity);
          if (!Number.isFinite(v)) return 'AI 不透明度要给 0-100 的数字。';
          patch.aiOpacity = clamp(v, 0, 100);
        }
        const ls = Number(a.lyricSize);
        const as = Number(a.aiSize);
        const wantL = Number.isFinite(ls) && ls > 0;
        const wantA = Number.isFinite(as) && as > 0;
        if (wantL) { patch.lyricSize = clamp(ls, 10, 72); patch.speakSize = patch.lyricSize; }
        if (wantA) patch.aiSize = clamp(as, 10, 72);
        const r = lyricSet(patch);
        if (!r || r.ok === false) return '没改成功：' + ((r && r.error) || '配置没写进去');
        const c1 = r.conf || {};
        const st1 = c1;
        const says = [];
        if (patch.on !== undefined) says.push(patch.on ? '歌词窗已打开' : '歌词窗已关掉');
        if (patch.lyricRows) says.push(patch.lyricRows === 'double' ? '改成双行（当前句＋下一句）' : '改成单行（只显示当前句）');
        if (patch.layout) says.push(patch.layout === 'column' ? '换成竖排' : '换成横排');
        if (wantL) says.push('歌词字号 ' + st1.lyricSize);
        if (wantA) says.push('AI 字号 ' + st1.aiSize);
        if (patch.textOpacity !== undefined) says.push('歌词不透明度 ' + c1.textOpacity);
        if (patch.aiOpacity !== undefined) says.push('AI 不透明度 ' + c1.aiOpacity);
        const note = patch.layout ? '（窗口会重开一次）' : '';
        return says.join('，') + '。' + note;
      },
    },
  ];
}


