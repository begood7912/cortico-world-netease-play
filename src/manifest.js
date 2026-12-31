/**
 * 总控制说明（0.16.96）。
 *
 * 这张表是整个插件的第一道判断：任何一次调用，先查这里，确认它属于「内部」还是
 * 「要对端」，再去执行。内部块只碰本机内存与 data；对端块必须经过 adapters，
 * 由 adapters 负责超时、重试与信封，业务层只看 {ok, data, error}。
 *
 * 原来的写法是「谁需要谁去 import」——结果是 world.js 同时连着 CDP、模型、TTS、
 * 宿主四类对端，改一处不知道会惊动谁。现在改成「先查表、再路由」：
 *
 *   route('cards')  → { kind: 'mixed', endpoints: ['model', 'voice'], block: ... }
 *   route('chain')  → { kind: 'internal', endpoints: [] }
 *   isEndpoint('voice') → true
 *
 * 表分四层二十七块（见说明书第八章 8.4）。status 为 planned 的是重构目标、
 * 目前还没有独立文件；current 的 entry 是当下真实存在的文件。
 *
 * 维护规矩：
 *   1. 新增能力先在这张表登记，再写代码；没登记的能力不允许被调用。
 *   2. 一个块只能声明一次；entry 里的文件必须真实存在（lint 会查）。
 *   3. kind 只有三种：internal（纯内部）、endpoint（纯对端）、mixed（两者都有）。
 *   4. affects 只允许用下面 AFFECTS 里列出的名字，禁止自造。
 */

/** 影响面：一块改动可能波及的七个方面。字符串即文档矩阵的列名。 */
export const AFFECTS = ['panel', 'settings', 'chain', 'cards', 'reco', 'account', 'voice'];

/** 六个对端。id 即 route() 返回的 endpoints 元素，adapters 目录按 id 一一对应。 */
export const ENDPOINTS = {
  host: { label: '宿主', via: 'World API 6：工具声明、灯轮询、用法文档', timeoutMs: 0 },
  netease: { label: '网易云', via: 'CDP 9229 + 单曲详情接口 + Python 账号写', timeoutMs: 3000 },
  kugou: { label: '酷狗', via: 'songsearch / songinfo / lyric / comment HTTP；取 token 走浏览器 CDP', timeoutMs: 3000 },
  model: { label: '模型', via: '本机 Ollama 11434 或 OpenAI 兼容云端', timeoutMs: 45000 },
  voice: { label: '语音', via: 'GPT-SoVITS 9880 → wav → 播放', timeoutMs: 8000 },
  proc: { label: '子进程', via: 'py / ps1 脚本，一次一条，串行', timeoutMs: 15000 },
};

/**
 * 二十七块的总表。
 * entry：当前真实文件（可多个）；status=planned 时为空数组。
 * note：一句话职责，和说明书里的模块表一一对应。
 */
