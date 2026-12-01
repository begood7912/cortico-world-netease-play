/**
 * QQ 音乐榜单目录（0.2.69）。
 *
 * 为什么也单独一份：网易云那套在 `charts.js`（65 个榜、id 是网易云的数字），
 * 酷狗那套在 `kugoucharts.js`（56 个榜、id 是 rankid），QQ 这套又是另一批 topid。
 * 三家 id 体系毫无对应关系，混在一张表里必然出现「勾了热歌榜、按 id 打 QQ 却拿不到」。
 *
 * 所以：**选哪个音源就用哪份目录、存哪个键**（`chainCharts` / `chainChartsKg` / `chainChartsQq`），
 * 切来切去都记得住 —— 用户口径「以前的那个设置要保留下来，只是不用它」。
 *
 * 目录来源：`POST https://u.y.qq.com/cgi-bin/musicu.fcg`
 *   { req_1: { module:'musicToplist.ToplistInfoServer', method:'GetAll', param:{} } }
 * 2026-12-01 实测回 4 组共 30 个榜，和 QQ 音乐网页/客户端里看到的一致。
 * 注意：这份是**静态快照**，QQ 偶尔会加榜；新榜在面板里点不到，但不影响已选的榜照常取。
 */

/** [分组, 名字, topid] —— 顺序照 QQ 官方分组里的排列。 */
const RAW = [
  // ① 巅峰榜：天天更、覆盖面最大
  ['peak', '飙升榜', '62'],
  ['peak', '热歌榜', '26'],
  ['peak', '新歌榜', '27'],
  ['peak', '流行指数榜', '4'],
  ['peak', '听歌识曲榜', '67'],
  ['peak', 'MV榜', '201'],

  // ② 地区榜
  ['region', '内地榜', '5'],
  ['region', '香港地区榜', '59'],
  ['region', '台湾地区榜', '61'],
  ['region', '欧美榜', '3'],
  ['region', '韩国榜', '16'],
  ['region', '日本榜', '17'],
  ['region', 'JOOX本地热播榜', '126'],
  ['region', '香港TVB劲歌金榜', '130'],
  ['region', '台湾KKBOX榜', '127'],

  // ③ 特色榜：曲风 / 场景 / 平台
  ['style', '说唱榜', '58'],
  ['style', '电音榜', '57'],
  ['style', '游戏音乐榜', '73'],
  ['style', '动漫音乐榜', '72'],
  ['style', '影视金曲榜', '29'],
  ['style', '综艺新歌榜', '64'],
  ['style', '国风热歌榜', '65'],
  ['style', 'K歌金曲榜', '36'],
  ['style', '抖音热歌榜', '60'],
  ['style', 'DJ舞曲榜', '63'],
  ['style', '网络歌曲榜', '28'],

  // ④ 全球榜：外部榜单
  ['global', '美国公告牌榜', '108'],
  ['global', '韩国Melon榜', '129'],
  ['global', '英国UK榜', '107'],
  ['global', '日本公信榜', '105'],
];

export const QQ_GROUPS = [
  { key: 'peak', zh: '巅峰榜', en: 'Peak' },
  { key: 'region', zh: '地区榜', en: 'Region' },
  { key: 'style', zh: '特色榜', en: 'Genre & scene' },
  { key: 'global', zh: '全球榜', en: 'Global' },
];

/** 全部 QQ 榜：[{ id, name, group }]。 */
export const QQ_CHARTS = RAW.map(([group, name, id]) => ({ id: String(id), name, group }));

const BY_ID = new Map(QQ_CHARTS.map((c) => [c.id, c]));

/** 默认两个：热歌 + 飙升 —— 和网易云「热歌 + 飙升」、酷狗「TOP500 + 飙升」一个意思。 */
export const QQ_DEFAULT_IDS = ['26', '62'];
export const QQ_MAX = 8;

export function qqChartById(id) {
  return BY_ID.get(String(id)) || null;
}

export function qqChartName(id) {
  const c = BY_ID.get(String(id));
  return c ? c.name : '';
}

/** `热歌榜、飙升榜` */
export function qqChartNames(ids) {
  return (Array.isArray(ids) ? ids : []).map(qqChartName).filter(Boolean).join('、');
}

/** 逗号串 / 数组 → 一组合法的 QQ topid（坏 id 丢掉，空则回默认）。 */
export function qqParseIds(v) {
  let list = [];
  if (Array.isArray(v)) list = v.map(String);
  else if (typeof v === 'string') list = v.split(/[,，、\s]+/);
  else if (typeof v === 'number') list = [String(v)];
  const out = [];
  for (const raw of list) {
    const id = String(raw || '').trim();
    if (!id || !BY_ID.has(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= QQ_MAX) break;
  }
  return out.length ? out : [...QQ_DEFAULT_IDS];
}

export function qqJoinIds(ids) {
  return qqParseIds(ids).join(',');
}

/** 前端多选面板用的分组目录。 */
export function qqChartOptions() {
  return QQ_GROUPS.map((g) => ({
    key: g.key,
    label: g.zh,
    labelEn: g.en,
    items: QQ_CHARTS.filter((c) => c.group === g.key).map((c) => ({ value: c.id, label: c.name })),
  }));
}

export function qqChartCount() {
  return QQ_CHARTS.length;
}
