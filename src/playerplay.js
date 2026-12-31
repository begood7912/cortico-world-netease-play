/**
 * 非网易云客户端那三条播放路的执行（0.1.37）。
 *
 * playSong() 先看现在选的是哪个播放器：
 *   · netease-client → 原来那套（CDP 快路径 + 慢路径），一行没动；
 *   · 其余三种 → 走这里。
 *
 * 三条路的差别：
 *   kugou-client  只给酷狗一个 `kugou://play/?p=<base64>`，它自己起播（会弹窗、抢焦点）；
 *   mpv-netease   网易云 outer/url 取直链 → mpv（VIP 歌取不到，HEAD 先验，别让 mpv 干等）；
 *   mpv-kugou     songinfo 取链（要 token，失败落匿名 128k）→ mpv。
 */
import { spawn, execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { detachOpts } from './detach.js';
import { launchRecent, noteLaunch } from './launchgate.js';
import { neteaseUrl, neteaseResolve, kugouUrl, kugouClientUrl, altAcross, tierLadder, strictPair, rankCandidate, baseTitleOf, qishuiUrl, qishuiResolve } from './playlink.js';
import { openInClient as qishuiOpenInClient, clientPresent as qishuiClientPresent, loginState as qishuiLoginState, trackDetail as qishuiTrackDetail } from './qishui.js';
import { rememberCover, coverBatch } from './covers.js';
import { qqSearch, qqVkey, qqTierOf, qqLoggedIn } from './qqpanel.js';
import { markAuthLost } from './authlost.js';
import { rememberAlt, rememberBad, altLabel } from './songalts.js';
import { resolveIdentity } from './identity.js';
import { fillTrackDuration, getTrack, listTracks, purgeCrossSourceId, putTrack } from './trackdb.js';
import * as mpvio from './mpvio.js';
import { markIdleAnswered } from './idle.js';
import { clearQuiet } from './quiet.js';
import { recordPick } from './fastplay.js';
import { logPlay } from './play.js';
import { sourceOfBackend, deriveSong, readinessFor, stripPreviewTitle } from './playspec.js';
import { qqPlaySongid, qqExe } from './qqclient.js';
import { QQ_MISS_HINT } from './qqlocate.js';
import { kugouLocate, KUGOU_MISS_HINT } from './kugoulocate.js';
import { songidOf, rememberMid } from './qqid.js';
import { sanitizeFor, sourceOfItem, fits } from './sourceid.js';
import { settleSourceKey } from './songcheck.js';
import { findLocalSong } from './localplay.js';
import { accountOf, accountNote, freeTier } from './acctgate.js';

const str = (v) => String(v == null ? '' : v).trim();

/**
 * 0.2.51：歌名只做「写法」归一（全角括号→半角、全角空格→半角、收掉多余空白）。
 * **不动 (Live) / (伴奏) / (Cover) 这类版本标记** —— 版本不同就是两首歌，不能互相顶替。
 */
function normSongName(t) {
  return str(t)
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 0.2.51：纯数字 id 不等于「网易云 id」——酷狗的 MixSongID 也是纯数字。
 * 只信曲库：曲库里有这条网易云记录才算数，曲库说它是酷狗的就不算。
 * 两边都没有记录时沿用旧行为（可能误判，但取链失败后还有一次重查兜底）。
 */
function neteaseIdTrusted(id) {
  const sid = str(id);
  if (!/^\d{4,}$/.test(sid)) return false;
  try {
    if (getTrack('netease', { id: sid })) return true;
    if (getTrack('kugou', { id: sid })) return false;
  } catch { /* 曲库读不了就按旧规矩 */ }
  return true;
}

/* 4.0.37（2026-12-21 用户口径）：酷狗主程序定位搬到 src/kugoulocate.js
   （设置项 → 注册表 AppPath/KuGou8 → 各盘 Program Files\KuGou\KGMusic → %LOCALAPPDATA%）。 */
function resolveKugouExe(c) {
  return kugouLocate({ manual: c && c.kugouExe }).path;
}

/** 酷狗在不在跑（tasklist 一次 ~3ms，够快）。 */
function kugouRunning() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq KuGou.exe'], {
      encoding: 'utf8', timeout: 3000, windowsHide: true,
    });
    return /Kugou\.exe/i.test(String(out || ''));
  } catch {
    return false;
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 酷狗点歌不能用系统协议 handler：`rundll32 url.dll,FileProtocolHandler`
 * 只会把客户端叫起来，URL 里的 `p` 到不了酷狗。
 * 必须**把 URL 当作参数直接启动 KuGou.exe**（酷狗开着时新进程把 URL 转给已有实例）。
 *
 * 3.0.19：酷狗没在跑、且另一条进程刚冷启过它时，先等它自己起来（最多 8.4 秒），
 * 别抢着再起第二只 —— 一连串点歌/跑测试时，用户看到的是客户端连着弹两三次。
 */
async function openKugou(exe, url) {
  let running = kugouRunning();
  if (!running && launchRecent('kugou', 45000)) {
    for (let i = 0; i < 12 && !running; i += 1) {
      await sleepMs(700);
      running = kugouRunning();
    }
  }
  if (!running) noteLaunch('kugou');
  return new Promise((resolve) => {
    try {
      const p = spawn(exe, [url], detachOpts(dirname(exe)));
      p.on('error', (e) => resolve({ ok: false, error: `起不来酷狗客户端：${String((e && e.message) || e)}` }));
      p.on('spawn', () => { try { p.unref(); } catch { /* 已经退了 */ } resolve({ ok: true }); });
    } catch (e) {
      resolve({ ok: false, error: String((e && e.message) || e) });
    }
  });
}

/**
 * 4.0.3（用户口径 2026-12-06）：清库前先定「这一首是谁放的、它在库里叫什么 ID」。
 *
 * 库里的主键各源不同：酷狗记 MixSongID（数字）、网易云记 songId（数字）、QQ 记 songmid（字母数字）。
 * 这个函数只在这三点全部成立时才返回可扫的值，否则给空串（= 这次不扫）：
 *   - 源必须是三源之一（backendSource 由实际后端推出，不接受前端传的 source）；
 *   - 值必须是这个后端自己产出的（r.sid / r.songmid），**不拿调用方的 id/hash 兜底**；
 *   - 值的形态要符合该源规矩：QQ 必须是含字母的 10~20 位 songmid；另两家必须是 4~12 位纯数字。
 *     酷狗那边的 32 位 hash 故意不认 —— 库里酷狗的主键是 MixSongID，不是 hash。
 */
export function purgeKeyOf(backendSource, r, carried) {
  const src = str(backendSource);
  const pick = (v) => str(v);
  if (src === 'qq') {
    const m = pick(r && r.songmid) || pick(carried && carried.songmid);
    return /^[0-9A-Za-z]{10,20}$/.test(m) && /[A-Za-z]/.test(m) ? m : '';
  }
  if (src === 'kugou' || src === 'netease') {
    const v = pick(r && r.sid);
    return /^\d{4,12}$/.test(v) ? v : '';
  }
  return '';
}

/**
 * 播一首。`s` 形状：{ name|title, artist, id, hash, albumId }。
 * 返回跟 playSong 同一套 {ok, message, title, artist, reason, ms}。
 */
export async function playOnce(cfg, s, by, backendId, opts = {}) {
  const t0 = Date.now();
  const c = cfg || {};
  const enqueue = opts.enqueue === true;
  /* 4.0.27（用户口径「插队」）：一起排的一批，第 2 首起要插到当前这首后面，
     按 2、3、4… 的顺序一首接一首放，而不是排在旧队列尾巴上等全部放完。 */
  const insertOffset = Number(opts.insertOffset) > 0 ? Number(opts.insertOffset) : 0;
  /* 0.2.84（用户口径）：只有面板「点时长格」传 true —— 降档降到底也不放 60 秒试听片段。
     点歌名、AI 点歌都不传，仍旧「该试听就试听」。 */
  const fullOnly = opts.fullOnly === true || s.fullOnly === true;
  /* 4.0.27（用户口径 2026-12-11：「取到了 QQ 的试听版，应该直接换源播放」）：
     `allowPreview` 只在「跨源也没换到整首」时由上层打开 —— 那时才真放这 60 秒。
     平时一律不放试听，把它当成「这个源没有」。 */
  const allowPreview = opts.allowPreview === true;
  /* 4.0.0（用户口径 2026-12-05）：「页面上的点歌都是固定记录，有明确的 ID，
     播放控制不该在这里生效，只按当前传入的 ID 确定」—— 前端从搜索页/记忆页/此刻页/
     队列点歌时带 `direct: true`，优先按 ID 放。
     2026-12-06（用户口径）补充：direct ≠ 只能按 ID 放。
     这条记录若是别家入库的（网易云记的歌、当前源却是酷狗），当前源根本没有它的 ID ——
     这时就去当前源正常搜一次，严格对得上才放，对不上报「当前源没有这首歌」。 */
  const direct = s.direct === true || opts.direct === true;
  /* 2026-12-06（用户口径）：入口只有三条来源，进来就先定清楚，后面所有判断都按它走 ——
       'ai'   = AI 报的歌名+歌手（没有可靠 ID，必须搜）
       'live' = 此刻页/榜单/搜索页实时拉回来的数据（带 ID，绝对准，直接放、不核对）
       'db'   = 我们自己库里攒的记录（带 ID，但可能被历史 bug 污染，放之前要对一眼）
     老调用方没传 origin 时：带 direct 的按 'db' 处理（宁可多核对一次），不带按 'ai'。 */
  const origin = (() => {
    const o = str(s.origin || opts.origin || '').toLowerCase();
    if (o === 'ai' || o === 'live' || o === 'db') return o;
    return direct ? 'db' : 'ai';
  })();
  let wantDur = s.needDuration === true;
  /* 0.2.20：MPV 队列保留策略随每次播放传下去，mpvio 不直接读配置。 */
  const listOpts = {
    /* 4.0.36：歌单页单首点播显式 keep，播放全部首曲显式 clear；其余仍按设置。 */
    listMode: (opts && opts.listMode) === 'keep' ? 'keep' : (opts && opts.listMode) === 'clear' ? 'clear' : (str(c.mpvListMode) || 'clear'),
    listLimit: Number(c.mpvListLimit) || 20,
    ...(insertOffset ? { insertOffset } : {}),
  };
  const title = str(s.title || s.name);
  /* 0.2.73：「开头」统一判断 —— 这一家点成一首歌要哪几个键，只问 playspec，不在这里各写一遍。
     deriveSong 认两种形状：扁平字段（老调用方），以及快照里附的 `carry` 层（新前端）；
     合并时空串不会冲掉真值，所以 `{...carry, songId}` 这种混着传也对。
     它顺手补的全是「推得出来的」：32 位 hex 的 id 当酷狗 hash、QQ 的 media_mid 缺了先用 songmid 顶。 */
  const backendSource = sourceOfBackend(backendId);
  /* 4.0.29（用户口径「放歌前加一个总的判断」）：一次播放只判一次账号态 ——
     登录没登录、会员在不在，两件事分开看；后面这一家的取链都按它挑档，
     没会员就先走免费档，不白打 VIP 档。只读本地缓存，不发请求。 */
  const acct = accountOf(backendSource, c);
  if (acct.login !== null || acct.vip !== null) {
    logPlay({ ev: 'acct', backend: backendId, note: accountNote(acct), login: acct.login, vip: acct.vip, endDate: acct.endDate || '' });
  }
  const carried = deriveSong(s, backendSource);
  // 键缺不缺只影响「要不要多搜一次」，不影响播放；记一笔日志，事后能对账为什么慢。
  // 0.2.79：按**后端**判 —— QQ 音乐只要 songid，别拿 mpv 的 songmid 口径误报。
  const keys = readinessFor(backendId, s);
  let artist = str(carried.artist);
  if (!keys.ok) logPlay({ ev: 'keys', backend: backendId, title, artist, missing: keys.missing.join(','), via: 'search' });
  let id = str(carried.id);
  // 酷狗 hash 固定 32 位十六进制；AI 有时会把别家的数字 id 塞进 hash 字段，先挡掉
  let hash = /^[0-9A-Fa-f]{32}$/.test(str(carried.hash)) ? str(carried.hash) : '';
  // 搜索结果自带 sq/high/128 三档，MPV·酷狗取链时按 kugouTier 选；别在传参中途丢掉高档 hash
  let highHash = /^[0-9A-Fa-f]{32}$/.test(str(carried.highHash)) ? str(carried.highHash) : '';
  let sqHash = /^[0-9A-Fa-f]{32}$/.test(str(carried.sqHash)) ? str(carried.sqHash) : '';
  let albumId = str(carried.albumId);
  /* 0.2.15 / 0.2.32：AI 重调候选时会把候选的 id 填回来。酷狗候选 id 是 MixSongID、不是 32 位 hash，
     交给 kugouUrl 做 ID 对齐才能选到同名同歌手的那一版；但网易云的数字 id 绝不能当酷狗 ID 用。
     这段判定已收进 playspec.deriveSong（看 idSource 和 id 的形状），这里只取结果。 */
  let mixSongId = str(carried.mixSongId);
  /* 闸1 收下来的 QQ songmid（净化后的）：QQ 分支只认它，不再直接读 carried.songmid。 */
  let gateSongmid = str(carried.songmid);

  /* 4.0.41 闸1（用户口径 2026-12-25）：起播前先把 id 归源 —— 四家各有固定形状
     （网易云 5~10 位纯数字、酷狗 32 位十六进制 hash 或 8~10 位 MixSongID、
      QQ 14 位字母数字混排、汽水 17~20 位纯数字），形状不属于本家的 id 一律丢掉，
     改走「歌名 + 歌手」搜索。以前是拿到 id 就直投当前音源，于是汽水 19 位 id 被喂给网易云、
     网易云 10 位 id 被喂给汽水，两边报的都是「取不到链」。 */
  {
    const gate = sanitizeFor(backendSource, {
      id, hash, highHash, sqHash, songmid: str(carried.songmid), mixSongId,
      qsId: str(carried.qsId),
    });
    if (gate.dropped.length) {
      logPlay({
        ev: 'idgate', backend: backendId, source: backendSource, title,
        dropped: gate.dropped.map((d) => `${d.field}=${String(d.value).slice(0, 12)}（${d.looks}）`),
        kept: { id: gate.id, hash: gate.hash.slice(0, 8), mixSongId: gate.mixSongId, songmid: gate.songmid },
      });
    }
    id = gate.id;
    hash = gate.hash;
    highHash = gate.highHash;
    sqHash = gate.sqHash;
    mixSongId = gate.mixSongId;
    gateSongmid = gate.songmid;
  }

  /* #77（用户口径 2026-12-08）：**动手放之前先对一眼本地库** ——
     下载目录里已经有这首歌（歌名完全对上、歌手对得上）就直接标「本地已有」并把本地文件交给 MPV；
     不看音源、不取链、不查 ID（后面的串号核对/时长补查也一律跳过）。
     只对 MPV 三档生效；客户端档（网易云客户端 / 酷狗客户端）原样不动。
     本地文件放不进去（删了 / 坏了）才落回远端链路，不在这里报失败。 */
  /* 4.0.27（用户口径 2026-12-12）：页面上点了**具体一版**（搜索页三栏 / 榜单 / 跨平台）
     时前端带 `localFile:false` —— 这一下要放的就是他选的那一版，本地同名文件
     （音质、录音室/现场都可能不一样）不能顶上去。只有 AI 按名字点歌才走本地优先。 */
  if (/^mpv-/.test(backendId) && opts.localFile !== false && s.localFile !== false) {
    const hit = findLocalSong(c, { title, artist });
    if (hit) {
      let lr = null;
      try {
        const lmeta = {
          title, artist, id, hash, albumId, mixSongId,
          songmid: str(carried.songmid), mediaMid: str(carried.mediaMid),
          source: backendSource, ...listOpts,
        };
        lr = enqueue ? await mpvio.enqueueUrl(hit.file, lmeta) : await mpvio.playUrl(hit.file, lmeta);
      } catch (e) {
        lr = { ok: false, error: String((e && e.message) || e) };
      }
      if (lr && lr.ok) {
        logPlay({ ev: 'local.file', backend: backendId, title, artist, file: hit.file });
        /* 2026-12-08：本地文件这条路以前直接 return，账本和「安静」状态都跳过了 ——
           用本机文件放歌时点歌次数永远是 0。记账口径与远端那条完全一致。 */
        /* 4.0.42（用户口径 2026-12-25）：与远端那条同一口径 —— 只记用户开口点的。 */
        if (by === 'user') {
          try {
            recordPick({
              songId: id || hash || mixSongId || str(carried.songmid),
              name: title, artist, client: backendId,
            });
          } catch { /* 记账失败不影响播放 */ }
        }
        markIdleAnswered();
        clearQuiet('played');
        let dm = 0;
        try {
          const rec = getTrack(backendSource, { id, hash: hash || highHash || sqHash, songmid: str(carried.songmid) });
          dm = Number(rec && rec.durationMs) || 0;
        } catch { /* 查不到时长不影响播放 */ }
        return {
          ok: true,
          title,
          artist,
          reason: 'local-file',
          origin,
          local: true,
          localFile: hit.file,
          message: enqueue ? `已加入队列：${title}（本地已有）` : `MPV 正在放：${title}（本地已有）`,
          ms: Date.now() - t0,
          backend: backendId,
          ...(dm > 0 ? { durationMs: Math.round(dm) } : {}),
        };
      }
      logPlay({ ev: 'local.fail', backend: backendId, title, file: hit.file, why: String((lr && (lr.error || lr.reason)) || '').slice(0, 120) });
    }
  }

  /* 0.2.40：先核对 ID/hash 和歌名是不是同一首。
     切歌串 ID 时（如《斑马》拿着《永夜》的 hash），旧歌手也不能信；
     自动反查出正式原唱后再按歌名+歌手重搜，绝不拿旧 hash 去取链。 */
  const checkHash = hash || (/^[0-9A-F]{32}$/i.test(id) ? id : '');
  if (checkHash) {
    const fixed = await resolveIdentity(title, checkHash);
    if (fixed && fixed.suspect) {
      if (!fixed.artist) {
        return { ok: false, message: '这首歌的 ID 和歌名对不上，自动反查没确认出原唱，先不播。' };
      }
      artist = fixed.artist;
      id = '';
      hash = '';
      highHash = '';
      sqHash = '';
      albumId = '';
      mixSongId = '';
    }
  }
  /* 4.0.41（用户口径 2026-12-25）：判源这一步闸1 已经做完，这里再核一次
     「本源这个 ID 到底是不是这首歌」——拿它去问本源，名字对就直接用；
     不对 / 压根没有 ID → 先查本地曲库，命中就用库里那条；库里没有才上网同源搜一次，
     搜到就顺手补进曲库。四家（网易云/酷狗/QQ/汽水）同一套，不再各写一份。 */
  {
    const st = await settleSourceKey(c, backendSource, {
      id, hash, highHash, sqHash, songmid: gateSongmid, mixSongId, albumId,
    }, { title, artist, durationMs: Number(s.durMs) || 0 });
    if (st.mismatch) {
      logPlay({
        ev: 'namemismatch', backend: backendId, source: backendSource, title,
        id: st.mismatch.id, got: st.mismatch.title || '（本源查无此 ID）', gotArtist: st.mismatch.artist,
        via: st.via || 'search',
      });
    }
    if (st.via) {
      logPlay({
        ev: 'backfill', backend: backendId, source: backendSource, title, via: st.via,
        id: st.id, songmid: st.songmid, hash: String(st.hash || '').slice(0, 8),
      });
    }
    id = st.id;
    hash = st.hash;
    mixSongId = st.mixSongId;
    gateSongmid = st.songmid;
    /* 4.0.41（用户口径 2026-12-25）：ID 对、歌名也对，但本源标记这一源「没这首歌的版权」——
       不取链、不搜索、不清库，就报一句「XX 没有这首歌的版权」。
       （《晴天》netease 186016 就是这种：条目在、能查到 269 秒，可网易云没有播放权。） */
    if (st.blocked === 'copyright') {
      try { rememberBad(backendSource, title, artist, 'unavailable'); } catch { /* 记不上不影响提示 */ }
      logPlay({ ev: 'play.nocopy', backend: backendId, source: backendSource, title, id: st.id });
      const who = { netease: '网易云', kugou: '酷狗', qq: 'QQ 音乐', qishui: '汽水' }[backendSource] || '这个平台';
      const msg = `${who}没有这首歌的版权`;
      return {
        ok: false, title, artist, reason: 'nocopy', origin,
        message: msg, error: msg, ms: Date.now() - t0, backend: backendId,
      };
    }
  }

  const song = { name: title, artist, id, hash, highHash, sqHash, albumId, mixSongId };

  /* 4.0.5（用户口径 2026-12-06：「时间要立即补，不是二三十秒以后」）：
     以前只有前端明确要（needDuration）才去取时长，普通点歌一律不带，
     那一格就得等听歌流水下一轮采集才补上，实测二三十秒后才出现。
     现在统一成：**库里记着这首歌多长就直接用（不请求）；没记过就当场查一次并存库**，
     查过以后库里有了，下次播放直接命中，不再重复查。 */
  if (!wantDur) {
    try {
      const rec = getTrack(backendSource, { id, hash: hash || highHash || sqHash, songmid: str(carried.songmid) });
      if (!(rec && Number(rec.durationMs) > 0)) wantDur = true;
    } catch { /* 查库失败就当不知道，照旧查一次 */ }
  }

  if (!title) return { ok: false, message: '没给歌名' };

  const finish = (r) => {
    const out = {
      ok: r.ok === true,
      title: r.title || title,
      artist: r.artist || artist,
      reason: r.reason || '',
      origin,
      message: r.message || (r.ok ? `正在放：${r.title || title}` : (r.error || '没放成')),
      ms: Date.now() - t0,
      backend: backendId,
      /* 0.2.62：失败时如果另一个音源能放，就把「换源」这条路一起带回去 ——
         前端把它画成提示框上的一个按钮，点一下就走 MPV 播，不用等客户端。 */
      ...(r.alt ? { alt: r.alt, altLabel: r.altLabel || altLabel(r.alt), altState: str(r.altState) } : {}),
      /* 2026-12-06（用户口径）：登录失效/会员到期要一路带到面板上，前端靠 needLogin 出「重新登录」提示。 */
      ...(r.needLogin ? { needLogin: true } : {}),
      ...(r.authExpired ? { authExpired: true } : {}),
      ...(r.state ? { state: str(r.state) } : {}),
      ...(r.vipEnd ? { vipEnd: str(r.vipEnd) } : {}),
      ...(Array.isArray(r.candidates) && r.candidates.length ? {
        candidates: r.candidates.slice(0, 5).map((c) => ({
          name: str(c.name), artist: str(c.artist || c.singer), id: str(c.id), hash: str(c.hash),
          // 0.2.15：候选要把「按 id 重调」所需字段留全；少一个 albumId 或高音质 hash，
          // 付费/同名同歌手那条就可能只拿到 128k 甚至取链失败。
          albumId: str(c.albumId), mixSongId: str(c.mixSongId || c.id),
          highHash: str(c.highHash), sqHash: str(c.sqHash),
          album: str(c.album), fee: Number(c.fee) || 0,
        })),
      } : {}),
    };
    /* 0.2.44：只在榜单点歌要求补时长时带回；查不到就不带，前端保持原样。 */
    let durMs = Number(r.durationMs) || 0;
    /* 4.0.5（用户口径 2026-12-06：「时间补回不是及时的吗」）：
       以前没要求补时长（或远端查时长超时）就不带 durationMs，这一格要等听歌流水
       下一轮采集才补上，看着像「播了半天才把时间写回来」。
       库里这条记录本来就记着自己多长 —— 直接用它，点完立刻把格子补好。 */
    if (durMs <= 0 && r.ok === true) {
      try {
        const rec = getTrack(backendSource, {
          id: str(r.sid) || id,
          hash: hash || highHash || sqHash,
          songmid: str(carried.songmid),
        });
        if (rec && Number(rec.durationMs) > 0) durMs = Number(rec.durationMs);
      } catch { /* 查不到就保持原来的行为 */ }
    }
    if (durMs > 0) {
      out.durationMs = Math.round(durMs);
      out.durationSource = str(r.durationSource) || (backendId === 'kugou-client' || backendId === 'mpv-kugou' ? 'kugou' : 'netease');
    }
    logPlay({ ev: 'backend', backend: backendId, title: out.title, ok: out.ok, reason: out.reason || out.message });
    if (r.pick) {
      // #42：挑版本的分和理由进播放日志，事后能对账（fast:id / fast:hash-resolved / search）
      logPlay({ ev: 'pick', backend: backendId, name: title, by: r.pick.via || '', score: r.pick.score, reasons: r.pick.reasons });
    }
    if (out.ok) {
      const pickedId = str(r.sid) || id || hash;
      /* 4.0.3（用户口径 2026-12-06）：每播成一首，就拿这次的 ID 扫一遍全库，清掉跨源串号。
         【前提，用户要求】必须先确认「这一首到底是谁放的」，源判错就会反向误清：
           1. 源只认本次实际执行的后端（backendSource 由 backendId 推出来，不是前端传的）；
           2. ID 只认这个后端自己产出的值 —— 绝不拿调用方的 id/hash 兜底（那可能正是脏值）；
           3. QQ 要 songmid 不要 songid（库里按 songmid 做主键），形态不对一律不扫。
         三点任一不满足就跳过，宁可这次不清，也不能清错。 */
      const purgeId = purgeKeyOf(backendSource, r, carried);
      if (purgeId) {
        try {
          const killed = purgeCrossSourceId(backendSource, purgeId, out.title || title);
          /* 4.0.5：0 命中也要记一条 —— 以前「扫了没东西可删」和「压根没扫」在日志里长得一样，
             排查时分不清到底执行没执行。 */
          logPlay({ ev: 'purge', backend: backendId, by: purgeId, scanned: true, killed: killed.map((x) => `${x.source}:${x.id}${x.deleted ? '（重复，整条删）' : '（串号，只清 ID）'}`) });
        } catch (e) { logPlay({ ev: 'purge', backend: backendId, by: purgeId, scanned: false, error: String((e && e.message) || e).slice(0, 160) }); }
      }
      /* 4.0.0：账本记干净歌名 —— 试听片段会带「（试听 60 秒）」后缀，那是给人看的，
         记进账本就是一条永远对不上的名字。 */
      const bookTitle = stripPreviewTitle(out.title) || out.title;
      /* 4.0.42（用户口径 2026-12-25）：只有「用户开口点的那一下」才记点歌次数 ——
         程序自己续播（队列切下一首）、重试、暂停继续都不算（以前把 `by === undefined`
         也算成用户点，内部调用就能把同一首刷成几十次）。 */
      if (by === 'user') {
        // #30/#37/#40：记账带音源 + 各家专用 id（酷狗 MixSongID，网易云 songId）
        try { recordPick({ songId: pickedId, name: bookTitle, artist: out.artist, client: backendId }); } catch { /* 记账失败不影响播放 */ }
      }
      /* 4.0.41（用户口径 2026-12-25）：播后核对整条取消 —— 判错挪到起播前的核名 + 回填
         （见 playerplay 入口的 settleSourceKey）。MPV 除 QQ 都不给 ID3 标签，
         播后拿回来的是我们自己回填的名字，比不出对错，只会白跑轮询。
         这里不再挂 schedulePlayVerify。 */
      markIdleAnswered();
      clearQuiet('played');
    }
    return out;
  };


  try {
    if (backendId === 'kugou-client') {
      // 客户端只要 hash（音质由它自己决定，所以这里不按 kugouTier 挑）
      /* direct 时三档 hash 哪个有就用哪个 —— 都没有才算这条记录缺 ID。 */
      let h = hash || highHash || sqHash;
      let nm = title;
      let ar = artist;
      let mid = mixSongId;
      let pick = null;
      let meta = null;
      /* 2026-12-06（用户口径）：direct 只是「页面按记录点的」，不等于「只能按 ID 放」。
         这条记录是别家入库的（比如网易云），当前源是酷狗、压根没有 hash ——
         那就正常去当前源搜，搜到严格对得上就放；对不上自然落到下面的「没有这首歌」。 */
      if (!h) {
        meta = await kugouUrl(c, song, 10000, { tier: false });
        h = meta.hash || '';
        nm = meta.name || title;
        ar = meta.artist || artist;
        mid = str(meta.mixSongId) || mid || str(meta.pick && meta.pick.mixSongId);
        pick = meta.pick || null;
      }
      if (!h) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'kugou', id: mid, hash: '', title: nm, artist: ar, albumId: str(meta && meta.albumId) }, 5000)
          : 0;
        return finish({ ok: false, error: direct ? '酷狗没有这首歌' : '搜不到这首歌的 hash，酷狗放不了', candidates: meta && meta.candidates, durationMs: dm, durationSource: 'kugou' });
      }
      const exe = resolveKugouExe(c);
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'kugou', id: mid, hash: h, title: nm, artist: ar, albumId: str(meta && meta.albumId), durationMs: Number(meta && meta.durationMs) || 0,
        }, 5000)
        : 0;
      if (!exe) return finish({ ok: false, error: KUGOU_MISS_HINT, durationMs: dm, durationSource: 'kugou' });
      const url = kugouClientUrl({ hash: h, name: nm, artist: ar });
      const r = await openKugou(exe, url);
      if (!r.ok) return finish({ ok: false, error: r.error, durationMs: dm, durationSource: 'kugou' });
      // sid 必须是酷狗自己的 MixSongID；拿不到就退 hash，绝不能把网易云数字 id 记成酷狗 id
      return finish({ ok: true, title: nm, artist: ar, message: `已经交给酷狗：${nm}`, sid: mid || h, pick, durationMs: dm, durationSource: 'kugou' });
    }

    if (backendId === 'mpv-kugou') {
      /* 0.2.83（用户口径）：能显示出时长 = 以前在这家放整首过；现在放不了就一级一级往下试，
         试到最后（含只给试听片段）都放不成整首，才认失败并说明「VIP 到期只能试听」。 */
      /* 4.0.29：明确没会员就只从 128k 起 —— sq/320 只回 30010 或 30 秒试听，白等两趟 */
      const kgTiers = freeTier(acct)
        ? ['128']
        : tierLadder(['sq', '320', '128'], str(c.kugouTier) || '320');
      /* 2026-12-06（用户口径）：三档 hash 全没有（这条记录是别家入库的）→ 去酷狗正常搜，
         严格对得上才放；kugouUrl 在 hash 为空时自己会走 kugouLookup。 */
      let meta = null;
      let trial = null;
      for (const kgTier of kgTiers) {
        const one = await kugouUrl(c, song, 10000, { autoRefresh: true, tier: kgTier, direct });
        meta = one;
        if (one.ok && !one.vipExpired) break;
        if (one.ok && one.vipExpired) trial = one;
      }
      /* 全是试听片段时留一条做证据（提示语要用它的 state），但不算放成功。 */
      if (meta && meta.ok && meta.vipExpired && trial) meta = trial;
      /* 0.2.84：只有「点时长格」那一下不许放试听片段；别处照旧放 60 秒。 */
      if (meta && meta.ok && meta.vipExpired && fullOnly) {
        const dm0 = wantDur
          ? await fillTrackDuration(c, {
            source: 'kugou', id: str(meta.mixSongId) || mixSongId, hash: str(meta.hash) || hash,
            title, artist, albumId: albumId,
          }, 5000)
          : 0;
        return finish({
          ok: false,
          error: `《${title}》酷狗 VIP 到期，只能试听 60 秒`,
          message: `《${title}》酷狗 VIP 到期，只能试听 60 秒`,
          pick: meta.pick, candidates: meta.candidates,
          durationMs: dm0, durationSource: 'kugou',
          state: 'vipExpired', vipExpired: true,
        });
      }
      if (!meta || !meta.ok) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'kugou', id: str(meta.mixSongId) || mixSongId, hash: str(meta.hash) || hash, title, artist, albumId: albumId }, 5000)
          : 0;
        /* 0.2.62（用户口径）：酷狗放不了（要单独买 / 没资源 / 会员不覆盖）时，
           先看**另一个音源**能不能放 —— 记录过的直接用，没记录就搜一次并验活，
           把「换网易云放」带回去做按钮。换了就走 MPV，不经客户端。
           有按钮时提示语要短：框就那么大，原因一句、办法交给按钮。 */
        let alt = null;
        const st = str(meta.state);
        /* 2026-12-06（用户口径）：页面上按记录点歌（direct）＝只问「当前源有没有这首歌」，
           没有就是没有 —— 不许去别的源搜、也不给「换源」按钮。
           跨源搜索只留给 AI 报名字那一路（crossSource）。 */
        if (!direct && !fullOnly && (st === 'paid' || st === 'unavailable' || st === 'need-vip')) {
          try { alt = await altAcross(c, 'kugou', title, artist); } catch { alt = null; }
          try { rememberBad('kugou', title, artist, st); } catch { /* 记不上不影响这次提示 */ }
        }
        /* 2026-12-06（用户口径）：登录态掉了要说清「登录失效，请重新扫码登录」，
           不能笼统说「没有可播资源」—— 那会让人以为这首歌酷狗真没有。 */
        const loginish = st === 'login-expired' || st === 'no-login';
        /* 2026-12-06（用户口径）：页面上按记录点歌／点时长格，问的就是「当前源有没有这首歌」，
           没有就直说「酷狗没有这首歌」，别用「没有可播资源」这种让人以为是下架/版权的说法。 */
        const noSong = direct || fullOnly;
        const whyKg = loginish && meta.error ? meta.error
          : st === 'paid' ? `《${title}》酷狗要单独购买 · 会员不含`
            : st === 'need-vip' ? `《${title}》酷狗 VIP 到期，只能试听 60 秒`
              : st === 'vip-expired' ? `《${title}》酷狗会员已过期，只能试听 60 秒`
                : noSong ? '酷狗没有这首歌'
                  : `酷狗没有《${title}》的可播资源`;
        /* 0.2.84：strict（点时长格）和页面点记录（direct）都没按钮可给，但仍要说清原因。 */
        const shortNote = alt ? whyKg : (fullOnly || direct ? whyKg : '');
        return finish({
          ok: false, error: meta.error || '取不到酷狗的直链', pick: meta.pick, candidates: meta.candidates,
          message: shortNote || '', durationMs: dm, durationSource: 'kugou', alt, altState: st,
        });
      }
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'kugou', id: str(meta.mixSongId) || mixSongId, hash: str(meta.hash) || hash,
          title: meta.name || title, artist: meta.artist || artist, albumId: str(meta.albumId) || albumId,
          durationMs: Number(meta.durationMs) || 0,
        }, 5000)
        : 0;
      const now = { title: meta.name || title, artist: meta.artist || artist, hash: meta.hash, albumId: meta.albumId, mixSongId: meta.mixSongId, source: 'kugou', ...listOpts };
      const r = enqueue ? await mpvio.enqueueUrl(meta.url, now) : await mpvio.playUrl(meta.url, now);
      if (!r.ok) return finish({ ok: false, error: r.error || 'MPV 没放起来', reason: r.reason || '', durationMs: dm, durationSource: 'kugou' });
      /* 2026-12-06（用户口径）：这次补齐的 albumId 写回曲库 —— 下次同一条就是
         「hash + albumId 齐」直接取链，不用再搜一次。只补元数据，不动歌名/计数。 */
      try {
        putTrack({
          source: 'kugou',
          id: str(meta.mixSongId) || mixSongId,
          hash: str(meta.hash) || hash,
          title: str(meta.name) || title,
          artist: str(meta.artist) || artist,
          album: str(meta.album),
          albumId: str(meta.albumId),
          durationMs: Number(meta.durationMs) || 0,
        });
      } catch { /* 写不进去不影响这次播放 */ }
      // 0.2.62：这一版真放上了 → 记下来，万一以后网易云那侧放不了，反手就能用这条。
      try {
        rememberAlt('netease', title, artist, {
          kind: 'kugou', hash: str(meta.hash), albumId: str(meta.albumId),
          mixSongId: str(meta.mixSongId) || mixSongId, title: meta.name || title, artist: meta.artist || artist,
        });
      } catch { /* 记不上不影响播放 */ }
      return finish({
        ok: true, title: meta.name || title, artist: meta.artist || artist,
        // 0.2.59：会员过期会拿到 128k 试听（放一小段就停），必须把原因跟着回执说清楚。
        message: `${enqueue ? `已加入队列：${meta.name || title}` : `MPV 正在放：${meta.name || title}`}${meta.note ? `（${meta.note}）` : ''}`,
        sid: str(meta.mixSongId) || str(meta.hash) || mixSongId, pick: meta.pick,
        durationMs: dm, durationSource: 'kugou',
        vipExpired: Boolean(meta.vipExpired), state: meta.state || '',
      });
    }

    if (backendId === 'qq-client') {
      /* 0.2.79：QQ 音乐客户端 —— 只要十进制 songid，命令是
         `QQMusic.exe /playbysongid "cmd_count==1&&id_0=<songid>&&songtype_0==0"`。
         顺序照用户口径：ID 直接给 → songmid 换 id → 都空才搜。
         实测每条 ~0.9 秒、不抢焦点，所以这里不做「先预热窗口」那些花招。 */
      let sid = str(carried.songid);
      if (!/^\d{4,}$/.test(sid)) sid = str(carried.id);
      let nm = title;
      let ar = artist;
      let pick = null;
      if (!/^\d{4,}$/.test(sid)) sid = await songidOf({ songid: sid, songmid: str(carried.songmid), id: str(carried.id) });
      /* 2026-12-06（用户口径）：这条记录没有可用的 QQ songid（多半是别家入库的）→
         去 QQ 正常搜，严格对得上才放，对不上报「当前源没有这首歌」。 */
      if (!/^\d{4,}$/.test(sid)) {
        /* 4.0.27：同 mpv-qq 那条 —— 歌名带版本括号时，原样搜不到就用底名再搜一次。 */
        let hit = await qqSearch(`${title} ${artist}`.trim(), { pagesize: 10, uin: c.qqUin, keyst: c.qqKeyst });
        let list = (hit && hit.list) || [];
        let pairTitle = title;
        if (!list.filter((x) => strictPair(x.name, x.singer, title, artist)).length) {
          const base = baseTitleOf(title);
          if (base && base !== title) {
            const hit2 = await qqSearch(`${base} ${artist}`.trim(), { pagesize: 10, uin: c.qqUin, keyst: c.qqKeyst });
            const list2 = (hit2 && hit2.list) || [];
            if (list2.length) { list = list2; pairTitle = base; }
          }
        }
        // 0.3.0：底名 + 歌手对得上即可选；版本词只影响排序（Live/伴奏不再一票否决）。
        const cands = list.filter((x) => strictPair(x.name, x.singer, pairTitle, artist));
        const best = cands.slice().sort((a, b) => rankCandidate(b, title) - rankCandidate(a, title))[0];
        if (!best) {
          const dm0 = wantDur
            ? await fillTrackDuration(c, { source: 'qq', title, artist }, 5000)
            : 0;
          return finish({
            ok: false,
            error: `QQ 音乐没有这首歌：《${title}》${artist ? ` / ${artist}` : ''}`,
            candidates: list, durationMs: dm0, durationSource: 'qq',
          });
        }
        sid = str(best.songid);
        nm = str(best.name) || nm;
        ar = str(best.singer) || ar;
        pick = { via: 'qq-search', name: nm, artist: ar, songid: sid };
        rememberMid(str(best.songmid), sid);
      }
      const dm = wantDur
        ? await fillTrackDuration(c, { source: 'qq', id: sid, songid: sid, title: nm, artist: ar }, 5000)
        : 0;
      if (!qqExe(c)) {
        return finish({ ok: false, error: QQ_MISS_HINT, durationMs: dm, durationSource: 'qq' });
      }
      const r = await qqPlaySongid(c, sid);
      if (!r.ok) {
        return finish({ ok: false, error: r.error || 'QQ 音乐没接住这条播放命令', pick, durationMs: dm, durationSource: 'qq' });
      }
      return finish({
        ok: true, title: nm, artist: ar,
        message: `已经交给 QQ 音乐：${nm}`, sid, pick, durationMs: dm, durationSource: 'qq',
      });
    }

    if (backendId === 'mpv-qq') {
      /* 0.2.69：MPV·QQ —— songmid/media_mid 在就直取，没有就先搜一次。
         榜单点歌会把 songmid 和 media_mid 一起带过来，所以正常情况这里一次网络都不用多跑。
         0.2.75：读 `carried`（已把 carry 层和顶层合过）而不是裸参 —— 只带 carry 的调用方也能命中。 */
      let mid = gateSongmid;
      let mediaMid = str(carried.mediaMid);
      let nm = title;
      let ar = artist;
      let pick = null;
      let durMs0 = Number(s.durMs) || 0;
      // 裸传的 id 若是 songmid 形态（字母数字混排、非纯数字）也认
      if (!mid && /^[0-9A-Za-z]{10,16}$/.test(id) && !/^\d+$/.test(id)) mid = id;
      /* 2026-12-06（用户口径）：这一条没有 QQ 的 songmid（别家入库的）→ 去 QQ 正常搜，
         严格对得上才放；对不上报「当前源没有这首歌」。 */
      if (!mid) {
        /* 4.0.27（用户报障 2026-12-11 榜单点歌《我好想你 (苏打绿版)》）：榜单这条带版本后缀，
           QQ 自己的条目没带（只在专辑名里）→ 严格对不上就报「没有这首歌」。
           先按原样搜一次；一条都对不上、且歌名确实带版本括号时，用剥掉括号的底名再搜一次。 */
        const hit = await qqSearch(`${title} ${artist}`.trim(), { pagesize: 10, uin: c.qqUin, keyst: c.qqKeyst });
        let list = (hit && hit.list) || [];
        const cands0 = list.filter((x) => strictPair(x.name, x.singer, title, artist));
        const base = baseTitleOf(title);
        let viaBase = false;
        if (!cands0.length && base && base !== title) {
          const hit2 = await qqSearch(`${base} ${artist}`.trim(), { pagesize: 10, uin: c.qqUin, keyst: c.qqKeyst });
          const list2 = (hit2 && hit2.list) || [];
          if (list2.length) {
            list = list2;
            viaBase = true;
          }
        }
        if (!list.length) {
          return finish({ ok: false, error: `QQ 音乐搜不到《${title}》`, durationMs: durMs0, durationSource: 'qq' });
        }
        /* 0.2.85（用户口径）：歌名、歌手都要对上 —— 以前同歌手命中就给 6 分、过 4 分线就放，
           实测点《雪霁天光》放成了同一歌手的《重写宇宙》。宁可报候选，也不许换一首歌。 */
        /* 0.3.0（用户口径）：底名相同 + 歌手对得上就算这一首，版本不同只在排序上吃亏；
           有多版时按 rankCandidate（版本吻合 > 字面一致 > 时长）取一条。 */
        const pairTitle = viaBase ? base : title;
        const cands = list.filter((x) => strictPair(x.name, x.singer, pairTitle, artist));
        if (!cands.length) {
          return finish({
            ok: false,
            error: `QQ 音乐没有这首歌：《${title}》${artist ? ` / ${artist}` : ''}`,
            candidates: list,
            durationMs: durMs0,
            durationSource: 'qq',
          });
        }
        const best = cands.slice().sort((a, b) => rankCandidate(b, title) - rankCandidate(a, title))[0];
        mid = str(best.songmid);
        mediaMid = str(best.mediaMid) || mid;
        nm = str(best.name) || nm;
        ar = str(best.singer) || ar;
        durMs0 = Number(best.duration) ? Number(best.duration) * 1000 : durMs0;
        pick = { via: 'qq-search', name: nm, artist: ar, songid: str(best.songid) };
      }
      /* 4.0.0：库里的 mediaMid 有可能是 songmid 顶替的脏值（`playspec` 老兜底写进去的）。
         这种值拼出来的 filename（M800+songmid.mp3）服务端照样回 purl、照样报 320k，
         但真去取是 **HTTP 404**，mpv 放不出、界面还说「正在放」——
         实测 songmid 000T1Ws32MWrUj → 404；正确 mediaMid 002gKWXE1w1uv4 → 206 / 12MB。
         所以：空的、或等于 songmid 的，都按歌名歌手再搜一次，按 songmid 对齐取真实 media_mid。 */
      if (mid && (!mediaMid || mediaMid === mid)) {
        try {
          const hit = await qqSearch(`${title} ${artist}`.trim(), { pagesize: 10, uin: c.qqUin, keyst: c.qqKeyst });
          const same = ((hit && hit.list) || []).find((x) => str(x.songmid) === mid
            && str(x.mediaMid) && str(x.mediaMid) !== mid);
          if (same) {
            mediaMid = str(same.mediaMid);
            durMs0 = durMs0 || (Number(same.duration) ? Number(same.duration) * 1000 : 0);
            pick = { via: 'qq-media-mid', name: str(same.name) || nm, artist: str(same.singer) || ar, songid: str(same.songid) };
          } else {
            mediaMid = '';
          }
        } catch { /* 搜不到就留着空，交给下面按 songmid 兜底 */ }
      }
      let got = await qqVkey(c, mid, { mediaMid: mediaMid || mid, tier: qqTierOf(c) });
      /* 4.0.46：偶发「第一下点不上」多半是 QQ 取链那一下的网络抖动 —— 只对取链失败重试一次，
         已经起播 / 登录失效 / 试听档不重试，避免重复播放。 */
      if ((!got || got.ok !== true) && !(got && (got.needLogin || got.preview))) {
        await new Promise((r) => setTimeout(r, 300));
        const retry = await qqVkey(c, mid, { mediaMid: mediaMid || mid, tier: qqTierOf(c) }).catch(() => null);
        if (retry && retry.ok === true) got = retry;
      }
      /* 4.0.0（用户口径）：QQ 票据失效 / 只给试听时，不要只丢一句错误就算完 ——
         把 needLogin 带上去，让面板出文字提示 + 语音提醒（不再主动弹浏览器）。 */
      const qqNeedLogin = Boolean(got && got.needLogin);
      /* 4.0.34 补充（用户现场）：cookie 过期时 uin 还在配置里，最前面的 qqLoggedIn 只会判「有没有」，
         看不出来已经失效；但服务端回执里的 uin 会缺省/为 0。这里用它补一刀，
         别再把「登录失效」误判成「这首歌没版权」。 */
      const respUin = String((got && got.uin) || '').replace(/^o/i, '');
      const acctUin = String((c && c.qqUin) || '').replace(/^o/i, '');
      const uinMismatch = Boolean(acctUin && (!respUin || respUin !== acctUin));
      const qqLoginLost = qqNeedLogin || uinMismatch;
      /* 0.2.83（用户口径）：qqVkey 自己就会「要的档 → 128k → 试听档」往下掉；
         掉到试听档说明会员/版权只管这 60 秒。
         4.0.27（用户口径「应该直接换源播放」）：不再直接把这 60 秒放出去 ——
         先当「QQ 放不了」交回上层（playOnBackend）去跨源找整首；跨源也没换到时，
         上层会带 allowPreview 再回来放这段试听，并说明 QQ 只给了 60 秒。 */
      if (got.ok && got.preview && !allowPreview) {
        /* 0.3.x：qqVkey 落到试听档时会先核会员 —— vip.ok && expired 才是真到期。
           4.0.34（用户实证）：会员有效时 QQ 也可能只给 60 秒，那是没版权；
           4.0.34 补充：但如果服务端回执里的 uin 对不上，优先判成登录失效，别误说成没版权。 */
        const vip = (got.recheck && got.recheck.vip) || {};
        const expired = Boolean(vip.ok && vip.expired);
        const vipValid = Boolean(vip.ok && !vip.expired);
        const vipEnd = String(vip.endDate || vip.endAt || '');
        const txt = expired
          ? `《${title}》QQ 音乐 VIP 已到期${vipEnd ? `（${vipEnd}）` : ''}，请续费后重新登录`
          : qqLoginLost
            ? (vipValid
              ? `《${title}》QQ 音乐会员登录已失效，请重新登录（会员本身到 ${vipEnd || '未过期'} 仍有效）`
              : `《${title}》QQ 音乐登录已失效，请重新登录`)
            : `《${title}》QQ 音乐只给 60 秒试听：这个版本没有完整版权，已换源找整首`;
        /* 4.0.34 补充：真判成登录失效时记一笔，下一次起播最前面就能直接换源，不必再等这一轮。 */
        if (qqLoginLost) { try { markAuthLost('qq', txt); } catch { /* 记账失败不影响换源 */ } }
        return finish({
          ok: false,
          error: txt,
          message: txt,
          pick,
          durationMs: durMs0,
          durationSource: 'qq',
          state: 'need-vip',
          /* 4.0.27：让上层知道「这不是真失败，是只给试听」——跨源失败后可以回来放这 60 秒。 */
          previewOnly: true,
          vipExpired: expired,
          needLogin: Boolean(qqLoginLost),
          vipEnd: expired ? '' : vipEnd,
          recheck: got.recheck || null,
        });
      }
      if (!got.ok) {
        return finish({
          ok: false,
          error: got.error || '取不到 QQ 音乐的直链',
          pick,
          durationMs: durMs0,
          durationSource: 'qq',
          state: str(got.state),
        });
      }
      /* 试听段没有 ID3，mpv 会把 URL 当标题显示（用户现场：「标题乱码」）。
         直接在文件名前标出来，面板和队列都不用再猜。 */
      const finalTitle = got.preview ? `${nm}（试听 60 秒）` : nm;
      /* 0.2.78（用户口径「先用 ID 去查，没有再走搜索」）：把数字 songid 一起入队。
         榜单条目本来带 id（数字 songid），搜索回来的带 songid —— 有它，
         卡② 的留言数、卡④ 的评论都能直查接口，不用再 songmid→id 换算、更不用搜。 */
      const numId = /^\d{4,}$/.test(str(carried.id)) ? str(carried.id) : (/^\d{4,}$/.test(str(pick && pick.songid)) ? str(pick.songid) : '');
      const now = {
        title: finalTitle, artist: ar, source: 'qq', id: mid,
        songmid: mid, mediaMid: mediaMid || mid, songid: numId, ...listOpts,
      };
      const r = enqueue ? await mpvio.enqueueUrl(got.url, now) : await mpvio.playUrl(got.url, now);
      if (!r.ok) {
        return finish({ ok: false, error: r.error || 'MPV 没放起来', reason: r.reason || '', durationMs: durMs0, durationSource: 'qq' });
      }
      /* 2026-12-06（用户口径）：三个源一样，播上了就把歌名/歌手/ID 写回曲库 ——
         没记录的这一刻补齐，下次同一条直接按 id/songmid 起播，不用再搜。 */
      try {
        putTrack({
          source: 'qq', id: mid, songmid: mid, mediaMid: mediaMid || mid,
          title: nm, artist: ar, durationMs: durMs0,
        });
      } catch { /* 写不进去不影响这次播放 */ }
      /* 落到试听档但允许入队（非 fullOnly）时同理：会员有效就不是「没会员」，是票据废了。
         冷却期内 qqVkey 可能没带 needLogin，这里按会员数据自己补一次。 */
      const vpv = (got.recheck && got.recheck.vip) || {};
      const pvLogin = Boolean(qqNeedLogin || (vpv.ok && !vpv.expired));
      return finish({
        ok: true,
        title: finalTitle,
        artist: ar,
        message: `${enqueue ? `已加入队列：${finalTitle}` : `MPV 正在放：${finalTitle}`}（${got.tierLabel}）`,
        sid: mid,
        pick,
        durationMs: durMs0,
        durationSource: 'qq',
        preview: Boolean(got.preview),
        tier: got.tier,
        needLogin: pvLogin && Boolean(got.preview),
        vipEnd: pvLogin && got.preview ? String(vpv.endDate || vpv.endAt || '') : '',
      });
    }

    if (backendId === 'qishui-client') {
      /* 4.0.30：汽水客户端只能「深链起播」——它自己会把窗口前置，插件这边拿不到暂停/进度。
         顺序：有数字 id 直接起播；没有就去汽水搜一版（严格对得上才放）。 */
      /* 4.0.41 闸1：id 已在入口按汽水形状（17~20 位）过了一遍，这里直接用净化值，
         不再用 6 位宽规则放行别家的数字 id。 */
      let qid = fits('qishui', id) ? id : '';
      let nm = title;
      let ar = artist;
      let pick = null;
      if (!qid) {
        const rq = await qishuiResolve({ name: title, artist });
        if (!rq.ok || !rq.id) {
          return finish({
            ok: false,
            error: direct ? '汽水没有这首歌' : (rq.error || `汽水没有《${title}》`),
            candidates: rq.candidates || [], durationMs: Number(s.durMs) || 0, durationSource: 'qishui',
          });
        }
        qid = str(rq.id);
        nm = str(rq.name) || nm;
        ar = str(rq.artist) || ar;
        pick = { via: 'qishui-search', name: nm, artist: ar };
      }
      const dm = wantDur ? await fillTrackDuration(c, { source: 'qishui', id: qid, title: nm, artist: ar }, 5000) : 0;
      /* 4.0.30：起播时顺手把详情里的封面记进索引 —— 客户端只能给歌名/歌手，
         此刻页的图得靠这份「歌名|歌手 → 封面」找回来，不然客户端档就一直是空图。 */
      try {
        const det = await qishuiTrackDetail(qid);
        /* trackDetail 是直接返回曲目对象（没有 ok 位），别按 ok 判。 */
        if (det && det.cover) {
          if (det.name) nm = str(det.name) || nm;
          if (det.artist) ar = str(det.artist) || ar;
          rememberCover(nm, ar, det.cover);
          /* 顺手落到「封面」目录，此刻页只读盘就能出图（不然要等它自己联网取）。 */
          try { await coverBatch(c, [det.cover], { priority: true }); } catch { /* 下不到就等联网补 */ }
        }
      } catch (e) { logPlay({ ev: 'qscover', id: qid, error: String((e && e.message) || e).slice(0, 160) }); /* 取不到封面不影响起播 */ }
      const ro = await qishuiOpenInClient(qid);
      if (!ro.ok) return finish({ ok: false, error: ro.error || '没能让汽水起播', pick, durationMs: dm, durationSource: 'qishui' });
      return finish({ ok: true, title: nm, artist: ar, message: `已经交给汽水：${nm}`, sid: qid, pick, durationMs: dm, durationSource: 'qishui' });
    }

    if (backendId === 'mpv-qishui') {
      /* 4.0.30：汽水 → 取链（客户端签名）→ spade 解密 → 本机代理 → MPV。
         会员曲掉登录时只有 30 秒试听，这里按失败处理并说明「去客户端重新登录」。 */
      let qsLogin = { loggedIn: false };
      try {
        if (qishuiClientPresent()) qsLogin = await qishuiLoginState();
      } catch { /* 读不到登录态按未登录提示 */ }
      const meta = await qishuiUrl(c, {
        id, name: title, artist, durMs: Number(s.durMs) || 0,
      }, 15000, { direct, tier: str(c && c.qishuiTier) });
      if (!meta.ok) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'qishui', id: str(id), title, artist }, 5000)
          : 0;
        const loginish = !qsLogin.loggedIn;
        return finish({
          ok: false,
          error: meta.error || '取不到汽水的直链',
          message: loginish ? '汽水客户端没登录：会员曲只能试听，去汽水重新登录后再放' : '',
          pick: meta.pick, candidates: meta.candidates,
          durationMs: dm, durationSource: 'qishui',
          state: loginish ? 'no-login' : '', needLogin: loginish,
        });
      }
      const now = { title: meta.title || title, artist: meta.artist || artist, id: meta.id, qsId: meta.id, source: 'qishui', ...listOpts };
      const r = enqueue ? await mpvio.enqueueUrl(meta.url, now) : await mpvio.playUrl(meta.url, now);
      if (!r.ok) {
        return finish({ ok: false, error: r.error || 'MPV 没放起来', reason: r.reason || '', durationMs: meta.durationMs || 0, durationSource: 'qishui' });
      }
      try {
        putTrack({
          source: 'qishui', id: meta.id, qsId: meta.id,
          title: meta.title || title, artist: meta.artist || artist,
          durationMs: Number(meta.durationMs) || 0,
        });
      } catch { /* 写不进去不影响这次播放 */ }
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'qishui', id: meta.id, title: meta.title || title, artist: meta.artist || artist,
          durationMs: Number(meta.durationMs) || 0,
        }, 5000)
        : 0;
      return finish({
        ok: true, title: meta.title || title, artist: meta.artist || artist,
        message: `${enqueue ? `已加入队列：${meta.title || title}` : `MPV 正在放：${meta.title || title}`}${meta.quality ? `（${meta.quality}）` : ''}`,
        sid: meta.id, pick: meta.pick, durationMs: dm, durationSource: 'qishui',
        tier: meta.quality,
      });
    }

    if (backendId === 'mpv-netease') {
      // #41：ID 属于别家（带了 hash / MixSongID）就丢掉，按歌名+歌手搜；只有数字 id 才走快路径
      // 0.2.51：光看「有没有带 hash/MixSongID」不够 —— 只传了一个裸 id 时也要用曲库验一下它是谁的
      /* direct：页面上点的就是网易云那一条，id 就是答案 —— 别因为携带了别家 hash 就丢掉它去搜。
         其余（AI 报名字）沿用老判据：带了别家 ID 或 id 不可信，就按歌名+歌手搜。 */
      /* 4.0.41 闸1：direct 也不再只看「4 位以上数字」—— 形状必须是网易云的 5~10 位，
         19 位汽水 id / 11 位以上假 id 一律当别家，改走搜索。 */
      let foreign = direct ? !fits('netease', str(id)) : (hash || mixSongId || !neteaseIdTrusted(id));
      /* 4.0.41（用户口径 2026-12-25）：这里原来还有一段「按 ID 去网易云核歌名，不在同一首就改走搜索」。
         核名已经上提到起播入口的 settleSourceKey（四家统一做），这里再核一次就是白跑一遍网络，
         所以整段删掉 —— foreign 只看形状与携带字段即可。 */
      // 0.2.51：脏 id 不许进曲库（否则下次 neteaseIdTrusted 反而被自己写脏的记录骗过）
      const durId = foreign ? '' : str(id);
      const got = foreign ? { ok: true, id: '', via: 'search' } : await neteaseResolve(song);
      if (!got.ok) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'netease', id: durId, hash: '', title, artist }, 5000)
          : 0;
        return finish({ ok: false, error: got.error || '搜不到这首歌', candidates: got.candidates, durationMs: dm, durationSource: 'netease' });
      }
      let sid = got.id;
      /* 2026-12-06（用户口径）：direct 但没有可用的网易云 id（这条记录是别家入库的）→
         去网易云正常搜，严格对得上才放；对不上报「当前源没有这首歌」。 */
      if (!sid) {
        const hit = await neteaseResolve({ name: title, artist }, 8000);
        if (!hit.ok) {
          const dm = wantDur
            ? await fillTrackDuration(c, { source: 'netease', id: durId, hash: '', title, artist }, 5000)
            : 0;
          return finish({ ok: false, error: direct ? '网易云没有这首歌' : (hit.error || '搜不到这首歌'), candidates: hit.candidates, durationMs: dm, durationSource: 'netease' });
        }
        sid = hit.id;
      }

      let meta = await neteaseUrl(c, sid);
      /* 4.0.5（用户报障：光年之外怎么点都不能播，隔几秒又好了）：
         网易云取链接口会偶发返回 code=200 但 url 为空（同一账号短时间多点几次就中），
         代码原来把它当「要 VIP」，其实是接口这次没给链。
         这里①把原始 error 记进事件（下次一眼看出是限流还是真没版权）②当场重试一次。 */
      if (!meta.ok) {
        logPlay({ ev: 'netease.fail', id: str(sid), inId: str((s && (s.id || s.songId)) || ''), title: str(title), artist: str(artist), direct: direct === true, origin, raw: String(meta.error || '').slice(0, 240) });
        const again = await neteaseUrl(c, sid, 8000, { retried: true });
        if (again.ok) meta = again;
        else logPlay({ ev: 'netease.fail', id: str(sid), title: str(title), retry: true, raw: String(again.error || '').slice(0, 240) });
      }
      let nm = str(got.name) || title;
      let ar2 = str(got.artist) || artist;
      let durMs = Number(got.duration) > 0 ? Number(got.duration) * 1000 : 0;
      /* 0.2.51（用户口径）：取链失败 → 用「已经确定的歌名+歌手」重查一次 id 再试一次。
         名字带 (Live) 就必须搜到 (Live)，版本不同不算命中；重查还是失败就如实报错，绝不拿别的版本顶。
         2026-12-06（重建取链判断）：direct（页面上点的固定记录）已经拿着确定的 id，
         取链失败就是「这一条放不了」—— 不再拿歌名去搜一版顶上，那正是「点了这首、
         放成别的版本」的来源。补搜只留给 AI 只报名字的场景。 */
      if (!meta.ok && !direct) {
        const rn = normSongName(title || (song && song.name) || '');
        const ra = str(artist || (song && song.artist) || '');
        if (rn) {
          const again = await neteaseResolve({ name: rn, artist: ra }, 8000);
          if (again.ok && again.id && str(again.id) !== str(sid)) {
            const meta2 = await neteaseUrl(c, again.id);
            if (meta2.ok) {
              meta = meta2;
              sid = str(again.id);
              nm = str(again.name) || nm;
              ar2 = str(again.artist) || ar2;
              durMs = Number(again.duration) > 0 ? Number(again.duration) * 1000 : 0;
            }
          }
        }
      }
      if (!meta.ok) {
        const dm = wantDur
          ? await fillTrackDuration(c, { source: 'netease', id: str(sid), hash: '', title, artist }, 5000)
          : 0;
        /* 0.2.62：网易云这边放不了（会员/无版权）→ 看酷狗那一版能不能放，带回去做按钮。
           0.2.63：有按钮时提示语压成一句，说清「为什么」—— VIP 和没版权是两回事。 */
        /* 0.2.84：点时长格那一下不给「换源」候选 —— 就报这一家放不了，别在框里写「酷狗有这一版」却没按钮。 */
        let alt = null;
        /* 2026-12-06（用户口径）：页面按记录点歌（direct）只认当前源 —— 不放别的源、不给换源按钮。 */
        if (!fullOnly && !direct) {
          try { alt = await altAcross(c, 'netease', title, artist); } catch { alt = null; }
        }
        try { rememberBad('netease', title, artist, 'unavailable'); } catch { /* 记不上不影响提示 */ }
        const raw = String(meta.error || '');
        /* 2026-12-06（用户口径）：登录失效/会员到期的原话要照原样说出来
           —— 「网易云登录已失效（会员到 X 仍有效），请重新登录」不能被压成「网易云要 VIP」。 */
        const loginish = meta.needLogin === true || meta.authExpired === true;
        /* 4.0.5（用户报障）：`code=200` 没给链 ≠ 要 VIP —— 那是接口这次没给（限流/风控），
           以前一股脑压成「网易云要 VIP」，把人引到会员那边去了。现在分开说。 */
        const noLink = /code=200/i.test(raw) && !/vip|会员|付费|版权|copyright/i.test(raw);
        const why = loginish && raw ? raw
          : noLink ? '网易云这次没给链接，稍等一下再点'
            : /vip|会员|付费|code=200/i.test(raw) ? (fullOnly ? '网易云 VIP 到期，只能试听 60 秒' : '网易云要 VIP')
              : /版权|copyright/i.test(raw) ? '网易云没这首歌的版权'
                : '网易云取不到直链';
        return finish({
          ok: false, error: meta.error || '取不到网易云直链', sid,
          message: alt ? `《${title}》${why} · 酷狗有这一版` : (fullOnly || direct ? (loginish ? why : `《${title}》${why}`) : ''),
          durationMs: dm, durationSource: 'netease', alt,
        });
      }
      const finalTitle = nm || title;
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'netease', id: str(sid), hash: '',
          title: finalTitle, artist: ar2 || artist, durationMs: durMs,
        }, 5000)
        : 0;
      const now = { title: finalTitle, artist: ar2 || artist, source: 'netease', id: str(sid), ...listOpts };
      const r = enqueue ? await mpvio.enqueueUrl(meta.url, now) : await mpvio.playUrl(meta.url, now);
      if (!r.ok) return finish({ ok: false, error: r.error || 'MPV 没放起来', reason: r.reason || '', sid, durationMs: dm, durationSource: 'netease' });
      // 0.2.62：这条网易云 id 真能放 → 记下来；以后酷狗那侧放不了，直接用它换源。
      /* 2026-12-06（用户口径）：三个源一样，播上了就把歌名/歌手/ID 写回曲库。 */
      try {
        putTrack({
          source: 'netease', id: str(sid), hash: '',
          title: finalTitle, artist: ar2 || artist, durationMs: dm,
        });
      } catch { /* 写不进去不影响这次播放 */ }
      try {
        rememberAlt('kugou', title, artist, { kind: 'netease', id: str(sid), title: finalTitle, artist: ar2 || artist });
        if (finalTitle !== title) rememberAlt('kugou', finalTitle, ar2 || artist, { kind: 'netease', id: str(sid) });
      } catch { /* 记不上不影响播放 */ }
      return finish({ ok: true, message: enqueue ? `已加入队列：${finalTitle}` : `MPV 正在放：${finalTitle}`, sid, durationMs: dm, durationSource: 'netease' });
    }
  } catch (e) {
    return finish({ ok: false, error: String((e && e.message) || e) });
  }

  return finish({ ok: false, error: `不认识的播放后端：${backendId || '(空)'}` });
}

