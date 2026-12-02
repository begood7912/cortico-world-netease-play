# Changelog

## 3.0.3 — 2026-12-02

**MPV 下载入口从「酷狗账号」卡搬到「播放器」卡 + 酷狗卡加「验证账号」按钮**

- **MPV 那一行换位置（用户口径）**：原来「下载 MPV / 已找到 · x MB / 进度条 / 路径」整组挂在
  「酷狗账号」卡最下面，看着像只服务酷狗。实际上 `D:\Dev\mpvx\mpv.exe` 是
  MPV·网易云 / MPV·酷狗 / MPV·QQ **三档共用同一个 exe**，所以整组挪进「播放器」卡，
  紧跟在「用哪一条链路播」下拉和它的说明下面 —— 选完 MPV 那三档，下一眼就能看到有没有、要不要下。
  不新开卡、也不复制到网易云 / QQ 卡（三套 DOM 轮询同一个 job，进度会各说各话）。
  酷狗卡脚注留了一句「下载和状态那一行在『播放器』卡里」，避免有人找不到。
- **酷狗账号卡加「验证账号」按钮**：以前只有「登录状态」那一行能点重验（`title` 提示藏在悬停里），
  不显眼。现在「登录并获取 ID」旁边多一颗按钮，点一下重打一次 `kugouProbe`
  （600ms，只打一次 songinfo，不开浏览器），结论写进状态行并标「已重新验证」；
  验过是 `ok` 顺手刷一次「会员到期」，省一次点击。状态行可点重检的老入口保留（双入口）。
- 行为没变：`kugouMpvStatus` / `kugouMpvDownload` 两个后端命令、900ms 轮询间隔、job 进度字段全部照旧，
  只是调用方从酷狗卡的闭包换到了播放器卡的闭包。

## 3.0.2 — 2026-12-02

**网易云 `MUSIC_U` 改成从网页拿 + 补上「会员到期」**

- **获取方式换路（用户口径）**：网易云账号卡新增「网页登录」——开一个**独立 profile** 的
  Edge/Chrome（`--remote-debugging-port=9321`，profile 在 `%LOCALAPPDATA%\netease-play\netease-profile`），
  把 `music.163.com` 摆出来；**登录全部交给用户**（扫码 / 手机号 / 密码都行，程序不碰密码也不碰验证码）。
  登录完点「已登录，读取凭据」，从调试口 `Network.getAllCookies` 读 `MUSIC_U` + `__csrf`，
  验一次 `api/nuser/account/get`，通过才写 `data\netease-session.json`。窗口开着时会每 5 秒自动试读，登录完自动落地。
  浏览器里这两个 cookie 是明文，所以**不需要 DPAPI、不需要解密**，云端 / 任何 Linux 环境也能走这条路。
  老的「读本地客户端 Cookies（DPAPI + AES-GCM）」保留成兜底，客户端登录着照样能用。
- **会员到期（对齐酷狗 / QQ 那一行）**：新增 `neteaseVip`，走 weapi 加密的
  `POST /api/music-vip-membership/front/vip/info`（body `{userId:''}`，AES-128-CBC 两轮 + RSA），
  取 `data.associator.expireTime`（毫秒）/ `data.musicPackage.expireTime` / `redVipLevel`。
  实测本账号：`expireTime` = 2027-12-27 23:59:59（+08）、`redVipLevel` 7、年费 1 年。
  卡片上多一行「会员到期」，收起时右侧摘要也显示「会员 12-27 23:59 到期 · 剩 390 天」，
  到期当天「今天最后一天」、过期「会员已过期」——文案算法与酷狗那份一致；点这一行可强制重查（60 秒内走缓存）。
- 前端：账号卡按钮变成「网页登录 / 已登录，读取凭据 / 读取并保存 / 验证账号 / 清除已保存凭据」；
  来源那行区分「网页登录（netease-profile）」与「已保存（netease-session.json）」。

## 3.0.1 — 2026-12-02

**换源提示词补齐 QQ 两档**

- `ENV_PROMPT.md` 的「换播放源」一节原来只写四档（`netease-client` / `kugou-client` /
  `mpv-netease` / `mpv-kugou`），漏了 QQ 音乐的两档，AI 被要求「换到 QQ 音乐」时可能不知道能切。
  现在补成六档（加 `qq-client` 与 `mpv-qq`），并写明 **QQ 默认走 MPV 那档，只有明确说「用 QQ 客户端放」才落到 `qq-client`**；
  触发说法也加了「换到 QQ 音乐 / 用 QQ 音乐放 / MPV 放 QQ 的歌」。
- `describe.json` 里内嵌了提示词全文，跟着重生成（`_t_describe` 靠它比对）。
- 除这两处外与 3.0.0 完全一致。
## 3.0.0 — 2026-12-02

**点歌分流定稿：歌手 only / 只说歌名 / 随便来一首 / 随便来几首**

- **「放周杰伦的歌」（只说歌手、不说歌名）**：新增 `netease_play` 顶层参数 `artist` 和
  `world.searchArtistTop` —— 三家并发搜这位歌手，只收 artist 里含他的条目，按「几个源都有 → 名次靠前」排，
  取前 5 首。回执让 AI 先用 `pet_ask` 弹「一、《A》｜二、《B》｜全部都放」；选一首就带 `name + artist` 再调一次直接放，
  选全部都放就把这 5 首一次调完（第 1 首起播、其余排队）。以前这条路是死的：歌手名被当歌名搜，一条都搜不到。
- **版本数分档**：只说歌名时不再一律三选一 ——
  只有 1 个版本就直接放（不进弹窗）；2 个版本弹两选一（一、二，没有「全部都放」）；3 个及以上才三选一。
- **「随便来一首 / 随便来几首」**：新增 `count`（1~5，默认 1）和 `world.drawRandomSongs`。
  **优先严格按后台「接力按哪张卡挑」取歌**：选「天气」就先只从天气取（下一句配的那首 → 这一批 5 句 → `nextWxSong` 逐个补），
  选「今天听什么」就只从推荐池 + 听歌历史取。天气那批还没算好会**现场算一次**（等同「换一批」，绕开开机 4 分钟的预热窗口）再取。
  **只有那一路算完还是一首都没有，才按顺序兜底**（天气 → 今天听什么 → 听歌历史），正常能取到就绝不换源。
  这里有个坑一起修了：读天气快照时不能顺手 `kick` 预热 —— 一 kick 起来 `state.busy` 就为真，紧接着的「现场算」会被直接跳过、
  20 毫秒空手而归；现在先等正在跑的那次算完，再读快照、再决定要不要现场算（实测冷启一次 14~26 秒出 5 首，之后同一批秒出）。
  一首直接放；几首走批量通道（第 1 首起播、其余排队），回执只报第一首 + 排队名。显式说「来十首」不特判，按 5 首给。
  **和 `aiRandomChain` 开关解耦**：这个开关只管「顺带把接力打开、当她递的」，开关关着也照样取歌播放
  （以前是直接回「没给歌名」）。随机取的歌不记点歌账本。
- **「放今天的推荐」**：`netease_reco` 的说明补了一句 —— 要放就挑 2~5 首一次性走 `netease_play` 批量通道，
  别一首一首点。
- **「此刻」页不再探「实际谁在出声」（性能）**：原来每轮快照都跑 `ctlActual`，对酷狗、QQ 各起一次
  PowerShell 查 SMTC（530 + 606 毫秒**串行**，3 秒轮询会在每 5 秒的 TTL 到期时轮流穿透），
  换来的只有控制条上一行小字「实际在出声 · X」。现在整段删掉（`ctlActual` 连同 `panel.js` 的调用与兜底一并移除），
  卡②③④ 的歌只认**当前后端**：`ctlState` 给不出时先用采集器 `lastTrack()`（同后端上一拍，纯内存 0 毫秒），
  还没有、且当前后端不是 MPV 才读一次 MPV 落盘的当前曲目（同步 0.8 毫秒）。
  实测「此刻」快照冷启 **1238 → 159 毫秒**，轮询 **8~12 毫秒**。没在放但认出了对象时，头部那句
  「先按《X》说」也跟着指到同一首，不会出现头部说 A、三张卡说 B。
- **「换一批」只算一轮，算完之前按钮是灰的**：每点一次都要把 300 首候选重算一遍向量
  （冷态 10~13 秒、CPU 打满），以前没有在跑闸，连点几下就并行开好几轮 —— 面板那张卡看着像
  一直在刷新（事件日志里 19 秒点了 9 次）。现在 `world.recoRefresh` 加了单飞闸
  （`_recoRefreshing`，和 AI 工具那条 `startRecoRefresh` 的 `_recoJob` 共用），上一轮没算完再点
  只回 `busy`、不另起一轮；前端碰到 `busy` 就保持灰底灰字、禁用按钮，每隔 1.2 秒问一次直到算完
  （最多 45 秒）。实测：第二次点击 0.0 毫秒返回 `busy`，第一轮 9.6 秒算完、闸自动复位，之后再点照常。
- **卡片 5（天气）的「换一批」同步改成只跑一轮**：原来 `rerollWxPick` 是把点击**排队**串行执行，
  点 9 下就排 9 轮，卡片照样看着一直在转。现在换成单飞闸 `rerollBusy`（导出 `isWxRerollBusy()`），
  正在算时再点直接回 `busy`；面板路由先看这把闸，直接回 busy，不再为了一次点击白跑 600 毫秒的
  `currentTrack`。前端卡片 5 的按钮与卡① 一致：灰底灰字、禁用，每 1.2 秒重问一次；
  AI 工具那条 `netease_wx refresh` 碰到 `busy` 也改口说「上一批还在算」，不再谎报换好了。
  实测：第二次点击 23.9 毫秒回 `busy`，第一轮 15.0 秒算完（新句子正常产出）、闸自动复位，第三次照常。
- **QQ 音乐客户端冷启动这一段加快**：点歌要先把 `QQMusic.exe` 拉起来时，以前是「进程出现 → 盲等固定 2200 毫秒
  → 发命令 → 再复核 900/1400 毫秒」，第一次点击要 4~5 秒才出声（客户端已经开着时只要 0.3 秒）。
  现在进程起来后每 700 毫秒问一次系统媒体会话，会话一挂上就发命令（最多等 6 秒），不再盲等，冷启少 0.5~1.5 秒。
  同一处顺带修了 `py\qqctl.ps1`：「取会话管理器」的等待上限从 4 秒放到 8 秒 —— 客户端刚起来时 4 秒等不到
  就判「没在打开」，要等下一轮（3 秒 TTL）才纠正过来，看着像「状态慢 4~5 秒」。
- 版本号直接跳到 3.0.0；设置项一个字没动（这一版只动了面板的前端与后端读取路径）。

## 0.2.98 — 2026-12-01

**只说了歌名、没说谁唱的：先列 5 个版本让他挑，别直接放**

- `netease_play` 加一条分支：`songs` 只有一首、`artist` 和 `id` 都空（也没有「她刚提议安静」这种上下文）→
  不播，改调 `world.searchVersions({title, limit:5})`，回执按三步写死：报「找到了《X》，这 5 个版本：A、B、C…」
  → 马上 `pet_ask` 三选一（「一、A」「二、B」「三、C」）→ 他选完再带 `name + artist` 调 `netease_play`，那次才直接放。
  点名了固定歌手（`artist` 有值）依旧走原来的严格匹配直放，链路不变。
- 新增 `world.searchVersions`：三家 `searchOne` 并发，只收**歌名归一化后完全一致**的结果；按歌手聚合，
  排序 `hits`（出现在几个源）↓ → 各源名次和 ↑ → 最好名次 ↑。实测「晴天」第 1 位是周杰伦（酷狗），
  以前只看网易云第 1 是翻唱 Lucky小爱；「稻香」周杰伦、 「后来」刘若英、「孤勇者」陈奕迅都在第 1。
- 去重按「第一歌手」算：`周杰伦` 和 `周杰伦 / 林俊杰` 不再算两个版本（「稻香」原本第 2 条就是这种合唱版）。
- `PLAY_DECL` 里「你必须先自己认准『正式歌名 + 原唱歌手』再传」这句删掉，改成「认准歌名；
  没说谁唱就留空 artist，插件会列版本；点名了歌手才填，填了才严格匹配直接放」。

## 0.2.97 — 2026-12-01

**改成用宿主自带的 `pet_ask` 弹那个三选一气泡**

- 找到了宿主桌宠世界自带的工具 `pet_ask`（气泡下方挂最多 3 个选项，点击后答案作为事件回来）——
  就是他要的「AI 那边三选一的弹窗」。以前是我们自己在面板里画浮层，完全没必要。
- `netease_search` 的说明和回执改成三步：① 说一句「我给你找了 9 首歌：A、B、C、D、E 等等」②
  **立刻调 `pet_ask`**：question「你想听哪一首？」，options 一字不差三条 ——「一、X」「二、Y」「全部都放」
  ③ 他选一 → `index: 1`，选二 → `index: 2`，选全部都放 → `all: true`；自己写字的按意思对上哪条走哪条。
- 明确禁止：不要逐条念 9 首、不要自己先放、不要叫他去开面板点。`pet_ask` 万一不可用，就直接把三条说出来。
- 面板那边 0.2.96 已经把浮层整段删掉，所以这条链路上不再有任何面板 UI。

## 0.2.96 — 2026-12-01

**面板浮层整个关掉：选项改成 AI 在对话里直接给**

- 删掉 `webui/panel.js` 里那套 `np-pick` 浮层（`showPickBox / closePickBox / ensurePickWatch / PICK_SRC / npPickEl`
  共约 180 行）+ 5 个页面 mount 里的轮询调用；`panel.css` 里 `np-pick-*` 一整套（2.8KB）同时删除。
  他要的选项不再依赖「面板开着」，也不再有那个 0.8 秒轮询后才冒出来的延迟。
- 后端同步删掉 `pickSearchGet` / `pickSearchClose` 两个路由，以及 now 页「有动作」判定里对 `pickSearchGet` 的排除；
  180 秒过期改在 `world.searchPickPlay / searchPickPlayAll` 里判（超时回「上次搜的清单过期了，再说一遍要搜什么」）。
- 话术改成纯对话三选项：**「我给你找了 9 首歌：A、B、C、D、E…… 我挑了两首：一、X；二、Y。你想听哪一首？还是全部都放？」**
  工具描述里写明「选项由你在对话里给，不用他开面板、不要叫他自己去点」，他回「一 / 二 / 都放」就带 `index` / `all` 再调一次。
- 保留：9 条凑满、5 个歌名、两首建议（`suggest`）、`index 1/2` 对齐建议、`all` 全部入队。
- 自测：全仓已无 `np-pick / ensurePickWatch / pickSearchGet / pickSearchClose` 残留；`panel.js` 5189 行 CRLF、0 裸 LF；
  CSS 括号 336/336；12 项结构测试全绿；`describe.json` 已重生成（7 工具）。

## 0.2.95 — 2026-12-01

**弹窗三个选项再简化：一行只有「歌名 + 时长」**

- 选项行不再显示来源和歌手，只留：`① 歌名 … 3:55`；VIP 仍保留那个小标（点之前得知道要会员）。
- 第三个选项就是一句「③ 全部都放」，去掉了原来的「9 首按顺序进队列」副标题。
- 「展开全部 9 首」里的列表不动，还是按源分组、带歌手和时长。

## 0.2.94 — 2026-12-01

**AI 报法改成「先报总数 → 报 5 个歌名 → 只挑两首问」；弹窗只给三个选项**

- 回执按顺序写死三步：① 「我给你找了 9 首歌。」② 报 **5 个歌名**（不重名，不足就按实际条数）③
  「我挑了两首：一、X；二、Y。你想听哪一首？还是全部都放？」
  仍然禁止把 9 条念完、禁止自己先放。
- 两首建议由后端算好（`_aiPick.suggest`，优先非 VIP、跨源、不重名），AI 的话术和弹窗用的是**同一对**，
  不会出现「嘴上说 A、弹窗里是 B」。
- 弹窗重做：标题「找了 9 首，你想听哪一首？」，正文就三个选项 ——
  **① 第一首 ② 第二首 ③ 全部都放**（各带来源 / 歌手 / 时长 / VIP 标）；
  底下留一个「展开全部 9 首」，想自己翻九条再点开，默认不铺满。
- 序号对齐：他说「第一个 / 第二个」时，`index` 1、2 直接映射到这两条建议（以前会落到清单第 2 条，
  和嘴上说的不是同一首）。
- 自测：`suggest = [0,3]`（屋顶 / 发如雪），`index=1 → 屋顶`、`index=2 → 发如雪`、`all → pickSearchPlayAll`；
  `pickSearchGet` 会带 `suggest`；`_t_schema / _t_strings / _t_describe / _t_manifest / _t_source / _t_smoke /
  _t_world_refs / _t_searchroute / _t_searchpage / _t_playspec / _t_click_payload / _t_strict_pair` 全绿。

## 0.2.93 — 2026-12-01

**「搜一下」固定凑满 9 条；AI 只推两条，第三个选项是「全部都放」**

- 条数：每家还是 3 条，但**总数固定凑满 9 条**。哪家挂了 / 只回得出两三条，差额由其余几家轮流补，
  只剩两家时就是 5+4。实测：`周杰伦 / 蝴蝶志 / 晴天 / 想你就写信 / 七里香 伴奏` 全部 9 条（3/3/3），
  `雪霁天光` 酷狗只回 2 条 → 4/2/3 仍是 9 条。
- 回执话术改成三选一：AI 说「**给你找了 9 首，其中这两首比较合适：A、B。你放哪一首？还是全部都放？**」
  两条建议自动挑（优先非 VIP、跨源、不重名）；仍然禁止逐条念九首、禁止自己先放。
- `netease_search` 兼管选播：**带 `index`（1-9）= 放那一条**，**带 `all: true` = 9 首按顺序全放**，
  都直接用上次搜到的清单，不重搜（重搜会换一批，序号就对不上）。参数里 `keyword` 从必填改成选填。
- 全部放：第 1 首立刻播，其余 8 首按顺序 `append` 进 MPV 队列（各自走那一栏的音源）；
  9 首要挨个取直链，全等完会把面板 invoke 拖到超时，所以先返回、后台继续排。
- 面板浮层标题栏加「全部放」按钮，跟 AI 说「都放」同一条路。
- 自测：`index=3` → `pickSearchPlay` 带对的是《想你就写信 (Live)》/ 网易云；`all` → `pickSearchPlayAll`；
  没有清单时说「都放」回「这边还没有搜到的清单」；`_t_schema / _t_strings / _t_describe / _t_manifest /
  _t_source / _t_smoke / _t_world_refs / _t_searchroute / _t_searchpage / _t_playspec / _t_click_payload` 全绿。

## 0.2.92 — 2026-12-01

**AI 搜一下补一条「直接说三条」：面板没开也能用；顺手把原始报错翻成人话**

- 回执改口径：除了一句「搜到了，你点一条就行」，**额外直接给出三条**（网易云 / 酷狗 / QQ 各取第一条，
  按「歌名+歌手」去重，超过不补），形如「1. 网易云《屋顶》周杰伦；2. 酷狗《发如雪》周杰伦；3. QQ《晴天》周杰伦」。
  面板开着 → 他点浮层；**面板没开 / 没看到弹窗 / 说「哪三条」→ 直接把这三条念出来**，让他说第几条再走 `netease_play`。
- 工具描述同步写清这条退化路径，并强调仍然不要一次念九条、不要自己挑一条去放。
- 修现场那条红字 `signal is aborted without reason`：前端新增 `friendlyErr()`，
  浮层点歌的 `catch` 和 `showPlayResult()` 统一过一遍 —— 中断/超时翻成
  「这次请求被中断了（可能是刚切页/重连），再点一次」，不再把底层原始串甩到 toast 上；
  点歌失败带 `alt`（另一源能放）时，「换源放」按钮不受影响。
- 截图核对：`np-pick` 浮层本身没问题（按 660 宽的面板算，`right:18px` + 380px 正好落在左缘 262px，
  三家分组、VIP 标、hover 都对）；「等一个关键词」是因为那会儿搜索页刚重新挂载、还没收到关键词，
  不是浮层把它清掉的。

## 0.2.91 — 2026-12-01

**新增 AI 侧「搜一下」：三源各取前 3，面板弹选择框，他点哪条放哪条**

- 触发只认一种：对方说「搜一下 X」「帮我找找」「有没有这首歌」「有哪些版本」「谁唱的」。
  **明确说「放某首歌」不走这条路**，仍旧 `netease_play` 的严格匹配（歌名完全一致 + 歌手对得上），
  0.2.85 修的「点 A 放 B」那一套一个字没动。
- 新工具 `netease_search`（第 7 个工具）：`keyword` 一个参数，原样传，不自己补原唱。
  后端 `world.searchPick()` 用 `searchOne` 并行搜网易云 / 酷狗 / QQ，各取前 3 条，
  连同各家点歌要的 ID（网易云 id / 酷狗 hash+albumId+mixSongId / QQ songmid+mediaMid）一并挂到 `_aiPick`。
- 面板：新增挂在 `body` 上的选择浮层（`.np-pick`），哪一页都看得见；
  每 2.5 秒问一次 `pickSearchGet`，点一条走 `pickSearchPlay` —— 按那一栏的后端起播
  （`forceBackend`），**只记播放、不记点歌**（和搜索页同一口径），180 秒没点自动过期。
- 提示词（工具描述）写死了三件事：什么时候用、回执只报一句「搜到了，你点一条就行」、
  **不要逐条念九条、不要自己挑**；他点完之后说「第二首 / 酷狗那个」才用 `netease_play` 按那一版放。
- 轮询提速：浮层的 `pickSearchGet` 轮询从 **2500ms 降到 800ms**（纯内存读取，不走网络），
  「AI 搜完 → 浮层出现」的最坏等待从 2.5 秒压到 0.8 秒。实测三源 `searchPick` 本身
  231ms（晴天）/ 345ms（蝴蝶志）/ 471ms（周杰伦），所以点「搜一下」到看见浮层大致
  **0.6～1.3 秒**。`pickSearchGet` 仍不算「他有动作」，不会把「先安静着」解掉。
