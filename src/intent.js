/**
 * 语义入口（4.0.41 / 2026-12-10，用户口径）：
 * 对外只暴露两个工具 —— netease_do（一句话进，这边自己判该干什么）与 netease_help（拿不准时查）。
 *
 * 为什么要这么改：原来 10 个工具声明 11,807 字、提示词 3,494 字，每轮都占着上下文；
 * 现在工具声明 553 字、提示词 290 字。判断（认歌名、挑动作、抽参数）全搬到这边，
 * 模型只剩「照返回的话说」这一件事。
 *
 * 判定三层：向量召回（bge-m3 1024 维，Ollama）→ 簇判定 + 双阈值（T=0.60 / 间隔 0.02）
 * → 动作词门禁（CUE / INFO_Q，别把正常聊天截断）。判不准就返回一句「没动」，让模型接着聊。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './store.js';
import { event } from './log.js';
import { findListing } from './lastsongs.js';
import { hotLabel, GENRE_ALT, FLAVOR_ALT } from './genre.js';

const VEC_FILE = join(DATA_DIR, 'intent-vec.json');
mkdirSync(DATA_DIR, { recursive: true });

const T_FIRE = 0.60; // 簇最高分门槛
const M_FIRE = 0.02; // 与第二簇的最小间隔
const T_HELP = 0.45; // 查模式：低于它连列都不列

/* ---------------- 能力清单（单一数据源：向量库与 help 都用这一份） ---------------- */
export const CAPS = [
  {
    id: 'play.song', tool: 'netease_play', say: '放某首歌',
    examples: ['放一首晴天', '我想听起风了', '播一下稻香', '点一首五月天的倔强', '换成七里香', '放那个演员吧',
      '给我放周杰伦的七里香', '放陈奕迅的十年', '播放凤凰传奇的最炫民族风', '来一首晴天吧'],
  },
  {
    id: 'play.artist', tool: 'netease_play', say: '放某位歌手的歌',
    examples: ['放周杰伦的歌', '来几首陈奕迅的', '我想听他唱的歌', '放点五月天的', '来点张学友', '我想听周杰伦的歌，从告白气球开始'],
  },
  {
    id: 'play.random_one', tool: 'netease_play', say: '随便来一首',
    examples: ['随便来一首', '随机放一首', '放首歌', '你挑一首放', '来首歌听听', '随便来点音乐', '放点歌'],
  },
  {
    id: 'play.random_n', tool: 'netease_play', say: '随机来几首',
    examples: ['随便来三首', '随机放五首', '来几首随便的', '给我放两首歌'],
  },
  {
    id: 'play.batch', tool: 'netease_play', say: '一次放好几首',
    examples: ['放晴天和稻香', '把这几首都放上', '我要听这三首'],
  },
  {
    id: 'playlist.hot', tool: 'netease_play', say: '直接放热门歌单',
    examples: ['我想听点经典老歌', '来点老歌听听', '想听热歌', '放点热门歌',
      '来点抖音热歌', '听点怀旧老歌', '不知道听什么，来点热门的', '放点流行热歌',
      '找点经典老歌听听', '来点怀旧金曲',
      '我想听戏曲', '来点经典戏曲', '想听最新戏曲', '放点民谣', '来点摇滚',
      '想听经典DJ歌曲', '来点最新DJ舞曲', '放点DJ热歌',
      '我想听经典翻唱歌单', '给我来点经典翻唱'],
  },
  {
    id: 'playlist.more', tool: 'netease_play', say: '把整张歌单都加进来',
    examples: ['全部加进来', '剩下的也加上', '整张歌单都加上', '都加进来吧'],
  },
  {
    id: 'play.source_once', tool: 'netease_play', say: '这一首用某家放',
    examples: ['这首用网易云放', '这次用酷狗放', '用 QQ 音乐放这首'],
  },
  {
    id: 'chart.top', tool: 'netease_chart', say: '读榜上的歌',
    examples: ['热歌榜现在都有啥', '榜单上有什么歌', '看看排行榜', '酷狗热歌榜前十', '榜上有什么好听的'],
  },
  {
    id: 'chart.new', tool: 'netease_chart', say: '看新歌榜',
    examples: ['新歌榜最近有什么', '有什么新歌', '最近出的新歌'],
  },
  {
    id: 'chart.rise', tool: 'netease_chart', say: '建议听什么（涨得狠的）',
    examples: ['你觉得我现在听啥好', '有什么值得一听的', '现在什么歌最火', '今天听什么好'],
  },
  {
    id: 'chart.play_index', tool: 'netease_chart', say: '放榜上第 N 首',
    examples: ['放热歌榜第 3 个', '播榜上第 8 首', '放第 5 名那首'],
  },
  {
    id: 'chart.play_keyword', tool: 'netease_chart', say: '放榜里那首 XX',
    examples: ['榜上有个叫那女孩对我说，放它', '把榜里那首孤勇者放了', '放榜上那首起风了'],
  },
  {
    id: 'cross.crossUp', tool: 'netease_cross', say: '两平台以上同升',
    examples: ['哪个歌三个平台都在涨', '两平台都在升的有哪些', '全网都在涨的是哪首', '四家都在涨的有吗'],
  },
  {
    id: 'cross.risers', tool: 'netease_cross', say: '涨幅最大',
    examples: ['今天哪首涨最多', '上升幅度最大的是谁', '涨得最猛的是哪首'],
  },
  {
    id: 'cross.movers', tool: 'netease_cross', say: '全榜变化最大',
    examples: ['这小时谁动得最猛', '这一小时榜单变化最大的是谁', '全榜变化最大的'],
  },
  {
    id: 'cross.newSongs', tool: 'netease_cross', say: '新歌进前排',
    examples: ['有什么新歌好听', '最近有什么新歌上榜', '哪首新歌冲上来了'],
  },
  {
    id: 'cross.steady', tool: 'netease_cross', say: '多榜稳定可听',
    examples: ['多平台都在榜的有哪些', '还有什么歌可以听', '有没有稳一点的歌'],
  },
  {
    id: 'search.query', tool: 'netease_search', say: '只搜不放',
    examples: ['搜一下晴天', '帮我找找那首歌', '有没有这首歌', '这首歌有哪些版本', '谁唱的这首歌',
      '查一下孤勇者', '搜一下演员', '帮我查一下夜曲', '搜搜看有没有这首歌'],
  },
  {
    id: 'taste.overview', tool: 'netease_taste', say: '听歌口味总览',
    examples: ['我这段时间常听谁', '我最近听了什么歌', '我听了多久了', '我的口味怎么样', '我是不是老单曲循环'],
  },
  {
    id: 'taste.song', tool: 'netease_taste', say: '某首听过没',
    examples: ['动物世界我听过没', '这首我听过几次', '上次听晴天是什么时候', '晴天我听过吗', '《晴天》我听过没', '这首歌我听过没有'],
  },
  {
    id: 'ledger.query', tool: 'netease_ledger', say: '点歌次数',
    examples: ['我刚才点了几次晴天', '这首点过几次', '我最近常点什么'],
  },
  {
    id: 'quiet.read', tool: 'netease_quiet', say: '她刚说想听什么',
    examples: ['你刚才说想听什么', '她刚想听哪首'],
  },
  {
    id: 'reco.read', tool: 'netease_reco', say: '看当前推荐',
    examples: ['你现在推荐什么', '推荐里有什么', '看看推荐的歌', '你帮我播放什么歌', '我想听什么歌',
      '放点什么好呢', '给我推荐点歌', '我现在不知道听什么', '再看看现在的推荐'],
  },
  {
    id: 'reco.refresh', tool: 'netease_reco', say: '重算一批推荐',
    examples: ['换一批', '再推几首', '这首不像我会听的', '重新推荐一下', '换一批推荐'],
  },
  {
    id: 'ctl.pause', tool: 'netease_ctl', say: '暂停（说停止也归这里）',
    examples: ['暂停一下', '先暂停', '按下暂停', '暂停播放', '停了', '别放了', '先停一下', '不想听了', '停一下'],
  },
  {
    id: 'ctl.resume', tool: 'netease_ctl', say: '继续放',
    examples: ['继续放', '接着放', '快进吧', '别暂停了', '接着刚才的听'],
  },
  {
    id: 'ctl.next', tool: 'netease_ctl', say: '下一首',
    examples: ['下一首', '跳下一首', '切下一首', '换一首'],
  },
  {
    id: 'ctl.prev', tool: 'netease_ctl', say: '上一首',
    examples: ['上一首', '回上一首', '退回刚才那首'],
  },
  {
    id: 'ctl.volume', tool: 'netease_ctl', say: '调音量',
    examples: ['音量调到 40', '声音开到 30', '声音小一点', '声音大一点'],
  },
  {
    id: 'chain.toggle', tool: 'netease_chain', say: '开关自动点歌（自动推荐/接力）',
    examples: ['打开自动点歌', '把自动推荐开起来', '开启接力点歌', '接力点歌打开', '关掉自动点歌', '自动推荐关掉',
      '别自动接了', '自动点歌还开着吗', '接力点歌现在开着没',
      '打开自动接歌', '自动接歌打开', '开自动接歌', '把自动接歌打开', '自动接歌开一下吧',
      '打开接力点歌', '把接力点歌打开', '接力打开', '自动点歌开一下'],
  },
  {
    id: 'ctl.queue', tool: 'netease_ctl', say: '看队列',
    examples: ['队列剩几首', '看看播放队列', '队列里有什么'],
  },
  {
    id: 'ctl.mode', tool: 'netease_ctl', say: '播放模式',
    examples: ['开随机模式', '切到单曲循环', '列表循环', '改成顺序播放', '播放模式改成随机', '切到随机播放'],
  },
  {
    id: 'ctl.jump', tool: 'netease_ctl', say: '跳到队列第 N 首',
    examples: ['切到第六首', '跳到队列第 4 首', '跳到第5首'],
  },
  {
    id: 'ctl.remove', tool: 'netease_ctl', say: '从队列删第 N 首',
    examples: ['把第三首从队列拿掉', '删掉队列里第二首'],
  },
  {
    id: 'source.status', tool: 'netease_source', say: '现在用哪个源',
    examples: ['现在走的是哪个来源', '现在用哪个播放器', '现在是酷狗在放吗', '现在用的哪个音源'],
  },
  {
    id: 'source.switch', tool: 'netease_source', say: '换音源/播放器',
    examples: ['以后默认用 MPV', '换到酷狗放', '切回网易云客户端', '用 QQ 音乐放'],
  },
  {
    id: 'lyric.toggle', tool: 'netease_lyric', say: '开关歌词窗',
    examples: ['歌词关一下', '把歌词窗打开', '关掉歌词'],
  },
  {
    id: 'lyric.size', tool: 'netease_lyric', say: '歌词/字号',
    examples: ['歌词字号大点儿', '歌词字小一点', '字号调到 30'],
  },
  {
    id: 'lyric.rows', tool: 'netease_lyric', say: '单行/双行',
    examples: ['歌词只留一行', '改成双行歌词', '只显示一句歌词'],
  },
  {
    id: 'lyric.layout', tool: 'netease_lyric', say: '横排/竖排',
    examples: ['歌词竖着显示', '歌词横排'],
  },
  {
    id: 'lyric.opacity', tool: 'netease_lyric', say: '不透明度',
    examples: ['歌词透明一些', '歌词不透明度调到 60', '歌词淡一点'],
  },
  {
    id: 'none', tool: '', say: '闲聊 / 不该触发动作',
    examples: ['今天天气怎么样', '帮我写个周报', '明天几点开会', '现在几点了', '这首歌为什么这么多人听',
      '给我讲个笑话', '这首歌是谁写的'],
  },
];

/* 2026-12-22（用户口径）：do 单独给一个 ask 字段，查询类先在这里报「查哪个域」，
   域内细分与参数仍交给 hardRoute / buildArgs，不再让模型靠自由文本猜。 */
const CAP_TOOL = new Map(CAPS.map((c) => [c.id, c.tool]));
const ASK_DEFAULT = {
  chart: 'chart.top', taste: 'taste.overview', ledger: 'ledger.query', source: 'source.status',
  lyric: 'lyric.toggle', reco: 'reco.read', queue: 'ctl.queue', cross: 'cross.risers',
  search: 'search.query', quiet: 'quiet.read',
};
const ASK_DOMAINS = Object.keys(ASK_DEFAULT);
const domainOfCap = (cap) => (String(cap || '').startsWith('ctl.queue') ? 'queue' : String(cap || '').split('.')[0]);
/* 域内细分：只认文本里明确说了的那几个词，其余落默认值 */
function askCapOf(d, t) {
  const s = String(t || '');
  switch (d) {
    case 'chart':
      if (/新歌|新上榜|新出来的/.test(s)) return 'chart.new';
      if (/涨|上升|爬得|飙升/.test(s)) return 'chart.rise';
      if (/第\s*(?:[0-9]{1,2}|[一二三四五六七八九十]{1,2})\s*首/.test(s)) return 'chart.play_index';
      if (/有没有|搜|找一下/.test(s)) return 'chart.play_keyword';
      return 'chart.top';
    case 'lyric':
      if (/[0-9]{1,3}|字号|大小/.test(s)) return 'lyric.size';
      if (/行|几行/.test(s)) return 'lyric.rows';
      if (/竖|横/.test(s)) return 'lyric.layout';
      if (/淡|透明|不透明/.test(s)) return 'lyric.opacity';
      return 'lyric.toggle';
    case 'cross':
      if (/稳|没动|持平/.test(s)) return 'cross.steady';
      if (/跌|降|掉/.test(s)) return 'cross.movers';
      if (/新/.test(s)) return 'cross.newSongs';
      return 'cross.risers';
    case 'taste':
      if (/听过|几次|什么时候|听过没|听过吗/.test(s)) return 'taste.song';
      return 'taste.overview';
    case 'reco':
      if (/换|再推|重算|不像|重新/.test(s)) return 'reco.refresh';
      return 'reco.read';
    case 'source':
      if (/换|切|改成|用\s*(?:酷狗|网易云|QQ|MPV)/.test(s)) return 'source.switch';
      return 'source.status';
    default:
      return ASK_DEFAULT[d] || '';
  }
}

/* 同簇：句意等价，选哪个都对，比较时必须按簇比 */
const CLUSTER = {
  'chart.top': 'reco', 'chart.rise': 'reco', 'chart.new': 'reco',
  'cross.crossUp': 'reco', 'cross.risers': 'reco', 'cross.newSongs': 'reco',
  'cross.steady': 'reco', 'cross.movers': 'reco',
  'reco.read': 'reco', 'reco.refresh': 'reco', 'quiet.read': 'reco',
};
const clusterOf = (id) => CLUSTER[id] || id;

