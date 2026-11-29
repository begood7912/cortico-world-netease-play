# Changelog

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

