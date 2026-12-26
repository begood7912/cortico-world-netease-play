/**
 * 设置项的唯一定义（0.16.96）。
 *
 * 以前同一个默认值写在三处：index.js 的 defaults()（宿主设置页用）、settingspanel.js 的
 * DEFAULTS（自己那一页用）、world.js 的 BOOL_DEFAULTS（运行时的兜底）。三处靠注释约定一致，
 * 改一处漏两处是迟早的事。这里收成一份：类型、默认值、范围、归属分组、影响的块、说明文字 ID。
 *
 * 用法：
 *   DEFAULTS      —— 全部键的默认值（对象）
 *   SETTING_KEYS  —— 可写白名单，顺序仍是「布尔 → 数字 → 文本」
 *   RANGES        —— 数字键的上下限
 *   PROMPT_KEYS   —— 六段提示词
 *
 * 说明文字不在这里写死，只存 ID（set.<键>.title / set.<键>.desc），
 * 等 strings 那一块建好后由它出文字；现在前端仍然读自己那份文案，两边不冲突。
 *
 * 注意 amount：index.js 的宿主设置页仍保留自己的一份 defaults，其中 vramMode 是 'auto'，
 * 这里按实际使用的一页取 'eco'。合并那两处之前必须先定哪个为准（已知差异，未擅自改）。
 */
import { DEFAULT_CHART_IDS } from './charts.js';

const t = (key) => ({ titleId: `set.${key}.title`, descId: `set.${key}.desc` });

/** 一条：type 只认 bool / int / str / text；group 用于设置页分组；affects 用 manifest 的七面。 */
const def = (key, type, def_, extra = {}) => [key, { key, type, default: def_, ...t(key), ...extra }];