- 自测：真实跑「周杰伦」→ 9 条候选、四家 ID 齐全、`pickSearchGet` 从任意页都能取到；
  `_t_schema / _t_strings / _t_describe / _t_manifest / _t_source / _t_smoke / _t_world_refs` 全绿；
  `describe.json` 已重生成（**7 工具** / 2 事件 / 1 提示词）。

## 0.2.90 — 2026-12-01

**「音乐搜索」改成一栏出一栏画，不再等三家凑齐**

- 用户口径：「哪边出了结果直接显示，不等其他的」。
- 以前整页等 `Promise.allSettled` 三家都回来才画，进度等于**最慢那家**的耗时。
- 现在前端给三家各发一次 `query`（带 `src`），谁先回来谁先画：
  实测搜「晴天」酷狗 83ms 先出、网易云 238ms、QQ 305ms；搜「周杰伦」酷狗 231ms、
  QQ 372ms、网易云 471ms（歌手模式要多一次 `type=100` 取 id）。
- 后端新增 `searchOne(cfg,{kw,page,src})`：单家取数 + 单栏排序 + 单栏自判模式。
  「搜歌名还是搜歌手」改为**每一栏用自己那 20 条自判**（原先是三家合起来统计）；
  网易云命中歌手模式时仍旧走 `type=100` 取 id 再按热播取歌。
- 分页也改成只翻那一栏（各栏各自记 `page`），点某栏「再加载」不会把另外两栏一起重请求。
- 页脚「按歌手搜：X」改为按多数派显示（至少两栏判成歌手模式）。
- 兼容：不带 `src` 的 `query` 仍走原来的三家合搜（`searchAll` 保留，测试与旧调用不受影响）。
- 自测：`_t_searchpage`、`_t_searchroute` 与结构测试全套全绿；另跑三组关键词验证各栏先到时间与模式一致性
  （「周杰伦」三栏均 artist，「晴天 / 蝴蝶志」三栏均 title）。

## 0.2.89 — 2026-12-01

**修「音乐搜索」QQ 栏空白 / 一直「没搜到，点这里重试」**

- 现场（2026-12-01）：搜「周杰伦」，网易云 589 首、酷狗 480 首，QQ 一栏报「没搜到」。
- 根因**不在面板**：QQ 的旧搜索接口 `c.y.qq.com/soso/fcgi-bin/client_search_cp`
  整条挂掉 —— 实测连续三次都是先空等 **5.1 秒**再返回 **HTTP 500**，
  三栏并行里这一栏必然拿不到东西。
- 改法：`qqSearch` 改走 `u.y.qq.com/cgi-bin/musicu.fcg` 的 `music.search.SearchCgiService`
  （`DoSearchForQQMusicDesktop`），带 `uin + authst` 时实测 **~290–370ms** 返回 20 条；
  它还是 `new_json` 结构，`media_mid` 和 `pay.pay_play` 都在 —— 点歌不用再补搜，VIP 标也照旧准。
- 兜底：没带凭据（或 musicu 抽风）时退回公共的 `search_for_qq_cp`（实测 ~360ms，
  老结构、没有 `media_mid`，交给 `playerplay` 用 songmid 顶）。
- 凭据传法：搜索页（`searchpanel` 的 `searchAll`）、面板 `qqSearch` 路由、
  `playerplay` 两处 QQ 兜底搜索都改成把 `cfg.qqUin / cfg.qqKeyst` 一起传进去；
  `qqcomment` / `qqlyric` 那两处只按歌名找 mid，继续走公共接口。
- 实测：`searchAll('周杰伦')` 整页 **422ms**，QQ 栏 20 条，
  首三条《晴天》《稻香》《发如雪》都是周杰伦且标 VIP；`searchAll('蝴蝶志')` QQ 栏 20 条。
- 自测：`_t_searchpage`、`_t_searchroute`、结构测试全套全绿。

## 0.2.88 — 2026-12-01

**修「卡片5 点歌比卡① 慢一大截」（QQ 后端尤其明显）**

- 起因一：`wxNextPlay / wxTakeCand` 交接给 `playTrack` 时只手抄了
  `title/artist/songId/hash/albumId/mixSongId`，把 QQ 的 `songmid/mediaMid` 丢了
  （候选池自 0.2.73 起本来就带着这两个键）。`mpv-qq` 判定「没有 mid」→ 只能按歌名再搜一次。
  实测本机 `qqSearch('后来 刘若英')` **4439ms**，带 mid 直取 vkey 只要一次网络。
  改法：两处都 `...carryIds(s)`，和卡①（`item.carry`）走同一份键。
- 起因二：两处点播前都跑 `currentTrack()`（CDP → SMTC → 后台 PowerShell，约 600ms），
  只为拿「现在在放什么」做排除；改用 `ctlState(c)`，实测 **19ms**。
- 卡片5 的顶部提示行也归到这一版：**点击结果会直接用 MPV 播放器播放**。
- 自测：`_t_wx / _t_idle_wx / _t_qq_chain / _t_offer_click / _t_click_payload` 全绿；
  另用池里真实一条（《后来》`000XeLXA3X8CTH`）验 `deriveSong`，`songmid/mediaMid` 已带出。

## 0.2.87 — 2026-12-01

**新增「音乐搜索」页（面板第四页签，排在「听歌排名」后面）**

- 一次搜索跨三家：**网易云 / 酷狗 / QQ 三栏并列**，谁先回来谁先画，互不拖累。
- 每栏默认 **5 条**，底部「再加载 5 条」：先在已拿到的 20 条里往下翻，翻完才再发一次请求。
- 每行两行制（歌名 / 歌手·时长），行高 52px；不显示专辑名，VIP 只挂一个小标。
- 栏内四档重排：歌名完全一致 → 开头一致 → 包含 → 其余（最后一档淡化，但仍可点）。
  搜歌手时整页切到歌手模式：他的歌排前（合唱单独标「合唱」），歌名里恰好含词的次之，其余淡化。
  网易云关键词搜歌手质量差（首屏大半是合唱），歌手模式改走 `type=100` 找歌手 id 再按热播取歌。
- **点哪一栏的行，就用那一栏自己的 MPV 后端放**：网易云→MPV·网易云、酷狗→MPV·酷狗、QQ→MPV·QQ。
  ID 原样直传（网易云 id / 酷狗 hash 三档 / QQ songmid+mediaMid），不经过模糊匹配，不会再串歌。
  播的是点的那一首，不动「播放器」卡里当前选的后端；VIP 照旧宽松放 60 秒。
- **只记播放、不记点歌**：`play` 新增内部参数 `noCount`，`by` 记成 `search`，
  进听歌流水、不进点歌账本、不参与接力挑选。这个参数不给 AI 用。
- 搜索框下最多 10 个搜索词 chips（最近的排最左，点一下重搜，右侧「清空」），只存本机 `searchHistory`。
- AI 点歌侧的口径同步：QQ 默认走 MPV，**只有明确说「用 QQ 客户端播放」才传 `qq-client`**。
- **删掉两张卡里的旧搜歌框**：网易云卡、酷狗卡底下那两套「搜歌 → 点结果播放」已经没有用了，
  统一走「音乐搜索」页。连带 `kugouSearch / kugouPlay / neteaseSearch / neteasePlay` 四个面板
  方法和那段结果的样式一起收掉（后端 `kugouSearch` / `neteaseSearch` 函数还在，搜索页和三处内部
  调用都在用）。
- **修「点了不能播」**：搜索页点行原先只把结果回给前端自己，`play` 这一页没接，弹的是
  「search 没有 play 这个方法」；现在照「听歌排名」同一条 `playTrack` 走，并带上
  `forceBackend` —— 不然 `playSong` 只看「播放器」卡当前那档，点 QQ 栏会拿网易云去放。
- **修酷狗 / QQ 的 VIP 标一直不亮**：酷狗的付费标记是 `PayType/Fee === 3`（不是网易云那套 1/4），
  QQ 的字段是下划线的 `pay.pay_play`（以前读的 `payplay` 在返回里根本不存在）。
  三家的判定改成各认各的字段，实测「晴天」三栏现在都正确标出 VIP。

## 0.2.86 — 2026-12-01

**修「听歌排名」整页报 `el is not defined`**

- 起因：0.2.82 给时长格建元素时用了 `el('span', …)`，那是「此刻」页 mount 里的局部小工具，
  听歌排名这一页没有它（这一页历来直接用 `document.createElement`），于是 `fill()` 抛
  ReferenceError，整张表连榜单一起空白。
- 改法：`durCell` 改回 `document.createElement('span')`，与同页 `artistCell` 等写法一致。

## 0.2.85 — 2026-12-01

**点歌名必须「歌名完全一致 + 歌手对得上」——修「点 A 放出 B」**

- 现场（2026-12-01）：点《雪霁天光》/ 世界之外，MPV·QQ 放出同一歌手的《重写宇宙》。
  日志 `play.pick … by:"qq-search"`；《重写宇宙》187 秒，正是那一行 QQ 列显示的 3 分 7 秒 ——
  说明前几天那次也是这么错的，时长列已被污染。
- 根因：QQ 搜索的打分是「歌名完全一致 +10 / 包含 +4 / 歌手命中 +6」，只要 `score >= 4` 就放。
  QQ 曲库里搜「雪霁天光 世界之外」出来的 10 条**没有一首是这个歌名**（全是同歌手的别的歌），
  「歌手 +6」轻松过线，于是放了《重写宇宙》。
- 改法：`playlink` 新增 `strictPair()`（`exactTitle` + `artistHit`，只去空白、不剥括号）；
  MPV·QQ 与 QQ 音乐客户端两条搜索路径都改成「先按 `strictPair` 过滤，全不中就直接报
  『QQ 音乐没有完全对得上的版本：《X》/ 歌手』并带候选」，同名同歌手多版取时长最长那条。
  宁可报错，也不再拿同歌手的另一首顶。
- 实测：点《雪霁天光》→ `ok=false`「QQ 音乐没有完全对得上的版本：《雪霁天光》 / 世界之外」；
  点《晴天》→ 仍 320k 正常起播。
- 顺带确认：这首歌网易云 `3462123090`、酷狗 `988535875` 都有（272 秒），只有 QQ 搜不到。
## 0.2.84 — 2026-12-01

**「只放整首」收窄成点时长格专用的开关（`fullOnly`）**

- 用户口径：点听歌排名那三列时长才算「单独确定」—— 那时不许拿 60 秒试听糊弄；
  点歌名、AI 点歌、接力这些地方一律照旧，**该试听就试听**。
- `play` 工具加内部参数 `fullOnly`（schema 里写清「AI 不要传」）；`playOnce` 解出后只在
  酷狗 `vipExpired`、QQ `preview` 两处拦一道闸。
- 面板 `playKind` 的载荷加 `fullOnly: true`（只有时长格走这里）。
- 严格模式失败时不给「换源」候选（`altAcross` 直接跳过）—— 框里不再出现「酷狗有这一版」
  却没有按钮；提示语统一成「《X》<音源> VIP 到期，只能试听 60 秒」。
- 非严格模式一字未改：网易云仍是「网易云要 VIP · 酷狗有这一版」+ 换源按钮，酷狗仍旧放那 60 秒。

实测：晴天网易云档 `fullOnly=false` 606ms →「《晴天》网易云要 VIP · 酷狗有这一版」；
`fullOnly=true` 618ms →「《晴天》网易云 VIP 到期，只能试听 60 秒」；
酷狗 402ms、QQ 200ms 在严格模式下都正常整首放上。
## 0.2.83 — 2026-12-01

**放不了就一级一级降音质；降到只剩试听就只提示，不真放**

- 用户口径：这一列显示得出来时长，说明以前在这家放过整首；现在放不了多半是掉档没会员了。
  所以失败不许直接报死，先在同一家内从配置档往下逐档试；全试完还不行，就只回一句
  「《X》<音源> VIP 到期，只能试听 60 秒」。（0.2.84 补：只有「点时长格」那一下才这么严，
  点歌名 / AI 点歌仍旧该试听就试听。）
- 网易云 `neteaseUrl`：会员接口改成 `sq → 320 → 128` 循环（命中哪档就回哪档），
  全失败才落匿名 outer 128；MUSIC_U 失效仍只重读一次。
- 酷狗 `kugouUrl` 支持 `opts.tier`；`mpv-kugou` 分支按 `sq → 320 → 128` 逐档调用，
  每档内部还是原来的「主 hash → 备用 hash → 匿名 128k」。只拿到 `is_free_part` 试听
  （`vipExpired`）在严格模式下按失败处理。
- QQ：`qqVkey` 本来就自己降档（要的档 → 128k → 试听档），所以这里只加一道闸 ——
  `preview` 结果在严格模式下不进 MPV，直接回「QQ 音乐 VIP 到期，只能试听 60 秒」。
- 点「听歌排名」的时长格是一次性指定音源（`crossSource: false`），所以这三条失败只弹提示；
  AI / 点歌名那条路失败仍会自动跨源，跨源也全灭才轮到这句提示。

实测（2026-12-01，本机）：晴天 → 网易云 610ms 逐档试到 128 后报 VIP；酷狗 332ms 整首放上；
MPV·QQ 167ms 整首放上。QQ 的 preview 分支没实机触发（本机 SVIP，四首数字专辑都给整首）。
## 0.2.82 — 2026-12-01

**听歌排名三列时长变成按钮：点哪列就用那一家放**

- 用户口径：点 QQ 那一格 → 用 MPV·QQ 放这首；点酷狗格 → MPV·酷狗；点网易云格 → MPV·网易云，
  跟面板当前选的那一档无关（只是一次性，不动默认配置）。
- panel.js：clientTrackDur（只吐文本）换成 durCell + durPaint + indDur + playKind；
  时长格有秒数才可点（.np-playable，悬停有虚下划线），没秒数仍是灰「—」不可点。
- playKind 走 ctx.invoke('play', [playArgsOf(t, { source: 'mpv-xxx' })])，
  复用后端的 perCallBackend 一次性覆盖；起播中再点会提示等一下，不会叠两次。
- setClientDurCell 补时长后按 data-kind 找到格子里的 span 重画（宿主会把每个 cell 再包一层 td，
  直接改 td.textContent 会把点击监听冲掉），补完那一刻格子就变成可点的。

## 0.2.81 — 2026-12-01

**跨源改成并行搜（原来是一家找完再找另一家）**

- `playOnBackend`：主源开始放的同时，另一家的搜索就并行跑起来；压 300ms 再发，
  主源带 ID 时 200~300ms 就成功，那边一次搜索都不多发；主源 300ms 内就失败（要 VIP / 没版权）则立刻开搜。
- 跨源目标从「固定另一家」改成表驱动 `ALT_KINDS`：`mpv-netease→酷狗`、`mpv-kugou→网易云`、
  **`mpv-qq→网易云、酷狗`（新扩，原来 QQ 档只会去网易云）**。
- 提示文案里的来源名改成按后端反查（`SRC_CN` 加 `qq`），QQ 档失败会说「QQ 音乐没有对得上的版本」。

实测（`_t_cross_par.mjs`）：正常歌 220ms（没有额外搜索）；查无此歌 2232ms（串行时是 4~5 秒）。

顺带发现：跨源匹配偏松 —— 假歌名「这个歌名根本不存在zzzq」会被放成一首叫《根本不存在》的歌，
这个门槛要不要收紧单独定。

## 0.2.80 — 2026-12-01

**修「QQ 客户端档点了播放没反应、客户端自己退出」——我们把客户端杀了**

`qqSend()` 原来有个 6 秒超时兜底 `p.kill()`，前提是「QQMusic.exe 只是启动器，转完参数秒退」
（热态实测 190ms）。但**客户端没在跑的时候，spawn 出来的这个进程就是客户端本体**：它要初始化几秒，
6 秒一到被我们打死 —— 用户看到的就是「点了播放没反应 + 客户端自动退出」。

- `qqSend`：改成 detached + unref，最多等 2 秒就返回「已交给客户端」，**任何情况下都不 kill**。
- 新增 `qqRunning()`：用 `%SystemRoot%\System32\tasklist.exe` 查进程（这台机器 tasklist 不在 PATH 里，
  写成裸命令会恒判「没在跑」——初版就踩了）。1.2 秒缓存。
- 新增 `qqEnsureClient()`：没在跑就无参拉起，轮询等进程出现再多等 2.2 秒（让它把窗口/音频会话建好），
  最多 20 秒。只负责起来，不代登录。
- `qqPlaySongid` 改成 async 并**复核**：命令返回 0 不算成功，读 SMTC 确认「在放 + 进度 ≤15 秒」才回 ok；
  否则回明确错误「客户端收到命令但没开始播放（多半是没登录）」。
- `qqControl` / `qqSeek`：客户端不在时直接回「QQ 音乐没打开」，不会为了一次暂停去拉起整客户端。
- **AI 那一层同步**（`src/tools.js` / `src/playerpanel.js`）：
  - `netease_play` 的说明补上「QQ 客户端档」口径：会自动拉起、首次多等 3~5 秒、必须已登录；
    回执若是「没开始播放（多半是没登录）」就原话告诉对方，**不准自己重试、不准说已经放上了**。
  - `netease_ctl` 补一句：客户端没开时回「QQ 音乐没打开」，别为了暂停去点歌把客户端拉起来。
  - `netease_source`：切 `qq-client` 前先查 exe 在不在（`ready.qqClient`），没有就提示去填路径；
    切成功后追加一句「没开着会自动拉起、记得登录」。
- **对外名称统一成「QQ 音乐」**（用户口径：不能叫「QQ 客户端」）：播放器标签 `QQ 音乐`、
  记录页标 `QQ音乐`、设置项改叫「QQ 音乐路径」、所有报错文案（「QQ 音乐没打开」「QQ 音乐没接住这条播放命令」
  「没找到 QQ 音乐（QQMusic.exe）」等）一并换掉；MPV 那档跟着显示成「MPV · QQ 音乐」，区分靠前缀。
  口语别名也对齐：现在说「QQ 音乐」默认指这一个，要 MPV 那档得带「MPV」。

实测（`_t_qq_client_fix.mjs`）：

| 场景 | 用时 | 结果 |
|---|---|---|
| 热态点歌（449205 稻香） | 1961ms（发命令 183ms + 复核） | 真在放，pos 1.08 |
| 冷启动点歌（97773 晴天） | 4832ms（拉起 3069ms） | 客户端起来后自动放上，pos 0.25 |
| 客户端不在时点暂停 | – | 回「QQ 音乐没打开」，不拉起 |

## 0.2.79 — 2026-12-01

**QQ 音乐客户端接成第五种播放后端（`qq-client`），照网易云客户端那套结构**

网易云客户端那条链是：命令行发歌 → SMTC 读状态 → 混音器调音量。QQ 客户端实测下来居然也全都有，
于是照同一套骨架做了一份：

- **命令行发歌不抢焦点**：`QQMusic.exe /playbysongid "cmd_count==1&&id_0=<十进制songid>&&songtype_0==0"`
  —— 每次 spawn 只是「启动器」，exit=0，190~980ms，连发 6 条前台窗口始终没变。
- **控制**：`/playcontrol pause|play|next|prev`、`/seekto <秒>`（读回 60.1 秒，真生效）。
- **读状态**：SMTC（AUMID `Tencent.QQMusic`）给标题/歌手/专辑/播放态/时间线；
  `IsPlaybackPositionEnabled=False`，所以进度按本地时钟自己走。
- **音量**：命令行 `/volumeto` 接受但不改混音器，按网易云那样走 Core Audio 混音器（会话名 `QQMusic`）。

改动：

- 新增 `src/qqclient.js`：exe 自动探测（`EXE_CANDIDATES` + 扫 `Tencent\QQMusic<版本>` 子目录）、
  `qqPlaySongid / qqControl / qqSeek / qqState（3 秒缓存）/ qqVolume / qqMute`。
- 新增 `py/qqctl.ps1`：一次进程同时读 SMTC + 调混音器，走 `runProc('qq.ctl')`。
  **文件必须存成 UTF-8 带 BOM**，否则 PS 5.1 解析中文注释会报 `missing the terminator`。
- `src/playspec.js`：`BACKEND_SOURCE['qq-client']='qq'`、`SOURCES.qq.fields` 增 `songid`、
  `deriveSong` 认纯数字 id 当 songid、新增 `readinessFor / CLIENT_NEED`（客户端档要 songid）。
- `src/playerplay.js`：`qq-client` 分支 —— songid → songmid 换算 → 搜索，三级兜底；
  开头那行「点歌字段齐不齐」的日志也改成按后端判定。
- `src/playerctl.js`：`ctlState / ctlDo / ctlActual` 三处加 `qq-client`，文案 `smtc:qq`。
- `src/playerpanel.js`：`PLAYERS` 加「QQ 客户端」，能力面 `seek/progress` 给到 true，`list/mode` false。
- `src/proc.js` 注册 `qq.ctl`；`settings.schema.js` / `strings.js` / `webui/panel.js` 加 `qqClientPath`。
- `src/tools.js`：`netease_source` 的列举与 `target` 枚举加 `qq-client`，口语别名认「QQ 客户端」
  （光说「QQ」仍按 MPV 走，是之前定下的默认）。
- `src/listening.js`：`qq-client` 归到 QQ 账下，听歌记录页 QQ 列不再空白。
- `src/manifest.js`：qq 块归属补 `qqclient.js`、`qqid.js`。

端到端实测（`_t_qq_client.mjs --live`）：

| 动作 | 用时 | 结果 |
|---|---|---|
| 读状态 | 627ms | 标题/歌手/进度正常，播放中 pos 跟得上 |
| next / pause / play | 190~231ms | 逐条生效 |
| 按 songid 点歌（449205 稻香） | 186ms | QQ 正在放稻香 |
| 只有 songmid（晴天）换算后点歌 | 195ms | 放上了 |
| `/seekto 45` 后读回 | – | pos=46.04（真跳了，不是缓存） |

