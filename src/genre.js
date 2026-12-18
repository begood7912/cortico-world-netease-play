/**
 * 4.0.33（用户口径 2026-12-17）：曲风 / 曲风修饰词的两级判定。
 *
 * 一级 = 曲风（戏曲 / DJ / 翻唱 / 老歌 / 热歌 / 民谣 / 摇滚 / 说唱 / 古风 / 儿歌 / 纯音乐 / 粤语 / 英文 / 日语 / 韩语）。
 * 二级 = 修饰词（经典 / 怀旧 / 最新 / 新歌…）。
 *
 * 以前「经典」被当成一级：说「经典戏曲」也落到「经典老歌」。现在必须先认曲风，
 * 「经典」只在曲风内部当排序与口味，不再单独决定歌单类型。
 * intent.js（语义路由）和 playlistpanel.js（选单）共用这一份，避免两处口径跑偏。
 */

const GENRES = [
  {
    name: '英语歌',
    alt: '英语歌|英文歌|英语|英文|english',
    need: /英语|英文|english/i,
    rank: ['英语', '英文', '英文歌', '欧美'],
    avoid: /粤语|国语|华语|中文|日语|韩语/,
  },
  {
    name: '粤语歌',
    alt: '粤语歌|粤语|广东话|cantonese',
    need: /粤语|广东话|cantonese/i,
    rank: ['粤语', '广东话', '港乐'],
    avoid: /国语|华语|英语|日语|韩语/,
  },
  {
    name: '日语歌',
    alt: '日语歌|日文歌|日语|日文|japanese',
    need: /日语|日文|japanese/i,
    rank: ['日语', '日文', 'J-POP'],
    avoid: /粤语|国语|华语|英语|韩语/,
  },
  {
    name: '韩语歌',
    alt: '韩语歌|韩文歌|韩语|韩文|korean',
    need: /韩语|韩文|korean/i,
    rank: ['韩语', '韩文', 'K-POP'],
    avoid: /粤语|国语|华语|英语|日语/,
  },
  {
    name: '戏曲',
    alt: '戏曲|京剧|越剧|黄梅戏|昆剧|昆曲|豫剧|评剧|戏腔',
    need: /戏曲|京剧|越剧|黄梅|昆剧|昆曲|豫剧|评剧|戏腔/,
    rank: ['戏曲', '京剧', '越剧', '黄梅戏', '戏腔'],
    avoid: /古风|戏腔|流行歌曲|动漫|游戏|打游戏/,
  },
  {
    name: 'DJ',
    alt: 'DJ|dj|舞曲|慢摇|电音|打碟|串烧|remix',
    need: /dj|舞曲|慢摇|电音|串烧|remix/i,
    rank: ['DJ', '舞曲', '慢摇', '电音', '串烧'],
  },
  {
    name: '翻唱',
    alt: '翻唱|cover|重唱',
    need: /翻唱|cover|重唱/i,
    rank: ['翻唱', '重唱', 'cover'],
  },
  {
    name: '老歌',
    alt: '老歌|怀旧|金曲|老经典',
    need: /老歌|怀旧|经典|金曲/,
    rank: ['老歌', '怀旧', '经典', '金曲'],
  },
  {
    name: '热歌',
    alt: '热歌|热门|抖音热歌|网络热歌|飙升',
    need: /热歌|热门|抖音|飙升/,
    rank: ['热歌', '热门', '抖音', '飙升'],
  },
  {
    name: '民谣',
    alt: '民谣|folk',
    need: /民谣|folk/i,
    rank: ['民谣', 'folk'],
  },
  {
    name: '摇滚',
    alt: '摇滚|rock|乐队',
    need: /摇滚|rock|乐队/i,
    rank: ['摇滚', '乐队', 'rock'],
  },
  {
    name: '说唱',
    alt: '说唱|rap|嘻哈|hip-?hop',
    need: /说唱|rap|嘻哈|hip-?hop/i,
    rank: ['说唱', 'rap', '嘻哈'],
  },
  {
    name: '古风',
    alt: '古风|国风',
    need: /古风|国风/,
    rank: ['古风', '国风'],
  },
  {
    name: '儿歌',
    alt: '儿歌|童谣|儿童歌曲',
    need: /儿歌|童谣|儿童/,
    rank: ['儿歌', '童谣', '儿童'],
  },
  {
    name: '纯音乐',
    alt: '纯音乐|轻音乐|钢琴曲|背景音乐',
    need: /纯音乐|轻音乐|钢琴|纯音/,
    rank: ['纯音乐', '轻音乐', '钢琴'],
  },
];

const FLAVOR_RANK = { 经典: ['经典', '怀旧', '老歌', '金曲'], 最新: ['最新', '2026', '新歌', '热歌'] };

/** 句首「动词 + 形容词/口味 + 曲风」用得到；只认句首是曲风，避免把「周杰伦的戏曲风」抢走。 */
export const GENRE_ALT = GENRES.map((g) => g.alt).join('|');
export const FLAVOR_ALT = '经典|怀旧|金曲|老经典|最新|新歌|新出|今年|当下|2026|热播';

/** 取句子里最先出现、且最长的那一个曲风词。 */
export function genreOf(text) {
  const s = String(text || '');
  let best = null;
  for (const g of GENRES) {
    const m = s.match(new RegExp(g.alt, 'i'));
    if (!m) continue;
    const pos = m.index || 0;
    if (!best || pos < best.pos || (pos === best.pos && m[0].length > best.len)) {
      best = { g, pos, len: m[0].length };
    }
  }
  return best ? best.g : null;
}

/** 二级修饰词：经典 / 怀旧 / 金曲 → 经典；最新 / 新歌 / 2026 → 最新。 */
export function flavorOf(text) {
  const s = String(text || '');
  if (/最新|新歌|新出|今年|当下|2026|热播/i.test(s)) return '最新';
  if (/经典|怀旧|金曲|老经典/.test(s)) return '经典';
  return '';
}

/**
 * 归一成后端认识的歌单类别：
 *   戏曲 / 经典戏曲 / 最新戏曲 / 经典DJ / 最新DJ / 经典翻唱 / 热门翻唱 /
 *   老歌 / 经典老歌 / 热歌 / 抖音热歌 / 热门歌曲 / 经典民谣 …
 */
export function hotLabel(text) {
  const s = String(text || '');
  const g = genreOf(s);
  const f = flavorOf(s);
  if (g) {
    if (g.name === 'DJ') return f === '经典' ? '经典DJ' : '最新DJ';
    if (g.name === '翻唱') return f === '经典' ? '经典翻唱' : '热门翻唱';
    if (g.name === '热歌' && /抖音/.test(s)) return '抖音热歌';
    if (g.name === '热歌' && f !== '最新' && /热门/.test(s) && !/热歌/.test(s)) return '热门歌曲';
    return f ? f + g.name : g.name;
  }
  if (f === '经典') return '经典老歌';
  if (f === '最新') return '最新热歌';
  return '';
}

/** 给 hotBestOf 用：这个类别的标题必须真带曲风词，排序词 = 曲风词 + 修饰词。 */
export function labelRule(label) {
  const s = String(label || '');
  const g = genreOf(s);
  const f = flavorOf(s);
  if (!g) return null;
  return {
    genre: g.name,
    flavor: f,
    need: g.need,
    avoid: g.avoid || null,
    terms: f ? g.rank.concat(FLAVOR_RANK[f] || []) : g.rank.slice(),
  };
}
