/**
 * 四源 ID 格式规范（2026-12-25 定稿）。
 *
 * 由来：记忆页/曲库里的记录，id 字段是全世界混用的一个字段 ——
 * 网易云 songId、酷狗 MixSongID、QQ songmid、汽水 track_id 都往这里塞，
 * 播放时又原样递给「当前音源」，于是 19 位汽水 id 被喂给网易云、
 * 10 位网易云 id 被喂给酷狗这种事一直发生（4.0.5《光年之外》就是这么来的）。
 *
 * 这份规范只做一件事：**看形状**。形状能唯一定源的直接定，
 * 落进「纯数字冲突区」的一律不猜 —— 必须再去问一次身份（见 pickPhase2）。
 *
 * 实测样本（data\trackdb.json 6200 条 + 四源榜单快照）：
 *   netease.id   纯数字 5~10 位（5 位 133 / 6 位 889 / 7 位 105 / 8 位 314 / 9 位 316 / 10 位 1204）；
 *                11 位、12 位各 0 条 —— 拿 100000000000（12 位）、1000000000000（13 位）、
 *                10000000000（11 位）真问接口，全部回 {missing:true}；对照真 10 位 3457506622
 *                回的是真歌名（Janga / hyukoh/窦靖童）。所以 11 位起一律不算网易云。
 *   kugou.hash   32 位十六进制（630 条全部如此，无例外）
 *   kugou.id     MixSongID，8~9 位纯数字为主（另混进 22 条 19 位、6 条 10 位 —— 串号）
 *   qq.songmid   14 位字母数字混排（3116 条全部如此，无例外）
 *   qq.id        多数其实存的是 songmid（2938 条 14 位），少数是真 songid（纯数字 6~9 位）
 *   qishui.id    19 位纯数字（358 条全部如此，无例外）
 *
 * 另有 63 条「19 位数字」混在网易云集合里（songids.json 24 条、曲库 39 条），
 * 全是汽水 id 串进来的 —— 按本规范它们判不出归属网易云，正好会被闸1 拦下改走搜索。
 */

/** 各源的主键字段与形状。 */
export const ID_FORMS = {
  netease: {
    field: 'id',
    label: '网易云 songId',
    re: /^\d{5,10}$/,
    note: '纯数字 5~10 位（2026-12-25 实测上限就是 10 位，11 位起接口直接 missing）；与酷狗 MixSongID 重叠，形状判不出归属时必须查身份',
  },
  kugou: {
    field: 'hash',
    label: '酷狗 hash / MixSongID',
    re: /^[0-9a-f]{32}$/i,
    altRe: /^\d{7,10}$/,
    note: '首选 32 位十六进制 hash；没有 hash 才用 MixSongID（8~9 位数字，备选字段）',
  },
  qq: {
    field: 'songmid',
    label: 'QQ songmid',
    re: /^[0-9A-Za-z]{14}$/,
    note: '14 位字母数字混排；纯数字的 songid 只是附属字段，主键一律认 songmid',
  },
  qishui: {
    field: 'id',
    label: '汽水 track_id',
    re: /^\d{17,20}$/,
    note: '17~20 位纯数字（实测全为 19 位）；网易云/酷狗都不会到这个长度',
  },
};

/** 形状分类。返回：kugou-hash / qq-mid / qishui-id / numeric（冲突区） / ''（无效）。 */
export function shapeOf(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return '';
  if (/^[0-9a-f]{32}$/i.test(v)) return 'kugou-hash';
  if (/^\d{17,20}$/.test(v)) return 'qishui-id';
  if (/^[0-9A-Za-z]{14}$/.test(v) && /[A-Za-z]/.test(v)) return 'qq-mid';
  if (/^\d{5,10}$/.test(v)) return 'numeric';   /* 网易云 vs 酷狗 MixSongID，形状分不开 */
  return '';
}

/** 这个值能不能当某源的主键用（严格按形状，不做身份查询）。 */
export function fits(source, value) {
  const form = ID_FORMS[String(source || '')];
  if (!form) return false;
  const v = String(value == null ? '' : value).trim();
  if (!v) return false;
  return form.re.test(v) || (form.altRe ? form.altRe.test(v) : false);
}

/**
 * 形状能确定的唯一归属：返回源名；落进纯数字冲突区或无效时返回 ''。
 * 注意：返回 '' 不等于「不是任何源」，只是「靠形状定不了」。
 */
export function sourceOfShape(value) {
  const s = shapeOf(value);
  if (s === 'kugou-hash') return 'kugou';
  if (s === 'qq-mid') return 'qq';
  if (s === 'qishui-id') return 'qishui';
  return '';
}

/**
 * 形状层面可能属于哪些源 —— 播前归源判定用。
 * numeric 冲突区稳定返回 ['netease','kugou']（必须再查身份）；
 * 形状无效返回 []（当「没有可用 id」处理，直接改走搜索）。
 */
