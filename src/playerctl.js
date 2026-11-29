/**
 * 控制层（0.1.37）—— 此刻页头部那一行按钮，按**当前选的播放器**落到不同地方。
 *
 *   netease-client → py/ncm.py（CDP 点播条，命令：toggle / play / pause / next / prev / vol N）
 *   kugou-client   → py/kugouctl.ps1（SMTC 控播 + Core Audio 按进程音量）
 *   mpv-*          → src/mpvio.js（命名管道的 set_property / seek / loadfile）
 *
 * 能力差别是硬事实，不是懒：
 *   · 客户端两档拿不到播放进度（SMTC 的 timeline 全 0；网易云页面里也没有可读的播放条）→ 不画进度条；
 *   · 酷狗没有播放列表接口 → 不画列表按钮；
 *   · MPV 全都是我们自己的，进度、拖动、队列都有。
 */
import { join } from 'node:path';
import { runProc, parseLastJson, PY_DIR, POWERSHELL } from './proc.js';
import { playerNeeds, playerMeta, playerCaps } from './playerpanel.js';
import * as mpvio from './mpvio.js';
// 0.1.39（测试3）：酷狗「下一首」先消耗插件小队列，队列空了才交给酷狗自己
import { playOnBackend } from './playerplay.js';
import { takeKugouQueue } from './kgqueue.js';

const str = (v) => String(v == null ? '' : v).trim();

/* 「这首是从哪认出来的」—— 用户要能一眼看到识别来源，不能只写个播放器名字。
   via 是给人看的中文短句，detected 是给代码/日志看的标记。 */
const VIA = {
  mpv: 'MPV 命名管道（无窗口播放器自己报的）',
  'smtc:kugou': 'Windows 系统媒体会话（酷狗）',
  'cdp:netease': '网易云调试端口 CDP 9229',
};
const VIA_EN = {
  mpv: 'MPV named pipe (own player)',
  'smtc:kugou': 'Windows SMTC session (Kugou)',
  'cdp:netease': 'NetEase CDP port 9229',
};
const viaOf = (d) => VIA[d] || (d ? d : '还没认出来');

/* 酷狗那条状态读一次要起 PowerShell（约 0.8~1.2 秒），面板 3 秒刷一次 —— 缓存 5 秒，
   两边同屏时至少有一边能命中。 */
const KG_TTL = 5000;
let kgCache = { at: 0, data: null };
let kgInflight = null;

function kgRun(action, volume) {
  const script = join(PY_DIR, 'kugouctl.ps1');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action];
  if (action === 'volume') args.push('-Volume', String(Math.round(Number(volume) || 0)));
  return runProc('kugou.ctl', { args });
}

async function kgCall(action, volume) {
  const r = await kgRun(action, volume);
  const j = r && !r.spawnError && !r.timedOut ? parseLastJson(r.out) : null;
  if (!j) {
    return {
      ok: false,
      error: r && r.timedOut ? '酷狗控制超时' : '酷狗控制没给结果（PowerShell 起不来？）',
      script: 'py/kugouctl.ps1',
    };
  }
  return j;
}

export async function kugouState({ fresh = false } = {}) {
  if (!fresh && kgCache.data && Date.now() - kgCache.at < KG_TTL) return kgCache.data;
  if (kgInflight) return kgInflight;
  kgInflight = kgCall('state').then((d) => {
    kgCache = { at: Date.now(), data: d };
    return d;
  }).finally(() => { kgInflight = null; });
  return kgInflight;
}

async function ncm(args) {
  const script = join(PY_DIR, 'ncm.py');
  const r = await runProc('netease.ncm', { args: [script, ...args], cdpPort: 9229 });
  return r;
}

/** 统一成面板要的形状：谁在控、能不能拖、现在放到哪。 */
export async function ctlState(cfg, nowIn) {
  const needs = playerNeeds(cfg);
  const meta = playerMeta(cfg);
  const caps = playerCaps(cfg);
  const base = {
    ok: true,
    backend: needs.id,
    label: meta.label,
    labelEn: meta.labelEn,
    source: needs.source,
    kind: needs.backend,
    caps,
    playing: false,
    title: '', artist: '',
    posSec: null, durSec: null,
    volume: null, muted: false,
    detected: '',
    via: '',
    viaEn: '',
    error: '',
  };

  if (needs.backend === 'mpv') {
    const s = await mpvio.status();
    if (!s) return { ...base, detected: 'mpv', via: VIA.mpv, viaEn: VIA_EN.mpv, error: mpvio.mpvExists() ? 'MPV 没在跑' : '本机还没有 mpv' };
    const cur = mpvio.current();
    return {
      ...base,
      ok: true,
      detected: 'mpv',
      via: VIA.mpv,
      viaEn: VIA_EN.mpv,
      playing: s.playing,
      title: s.title || (cur && cur.title) || '',
      artist: (cur && cur.artist) || '',
      posSec: caps.progress ? s.timePos : null,
      durSec: caps.progress ? s.duration : null,
      volume: Math.round(s.volume || 0),
    };
  }

  if (needs.source === 'kugou') {
    const k = await kugouState();
    const det = k && k.smtc ? 'smtc:kugou' : '';
    return {
      ...base,
      detected: det,
      via: viaOf(det),
      viaEn: det ? VIA_EN[det] : '',
      playing: Boolean(k && k.playing),
      title: str(k && k.title),
      artist: str(k && k.artist),
      posSec: k && Number(k.pos) >= 0 ? Number(k.pos) : null,
      durSec: k && Number(k.dur) > 0 ? Number(k.dur) : null,
      volume: k && Number(k.volume) >= 0 ? Number(k.volume) : null,
      muted: Boolean(k && k.muted),
      error: str(k && k.error),
    };
  }

  // 网易云客户端：复用 now 那份（不重复起进程）
  const now = nowIn || {};
  return {
    ...base,
    detected: 'cdp:netease',
    via: VIA['cdp:netease'],
    viaEn: VIA_EN['cdp:netease'],
    playing: now.playing === true,
    title: str(now.title),
    artist: str(now.artist),
    volume: null,          // ncm.py status 里才有，等真有需要再读（面板先不显示具体值）
  };
}