/* 关键词加成：纯向量对「第 N 首」「点过几次」这类短句不稳 */
const BOOST = [
  [/(新歌榜)/, ['chart.new'], 0.10],
  [/(榜上|榜单|热歌榜|飙升榜|排行榜)/, ['chart.top', 'chart.play_keyword', 'chart.play_index'], 0.06],
  [/(榜上|榜单).{0,20}(放|播|来一下)/, ['chart.play_keyword'], 0.14],
  [/(第\s*[0-9一二三四五六七八九十]+\s*(首|个|名))/, ['chart.play_index', 'ctl.jump', 'ctl.remove'], 0.08],
  [/(听过没|听过吗|听过几次|听了几次|听过没有)/, ['taste.song'], 0.12],
  [/(点过几次|点了几次|点歌次数|点过多少)/, ['ledger.query'], 0.15],
  [/跳下一首|切下一首/, ['ctl.next'], 0.08],
  [/(自动点歌|自动推荐|接力点歌)/, ['chain.toggle'], 0.18],
  [/切到第|跳到第/, ['ctl.jump'], 0.10],
  [/(听什么歌|播放什么歌|播放什么|推几首|推荐|好听的|有没有歌|不知道干什么|不知道听什么|听点啥)/,
    ['chart.rise', 'reco.read', 'chart.top'], 0.08],
];

/* 动作门禁：句子里得真有「要干点什么」，而且不是在问「怎么算 / 是谁写的」 */
const CUE = /(放|播|听|来一首|来点|换|停|暂停|继续|下一首|上一首|切到|音量|声音|小声|大声|大点声|小点声|响一点|轻一点|大点|小点|队列|搜|找|查|榜|歌词|字号|显示|随机|随便|任意|默认|来源|音源|播放器|推荐|跳到|透明|淡一点|收藏|加一|删|拿掉|涨|升|动得|变化|循环|模式|次数|点过|听过|听没|自动点歌|自动推荐|接力点歌|自动接|接力)/;
const INFO_Q = /(怎么算|是怎么|为什么|是谁写|什么意思|怎么回事|为什么这么|为什么要|几点|多少|叫什么|怎么打开|怎么弄|听清|听见|听懂|听到|说了什么|说什么)/;
const gateBlocked = (text) => !CUE.test(text) || INFO_Q.test(text);

/* ---------------- 向量 ---------------- */
/* 2026-12-11（用户口径）：语义这块单独一份向量库（data/intent-vec.json），
   和记忆工具、歌单那些向量互不相干；文件格式带 meta，版本升级 / 例句改了 / 换 embedding 模型
   就整份重建，启动时的 warmVecs 自动把新例句的向量补齐，不需要人工跑任何命令。 */
let VEC = null;
let vecDirty = false;
const sha = (s) => createHash('sha1').update(s).digest('hex');
const VEC_META_VER = 2;
/* 键就是整条 sha1。老库里有 12 位的短键（旧口径），那些永远命中不了，得按这个长度清掉。 */
const KEY_LEN = 40;

const verOf = (() => {
  let v = '';
  try { v = String(JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version || ''); } catch { v = ''; }
  return () => v;
})();

/** 例句集指纹：加了新例句、改了说法、删了能力，这里都会变。 */
function capsFp() {
  return sha(CAPS.map((c) => `${c.id}:${(c.examples || []).join('|')}`).join('\n')).slice(0, 16);
}

function loadVec() {
  if (VEC) return VEC;
  let raw = null;
  try { raw = JSON.parse(readFileSync(VEC_FILE, 'utf8')); } catch { raw = null; }
  if (raw && raw.meta && raw.items && typeof raw.items === 'object') {
    /* 4.0.33：老库里混着 12 位短键（旧口径），读进来就先剔掉 ——
       这些键永远命中不了，留着既占内存又会跟着 saveVec 写回盘。 */
    const items = {};
    let dropped = 0;
    for (const k of Object.keys(raw.items)) {
      const v = raw.items[k];
      if (k.length === KEY_LEN && Array.isArray(v) && v.length) items[k] = v; else dropped++;
    }
    VEC = { meta: raw.meta, items };
    if (dropped) vecDirty = true;
  } else VEC = { meta: null, items: {} };   /* 旧格式（466 条双份键那种）直接不要了，重算 */
  return VEC;
}

/** 元信息对不上就清空重来：版本变了、例句变了、embedding 模型变了。返回 true 表示发生过重建。 */
function alignVec(cfg) {
  const s = loadVec();
  const model = modelOf(cfg);
  const want = { v: VEC_META_VER, ver: verOf(), fp: capsFp(), model };
  const same = s.meta && s.meta.v === want.v && s.meta.ver === want.ver && s.meta.fp === want.fp && s.meta.model === want.model;
  if (same) {
    /* 4.0.33（实测口径换过一次）：键从 12 位短键改成 40 位后，老键留在库里既占体积又永不命中。
       元信息一致时也顺手按当前键长清一遍，只留下真能命中的。 */
    const short = Object.keys(s.items).filter((k) => k.length !== KEY_LEN);
    if (short.length) {
      for (const k of short) delete s.items[k];
      s.meta.count = Object.keys(s.items).length;
      vecDirty = true;
      saveVec();
    }
    return false;
  }
  const why = !s.meta ? '首次' : (s.meta.model !== model ? '换模型' : (s.meta.ver !== want.ver ? '版本升级' : '例句变了'));
  s.items = {};
  s.meta = { ...want, at: Date.now(), count: 0, why };
  vecDirty = true;
  saveVec();
  return true;
}

function saveVec() {
  if (!vecDirty || !VEC) return;
  try { writeFileSync(VEC_FILE, JSON.stringify(VEC)); vecDirty = false; } catch { /* 存不下不影响判 */ }
}

const joinUrl = (base, p) => String(base || 'http://127.0.0.1:11434').replace(/\/+$/, '') + p;
/* 4.0.29：以前没填向量模型也默认用 bge-m3:latest 去打接口 —— 机器上没装这个模型，
   每轮都在报错。现在空就是空，下面几个入口先看这一句，没有就直接不算。 */
const modelOf = (cfg) => String((cfg && cfg.embedModel) || '').trim();

const cos = (a, b) => {
  if (!a || !b || a.length !== b.length) return -1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na * nb) || 1);
};

/** 一次请求批量补向量；失败的句子本轮跳过（不写缓存，下次再试） */
async function embedBatch(texts, cfg) {
  const base = joinUrl(cfg && cfg.ollamaUrl, '/api/embed');
  const model = modelOf(cfg);
  if (!model) return false;
  const store = loadVec();
  let r;
  try {
    r = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: texts }),
      signal: AbortSignal.timeout(8000),
    });
  } catch { return false; }
  if (!r.ok) return false;
  let j;
  try { j = await r.json(); } catch { return false; }
  const embs = (j && j.embeddings) || [];
  if (!Array.isArray(embs) || embs.length !== texts.length) return false;
  for (let i = 0; i < texts.length; i++) {
    const v = embs[i];
    if (Array.isArray(v) && v.length) { store.items[sha(`${model}|${texts[i]}`)] = v; vecDirty = true; }
  }
  store.meta = {
    v: VEC_META_VER, ver: verOf(), fp: capsFp(), model,
    at: Date.now(), count: Object.keys(store.items).length, why: store.meta && store.meta.why,
  };
  saveVec();
  return true;
}

/** 保证这些句子都有向量；返回 {ok, getVec} */
async function ensureVecs(texts, cfg) {
  if (!modelOf(cfg)) return { ok: false, getVec: () => null };
  alignVec(cfg);
  const store = loadVec();
  const model = modelOf(cfg);
  const keyOf = (s) => `${model}|${s}`;
  const miss = texts.filter((t) => !store.items[sha(keyOf(t))]);
  if (miss.length) {
    const done = await embedBatch(miss, cfg);
    if (!done) {
      // 一条一批也不行：整体降级
      return { ok: false, getVec: () => null };
    }
  }
  return { ok: true, getVec: (t) => loadVec().items[sha(keyOf(t))] || null };
}

/* ---------------- 匹配 ---------------- */
/**
 * 后台预热：把能力例句的向量补齐。升级上来的机器第一次跑就有缓存，
 * 用户第一句就不用等模型加载。失败静默返回，不挡启动、不影响判定。
 */
export async function warmVecs(cfg) {
  /* 没有向量模型：不预热、不建库、不打接口，直接如实返回。 */
  if (!modelOf(cfg)) return { ok: false, added: 0, total: 0, rebuilt: false, reason: 'no-embed' };
  const rebuilt = alignVec(cfg);
  const texts = [...new Set(CAPS.flatMap((c) => c.examples || []))];
  const store = loadVec();
  const model = modelOf(cfg);
  const keyOf = (s) => `${model}|${s}`;
  const miss = texts.filter((t) => !store.items[sha(keyOf(t))]);
  if (!miss.length) return { ok: true, added: 0, total: texts.length, rebuilt };
  let added = 0;
  for (let i = 0; i < miss.length; i += 40) {
    const chunk = miss.slice(i, i + 40);
    const done = await embedBatch(chunk, cfg);
    if (!done) return { ok: false, added, total: texts.length, rebuilt };
    added += chunk.length;
  }
  return { ok: true, added, total: texts.length, rebuilt };
}

async function match(text, cfg) {
  const all = [...CAPS.flatMap((c) => c.examples), text];
  // 先把 examples 全补上（首次约 250ms，之后走缓存）
  let { ok, getVec } = await ensureVecs(all, cfg);
  if (!ok) {
    // 失败一次重试（Ollama 刚起床时会这样）
    await new Promise((r) => setTimeout(r, 400));
    ({ ok, getVec } = await ensureVecs(all, cfg));
    if (!ok) return { ok: false, reason: 'embedding 不可用' };
  }
  const qv = getVec(text);
  if (!qv) return { ok: false, reason: '取不到句子向量' };
  const scored = CAPS.map((c) => {
    let best = -1;
    for (const ex of c.examples) {
      const v = getVec(ex);
      if (!v) continue;
      const s = cos(qv, v);
      if (s > best) best = s;
    }
    let boost = 0;
    for (const [re, ids, w] of BOOST) if (re.test(text) && ids.includes(c.id)) boost += w;
    return { id: c.id, tool: c.tool, say: c.say, raw: best, score: best + boost };
  }).sort((a, b) => b.score - a.score);
  const clusters = [];
  for (const c of scored) {
    const k = clusterOf(c.id);
    if (!clusters.some((x) => x.k === k)) clusters.push({ k, id: c.id, score: c.score });
  }
  clusters.sort((a, b) => b.score - a.score);
  return {
    ok: true,
    top: scored.slice(0, 6),
    clusters,
    margin: clusters[0].score - (clusters[1] ? clusters[1].score : 0),
    blocked: gateBlocked(text),
  };
}

/* ---------------- 抽参 ---------------- */
const CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function numAfter(s) {
  const m = String(s).match(/([0-9]+|[一二三四五六七八九十两])/);
  if (!m) return null;
  const t = m[1];
  if (/^[0-9]+$/.test(t)) return Number(t);
  return CN_NUM[t] || null;
}

/** 「10」「十」「十二」「二十」都能认 —— 榜单前 N、随便 N 首要用。 */
function numTok(s) {
  const t = String(s || '').trim();
  if (/^[0-9]{1,3}$/.test(t)) return Number(t);
  if (!/^[一二三四五六七八九十两]{1,3}$/.test(t)) return null;
  if (t.length === 1) return CN_NUM[t] || null;
  if (t[0] === '十') return 10 + (CN_NUM[t[1]] || 0);
  if (t.includes('十')) {
    const [a, b] = t.split('十');
    return (CN_NUM[a] || 1) * 10 + (CN_NUM[b] || 0);
  }
  return CN_NUM[t[0]] || null;
}

/** 从一句话里抽歌名与歌手：「放周杰伦的七里香」「放《晴天》」
 *
 * 2026-12-15（用户现场「播放隐形的翅膀」放成了林俊杰的《翅膀》）：
 * 「A的B」这一刀不能见「的」就切 —— 歌名本身常带「的」（隐形的翅膀 / 有形的翅膀 /
 * 我的歌声里 / 你的答案）。这里只标一个 fromDe + full 原短语，
 * 真到播放前再去搜一遍完整短语：搜得到同名歌就按整首放，搜不到才按「歌手 A / 歌名 B」。
 */
function extractSong(text) {
  let t = String(text).trim();
  let artist = '';
  let fromDe = false;
  let full = '';
  const book = t.match(/《([^》]{1,40})》/) || t.match(/「([^」]{1,40})」/) || t.match(/"([^"]{1,40})"/);
  if (book) {
    t = t.replace(book[0], ' ');
    const a = t.match(/([^\s，,。.、我你他她它帮请给放播想要听来点一下]+?)的$/);
    if (a) artist = a[1].trim();
  } else {
    // 去掉动词与语气词，剩下的找「歌手 + 的 + 歌名」
    let body = t
      .replace(/^(你|帮我|给我|请|麻烦|能不能|可不可以)+/, '')
      .replace(/(播放|放|播|我想听|想听|听听|听|来一首|点一首|要听)/g, ' ')
      .replace(/(吧|啊|呀|哦|呗|一下|这首歌|这首|的歌)$/g, '')
      .replace(/[，,。.！!？?]/g, ' ')
      .trim();
    full = body.trim();
    const m = body.match(/([^\s的]{1,20})的([^\s的]{1,40})/);
    if (m) { fromDe = true; artist = m[1].trim(); body = m[2].trim(); }
    else {
      // 「放周杰伦七里香」这种没「的」的：末尾 2~8 字当歌名，前面当歌手
      const compact = body.replace(/\s+/g, '');
      const tail = compact.match(/([^\s]{2,8})$/);
      if (tail && compact.length > tail[1].length) {
        artist = compact.slice(0, compact.length - tail[1].length);
        body = tail[1];
      }
    }
    t = body;
  }
  const name = String(t).replace(/\s+/g, ' ').trim().replace(/^(的)/, '')
    .replace(/^(一首|两首|三首|四首|五首|几首|那首|这首|首|个)/, '')
    .trim();
  return { name: name.slice(0, 40), artist: artist.slice(0, 20), fromDe, full: fromDe ? full.slice(0, 60) : '' };
}

/* 4.0.31（用户口径 2026-12-16）：点名「某位歌手的歌」直接走这位歌手的歌单。
   这里先把「好听 / 经典 / 热门 / 老歌」这类泛词挡掉，避免语义把类别误认成歌手名。 */
const ARTIST_GENERIC = /^(好听|不错|经典|怀旧|流行|热门|热歌|老歌|新歌|好歌|歌曲|音乐|唱歌|情歌|抖音|网络|伤感|英文|粤语|华语|儿歌|纯音乐|轻音乐|排行榜|榜单|什么|哪些|一首|几首|点歌|歌单|他|她|我|你|大家|歌手|男歌手|女歌手)/i;

function cleanArtistName(raw) {
  let a = String(raw || '')
    .replace(/[，,。.！!？?、]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:的|歌手|男歌手|女歌手)\s*/, '')
    .replace(/^(?:一首|两首|几首|这首|那首)\s*/, '')
    .replace(/\s*的$/, '')
    .replace(/\s*(?:一首|两首|几首|这首|那首)$/, '')
    .trim();
  if (!a || a.length > 20) return '';
  if (ARTIST_GENERIC.test(a.replace(/[^\u4e00-\u9fa5A-Za-z0-9·]/g, ''))) return '';
  if (/^[0-9· .]+$/.test(a)) return '';
  return a;
}


