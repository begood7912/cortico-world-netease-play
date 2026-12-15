/**
 * 点歌字段契约（0.2.73）—— 「这一家要凭哪几个字段才点得成一首歌」，只写在这一处。
 *
 * 为什么单独一个模块：以前「开头」判断散在四个地方各写一遍 ——
 *   · `playerplay.js` 开头：猜 id 形态、猜 hash、猜 MixSongID；
 *   · `webui/panel.js` 的 `play` / `playOne`：手抄一遍要带的字段；
 *   · `chart.js` / `songpool.js` / `wxreco.js` / `panel.js` 快照：各自列一遍字段表。
 * 加一个平台要改 6 处，漏一处就是「看着装了、其实没生效」（0.2.69 的 songmid 就是这么丢的）。
 * 现在：加平台 = 在 `SOURCES` 里加一条 + 写取榜 / 取链，搬运与透传自动跟着走。
 *
 * 三家的键（2026-12-01 实测，勿凭印象改）：
 *
 *   netease  单键：数字 songId。
 *            有它就 `outer/url?id=` 直取，不再搜一次。
 *
 *   kugou    双键：hash（32 位十六进制）+ albumId。
 *            只有 hash 能拿到匿名 128k；要走 songinfo 的全档位必须先知道 album_id，
 *            缺 albumId 就会白跑一次搜索（kugouUrl 里 `if (!hash || !albumId)` 那一支）。
 *
 *   qq       双键：songmid + mediaMid（media_mid）。
 *            songmid 拿去换 vkey，**mediaMid 才是拼 filename 的那一段**：
 *            `M800|M500|F000 + mediaMid + .mp3/.flac`（非会员是 `RS02 + mediaMid + .mp3`）。
 *            两者经常不是同一个值（晴天 songmid=0039MnYb0qxYhV / media_mid=003Qui1q2u1Zho），
 *            拿 songmid 顶 mediaMid 会得到 `fnameHitCache_200`、purl 为空。
 *            也就是说 QQ 是唯一「必须把两段拼起来才能取到歌」的一家。
 *
 * 缓冲：三家取榜时都已经把上面这些字段一起带回来了（见 chart.js 三个 fetch），
 * 所以从卡①/卡⑤ 点歌本来一次网都不用多跑 —— 前提是这些字段别在路上被剥掉。
 */

const str = (v) => String(v == null ? '' : v).trim();

/* 4.0.0（2026-12-05 检查后修）：玩家标进队列/账本的标题会带「（试听 60 秒）」后缀
   （0.2.78 为解决 MPV 标题乱码加的，显示层要留着），但这个后缀**不能进曲库和账本** ——
   实测 trackdb 里已经攒了 4 条 `xxx（试听 60 秒）` 且 durationMs 被写成 60000，
   之后补查拿它当 official 就判「时长不符」，越查越错。写库/记账前统一剥掉。 */
const PREVIEW_SUFFIX = /\s*[（(]\s*试听\s*\d*\s*秒?\s*[)）]\s*$/;
/** 剥掉「（试听 60 秒）」后缀；没有后缀原样返回。 */
export const stripPreviewTitle = (t) => String(t == null ? '' : t).replace(PREVIEW_SUFFIX, '').trim();
/** 这个标题是不是试听片段（带后缀）。 */
export const isPreviewTitle = (t) => PREVIEW_SUFFIX.test(String(t == null ? '' : t));

/** 32 位十六进制 = 酷狗某个音质文件的钥匙。 */
const HASH32 = /^[0-9A-Fa-f]{32}$/;
/** 纯数字 = 网易云 songId / QQ songid（酷狗 MixSongID 也是纯数字，所以得看音源）。 */
const NUM = /^\d+$/;
/** QQ songmid：字母数字混排，10~16 位，且不是纯数字。 */
const MID = /^[0-9A-Za-z]{10,16}$/;
const isMid = (v) => MID.test(v) && !NUM.test(v);

/**
 * 一家一条。字段说明：
 *   need     点成一首歌最少要什么；缺一个就得去搜。
 *   fill     某个键缺了能用谁顶（QQ 的 media_mid 顶不了，只登记能用 songmid 兜底的场合）。
 *   test     值的形状校验，形状不对等于没有。
 *   fields   这家会带回来的 ID 类字段（搬运清单由各家的并集自动生成）。
 */