没接上的（QQ 客户端自己不给）：自建歌单/往指定歌单加歌、`/catplay`、`/playmode` 参数、`/navigate`；
CDP 也不可用（55247~55252 是 HTTP 但全 404，5284 不是 HTTP），所以播放列表/循环模式这两项在
这个后端下是关掉的。

## 0.2.78 — 2026-12-01

**「先用 ID 去查，没有再走搜索」落到 QQ 评论 / 留言数这条链上**

现状：没有 songmid 的歌，卡② 和卡④ 会先 `qqSearch` 找歌、再 `mid→id`，单次 3 秒左右；
而榜单条目本来就带数字 songid（评论区只认它），取回来却在点歌时被丢掉了。

- `src/playerplay.js`：QQ 点歌时把数字 songid 一起入队（榜单条目的 `id` 就是 songid；
  走搜索的则用 `best.songid`，并记进 `play.pick` 的日志字段）。
- `src/mpvio.js`：`mpv-list.json` / `mpv-now.json` 多存一个 `songid`（与 `songmid` 并存，不覆盖）。
- `src/panel.js`：卡② 留言数、卡④ 评论都把 `songid` 传下去（`qqSid`，只认 4 位以上纯数字）。
- `src/world.js`：播报评论这条同样带上 `songid`。
- `src/comment.js`：`generateComment` 增加 `songid` 参数并转给 QQ 分支。
- `src/qqcomment.js`：`songmid→songid` 的换算改成落盘（`data/qq-mid-id.json`），
  搜歌命中后也把这对关系记进去 —— 一首歌查一次，重启插件都不用再换。

顺序固定为 **songid → songmid 换 id → 搜索**。实测（`_t_qq_idfirst.mjs`，同一进程）：

| 情形 | 歌 | 用时 |
|---|---|---|
| 只有 songid | 晴天 97773 | 297ms |
| 只有 songmid（换算后落盘） | 小幸运 001zgoLn3UZwoX | 180ms |
| 两样都没有（最后才搜索） | 稻香 | 2667ms |

## 0.2.77 — 2026-12-01

**「只看带图」按用户口径确实只该管酷狗 —— 代码里漏了这个音源判断**

用户原话：「只看带图仅仅对酷狗生效，当前选酷狗客户端或者 MPV 的时候才生效」。
设置项标题本来就写着「④ 酷狗评论只挑带图的」，但三处取值都没判音源，于是 QQ 也被套上：

- `src/panel.js` `commentPic`（卡②/卡④ 的快照与生成）；
- `src/world.js` 预热那处 `withPic: cc.cardCommentPic === true`；
- `src/world.js` `sayComment()` 的 `picOnly`（播报这条评论）。

QQ 热评 `Pic` 基本是空串 → 全被过滤掉 → `no-pic-comment` → 卡④ 一条也读不到。现在三处统一成
`cardCommentPic === true && 音源 === 'kugou'`（播报那处用 `csrc`，跟当前实际在放的那家走）。

- 设置项描述同步写明「只对酷狗生效（酷狗客户端 / MPV · 酷狗）」，网易云和 QQ 不受影响。
- 0.2.76 那条「QQ 带图挑不到就回退文字」保留，作为兜底（万一以后有人把 withPic 传给 QQ）。

## 0.2.76 — 2026-12-01

**QQ 评论一条都读不到的真因：不是接口挂了，是「只看带图评论」把整首歌否掉了**

接口实测全好（同一时刻）：

```
97773 晴天     req_0.code=0 | Comments=26 | TotalCmNum=410664 | 437ms
107192078 告白气球 req_0.code=0 | Comments=25 | TotalCmNum=85313  | 321ms
songmid→songid  0039MnYb0qxYhV → 97773（161ms）  003OUlho2HcRHC → 107192078（68ms）
```

但缓存里躺着这样的记录：

```
在雨中|刘家昌      → ok=false reason=no-pic-comment
风走云走你也走|戎大姨 → ok=false reason=no-pic-comment
无人之岛|任然      → ok=false reason=no-pic-comment
七里香|周杰伦      → ok=false reason=no-pic-comment
```

`cardCommentPic` 默认是 **true**（设置页「只看带图评论」），而 QQ 热评的 `Pic` 字段基本是空串 ——
`pickOne(items, true)` 过滤完一条不剩，就整条判 `no-pic-comment`，卡④ 于是一首也显示不出来。
网易云有图评论多，所以这个问题只在 QQ 暴露。

这一版：

1. `qqcomment.run()`：带图模式先按带图挑；**这一首完全没有带图评论时，回退成普通热评**（有图优先、没图也要有字），
   返回值多一个 `picFellBack` 标记，日志能看出是回退来的。
2. 缓存加版本号 `CMT_VER=2`，`peekQqComment / peekQqCommentFail / peekQqCommentTotal` 都对不上的条目当没缓存 ——
   否则旧的那批 `no-pic-comment` 负缓存还会把卡④ 按住 30 分钟。

实测（`_t_qq_cmt_pic.mjs`，同一入口 `generateQqComment`）：

| 歌 | 带图模式 | 结果 |
| --- | --- | --- |
| 七里香 | Y | ok，`fellBack=true`，125405 条留言 |
| 无人之岛 | Y | ok，`fellBack=true`，62717 条 |
| 在雨中 | Y | ok，`fellBack=true`，610 条 |
| 晴天 | Y | ok，`fellBack=false`，**真有带图评论**（hasPic=true） |

即：有图照旧给图，没图不再空白。

## 0.2.75 — 2026-12-01

**卡① 点歌慢的真因：点击处第 4 次手抄载荷，把 QQ 的 songmid/mediaMid 又丢了**

用户反馈「从卡① 点进去到出声明显慢」。查 `data/log/events.jsonl` 的 `play.*` 直接坐实：

```
13:26:56.737 play.keys  {"backend":"mpv-qq","title":"慌啥子嘛 (赵本山版)","missing":"songmid,mediaMid"}
13:26:59.362 play.backend {..."ok":true}          ← 2.6 秒
13:27:12.473 play.keys  {..."title":"那时雨","missing":"songmid,mediaMid"}
13:27:14.117 play.backend {..."ok":true}          ← 1.6 秒
13:29:54.308 play.keys  {..."title":"在雨中","missing":"songmid,mediaMid"}
13:29:54.948 play.backend {..."ok":true}          ← 0.64 秒
```

也就是说每次点歌都在打 `play.pick {"by":"qq-search"}` —— **键没带过去，后端只能重新搜**。
0.2.73 把搬运收到 `playspec` 之后，前端还有两处手写载荷没换：卡① 的
`{title, artist, songId, hash, albumId, mixSongId}`（6 个字段，天生没有 QQ 的两个 mid）、
卡⑤ 的 `{title, artist, songId}`。`playArgsOf` 写了却没被它们调用。

这一版：

1. 卡① 点击改成 `playOne(it, nm, 'reco')`、卡⑤ 改成 `playOne(it, nm, 'wx')` —— 整项交给
   `playArgsOf`，前端不再点名任何一家的字段。
2. `playArgsOf` 现在**两层都铺**：先顶层 ID 类字段、再 `item.carry`（carry 是快照那一刻的权威值，
   有就覆盖顶层）。以前只铺 `carry`，AI 候选、老缓存这种「只在顶层带键」的来源照样丢。
3. 后端兜底：`playerplay.js` 的 QQ 分支读 `carried.songmid / carried.mediaMid`（已合并过
   `carry` 层），而不是裸参 `s.songmid` —— 只传了 `carry` 的调用方也能命中。
4. 「换源放」的载荷补 `songmid / mediaMid`（换到 QQ 时同样别落盲搜）。

实测（`_t_click_payload.mjs`，用真实 `recommend.json` + 真实快照映射 + 同一套 `playArgsOf` 规则）：

| 卡① 条目 | 修前 | 修后 | 取到的键 |
| --- | --- | --- | --- |
| 风走云走你也走 (烟嗓女版) | missing songmid,mediaMid | 无缺失 | songmid=001E2eZO1RAxdW |
| 枫 | missing songmid,mediaMid | 无缺失 | songmid=003KtYhg4frNXC / mediaMid=0044M6Un0RXph2 |
| 无人之岛 | missing songmid,mediaMid | 无缺失 | songmid=001fTFGe0LqzdT / mediaMid=0007VNd52q6aSX |

分段耗时（与点歌同链路，单独跑网络段）：`qqVkey` 50~180ms（含 320k 落 128k 的一次回退）、
直链首字节 14~135ms；而 `qqSearch` 单次 387ms~1.9s —— 省掉的就是这一段。

## 0.2.74 — 2026-12-01

**QQ 候选池就是 300 首：取满 300，不满就取完，再抽 100 分批推**

用户口径：「QQ 的音乐池默认取 300 首，榜单取 300、没有 300 就取完，然后再抽进去再推荐」。
查下来这条规则本来就已经成立，之前看到的「120 首」是诊断脚本自己传了 `cap=120` 造成的误读：

- 探针 `_t_qq_depth.mjs` 翻页到底：热歌榜 `total=300`，`begin=0/50/…/250` 每页 50，`begin=300` 返回空；
  飙升榜、抖音热歌榜 `total=100`，`begin=100` 返回空 —— 「够 300 取 300、不够取完」与接口实际深度一致。
- `buildPool(cfg{mpv-qq}, {cap:300})` 实测：池 **300 首，300 首带 songmid、300 首带 mediaMid**。

这一版只做三处收口，不改规则：

1. `recommend.js` 里写死的 `buildPool(cfg, { cap: 300 })` 改成 `{ cap: POOL_CAP }`，
   池子大小只由 `charts.js` 的 `POOL_CAP` 一处决定，三个音源一起变（行为不变）。
2. 诊断脚本 `_t_qq_pool.mjs` 的 `cap` 从 120 改成 `POOL_CAP`，并额外打印各榜取回条数，避免再被误读成池子上限。
3. 新增 `_t_qq_pool_mix.mjs`：同一份配置下对比不同勾选对池子构成的影响。

实测（同一账号、同一时刻）：

| 勾选的榜 | 取回 | 去重后池子 | 构成 |
| --- | --- | --- | --- |
| 26 热歌 + 60 抖音热歌（现行配置） | 300 / 100 | 300 | 热歌 280、抖音热歌 20 |
| 26 热歌 + 62 飙升 | 300 / 100 | 300 | 热歌 212、飙升 88 |
| 26 + 62 + 27 新歌 | 300 / 100 / 100 | 300 | 热歌 129、飙升 91、新歌 80 |

抽样链路口径（未改）：池 300 → `SAMPLE_TAKE=100` 抽 100 → 每 5 批（`BATCH_REFRESH`）重抽一次、
每批推 5 首（`OUT_TOP`）；卡⑤ 侧 `WX_POOL_TAKE=300` 池、`WX_ROUND_TAKE=100` 每轮抽 100。

## 0.2.73 — 2026-12-01

**卡①/卡⑤ 点歌的字段在三个地方被剥掉 → 收成一份「点歌字段契约」（src/playspec.js）**

取榜时三家其实都已经把点歌要的键带回来了（网易云 id、酷狗 hash+album_id、QQ songmid+media_mid），
但路上一共断了三处，所以从卡①/卡⑤ 点歌仍要重搜一次：

1. `recommend.js` 的条目映射只抄了 id/hash/albumId/mixSongId（0.2.69 加 QQ 时漏了 songmid/mediaMid）；
2. `panel.js` 的推荐快照 `items` 把 hash/albumId/mixSongId 也剥了（卡① 连酷狗都要重搜）；
3. `webui/panel.js` 的 `playOne` 只传 `songId`，而且读的是 `item.title` —— 卡①/卡⑤ 的条目只有 `name`，
   等于歌名都没发出去。

现在统一成一份契约 `src/playspec.js`：

- `SOURCES`：一家一条 —— 要哪几个键、键的形状怎么校验、会带回哪些字段。
  · 网易云 `id`（单键，数字 songId）；
  · 酷狗 `hash`（32 位 hex）+ `albumId`（两键拼起来；只有 hash 只能拿匿名 128k）；
  · QQ `songmid` + `mediaMid`（两键拼起来；**media_mid 才是拼 filename 的那一段**，songmid 换 vkey）。
- `carryIds / carrySong`：候选池、天气池、推荐条目、面板快照统一走它 —— 加平台只改 `SOURCES`。
- `deriveSong`：补能推得出来的（32 位 hex 的 id 当酷狗 hash、QQ 的 media_mid 缺了先用 songmid 顶），
  空串不会冲掉 `carry` 层里的真值。
- `readinessOf`：这家键齐没齐。`playerplay.js` 开头改成先问它（不再手写 id 形态/hash/MixSongID 三套猜测），
  缺键时打一条 `keys` 日志（`missing` 写清缺哪个），并退回搜索 —— 行为和以前一样，但不再静默变慢。
- 前端：`playArgsOf()` 一个出口，把快照里的 `carry` 原样铺开；榜单/记录页那张也走它。
  以后加平台不用再改前端。

顺带修掉：卡①/卡⑤ 点击以前只传 `title`，条目里其实叫 `name` → `title || name`。

缓存版本：`recommend.json` v3、`wx-pool` v7（旧缓存没有 songmid，升级后会自动重算一次）。
实测：QQ 池 120 首 100% 带 songmid/mediaMid；卡① 快照现在 `songmid=002rGOEH1hlN8o / mediaMid=002WoshK2Hs0L3`，
后端判定「键齐、不用搜」。

## 0.2.72 — 2026-12-01

**卡② 顶上那行从「多少人喜欢」改成「多少条留言」，网易云/酷狗/QQ 三家统一**

- 原因（用户口径）：最早走酷狗客户端读收藏数，酷狗换网页后收藏数查不到了；网易云的红心数
  也读不到了 —— 三家只剩评论区还稳定给总数。所以这一行统一成「这首歌有多少条留言」：
  · 网易云 `/api/v1/resource/comments/R_SO_4_<id>` 的 `total`；
  · 酷狗 `m.comment.service.kugou.com` 榜单接口的 `count`；
  · QQ `music.globalComment.CommentRead` 热评响应里的 `data.TotalCmNum`（= 页面「评论共 N 条」，
    告白气球 85313，不是热评池那个 3964）。
- 新 `src/comment.js` 的 `commentTotal / peekCommentTotal / commentCountLabel / commentSentence`：
  数字先读缓存（`data/comment-totals.json`，成功 6 小时、失败 30 分钟），没有就后台补一次；
  显示「3964 条留言 / 8.5 万条留言 / 1.2 亿条留言」。
- 正在放的歌能拿到 ID 就一定带上：网易云用 `ctlState.trackId` 直查 —— 匿名搜歌基本搜不到原唱
  （《告白气球》整页只回翻唱版、《稻香》回的是 6 条评论的版本），只有歌名时会因为「歌名+歌手
  都必须对得上」而选择不显示，绝不挂别人的数。
- 播报开头那句同步改成「周杰伦的《稻香》，有 9.1 万条留言。」（`world.js` 的 `sayAbout`）；
  设置项文案跟着改。原来读红心数的 `liked.js` 在这条链路上不再使用（文件保留）。
- 实测：晴天（id 186016）197 万条留言 145ms；稻香 酷狗 47.2 万 1.1s；稻香 QQ 9.1 万 409ms。

## 0.2.71 — 2026-12-01

**QQ 音乐从「只能播」补成完整音源：歌词、精彩评论、此刻识别、听歌记录**

- 歌词（卡②/③）：新 `src/qqlyric.js`，走 `fcg_query_lyric_new.fcg`（匿名可读，
  `nobase64=1` 直接给明文 LRC）。songmid 优先用 MPV 队列那一格，缺了就按歌名+歌手搜一次；
  正文只用带时间轴的行拼，词头那串「合声编写：…／录音工程：…」不会再混进来；
  和酷狗同一条规矩 —— QQ 的歌只认 QQ 的词，不拿网易云兜底；
- 精彩评论（卡④）：新 `src/qqcomment.js`。原来以为 QQ 的评论接口封了（老 fcg 全 404；
  `musicu.fcg` 的 `comment.CommentReadServer` 一律 `500003/860100005`，带 cookie、算对 g_tk
  也一样）—— 那个模块名本身是错的。真正的入口是 `music.globalComment.CommentRead` /
  `GetHotCommentList`，**匿名 POST 明文 JSON 就能拿到**（不需要 cookie、不需要 sign、不需要登录）：
  `BizId` 填**数字 songid**（给 songmid 返回 `code:10000`、0 条），一页 25 条，
  单曲 `Total` 三千多。只有 songmid 时先用 `fcg_play_single_song.fcg` 换 id、连 mid 都没有才搜一次。
  点赞最高的 5 条里随机挑 1 条；缓存 6 小时、失败 30 分钟；
  实测 0.7~2.4 秒看是否要搜歌，比之前起浏览器（2.8~4 秒）快一截，也不占内存。
  页面截 DOM 那条老路（headless Edge）保留但只在接口空手时兜底；
- 此刻页认得出 QQ 的 MPV：卡④ 的来源不再只看设置，而是跟 `mpvio` 里**正在放的那一格**
  的 `source` 走（`panel.js` / `world.js`）；歌词同理（`lyric.js`）。
  MPV 一条队列混三家的歌时，不会再念到另一家同名曲的热评；
- 数据库加 QQ 专用字段：`ctlState` 透出 `trackSongmid / trackMediaMid`，
  `listening.jsonl` 的新行写 `qmid / qmmid`，曲库 `trackdb` 按 `songmid` 认歌并存两个 mid
  （直链 22 小时过期，重播要凭 songmid 重新取链）；`qq` 也进了流水/曲库的来源白名单；
- 听歌记录页：歌曲榜多一列「QQ」，每行歌手后面带音源标记（`MPV·QQ`）；
  点歌会带上 `songmid`，QQ 的歌重播不用再搜一遍；单曲时长补全（`track-dur.json`）也认 QQ 了。
  顺手按用户口径收了两处版面：**去掉「总时长」列**（累计听歌时长还在后台流水里，只是不展示，
  以后可能再加别的播放器列），字号收小一号（表头 11px / 单元格 12px），歌手展开表同步去掉总时长。

## 0.2.70 — 2026-12-01

**账号卡上直接看会员到期日：QQ 音乐、酷狗都能查到真日期了**

以前卡片只能从「给不给 320k / 是不是试听」侧面猜会员还灵不灵，现在两个平台都能问出
真正的到期时刻，并且写在卡片上 —— 折叠起来也看得见。

- QQ 音乐：`userInfo.VipQueryServer / SRFVipQuery_V2`（`musicu.fcg`，只要 cookie 就能打，
  不用开浏览器），返回 `sOverDateTime`（如 `2026-12-02 00:00:00`）与 `iCurLevel / iSuperVip`；
  结果落 `data/qq-vip.json`，30 分钟缓存，卡片上点这一行可强制刷新；
- 酷狗：`vip.kugou.com/recharge/roleinfo`，返回 `vipEndTime`（到期日）、
  `rawVipEndTime`（`23:59:49` 那种当天最后一秒）、`musicEndTime`（音乐包）、`isExpiredMember`；
  落 `data/kugou-vip.json`，同样 30 分钟缓存；
- 酷狗的坑说清楚：这个接口不认 `songinfo` 那个 token，只认登录 cookie 里的 `KugooPwd`。
  取 token 的时候顺手把它读回来存进配置；万一配置里没有，查到期时会去 9223 那个登录窗口
  现读一次并补存 —— 窗口关着且没存过，才会提示「再点一次登录并获取 ID」；
- 界面：两张卡各加一行「会员到期」（「会员 2026-12-02 00:00 到期 · 剩 1 天」这种写法，
  过期标红），并把同一句话写进折叠态右侧的摘要行 —— 三张卡收起时也能一眼看到还有几天；
- 日子怎么算：酷狗给的是「到期日」，按当天 23:59:59 算；QQ 给的是「到期时刻」，直接按那一刻算，
  所以 QQ 显示 `12-02 00:00 到期` 时，最后能用的其实是 12-01 一整天。

## 0.2.69 — 2026-12-01

**第三个音源进场：QQ 音乐，先做 MPV 榜单这条链路**

- 新增 QQ 榜单目录 `src/qqcharts.js`：30 个榜分四组（巅峰 / 地区 / 特色 / 全球），
  默认勾「热歌榜 26 + 飙升榜 62」，最多 8 个；
- 取榜：`musicToplist.ToplistInfoServer/GetAll` 拿目录、`fcg_v8_toplist_cp.fcg` 按
  `song_begin` 翻页（单次硬顶 50，热歌榜 300 首、飙升榜 100 首），落 `data/chart-qq.json`，
  与网易云 / 酷狗的缓存分文件存，互不覆盖；
- 候选池透传 QQ 专用字段：`songmid / mediaMid / size128 / size320 / sizeFlac / needPay`，
  下一首不必再搜一次；
- 播放器卡新增「MPV·QQ」：榜单目录、音质档（320 / 128 / 无损 / APE）、缓存全部跟着当前音源走；
- 播放：有 `songmid` 直取 vkey，缺就按歌名歌手搜一遍挑版本；取链一律以 `media_mid`
  拼 filename；只能拿 60 秒试听段时标题自动加「（试听 60 秒）」，并压掉带 vkey 的长文件名；
- 听歌记录、AI 命令（`netease_source` / `netease_play` 的 source）、别名表（QQ / QQ 音乐 /
  MPV·QQ）都补上第三家。

## 0.2.67 — 2026-12-01

**本次发布合并 0.2.58~0.2.67 十个版本，主线是「一首歌在这个音源放不了，自动换另一个音源接着放」**

对外就一句话：说歌名就点，放不了自己换源。

### 这版的三条主线

