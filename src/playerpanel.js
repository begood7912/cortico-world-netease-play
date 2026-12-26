/**
 * 「播放器」卡的后端（0.1.36，0.1.37 起按音源分家）。
 *
 * 这张卡解决一个以前没法表达的问题：**歌从哪儿来、用谁放**。
 * 四种落法（以后加 QQ 音乐之类，就往 PLAYERS 里再塞一条）：
 *   netease-client  网易云客户端      源=网易云，后端=客户端（CDP 控）
 *   kugou-client    酷狗客户端        源=酷狗，  后端=客户端（kugou:// 点歌 + SMTC 控）
 *   mpv-netease     MPV·网易云        源=网易云，后端=mpv（outer/url 取链 → 后台播放）
 *   mpv-kugou       MPV·酷狗          源=酷狗，  后端=mpv（songinfo 取链 → 后台播放）
 *
 * 0.1.37（用户口径）：**换了音源，榜单要跟着换，而且取歌地一起换** ——
 *   · 网易云那套榜存在 `chainCharts`（65 个榜，目录在 charts.js）
 *   · 酷狗那套榜存在 `chainChartsKg`（56 个榜，目录在 kugoucharts.js）
 * 两套各存各的，切来切去都记得住：用户原话「以前的那个设置要保留下来，
 * 只是不能不用它，但是要保留下来」。
 *
 * 「从哪几个榜里挑歌」原来在设置页的接力点歌卡里，0.1.36 按用户口径搬到这里。
 */
import { chartOptions, MAX_CHARTS, parseChartIds, chartNames, joinChartIds } from './charts.js';
import { kugouChartOptions, kugouParseIds, kugouChartNames, kugouJoinIds, KUGOUS_MAX } from './kugoucharts.js';
import { qqChartOptions, qqParseIds, qqChartNames, qqJoinIds, QQ_MAX } from './qqcharts.js';
import { qishuiChartOptions, qishuiChartIds, qishuiChartNames, QISHUI_CHARTS, clientPresent as qishuiClientPresent } from './qishui.js';
import { chartCatalogCached } from './chartcat.js';
import { QQ_TIERS, qqTierOf } from './qqpanel.js';
import { qqExe } from './qqclient.js';
import { existsSync } from 'node:fs';
import { kugouToken, mpvExe } from './kugoupanel.js';
import { NETEASE_TIERS, neteaseTierOf } from './neteasepanel.js';
import { clearKugouQueue } from './kgqueue.js';
import { dlDirOf, normDir, DL_DIR_DEFAULT } from './download.js';
import { setKeepAlive as setMpvKeepAlive, setLoudNorm as setMpvLoudNorm, applyLoudNormNow } from './mpvio.js';
/* 4.0.27（用户口径 2026-12-12）：歌单选择下面那个「全部向量化」的状态与触发。 */
import { vecWarmStatus } from './vecwarm.js';

/** #38：MPV 三档音质 —— 酷狗/网易云共用同一套档位；选中即写即生效，下一次取链按档走。 */
export const TIERS = NETEASE_TIERS;

/** 0.2.20：MPV 播放列表保留策略。
 *  clear = 每次点歌清空重来（旧行为）；keep = 往队尾加、不主动清；limit = 加但超过 N 首删最早的。 */
export const LIST_MODES = [
  { id: 'clear', label: '每次清空', labelEn: 'Clear each time' },
  { id: 'keep', label: '永久保留', labelEn: 'Keep forever' },
  { id: 'limit', label: '固定上限', labelEn: 'Fixed limit' },
];
export const LIST_LIMIT_DEFAULT = 20;
export const LIST_LIMIT_MIN = 1;
export const LIST_LIMIT_MAX = 500;