/**
 * 「现在到底是哪家在出声」—— 用户口径：此刻页要能看出正在放的那个窗口是哪个播放器。
 * 不依赖用户选的那个，三条路都探一遍（mpv 管道几十毫秒、酷狗 SMTC 走 5 秒缓存、网易云用现成的 now）。
 * 返回 [{ id, label, via, title }]，可能空、也可能不止一个（两个播放器同时响）。
 */
export async function ctlActual(cfg, nowIn) {
  const self = playerNeeds(cfg).id;
  const out = [];
  if (self !== 'mpv-netease' && self !== 'mpv-kugou') {
    try {
      const s = await mpvio.status();
      if (s && s.playing && s.title) out.push({ id: 'mpv', label: 'MPV', via: VIA.mpv, title: s.title });
    } catch { /* 管道不在就跳过 */ }
  }
  if (self !== 'kugou-client') {
    const k = await kugouState();
    if (k && k.smtc && k.playing) {
      out.push({ id: 'kugou-client', label: '酷狗客户端', via: VIA['smtc:kugou'], title: str(k.title) });
    }
  }
  if (self !== 'netease-client' && nowIn && nowIn.playing === true) {
    out.push({ id: 'netease-client', label: '网易云客户端', via: VIA['cdp:netease'], title: str(nowIn.title) });
  }
  return out;
}

/** 动作分发。action: toggle/play/pause/next/prev/volume/mute/seek */export async function ctlDo(cfg, action, a = {}) {
  const needs = playerNeeds(cfg);
  const act = str(action).toLowerCase();

  if (needs.backend === 'mpv') {
    switch (act) {
      case 'toggle': return mpvio.toggle();
      case 'play': return mpvio.setPause(false);
      case 'pause': return mpvio.setPause(true);
      case 'next': return mpvio.next();
      case 'prev': return mpvio.prev();
      case 'volume': return mpvio.setVolume(a.volume);
      case 'seek': return mpvio.seekTo(a.sec);
      case 'stop': return mpvio.stop();
      default: return { ok: false, error: `MPV 不知道怎么执行「${act}」` };
    }
  }

  if (needs.source === 'kugou') {
    // 0.1.39（测试3）：队列里有下一首就优先放它；没有才走酷狗自己的「下一首」
    if (act === 'next') {
      const q = takeKugouQueue();
      if (q) {
        /* 0.1.40：队列里的歌也可能带着 AI 给的 alt（「浮游志」/「蜉蝣志」），
           按 name → alt 依次试，别因为错名把排队这首丢掉。 */
        const names = [q.name];
        for (const a of (q.alt || [])) {
          let cand = String(a || '').trim();
          if (cand && q.artist && cand.toLowerCase().endsWith(q.artist.toLowerCase())) {
            cand = cand.slice(0, cand.length - q.artist.length).trim();
          }
          if (cand && !names.includes(cand)) names.push(cand);
        }
        let r = null;
        for (const nm of names) {
          r = await playOnBackend(cfg, { ...q, name: nm }, q.by || 'user', 'kugou-client');
          if (r && r.ok) break;
        }
        kgCache = { at: 0, data: null };
        return { ok: !!r && r.ok === true, error: (r && r.ok) ? '' : String((r && (r.message || r.reason)) || '队列这首没放成'), title: (r && r.title) || '', message: (r && r.message) || '' };
      }
    }
    switch (act) {
      case 'toggle': case 'play': case 'pause': case 'next': case 'prev': case 'mute': {
        const r = await kgCall(act);
        kgCache = { at: 0, data: null };
        return r;
      }
      case 'volume': {
        const r = await kgCall('volume', a.volume);
        kgCache = { at: 0, data: null };
        return r;
      }
      default: return { ok: false, error: `酷狗客户端不知道怎么执行「${act}」` };
    }
  }

  // 网易云客户端
  const cmdMap = { toggle: 'toggle', play: 'play', pause: 'pause', next: 'next', prev: 'prev' };
  if (cmdMap[act]) {
    const r = await ncm([cmdMap[act]]);
    const j = parseLastJson(r.out);
    return j || { ok: Boolean(r && r.code === 0), error: r && r.timedOut ? '读客户端超时' : '' };
  }
  if (act === 'volume') {
    const r = await ncm(['vol', String(Math.round(Number(a.volume) || 0))]);
    const j = parseLastJson(r.out);
    return j || { ok: Boolean(r && r.code === 0), error: r && r.timedOut ? '读客户端超时' : '' };
  }
  return { ok: false, error: `网易云客户端不知道怎么执行「${act}」` };
}

/** 面板那句「这首是谁在控」的文案（调试/自检用，前端用 ctlState 里的 label）。 */
export function ctlLabel(cfg) {
  const m = playerMeta(cfg);
  return { id: m.id, label: m.label, labelEn: m.labelEn, source: m.source, backend: m.backend };
}