- **手动点歌失败，给一个「换源放」按钮**：提示条右侧一个按钮，3 秒内可点、鼠标悬停不消失；
  只在 MPV 两个档之间换（网易云 ↔ 酷狗），点下去用已记录 / 验活过的另一个源直接放，
  记录命中的是 0 请求（实测 0ms），没有记录就现搜现验（实测 500ms 上下）；
- **AI 点歌自动跨源**：当前源歌名歌手对得上就直接放，对不上或放不了就换另一个源，
  回执必须说清「原音源没有 · 已用某源放」，以及两边会员状态（那边免费 / 两边都要会员）；
- **单首指定音源不改默认**：说「这一首用网易云放」只影响这一首，后台默认音源一字不动。

### 其余关键改动（详见下面各版本段）

酷狗错误码分状态（会员过期只给 128k 试听 / 该音质档无资源自动降档 / 付费数字专辑与没直链分开提示）；
歌手名带括号差异导致同一首被拆成两行、切页之后时长丢失（时长落盘 `data\track-dur.json`）；
提示条 0.3 秒就被重绘冲掉（改 3 秒 + 悬停暂停）；两张账号卡不再互相变灰。

---

**跨源换歌之后必须交代一句：换了源，AI 不能闷声放**

用户实测：「我现在选的网易云，播放《蜉蝣志》，用的酷狗，但是 AI 并没回应，直接播放了」。
日志吻合：`1796089587015` 网易云「没有完全对得上的版本」→ `1796089587263` 酷狗 `ok:true`，
248ms 完成跨源 —— 播放链路是对的，**问题是回执没说换了源**。

原因：`netease_play` 的单首回执固定拼「已在{当前后端}播放」，跨源成功后那个「当前后端」仍是网易云，
AI 看到的就是「一切照常、已经放上了」，自然一句交代都没有；用户听到的却是酷狗的音色。

### 改法

- 单首/批量回执：`okd` 里带 `switchedTo` 的条目改为**逐首点出**那句人话
  （`《蜉蝣志》网易云没有对得上的版本 · 已用酷狗放`），不再用「已在{当前后端}播放」盖掉；
- 回执尾部加一条给模型看的硬要求：`【必须交代】有歌换了音源，回话时要说清「{原音源}没有，已用{实际音源}放」`；
- `netease_play` 的工具说明加同一口径：出现「已用某源放」就**必须**先交代原音源没有、
  实际用了哪个源，不许只说「现在为你播放」，也不许说成「已经切到酷狗」（默认源其实没变）。

### 测试

`_t_playtool.mjs` 12 项仍全绿；`_t_manifest` 通过。

## 0.2.66 — 2026-12-01

**「这一首用网易云放」不再把默认音源改掉**

用户实测：「AI 点歌要求从网易云播放，我同意了，但后台也把默认源变为网易云了，这个不需要变」。
查证：AI 走的是 `netease_source` 工具（`playerSet` → 写 `playerBackend`），
实测那次把配置从 `mpv-kugou` 改成了 `mpv-netease` —— 一次性的请求被当成了永久设置。

### 改法

- `netease_play` 新增 `source` 参数（`netease` / `kugou` / `mpv-netease` / `mpv-kugou`）：
  **只影响这一次播放**，`playerBackend` 一个字都不动；
- `netease_source` 的说明补齐口径：它**会改「以后默认」**，只有对方明确要改默认才调；
  单首指定请用 `netease_play` 的 `source`，不要调它；
- 显式指定了音源时**不自动跨源**：用户说「用网易云放」，就只试网易云，放不了如实报，
  不会偷偷换成酷狗；
- 回执改成「已在网易云（MPV）播放」并补一句「这次只是这首指定了音源，默认音源没改」，
  免得 AI 顺口说「已经切到网易云了」；
- 新增导出 `perCallBackend()`，客户端档（`netease-client` / `kugou-client`）不接受一次性指定。

### 测试

新增 `_t_playtool.mjs` 12 项（映射、大小写/空格、客户端档拒绝、工具说明口径），全绿。

**注意**：这台机器的 `playerBackend` 现在仍是 `mpv-netease`（被那次误改的结果）——
代码只保证以后不再动它，已经写进去的值需要手动改回来。

## 0.2.65 — 2026-12-01

**两张账号卡不再跟着播放器变灰：酷狗、网易云都能填**

用户口径（原话）：「这个 MPV 那边选定变灰就没用了，那个取消，可以都填」。

原来 `模型` 页选了某个播放器，另一张「账号卡」就整块 `.np-dim`（压暗 + `pointer-events:none` +
里面所有 input/button 被 `disabled`），填不了也点不了。现在点歌会跨源 —— 酷狗放不了自动用网易云、
反过来也一样 —— 两边账号/token 必须都能填，锁死另一张卡已经说不通。

改动只有一处：`src/playerpanel.js` 的 `dim` 里 `kugouCard` / `neteaseCard` 恒为 `false`
（前端规则不变，仍只听后端给的 `dim`）。其余灰化规则照旧：
「听歌设置」卡和接力卡里的「AI 推荐歌单」组仍然只对网易云客户端有效。

## 0.2.64 — 2026-12-01

**AI 点歌自己跨源：当前源没有 / 对不上，自动换另一个源直接放，并说清用了哪个源**

用户口径（原话）：「AI 点歌那边直接做跨源搜索，首先是当前源，歌曲和歌手对得上直接播，
对不上跨源搜索，能够找到播放就直接播放，并且提示当前源没有、已用什么源播放」，
「这个也是只针对 MPV，如果是客户端正常提示」；
补充：「跨源先验证 VIP，如果都有 VIP 就直接跨源」「不是 VIP 也跨源，正常提示，
两边都有、两边都没有、或者一边有需要 VIP」。

### 行为

- 只对 **AI 点歌**（`netease_play` 工具走 MPV 两档）生效；面板手动点歌仍然只在失败后给「换源放」按钮；
- 客户端档（`netease-client` / `kugou-client`）不传 `crossSource`，一字不改；
- 跨源**不看对方是不是 VIP**：免费也跨、VIP 也跨，只看那边真能不能取到链（验活）；
- 提示里把会员情况说清：那边免费 → `已用网易云放`；两边都要会员 → `已用酷狗放（两边都要会员）`。

### 关键修复：失败可能发生在「搜索阶段」

反向实测《蜉蝣志 / 石岩》：网易云搜不到「歌名+歌手」对得上的版本，`neteaseResolve` 直接返回
「没有完全对得上的版本」，**根本没走到取链**，所以原来的失败分支拿不到 `alt`，跨源不会触发 ——
而这正是用户说的「对不上就跨源」。现在 wrapper 在失败后补一次 `altAcross` 搜索，覆盖：
- 取链失败（VIP / 版权 / 付费专辑）
- 搜索对不上（同名不同歌手、只有翻唱）
- 当前源完全没这首歌

播放器自身故障（MPV 没起来、后端名不认、没给歌名）不跨源，原样返回。

### 实测

| 场景 | 结果 |
|---|---|
| 《雪霁天光》酷狗付费数字专辑 | 1994ms → `《雪霁天光》酷狗要单独购买 · 会员不含 · 已用网易云放`，真放起来了 |
| 《蜉蝣志》网易云对不上 | 1648ms → `《蜉蝣志》网易云没有对得上的版本 · 已用酷狗放（两边都要会员）` |
| 两边都没有（不存在的歌） | 342ms 正常失败，不跨源、不误报 |

### 改动

- `src/playerplay.js`：原 `playOnBackend` 改名 `playOnce`，新增同名 wrapper 负责跨源；
  `src/songalts.js` 记录里带 `fee`（那边要不要会员）；`src/playlink.js` 两个方向的 alt 都填 `fee`；
- `src/tools.js`：`netease_play` 的两处 `playOnBackend` 传 `crossSource: isMpv`。
- `_t_songalts.mjs` 30 项仍全绿；跨源属联网行为，用真实样本实测（上表）。

## 0.2.63 — 2026-12-01

**换源反过来也要真能用：网易云无源/要 VIP → 酷狗那边免费**

用户补充口径（原话）：「在点一首歌的时候，有时候网易这边无源或者要求付费 VIP，酷狗或者 QQ 那边就是免费的」；
随后明确「QQ 现在还没做，不用管，先就考虑网易和酷狗」「不考虑客户端」。
所以这轮只修 MPV 两档（`mpv-netease` ↔ `mpv-kugou`）的互相替代，网易云客户端那条路不碰。

### 查出两个真问题

1. **反向（网易云→酷狗）只搜不验活**：拿到第一条同名 hash 就给按钮，可能又是个付费版
   （《雪霁天光》官方版就是这么个坑），点了必然再失败一次。
2. **记录是死的**：歌会下架、会转付费，`data\song-notes.json` 里的旧结论被无限信任；
   更糟的是命中记录 0 请求直接返回，坏记录能骗到它自己过期为止。

### 改法

- `src/playlink.js` 新增 `altPlayable(cfg, alt)`：真打一次取链接口验活；
  **`vipExpired`（128k 试听）不算能放** —— 用户要听整首，不是听 30 秒。
- 反向搜索改成**并发验活最多 3 条同名版本**，第一条真能放的胜出（翻唱/他版收录常在这里救回来）。
- 记录加 `okAt`（上次确认能放的时间）：10 分钟内 0 请求直接用；
  超过 10 分钟、或这一源出过「放不了」的坏消息 → 花 250ms 重验一次；
  验不过就 `forgetAlt` 删掉记录重新搜，验过则 `forgetBad` 清掉旧坏消息。
- `src/songalts.js` 新增 `forgetAlt / forgetBad`。
- `src/playerplay.js`：网易云失败提示语按原因分流 ——
  `《X》网易云要 VIP · 酷狗有这一版` / `网易云没这首歌的版权` / `网易云取不到直链`。

### 实测（真实失败样本，来自 events.jsonl）

| 场景 | 结果 |
|---|---|
| 记录已存在（雪霁天光 / 蜉蝣志） | **0ms**，`via=record` |
| 无记录，网易云→酷狗（消愁 Live） | 509ms，并发验 3 条，取到可播 hash |
| 全网都没有（不存在的歌） | 235ms 返回 null，不给按钮 |
| 记录 + 坏消息 | 375ms 重验通过，坏消息清掉 |
| 坏记录（20 分钟前写的假 hash） | 989ms 验活失败→删记录→重新搜到能放的 |

### 测试

`_t_songalts.mjs` 20 项 → **30 项**（新增 forgetAlt/forgetBad/okAt 新鲜度 6 项），全绿。

### 范围

只做网易↔酷狗两源；QQ 音乐、咪咕、酷我仍未接入（UI 里的名字只是显示用）。
同一音源内的「另一个版本」替代依然未做。

## 0.2.62 — 2026-12-01

**这首歌在这个源放不了，但另一个源能放 —— 提示框上直接给一个「换源放」按钮**

用户口径（原话）：失败以后提示框出现可点击的替换按钮；这首歌要单独记录，因为其他播放器里有可播放源；
「选择其他源的替代，数据库记录了的可以直接用网易云在 MPV 播放，而且不需要等待时间」；这个选择只走 MPV。

实测《雪霁天光》：酷狗官方版 `play_url=""`、`privilege=5`（付费数字专辑）；网易云同一首
id `3462123090` **320k 直链，158ms**。所以「换源」不是理论方案，是立刻能用的。

改法：

1. 新增 `src/songalts.js`（`data\song-notes.json`）：
   - `altFromRecords(kind,title,artist)` 只读本地记录，命中就是 **0 请求、0ms**；
   - `rememberAlt` 记「这一源放不了时，另一源用哪个 id / hash + albumId + MixSongID」；
   - `rememberBad` 记「这一源为什么放不了」（paid / unavailable / need-vip），保留 30 天；
   - `altLabel` 只产出「换网易云放 / 换酷狗放」，不暴露技术名词。
2. `src/playlink.js` 新增 `altAcross(cfg,kind,title,artist)`：先查记录；没有才搜一次
   （网易云方向会**真打一次 `neteaseUrl` 验活**，避免按钮点了又失败；酷狗方向取同名同歌手那版），
   拿到就落记录。实测首次 283ms、第二次 0ms。
3. `src/playerplay.js`：`mpv-kugou` 失败且状态是 paid / unavailable / need-vip 时挂 `alt`；
   `mpv-netease` 取链失败同理反向找酷狗。有按钮时提示语压成一句
   「《雪霁天光》酷狗要单独购买 · 会员不含」，原因以外的话都交给按钮。
   播放成功时把「这一版真放上了」记下来，以后反向也能秒用。
4. `src/play.js`：支持 `forceBackend`，**只认 `mpv-netease` / `mpv-kugou`** —— 换源立刻用 MPV 放，
   不拉客户端、不等客户端起来。
5. `webui/panel.js`：
   - `toast(message, kind, action)` 支持一个按钮；**3 秒不变**，鼠标悬在提示上暂停、移开接着走剩余时间；
     点按钮立刻收起并执行，结果再回一条提示。
   - 点歌结果统一走 `showPlayResult()`：失败且另一源能放 → 提示框挂「换网易云放 / 换酷狗放」。
6. `webui/panel.css`：提示框从 `pointer-events: none` 改成 `auto`（否则按钮点不到、也悬停不了），
   新增 `.np-toast-txt` / `.np-toast-btn`，按钮不换行、不撑高提示条。

测试：新增 `_t_songalts.mjs` **20 项全过**（记录读写、0 请求命中、反向 hash 记录、按钮文案、30 天 TTL）。

**还没做**：同一音源里的「另一个版本」（翻唱 / Live）替代 —— 先只做跨源，等这一步稳定再加。

## 0.2.61 — 2026-12-01

**会员续上了，《雪霁天光》还是放不了；设置页那张卡还红着「会员已过期」**

现场两个问题其实是一件事：`err_code=0` 但 `play_url` 是空串，以前一律说「会员过期」；
探针结果又没有有效期，续费后卡片一直沿用旧结论。

实测（会员此刻有效，探针 `state=ok, err=0, br=128, free=0`）：

- 官方版《雪霁天光》/世界之外，album `215556812`，专辑《世界之外「顾时夜」2026年生日主题专辑》：
  HQ 与 base 打 `songinfo` 都是 `status=1 err_code=0 play_url="" privilege=5 privilege2="101"
  pay_block_tpl=1` —— **付费数字专辑，要单独买，会员也拿不到链**。
- 同名翻唱「阿哲的音乐信箱 - 世界之外 (雪霁天光)」，album `169039731`：
  128k 直链正常（`priv=0`）。用户看到的「酷狗有源」是这一条。

改法：

1. `need-vip` 不再一律甩「会员过期」。取链失败且没有 err_code 时，先用探针确认会员到底有没有，
   再分三种说法：
   - 会员有效 → 新状态 `paid`「这首在酷狗要单独购买（付费数字专辑/单曲），会员也放不了」（742ms 实测命中）；
   - 会员过期 → 仍用 `need-vip` 原文案；
   - 探针也查不成（网络）→ 新状态 `no-link`，中性说法，不下「会员过期」的结论。
2. 顺手修掉 `playlink.js` 里 `kugouLastState() === KUGOU_STATE.vipExpired` 的对象/字符串比较
   （恒 false，`vipExpired` 字段一直不可靠），改成取 `.state`。
3. 探针有有效期了：`PROBE_TTL_MS = 5 分钟`，`kugouEnsureProbe()` 5 分钟内复用、过期重打；
   卡片打开时按 `probedAt` 判断是否过期，不再只在 `state==='unknown'` 时探一次。
4. 播放结果当证据回写（`noteKugouEvidence`）：拿到 320k/无损且非试听 → 立刻改口「会员有效」；
   `is_free_part>0` → 改回「会员已过期」；128k + `free=0` 不算证据，不覆盖已有结论。
5. 设置页「登录状态」那一行可以点一下重新检测（`np-kg-state`），续费后不用等 5 分钟、也不用重扫。

测试：`_t_kugou_state.mjs` 34 → 46 项（新增 paid / no-link / 证据回写 / TTL 复用四组），全过。

**B 方案（同一首不同版本的显示方式）仍未做**，等用户定。

## 0.2.60 — 2026-12-01

**「听歌排名」里那一列时长，切页回来就没了（A 方案）**

现场：点歌后《失眠了》那一行两列都显示 4 分 14 秒，切到别的页再回来，酷狗那列变成「—」。

两个原因叠在一起：

1. 点歌拿到的 `durationMs` 只被前端画进当前页面那一格（`webui/panel.js:341-344`），纯内存；
   服务端没收到，切页重新要快照时只能从 `data\listening.jsonl` 的 `dur` 字段算。
2. 流水按「歌名+歌手」归一，而同一首在两个音源下的歌手写法不一样：
   《失眠了》网易云记「吴琳珂Moske」、酷狗记「吴琳珂（莫斯珂）」，id 也不同
   （`3347295437` / `842804525`），于是酷狗那 254 秒落在另一行。
   《十年》《一篇往事》《消愁》两边写法一致，所以一直正常 —— 这解释了「有的歌好、有的歌丢」。

改法（`src/trackdur.js`，新增）：

- `rememberTrackDur(kind, title, artist, sec, {id})`：点歌成功后按 `音源|歌名|歌手` 记进
  `data\track-dur.json`（键走 `store.js` 的 `songKey`，去空白、转小写；`NCM_TRACKDUR_FILE` 可覆盖）；
- `fillDurByClient(item)`：排名快照组装时补**空着的**那一列，流水里已有的一律不动
  （那行带 `at`，是「真的听过这一版」的证据）；
- `src/panel.js`：`playTrack` 成功且 `durationMs > 0` 时记一条；组装 `bySong` 后统一补列；
- `manifest.js` 新增 `trackdur` 块（内部块，affects: panel）。

测试：`_t_trackdur.mjs` **17 项**（记/查/键归一/清内存后仍读到/两音源不串/脏输入不记/补空列不动已有/文件结构）。

已知没做的（B）：同一首因歌手写法不同被拆成两行，这次不合；用户要先看「不同版本怎么显示」再定。

## 0.2.59 — 2026-12-01

「我的酷狗 VIP 过期了」—— 以前全被说成「取链失败（trackercdn 没返回直链）」，一句有用的都没有。

实测把酷狗的返回码拆开（同一天，同一台机器，只换登录态）：

| 状态 | 返回 | 老代码怎么说 |
| --- | --- | --- |
| 完全没登录态 | `err_code=30020` | 取链失败（trackercdn 没返回直链） |
| token 过期 / 假 token | `err_code=30020` | 同上 |
| **登录有效、会员过期** | `err_code=0` + `bitrate=128` + `is_free_part=1` | 当成正常播放，放一小段就停 |
| 登录有效、会员有效 | `err_code=0` + 320k/flac | 正常 |

关键点：**30020 跟歌无关**（免费歌在 token 过期时一样报），也**分不出“没登录”和“登录过期”**
（两者同码），只能靠本地有没有 token 区分；而**会员过期根本不报错**，只是悄悄降到 128k 试听。
所以单看一个码永远判不出来，只能一次探针定四态。

改动：

- `kugoupanel.js`：新增 `KUGOU_STATE` / `KUGOU_STATE_TEXT` / `kugouStateText()`；
  `kugouProbeToken` 现在返回 `{ ok, state, text, errCode, bitrate, isFreePart }`，
  `state` 为 `ok / vip-expired / login-expired / no-login / error / net` 之一，并缓存最近一次结果；
  `kugouSnapshot` 带上 `state / stateText / probedAt`，卡片不用再自己猜。
- 四态文案各自说清下一步：
  - 未登录 → 「请先扫码登录（设置 → 酷狗账号 → 登录并获取 ID）」
  - 登录失效 → 「请重新扫码登录（同路径）」
  - 会员过期 → 「只能取到 128k 试听片段（约 30 秒），续费后自动恢复，**不用重新登录**」
  - 正常 → 「登录正常，会员有效」
- **修 `kugouFetchToken` 的覆盖 bug**：四个 `return` 都把 `...kugouSnapshot(cfg)`（写死 `ok:true`）
  放在最后，`ok:false / needLogin:true` 全被盖掉 —— 于是自动刷新永远“续成功”、15 分钟退避从不生效、
  设置页失败也显示成功。现在 snapshot 一律放最前，`kugouAutoRefresh` 也改成必须 `ok && saved`。
- `playlink.js` 的 `kugouUrl`：30020 且允许自动刷新 → 先用浏览器登录态重取 token 再重试；
  重取不到就直接返回 `state: 'login-expired'` + 「酷狗登录已失效，请重新扫码登录」，
  不再冒充 trackercdn 的错。会员过期的直链会带 `vipExpired` 和 note，交给回执说明。
- `playerplay.js`：这些 note 直接进点歌回执（“MPV 正在放：七里香（酷狗会员已过期：…）”）。
- 酷狗账号卡新增「登录状态」一行（未登录 / 失效 / 会员过期标红），打开卡片时若还没探过会自动探一次；
  「登录并获取 ID」改为只认 `ok && saved`，会员过期也照实说。

**同版补的第三态：`err_code=30010`（跟登录无关）**

日志里《心似烟火》《一篇往事》报 30010，同一批《失眠了》《后来》《平凡之路》都正常。查下来：

- 30010 = **这一档音质的 hash 在酷狗已经没有资源了**（返回 `{"status":0,"err_code":30010,"data":[]}`）。
- 插件按 `kugouTier=320` 用的是搜索给的 **HQ hash**；这两首的 HQ/SQ 已没有资源，
  但**默认 128k hash 还在** —— 两首实测：HQ hash → 30010，默认 hash → 128k 直链。
- 原来的写法一遇到 30010 就把整首歌判死，实际是「高品没了，低品还有」。

改法（`playlink.js`）：按「用户选的音质 → 默认 128k」依次降级，30010 才降级、超时/网络不降级；
降级成功回执里说明「这首歌的高品/无损已没有资源，自动降到 128k」；两档都没资源才报
`unavailable`：「酷狗没有这首歌的可播资源（可能已下架或没版权）：换一首，或在设置里换回网易云音源」，
不再提登录、也不再说「trackercdn 没返回直链」。

