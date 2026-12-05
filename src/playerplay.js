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
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { detachOpts } from './detach.js';
import { launchRecent, noteLaunch } from './launchgate.js';
import { neteaseUrl, neteaseResolve, kugouUrl, kugouClientUrl, altAcross, tierLadder, softPair, rankCandidate } from './playlink.js';
import { qqSearch, qqVkey, qqTierOf } from './qqpanel.js';
import { rememberAlt, rememberBad, altLabel } from './songalts.js';
import { resolveIdentity } from './identity.js';
import { fillTrackDuration, getTrack } from './trackdb.js';
import * as mpvio from './mpvio.js';
import { markIdleAnswered } from './idle.js';
import { clearQuiet } from './quiet.js';
import { recordPick } from './fastplay.js';
import { schedulePlayVerify } from './playerctl.js';
import { logPlay } from './play.js';
import { sourceOfBackend, deriveSong, readinessOf, readinessFor, stripPreviewTitle } from './playspec.js';
import { qqPlaySongid, qqExe } from './qqclient.js';
import { songidOf, rememberMid } from './qqid.js';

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

const KUGOU_EXE_CANDIDATES = [
  'D:\\Program Files\\KuGou\\KGMusic\\KuGou.exe',
  'C:\\Program Files\\KuGou\\KGMusic\\KuGou.exe',
  'C:\\Program Files (x86)\\KuGou\\KGMusic\\KuGou.exe',
  'D:\\Program Files (x86)\\KuGou\\KGMusic\\KuGou.exe',
];

/**
 * 找酷狗主程序。用户可以自己在配置里填 `kugouExe`（文件或目录都行）；
 * 没填就按本机常见安装位置找。返回空串表示没找到。
 */