/** 抽「搜什么 / 查哪首」：只留歌名本身，把动词、语气、问句尾巴都剥掉 */
function extractQuery(text) {
  let t = String(text).trim();
  t = t.replace(/^(你|帮我|给我|请|麻烦)+/, '');
  t = t.replace(/^(我|我的)(那首|这首)?/, '');
  t = t.replace(/^(搜一下|搜搜看|搜搜|搜索|搜|查一下|查询|查查|查|找一下|找找|找|看看有没有|有没有)/, '');
  t = t.replace(/^一下/, '');
  t = t.replace(/(这首歌|那首歌|这首|那首)$/g, ' ');
  t = t.replace(/的歌$/g, ' ');
  t = t.replace(/^有没有/, '');
  t = t.replace(/(有哪些版本|有几个版本|谁唱的|是什么歌|在不在|放它|放了|放吧|吧|呢|啊|吗)/g, ' ');
  t = t.replace(/(我听过没|听过没有|听过没|听过吗|听过几次|听了几次|点过几次|点了几次|点过多少|上次什么时候听的|什么时候听的)/g, ' ');
  t = t.replace(/^(榜上|榜里|榜单)/, '').replace(/(有个叫|有首叫|里面有|那首叫|叫)/, ' ');
  t = t.replace(/[，,。.！!？?、]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  t = t.replace(/^的|的$/g, '').trim();
  return t.slice(0, 40);
}

const SRC_NAME = { netease: '网易云', kugou: '酷狗', qq: 'QQ', qishui: '汽水' };
/* 4.0.35：显式音源不只用于「这首用某家放」，一级入口就要抽出来并透传到单曲/歌单。
   裸 QQ 容易和歌名里的 QQ 撞，必须带「用/走/换到/切到」或后面跟播放动词才认。 */
function extractSource(text) {
  const t = String(text || '');
  if (/汽水(?:音乐)?/.test(t)) return 'qishui';
  if (/酷狗(?:音乐)?/.test(t)) return 'kugou';
  if (/QQ\s*音乐|qq\s*音乐|(?:^|[用走换到切到这次在])\s*(?:QQ|qq)(?=\s*(?:播放|放|播|听|音乐|$))/i.test(t)) return 'qq';
  if (/网易云(?:音乐)?/.test(t)) return 'netease';
  return '';
}

/* 把「用网易云 / 换到酷狗 / 用 QQ」这类源词从播放句里剥掉，只留歌名/歌单主体。
   注意：源词后面是「榜」时不剥 —— 「网易云热歌榜」里的网易云是榜名的一部分。 */
function stripSource(text, src) {
  const out = String(text || '');
  if (!src) return out;
  const word = src === 'qishui' ? '(?:汽水音乐|汽水)'
    : src === 'netease' ? '(?:网易云音乐|网易云)'
      : src === 'kugou' ? '(?:酷狗音乐|酷狗)'
        : '(?:QQ\\s*音乐|qq\\s*音乐|QQ|qq)';
  const re = new RegExp(
    `(?:用|走|换到|切到|在|这次|这首|那首)?\\s*${word}\\s*(?=播放|放|播|听|点歌|点播|来一首|音乐|$)`,
    'gi',
  );
  return out.replace(re, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/* 显式音源只挂播放类能力；换源、读榜、搜索不挂。 */
const PLAY_SRC_CAPS = new Set(['play.song', 'play.batch', 'play.artist', 'play.random_one', 'play.random_n', 'play.source_once', 'chart.top']);
function withSource(args, src, cap) {
  if (!src || !args) return args;
  if (cap === 'playlist.hot') {
    return {
      ...args,
      ...(args.playlistSubject ? { playlistSubject: { ...args.playlistSubject, src } } : {}),
      hotPlaylist: { ...(args.hotPlaylist || {}), src },
    };
  }
  if (PLAY_SRC_CAPS.has(cap)) return { ...args, source: src };
  return args;
}

/* 一级入口的音源判定：有播放动词、且剥掉源词后还剩内容，才当成「这次用某家放」。 */
function playSourceOf(text) {
  const raw = String(text || '');
  const src = extractSource(raw);
  if (!src) return { src: '', text: raw };
  const hasPlay = /(放|播放|播|听|点歌|点播|来一首|要听|想听)/.test(raw);
  const clean = stripSource(raw, src);
  const changed = clean !== raw;
  const after = clean
    .replace(/(播放|放|播|听|点歌|点播|来一首|要听|想听)/g, '')
    .replace(/[，,。.！!？?、\s]/g, '');
  return { src: hasPlay && after && changed ? src : '', text: hasPlay && after && changed ? clean : raw };
}

const TARGET_MAP = [
  [/mpv.*网易|网易.*mpv/i, 'mpv-netease'],
  [/mpv.*酷狗|酷狗.*mpv/i, 'mpv-kugou'],
  [/mpv.*qq|qq.*mpv/i, 'mpv-qq'],
  [/mpv.*汽水|汽水.*mpv/i, 'mpv-qishui'],
  [/网易云.*客户端|客户端.*网易云/, 'netease-client'],
  [/酷狗.*客户端|客户端.*酷狗/, 'kugou-client'],
  [/qq.*客户端|客户端.*qq/i, 'qq-client'],
  [/酷狗/, 'mpv-kugou'],
  [/qq|QQ音乐|QQ 音乐/i, 'mpv-qq'],
  [/汽水/, 'mpv-qishui'],
  [/网易云/, 'mpv-netease'],
];

/* ---------------- 语种：把「英语歌/日语歌/粤语歌」落到具体的语种榜 ----------------
   2026-12-10 实测问题：说「我现在有什么好听的英语歌？」被判成「今天涨幅靠前」，
   回了一串中文歌，AI 只好拿自己记忆里的英文歌凑（Love Story / That Girl…）。
   语种不是「动作」，是**参数**，所以在这里单独认，认出来就换榜。 */
const LANG = [
  [/(英语|英文|欧美|外语|外文)/, '欧美', '英语'],
  [/(日语|日文|日本(歌|音乐))/, '日语', '日语'],
  [/(韩语|韩文|韩国(歌|音乐))/, '韩语', '韩语'],
  [/(粤语|广东话|港乐)/, '粤语', '粤语'],
  [/(泰语)/, '泰语', '泰语'],
  [/(越南语)/, '越南语', '越南语'],
  [/(俄语)/, '俄语', '俄语'],
];

function langOf(text) {
  const t = String(text || '');
  /* 「这首歌是英文的吗」「为什么没英文歌」这种是在问，不是在要歌 */
  if (/吗\s*[？?]?\s*$|是不是|为什么|怎么会|怎么算|是谁写的/.test(t)) return null;
  for (const [re, board, label] of LANG) if (re.test(t)) return { board, label };
  return null;
}

/* ---------------- 硬规则：最常见的点歌唱法不靠向量，直接认 ---------------- */
/* 背景：向量会把「放太阳」「放首歌：邱振哲《太阳》」判到 play.random_one（随机放），实测踩过两次。 */

const SELECTION_RE = /^(?:(?:放|播放|播|听)?\s*(?:第\s*)?([0-9]{1,2}|[一二三四五六七八九十])\s*(?:首|个|条|名)?\s*(?:歌|曲)?|选\s*([0-9]{1,2}|[一二三四五六七八九十])|全部放|全都放|都放|全都听|全放)$/;

function selectionIndex(t) {
  if (/全部放|全都放|都放|全都听|全放/.test(t)) return { all: true };
  const m = t.match(/([一二三四五六七八九十]|[0-9]{1,2})/);
  if (!m) return null;
  const n = /^[0-9]+$/.test(m[1]) ? Number(m[1]) : (CN_NUM[m[1]] || null);
  return n ? { index: n } : null;
}

/**
 * 返回 {cap, args} 或 null。命中即跳过向量，直接执行。
 * 只覆盖「明确说了歌」的几句，其他仍走向量。
 */
function hardRoute(text) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  let body = t.replace(/^(你|帮我|给我|请|麻烦)+/, '')
    .replace(/^(?:呃|嗯|啊|哎|额)[\s，,、]*/, '');
  const verb = /(放|播放|播|听|想听|我要听|点歌|点播|来一首|点一首|要听|来点)/.test(body);

  /* 0a) 控制类强定义：整句只表达上一首/下一首/暂停/继续/播放时，
     直接返回 ctl.*，不进向量；也别让「接力点歌」把它截成推荐。
     只认整句，像「播放《暂停》」这种带歌名的不会被吞。 */
  const ctlLine = body.replace(/[，,。.！!？?、\s]/g, '');
  const CTL = [
    [/^(?:下一首|下首|下一曲|切下一首|跳下一首|换下一首|换一首|再下一首|切歌|换歌|next)$/i, 'ctl.next', { action: 'next' }],
    [/^(?:上一首|上首|上一曲|回上一首|前一首|prev)$/i, 'ctl.prev', { action: 'prev' }],
    [/^(?:暂停|暂停一下|先暂停|按下暂停|暂停播放|停|停下|停一下|停了|停止|停止播放|别放了|不想听了|pause)$/i, 'ctl.pause', { action: 'pause' }],
    [/^(?:继续|继续放|继续播放|接着放|接着听|恢复播放|开始播放|播放|别暂停了|resume)$/i, 'ctl.resume', { action: 'play' }],
  ];
  for (const [re, cap, args] of CTL) if (re.test(ctlLine)) return { cap, args };

  /* 4.0.38（用户口径 2026-12-22）：只留 netease_do 之后，非点歌的动作也得在这一层兜住。
     实测（36 句覆盖测试）这几类原来全靠向量： 「跳到第5首」「现在用的哪个音源」
     「播放模式改成随机」落空或被当歌名、「《晴天》我听过吗」被当成点歌放出来。
     统一在这里给确定性规则，别让它猜。 */
  /* a) 播放模式：只有带「模式 / 循环 / 随机播放」才算，避免吞掉叫「循环」的歌名 */
  if ((/模式/.test(body) || /循环|随机播放|顺序播放/.test(body)) && /随机|单曲|列表|循环|顺序/.test(body)
      && !/第\s*[0-9一二三四五六七八九十]/.test(body)) {
    const mode = /单曲/.test(body) ? 'single' : /列表/.test(body) ? 'loop' : /随机/.test(body) ? 'shuffle' : 'off';
    return { cap: 'ctl.mode', args: { action: 'mode', mode } };
  }
  /* b) 队列跳转 / 删除第 N 首 */
  const qJump = body.match(/跳(?:到|去)?\s*第?\s*([0-9]{1,2}|[一二三四五六七八九十]{1,2})\s*(?:首|个|条)/);
  if (qJump) {
    const n = Number(qJump[1]) || CN_NUM[qJump[1]] || 0;
    if (n > 0) return { cap: 'ctl.jump', args: { action: 'jump', index: n } };
  }
  const qDel = body.match(/(?:删掉|删了|去掉|拿掉)\s*第?\s*([0-9]{1,2}|[一二三四五六七八九十]{1,2})\s*(?:首|个|条)/);
  if (qDel) {
    const n = Number(qDel[1]) || CN_NUM[qDel[1]] || 0;
    if (n > 0) return { cap: 'ctl.remove', args: { action: 'remove', index: n } };
  }
  /* c) 现在用的是哪个音源 / 播放器 —— 只是问，不是换 */
  if (/哪(?:个|家|一种)?\s*(?:音源|播放器|源)|音源.*(?:是|用)\s*哪/.test(body) && !/换|切到|改成|用\s*(?:酷狗|网易云|QQ|MPV)/.test(body)) {
    return { cap: 'source.status', args: {} };
  }
  /* d) 「听过没 / 听过几次 / 上次什么时候听的」—— 查口味，不是放歌。
     「《晴天》我听过吗」原来会被当成歌名直接放出来。 */
  if (/听过没|听过吗|听过么|听过没有|听没听过|听过几次|什么时候听的|听了多久/.test(body)) {
    const kw0 = body.replace(/[《》「」]/g, '')
      .replace(/^(?:我|你)?\s*(?:上次|刚才|以前)?\s*(?:听|听过|听了|听听)?\s*/g, '')
      .replace(/(?:这首歌|那首歌|这首|那首)?\s*(?:我|你)?\s*(?:听过没|听过吗|听过么|听过没有|听没听过|听过几次|是什么时候|是什么时候听的|什么时候听的|听了多久|听的|了|呢|吗|没|么|没有)+.*$/, '')
      .trim();
    /* 「我最近听了多久」抽出来的「最近」不是歌名，别塞进 keyword 当歌去查 */
    const kw = /^(?:最近|这阵子|这段时间|平时|现在|一般|都|这|那)$/.test(kw0) ? '' : kw0;
    return { cap: 'taste.song', args: kw && kw.length <= 20 ? { keyword: kw } : {} };
  }
  /* e) 「再来三首听听」这种没点名的条数点名 → 随机几首 */
  const nSongs = body.match(/^(?:再|给我|帮我|你)?\s*(?:来|放|听)\s*([二两三四五六七八九十0-9]{1,2})\s*首(?:听听|歌|听听看|吧)?$/);
  if (nSongs) {
    const n = Number(nSongs[1]) || CN_NUM[nSongs[1]] || 0;
    if (n >= 2 && n <= 10) return { cap: 'play.random_n', args: { random: true, count: n } };
  }
  /* g) 点歌账本 / 常点 —— 「邓紫棋我点过哪些歌」「我常点的是哪几首」「看下点歌账本」
     2026-12-22 实测：第一句被当推荐、第二三句落空；「我最近听得多的是什么」还被拆成歌名
     「得多的是什么」直接放出去。账本工具原来只按歌名匹配，所以「邓紫棋」这类歌手词查不到，
     handler 那边同步改成歌名或歌手都算命中。 */
  const ledHead = body.match(/^(?:那|这)?\s*([^，,。？?！!我你]{1,12}?)\s*(?:我|你)?\s*(?:都|一共|总共)?\s*(?:点过|点了几次|点过几次|点了几回|点过几回)/);
  if (ledHead && ledHead[1]) {
    const kw0 = ledHead[1].trim();
    /* 「这首 / 那首 / 它」不是名字，别塞进 keyword */
    const kw = /^(?:这首歌|那首歌|这首|那首|这|那|它)$/.test(kw0) ? '' : kw0;
    return { cap: 'ledger.query', args: kw ? { keyword: kw } : {} };
  }
  if (/点歌账本|账本|点歌次数|点歌记录|常点|点得最多|点得多的是/.test(body) && !/听过|听得|听得多/.test(body)) {
    return { cap: 'ledger.query', args: {} };
  }
  /* h) 「我最近听得多的是什么」「最常听谁」→ 口味总览，别再被拆成歌名 */
  if (/听得最多|听得多的是|听得最多的是|最常听|最爱听/.test(body) && !/点过|点得|账本/.test(body)) {
    return { cap: 'taste.overview', args: {} };
  }
  /* i) 「放了几首了」「还有几首」是问队列，不是点歌 */
  if (/^(?:放了几首|还有几首|剩几首|还剩几首|几首了|队列剩)/.test(body)) {
    return { cap: 'ctl.queue', args: { action: 'list' } };
  }
  /* f) 「放晴天和七里香」在下面 V 定义之后再判（那里才有动词表） */

  /* 0f) 明确的「搜索 / 查找 / 找一下」先走搜索，别被下面的点歌、读榜规则抢走。
     2026-12-16 实测：`搜索周杰伦` 被判成 play.artist、`找一下起风了` 被当成歌名、
     `搜一下网易云热歌榜` 被读榜规则抢走且榜名带上「搜一下」。 */
  const searchHead = body.match(/^(?:搜索|搜一下|搜搜看|搜搜|搜|查一下|查询|查查|查|找一下|找找|找)\s*(.*)$/);
  if (searchHead) {
    const tail = String(searchHead[1] || '').trim();
    const wantPlay = /(放|播放|播|听|点歌|点播|来一首|点一首|要听)/.test(tail);
    if (tail && !wantPlay) {
      const q = extractQuery(body);
      if (q) return { cap: 'search.query', args: { keyword: q } };
    }
  }

  /* 0g) 播放动词 + 含「暂停 / 继续」的长歌名：整首按歌名放，别被控制意图吞掉。
     2026-12-16 实测：`播放 Bo Xì Bo (暂停)` 被判成暂停；`播放风继续吹 (Remastered 2026)`
     被判成继续放。控制词只认整句，歌名里出现时以播放动词为准。 */
  const playTail = body.match(/^(?:播放|放|播|听)\s*(.+)$/);
  if (playTail) {
    const tail = playTail[1].trim();
    const pureCtl = /^(暂停|暂停一下|先暂停|按下暂停|暂停播放|继续|继续放|接着放|下一首|上一首|切下一首|回上一首)$/;
    if (tail.length >= 4 && /暂停|继续|下一首|上一首/.test(tail) && !pureCtl.test(tail)) {
      return { cap: 'play.song', args: { songs: [{ name: tail }] } };
    }
  }

  /* 「换到酷狗放」「换音源」这类是换源，不是点歌；但「网易云日语榜」「酷狗TOP500」是读榜，放行。
     2026-12-24：TOP500 这种榜名不带「榜」字，原来单看 /榜/ 会把它当成「换源」整句放弃。 */
  const looksChart = /榜/.test(body) || /TOP\s*500/i.test(body);
  if ((/酷狗|QQ\s*音乐|播放器|音源|源放|换到/.test(body) && !looksChart)
      || (/网易云/.test(body) && !looksChart)) return null;
  const V = '(?:放|播放|播|听|想听|我要听|点歌|点播|点一首|来一首|要听)';
  /* ASR 常在动词后插入「呃/嗯」：播放呃网易云热歌榜 → 播放网易云热歌榜 */
  body = body.replace(new RegExp('^(' + V + ')\\s*(?:呃|嗯|啊|哎|额)[\\s，,、]*'), '$1');

  /* f) 「放晴天和七里香」——没书名号的并列两首，别整串当一个歌名去搜 */
  const andBatch = body.match(new RegExp('^' + V + '\\s*([^，,。：:]{2,20}?)\\s*(?:和|跟|与)\\s*([^，,。：:《》]{2,20})$'));
  if (andBatch && !/的/.test(`${andBatch[1]}${andBatch[2]}`) && !/几首|首(?:歌)?$/.test(andBatch[2])) {
    return { cap: 'play.batch', args: { songs: [{ name: andBatch[1] }, { name: andBatch[2] }] } };
  }

  /* 「放欧美榜首 Dua Lipa 的 Go Easy」：榜名只是定语，真名在后面 ——
     把「…榜上/…榜里」这一段剥掉再当点歌处理，别回落成「放第 1 名」。 */
  let body2 = body;
  if (/榜/.test(body) && !/第?\s*[0-9一二三四五六七八九十]+\s*(个|首|名)/.test(body)) {
    /* 动词留在原位，只剥「X榜上/里」这一段 —— 整串 replace 会把「放」一起吃掉 */
    const vm = body.match(new RegExp('^(' + V + ')\\s*(.*)$'));
    if (vm) {
      const rest = vm[2].replace(/^([^\s，,。]{0,6}榜)(上|里|中|首|头)?\s*/, '').trim();
      if (rest && rest !== vm[2]) body2 = `${vm[1]} ${rest}`;
    }
  }

  /* 0') 「上升很快 / 涨得最猛 / 新歌上榜 / 多平台同升」—— 这几句问的是变化，不是某个榜，
     必须放在下面「带榜字就读榜」前面；否则「最近有什么新歌上榜」会被当成榜名。 */
  if (/新歌.*(上榜|进榜|进前排|冲上来)|(最近|今天|现在).*新歌.*(上榜|进榜|冲)/.test(body) && !/新歌榜/.test(body)) {
    return { cap: 'cross.newSongs', args: { kind: 'newSongs', win: winOf(body), lang: crossLangOf(body) } };
  }
  if (/(三|两|多)个?平台.*(涨|升)|全网.*(涨|升)|多平台.*(同升|一起涨)/.test(body)) {
    return { cap: 'cross.crossUp', args: { kind: 'crossUp', win: winOf(body), lang: crossLangOf(body) } };
  }
  if (/(上升|涨|升|飙升|爬升).*(快|猛|多|最大|最高|最狠)|(快|猛|多|最大|最高|最狠).*(上升|涨|升)|排名.*上升|涨幅/.test(body)) {
    return { cap: 'cross.risers', args: { kind: 'risers', win: winOf(body), lang: crossLangOf(body) } };
  }
  if (/(什么歌|哪些歌|哪首).*(最火|最热)|现在.*(最火|最热)/.test(body)) {
    return { cap: 'cross.risers', args: { kind: 'risers', win: 'day', lang: crossLangOf(body) } };
  }

  /* 0') 「和昨天/上周/这一小时比，涨得最猛的」—— 这是跨平台对比，不是读某个榜。
     带「榜」字的说法（「对比昨天的涨幅榜」）也归这里，别当成榜名去找。 */
  if (/对比|比昨天|昨天|上周|这?一小时|近一小/.test(body) && /涨|升|跌|掉|变化/.test(body)) {
    const win = /上周/.test(body) ? 'week' : /这?一小|近一小/.test(body) ? 'h' : 'day';
    return { cap: 'cross.risers', args: { kind: 'risers', win, lang: crossLangOf(body) } };
  }

  /* 0') 「全部加进来 / 剩下的也加上」——上一句刚放了热门歌单，这句只补尾巴。
     必须放在点歌/读榜前面；它没有歌名，别让向量拆成单首。 */
  if (t.length <= 18 && /(全部|整张|剩下|都).*(加进|加上|加|排上)/.test(body)
      && !/榜|歌名|第\s*[0-9一二三四五六七八九十]/.test(body)) {
    return { cap: 'playlist.more', args: { playlistMore: true } };
  }

  /* 0'') 曲风是一级，经典 / 最新只是二级修饰（4.0.33，用户口径 2026-12-17）。
     以前「经典」权限太高：说「经典戏曲」也落到「经典老歌」；「放点DJ热歌」还会被当成歌名。
     现在先认句首的曲风（戏曲 / DJ / 翻唱 / 老歌 / 热歌 / 民谣…），再由参数层把口味并进去：
       我想听戏曲 → 戏曲；我想听经典戏曲 → 经典戏曲；我想听最新戏曲 → 最新戏曲。
     只认句首「动词 + 形容词 + 曲风」；「播放周杰伦的告白气球DJ版」这种点名到具体歌的句首
     不是曲风，仍走单曲，不被这里抢。 */
  const genreLead = body.match(new RegExp(
    '^(?:我?想听|我要听|来点|来几首|来一些|放点|放一首|播放|放|播|听点|听|点播|点一首|找点|找几首|整点|搞点|推荐(?:点|一些)?)'
    + '\\s*(?:一首|几首|一些|点|些)?\\s*'
    + '(?:好听|不错|' + FLAVOR_ALT + '|的|歌曲|音乐|曲风|类|这种)*\\s*'
    + '(' + GENRE_ALT + ')', 'i'));
  if (genreLead && !/榜/.test(body) && !/培训|教学|教程|怎么做|怎么弄/.test(body)) {
    const query = hotLabel(body);
    if (query) return { cap: 'playlist.hot', args: { hotPlaylist: { query } } };
  }
  /* 只在句首说口味、没点曲风：「我想听经典 / 经典歌曲」→ 老歌；「最新歌曲」→ 热歌。
     仍然要求口味就在动词后面，别把「周杰伦的经典歌曲」按歌单放。 */
  const flavorLead = body.match(new RegExp(
    '^(?:我?想听|我要听|来点|来几首|来一些|放点|放一首|播放|放|播|听点|听|点播|点一首|找点|找几首|整点|搞点|推荐(?:点|一些)?)'
    + '\\s*(?:一首|几首|一些|点|些)?\\s*(?:好听|不错|的)*\\s*'
    + '(' + FLAVOR_ALT + ')\\s*(?:歌曲|音乐|歌|歌单|曲)?\\s*$', 'i'));
  if (flavorLead && !/榜/.test(body)) {
    const query = hotLabel(body);
    if (query) return { cap: 'playlist.hot', args: { hotPlaylist: { query } } };
  }

  /* 0'') 没有具体歌名的热门歌单：「我想听点经典老歌 / 来点热歌 / 放点热门歌」。
     只认句首就是类别，或「不知道听什么，来点热门的」；「周杰伦的老歌」仍走歌手点歌。
     带「榜」的（热歌榜 / 经典老歌榜）留给读榜规则，不走这里。 */
  /* 「放周杰伦的老歌」不是热门歌单，是点名歌手；把歌手摘出来走 play.artist。 */
  const artistOld = body.match(new RegExp('^(?:我?想听|我要听|来点|来几首|放点|播放|放|播|听点|听|点播)\\s*(?:点|一些|几首)?\\s*([一-龥A-Za-z0-9·]{1,12})的(?:经典[的]?老歌|怀旧[的]?老歌|老歌)'));
  if (artistOld && !/好听|经典|怀旧|流行|热门/.test(artistOld[1])) {
    return { cap: 'play.artist', args: { artist: artistOld[1] } };
  }
  /* 「周杰伦的经典歌曲 / 陈奕迅的怀旧金曲」：口味是二级，主体还是这位歌手 → 走他的歌单，
     不能被后面的单曲兜底当成一首叫《经典歌曲》的歌。 */
  const artistFlavor = body.match(new RegExp(
    '^(?:我?想听|我要听|来点|来几首|放点|播放|放|播|听点|听|点播|点一首)\\s*(?:点|一些|几首)?\\s*'
    + '([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{0,19}?)\\s*的\\s*(' + FLAVOR_ALT + ')\\s*(?:歌曲|歌|曲|金曲)?$', 'i'));
  if (artistFlavor) {
    const artist = cleanArtistName(artistFlavor[1]);
    if (artist && !/^(经典|怀旧|最新|新歌|老歌|热歌|热门)$/.test(artist)) {
      return { cap: 'play.artist', args: { artist } };
    }
  }

  const artistStartTail = '\\s*(?:这首歌|这首|那首)?\\s*(?:开始|开始放|开始听|放起|听起)';
  /* 2026-12-16：带「一首」的歌手点歌只放这一首，不打开整张歌单。
     「我想听一首周杰伦的歌 / 播放一首周杰伦的歌 / 我想听周杰伦的一首歌」都走这里。
     大模型没填 route 时由这条硬规则兜底，避免又退回整张歌手歌单。 */
  const artistOneFrom = body.match(new RegExp('^(?:我?想听|我要听|来|来点|来一首|点一首|放|播放|播|听|点播)\\s*(?:一首|1首)\\s*([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{0,19}?)\\s*(?:的)?\\s*(?:歌(?:曲)?|歌单)?\\s*(?:[，,。]|\\s)*\\s*从\\s*(?:《|「)?([^》」,，。]{1,40})(?:》|」)?' + artistStartTail));
  if (artistOneFrom) {
    const artist = cleanArtistName(artistOneFrom[1]);
    const song = String(artistOneFrom[2] || '').replace(/[《》「」]/g, '').trim();
    if (artist && song) return { cap: 'play.song', args: { songs: [{ name: song, artist }] } };
  }
  const artistOne = body.match(new RegExp('^(?:我?想听|我要听|来|来点|来一首|点一首|放|播放|播|听|点播)\\s*(?:一首|1首)\\s*([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{0,19}?)\\s*的歌曲?$'))
    || body.match(new RegExp('^(?:我?想听|我要听|来|来点|来一首|点一首|放|播放|播|听|点播)\\s*([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{1,19}?)\\s*的(?:一首歌|一首歌曲|一首曲子|1首歌)$'));
  if (artistOne) {
    const artist = cleanArtistName(artistOne[1]);
    if (artist) return { cap: 'play.artist', args: { artist, one: true } };
  }

  /* 「我想听周杰伦的歌，从告白气球开始」：还是这位歌手的整张歌单，
     但第一首要从点名的那首开始，不能当成单曲点播。 */
  const artistStart = body.match(new RegExp('^(?:我?想听|我要听|来点|来几首|点几首|放点|播放|放|播|听点|听|点播|点一首|推荐|有没有|有什么|有哪些)\\s*(?:点|一些|几首)?\\s*([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{0,19}?)\\s*(?:唱)?的?(?:歌(?:曲)?|歌单)?\\s*(?:[，,。]|\\s)*\\s*从\\s*(?:《|「)?([^》」,，。]{1,40})(?:》|」)?' + artistStartTail))
    /* AI 转述时可能把句首的「我想听」吃掉，只剩「周杰伦的歌，从告白气球开始」也要认。 */
    || body.match(new RegExp('^([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{0,19}?)\\s*(?:唱)?的?(?:歌(?:曲)?|歌单)\\s*(?:[，,。]|\\s)*\\s*从\\s*(?:《|「)?([^》」，,。]{1,40})(?:》|」)?' + artistStartTail));
  if (artistStart) {
    const artist = cleanArtistName(artistStart[1]);
    const startSong = String(artistStart[2] || '').replace(/[《》「」]/g, '').trim();
    if (artist && startSong) return { cap: 'play.artist', args: { artist, startSong } };
  }

  /* 「我想听邓紫棋的歌 / 来几首陈奕迅的」：只点名歌手、没有具体歌名 ——
     固定走歌手歌单，别交给向量猜成某一首歌。 */
  /* 「播放 80 年代的歌 / 来点 90 年代」：年代不是曲风表里的词，但它就是歌单主体。
     必须放在歌手规则前面，否则「80 年代」会被当成歌手名走 play.artist。 */
  const decadeLead = body.match(/(?:放|播放|播|听|来点|来几首|我想听|我要听)[^，,。]{0,12}?((?:[0-9]{2}|[一二三四五六七八九]0)\s*年代?)(?:的)?(?:歌(?:曲)?|老歌|歌单)?/);
  if (decadeLead && !/榜/.test(body)) {
    return { cap: 'playlist.hot', args: { hotPlaylist: { query: decadeLead[1].replace(/\s+/g, '') } } };
  }

  const artistSong = body.match(new RegExp('^(?:我?想听|我要听|来点|来几首|点几首|放点|播放|放|播|听点|听|点播|点一首|推荐|有没有|有什么|有哪些)\\s*(?:点|一些|几首)?\\s*([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{0,19}?)\\s*(?:唱)?的歌曲?$'))
    || body.match(new RegExp('^(?:我?想听|我要听|来点|来几首|点几首|放点|播放|放|播|听点|听|点播|点一首|推荐)\\s*(?:点|一些|几首)?\\s*([一-龥A-Za-z0-9·][一-龥A-Za-z0-9· .]{1,19}?)\\s*的$'));
  const artistName = artistSong ? cleanArtistName(artistSong[1]) : '';
  if (artistName) return { cap: 'play.artist', args: { artist: artistName } };

  const hotCat = '经典[的]?老歌|怀旧[的]?老歌|怀旧金曲|经典金曲|老歌金曲|老歌|热歌|热门歌(?:曲)?|抖音热歌|网络热歌|流行热歌|热门音乐|热门(?:的)?(?:歌)?';
  const hotLead = new RegExp('^(?:我?想听|我要听|来点|来几首|放点|播放|放|听点|听|点播|点一首|推荐(?:点|一些)?|有没有(?:什么)?|有什么|有哪些|来一些|找点|找几首|整点|搞点)\\s*(?:一首|几首|一些|点|些)?\\s*(?:好听[的]?|不错[的]?|经典的?|怀旧的?)?\\s*(' + hotCat + ')');
  if (!/榜/.test(body) && (hotLead.test(body)
      || /(不知道听什么|不知道听啥|没想好).{0,10}(热歌|热门|老歌)/.test(body)
      || /(推荐|有没有|有什么).{0,8}(好听|不错).{0,8}(老歌|热歌|热门)/.test(body))) {
    return { cap: 'playlist.hot', args: { hotPlaylist: { query: body } } };
  }

  /* 0a) 「播放热歌榜前 10」「酷狗 TOP500 前十首都放」：榜名 + 数量 → 整批排上
     （第一首起播，其余入队）。
     4.0.41（用户实测 2026-12-24）：这里原来只认「…榜」结尾，而且把榜名里的平台词和动词
     抠得不干净 —— 「用QQ音乐播放QQ音乐热歌榜前十首」抽出 board="音乐热歌"、
     「酷狗TOP500前十首」连 board 都没了（TOP500 不含「榜」字），于是两次都按当前音源
     回落成网易云热歌榜，AI 只能回「QQ/酷狗读不到」。现在：① 允许 TOP500 这种不带「榜」的
     榜名；② 榜名统一清洗（去动词、去平台词、去「前十/都放」尾巴）；③ 平台词映射成 source。 */
  const platSrcOf = (b) => {
    if (/酷狗|kugou/i.test(b)) return 'kugou';
    if (/QQ\s*音乐|QQ音乐|qq/i.test(b)) return 'qq';
    if (/汽水/.test(b)) return 'qishui';
    if (/网易云|网易/.test(b)) return 'netease';
    return '';
  };
  const boardClean = (raw) => {
    let s = String(raw || '');
    /* 先按已知平台/榜名各剥一层，直到不再变化（「用QQ音乐播放QQ音乐热歌榜」要剥两遍）。 */
    for (let i = 0; i < 4; i += 1) {
      const before = s;
      s = s
        .replace(/^(?:帮我|给我|请|你)?(?:用|在|打开|看看|看|读|查)?\s*(?:QQ\s*音乐|QQ音乐|酷狗音乐|酷狗|网易云音乐|网易云|汽水音乐|汽水)?\s*(?:播放|放|播|听|来|看看|看|读|打开|查|点开|我想听|想听|要|整一个)?\s*(?:的)?/g, '')
        .replace(/^(?:QQ\s*音乐|QQ音乐|酷狗音乐|酷狗|网易云音乐|网易云|汽水音乐|汽水|音乐)\s*/g, '')
        .replace(/(?:榜|的前|前十|前十首|前10|前\s*[0-9一二三四五六七八九十]{1,3}\s*(?:首|名|个)?|都放|全放|全部|一起放|都听|全听|排行)\s*(?:的|首|名|个)?/g, '')
        .trim();
      if (s === before) break;
    }
    /* 「QQ音乐热歌榜和酷狗TOP500一起放」这种两家连说的，一次只处理第一家的榜 ——
       工具一次只吃一个榜，剩下的那一句再单独说一遍就行，别拼成一个识别不了的榜名。 */
    const seg = s.split(/[和跟与、,，]/)[0];
    return String(seg).replace(/^的/, '').replace(/的$/, '').trim();
  };
  const boardRaw = body.match(/([^\s，,。.]{1,14}(?:榜))/) || body.match(/(TOP\s*500)/i);
  /* 数量：前面「前 10 首」或后面「50 首」都算 —— 「热歌榜随机 50 首」这句里没有「前」字。 */
  const qianNum = body.match(/前\s*([0-9]{1,3}|[一二三四五六七八九十两]{1,3})\s*(?:首|名|个)?/)
    || body.match(/([0-9]{1,3}|[一二三四五六七八九十两]{1,3})\s*首/);
  /* 4.0.41（用户口径 2026-12-24）：一个说法 = **一张榜**。
     · 「听热歌榜」→ 不给数量：整张榜的歌全排进队列（whole），200/500 首一次入队、切到哪首才取链；
     · 「热歌榜前十首」→ take 10；「热歌榜随机 50 首」→ take 50 + random；
     · 「全部榜单 / 所有榜」→ scope:all（四家全上，只有这么说才走）；
     · 「放热歌榜第 3 名」不是整榜，留给下面的 0a2 按名次放。 */
  const rankPick = /第\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(名|首|个)/.test(body);
  if (boardRaw && !rankPick && (qianNum || verb) && !/^(看|读|查|看看|瞧|浏览|了解)/.test(body)) {
    const board = boardClean(boardRaw[1]);
    /* 「全部榜单」里的「全部」会被 boardClean 当形容词删掉，剩个「单」—— 所以用原句判 all。 */
    const allScope = /(?:全部|所有)(?:的)?(?:榜单|排行榜|榜)/.test(body);
    const n = qianNum ? numTok(qianNum[1]) : 0;
    const okBoard = allScope || (board && !/^(单|行|列|排|霸|上)$/.test(board) && board.length <= 12);
    if (okBoard && (!n || n <= 500)) {
      const src = platSrcOf(body);
      const rand = /随机|随便|随意/.test(body);
      return {
        cap: 'chart.top',
        args: {
          view: 'top',
          ...(allScope ? { scope: 'all' } : { board }),
          play: true,
          /* 「全部榜」绝不整榜全量（156 个榜会爆队列）：默认合计 30 首、按榜均分，最多 200。 */
          ...(allScope
            ? { take: Math.min(200, n || 30) }
            : (n ? { take: Math.min(500, n) } : { whole: true })),
          ...(rand ? { random: true } : {}),
          ...(src ? { source: src } : {}),
        },
      };
    }
  }

  /* 0a2) 「播放网易云热歌榜第一名」：榜名 + 第 N 名 → 直接按榜上第 N 首放。
     2026-12-15 现场：ASR 多出一个「呃」，整句被当成歌名，结果放成袁娅维的《呃》。 */
  const boardRank = body.match(/([^\s，,。.]{1,14}榜)/);
  const rankM = body.match(/第\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(名|首|个)/);
  if (boardRank && rankM && verb && !/^(看|读|查|看看|瞧|浏览|了解)/.test(body)) {
    const idx = numTok(rankM[1]);
    const board = boardRank[1]
      .replace(/^(播放|放|播|听|来|看看|看|读|打开|查|我想|要|用)/, '')
      .replace(/(网易云|酷狗|QQ\s*音乐|QQ)/g, '')
      .replace(/榜$/, '')
      .replace(/^的/, '')
      .trim();
    if (idx && idx <= 30 && board && !/^(单|行|列|排|霸|上)$/.test(board)) {
      const src = /酷狗/.test(body) ? 'kugou'
        : /QQ/i.test(body) ? 'qq'
          : /网易云/.test(body) ? 'netease' : '';
      return {
        cap: 'chart.top',
        args: { view: 'top', board, play: true, index: idx, ...(src ? { source: src } : {}) },
      };
    }
  }

  /* 0a3) 只说「播放热歌 / 播放网易云热歌榜」没给名次：默认放榜上第一首。 */
  const hotOnly = body.match(/^(?:播放|放|播|听)\s*((?:网易云|酷狗|QQ\s*音乐|QQ)\s*)?热歌(?:榜)?$/);
  if (hotOnly && verb) {
    const src = /酷狗/.test(hotOnly[1] || '') ? 'kugou'
      : /QQ/i.test(hotOnly[1] || '') ? 'qq' : '';
    return {
      cap: 'chart.top',
      args: { view: 'top', board: '热歌', play: true, index: 1, ...(src ? { source: src } : {}) },
    };
  }

  /* 0b) 「随便 10 首英文歌 / 来 10 首日文歌」：按语种榜随机抽 N 首整批放。
     以前只会随机 1~5 首，而且不分语种。 */
  const nFirst = body.match(/([0-9]{1,2}|[一二三四五六七八九十两]{1,3})\s*首/);
  if (nFirst && /随便|随机|来|放|听|要|整/.test(body)) {
    const lg = langOf(body);
    const n = numTok(nFirst[1]);
    if (lg && n && n <= 30) {
      return { cap: 'chart.top', args: { view: 'top', board: lg.board, lang: lg.board, play: true, take: n, random: true } };
    }
  }

  /* 0c) 「随便来三首 / 随机放十首」不带语种：直接随机 N 首（上限 10）。 */
  if (nFirst && /随便|随机|任意/.test(body)) {
    const n = numTok(nFirst[1]);
    if (n) return { cap: 'play.random_n', args: { random: true, count: Math.max(1, Math.min(10, n)) } };
  }

  /* 0d) 点名要「粤语版 / 日语版」的某一首：「放《富士山下》粤语版」「搜粤语版的爱情转移」。
     2026-12-11（用户口径）：这类不走榜，走搜索那条链路 —— 语种标签只有酷狗搜索/榜里给得出来，
     后台拿「歌名 + 语种」去筛，命中那一版才放；筛不到就退回按歌名放。
     「先取榜」留给「放粤语歌 / 随便 10 首粤语歌」这种没点具体歌名的说法（下面是 0b / 3.5）。 */
  const lgVer = langOf(body);
  if (lgVer && /版/.test(body)) {
    let name = '';
    const bm = body.match(/《([^》]{1,40})》|「([^」]{1,40})」/);
    if (bm) name = String(bm[1] || bm[2] || '').trim();
    if (!name) {
      /* 两种说法都要认：「X 的粤语版」（语种在后）和「粤语版的 X」「搜粤语版 X」（语种在前）。 */
      const LGW = '广东话|港乐|粤语|国语|英文|英语|日文|日语|韩文|韩语|泰语|越南语|俄语';
      const t2 = body.replace(new RegExp(V, 'g'), ' ');
      const after = t2.match(new RegExp(`(?:${LGW})(?:版|版本)(?:的)?\\s*([^，,。\\s《》「」]{1,20})`));
      const before = t2.match(new RegExp(`([^，,。\\s《》「」]{1,20}?)(?:的)?(?:${LGW})(?:版|版本)`));
      name = (after && after[1]) || (before && before[1]) || '';
      name = name.replace(/^(我|我要|想|要|请|帮我|给我|搜|找|查|单独|一下)+/g, '').trim();
    }
    if (name && name.length <= 20) {
      const wantSearch = /(搜|找|查)/.test(body) && !/^(放|播放|播|听|来一首|点)/.test(body);
      return wantSearch
        ? { cap: 'search.query', args: { keyword: name, lang: lgVer.label } }
        : { cap: 'play.song', args: { songs: [{ name, lang: lgVer.label }] } };
    }
  }

  /* 0e) 「单独搜粤语歌」「找几首粤语歌」：只有语种、没点具体歌名 —— 走搜索按语种筛，
     出来的是 9 条清单，他说「放第几条 / 都放」再放。说「榜」的仍归读榜那条。 */
  if (lgVer && !/榜/.test(body) && /(搜|找|查|单独|来几首|来点)/.test(body) && !/\d+\s*首|[一二三四五六七八九十]+\s*首/.test(body)) {
    return { cap: 'search.query', args: { keyword: `${lgVer.label}歌`, lang: lgVer.label } };
  }

  /* 0) 「看欧美榜」「网易云日语榜」这类纯读榜（不含「第 3 个」这种点位置） */
  if (/榜/.test(t) && !/第?\s*[0-9一二三四五六七八九十]+\s*(个|首|名)/.test(t)
      && !/对比|昨天|上周|涨幅|上升/.test(t)
      && (/^(看|读|打开|查|看看|我想看|来|要)/.test(t) || /榜$/.test(t))) {
    const b = t.match(/([^\s，,。.]{1,14}榜)/);
    if (b) {
      let board = b[1].replace(/^(看看|看|读|打开|查|我要看|想看|来|用)/, '')
        .replace(/(网易云|酷狗|QQ\s*音乐|QQ)/g, '').replace(/榜$/, '');
      if (board) {
        /* 「看英文榜」→ 欧美榜（目录里没有叫「英文」的榜） */
        if (/^(英文|英语)$/.test(board)) board = '欧美';
        const isLang = /欧美|日语|韩语|粤语|泰语|越南|俄语|英语|英文/.test(board);
        return { cap: 'chart.top', args: { view: 'top', board, ...(isLang ? { lang: board } : {}) } };
      }
    }
  }

  /* 1a) AI 口播/顿号列歌：播放 A、B、C —— 没书名号也要能拆成批量。
     2026-12-16（用户口径）：AI 把几首歌直接丢进 netease_do 时，原话常常是
     「播放 A、B、C」这种没有《》的形式；原来只认书名号，结果整串被当成一首歌。
     带歌手的写法「歌名-歌手、歌名-歌手」也要认，横杠只在这一层拆，避免把歌名本身的横杠误切。
     这里先按逗号/顿号拆；有书名号的仍交给下面那条，避免两种规则打架。 */
  if (verb && !/几首|随便|推荐/.test(body) && !/[《「]/.test(body)) {
    const listBody = body.replace(new RegExp('^' + V + '\\s*'), '');
    const parts = listBody.split(/[、,，]/)
      .map((x) => x.replace(/(都放|全放|全都放|放上|吧)$/g, '').trim())
      .filter((x) => x && x.length <= 40 && !/^(都放|全放|全都放|放上|放|播|听)$/.test(x));
    const uniq = [...new Set(parts)];
    if (uniq.length >= 2) {
      const songs = uniq.map((x) => {
        const m = x.match(/^(.{1,40}?)\s*[-—－]\s*(.{1,20})$/);
        return m ? { name: m[1].trim(), artist: m[2].trim() } : { name: x };
      });
      return { cap: 'play.song', args: { songs } };
    }
  }

  /* 1) 一次点了好几首：放《A》《B》《C》 / 「A」「B」都放。
     2026-12-11（用户口径）：ID 由后台的榜单缓存去对，模型这边只管把歌名原样交回来，
     所以这里只抽名字，不猜歌手、不猜 id；第一首起播，其余由 handler 排队。 */
  const books = [...body.matchAll(/《([^》]{1,40})》|「([^」]{1,40})」/g)]
    .map((x) => String(x[1] || x[2] || '').trim())
    .filter(Boolean);
  if (books.length > 1 && verb && !/几首|随便|推荐/.test(body)) {
    const uniq = [...new Set(books)];
    return { cap: 'play.song', args: { songs: uniq.map((name) => ({ name })) } };
  }

  /* 1) 带书名号 / 引号：放《X》 / 放 A 的《X》 / …歌手：A */
  const book = body.match(/《([^》]{1,40})》/) || body.match(/「([^」]{1,40})」/);
  if (book && verb && !/几首|随便|推荐/.test(body)) {
    const name = book[1].trim();
    let artist = '';
    /* 「放邱振哲的《太阳》」：歌手要贴着动词 grab，别把「放」也吞进去 */
    const a1 = body.match(new RegExp(V + '\\s*([^\\s，,。：:《》]{1,12})的\\s*[《「]'))
      || body.match(/([^\s，,。：:《》]{1,12})的\s*[《「]/);
    const a2 = body.match(/歌手\s*[:：]\s*([^\s，,。：:]+)/);
    const a3 = body.match(/([^\s，,。：:《》]{1,12})唱的/);
    artist = (a1 && a1[1]) || (a2 && a2[1]) || (a3 && a3[1]) || '';
    if (name) return { cap: 'play.song', args: { songs: [artist ? { name, artist } : { name }] } };
  }

  /* 2) 「放 A 的 B」：放邱振哲的太阳 / 我要听邱振哲的太阳。
     2026-12-10 补：英文歌手带空格也要认 —— 「放 Dua Lipa 的 Go Easy」原来整句被当歌名去搜。 */
  const m2 = body.match(new RegExp(V + '\\s*([^\\s，,。：:《》]{1,20})的\\s*([^\\s，,。：:《》]{1,20})'));
  const m2latin = body2.match(new RegExp(V + '\\s+([^，,。：:《》]{1,24}?)\\s*的\\s*([^，,。：:《》]{1,40})$'));
  if (m2latin && !/几首|随便|推荐/.test(body2) && /[A-Za-z]/.test(body2)) {
    const name0 = m2latin[2].trim().replace(/^《|》$/g, '');
    const artist0 = m2latin[1].trim();
    if (name0 && artist0) return { cap: 'play.song', args: { songs: [{ name: name0, artist: artist0 }] } };
  }
  if (m2 && !/几首|随便|推荐/.test(body)) {
    const artist0 = m2[1];
    const name0 = m2[2];
    /* 「放周杰伦的歌」不是一首具体的歌 → 交回向量走 play.artist */
    if (/^(歌|歌曲|音乐|曲子|作品|所有歌|全部的?歌|的歌)$/.test(name0)) return null;
    if (/^(放|播放|播|听|点|要)$/.test(artist0)) return null;
    /* 2026-12-15：这一刀可能是把歌名里的「的」切开了（隐形的翅膀 → 隐形 / 翅膀），
       带上完整短语，播放前再去搜一遍同名歌。 */
    return { cap: 'play.song', args: { songs: [{ name: name0, artist: artist0, fromDe: true, full: `${artist0}的${name0}` }] } };
  }

  /* 3) 「点歌 A B」「放 A B」：两段。
     中文习惯：点歌/点播/点一首 = 先说歌手再说歌名；放/播放/听 = 先说歌名再说歌手。
     2026-12-10 实测：「点歌 邱振哲 太阳」被当成歌名=邱振哲，直接放错。 */
  const VV = '(放|播放|播|听|想听|我要听|点歌|点播|点一首|来一首|要听)';
  const m3 = body.match(new RegExp(VV + '\\s*(?:第?[一二三四五六七八九十0-9]{1,2}\\s*[首条个])?\\s*([^\\s，,。：:《》]{1,20})\\s+([^\\s，,。：:《》]{1,20})$'));
  if (m3 && !/几首|随便|推荐/.test(body)) {
    const songFirst = /^(放|播放|播|听|来一首)$/.test(m3[1]);
    const a = m3[2];
    const b = m3[3];
    /* 「播放 Hello」曾被切成 播/放 + Hello —— 第一段要是动词本身就不算两段，往下交英文串规则 */
    if (!/^(放|播放|播|听|想听|我要听|点歌|点播|点一首|来一首|要听)$/.test(a)) {
      return { cap: 'play.song', args: { songs: [songFirst ? { name: a, artist: b } : { name: b, artist: a }] } };
    }
  }

  /* 3.6) 英文歌名（可以带空格、可以只有歌名）：放 Take Me Hand DAISHI DANCE / 播放《Take Me Hand》
     2026-12-10 实测：「放 Take Me Hand DAISHI DANCE」被向量判成「随便来一首」，
     真随机放了首《晴天》。英文名一律直接按点歌走，版本由 handler 给候选、我们取第一条。 */
  const latin = body2.match(new RegExp('^' + V + '\\s+(.+)$'));
  if (latin) {
    let tail = latin[1].trim()
      .replace(/^《|》$/g, '')
      .replace(/^「|」$/g, '');
    /* 「放 Take Me Hand 这首歌」这种尾巴上的口头语去掉 */
    tail = tail.replace(/\s*(这首歌|那首歌|吧|谢谢)\s*$/,'').trim();
    if (tail && /[A-Za-z]/.test(tail) && tail.length <= 40) {
      return { cap: 'play.song', args: { songs: [{ name: tail }] } };
    }
  }

  /* 3.5) 语种：英语歌 / 日语歌 / 粤语歌 —— 落到对应语种榜，别回中文热歌 */
  const langNow = langOf(t);
  if (langNow && /(听|放|来|推荐|什么|几首|搜|找|要|歌)/.test(t)) {
    /* 「放一首英文歌」是让我直接放；「有什么英文歌」只是报榜。
       说了「第 2 首 / 第 2 名」就照那个数放，别再一律第一首。 */
    const wantPlay = /^(放|播放|播|来一首|点一首|放一首|我要听|我想听)/.test(t);
    const nth = t.match(/第?\s*([0-9]{1,2}|[一二三四五六七八九十])\s*(首|个|名)/);
    const idx = nth ? (Number(nth[1]) || CN_NUM[nth[1]] || 1) : 1;
    return {
      cap: 'chart.top',
      args: wantPlay
        ? { view: 'top', board: langNow.board, lang: langNow.board, play: true, index: idx }
        : { view: 'top', board: langNow.board, lang: langNow.board, limit: 10 },
    };
  }

  /* 4) 「放 X」单段：放太阳 / 放一首晴天 / 播放晴天。
     量词只认「首/支/曲」——「个」会吃掉歌名里的「两」（放两个我 → 个我），
     「放第一个」这种由 SELECTION_RE 管，不走这里。 */
  const m4 = body.match(new RegExp('^' + V + '\\s*(?:(?:一|两|几|半)(?:首|支|曲))?(?:首|支|曲)?\\s*([^\\s，,。：:《》]{2,15})$'));
  if (m4) {
    const name = m4[1];
    const bad = /^(什么歌|哪些歌|啥歌|几首歌|什么音乐|啥音乐|音乐|歌|歌曲|老歌|新歌|好歌|这歌|这些)$/.test(name)
      || /(几首|首歌|随便|推荐|好听|点歌|榜单|队列|音量|歌词)$/.test(name);
    if (!bad) return { cap: 'play.song', args: { songs: [{ name }] } };
  }
  return null;
}

/* 承接上下文：上一句列了歌，这一句说「第一首 / 选一 / 全都放」
   列表不是靠猜——直接从上一句返回的文本里把 `1.《歌名》— 歌手` 抠出来。 */
let LAST_LIST = { at: 0, cap: '', items: [] };
const LAST_TTL = 5 * 60 * 1000;
const LISTING_CAPS = ['search.query', 'chart.top', 'chart.new', 'chart.rise', 'reco.read', 'cross.crossUp', 'cross.risers', 'cross.movers', 'cross.newSongs', 'cross.steady'];

export function parseItems(text) {
  const out = [];
  const src = sourceOfHead(text);
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2})[.、)]?\s*《([^》]{1,60})》\s*(?:—|－|-)?\s*([^　\n（(]{1,30})?/);
    if (m && m[1]) {
      const name = m[1].trim();
      const artist = (m[2] || '').trim().replace(/[\s]+$/, '');
      if (name && !out.some((x) => x.name === name)) out.push(src ? { name, artist, source: src } : { name, artist });
      continue;
    }
    /* 跨平台榜的写法是「歌手《歌名》 源 · 榜 第X→第Y」——这里也要认，
       不然「放第一首」在这类列表后面接不上。 */
    const m2 = line.match(/^\s*(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2})[.、)]?\s*([^\s《]{1,24})《([^》]{1,60})》/);
    if (m2 && m2[2]) {
      const name = m2[2].trim();
      const artist = m2[1].trim();
      if (name && !out.some((x) => x.name === name)) out.push({ name, artist });
    }
  }
  return out.slice(0, 10);
}