export const MANIFEST = [
  // L1 接口层
  { id: 'index', layer: 'L1', status: 'current', kind: 'internal', entry: ['index.js', 'world.js', 'events.js', 'envprompt.js'], affects: ['panel', 'settings', 'chain', 'cards', 'reco', 'account', 'voice'], note: '包入口与装配；events.js 是事件自描述的唯一真源（推送与 describe 共用）；envprompt.js 启动时把宿主那份 worlds\\netease-play\\ENV_PROMPT.md 副本对齐成包内这份（备份后覆盖），解决「包改了、宿主还读旧说明」' },
  { id: 'tools', layer: 'L1', status: 'current', kind: 'internal', entry: ['tools.js', 'lastsongs.js'], affects: ['chain', 'account'], note: '工具 handler 与结果格式化；lastsongs.js 记最近一次列榜结果（TTL 10 分钟），让「放第一首/放某首」按榜单 id 直取' },
  { id: 'intent', layer: 'L1', status: 'current', kind: 'mixed', endpoints: ['model'], entry: ['intent.js'], affects: ['chain', 'voice', 'panel'], note: '两个语义入口 netease_do / netease_help：硬规则 + 43 项能力 195 条例句的 1024 维向量路由（bge-m3，本地 Ollama），命中后转给内部 handler；向量缓存 data\\intent-vec.json、路由记录进 data\\log\\app.log（scope=intent）' },
  { id: 'panel', layer: 'L1', status: 'current', kind: 'internal', entry: ['panel.js'], affects: ['panel'], note: '面板四个页签的快照，只读' },

  // L2 业务层
  { id: 'chain', layer: 'L2', status: 'current', kind: 'internal', entry: ['chain.js'], affects: ['panel', 'chain', 'cards', 'voice'], note: '接力状态机与事件' },
  { id: 'listen', layer: 'L2', status: 'current', kind: 'internal', entry: ['listening.js', 'listenstats.js'], affects: ['panel', 'chain', 'cards'], note: '采样节拍、30/60/90 触发、安静判定；listenstats.js 是听歌聚合表（唯一权威表，老流水只读一次迁移后归档）' },
  { id: 'cards', layer: 'L2', status: 'current', kind: 'mixed', endpoints: ['model', 'voice'], entry: ['cards.js', 'take.js', 'like.js', 'comment.js', 'her-reply.js', 'liked.js', 'lyric.js', 'localcomment.js'], affects: ['panel', 'cards', 'voice'], note: '三张卡的生成、赞数、歌词、出声；localcomment.js 是本地文件卡④评论（四源按歌名+歌手并行找源，选中源存 10 条热评）' },
  { id: 'reco', layer: 'L2', status: 'current', kind: 'mixed', endpoints: ['netease', 'model'], entry: ['recommend.js', 'chart.js', 'charts.js', 'qweather.js', 'wxreco.js', 'songpool.js'], affects: ['panel', 'reco'], note: '候选合并、打分、缓存与榜单目录；天气实况与「按天气挑歌」（卡片5）' },
  { id: 'idle', layer: 'L2', status: 'current', kind: 'mixed', endpoints: ['model', 'voice', 'netease'], entry: ['idle.js', 'risepick.js', 'wants.js', 'quiet.js', 'answers.js'], affects: ['panel', 'cards', 'voice'], note: '安静提议、想听清单、气泡回弹' },

  // L3 服务层（对端全部在这一层，业务层不许直接连）
  { id: 'netease', layer: 'L3', status: 'current', kind: 'endpoint', endpoints: ['netease'], entry: ['client.js', 'playlists.js', 'recoPlaylist.js', 'recoClear.js', 'songid.js'], affects: ['account', 'reco'], note: '客户端在不在、歌单读写、每天清零、歌曲 id 解析（账本/流水/排名页统一按 id 记）' },
  { id: 'play', layer: 'L3', status: 'current', kind: 'endpoint', endpoints: ['netease'], entry: ['play.js', 'fastplay.js', 'recoPick.js'], affects: ['chain', 'account'], note: '快慢路径放歌、落哪张歌单' },
  { id: 'player', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['netease', 'kugou', 'proc'], entry: ['playerpanel.js', 'playerctl.js', 'playerplay.js', 'mpvio.js', 'playlink.js', 'neteasepanel.js', 'kgqueue.js', 'localplay.js', 'activebackend.js'], affects: ['panel', 'chain', 'account'], note: '播放器选择与控制、MPV 起播、酷狗/网易云取链、客户端排队；localplay.js 是下载目录的本地曲库索引（歌名+歌手匹配，命中优先本地播放）；activebackend.js 记「这一次实际在出声的是哪一档」，状态栏/控制条按它走；「这一家要哪几个键」统一问 playspec（L4）' },
  { id: 'kugou', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['kugou', 'proc'], entry: ['kugoupanel.js', 'kugoucomment.js', 'kugoulyric.js', 'kugoucharts.js', 'kugoulocate.js'], affects: ['panel', 'cards', 'reco', 'account'], note: '酷狗账号/搜索、歌词、评论、榜单。4.0.37 起 KuGou.exe 定位统一在 kugoulocate.js（设置项 kugouExe → 注册表 Software\\KuGou 的 AppPath/KuGou8 → 各盘 Program Files\\KuGou\\KGMusic → %LOCALAPPDATA%），playerplay 的旧硬编码表已删' },
  { id: 'auth', layer: 'L3', status: 'current', kind: 'internal', entry: ['acctgate.js', 'authlost.js'], affects: ['account', 'panel', 'chain', 'cards'], note: '登录/会员的总闸与登录状态记录：acctgate.js 每次取链前按「登录了没、会员在不在」定档（只读本地缓存、不发请求，没登录就不打会员接口直接走匿名免费链、没会员只走 128k 档、判不出来按老样子）；authlost.js 记每家的登录状态与验活时间（data\\auth-lost.json），放歌/验活判失效时写 lost、验活通过或重新登录成功写 ok，账号卡状态行按最近一次说话' },
  /* 0.2.68：QQ 音乐一边走公开网页接口取字段，一边起客户端命令行放歌，所以是 mixed + proc。
     0.2.69：加上榜单目录与 MPV 取链（匿名接口，不需要客户端在跑）。 */
  { id: 'qq', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['proc'], entry: ['qqpanel.js', 'qqcharts.js', 'qqlyric.js', 'qqcomment.js', 'qqclient.js', 'qqid.js', 'qqlocate.js'], affects: ['panel', 'account', 'chain', 'reco'], note: 'QQ 音乐客户端发现、匿名搜索（songid/歌手/专辑/时长/付费标记）、榜单目录与取榜、vkey 取直链、命令行点歌与控制（/playbysongid、/playcontrol、/seekto）、客户端状态与音量（SMTC + Core Audio）、songmid→songid 换算（落盘，先用 ID 再搜索）、歌词（fcg_query_lyric_new）、精彩评论（music.globalComment 明文接口，按数字 songid）。4.0.37 起 QQMusic.exe 定位统一在 qqlocate.js（设置项 → 注册表 Install → 所有盘符 Program Files* 与 %LOCALAPPDATA%），qqclient 与 qqpanel 不再各抄一份' },
  /* 4.0.30：汽水音乐 —— 客户端 cookie + 客户端签名模块取接口，spade 解密后本机代理给 MPV。 */
  { id: 'qishui', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['proc'], entry: ['qishui.js', 'qishuicomment.js'], affects: ['panel', 'cards', 'account', 'chain', 'reco'], note: '汽水音乐：客户端发现与 cookie（DPAPI 解密）、客户端签名桥、搜索 / 详情 / 歌词 / 评论、4 个官方榜、spade 解密与本机流式代理（MPV 播放）、深链起播。4.0.38 起卡④/卡② 的评论与留言数走 qishuicomment.js（按 trackId 直查 /luna/pc/comments，总数取 count 字段，单独一份 comments-qs.json 缓存）' },
  /* 0.2.87（用户口径）：「听歌排名」后面那页「音乐搜索」——
     一次搜三家、三栏并列、四档相关度重排，点哪栏用哪栏的 MPV 后端。
     自己没有 adapter，三家的搜索各自留在 netease / kugou / qq 三块里。 */
    { id: 'search', layer: 'L3', status: 'current', kind: 'internal', entry: ['searchpanel.js', 'chartcat.js', 'chartsnap.js', 'chartcovers.js', 'chartrise.js', 'crossup.js', 'playlistpanel.js', 'playlistcache.js', 'playlistlast.js'], affects: ['panel'], note: '音乐搜索页后端：榜单目录（三家人家接口现取，带封面/更新周期/曲目数，chartcat.js）、榜封面存本地（chartcovers.js，149 张约 1.1 MB，只补缺不刷新）、全部榜每小时四段快照（chartsnap.js，今日 24 时版 / 近 7 日 / 上周 7 日 / 更早按周留 4 周）；chartrise.js 比「上一整点 vs 这一整点」挑出每小时冲得最狠的那首（只读盘上的快照，不联网），risepick.js 是安静推歌的涨幅挑选；playlistpanel.js 是歌单页后端（四源搜歌单/取曲目/起播），playlistcache.js 存搜索词与整页快照，playlistlast.js 存上次打开/播放的歌单；旧的 searchpanel.js 只留历史' },
  /* 3.0.5（用户口径）：此刻页进度条后面那颗「下载」—— 直链存本机 MP3/FLAC。
     取链复用 netease 那块（neteaseUrl），这里只管下载、校验、写标签、落盘。 */
  { id: 'download', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['netease'], entry: ['download.js'], affects: ['panel'], note: '下载当前这首：直链多 CDN 重试 + 大小校验 + ID3v2.3/FLAC 标签与封面，落到设置里的下载目录（dlDir，默认 D:\陪听mp3），后台 job 报进度' },
  { id: 'audioout', layer: 'L3', status: 'current', kind: 'endpoint', endpoints: ['proc'], entry: ['audioout.js'], affects: ['panel', 'chain'], note: '原生 C++/WASAPI 系统输出端点峰值探测：任意声卡有声就不算安静，输入不参与' },
  { id: 'py', layer: 'L3', status: 'current', kind: 'endpoint', endpoints: ['proc'], entry: ['python.js', 'proc.js', 'nowplaying.js', 'progress.js', 'detach.js', 'launchgate.js'], affects: ['chain', 'account', 'voice'], note: '子进程统一外壳（proc.js 参数表）与 SMTC 读取；detach.js 是所有外部进程的脱钩口径（cwd 与宿主目录分离、env 去 ELECTRON_*）' },
  { id: 'model', layer: 'L3', status: 'current', kind: 'endpoint', endpoints: ['model'], entry: ['ollama.js', 'embed.js', 'cloudpanel.js'], affects: ['cards', 'reco'], note: '本机与云端模型、显存模式、向量' },
  { id: 'voice', layer: 'L3', status: 'current', kind: 'endpoint', endpoints: ['voice'], entry: ['speak.js', 'winvoice.js', 'edgevoice.js'], affects: ['cards', 'voice'], note: 'TTS 合成、分段、校验、播放（0.1.02 起多一条 Windows 自带语音，0.1.09 起多一条微软在线神经语音）' },
  { id: 'covers', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['netease', 'kugou'], affects: ['panel'], entry: ['covers.js', 'artistcover.js'], note: '封面唯一出处：三家各取一张缩略图（网易云 ?param=500y500、酷狗 /120/、QQ T002R150x150；QQ 那条是 y.qq.com 纯 HTTP，不占 adapter），按图片 URL sha1 落 D:\\陪听MP3\\封面，索引 data\\covers.json；读磁盘不过闸，外网请求共用 600ms 慢速时间线。artistcover.js 是歌手头像：一次定终身，取到就落 data/artist-covers.json、取不到记 miss 不再重试' },
    { id: 'webapi', layer: 'L3', status: 'current', kind: 'internal', entry: ['webapi.js'], affects: ['panel'], note: '网页版的唯一入口：只绑 127.0.0.1:58123，`/` 返回 webui/web.html（同源、改网页不用重启宿主），`/search` 与 `/` 返回同一张 webui/web.html，`/search-old` 302 到 `/search`，`/img?u=` 转封面（宿主 webview 直连不了外网图），`/catimg?s=&id=` 回本地榜封面，`/api/invoke` 把 {panel,method,args} 原样转给 panelInvoke' },
  /* 4.0.19（桌面歌词那一摊）：投递（feed）、磁盘缓存（store）、歌词窗（win，起 PowerShell 进程）。
     三块一起只服务「歌词窗」这一件事，不碰播放链路。 */
  { id: 'lyricwin', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['proc'], entry: ['lyricfeed.js', 'lyricstore.js', 'lyricwin.js'], affects: ['panel'], note: '桌面歌词窗：按当前曲目/进度投递歌词（feed）、按歌名+歌手落盘缓存（store）、窗的起停与文字/主题（win，PowerShell 进程）' },
  { id: 'store', layer: 'L3', status: 'current', kind: 'internal', entry: ['store.js', 'vecstore.js', 'vecwarm.js'], affects: ['panel', 'chain', 'cards', 'reco'], note: 'data 路径唯一出处：state / cache / log 三类，文件名不变，只收口路径；vecstore.js 是 3.0.15 的向量持久库与控制台（songvec.jsonl + 榜单快照/历史 + 只算差额的预热），也走 cachePath；vecwarm.js（4.0.27）是「全部向量化」——扫三源全部榜快照分块补齐、进度写 vecwarm.json，并在每轮拉榜后按开关自动补差额' },
  { id: 'prune', layer: 'L3', status: 'current', kind: 'internal', entry: ['prune.js'], affects: ['panel', 'account'], note: '垃圾流水清理：某条听歌记录解析不到 id 累计 20 次 → 从 listening.jsonl 删掉那条，派生缓存一并清掉，不拉黑（记录没了自然不再查）' },
  { id: 'playlog', layer: 'L3', status: 'current', kind: 'internal', entry: ['playlog.js'], affects: ['panel'], note: '4.0.43（用户口径 2026-12-26）逐次播放流水账 data\\play-log.jsonl：一行一次起播，只留最近 500 行、写满压成最新 500 行（轮流写）；记忆页「播放记录」的数据源，「这首歌历史上几次」仍取聚合表 listen-stats.json 的 listens' },

  // L4 基础层
  { id: 'constants', layer: 'L4', status: 'current', kind: 'internal', entry: ['constants.js'], affects: AFFECTS.slice(), note: '全部数值常量；采样 10 秒与切歌 10 秒并排放' },
  { id: 'genre', layer: 'L4', status: 'current', kind: 'internal', entry: ['genre.js'], affects: ['panel', 'chain', 'reco'], note: '曲风 / 修饰词两级判定的唯一真源：先认曲风再认「经典/最新」，intent.js 与 playlistpanel.js 共用' },
  { id: 'source', layer: 'L4', status: 'current', kind: 'internal', entry: ['source.js', 'playspec.js'], affects: ['chain', 'reco', 'cards'], note: '推荐来源的唯一真源：接力挑歌、播报话术、刷新门控都走 activeSource()；playspec.js 是「点歌字段契约」的唯一真源（每家要哪几个键、键怎么校验、字段怎么搬运，加平台只改这里）' },
  { id: 'artists', layer: 'L4', status: 'current', kind: 'internal', entry: ['artists.js'], affects: ['panel', 'chain', 'cards'], note: '歌手名拆分：把流水里的整串拆成可点击成员，不改原始记录' },
  { id: 'userAction', layer: 'L4', status: 'current', kind: 'internal', entry: ['userAction.js'], affects: ['chain', 'panel'], note: '用户动作统一入口：点歌/切歌/换来源 → 接力自动停止；以后加判断只改这里' },
  { id: 'track', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['netease'], entry: ['track.js'], affects: ['chain', 'cards', 'panel', 'account'], note: '当前曲目的唯一入口：CDP 取 id/在播 + 详情接口取歌名/歌手，PowerShell 只兜底' },
  { id: 'trackdb', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['netease', 'kugou'], entry: ['trackdb.js'], affects: ['panel', 'chain', 'account'], note: '按音源 + 专用 ID 记的曲库：只增不删，MPV 只给部分信息时按 ID/歌名补全；4.0.41 起不再有全库 ID 核对（dbverify 已删，判错上移到起播前的闸1 + settleSourceKey）' },
  { id: 'trackdur', layer: 'L3', status: 'current', kind: 'internal', entry: ['trackdur.js', 'durkill.js'], affects: ['panel'], note: '点歌取到的「这首歌多长」落盘（data\track-dur.json）：排名页切页/重启后按音源补缺列，不覆盖流水里已有的；durkill.js 记被作废的时间格子，流水与缓存两处一起挡' },
  { id: 'songalts', layer: 'L3', status: 'current', kind: 'internal', entry: ['songalts.js'], affects: ['panel', 'chain'], note: '换源记录（data\\song-notes.json）：这一源放不了、另一源用哪个 id/hash；点过一次就不再搜，失败提示框的「换源放」靠它' },
  { id: 'artistfix', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['kugou'], entry: ['artistfix.js'], affects: ['panel', 'account'], note: '未知歌手反查：按歌名查一次酷狗，查到唯一歌手就落缓存，不直接改流水' },
  { id: 'identity', layer: 'L3', status: 'current', kind: 'mixed', endpoints: ['kugou'], entry: ['identity.js'], affects: ['panel', 'chain', 'account'], note: '播放记录身份校验：hash 串歌时不信旧歌手，按歌名反查正式原唱' },
  { id: 'schema', layer: 'L4', status: 'current', kind: 'internal', entry: ['settingspanel.js', 'prompts.js', 'settings.schema.js', 'quietHours.js'], affects: ['settings'], note: '40+ 个键的类型、默认值、白名单；安静时间的窗口判定' },
  { id: 'strings', layer: 'L4', status: 'current', kind: 'internal', entry: ['strings.js'], affects: ['panel', 'settings'], note: '全部说明文字，一张表 + 固定 ID（已收设置页 30 项 · 60 个 ID）' },
  { id: 'log', layer: 'L4', status: 'current', kind: 'internal', entry: ['log.js'], affects: ['panel', 'chain', 'cards', 'reco'], note: '全项目唯一日志出口：一行一条 JSON 写进 data/log/app.log（at/level/scope/type），只留 4 天；规则见 docs/日志规则.md' },
];

