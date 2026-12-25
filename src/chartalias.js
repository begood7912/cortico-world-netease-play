/**
 * 4.0.41：榜单别名表（用户口径 2026-12-24）。
 *
 * 为什么要有：四家的榜名不统一 —— 网易云/QQ/汽水都叫「热歌榜」，酷狗偏偏叫「TOP500」
 * （它是酷狗的总榜，位置等于别家的热歌榜）。名字不统一，路由就只能在语法上开特例
 * （「酷狗TOP500」不含「榜」字，得单独写一条正则），特例越多误判越多。
 *
 * 做法：**不改显示名**，给目录项挂 `aliases`。界面还是「TOP500」，但路由查表时
 * 「热歌榜 / 酷狗热歌榜 / TOP500」三种说法都能命中同一个 rankid。
 *
 * 匹配规则（关键，别写松了）：**最长优先**。先整串相等，再比后缀包含，
 * 命中的别名/正名越长越优先 —— 否则裸「热歌榜」会把「DJ热歌榜」「小语种热歌榜」
 * 这类限定版抢走。
 */

/** { source, id, aliases }：只登记「正名不含『榜』或口语习惯不同」的那几条。 */
const RAW = [
  /* 酷狗 8888 正名 TOP500，就是它的热歌/总榜 */
  { source: 'kugou', id: '8888', aliases: ['热歌榜', '热歌', '酷狗热歌', '酷狗热歌榜', 'T500', 'TOP500', 'TOP 500'] },
  /* 酷狗 84235 正名「名品堂」，也不带「榜」字 */
  { source: 'kugou', id: '84235', aliases: ['名品堂榜', '名品榜'] },
  /* 酷狗 90379「星曜星光榜」口语常说「星光榜」 */
  { source: 'kugou', id: '90379', aliases: ['星光榜'] },
];

const MAP = new Map();
for (const r of RAW) {
  MAP.set(`${r.source}:${r.id}`, r.aliases.slice());
}

/** 某个榜的别名列表（没有就空数组）。 */
export function aliasesFor(source, id) {
  const hit = MAP.get(`${String(source || '')}:${String(id || '')}`);
  return hit ? hit.slice() : [];
}

/** 规整：全角字母数字转半角、去空白、小写。留「热」这种核心词。 */
export function normBoardName(s) {
  return String(s || '')
    /* 全角 → 半角：中文输入法下用户/ASR 常给出「ＴＯＰ５００」，直接整串相等就匹配不上 */
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\s+/g, '')
    .replace(/排行榜|榜单/g, '榜')
    .toLowerCase();
}

/**
 * 一句话里描述的是不是这个榜（正名或别名）。返回命中长度，0 = 没命中。
 * 长度越大说明越精确 —— 调用方拿它跟别的榜比，取最长那个。
 */
export function aliasHit(kw, name, aliases) {
  const a = normBoardName(kw);
  if (!a) return 0;
  let best = 0;
  for (const cand of [name, ...(aliases || [])]) {
    const b = normBoardName(cand);
    if (!b) continue;
    if (a === b) best = Math.max(best, 1000 + b.length);          // 整串相等最高
    else if (a.startsWith(b) || a.endsWith(b)) best = Math.max(best, 500 + b.length); // 前缀/后缀
    else if (a.includes(b)) best = Math.max(best, 100 + b.length); // 中间包含
  }
  return best;
}

/** 全部别名登记（调试/自测用）。 */
export function allChartAliases() {
  return RAW.map((r) => ({ ...r, aliases: r.aliases.slice() }));
}