const listModeOk = (v) => LIST_MODES.some((m) => m.id === v);
export function listModeOf(cfg) {
  const v = str(cfg && cfg.mpvListMode);
  return listModeOk(v) ? v : 'clear';
}
export function listLimitOf(cfg) {
  const n = Math.round(Number(cfg && cfg.mpvListLimit));
  if (!Number.isFinite(n)) return LIST_LIMIT_DEFAULT;
  return Math.max(LIST_LIMIT_MIN, Math.min(LIST_LIMIT_MAX, n));
}

export const PLAYERS = [  {
    id: 'netease-client',
    label: '网易云客户端',
    labelEn: 'NetEase client',
    source: 'netease',
    backend: 'client',
    desc: '用网易云自己的客户端播，脚本通过 CDP 点歌。有窗口，能看进度、能自己调音量。',
    descEn: 'Play in the NetEase client itself, driven over CDP.',
  },
  {
    id: 'kugou-client',
    label: '酷狗客户端',
    labelEn: 'Kugou client',
    source: 'kugou',
    backend: 'client',
    desc: '用酷狗客户端播。点歌会弹窗口、会抢焦点；播放/暂停/上下首/音量走系统接口，不用点它。',
    descEn: 'Play in the Kugou client. Pointing a song pops its window.',
  },
  {
    id: 'qq-client',
    label: 'QQ 音乐',
    labelEn: 'QQ Music client',
    source: 'qq',
    backend: 'client',
    /* 0.2.79：实测结论写在这里，别让人以为漏了 CDP —— QQ 客户端没有可用调试端口，
       但命令行能把「播歌/暂停/上下首/跳进度」全做掉，且不抢焦点（~0.9 秒一条）。 */
    desc: '用 QQ 音乐播。点歌走它自己的命令行（/playbysongid），不弹窗、不抢焦点，一条约 0.9 秒；状态读系统媒体会话，音量走混音器。',
    descEn: 'Play in the QQ Music client via its command line (no window, no focus steal); state from SMTC, volume from the audio mixer.',
  },
  {
    id: 'qishui-client',
    label: '汽水客户端',
    labelEn: 'Qishui client',
    source: 'qishui',
    backend: 'client',
    desc: '让汽水客户端自己播。点歌会起播（会弹它的窗口、抢焦点）；暂停/切歌/拖进度/音量都能控制。',
    descEn: 'Play inside the Qishui client. Start needs a deeplink, but pause/skip/seek/volume are controllable.',
  },
  {
    id: 'mpv-netease',
    label: 'MPV · 网易云',
    labelEn: 'MPV · NetEase',
    source: 'netease',
    backend: 'mpv',
    desc: '从网易云取直链，交给 MPV 在后台放。零窗口、零抢焦点；有保存的会员登录态时能取 320k / 无损，没有就回退 128k。',
    descEn: 'Fetch the NetEase direct link and play it in a headless MPV. 320k/lossless when the local member cookie works.',
  },
  {
    id: 'mpv-kugou',
    label: 'MPV · 酷狗',
    labelEn: 'MPV · Kugou',
    source: 'kugou',
    backend: 'mpv',
    desc: '从酷狗取直链，交给 MPV 在后台放。零窗口、零抢焦点，音质有 320k / 无损；取链要账号凭证。',
    descEn: 'Fetch the Kugou direct link and play it in a headless MPV.',
  },
  {
    id: 'mpv-qq',
    label: 'MPV · QQ 音乐',
    labelEn: 'MPV · QQ Music',
    source: 'qq',
    backend: 'mpv',
    desc: '从 QQ 音乐取直链，交给 MPV 在后台放。零窗口、零抢焦点；会员期能取 320k / 无损，非会员只有 128k 整首或 60 秒试听。',
    descEn: 'Fetch the QQ Music direct link and play it in a headless MPV.',
  },
  {
    id: 'mpv-qishui',
    label: 'MPV · 汽水',
    labelEn: 'MPV · Qishui',
    source: 'qishui',
    backend: 'mpv',
    desc: '从汽水取链（客户端登录态 + 签名），spade 解密后交给 MPV 在后台放。零窗口；会员曲要汽水客户端保持登录。',
    descEn: 'Fetch the Qishui stream (client login + signature), decrypt locally and hand it to a headless MPV.',
  },
];