/* 列榜第一行就是「酷狗 · 粤语金曲榜（快照 …）」——源在这一刻就定了，
   记下来，等一下说「放第二首」直接按这个源放，不用再三家搜。 */
function sourceOfHead(text) {
  const head = String(text || '').split('\n')[0] || '';
  const m = head.match(/^\s*(网易云|酷狗|QQ)\s*·/);
  if (!m) return '';
  return { 网易云: 'netease', 酷狗: 'kugou', QQ: 'qq' }[m[1]] || '';
}

/* ---------------- 动作 → 参数 ---------------- */
/* 跨平台对比的语种：默认 zh（只看中文歌）；明确说了英文/欧美/外语/日韩才 all。粤语算中文，不排除。 */
function crossLangOf(t) {
  return /英文|英语|欧美|外语|日文|日语|韩文|韩语|西语|泰语|越南语|俄语/.test(String(t || '')) ? 'all' : 'zh';
}
/** 抽出来的歌 → netease_play 的 songs[] 参数（把「的」切分标记一起带过去，播放前还要复核）。 */
function songArg(s) {
  const o = { name: s.name };
  if (s.artist) o.artist = s.artist;
  if (s.fromDe) { o.fromDe = true; o.full = s.full; }
  return o;
}

function buildArgs(capId, text, cfg) {
  const t = String(text || '');
  const idx = numAfter(t);
  switch (capId) {
    case 'play.song': {
      const s = extractSong(t);
      if (!s.name) return null;
      return { songs: [songArg(s)] };
    }
    case 'play.artist': {
      const startMatch = t.match(/从\s*[《「]?([^》」，,。]{1,40})[》」]?\s*(?:这首歌|这首|那首)?\s*(?:开始|开始放|开始听|放起|听起)/);
      const startSong = startMatch ? String(startMatch[1] || '').trim() : '';
      const head = t.replace(/[，,]?\s*从\s*[《「]?[^》」，,。]{1,40}[》」]?\s*(?:这首歌|这首|那首)?\s*(?:开始|开始放|开始听|放起|听起).*$/, '');
      let a = head.replace(/^(你|帮我|给我|请)+/, '')
        .replace(/(播放|放|播|我想听|想听|听听|听|来几首|来点|点几首)/g, ' ')
        .replace(/(的歌|唱歌|吧|啊|一下|的歌呗|的歌来听)$/g, '')
        .replace(/[，,。.！!？?]/g, ' ')
        .trim();
      a = a.replace(/^的/, '').trim();
      a = cleanArtistName(a);
      if (!a) return null;
      return { artist: a.slice(0, 20), ...(startSong ? { startSong } : {}) };
    }
    case 'play.random_one': return { random: true, count: 1 };
    case 'play.random_n': return { random: true, count: Math.max(1, Math.min(10, idx || 1)) };
    case 'play.batch': {
      const parts = t.replace(/[^一-龥A-Za-z0-9《》\s、,，和与]/g, ' ')
        .split(/[、,，和与]+/).map((x) => x.replace(/(播放|放|播|我想听|想听|听听|听|把|这几首|都放上|放上|的歌)/g, ' ').trim())
        .filter((x) => x && x.length >= 1);
      const songs = parts.map((p) => extractSong(p)).filter((s) => s.name);
      return songs.length >= 2 ? { songs: songs.map(songArg) } : null;
    }
    case 'playlist.hot': {
      /* 曲风优先、口味其次：戏曲 / 经典戏曲 / 最新戏曲 / 经典DJ / 经典翻唱…
         「经典」「最新」不再单独决定歌单类型。 */
      const label = hotLabel(t);
      if (label) return { hotPlaylist: { query: label } };
      /* 「80 年代 / 90 年代」不是曲风表里的词，但它是明确的歌单主体，不能掉回「热门歌曲」。 */
      const decade = t.match(/(?:[0-9]{2}|[一二三四五六七八九]0)\s*年代?/);
      if (decade) return { hotPlaylist: { query: decade[0].replace(/\s+/g, '') } };
      const query = /抖音|短视频/.test(t) ? '抖音热歌' : '热门歌曲';
      return { hotPlaylist: { query } };
    }
    case 'playlist.more': return { playlistMore: true };
    case 'play.source_once': {
      const src = extractSource(t);
      const s = extractSong(t);
      if (!src || !s.name) return null;
      return { songs: [songArg(s)], source: src };
    }
    case 'chart.top': {
      /* 4.0.41（用户口径 2026-12-24）：这里的产出要和硬规则 0a 完全一致 ——
         「听热歌榜」= whole（整榜入队）、「前 N 首」= take、「随机」= random、「全部榜单」= scope all。
         榜名清洗照抄 0a（去动词、去平台词、去「前十/都放」这类尾巴）。 */
      const verbHere = /(放|播放|播|听|点歌|点播|来一首|要听|想听)/.test(t);
      const rankPick = /第\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(名|首|个)/.test(t);
      const b = t.match(/([^\s，,。.]{1,14}榜)/) || t.match(/(TOP\s*500)/i);
      let board = b ? String(b[1])
        .replace(/^(?:帮我|给我|请|你)?(?:用|在|打开|看看|看|读|查)?\s*(?:QQ\s*音乐|QQ音乐|酷狗音乐|酷狗|网易云音乐|网易云|汽水音乐|汽水)?\s*(?:播放|放|播|听|来|看看|看|读|打开|查|点开|我想听|想听|要|整一个)?\s*(?:的)?/, '')
        .replace(/^(?:QQ\s*音乐|QQ音乐|酷狗音乐|酷狗|网易云音乐|网易云|汽水音乐|汽水|音乐)\s*/, '')
        .replace(/(?:榜|的前|前十|前十首|前10|都放|全放|全部|一起放|排行)/g, '')
        .replace(/^的/, '')
        .trim() : '';
      const lg = langOf(t);
      if (!board && lg) board = lg.board;
      const allScope = /^(全部|所有|整个)$/.test(board)
        || /(?:全部|所有)(?:的)?(?:榜单|排行榜|榜)/.test(t);
      const numM = t.match(/前\s*([0-9]{1,3}|[一二三四五六七八九十两]{1,3})\s*(?:首|名|个)?/)
        || t.match(/([0-9]{1,3})\s*首/)
        || t.match(/([一二三四五六七八九十两]{1,3})\s*首/);
      const n = numM ? numTok(numM[1]) : 0;
      const isLang = /欧美|日语|韩语|粤语|泰语|越南|俄语|英语|英文/.test(board);
      const out = { view: 'top' };
      if (allScope) out.scope = 'all';
      else if (board) out.board = board;
      if (isLang && board) out.lang = board;
      /* 只有「真的让我放」才带 play：整榜 / 前 N 首 / 随机。纯看榜（看、念、有什么）只报不排。 */
      if ((verbHere || /随机|随便|任意/.test(t) && n > 0) && !rankPick && (allScope || board)) {
        out.play = true;
        if (allScope) out.take = Math.min(200, n || 30);
        else if (n) out.take = Math.min(500, n);
        else out.whole = true;
        if (/随机|随便|随意/.test(t)) out.random = true;
      }
      return out;
    }
    case 'chart.new': return { view: 'new' };
    case 'chart.rise': return { view: 'rise' };
    case 'chart.play_index': {
      if (!idx) return null;
      return { play: true, index: idx };
    }
    case 'chart.play_keyword': {
      const q = extractQuery(t);
      if (!q) return null;
      return { play: true, keyword: q };
    }
    /* 2026-12-10（用户口径）：跨平台对比默认只看中文歌，不让欧美/日韩霸屏；
       只有句子里明确提到英文/欧美/外语才把它们放回来。 */
    case 'cross.crossUp': return { kind: 'crossUp', win: winOf(t), lang: crossLangOf(t) };
    case 'cross.risers': return { kind: 'risers', win: winOf(t), lang: crossLangOf(t) };
    case 'cross.movers': return { kind: 'movers', win: 'h', lang: crossLangOf(t) };
    case 'cross.newSongs': return { kind: 'newSongs', win: winOf(t), lang: crossLangOf(t) };
    case 'cross.steady': return { kind: 'steady', win: winOf(t), lang: crossLangOf(t) };
    case 'search.query': {
      const q = extractQuery(t);
      return q ? { keyword: q } : null;
    }
    case 'taste.overview': return {};
    case 'taste.song': {
      const q = extractQuery(t);
      return q ? { keyword: q } : {};
    }
    case 'ledger.query': {
      const q = extractQuery(t);
      return q ? { keyword: q } : {};
    }
    case 'quiet.read': return {};
    case 'reco.read': return {};
    case 'reco.refresh': return { refresh: true };
    case 'ctl.pause': return { action: 'pause' };
    case 'ctl.resume': return { action: 'play' };
    case 'ctl.next': return { action: 'next' };
    case 'ctl.prev': return { action: 'prev' };
    case 'chain.toggle': {
      /* 4.0.28（用户口径 2026-12-12）：
         ① 问状态（「自动点歌还开着吗」「接力关了吗」）→ 只报现状，别真去改设置；
         ② 明确要开关才动 —— 「关」优先判，「关掉自动点歌」里也有「点歌」两个字。 */
      const asking = /吗|么|呢|没|状态/.test(t)
        && !/打开|开启|开起来|开一下|开吧/.test(t) && !/关掉|关闭|关一下|关了吧/.test(t);
      if (asking) return {};
      if (/关|停|别|不要|不用|关了/.test(t)) return { on: false };
      if (/开|启|打开|接/.test(t)) return { on: true };
      return {}; // 含糊 → 只报现状
    }
    case 'ctl.queue': return { action: 'list' };
    case 'ctl.volume': {
      const m = t.match(/([0-9]{1,3})/);
      if (m) return { action: 'volume', volume: Math.max(0, Math.min(100, Number(m[1])) ) };
      /* 4.0.40（用户口径）：没有数字的「大一点 / 小一点 / 最大 / 最小」也要能动。
         相对量这里只给 step，当前音量由后端现读（playerctl 的 curVolumeOf），
         读不到就让后端自己走 up/down。以前这里 return null，等于「听懂了但什么都不做」。 */
      if (/最大|拉满|全开|开到顶/.test(t)) return { action: 'volume', volume: 100 };
      if (/最小|关到最低|调到最低/.test(t)) return { action: 'volume', volume: 0 };
      const up = /(大|响|高|升|加|开大|调高)/.test(t);
      const down = /(小|低|轻|降|减|关小|调低)/.test(t);
      if (up && !down) return { action: 'volume', step: 10 };
      if (down && !up) return { action: 'volume', step: -10 };
      return null;
    }
    case 'ctl.mode': {
      const mode = /单曲循环/.test(t) ? 'single'
        : /列表循环|循环播放/.test(t) ? 'loop'
          : /随机|乱序/.test(t) ? 'shuffle'
            : /顺序/.test(t) ? 'off' : '';
      return mode ? { action: 'mode', mode } : null;
    }
    case 'ctl.jump': return idx ? { action: 'jump', index: idx } : null;
    case 'ctl.remove': return idx ? { action: 'remove', index: idx } : null;
    case 'source.status': return {};
    case 'source.switch': {
      for (const [re, target] of TARGET_MAP) if (re.test(t)) return { target };
      return {}; // 含糊 → 只报现状与选项
    }
    case 'lyric.toggle': {
      if (/关/.test(t)) return { on: false };
      if (/开/.test(t)) return { on: true };
      return null;
    }
    case 'lyric.size': {
      const m = t.match(/([0-9]{1,2})/);
      if (m) return { lyricSize: Number(m[1]) };
      if (/大/.test(t)) return { lyricSize: 32 };
      if (/小/.test(t)) return { lyricSize: 22 };
      return null;
    }
    case 'lyric.rows': {
      if (/双行|两行/.test(t)) return { rows: 'double' };
      if (/单行|一行/.test(t)) return { rows: 'single' };
      return null;
    }
    case 'lyric.layout': {
      if (/竖/.test(t)) return { layout: 'column' };
      if (/横/.test(t)) return { layout: 'bar' };
      return null;
    }
    case 'lyric.opacity': {
      const m = t.match(/([0-9]{1,3})/);
      if (m) return { opacity: Math.max(0, Math.min(100, Number(m[1])) ) };
      if (/透明|淡/.test(t)) return { opacity: 50 };
      return null;
    }
    default: return null;
  }
}