export const SOURCES = {
  netease: {
    label: '网易云',
    need: ['id'],
    test: { id: (v) => NUM.test(v) },
    fields: ['id'],
  },
  kugou: {
    label: '酷狗',
    need: ['hash', 'albumId'],
    test: { hash: (v) => HASH32.test(v) },
    fields: ['id', 'hash', 'albumId', 'mixSongId', 'highHash', 'sqHash'],
  },
  qishui: {
    label: '汽水',
    need: ['id'],
    test: { id: (v) => NUM.test(v) },
    fields: ['id', 'qsId'],
  },
  qq: {
    label: 'QQ',
    need: ['songmid', 'mediaMid'],
    test: { songmid: isMid },
    /* 0.2.79：songid 给「QQ 客户端」用 —— 客户端命令行 `/playbysongid` 只认十进制 songid，
       不认 songmid。榜单条目的 `id` 本来就是它，所以从榜单点歌一次网都不用多跑。 */
    fields: ['id', 'songid', 'songmid', 'mediaMid'],
  },
};

/** 播放后端 → 音源。以前这段映射在 chart.js / listening.js / playerplay.js 各写一份。 */
export const BACKEND_SOURCE = {
  'netease-client': 'netease',
  'mpv-netease': 'netease',
  'kugou-client': 'kugou',
  'mpv-kugou': 'kugou',
  'qq-client': 'qq',
  'mpv-qq': 'qq',
  'qishui-client': 'qishui',
  'mpv-qishui': 'qishui',
};

/** 播放后端 → 音源；不认识的给空串（调用方据此报「不认识的播放后端」）。 */
export function sourceOfBackend(id) {
  return BACKEND_SOURCE[str(id)] || '';
}

/** 一家会带回来的 ID 类字段（各家的并集）—— 搬运清单只从这里来。 */
export const ID_FIELDS = [...new Set(Object.values(SOURCES).flatMap((s) => s.fields))];

const NUM_FIELDS = ['size128', 'size320', 'sizeFlac'];

/**
 * 只搬 ID 类字段（不含歌名/歌手/音源）。
 * 快照里带这一层，前端点歌时原样 `...item.carry` 就能把所有家私有的键传回后端 ——
 * 以后加平台不用再改前端。
 */
export function carryIds(s = {}) {
  const o = {};
  for (const k of ID_FIELDS) o[k] = str(s[k]);
  for (const k of NUM_FIELDS) o[k] = Number(s[k]) || 0;
  o.needPay = s.needPay === true;
  return o;
}

/** 完整搬运：展示字段 + ID 字段。候选池 / 天气池 / 快照统一走这里。 */
export function carrySong(s = {}, source = '') {
  return {
    name: str(s.name || s.title),
    artist: str(s.artist),
    album: str(s.album),
    ...carryIds(s),
    durMs: Number(s.durMs) || 0,
    rank: Number(s.rank) || 0,
    rankOf: Number(s.rankOf) || 0,
    source: str(source || s.source),
    from: str(s.from),
    // 快照用：前端不认字段名也能原样传回来
    carry: carryIds(s),
  };
}

/** 空串一律当「没给」，这样 `{...carry, ...s}` 里 s 的空字段不会把真值冲掉。 */
function mergeOf(s = {}) {
  const c = s && typeof s.carry === 'object' && s.carry ? s.carry : {};
  const o = {};
  const keys = new Set([...Object.keys(c), ...Object.keys(s)]);
  for (const k of keys) {
    if (k === 'carry') continue;
    const v = str(s[k]) || str(c[k]);
    o[k] = v;
  }
  // 数值型单独取，别被空串规则吞掉
  for (const k of NUM_FIELDS) o[k] = Number(s[k]) || Number(c[k]) || 0;
  o.needPay = s.needPay === true || c.needPay === true;
  return o;
}

/**
 * 把「一只手能给的字段」补齐成这家需要的形状。只补能推得出来的，不猜内容：
 *   kugou：id 本身是 32 位 hash → 当 hash；纯数字 id 且调用方说它是酷狗的 → 当 MixSongID；
 *   qq   ：id 长得像 songmid → 当 songmid；media_mid 缺 → 先用 songmid 顶（取链时会失败得很明确，
 *          比拿别的歌凑数好）。
 */