实测：《一篇往事》（马頔）240ms、《心似烟火》（陈壹千）140ms，都从「取链失败」变成 128k 正常播。

参数矩阵也排除了其它可能：clienttime 偏移 ±1 天、换 mid/dfid、缺 platid、hash 大小写 —— 全是 `err=0`；
只有 token 截断才是 30020，乱码 hash 是 30000。30010 只跟「这一档有没有资源」有关。

**同版补的第四种：`err_code=0` 但 `play_url` 是空的（会员过期 + 会员专享歌）**

《起风了》这类会员专享/付费歌，会员过期后接口**不报错**（`status=1, err_code=0`），
但 `play_url` 是空字符串、`is_free_part=0` —— 连试听都不给；匿名 `trackercdn` 也回 `status=2`。
以前落到兜底文案「取链失败（trackercdn 没返回直链）」，完全看不出是会员问题。

现在识别为 `need-vip`，直接说：
「酷狗会员已过期：这首歌连试听都不给（会员/付费专享），续费后自动恢复；先换一首，或在设置里换回网易云音源」。
有会员时这些歌本来就正常给直链，这条路不会走到。

实测：《起风了》（买辣椒也用券）HQ/base 两档都是 `play_url=""`、`privilege=10`；
对照《七里香》《童年》《晴天》会员过期仍给 128k 试听（`is_free_part=1`），《一篇往事》base 档 `is_free_part=0` 但有 128k 直链 —— 所以判定条件是「err=0 且没有 play_url」。

- 面板提示条改为自己的 `toast()`（挂 `document.body`、样式 `.np-toast`，固定 3 秒再淡出）：
  宿主 `ui.toast` 只有 2 秒，而且卡片重绘时会提前消失（现场看只有 0.3 秒左右，长文案根本看不全）。

测试：新增 `_t_kugou_state.mjs`（31 项，打桩 fetch，不碰网络和浏览器），全量 **30 个测试文件**全绿。

工程：全量回归收成一个入口 `_t_all.mjs`（等价 `npm test`，可带关键字只跑子集），
接进 `PUBLISH.md` 的发版前自检第 1 步 —— **只在发版前跑一次**，平时改动只跑相关的那一个，
不再每次改动全跑（30 个文件约 72 秒）。

## 0.2.58 — 2026-11-30

「歌都加进歌单了，一首都不播」—— 客户端不刷新列表，她一直在等第一行。

现场：点歌三趟全报 `first-row-not-target`，日志里 `fast 2.9s` × 3，然后 `chain.closed: play-failed`；
用户那边看到的是歌确实进了「AI 推荐歌单」，就是不出声。账号黑胶 VIP7、这几首 `st=0` 都能播，
9229 端口也通 —— 排除会员、版权、CDP 三条路之后才定位到真因：

- **客户端不再自动刷新当前歌单页的列表**。`del + add` 之后服务端 300ms 就把歌顶到 #1，
  页面 DOM 连 3 秒都不变；`fastplay.js` ④ 靠「第一行 cid = 目标」判定，永远等不到。
- 点「同名那个侧栏项」是空转（路由没变就不重新取数，实测连点三次还是旧列表），所以 404 分支
  里那次「再点一次同名歌单」也是白点。
- **切到别的歌单再切回来**才会重新拉数据：实测 250ms 列表刷新到位，且不打断正在播放的歌
  （进度 00:28→00:31 连续）。

改法（`py/fastplay.js`）：

- 新增 `remountPlaylist()`：切走→切回→等标题→等第一行，作为强制刷新歌单页的唯一入口。
- ④ 先给 0.45 秒看客户端自己会不会换（旧版本会），没换就重挂载一次，再等 1.2 秒。
  实测一趟 **1.7 秒、一次成功**（`how: "add-then-first+remount"`），原来是 2.9 秒 × 3 趟全废。
- 404 分支改调同一个函数。
- **播放态判定换掉**：原来读 `[class*="cmd-icon-pause"]` 在不在，实测 play / pause 两个图标
  同时挂在 DOM 里、都是 24×24 可见，这段判定恒为 true（暂停也报「已播」）。改成读播放键自己的
  `data-log.params.type`：`pause` = 正在放、`play` = 已停，实测按一下翻一次，和进度条同步。

同版本一起做的「此刻页」性能改动（一直在讨论的那三条）：

- **① MPV / 酷狗 后端不再走 `currentTrack`**：歌名、歌手、在播状态 `ctlState` 一次全给（MPV 14ms），
  原来还要花 600ms 走 CDP → SMTC → 后台 PowerShell，而那条路本来也拿不到进度。
  红心数（`getLiked` 走 CDP）也只在客户端后端才读。
- **② `snapshot` / `refresh` 两个方法终于分开**：`nowSnapshot(cfg, ctx, fresh)`，3 秒轮询走
  `snapshot`（吃 track 5s / nowplaying 8s 缓存），面板「刷新」和用户动作后传 `true`。
  原来第一行写死 `fresh: true`，等于每 3 秒把那条 600ms 的链路完整跑一遍 —— 这就是「一切到此刻页 CPU 就上去」。
- **④ 进度条本地插值**：快照仍 3 秒一次，但前端每 500ms 按本地时间把进度往前补一格，
  不再「每 3 秒跳一格」。拖拽中 / 暂停时不动，等下一条快照校正。

实测（`now.snapshot`，本机）：

| 场景 | 0.2.57 | 0.2.58 |
| --- | --- | --- |
| 客户端后端 稳态 | 641–953ms | **5–9ms** |
| MPV 后端 稳态 | 641–953ms | **11–14ms** |
| 客户端后端 冷启动 | 1219ms | 800ms |

顺手做的「脏数据自己清」（`src/prune.js` + `src/songid.js`）：

- 听歌流水里混着视频 / 播客 / 本地文件名（`yongye1_2`、`斑马，斑马 (128k)`、`obj%2F…mp3` 这类），
  在网易云永远查不到 id，而失败不入缓存 → 每轮补 id 都重跑一遍，一天上千条 `no-match`。
- 现在按「歌名|歌手」记失败次数（`data/songid-miss.json`，原子写，进程被停也不丢数），
  **累计到 20 次就把那条记录从 `data/listening.jsonl` 删掉**，派生小缓存（她怎么听 / 喜欢与否 /
  评论 / 歌手与身份修正）一并清空。**不拉黑、不维护名单**——记录没了，下一轮就没有它可查。
- 只算「搜到了但没有匹配」，网络异常（`error`）不计数，免得断网一次把好歌记死。
- 阈值与路径可用 `NCM_SONGID_MISS_LIMIT` / `NCM_SONGID_MISS_FILE` / `NCM_LISTENING_FILE` 覆盖（测试用）。

全量 29 条回归全绿（新增 `_t_prune.mjs` 10 项）。

## 0.2.57 — 2026-11-30

「换播放源」要能被一句话叫出来 —— 不用他追问三轮。

起因是他问「你会不会换播放源」，答的是「我这边的点歌工具就那几个，放歌、账本、推荐、暂停、音量，里面没有换播放器这一项」——
工具其实早就有（0.2.53 的 `netease_source`），是她照着自己的旧印象答的，没去翻手上真正的工具清单；
最后被提醒「好像有命令」才切成功。问题不在能力，在**入口不够显眼**。

- `ENV_PROMPT.md`：「换源」从「用哪个工具」列表里的一条，升成独立一节 **「换播放源（换音源）」**。
- 触发说法补全：换播放器 / 换音源 / 换个来源 / 换到酷狗 / 用酷狗放 / 用 MPV 放 / 切回网易云 / 切到网易云客户端 / MPV 放网易云的歌。
- 加一条硬规矩：**别凭记忆说「没有换源这一项」**，拿不准先在工具清单里翻一遍再说。
- 四档写法、含糊时只回清单、问「现在用的哪个源」只报现状、切完要问「重放一遍吗」、没切成要如实说 —— 都收进这一节。
- `src/tools.js`：`netease_source` 的工具描述补「换音源 / 换个来源」两个说法（工具声明每轮都进上下文，只加关键词，不加长句）。
- **真因：`describe.json` 从 0.2.43 就没再生成过** —— 里面只有 5 个工具，没有 `netease_source`，envPrompt 也是旧的。
  重新跑 `_gen_describe.mjs`：现在 6 工具，envPrompt 全文与新 `ENV_PROMPT.md` 一致（`_t_describe.mjs` 复验通过）。
  以后改工具声明或 ENV_PROMPT，发版前必须重跑一次 `_gen_describe.mjs`。
- 顺手把三条过期断言对齐现状（只改测试，不动产品逻辑）：`_t_proc` 参数表 10→13、`_t_log` 自己打开 `NCM_LOG_TEST=1`、
  `_t_wx` 按「一次 5 句 / 纯文本兜底成一句」。全量 28 条回归全绿。

同版本一起发布的还有今天前三次改动：0.2.54 音量默认 100 且落盘、0.2.55 复用对齐 + 空闲 10 分钟收掉、0.2.56 清点 mpv 不再调 PowerShell。

## 0.2.56 — 2026-11-30

清点/结束 mpv 不再调 PowerShell —— 改成「自己记 PID + 原生杀」。

0.2.55 用 `Get-CimInstance` 读命令行来认「哪只 mpv 是我们起的」，实测每次调用约
**480ms CPU / 380–420ms 墙钟 / 60MB 峰值**，是全流程里最重的一步，而它只为了回答一个
我们自己早就知道答案的问题：pid。

实测对比（同一台机，各 3 次）：

| 方式 | CPU | 墙钟 | 是否新起进程 |
|---|---|---|---|
| PowerShell + CIM | 470–500 ms | 380–420 ms | 是（≈60MB） |
| tasklist 查一个 PID | 15.6 ms | ~40 ms | 是（几 MB） |
| 管道 `status()` | 3–8 ms | 3–8 ms | **否** |
| `process.kill(pid, 0)` | 0.002 ms/次 | – | **否** |
| IPC `quit` | 复用已有连接 | – | **否** |

改动：

- spawn 时把 `child.pid` 记进 `data\mpv-pid.json`；进程退出（`exit`/`error`）自动清掉。
- 放歌前判断「能不能用」只看 `status()`（管道，3–8ms）：能连上就直接复用，**不杀、不查进程**。
- 需要结束时先 IPC `quit`（同一根连接，零新进程）；1.2 秒还不退，才 `process.kill(pid)`。
- 强杀前用一次原生 `tasklist /FI "PID eq N"`（15ms）确认还是 `mpv.exe`，防 PID 被系统回收后误杀别的程序。
- 删掉 `py/mpvprocs.ps1` 与 `netease.mpvprocs` 这条 profile —— 全流程不再起任何 PowerShell。
- 只剩一个兜底：管道不通、而盘上记的 pid 还活着且确实是 mpv.exe 时，才强杀后重启（仍然不用 PS）。

## 0.2.55 — 2026-11-30

MPV 进程的生死：活着就复用（拉回当前世界），空闲 10 分钟就收掉。

### 复用对齐（不再「新开一只」也不「带着旧状态跑」）

以前 `ensureRunning()` 只做一件事：`status()` 通就 `return true`。结果是——
旧 MV 上的随机模式、20% 音量、上一轮队列原样带进新世界；而管道不通时又直接 spawn，
偏偏 Windows 命名管道不是独占的（实测两只 mpv 能同时活着），于是会「开两个」。

- 复用前对齐三样：音量按盘上记着的值（状态条标准）、模式按 `readMode()`、
  队列只在 `idle` 且条数与 `mpv-list.json` 对不上时按盘上重建（`alignQueue`，只由 `playUrl` 传）。
- 管道先连三次（每次 350ms）再判「没在跑」——单次失败可能只是 mpv 刚起、还没挂上管道。
- 管道不通但进程还在：先 `reapOurMpv()` 清掉命令行带我们那条管道的（卡死的 / 多出来的），再起一只。
- 判定「是我们那只」只认命令行里的 `--input-ipc-server=\\.\pipe\netease-play-mpv`，
  你自己开的 mpv 不会被误杀。清点走 `py/mpvprocs.ps1`（CIM 读命令行，`netease.mpvprocs`）。

### 空闲 10 分钟收掉

- `startIdleWatch()` 挂在 `world.start()`，每 30 秒看一次：**`idle === true`（真的没加载任何文件）**
  且距最后一次操作超 10 分钟，就 `quitMpv()`。
- 暂停在中途的不算空闲 —— 那还算在听，杀了会丢位置。
- 退出先走 IPC `quit`，1.2 秒还不退再按 PID 强杀（同样只杀我们那只）。
- 起播、入队、暂停、切歌、调音量、切模式都会刷新「最后活动时间」，所以正常听歌不会被误杀。
- 代价：下次点歌要重建管道（约 0.2–0.6 秒）+ 恢复队列，实测总延迟 1 秒内。

## 0.2.54 — 2026-11-30

MPV 的音量：默认改成 100，并且调过就记住。

以前 `state.volume` 写死 20，只在 spawn mpv 时用一次（`--volume=20`），手动调到 45 只改了当前进程 ——
MPV 一重启或被杀后重建就回 20，听感就是「有点小」，而且面板上的数字和实际起步音量对不上。

- `data\mpv-vol.json` 记音量：模块加载时读一次，`setVolume()` 成功就落盘。
- 文件不存在 = **默认 100**（用户口径：「把默认音量调到 100%」）。
- 与 `mpv-mode.json` 同一套路：盘上有值就照盘上的来，没有才用默认。
- 状态条就是唯一标准（用户口径）：
  - MPV 没在跑时，状态条的 `volume` 显示盘上记着的值（`mpvio.savedVolume()`），不再是空；
    这个值同时就是下次起播时的 `--volume`。
  - 没放歌时拖状态条，只记盘（`saved:true, started:false`），**不再为了一个音量把 mpv 拉起来**。
  - 放着歌时拖 → 立即设到 MPV 并落盘；此后一直保持，除非再手调。

## 0.2.53 — 2026-11-30

两件事：她能自己换播放器了；MPV 的播放模式默认改成「随机」。

### 新工具 `netease_source`：她真的能把歌换到酷狗 / MPV

以前说「切换到酷狗 MPV」，她只能嘴上答应 —— 配置里只有面板「模型」页那张卡能改，
模型侧根本没有切源的工具，歌照旧从网易云出。

- `src/tools.js` 新增 `SOURCE_DECL` + 处理函数：`target` 四选一
  （`netease-client` / `kugou-client` / `mpv-netease` / `mpv-kugou`），走的是和面板同一个
  `playerSet()` —— 写 `playerBackend`、清酷狗小队列，改完立刻回读。
- 不传 `target` 只报「现在用的是哪个 + 可以换到哪些」，供她问一句「切哪个」。
- 中文 / 简写兜一层别名（`酷狗MPV`、`mpv·网易云` 之类），语音转写歪了也认得。
- 切 MPV 前先看 `ready.mpv`：没装 mpv.exe 就直接回一句人话，不会切到放不出声的源。
- 切换**不搬歌**：返回值里明说「要接着听就再 `netease_play` 放一遍」；
  `ENV_PROMPT.md` 也加了一条 —— 切完先问「要重放吗」，别自己宣布「已经在酷狗放了」。
- `src/index.js` 的 `describe.tools` 补上这条（少写会被宿主 `check:extension` 报红）。

### MPV 播放模式：默认「随机」，并且记住手动切过的

- `src/mpvio.js` 新增 `data\mpv-mode.json`：`setMode()` 成功就落盘，
  MPV 管道刚建好时（`ensureRunning`）把上次的模式设回去。
- 文件不存在 = 从没选过 → **默认「随机」**（用户口径：「播放列表后面那个默认选择是随机」）。
  以前不落盘也不设，MPV 每次重启都回落到它自己的默认值，面板上一直显示「关闭」。
- 另加 `ensureMode()`：插件一启动就探一下 MPV，在跑就按盘上的模式设一遍。
  MPV 是常驻进程，关了 Coopanion 也不退出 —— 只挂在 `ensureRunning` 上的话，
  一直在跑的那个永远轮不到「默认随机」（实测就是这个情况：MPV 19:09 起的，模式还是「关闭」）。

## 0.2.52 — 2026-11-30

接力卡里「接力落进『AI 推荐歌单』」那一组，改成跟播放器绑死：只有选「网易云客户端」时才能用。

- 设置页那三个框（接力点歌歌单 / 这张歌单每天清零 / 几点清零）原来不管选哪个播放器都亮着，
  可这张歌单只有「网易云客户端」在用：MPV 放的是自己的播放队列、根本不读客户端歌单，
  酷狗客户端也管不了歌单。现在整组一起灰掉：`.np-dim` + 三个控件真 `disabled`（数字框也认 `enabled` 了），
  鼠标点不了、Tab 也进不去，hover 直接说明上面这个原因。
  只灰这一组，**整张接力卡不动** —— 接力开关、来源、播报、此刻设置照旧能用。
- 判据仍由后端 `playerSnapshot().dim.chainPlaylistGroup` 给（`!needsNeteaseClient`），前端不自己算。
- 后端兜一道：`pickTargetPlaylist()` 与 `dailyClearReco()` 在非网易云客户端时直接返回空 /
  `reason:'not-netease-client'`，旧配置里残留的勾不会再把歌单名塞给别的后端。

## 0.2.51 — 2026-11-30

修「点《消愁 (Live)》报不能播放，队列里却进了原版《消愁》」；同时把「带 Live / 不带 Live」定死为两首歌。

- 根因：`chain.json` 的 `base.id` 存的是酷狗 MixSongID（如 `192317280`），而 `neteaseResolve()` 只要看到 `/^\d{4,}$/` 就当网易云 songId 直接用，于是压根没搜索就去取链，必失败。
- `src/playerplay.js` 新增 `neteaseIdTrusted()`：纯数字 id 不代表「网易云 id」，先问曲库——曲库里有网易云这条才走 id 快路径；曲库说它是酷狗的（有 `kugou:<id>` 记录）就强制按歌名+歌手搜。脏 id 不再写进曲库，避免下次被自己写脏的记录反向骗过。
- 取链失败后用「已确认的歌名 + 歌手」**重查一次 id 再试一次**（实测《消愁 (Live)》359ms → 命中 `1400244294` → 320k 直链）；重查仍失败就如实报错，绝不拿别的版本顶。
- `src/playlink.js`：`neteaseCandidates()` 先做写法归一（全角括号 `（）`、全角斜杠 `／`、全角空格 `\u3000`）；实测 `消愁（Live）` 以前 exact=0 必失败，现在命中 `1400244294`。
- 版本标记口径（用户要求）：**带 Live 与不带 Live 是两首歌，不能记成一首**。
  - 酷狗 `kugouCandidates()` 原来「候选带 LIVE 且去掉标记后同名」就算 exact，且 exact 里优先 LIVE —— 点原版会被现场版顶替；现在改成「只有点歌名自己写了 Live/现场，才认现场版」，优先 LIVE 的规则也只在点 Live 时生效。
  - `src/trackdb.js` `putTrack()`：同一个 id 被不同来源用不同写法喂进来时（酷狗窗口标题 `消愁 (Live)` vs 搜歌结果 `消愁`），保留带版本标记的那个，不再把 Live 抹掉。
- 账本与榜单本来就按 `client:id` / `歌名|歌手` 记，版本天然分开，本次未改。
- 新增（用户要求）：网易云账号卡下面加一个和酷狗一样的「搜歌」框。
  - `src/neteasepanel.js` 新增 `neteaseSearch()`：只发一次 `api/search/get`，不需要 `MUSIC_U`、不弹窗；返回 歌名 / 歌手 / 专辑 / 时长 / 付费标记。
  - `src/panel.js` 新增两条方法：`neteaseSearch`、`neteasePlay`（后者要求当前播放器是网易云源，否则拒绝，免得数值 id 被送去酷狗）。
  - 前端 `webui/panel.js`：账号卡里音质选择下面多了搜索行 + 结果列表，点一条直接播（走 `playSong`，会照常记点歌次数）。
- 修 0.2.51 自己的两个问题（实测反馈）：
  - `kugouLookup()` 里用了 `kugouCandidates()` 内部的 `wantLive`，一点酷狗歌就抛 `wantLive is not defined`，整条酷狗点歌全废 —— 已在 `kugouLookup()` 里自己算。
  - 「网易云卡 / 酷狗卡 互斥变灰」原来只加 `.np-dim`（压暗 + 挡鼠标），现在判定挪到 `paintPlayer()` 最前面，并把卡内 `input/button/select` 真正 `disabled`、`tabindex` 置 -1：变灰就是选不了、也搜不了，键盘 Tab 也进不去。
  - 此刻页那行「网易云没开 —— 只有真要放歌的时候她才会去打开它」整行删掉（用户口径）：客户端开没开是她的内务，选 MPV 时完全无关，挂着只像报错。「播放器没连上」也不再拿网易云客户端当判据（新增 `clientGate`，只在网易云客户端后端生效）。

## 0.2.50 — 2026-11-30

修复 MPV·网易云会员直链 403 / 不播放 / 跳到别的歌。

- 实测网易云 `song/enhance/player/url/v1` 返回的 `m704` / `m804` 直链在当前网络下返回 `403`（`X-AUTH-MSG: auth failed - origin failed`）；同一串 path/query/authSecret 换到 `m701/m702/m703/m801/m802/m803` 可正常 `206 audio/mpeg`。
- `src/playlink.js` 新增 `neteaseFastCdnUrl()`：拿链后按码率直接换节点——320k/无损换 `m701` 系，128k 保持 `m8`/`m7`；保留 path/query/authSecret，不发起探测，额外耗时 0ms。
- 去掉取链后对原链接的 HEAD：原节点 403 时会白等约 80ms，且体积 `d.size` 已由接口返回，实测与可用节点 `Content-Range` 一致。
- 实测《碎碎念》原链 `m804` 403；换 `m701` 后 MPV 实播成功（`playing=true`、`dur=132.75s`、`trackId=2097443876`）。
- 多首验证：《后来》《真的爱妳》《予你》《慌啥子嘛》《碎碎念》换 `m701` 后均为 `206`；《平凡之路》128k 原节点 `m8` 本身可用，换 `m701` 会 400，因此按码率分流。