function winOf(t) {
  if (/这小时|这一小时|近一小时|一小时/.test(t)) return 'h';
  if (/这周|这一周|上周|一周/.test(t)) return 'week';
  return 'day';
}

/* ---------------- 对外：路由 ---------------- */
const capOf = (id) => CAPS.find((c) => c.id === id);

/**
 * 路由一句话。返回：
 *   { hit:true, cap, tool, args, answers }   —— 可以直接执行
 *   { hit:false, reason, top }               —— 没动，理由给模型看
 *   { hit:false, noOllama:true }             —— 向量服务不可用
 */
export async function routeText(text, cfg, allTools) {
  const t = String(text || '').trim();
  if (!t) return { hit: false, reason: '空话' };

  /* 0) 一级入口先抽音源：源是播放参数，不参与「单曲 / 歌单」判断。
     只有句子里确实有播放动词、且剥掉源词后还剩内容时才清洗；
     「网易云热歌榜」「换到酷狗」这类保持原句，交给读榜/换源各自处理。 */
  const picked = playSourceOf(t);
  const playSrc = picked.src;
  const rt = picked.text;

  /* 0) 大模型的第一级标记：只分「单曲 / 歌单」，字段直接来自纠正后的原话。
     标记在，就不再跑硬规则和向量，后台按 kind 确定性地走。 */
  const mk = takeMark(rt);
  if (mk) {
    const p = mk.parts;
    if (mk.kind === 'Q') {
      const q = String(p[0] || '').trim().slice(0, 40);
      if (q) {
        return {
          hit: true,
          cap: 'search.query',
          cluster: 'search.query',
          tool: 'netease_search',
          args: { keyword: q },
          score: 1,
          margin: 1,
          how: 'mark',
          top: [{ id: 'search.query', score: 1 }],
        };
      }
    }
    if (mk.kind === 'S' && (p[0] || p[1])) {
      return {
        hit: true,
        cap: 'play.song',
        cluster: 'play.song',
        tool: 'netease_play',
        args: withSource(p[0]
          ? { songs: [{ name: p[0], ...(p[1] ? { artist: p[1] } : {}) }] }
          : { artist: p[1], one: true }, playSrc, 'play.song'),
        score: 1,
        margin: 1,
        how: 'mark',
        top: [{ id: 'play.song', score: 1 }],
      };
    }
    if (mk.kind === 'B') {
      const items = String(p[0] || '').split(/[;；]/).map((seg) => {
        const [name, artist] = String(seg).split('|').map((x) => String(x || '').trim());
        return name ? { name, ...(artist ? { artist } : {}) } : null;
      }).filter(Boolean).slice(0, 20);
      if (items.length) {
        return {
          hit: true,
          cap: 'play.batch',
          cluster: 'play.song',
          tool: 'netease_play',
          args: withSource({ songs: items }, playSrc, 'play.batch'),
          score: 1,
          margin: 1,
          how: 'mark',
          top: [{ id: 'play.batch', score: 1 }],
        };
      }
    }
    if (mk.kind === 'P' && p[0]) {
      return {
        hit: true,
        cap: 'playlist.hot',
        cluster: 'playlist.hot',
        tool: 'netease_play',
        args: withSource({
          playlistSubject: { subject: p[0], flavor: p[1] || '', start: p[2] || '' },
          text: mk.body,
        }, playSrc, 'playlist.hot'),
        score: 1,
        margin: 1,
        how: 'mark',
        top: [{ id: 'playlist.hot', score: 1 }],
      };
    }
  }

  /* 0) 「三首都放 / 这三首都排上」——没点名，但「都 + 首」指的是上一句列的歌。
     2026-12-11 现场：他说「三首都放」，ASR 听成「三首都话」，SELECTION_RE 不认，
     向量又判成闲聊（0.69 没过）→ 模型只好一条条点、最后拿闹钟当队列。
     这里不看「放」这个字，只要带「首」和「都/全」就直接按上一句的列表全部排上。 */
  if (/首/.test(rt) && /都|全/.test(rt) && rt.length <= 16 && !/不|别|换|切/.test(rt) && Date.now() - LAST_LIST.at < LAST_TTL) {
    const items = (LAST_LIST.items || []).slice(0, 6);
    if (items.length >= 1) {
      const srcs = [...new Set(items.map((x) => x.source).filter(Boolean))];
      const args = {
        songs: items.map((x) => ({
          name: x.name,
          ...(x.artist ? { artist: x.artist } : {}),
          ...(x.id ? { id: String(x.id) } : {}),
          ...(x.source ? { source: String(x.source) } : {}),
        })),
      };
      if (srcs.length === 1) args.preferSource = srcs[0];
      LAST_LIST = { at: 0, items: [] };
      return {
        hit: true,
        cap: 'play.song',
        cluster: 'play.song',
        tool: 'netease_play',
        args: withSource(args, playSrc, 'play.song'),
        score: 1,
        margin: 1,
        how: 'selection-all',
      };
    }
  }

  /* 0) 承接上一句的选择：「第一首」「选一」「全都放」——用上一句列表里抽出来的歌名去放 */
  if (SELECTION_RE.test(rt)) {
    const pick = selectionIndex(rt);
    const fresh = Date.now() - LAST_LIST.at < LAST_TTL;
    const items = fresh ? (LAST_LIST.items || []) : [];
    if (pick && items.length) {
      const chosen = pick.all ? items.slice(0, 6) : [items[pick.index - 1]].filter(Boolean);
      if (chosen.length) {
        const srcs = [...new Set(chosen.map((x) => x.source).filter(Boolean))];
        /* 4.0.27：他点的是清单里的「第几条」——那一条的源和 ID 一起带过去，别只带歌名。 */
        const args = {
          songs: chosen.map((x) => ({
            name: x.name,
            ...(x.artist ? { artist: x.artist } : {}),
            ...(x.id ? { id: String(x.id) } : {}),
            ...(x.source ? { source: String(x.source) } : {}),
          })),
        };
        if (srcs.length === 1) args.preferSource = srcs[0]; // 榜单的源已经定了，别再跨源搜
        LAST_LIST = { at: 0, items: [] };
        return {
          hit: true,
          cap: 'play.song',
          cluster: 'play.song',
          tool: 'netease_play',
          args: withSource(args, playSrc, 'play.song'),
          score: 1,
          margin: 1,
          how: 'selection',
        };
      }
    }
    return { hit: false, reason: fresh ? '上一句列的数目不够，没这首' : '没接上上一句（上一句不是列歌，或隔了太久）' };
  }

  /* 1) 硬规则：说了具体歌名就直接认，不再让向量去猜 */
  const hard = hardRoute(rt);
  if (hard) {
    const hitCap = capOf(hard.cap);
    return {
      hit: true,
      cap: hard.cap,
      cluster: hard.cap,
      tool: hitCap.tool,
      args: withSource(hard.args, playSrc, hard.cap),
      score: 1,
      margin: 1,
      how: 'hard',
      top: [{ id: hard.cap, score: 1 }],
    };
  }

  const m = await match(rt, cfg);
  if (!m.ok) return { hit: false, noOllama: true, reason: m.reason };

  const best = m.clusters[0];
  const cap = capOf(best.id);
  const name = capOf(m.top[0].id);

  if (!cap || cap.id === 'none' || m.clusters[1] && m.clusters[1].k === 'none' && best.k === 'none') {
    return { hit: false, reason: '像闲聊', top: m.top };
  }
  if (best.score < T_FIRE || m.margin < M_FIRE) {
    return { hit: false, reason: `把握不够（${best.score.toFixed(2)} / 间隔 ${m.margin.toFixed(2)})`, top: m.top };
  }
  if (m.blocked) {
    return { hit: false, reason: '没带动作词或在问事情', top: m.top };
  }
  /* play.source_once 和换源还要看原句里的源词；其余播放能力用剥掉源词后的句子抽参数。 */
  const argText = (id) => ((playSrc && id !== 'play.source_once' && !String(id).startsWith('source.')) ? rt : t);
  const args = buildArgs(name ? name.id : cap.id, argText(name ? name.id : cap.id), cfg);
  if (!args) {
    return { hit: false, reason: `听懂了要「${cap.say}」，但参数没抽出来`, cap: cap.id, top: m.top };
  }
  // 执行：优先用句内最高那个具体能力（同簇里挑最像的），参数按它抽
  let exec = name && name.id !== 'none' ? name : cap;
  let execArgs = withSource(buildArgs(exec.id, argText(exec.id), cfg) || args, playSrc, exec.id);
  /* 盯着语种说的（英语/日语/粤语…）却落到中文榜单动作上 → 换成那一路的语种榜 */
  const langHit = langOf(rt);
  if (langHit && ['chart.rise', 'chart.new', 'chart.top', 'reco.read', 'reco.refresh', 'play.random_one', 'play.random_n'].includes(exec.id)) {
    exec = capOf('chart.top');
    execArgs = { view: 'top', board: langHit.board, lang: langHit.board, limit: 10 };
  }
  /* 列歌的动作记下来，下一句「第一首」才能接上 */
  if (['search.query', 'chart.top', 'chart.new', 'chart.rise'].includes(exec.id)) {
    LAST_LIST = { at: Date.now(), cap: exec.id, args: execArgs };
  }
  return {
    hit: true,
    cap: exec.id,
    cluster: langHit ? 'reco' : best.k,
    tool: exec.tool,
    args: execArgs,
    score: best.score,
    margin: m.margin,
    top: m.top,
  };
}