const BY_ID = new Map(MANIFEST.map((b) => [b.id, b]));

/** 查一块。返回表里那一条，找不到给 null。 */
export function cap(id) {
  return BY_ID.get(String(id || '')) || null;
}

/** 路由：一次调用该走哪里。业务代码只认这个返回值。 */
export function route(id) {
  const b = cap(id);
  if (!b) return { ok: false, id, error: `未登记的块：${id}` };
  const endpoints = b.kind === 'internal' ? [] : (b.endpoints || []);
  return {
    ok: true,
    id: b.id,
    kind: b.kind,
    endpoints,
    external: endpoints.length > 0,
    entry: b.entry,
    affects: b.affects,
    note: b.note,
  };
}

/** 这块要不要出网/起进程。 */
export function isExternal(id) {
  const b = cap(id);
  return !!b && b.kind !== 'internal' && (b.endpoints || []).length > 0;
}

/** 两个分栏：内部块 / 对端块，给「返回时直接引用对端」的场景用。 */
export function manifestSummary() {
  const internal = [];
  const external = [];
  for (const b of MANIFEST) {
    if (b.kind === 'internal') internal.push({ id: b.id, kind: 'internal', entry: b.entry, status: b.status });
    else external.push({ id: b.id, kind: b.kind, endpoints: b.endpoints, entry: b.entry, status: b.status });
  }
  return { internal, external, endpoints: Object.keys(ENDPOINTS) };
}

/** 某块允许被谁调用：内部块禁止连对端，对端块只许业务层经 adapters 调。 */
export function assertRoutable(id) {
  const b = cap(id);
  if (!b) throw new Error(`未登记的块：${id}`);
  if (b.kind === 'internal') {
    for (const f of b.entry) {
      if (f === 'world.js') continue; // 门面暂代，拆分后移除
      // 内部块不允许出现 adapters 目录下的文件
      if (String(f).startsWith('adapters/')) throw new Error(`内部块 ${id} 引用了对端文件 ${f}`);
    }
  }
  return b;
}