/** 没选过 = 沿用老行为（网易云客户端），升级的人不会突然变哑。 */
export const PLAYER_DEFAULT = 'netease-client';

const str = (v) => String(v == null ? '' : v).trim();

export function playerOf(cfg) {
  const v = str(cfg && cfg.playerBackend);
  return PLAYERS.some((p) => p.id === v) ? v : PLAYER_DEFAULT;
}

/** 当前选中的那一条（找不到就退回默认那条）。 */
export function playerMeta(cfg) {
  const id = playerOf(cfg);
  return PLAYERS.find((p) => p.id === id) || PLAYERS[0];
}

/** 当前落法要什么：源是哪家、后端是客户端还是 mpv。面板靠这几个字段决定哪些块变灰。 */
export function playerNeeds(cfg) {
  const m = playerMeta(cfg);
  return {
    id: m.id,
    source: m.source,
    backend: m.backend,
    needsKugou: m.source === 'kugou',
    needsNetease: m.source === 'netease',
    needsQq: m.source === 'qq',
    needsQishui: m.source === 'qishui',
    needsMpv: m.backend === 'mpv',
    needsNeteaseClient: m.backend === 'client' && m.source === 'netease',
    needsKugouClient: m.backend === 'client' && m.source === 'kugou',
    needsQqClient: m.backend === 'client' && m.source === 'qq',
    needsQishuiClient: m.backend === 'client' && m.source === 'qishui',
  };
}

/** 三个榜键：网易云那套 / 酷狗那套 / QQ 那套，各存一份，互不覆盖。 */
/* 4.0.30：汽水的音质档 —— 后端按 gear_des_key 里那一段挑流，'' = 自动取最好那档。 */
export const QISHUI_TIERS = [
  { id: 'auto', label: '自动（最好）', labelEn: 'Auto (best)' },
  { id: 'lossless', label: '无损 FLAC', labelEn: 'Lossless' },
  { id: 'hires', label: 'Hi-Res', labelEn: 'Hi-Res' },
  { id: 'spatial', label: '空间音频', labelEn: 'Spatial' },
  { id: 'highest', label: '最高 320k', labelEn: 'Highest' },
  { id: 'higher', label: '较高', labelEn: 'Higher' },
];
export const CHART_KEYS = { netease: 'chainCharts', kugou: 'chainChartsKg', qq: 'chainChartsQq', qishui: 'chainChartsQs' };

/** 当前音源用的那个榜键。 */
export function chartKeyFor(cfg) {
  const src = playerNeeds(cfg).source;
  if (src === 'kugou') return CHART_KEYS.kugou;
  if (src === 'qq') return CHART_KEYS.qq;
  if (src === 'qishui') return CHART_KEYS.qishui;
  return CHART_KEYS.netease;
}

/** 当前音源勾了哪几个榜（已经归整过、一定非空）。 */
export function chartIdsFor(cfg) {
  const src = playerNeeds(cfg).source;
  if (src === 'kugou') return kugouParseIds(cfg && cfg.chainChartsKg);
  if (src === 'qq') return qqParseIds(cfg && cfg.chainChartsQq);
  if (src === 'qishui') return qishuiChartIds(cfg && cfg.chainChartsQs);
  return parseChartIds(cfg && cfg.chainCharts);
}

/**
 * 4.0.23（用户口径 2026-12-09）：播放器卡的榜目录改读**后端排行榜那份缓存目录**
 * （chartcat，三源 149 个榜、主力榜置顶），不再每次调用现取、也不再用另抄一份的静态表。
 * 目录还没落盘过（第一次装、刚清过数据）才退回静态表；名字解析同理。
 */
function catalogGroupsOf(source) {
  const one = (chartCatalogCached() || []).find((s) => s.key === source) || null;
  const gs = (one && one.groups) || [];
  return gs.map((g) => ({
    key: g.key,
    label: g.label,
    labelEn: g.label,
    items: ((g.items || []).map((it) => ({ value: String(it.id), label: it.name }))),
  }));
}