## 0.2.49 — 2026-11-30

网易云 `MUSIC_U` 解密后明文存盘；失效自动重读，读不到再弹登录框。

- `src/neteasepanel.js`：解出的 `MUSIC_U` 明文写入 `data\netease-session.json`（含账号昵称、会员类型、保存时间、有效期）；下次启动优先复用，不再每次起 PowerShell 解密。
- 取链遇到 `-110` / `-460` / `301`（或账号接口 `200` 但没 profile）时，丢掉旧 session，自动重新读本地 `Cookies` 解密一次，再重试；只重试一次，避免死循环。
- 本地 Cookies 已过期也会跳过；`neteaseSnapshot` 首次打开时如果没有 session，会自动读一次并保存。
- 账号卡新增登录提示框：读不到可用 `MUSIC_U` 时显示「需要登录网易云」，可「打开网易云客户端」；打开后每 5 秒自动尝试读取，最多 4 次，登录成功就自动收起。
- 账号卡文案改为「读取并保存」「清除已保存凭据」，并明确写明 `MUSIC_U` 明文会存到 `data\netease-session.json`、会跟 `data` 备份一起走。
- `src/playlink.js`：`getNeteaseCookie(cfg)` 改为使用保存的 session；失效时调用 `refreshNeteaseCookie()` 重读并重试。
- 实测：本地解出 994 字节 `MUSIC_U`；session 文件写入/读回一致；账号 `vipType=110`；《后来》320k 13,658,950 字节、无损 39,218,044 字节。

## 0.2.48 — 2026-11-30

网易云账号卡 + 本地 MUSIC_U 取会员直链，MPV·网易云也能选 320k / 无损。

- 新增 `src/neteasepanel.js`：读 `%LOCALAPPDATA%\NetEase\CloudMusic\webapp*\Cookies` 和同目录 `LocalPrefs.json`，用 Windows DPAPI 解出 AES key，再用 AES-256-GCM 解出 `MUSIC_U`；不需要网易云客户端在线，也不需要浏览器/CDP。
- `src/playlink.js` 的 `neteaseUrl()` 改成优先用本地 `MUSIC_U` 调 `song/enhance/player/url/v1`，按 `neteaseTier` 取 128k / 320k / 无损；没有登录态或接口失败才回退匿名 `outer/url`。`playerplay.js` 调用时传入当前配置。
- 「模型」页新增「网易云账号」卡：显示账号昵称/会员、`MUSIC_U` 尾号、本地数据目录、有效期、上次读取；提供「读取本地登录态」「验证账号」「清除内存」，Cookie 明文不回前端、不写配置。
- 播放器卡音质三档从「只对 MPV·酷狗」改为「MPV·网易云 / MPV·酷狗」都显示；新增 `neteaseTier`，和 `kugouTier` 各存一个键，切音源不互相覆盖。
- 实测本地 `MUSIC_U` 解出 994 字节；账号 `vipType=110`；《后来》320k 13,658,950 字节、无损 39,218,044 字节；《平凡之路》没有更高档，自动回退 128k。

## 0.2.47 — 2026-11-30

酷狗 MPV 队列行补 MixSongID，不再把 hash 当歌曲 ID。

- `mpvio.playUrl()` / `enqueueUrl()`：写入队列时把 `meta.mixSongId` 一并带上。
- `mpvio.listEntry()` / `saveNow()`：酷狗行只有 `mixSongId`、没有 `id` 时，统一用 MixSongID 当 `id` 落盘。
- `playerctl.mpvIdentity()` 最后兜底：MPV 歌名/歌手全缺时，先按 hash 查本地 `trackdb`，本地没有再用 `ensureTrack()`（hash + albumId → `kugouMeta`）补 MixSongID；只有确实补不到才退回 hash。
- 实测 `mpv-list.json` 里 45 条酷狗行原本 `id` 全为空、只有 hash；同一条 hash+albumId 能查回正确的 `album_audio_id`（MixSongID）。

## 0.2.46 — 2026-11-30

网易云 MPV 乱码标题改为按 songId 回填，不再只靠标题猜歌名。

- `mpvio.resolveNeteaseMeta()`：只给网易云 songId 时，先查本地 `trackdb`；本地没有或字段不全，再查官方 `song/detail`，查到写回曲库（歌名、歌手、时长）。
- `mpvio.ensureCurrentIdentity()`：当前 MPV 行如果是网易云，按 playlist `filename` 里的 `id=` 取 songId，回填 `title`/`artist`，并写回 `mpv-list.json`、`mpv-now.json`；不是网易云就原样返回。
- `mpvio.syncQueueWithPlaylist()`：队列行缺 ID/source 时，从当前 MPV 条目的原始 URL 补齐；`obj%2F...` 仍只当无效标题，32 位 hex 不当歌曲 ID。
- `mpvio.readList()`：保留有 URL、标题为空的行，长驻面板/重启后仍能按 ID 回填。
- `playerctl.ctlState()`：MPV 后端在身份核对前先跑一次 `ensureCurrentIdentity`，当前网易云曲目的标题/歌手/ID 会一起补齐。

## 0.2.45 — 2026-11-30

修 MPV·网易云播 `outer/url` 直链时，面板把 `obj%2F...mp3` 内部文件名当歌名显示。

- 新增 `mpvio.cleanMpvTitle()`：把 `obj%2f` / `obj/` 开头、`http(s)://`、`%2f` + `.mp3` 结尾、以及超过 96 字符的 MPV `media-title` 判为无效；只作用于 MPV 自己报的标题，队列/用户歌名不受影响。
- `mpvio.syncQueueWithPlaylist()`：匹配队列时把内存队列和 `mpv-list.json` 一起参与；匹配不到当前 URL 时用 `mpv-now.json` 兜底补歌名/歌手/ID，避免长驻面板因旧内存队列把新歌标题留空。
- `mpvio.current()`：队列里当前格标题为空时，按 URL 核对后用 `mpv-now.json` 补回，绝不拿上一首顶替。
- `playerctl.js`：`mpvIdentity()` 和 `shownTitle` 都过滤掉 MPV 的 URL 型标题；面板顶部和播放列表当前行不会再显示编码串。

## 0.2.44 — 2026-11-30

榜单页打开后冻结排序，点歌只补「当前播放器那一列」的旧歌单曲时长。

- `webui/panel.js`：去掉 5 秒自动重画；表格打开期间歌曲行、排序、听歌次数、累计时长全部保持原样。只有切换歌曲榜/歌手榜、切换点歌/听歌口径、或关闭后重新可见时才拉全量快照。
- 点歌不再 `tick()` 整表重画；只按当前播放器对应的列（网易云/酷狗）判断该列是否缺单曲时长。已有值就完全不动作，缺失才请求补一次，另一列缺不缺都不查。
- 补到时长后只改那一行的对应格子，不重排、不清表，滚动位置保持不动。
- 新增 `trackdb.fillTrackDuration()`：按当前源补单曲时长；老记录只差时长时也不会因为“曲库已有歌名”提前返回。歌名/歌手核对、ID/hash 匹配沿用原播放链规则，不跨源、不用时长猜版本。
- `playerplay.js` / `play.js`：点歌返回里带上 `durationMs` 和实际源；MPV 网易云路径用已解析的 songId 查官方时长，MPV 酷狗/客户端优先复用 `songinfo` 里的 `timelength`。
- `src/panel.js` 的 rank 快照带上当前播放器 `playerSource`，前端据此决定点歌时要不要补时长。

## 0.2.43 — 2026-11-30

网易云榜单改成直接走网络，不再依赖网易云客户端；MPV 模式也能正常取榜。

- `py/chart.js`：去掉 CDP 页面 fetch，改成 Node 直接请求公开的 `music.163.com/api/v6/playlist/detail`；不带 cookie，客户端没开也能取。
- `src/chart.js`：取榜不再传 `cdpPort`；注释同步改成网络直取。
- 每日推荐保持原样：它需要网易云客户端的登录态（`MUSIC_U`），MPV 模式取不到。
- `songpool.js`：只在「网易云客户端」后端才取每日推荐；MPV 模式直接跳过，避免白等 20 秒 CDP，300 首全部由榜单补。
- `recommend.js` / `wxreco.js` 的缓存签名加入播放器 id：客户端和 MPV 的候选池不同，切换后必须重算。

## 0.2.42 — 2026-11-30

`audioout.exe` 从 .NET C# 换成原生 C++ / WASAPI，体积和内存都降下来，也不依赖 .NET Framework。

- `bin/audioout.exe`：54KB 原生 C++；枚举 render 输出端点，采 3 轮峰值；任意端点 >= 0.005 即有声；输入端点不参与。
- 实测约 270ms；专用内存约 2.3MB，工作集约 10.6MB（大部分是系统共享 DLL）。
- 保留 `py/audioout.ps1` 兜底：exe 缺失或失败时自动退 PowerShell，安静判断不断。
- `src/audioout.js` 逻辑不变：exe 优先、2 分钟缓存、开口前 `fresh` 确认。
- 源代码 `native/audioout.cpp` 留在仓库维护，但不随 npm 包发布；`package.json` 的 `files` 已移除 `native/`，`.npmignore` 也排除。
- 卡②③④的播放进度播报逻辑不变。

## 0.2.41 — 2026-11-30

安静判断改成系统输出探测：只要任意声卡还有音频输出，就不算安静；输入/麦克风不参与。

- 新增 `bin/audioout.exe`（C# Core Audio，约 8KB）：枚举所有 render 输出端点，采 3 轮峰值；任意端点有波形就算“有声”。
- 新增 `py/audioout.ps1` 兜底：exe 缺失或起不来时，用同一套 Core Audio 逻辑继续探测。
- 新增 `src/audioout.js`：exe 优先、PowerShell 兜底；结果缓存 2 分钟。
- `listening.js` 的 `checkIdle`：有音频输出时清零安静起点、不再累计；到点准备主动问之前再用 `fresh` 确认一次，避免 2 分钟缓存误判。
- 卡②③④的播放进度播报逻辑不变，仍由当前歌曲决定。

## 0.2.40 — 2026-11-30

歌手记录框改成贴着歌手行展开，并自动纠正切歌串 ID 的记录。

- 点歌手名后，详情框直接插在那一行下面；第 2 名及后面的行整体下移，不再固定挂在四张表下面。
- 详情框按 5 首歌的高度显示，框内可用鼠标滚轮看全部；展开时外层榜单临时不再被固定高度截断。
- 再点同一个歌手，或点框里的「收起」，详情行删除、第 2 名回到原位。
- 新增自动身份校验：播放/读流水时发现 hash 属于另一首歌（如《斑马，斑马》带着《永夜》的 hash），旧歌手不再可信，按歌名自动找正式原唱；修正结果落 `data/identity-fixes.json`，不改 `listening.jsonl`。
- 点播时同样先校验；hash 和歌名对不上就丢掉旧 hash，按修正后的歌手重搜，不再拿上一首的 hash 去取链。
- 自动反查只接受同名、无 Live/DJ/伴奏/翻唱等版本词的首选结果；确认不了就保持未知，不硬套旧歌手。

## 0.2.39 — 2026-11-30

歌手记录框细化、多歌手归属、未知歌手反查，以及 AI 暂停/停止控制。

- 歌手记录框独立配色，歌手名用左右括号包住，括号和名字同色。
- 点开后的列表按听歌次数降序；数据不截断，首屏约 10 行，超出滚动看全部。
- 再点同一个歌手名收起；每次重新打开都重新查一次，不保存展开状态。
- 框旁新增「播放全部」，按当前列表顺序整批起播/入队。
- 多歌手按 `/`、`、`、`，`、`;`、`；` 拆分：`陈奕迅/王菲` 点陈奕迅或王菲都能看到同一首；`&` 暂不拆。
- 新增未知歌手反查：只对空歌手按歌名查一次，结果落 `data/artist-fixes.json`，不直接改 `listening.jsonl`；查到唯一歌手才修正，查不到保持未知。
- AI 新增 `netease_ctl`：`stop` 统一按暂停处理，不退出客户端、不关 MPV；也支持 pause/play/toggle/next/prev/volume。

## 0.2.38 — 2026-11-30

听歌榜里的歌手名可以点，点开看这个歌手已经记录过的全部曲目。

- 歌曲榜、歌手榜里的歌手名都改成可点按钮；点一下在表格下方展开「歌手记录」。
- 新增 `rank artist` 查询：按歌手精确过滤全量曲目，不受榜单前 100 首限制。
- 展开区显示：已记录多少首、点歌多少次、听歌多少次/总时长，以及每首歌的点歌/听歌/总时长/最近。
- 空歌手按「未知歌手」聚合；点「收起」回到原榜单。
- 展开区里的歌名仍可直接点播。

## 0.2.37 — 2026-11-30

酷狗链路同名同歌手有 LIVE 标识时，优先选 LIVE 版本。

- 酷狗搜索候选按歌名/专辑识别 `Live`、`现场`、`演唱会`、`livehouse`、`Live 版`；命中加 18 分，并免掉原来的 `live`/`现场`版本词扣分。
- 同名同歌手有多个完全匹配版本时，优先从 LIVE 候选里挑；LIVE 里再按时长最长、搜索顺序最前。
- 酷狗选版后回填实际选中的版本名，队列和回执会显示 `(Live)`，不会再看着像普通版。
- 同歌手的 LIVE/现场版回执按实际版本名报，不再误写成「没找到原唱」；同时带翻唱/DJ/伴奏等词的仍按非原版处理。
- 只对酷狗链路生效；网易云的 Live 仍按原来的版本词扣分，不改变。

## 0.2.36 — 2026-11-30

MPV·酷狗取链碰到 token 失效时，先自动刷新一次登录态；刷新不了才提示重新登录。

- VIP 歌取链遇到 `err_code=30020` 时，用现有酷狗浏览器登录态自动重取一次 token。
- 自动刷新优先用无窗口模式的插件专用浏览器；已经有窗口在跑就复用，不额外抢焦点。
- 无窗口浏览器刷新完就关掉，之后手动点「登录并获取 ID」仍能正常弹出登录窗口。
- 新 token 验活通过才写回配置，随后自动重试原歌；免费歌仍可先走匿名 128K 兜底，不白开浏览器。
- 自动刷新失败或浏览器里没登录态时，返回「酷狗登录已失效，请在「酷狗账号」卡点「登录并获取 ID」重新登录」。
- 自动刷新失败后 15 分钟内不再重复开浏览器，避免每首歌都弹窗。

## 0.2.35 — 2026-11-30

酷狗账号卡只保留一个按钮「登录并获取 ID」，并且验活通过才保存 token。

- 删掉单独的「登录」按钮；点「登录并获取 ID」会打开酷狗窗口，在窗口里登录后取 token。
- 取到 token 先验活，`errCode=0` 才写配置；`30020` 这类无效 token 不再落盘。
- 面板只在 `ok && ready` 时显示成功，不会再把“取到了但验证没过”误报成成功。
- 没抓到登录态时提示回到同一个按钮再点一次，不再让人找「重新获取」。

## 0.2.34 — 2026-11-29

AI 批量点歌只报第一首、不报排队歌名。

- 工具说明末尾新增【批量回执】规则：第一首在播放，后面进队列；回话必须把队列歌名逐首报出来，不能只说第一首。
- 这条规则对自定义 `aiPlayPrompt` 也强制追加，旧文案里的“放好以后一句”不会再压掉批量回执。
- 批量工具返回改成「本批 N 首：第一首《X》正在播放，其余 N 首已排队」+「按顺序：《A》、《B》…」，模型不用再从“已加入队列”里猜。
- 不改变实际入队和播放顺序，只改回执文字与 AI 指令。

## 0.2.33 — 2026-11-29

MPV 只有歌名时的识别顺序改成“曲库优先 → 官方兜底 → 核歌手/时长 → 回判歌名”。

- 队列 hash/ID 不再因为“队列标题和 MPV 标题不一致”而被拒绝使用；`yongye1_2` 这类占位名也能查到官方。
- MPV 同时有歌名+歌手时，标题/歌手仍信 MPV，但按 hash 把 ID 和曲库记录补齐；英文歌差一个 `(Explicit)` 也能入库。
- 曲库里有这条记录就直接用曲库；曲库没有才查官方，查到后写回曲库。
- 用官方/曲库先补歌手，再核对歌手；时长按秒取整比较，允许 ±1 秒取整误差。
- 歌手、时长都对，只有 MPV 歌名不对 → 用官方/曲库歌名覆盖。
- 歌手或时长有任何一项真对不上 → 保留 MPV 当前歌名，错误详情单独写 `data/identity-errors.jsonl`，不污染主曲库。
- MPV 同时有歌名+歌手的分支保持原样，英文正常标题不会被官方版本后缀改掉。

## 0.2.32 — 2026-11-29

酷狗同名同歌手不再要求“唯一完全匹配”，榜单跨来源点歌不再把网易云 ID 当酷狗 ID；时间显示补到秒。

- 酷狗搜索里歌名 + 歌手完全对上就直接放，不再因为同名同歌手有多个版本而退回候选。
- 多个完全匹配版本按歌曲时长取最长；时长相同保留搜索顺序最前的一条（《后来》刘若英会选 5:38 那版）。
- 榜单点歌带上来源：网易云来源的数字 `songId` 不再塞给酷狗当 MixSongID；只有酷狗来源/明确 hash 才按酷狗 ID 对齐。
- 酷狗取链/记账的 MixSongID 一律用最终选中那一条，避免把网易云 ID 记成酷狗 ID。
- 听歌榜的歌曲时长、总听歌时间由“5 分”改成“5 分 38 秒”，不再只显示分钟。

## 0.2.31 — 2026-11-29

播放列表展开时自动定位到当前播放的那首；列表开着时，当前歌一变也重新定位。

- 点开播放列表时，内部列表自动滚到 `.np-queue-current` 当前行，不再从顶部开始。
- 列表开着时监听当前标题/当前下标：标题一变就重新滚到新的当前行。
- 自动定位只动播放列表内部滚动容器，不滚整页；手动滚过之后，只要当前歌没变就保留手动位置。
- 每次只滚到当前行刚好进入可视区，不强制把它顶到第一行。

## 0.2.30 — 2026-11-29

修 MPV 随机模式下 `playlist-pos` 与插件队列下标错位：点第 16 首会放成别的歌。

- 每次读 MPV 状态时直接读取它自己的 `playlist`（随机后的内部顺序），按条目的 `filename` / hash / 网易云 ID 对回插件队列，再用 MPV 内部顺序重建队列和当前下标。
- `playlist-pos` 不再直接当作插件数组下标使用；播放列表第 N 行、实际播放、点第 N 行三边对齐。
- MPV 队列为空时不同步，避免刚重启、还没 `restoreSaved` 时把盘上的旧队列冲掉；清空后重新入队会按新的内部列表重建。
- `jumpToIndex`、当前曲目、播放列表快照都走同一份对齐后的队列，随机模式切换后下一轮状态立即纠正。

## 0.2.29 — 2026-11-29

MPV 的标签重新放到第一位，歌名/歌手不再被曲库反盖。

- MPV 同时有歌名+歌手：歌名、歌手都绝对以 MPV 为准；队列/曲库/官方只补 ID 和时长，不覆盖这两个字段。
- MPV 只有歌名：标题绝对信 MPV；按「歌名 + 队列 ID」查曲库/官方，补当前播放的歌手。
- MPV 只有歌手：歌手信 MPV；歌名按队列 ID 从曲库/官方更正，避免显示错误的队列标题。
- 听歌计数时，MPV 同时给出歌名+歌手的情况下，顺手把这两个字段写回 `data/trackdb.json` 的同一 ID 记录；只增不删。
- 采集器不再在计数前用曲库整条覆盖 MPV 标题；迟到反查只补 MPV 缺失的字段和 ID。
- 播放列表展开后，当前正在播的那一行也按 MPV 的歌名/歌手显示，不再显示队列落盘的旧标题。

## 0.2.28 — 2026-11-29

听歌榜的两个客户端列改成歌曲时长；累计听歌时间保留为「总时长」统计。

- `网易云`、`酷狗` 两列不再显示各客户端累计听歌秒数，改成这首歌在该客户端播放时的**歌曲本身时长**（如 4 分 12 秒）；同一首在两个端时长不同时各显示各的。
- `总时长` 列保留以前的口径：这首歌累计听了多久，所有客户端加在一起，继续按原来的总时间做统计。
- `listening.jsonl` 新行增加 `dur` 字段，记录这一遍的歌曲时长；旧行没有 `dur` 的，回退按 ID/hash 或歌名+歌手查自己的曲库 `trackdb.json`。
- `trackdb` 增加按歌名+歌手兜底查询，旧流水 hash 换过也能取到已核对过的时长。
- 网易云按歌名反查到 ID 时，把候选里的时长一起写进曲库；酷狗反查同样保留时长。

## 0.2.27 — 2026-11-29

榜单去掉顶部前三名卡片，表格直接从头列。

- 去掉榜单顶部的 `#1 / #2 / #3` 三张卡片，不再单独展示前三名。
- 歌曲榜、歌手榜的表格都从第 1 名开始列，`#` 名次列保留。
- 删掉「前三名已在上方展示 / 第 4 名起进表格」的副标题和空档提示。
- 点歌名仍然直接点播；前三名的整卡点击热区随卡片一起移除。

## 0.2.26 — 2026-11-29

听歌榜字段按「歌名 / 歌手 / 网易云 / 酷狗 / 听歌次数」排，两个客户端时长分开记。