/** 查能力：给一点线索，返回能力清单里最像的几条（含参数说明） */
export async function helpText(query, cfg) {
  const t = String(query || '').trim();
  if (!t) return '问什么？比如「想查榜」「换音源」「调歌词」。';
  const m = await match(t, cfg);
  if (!m.ok) return `向量服务连不上（${m.reason || 'Ollama 没起'}），先用 netease_do 试一句。`;
  const rows = m.top.filter((x) => x.score >= T_HELP && x.id !== 'none').slice(0, 4);
  if (!rows.length) return `没对上「${t}」。能干的：放歌 / 读榜 / 跨平台变化 / 暂停继续切歌 / 音量队列 / 换音源 / 歌词窗 / 搜歌 / 推荐 / 听歌记录。`;
  const lines = rows.map((r, i) => `${i + 1}. ${capOf(r.id).say}（${r.id}，匹配 ${r.score.toFixed(2)}）`);
  return `「${t}」最接近这几项：\n${lines.join('\n')}\n直接把那句话丢给 netease_do 就行，参数它自己抽。`;
}

function logRoute(rec) {
  try {
    event('intent.route', rec || {});
  } catch { /* 日志失败不影响功能 */ }
}

/* ---------------- 对外：两个工具 ---------------- */
/* 2026-12-22（用户口径）：标记的写法与判定口径**只在 `ENV_PROMPT.md`（面板「陪听 · 用法」）里维护**，
   这份工具说明只留「怎么用 text」+ 一条用法页没写死的边界，别再在这里重抄一遍标记表
   （原来两份各讲一遍，62 段 10 字以上重合成白占上下文）。以后改标记 = 改用法页，这里不用动。 */