function resolveKugouExe(c) {
  const raw = str(c && c.kugouExe);
  if (raw) {
    const file = /\.exe$/i.test(raw) ? raw : `${raw.replace(/[\\/]+$/, '')}\\KuGou.exe`;
    if (existsSync(file)) return file;
  }
  for (const p of KUGOU_EXE_CANDIDATES) if (existsSync(p)) return p;
  return '';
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
 * 播一首。`s` 形状：{ name|title, artist, id, hash, albumId }。
 * 返回跟 playSong 同一套 {ok, message, title, artist, reason, ms}。
 */
export async function playOnce(cfg, s, by, backendId, opts = {}) {
  const t0 = Date.now();
  const c = cfg || {};
  const enqueue = opts.enqueue === true;
  /* 0.2.84（用户口径）：只有面板「点时长格」传 true —— 降档降到底也不放 60 秒试听片段。
     点歌名、AI 点歌都不传，仍旧「该试听就试听」。 */
  const fullOnly = opts.fullOnly === true;
  /* 4.0.0（用户口径 2026-12-05）：「页面上的点歌都是固定记录，有明确的 ID，
     播放控制不该在这里生效，只按当前传入的 ID 确定」—— 前端从搜索页/记忆页/此刻页/
     队列点歌时带 `direct: true`，这里就一条：**按 ID 放到底**，缺 ID 就直说缺，
     绝不再拿歌名+歌手去搜一版回来（那套「版本对不上就回候选」只留给 AI 报名字）。 */
  const direct = s.direct === true || opts.direct === true;
  const wantDur = s.needDuration === true;
  /* 0.2.20：MPV 队列保留策略随每次播放传下去，mpvio 不直接读配置。 */
  const listOpts = {
    listMode: str(c.mpvListMode) || 'clear',
    listLimit: Number(c.mpvListLimit) || 20,
  };
  const title = str(s.title || s.name);
  /* 0.2.73：「开头」统一判断 —— 这一家点成一首歌要哪几个键，只问 playspec，不在这里各写一遍。
     deriveSong 认两种形状：扁平字段（老调用方），以及快照里附的 `carry` 层（新前端）；
     合并时空串不会冲掉真值，所以 `{...carry, songId}` 这种混着传也对。
     它顺手补的全是「推得出来的」：32 位 hex 的 id 当酷狗 hash、QQ 的 media_mid 缺了先用 songmid 顶。 */
  const backendSource = sourceOfBackend(backendId);
  const carried = deriveSong(s, backendSource);
  // 键缺不缺只影响「要不要多搜一次」，不影响播放；记一笔日志，事后能对账为什么慢。
  // 0.2.79：按**后端**判 —— QQ 音乐只要 songid，别拿 mpv 的 songmid 口径误报。
  const keys = readinessFor(backendId, s);
  if (!keys.ok) logPlay({ ev: 'keys', backend: backendId, title, missing: keys.missing.join(','), via: 'search' });
  let artist = str(carried.artist);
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
  const song = { name: title, artist, id, hash, highHash, sqHash, albumId, mixSongId };

  if (!title) return { ok: false, message: '没给歌名' };

  const finish = (r) => {
    const out = {
      ok: r.ok === true,
      title: r.title || title,
      artist: r.artist || artist,
      reason: r.reason || '',
      message: r.message || (r.ok ? `正在放：${r.title || title}` : (r.error || '没放成')),
      ms: Date.now() - t0,
      backend: backendId,
      /* 0.2.62：失败时如果另一个音源能放，就把「换源」这条路一起带回去 ——
         前端把它画成提示框上的一个按钮，点一下就走 MPV 播，不用等客户端。 */
      ...(r.alt ? { alt: r.alt, altLabel: r.altLabel || altLabel(r.alt), altState: str(r.altState) } : {}),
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
    const durMs = Number(r.durationMs) || 0;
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
      /* 4.0.0：账本记干净歌名 —— 试听片段会带「（试听 60 秒）」后缀，那是给人看的，
         记进账本就是一条永远对不上的名字。 */
      const bookTitle = stripPreviewTitle(out.title) || out.title;
      if (by === 'user' || by === undefined) {
        // #30/#37/#40：记账带音源 + 各家专用 id（酷狗 MixSongID，网易云 songId）
        try { recordPick({ songId: pickedId, name: bookTitle, artist: out.artist, client: backendId }); } catch { /* 记账失败不影响播放 */ }
      }
      /* 4.0.0（用户口径）：「歌曲播放之后要补查一次，放的不对就重新核对歌名，防止数据库污染」。
         点歌那一刻账本记的是「请求的那条」，实际放出来的是不是同一首、歌名对不对，
         只有放起来之后才知道 —— 4.0.0 起改成轮询等到目标真起播再核对（见 playerctl.js）。 */
      if (direct) {
        schedulePlayVerify(c, backendId, {
          title: bookTitle,
          artist: out.artist,
          id: pickedId,
          hash: hash || highHash || sqHash,
          songmid: str(r.songmid) || str(carried.songmid),
          mixSongId: mixSongId || str(r.mixSongId),
          source: backendSource,
          client: backendId,
          preview: r.preview === true,
        });
      }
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
      /* direct：这条记录里没有 hash 就是没有 —— 不拿歌名去搜一版顶上。 */
      if (!h && direct) {
        return finish({ ok: false, error: `这一版没有酷狗 hash，放不了：${title}`, durationMs: 0, durationSource: 'kugou' });
      }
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
        return finish({ ok: false, error: '搜不到这首歌的 hash，酷狗放不了', candidates: meta && meta.candidates, durationMs: dm, durationSource: 'kugou' });
      }
      const exe = resolveKugouExe(c);
      const dm = wantDur
        ? await fillTrackDuration(c, {
          source: 'kugou', id: mid, hash: h, title: nm, artist: ar, albumId: str(meta && meta.albumId), durationMs: Number(meta && meta.durationMs) || 0,
        }, 5000)
        : 0;
      if (!exe) return finish({ ok: false, error: '找不到酷狗客户端 KuGou.exe（配置里可填 kugouExe，或确认装在 D:\\Program Files\\KuGou\\KGMusic）', durationMs: dm, durationSource: 'kugou' });
      const url = kugouClientUrl({ hash: h, name: nm, artist: ar });
      const r = await openKugou(exe, url);
      if (!r.ok) return finish({ ok: false, error: r.error, durationMs: dm, durationSource: 'kugou' });
      // sid 必须是酷狗自己的 MixSongID；拿不到就退 hash，绝不能把网易云数字 id 记成酷狗 id
      return finish({ ok: true, title: nm, artist: ar, message: `已经交给酷狗：${nm}`, sid: mid || h, pick, durationMs: dm, durationSource: 'kugou' });
    }

    if (backendId === 'mpv-kugou') {
      /* 0.2.83（用户口径）：能显示出时长 = 以前在这家放整首过；现在放不了就一级一级往下试，
         试到最后（含只给试听片段）都放不成整首，才认失败并说明「VIP 到期只能试听」。 */
      const kgTiers = tierLadder(['sq', '320', '128'], str(c.kugouTier) || '320');
      /* direct：这条记录三档 hash 一个都没有 —— 直接说缺 ID，别拿歌名去搜一版顶上。 */
      if (direct && !hash && !highHash && !sqHash) {
        return finish({ ok: false, error: `这一版没有酷狗 hash，放不了：${title}`, durationMs: 0, durationSource: 'kugou' });
      }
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
        if (!fullOnly && (st === 'paid' || st === 'unavailable' || st === 'need-vip')) {
          try { alt = await altAcross(c, 'kugou', title, artist); } catch { alt = null; }
          try { rememberBad('kugou', title, artist, st); } catch { /* 记不上不影响这次提示 */ }
        }
        const whyKg = st === 'paid' ? `《${title}》酷狗要单独购买 · 会员不含`
          : st === 'need-vip' ? `《${title}》酷狗 VIP 到期，只能试听 60 秒`
            : `酷狗没有《${title}》的可播资源`;
        /* 0.2.84：strict（点时长格）没有按钮可给，但仍要说清是人话原因。 */
        const shortNote = alt ? whyKg : (fullOnly ? whyKg : '');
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
      /* direct：记录里没有能用的 QQ songid —— 说清缺 ID，不按歌名去搜一版。 */
      if (direct && !/^\d{4,}$/.test(sid)) {
        return finish({ ok: false, error: `这一版没有 QQ 的 songid，放不了：${title}`, durationMs: 0, durationSource: 'qq' });
      }
      if (!/^\d{4,}$/.test(sid)) {
        const hit = await qqSearch(`${title} ${artist}`.trim(), { pagesize: 10, uin: c.qqUin, keyst: c.qqKeyst });
        const list = (hit && hit.list) || [];
        // 0.3.0：底名 + 歌手对得上即可选；版本词只影响排序（Live/伴奏不再一票否决）。
        const cands = list.filter((x) => softPair(x.name, x.singer, title, artist));
        const best = cands.slice().sort((a, b) => rankCandidate(b, title) - rankCandidate(a, title))[0];
        if (!best) {
          const dm0 = wantDur
            ? await fillTrackDuration(c, { source: 'qq', title, artist }, 5000)
            : 0;
          return finish({
            ok: false,
            error: `QQ 音乐没有完全对得上的版本：《${title}》${artist ? ` / ${artist}` : ''}`,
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
        return finish({ ok: false, error: '找不到 QQMusic.exe（设置里可填 QQ 音乐路径，或确认装在 Tencent\\QQMusic）', durationMs: dm, durationSource: 'qq' });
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
      let mid = str(carried.songmid);
      let mediaMid = str(carried.mediaMid);
      let nm = title;
      let ar = artist;
      let pick = null;
      let durMs0 = Number(s.durMs) || 0;
      // 裸传的 id 若是 songmid 形态（字母数字混排、非纯数字）也认
      if (!mid && /^[0-9A-Za-z]{10,16}$/.test(id) && !/^\d+$/.test(id)) mid = id;
      /* direct：这一条记录没有 songmid —— 报缺 ID，不按歌名搜一版。 */
      if (direct && !mid) {
        return finish({ ok: false, error: `这一版没有 QQ 的 songmid，放不了：${title}`, durationMs: durMs0, durationSource: 'qq' });
      }
      if (!mid) {
        const hit = await qqSearch(`${title} ${artist}`.trim(), { pagesize: 10, uin: c.qqUin, keyst: c.qqKeyst });
        const list = (hit && hit.list) || [];
        if (!list.length) {
          return finish({ ok: false, error: `QQ 音乐搜不到《${title}》`, durationMs: durMs0, durationSource: 'qq' });
        }
        /* 0.2.85（用户口径）：歌名、歌手都要对上 —— 以前同歌手命中就给 6 分、过 4 分线就放，
           实测点《雪霁天光》放成了同一歌手的《重写宇宙》。宁可报候选，也不许换一首歌。 */
        /* 0.3.0（用户口径）：底名相同 + 歌手对得上就算这一首，版本不同只在排序上吃亏；
           有多版时按 rankCandidate（版本吻合 > 字面一致 > 时长）取一条。 */
        const cands = list.filter((x) => softPair(x.name, x.singer, title, artist));
        if (!cands.length) {
          return finish({
            ok: false,
            error: `QQ 音乐没有完全对得上的版本：《${title}》${artist ? ` / ${artist}` : ''}`,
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
      const got = await qqVkey(c, mid, { mediaMid: mediaMid || mid, tier: qqTierOf(c) });
      /* 4.0.0（用户口径）：QQ 票据失效 / 只给试听时，不要只丢一句错误就算完 ——
         把 needLogin 带上去，让面板出文字提示 + 语音提醒（不再主动弹浏览器）。 */
      const qqNeedLogin = Boolean(got && got.needLogin);
      /* 0.2.83（用户口径）：qqVkey 自己就会「要的档 → 128k → 试听档」往下掉；
         掉到试听档说明会员/版权只管这 60 秒 —— 那就别真放，只回一句，让上层去跨源或提示。 */
      if (got.ok && got.preview && fullOnly) {
        /* 0.3.x：qqVkey 落到试听档时会先核会员 —— vip.ok && expired 才是真到期；
           否则是票据（qm_keyst）没被服务端认，文案要说对，别一律甩「VIP 到期」。 */
        const vip = (got.recheck && got.recheck.vip) || {};
        const expired = Boolean(vip.ok && vip.expired);
        const txt = expired
          ? `《${title}》QQ 音乐 VIP 已到期，只能试听 60 秒`
          : `《${title}》QQ 音乐只给到 60 秒试听（登录票据没被认，重新登录一次再试）`;
        return finish({
          ok: false,
          error: txt,
          message: txt,
          pick,
          durationMs: durMs0,
          durationSource: 'qq',
          state: 'need-vip',
          vipExpired: expired,
          needLogin: qqNeedLogin && !expired,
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
        needLogin: qqNeedLogin && Boolean(got.preview),
      });
    }

    if (backendId === 'mpv-netease') {
      // #41：ID 属于别家（带了 hash / MixSongID）就丢掉，按歌名+歌手搜；只有数字 id 才走快路径
      // 0.2.51：光看「有没有带 hash/MixSongID」不够 —— 只传了一个裸 id 时也要用曲库验一下它是谁的
      /* direct：页面上点的就是网易云那一条，id 就是答案 —— 别因为携带了别家 hash 就丢掉它去搜。
         其余（AI 报名字）沿用老判据：带了别家 ID 或 id 不可信，就按歌名+歌手搜。 */
      const foreign = direct ? !/^\d{4,}$/.test(str(id)) : (hash || mixSongId || !neteaseIdTrusted(id));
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
      /* direct 且没有可用的网易云 id —— 说清缺 ID，别拿歌名搜一版。 */
      if (direct && !/^\d{4,}$/.test(str(sid))) {
        return finish({ ok: false, error: `这一版没有网易云 id，放不了：${title}`, durationMs: 0, durationSource: 'netease' });
      }
      if (!sid) {
        const hit = await neteaseResolve({ name: title, artist }, 8000);
        if (!hit.ok) {
          const dm = wantDur
            ? await fillTrackDuration(c, { source: 'netease', id: durId, hash: '', title, artist }, 5000)
            : 0;
          return finish({ ok: false, error: hit.error || '搜不到这首歌', candidates: hit.candidates, durationMs: dm, durationSource: 'netease' });
        }
        sid = hit.id;
      }

      let meta = await neteaseUrl(c, sid);
      let nm = str(got.name) || title;
      let ar2 = str(got.artist) || artist;
      let durMs = Number(got.duration) > 0 ? Number(got.duration) * 1000 : 0;
      // 0.2.51（用户口径）：取链失败 → 用「已经确定的歌名+歌手」重查一次 id 再试一次。
      // 名字带 (Live) 就必须搜到 (Live)，版本不同不算命中；重查还是失败就如实报错，绝不拿别的版本顶。
      if (!meta.ok) {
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
        if (!fullOnly) {
          try { alt = await altAcross(c, 'netease', title, artist); } catch { alt = null; }
        }
        try { rememberBad('netease', title, artist, 'unavailable'); } catch { /* 记不上不影响提示 */ }
        const raw = String(meta.error || '');
        const why = /vip|会员|付费|code=200/i.test(raw) ? (fullOnly ? '网易云 VIP 到期，只能试听 60 秒' : '网易云要 VIP')
          : /版权|copyright/i.test(raw) ? '网易云没这首歌的版权'
            : '网易云取不到直链';
        return finish({
          ok: false, error: meta.error || '取不到网易云直链', sid,
          message: alt ? `《${title}》${why} · 酷狗有这一版` : (fullOnly ? `《${title}》${why}` : ''),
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

const SRC_CN = { kugou: '酷狗', netease: '网易云', qq: 'QQ 音乐' };

/** 跨源候选：当前这档放不了时，去哪几家找（0.2.81 起并行搜，按这个顺序取第一个命中的）。 */
const ALT_KINDS = {
  'mpv-netease': ['kugou'],
  'mpv-kugou': ['netease'],
  'mpv-qq': ['netease', 'kugou'],
};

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
  const cross = opts.crossSource === true;
  const nm0 = String((s && (s.title || s.name)) || '');
  const ar0 = String((s && s.artist) || '');
  const others = cross ? (ALT_KINDS[backendId] || []) : [];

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
  if (!cross) return out;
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
  if (!alt) return out;

  const other = alt.kind === 'kugou' ? 'mpv-kugou' : 'mpv-netease';
  if (other === backendId) return out;   // 同一档就不要再绕一圈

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
  if (!r2 || !r2.ok) return out;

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
  const head = base || `《${out.title || (s && (s.title || s.name)) || ''}》${from}没有对得上的版本`;
  return {
    ...r2,
    message: `${head} · 已用${to}放${base ? '' : `（${vip}）`}`,
    switchedFrom: backendId,
    switchedTo: other,
  };
}
/* 3.0.20（用户口径）：给 MPV 的播放窗口按「队列条目」重取一条可用的直链。
   只负责取链，不播放、不入队 —— 窗口那边（mpvio 的 ensureNext / 事件里的重试）自己验活、自己投递。 */
export async function resolveQueueUrl(cfg, item) {
  const src = String((item && item.source) || '');
  const s = item || {};
  try {
    if (src === 'qq') {
      const mid = str(s.songmid) || str(s.id);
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
      const song = {
        title: str(s.title), name: str(s.title), artist: str(s.artist),
        hash: str(s.hash), id: str(s.id), mixSongId: str(s.mixSongId) || str(s.id),
        durationMs: Number(s.durationMs) || 0,
      };
      const meta = await kugouUrl(cfg, song, 10000, { tier: true, autoRefresh: true });
      return meta && meta.ok !== false && meta.url ? String(meta.url) : '';
    }
    if (src === 'netease') {
      const id = str(s.id);
      if (!id) return '';
      const meta = await neteaseUrl(cfg, id);
      return meta && meta.ok && meta.url ? String(meta.url) : '';
    }
  } catch { /* 取不到就当没有，窗口那边会跳过这首 */ }
  return '';
}