function catalogNamesOf(source, ids) {
  const one = (chartCatalogCached() || []).find((s) => s.key === source) || null;
  const map = new Map();
  for (const g of ((one && one.groups) || [])) {
    for (const it of (g.items || [])) map.set(String(it.id), String(it.name || ''));
  }
  return ids.map((id) => map.get(String(id)) || '');
}

/** 当前音源的榜单目录（分组 + 每条的名字 + 已勾）。 */
export function chartCatalogFor(cfg) {
  const needs = playerNeeds(cfg);
  const ids = chartIdsFor(cfg);
  if (needs.source === 'kugou') {
    const cat = catalogGroupsOf('kugou');
    const nms = catalogNamesOf('kugou', ids);
    return {
      source: 'kugou',
      key: CHART_KEYS.kugou,
      title: '酷狗榜',
      max: KUGOUS_MAX,
      groups: cat.length ? cat : kugouChartOptions(),
      ids,
      names: nms.some(Boolean) ? nms : kugouChartNames(ids),
      joined: kugouJoinIds(ids),
      defaults: ['8888', '6666'],
    };
  }
  if (needs.source === 'qishui') {
    const cat = catalogGroupsOf('qishui');
    const nms = catalogNamesOf('qishui', ids);
    return {
      source: 'qishui',
      key: CHART_KEYS.qishui,
      title: '汽水榜',
      max: 4,
      groups: cat.length ? cat : qishuiChartOptions(),
      ids,
      names: nms.some(Boolean) ? nms : qishuiChartNames(ids),
      joined: ids.join(','),
      defaults: [QISHUI_CHARTS[0].id, QISHUI_CHARTS[1].id],
    };
  }
  if (needs.source === 'qq') {
    const cat = catalogGroupsOf('qq');
    const nms = catalogNamesOf('qq', ids);
    return {
      source: 'qq',
      key: CHART_KEYS.qq,
      title: 'QQ 音乐榜',
      max: QQ_MAX,
      groups: cat.length ? cat : qqChartOptions(),
      ids,
      names: nms.some(Boolean) ? nms : qqChartNames(ids),
      joined: qqJoinIds(ids),
      defaults: ['26', '62'],
    };
  }
  const cat = catalogGroupsOf('netease');
  const nms = catalogNamesOf('netease', ids);
  return {
    source: 'netease',
    key: CHART_KEYS.netease,
    title: '网易云榜',
    max: MAX_CHARTS,
    groups: cat.length ? cat : chartOptions(),
    ids,
    names: nms.some(Boolean) ? nms : chartNames(ids),
    joined: joinChartIds(ids),
    defaults: ['3778678', '19723756'],
  };
}

/** 控制条能做什么（面板按它决定哪些按钮画出来、能不能点）。 */
export function playerCaps(cfg) {
  const needs = playerNeeds(cfg);
  if (needs.backend === 'mpv') {
    return { playpause: true, next: true, prev: true, volume: true, mute: true, seek: true, progress: true, list: true, mode: true };
  }
  if (needs.source === 'kugou') {
    // 酷狗客户端：SMTC 能播/停/上下首；音量走混音器；拿不到进度、不能拖
    return { playpause: true, next: true, prev: true, volume: true, mute: true, seek: false, progress: false, list: false, mode: false };
  }
  if (needs.id === 'qishui-client') {
    /* 4.0.30（实测）：汽水客户端没有命令行，但系统媒体会话（SMTC）能暂停/继续、
       上下首、拖进度，进度也读得出来；音量/静音走按进程混音器。
       客户端没有插件自己的队列，列表与播放模式仍然置灰。 */
    return { playpause: true, next: true, prev: true, volume: true, mute: true, seek: true, progress: true, list: false, mode: false };
  }
  if (needs.id === 'qq-client') {
    /* 0.2.79（实测）：QQ 客户端 SMTC 有在走的进度（播放中 pos/end 都对），
       /seekto 能跳；上下首/暂停走 /playcontrol；音量走混音器。
       客户端没有插件自己的队列，列表与播放模式仍然置灰。 */
    return { playpause: true, next: true, prev: true, volume: true, mute: true, seek: true, progress: true, list: false, mode: false };
  }
  // 网易云客户端：ncm.py 全套命令，但进度条是客户端自己画的，面板这边不显示；
  // 客户端没有插件自己的 MPV 队列，播放列表/播放模式都置灰不可点。
  return { playpause: true, next: true, prev: true, volume: true, mute: false, seek: false, progress: false, list: false, mode: false };
}