- 听歌榜表格列改为：`#`、歌曲、歌手、网易云、酷狗、听歌次数；去掉原来歌手里拼的「·网易云」，来源单独成列。
- 同一首在网易云和酷狗都听过时，`listening.jsonl` 汇总额外保留 `byClient` 分端秒数：网易云客户端 + MPV·网易云算一列，酷狗客户端 + MPV·酷狗算另一列，互不相加。
- 前端按「网易云累计时长 / 酷狗累计时长 / 总听歌次数」显示；某端没听过就显示 `—`，不再只给一个混在一起的总时长。
- 歌曲列和歌手列之间空白收窄，列宽固定；歌名过长在单元格内省略，不再把歌手挤到很右边。

## 0.2.25 — 2026-11-29

按 ID 记自己的曲库，旧流水只留不改。

- 新增 `data/trackdb.json`：按「音源 + 专用 ID」保存核对过的歌名/歌手/专辑/时长；只增不删，没有清空或删除入口。
- 记录前先查自己的曲库：命中就直接用库里的正式字段；没命中就按 ID 查官方详情（网易云 `songId`，酷狗 `MixSongID` / hash），核对完再落库。
- MPV 文件标签再写错也会被 ID 纠正：实测《大小孩》那条 `Track5 / 张韶涵`，按队列里的酷狗 hash 查到正式《大小孩 / 张韶涵》，ID 补成 `MixSongID`，不再挂错歌。
- 第一跳只有错标签、ID 还没回来时，允许先临时显示；同一队列格后续拿到正式 ID 后，原位改写当前收听段，不把 `Track5` 先写成一条记录再另开一段。
- `listening.jsonl` 仍是追加写，旧记录（包括已有的 `Track5`）不删、不洗；只保证新记录按 ID 核对后再写。

## 0.2.24 — 2026-11-29

标题 / 歌手 / ID 同源，VIP 报错说人话。

- MPV 标签同时有歌名+歌手时以标签为准；只有标签与队列是同曲同歌手，才直接复用队列 ID，否则按标签的「歌名+歌手」反查 ID，不再把队列另一首的 ID 硬挂上去。
- 标签只有歌名、缺歌手：先用队列补歌手，再按「歌名+歌手」反查正式歌名和 ID；标签只有歌手时同理。反查走后台缓存，不阻塞面板刷新。
- `mpvio.current(pos)` 在显式 `playlist-pos` 越界时返回空，不再退回 `mpv-now.json` 的上一首，避免标题和 ID 跨歌配对。
- 听歌记录改用 `ctlState` 合成后的 `trackId/trackHash/trackSource`；MPV 队列混源时，`client` 跟当前队列条目走（酷狗歌记 `mpv-kugou`，不再挂在 `mpv-netease` 下）。
- 网易云 VIP / 版权受限优先识别：直链跳到 `/404` 或返回 `text/html`（含固定 107191 字节 HTML）时，直接报「VIP / 版权受限，换酷狗或客户端播放」，不再只报 `text/html;charset=utf8`。

## 0.2.23 — 2026-11-29

播放列表标来源（不拆队列）。

- 播放列表每首歌后面加一个来源小标签：酷狗 / 网易云 / QQ音乐 / 咪咕 / 酷我；其他来源显示「其他」，没标来源显示「未知」。
- `mpvio.queueSnapshot` 把队列条目里的 `source` 一起带给面板；不拆分 MPV 队列，仍共用同一条 `mpv-list.json`，按用户口径「这个不用改」。

## 0.2.22 — 2026-11-29

客户端后端下播放列表/播放模式置灰。

- 选「网易云客户端」或「酷狗客户端」时，「播放列表」和「循环/随机/单曲」按钮都变灰、不可点击，但位置留着。
- 切到客户端时会自动收起已展开的 MPV 播放列表，避免残留队列浮在上面。
- 只有 MPV·网易云 / MPV·酷狗 才恢复这两个按钮可用。

## 0.2.21 — 2026-11-29

随机模式不再到头，播放列表可删歌。

- 随机模式：`shuffle=true` 同时打开 `loop-playlist=inf`，自动播到队尾也会接着随机；手动「下一首」直接随机挑队列里的任意一首，不再出现「队列里没有下一首」。上一首在随机模式也走随机，不会卡在第一首。
- 播放列表最多显示 5 行，超过 5 首时列表自己向下滚动，不再往下撑整块面板。
- 每行最后加一个「×」，可手动从 MPV 队列删除这一首；删当前这首时 MPV 自动接下一首，删其他首当前播放不变。
- 删除会同步更新 `mpv-list.json` 和面板队列。

## 0.2.20 — 2026-11-29

MPV 播放列表保留方式可选。

- 「播放器」卡的链路下拉后面新增「MPV 播放列表」一行，只对 MPV 后端显示：
  - `每次清空`：每次点歌从新歌重新开始（默认，保持旧行为）；
  - `永久保留`：点新歌只往队尾加，不主动清空；MPV 进程重启后会用 `mpv-list.json` 把队列补回去；
  - `固定上限`：往队尾加，但超过填的数字就从最前面删，右侧可填 1–500 首。
- 上限按 MPV 实际 `playlist-count` 裁剪，避免内存队列和 MPV 对不上时多删。
- 保留/上限模式下，新歌追加到队尾并直接跳过去播放；旧队列仍可用上一首/下一首和播放列表切。

## 0.2.19 — 2026-11-29

播放模式按钮合并成一枚。

- 「循环 / 随机 / 单曲」三枚按钮合并为一枚，只显示当前模式。
- 点一下按 `关闭 → 循环 → 随机 → 单曲 → 关闭` 轮转，不用再找单独的三颗按钮。
- 按钮位置仍在「播放列表」和「音量」之间，固定最小宽度避免文案变化时控制条左右跳。

## 0.2.18 — 2026-11-29

批量点歌、MPV 播放列表和播放模式。

- 批量（2 首以上）走 MPV 队列：第一首 `playUrl`，其余 `enqueueUrl`，不再一首顶掉一首。
- 批量自动选版：同名多版本时插件按候选顺序重试，允许非原唱；不再把候选丢回模型。
- 批量回执最多列 5 首，其余只报数量；原唱/翻唱/未标注只报数字；失败单独一行，最多 5 个。
- MPV 当前歌名/歌手优先读 `metadata`；缺歌手时按 `playlist-pos` 从整条队列补，不再依赖会过期的 `mpv-now.json`。
- 标签只写了第一位歌手（如「徐良」）而队列里是「徐良 / 小凌」时，用队列把合作歌手补回来。
- 新增 `mpv-list.json` 保存整条队列；切上一首/下一首改用 `playlist-pos`，保留队列，`loadfile replace` 只做兜底。
- 控制条「下一首」和「音量」之间新增「播放列表」按钮；点击展开队列，点某一行直接切歌。
- 新增「循环 / 随机 / 单曲」三枚播放模式按钮，分别对应 MPV 的 `loop-playlist`、`shuffle`、`loop-file`。

## 0.2.17 — 2026-11-29

接力选歌不再只剩歌名，取链失败减少。

- `pickIdleSong()` 返回候选时保留 `hash / albumId / mixSongId`；以前只回 `id`，
  接力到榜单里同名同歌手（如《小行迹》赵雷原版/150 秒版）时又会掉回候选。
- `world` 写入 `chain.next` / `next` 时同步保留这四个字段，面板点歌的 `markOrigin` 也不再丢字段。
- `kugouLookup` 增加按 hash 对齐：只有 hash、没有 MixSongID 的旧条目，也能在同名候选里认回那一版。
- 面板/采集器已改为只认 MPV 自己落盘的当前曲目，不再用 SMTC 同名歌的歌手兜底。

## 0.2.16 — 2026-11-29

MPV 播放的同名歌不再被 SMTC 串走歌手。

- `mpvio.playUrl` 起播时把当前曲目的 `title / artist / hash / albumId` 落盘到 `data/mpv-now.json`；
  `mpvio.current()` 在本进程没有内存队列时读这份，面板/采集器跨进程也能拿到 MPV 自己的歌手。
- `panel.js` 与 `listening.js` 在 MPV 后端不再用 `currentTrack`（SMTC）的歌手兜底；
  以前《斑马，斑马》标题和上一首一样，就会把上一首的「石岩」配到宋冬野这版上。
- MPV 停止时删掉落盘记录，避免下一次启动读到上一首。

## 0.2.15 — 2026-11-29

同名同歌手的酷狗版本不再反复回候选。

- `netease_play` 的 `songs[]` 新增可选 `id`（酷狗是 MixSongID）；工具说明要求
  同名同歌手有多版时，必须把选中那一条的 `id` 带回来重调，不能只重复歌名+歌手。
- 酷狗候选补齐 `albumId / mixSongId / highHash / sqHash / album / fee`，不再只回一个普通 hash；
  128k 和 320k 都能取链，付费那条也不再因为缺 albumId 被误判成“取链失败”。
- `playOnBackend` 在酷狗后端识别数字 `id` 并当 MixSongID 做 ID 对齐；候选按 ID 重调时
  能直接命中原版/现场版中的那一版。
- 实测《斑马，斑马》/宋冬野两条完全同名同歌手：128k 与 320k 用当前 token 都能取链并播放。

## 0.2.14 — 2026-11-29

卡一点击酷狗歌曲不再丢专辑 ID。

- 卡一的推荐项现在一路带 `hash / albumId / mixSongId`；以前点击只传 `songId`，
  酷狗会重新搜一次，付费歌搜到的专辑 ID 不对，就报「取链失败（）」。
- 前端点歌参数补上这三个字段；老条目只带 32 位 hash 时，后端也认它当 `hash`。
- 实测同一首《我走后》：只传歌名+hash 失败；带上 `albumId` 后取链成功。
- 天气卡条目也顺手带上同样字段，但这次不改天气卡的显示与交互。

## 0.2.13 — 2026-11-29

卡①「今天听点什么」同步换榜并作废旧推荐。

- 设置页单独写 `chainChartsKg`（或批量写）时，也作废推荐缓存和天气缓存；
  以前只认网易云的 `chainCharts`，酷狗换榜后卡①会继续用旧榜那批歌。
- 卡① 本身已经有来源榜标签（`TOP500` / `民谣榜` / `每日推荐`），没有裸 `#排名`；
  这次只补缓存失效，不改卡① 的排版与字段。

## 0.2.2 — 2026-11-29

酷狗换榜立即生效，候选行标明来源榜。

- 天气候选池缓存（`weather-pool-kg.json`）新增「音源 + 勾选的榜」签名；换榜后旧池
  立即失效重建，不再等 3 小时。之前去掉的飙升榜、新加的民谣榜都要下一次重建才生效，
  根因就是旧池只校验音源、不校验榜。
- 播放器卡改榜后，同时作废推荐缓存和天气池缓存；当前在用的那一路立刻重算。
- 「按天气听点什么」的 5 首候选行补上来源榜名（如 `民谣榜 #16`），不再只显示看不懂的
  裸排名；长歌名布局不动。

## 0.2.1 — 2026-11-29

酷狗取链偶发失败自动重试一次。

- `kugouUrl` 的 `play/songinfo` 请求失败（超时、连接重置、返回空）时，用同一枚 token
  再重试一次；两次都失败才落匿名 `trackercdn` 兜底。
- 解决付费歌（`fee=3`）偶发直接报「取链失败（）」并停掉自动点歌的问题；选歌与音质逻辑不变。

## 0.2.0 — 2026-11-29

**大版本基线：正式支持网易云 / 酷狗双音源，酷狗接入完整化。** 这一轮把“酷狗只是能点歌”补成“评论、歌词、搜索、点击播放都能用”，
并把面板、采样器、出声三处的当前曲目统一到同一个音源。

- 对外显示名改为「陪听」：`cortico.displayName`、面板/文档/`describe.json` 统一；npm 包名
  `cortico-world-netease-play` 与 World id `netease-play` 不动，老用户配置和缓存无需迁移。
- 简介改成「支持网易云音乐与酷狗音乐」，不再写“仅支持网易云”。
- 酷狗账号卡搜索结果整行可点，`▷ 播放`；点击/Enter/空格直接起播，带 `MixSongID` 与三档 hash。
- 卡②/卡③ 歌词跟随当前音源：酷狗只读酷狗歌词，搜不到就是没有，不拿网易云兜底。
- 卡④ 酷狗评论支持“只挑带图”，带图时取点赞最高的一条；图片只用于筛选，不显示。
- 面板 3 秒快照、听歌采样器、出声评论统一用 `ctlState` 的当前曲目；歌手为空时用同曲
  `currentTrack` 补齐，避免同名不同版本串歌。
- `playOnBackend` 保留搜索结果的高品/无损 hash，MPV·酷狗按 `kugouTier` 选档，拿不到再降。
- 当前播放器不是酷狗源时，点击酷狗搜索结果会拒绝并提示先切到酷狗客户端 / MPV·酷狗，
  避免把 32 位酷狗 hash 当网易云 songId。

## 0.1.50 — 2026-11-29

酷狗账号卡搜索结果可点击播放。

- 搜索结果每一行整行可点（鼠标点击 / 键盘 Enter / 空格），行尾有「▷ 播放」提示。
- 前端把这一行的 `name / singer / MixSongID / hash / highHash / sqHash / albumId` 一起传给
  `kugouPlay`；后端走现有 `playTrack → playSong → playOnBackend`，按当前播放器播放。
- 当前播放器必须是酷狗源（酷狗客户端 / MPV·酷狗）；如果是网易云，直接提示先切播放器，
  避免把酷狗 32 位 hash 当网易云 songId 用。
- 点了会按当前 `kugouTier` 从 `sqHash / highHash / 128k hash` 里取对应音质，拿不到就降档。

## 0.1.49 — 2026-11-29

卡②/卡③ 歌词跟着当前播放器音源走。

- 新增 `src/kugoulyric.js`：酷狗公开歌词接口，不需要酷狗客户端、登录或 token。
  - `lyrics.kugou.com/search` 必须带 32 位 hash；有 MPV 队列 hash 就直接用，
    没有（酷狗客户端）才 `kugouResolve` 搜一次补 hash；
  - `lyrics.kugou.com/download` 返回 base64 LRC，解出时间轴；
  - 去掉“歌手 - 歌名”标题行和词曲/制作名单，卡③ 定位“刚唱到”的那句不受污染。
- `src/lyric.js` 加 `source` 路由：
  - 当前音源 `kugou` → **只走酷狗歌词**；搜不到就返回失败，**不拿网易云兜底**；
  - 当前音源 `netease` → 原 `py/lyric.js`，一行未改；
  - 缓存按音源分开：网易云沿用旧键，酷狗用 `…|kugou`，不会串词。
- `take.js` / `like.js` 把 `cfg` 带进 `readLyric`，自动按 `playerNeeds(cfg).source` 选源。
- 面板 3 秒快照跟当前客户端读：
  - 非网易云客户端（MPV·酷狗 / 酷狗客户端）改用 `ctlState(cfg)` 的 `title/artist/playing`，
    `currentTrack()` 只留作歌手兜底；以前 MPV 下 SMTC 常报 `playing:false`，面板会误判没在放。
  - 采样器 `readSamplerTrack` / `tick` 在 `ctlState` 只给歌名、歌手为空时，用同一首的
    `currentTrack()` 歌手补齐；否则卡④ 会按空歌手去酷狗搜，命中同名别的版本，
    面板显示的评论和真正念出来的评论不是同一首。
- 实测：
  - `readKgLyric('发如雪','周杰伦')` → `ok:true, lines:22, timed:64`，首句“狼牙月 伊人憔悴”；
  - `readLyric(..., cfg.playerBackend='mpv-kugou')` → `source:'kugou'`；
  - 冷门歌搜不到 → `ok:false`，不再跑网易云；
  - 网易云《起风了》仍能取 43 行 / 58 条时间轴。

## 0.1.47 — 2026-11-29

卡④「别人怎么说」在酷狗下加「有图」筛选。

- 酷狗接口没有服务端“有图”参数，但每条评论都带 `images`，本地判断 `images` 非空即可。
- 设置页卡④ 下面新增 `cardCommentPic`「④ 酷狗评论只挑带图的」，默认打开；只影响酷狗，网易云不动。
- 选中规则：带图评论按 `like.likenum` 降序，**取点赞最高的那一条**，不再随机抽 5 条；
  没开这个开关时仍按原来的“点赞前 5 随机 1 条”。
- 请求次数不变：仍然只读第一页 40 条（`pagesize=40`、`p=1`，不是 40 页）；
  先 `topliked` 热评，没可用评论才退 `newest`。
- 带图筛选单独一份缓存键，切开关不会拿到上一份不带图的结果。
- 实测《发如雪》：`withPic:true` → 取到 28530 赞那条带图评论，`hasPic:true`。

## 0.1.46 — 2026-11-29

- 0.1.45 的候选回退里，酷狗失败会**重复搜一次**：`kugouPickByName` 搜完没命中，
  后面又 `kugouCandidates` 搜一遍。现在改成 `kugouLookup` 一次搜索同时带回
  “命中 + 候选”，失败只打一次搜索。
- 请求数因此固定为：
  - 命中：1 次搜索 + 1 次 `songinfo` = 2 次；
  - 没完全匹配：只 1 次搜索，回候选，不再打 `songinfo`。
- 网易云仍是 1 次搜索 + 1 次 HEAD，无重复。

## 0.1.45 — 2026-11-29

这一版把 **AI 点歌的歌名判定** 改成用户定的口径：**AI 先定名，插件不猜。**

- `netease_play` 工具描述写死：
  - 先由 AI 用 DeepSeek/模型确认「正式歌名 + 原唱」再传；
  - 插件只按 AI 给的字符串搜，不做同音纠错、不在同名歌里替 AI 挑；
  - 搜不到时返回候选，AI 必须按候选的正式名/歌手/id 重调，或问用户确认。
  - 设置里存的旧 `aiPlayPrompt` 会覆盖默认工具说明，所以这段规则**始终追加**在自定义文案后面；
    只改默认描述对实际 AI 不生效。
- `playlink.js`：
  - 酷狗新增 `kugouCandidates()`，按歌名+歌手搜出候选并打分；
  - 只接受「歌名完全一致 + 歌手对得上」的唯一候选；同名多版本不猜；
  - 搜不到时返回前 5 条候选（name/artist/id/hash），不再用一句“搜不到”盖掉。
  - 网易云新增 `neteaseCandidates()`；`neteaseResolve()` 同样只认完全匹配，
    错名（如「浮游志」/「食盐」）不再返回同名错歌硬放，而是回候选。
- `playerplay.js`：候选跟着失败结果一路带回 `netease_play`。
- `tools.js`：失败消息里列出候选，明确提示 AI 按候选重调或问用户。
- 实测：
  - `kugouResolve('浮游志','食盐')` → `ok:false`，候选第一条 `蜉蝣志 / 石岩 / id 775667336`；
  - `kugouResolve('蜉蝣志','石岩')` → `ok:true`，hash `78406A...`；
  - `neteaseResolve({name:'浮游志',artist:'食盐'})` → `ok:false` + 候选，不再放 `小E` 的同名歌；
  - `playOnBackend(...,'mpv-kugou')` 失败结果已带 `candidates`。

## 0.1.44 — 2026-11-29

这一版修 **MPV/酷狗下卡④ 到了 2 分钟还不念**。

- 0.1.43 只改了“什么时候该念”的进度来源；但到点后的 **4 秒确认** 还在用
  `currentTrack({cdpPort})`，而它只读网易云。MPV 下读回来不是当前这首，
  确认就被判成“已经切歌”，`confirmComment` 直接放弃 —— 所以表现就是永远不念。
- 现在三处确认（30 秒播报、60 秒感觉、90 秒评论）统一走 `readSamplerTrack()`：
  - 网易云客户端 → 原来的 `currentTrack`；
  - 酷狗客户端/MPV → `ctlState` 的 title/artist/playing。
- 这样 MPV 下到 90 秒，4 秒后确认还是同一首，才会真的出声。

## 0.1.43 — 2026-11-29

这一版修 **卡④「别人怎么说」在酷狗下只显示、不出声**。

- **根因：采样器的“这一遍放到哪”仍然只读网易云 CDP**。`listening.js` 里只要
  `samplerPort` 有值，不管当前后端是不是酷狗/MPV，都去 `readProgress()` 读网易云播放条。
  酷狗客户端/MPV 下这里读到的是 0 或别的歌，`inBand(90)` 永远不成立；
  评论卡早就抓回来了，所以**看得到文字，但到 1 分半不念**。
- 现在只有 `netease-client` 才走 CDP；酷狗客户端/MPV 用 `ctlState` 带回来的
  `posSec/durSec`。酷狗客户端读不到 pos 时不再把 0 当成起点，退回“听了多久”的老口径，
  保证 `seg.sec` 能走到 90 秒。
- 顺手补了 **busy 丢句**：以前 `confirmComment` 先把 `commentSaid=true` 再播；
  如果卡③ 那句还没念完、`speak()` 返回 `busy`，这条评论就永远不会补。
  现在只有真发出去才算说过，`busy` 会放回来下一跳重试。
- **实测 TTS 本身没问题**：直接调 `sayComment({title:'夜曲',artist:'周杰伦'})`
  返回 `ok:true`、`secs:16.3`、`engine:gpt`，评论和她的回复都正常合成。

## 0.1.42 — 2026-11-29

这一版修酷狗客户端点歌：**只把酷狗叫起来、歌不播**。

- **根因一：payload 用了旧格式**。`kugouClientUrl()` 里一直是平铺的
  `{filename, hash, type:0}`，酷狗 20.1.61 只认 `{"Files":[{filename, hash}]}`；
  旧格式会被单实例转发丢掉，所以表现就是「客户端弹出来了，但没歌」。
  现在改成 `Files` 数组，`filename` 用 `歌手-歌名.mp3`（半角连字符、不带空格）。