export function deriveSong(s = {}, source = '') {
  const o = mergeOf(s);
  const src = str(source || o.source).toLowerCase();
  const idSource = str(o.idSource || o.source).toLowerCase();
  const idSrcKnown = ['netease', 'kugou', 'qq', 'qishui'].includes(idSource);

  // 32 位 hex 的 id 无论哪家都当成酷狗 hash（旧行为，别丢）
  if (!o.hash && HASH32.test(str(o.id))) o.hash = str(o.id);

  if (src === 'kugou') {
    if (!o.mixSongId && NUM.test(str(o.id)) && (idSource === 'kugou' || !idSrcKnown)) {
      o.mixSongId = str(o.id);
    }
  }
  if (src === 'qishui') {
    /* 汽水只有一个数字 track_id，id 与 qsId 同值 */
    if (!o.qsId && NUM.test(str(o.id))) o.qsId = str(o.id);
  }
  if (src === 'qq') {
    if (!o.songmid && isMid(str(o.id))) o.songmid = str(o.id);
    /* 0.2.79：数字 id 且确认是 QQ 的 → 就是 songid（客户端点歌要它）。 */
    if (!o.songid && NUM.test(str(o.id)) && (idSource === 'qq' || !idSrcKnown)) o.songid = str(o.id);
    /* 4.0.0：以前这里是 `if (!o.mediaMid && o.songmid) o.mediaMid = o.songmid` ——
       **不能再这么填了**。QQ 的 filename 是 `M800 + mediaMid`，拿 songmid 顶上去拼出来的
       地址服务端照样回 purl、照样 320k，但真去取是 HTTP 404（响应体 `{"error":...}`），
       mpv 放不出、界面上却显示「正在放」。实测：songmid 000T1Ws32MWrUj 取链 404，
       正确 mediaMid 002gKWXE1w1uv4 取链 206 / 12MB。缺就让它缺，由取链那层去补。 */
  }
  // 字符串型字段一律给成 ''，调用方不用再判 undefined
  for (const k of ID_FIELDS) o[k] = str(o[k]);
  return o;
}

/**
 * 这家现在能不能直接点？返回 { ok, missing }。
 * ok=false 不代表不能播 —— 只是说明「得先搜一次」，调用方据此决定走快路径还是搜歌。
 */
export function readinessOf(source, s = {}) {
  const spec = SOURCES[str(source)];
  if (!spec) return { source: str(source), ok: false, missing: ['(未知音源)'], unknown: true };
  const d = deriveSong(s, source);
  const missing = [];
  for (const f of spec.need) {
    const v = str(d[f]) || (spec.fill && spec.fill[f] ? str(d[spec.fill[f]]) : '');
    const test = spec.test && spec.test[f];
    if (!v || (test && !test(v))) missing.push(f);
  }
  return { source: str(source), ok: missing.length === 0, missing };
}

/**
 * 按**后端**判断点歌要件（0.2.79）。
 *
 * 同一家音源在不同后端上要的东西不一样：
 *   qq → mpv-qq 要 songmid + mediaMid（拼 filename 取链）；
 *   qq → qq-client 只要十进制 songid（命令行 `/playbysongid`）。
 * 其余后端沿用 SOURCES 一家的通用要件。
 */
const CLIENT_NEED = {
  'qq-client': { need: ['songid'], test: { songid: (v) => NUM.test(v) } },
};

export function readinessFor(backendId, s = {}) {
  const spec = CLIENT_NEED[str(backendId)];
  const src = sourceOfBackend(backendId) || str(s && s.source);
  if (!spec) return readinessOf(src, s);
  const d = deriveSong(s, src);
  const missing = spec.need.filter((f) => {
    const v = str(d[f]);
    const test = spec.test && spec.test[f];
    return !v || (test && !test(v));
  });
  return { source: src, ok: missing.length === 0, missing, need: spec.need };
}

/** 这一家「点成一首歌」的人话说明，日志和自测脚本共用。 */export function keyText(source) {
  const spec = SOURCES[str(source)];
  if (!spec) return '';
  const how = spec.need.length === 1 ? '单键' : `${spec.need.length} 个键拼起来`;
  return `${spec.label}：${spec.need.join(' + ')}（${how}）`;
}

/** 日志用：这一条现在带着哪个键，缺哪个。 */
export function keyStateOf(source, s = {}) {
  const r = readinessOf(source, s);
  const d = deriveSong(s, source);
  const spec = SOURCES[str(source)];
  const have = spec ? spec.need.filter((f) => !r.missing.includes(f)).map((f) => `${f}=${str(d[f])}`) : [];
  return {
    ok: r.ok,
    have: have.join(' '),
    missing: r.missing.join(','),
  };
}