/** 面板第一屏：四种落法 + 当前音源的榜单目录 + 已勾的榜 + 各块的可用性。 */
export function playerSnapshot(cfg) {
  const c = cfg || {};
  const needs = playerNeeds(c);
  const meta = playerMeta(c);
  const cat = chartCatalogFor(c);
  return {
    ok: true,
    backend: needs.id,
    meta: {
      id: meta.id, label: meta.label, labelEn: meta.labelEn,
      source: meta.source, backend: meta.backend,
      desc: meta.desc, descEn: meta.descEn,
    },
    needs,
    caps: playerCaps(c),
    players: PLAYERS.map((p) => ({
      id: p.id, label: p.label, labelEn: p.labelEn, desc: p.desc, descEn: p.descEn,
      source: p.source, backend: p.backend,
    })),
    charts: cat,
    /* #38：音质三档，只在 MPV 后端露出来（客户端那条不处理音质，不是灰掉是根本不显示）；
       0.2.48：MPV·网易云 也按同一套档位，各自存 neteaseTier / kugouTier。
       0.2.69：MPV·QQ 用它自己的四档（320 / 128 / 无损 / APE），存 qqTier。 */
    tier: needs.source === 'kugou'
      ? (TIERS.some((t) => t.id === c.kugouTier) ? c.kugouTier : '320')
      : needs.source === 'qq' ? qqTierOf(c)
        : needs.source === 'qishui' ? (QISHUI_TIERS.some((t) => t.id === c.qishuiTier) ? c.qishuiTier : 'auto')
          : neteaseTierOf(c),
    tiers: needs.source === 'qq'
      ? QQ_TIERS.map((t) => ({ id: t.value, label: t.label, labelEn: t.label }))
      : needs.source === 'qishui' ? QISHUI_TIERS.map((t) => ({ ...t }))
        : TIERS.map((t) => ({ ...t })),
    /* 0.2.20：MPV 播放列表保留策略；面板只在 MPV 后端显示这一行。 */
    list: {
      mode: listModeOf(c),
      limit: listLimitOf(c),
      modes: LIST_MODES.map((m) => ({ ...m })),
      min: LIST_LIMIT_MIN,
      max: LIST_LIMIT_MAX,
      defaultLimit: LIST_LIMIT_DEFAULT,
    },
    /* 3.0.20（用户口径）：MPV 是否常驻（不随宿主退出）。默认开。 */
    keepAlive: c.mpvKeepAlive !== false,
    /* 4.0.43（用户口径 2026-12-26）：播放时统一音量（响度均衡）—— 只对 MPV 四档生效。默认关。 */
    loudNorm: c.mpvLoudNorm === true,
    /* 3.0.6（用户口径）：「下载」存到哪 —— 默认 D:\陪听MP3，可改、可用系统对话框挑。 */
    dl: {
      dir: dlDirOf(c),
      defaultDir: DL_DIR_DEFAULT,
      exists: existsSync(dlDirOf(c)),
    },
    /* 这一页里其他卡要不要灰掉，全看这几个布尔 —— 前端不自己算规则。 */
    dim: {
      /* 0.2.65（用户口径）：**两张账号卡永远不变灰**。
         原话：「这个 MPV 那边选定变灰就没用了，那个取消，可以都填」。
         现在点歌会跨源（酷狗放不了自动用网易云、反之亦然），两边账号/token 都得能填，
         不能因为当前选了酷狗就把「网易云账号」锁死。 */
      kugouCard: false,
      neteaseCard: false,
      mpvBlock: !needs.needsMpv,
      /* 设置页「听歌设置」卡只对网易云客户端有效：歌单/加喜欢/重启客户端都走它 */
      listeningCard: !needs.needsNeteaseClient,
      /* 0.2.52（用户口径）：接力卡里「AI 推荐歌单」那一组也一样 ——
         它写的是网易云账号里的歌单，跟着客户端那条链路走，别的播放器选了也白选。
         只灰这三个框，不灰整张接力卡（接力本身、来源、播报、此刻设置都还有用）。 */
      chainPlaylistGroup: !needs.needsNeteaseClient,
    },
    ready: {
      kugouToken: Boolean(kugouToken(c)),
      mpv: existsSync(mpvExe()),
      /* 0.2.80：QQ 客户端档要能提前知道「这台机器上装没装、路径对不对」，
         免得切过去点歌才发现。这里只查 exe 在不在，不管有没有在跑/登录（那两样点歌时才验）。 */
      qqClient: Boolean(qqExe(c)),
      /* 4.0.30：汽水客户端在不在（签名与登录态都靠它） */
      qishuiClient: Boolean(qishuiClientPresent()),
    },
    /* 4.0.27（用户口径 2026-12-12）：歌单选择下面那一行「全部向量化」的状态。
       轻量读：只看向量库文件大小 + 上次任务汇总，不解析 44MB 的 jsonl。 */
    vec: vecWarmStatus(c),
  };
}