export const DO_DECL = {
  name: 'netease_do',
  description: '陪听的全部入口，不止放歌。text 第一行写标记，第二行起原样写纠正错字后的原句；'
    + '**`[S]` / `[B]` / `[P]` / `[Q]` 的写法、判定口径与各种口吻怎么套，全在系统前缀「陪听 · 用法」里，照它判，别自己另立一套。**\n'
    + '歌单标记只判到「要一批歌」这一层 —— 挑哪张歌单、用哪个音源、加多少首，都由后台决定，你不要填。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '第一行是标记（[S]… / [B]… / [P]… / [Q]…），第二行起是纠正错别字后的用户原话；判断不了就不写标记，只传原话' },
      now: { type: 'string', description: '可选：在放什么/第几秒' },
      ask: {
        type: 'string',
        enum: ['chart', 'taste', 'ledger', 'source', 'lyric', 'reco', 'queue', 'cross', 'search', 'quiet'],
        description: '查询类的域（取值与口径见系统前缀「陪听 · 用法」）；放歌不填，别再自己编参数。',
      },
      route: {
        type: 'string',
        enum: ['artist_all', 'artist_start', 'artist_one', 'song', 'playlist'],
        description: '可选。只有放歌类才填，查榜单/口味/账本/音源/歌词/推荐/接力一律不填。有标记时也不用填；没有标记时按你判断填：整批歌/歌手歌单/曲风/方言=playlist，具体一首歌=song，其余细分用 artist_all / artist_start / artist_one。',
      },
      artist: { type: 'string', description: '可选：route 对应的歌手名；必须是原句里出现的名字' },
      song: { type: 'string', description: '可选：route=song 时具体歌名；必须是原句里出现的歌名' },
      startSong: { type: 'string', description: '可选：route=artist_start 时从哪首开始；必须是原句里出现的歌名' },
    },
    required: ['text'],
  },
  tags: ['act'],
};