const SRC_CN = { kugou: '酷狗', netease: '网易云', qq: 'QQ 音乐', qishui: '汽水' };

/** 这一档播放后端用的是哪一家的 ID 口径；客户端档不参与（它们不走这条 MPV 链路）。 */
const LOCAL_SRC = { 'mpv-kugou': 'kugou', 'mpv-netease': 'netease', 'mpv-qq': 'qq', 'mpv-qishui': 'qishui' };

/** 歌名/歌手的宽松归一：只比「是不是同一首」，不管标点空格写法。 */
const looseKey = (v) => str(v).toLowerCase().replace(/[\s\-_·,.，。、()（）[\]【】「」'"]/g, '');

/**
 * 2026-12-06（用户口径）：**本地曲库有就直接用它的 ID 放，不再去网上搜一遍**。
 *
 * 用户原话：「AI 那边传过来搜索的歌，我们先去本地搜索，本地有呢就直接放。」
 *
 * 三条硬规矩（不满足就返回 null，老老实实回退搜索）：
 *  1. 只认**当前后端这一家**的记录 —— 网易云的数字 ID 和酷狗的 MixSongID 长得一样，
 *     拿错了就是放错歌，宁可不命中；
 *  2. 歌名和歌手必须**都**归一后相等（只比歌名会把翻唱、Live、同名的全混进来）；
 *  3. **必须唯一命中** —— 同名同歌手在库里有两条（原版 / Live / 重录）时不猜，
 *     交给搜索按版本打分（用户口径：点了这首放成别的版本，是明确的坑）。
 * 记录被标过 invalid（ID 被清空）的自然查不到，也会走搜索。
 */
export function localHitFor(backendId, title, artist) {
  const source = LOCAL_SRC[backendId];
  const t = looseKey(title);
  const a = looseKey(artist);
  if (!source || !t || !a) return null;
  let rows = [];
  try {
    rows = listTracks().filter((r) => (
      r
      && str(r.source) === source
      && looseKey(r.title) === t
      && looseKey(r.artist) === a
      && (str(r.id) || str(r.hash) || str(r.songmid))
      && !/^(invalid|id-mismatch)$/.test(str(r.verifyState))
    ));
  } catch {
    return null;
  }
  return rows.length === 1 ? rows[0] : null;
}

/** 把曲库那条记录翻成本后端认识的入参（各源主键口径不同，见 playspec.SOURCES）。 */
export function localArgs(rec, backendId) {
  const source = LOCAL_SRC[backendId] || str(rec.source);
  const id = str(rec.id);
  const hash = str(rec.hash);
  const songmid = str(rec.songmid);
  if (source === 'kugou') {
    return { id, hash, albumId: str(rec.albumId), mixSongId: id };
  }
  if (source === 'qq') {
    return { id: songmid || id, songmid: songmid || id, mediaMid: str(rec.mediaMid) };
  }
  return { id, hash: '' };
}

/** 跨源候选：当前这档放不了时，去哪几家找（0.2.81 起并行搜，按这个顺序取第一个命中的）。 */
const ALT_KINDS = {
  'mpv-netease': ['kugou'],
  'mpv-kugou': ['netease'],
  'mpv-qq': ['netease', 'kugou'],
  /* 4.0.30：汽水取不到整首（掉登录/版权）时，先去网易云、再酷狗找整首 */
  'mpv-qishui': ['netease', 'kugou'],
};

/**
 * 4.0.27（用户口径：「QQ 账号失效只给试听，就换成别的源整首放」）：
 * 跨源一圈也没换到整首时的最后一步 —— 带 allowPreview 回到原源，把这 60 秒放出来。
 * 只在这条路上才允许放试听，其他入口一律当「这个源没有」。
 */
async function previewFallback(cfg, s, by, backendId, opts, out) {
  try {
    const r = await playOnce(cfg, s, by, backendId, { ...opts, allowPreview: true, crossSource: false });
    if (r && r.ok !== false) {
      const why = String((out && (out.message || out.error)) || '').trim();
      return { ...r, previewOnly: true, message: `${why}${why ? ' · ' : ''}先放这段试听` };
    }
  } catch { /* 试听也放不出来，就按原来的失败回 */ }
  return out;
}

/**
 * 0.2.64（用户口径）：AI 点歌**自己跨源**，不用等人点按钮。
 *
 * 用户原话：「AI 点歌那边直接做跨源搜索，首先是当前源，歌曲和歌手对得上直接播；
 * 对不上跨源搜索，能够找到播放就直接播放，并且提示当前源没有、已用什么源播放」，
 * 「这个也是只针对 MPV，如果是客户端正常提示」；
 * 又补：「不是 VIP 也跨源，正常提示；两边都有、两边都没有、或者一边有需要 VIP」。
 *
 * 所以这里只做一件事：当前源放不了（含「没有完全对得上的版本」）→ 拿 `altAcross` 找的那一版
 * 直接在**另一个 MPV 后端**上放；放成了就把提示改成「当前源没有 · 已用X放（VIP 情况）」。
 * 客户端档（netease-client / kugou-client）调用方不会传 crossSource，行为一字不改。
 */
export async function playOnBackend(cfg, s, by, backendId, opts = {}) {
  /* 4.0.29（用户口径「QQ 没登录时免费歌也要能放」）：QQ 没登录时它一个直链都换不出来，
     这时不管调用方要不要跨源，都直接把其它源拉起来并排搜 —— 免费歌照样有整首可放。 */
  const qqDead = backendId === 'mpv-qq' && !qqLoggedIn(cfg);
  const cross = opts.crossSource === true || qqDead;
  const nm0 = String((s && (s.title || s.name)) || '');
  const ar0 = String((s && s.artist) || '');
  const others = cross ? (ALT_KINDS[backendId] || []) : [];

  /* 2026-12-06（用户口径）：AI 报名字先查本地曲库 —— 有唯一一条就直接按它的 ID 放。
     只在「AI 报名字」这一路做（页面上点的本来就带 ID、direct 走别的分支）；
     本地这条放不出来（版权没了 / 取链失败 / MPV 没接住）就退回按名字搜一次，不让脏记录卡住点歌。 */
  const givenOrigin = str(s && s.origin).toLowerCase();
  const aiAsk = !!(s && s.direct !== true) && (!givenOrigin || givenOrigin === 'ai');
  const localRec = (opts.noLocal === true || !aiAsk || !nm0 || !ar0 || str(s && s.id) || str(s && s.songmid))
    ? null
    : localHitFor(backendId, nm0, ar0);
  if (localRec) {
    const args = localArgs(localRec, backendId);
    logPlay({ ev: 'local', backend: backendId, title: nm0, artist: ar0, hitId: str(localRec.id) || str(localRec.songmid), src: str(localRec.source) });
    let r1 = null;
    try {
      /* origin:'db' = 这条来自我们自己的曲库，放起来后要走一次事后核对。
         注意**不要**加 direct:true：曲库只存了 hash + MixSongID，没存 albumId，
         取链要靠 kugouLookup 把 albumId 补回来（按 MixSongID 命中，不会串版本）——
         加了 direct 反而跳过这一步，掉到低档位音质。 */
      r1 = await playOnBackend(cfg, { ...s, ...args, origin: 'db' }, by, backendId, { ...opts, noLocal: true });
    } catch (e) {
      r1 = { ok: false, message: String((e && e.message) || e) };
    }
    if (r1 && r1.ok !== false) return { ...r1, viaLocal: true, localId: str(localRec.id) || str(localRec.songmid) };
    logPlay({ ev: 'local.miss', backend: backendId, title: nm0, hitId: str(localRec.id) || str(localRec.songmid), why: String((r1 && (r1.message || r1.error)) || '').slice(0, 120) });
    const r2 = await playOnBackend(cfg, { ...s, origin: 'ai', direct: false }, by, backendId, { ...opts, noLocal: true });
    return { ...r2, viaLocal: false, localId: '' };
  }

  /* 0.2.81（用户口径）：跨源改成**并行**——另一家不是等这边失败了才去搜，而是同时开始。
     主源带 ID 时 200~300ms 就出结果，所以那边压 300ms 再动，成功就一次搜索都不多发。
     主源在 300ms 内就失败（要 VIP、没版权）则立刻开搜，不用白等。 */
  let mainOk = false;
  let releaseMain = () => {};
  const mainSettled = new Promise((r) => { releaseMain = r; });
  const altP = others.length
    ? (async () => {
      await Promise.race([new Promise((r) => setTimeout(r, 300)), mainSettled]);
      if (mainOk) return null;
      const got = await Promise.all(others.map((k) => altAcross(cfg, k, nm0, ar0).catch(() => null)));
      return got.find(Boolean) || null;
    })()
    : null;

  let out = null;
  let err = null;
  try {
    out = await playOnce(cfg, s, by, backendId, opts);
  } catch (e) {
    err = e;
  } finally {
    mainOk = !!(out && out.ok === true);
    releaseMain();
  }
  if (err) throw err;
  if (!cross) {
    /* 4.0.27：不跨源（页面上指定了某一档）→ QQ 只给试听时就照旧放这 60 秒。 */
    if (out && out.ok === false && out.previewOnly) return previewFallback(cfg, s, by, backendId, opts, out);
    return out;
  }
  if (!out || out.ok !== false) return out;
  /* 播放器本身出问题（MPV 起不来、后端名不认得、没歌名）不是「这个源没有」，
     跨源也救不了，原样返回。 */
  const infra = /MPV 没放起来|起不来|不认识的播放后端|没给歌名|找不到/.test(
    `${out.message || ''} ${out.reason || ''}`,
  );
  if (infra) return out;

  /* 失败可能发生在**搜索阶段**（歌名+歌手对不上、只搜到别的版本），那时 playOnce 手里没有 alt；
     这里优先用并行搜的结果，它多半已经在路上了。 */
  let alt = out.alt || (altP ? await altP : null);
  if (!alt) return out.previewOnly === true ? previewFallback(cfg, s, by, backendId, opts, out) : out;

  const other = alt.kind === 'kugou' ? 'mpv-kugou' : alt.kind === 'qq' ? 'mpv-qq' : alt.kind === 'qishui' ? 'mpv-qishui' : 'mpv-netease';
  if (other === backendId) return out.previewOnly === true ? previewFallback(cfg, s, by, backendId, opts, out) : out;

  let r2 = null;
  try {
    r2 = await playOnce(cfg, {
      title: alt.title || out.title,
      artist: alt.artist || out.artist,
      id: alt.kind === 'netease' ? String(alt.id || '') : '',
      hash: String(alt.hash || ''),
      albumId: String(alt.albumId || ''),
      mixSongId: String(alt.mixSongId || ''),
      needDuration: s && s.needDuration === true,
    }, by, other, { ...opts, crossSource: false });
  } catch (e) {
    r2 = { ok: false, error: String((e && e.message) || e) };
  }
  if (!r2 || !r2.ok) return out.previewOnly === true ? previewFallback(cfg, s, by, backendId, opts, out) : out;

  /* 0.2.81：from 按**后端对应的音源**取，不再只认酷狗/网易云 —— MPV·QQ 档失败时要说「QQ 音乐没有」。 */
  const from = SRC_CN[sourceOfBackend(backendId)] || SRC_CN.netease;
  const to = SRC_CN[alt.kind === 'kugou' ? 'kugou' : 'netease'];
  /* VIP 情况照用户口径说清：那边免费 / 两边都要会员。
     「两边都没有」「一边有」都落在这两句里，不再细分，提示框就一行。 */
  const vip = Number(alt.fee) > 0 ? '两边都要会员' : '那边免费';
  /* 提示语优先沿用当前源给的那句（「酷狗要单独购买」「网易云要 VIP」这类《》开头的人话），
     搜索阶段那种「请按候选定准歌名/歌手」是给 AI 看的，不能念给用户听，落回通用句。 */
  const raw = String(out.message || '').trim().replace(/\s*·\s*(酷狗|网易云)有这一版\s*$/, '');
  const base = /^《/.test(raw) ? raw : '';
  /* 4.0.29：QQ 没登录不是「没有这首歌」，说清原因是没登录，再报换成了哪家。 */
  const noLogin = out.state === 'no-login' || out.noLogin === true;
  const qqHead = noLogin
    ? `《${out.title || (s && (s.title || s.name)) || ''}》QQ 音乐没登录`
    : `《${out.title || (s && (s.title || s.name)) || ''}》${from}没有这首歌`;
  const head = base || qqHead;
  return {
    ...r2,
    message: `${head} · 已用${to}放${base ? '' : `（${vip}）`}`,
    switchedFrom: backendId,
    switchedTo: other,
    /* 4.0.27（用户口径）：换源放成了，也要把「会员登录已失效，请重新登录」一起带上去 ——
       面板的提示框和播报靠 needLogin / vipExpired / vipEnd 这几样说话，不传就等于说「没事了」。 */
    ...(out.previewOnly === true
      ? {
        previewOnly: true,
        needLogin: out.needLogin === true,
        vipExpired: out.vipExpired === true,
        vipEnd: String(out.vipEnd || ''),
      }
      : {}),
    /* 4.0.29：QQ 没登录但已经换源放成了，也要带上 needLogin，面板才会提示去登录。 */
    ...(noLogin ? { needLogin: true } : {}),
  };
}
/* 4.0.41（用户实测 2026-12-24）：听歌记录里有一批老条目 `source` 是空的，
   整批灌元数据后这些条目在队列里谁也不认得，取链直接返回空 → 窗口连跳几首就断。
   这里按字段形状兜一次底（32 位 hex 是酷狗 hash、纯数字是网易云 id、12 位混排是 QQ songmid），
   真有 source 的那些条目完全不受影响。 */
function guessSourceOfItem(s) {
  /* 4.0.41 闸1：改走 sourceid.sourceOfItem —— 汽水 19 位必须先判，否则会被
     老的「5 位以上纯数字 = 网易云」规则吃掉（这条规则让队列补链把汽水歌丢给网易云）。 */
  return sourceOfItem(s || {});
}

/* 3.0.20（用户口径）：给 MPV 的播放窗口按「队列条目」重取一条可用的直链。
   只负责取链，不播放、不入队 —— 窗口那边（mpvio 的 ensureNext / 事件里的重试）自己验活、自己投递。 */
export async function resolveQueueUrl(cfg, item) {
  const s = item || {};
  const src = str(s.source) || guessSourceOfItem(s);
  try {
    /* 4.0.38（用户口径 2026-12-21）：整单改成「用到才取链」后，汽水也必须能从队列条目
       现取链 —— 以前这里只认 QQ/酷狗/网易云，汽水是靠 playAll 逐首预取链才放得出来。 */
    if (src === 'qishui') {
      /* 4.0.41 闸1：队列补链也只认汽水形状（17~20 位），别家的数字 id 直接当没有。 */
      const id = str(s.id || s.qsId);
      if (!fits('qishui', id)) return '';
      const meta = await qishuiUrl(cfg, { id, name: str(s.title), artist: str(s.artist) });
      return meta && meta.ok && meta.url ? String(meta.url) : '';
    }
    if (src === 'qq') {
      const mid = str(s.songmid) || (fits('qq', str(s.id)) ? str(s.id) : '');
      if (!mid) return '';
      /* 4.0.0：队列补链同样要把「songmid 顶 mediaMid」的脏值挡掉，否则补出来还是 404。 */
      let mm = str(s.mediaMid);
      if (!mm || mm === mid) {
        try {
          const kw = `${str(s.title)} ${str(s.artist)}`.trim();
          const hit = kw ? await qqSearch(kw, { pagesize: 10, uin: cfg.qqUin, keyst: cfg.qqKeyst }) : null;
          const same = ((hit && hit.list) || []).find((x) => str(x.songmid) === mid
            && str(x.mediaMid) && str(x.mediaMid) !== mid);
          mm = same ? str(same.mediaMid) : '';
        } catch { mm = ''; }
      }
      const got = await qqVkey(cfg, mid, { mediaMid: mm || mid, tier: qqTierOf(cfg) });
      return got && got.ok && got.url ? String(got.url) : '';
    }
    if (src === 'kugou') {
      /* 4.0.41 闸1：hash 认 32 位十六进制，id 只认 8~10 位 MixSongID；
         队列里混进来的别家数字 id 一律当没有，交给按名字重搜。 */
      const g = sanitizeFor('kugou', { hash: s.hash, highHash: s.highHash, sqHash: s.sqHash, mixSongId: s.mixSongId, id: s.id });
      const song = {
        title: str(s.title), name: str(s.title), artist: str(s.artist),
        hash: g.hash, id: g.id, mixSongId: g.mixSongId,
        durationMs: Number(s.durationMs) || 0,
      };
      const meta = await kugouUrl(cfg, song, 10000, { tier: true, autoRefresh: true });
      return meta && meta.ok !== false && meta.url ? String(meta.url) : '';
    }
    if (src === 'netease') {
      const id = str(s.id);
      if (!fits('netease', id)) return '';
      const meta = await neteaseUrl(cfg, id);
      return meta && meta.ok && meta.url ? String(meta.url) : '';
    }
  } catch { /* 取不到就当没有，窗口那边会跳过这首 */ }
  return '';
}