function persist(ctx, cfg, patch) {
  const p = ctx && typeof ctx.persist === 'function' ? ctx.persist : null;
  if (p) { p(patch); Object.assign(cfg || {}, patch); return true; }
  Object.assign(cfg || {}, patch);
  return false;
}

/** 换播放器。只记一个 id，不碰别的配置（两套榜单都原样留着）。 */
export function playerSet(ctx, cfg, a) {
  const listMode = str(a && a.listMode);
  if (listMode) {
    if (!listModeOk(listMode)) return { ...playerSnapshot(cfg), ok: false, error: `不认识的列表保留方式：${listMode}` };
    persist(ctx, cfg, { mpvListMode: listMode });
    return { ok: true, saved: true, ...playerSnapshot(cfg) };
  }
  if (a && a.listLimit != null) {
    const n = Math.round(Number(a.listLimit));
    if (!Number.isFinite(n)) return { ...playerSnapshot(cfg), ok: false, error: '列表上限要填一个整数' };
    const clamped = Math.max(LIST_LIMIT_MIN, Math.min(LIST_LIMIT_MAX, n));
    persist(ctx, cfg, { mpvListLimit: clamped });
    return { ok: true, saved: true, ...playerSnapshot(cfg) };
  }
  /* 3.0.20（用户口径）：MPV 常驻开关。勾上 = 宿主退出不带走 MPV；去掉 = 随宿主动作。
     保存后立刻把新口径交给 mpvio（空闲自杀那层也按它走），不用等下次启动。 */
  if (a && a.keepAlive != null) {
    const on = a.keepAlive === true || a.keepAlive === 'true' || a.keepAlive === 1;
    persist(ctx, cfg, { mpvKeepAlive: on });
    setMpvKeepAlive(on);
    return { ok: true, saved: true, ...playerSnapshot(cfg) };
  }
  /* 4.0.43（用户口径 2026-12-26）：响度均衡开关。存一次配置，并把新口径立刻交给 mpvio ——
     正在放的那只 mpv 走 `af` 属性当场换滤镜，没在跑的下次起播按 `--af=` 带上。 */
  if (a && a.loudNorm != null) {
    const on = a.loudNorm === true || a.loudNorm === 'true' || a.loudNorm === 1;
    persist(ctx, cfg, { mpvLoudNorm: on });
    setMpvLoudNorm(on);
    void applyLoudNormNow();
    return { ok: true, saved: true, ...playerSnapshot(cfg) };
  }
  /* 3.0.6（用户口径）：「下载」存到哪。只用绝对路径（D:\陪听MP3 / \\NAS\share），
     空字符串等于回到默认；不检查目录存不存在（网络盘可能还没挂）。 */
  if (a && a.dlDir != null) {
    const raw = normDir(a.dlDir);
    if (raw && !/^[a-zA-Z]:\\|^\\\\/.test(raw)) {
      return { ...playerSnapshot(cfg), ok: false, error: '要填绝对路径，例如 D:\\陪听MP3' };
    }
    persist(ctx, cfg, { dlDir: raw || DL_DIR_DEFAULT });
    return { ok: true, saved: true, ...playerSnapshot(cfg) };
  }
  const tier = str(a && a.tier);
  if (tier) {    const needs = playerNeeds(cfg);
    const list = needs.source === 'qq' ? QQ_TIERS.map((t) => t.value) : needs.source === 'qishui' ? QISHUI_TIERS.map((t) => t.id) : TIERS.map((t) => t.id);
    if (!list.includes(tier)) return { ...playerSnapshot(cfg), ok: false, error: `不认识的音质档：${tier}` };
    if (needs.backend !== 'mpv') return { ...playerSnapshot(cfg), ok: false, error: '只有 MPV 后端才有音质档' };
    const key = needs.source === 'kugou' ? 'kugouTier' : needs.source === 'qq' ? 'qqTier' : needs.source === 'qishui' ? 'qishuiTier' : 'neteaseTier';
    persist(ctx, cfg, { [key]: tier });
    return { ok: true, saved: true, ...playerSnapshot(cfg) };
  }
  const id = str(a && a.backend);
  if (!PLAYERS.some((p) => p.id === id)) {
    /* 展开顺序：先铺快照，再盖 ok/error —— 反了会被快照里的 ok:true 盖掉（自测抓到的）。 */
    return { ...playerSnapshot(cfg), ok: false, error: `不认识的播放器：${id || '(空)'}` };
  }
  persist(ctx, cfg, { playerBackend: id });
  // 0.1.39（测试3）：换后端就清掉酷狗小队列，别让上一程的歌突然插进来
  clearKugouQueue();
  return { ok: true, saved: true, ...playerSnapshot(cfg) };
}