/* 第一级标记：模型只判「单曲 / 多首 / 歌单 / 搜索」，后台按标记直接分派，不再猜语义。
   第一行 [S]歌名|歌手、[B]…、[P]主体|口味|起点 或 [Q]关键词；第二行起是纠正后的原话。 */
function takeMark(text) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/);
  const head = String(lines[0] || '').trim();
  const m = head.match(/^\[(S|P|B|Q)\]\s*(.*)$/i);
  if (!m) return null;
  const kind = m[1].toUpperCase();
  /* B 里面用 ; 分隔每首，不能按 | 切散。 */
  const parts = kind === 'B' ? [String(m[2] || '')] : String(m[2] || '').split('|').map((x) => x.trim());
  const body = lines.slice(1).join('\n').trim();
  return { kind, parts, body, raw: body || raw };
}

/* 大模型先判、后台复核：字段必须真的出现在原句里，冲突就整条作废，回退原路由。 */
const PLAN_ROUTES = new Set(['artist_all', 'artist_start', 'artist_one', 'song']);
const PLAN_FLAT = (s) => String(s || '').toLowerCase().replace(/[\s·.,，。:：'"“”《》「」()（）[\]【】\-_/]/g, '');
const PLAN_HAS = (text, word) => !!word && PLAN_FLAT(text).includes(PLAN_FLAT(word));
const PLAN_NAME = (s) => String(s || '').trim()
  .replace(/^[《「]|[》」]$/g, '')
  .replace(/^(?:一首|两首|几首|这首|那首)\s*/, '')
  .replace(/\s*(?:一首|两首|几首|这首|那首)$/, '')
  .trim();
const PLAN_GENERIC_SONG = /^(歌|歌曲|音乐|曲子|歌单|一首歌|两首歌|几首歌|这首歌|那首歌)$/;

function planFromArgs(args, text) {
  const route = String((args && args.route) || '').trim();
  if (!PLAN_ROUTES.has(route)) return null;
  const artist = PLAN_NAME(args && args.artist);
  const song = PLAN_NAME(args && args.song);
  const startSong = PLAN_NAME(args && args.startSong);

  if (route === 'artist_all' || route === 'artist_one') {
    if (!artist || !PLAN_HAS(text, artist) || song || startSong) return null;
    if (/一首|两首|几首|这首|那首|歌曲|歌单|的歌/.test(artist) || ARTIST_GENERIC.test(artist)) return null;
    return {
      hit: true, cap: 'play.artist', cluster: 'play.artist', tool: 'netease_play',
      args: { artist, ...(route === 'artist_one' ? { one: true } : {}) },
      score: 1, margin: 1, how: 'llm', top: [{ id: 'play.artist', score: 1 }],
    };
  }

  if (route === 'artist_start') {
    if (!artist || !startSong || !PLAN_HAS(text, artist) || !PLAN_HAS(text, startSong)) return null;
    if (song || !/从|由/.test(text)) return null;
    if (/一首|两首|几首|这首|那首|歌曲|歌单|的歌/.test(artist) || ARTIST_GENERIC.test(artist)) return null;
    return {
      hit: true, cap: 'play.artist', cluster: 'play.artist', tool: 'netease_play',
      args: { artist, startSong },
      score: 1, margin: 1, how: 'llm', top: [{ id: 'play.artist', score: 1 }],
    };
  }

  if (route === 'song') {
    if (!song || PLAN_GENERIC_SONG.test(song) || !PLAN_HAS(text, song) || startSong) return null;
    if (artist && (!PLAN_HAS(text, artist) || /一首|两首|几首|这首|那首|歌曲|歌单|的歌/.test(artist))) return null;
    return {
      hit: true, cap: 'play.song', cluster: 'play.song', tool: 'netease_play',
      args: { songs: [artist ? { name: song, artist } : { name: song }] },
      score: 1, margin: 1, how: 'llm', top: [{ id: 'play.song', score: 1 }],
    };
  }
  return null;
}

export const HELP_DECL = {
  name: 'netease_help',
  description: '拿不准时问：能做什么、要什么参数。',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: '想问的说法' } },
    required: ['query'],
  },
  tags: ['read'],
};

export function parseCandidates(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(?:\d{1,2}|[①②③④⑤⑥⑦⑧⑨⑩])[.、)]?\s*([^/\n]{1,50}?)\s*\/\s*([^（，,、\n]{1,40})/);
    if (m && m[1]) {
      const name = m[1].trim().replace(/^《|》$/g, '');
      const artist = m[2].trim().replace(/^《|》$/g, '').replace(/\s*（.*$/, '');
      if (name && !out.some((x) => x.name === name && x.artist === artist)) out.push({ name, artist });
    }
  }
  return out.slice(0, 6);
}

/* 2026-12-22（用户口径）：查询类不走自由文本猜 —— 模型在 ask 里直接报域，
   域内细分交给 askCapOf，参数交给 hardRoute / buildArgs，返回真数据。
   放歌类不受影响（标记、route、向量三条原路都保留）。 */
function askPlan(args, text) {
  const d = String((args && args.ask) || '').trim().toLowerCase();
  if (!d || !ASK_DOMAINS.includes(d)) return null;
  const hard = hardRoute(text);
  const cap = hard && domainOfCap(hard.cap) === d ? hard.cap : askCapOf(d, text);
  if (!cap) return null;
  const a = (hard && hard.cap === cap ? hard.args : null) || buildArgs(cap, text) || {};
  return {
    hit: true, cap, cluster: domainOfCap(cap), tool: CAP_TOOL.get(cap) || '', args: a,
    score: 1, margin: 1, how: 'llm-ask', top: [{ id: cap, score: 1 }],
  };
}

export function makeIntentTools(world, allTools) {
  const byName = new Map(allTools.map((x) => [x.name, x]));
  const cfg = () => (world && world.ctx && world.ctx.cfg) || {};

  const call = async (name, args) => {
    const tool = byName.get(name);
    if (!tool || typeof tool.handler !== 'function') return `内部没有 ${name} 这个工具。`;
    try { return await tool.handler(args || {}); } catch (e) { return `执行 ${name} 出错：${(e && e.message) || e}`; }
  };

  const doTool = {
    ...DO_DECL,
    handler: async (args) => {
      const text = String((args && args.text) || '').trim();
      /* 有第一级标记时，标记优先：route / ask 字段再填也别把标记判的结果盖掉。
         查询类（ask 有值）优先于 route：模型报域，后台自己细分动作。 */
      const picked = playSourceOf(text);
      const plan0 = takeMark(text) ? null : (askPlan(args, text) || planFromArgs(args, text));
      const plan = plan0 ? { ...plan0, args: withSource(plan0.args, picked.src, plan0.cap) } : null;
      const r = plan || await routeText(text, cfg(), allTools);
      if (plan) {
        logRoute({ text, hit: true, how: plan.how || 'llm', cap: plan.cap, route: String(args.route || ''), tool: plan.tool, args: plan.args });
      } else if (args && args.route) {
        /* 大模型填了 route 但字段对不上原句：复核不通过，按原路由走，不硬信。 */
        logRoute({ text, hit: false, how: 'llm-reject', reason: 'route 字段复核不通过', cap: '', top: [] });
      }
      if (!r.hit) {
        logRoute({ text, hit: false, reason: r.reason, cap: r.cap || '', top: (r.top || []).slice(0, 3).map((x) => `${x.id}:${x.score.toFixed(2)}`) });
        if (r.noOllama) return '本地向量服务没起来（Ollama 11434），这句话没法判断；先正常聊天，或者把 Ollama 起来再试。';
        return `（没动）${r.reason}。要不要说得再具体点？比如「放周杰伦的七里香」「看热歌榜」「声音调到 40」。`;
      }
      /* 2026-12-10（用户口径）：刚列过的歌，报名字放的时候按榜单里那个 id + 源直放，
         不要再拿歌名去三家搜（原来「放两个我」就是这么绕一圈、还要补候选）。 */
      if (r.tool === 'netease_play' && r.args && Array.isArray(r.args.songs)) {
        const explicitSrc = String(r.args.source || '').trim();
        const srcs = [];
        const songs = r.args.songs.map((s) => {
          if (!s || !s.name) return s;
          /* 用户这次点名了音源：缓存里的 id/source 可能是别家的，不能拿来串源；按名字在这家重搜。 */
          if (explicitSrc) return { ...s, source: explicitSrc, id: '' };
          if (s.id) return s;
          const hit = findListing(s.name, s.artist);
          if (!hit || !hit.id) return s;
          if (hit.source) srcs.push(hit.source);
          /* 4.0.27：缓存里记的是「哪一条、哪个源」，源要跟着 id 一起往下传，别只剩 preferSource。 */
          return {
            ...s,
            name: hit.name,
            artist: s.artist || hit.artist,
            id: hit.id,
            ...(hit.source ? { source: hit.source } : {}),
          };
        });
        const one = [...new Set(srcs)];
        const extra = {};
        if (one.length === 1 && !r.args.preferSource && !r.args.source) extra.preferSource = one[0];
        r.args = { ...r.args, songs, ...extra };
      }
      let out = await call(r.tool, r.args);
      let txt = String(out);
      /* 只报了歌名、对面有好几个版本时：取候选第一条，把歌手补上再放一次。
         2026-12-10 现场：英文名《Take Me Hand》只报歌名 → handler 回「先别放，有 5 个版本」，
         然后就卡在那儿了，人以为「英文名放不了」。 */
      if (r.cap === 'play.song' && /没指定谁唱的|好几个版本|个版本|候选（|请按这里的正式歌名/.test(txt)) {
        const cands = parseCandidates(txt);
        const want = (r.args && Array.isArray(r.args.songs) && r.args.songs[0]) || {};
        const pick = cands[0];
        if (pick && pick.name && (pick.name !== String(want.name || '') || pick.artist !== String(want.artist || ''))) {
          /* 4.0.27：候选如果登记过，就按那条的源+ID 重试一次；没登记才只带歌名歌手。 */
          const reg = findListing(pick.name, pick.artist);
          const line = { name: pick.name, artist: pick.artist };
          if (reg && reg.id) {
            line.id = String(reg.id);
            if (reg.source) line.source = String(reg.source);
          }
          const retry = await call('netease_play', { songs: [line] });
          txt = `${String(retry)}\n（只给了歌名，按候选第一条「${pick.name} / ${pick.artist}」试的。）`;
        }
      }
      /* 列了歌就记一下，下一句「第一首」才接得上 */
      if (LISTING_CAPS.includes(r.cap)) {
        const items = parseItems(txt);
        LAST_LIST = items.length ? { at: Date.now(), cap: r.cap, items } : { at: 0, cap: '', items: [] };
      }
      logRoute({ text, hit: true, cap: r.cap, score: r.score, margin: r.margin, tool: r.tool, args: r.args, how: r.how || 'vec' });
      return txt;
    },
  };

  const helpTool = {
    ...HELP_DECL,
    handler: async (args) => helpText((args && args.query) || '', cfg()),
  };

  return [doTool, helpTool];
}