- **根因二：走错了启动通道**。`openUrl()` 用
  `rundll32 url.dll,FileProtocolHandler kugou://...`，系统 handler 只负责激活客户端；
  现在改成**直接把 URL 当参数启动 `KuGou.exe`**（酷狗开着时新进程会把 URL 转给已有实例）。
  客户端位置支持 `kugouExe` 配置覆盖，默认依次找
  `D:\Program Files\KuGou\KGMusic`、`C:\Program Files\KuGou\KGMusic` 等。
- **实测**：`playOnBackend(cfg, {name:'起风了', artist:'买辣椒也用券'}, 'auto', 'kugou-client')`
  → `ok:true`，8 秒后 SMTC `playing:true`、`title:起风了`。
- **新增定位备忘**：`docs/卡片与设置定位备忘.md`，把此刻页 5 张卡、模型页 4 张卡、
  设置页 6 张卡、对应变量/行号/后端方法/设置键全部列成表。

## 0.1.41 — 2026-11-29

这一版处理用户实测的两个问题：**切源后卡①/卡片5 还挂旧数据**，以及**切到酷狗后自动接歌不动作**。

- **切播放器/音源：卡① 推荐与卡片5 天气立即作废重读**（`src/panel.js` / `recommend.js` / `wxreco.js`）：
  - `playerSet` 成功后调 `invalidateRecommend()`，当前来源是「今天听点什么」就立刻 `generateRecommend()`；
  - `resetWxReco(cfg)` 清掉内存里的上一轮、备料和状态，并把天气池指针换到新音源；
    当前来源是「按天气听点什么」就立刻 `refreshWxReco(explicit)` 开新一轮；
  - **并发保护**：推荐的合并请求按 `sourceSig` 分开；天气加切源代数，旧音源那一轮算到一半切走也直接作废，不会盖回新卡片；
  - 另一路仍按原规则显示「已停用」，但缓存一并作废，切回来一定重读。
- **自动接歌不再只认网易云 CDP**（`src/world.js`）：
  - 旧逻辑第一道就是 `cdpAlive()`，读进度也只走 `readProgress()`；切到酷狗/MPV 后 CDP 里没有当前这首，
    接力每 12 秒进来都判成 `no-progress`，从外面看就是「自动接歌没用的」。
  - 现在按当前后端取进度：网易云客户端仍用 `readProgress()`；酷狗客户端/MPV 用 `ctlState()` 的 `posSec/durSec`；
    只有网易云客户端才要求 CDP 活着。
  - 播歌仍走 `playSong()`（它内部已经按 `playerNeeds` 分流到 `playOnBackend`），接力挑到的酷狗歌不会再误发去网易云。
  - 实测 `mpv-kugou` 下 `_chainProgress` 返回 `t=54.263 / d=295.188 / left=240.925 / playing=true`。

## 0.1.40 — 2026-11-29

这一版回答用户实测的两个问题：卡③/卡④ 的位置，以及「AI 选酷狗搜不到」。

- **卡号确认后统一**：卡③ 是「她听完什么感觉」（引一句歌词 + 感觉），卡④ 才是「别人怎么说」（评论）。
  之前 `comment.js`、`listening.js`、`world.js`、`panel.js` 里把评论写成「卡③」的注释全部改成卡④；
  `chart.js` / `recommend.js` 里误写成卡④的改成「推荐卡」。只动注释和文案，功能不变。
- **酷狗评论接进卡④**（新 `src/kugoucomment.js`）：卡④ 跟着当前音源走 ——
  `netease-client`/`mpv-netease` 仍读网易云评论区，`kugou-client`/`mpv-kugou` 改读酷狗评论区。
  酷狗接口 `m.comment.service.kugou.com/r/v1/rank/topliked`，本地按 `like.likenum` 重排后
  **点赞最高 5 条里随机 1 条**，跟网易云同一套规则；缓存 6 小时、失败负缓存 30 分钟，缓存文件 `comments-kg.json`。
  实测《晴天》712,881 条、选中 52,029 赞；《慌啥子嘛》9,363 条、选中 1,116 赞。
- **AI 点歌：`alt` 写法真正参与搜索**（`src/tools.js`）：以前只拿 `name` 搜，AI 给的
  `alt`（如「浮游志」+「蜉蝣志」）被丢掉，错名在酷狗一条都搜不到，日志里就是
  「不知道这首歌的 hash（搜不到）」。现在按 name → alt 依次试，第一个放成就停；
  alt 尾巴带歌手的（「蜉蝣志 石岩」）会先去掉歌手再搜。实测「浮游志/石岩」仍搜不到，
  「蜉蝣志/石岩」score 84、MixSongID `775667336`。
- 自测：`node --check` 全部改动文件通过；酷狗评论两首真实取到并完成排序抽查；
  `generateKgComment` 走 `kugouResolve` + 评论接口全链路通过。

## 0.1.39 — 2026-11-29

这一版全是用户实测后的「按你修改」：采集状态、酷狗多首弹窗、老账本迁移、池子随机，外加控制条的
`st is not defined` 报错。

- **控制条动作不再报 `st is not defined`**（`webui/panel.js`）：`ctlSend()` 在 `draw()` 外面，
  以前直接引用 `st.playerActual` 会抛 ReferenceError，音量 / 暂停 / 切歌 / 拖进度全中。
  现在控制条闭包留一份 `lastActual`，动作回包先用它画，下一跳整页刷新再接上。
- **酷狗采集：SMTC 多条会话里优先挑真正在放的那条**（`py/kugouctl.ps1`）：
  以前取第一条匹配的，可能拿到已暂停的幽灵会话，出现「歌名对、playing=false」。
  现在先找 `PlaybackStatus=4`，都没有才退回第一条。
- **酷狗采集：进度兜底判断在放**：`kugouctl.ps1` 多报 `pos/dur`（`GetTimelineProperties`），
  `listening.js` 遇到「状态暂停、同一首进度却前进 0.4~20 秒」时按在放算；暂停进度不动，不误判。
- **酷狗采集：MixSongID 补进 `sid`**（`src/playlink.js` 新增 `kugouResolve()`）：
  SMTC 只有歌名+歌手，段落开始时异步搜一次 MixSongID，按「歌名|歌手」缓存，搜不到也缓存空值；
  排名页不再留空 sid。
- **听歌时长不再把换歌那一跳算到新歌头上**（`src/listening.js`）：`emit()` 支持指定段，
  切歌/暂停的那一跳先把 gap 记给旧段，旧歌不再少一截、新歌不再多一截。
- **AI 一次点多首走酷狗客户端：只弹第一首，其余排队**（新 `src/kgqueue.js` + `src/tools.js`）：
  不再一首一首抢焦点；后面的歌进插件内存队列，控制条按「下一首」时优先放队列，队列空了才交回酷狗。
  换播放器、重新点歌都会清空队列。
- **老账本迁移**（`py/pick_ledger.py` / `py/record_pick.py`）：纯数字键统一迁成
  `netease-client:<id>`，跟新「client:sid」对齐；新记账也一律带前缀，
  避免同一首歌记成两条。`record_pick.py` 补上流水和看板更新。
- **候选池随机顺序**（`src/songpool.js`）：建池后 Fisher-Yates 打乱，
  每日推荐 30 仍全部在池里，只是不再固定坐最前面；容量、dailyCount/chartCount 不变。
- 自测：`_t_smoke` / `_t_strings` / `_t_schema` 全过；`buildPool` 真机 294 首（daily 30 / chart 264）
  且打乱后无重复；酷狗 `kugouResolve('晴天','周杰伦')` 得 MixSongID `32100650`、score 84；
  老账本迁移在临时目录验证通过。

## 0.1.38 — 2026-11-29

这一版把「多音源」补齐到**取歌、取链、记账、排名、AI 点歌**每一处：不再有哪条链路偷偷只走网易云。
用户口径原话：「几个问题一起改」「AI 发过来的歌名也按照当前选择的客户端确定」。

- **候选池统一成一份**（新 `src/songpool.js`）：每日推荐 30 首**全部必进**，剩余 270 首按勾选的榜**均分**
  （1 榜 270、2 榜各 135…，某榜不够从别榜续，凑不满有多少算多少）；随机/打分都从整池来，
  不额外偏向每日推荐。**榜单跟当前客户端走**：选酷狗就是酷狗榜，酷狗没有每日推荐 → 300 全按榜均分。
  「今天听点什么」(`recommend.js`) 和「按天气听点什么」(`wxreco.js`) 共用它，规则不再各写一遍。
- **两个候选池缓存按音源分文件**：`weather-pool.json` / `weather-pool-kg.json`、
  `reco-pool.json` / `reco-pool-kg.json`（推荐池的 `sourceSig` 也带上音源，换客户端缓存立即失效）。
- **AI 工具点歌按当前播放器**：`tools.js` 的 PLAY 工具不再无条件 `cdpAlive / ensureClient / playSongs`；
  非网易云客户端逐首交给 `playOnBackend`（酷狗客户端仍会弹窗），多首之间留 1.2 秒。
- **听歌采集器跟音源**（`listening.js`）：网易云走 CDP，酷狗/MPV 统一走 `ctlState`
  （酷狗 = SMTC，MPV = 命名管道，进度取 MPV `time-pos`）；换播放器时先结算旧段再按新后端开采样。
- **记录库 schema 固定四位**：`t` 歌名 / `a` 演唱者 / `client` 客户端 / `sid` 专用 id，另带 `at/sec/ok`；
  旧行没有 `client` 一律按 `netease-client` 读。点歌账本键改 **`client:sid`**（两家都是纯数字，不分家会撞号）。
- **酷狗的固定 ID 用 MixSongID（榜单里叫 `album_audio_id`），hash 只是某个音质文件的钥匙**：
  榜单缓存升版本（v2），旧缓存没有 MixSongID 直接重取；队列里 hash 照旧跟着音质走。
- **AI/点击放歌的判定**（`playlink.js` / `playerplay.js`）：ID 与当前客户端对齐就直发；
  只有 MixSongID 没 hash → 按歌名+歌手搜一次并核对 MixSongID 取 hash；ID 属于别家 → 丢掉走搜索。
  播放日志记 `pick`（分数 + 理由）。
- **酷狗搜歌打分照抄网易云 `py/addplay.py score_song`**：歌名一致 +45 / 包含 +20 / 不一致 −60、
  歌手命中 +25 / 不对 −20、时长 <60s −35 / <150s −25 / ≥150s +8、版本词每个 −15 封顶 −45、
  带括号备注 −8、有 MV +6、付费近似 −5；酷狗没有 `originCoverType` / `popularity` 就跳过不编造。
- **MPV·酷狗的音质三档**（新设置键 `kugouTier`，默认 320k）：无损 SQ / 高品质 320k / 标准 128k，
  选中即写即生效，下一次取链按档走、拿不到降一档；**只有 MPV·酷狗 显示这一行**，
  酷狗客户端与其他后端**不显示**（不是灰）。
- **页签「点歌排名」改名「听歌排名」**（en `Listening ranking`），每条记录后面标出音源
  （网易云 / 酷狗 / MPV·网易云 / MPV·酷狗，同一首两边听过就 `+` 并排）。
- 自测：`_t_smoke` / `_t_strings` / `_t_schema`（56 键 / 21 布尔 / 6 数字 / 29 文本）全过；
  `buildPool` 真机核对：网易云 294 首（daily 30）、酷狗 300 首（hash 300 / MixSongID 300）。

## 0.1.37 — 2026-11-29

这一版把 0.1.36 只画出来的那张「播放器」卡接上了电：**点歌、控制、榜单都按当前选的播放器走**。
用户口径原话：「以前那些，就是此刻的页面，点击啊那些东西都要能正常触发，你点击的时候
按照当前选择的是哪个播放器，然后按照哪个触发。」

- **此刻页头部加一行控制条**，就贴在「此刻在陪听 / 没在放」下面：上一首 / 播放·暂停 / 下一首 /
  音量 / 进度（只有 MPV 有进度）。最左边的徽标写着**这首是哪个播放器在控**
  （网易云客户端 / 酷狗客户端 / MPV·网易云 / MPV·酷狗），紧跟着一行小字写**识别源**
  （`识别 · MPV 命名管道` / `识别 · Windows 系统媒体会话（酷狗）` / `识别 · 网易云调试端口 CDP 9229`）。
  另有「实际在出声 · X」：选的那个没在响、别的播放器在响时补上，头部歌名也改成真正响的那首。
  没在放时整行压暗，位置不跳。
- **控制分三条路**：网易云客户端 → `py/ncm.py`；酷狗客户端 → 新增 `py/kugouctl.ps1`
  （SMTC 控播 + Core Audio 按进程音量，只能在 PowerShell 5.1 里做）；MPV → 新增 `src/mpvio.js`
  （命名管道 `\\.\pipe\netease-play-mpv`，`loadfile` / `pause` / `volume` / `seek`）。
- **点歌按当前播放器分发**：`playSong()` 第一行看 `playerNeeds(cfg)`，不是网易云客户端就交给
  新增的 `src/playerplay.js`。酷狗客户端给 `kugou://play/?p=<base64>`；两条 MPV 路先取直链再喂 mpv。
- **取链**（新 `src/playlink.js`）：网易云走 `outer/url`（HEAD 先验，VIP 歌固定 107,191 字节 HTML 直接判死）；
  酷狗走 `play/songinfo`（签名 `md5(secret + 升序 k=v + secret)`，失败落匿名 `trackercdn`）。
- **榜单跟着音源换，取歌地一起换**：网易云那套（65 个榜）存 `chainCharts`，酷狗那套（新增
  `src/kugoucharts.js`，56 个榜，六组）存 `chainChartsKg`，**两套各存各的** ——
  切来切去旧设置都还在，只是当次不用它。`src/chart.js` 按音源分池取榜
  （酷狗走 `mobilecdnbj.kugou.com/api/v3/rank/song`，匿名 HTTP，缓存 `data/chart-kg.json`）。
- 「模型」页**天气卡改名「天气」**，收起状态标题行右侧直接显示「当时」那份实况
  （`晴 · 8°C · 天门 · 05:41`）；**只取实况那一条，未来两天不往摘要上拼**。
- 「模型」页顺序改为：天气 / 播放器 / 酷狗账号 / **模型来源（挪到最下面）** / 页脚。
- 设置页「听歌设置」卡**只对网易云客户端有效**：选了酷狗 / 两种 MPV 之后整卡变灰、
  点不了选不了，并且自动收起（只留标题行）；配置值一个不动，切回网易云客户端立刻恢复。

自测（node 直调 `panelInvoke` + 真机）：
- 后端：两套榜单互不覆盖、切回旧勾选还在、坏播放器值不落盘、`dim.listeningCard` 随选择变化、
  酷狗榜真网络取到 300 + 100 首且带 hash/album_id。
- MPV 真机：直链取到 4,276,601 字节 → mpv 起播 → 读到 `duration=267.245714` → 音量 35、
  seek 到 60 秒、暂停/恢复全正常，收尾 `quit`。
- 酷狗控制：`kugouctl.ps1 -Action state` 回 `smtc:true`、状态、曲名、音量 100。
  （踩到两个坑并已修：PowerShell 5.1 读无 BOM 的中文脚本会整段解析失败；WinRT 的
  `IAsyncOperation` 在 PS5.1 里没有 `.Status/.GetResults()`，必须用反射 `AsTask` + `Wait`。）
- 网易云直链：`id=33894312` HEAD 通过；VIP 样例回 `text/html` 被判死。

## 0.1.36 — 2026-11-29

- 「模型」页最上面新增一张 **播放器** 卡（放在酷狗卡上方），第一件事是选链路，四选一：
  `网易云客户端` / `酷狗客户端` / `MPV · 网易云` / `MPV · 酷狗`。以后加 QQ 音乐之类，
  往 `src/playerpanel.js` 的 `PLAYERS` 里再加一条就有下拉项 —— 下拉项由数组驱动，前端不写死。
- **「从哪几个榜里挑歌」整块从设置页的接力点歌卡搬进这张卡**，读写同一个 `chainCharts`。
  设置页那一项按用户口径「直接删掉」；新卡里还是那套：7 组 65 榜、最多 8 个、
  一个都不勾按默认两个榜算。
- 选定播放器后，**跟它无关的卡整块变灰**（`.np-dim`：压暗 + 灰度 + 不吃点击，hover 用 title 说明原因）。
  选网易云时下面「酷狗账号」整张灰掉。变灰规则由后端 `playerSnapshot().dim` 给出，
  前端只照着画，以后加音源只要改后端一处。
- 后端新模块 `src/playerpanel.js`：`PLAYERS` / `playerOf` / `playerMeta` / `playerNeeds` /
  `playerSnapshot` / `playerSet` / `playerSetCharts`；「模型」页路由新增 `playerSet`、`playerCharts`。
  `playerBackend` 同时登记进 `settings.schema.js`（默认 `netease-client`，老用户升级不变哑）。
- 前端不做「自己判断哪种组合该灰」：`dim: { kugouCard, mpvBlock }` 直接来自后端快照。

自测（node 直调 `panelInvoke`，全部通过）：
四种落法都在；`charts.groups` 7 组 65 个榜；喂 12 个真榜截到 8 个；传逗号串也认；
坏 id 被目录过滤；`settings.set(chainCharts)` 老接口仍可用；坏播放器值 `ok:false` 且不落盘。
## 0.1.35 — 2026-11-29

- 酷狗卡下面加两块：**MPV 下载（带进度）** + **后台搜歌**。
  - MPV：「下载 MPV」点了以后后台自己跑（找最新版 → 下 7z → 解压 → 落地 mpv.exe），
    卡上有进度条和 `0.3MB / 32.6MB` 这样的文字，每 0.9 秒轮询一次。固定落在
    `D:\Dev\mpvx\mpv.exe`，**路径不给改**；已经有了就不重复下。
  - 下载器用系统自带 `curl.exe -L`，不用 Node 的 fetch —— SourceForge 会给 fetch 返回一页
    HTML 拦截页（实测只回来 118KB HTML，解压必挂），curl 能直接拿到 7z。
  - 搜歌：右上输入框 + 「搜一下」，走 `song_search_v2`（不用登录、不弹窗口），
    结果显示 歌名 / 歌手 / 时长 / 有没有无损。
  - 后端新增 `kugouMpvStatus` / `kugouMpvDownload` / `kugouSearch`，都挂在 `model` 面板下。

## 0.1.34 — 2026-11-29

- 酷狗不再是独立页签，**挪进「模型」页里做成一张卡**（折叠卡，默认展开）。
  - 页签只剩四个：此刻 / 点歌排名 / 模型 / 设置。
  - 卡里还是那五行状态 + 两个按钮（「登录」→「确认登录并获取 ID」）。
  - 后端方法名加 `kugou` 前缀走 `model` 面板（`kugouSnapshot` / `kugouLogin` /
    `kugouFetchToken` / `kugouProbe` / `kugouClear`），原 `panel === 'kugou'` 路由已删。
  - `width:100%` 那套 `np-kg-rows` 样式补进了 `webui/panel.css`。

## 0.1.33 — 2026-11-29

- 酷狗页只留两个按钮：**「登录」→「确认登录并获取 ID」**。
  - 「登录」：开独立窗口的酷狗首页，并自动把右上角的登录弹窗点出来。
  - 「确认登录并获取 ID」：把那个窗口拉到歌曲页、抓它自己发出的 `play/songinfo`，
    抠出 `userid / token / mid / dfid`，当场验活后写回状态行。
  - 浏览器 profile 挪到 `%LOCALAPPDATA%\netease-play\kugou-profile`，不再放进 `data\`。

## 0.1.32 — 2026-11-29

- 新增「酷狗」页签：一键从本机浏览器的登录态里取酷狗 ID 与 token，存进本机配置。
  - 取法：起一个独立 profile 的 Edge/Chrome（带调试口）打开酷狗歌曲页，从该页自己发出的
    `play/songinfo` 请求地址里抠 `userid / token / mid / dfid`，不读 cookie、不读 localStorage。
  - 取到后当场用《晴天 (Live)》验一次 token 是否可用，再把结果写回状态行。
  - 取不到就把登录引导写在卡片里（在那个窗口里扫码登录，回来点「重新获取」）。
  - 这一页只管账号凭证；点歌、榜单、取直链、交给 mpv 播放是下一步的事。

## 0.1.31 — 2026-11-28

- 点歌判定改成「先认歌曲 ID」：第一行是不是这首，不再靠歌名+歌手文本去猜。
- 歌手写在括号里（「起风了（原曲…）冯沁苑(买辣椒也用券)」）也算命中，不再误判成点了别的歌。
- 目标本来就是正在播放的那首时不再重复点，避免双击把它按成暂停。
- 点完如果停在暂停，会自动补按一次播放再确认，不再「说播了其实没响」。
- 歌单删掉又建同名时，不再拿旧缓存去加歌（以前会报「歌单不存在」）。

## 0.1.30 — 2026-11-28

- 停在播放页（黑胶）时也能正常点歌：先退回歌单页再点播放，不再点了没声。
- 设置页去掉「调试端口」这一项，端口固定 9229；「允许脚本重启网易云」保留并默认打开。

## 0.1.29 — 2026-11-27

- 市场标签补上「应用程序」：它接的是网易云客户端，读播放状态、改歌单、点播放。

## 0.1.28 — 2026-11-27

- 轻微调整了发音顺序，听起来更顺耳。

## 0.1.27 — 2026-11-27

- 点歌更准了：先认准正式歌名和原唱歌手再去搜，同音字、简写、带歌手的写法也能一起试，点错的次数少了。
- 放完会说清楚：不是原唱就直接讲没找到谁的原唱、放的是谁的版本，不再拿原唱的名字凑。
- 评论卡先说人：先一行「某某说：」，下面才是评论内容。

## 0.1.22 — 2026-11-27

- 优化了推荐歌曲的逻辑，让推荐的歌曲更加好听。
- 优化了播放逻辑，让播放失败的次数减少。
- 重新编写了发音逻辑，让说出来的语气更加贴近自然。
- 调整了推荐的计算逻辑，大幅减少了计算任务，减少了刷新歌曲时卡顿的情况。