/**
 * 写榜单勾选（从「播放器」卡调）。
 *
 * **写到当前音源对应的那个键**：选网易云时改 chainCharts，选酷狗时改 chainChartsKg。
 * 另一套一点不动 —— 用户口径「切换以后旧的设置要保留下来」。
 *
 * 全不勾 = 回到该音源的默认两个榜，最多各自的上限，顺序按目录排一遍。
 */
export function playerSetCharts(ctx, cfg, a) {
  const needs = playerNeeds(cfg);
  const raw = a && a.ids;
  const list = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[,，、\s]+/);
  const max = needs.source === 'kugou' ? KUGOUS_MAX : needs.source === 'qq' ? QQ_MAX : needs.source === 'qishui' ? 4 : MAX_CHARTS;
  const picked = [];
  for (const one of list) {
    const id = str(one);
    if (!id || picked.includes(id)) continue;
    picked.push(id);
    if (picked.length >= max) break;
  }
  const patch = needs.source === 'kugou'
    ? { [CHART_KEYS.kugou]: kugouJoinIds(picked.join(',')) }
    : needs.source === 'qq'
      ? { [CHART_KEYS.qq]: qqJoinIds(picked.join(',')) }
      : needs.source === 'qishui'
        ? { [CHART_KEYS.qishui]: picked.join(',') }
        : { [CHART_KEYS.netease]: joinChartIds(picked.join(',')) };
  persist(ctx, cfg, patch);
  return { ok: true, saved: true, ...playerSnapshot(cfg) };
}



