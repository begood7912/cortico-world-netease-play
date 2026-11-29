/**
 * 酷狗榜单目录（0.1.37）。
 *
 * 为什么要单独一份：网易云那套目录在 `charts.js`，65 个榜、id 全是网易云的数字；
 * 酷狗的榜是另一套 id（8888 = TOP500、6666 = 飙升…），两边没有对应关系，
 * 混在一张表里会出现「勾了热歌榜、实际按 id 打酷狗却拿不到」这种鬼事。
 *
 * 所以：**选网易云音源就用 charts.js 那份，选酷狗音源就用这一份**，
 * 配置也各存一个键（`chainCharts` / `chainChartsKg`），切来切去都记得住。
 *
 * 目录来源：`GET http://mobilecdnbj.kugou.com/api/v3/rank/list?apiver=2&plat=2&version=20000`
 * 2026-11-29 实测回 56 个榜，这里按「主力 / 曲风 / 语种地区 / 年代 / 实时热门 / 外部榜」
 * 分了六组，方便和网易云那七组对得上眼。
 */

/** [分组, 名字, rankid] */
const RAW = [
  // ① 主力：天天更、覆盖面最大的几张
  ['main', 'TOP500', '8888'],
  ['main', '飙升榜', '6666'],
  ['main', '新歌榜', '74534'],
  ['main', '内地榜', '31308'],
  ['main', '名品堂', '84235'],
  ['main', '百万收藏榜', '85432'],
  ['main', '酷狗音乐人原创榜', '30972'],
  ['main', '星曜星光榜', '90379'],

  // ② 曲风
  ['style', '民谣榜', '51341'],
  ['style', '电音榜', '33160'],
  ['style', '摇滚榜', '59896'],
  ['style', '爵士榜', '59897'],
  ['style', '乡村音乐榜', '59898'],
  ['style', '古典榜', '59899'],
  ['style', '纯音乐榜', '59900'],
  ['style', 'R&B榜', '59895'],
  ['style', '说唱先锋榜', '44412'],
  ['style', 'ACG新歌榜', '33162'],
  ['style', '国乐榜', '80025'],
  ['style', '国潮音乐榜', '85897'],
  ['style', 'DJ热歌榜', '24971'],

  // ③ 语种 / 地区
  ['lang', '粤语金曲榜', '33165'],
  ['lang', '闽南语榜', '60170'],
  ['lang', '泰语榜', '60172'],
  ['lang', '越南语榜', '60171'],
  ['lang', '小语种热歌榜', '36107'],
  ['lang', '欧美榜', '31310'],
  ['lang', '欧美金曲榜', '33166'],
  ['lang', '韩国榜', '31311'],
  ['lang', '日本榜', '31312'],
  ['lang', '香港地区榜', '31313'],
  ['lang', '台湾地区榜', '54848'],
  ['lang', '粤剧榜', '108332'],
  ['lang', '京剧榜', '108333'],
  ['lang', '南音榜', '108335'],

  // ④ 年代
  ['era', '80后热歌榜', '49225'],
  ['era', '90后热歌榜', '49223'],
  ['era', '00后热歌榜', '49224'],

  // ⑤ 实时 / 短视频 / 影视综艺
  ['live', '网络热歌榜', '82831'],
  ['live', '视频号热歌榜', '100530'],
  ['live', '短视频热歌榜', '52144'],
  ['live', '短视频收藏人气榜', '52767'],
  ['live', '综艺新歌榜', '46910'],
  ['live', '影视金曲榜', '33163'],
  ['live', '儿歌榜', '65234'],
  ['live', '酷狗识曲榜', '37361'],
  ['live', '会员热歌榜', '35811'],
  ['live', '伤感榜', '51340'],

  // ⑥ 外部榜
  ['outer', '美国BillBoard榜', '4681'],
  ['outer', '英国单曲榜', '4680'],
  ['outer', '日本公信榜', '4673'],
  ['outer', '日本SS榜', '46868'],
  ['outer', 'Beatport电子舞曲榜', '25028'],
  ['outer', '韩国Melon音乐榜', '38623'],
  ['outer', 'KKBOX风云榜', '42808'],
  ['outer', 'JOOX香港热歌榜', '42807'],
];

export const KUGOUS_GROUPS = [
  { key: 'main', zh: '主力榜', en: 'Main' },
  { key: 'style', zh: '曲风榜', en: 'Genre' },
  { key: 'lang', zh: '语种 / 地区榜', en: 'Language & region' },
  { key: 'era', zh: '年代榜', en: 'By decade' },
  { key: 'live', zh: '实时 / 影视综艺', en: 'Live & media' },
  { key: 'outer', zh: '外部榜', en: 'Charts from outside' },
];

/** 全部酷狗榜：[{ id, name, group }]。 */
export const KUGOUS_CHARTS = RAW.map(([group, name, id]) => ({ id: String(id), name, group }));

const BY_ID = new Map(KUGOUS_CHARTS.map((c) => [c.id, c]));

/** 默认两个：TOP500 + 飙升 —— 和网易云那边「热歌 + 飙升」一个意思。 */
export const KUGOUS_DEFAULT_IDS = ['8888', '6666'];
export const KUGOUS_MAX = 8;

export function kugouChartById(id) {
  return BY_ID.get(String(id)) || null;
}

export function kugouChartName(id) {
  const c = BY_ID.get(String(id));
  return c ? c.name : '';
}

/** `TOP500、飙升榜` */
export function kugouChartNames(ids) {
  return (Array.isArray(ids) ? ids : []).map(kugouChartName).filter(Boolean).join('、');
}

/** 逗号串 / 数组 → 一组合法的酷狗 rankid（坏 id 丢掉，空则回默认）。 */
export function kugouParseIds(v) {
  let list = [];
  if (Array.isArray(v)) list = v.map(String);
  else if (typeof v === 'string') list = v.split(/[,，、\s]+/);
  else if (typeof v === 'number') list = [String(v)];
  const out = [];
  for (const raw of list) {
    const id = String(raw || '').trim();
    if (!id || !BY_ID.has(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= KUGOUS_MAX) break;
  }
  return out.length ? out : [...KUGOUS_DEFAULT_IDS];
}

export function kugouJoinIds(ids) {
  return kugouParseIds(ids).join(',');
}

/** 前端多选面板用的分组目录。 */
export function kugouChartOptions() {
  return KUGOUS_GROUPS.map((g) => ({
    key: g.key,
    label: g.zh,
    labelEn: g.en,
    items: KUGOUS_CHARTS.filter((c) => c.group === g.key).map((c) => ({ value: c.id, label: c.name })),
  }));
}

export function kugouChartCount() {
  return KUGOUS_CHARTS.length;
}