export const SETTING_SCHEMA = Object.fromEntries([
  // 陪听（accompany）
  // 0.17.43（D4）：下面两个是**历史键**，设置页已无入口，只在老配置/代码判断里保留：
  //   cardHear —— 0.16.44 那版的卡② 单开关，cards.js 仍尊重它（关过的人升级后不该自己又开口）
  //   sayHead  —— 0.16.56 拆出来的，已不参与任何判断，纯兼容
  // 想彻底删要同时改 cards.js 的判定和存量 config，别只删这里。
  def('cardsOn', 'bool', true, { group: 'accompany', affects: ['cards', 'voice'] }),
  def('cardHear', 'bool', true, { group: 'accompany', affects: ['cards'] }),
  def('cardFeel', 'bool', true, { group: 'accompany', affects: ['cards'] }),
  def('cardComment', 'bool', true, { group: 'accompany', affects: ['cards'] }),
  // 0.1.47（用户口径）：酷狗评论区有「有图」筛选；接口没有这个参数，按 images 非空本地筛。
  // 默认打开：酷狗下只取点赞最高的那条图评论；网易云不受影响。
  def('cardCommentPic', 'bool', true, { group: 'accompany', affects: ['cards'] }),
  def('cardsPreview', 'bool', true, { group: 'accompany', affects: ['cards'] }),
  def('showLiked', 'bool', true, { group: 'accompany', affects: ['cards', 'panel'] }),
  def('sayHead', 'bool', true, { group: 'accompany', affects: ['cards', 'voice'] }),
  def('sayBody', 'bool', true, { group: 'accompany', affects: ['cards', 'voice'] }),
  def('sayBodyFirst', 'bool', false, { group: 'accompany', affects: ['cards', 'voice'] }),
  def('announce', 'bool', true, { group: 'accompany', affects: ['cards', 'voice'] }),
  // 安静时间（0.17.11）：这段时间一句都不出声，自动推歌也不触发；后台刷新照常
  def('quietStart', 'str', '23:00', { group: 'accompany', affects: ['cards', 'voice', 'chain'] }),
  def('quietEnd', 'str', '07:00', { group: 'accompany', affects: ['cards', 'voice', 'chain'] }),
  def('quietOn', 'bool', false, { group: 'accompany', affects: ['cards', 'voice', 'chain'] }),

  // 接力与此刻（chain）
  def('selfPick', 'bool', true, { group: 'chain', affects: ['cards', 'panel'] }),
  def('idleFirstMin', 'int', 5, { group: 'chain', range: [1, 240], affects: ['cards', 'panel'] }),
  // 0.17.61（用户口径）：刚开机那阵子不发安静提示 —— 模型和向量还没算完（1 分钟不够）。0 = 不拦。
  def('idleBootGuardMin', 'int', 5, { group: 'chain', range: [0, 60], affects: ['cards', 'panel'] }),
  def('idleRepeatMin', 'int', 60, { group: 'chain', range: [0, 1440], affects: ['cards', 'panel'] }),
  def('askTwoOnly', 'bool', false, { group: 'chain', affects: ['cards', 'panel'] }),
  // 4.0.38（用户口径 2026-12-09）：每小时榜单变动主动开口 —— 上一整点 vs 这一整点，涨幅过这个门槛就问一句。
  // 不管当前有没有在听歌；同一首 6 小时内不重复问。
  def('chartRise', 'bool', false, { group: 'chain', affects: ['cards', 'voice', 'panel'] }),
  def('chartRiseMin', 'int', 10, { group: 'chain', range: [1, 200], affects: ['cards', 'panel'] }),
  // 4.0.39（用户口径 2026-12-09）：每小时最多开口几次 —— 每次都要花一次模型调用（token），不是本机算出来的。
  def('chartRisePerHour', 'int', 1, { group: 'chain', range: [1, 3], affects: ['cards', 'panel'] }),
  def('chainPick', 'bool', true, { group: 'chain', affects: ['chain', 'panel'] }),
  def('chainSpeak', 'bool', true, { group: 'chain', affects: ['chain', 'voice'] }),
  // 0.17.33：接力挑歌的来源二选一 —— 'reco' = 卡①「今天听点什么」，'wx' = 卡片5「按天气听点什么」
  def('chainSource', 'str', 'reco', { group: 'chain', affects: ['chain', 'panel'] }),
  def('chainPlaylist', 'bool', false, { group: 'chain', affects: ['account', 'chain'] }),
  def('chainClearDaily', 'bool', true, { group: 'chain', affects: ['account'] }),
  def('chainClearHour', 'int', 6, { group: 'chain', range: [0, 23], affects: ['account'] }),
  // AI 设置（0.17.2）：随机播放请求 → 用 AI 推荐 + 自动开启接力
  def('aiRandomChain', 'bool', true, { group: 'ai', affects: ['chain', 'reco', 'cards'] }),
  // 0.17.10：发给 AI 的前置语句（netease_play 的工具说明：怎么挑歌、放好以后怎么说）。
  // 留空 = 用 tools.js 里那份默认，一个字都不改。
  def('aiPlayPrompt', 'str', '', { group: 'ai', affects: ['cards', 'chain'] }),
  def('chainCharts', 'str', DEFAULT_CHART_IDS.join(','), { group: 'chain', affects: ['reco', 'chain'] }),
  /* 0.1.37（用户口径）：酷狗那套榜单**另存一个键** —— 切音源时旧设置原样保留，
     只是当前不用它。默认 TOP500 + 飙升，跟酷狗目录里的默认一致。 */
  def('chainChartsKg', 'str', '8888,6666', { group: 'chain', affects: ['reco', 'chain'] }),
  /* 0.2.69（用户口径）：QQ 音乐那套榜也**另存一个键**，默认热歌 + 飙升（topid 26 / 62）。 */
  def('chainChartsQq', 'str', '26,62', { group: 'chain', affects: ['reco', 'chain'] }),
  /* 4.0.30：汽水 4 个官方榜另存一个键（默认热歌 + 新歌）。 */
  def('chainChartsQs', 'str', '7036274230471712007,7060812597884869927', { group: 'chain', affects: ['reco', 'chain'] }),
  /* 4.0.30：MPV·汽水的音质档（无损/最高/320k/128k），单独一个键。 */
  def('qishuiTier', 'str', '', { group: 'chain', affects: ['chain', 'cards'] }),
  /* 0.2.69：MPV·QQ 的音质档（320 / 128 / flac / ape），单独一个键。 */
  def('qqTier', 'str', '320', { group: 'chain', affects: ['chain', 'cards'] }),
  /* 0.1.36（用户口径）：播放器四选一 —— 歌从哪来（网易云/酷狗）× 谁来放（客户端/MPV）。
     实际写盘走「模型」页播放器卡的 playerSet（ctx.persist 不校验 schema），
     这里登记一份只是为了让 DEFAULTS 里也有它，别人 grep 得到。 */
  def('playerBackend', 'str', 'netease-client', { group: 'chain', affects: ['chain', 'reco', 'cards'] }),
  /* 0.1.38（用户口径）：音质只管 MPV·酷狗这一个后端（酷狗客户端自己不处理）。
     三档 sq / 320 / 128，选中即写即生效；下一次取链按档走，拿不到降一档。 */
  def('kugouTier', 'str', '320', { group: 'chain', affects: ['chain', 'cards'] }),
  /* 0.2.48（用户口径）：MPV·网易云也加音质三档；和酷狗各存一个键，切音源不互相覆盖。 */
  def('neteaseTier', 'str', '320', { group: 'chain', affects: ['chain', 'cards'] }),
  /* 0.2.20（用户口径）：MPV 那一条播放列表怎么留 ——
     clear = 每次点歌清空；keep = 永久保留，只往队尾加；limit = 固定上限，超了删最早的。
     默认 clear，保持 0.2.18 之前的行为。 */
  def('mpvListMode', 'str', 'clear', { group: 'chain', affects: ['chain', 'cards'] }),
  def('mpvListLimit', 'int', 20, { group: 'chain', range: [1, 500], affects: ['chain', 'cards'] }),
  /* 3.0.20（用户口径）：MPV 要不要「随宿主动作」。
     勾上（默认）= 第一次点歌拉起后就常驻，宿主退出/插件停用都不带走它，重启宿主不打断音乐；
     去掉 = 回到 3.0.17 的口径，宿主一停就把 MPV 一起收掉。
     MPV 早就跟宿主目录脱钩（detach.js 给独立 cwd + 干净 env），常驻也不会锁 resources。 */
  def('mpvKeepAlive', 'bool', true, { group: 'chain', affects: ['chain', 'panel'] }),
  /* 4.0.43（用户口径 2026-12-26）：播放时统一音量（响度均衡）。
     只对 MPV 四档生效（loudnorm 滤镜挂进 mpv 的音频链），客户端那两档插不进去。
     A/B 实测：原声换歌差 4.8~11.2 dB，开了以后 0.03~0.9 dB。默认关（多花一点 CPU）。 */
  def('mpvLoudNorm', 'bool', false, { group: 'chain', affects: ['chain', 'panel'] }),

  // 听歌（music）
  def('playlist', 'str', '', { group: 'music', affects: ['account', 'chain'] }),
  def('autoFav', 'bool', true, { group: 'music', affects: ['account'] }),
  def('favThreshold', 'int', 2, { group: 'music', range: [2, 20], affects: ['account'] }),
  /* 0.1.30（用户口径）：默认打勾 —— 没端口时自己退掉客户端再带端口重开。
     只有用户明确取消勾选才当「不许杀客户端」；存量里存着 false 的一律尊重（那是他自己关的）。 */
  def('allowRestart', 'bool', true, { group: 'music', affects: ['account'] }),
  /* 0.1.30（用户口径）：只把「网易云调试端口（CDP）」从设置项里拿掉了 —— 端口固定 9229，不再让人填。
     「允许脚本重启网易云」那个开关保留，行为不变（关着就不杀客户端）。
     代码里会在运行期把 cdpPort 补回内存（world.js），所以老配置里留下的端口值不会生效。
     想恢复成可填，把 webui/panel.js 里那行 cdpPort 加回来即可。 */
  def('clientExe', 'str', '', { group: 'music', affects: ['account'] }),
  /* 0.2.79：QQ 客户端安装目录常带版本号子目录（QQMusic2282.10.44.10），自动扫描兜不住时手填。 */
  def('qqClientPath', 'str', '', { group: 'music', affects: ['account'] }),
  /* 4.0.37（2026-12-21 用户口径）：酷狗客户端 KuGou.exe 也进酷狗账号卡。
     留空走 kugoulocate（注册表 Software\KuGou 的 AppPath/KuGou8 → 各盘 Program Files\KuGou\KGMusic → %LOCALAPPDATA%）。 */
  def('kugouExe', 'str', '', { group: 'music', affects: ['account', 'chain'] }),
  /* 3.0.6（用户口径）：此刻页「下载」存到哪。默认 D:\陪听MP3，
     用户可以在「播放器」卡里改，也可以点「选择文件夹…」走系统对话框挑。 */
  def('dlDir', 'str', 'D:\\陪听MP3', { group: 'music', affects: ['panel'] }),

  // 模型与语音（store）
  def('modelSource', 'str', 'local', { group: 'store', affects: ['cards', 'reco'] }),
  def('ollamaUrl', 'str', 'http://127.0.0.1:11434', { group: 'store', affects: ['cards', 'reco'] }),
  def('embedModel', 'str', '', { group: 'store', affects: ['reco'] }),
  def('vramMode', 'str', 'eco', { group: 'store', affects: ['cards', 'reco'] }),
  def('chatModel', 'str', '', { group: 'store', affects: ['cards'] }),
  /* 4.0.31：勾上后每次生成本机句子前先看 Ollama 当前已加载的聊天模型，
     有就直接用，没有才回退上面的 chatModel + vramMode。默认关，老机器行为不变。 */
  def('followLoadedModel', 'bool', false, { group: 'store', affects: ['cards'] }),
  def('ttsUrl', 'str', 'http://127.0.0.1:9880', { group: 'store', affects: ['voice'] }),
  /* 0.1.02（用户口径）：出声不再只有 GPT-SoVITS 一条路。'gpt' = 本机 HTTP 服务（原行为），
     'windows' = 系统自带 System.Speech（不要任何服务，音质看装没装中文语音包）。
     ttsVoice 两条路共用：gpt 那路是服务端 voice 名，windows 那路是 SAPI 语音名；空 = 各自默认。 */
  def('ttsEngine', 'str', 'gpt', { group: 'store', affects: ['voice'] }),
  def('ttsVoice', 'str', '', { group: 'store', affects: ['voice'] }),

  // 天气（0.17.25）：照「实时天气」配置页搬进来的几项，落在 worlds."netease-play" 里
  /* 0.17.68（用户口径）：这两个原来是「我这台机器填的值」被当成了默认 —— 发布出去等于把
     私人天气域名、常住城市一起发出去。默认必须是空的，由使用者自己填。 */
  def('qwApiHost', 'str', '', { group: 'store', affects: ['panel'] }),
  def('qwApiKey', 'str', '', { group: 'store', affects: ['panel'] }),
  def('qwInterval', 'int', 15, { group: 'store', range: [1, 240], affects: ['panel'] }),
  def('qwAlign', 'bool', false, { group: 'store', affects: ['panel'] }),
  def('qwAdmin', 'str', '', { group: 'store', affects: ['panel'] }),
  def('qwCountryCode', 'str', '', { group: 'store', affects: ['panel'] }),
  def('qwCity', 'str', '', { group: 'store', affects: ['panel'] }),

  // 提示词六段
  def('promptHearHead', 'text', '', { group: 'prompt', affects: ['cards'] }),
  def('promptHearTail', 'text', '', { group: 'prompt', affects: ['cards'] }),
  def('promptFeelHead', 'text', '', { group: 'prompt', affects: ['cards'] }),
  def('promptFeelTail', 'text', '', { group: 'prompt', affects: ['cards'] }),
  def('promptCommentHead', 'text', '', { group: 'prompt', affects: ['cards'] }),
  def('promptCommentTail', 'text', '', { group: 'prompt', affects: ['cards'] }),
]);