export function candidatesOf(value) {
  const s = shapeOf(value);
  if (s === 'kugou-hash') return ['kugou'];
  if (s === 'qq-mid') return ['qq'];
  if (s === 'qishui-id') return ['qishui'];
  if (s === 'numeric') return ['netease', 'kugou'];
  return [];
}

/**
 * 从一条记录里取出「该源该用的那个字段值」。
 * 汽水/网易云取 id；酷狗优先 hash 再 MixSongID（id）；QQ 优先 songmid 再 14 位 id。
 * 取到的值仍要过 fits()，不合格当没有。
 */
export function keyOf(source, rec = {}) {
  const src = String(source || '');
  const pick = (...vals) => {
    for (const v of vals) {
      const s = String(v == null ? '' : v).trim();
      if (s && fits(src, s)) return s;
    }
    return '';
  };
  if (src === 'kugou') return pick(rec.hash, rec.mixSongId, rec.id);
  if (src === 'qq') return pick(rec.songmid, rec.id);
  return pick(rec.id);
}

/** 中文描述一个值像什么，日志/回执里用。 */
export function describe(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return '空';
  const s = shapeOf(v);
  if (s === 'kugou-hash') return `酷狗 hash（32 位十六进制）`;
  if (s === 'qishui-id') return `汽水 track_id（${v.length} 位数字）`;
  if (s === 'qq-mid') return `QQ songmid（14 位混排）`;
  if (s === 'numeric') return `纯数字 ${v.length} 位（网易云或酷狗，形状分不开）`;
  return `不像任何一家（${v.length} 位：${v.slice(0, 12)}${v.length > 12 ? '…' : ''}）`;
}

/**
 * 闸1 的核心：起播前把一条记录里的键按**目标源**过一遍。
 *
 * 规则一律是「按本源的固定格式收，别的形状一律丢掉」——
 * 丢掉不等于失败，调用方接着按歌名+歌手搜一次就行（那才是准的）。
 *
 * 返回 { id, hash, highHash, sqHash, songmid, mixSongId, dropped }：
 *   dropped 只用于记日志（哪个字段、什么值、看起来像谁），不给播放逻辑用。
 */
export function sanitizeFor(source, rec = {}) {
  const src = String(source == null ? '' : source).trim();
  const dropped = [];
  const pick = (field, value) => {
    const v = String(value == null ? '' : value).trim();
    if (!v) return '';
    if (fits(src, v)) return v;
    dropped.push({ field, value: v, shape: shapeOf(v) || 'invalid', owner: sourceOfShape(v), looks: describe(v) });
    return '';
  };
  const pickHash = (field, value) => {
    const v = pick(field, value);
    return v ? v.toUpperCase() : '';
  };

  if (src === 'kugou') {
    /* hash 认 32 位十六进制；没有 hash 时 id 只能是 MixSongID（8~10 位数字） */
    const hash = pickHash('hash', rec.hash);
    const highHash = pickHash('highHash', rec.highHash);
    const sqHash = pickHash('sqHash', rec.sqHash);
    const mixSongId = pick('mixSongId', rec.mixSongId) || pick('id', rec.id);
    return { id: mixSongId, hash, highHash, sqHash, songmid: '', mixSongId, dropped };
  }
  if (src === 'qq') {
    /* 主键是 songmid（14 位混排）；库里 qq.id 多数存的也是它，所以第二个兜底认 id。
       纯数字的 songid 只是附属，能认就留着，认不了不影响按 songmid 放。 */
    const songmid = pick('songmid', rec.songmid) || pick('id', rec.id);
    const songid = /^\d{6,10}$/.test(String(rec.id == null ? '' : rec.id).trim()) ? String(rec.id).trim() : '';
    return { id: songid || songmid, hash: '', highHash: '', sqHash: '', songmid, mixSongId: '', dropped };
  }
  /* 网易云 5~10 位、汽水 17~20 位：都只认 id 一个字段 */
  const id = pick('id', rec.id) || pick('qsId', rec.qsId);
  return { id, hash: '', highHash: '', sqHash: '', songmid: '', mixSongId: '', dropped };
}

/**
 * 队列补链时按条目形状猜源（`playerplay.guessSourceOfItem` 用它）。
 * 顺序不能反：汽水 19 位必须先判，否则会被当成网易云（老规则就踩在这里）。
 */
export function sourceOfItem(item = {}) {
  const hash = String(item.hash == null ? '' : item.hash).trim();
  if (/^[0-9a-f]{32}$/i.test(hash)) return 'kugou';
  const id = String(item.id == null ? '' : item.id).trim() || String(item.songid == null ? '' : item.songid).trim();
  const s = sourceOfShape(id);
  if (s) return s;
  if (shapeOf(id) === 'numeric') {
    /* 冲突区：条目自己带 songmid 就是 QQ，带 mixSongId 就是酷狗，否则按网易云（老口径） */
    if (String(item.songmid == null ? '' : item.songmid).trim()) return 'qq';
    if (String(item.mixSongId == null ? '' : item.mixSongId).trim()) return 'kugou';
    return 'netease';
  }
  return '';
}