/** 全部键的默认值。 */
export const DEFAULTS = Object.fromEntries(
  Object.values(SETTING_SCHEMA).map((s) => [s.key, s.default]),
);

const keysOf = (...types) => Object.values(SETTING_SCHEMA).filter((s) => types.includes(s.type)).map((s) => s.key);

export const BOOL_KEYS = keysOf('bool');
export const INT_KEYS = keysOf('int');
export const PROMPT_KEYS = keysOf('text');
export const STR_KEYS = [...keysOf('str'), ...PROMPT_KEYS];

/** 数字键的上下限，与旧表逐项一致。 */
export const RANGES = Object.fromEntries(
  Object.values(SETTING_SCHEMA).filter((s) => s.type === 'int').map((s) => [s.key, s.range]),
);

/** 可写白名单：布尔 → 数字 → 文本，顺序与旧版一致（快照顺序不影响行为，只是好对照）。 */
export const SETTING_KEYS = [...BOOL_KEYS, ...INT_KEYS, ...STR_KEYS];

/** 某几块会影响哪些键 —— 与 manifest 的 AFFECTS 互为镜像，用于「改开关动了哪儿」的反查。 */
export function keysAffecting(face) {
  return Object.values(SETTING_SCHEMA).filter((s) => s.affects.includes(face)).map((s) => s.key);
}

/** 自检：键名唯一、范围只出现在数字项、影响面合法。返回问题数组（空 = 通过）。 */
export function lintSchema(allowedFaces = []) {
  const problems = [];
  const seen = new Set();
  for (const s of Object.values(SETTING_SCHEMA)) {
    if (seen.has(s.key)) problems.push(`重复的键：${s.key}`);
    seen.add(s.key);
    if (s.type === 'int' && !Array.isArray(s.range)) problems.push(`${s.key} 是数字项却没有范围`);
    if (s.type !== 'int' && s.range) problems.push(`${s.key} 不是数字项却带了范围`);
    if (!s.titleId || !s.descId) problems.push(`${s.key} 缺少文字 ID`);
    if (allowedFaces.length) {
      for (const f of s.affects) if (!allowedFaces.includes(f)) problems.push(`${s.key} 的影响面未定义：${f}`);
    }
  }
  if (SETTING_KEYS.length !== Object.keys(SETTING_SCHEMA).length) problems.push('白名单数量与定义数量不一致');
  return problems;
}



