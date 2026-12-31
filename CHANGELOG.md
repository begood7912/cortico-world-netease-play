# Changelog

## 4.0.46 — 2027-01-01 · 安全审计补丁：修 /search-old 未捕获异常（可被任意网页打崩）+ 图片代理加固

- **修一个真正能打崩进程的洞**：`src/webapi.js` 的 `/search-old` 引用了未定义的 `PAGE_SEARCH`。该路由不需要令牌，任何网页 `<img src="http://127.0.0.1:58123/search-old">` 就能触发 `ReferenceError`，而 `createServer((req,res)=>{ void handle(req,res); })` 没有 catch → unhandledRejection（Node 22 默认直接退出）。核查后确认 `/search-old` 已无任何页面/代码引用（只剩这条路由与文档），于是把它改成 302 到 `/search`、移除单独的 `PAGE_SEARCH` 读取（老书签仍可用）；并给 server 入口加 `.catch()` 统一回 500 + `webapi.error` 日志，任何路由的异常都不再带走进程。
- **令牌**：只认 `x-cortico-token` 请求头，不再接受 `?token=`（URL 会进浏览器历史 / 日志 / Referer）。自测：query 令牌 403、header 令牌 200。
- **图片代理 /img**：主机白名单收窄（去掉宽泛的 `126.net`，只留 `music.126.net` 等具体域）；只允许默认/80/443 端口；只接受位图（jpeg/png/gif/webp/avif/bmp），拒绝 `image/svg+xml`；所有响应加 `X-Content-Type-Options: nosniff`；`/catimg` 参数长度上限 64。
- **qishui 本地音频代理门禁**：`handleProxy` 现在校验 Host（本机精确端口）、`Sec-Fetch-Site`（cross-site/same-site 拒绝）、Origin（非本机拒绝）、方法只允许 GET/HEAD；`proxyKey` 混入每次启动的随机 secret（不再能从 trackId|streamUrl 直接算出）。实测：MPV 式请求（无 Origin/Sec-Fetch-Site）Range 206 返回 65536 字节、Content-Range 正确；cross-site 403、Origin evil 403、Host evil 403。
- **chartcovers 封面抓取**：`ensureCatCover` / `coverDataUrlOf` 改为手动跟跳转（最多 2 跳、每跳校验协议 + 阻断 localhost/内网地址）、只接受位图；实测 `/catimg?s=kugou&id=100530` 200 `image/webp` 8586B + nosniff、`/catimg?s=..&id=..` 404、`coverDataUrlOf` 仍能取回 `data:image/jpg`。
- **showTip XSS 面**：`_build_web.mjs` 的 `showTip` 不再把整段字符串塞 `innerHTML`；`<b>` 前缀用 DOM 生成，动态 detail 用 `textContent`。已重新生成 `webui/web.html` / `web-search.html`。
  重建时模板字符串把正则里的 `\/` 吃掉导致过一版空白页；已修正 `_build_web.mjs` 的转义并重建，两个内联 module 脚本 `node --check` 都通过（0/0）。
  **复核补一刀**：全改 `textContent` 后，`<button id="nprRetry">重试</button>` 会变成源码文本显示、断线时点不到重试按钮 —— 所以 `showTip` 再识别两处固定结构（开头 `<b>`、`id="nprRetry"` 的按钮），文本仍一律走 `textContent`，按钮恢复可点、注入面不变。
- **CSP 放行酷狗 http 图床**：收紧后的 `img-src` 只有 `https:`，而 `data/covers.json` 里 249 条 `http://imge.kugou.com`、16 条 `http://singerimg.kugou.com` 是 http 直链，这批封面被 CSP 拦掉（控制台 `img-src` 违规、图空白）。改为单点放行这两个域，不写成通配 `http:`。
- **验证**（重启宿主后实测）：`_scratch/_t_webapi_gate.mjs` 7/7 PASS；`/search-old` → 302 `Location: /search`；`/` 200 且注入令牌；`/api/ping` 无令牌 403、带令牌 200、跨站 Origin 403；`/img` 正常封面 200、白名单外 400；`/catimg?s=kugou&id=100530` 200 8586B；进程存活。浏览器实开 `#search`：30 个榜入口 + 300 行歌曲封面全部加载，控制台 0 报错。

- **「此刻」首屏慢**：`nowSnapshot` 在 MPV / 酷狗 后端里串行调用两次 `ctlState`（每次都读身份，实测叠加 0.6~2 秒）；已复用前面已取得的 `ctlNow` 作为 `playerCtl`，不再重复。本地计时：now snapshot 从 ~4–9 秒降到 **814ms / 648ms**（热缓存）。

- **宿主/网页双端轮询 CPU**：`nowSnapshot` 的 1.5 秒快照缓存（`nowSnapshotCached`），宿主面板和本地网页在 1.5 秒内共用同一份快照；`refresh` 仍强制新鲜。配合去重 `ctlState`，降低两边同时轮询对 QQ 点歌等操作的争抢。

- **QQ 偶发点不上**：`playerplay.js` 的 mpv-qq 分支在 `qqVkey` 取链失败（且非登录失效/试听）时，等 300ms 自动重试一次；已起播的状态不重试，避免双播。

- **点歌回执等封面**：`playTrack` 的 `coverSync` 增加 1.2 秒上限，封面慢不再拖住“点歌已返回/已播放”的体感；慢图继续后台补。

## 4.0.45 — 2027-01-01 · 本机网页接口补三道门禁（令牌 + Origin + Host），堵 CSRF 与 DNS 重绑定

**来源**：Cortico 扩展市场维护者通报 `begood7912/cortico-world-netease-play#3`（对应 `Pal-AI-Lab/cortico-extensions#1568`；12-30 那轮巡逻把本包「临时拉黑」，写明本机网页接口有严重安全漏洞，修好发版即解封）。

### 问题（4.0.44 及以前）

- `src\webapi.js` 只有 `corsOf()` 收窄跨域响应头 —— **那只管「浏览器让不让读响应」，不管「服务端执不执行」**。
- 任何网页都能让 58123 的 `/api/invoke` 跑到 `panelInvoke()`：`no-cors` 简单 POST 会先发出去，或一个 `<img src="/api/invoke?panel=now&method=play&args=…">` 直接触发。
- `LOCAL_ORIGIN` 还放行 `localhost` 的**任意端口**；没有 Host 校验，DNS 重绑定可以直接绕同源策略读响应。
- 没有访问日志，被试探过也查不到。

### 改法

- **令牌**：`randomBytes(24).toString('base64url')`，进程启动生成一次，只放内存（不落盘、不进配置、不写日志）。
- **注入**：回 `web.html` / `web-search.html` 时把 `window.__NPR_TOKEN__` 插在 `</head>` 前；同源页面自己带着走，外部页面读不到。
- **前端带令牌**：`_build_web.mjs` 的 `invoke()` / `ping`、`webui\panel.js` 的 `/api/theme` 都带 `x-cortico-token`。
- **三道门**（在 `handle()` 开头、任何路由之前）：
  1. `allowHost()`：Host 必须是 `127.0.0.1:<port>` / `localhost:<port>` / `[::1]:<port>` —— 挡 DNS 重绑定；
  2. `allowOrigin()`：有 Origin 就必须是本机同端口；`Origin: null` 一律拒（`data:`、sandbox iframe、`file:`）；
  3. `/api/*` 再查令牌（`timingSafeEqual` 比较）。
- `/img`、`/catimg` 不查令牌：`<img>` 带不了自定义头，且这两条只回公开封面图。
- 403 响应不带任何 CORS 头，回 `{ok:false,error:"forbidden: <why>"}`。
- 拦截记 `webapi.deny`（`scope=webapi`，只记 why/method/path/origin/host，不记内容），已登记 `docs/日志规则.md`。
- **封面代理收紧（同一轮）**：`/img` 不再让 fetch 自动跟跳转，改成自己跟 —— 最多 2 跳、**每一跳都验域名**，跳到白名单外立即 502。原先 `redirect: 'follow'` 会把 Location 指到哪就请求到哪（内网也能被借道，属 SSRF 面）。实测这批 CDN 全是 200 直出，正常图不多花一次请求。白名单补 `singerimg.kugou.com` 与 `douyinpic.com`（本地 299 条汽水封面就是这个域，以前走 `/img` 会被 400 拒、表现为没封面）。
- **榜单封面断掉上跳**：`chartcovers.js` 的 `safe()` 把 `.` 一并挡掉，`/catimg?s=..` 不再能上跳一级到 data 目录读 `<id>.img`。
- **响应头加固**：所有回给浏览器的 HTML 加 `Content-Security-Policy`（`default-src 'self'`；`script-src 'self' 'unsafe-inline'`；`connect-src 'self'`；`img-src 'self' data:`；`frame-ancestors 'none'`；`base-uri 'none'`；`form-action 'none'`），另加 `X-Frame-Options: DENY` 与 `Referrer-Policy: no-referrer`。这样即使页面里将来混进第三方脚本或被塞进 iframe，也发不出跨站请求、拿不到令牌。

### 验收（`_scratch\_t_webapi_gate.mjs`，另起 58149 端口自测，不碰宿主）

| 用例 | 结果 |
|---|---|
| 无令牌 `/api/ping` | 403 |
| 带令牌 `/api/ping` | 200 |
| 跨站 Origin + 带令牌 `/api/invoke` | 403 |
| 伪造 Host（重绑定）+ 令牌 | 403 |
| `Origin: null` + 令牌 | 403 |
| 正常 Host + 令牌 | 200 |
| 正常 Host + 无令牌 | 403 |

页面侧：令牌注入成功（32 字符）；`data\log\app.log` 里能看到 `webapi.deny` 记录（why=host / origin / token 各一条）。

封面回归（`_scratch\_t_img_proxy.mjs`，对重启后的真实 58123）：

| 用例 | 结果 |
|---|---|
| 正常封面 `/img`（p2.music.126.net） | 200 `image/jpg` 92 KB |
| 抖音图床 `/img`（p3-luna.douyinpic.com） | 200 `image/jpeg` 12 KB |
| 白名单外 `/img`（example.com） | 400 |
| `/catimg?s=..&id=..` | 404 |
| `/catimg?s=kugou&id=../100530` | 404 |
| 正常榜单封面 `/catimg?s=kugou&id=100530` | 200 `image/webp` 8.5 KB |

页面渲染回归（加 CSP 后用内置浏览器真开 `http://127.0.0.1:58123/`）：

| 检查 | 结果 |
|---|---|
| 响应头 | 200 + `content-security-policy` / `x-frame-options: DENY` / `referrer-policy: no-referrer` 三条齐全 |
| 「此刻」页 | 数据全出（最近 1828 首、今日推荐 200 首候选、评论 25 条），控制台无 CSP 拦截 |
| 「榜单」页 | 30 个榜入口封面 + QQ 热歌榜 300 行歌曲封面全部加载，无 CSP 拦截 |
| 样式/脚本 | 内联样式与脚本正常执行，页面无破版 |

## 4.0.44 — 2026-12-28 · MPV 只报歌手时按 ID 核查歌名歌手，不再把上一首的歌名挂过来；批量入队插到「当前」之后

**用户口径原话**：「MPV 报了歌手，没报歌名的时候应该用 ID 去核查具体的歌名歌手，不要相信 MPV。」
**用户口径原话（队列）**：「队列随机的时候应该会出现这个情况，插歌的时候直接插到随机的后面，等这几首歌播完以后才继续随机。」

### 用户报障（4.0.43 发版自检里抓到）

- `local\_scratch\_t_identity_pair.mjs` 用例 3 失败：MPV 只报 `artist: 周杰伦`、队列还指着上一首《偏爱 / 张芸京 id=86369》，返回的却是 `偏爱 + 张芸京` —— 上一首整对端出来。
- 根因在 `src\playerctl.js`：`queueSameAll = !qTitle || !shownMpvTitle || songLike(...)`。MPV 没给歌名时 `shownMpvTitle` 为空，`!shownMpvTitle` 直接成立，于是走了「库里的正名优先」那条捷径 —— 拿队列那一行的 ID 查库/官方，把上一首的歌名歌手整对返回，分支三（只有歌手）根本轮不到。
- 这条 4.0.42 就已带出去（`playerctl.js` 最后改动 12-26 04:29，早于 12-26 13:54 那次发版），不是 4.0.43 引入的。

### 改法

- 新增 `mpvArtistOnly = !!mdArtist && !mdTitle`，`queueSameAll` 加 `!mpvArtistOnly` 前置 —— 这种情形一律落到分支三：
  1) 按队列 `id/hash` 查曲库；库里没有就 `ensureTrack` 按 ID 查一次官方（3 秒超时、30 秒负缓存，3 秒一跳的 ctlState 打不穿）；
  2) 库那条记录的歌手必须与 MPV 报的歌手一致（`sameSinger`），才把库里的歌名拿来显示；
  3) 对不上就是切歌瞬间的旧行 → **歌名留空**，绝不挂上一首，歌手沿用 MPV 报的那位。
- 分支三的注释与函数头 docstring 按用户原话改写，写清「用 ID 核查、不信 MPV」。
- **批量入队插队**（`src\panel.js` 的 `pickSearchPlay`）：原来 `enqueue: true` 只 append 到队尾、没把「第几首」传下去，随机模式里点三首等于听不到（随机一轮 112 首）。现在把 `insertOffset` 透给 `playerplay.js → mpvio.enqueueUrl`，第 2 首起插在当前这首之后按 1、2、3… 排，`orderCache` 一起校正 —— 这几首按顺序播完，再回到原来的随机序列。

### 验收

- `_t_identity_pair.mjs`：**10 通过 0 失败**（用例 3 由「偏爱 / 张芸京」变成「歌名空 / 周杰伦」）。
- 其余四例（同时有歌名歌手、只有歌名、同一首、标签全缺）行为不变：`晴天/周杰伦`、`晴天/歌手不取旧曲`、照旧整对、整条用队列。
- 默认组 9 文件全过（27.5s），数据护栏 58/58 还原。

## 4.0.43 — 2026-12-26 · 接力点歌：只放一首才让它接，放多首（歌单/榜单/歌手全部）一律关掉这一轮


**用户口径原话**：那个歌单之类的东西，因为一下加了几百首，这个接力点歌肯定要关掉；如果说播放一首，播放一首的话接力点歌就不关，就是说只要大于一首接力点歌都关掉。

### 用户报障：叫放「民谣」这类曲风歌单以后，接力点歌自己开了

- **现象**：点了曲风歌单（几百首排队），过一会儿面板显示接力在跑、还往队列里塞推荐歌。
- **现场（`data\log\app.log` + `data\chain.json`）**：06:04:07 接力投了一首《有我呢》（那一刻 base 是《我的电动车》）；06:04:25 才识别到「放点民谣听一下」→ 曲风歌单起播《往后余生》，此后 `chain.json` 的 base 变成《往后余生》、`origin` 仍是 `her-offer`，接力继续往下递。
- **根因**：放整张歌单（`startPlaylistPick`：曲风/热歌/歌手歌单，含面板「歌单页播放全部」「榜单播放全部」「歌手全部」）只负责起播，**既没 `beginUserTakeover()` 也没标「他自己点的」**，跟点单曲那条路不一致。于是上一轮 `her-offer` 的接力以为「他切走了」，而 MPV 档有「断了就接回来」的 recover 分支（`world.js` 的 `recoverable` 含 `not-hers`，条件正好是「origin 还是 `her-offer`」）→ 自动接回来，base 换成歌单里正在放的那首，接着从推荐里往歌单中间插歌。
- **改法（按用户口径「>1 首一律关掉」）**
  1) `src\tools.js` 的 `startPlaylistPickOnce`：起播前 `stopSpeaking()` + `beginUserTakeover()`；起播成功后 `markOrigin('user-ask', 第一首)`。
  2) `src\tools.js` 的批量点歌（`netease_do` 一次给多首）：新增 `manySongs`（歌名非空的条数 > 1），`manySongs` 时同样掐接力并标 `user-ask`，来源判定写 `((randomTakeover || acceptOffer) && !manySongs) ? 'her-offer' : 'user-ask'`。
  3) `src\tools.js` 的随机「随便来几首」：只有 `songs.length <= 1` 才按 `aiRandomChain` 接管（原来「来几首」也会把接力打开）。
  4) `src\panel.js` 新增 `closeChainForBatch(first)`（`beginUserTakeover` + `markOrigin('user-ask')`），接在歌单页「播放全部」、榜单「播放全部」、歌手「全部播放」三处，`> 1` 首才调；单首点播一个字节不动。
- **只放一首时照旧**：她递的那首（`her-offer`）继续往下接、他自己点的那首（`user-ask`）照旧收场 —— 这条没改。
- **设置一个字都不动**（用户追加口径：「只关这一轮，设置还是默认的」）：删掉随机「来一首」那条里偷偷 `c.chainPick = true` + `persist({ chainPick: true })` 的写法 —— 以前 AI 随机放一首就把设置页的「接力点歌」拨开了。现在随机单首只在开关本来就开着时才按 `her-offer` 接着接，开关关着就跟着关；回执文案也从「并自动开启接力点歌」改成「接力点歌接着往下接（设置没动）」。

## 4.0.42 — 2026-12-25 · 记忆页点歌恢复旧规则（整行=当前源，音源格/时间格=点的那一家）

> 说明：4.0.41 当天已发布，本版两件事：① 记忆页点歌语义回退到旧规则；② `PUBLISH.md`（内部发版手册）不再进 npm 包，`README.md` / `INSTALL.md` 里的指向改成「见仓库里的 `PUBLISH.md`」。

### 2026-12-26 · 「播放记录」改回逐次流水账 + 「最近播放」改名「听歌历史」（`src\playlog.js` 新增 / `src\listening.js` / `src\panel.js` / `webui\panel.js`）

**用户口径原话**：最近播放改为听歌历史，播放记录应该是流水账；流水账不用存那么久，只要一张、存 500 首就够了，轮流写；流水账那边要显示一首歌历史上播放了几次。

- **复盘**：4.0.18（2026-12-06）按「流水作废、只写聚合表」把 `src\listening.js` 的写流水改成空函数，`data\listening.jsonl` 停写；此后「播放记录」和「最近播放」其实读的是同一份一首一行的聚合表（本机两栏都是 1401），只是排序不同 —— 不是流水账。老流水只剩备份里的三份（`data\backup-20261206-4.0.3\listening.jsonl`、`G:\coopanion-data-bak\data-20261223\listening.backup-2026-12-06T00-54-30-587Z.jsonl`、`...\data-oldbak-20261223\listening.migrated-2026-12-06T09-16-18.jsonl`）。
- **新增 `src\playlog.js`**：逐次播放流水 `data\play-log.jsonl`，一行 = 一次起播（`at` 起播时刻 / `t` `a` / `client` / `id` `sid` / `dur`；QQ 另带 `qmid` `qmmid`）。只留最近 `LIMIT=500` 行，写满就整份压成最新 500 行（临时文件 + rename，轮流写，不无限增长）。
- **`src\listening.js`**：段建成（换歌 / 单曲重播 / 进度回跳）那一刻写一行，不等 `flushPending` 攒够 120 秒 —— 时间准、短段也留痕；5 分钟切段把 `plogged` 一起带过去，同一遍只写一行。
- **次数怎么来的**：流水行只回答「什么时候播的」；「这首歌历史上播放了几次」仍读聚合表 `data\listen-stats.json` 的 `listens`（含 12-06 停写流水之前那段的累计）。所以断供期没有逐次行，某首歌可能只在列表里出现最近几次，而次数列明显大于它出现的行数 —— 正常口径。
- **快照**：`rankSnapshot` 多返回 `plays`（最近 500 条，最新的在前），每条按「歌名|歌手」join 聚合表带出 `listens`。
- **前端**：左栏「最近播放」→「听歌历史」（口径不变，仍按听歌次数排）；「播放记录」改读 `snap.plays`，一行一次播放，「最近」列是那一次的时间，「听歌」列表头改「总次数」；左栏条数 = 流水条数（≤500），单位改「次」。验收点：播放记录与听歌历史两个数必须不一样，相同就是又回退到读聚合表了。
- **流水跟着切歌刷**（同日追加）：`tickCtl`（3 秒一跳读 `ctlState`）里记住上一次的「歌名|歌手」，一变就当一次切歌动作、补一次 `tick()` 重取快照 —— 换歌时「播放记录」立刻多出那一行，不用等下次手动刷新；挂载时那一首只记基准，不额外取一次。整表仍不做常驻轮询（沿用 4.0.5 口径）。
- **「正在播放」高亮改成歌名 + 歌手精确匹配**（同日追加）：`rowOf` 以前只比歌名，搜《蜻蜓志》时 4 个不同歌手（黄文刚 / 石岩 / 周杰伦 / 邱振哲）全被点亮成「在播放」。现在统一走 `isCurRow(title, artist)`：歌名和歌手都必须对上（只做去首尾空格 + 大小写不敏感的归一），不保留「缺歌手就退回只比歌名」的兜底 —— 歌名和歌手都是本插件自己记下来的，对不上就不是同一首。歌手详情页的高亮同口径。
- **播放记录的「音源」改成按那一次的源 + 刷新改由「流水有记录」触发**（同日追加）：
  1) 音源列（4.0.43b）：流水行以前沿用聚合表「这首歌最后播放的那一家」，于是先 QQ 放、后来点成网易云放的几行全标成网易云。现在流水行的音源只认这一行自带的 `client`（`playSrc`），聚合表只负责「总次数」。
  2) 刷新时机（4.0.43c，用户口径「流水有记录就触发刷新，不让切歌那边控制了」）：`playlog.js` 新增 `ver()`（`条数|最后一条起播时刻`，读写都吃模块内缓存，不每次读盘）；后端把它搭在 3 秒一跳的 `ctlState` 上（`st.playVer`）；前端 `tickCtl` 只要看到版本变了就重取一次快照。换歌、点歌、同一首换源/重复点放全都能触发，不再看「歌名|歌手（+源）有没有变」；原来那条 2 秒兜底刷新和 `ctlSongKey` 判定一并删掉。
- **「播放全部」一次起播写了 2 行流水**（同日追加，`src\constants.js` / `src\listening.js`）：用户截图里《爱 (Live) / 小虎队》同一刻出现两行（03:27、都是 QQ、总次数 0）。
  - **根因**：混合源歌单「播放全部」在切 backend 的那一瞬（网易云→QQ），`ctlState` 给的是「队列里新的一首的身份 + MPV 还在放的旧文件的 `time-pos`」（`playerctl.js` 的 `cur` 取队列下标、`posSec` 取 `s.timePos`）。采集器建段时把《消愁》的 ~23 秒当成新歌起点（`t0 = lastT = 23`）；下一跳真起播进度≈1 秒，`rewound`（`pt < lastT - REWIND_SEC(5)`）成立 → 判成「拖回开头＝又放一遍」→ 又建一段、又写一行。实测两行差 1.07 秒（正好一个采样周期）、第 1 行 `dur=0`（新歌时长还没到）、第 2 行 `dur=262`；聚合表 `listens=1`，说明实际只放了一遍。
  - **改法（用户选「加保护窗口」这条，最省资源、零读盘）**：`constants.js` 新增 `REWIND_GUARD_SEC = 3`（必须大于 2 个采样周期，下一跳在 1.0~1.1 秒才到，取 1 秒不够）；`listening.js` 建段时记 `bornAt`（5 分钟切段不重置）并加 `segYoung` 判定 —— 新起播头 3 秒内的「进度回跳」不再当成重播。真重播（单曲循环 / 拖回开头）只要不在起播 3 秒内，判定不变。
  - 已经多写的那一行（`data\play-log.jsonl` 里 19:27 那对）按「数据只在明确要求时才改」未动。

- 实测（临时目录）：连续写 505 行后文件里只保留 500 行（第 1~5 条被挤掉），`recent(500)` 头部 505、尾部 6，`total()` 恒 500。

### 2026-12-26 · 歌名歌手「不再相信 MPV」落到所有 MPV 档（`src\mpvio.js` / `src\playerctl.js` / `src\listening.js` / `src\qishui.js`）

**用户口径原话**：昨天下午改动不是说过不再相信 MPV 吗，这个复用没有用到所有源上。

- **复盘**：2026-12-25 已定「MPV 报的标签一律不可信，只认本机搜索与实际取回的结果」（`peiting-display-name-trust-fetch-result`），但 `mpvio.status()` 里还是 `cleanMpvTitle(mpv) || 队列名` —— mpv 优先，只挡住了「像文件名的长标题」。汽水代理 URL 末段带歌名，歌名里带「 / 」时 mpv 解码后按 / 切，只报最后一段「1989-1990.m4a」（15 个字符，没触发旧的 28 字符门槛），于是卡片先对后错、流水/聚合表记成文件名，点歌再按这个名字搜就回「没搜到完全一致的版本」。
- **`mpvio.status()`**：改成 `队列名 || cleanMpvTitle(mpv报的)` —— 歌名只认队列（各源搜索/取回后灌进去的正名），mpv 的 `media-title` 只在队列空/没对上时兜底；它对四个 MPV 档（网易云/酷狗/QQ/汽水）一视同仁。mpv 标签只留一个用途：按名字找唯一同名片、把队列下标挪过去（位置对位）。
- **`playerctl.js`**：`refTitleNow`（比对基准）也按同一条走 —— 队列名 → 身份结论 → mpv metadata 兜底（以前是 mpv metadata 优先）。
- **`cleanMpvTitle`**：以 `.mp3/.m4a/.flac/.ogg/.ape/.aac` 结尾的标题一律挡掉（去掉 `length > 28` 门槛），`1989-1990.m4a` 这种短文件名不再漏过。
- **`qishui.js`**：代理 URL 末段把歌名里的 `\ /` 换成 `-`，不让 mpv 有按斜杠切段的机会。
- **`listening.js`**：写流水/聚合表前的「文件名当歌名」兜底（标题是音频扩展名且曲库有正名就换回正名）；上一版这里误用了不存在的 `str()` 助手导致采样器 `str is not defined`，已改回 `String(...)`。
- 前一条（歌单页点汽水记录报「没搜到完全一致的版本」）：`webui\panel.js` 的 `idReadyFor` 补汽水分支（17~20 位 track_id 直接按 ID 放）。

### 2026-12-26 · 播放时统一音量（响度均衡）—— MPV 挂 loudnorm（`src\mpvio.js` / `src\playerpanel.js` / `src\settings.schema.js` / `src\world.js` / `webui\panel.js`）

**用户口径原话**：加进去 设置直接放到 模型 播放器页面，MPV 的重新下载提到前面来，响度归一放到重新下载后面一点。

- **为什么用 loudnorm**：先照 `G:\go-music-dl` 的「播放时统一音量」做法查了一遍 —— 那边是纯 WebAudio（`analyser` 测 RMS + 自适应增益 + `DynamicsCompressor` 限幅，`app.js` 每 100ms 一次），不用 ffmpeg，但那是浏览器里播才有的东西，插件这边实际出声的是 mpv.exe。本机 mpv（`D:\Dev\mpvx\mpv.exe`，v0.42.0 / FFmpeg N-128607）自带 libavfilter，`--af=help` 里有 `loudnorm / dynaudnorm / volume / acompressor`，所以直接挂滤镜，**不用另装 ffmpeg.exe**。
- **A/B 试听（用户要求关掉播放、音量 60、单独起进程）**：同一段 12 秒、两首响度差很大的歌 —— 原声差 4.8 dB（更早一轮 20~32 秒那段差 11.2 dB）；`dynaudnorm` 默认最大增益 10 dB，只补到 7.6 dB 差距（轻的那首仍然偏小）；`loudnorm=I=-16:TP=-1.5:LRA=11` 后差 0.03 dB（更早一轮 0.92 dB）。用户结论「最后那个效果最好」→ 定 loudnorm。
- **`src\mpvio.js`**：`LOUDNORM_AF = 'loudnorm=I=-16:TP=-1.5:LRA=11'`；`setLoudNorm / loudNormOn`；起进程时 `--af=` 带上；播放中改开关走 `applyLoudNormNow()`（`set_property af`，当场重建音频链）；复用旧那只 mpv（`alignExisting`）时也把 af 对齐 —— 用模块内 `afOnProc` 记「那只进程上现在是什么 af」（不读 mpv 的 `af` 属性：实测 idle / 没音轨时 `get_property af` 返回空，比不出来），宿主刚启动或进程刚换过时先无条件推一次。
- **设置**：`settings.schema.js` 新增 `mpvLoudNorm`（bool，默认 false，`affects:['chain','panel']`）；`playerpanel.js` 的 `playerSnapshot` 带 `loudNorm`、`playerSet` 认 `{loudNorm}`（存配置 + 立刻推给 mpv）；`world.js` 启动灌配置时同 `mpvKeepAlive` 一起设一次并推一次。
- **位置**：模型页「播放器」卡里，紧跟 MPV 那一行（三档共用 + 「重新下载」）之后、「MP3 下载目录」之前；跟「音质」同一个门槛，**只在 MPV 四档显示**（客户端两档的音频不经过 mpv，插不进去，这也和 music-dl 那边「iOS 原生播放置灰」同一个道理）。
- **代价**：loudnorm 内部升到 192 kHz 处理（输出跟着变 192 kHz），比不加滤镜多花一点 CPU —— 所以默认关，要省电/省风扇就别开。

### 2026-12-25 · 记忆页点歌语义（`webui\panel.js`）

**用户口径原话**：有些人以前会员到期了播不了，新会员在其它播放器，就要换新的源去搜索，如果有就播放，没有正确提示。

- **整行点击 = 当前源**：在「网易云 / 酷狗 / QQ音乐 / 汽水」某一栏里就是**那一栏的源**；在「播放记录 / 点击 / 最近播放」这种不分栏的列表里就是**后台配置的源**（`snap.playerSource`）。
- **有当前源的 ID 就直接按 ID 放**；**没有就丢掉别家的 ID，让后端按歌名 + 歌手去当前源搜一版**（`direct:false` + `forceBackend:'mpv-<当前源>'`）——老会员到期、新会员在别家的歌，就靠这一步换到新源搜出来放。
- **点音源格 / 点时间格 = 按点的那一家放**：音源格原来只当颜色标记、点了是冒泡到整行（等于没单独生效），这次给它挂上自己的 click（`stopPropagation` + `play(x, 该行音源)`）；网页版三列时长格本来就是「点哪列用哪家」。
- **搜不到给正确提示**：这一源没这首歌 / 要 VIP → 「网易云没有这首歌，请选其他源播放」「网易云这个源要 VIP / 版权受限，请选其他源播放」；只搜到别的版本 → 新增「网易云没搜到完全一致的版本，请选其他源播放」，不再把后端留给 AI 的「请按候选定准歌名」念给用户。失败时照旧停掉当前播放，不拿别的歌顶。

### 2026-12-25 · 记忆页左栏点一下就刷一次 + 「点击」数常显（`webui\panel.js`）

用户口径：左栏「播放记录 / 点击 / 最近播放 / 本地和下载 / 按音源四家」点的时候要刷新一次；以前点了只按缓存里的旧 snapshot 重排，必须切页签再点回来才看到新数字。

- 左栏点击回调里补一次 `tick()`（重取 snapshot 后重绘），只刷这一下，不做常驻轮询；「本地和下载」照旧再叠一次 `tickLocal()` 重读目录。
- 「点击」那项的条数以前只在该页签激活时才写，没进过的项左边一直空白 —— 改成「播放记录 / 点击 / 最近播放」三个数每次都写。

### 2026-12-25 · 点歌次数不再被重复起播刷爆（`src\fastplay.js` / `src\playerplay.js` / `src\playerctl.js`）

**用户报障**：点击次数远远超过播放次数（正常应该点击次数远低于播放次数）。本机库里《太阳》点歌 82 次、听歌 2 次，且 82 条点歌记录全挤在 12-21 17:33 同一分钟。

- 根因：点歌账本按「每次成功起播」记账 —— ① MPV / 客户端的 `recordPick` 把 `by === undefined` 也当成用户点；② 酷狗队列自动切下一首沿用入队时带的 `by='user'`；③ 同一个 id 在几秒内反复起播（重试、暂停继续、循环、程序批量跑）每次都 +1，于是同一分钟能刷出几十条。
- 改法：
  - `src\fastplay.js` 的 `recordPick()` 加 60 秒去重窗口（同 client + 同 id 只记一次，没有 id 时按「歌名+歌手」）；
  - `src\playerplay.js` 两处 `recordPick` 的判据收成 `by === 'user'`（内部调用 / 自动不记）；
  - `src\playerctl.js` 酷狗队列自动续播改传 `'auto'`（队列切歌不再算点歌）。
- 历史账本未动（用户口径：数据只在明确要求时才改）；新起的点歌因此不再虚高。
- 2026-12-25 收尾：用户同意后清了一次历史 —— 同一 id 同一分钟里的重复流水合并（删 270 行，2141→1871 行），`点歌次数.json` 里 55 条次数同步下调（总 2121→1866）；《太阳》82→12。改前备份在 `G:\coopanion-data-bak\pickcount-clean-20261225`，脚本 `local\_scratch\clean_picks.mjs`（一次性，可重跑干跑）。

### 2026-12-25 · 记忆页「按音源」分栏改成「按源记录」（`webui\panel.js`）

**用户口径原话**：后台记录应该只要在这个源正确播放过就记下这个源的记录，其他源播放过再记一条其他源的记录；下面按源分类的时候只读取这个记录，有过记录就显示。

- 新增 `srcRecOf()`：把合成的曲目行按源展开 —— 该源有 `durByClient`（曲目时长）/ `byClient`（累计秒）/ `clients` 任一条，就算这一源的一条记录；行里的 ID、时长、最近时间都换成这一源那一份（搜歌/直放拿到的也是这一源的 id）。
- 分栏的行数与栏头计数都按这个算；不分栏的「播放记录 / 点击 / 最近播放」仍合一首一行（音源列按最后播放源）。
- 「听歌」这一列仍是这首歌的总次数 —— 用户口径：历史只留了每源累计秒数、没有每源次数，不拿秒数去除个估值出来。
- 实测（本机库）：分栏计数 网易云 507→586、酷狗 344→428、QQ 476→583、汽水 60→67；《画 / G.E.M. 邓紫棋》此前用 QQ 播一次就从汽水栏消失，现在汽水（169 秒）与 QQ（176 秒）各一条，两条都在。

### 2026-12-25 · 发版手册不再对外（`package.json` / `tools\make-package.mjs` / `README.md` / `INSTALL.md`）

- `PUBLISH.md` 从 `files` 白名单和出包脚本 `DOCS` 里移除（4.0.41 的 tgz 里还带着它，从本版起不带）。
- `README.md` 4 处、`INSTALL.md` 1 处「见 `PUBLISH.md`」→「见仓库里的 `PUBLISH.md`」。
- `PUBLISH.md` 补两条当天发版踩坑：自检里的两个假失败（空 cfg 判「酷狗登录失效」、探针没 `process.exit(0)` 报 `TIMEOUT`）；npm 202 之后等 5–10 分钟、别轮询别重发（重发必撞 `E409`）。

## 4.0.41 — 2026-12-25 · 四源归源纠正 + 记忆页单源口径 + 酷狗/QQ missing（合并 12-24 两批未发布改动）

> 说明：npm 上仍停在 **4.0.40**，本机原先写过的 4.0.41（多首入队只灌 ID）与 4.0.42（读榜别名）都没发布过，按号不占位，本轮合并成一次 **4.0.41** 发布。

### 2026-12-25 · 归源 / 记忆页 / missing

**① 汽水播放被记成网易云（`src\listening.js`）**
- 源白名单只写了 `netease / kugou / qq`，`trackSource='qishui'` 被当成不认识而回退成 `needs.source`（=netease），于是汽水歌一律记成 `mpv-netease`。采样与换曲两处白名单都补上 `qishui`，`client` 正常落 `mpv-qishui`。
- 实测：汽水在放（`trackSource=qishui`）时新行 `byClient={"mpv-qishui":…}`、音源列显示「汽水」；改前是 `{"mpv-netease":…}`。

**② 账本历史纠错（一次性，`data\listen-stats.json`）**
- 判据用 ID 形状：汽水 ID 是 19 位纯数字，网易云 ID ≤10 位。凡 `durByClient.netease.id` 为 19 位的行，判定「这次是汽水放的、被错记到网易云」，把该格搬回 `qishui`，`byClient` 秒数与 `clients` 里的 `mpv-netease` 同步改成 `mpv-qishui`。
- 结果：命中 **46 行 / 12082 秒（约 3.36 小时）**；记忆页计数 网易云 541→504、汽水 16→54，四栏相加仍等于总行数。改前快照 `G:\coopanion-data-bak\qishui-fix-20261225\listen-stats.before.json`。
- 边界：同一行里既有真·网易云播放又有汽水播放的，`byClient` 秒数混在一起无法拆开（原始流水 `listening.jsonl` 早已不存在），按「这格是汽水 ID」整段记到汽水。

**③ 本地播放不再记成在线源（`src\listening.js`）**
- `tr.localFile` / `isLocal` → `client = 'local'`，`seg.local = true`，`segId / id / sid / hash / songmid / mediaMid` 全清，迟到补齐不覆盖本地段。实测本地《晴天》：`durByClient.local` 的 `id/sid` 从 `186016` 变空，`mpv-netease` 停止增长。

**④ 无版权按 C 方案（`src\playlink.js` / `src\songcheck.js` / `src\playerplay.js`）**
- 网易云详情改走 `api/v3/song/detail` 读 `privileges[0].st`，`st=-200` → `noCopy` → `settleSourceKey.blocked='copyright'` → 起播直接回「网易云没有这首歌的版权」，**ID 保留、不回填、不可播也不换成别的源**。
- 边界：`pl=0` 不能当判据（未登录/非会员时 VIP 可播歌也是 `pl=0`），只有 `st=-200` 算无版权。

**⑤ 起播前「核名 + 回填」四家统一一套（`src\songcheck.js`）**
- ID 在就先问本源「你是哪首歌」：名字对上直接取链；名字不对 / 本源查无 → 先查本地曲库，没命中再同源网搜一次并顺手补库（`via = db | web`）。
- 核名预算 2 秒，超时按原 ID 先播；取消播后复查与三秒重判（MPV 除 QQ 都不回 ID3，播后核对等于自己证自己）。

**⑥ 酷狗 / QQ 补 missing 语义（`src\playlink.js` / `src\qqpanel.js` / `src\songcheck.js`）**
- 实测两家「查无此 ID」的真实返回：酷狗 `songinfo` 回 `err_code=30000`、QQ 详情回 `code=400` 且无 `track_info`；真 ID 分别是 `err_code=0` / `code=0`。
- 据此只把这两种判成 `missing` → 清 ID → 走⑤的回填。登录失效、限流、超时、网络错一律不算查无，保留原 ID 先播；酷狗真 hash 缺 `albumId` 时详情回空歌名也只是「核不了」，不进 missing。
- 实测：假 hash + 歌名《大小孩》→ 曲库找回 `81FF74B9…`（`via=db`）；假 songmid + 《失忆》→ 找回 `001cPmPe0sva8s`；真 ID 仍直接过、不误清。

**⑦ 此刻页 / 底部播放条两枚音源标签固定顺序（`webui\panel.js`、`webui\panel.css`）**
- 第一枚白框＝**当前选择的源**，第二枚带底色＝**实际播放的源**；两枚各自按所代表的源上色（网易云红 / 酷狗蓝 / QQ 绿 / 汽水玫红 / 本地灰）。
- 修掉两处旧毛病：一是两枚穿的款式正好反了，二是 `pkAlias` 里带 `localNow ? ''`，本地播放时第一枚的着色被抹掉（出现「两颗全灰」）。

**⑧ 记忆页音源列与「按音源」筛选/计数（`webui\panel.js`、`webui\panel.css`）**
- 两端统一：按 `durByClient` 里 `at` 最新的那一家**单源**显示（排行榜源标签同口径），网页版不再并集「网易云+酷狗+QQ」；音源格回定宽 58px。
- 实测两侧一致：网易云 504 / 酷狗 344 / QQ 478 / 汽水 54，四栏合计＝播放记录 1380 行，每首歌只落唯一一家。

**⑨ 闸1 播前 ID 归源 + 取消全库核对（`src\sourceid.js`；删 `src\dbverify.js` 与面板 `dbCheck`）**
- 四源 ID 形状固定下来，起播前先按形状定归属，冲突区与无效区不猜、改走身份查询或搜索。起播闸落地后不再需要全库巡检，`dbverify` 与会写库的 `panel.dbCheck` 一并删除。

**⑩ 面板跟随宿主深色模式（`webui\panel.js`、`webui\panel.css`）**
- 不自建深色配色：`panel.js` 起页/切主题时 `fetch('/api/theme')`（读宿主 `theme.json`，跟歌词窗同一口径），`t.dark` 为真就给根节点加 `theme-dark`；其余颜色一律取宿主注入的 token（全库 665 处 `var(--…, 兜底值)`），不再写死浅色。
- 换 token 时两条硬规则：一是排除「主题色填充的强调控件」（播放键、accent 按钮），二是 hover / 选中 / 按下三态一起换 —— 否则深色下会出现白底白字。
- 不做字号缩放与 rem 化，仍用 px（用户口径）。

**⑪ 四个页签共用一份视觉基线（`docs\面板视觉基线.md` 新增）**
- 此刻 / 陪听记忆 / 排行榜 / 歌单同一套变量与规则，各页不再各写一套覆盖；文档含「变量怎么来的、五条硬规则、每页验收看哪里、已知没做完、主按钮、回滚」六节。
- 同批顺带：分区标题按层级给字号、统一取主题主色、单行不折行并给定 flex 基准；表头与标题加上下内边距，不再贴着分隔线。

### 2026-12-24 · 读榜单 = 一张榜、整榜一次入队（全部走别名归一）

**① 新增 `src\chartalias.js`：榜名别名表，替掉语法特例**
- 表结构 `{ source, id, aliases[] }`，先把酷狗的 `TOP500`（8888）登记成「热歌榜」，再加名品堂榜（84235）、星光榜（90379）。别名字符串一律走 `normBoardName`（去空格、大小写、全半角）。
- `aliasHit(kw, name, aliases)` 给三档分：整串相等 1000、前/后缀 500、中间包含 100，**天然做到最长优先** —— 说「热歌榜」不会抢走酷狗那堆「DJ热歌榜 / 网络热歌榜」。
- 目的就一条：路由层只需要认一种语法「X 榜」，不用再为「TOP500 不含『榜』字」写 `TOP\s*500` 特例。UI 上仍显示 TOP500，不改显示名。

**② `src\tools.js` 的 `boardScore` 先吃别名、再退回模糊匹配**
- `flat` 里每条榜带上 `aliases`；`boardScore(kw, name, aliases)` 先算 `aliasHit`（相等 14 / 前后缀 12 / 包含 10），没命中才走原来的 strip+lcs+lev 模糊分（strip 相等也提到 14）。
- 同分交给 tie：当前音源优先 → 名字含「热歌」优先。所以「听热歌榜」在酷狗下会落到 TOP500，在网易云下落到网易云热歌榜，**只落一张**。

**③ 读榜路由分三层（语义层多一个出口，不多写语法）**
- L0 先分单首 / 多首；L1 多首再分「读榜（`chart.top`）」还是「读歌单（`playlist.hot`）」：带「榜」字或别名命中 → 读榜；只有品类词（热歌/老歌/怀旧歌）→ 读歌单；两者都有 → 读榜优先。
- `chart.top` 的语义描述收窄成「读榜」，`playlist.hot` 收窄成「热歌/老歌/怀旧歌单」，否则「我想听老歌」永远只落歌单。
- L2 由 `tools.js` 的 `whole` / `take` / `random` 决定整榜全排还是取前 N。

**④ `src\tools.js` 的 chart handler：一次入队、多榜均分**
- 新参数 `charts`（array of `{source, board}`）、`scope`（`one` / `all`）、`take`、`whole`、`perChart`、`random`。
- `scope: all`（只有明说「全部榜单 / 所有榜」才走）取全量 156 个榜；`take` 是**合计**、按榜均分，`perChart: true` 才是每榜各 N 首。均分改成 `quota = base + 余数`，`take` 小于榜数时后面的榜直接不取（不会 156 个榜各硬塞 1 首）。
- `whole` 整榜全量取（网易云/QQ 约 200 首、酷狗 TOP500 500 首），全部只灌元数据、切到哪首才现取链；`playBatch` 上限 20 → 600，回执超过 8 首只报前 3 + 「等 N 首」。
- 展示条数：多榜默认按榜均分（不再「每家只 3 条」）。

**⑤ `src\intent.js` 硬规则 0a 重写：一个说法 = 一张榜**
- 「听热歌榜 / 播放热歌榜」不带数量 → `{board, play, whole}`，整榜一次入队；
- 「热歌榜前十首」→ `take: 10`；「热歌榜随机 50 首」→ `take: 50, random: true`（以前被 `play.random_n` 抢走、还压到 10 首）；
- 「放热歌榜第 8 首」不当整榜（`rankPick` 排除），交给按名次放那条；
- 「全部榜单都放 / 所有榜都放」→ `scope: all` + 合计 `take: 30`（`boardClean` 会把「全部」当形容词删成「单」，所以 all 判定改用原句）；
- 数量上限 30 → 500；早退规则（原来是 `/(酷狗|QQ音乐|播放器|音源|源放|换到/ && !/榜/) → return null`）改成 `/榜/ || /TOP\s*500/i` 也放行。
- 语义层 `buildArgs('chart.top')` 同步：同一套榜名清洗 + `scope/take/whole/random`，纯查询（看榜、念榜）只报不排。

**⑥ 整榜真能整榜：`world.playAskAll` 的 20 首上限解开，酷狗 hash 一路带进队列**
- 核实到 `world.playAskAll` 里写死 `slice(0, 20)` —— 整榜 500 首到这儿就被砍成 20 首。现在签名加 `opts.max`（夹在 20–600），`playBatch` 传 `{max: 600}`，其他调用方不传仍是老的 20。
- 入队条目把快照里的 `extra.h`（酷狗 32 位 hash）、`extra.aid`（专辑 id）、`durMs` 一起带上：切到那一首直接取链，不用再按歌名搜一遍；hash 空时仍按 MixSongID 兜底。

**⑦ 5 条回归（改动前后对照，`hardRoute` + `buildArgs` 直跑）**
- `听热歌榜` → `chart.top {board:热歌, play, whole}`（新，以前落歌单）
- `热歌榜随机50首` → `{take:50, random}`（以前 `play.random_n` 只给 10 首）
- `听酷狗热歌榜` / `听酷狗TOP500` → `board:热歌 / TOP500, source:kugou`（别名归一生效）
- `全部榜单都放` → `{scope:all, take:30}`（以后 156 榜各 1 首）
- `放热歌榜第8首` → 仍是 `index:8` 单首；`我想听老歌` 仍是 `playlist.hot`；`放晴天` 仍是 `play.song`

**⑧ 干跑 handler（假 `playAskAll` 只收不发）**
- 网易云·热歌榜整榜：收到 **197 首**、`max 600`；酷狗·热歌榜整榜：落到 **TOP500**、收到 **487 首**、487 条全带 32 位 hash；`前 10 首` 收到 10 首；`随机 50 首` 收到 50 首。队列条数、去重、回执话术都对得上。

**⑨ AI 侧用法说明补齐 + 缺字段自动兜底（2026-12-24 追问后补）**
- `CHART_DECL` 描述里写清：新歌榜 / 飙升榜 / 欧美榜 / 日语榜 / 粤语榜 / 韩语榜与热歌榜同一种说法，一家没有就自动落到有的那家；并明确「只给 `board` + `play:true` 也够，不用你补 `whole`」。
- `view: "new"` 单独使用时等价成 `board: "新歌"` —— 以前它不参与选榜，只给 new 会掉回「四家热歌榜」。
- `play: true` 但既没给 `index` / `keyword`、也没给 `take` / `whole` 时，handler 自动按**整榜排上**（不再退化成只报不排）。实测：`{board:"新歌", play:true}` 落 100 首、`{view:"new", play:true}` 落 100 首、`{view:"new"}` 仍只报 10 条、`{board:"热歌", play:true, index:3}` 仍 1 首、`{take:20}` 仍 20 首。

### 2026-12-24 · 多首入队统一成「只灌 ID，切到哪首才取链」

**① 新增 `mpvio.insertMeta()`：按偏移插元数据，一条链都不取**
- `appendMeta` 只能追加到队尾；「全都放」的语义是**插在当前这首之后**，所以另开一个入口：`insertMeta(items, {offset})` 把这一批元数据插进队列指定位置，同时把窗口 `state.win` 里排在插入点之后的下标整体后移、随机顺序表 `order` 一起重排，落盘后静默 `ensureNext()` 预投下一首。
- 队列侧的取链全部交给既有的 `urlFor → resolveQueueUrl`：网易云按 `id`、酷狗按 `hash/MixSongId`、QQ 按 `songmid/mediaMid`、汽水按 `id`，切到那一首才现取。

**② `world.playAskAll`（气泡「全都放」/ 语音「全都放」/ 「播放热歌榜前 20」）不再逐首取链**
- 以前是 for 循环里逐首 `playOnBackend({enqueue:true, insertOffset:i})`，20 首就同步等 20 次 `enqueueUrl`（取链+验活），期间面板卡着、还容易中途失败一条就少一首。
- 现在只有第一首真起播（取链），其余整批一次 `mpvInsertMeta(rest, {offset:1})`：第二首紧跟当前、第三首紧跟第二首，顺序与原来一致，但耗时从「20 次取链」降到「1 次取链 + 1 次落盘」。
- 酷狗客户端那条链路排不了 MPV 队列，仍按原样逐首塞进它自己的小队列；网易云客户端仍只放第一首。

**③ 陪听记忆页「歌手 · 播放全部」同样改成整批灌元数据**
- `src\panel.js` 的 `rankArtistPlayAll`（MPV 档）原来也是「首首 play、其余逐个 enqueue」，现在首首起播 + 其余一次 `insertMeta`，回执仍是「正在播放第 1 首，后面 N 首已入队」。

**④ 回执话术跟着改**
- 「全都放」的回执不再出现「另有 N 首没取到播放地址」——这个阶段已经一条链都不取，只有客户端排不了队这一种漏排；末尾统一说「后面 N 首都排进队列了，一首接一首往下走」。

**没动的部分（说清楚，别以为是漏）**
- 按**歌名**批量点歌（`netease_play` 多首）仍逐首走 `playOnBackend`：那条路子必须先「搜歌 → 定准是哪一版」才能拿到 ID，这一步和取链在 `playOnce` 里是同一条流程，拆开要另做一套「只搜不放」的选版逻辑，等下一版单独做。

**⑤ 队列条目 `source` 为空时按字段形状兜底（实测踩到）**
- 实机测「记忆页歌手·播放全部」时发现：听歌记录里有一批老条目 `source` 是空的（id 是 12 位 QQ songmid、hash 空），整批灌进队列后 `resolveQueueUrl` 按 `source` 分派，空的一律返回空串 → `ensureNext` 把它当「取不到链」删掉，连删几首就到 3 首上限断播（203 首的队列一次切歌就掉了 2 首）。
- 现在 `resolveQueueUrl` 在 `source` 为空时先猜一次：32 位 hex → 酷狗、纯数字 → 网易云、10 位以上混排 → QQ。有 `source` 的条目完全不受影响，历史遗留队列也能跟着救回来。

## 4.0.40 — 2026-12-24 · 「她说的那句话」不再截断

**① AI 行去掉 120 字上限，长评论也能整段吐完**
- 以前 `src/lyricfeed.js` 里留了个保险：超过 120 字取前 119 字再加「…」。那是「AI 行只有一行、不换页」时代的做法——太长会伸出屏幕、把歌词挤掉。
- 后来已经有了「按宽度切屏、一屏一屏替换」的分页逻辑，这个上限就只剩副作用：语音是把整段念完的（合成本来不截），文字却到 120 字就停，看起来像「念到后面字没了／字音不同步」。
- 现在整句原样下传（只把换行压成空格），窗口按宽度自己分页，多长都能吐完。
- 实测：210 字的长文本经 `lyricText` 落盘，`lyric-line.txt` 的 ai 行仍是 210 字，一个字没少。

**② 汽水歌词进缓存夹（原来没进）**
- 缓存白名单 `SOURCES` 一直只有 `netease / kugou / qq`，`normSource('qishui')` 会静默回落成 `netease`：汽水歌词虽然也调了 `putCached`，但存成了 `netease__歌名__歌手.json`，`source` 字段还写成 `netease`，于是和同歌名的网易云缓存互相覆盖，也看不出哪些是汽水的。
- 现在把 `qishui` 加进白名单：汽水歌词存成 `qishui__歌名__歌手.json`，`source=qishui`，译文随 `timed` 一起留盘（`v:2` 口径不变）。
- 验证：`normSource('qishui')=qishui`，写入→读回命中（`v=2`、`source=qishui`、行内 `tr` 保留），用 `netease` 名义读同一首未命中（不再串源）。
- 老数据不用动：之前以 `netease__` 名义存下的汽水歌词仍能按网易云读到，下次播汽水会另存一份 `qishui__`。

**③ 歌词窗不再写日志（`data\lyricwin.log` 取消）**
- 这个日志是窗口自己写的流水：启动、几何保存、配置热重载、AI 分屏、**每句歌词/下一句各记一条**、报错。它只在排查时有用，程序里没有任何地方读它。
- 问题在于它跟着发布包（`py/*.ps1` 在白名单里），每个装了陪听的人机器上都会长同一个文件，一首歌几十 KB、没有轮转，最后就是几十上百 MB 的垃圾。
- 现在把 `Write-Log` 函数、`$logPath` 和全部 31 处调用一起删掉：不再产生任何日志文件，也不占一行 IO。以后真出问题，再单独起测试去验，不靠这份流水。
- 验证：`lyricwin.ps1` 解析 0 错误；删掉旧日志、重启窗口后窗口正常显示（当前句/下一句都在），`data\lyricwin.log` 不再生成。
- 改前的 ps1 已留底：`G:\coopanion-data-bak\code-bak-20261223\lyricwin.ps1-before-delog-20261223`。

**④ 汽水 cookie 中转文件只留一个、读完即删（原来每次拷一个、堆了 200 多个空壳）**
- 读汽水登录态要绕过客户端对 `Cookies` 库的独占锁，以前的做法是把库拷成 `data\qishui-cookies-<pid>.db`、用 `node:sqlite` 读、读完把内容清空。文件名带 pid 是为了避免并发冲突，但清空而不是删除，于是每换一个进程就多一个 0 字节空壳——9 天堆到 **202 个**，只增不减。
- 现在：中转文件固定叫 `data\qishui-cookies.tmp.db`，**全盘只这一个**；并发请求排成一队（同一时刻只有一个在读、共用这个文件）；读完把它的内容改写成空（`writeFileSync('')`），不删文件本身——磁盘上既不留明文 cookie，也不会越攒越多。
- 顺手在第一次读 cookie 时扫一遍 `data\qishui-cookies-*.db`，把老版本按 pid 留下的空壳一次性清掉。
- 验证：`node --check` 语法 OK；真读 `cookieHeader(true)` 拿到 2291 字符、含 `odin_tt` 与 `sid_guard`（登录态正常）；连读三次（含两次并发）都正常，目录里始终只有 `qishui-cookies.tmp.db` 一个、读完 0 字节；读前 202 个文件 → 读后 1 个。

**⑤ 歌词窗配置做归一化（一份 schema，读和写都过它）**
- 起因是「改了配色不生效」：`themeMap` 在配置里可能是 JSON 反序列化出的 `PSCustomObject`，也可能被转成有序字典，旧代码只认一种形态，读不到就静默回落默认。4.0.39 已在窗口侧兼容两种形态，但那只是消费端兜；写入端仍然什么值都收。
- 现在 `src\lyricwin.js` 加 `normalizeLyricConf()`：布尔只认真布尔，数字收进范围（字号 10–80、浓淡 0–100、透明度 0–1、几何 ±20000），`layout / zorder / lyricRows / source` 走白名单，颜色只认 `#RGB/#RGBA/#RRGGBB/#RRGGBBAA`，`themeMap` 只认五个槽位且值必须是合法色板键。未知键（`showBar`、`label` 这类面板自己写的）原样保留。
- 读取（`lyricConfig`）和写入（`lyricSet`）走同一个函数；写歪的值当场纠正并在返回里用 `fixed` 报出来。纠成默认值说明这条根本不合法，此时保留用户原来的值，不把设置清回默认。
- 顺手修掉一处真 bug：`source` 白名单原来只有 `netease / kugou / qq`，汽水会被归一成 `netease`（`lyricSource()` 里也有一份同样的旧清单），现在两处都用包含 `qishui` 的同一份清单。
- 验证：现有配置过一遍与原值零差异（字号 33/33/21、浓淡 74/69、透明度 1、`themeMap` 五条）；写 `{lyricSize:'巨大'}`、`{themeMap:{lyric:'',speak:123}}` 都被拦下且保留原值并报 `fixed`；写 `'40'`、`'80'` 这类字符串数字能正确收成数字 40/80。

**⑥ 起窗加锁 + 失败退避（挡掉「每秒一条 start / exit(0)」的重启风暴）**
- 症状：存档日志里 `lyricwin` 的 start 与 exit 成串出现，相邻中位间隔 1.0 秒、退出码全是 0（12-18 一小时 3071 连、12-19 1547 连）。正常的暂停/恢复是「`stop` → 退出 0」，成串那种没有 `stop`，是「起了立刻退、下一秒再起」。
- 根因是 `alive()` 只看本进程的 `child`：宿主重启后、面板调用、独立脚本调 `lyricSet` 时 `child=null`，以为没窗口就再 spawn 一个；替身起来后立刻退出 0，宿主 tick 下一秒又补一个，就一直循环到触发条件消失。
- 现在加两道守卫（都只在宿主侧，不动窗口本身）：
  - **lock 文件 `data\lyricwin.pid`**：起窗后写 pid，子进程退出时按 pid 清；`alive()` 除了看 `child`，还读这个 pid 并 `process.kill(pid,0)` 探活，别的入口来起窗会直接认出现有窗口、不再起替身。
  - **失败退避**：起窗后 4 秒内就退出的算一次失败，一分钟内失败 3 次就冷却一分钟（记一条 `spawn-cooldown`），不再无限补窗。
- `lyricStop` 不直接删 lock：窗口读到 `__EXIT__` 还要活一小会儿，等它真退了由 exit 回调按 pid 清，或由 `alive()` 发现 pid 没了再清，避免「刚收窗就以为没窗口」。
- 验证：用真实窗口 pid 种锁后，从独立进程调 `lyricStart()` 返回 `already`、`start` 日志条数不变、系统里仍然只有 1 个窗口进程。

**⑦ 日志改成「一个出口、一个文件、只留 4 天」（撤销原来的「发布版全剥离」）**
- 口径（用户 2026-12-23 定稿）：不剥离。用户机上看不到日志、也不会把日志发回来，但日志仍要留一份够用的——全项目所有日志统一进 `data/log/app.log` 一个文件，只留几天，出问题在本机看一眼就行。
- 原来分散的十个文件全部并入：`events.jsonl`、`external.log`、`intent.log`、`dl.log`、`vec.log`、`panel-durs.log`、`answer-log.jsonl`、`identity-errors.jsonl`、`test-events.jsonl`、`mpv.log`；代码里 7 处直接写文件的日志点改成调 `src/log.js`，不再自己拼路径。
- 行格式统一成 `{at, level, scope, type, ok?, ...字段}`：`level` 分 `event / external / error`，`scope` 标来源（`chain / play / netease / kugou / qq / qishui / download / intent / vec / panel / answer / mpv / lyric`）。
- 保留与巡检：**两个独立定时任务、谁先到谁跑、同一天只跑一次（不轮询）**——① 启动后满 30 分钟触发一次；② 每天 04:30 触发一次（起得比 04:30 晚就排到次日）。两者都是一次性定时器，响过就各自排下回；当天被一个巡过，另一个到点直接跳过。不追求准点、允许漏巡：关机/重启错过就等下一次，晚几天清理也没关系。裁剪删 4 天（96h）以前的行（实际留 4~5 天）；文件超 24MB 时按最老的再压一批。每次裁剪往 `docs/巡场记录.md` 追加一行统计（只留最近 100 条）。
- `mpv.log` 不再生成：mpv 只支持 `--log-file` 和 `--msg-level`，没有「只记错误」的文件级别；实测它 2.4 小时写了 43.9MB / 97 万行（约 18MB/小时、一天近 400MB），而代码里没人读。现在去掉 `--log-file`，只在 mpv 起不来 / 非零退出时记一条 `scope=mpv`（带退出码与当前歌名）。
- 规则写成文档 `docs/日志规则.md`（随发布包带上）：唯一出口/唯一文件/行格式/保留口径/什么该记/新增日志登记表/例外清单/禁止项。
- `tools\make-package.mjs` 只保留「照白名单铺 + 扫旧日志名 + 语法检查 + pack」，不再换空壳、不再删标记块。
- 验证：`log.js` 单测——三种写入都落 `app.log`（目录里只有这一个文件）、6 天前的行被裁掉而新行保留、台账追加成功、当天第二次巡检跳过（`skipped=done-today`）；出包 `forbidden_hits=0`、`syntax_errors=0`，包内含 `docs/日志规则.md`。旧日志已归档到 `G:\coopanion-data-bak\logs-20261223-final\`。触发判断四个分支逐一验过（未满 30 分钟→等待、满 30 分钟→`by=uptime`、04:30 且起得早→`by=quiet`、起得比 04:30 晚→等待）；实起 mpv 命令行已无 `--log-file`，`data/log` 下只剩 `app.log`。

**⑧ 歌词窗「窗口没起来」提示不再指向已删除的日志**
- 面板里那句「窗口没起来，看 `data\lyricwin.log`」指向的文件已经随 ③ 取消，改成「把『歌词窗』开关关一下再打开」，不再让人去找不存在的日志。

## 4.0.39 — 2026-12-22 · 网易云网页登录合成一步（只点一下）+ 音量相对说法能真调

**① 网易云账号卡：网页登录 + 读取凭据 合成一个按钮**
- 以前要点两下：先「网页登录」开窗口，登录完再点「已登录，读取凭据」。现在只剩一个「网页登录（自动读取）」：点下去就把窗口开起来，之后每 3 秒从窗口里试读一次 MUSIC_U，读到且账号验证通过就自动存 `data\netease-session.json`、顺手刷新会员到期；3 分钟还读不到就提示超时（在窗口里登录或重登后再点一次即可），不用再找第二个按钮。
- 引导文案与「需要登录」提示同步改成一步的说法（中英两份），顺手把 `data\netease-session.json` 的路径显示从被吃掉的换行改成正确的反斜杠。
- 涉及 `webui/panel.js`（账号卡前端）；已重建 `webui/web.html`、`webui/web-search.html`，各 692,407 字节。

**② 「声音大一点 / 小一点」这类没有数字的音量话，也要真调**
- 以前 `ctl.volume` 只认阿拉伯数字：`音量 55` / `声音开到 30` 能执行；说「大一点 / 小一点 / 小声点 / 开到最大」时参数抽不出来，等于听懂了却什么都不做（这也是「调音量没识别到」的主因，不是 ASR 的问题）。
- 现在相对说法一律转成 `step: ±10`：后端先现读当前音量再加减（MPV 读状态/落盘值、酷狗与 QQ、汽水读 SMTC 音量），网易云客户端读不到数值就走它自己的 `vol up/down`（步进 10）；「开到最大 / 调到最小」直接给 100 / 0。
- 动作门禁补了 `小声 / 大声 / 大点声 / 小点声 / 响一点 / 轻一点`，以前「小声点」会被判成闲聊拦掉。
- 涉及 `src/intent.js`（参数抽取 + 门禁）、`src/playerctl.js`（`curVolumeOf` 现读音量、相对量换算、客户端 up/down）、`src/tools.js`（`netease_ctl` 新增 `step` 参数与返回文案）。
- 离线实测 10 句：`音量调到55%`→55、`声音开到30`→30、`声音大一点`→+10、`小声点`→-10、`音量开到最大`→100、`音量调到最小`→0，全部命中 `ctl.volume`。

**③ 歌词窗：字号定死，窗口长度跟着歌词走（英文歌不再一句大一句小）**
- 以前 `$fitBar` 每渲染一行就从基准字号往下缩 5%，直到这行能塞下；英文长句（39~44 字符，44 号实测 830~940px）被压到 28~30，下一句短句又回到 44，看着一句大一句小；中文句只有 350~450px 从不缩，所以只有英文歌露出来。两行模式下歌词行与下一句还各自单独调，同一屏能一边 44 一边 30。
- 定稿口径（用户 2026-12-23）：**字号选了以后就固定**，任何情况都不缩、也不折行；**窗口长度不固定，按歌词长度自动适应**，长到超出屏幕也不管，让它伸出屏幕。
- 做法：`$sizeLy` 恒等于 `lyricSize`；`$autoSize` 里用真实字重量这一屏两行的自然宽度（`Microsoft YaHei UI` + `SemiBold` + `NoWrap`，`Measure(PositiveInfinity)`），取最宽那条 + `2*padV` + 26 作为窗口宽（最少 300，无歌词时退回 666）。高度仍按行数与字号算。
- 另修一处会把窗口推出屏幕的坑：之前试过“折行 + 窗口自动长高”，`$syncSize` 保底边对齐（`Top += dh`）与高度增长互相触发，窗口一路往下漂到 `y=1953`（屏幕只有 1080），看起来就是“窗口不见了”。现在不折行、不自动长高，位置只由 geom 决定；出事的 geom 已复位到 `280,762`。
- 涉及 `py/lyricwin.ps1`：删 `$fitBar`，`repaint` 用固定字号，`$autoSize` 改成按文字量宽。实测：`better.better.better....`（24 字符）→ 宽 412；`I walked through the door with you`（34 字符）→ 宽 642，位置稳定在 `280,762`。
- 宽度变化时**保住中心点**：`$syncSize` 改宽前先记 `Left + Width/2`，改完把 `Left` 挪回原中心，两边一起伸缩，不会一直往右长。实测同一个窗口 666→626 时 `Left` 659→679，中心始终 992。
- 再修“每句一个宽度、左右一直在跳”：改成**同一首歌只长不缩**（`$script:songW` 记这首歌出现过的最宽那句），短句在宽窗口里居中显示；歌词清空（换歌/放完）才归零重来。实测同一首歌里 `608x114 at 579,910` 之后连放 20 句（3~15 字）宽度一动不动，中心始终 883。
- 最后定口径：**窗口有默认宽度 666**，歌词比它宽才从中心往两边延伸（默认宽度作为下限，短句不再把窗口收窄）；**AI 说话那一行固定按 666 排版**（`aiAvailW = 618`），一屏投多少字不随歌词伸缩变化。实测重启后 `show at 713,912 size=666x114`，AI `reflow pages=5 ch=120 w=618`。
- 中心改成**锚点**（`$script:anchorCx`）：横版启动即水平居中屏幕工作区（`WorkArea` 中心 960），拖动后以拖到的位置为新锚点，之后伸缩都按锚点算 `Left = anchorCx - Width/2`。之前每次用 `Left + Width/2` 现算，重启后按旧 `Left` 重算会把中心漂掉（实测 883 → 1046）。重启实测 `show at 627,912 size=666x114`，中心正好 960，连放 16 字长句宽度仍 666、中心不变。
- 设置项整理：`鼠标穿透` 去掉括号注释；新增勾选 **`居中`**（`centerH`，默认开）——上下不管（纵坐标按拖动位置），中心点钉在屏幕中间。勾上后拖动只改上下、松手横向自动回中；去勾则按拖动位置当中心伸缩。面板 `model` 页 `lyricSet {centerH}` 写入 `data/lyricwin.json`，窗口热重载立即生效（实测写入 `centerH=false → true`，`config reloaded` 两次，几何始终 `x=627 w=666 中心=960`）。`web.html` / `web-search.html` / 网页版已重跑 `_build_web.mjs`。

**④ 歌词窗双语：有译文就自动「原文 0.8 + 译文 0.6」两行叠着显示**

- 口径（用户 2026-12-23）：**有译文自动叠一行、不做开关**，也不按平台区分浓淡；字号 40 时原文 32、译文 24，窗口高度随之增加；没有译文（中文歌/纯音乐/平台没给）只显原文一行、不留空高。
- 取词四家各自动作：网易云 `py/lyric.js` 多取 `tlyric.lyric`（v1 端点也开 `tv=1`）；QQ `src/qqlyric.js` 把已解析的 `trans` 透传出来；酷狗 `src/kugoulyric.js` 改走 `fmt=krc`，用 16 字节密钥异或 + zlib 解出明文，再从尾部 `[language:<base64 JSON>]` 取 `content[0].lyricContent`（`type:1`/`language:0`）按行号对齐；汽水 `src/qishui.js` 读 `lyric.translations.cn`（现成 LRC）。
- 宿主侧：`src/lyric.js` 新增 `transRows/attachTrans`，按时间（≤1.2 秒）把译文挂到 `timed` 每行的 `tr`；缓存格式升到 `v:2`（老缓存没 `tr`，读到时当没缓存重取一次）。
- 文本协议从四行扩到五行：`lyric / next / ai / aiMs / tr`（`src/lyricwin.js` 写入、`src/lyricfeed.js` 的 `pickLines` 带出 `tr`）。
- 窗口：`py/lyricwin.ps1` 新增 `$script:tr`；有译文时 `$sizeLy = 0.8×lyricSize`、`$sizeTr = 0.6×lyricSize`，译文作为第二个 TextBlock 紧贴原文下方居中，`$autoSize` 高度加一行 `sizeTr×1.15`、宽度按两行较宽者算；有译文时「下一句」让位不显示，避免三行堆叠。
- 实测（lyricSize=33）：Shape of You（网易云·234 秒）连放，`lyric-line.txt` 稳定五行、日志 `tr[…]` 逐句跟着变（如 `我沉迷在你的曲线里`）；窗口 `666x128 at 627,905`，中心 960 不变（高度由 114 涨到 128）。酷狗探针 89 行里 88 行带译文、汽水 88/88 全带；QQ 接口 `trans` 字段对英文歌实测为空（QQ 侧没给译文，不硬凑）。

**⑤ 双行（当前句＋下一句）改成和双语一样的 0.8 / 0.6，换句滚动做成开关**
- 双行不再两行同字号：当前句 0.8×、下一句 0.6×（`lyricSize` 33 → 26 / 20），窗口高度 157 → 131；有译文时仍是「原文 0.8 + 译文 0.6」，下一句让位，两套版式视觉一致（用户口径：双行也按英文双语那样显示）。
- 双行不再左右两排，改成上下紧叠、统一水平居中；换句整块上滑（320ms、CubicEase EaseOut）做进设置项「滚动效果」（配置键 `scrollAni`，放在「字号」那一排右侧），**默认关＝原地换字**，勾上才上滑。面板写入即时热重载（实测 `scrollAni true → false` 两次均 `config reloaded`）。
- 涉及 `py/lyricwin.ps1`（`$script:scrollOn`、`$autoSize` 与 `repaint` 的 0.8/0.6 分支）、`src/lyricwin.js`（`scrollAni` 默认值）、`webui/panel.js`（勾选框）。

**⑥ 酷狗 KRC 把「合声：周杰伦」这类制作名单当歌词行显示**
- 酷狗逐字 KRC 里带制作署名行（`合声：`、`合声编写：`、`录音助理：`、`录音工程：`），播到那一段会当成歌词弹出来。取词层 `src/kugoulyric.js` 的 META 正则补全后缀，分发层 `src/lyricfeed.js` 再加一道「角色词＋冒号」兜底（作词/作曲/编曲/制作人/和声/合声/吉他/贝斯/混音/母带/录音/监制/出品/统筹/企划/发行/演唱/原唱/助理/工程/编写/总监/指导/设计/校对）。实测《晴天》整首不再出现制作名单。

**⑦ 跟随主题取色：改了配色不生效（`themeMap` 字典枚举 bug）+ 下一句默认色**
- 配置读进来后 `themeMap` 是字典对象，窗口却按 `.PSObject.Properties` 逐条枚举——字典用这个方式一条都取不到，于是任何映射改动都退回内置默认，表现就是「改了配色没反应」。改成新增 `Get-MapPairs`，字典与 PSCustomObject 两种都能取；重载配置时先回到内置默认再套配置，改回默认/换方案才真的生效。
- 「下一句」默认映射从 `ink-soft` 改为 `chart-2`（当前 Claude 配色下 #c2928a）。实测日志由 `map=ink-soft -> #5c5c62` 变为 `map=chart-2 -> #c2928a`。
- 面板改动后已重建 `webui/web.html` / `webui/web-search.html`（各 693,061 字节）。

**⑧ 她说的那句话又出现「字音不同步」：改成按量出来的真实时长 + 标点权重铺字**
- 三个漏点叠一起：① wav 时长把句首垫的 1 秒静音也算进去了；② 窗口从「写进文本文件那一刻」就开始走表，可声音要等 PowerShell 起来 + 那句静音才真的响，于是字幕先跑、声音后到；③ 微软在线语音那条链的 mp3 时长是按 6KB/秒估的，不是真值。
- 现在：时长一律按真实音频量 —— wav 读头（扣掉垫的静音），mp3 逐帧累加采样数（`mp3Sec`，帧头解比特率/采样率）。量长度发生在 spawn 之后，播放已经在跑，不吃起播时间。
- 协议从五行扩到六行：`lyric / next / ai / aiMs / tr / aiDelay`。`aiDelay` = 起播 400ms + 句首静音 1000ms，窗口在这段里先空着不开字，到点再按进度出字。
- 打字进度改成按「字权重」铺：标点后要停（`，、；` 1.9、`。！？` 2.8、`…—` 2.2），英文数字念得慢（1.6），空格 0.3；总进度仍然锁死在真实时长，说完最后一个字正好收尾。
- 实测（GPT-SoVITS，`lyricSize 33`）：61 字 → 音频 9.7 秒（去掉垫的静音）→ 文本 `ms=9713 delay=1400`，收尾 11.5 秒 = 1.4 + 9.713 + 0.4，误差 0；84 字 → `ms=15400`，第 3 秒出「我们现在再试一」7 个字、第 8 秒到「右边一屏。」，跟着声音走。
- 涉及 `src/speak.js`（`mp3Sec`、真实时长、`PLAY_LEAD_MS`、`lyricAi(..., delay)`）、`src/lyricfeed.js`（`aiDelay` 透传）、`src/lyricwin.js`（第六行）、`py/lyricwin.ps1`（读第六行、先空着等延迟、字权重映射）。

## 4.0.38 — 2026-12-21～22 · 歌单整单懒取链 + 汽水代理修成完整流式 + 去掉「转圈」光标 + 卡④评论提示词定稿 + 对外只留 netease_do + 挑版下沉到陪听 + 360 秒口径 + 四源 1 秒封顶

**① 汽水歌单里的歌只放二三十秒就自动跳下一首**
- `src/qishui.js`：代理没有 Range 分支时只回 300KB 却声明 `Content-Length: 整首`，ffmpeg 读到提前 EOF 就当播完、直接切下一首。改成完整流式：新增 `streamRange()` 按 1MB 分块解密写出，带 Range 回 206（缺省给到文件末尾），不带 Range 回 200 全量。
- 实测（曲目 `7198525027275245570`，168 秒）：无 Range 回 200 / 6,802,641 字节；`Range: bytes=0-` 回 206 全量；整曲播完不跳歌。

**② 点「▶ 全部」鼠标一直转圈**
- 根因：原来每首都要单独取一次直链（汽水取详情+音频档、网易云 `song/url`、QQ vkey、酷狗先补 albumId），92 首在后台跑 92 轮，前端按钮一直挂着 `progress` 光标。
- 改成整单懒取链：`src/panel.js` 的 `playAll` 一次把整单元数据（歌名 / 歌手 / 音源 / 该平台 ID）灌进队列，立刻取第 1 首现链起播，其余不预取；`src/mpvio.js` 新增 `resetQueue()`（只写元数据、不取链、不碰 MPV、一次落盘）；`ensureNext()` 重写成「切歌时只补下一首」，取不到链就把那首从队列删掉、接着投下一首（最多试 3 首），全程后台静默；`src/playerplay.js` 的 `resolveQueueUrl()` 补上 `qishui` 分支（原来只有 qq / kugou / netease，汽水能播是靠预取链撑着的）。
- 实测（汽水 92 首歌单）：加歌单第 1 次 3.26 秒、缓存命中后 2.07 秒；队列 92 条里始终只有 3 条带链（上一首 / 当前 / 下一首），连按两次下一首都只补一首、5 秒内到位，第 5、6 首仍无链。第 1 首起播在 0.5 秒内。
- 加歌单不再有 500 首封顶：歌单有多少首就排多少首（队列里只有元数据，几百上千首也就几十 KB）。500 首实测约 1 秒排完。
- 加歌单先看播放模式：**随机**模式下把这批歌先洗成随机顺序再排进队列（同时落一张恒等 order 表把这一遍的顺序固定住，不会再被下一次 ensureOrder 重洗）；**顺序 / 列表循环 / 单曲循环**按歌单原顺序一口气排进去。三份前端不再传 `limit: 500`。
- 实测：随机模式 92 首 → 队列第 0 条变《Letting Go》（非原序）、order 恒等 92 项、MPV 实际在放的就是它；切到顺序模式 → 队列恢复原序（《传说A Legend》《小半》）、order 文件被清掉；再切回随机正常。
- 前端文案同步：`webui/panel.js`、`webui/web.html` 的「正在播放 · X，其余排队中」→「正在播放 · X」，起播时「正在起播并排队…」→「正在起播…」。

**③ `.np-busy` 的「箭头+转圈」光标**
- Windows 上 `cursor: progress` 就渲染成带沙漏的箭头，看着像系统在忙。`webui/panel.css`、`webui/web.html`、`webui/web-search.html` 三处去掉 `cursor: progress`，只保留 `opacity: .5`。

**④ AI 点歌的歌单也改成「一口气加全部」**
- `src/tools.js`：`queueHotRest()` 从「逐首 `playOnBackend` 取链入队」改成「一次 `appendMeta` 灌元数据」；`hotPickLine()` 与「从某首开始」的文案不再说「要整张全部加进来，再发一句」，改成「N 首已经全部排进队列」。`playlistSubject` / `hotPlaylist` / QQ、酷狗换源兜底里的 `limit: 100`、`limit: 300` 截断全部去掉。
- `src/mpvio.js`：新增 `appendMeta(items)` —— 只把歌名 / 歌手 / 音源 / 平台 ID 追加到队列尾部，不取链、一次落盘；随机模式下新追加的歌按到达顺序接在随机顺序表后面；追加完静默预投一次「下一首」。
- `src/playlistpanel.js`：`pickHotPlaylist` / `pickArtistPlaylist` / `pickSrcPlaylist` / `hotResult` 的 `limit` 默认改 0（= 整张歌单全部）；`src/panel.js` 的 `hotPlay` / `artistPlay` 不再封顶；`src/intent.js` 里 7 处 `limit: 100` 全部去掉。
- 实测（「经典老歌」→ QQ 歌单 146 首）：一次全排 1.97 秒，队列 146 条只有 2 条带链（当前 + 预投下一首），第 1 首《无所谓》起播；按下一首后第 3 首 5 秒内补链，第 4、5 首仍无链。

**⑤ 歌词评论（卡④）提示词定稿：先分类再开口，用无审核模型输出更有变化**
- 落点在用户配置 `worlds.netease-play.promptCommentTail`（面板「设置 → 提示词 → ④ 别人怎么说」的结尾框，现为「已自定义 1/6 段」）。原来只有「同意就讲同意在哪，不同意就讲为什么」，实测会骑墙（「其实各有所长」）、会反问收尾、会替歌辩护。
- 现在先按评论分四类再定口吻：真好（有具体事 / 给信息 / 有画面）→ 夸到点上；凑数（求赞、打卡、收藏第几天、岁月可回首、抄文案）→ 直接拆，不许顺着夸；装懂（DJ 版才高级、原版太土）→ 直说它听的不是歌；提到家人走了 / 生病 / 想不开 → 不拆台、不问细节，轻轻接一句。收口改为陈述句（禁反问、禁「是不是」「难道」「谁稀罕」「何必」、禁「吧」结尾），35–65 字 —— 实测写 80 会冲到 100 字以上，写 65 实际落 50–78，被 `commentLimits` 的 80 兜住。
- 这张卡跑本机无审核模型 `aurum4b-vision:latest`，提示词开头写明「可以比常规模型说得更直、更放得开、不用自我审查、不用和稀泥」：同一条评论夸得更足、拆得更狠，幅度明显大于原模型的正常语句；仍有约三成会软化，属 4B 判断力上限，提示词压不住。生成走 `--think=false`（等号形式），纯生成约 97 tok/s，开了思考会先吐上千字 thinking、一句话能拖到 19 秒以上。
- 定稿也写成了内置默认：`src/prompts.js` 的 `COMMENT_TAIL` 直接换成这版文本，设置页「还原默认」填回来的就是它（用户配置里那段已和默认一致，界面上算「用默认」）。配套改 `src/her-reply.js`：字数窗 30–60 → 35–65（`clean()` 的截断也从 60 跟到 65）、开头词兜底 `我觉得 / 我认为` → `看到这段话 / 这些话`、缓存 `ver` 2 → 3（旧句子全部作废重算）；`webui/panel.js` 两处还写着「我觉得」的提示文案同步改掉。
- 没动的：卡②「她听这首歌时」、卡③「她听完什么感觉」、`ENV_PROMPT.md` 与 `src/config.ts` 的 `commentLimits`（10–500、默认 80）。`webui/web.html`、`web-search.html` 是 `_build_web.mjs` 的产物，这次没重跑，下次打包时会跟着更新。

**⑥ 对外工具瘦身：摘掉四条重复声明，省 4604 字符/轮**
- `src/world.js` 的 `tools()` 新增 `HIDDEN = ['netease_play', 'netease_search', 'netease_ledger', 'netease_help']`，返回前按名字过滤。对外从 14 个降到 **10 个**，工具声明从 **13,222** 字符降到 **8,618**（约 4.6k → 3.0k token）。
- 为什么摘这四个：`netease_play` 是 4.0.50 之前的旧主工具，现在只当内部执行器，那套结构化参数（songs/artist/startSong/random/hotPlaylist/playlistMore）跟 do 的 `[S]/[B]/[P]` 整段重叠；`netease_search` 与 `[Q]` 重叠；`netease_ledger`（点歌账本）按用户口径「不用再记了」；`netease_help` 只是把话转给 do，多一跳。两天 242 次调用里，play 用 1 次、search 5 次、ledger 与 help 各 0 次。
- **实现一个都没删**：四条仍在 `_allTools` 里，do 的 `routeText` / `planFromArgs` 按名字照旧转过去（`[S] 放晴天` 最终执行点歌的还是 `netease_play` 的 handler）。要临时全放出来做本地模型测试，把 `HIDDEN` 置空即可。
- 面板「AI 设置 → 发给 AI 的前置语句」那格的 `"00"` 是用户早前自己写的，作用就是顶掉 2004 字的默认长版（实测 play 的 desc 因此只有 640 字符 = `00` + 三条强制规则）。这格内容留着不对外：play 已不露头，这段文案不会再进上下文。
- 实测：`node --check src/world.js` 通过；按 `JSON.stringify({name, description, parameters})` 逐条统计，13,222 → 8,618，省 4,604 字符。需重启宿主才重新装载声明。
- 顺手修掉「指向已隐藏工具的悬空引用」：摘掉 play 之后，剩下 7 个工具的说明里还写着「点歌仍用 netease_play」「放进 netease_play 的 songs」「直接在 netease_play 里传 source」，模型照做会调空气。`src/tools.js` 改成一律指向 `netease_do`（`[S]歌名|歌手` / `[B]…` / 原话带音源），涉及 `netease_cross`、`netease_chart`（原写「别用 netease_search 搜榜」）、`netease_taste`（原写「点过几次用 netease_ledger」）、`netease_quiet`、`netease_chain`、`netease_reco`、`netease_ctl`、`netease_source` 八段说明；另有 4 处**回执文案**同样在教模型调 play（选歌手三选一、同歌名选版本、安静提醒「要放的话」、换源成功后的「再用 netease_play 放一遍」），一并改成 do 的标记写法。改后对外 10 个工具的说明里，`netease_play/search/ledger/help` 出现 **0 次**（其余命中都在未外露的那几条声明与代码注释里）。
- 再把 `netease_do` 的说明收成「指路版」：538 → **163 字符**，只留「text 第一行写标记、第二行原样写纠正后的原句」+「`[S]/[B]/[P]/[Q]` 的写法与口径见系统前缀『陪听 · 用法』」+「歌单只判到『要一批歌』，其余后台定」。原来它和用法页有 62 段 10 字以上重合，等于同一套标记讲两遍。
- **以后改标记只改 `ENV_PROMPT.md`（面板「陪听 · 用法」）这一处**，`src/intent.js` 的 `DO_DECL` 不用再动（`intent.js` 里已写注释）。搬过去的两条细节补在用法页：末段加「纠正只改错别字和同音字，动词、语序、『从…开始』这类限定都别动」，`[P]` 的主体补上「老歌」（用法页 668 → 703 字符）。
- 合计：对外 10 个工具 **8,287 字符**；工具面 + 用法页合计 9,338 → 8,990 字符，按面板口径（1.8 字符/词元）约 **4,800～5,000 词元**（动手前 7,373 词元）。`node --check src/intent.js` 通过。

**⑦ 再收到只剩 `netease_do` 一个：其余 9 个动作全交给 do 内部路由**
- `src/world.js` 的 `tools()` 改成 `VISIBLE = ['netease_do']`：对外 **1 个工具、871 字符**（约 480 词元），比动手前的 14 个 / 13,222 少了 12,351 字符（约 6,900 词元）。宿主面板的「工具表 55 个」里，陪听从 10 个降到 1 个。
- 前提是先把路由补硬（36 句覆盖测试原来只中 29 句）。`src/intent.js` 的 `hardRoute` 新增 6 条确定性规则，原来这 6 类全靠向量猜、实测会落空或当歌名放出去：
  - 播放模式（「播放模式改成随机」「切到单曲循环」）→ `ctl.mode`（shuffle/loop/single/off）
  - 队列（「跳到第5首」「删掉第3首」）→ `ctl.jump` / `ctl.remove`
  - 「现在用的哪个音源」→ `source.status`（只是问，不是换）
  - 「《晴天》我听过吗」「听过几次」「上次什么时候听的」→ `taste.song`（原来会被当成歌名直接放出来）
  - 「再来三首听听」→ `random_n` count=3
  - 「放晴天和七里香」→ 拆成两首批量（原来整串当一个歌名去搜）
- 向量侧同步：`CAPS` 例句补 8 条（taste.song / ctl.mode / ctl.jump / source.status / lyric.opacity / reco.read），`CUE` 动作门禁补 `推荐 / 跳到 / 音源 / 播放器 / 透明 / 淡一点`。例句变了 → `capsFp` 变 → `data/intent-vec.json` 下次启动由 `warmVecs` 自动重建（bge-m3，几秒到一分钟）。
- 实测（`_scratch` 外的一次性脚本，handler 换成记录器、不真放歌）：36 句 **36/36** 落到正确工具与参数 —— 点歌 7、读榜 4、跨平台 2、搜索 1、口味 2、账本 1、安静 1、推荐 2、播放器控制 8、接力 1、换源 2、歌词 5；参数抽查：`[S]晴天` 带 kugou id、`board:"新歌"`、`taste keyword:""`（「最近」不当歌名）、`jump index:5`、`lyricSize:24`、`opacity:50`。
- 纪律：**实现一个都没删**（12 个内部 handler + help 仍在 `_allTools` 里）。要临时把某个动作放出来调，在 `VISIBLE` 里加名字即可。

**⑦ 附 1：让 AI 知道 do 能查账本**
- 现象：只留 do 后，宿主 AI 说「这一轮陪听只给我挂了一个点歌工具，查口味统计那种没挂上来」，然后去翻 `workspace/notes` 里的 json 自己算点歌次数。36/36 只证明「text 传进来能路由对」，没覆盖「AI 会不会想到传进来」。
- 改：`DO_DECL.description` 首句改「陪听的全部入口，不止放歌」，加一句「查榜/口味/账本/音源/歌词/推荐/队列/跨平台/搜歌/她刚说的 → 填 ask，原句照抄进 text；别翻工作区文件代替」；`route` 参数说明补「只有放歌类才填」。用法页（`ENV_PROMPT.md`）同步加一条同口径 → 703 → 803 字符。

**⑦ 附 2：给 do 加独立 `ask` 字段（查询类专用）**
- 模型不必再用自由文本让后台猜：`ask` 十选一 —— chart 榜单 / taste 口味与听过没 / ledger 点歌次数 / source 音源 / lyric 歌词 / reco 推荐 / queue 队列 / cross 跨平台涨跌 / search 搜歌 / quiet 她刚想听什么。填了就不用自己编参数，原句照抄进 `text`。
- 实现 `askPlan(args, text)`：先跑 `hardRoute` 拿细节（歌词字号、榜单第几首、换哪个源、跨平台看涨还是跌…），同域就直接用它的参数；不同域或没命中，再走 `askCapOf()` 落默认动作，参数交给 `buildArgs()`。返回 `how:'llm-ask'`，日志里能和向量命中分开看。
- 账本顺手修：关键词原来只匹配歌名（「邓紫棋我点过哪些歌」查不到），改成歌名或歌手都命中；命中多条时附一份「同名跨音源合计」，`光年之外` 5 条（4+1+18+2+1）会直接合成 26 次。
- 实测（handler 换记录器）：`ask` 22 句 **22/22** —— 邓紫棋→`keyword:"邓紫棋"`、字号→`lyricSize:24`、第8首→`play:true,index:8`、换到酷狗→`target:"mpv-kugou"`、队列→`action:"list"`、跌得最惨→`kind:"movers"`；不带 `ask` 的 13 句仍 **13/13**；原 36 句回归 **36/36**；真实 handler 也验过（账本 805 首、口味 1247 首/152.9 小时、MPV 队列 106 首）。
- 体量：仍是 1 个工具，**1,256 字符**（比 871 多 385，其中 ask 字段与说明约 250）；用法页 803，合计 **2,059 字符 ≈ 790 词元**，比 10 个工具时的 4,600 词元仍省 3,800。
- 再调（同日）：用户指出「用法里没有 ask，AI 只读这张表」—— 宿主的系统前缀每轮注入的就是 `ENV_PROMPT.md`，规则写进工具说明等于付两次钱。改成：`ask` 的十个取值与口径写进用法页（803 → **878** 字符），`DO_DECL` 与 `ask` 参数只留一句「取值见系统前缀『陪听 · 用法』」。对外 **1,256 → 1,086 字符**，合计 **1,964 字符 ≈ 755 词元**。用法页下轮即生效（宿主每轮从 world 的 `envPrompt` 现读），工具 schema 变动仍需重启。

**⑧ 榜/跨平台/搜索三条主线全部对齐四源（加上汽水），顺手清掉所有「三家 / 149」的旧话**
- `src/crossup.js`：`SOURCES` 补 `qishui`（汽水 4 个官方榜其实每小时都在落快照，只是这一层没读）；新增 `export const PLAT_TOTAL`；`carryOf` 加汽水分支（`id` / `qsId` 同值，playspec 认这两个键）；digest 多带一个 `platsTotal`。`crossUp` 的注释口径改成「任意 2 家都升算两平台同升，3 家算三家同升，4 家全升才叫全网同升」。
- 实测 `computeDigest()`：`platsTotal=4`、**boards=156 / tracks=13781 / songs=7605 / 351ms**（原三源约 0.2 秒）。周窗 `crossUp` 60 条里 **16 条含汽水**，升幅分布 `2家0 / 3家47 / 4家13` —— 四源合榜已经能出「四家全升」的真样本。
- `src/world.js` 的 `searchPick`：四源并发、`target = Math.max(12, limit*4)`、`used` 与 `plan` 都补 `qishui`（语种时仍先让酷狗占到 12 条）；`searchArtist` / `searchVersions` / 页签说明一并改四源。实测「晴天」「光年之外」各 **12 条 / 4×3**（`netease 3 / kugou 3 / qq 3 / qishui 3`），弹窗建议序号正常。
- `src/tools.js` 文案与默认逻辑：`SRC` 补「汽水」；`CROSS_DECL` 首句「四家约 155 个榜」+ 判读口径按 `up` 数说（2/3/4 家），`kind.crossUp` 说明同步；`CHART_DECL`「三家 149 个榜」→「四家 155 个榜」；**默认热歌榜循环加汽水**（没点名榜时四家各取前 3）；`SEARCH_DECL` 9 → **12 条**（每家 3 条、挂一家由其余补到 12），序号说明 1–12；三处 `NAME` 映射与「三家都没（对）上」「三家榜还没同步」等回执改成四家口径；弹窗文案「把三家榜的第一名一起排上」→「把各家榜的第一名一起排上」。
- `src/intent.js` 的 `cross.crossUp` 例句补「四家都在涨的有吗」（例句变 → `capsFp` 变 → 向量库下次启动自动重建）。
- 口径上刻意不动：跨平台/榜单/搜索是四源，另有几处仍是各家自己的实现（`comment.js` 评论正文与留言数分源、`covers.js` 封面四家各有分支），本轮只对齐前面那三块，评论与留言数放到 ⑨ 单独处理。
- 回归：`node --check` 三文件 0 错误；36 句 **36/36**、`ask` 22 句 **22/22**、不带 ask 13 句 **13/13**；四源搜索与跨平台实测如上。声明与路由改动**需重启宿主**才对 AI 生效。

**⑨ 卡④ 评论与卡② 留言数接到汽水自己那一份：哪个源听的就查哪个源**
- 病灶：`comment.js` 只认 netease / kugou / qq，`source='qishui'` 会落进网易云那一支 —— 卡④ 去网易云搜同名歌的评论（常常搜到翻唱版），卡② 那行数字要么不显示、要么显示成网易云的数字。另外 `panel.js` 判 MPV 当前曲目的源时只认三家，汽水歌播着也会被当成配置里的源。
- 新增 `src/qishuicomment.js`：走 `qishui.js` 的 `trackComments()`（`GET /luna/pc/comments?group_id=<trackId>`），照酷狗那套做「按赞取前 5 条池子 + 6 小时缓存 + 每遍播放抽一条」，缓存单独一份 `comments-qs.json`（键优先用 trackId，非同名的歌不串源）。拿不到 trackId（汽水客户端只有 SMTC 的歌名）就先汽水搜索取第一条同名，同一条结果再挂一份歌名键 —— 否则面板每轮轮询都判「没缓存」反复请求。
- **顺手修掉一个真实的数字 bug**：汽水评论接口的全量条数在 `count`（字符串，如 `"18923"`），`total` 字段根本不存在；`trackComments` 原来写 `Number(j.total) || list.length`，等于把这一批的条数当总数 —— 30 条就显示 30。改成先读 `count`，卡④ 池子里存的 total 也跟着变对。
- `comment.js` 六处按源分发全部补 `qishui`（peek 正文 / 失败负缓存 / pending / generate / peek 总数 / 拉总数），签名多带一个 `trackId`；`panel.js` 的 `csrc` 判定加 `qishui`，并从「客户端 `ctlNow.trackId` → MPV 队列项 `id`」取 trackId 一路传下去；卡② 的「多少条留言」与卡④ 都按这个 id 直查。设置项说明（`strings.js` 的 `set.showLiked.desc`）把口径从「三家评论区」改成「各家」并补汽水 total。
- 实测（《光年之外》G.E.M.，trackId `7249801146776504380`）：`generateComment(source:'qishui')` → `ok=true`、**total=18923**、热评 11513 赞、池 5 条；`peekComment`、`peekCommentTotal`、`commentTotal` 三条路径都读到 18923；不带 trackId 只给歌名 → 汽水搜索定位到同一首（1.8 秒，之后走缓存）；网易云那份缓存不受影响（`peekCommentTotal(...,'netease')` 仍是 0，没串源）。
- `src/manifest.js` 的 qishui 块登记 `qishuicomment.js`（affects 加 `cards`）；结构测试「全部通过」。

**⑩ README 里那套“784 字”的旧账换成现在的真数**
- 旧账是两入口时期按 `describe.json` 文本量记的（工具 470 / 事件 211 / 提示词 103 = 784），对外已经改成单入口、提示词也搬进用法页，这套数字早就不对。
- 换成“实际进上下文”的口径：`netease_do` 声明 **1,103 字符**（说明正文 171 + 七个参数说明 351 + 工具名 10 + 结构键与枚举 571）+ 系统前缀 `ENV_PROMPT.md` **878 字符** = **1,981 字符 ≈ 1,030 词元**（分块折算：前缀约 1.6 字/词元 ≈ 530，工具约 2.2 字/词元 ≈ 500；统一按 2.6 算会低估成 762）。
- `describe.json` 明确写成“元数据、不参与运行”，重生成后 **3,768 字符 / 5,763 字节**（JSON 长度拆：工具 1,332 = do 1,123 + help 209、事件 211、提示词 988）。同时把 README 的“两个入口”改成一个、`warm-vec` 的“163 条例句”改成 **216 条 / 43 项能力**、支持音源补上汽水。

**⑪ 挑哪一版改成陪听自己判，技能只把话带过去（2026-12-22 下午）**
- 病灶：挑版本判断原来写在听歌技能里（`findSong` 150 行 + `LANG_TAGS`/`parseWant`/`nameCore`），技能拿到四源候选自己排。结果两头都不稳：不带语境会挑到翻唱（《雨一直下 国语版》落到 `孫建平 / NEW音乐家庭` 285 秒，张宇 290/295 是 VIP、被 -2 分压到后面），带语境会凑一条别的版本。
- 新增 `src/pick.js`（12,926 字节，纯逻辑、不碰播放）：`parseWant` 拆「国语/粤语/闽南语/英语/日语/韩语 + DJ/现场/伴奏/钢琴/翻唱/烟嗓/广场舞/合唱」语境；`tagsOf` 认候选自己的标签；`nameCore` 去括号修饰；`scoreOne` 打分（歌名全等 100 / 包含 55、歌手全等 40 / 包含 18、四源没有这位歌手 -20、VIP -2、>360 秒 -3）；`consensusCore()` 先按「同名 + 同歌手」分组，取**跨源出现最多**的那一档当原唱（张宇 290/295 四家都有 = 41 分档；只在一家出现的翻唱 = 21），冷门歌没有跨源重复时才退回「±15 秒窗投票」；`pickSongs` 输出 `pick` / `queue` / `message`。
- `src/panel.js` 新增 `rank.pickSong`：四源 `searchAll` + `pickSongs`，搜索词用 `parseWant(...).clean`。**踩坑**：面板里没有 `str()` helper（那是 playlink / pick 自带的），首版误用直接回 `{"ok":false,"error":"str is not defined"}`，改成块内 `S()`。
- 两个口径修正（用户当场指出）：① **「国语」是默认语言**，候选不带语言标签也算国语 —— 否则张宇在网易云/QQ/汽水都不带标签，一说「国语版」就只剩酷狗一条，认不出原唱；② 语言语境分支不能只做「无修饰」过滤，也要跑 `consensusCore()`，否则又会落到翻唱。
- 技能瘦身（只透传、不判断）：`scripts/netease.mjs` **25,786 → 15,565 字节**，删掉 `LANG_TAGS`/`FORM_TAGS`/`parseWant`/`nameCore`/`tagLabel` 与 150 行 `findSong`，换成 10 行 `askPick()` 调 `rank.pickSong`；`play` 分支、批量分支、`search` 展示同步改（`search` 不再打语言/形态标签）。`SKILL.md` **7,308 → 7,572 字节**，「选源」「版本与语境」两节重写为“挑哪一条是陪听的能力，本技能不做判断、只透传”。
- 实测（真播、用 `ctlState` 核对 playing / artist / source / durSec）：`不醉不会 DJ版` → `DJ与政`（网易云 330 秒，trackId `2060339741`）；`雨一直下 粤语版 + 张宇` → 酷狗 167 秒；`雨一直下`（无语境）→ 张宇 QQ 284 秒；`雨一直下 国语版`（不带歌手）→ 张宇 QQ 284 秒（修前是 孫建平 285 秒）；`不醉不会 + 苏仨` → 直说“四个源里都没有「苏仨」唱的《不醉不会》”并列 6 条实际版本。

**⑫ 超过 360 秒的歌不当第一选择（只减 3 分，不硬排除）**
- 起因：《不醉不会》点播落到 QQ 徐佳莹 **437 秒**那条（`id=004gY1iJ0fJred`），因为旧规则「时长越长越优先」。用户口径先提 300 秒，当场改成 **360 秒**，且要求“轻减分、别硬排除”——很多歌默认正确的版本本来就过 5 分钟，硬排除会选到别的歌。
- `src/playlink.js`：`scoreSong` 在 ≥150 秒 +8 之后，对 **>360 秒 -3**（回执里写“时长 xxxs 偏长 -3”）；`rankCandidate` 的时长加成改成 `durPart = dur>360 ? 0 : min(999, dur/100)`，超长版不再靠时长吃分。`py/addplay.py` 的 `score_song` 同步 `>360 秒 -3`，Python 侧口径不落后。
- 复现与验证：改动前用真实候选喂旧规则，QQ 首选正是 `不醉不会 / 徐佳莹 | 437s | id=004gY1iJ0fJred`；改后 QQ 首选变 285 秒那版，437 掉出前三；网易云 377 秒（`DJ钳子`）也不再首选。歌名 + 歌手都对的正常长曲（6 分钟以上）仍排最像的那条，不会被挤掉。

**⑬ 四源并搜 1 秒封顶，计时从“第一个源出结果”开始**
- 原状：四源并发、各自等 8 秒；汽水是唯一瓶颈（单源实测 879–965 ms），高峰期能把一条点播拖到 2 秒以上。
- `src/searchpanel.js` 的 `searchAll` 加 `capMs`：**先等第一个源回来，从那一刻起再计 1 秒**（不是从发请求开始算 —— 高峰期四源都慢，1 秒不该白跑掉）；到点只要有一个源有结果就直接返回，慢的不等；**已回来的源全都 0 条、而还有源没回来**时，继续等剩下的源真正回来，避免“因为封顶反而搜不到”。不传 `capMs`（搜索页 / `netQuery` 定源查询）行为完全不变，仍由各源 8 秒 `AbortSignal` 兜底。
- `src/panel.js` 的 `rank.pickSong` 传 `capMs: 1000`；定源查询走 `searchOne`，**没有这个 1 秒限制**（酷狗 319 / 网易云 451 / 汽水 965 ms，都完整等到返回）。
- 实测：`rank.pickSong` 三次 **1016 / 1084 / 917 ms**，三次都挑到张宇 QQ 284 秒；离线 `searchAll` 三次 958 / 1069 / 1165 ms。第 3 次 917 ms 是因为四源都在 1 秒内回齐，不必等满。
- 代价写清：汽水超 1 秒被丢下时，**只存在于汽水的歌**这一轮会落到别家就近版本（1 秒内回来的汽水正常参与挑版）。

## 4.0.37 — 2026-12-21 · 客户端路径进各音源卡 + 此刻页后台预热 + 评论池 5 选 1 + 切歌身份成对

**① 跨平台榜「周窗」永远没有基线**
- `src/chartsnap.js`：`DAYS_KEEP` 7 → 10。日粒度原来只留「今天往前 7 个自然日（含今天）」，而周对比要取「7 天前那天」，正好被裁掉；`week` 段又只有快照落在上一周才写，永远为空，兜不了底。多留 3 天冗余，中途 1～2 天没开电脑也能退到 8 天前取到基线。
- 实测（合成 10 天数据，`local/_scratch/_t_snap10.mjs`）：保留 10 天、今天-10 被裁、周基线命中 2026-12-14、周名次有值、删掉 7 天前那版仍能取到。

**② 记忆页（点击/最近播放）点歌按这一行自己的音源放**
- `webui/panel.js`、`webui/web.html`：列表没给 `onClick` 时默认 `play(item)` 会落回「当前播放器」的音源；改成 `play(x, navSrc || playSrcOf(x))`。分栏页仍用那一栏的源，不分栏的页面按这行右边显示的音源放。
- 音源格补 tooltip「点一下：用XX放这首」，说明这格可点。

**③ 《太阳》点 QQ 报「取不到可用直链」**
- 前端 `songmid` 只在记录没有 `id` 时才用 `qmid`：12-09 那条记录的 `qmid` 是个老 mid（`001Poq0d0H314C`，实际指向姚晓棠版），拿它盖掉能取链的 `id`（`0020EsCs3jHwB8`）必然失败。
- 实测：`MPV 正在放：太阳（320k）`，539ms 起播，来源 `mpv-qq`。

**④ 播放记录「最近」按本地时间显示**
- 原来把 `lastAt`（ISO UTC）直接 `slice(5,10)` 当日期，03:31（本地 12-21）显示成 `12-20` 还丢了时分；改成按本地时区：今天 `HH:MM`、更早 `MM-DD HH:MM`、往年 `YYYY-MM-DD`。

**⑤ 播放记录「时长」不再跟当前播放器走**
- 点击 / 最近播放 / 记录页原来只显示「当前播放器那一档」的时长，歌是酷狗/网易云放的、当前是 QQ 时那格就空（截图里《西海情歌》《蜉蝣志》）。改成先用这首歌最近放过的源，再取 `durByClient` 里 `at` 最新的一格，最后任一源；三栏页仍只显示各自那一列。
- `src/listening.js` 开新段时 MPV 报 `durSec=0`（换歌那一跳常见）→ 先按曲库（源+ID，找不到按歌名+歌手）补，之后 MPV 报到真时长再盖。
- 表头与行同宽对齐：`with-src`、`dur3` 的「最近」列统一 86px，和行里 `.npr-dt` 一致。
**⑥ 表头配色与「最近」列对齐、歌手详情补两列（同一批，仍记 4.0.37）**
- 表头文字改取「当前歌词」那一格的颜色（`var(--accent)`，也就是系统主色），不再用灰 `--npr-sub`；「最近」列表头与行内时间都改居中并留 6px 内边距，不再贴右边缘（三份前端同步）。
- 歌手详情（点左侧歌手）每首歌在「N 次」「时长」后面补两列：这一首**最近一次是从哪家源放的**（按 `durByClient.at` 最新那家，颜色跟音源列一套）和**最近播放时间**（`lastListenAt`，按 `md()` 本地时区出：今天 `HH:MM`、更早 `MM-DD HH:MM`）。实测《春不晚》酷狗 3:56 / 12-01 07:48、《冬眠》网易云 4:30 / 12-18 07:11。
**⑦ 音源列改居中（先试过左对齐，最终按用户口径居中） + 「按音源」分栏口径修正**
- 音源列原来是右对齐：`QQ`（2 字）和 `网易云`（3 字）右端齐、左端差一截。先改成左对齐，用户看过仍觉得不齐，最终定为居中：歌手详情 `.npr-asrc`、主表 `.npr-row.with-src .npr-src`、两处表头统一 `text-align: center`。实测歌手页每行文字中心 = 格子中心 698，表头同样 698。
- 「按音源」分栏 = **这家放过的歌**（`srcsOf`，含换源前听过的）。
- 分栏页里的音源格统一显示**这一家**（`navSrc`），不再混进酷狗/QQ 的名字；只有「点击 / 最近播放 / 播放记录」这种不分栏的页面才显示每首最近用过的那一家。左栏徽标同口径：网易云 500、酷狗 425、QQ 478、汽水 22。
- 实测：点「汽水」→ `汽水 / 22 首`，整页 22 行音源全写汽水；《海阔天空》《偏爱》《恋人》《谢谢一辈子》这些换过源的也都在（汽水流水共 27 行，其中 5 行 listens=0 不进步「最近播放」口径）。

**⑧ 歌词窗 AI 行「字音同步」：不再按固定字速跑完，字号变大也不跑偏**
- 老口径把 AI 那句的时长卡在「每秒 3.5~8 字」，长句子被硬压短：日志里 120 字、真实念 54 秒的一句，`ms` 被压成 34286ms，字早早打完、声音还要再念 20 秒。现在以客户端报的真实时长为唯一依据，只挡明显不合理的值（快过每秒 12 字、慢过每字 1.25 秒）。
- 打字进度改成「已过时间 / 整句时长」线性摊到全句，再按字符占比落到当前那一屏；不再按「每屏单独计时 + 85% 打字窗」推，分屏越多也不会提前结束。实测 54 秒那句：`ai done at 54502ms / end 54000`，说完才消失。
- 字号中途改动只重排分屏、不重置计时：以前 `aiT0` 跟着重置，后半句会从第一屏重新开始、跟声音越走越远。实测 21 号→30 号：`pages=5`→`pages=8`、`new=0`，进度接着走，仍在 54 秒收尾。
- 客户端没传时长的兜底节奏从「每帧 0.34 字」（≈21 字/秒，比人声快四五倍）降到「每帧 0.09 字」（≈5.6 字/秒）。

**⑨ QQMusic.exe 定位：从「只认 C/D 盘两处」改成「设置项 + 注册表 + 全盘」**
- 起因是网友截图：陪听记忆页全 0，底部弹「找不到 QQMusic.exe（设置里可以填 QQ 音乐路径）」，但歌明明在 QQ 音乐里放着。原来 `qqclient.js` 与 `qqpanel.js` 各抄了一份路径表，只扫 `C:/D:` 的 `Program Files(x86)/Program Files` 下 `Tencent\QQMusic`；装在 E 盘、自定义目录、绿色版、商店版一律漏掉。
- 新增 `src/qqlocate.js`，两处统一调它，顺序是：① 设置项 `qqClientPath`（给 exe 直接用，只给目录就补 `QQMusic.exe` 或扫带版本号的子目录）→ ② 注册表 `HKLM\SOFTWARE\WOW6432Node\Tencent\QQMusic` 等四个键里 `Install / Path / Exe` 这类值（本机实测该键 `Install = d:\Program Files (x86)\Tencent\QQMusic\QQMusic2282.10.44.10\`，`AppData` 那条是用户数据目录，按值名过滤掉）→ ③ 所有盘符 ×（`Program Files` / `Program Files (x86)` / `Tencent`）下的 `Tencent\QQMusic` → ④ `%LOCALAPPDATA% / %APPDATA% / %ProgramData%` 下同路径。命中缓存 60 秒，文件不在了自动失效。
- `qqpanel.js` 里的 `qqPlay / qqControl` 原来拿不到配置，现在由 `panel.js` 把 `c.qqClientPath` 传进去；`qqlocate` 还会记住上一次手动路径，无 cfg 的调用也能用上。
- 报错文案统一成 `QQ_MISS_HINT`（列出「已查设置项、注册表、各盘 Program Files、%LOCALAPPDATA%」和下一步去哪填），不再只说一句「找不到」。
- 设置项说明同步（`set.qqClientPath.desc`）：讲清留空会先读注册表、再扫所有盘符。
- 实测（`local/_scratch/_t_qqfind.mjs`）：注册表命中 `...\QQMusic2282.10.44.10\QQMusic.exe`，**94~100ms**，走缓存后 0ms；手动只给安装根目录 `D:\Program Files (x86)\Tencent\QQMusic` 也能扫到版本子目录（1ms）；手动路径写错时 `force` 会正常回落到注册表。`node --check` 全部 0 错误，结构测试「全部通过（114 个模块都有归属）」。

**⑩ 客户端路径从「设置 → 听歌设置」搬进「模型」页对应账号卡**
- 用户找不到入口：`clientExe`（网易云）和 `qqClientPath`（QQ）原来挂在设置页第③张卡「听歌设置」里，而这张卡在「播放器 ≠ 网易云客户端」时**整卡变灰并自动收起**（`playerpanel.js` 的 `dim.listeningCard`），QQ/酷狗/汽水用户根本看不到这两项。
- 改动（三份前端同步：`webui/panel.js`、`web.html`、`web-search.html`）：设置页那张卡里两项直接删掉；「网易云账号」卡加「客户端路径」一行（留空按 `Program Files\Netease\CloudMusic`），「QQ 音乐账号」卡加同样一行（留空自动找：设置项 → 注册表 → 各盘 `Program Files` → `%LOCALAPPDATA%`）。每行都是「输入框 + 保存并重找」，下面一行直接说「已找到：<完整 exe>」或「没找到」。
- 后端补两个回显字段：`qqSnapshot` 加 `clientManual`（卡里输入框回显已存值），`neteaseSnapshot` 加 `clientPath` / `clientManual`。
- 顺带改掉两句引导旧位置的文案：网易云卡里的「先在『听歌设置』里填客户端 exe」→「先在这张卡上面填 cloudmusic.exe」。
- 汽水卡本来就有「客户端」一行（显示 `SodaMusic` 的目录，只读，自动找三处）；酷狗没有客户端 exe 这一环（登录走浏览器 CDP，出声走 MPV），所以这两家不放输入框。
- 三份前端补丁用 `local/_scratch/_t_movepath.cjs` 打（每处要求命中 1 次，`panel.js` 是 CRLF、两份 html 是 LF，脚本按 LF 匹配再还原行尾）；`node --check webui/panel.js` 0 错误；宿主吐出的页面已确认「设置项残留 = false、卡内写入 = true、pathTitle 6 处」。

**⑪ 四家的客户端路径统一放到各自卡的最下面 + 酷狗补上这一项**
- 用户口径：「客户端的选择放到每个卡的最下面」「酷狗客户端也要加进去」。
- 位置：`网易云账号` / `QQ 音乐账号` 卡里的「客户端路径」（标题 + 输入框 + 保存并重找 + 状态行）从卡顶挪到 `foot` 之前，即这张卡的最后一块可操作内容；`汽水音乐` 卡里只读的「客户端」行从 `rows` 第一条挪到最后一条（`qsRow` 顺序改成 state → tier → client）。
- 酷狗：`src/settings.schema.js` 新增 `kugouExe`（`group: 'music'`）；`src/kugoulocate.js`（新建）统一找 `KuGou.exe` —— 设置项 → 注册表 `Software\KuGou` 的 `AppPath` / `LastInstallDirX64` / `KuGou8`（值名里带 appdata/log/cache 的脏值已过滤）→ 所有盘符 × `Program Files`、`Program Files (x86)`、`KuGou` 下的 `KuGou\KGMusic`（含带版本号的子目录）→ `%LOCALAPPDATA%\KuGou\KGMusic`，命中缓存 60 秒；`playerplay.js` 里那张旧的硬编码 C/D 盘表删除，改调 `kugoulocate.js`，报错文案统一成 `KUGOU_MISS_HINT`。
- `src/kugoupanel.js` 的 `kugouSnapshot` 补 `clientPath` / `clientManual`；酷狗账号卡最下面加「客户端路径」块（输入框 + 保存并重找 + 一行状态），保存走 `set { key: 'kugouExe' }` 后重读账号卡。
- `src/manifest.js` 的 `kugou` 块 `entry` 登记 `kugoulocate.js`（结构测试从 114 个模块变成 115 个，41 块全通过）。
- 实测：`kugouRegistryPaths()` 取到 `D:\Program Files\KuGou\KGMusic\20.1.61.28014` 与 `d:\Program Files\KuGou\KGMusic`；`kugouLocate({force:true})` → `D:\Program Files\KuGou\KGMusic\20.1.61.28014\KuGou.exe`（via 注册表，75ms），手动给安装目录 1ms 命中。重启宿主后 `POST /api/invoke {"panel":"model","method":"kugouSnapshot"}` 返回 `clientPath` 为该 exe、`clientManual` 为空；`set {kugouExe:''}` 返回 `ok:true`（schema 认这个键）。
- 三份前端补丁用 `local/_scratch/_t_movepath2.cjs` 打（6 处 × 3 份，每处命中 1 次），`node --check webui/panel.js` 0 错误。

**⑫ 此刻页卡②③④ 改成后台预热（不再等页签打开）**
- 现象（用户 2026-12-21）：只开了卡④，停在排行榜或别的页签时点进此刻页，评论那一刻才开始读、她看完那句还挂着「正在计算」，要等一会儿。用户以为「应该在后台算好、点开直接读快照」。
- 真因：卡②③④ 的生成**只由「此刻」页前端每 2 秒轮询 `now.snapshot` 驱动**（`webui/panel.js` 5836 的 `ctx.interval`）——`nowSnapshot` 是「顺带 fire-and-forget 触发生成」的快照函数，页签不挂载就没人调它，后端一次都不算；网页版每页单独挂载，停在 `#rank` 时更彻底。所以首帧必然是 `pending`：评论要走接口（0.5～2 秒），她的话要等评论到手再调模型（几秒～十几秒）。
- 改法：`src/world.js` 构造器里起一个 10 秒一轮的后台预热（`warmNowCards()` 调 `panelInvoke('now','snapshot',{})`，`fresh=false` 吃 track 5s / nowplaying 8s 缓存，结果丢弃），带 busy 锁 + `unref()`，不阻塞退出。三处生成（`take.js` / `comment.js` / `her-reply.js`）本来就有 inflight 合并，重复调用不会重复打模型或接口；推荐、天气池、留言数都走自己的缓存与节流。
- 实测：重启宿主后**不打开此刻页**，当前曲的评论在 15:58:08（重启后第一轮预热）自动落进 `data/comments.json`；随后模拟点开此刻页 `now.snapshot` 耗时 117ms，返回 `title=坠落`、`commentState=ready`、`replyState=ready`，`likeState/takeState=off`（用户只开了卡④）。70 秒内没有多余写入 —— 缓存命中就不再算。

**⑬ 评论改「一次存 5 条、6 小时内每遍 5 选 1」，她的话每遍重算**
- 用户口径（2026-12-21）：评论存 5 条、存 6 小时，6 小时内每听一遍都是 5 选 1，并且她那句话每次都重新算。
- 原实现：三家（网易云 / QQ / 酷狗）`pickOne` 现抽一条，缓存里只存**抽中的那一条**；`peek*` 一旦发现 `gen` 变了就返回 `null` → 面板立刻联网重抓。6 小时内重听同一首，等于每遍都要打一次接口。
- 改法：`pickOne` 拆成 `pickPool`（点赞前 5 整批返回，上限仍按文本截断 `MAX_CHARS`）+ `pickOne`（从池子里抽一条）；`run` 把 `pool` 一起带出，`generateComment` / `generateQqComment` / `generateKgComment` 落盘时写 `pool` 与 `drawGen`。
- `peekComment` / `peekQqComment` / `peekKgComment`：池子 ≥ 2 条时，`gen` 与 `drawGen` 不同就**在本地从池子里抽一条**（写回 `text/likes/nick/hasPic/pic` 与 `drawGen`），不再返回 `null` 去联网；同一遍（`gen` 不变）保持稳定，面板 2 秒轮询不会来回跳。池子只有 1 条（或旧缓存没有 `pool` 字段）时继续走老规矩：`gen` 变返回 `null` 重新抓 —— 平滑过渡。
- 带图口径不变：酷狗 / QQ 有图优先，有图不足 5 条就有几条抽几条，一条有图的都没有才回退纯文字；池子按「这次实际用的那套」整批存。
- 她的话（`src/her-reply.js`）：`generateReply` 增加 `gen`（写盘存 `gen`，`inflight` 合并键也带上 `gen`，避免新一遍复用上一遍的请求）；`peekReply` 增加 `gen`，不一致即作废重算（旧缓存没有 `gen` 字段按 0 算，所以升级后第一次进入会重算一遍并补上 `gen`）；同一遍内仍命中缓存，12 小时 TTL 只当上限。`src/panel.js` 1015/1021 与 `src/world.js` 1170/1172 四处调用都补传 `gen`。
- 实测（`local/_scratch/_t_pool5.mjs`，用 `NETEASE_DATA_DIR` 指到临时目录，不碰真实 data）：造 5 条池子后，`gen` 从 2 连跑到 40，三家每遍都命中池内文本、`drawGen` 每遍更新、40 遍共出现 5 种不同文本、同一遍内两次读取文本稳定；`peekReply` 在 `gen` 变号后返回 `null`、不传 `gen` 仍命中。结构测试 115 模块 / 41 块全通过。

**⑭ 点歌切歌瞬间「歌名/歌手/ID」混装（显示上一首、曲库串号）**
- 现象（用户 2026-12-21 报障）：点《晴天》后，此刻页一度显示《偏爱》、歌手却是周杰伦；流水多出一条「偏爱 / 周杰伦」；曲库里网易云 `86369`（《偏爱》）的歌手被写成了周杰伦。
- 真因：点歌是「插到当前项之后并立即播放」，切歌那一瞬间 MPV 的窗口列表还没把 `current` 指到新项，`status()` 里按 `loadedUrl` 反查也命中旧项；而 `media-title` 已经是新曲。于是 `mpvio.current()` 仍返回旧项（id `86369` / 偏爱），`mpvIdentity` 拿到「标题=晴天、歌手=周杰伦」却配着旧项的 ID，`refillNameFor(86369)` 又把标题覆盖回库里那条「偏爱」，采集器落库时再把「周杰伦」写进 `86369`。
- `src/mpvio.js` 的 `status()`：`media-title` 与当前项歌名不符时，按名字在队列里找**唯一**同名片把 `state.index` 挪过去（同名多首认不出唯一就不挪，宁可慢一拍也不乱认）。
- `src/listening.js` 的 MPV 落库段：库里这条的名字与 MPV 报的完全是两首歌、且 MPV 名又不是内部资源名（全 ASCII）时，不写库 —— 防切歌瞬间把新曲歌手写进旧曲记录，等下一跳下标对齐后自然补正。
- 实测：重启后连切两首（只为你着迷 → 晴天、晴天 → 后来），350ms 采样：切歌后约 2 秒内就落到正确的「歌名 / 歌手」，全程没有混合值；`identity-errors.jsonl` 08:30 之后 0 条新记录；流水记成「晴天 / 周杰伦」「只为你着迷 / 李秉成」。
- 追加（用户指出真因后）：根子不只在 `mpvio` 的下标，还在「歌名、歌手是分两条路取的」——
  MPV 的 `media-title` 和 `metadata` 是两次独立读的，切歌那一瞬会一新一旧；再叠上队列还指着上一首，
  就会出现「动了歌名、歌手没变」或反过来。四处一起收口，**要求输出的 (歌名, 歌手) 必须整对来自同一首歌**：
  1. `src/mpvio.js` 的 `status()`：`metadata` 与 `media-title` 明显不是同一首时，`metadata` 整块当旧的丢掉（`metaStale`），不再给上层拿去配。
  2. `src/playerctl.js` 的 `mpvIdentity()`：队列那一行与 MPV 报的歌名不是同一首时（`songLike` 判），队列名、id/hash、库里那条记录一律不认 —— 不覆盖标题、不补歌手、不 `fixDbName`（以前正是这一步把新曲歌手写进旧曲记录）。只有歌名、只有歌手的两个分支同样加这道守卫，补不到的歌手/歌名宁缺不混。
  3. `ctlState()`：回填定的「正名」与 MPV 这次报的歌名不同一首就不采用；`ident` 与 MPV 不是同一首时整对退回 MPV 那一对。
  4. `refillCurrent()`：查回来的「权威名」也必须跟 MPV 这次报的歌名同一首才收。
- 离线单测 `local/_scratch/_t_identity_pair.mjs`（`NETEASE_DATA_DIR` 指临时目录）：造「MPV=晴天/周杰伦、队列=偏爱/张芸京(id 86369)」等 5 组，10 项断言全过 —— 混装、「新歌手配旧歌名」、「新歌名配旧歌手」都被挡住。
- 现场复测：150ms 密采样连切三首（晴→后来→遥远的她→只为你着迷→晴天），每次都是整对跳变，无任何混合帧；`identity-errors.jsonl` 不再新增混装记录。
- 顺带（用户指出「数据库污染是全量测试脚本切歌时出现的」）：全量入口 `_t_all.mjs` 加「数据护栏」—— 跑之前把会被写到的 11 个数据文件（曲库、流水、评论、她的话、身份日志、MPV 队列/当前，含宿主那份 data 各一份）备份到 `local/_scratch/_guard/`，跑完（含被中断）无条件还原。测试照样验落库逻辑，但用户自己的库和流水回到跑之前。`--no-guard` 可关掉。



## 4.0.36 — 2026-12-19～20 · 汽水歌名清洗 + 随机一轮重洗 / 单曲插当前后面

- `src/qishui.js` 新增 `cleanTrackName(name, artist)`：汽水搜索结果和详情里的标题常把歌手拼在尾部（如 `空空如也 - 任然`），现在把固定的 ` - 歌手` / ` – 歌手` / ` — 歌手` 尾巴剥掉，歌手仍走独立 `artist` 字段。
- `trackItemOf`（搜索列表）与 `trackDetail`（详情/播放标题）统一使用清洗后的歌名；界面显示更干净，也避免 `qishuiResolve` 的严格歌名匹配被歌手尾巴挡住。
- 现象：AI 点「汽水播放任然的《空空如也》」时，搜索明明有结果，却因标题是 `空空如也 - 任然` 而匹配失败，回退网易云并误报汽水没有这首歌。
- 实测：重启 Coopanion 后，汽水搜索首条为 `空空如也 / 任然 / id 6750927146589390849`；AI 实际调用 `netease_do` 返回「已在 MPV · 汽水播放：《空空如也》」，起播约 1.8 秒。

- `src/mpvio.js`：随机模式 `nextQ()` 走到本轮最后一首时不再返回「没有下一首」，而是重新洗牌开下一轮；刚播完的这首留在新一轮起点（当前位置），下一首只从其余歌曲里出。
- `src/mpvio.js`：`end-file(eof)` 兜底删掉「回第 0 首 / 重播当前」两条；随机一轮结束由新生出的下一首续上，关闭模式到末尾则停住。
- `src/mpvio.js`：单首点歌（keep / limit 队列）不再 `push` 到队尾再跳过去，改为插到「当前这首」的后面并直接切播（`insertAfterCurrent`）；这首播完仍按原队列/随机顺序往下走。
- `src/mpvio.js`：点的歌已经在队列别处时（`moveQToAfterCurrent`），先摘出来再插到当前后面，不再跳到原位置导致中间整段被跳过。
- `src/mpvio.js`：切换播放模式时先撤掉 MPV 里旧的预投下一首（`dropNextInWindow`），再按新模式重排；以前从列表循环切随机，会先放旧顺序那首，随机看起来没生效。
- `src/manifest.js`：补 `genre.js` 的归属块（4.0.33 新增的曲风判定一直没登记，全量回归会报「没有归属的模块」）。

实测（本机 MPV · 酷狗）：
- 单曲插入：随机放《黄昏》时点《晴天》，落在当前后一位，切播后下一首仍回到原来的随机下一首《你爱我像谁》。
- 随机末尾：把当前歌排到随机顺序末尾，播到结尾后自动进入新一轮第一首《黄昏》，不再重播当前。
- 模式切换：列表循环 → 随机，旧预投那首被撤掉，下一首按新随机顺序。

## 4.0.35 — 2026-12-19 · AI 点歌多源补汽水 + 设置页向量独立

- `src/panel.js`：`pickSearchPlay` / `pickSearchPlayAll` 的来源映射补 `qishui → mpv-qishui`，不再把汽水结果误投到网易云后端。
- `听歌/scripts/netease.mjs`：`findSong` 的多源列表加入汽水；来源标签补「汽水」；点播参数透传 `id` / `qsId`；VIP 资源从 -2 重降权到 -30，带具体 ID 的候选 +5，避免酷狗 VIP 或 QQ 无 ID 条目压过可播的汽水版。
- `听歌/scripts/netease.mjs`：`play` 只把第一个参数当歌名，后面的参数当歌手；以前会把「歌名 歌手」拼成关键词，搜出同名错版，把干净的汽水版挤掉。
- `听歌/scripts/netease.mjs`：`play` 新增 `--src netease|qq|kugou|qishui`（也认中文名）。用户点名音源时只查该源、不跨源兜底；显式源搜索为空或超时会重试一次。
- `hot` 也支持 `--src`：点名「用网易云放 80 年代」时只从网易云挑歌单；`src/panel.js` 的 `hotPlay` 相应接 `pickSrcPlaylist`，没点名仍走原来的会员/免费自动选源。
- 现象：汽水有阿图表妹《你有没有真的爱过我》，AI 点歌却只看到酷狗 VIP 版并报「没有完全对得上的版本」；不带歌手时退到酷狗夏同学版。修后应能按汽水结果命中并走 `mpv-qishui`。

### 设置页：向量服务拆成独立卡（2026-12-19）

- `webui/panel.js`：把「模型与语音」里的向量地址、向量模型拆到新卡「向量服务（独立）」，折叠摘要直接显示当前向量模型与地址；「模型与语音」只保留聊天来源、本机聊天分组和语音。
- `src/strings.js`：补齐新卡标题、说明与中英文文案，明确「云端只管卡②③④的文字生成，不管向量；向量始终走本机 Ollama」。
- `src/settingspanel.js`：设置快照补 `cloudModel`，折叠摘要不再把已配置的云端模型误写成「没选模型」；向量地址为空时按默认值显示 `http://127.0.0.1:11434`。

## 4.0.34 — 2026-12-17 · 语种选单、歌单规模与 QQ「无版权误报登录失效」

### 语种一级（`src/genre.js`）

- 新增英语歌、粤语歌、日语歌、韩语歌四个一级主体；「经典英语歌」先认语种，再认经典口味，不再落到《经典老歌｜怀旧金曲》。
- 英语歌统一按「英文歌」搜：平台标题多用“英文”，原词“英语歌”会漏掉一批大歌单。

### 歌单选择（`src/playlistpanel.js`）

- 口味词（经典/最新）只加分，不再作硬门槛；没有对应口味时仍按一级曲风/语言正常选。
- 同义词命中最多计 3 个，避免标题把“英语/英文/英文歌”重复堆满就赢。
- 规模权重：40 多首的薄单不再虚高；100～150 首加分；800 首以上的搬运合集降权。
- 实测「经典英语歌」：QQ《经典英文歌曲，温柔可遇不可求》149 首，首播《The Sound of Silence》；「经典粤语歌」437 首；「经典韩语歌」152 首；「经典日语歌」111 首。

### QQ 无版权不再误报登录失效（`src/qqpanel.js`、`src/playerplay.js`）

- **根因**：QQ 对没有完整版权的歌也会给 RS02 的 60 秒试听；旧逻辑看到“会员有效却只有试听”就判成 `qm_keyst` 失效，提示“QQ 音乐登录已失效”。
- 现在只有会员接口也读不到有效票据时才判登录失效；会员有效、票据有效但只给试听，明确提示“这个版本没有完整版权，已换源找整首”。
- 实测：傲寒同学《花妖（吴语版）》36 秒条目在 QQ 无完整版权；刀郎《花妖》与傲寒《下江南》国语版均能正常取 320k。QQ 登录本身有效（会员到 2027-01-03）。

### 4.0.34 补充（2026-12-18）：QQ 登录失效整单换源

- 上面这条「会员有效就不算登录问题」放得太宽：cookie 真过期时也被说成「这个版本没有完整版权」。现在额外比对服务端回执里的 `uin`，配置里有 uin、回执里缺省/对不上，就判登录失效。
- 判失效时记到 `auth-lost.json`；`qqLoggedIn` 也会看这条标记，下一次起播最前面就直接换源，不再把整张 QQ 歌单逐首试一遍。
- 歌单起播最多试前 3 首，版权/试听挡住就跳过；整张 QQ 放不出来时按用户口径换酷狗，酷狗也不行再换网易云。换源后会员有效用整张，没有会员才只在免费曲目里抽（`pickSrcPlaylist`）。

## 4.0.33 — 2026-12-17 · 点歌语义改为「模型只标三层，后台确定性分派」

### 前置说明压缩重写（`ENV_PROMPT.md`、`describe.json`）

- 旧版让模型填 `route` 四类字段（`artist_all` / `artist_start` / `artist_one` / `song`），字段多、约束绕，模型经常硬填错或干脆只传 `text`。
- 新版只做三件事：**先纠正语音错字 → 判断单曲 / 多首 / 整批歌单 → 第一行写标记，第二行写纠正后的原话**：
  - `[S]歌名|歌手` 单曲；只给歌手写 `[S]|歌手`
  - `[B]歌名1|歌手1;歌名2|歌手2` 两首以上，最多 20 首
  - `[P]主体|口味|起点` 整批歌单，如 `[P]周杰伦||告白气球`、`[P]经典戏曲|`、`[P]吴语|`
- 模型只判这一层；挑歌单、选音源、定数量全部留给后台。文案压到一屏，重生成 `describe.json`。

### 后台标记路由（`src/intent.js`）

- `takeMark` 解析 `[S]` / `[B]` / `[P]`，命中即走 `how:'mark'`，优先于模型另填的 `route`；标记写坏才回退原硬规则/向量。
- `[B]` 用 `;` 分首，直接走原批量通道：第一首起播，其余进 MPV 队列；每首自动选能放的版本，失败单首跳过。
- `[P]` 交给 `pickSubjectPlaylist`：曲风/方言/歌手/热歌走主体选单，先起播再回报。

### 曲风与口味两级（新增 `src/genre.js`）

- 一级曲风：戏曲、DJ、翻唱、老歌、热歌、民谣、摇滚、说唱、古风、儿歌、纯音乐；二级口味：经典/怀旧/金曲、最新/新歌。
- 「经典戏曲」「最新戏曲」都先命中戏曲，经典/最新只做口味；不再一律落到经典老歌。
- 未知主体（吴语、评弹、沪语等）原样作搜索词，不再兜底成「热门歌曲」；戏曲歌单加曲目抽查，防古风标题党。

## 4.0.32 — 2026-12-16 · 修复模型跟随把 4k runner 顶成 32k，导致显存爆满与突发卡顿

### 跟随逻辑修正（`src/ollama.js`）

- **根因**：`followLoadedModel` 检测到本地已加载的 4k runner 后，旧代码跟随时传 `num_ctx: null`（等于不写上下文）。Ollama 0.40 把“没写 `num_ctx`”按默认 32768 重载，结果明明跟着 4k runner，反而把它顶成 32k；32k 的 KV cache 在 8G 卡上要 4.6G，显存被顶到 7G 以上，系统开始用共享内存，表现就是突然莫名其妙地卡顿。
- **修正**：跟随时带上对方 runner 的实际 `num_ctx`，4k 就按 4k 复用，不再触发“4k → 32k”的重载。
- **上限**：新增 `FOLLOW_MAX_CTX=4096`，超过 4k 的 runner 不跟；`/api/ps` 没给 `context_length` 也不赌，回退自己的 eco/4k。这样 32k runner 不会被陪听接手续命；如果它已经存在，陪听会按 4k 重载一次，把显存降回来。

### 实测

- 先加载 32k runner，再走 `chatAny`：拒绝跟随，Ollama 重载回 4k，`ollama ps` 为 `3.6 GB / CONTEXT 4096`。
- 再跟随已在跑的 4k runner：保持 `4096`，没有再重载成 32k。
- 宿主重启后：`qwen3vl:4b`，`3.6 GB`，`CONTEXT 4096`，显卡实际占用约 2.2GB。

## 4.0.31 — 2026-12-16 · 本轮合集：热门歌单、歌单记忆、播放记录、多首点歌与模型跟随

### 歌单记住上次、单首不清队列、记忆页播放记录与音源列

- **歌单页记住上次点开/播放的那张，并按快照恢复**（新增 `src/playlistlast.js`、`src/playlistcache.js`，`src/panel.js` 的 `last` / `remember` / `page` / `savePage`，`webui/panel.js`）：手动点开歌单、手动点歌、播放全部，以及 AI 的 `hotPlaylist` 都会写同一份 `data/playlist-last.json`；搜索词、四家搜索结果和已打开歌单的曲目写进 `data/playlist-page.json`。下次进歌单页直接读快照，输入框回填上次搜索词，不自动重搜“热门”、不重拉曲目；只有再次点「搜」才刷新。若 AI 又播了别的歌单，以「上次播放的歌单」为准还原它的名字和歌曲。
- **搜索框最近 5 次记录**（`webui/panel.js`、`webui/panel.css`）：点搜索框在下方展开最近 5 次搜索词，点其中一条直接按该词搜索。
- **AI/手动换歌单后整页跟随**（`webui/panel.js`）：刷新或离开页面回来时，以最后一次歌单为准一次替换搜索词、四宫格、左栏和右栏，旧列表不会残留；快照还没落盘时不提前记 `lastKey`，下一轮继续补齐；页面重新可见立即同步，不等 3 秒轮询。
- **重启/离开页面回来仍显示正在播放**（`webui/panel.js`）：页签每 3 秒读一次 `ctlState`，右栏显示当前歌曲、歌手、音源与所属歌单名，左栏同步高亮当前曲目；不再因为重新进页就回到“还没点歌”。
- **单首点播不清空播放列表，播放全部清空后重排**（`src/play.js`、`src/playerplay.js`、`src/panel.js`、`webui/panel.js`）：歌单页单首点播显式 `listMode:'keep'`，旧队列保留、只把这首接上去后跳到它；`播放全部` 第一首显式 `listMode:'clear'`，先清空旧队列再从第一首开始排。
- **歌单歌曲列表自动定位正在播放的那首**（`webui/panel.js` 的 `markActive`）：打开歌单、换歌单、切到下一首时，左栏自动把当前行滚到可视区中间；同一首不重复滚，手动翻走不会被 3 秒轮询抢回来。
- **陪听记忆页新增「播放记录」**（`webui/panel.js`）：左栏「点击」上方新增「播放记录」，按最近播放时间倒序排列；「最近播放」仍按听歌次数排。
- **记忆表在「听歌」前新增「音源」列**（`webui/panel.js`、`webui/panel.css`）：按 `durByClient` 里最后一次播放时间取最近那家，显示网易云 / 酷狗 / QQ音乐 / 汽水；本地和下载页显示「本地」。表头与行同宽，避免整表错位。
- **前端资产与宿主重启**：版本升到 `4.0.31`，改完代码后完整重启 Coopanion 宿主，刷新 WebUI 客户端资产。

### 点歌语义交给大模型：四类 route + 后台复核

- **前置说明改为四类**（`ENV_PROMPT.md`、`netease_do` 声明）：`artist_all`（某歌手的歌）、`artist_start`（某歌手的歌，从某首开始）、`artist_one`（某歌手的一首歌）、`song`（具体一首歌/某歌手的某首歌）。`text` 只纠错别字，必须保留原句的动词、语序和「从…开始」，不许缩写改写。
- **后台复核**（`src/intent.js`）：大模型填了 `route` / `artist` / `song` / `startSong` 后，字段必须原句里真有、歌手名不能带「一首/几首/歌/歌曲」、歌名不能是「歌/歌曲/一首歌」；`artist_start` 原句必须有「从/由」且不能同时给 song；任一条对不上就整条作废，回退原硬规则/向量。
- **`artist_one` 落地**（`src/tools.js`）：只放这位歌手的一首，取歌手搜索第一条起播，不打开整张歌单；单首仍按原来的「不清空队列」口径走。
- **硬规则兜底**（`src/intent.js`）：大模型没填 `route` 时，「播放/我想听 + 一首 + 歌手 + 的歌」直接按 `artist_one` 单放一首；「一首 + 歌手 + 的歌 + 从某首开始」直接按 `song`，不会再退回整张歌单。
- **新增 `playlist.artistPlay` 直连接口**（`src/panel.js`、`src/tools.js`）：技能侧 `artist` 命令直接调它，复用 `pickArtistPlaylist` + `startPlaylistPick`，不再必须借 Coopanion 控制台触发整张歌手歌单；`from` 可选，传了就选包含该曲的歌单并从这首起播。
- **新增 `playlist.hotPlay` 直连接口**（`src/panel.js`、`src/playlistpanel.js`）：技能侧 `hot "抖音热歌"` / `hot "经典老歌"` 直接调它，复用 `pickHotPlaylist` + `startPlaylistPick`，默认 100 首、清空旧队列、第一首起播，并同步写 `playlist-last` / `playlist-page`，不再由控制台 AI 代触发。
- **歌单名去掉 HTML 实体**（`src/playlistpanel.js`）：QQ 歌单标题里的 `&#32;` / `&#124;` 等落盘前统一解码，页面不再显示成实体串。

### 热门歌单接入语义路由：按会员选源、默认 100 首、两段播报

- **新增 `playlist.hot` / `playlist.more` 两个语义动作**（`src/intent.js`）：`我想听点经典老歌`、`来点老歌听听`、`我想听热歌`、`放点热门歌`、`来点抖音热歌`、`不知道听什么，来点热门的` 走热门歌单；`全部加进来`、`剩下的也加上` 只补上次没入队的尾巴。`放周杰伦的老歌` 仍走歌手点歌，`播放热歌榜前十` / `经典老歌榜` 仍走读榜，不会被抢。
- **按会员与登录状态选源**（`src/playlistpanel.js` 新增 `pickHotPlaylist`）：先看哪家 `login===true && vip===true`；有 QQ 会员且登录未过期时 QQ 优先，其次网易云、酷狗、汽水。全都没会员时只在免费歌里挑，按实际免费曲目数量选网易或酷狗，QQ 最后；汽水不做免费兜底。
- **默认抽 100 首、清空当前队列、第一首立即起播**（`src/tools.js`）：整张歌单随机抽 100 首，第一首同步起播，其余后台每 120ms 入队；第一首取链失败最多换 3 首。回执固定两段：`这张歌单一共 N 首。` + `先默认加了 100 首，第一首《X》已经开始放了。要整张全部加进来，再发一句「全部加进来」就行。`
- **`全部加进来` 只补剩余**：记住上次歌单与未入队曲目，最多 2 小时有效；不清空已排好的 100 首，也不会重复加。
- **工具声明与提示词同步**（`src/tools.js` 的 `PLAY_DECL`、`ENV_PROMPT.md`）：明确「没点具体歌名的热门歌单」走 `hotPlaylist`，不要让模型自己凑歌名或走 random；能力清单 41→43 项、例句 163→195 条，`manifest.js` / README / 运维脚本文案已同步。
- **实测**：QQ 会员配置下「经典老歌」命中 QQ《经典老歌｜8090后的怀旧情结》549 首，随机 100、余 449；「热歌」命中 QQ《抖音热歌｜火爆全网超好听》541 首，随机 100、余 441。无 QQ 配置时落到网易云《经典老歌，久听不厌》115 首，随机 100、余 15。

### 点名歌手的歌直接走歌手歌单

- **只点名歌手、不带具体歌名 → 直接开该歌手的歌单**（`src/intent.js`、`src/playlistpanel.js`、`src/tools.js`）：`我想听邓紫棋的歌`、`我想听周杰伦的歌`、`来几首陈奕迅的`、`播放五月天的歌` 在硬规则里固定识别成歌手，不再交给向量猜成某一首歌；原来 `play.artist` 的「取 5 首让他挑」只在找不到歌手歌单时兜底。
- **不把类别词当歌手**（`src/intent.js`）：`好听 / 经典 / 怀旧 / 热门 / 热歌 / 老歌 / 歌曲 / 音乐 / 排行榜 / 什么 / 哪些 / 他 / 她` 等泛词在抽歌手时直接丢掉；`我想听好听的歌` 不会被认成歌手「好听」。`我想听周杰伦的七里香` 仍按具体单曲走 `play.song`。
- **歌手歌单挑选规则**（`src/playlistpanel.js` 新增 `pickArtistPlaylist` / `artistBestOf`）：标题或创建者必须真的含这位歌手；官方、艺人精选、热门、精选、合集、经典、全部优先；翻唱、伴奏、DJ、钢琴、铃声、纯音乐、试听降权；Live/现场/演唱会轻降。选源仍按「有会员且登录未过期 → QQ 优先，其次网易云、酷狗、汽水；全都没会员 → 网易/酷狗比免费曲目，QQ 最后」。
- **与热门歌单共用起播链路**（`src/tools.js` 新增 `startPlaylistPick`）：记住上次歌单、清空当前队列、第一首立即起播、其余每 120ms 入队、最多换 3 首；回执仍是「这张歌单一共 N 首。」+「先默认加了 N 首，第一首《X》已经开始放了。要整张全部加进来，再发一句『全部加进来』就行。」
- **AI 选的歌单会同步整页，不只是左栏**（`src/tools.js`、`src/playlistpanel.js` 新增 `savePickPage`、`src/playlistlast.js`、`webui/panel.js`）：起播前先把这次的搜索词、四家搜索结果、已打开歌单和曲目写进 `playlist-page.json`，再写 `playlist-last.json`；歌单页每 3 秒轮询发现「上次歌单」变了，就整页切过去 —— 搜索框变成这次的关键词（如「邓紫棋」），四宫格换成这次的搜索结果，左栏打开选中的歌单并高亮正在播的那首。`playlist-last` 增加 `kw` 字段，手动点开/点播也会带上当时搜索词。
- **清空旧队列改为直接传 `listMode:'clear'`**（`src/tools.js`）：不再只靠临时改 `c.mpvListMode`，避免个别配置快照下旧队列没被替换。实测 AI 播邓紫棋后队列从旧的 50+ 首变成这张歌单的 40 首，当前下标 1，没有混入旧歌。
- **实测**：`我想听邓紫棋的歌` / `我想听周杰伦的歌` / `来几首陈奕迅的` / `播放五月天的歌` 硬规则均命中 `play.artist` 并正确摘出歌手；`我想听好听的歌` 不命中歌手。当前账号（QQ 登录未通过、网易云会员有效）下，邓紫棋命中网易云《听·G.E.M.邓紫棋热门精选|多远都要在一起》40 首；周杰伦命中网易云《周杰伦-Jay 『网易云精选』》146 首，默认取 100 首。实际点「我想听邓紫棋的歌」后，后台播《自由的你》·G.E.M.邓紫棋，队列 40 首；歌单页搜索框为「邓紫棋」，四家结果 393 / 480 / 9831 / 20 张，左栏 40 首并显示「正在播放 · 网易云 · 《听·G.E.M.邓紫棋热门精选|多远都要在一起》」。

### 多首点歌依次入队，搜索与上升榜问法归位

- **多首点歌不再互相顶掉**（`src/panel.js`）：`pickSearchPlay` 新增 `enqueue` 分支，批量第一首仍走正常起播，第二首起直接 `playOnBackend(..., { enqueue:true })` 追加到队列；原来 `enqueue` 没往下传，几首连点会一路 replace，播放头跑到最后一首。
- **批量歌名解析**（`src/intent.js`）：`播放 A、B、C` 这种没书名号的 AI 口播也能拆成多首；同时认 `歌名-歌手、歌名-歌手`，横杠只在这一层拆，避免误切歌名本身带横杠的情况。书名号/顿号原写法不受影响。
- **提示词统一多歌命名**（`ENV_PROMPT.md`、`describe.json`）：明确「歌名1、歌名2」或「歌名1-歌手1、歌名2-歌手2」，整句只交一条 `netease_do`；`describe.json` 已用 `_gen_describe.mjs` 重新生成。
- **搜索类语句不再被点歌/读榜抢走**（`src/intent.js`）：`搜索周杰伦`、`帮我搜索一下稻香`、`找一下起风了`、`查一下陈奕迅的十年` 改走 `search.query`；修掉 `extractQuery` 把「搜索」切成「索」、「热歌榜」切成「热 榜」、「歌单」切成「单」、「我的歌声里」误删中间「歌」的问题。
- **控制词长歌名精准匹配**（`src/intent.js`）：`播放 Bo Xì Bo (暂停)` 不再被判成暂停，`播放风继续吹 (Remastered 2026)` 不再被判成继续；只有整句就是「暂停/继续/下一首/上一首」才走控制。
- **上升/新歌/最火问法归位**（`src/intent.js`）：`现在排名上升很快的歌`、`今天哪首涨最多`、`最近哪些歌上升最快`、`现在什么歌最火` → `cross.risers`；`三个平台都在涨` → `cross.crossUp`；`最近有什么新歌上榜` → `cross.newSongs`，不再被「带榜字就读榜」规则吞掉。
- **实测**：4 首一次丢入，第一首《Time Machine》立即起播并稳定在 44/130 秒，后三首按 15/16/17 排队；单首《冬天又来临》带歌手 1.38 秒出声。批量回执仍是等全部排完再返回（4 首约 55 秒），暂未做并行预搜。

### 跟随当前已加载模型

- **新开关 `followLoadedModel`**（`src/settings.schema.js`、`src/strings.js`、`webui/panel.js`、`web.html`、`web-search.html`）：设置 →「模型与语音」里新增「本机 · 跟随当前已加载模型」，默认关。
- **勾上后的行为**（`src/ollama.js`）：每次本机生成前先查 `GET /api/ps`，跳过 embedding（`bge-m3` 等）和上下文小于 2048 的模型，选显存占用最大的聊天模型直接用；请求里不传 `num_ctx` / `num_gpu`，尽量复用对方正在跑的 runner，避免把别人已加载的 7B / 4B-4k 踢掉重载。
- **没有可跟随的聊天模型时**：回退设置里的 `chatModel` + `vramMode`（默认仍是 `qwen3vl:4b` + `eco`）。探测缓存 4 秒，失败静默回退，不挡正常聊天；向量模型不受影响。
- **默认关，对没装本地路由的用户无影响**：不勾时完全不查 `/api/ps`，行为与 4.0.30 一致。

## 4.0.30 — 2026-12-14

- 支持汽水音乐（第四音源）：搜索、榜单、MPV 播放、客户端起播与客户端控制（暂停/继续、上下首、拖进度、音量），以及「模型」页的汽水卡片。
- 从「排行榜 / 搜索」点歌（含榜单「播放全部」）：客户端档位也统一交给 MPV 播放 —— 客户端正在放会先停下来，状态栏与控制条随之交给 MPV；机器上没有 MPV 时回落到客户端投递（当前源直投，别的源按歌名搜一版）。

## 4.0.29 — 2026-12-13 · 没有模型 / 没有向量模型，一律不算

换一台没装模型的机器，插件以前会照旧按配置里的模型名每轮去发请求、拉榜、起子进程，全是注定失败的「空算」。这一版把判断统一到一处，所有依赖都先看设置、再看本机清单，缺一个就直接停，不浪费 CPU。

- **模型判定改成「双核对」**（`src/ollama.js`）：新增 `chatModelPresent(cfg)` —— `modelSource=none` 直接 false；`cloud` 且配齐了直接 true；本机则要求 `chatModel` 有值 **且** 这名字真出现在启动预热的那份模型清单（`data/ollama-cache.json`）里。缓存还没建时一律放行，避免误杀正常机器。`hasModel` 统一走它。新增 `hasEmbed(cfg)`：`embedModel` 有值且清单里确有这个向量模型才算有。
- **卡④「别人怎么说」没模型就不再解析**（`src/panel.js`）：评论本身照取照显（`commentState` 不受影响），只在「她看完说几句」这一步判断 `hasModel`，缺模型直接置 `no-model`，不再每轮发注定失败的生成、也不再失败即重试。
- **设置页两个模型下拉都有「不使用」空项**（`src/settingspanel.js`）：`embedModel` / `chatModel` 首项固定 `{value:'', label:'不使用'}`（英文 `Not used`），新机器上也看得出「当前没用」；`settings.schema.js` 两项默认本来就是空串，默认配置即「不选任何模型」。
- **推荐卡：所有入口一起停**（`src/recommend.js`）：`generateRecommend` 入口加 `hasEmbed` 门，没向量模型直接返回 `{ok:false, reason:'no-embed'}` —— 面板、递歌后刷新、换榜、启动预热等 7 个调用点全部覆盖，不再拉榜、不再 spawn 子进程；`src/panel.js` 推荐卡同时改标 `no-embed`（前端已有「向量模型没接上」文案），盘上旧结果照显。
- **向量侧的其余分支同样停算**：拉榜后的差额补向量（`src/chart.js` 跳过 `warmVectors`）、自动全量向量化与手动「全部向量化」（`src/vecwarm.js` 的 `autoWarmAfterSync` 直接返回、`startWarmAll` 回 `no-embed`）、语义路由（`src/intent.js` 的 `modelOf` 不再兜底成 `bge-m3:latest`，空即不打接口，`warmVecs` / `ensureVecs` 先短路）。
- **天气点歌**（`src/wxreco.js`）：没 chat 模型就不发那 5 句生成（以前每轮白挂 25 秒超时，最后还是退回探针句）；没向量模型照旧返回 `no-embed`。
- **文案**（`src/strings.js`）：向量模型那一项说明补一句「没有向量模型时，AI 功能基本无法使用——推荐、相似度、AI 点歌这些全部停算，请先装好向量模型再在这里选」。
- **设置页新增「检测模型」按钮**（`webui/panel.js` + `src/panel.js`）：「模型与语音」卡末尾加一行「本机模型清单 / 检测模型」：点一下现场重跑 `/api/tags` + `/api/show`、重写 `ollama-cache.json`，回一份新快照并就地换掉 chatModel / embedModel 两个下拉的选项（不重建整页，提示词那边没存的改动不会被冲掉）。装完新模型、或从别的机器搬过来不用再重启宿主；连不上 Ollama 时保持上次的清单并提示地址/进程问题。扫完还会顺手说一句「可对话 N 个、可出向量 N 个」，没有向量模型时直接提醒 AI 那几张卡会停算。

### 三张账号卡：验活按钮改成「查会员时间」（用户口径 2026-12-14）

- 用户口径：QQ / 酷狗的「验证账号」不再做验活，改成手动查会员时间；网易云同样。会员时间都是从网页接口取（酷狗 `vip.kugou.com/recharge/roleinfo`、QQ `musicu.fcg` 的 `SRFVipQuery_V2`、网易云 weapi `music/vip-membership/...`），查询时若被判登录失效，就提示「登录已失效，请先登录」。
- 改法（`webui/panel.js`）：
  - 酷狗 `kgVerify()` → 只调 `kugouVip {force:true}`，成功写 `kgVip` 并提示「会员时间已更新」；错误里带 登录/token/凭据/30020/重新扫码 的，前面加「登录已失效，请先登录 —— 」。
  - QQ `doProbe()` → 只调 `qqVip {force:true}`，同上；文案补「查会员时间 / Checking membership」。
  - 网易云 `verify()` → 只调 `neteaseVip {force:true}`，同上；文案补「查会员时间 / Check membership」。
- 自动刷新仍按上一条：只在登录成功时刷缓存；打开卡、轮询、放歌都不刷新。
- 实测：`kugouVip{force}` 返回 `ok=true, endDate=2027-01-04`，宿主 01:36:06 重启，`58123` HTTP 200。

### 网易云卡：打开不再自动验活（用户口径 2026-12-14）

- 去掉 0.2.49 遗留的「reload 里 snapshot 之后自动 `neteaseProbe`」逻辑，`webui/panel.js`、`web.html`、`web-search.html` 三处对齐。
- 现在打开卡只读现有登录态 + 会员到期缓存；要真验仍走卡片上的「验证」按钮。
- 效果：状态行那个「登录有效（… 验过）」的时间不再被每次开卡改写成当前，停在上一次真正验活的时间。

### 酷狗 token 24 小时先判失效（用户口径 2026-12-14）

- 背景：用户实测酷狗 token 基本 24 小时整就失效、每天要重新登录一次；QQ 像是 48 小时还没验证。
- `src/kugoupanel.js`：新增 `KUGOU_TOKEN_TTL_MS = 24h`；`kugouSnapshot` 多两个字段 `loginStale`（票龄 ≥ 24h）与 `tokenAgeMs`。
- `src/playlink.js` 的 `kugouUrl`：真去取链之前先判一次 —— 票龄满 24 小时 + 这首是付费/会员歌 → 直接回 `needLogin + preJudge`，错误句写「酷狗登录已满 24 小时自动失效（会员本身到 X 仍有效）：这首是会员歌，请重新扫码登录后再放」，不再白等一轮 30020。免费歌、明确没会员、`opts.free` 那几趟都不拦。
- `webui/panel.js`：酷狗状态行到点先显示 `· 登录已失效（已满 24 小时）`，压过「登录有效」。
- 自测：假票龄 25 小时 → `loginStale=true`、会员歌 `preJudge=true` 并给出提示；新票 → `false`；免费档不被拦。

### 账号卡：登录状态 + 验活时间一起写在会员日期后面

- 用户口径（2026-12-14）：播放歌曲时检测到登录已失效，状态栏那行会员日期后面要写出来；有效的时侯写「登录有效」，并带上验过的时间。
- 新增 `src/authlost.js`，落盘 `data/auth-lost.json`：每家记一条 `{ state:'ok'|'lost', at, why }`。
  - `markAuthLost(kind, why)`：放歌/验活被判失效时写（`playlink.js` 网易云 `neteaseLoginHint`、酷狗 30020 与匿名 128k 两处；`qqpanel.js` 的 `qqLoginExpiredHint`）。
  - `markAuthOk(kind)`：验活通过 / 重新登录成功时写（酷狗 `kugouProbeToken`、`kugouFetchToken`；QQ `qqFetchLogin`；网易云 `neteaseFetch` / `neteaseProbe`；三家 `*Clear` 也撤掉）。
  - 老结构 `{at, why}` 兼容：带 why 的算失效，没 why 的算有效。
- 快照多两个字段：`loginLost`（布尔）和 `loginOkAt`（时间戳；没验过就退回「取 token / 保存登录态 / session 读入」的那个时间）。
- `webui/panel.js` 三处 `kgVipShort / vipShort / qqVipShort` 在会员日期后面补一句：
  `· 登录有效（12-13 20:xx 验过）` / `· 登录已失效` / `· 登录待验证`（没有登录时间也没验过时）。

### 酷狗登录窗口：开出来不再自动放歌

- 用户口径「酷狗登录页面可不可以不用歌曲，每次登录都放歌」——登录走的是酷狗首页，首页自带播放器一开就出声。
- 新起的调试浏览器加 `--mute-audio`（整个进程静音）；复用旧窗口那种情况不再处理（用户口径：旧窗口不会一直开着，用完就关）。
- 只影响这个登录窗口，正常播放走的是 MPV，不受影响。

### MPV 下载：先判三个源通不通，按响应毫秒挑最快的那个下

- **下载源从一条变成三条**（`src/kugoupanel.js`）：① SourceForge 官方 RSS 最新包 ② GitHub 上 shinchiro 的官方 Windows 构建（`mpv-x86_64-*.7z`）③ SourceForge 直连 `downloads.sourceforge.net`。以前只认 RSS 那一条，那条一挂整条下载就废。
- **新增 `kugouMpvProbe`**（面板 `kugouMpvProbe` 方法）：三个源各要 16 KB 判「通不通」，按来的毫秒数排序 —— 用户口径「不用测速，连通就用返回的秒数判谁快」。实测本机：GitHub 1889ms ✓、SourceForge 直连 5913ms ✓、SourceForge 官方 10.7s 超时 ✗。
- **下载前必须过这道闸**（`kugouMpvDownload` 收 `url/file`）：按钮还是那个「下载 MPV」，点下去自己先探一遍三个源（各 16 KB 判连通，按返回毫秒排序），挑最快那条直接下，界面上只留「正在检测下载源…」→ 进度，不额外给用户看一堆源；一个都不通就一句「三个下载源都连不上，稍后再试」。后端自动下载（还没装 MPV 时）也自己先探一遍。
- 三个页面（`webui/panel.js`、`webui/web-search.html`、`webui/web.html`）的 `dlMpv` 同步改了，进度条那一套没动。

### 放歌前的账号总闸：登录、会员分两条判，没会员先走免费档

- **新增 `src/acctgate.js`**：`accountOf(src, cfg, opts)` 一次给出 `{ login, vip, endDate }` —— 登录态和会员态分开看（用户口径：有些免费歌没会员也能放，不能一刀切）。三家各读各的本地缓存、不发请求：网易云 `netease-vip.json`、酷狗 `kugou-vip.json`（按 userid 对上才算）、QQ 会员缓存；读不到一律 `null`（未知），不许当成「没会员」误杀。另有 `freeTier / loggedOut / accountNote` 三个小工具。
- **取链按总闸挑档**（`src/playlink.js`）：
  - 网易云 `neteaseUrl`：已登录 + 明确没会员 → 只试 128k 这一档。免费歌 128k 就是整首（实测《晴天》免费版 416ms 拿到 128k）；VIP 歌本来也只会回空链，以前要先白等 320/无损两档。
  - 酷狗 `kugouUrl`：明确没会员 → 直接要 128k 的 hash，不去要 sq/320（那两档只会回 30010 或 30 秒试听）。
  - 网易云「code=200 空链」的归因也修了：没会员时只试免费档，这种情况要说「这首要会员」，不能再报「限流」（实测 VIP 歌 186016 现在正确回 VIP + 305ms）。
- **播放入口只判一次**（`src/playerplay.js`）：`playOnce` 开头判一次账号态并记 `acct` 事件（`note` = 未登录 / 没会员（到期日）/ 会员（到某日）），MPV·酷狗的降档链在没会员时直接从 128k 起，不再 sq→320 空跑两轮。

### 全网搜索：VIP 歌终于也亮角标

- **搜索栏每一行补 VIP 角标**（`webui/panel.js`、`webui/web-search.html`、`webui/web.html` 的 `netRowOf`）：后端 `searchOne/searchAll` 其实一直按各家字段判过（网易云 fee 1/4、酷狗 PayType 3、QQ pay_play），但搜索结果行只画封面/歌名/歌手/时长，这个 `vip` 字段被丢了，看着像「全网搜索不标 VIP」。现在照榜单那一套同一枚 `npr-vip` 角标（`1` 显示 VIP、`2` 显示「付费」），只加标识、不改排序也不动点击行为。
- 实测「夜曲」三栏：网易云 15/58、酷狗 21/44、QQ 19/46 条判为 VIP，周杰伦那条在三家都亮；以前是这三栏一条都没标。

### 微软在线语音：先找准 python，再补音量与起播核对

- **python 不再只认 PATH 里的 `python`**（`src/edgevoice.js`）：宿主从终端继承 PATH 时，排在前面的可能是沙箱运行时 / 商店 stub 那种没装 edge-tts 的 python，合成直接 `no-module`、一声不出。新增 `pythonReady()`：依次探 `NP_PYTHON` → 本机 `Python3x` 绝对路径（`%LOCALAPPDATA%\Programs\Python`、`%ProgramFiles%`、`D:\Py31x`）→ PATH 里的 `python` / `python3` / `py -3`，谁 `-m edge_tts --version` 真能跑就用谁，并缓存路径。`synth()` 用解析出来的可执行路径启动，不再碰运气。
- **播放脚本补两处静音隐患**（`py/playmp3.ps1`）：显式 `Volume = 1.0`（MediaPlayer 默认不是满音量，个别机器记成 0 时脚本「放完退出」却没声）；`Play()` 后 1 秒核一次 `Position`，还在 0 就重开再放一次（设备没醒/句柄失效的兜底）。
- **断了也不再一声不出**（`src/speak.js`）：微软链路失败（没 python / 没装 edge-tts / 联网失败）退回系统自带 TTS，结果里带 `fallback`，日志记 `edge-fallback`；音色不对，但至少能出声。

### 网易云歌词：没会员也能取，空结果分清「需登录」和「真没词」

- **多端点降级取词**（`py/lyric.js`）：新 `lyric()` 依次试 `api/song/lyric`、`api/song/lyric?os=pc`、`api/song/lyric/v1`（v1 的逐行 JSON 用 `v1ToLrc` 转成 LRC 明文，后面的 `clean` / `parseTimed` 才认得），任一有词就收工。带票取不到时再**匿名重取一遍**——票过期挡住的这种情况就绕过去了。
- **「暂无歌词」不再当正文**：平台对没词 / 没版权 / 限会员的歌会给一行 `[00:00.00]暂无歌词` 当占位，以前会被原样当歌词显示；现在 `clean()` 直接丢掉这类占位行。
- **空结果按账号态归因**：带 `nolyric` / `uncollected` → 「这首歌网易云没提供歌词（可能限会员或无版权）」；匿名且没票 → 「这首的歌词要登录网易云后才能取到」；带票且接口被挡（403/460/非 200 code）→ 「网易云这次没放歌词（可能要登录或稍后重试）」；其余才是「真没词（版权受限或纯音乐）」。
- **明确没词的歌不再每 15 秒重打接口**（`src/lyricfeed.js`）：`lyricDead` 记住这首，换歌才清；「要登录」这类可恢复的仍按原退避重试。
- **歌词缓存改放「下载目录\歌词」**（`src/lyricstore.js` + `src/lyric.js`）：落点跟着设置里的下载目录（默认 `D:\陪听MP3`）走，改成 `<下载目录>\歌词\`；改设置就跟着新目录，整个 MP3 目录删掉歌词一起没，别人清理不用再记第二个位置。老版本 `data\lyrics\` 那批文件（本机 478 个）第一次用到时自动搬过去，搬不动的留在原地不影响读写。
- **实测**：「晴天」带票 / 匿名都是 30 行正文 + 50 条时间轴；不存在的 id 以前会显示「暂无歌词」，现在正确回 `nolyric:true` 并带上面那句提示。

### 发版收尾：三处自检暴露的问题（2026-12-14 夜）

- **QQ 匿名搜索换到 musicu（老公共口已整条 500）**（`src/qqpanel.js`）：`c.y.qq.com/soso/*`（`search_for_qq_cp` / `client_search_cp`）今天三条路径全回 HTTP 500、空 body，没登录时 QQ 搜索、评论一起挂。实测 musicu 的 `SearchCgiService` **不带凭据也能搜**：ct:11 + cv:1003006 走 GET，10 条 / 45507 总量（同一份 body 用 POST 会回 code 2001，所以匿名单走 GET）；登录态仍走 POST。`qqSearch` 改成「先 musicu（有凭据用凭据，没凭据匿名）→ 搜不到才退回老公共口」。实测：匿名 10 条（七里香 mid 004Z8Ihr0JIu5s / albumMid 003DFRzD192KKD）、登录 45507 条、评论总量 125602 条恢复。
- **QQ 搜索只留 musicu 一条链路，老 soso 口整条删除**（`src/qqpanel.js`）：`c.y.qq.com/soso/*`（`search_for_qq_cp` / `client_search_cp`）今天三条路径全回 HTTP 500、空 body，已不保留兜底（`searchPublic` / `SEARCH_API` 一并删掉）。搜索固定走 musicu 的 `SearchCgiService`：有凭据 POST 登录态、没凭据 GET 匿名（ct:11 + cv:1003006，空 uin/authst 不能塞进 comm，塞了会回 2001）。QQ 对匿名请求有随机风控（同一份请求间或回 code 2001），所以空结果自动重试两次（400ms / 1.2s）。实测：匿名 10 条（七里香 mid 004Z8Ihr0JIu5s）、登录 45507 条、评论总量 125602 条。
- **歌手头像的 QQ 一路也换到 musicu**（`src/artistcover.js`）：老的 `c.y.qq.com/soso/search_for_qq_cp` 已死，改成 `search_type=1` 搜歌手，优先取 `singerPic` 直链（http→https），取不到再用 `singerMID` 拼 `T001R300x300`；风控空结果同样重试一次。实测「陈奕迅」拿到 mid 003Nz2So3XXYek、头像 HTTP 200。
- **此刻页封面不再要切页才出来**（`src/panel.js`）：自动连播到的新歌常是「先显示首字，切一下页才出图」—— 因为补图只挂在「点歌」那条路，MPV 自己往下放时没人去取。现在快照发现当前这首没有封面记录就异步补一次（`coverLookupTracks(limit:1)`，同曲 5 分钟内只补一次，不阻塞快照），补到的写进 `data/covers.json`，下一轮 6 秒轮询就直接读出来画上。
- **全量回归能跑完了**（`local\_scratch\_t_all.mjs`，不进仓）：单例加 100 秒上限（`T_ALL_TIMEOUT_MS` 可调），超时就杀、记 TIMEOUT，不再被 `_t_dbcheck3` 那种十几分钟不出声的用例整停；新增「环境组」（要桌面诊断报告 / CDP 截图端口 / 图片服务 / 本机 ollama 的那些一次性探针）默认跳过，点名才跑。顺带修了两个自己过期的用例：`_t_envprompt` 里把版本号写死成 4.0.25（升版后必挂），`_t_launchgate` 子进程用相对路径 import 指到了仓库外。
- **「验过」时间只由真验活/登录写**（`src/authlost.js` + `src/playlink.js` + `src/qqpanel.js`）：放歌顺手确认成功，只撤「登录已失效」这条，不再拿放歌时刻冒充验活时间（`markAuthOk(kind,{touch:false})`）。卡片上的时间回落到真实凭据时刻：酷狗存 token 那一刻、QQ 存登录态那一刻、网易云 session 读进来那一刻；等下次点「查会员时间」或重新登录才刷新成新的验活时间。
- **自测不再改写真实账号状态**（`_t_kugou_state` / `_t_authlost` / `_t_viphint` / `_t_kgttl`，不进仓）：这几个用例会调 `markAuthOk` / `markAuthLost`，之前直接落在真实 `data\auth-lost.json` 上 —— 假 token 跑一遍就把酷狗写成「有效」、提示用例跑一遍把 QQ/网易云写成「失效」，账号卡跟着判断错。现在各自开临时 `NETEASE_DATA_DIR`，会员缓存照抄一份进去，跑完不留痕（实测跑前后真实文件一字不变）。
- **「登录已失效」不再一挂到底**（`src/playlink.js` + `src/qqpanel.js` + `src/authlost.js`）：这条之前只在「被判失效」时写、从不清，一次取链失败（会员歌没给链、节点 403）就一直挂着，明明账号还能用也显示失效。现在网易云、QQ 取到直链（含试听档）就算「此刻登录有效」并撤标记；同一家已经是 ok 且十分钟内刚记过的不重复落盘，不跟着每首歌写文件。实测两家的取链今晚都正常（QQ 回 320k 直链、网易云回整首），卡片上的失效记录已按实测清掉。
- **酷狗会员判定取错字段（真 bug）**（`src/acctgate.js`）：总闸读的是 `v.vipEndTime`，而缓存 `data/kugou-vip.json` 里到期日叫 `endDate` → 永远取到空串，会员被当成「没会员」，会员歌全被压到 128k。改成按 `endDate`（兼容 `musicEndDate`）读，并认 `expired` 标记。
- **降档说明补到匿名兜底那条路**（`src/playlink.js`）：用户选的音质（如 320）在酷狗没资源（30010）时，以前只有「换 hash 再取」那条路会说「自动降到 128k」，落到匿名 128k 兜底就悄悄降了。现在兜底也带 `dowgraded` 和同一句提示，不静默降质。
- **QQ 登录失效提示补 `live:false`**（`src/qqpanel.js`）：没有会员记录那一路返回对象缺这个字段，调用方判断「会员仍有效」会拿到 `undefined`，补上明确布尔值。
- **新模块登记进块清单**（`src/manifest.js`）：新增 `auth` 块收 `acctgate.js` + `authlost.js`（登录/会员总闸 + 登录状态记录），结构自检「每个 src 模块都有归属」恢复通过。
- **测试口径**（`local\_scratch\_t_all.mjs`，不进仓）：字幕窗那一组（`_t_lyric*` / `_t_c` / `_t_case` / `_t_drag` / `_t_k` 共 18 个）默认不再进全量 —— 它们会真的拉起歌词窗并写本机字幕窗设置；要碰那块代码时点名跑单个。

### QQ 音乐：按会员状态决定取链，没登录不再一站到底

- **没会员直接走免费链**（`src/qqpanel.js`）：`qqVkey` 开头新增会员判断 `qqVipLive`（只读本地 `data/qq-vip.json`，不发请求；还没查过时补查一次 `qqVipInfo`，它自身带 30 分钟缓存）。会员明确到期 → 尝试顺序直接变成「128k → 试听 60 秒」，一个 320/无损/APE 都不打：免费歌 128k 本来就是整首，会员歌反正只回 RS02。落到试听也不再核会员、不再尝试续票，直接按「会员到期」回。
- **没登录时不再死等**（`src/qqpanel.js` + `src/playerplay.js`）：`qqVkey` 没 uin/qm_keyst 时照旧回 `no-login`，但多带 `crossAny`；`playOnBackend` 发现「MPV·QQ + 没登录」就无视调用方的 crossSource 参数，直接把网易云/酷狗并行搜起来，免费歌照样整首放。换源成功的提示改成「《歌》QQ 音乐没登录 · 已用网易云放（那边免费）」，并把 `needLogin` 一路带回面板，提示去登录。
- **实测记录**：QQ 已封掉匿名取链 —— `musicu.fcg` 的 vkey（uin=0 / loginflag=0 / 无 Cookie 等 8 种组合）一律回 `invalidq`，老接口 `fcg_music_express_mobile3.fcg` 回 `104003 merror`。所以「没登录放免费歌」只有两条路：换源，或本机 QQ 音乐客户端还保持着登录。

## 4.0.28 — 2026-12-13 · 下一首走推荐 + 语音开关自动点歌

- **「下一首 / 换一首」＝直接推荐下一首，且不打断自动推荐**：`src/world.js` 新增 `playNextRecommend({exclude})` —— `pickNext` 取推荐（排除正在放的那首）→ 走 `her-offer` 这条来源线（`markOrigin` 清掉上一轮的 closed / next / verify）→ MPV 按 `p.source` 选后端、客户端档走 `playSong`；放失败用 `peekChain()` 的快照还原，避免留下等不到落地的 pending 把接力弄断。`src/tools.js` 的 `netease_ctl` 在 `action=next` 且接力开着时先走它，挑不出来才退回原来的队列切歌。
- **新增语音命令「打开 / 关掉自动点歌」**（`netease_chain`）：以前插件里根本没有开关接力的入口，说这句必定打不开。现在 `on=true` 只改本次运行态（**不写盘、不动设置页的勾**），随后立刻按卡片现在口径（来源 / 榜 / 歌单）挑一首放出来；挑空就隔 2.5 秒重挑、最多 12 手，真放上了才回话（`world.ctx.chainRetryMs` / `chainTries` 可调）。`on=false` 只关本次运行态；不带 `on` 只报现状。语义路由新增 `chain.toggle`，例句补到 18 条（打开自动点歌 / 自动接歌 / 接力点歌 / 自动推荐 / 关掉、别自动接了…），以及问句（「自动点歌还开着吗」）只报状态、不当成要打开。
- **CHANGELOG 结构规范化**：`# Changelog` 移到文件首行，之后一段一条 `## 版本 — 日期`；4.0.27 / 4.0.26 补日期，4.0.25 及以下补日期，重复的两条 4.0.26 合成一条（第二条降为「同版另记 · 语种落地」）。商店那份「更新说明」按版本+日期配对，之前大多空白就是因为这些条目没日期 / 重号 / 位置在 `# Changelog` 之前。
- **仓库清理**：`_t_*.mjs` 测试脚本全部移出 Git 跟踪（本地文件保留在 `local\_scratch\`，`.gitignore` 已挡住），仓库根目录只留开发/发布必需的脚本（`_gen_describe` / `_build_web` / `_check_env` / `_export_config`）；`package.json` 的 `scripts.test` 一并删除。克隆本仓库的人没有测试脚本，也不需要——发布包（141 文件 / 1.4 MB）里从来没有它们。

## 4.0.27 — 2026-12-12 · 点歌认源认 ID + 插队 + 全部向量化

本轮主要是「点了这一版就该放这一版」和「一批点歌按顺序接上」。汉化/排版的零碎改动不再单列。

- **点歌带「源 + ID」，只认榜上那一条**：以前点歌只传歌名+歌手，插件只能拿**当前后端**重搜，那个版本不在这个源就永远点不上（QQ 独有的版本用酷狗放 → 报没有这首歌；点《演员》→ 搜成 128k 的别版）。现在前端 `idsForSource()` 按音源取这一家自己的键（QQ `songmid`+`mediaMid`、酷狗 `hash`+`albumId`+`mixSongId`、网易云 `id`），有就直接放、没有再走搜索；榜单条目（`src/chart.js` 的 `carryIds`）和跨平台页（`src/crossup.js` 每行带 `carry`）都把这些键一并带下来。跨平台「点整行」和「点某一家小图标」现在落到同一条；AI 侧 `netease_play` 参数新增 `source`（和 `id` 必须一起填），`src/tools.js` 见到源+ID 就直接切到那个源的后端放且不跨源；搜索/版本候选的清单用 `setListing` 连源和 ID 一起登记（`src/intent.js` 报「第几条」「全都放」也带着源+ID 下去）。
- **版本后缀匹配放宽（《我好想你 (苏打绿版)》/《花妖》那类）**：`src/playlink.js` 新增 `VERSION_TAIL_RE` / `isVersionTail` / `titleWithVersion` / `versionTokens` —— 括号里「……版」（苏打绿版、演唱会版、重制版…，8 字以内）都算版本标记，候选名 = 查询名 + 版本后缀也放行；mpv-qq 那条彻底一条都对不上时，剥掉括号用底名再搜一次（`baseTitleOf`）。`src/lastsongs.js` 挑缓存时先按歌手定死、再按版本词对齐、最后按连括号的全名对齐，别让《花妖》和《花妖 (女生版)》互相顶替。
- **QQ 只给 60 秒试听 → 先换源放整首**：`qqVkey` 掉到试听档时不再直接把片段放出去，先当「这个源没有」交回 `playOnBackend` 去跨源；跨源也没换到整首才带 `allowPreview` 回来放这段，并在结果里说明。文案按用户口径改成「QQ 音乐会员登录已失效，请重新登录（会员本身到 x 仍有效）」，换源成功时**两样都说**（面板 `noticeOf` 一并带 `switchedTo`）；以前「只能试听 60 秒」那句不再挂在换源成功的结果上。
- **点歌插队（排行榜前十要一首接一首）**：`src/mpvio.js` 的 `enqueueUrl` 认 `meta.insertOffset` —— 第 2 首插到「当前这首 + 1」、第 3 首紧跟第 2 首，老队列整体往后挪，不等它们放完；窗口映射 `state.win` 与随机顺序表 `orderCache` 同步后移。`ensureOrder()` 另修一处：随机模式以前只要队列长度一变就**整队重洗**，新排的十首全被打乱；现在随机只对原来那一批生效一次，后来的按排入先后接在后面。批量上限 `world.playAskAll` / `tools.playBatch` 从 5/8 放到 20（之前「前十」在 `slice(0,5)` 处就被砍掉了）。
- **队列当前项对齐真在放的那一首**：`src/mpvio.js` `status()` 在 `applyPlaylist` 之后，再拿 MPV 当前项实际加载的 `filename` 按 URL/hash/id 反查队列（`findQByUrl`），认出来以它为准 —— 修「后台点了《晴天》，此刻页名字还挂着上一首」。
- **页面点的「具体一版」不让本地同名文件顶掉**：`localFile:false` 现在由前端（搜索页三栏 / 榜单 / 跨平台）和 `panel.js` 的搜索结果点播一起带，`src/playerplay.js` 只有在 AI 按名字点歌时才走本地优先。
- **播放列表按钮常亮**：`webui/panel.css` 里「没在放」不再整行 `opacity`，改成逐枚按钮压暗，`.np-ctl-list` 保持常亮、照样能点开队列。
- **「全部向量化」+ 自动补差额（新增 `src/vecwarm.js`）**：播放器卡歌单选择下面新增一行 —— 按钮「全部向量化」把盘上三源所有榜（约 8000 首 / 13918 行，按歌名+歌手去重）一次补齐，`CHUNK=500` 后台跑、进度写 `data/vecwarm.json`，前端 3 秒轮询 `playerSet` 显示「正在补 x/y」；勾上「以后每轮拉榜完自动补全部」就在 `chartsnap.js` 整轮同步末尾（跨平台 digest 之后）自动补差额，不勾还是默认只补勾选榜新增。`vecWarmStatus()` 只 `statSync` 看库文件大小 + 读上次汇总，不解析 44 MB jsonl。实测全量 13918 行 / 去重约 8400 首、全命中 1325 ms（再跑一轮 782 ms）。
- **卡① 提速定稿（用户验收「完全不卡」）**：`src/recommend.js` 画像仍取历史前 100、输出仍随机 5，候选改成**每次随机 200**（原来 100，且满 5 批才重抽、中间复用同一份）；`REC_TTL_MS` 60 分钟 → **10 分钟**（向量热算约 60 ms，但也不能归零：面板每 20 秒刷一次，会看着卡片乱跳）；`reco-pool*.json` 那套池缓存整段删掉，只留批号计数。实测冷启+首算 628 ms，之后每次换一批 42–52 ms。
- **酷狗带图评论不再固定第一条**：`src/kugoucomment.js` 带图也走「点赞前 5 条随机抽」，不足 5 条有几条抽几条；一条带图的都没有才退回纯文字（4.0.26 已加的退路不变）。

## 4.0.26 — 2026-12-11 · 网页重构（一页三标签 + 此刻页重做）

本轮网页改动合并成一条（版本从 4.0.25 直接到 4.0.26，中间的细碎改动不再单独记）。

- **一张网页三颗标签**：顶部标签条为「此刻 / 记忆 / 榜单」，三页共用一张页、一套 `panel.css` / `panel.js`；没点过的页第一次点才 mount。老地址 `/`、`/rank`、`/now`、`/search`（含 `#now/#rank/#search`）都回同一张并按路径落标签，`web-search.html` 同步成同一份，老收藏不 404。
- **记忆 / 榜单播放条归位**：三页合并后这两页的底部播放条一度被挤没（每页容器只给 `min-height:100%`，内层纵向 flex 算不出高度）。现在 `#root` 固定 `calc(100vh - 47px)` 不滚动、每页 pane 给足 `height:100%`，两页底部条恢复。
- **「此刻」页单栏 + 带框播放窗**：去掉左栏，页面一条竖列；播放控件回到顶部原位，外面一圈 1px 边框吃 `var(--accent)` 主题主色、圆角 12。窗口内左边一张 208（原 52 的 4 倍）圆角封面，所以 header 那张 52 小图不再显示，同一首不摆两张；右边上面是「谁此刻在陪听」/《歌名》歌手，下面是那排按钮（识别徽标 / 上下一首·暂停·播放列表·随机 / 音量·进度·下载）。
- **左栏细节（按用户逐条口径）**：页名位置改成「菱此刻在陪听」（字号照原「此刻」15/600）；识别方式那行小字「识别 · MPV 命名管道…」不再显示，只留两枚播放器徽标；上一首 / 暂停·播放 / 下一首 / 播放列表 / 下载全改成 SVG 图标（播放键 44 圆底吃主题主色，其余 34 圆钮），下载跑进度时那格临时显百分比、跑完挂回图标；播放模式也从文字改图标（照「记忆 / 榜单」页播放条那套线描：关闭=斜杠圆、循环=双箭头环、随机=交叉箭头、单曲=环里带 1；关=灰、开=主题色）。
- **控制条分行（用户口径「位置不对」）**：原来全丢进一个 flex-wrap，徽标会把「上一首」挤到第一行右端；改成纵向三行 —— 徽标一行、五个按钮一行居中、音量与进度各一整行、下载单独一行。
- **网页版「换一批」没反应的根因（用户报）**：`/api/invoke` 走 `panelInvoke(cfg, panel, method, args, lastCtx, null)` —— 世界那一栏永远给 `null`，而 now 面板的 `recoRefresh` / `wxRecoRefresh` 要 `world.recoRefresh()`，于是每次点都回「世界还没就绪」。修法：`startWebApi(cfg, ctx, world)` / `noteCfg(cfg, ctx, world)` 多收一个世界实例，`world.js` 里改成 `startWebApi(c, this.ctx, this)`、`noteCfg(c, this.ctx, this)`，`webapi` 存 `lastWorld` 并原样传给 `panelInvoke`。
- **卡①~卡⑤ 边框取「AI 行」色（用户口径「要点不一样的」）**：卡片边框走 `var(--accent-2, #f2762e)`（= 设置页「AI 行」那一格，`accent-2`），播放窗那条边线仍走「当前歌词」（`accent`）。当前主题下是 玫红 × 橙 两色：播放窗/播放键 `#d92d7a`，五张卡 `#f2762e`。
- **榜名小格按音源上色（用户口径「用每个源的颜色」）**：卡① 的榜名（热歌榜 / 民谣榜 …）按源分三色 —— 网易云 `#c62f2f`、酷狗 `#1a8fe3`、QQ `#21a861`，与「记忆」页那三枚标签同一套色；取源时先看 `it.source`，没有就按 id 形状反推（`songmid/mediaMid` → QQ，`hash/mixSongId` → 酷狗，其余网易云）。快照原先把 `source` 剥掉了，`src/panel.js` 的推荐项与 `recommend` 对象各补回一个 `source` 字段。**卡⑤（天气卡）同一条**：挑中那首与列表项的榜名小格也按源上色（`it.source` / `cd.source`，缺了同样反推），并顺手删掉卡⑤ 里重复输出榜名的那行，只留一颗标签。卡⑤ 的候选（`wr.next.cands`）原先只带 `from/rank/sim` 不带音源，`src/wxreco.js` 的 `cands` 映射补了 `source`，否则前端拿不到源只能全灰。
- **语义向量库键口径换过一次（体检顺带修）**：`data/intent-vec.json` 是 `{meta, items}` 新格式，键从旧的 12 位短键改成 40 位整条 `sha1(model|text)`，但老短键没清、留在库里永不命中（473 条里 310 条是死键）。`alignVec()` 现在即使 meta 一致也按 `KEY_LEN=40` 清一遍死键；`_t_vecchk.mjs` 重写成直接读新格式、例句从 `CAPS` 取（旧脚本把能力 id 也当例句，虚报成 249 条）。实测清完 473→163 条、维度 1024、163 条例句全部命中。
- **卡④「没找到这首的评论」（用户报《父亲的散文诗》徐俊雅）**：这首在酷狗有 1649 条评论，但**一条带图的都没有**；开了「带图评论」时旧逻辑两轮都挑不到图，直接判 `no-pic-comment`，卡④ 就显示「没找到这首歌的评论」。现在带图优先、挑不到就退回纯文字（`hasPic=false`、`noPic=true`），不再让卡片空白；失败负缓存里那条也清掉了。QQ 那边 0.2.76 早就做了同样的退路，酷狗一直缺这条。
- **「此刻」页播放列表按钮常亮（用户口径）**：这颗按钮原来跟着后端能力置灰（`caps.list` 只在 MPV 后端为真），MPV 没起来就是灰的、点不动。现在 `ctlPaint` 里 `btnList.disabled` 恒为 `false`、标题清空，没开 MPV 或用客户端后端也能点开队列抽屉（队列空就显示「队列还是空的」）。播放模式那颗仍按 `caps.mode` 走。
- **右主区卡片改两行（用户口径）**：卡②「她听这首歌时」与卡③「她听完什么感觉」并排一行，卡④「别人怎么说」单独占一整行；`np-cols` 由 flex 换成两列 grid，第三张 `grid-column: 1 / -1`；两栏改成 `align-items: stretch`，卡②卡③高度拉齐。
- **主题色跟歌词窗走（用户口径「主题色从『当前歌词』那一格取」）**：网页版原来只有 `#c2601f` 兜底（橙色），跟宿主对不上。现新增 `src/lyricwin.js → lyricThemeColors()`（口径和歌词窗完全一致：勾了「跟随宿主主题」就按 `themeMap` 去宿主配色取，没勾就用自己存的颜色），`src/webapi.js` 新增 `GET /api/theme` 原样吐出去；前端 `panel.js` 启动时取一次写成 `--accent / --accent-2 / --ink / --line / --sheet` 等 CSS 变量，页面重新露出来时再取一次。当前宿主主题「大肥鱼 · MiniMax · 浅色」，当前歌词 = `accent #d92d7a`，边框与播放键就是这个玫红；兜底值也先改成 `#d92d7a`，等宿主重启后由接口接管。
- **四格封面那条被否**：中途做过 2×2 四格（同一张封面切四个象限），用户口径改成「一张图放大到 4 倍」，已按后者定稿；顺带修过封面没关进容器、铺满整屏的问题（补 `position: relative; overflow: hidden`）。
- **卡片高度**：推荐 / 天气宽卡与三张卡都按内容高度，不再被 flex 拉出大片空白。
- **实测**：`http://127.0.0.1:58123/#now` 顶部橙框窗口，在放《晴天》时 2:04 / 4:30 可拖、音量正常；记忆页统计 + 最近播放 770 首 + 底部播放条；榜单页三家榜目录 + 热歌榜 200 首 + 底部播放条。`_t_webjs`（2 script 块 0 语法错误）、`_t_manifest` 全过。
### 同版另记 · 语种落地

语种落地：酷狗榜单与搜索带语种标签，「点名要粤语版」走搜索选版链，通用语种点歌仍走榜。

- **榜单快照带语种**（只有酷狗有）：`src/chartsnap.js` 的 `row()` 改成有 `it.lang` 才写短键 `l`（没有就不写，省体积）；`fetchKugou` 每条读 `trans_param.language`。全量重取 56 个酷狗榜：5808 条里 5804 条有语种（4 条源缺失），23 种标签，国语 3314 / 英语 723 / 粤语 518 / 纯音乐 336 / 韩语 233 / 日语 164 / 闽南语 144 / 泰语 101 / 越南语 100……。网易云 65 榜、QQ 29 榜源接口无单曲语种（QQ 单曲页有数字码但批量接口不返回），保持无标签、不冒充。
- **搜索带语种**：`src/kugoupanel.js` 的 `kugouSearch` 每条加 `lang`（读 `trans_param.language`）；`src/searchpanel.js` 的 `KG_FIELDS` 有 `lang` 才写。实测「粤语歌」60 条全粤语，「富士山下」59 条里粤语 48 / 国语 5 / 纯音乐 5 / 日语 1。
- **搜索按语种筛（酷狗优先）**：`src/world.js` 的 `searchPick({keyword, limit, lang})` 三源并发后，把**酷狗**这一栏只留该语种、排在最前面（配额给到 9 条）；网易云 / QQ 没有单曲语种标签，但不整栏丢掉，接在酷狗后面兜底，清单仍凑满 9 条。弹窗两个选项在指定语种时都从酷狗里挑。实测「粤语歌」=9 条酷狗粤语 + 6 条网易云兜底，「富士山下」=9 条酷狗粤语 + 网易云同名版；不带语种时仍 3+3+3 三源对比。
- **语义两条硬规则**（`src/intent.js`，优先于向量）：`LANG` 改三元组，`langOf` 同时返 `{board, label}`；新增 0d「语种 + 版」（`放《富士山下》粤语版`、`放富士山下的粤语版`、`我想听爱情转移的粤语版`、`放粤语版的富士山下`，有搜/找/查走 `search.query`、否则 `play.song`）；新增 0e「只说搜语种歌」（`单独搜粤语歌`、`帮我找几首粤语歌` → `search.query {keyword:"粤语歌", lang:"粤语"}`）。「放粤语歌」「随便 10 首粤语歌」「看粤语榜」仍走 `chart.top` 语种榜，两套不打架。
- **播放先走酷狗**：`src/tools.js` 的 songs 条目新增可选 `lang`；点名语种版时先用「歌名 + 语种」在酷狗搜 30 条、只留该语种、按同名优先打分，命中就把该版 `mixSongId/hash/albumId` 交给**酷狗后端**（当前是 MPV·网易云/QQ 时临时切到 MPV·酷狗，不把酷狗 id 塞给别的源）；这一版放不成，再按正常三源对比放原曲。实测：富士山下+粤语→陈奕迅、千千阕歌+粤语→陈慧娴、富士山下+国语→陆锦舟、Hello+英语→Adele。
- **回执与提示词**：搜索清单行显示「《名》歌手（粤语）（VIP）」，空结果显示「没搜到 XX 版」；`netease_search` 内部声明加 `lang`（对外 schema 仍只有 `netease_do` / `netease_help`）；`ENV_PROMPT.md` 加一条「点了语种原话整句给」，已覆盖宿主副本（500 B）。`describe.json` 已用 `_gen_describe.mjs` 重生成（2 工具 / 2 事件 / 1 提示词）。
- **顺带修网易云丢歌**：43 个网易云榜只存 10 首的真丢数据——`fetchNetease` 在 `tracks` 少于 `trackIds` 时用 `/api/v3/song/detail` 按 100 个一批补齐；65 榜重刷后 5439 首与实时标称一致，随后重算 crossup。
- **校验**：`node --check` 五文件全过；`_t_intent.mjs`、`_t_searchroute.mjs` 回归无漂移；新增 `_t_pickorder.mjs` 实测语种清单排序（酷狗在前、网易云兜底，不带语种仍 3+3+3）；`tools.js` / `world.js` 模块加载正常；选版打分与搜索实测均为真接口。

## 4.0.25 — 2026-12-10

对外只留两个工具，声明从 11,796 字压到 784 字；点歌链路按榜单 id 直放，升级机器自动补向量。

- **两入口**：`netease_do`（`text` 传原话，可选 `now`）+ `netease_help`（查能力）。`src/index.js` 只导出这两条；`src/world.js` 的 `tools()` 先 `_allTools = makeTools(this)`，再 `_tools = makeIntentTools(this, this._allTools)`，原 11 个 handler 一个没删，留在内部走路由。
- **`src/intent.js` 判定三层**：41 项能力 / 163 条例句的 `CAPS` → 硬规则 `hardRoute`（书名号、`点歌 A B`、`放 X`、第 N 首、语种、对比涨跌、承接“第一首/选一/全都放”）→ 向量（`bge-m3:latest` 1024 维，本地 Ollama）簇判定 `T_FIRE=0.60` / 间隙 `M_FIRE=0.02`，`CUE`/`INFO_Q` 门禁防截断闲聊。判不准回“没动”，不硬猜。
- **声明瘦身**：工具 509+323 → 261+209；事件 473 → 211（**英文描述全删，只留 zh**，宿主实测无报错）；提示词 292 → 103。`summary` 压成“听歌/查”两字（宿主列表页要读它，不能整条删）。文件 2,624 → 1,881 字节，内容合计 784 字。
- **按榜单 id 直放**：新增 `src/lastsongs.js`（`setListing`/`findListing`，TTL 10 分钟，歌名剥括号与标点后比对）。`tools.js` 的 chart handler 循环里累计 `listed[]` 并 `setListing`；cross handler 把 `risers/newSongs/movers/crossUp` 全量登记。`intent.js` 的 `doTool` 对 `netease_play` 的每条 song 命中列表就补 `id` + `artist`，全部同源时补 `preferSource`。实测：列榜后说“放两个我”“放第一首” → 3 次音乐服务器请求、按 id 直放、无重试注记；`放一首晴天` 1 次。
- **修分词**：`放两个我` 曾被切成“个我”（`m4` 单段规则把“两”当量词吃掉）。改成量词必须带单位（`(?:(?:一|两|几|半)(?:首|支|曲))?(?:首|支|曲)?`），`放第一个` 仍由 `SELECTION_RE` 管。
- **跨平台口径**：默认只看中文（`lang=zh`，`foreign()` 剔掉欧美/日韩榜与全英文歌名）；小时窗过滤后为空 → 自动退“对比昨天”取升幅前 3，并在回执里先交代一句。`digestView('all', 60, win)` 修掉“读空”bug（旧代码读 `d.risers`，digestView 只回 `list`）。
- **升级即用**：`warmVecs(cfg)` 在 `NeteasePlayWorld` 构造 1.5 秒后后台静默补齐 163 条例句向量（热机约 2 秒，失败只降级不报错）。新机日志：`[netease-play] 向量预热 已就绪 163 条`。
- **运维脚本**：`tools/warm-vec.mjs`（预热/补齐，实测 163 条 2.0 秒、1024 维）、`tools/upgrade-check.mjs`（六项自检 + 缺模型时给出 A 装 `bge-m3` / B 只拷 `data/intent-vec.json` 两条路）。`data/intent-vec.json`（8.1 MB、444 个键）**不进 npm 包**（`files` 清单不含 `data/`），包体积 1.4 MB 不变。
- **往返次数口径**（用户定）：只算与远端模型/宿主侧的往返，音乐服务器请求免费不计。真机 `runs/<id>/toolcalls.jsonl` 显示一句点歌现状 4 轮：`netease_do` → `sovits_speak`+`pet_say`（同轮）→ `append_file`（模型自己写日记，单独一轮）→ `end_turn`。试过在提示词和工具回执里要求“语音/表情/日志一轮发完”，模型两次都没听；按用户要求**已还原**这两处改动，日志改由人格侧命令禁止，插件不碰。
- 环境提示词重写为 103 字：听歌一律 `netease_do`、照回执说、事件先念再照做、闲聊不调工具。
- **用法声明自动对齐宿主副本**（现场坑）：宿主第一次挂载世界时会把 `promptDocs.path` 复制成一份用户级副本 `data\home\<bot>\worlds\netease-play\ENV_PROMPT.md`，之后**只读副本**，插件升级改小也不跟着变——本机就卡在 11-24 种的 3,772 字节旧说明（“你在「AI点歌」里…调 `netease_play`”），模型照旧去调早删的工具，日志里一串 `[unknown tool]`；`describe.json` 压到 784 字也白压。新增 `src/envprompt.js` 的 `syncEnvPromptCopy(botDir)`：世界构造时比对副本与包内 `ENV_PROMPT.md`，不一致就**强制替换**（按用户口径不保留旧副本——这段文字一般用户不会改、也不知怎么改，留旧文件反而是隐患；不强制替换，声明压缩在别的机器上永远不会生效）。**而且一台机器只换一次**：换完在同目录落一个 `ENV_PROMPT.synced.json` 记下是哪一版换的，**以后只要有这个标记就不再替换** —— 4.0.25 重启、升到 4.0.26 或 4.0.27 都一律不动（用户自己改过的内容照样保留）；只有**找不到标记**的机器（老版本升上来、或标记被删）才替换一次、然后写下标记。内容本来就一致时只打标记、不算替换；宿主还没种副本时不凭空造（让它自己种）；没 `botDir` 直接跳过；失败只降级不阻塞。日志 `[netease-play] 用法声明已强制替换宿主副本：X 字 → Y 字（版本 4.0.25，只换这一次，旧版不留）`。自测 `_t_envprompt.mjs` 18/18（含“有 4.0.25 标记时升到 4.0.26/4.0.27 都不换”“删掉标记才再换一次”）。实测：重启后 6 分钟前后那份副本仍是旧的长文，重启后 sync 一跑，副本变 220 字节，清空对话重开后一轮 `promptTokens` 从 5.7 万降到 2.7 万，`netease_play` 调用 0 次。


跨平台变化：把 149 个榜的变动按「小时 / 日 / 周」三个时间窗合成一份清单，网页加标签、AI 加工具。

- 新增 `src/crossup.js`：读三源快照，按「歌名 + 歌手」归一化合并同一首歌，**三个时间窗各产四类清单** —— `crossUp`（两个平台以上同时上升）、`risers`（升幅，按榜长归一化）、`newSongs`（这个窗里进前排的新进）、`steady`（多榜在榜且没掉，三窗共用）。三窗直接对快照里已有的三套基线：`h` = 上一小时（`prevRank/delta`）、`day` = 昨自然日最后一版（`dayRank/dayDelta`）、`week` = 上周同一天（`weekRank/weekDelta`）。权重集中在 `WEIGHTS` 一处。一次算 0.18~0.20 秒（149 榜 / 9751 条 / 5961 首），结果落 `data\crossup.json`，结构 `counts{ h, day, week }` + `w{ h, day, week }`，顶层 `crossUp/risers/newSongs` 保留为「日」窗兼容旧读法。
- `src/chartsnap.js`：`snapshotAllCharts` 一轮同步结束后调 `refreshAfterSync()`（先比快照 mtime，没有新快照就不重算），网页与 AI 直接读这份，不再等用时现算。
- `src/panel.js`：`crossUp`（按 kind + `win` 取）/ `crossUpRun`（手动重算）/ `crossUpAt`（报统计时间、耗时与**三窗**计数 `countsAll`，顶层 `counts` 给「日」窗）。
- 排行榜页（`webui/panel.js` + `panel.css`）：顶部两个标签「榜单 / 跨平台变化」，徽标是「日」窗两平台以上同升条数；跨平台页**去掉重复标题**，顶上一行只留时间窗标签「小时 / 日 / 周」（默认「日」，点其他窗按需重拉，列表自带滚动）+「统计于」；三个源画成彩色小图标（网易云红 ♪ / 酷狗蓝 K / QQ 绿 Q），点左侧歌名用当前音源放、点右侧某家图标就用那家放；涨跌上红下绿。
- **小时窗单独一套视图**：跟「前一小时」比的全榜变化（`movers`，不分平台、升跌都算，按名次变化绝对值排序，门槛 ≥10 位），变化最大的排最前；日 / 周仍是原来的四类清单。为此每个平台的收录分两份：`plats` 留「升幅最大」那版给 crossUp/risers 用，`big` 留「变化绝对值最大」那版给 movers 用，互不污染。
- AI：新增工具 `netease_cross`（`kind` = crossUp / risers / newSongs / steady / all，`win` = h / day / week），回执标题带时间窗名；工具表由 9 个变 10 个，`describe.json` 已重生成。
- 实测（2026-12-10 12:42 快照）：三窗计数 `h` = `day` = 146/687/40，`week` = 0/0/40。`h` 与 `day` 相同是数据现状 —— 今天只跑过 11:55 这一个整点版，`hours[1]` 正好是昨晚最后一版，等于日窗基线；`week` 为 0 是因为快照刚开始记，`days` 里还没有 7 天前的键，等积累满一周自然有数（面板上会提示「周窗还没有可比基线」）。
- 口径提醒：三家 id 体系互不相通，匹配靠名字归一化，同名翻唱/Remix 可能被并成一首；升幅是榜内名次差，不是播放量。

## 4.0.23 — 2026-12-09（补记）

榜单改成「全榜每小时自己抓一次」的独立节拍（原先只在有人读池子、且缓存过期时才顺带抓）。**本节是 2026-12-23 补写的**：当时这一版漏记了 CHANGELOG，`local/历史待改.md` 的 004 也没标完成，导致后来按 004 里那套 `CHART_AUTO_MS` 去搜、搜不到就误判成没做。

- 新增 `src/chartsnap.js`：`startChartSnap()` 挂 `setInterval`，周期 `TTL_MS = 1 小时`，每次 `snapshotAllCharts({force:true})` 把三源全部榜（149 个）重取一遍；`webapi.js` 启动时挂一次（`if (timer) return` 防重挂），`unref()` 不拖进程退出。
- 开机保护：还不到 10 分钟不开跑（`bootLeftMs()`），整点正好撞在开机头 10 分钟里这一轮跳过，下一个整点再来；开机那一轮在 30 秒后补一次。
- 盘上分四段滚动：`items`（最新一版，带封面）/ `hours`（今日 24 个整点）/ `days`（近 10 个自然日）/ `week`、`weeks`；某天没开机就不写那一版，取用时按日期找，缺就标缺，不补不匀。
- 跑完 `fireHourHooks()`：世界在 `world.js` 里 `onChartHour(() => this.sayChartRise())`，整点播报榜单上升就挂在这条钩子上。
- 与「接力/今天听什么」用的 `data/chart.json` 是两件事：前者是勾选榜的取歌缓存（1 小时 TTL，有人读才刷），后者是全榜快照（无人读也每小时刷）。

## 4.0.22 — 2026-12-09

原生小工具 `bin/audioout.exe` 加 `title` 模式并接进「读现在在放什么」。

- 同一个 exe、同一个文件名：不带参数仍是 0.2.57 那套输出（224 字节音频峰值，调用方一行不改）；`title` 只枚举播放器窗口标题，输出 `{"ok":true,"titles":[{"proc":"cloudmusic.exe","title":"歌名 - 歌手"}]}`，实测 26~28ms（首次 55ms）；另留 `all` 模式（峰值+标题合并一条）。
- 过滤口径：只认 `cloudmusic.exe / kugou.exe / mpv.exe`，标题必须含 `" - "`，剔掉桌面歌词/迷你播放器/MSCTFIME UI/输入法这类噪声窗口。
- `src/audioout.js` 新增 `titles()`：3 秒超时、失败返回空数组、被系统策略拦的证据与峰值探测共用 `exeBlocked`（一处确诊两处都不再撞）。
- `src/nowplaying.js`：PowerShell 那条给了状态但曲目空着（切歌间隙最常见）时，用 `titles()` 补歌名/歌手/音源，只填空字段，不改变「在不在放」的判断；补上了会打 `via:'exe-title'`。
- 构建：`C:\Tools\w64devkit\bin\g++.exe -O2 -s -static -fno-exceptions -fno-rtti -o ..\bin\audioout.exe audioout.cpp -lole32 -luuid`；旧版本留在 `bin\audioout-0.2.57.exe.bak`。`native/audioout.cpp` 与 `D:\Dev\coopanion-world-netease-play-native-src\audioout.cpp` 已同步。

修网易云歌词链路：以前硬依赖客户端 CDP，MPV·网易云 播放时客户端没开就永远没词。

- 报障现场：`py/lyric.js` 第一步必须连 `127.0.0.1:9229/json` 抠 `MUSIC_U`（HttpOnly 只能从 CDP 拿），客户端没启动 / 没开调试端口就直接返回 `{ok:false,error:"取 cookie 失败：fetch failed"}`，后面搜歌、取词全被跳过。实测当时 9229 未监听、`cloudmusic.exe` 不在，网易云这边一个字都没有；而 `data\netease-session.json` 里早就有可用的 MUSIC_U。
- `src/lyric.js`：新增 `sessionMusicU()`，直接读 `netease-session.json` 的 `musicU` 随 payload 透给脚本；队列里已有的网易云 `id` 当 `songId` 传下去（`mpvio` 落盘条目本来就带），不再「按歌名搜第一条」。
- `py/lyric.js`：按用户口径**只走网页接口**，整段 CDP 代码（连 9229 的 `/json`、WebSocket `Network.getCookies`、`PORT`/`NCM_CDP_PORT`）全删；cookie 只认 payload 里的 MUSIC_U，没有就匿名（公开歌词接口匿名也能取）。有 `songId` 直接按 id 取词，同名歌贴错词的问题一并消失。客户端那边只管发歌发 ID，取词与它无关。
- 实测（9229 关闭、客户端未启动）：MUSIC_U + songId 243 ms 出 21 行 / 30 条时间轴；MUSIC_U 按名搜 397 ms；完全匿名 346 ms；匿名冷门歌《我们都挺好》418 ms 出 16 行；宿主侧 `readLyric` 直接跑《故乡》24 行 / 44 条。

## 4.0.21 — 2026-12-09

三处小改动：听歌排名页的下载给进度、点「本地和下载」就重读目录、此刻页播放队列只读本地封面。

- `webui/panel.js`：听歌排名页播放条后面那颗下载图标，以前只弹一句「开始下载这首」。现在右下角浮一个进度框：准备中 → 进度条 + 百分比 + 后端备注（如「取到 320k 档直链」），每 0.9 秒刷一次；完成时标题写「下载完成」、底下给完整文件路径，3.5 秒后自动消失；已经在本机就直接显示完成 + 路径；失败或后台断连各有明确文案，不会停在 0%。
- `webui/panel.js`：左栏「本地和下载」每次点击都重拉一次 `local`（后端 `rankLocalFiles` 本来就每次真读目录），新下载的歌、外面手动丢进 `D:\陪听mp3` 的歌点一下就能看到，不用重挂面板。
- `_t_dl_live.mjs` 改名 `_probe_dl_live.mjs`：它每跑一次会真下一遍《海阔天空》，全量测试跑几次就在下载目录里堆几个 `(2)~(8)` 副本；改成 `_probe_` 前缀后 `_t_all` 不再扫它，也没进仓库。
- 此刻页「播放队列」改成**只读本地封面**（用户报障「列表读取非常缓慢」）：`src/playerctl.js` 的 `withCover()` 多带一个 `coverLocal`（用 `covers.js` 的 `coverOnDisk()` 只 stat 磁盘、不联网不读内容），`webui/panel.js` 队列行按它走 `coverLocal` 批量通道（48 张一批、10 路并发），缺图的行**不再挂 `data-ct` 去按歌名现搜**，直接停首字色块。以前所有行都交给 `cover`（`coverBatch` 默认一次只 2 张、还按源 600ms 限速），145 行要跑几十批，看着就是一张张慢慢冒。实测 `ctlState` 整条队列 145 首、122 张本地命中，27 ms 返回。
- 补图改到后台（用户第二轮报障「播放那边有图、列表里没有」）：`src/panel.js` 新增 `coverFill` 方法（`coverLookupTracks`，一次最多 40 首、照旧每源 600ms 限速），`webui/panel.js` 每次打开队列按 sig 记一次账、把缺图的行交给它慢慢补，补到的写进 `data/covers.json` 并落到「封面」目录，下一轮刷新就是本地命中；因此队列本身仍是零网络、打开即出。顺手把现存队列缺的 23 首一次性补齐（22 秒），现在 145/145 全部本地命中、`ctlState` 45 ms。
- 根因修复（用户第三轮报障「肯定是有图的，哪儿有错」）：磁盘文件名是 `sha1(地址)`，而同一张封面**不同档位是不同地址** —— 酷狗 `stdmusic/120|240|400`、QQ `T002R150x150|300x300`、网易云 `?param=500y500`。队列下发的是缩略地址（`thumbUrl` 把 240→120、300→150），磁盘里存的却是原图那一版，两个 sha1 不同，于是「后端说有、读盘读不到」，那几行永远停在首字色块（截图里《故乡》就是这样）。`src/covers.js` 新增 `sizeVariants()/diskKeys()`，`coverLocal`（`localCovers`）、`coverDataUrl`、`coverOnDisk` 三处读盘都按同图的各档位挨个试，内容照给、key 仍是前端要的那个。实测整条队列 145 张全部命中、29 ms；另外队列里**真的没图**的行加虚线框 + 悬停提示「当前音源无封面」，跟「正在加载」区分开。
- 修上一个改动带出来的回退（用户报障「播放新歌反而不取图」）：`coverDataUrl` 里落盘那行还在用被我删掉的局部变量 `base`，新歌一下载就抛 `ReferenceError`、被外层 `catch` 吞成「取不到」，还顺手把这张图写进 5 分钟失败缓存——表现就是新歌永远没图。改成 `keyOf(u)`，并留注释说明**落盘按请求地址算、读盘按各档位试**。实测新歌封面 87 ms 取到并落盘，缩略地址随后也读得到。
- 删掉重复的音质入口（用户口径）：`webui/panel.js` 的「网易云账号」卡里那个「音质（MPV·网易云）」下拉整块删除（含元素、`paintTier`/`pickTier`、中英文案）。它和「播放器卡」的音质下拉写的是**同一个** `neteaseTier`（播放器卡按当前音源写 `neteaseTier`/`kugouTier`/`qqTier`，后者仍保留并对三档 MPV 都显示），属于同一条链路的两个入口，留着容易两边看起来不一致。`neteaseSetTier` 后端方法保留（现在没有 UI 调它）。

## 4.0.20 — 2026-12-08

本地优先播放 + 下载跟当前音源 + 听歌排名「听歌次数归零」修复。

- 新增 `src/localplay.js`：扫下载目录建索引（15 秒缓存，歌名归一全等 + 歌手相等/互含打分，同名取大、剥 `(2)` 副本）；`playerplay.js` 的 `playOnce()` 在身份核对之前先查本地库，命中即用 MPV 放本地文件，`source` 仍写当前音源不污染曲库。仅 MPV 三档生效，客户端两档不动。
- 面板：本地文件在播时标签写「MPV · 本地」，下载按钮置灰；`playerctl.ctlState()` 多返一个 `localFile`。
- 本地播放入账：本地分支补 `recordPick`（用户点歌才记）+ `markIdleAnswered` + `clearQuiet('played')`，用本机文件放歌点歌次数照常涨。
- 下载跟当前音源：重写 `dlStart`，按网易云 songId / 酷狗 hash+MixSongID / QQ songmid+vkey 三源分派；本地已有同文件直接跳过不重下。只有数字 id 不再当「知道是哪一首」（`_t_dl` 第 7 条口径）。
- 记忆页下载图标失效修复：空参时用 `ctlState` 补当前曲目。
- 听歌排名「晴天 点歌 11 / 听歌 0」修复：流水贴回曲目时同时登记 id 键与「歌名|歌手」键，命中后两把键一起删；账本 id 与流水 id 不一致的歌不再归零（同数据重算 晴天 11/166）。
- `src/manifest.js`：补登记 `localplay.js`（player 块）与 `lyricfeed/lyricstore/lyricwin`（新 lyricwin 块，L3 mixed/proc）。
- **桌面歌词窗首次进包**（4.0.19 及以前没有这一摊，上一版装上就是没歌词的）：`py/lyricwin.ps1` + `src/lyricfeed.js` / `lyricstore.js` / `lyricwin.js` —— 独立小窗跟随当前曲目和播放进度，显示当前句、下一句和 AI 行；层级 `top / normal / bottom` 可切（置顶能压在铺满屏的全屏窗上）；颜色可跟随宿主主题或自选五槽；「显示背景」关掉时给每行文字垫半透明深色底，任何壁纸都看得清；AI 行按标点分屏、逐字投递，一屏一屏替换。
- `src/launchgate.js`：冷启动闸从一张总表 `.launch-gate.json`（整份覆盖、并行进程互相刷掉记录）改成**一个音源一个文件**（`data\.launch-gate\<音源>.json`），跨进程不再互踩。

## 4.0.19 — 2026-12-07

系统策略（Smart App Control / 代码完整性 / 杀软 HIPS）拦掉自编译 exe 时，静音判断不再崩，自动降级。

- `src/audioout.js`：被策略拦时 `execFile` 会**同步抛** `spawn UNKNOWN`，原来没人接，直接把进程带走（PowerShell 兜底根本没机会跑）。现在 `try/catch` + `child.on('error')` 双保险接住；识别 `UNKNOWN` / `EACCES` / `EPERM` 与「应用程序控制策略 / Code Integrity / 访问被拒绝」文案，确诊后本进程内不再试 exe，直接走 `py/audioout.ps1` 兜底，只记一条 `audioout exe-blocked`（以前每 2 分钟撞一次策略，日志里全是拦截记录）。
- `src/audioout.js`：新增 `audioProbeStatus()`，给 `mode: 'exe' | 'ps' | 'off'` 和拦截原因，排查时一眼看出当前走哪条通道。
- `src/listening.js`：安静判断条件收紧为 `out.ok === true`；探测整条不可用（exe 被拦且 pwsh 兜底也起不来）时退回**老口径：只看窗口 / 播放状态**，不再把「探不到」当成「确定很安静」，只记一条 `idle-fallback-window`。
- 实测（开着 Smart App Control 的机器）：重启后 `audioout.exe` 拦截只剩 1 条、之后 40 秒 0 次；探测 779 ms 出结果；安静 306 秒后正常开口并触发点播，端到端跑通。
## 4.0.18

听歌记录收口到一张表：老流水只读一次、迁完归档，之后只写表。

- `src/listenstats.js`：`load()` 增加判定 —— 表不在且 `listening.jsonl` 在（0.8 老用户升级）→ 流式重放建表，每 2000 行让出事件循环，成功才换表，最后原子 rename 落盘；表在但 `v < 2` → 只补版本号，不重放（表已经是权威）；两边都没有（新装）→ 建空表标 `src:'new'`。判定只看表内标记，不看文件在不在，旧流水被拷回来也不会重复计数。
- 迁移完把 `listening.jsonl` 改名成 `listening.migrated-<时间>.jsonl` 归档，不删 —— 表哪天坏了这是唯一第二来源。
- `src/listenstats.js`：新增 `refreshClicks()` —— 每次启动按 `notes/点歌次数.json` 把点歌次数聚合成 `clicks`（覆盖式，幂等）；同名同歌手多条合并。点歌账本从此是唯一权威，不再需要谁去调 `bumpClicks()`。
- `src/listening.js`：`append()` 变空函数，`flushPending()` 只并表不写流水；`tick()` 先 `await load()`，首次升级要等重放完再采样，避免刚听的段被整体替换吞掉；`readListens()` 迁移中返回 `migrating:true` 而不是空表。
- `src/panel.js` / `webui/panel.js`：快照带 `migrating` / `migrateProgress`，排名页显示「正在整理历史听歌记录…已读 N 行」，不再显示 0 首。
- `src/prune.js`：垃圾记录清理跟着改 —— 解析失败到阈值时，除了照旧清派生缓存，还调 `purgeRow()` 把表里那一行删掉（流水已归档，之前这里是空转）。
- `src/tools.js`：`netease_taste` 把各种问法写进描述（我最近听了什么 / 这阵子都在听啥 / 常听谁 / 是不是老单曲循环 / 上次听的那首…），并加可选参数 `keyword`，「《X》我听过吗、听了几次、上次什么时候」直接查单曲；查不到时如实说没有并指向 `netease_ledger`。边界也写清：点过几次走账本、要推荐先看口味再挑歌、没有逐日明细不推算。
- `src/index.js`：`netease_taste` 之前一直没进 `describe.tools`，宿主每次启动都打「工具不在 describe.tools 里，照常生效」警告，工具目录里看不到它。现在补进去，工具表 7 → 8 条。
- `src/playerplay.js`：AI 报歌名先查**本地曲库**，命中就按那条记录的 ID 放（`play.local`），不再拿歌名去网上重挑一版。三条规矩：只认当前后端那一家（网易云/酷狗的数字 ID 撞脸，串了就放错歌）、歌名+歌手都必须归一后相等、**必须唯一命中**（同名多条原版/Live 不猜，交给搜索打分）；本地这条放不出来就自动退回按名字搜一次。
- `src/trackdb.js`：`putTrack()` 开始保存 `albumId`（以前这个字段直接丢了，433 条一条都没有）；酷狗播放成功后把这次补到的 `albumId` 写回曲库 —— 下次「hash + albumId」齐全，`kugouUrl` 不用再搜一次。实测：第一次 4.1 秒（搜一次补齐并落库），第二次 357 毫秒、事件里没有 `play.keys`，一次网络都没打。
- `src/mpvio.js`：`cleanMpvTitle()` 挡掉酷狗/QQ「资源库」文件自带的内部名（形如 `2918406.china.female`），以前它会直接显示成歌名。
- `src/playerctl.js`：MPV 标签和队列名对不上时按「谁更具体」取 —— 队列名更具体（`消愁 (Live)` ⊃ `消愁`）用队列名，否则用队列名兜底；只丢名字不丢 ID。以前 `消愁 (Live)` 会被存成 `消愁`，库里两条同名，按名找全乱。
- `src/playerctl.js`：新增 `fixDbName()`，把这条「本地回填」补齐到命名链路上 —— 判定 MPV 标题不可信、改用了队列名/官方名之后，如果曲库里这条存的名字跟正名不一样，就地改成正名（`retargetTrack` 收口，次数和时间格子都不动），记一条 `trackdb.name-fixed`。分支一（标签齐全被挡脏）、分支三（只剩歌手）都挂上；库里没有这条时仍由 `ensureTrack` 去官方取，取回的名字同样过这道收口。以前脏名一旦入库就永远烂在库里，按歌名再也搜不到它。实测：`2918406.china.female` → `消愁`（次数 2 保留）、`消愁` → `消愁 (Live)`、名字本来就对的完全不动。
- `src/playerplay.js`：`putTrack()` 回写从酷狗一条扩到三个源 —— MPV·网易云、MPV·QQ 放成功之后同样把歌名/歌手/ID（QQ 还有 songmid/mediaMid）写回曲库。以前只有酷狗那支写，网易云/QQ 播完库里还是空的，下次还得去网上搜一遍。
- `src/playerctl.js`：`fixDbName()` 现在**歌名或歌手任一不一致都修**（以前只看歌名，歌手空着就永远空着）；分支一（标签齐全）、分支二（只有歌名）、分支三（只有歌手）、分支四（标签全缺）四个入口都挂上。
- `src/mpvio.js` + `src/playerctl.js` + `src/world.js`：回填改由 **MPV 自己的命令/事件驱动** —— `start-file`（真换歌了）触发 `fireSwitch`，`refillCurrent()` 不看来源（用户点的、AI 点的、接力递的、队列自动续的、手点下一首都一样）直接做「本地查库 → 没有就官方查 → 写回歌名/歌手/ID」，记一条 `play.refill`。不用再等面板 3 秒轮询才顺带回填。同一次切换 800 毫秒内只做一次、同一首 8 秒内不重复。实测：库里没有的《可可托海的牧羊人》点下去 676 毫秒落库（id 257216532 / albumId 37515535 / 次数 1），第二次 277 毫秒纯本地、无 `play.keys`；按「下一首」由 MPV 自己切到《永夜》也照样出 `play.refill`。
- `src/playerctl.js`：歌名不再由 MPV 标签说了算（用户报障：「放《晴天》显示的不是晴天，歌手还是周杰伦」）。触发那一刻就把**权威名**定下来 —— 本地曲库优先、没有才问官方，拿到后写回曲库（`fixDbName`）并存一份 `refillName` 给面板直接用（同 id/hash、30 分钟内有效）；分支一再加一道「库里的名字优先」守卫：按 ID/hash 查到这条、库里名字和 MPV 标签不一样 → 用库里的，记 `identity-errors` 的 `db-title-wins`。四种输入实测：`晴天 (Jay Chou)`→`晴天`、完全一致不动、`消愁`+队列`消愁 (Live)` 仍取 Live、内部名 `2918406.china.female`→`消愁`。真机点《晴天》1.2 秒内显示正确，`play.refill` 标 `nameFrom:"db"`。
- 数据：`kugou:192317280` 旧标签把 Live 版存成了原版，删掉重录为「消愁 (Live)」。备份在 `data/trackdb.backup-2026-12-06T17-40-30.json`。

## 4.0.17

AI 侧补上「听歌事实」入口：新工具 `netease_taste`。插件只给计数和排序，谁算「最喜欢」由对话模型自己判断。

- `src/listenstats.js`：新增 `tastePack()` —— 汇总（首数/小时/次数）+ 最近 5 首（只歌名）+ 按时长/按次数各 Top10 + 常听歌手 Top8；点歌列在回填前不显示，汇总里明确写「表里没有逐日明细，别推算哪天听了多久」。
- `src/tools.js`：新增 `TASTE_DECL` 与 handler（先 `load()` 再出包）。工具数 7 → 8。

## 4.0.16

滚轮（喂"下一首"的那个 1.5 秒循环）也跟播放状态绑定：确认 MPV 暂停/空闲就不工作，等
`start-file` / `property-change(pause=false)` 事件到了再复工，复工时立刻补一次读接上预投节奏。

- `src/mpvio.js`：新增 `wheelAsleep` / `wheelAsleepAt` / `WHEEL_GUARD_MS=20s`；`wheelTick()` 睡着时只每 20 秒探一次，其余 tick 不发任何 IPC；读到 `pause=true` 或 `idle=true` 即睡；`fireWake()` 里唤醒并立即补读；`stopWheel()` 复位。

## 4.0.15

把判定时间缩短，采样器这一版收尾。

- MISS_TO_CLOSE 3 → 2（1 秒采样下即 2 秒判停，暂停后不会多记 2 秒）
- 睡着的兜底探测 60 秒 → 20 秒；被事件唤醒后的补采 150 ms → 30 ms
- schedule() 里写死的 misses >= 3 改成跟常量走

## 4.0.14

采样器睡着时的那条「60 秒兜底探测」原来会把这一跳的 gap 当成播放时长记进去，醒来第一跳同样
（实测：暂停 30 秒再播 15 秒，账上多了 49 秒）。现在睡着时不计时、被事件唤醒时清掉计时基准，
暂停多久都不会污染时长。

- `src/listening.js`：tick 里 `if (sleeping) gap = 0`；`wakeNow()` 里 `lastTickAt = 0`。

## 4.0.13 — 2026-12-06

### 没在放歌就停止采样，靠播放器事件叫醒

用户口径：「如果判断没有歌曲播放的话，采样就停止，不采样；采样的开始和结束根据播放器的状态决定。」

改动：

- `listening.js`：新增 `sleeping` 状态。tick 判定暂停/停下（或连吃 3 次读不到在放）→ 立刻把定时器从 1 秒拉到 60 秒兜底（`SLEEP_GUARD_MS`），什么都不查；播放态一恢复就复位回 1 秒。
- `mpvio.js`：新增 `onWake(cb)` 事件广播 + `ensureEvents()`。`start-file`（换歌/自动续播）与 `observe_property pause` 的 `property-change`（点了播放）都会广播，采样器 150 毫秒内醒一次。
- `playerctl.js`：转发 `onPlayEvent` / `ensurePlayEvents`，listening 只依赖 playerctl，不直接碰 mpvio。
- 客户端后端（网易云 / 酷狗）没有事件源，保持原样按间隔轮询，不会被睡死；MPV 事件管道掉线时也有一分钟兜底。

效果：暂停状态下每秒那次 `ctlState` 查询（约 9 ms）完全省掉；实测暂停 60 秒内 mpv 进程 CPU 增量从约 540 ms 降到接近 0。
## 4.0.12 — 2026-12-06

### 采样周期 10 秒 → 1 秒（实测 CPU 增量可忽略，计时精度从 ±10 秒收到 ±1 秒）

`constants.js` 里 `SAMPLE_MS` 由 `10_000` 改为 `1_000`。原来采样 10 秒一跳，暂停那一跳会把「上一跳到现在」整段 gap 都记成播放：实测同一首 34 秒播放记成 40 秒、25 秒播放也记成 40 秒，20～40 秒的短片段误差被放大到 60%。

实测（本机，mpv + 插件宿主两个进程，各 60 秒播放窗口，`TotalProcessorTime` 增量）：

| 采样间隔 | 宿主进程 | mpv 进程 | 单次查询成本（微基准 200 次） |
|---|---|---|---|
| 10 秒 | 6.35% 单核 | 1.1%（受解码波动） | — |
| 5 秒 | 5.99% 单核 | 3.8% | 宿主约 8 ms / mpv 约 9 ms |
| 1 秒 | 6.25% 单核 | 3.9% | 同上 |

结论：宿主整体 6% 上下是面板与 webapi 的底噪，采样频率变化淹没在噪声里；按单次查询 8~9 ms 推算，1 秒采样每秒多花约 15 ms，即 **约 1.5% 单核、折合整机 0.2% 以内**，基本无感。顺带改善：`AHEAD_SEC = 10` 秒的切歌窗口从「只有 1 个采样周期」变成「10 个周期」，播报/切歌闸更稳。

精度验证（1 秒采样，静音播放 25 秒后暂停）：表里该曲 `sec` +27、`listens` +1，误差 2 秒（一个采样周期 + 四舍五入），比 10 秒采样的 +40 秒明显收紧。
## 4.0.11 — 2026-12-06

### 听歌聚合表 `data/listen-stats.json`：一歌一行，读取不再现算流水

以前「听过什么」只有流水一个来源（`listening.jsonl`，一行一段），面板、最近听过、推荐权重、时间格子全是每次现算这份流水。现在建了聚合表，写的时候顺手记，读的时候直接取。

表结构（主键 = `歌名|歌手`，小写归一化）：

| 字段 | 含义 | 谁在用 |
|---|---|---|
| `t` / `a` | 歌名 / 歌手 | 全部 |
| `id` / `sid` / `qmid` / `qmmid` | 三源 ID（酷狗 sid 是 hash） | 时间格子换源直放、点歌直取 |
| `clients[]` | 这一首被哪些客户端放过 | 排名页音源小标记 |
| `listens` | 收听次数（一段满 20 秒才算一次） | 排名、歌手卡、推荐权重 |
| `sec` | 累计秒数（只累加计过数的段） | 时长列、顶部总计、推荐权重 |
| `lastAt` | 最近一次开播时间 | 「最近」列、最近听过候选、AI 问最近五首 |
| `byClient{}` | 每个客户端各听多少秒 | 「时长·网易云/酷狗/QQ」分列 |
| `durByClient{sec,at,id,sid,qmid,qmmid}` | 每个源自己的歌曲时长 + ID | 时间格子、trackdur 补空 |
| `curAt/curSec/curCounted` | 当前这一段结算到哪 | 同一段分多次写盘不重复计次 |

改动点：

- 新增 `src/listenstats.js`：读写、合并、落盘（临时文件 + rename）、预览。
- `listening.js` 的 `flushPending()`：每落一行流水的同时并进聚合表；歌手为空先套 `applyArtistFix`（与旧读取口径一致）。
- `readListens()`：**不再解析流水**，直接读表 + 并上还没落盘的那一段，返回结构、字段与以前完全一致。
- `panel.js` 时间格子的 `durDelta`：改成遍历表的 `durByClient`，不再按字节增量读流水。
- `wxreco.js` 的「最近听过歌名」：改成按表的 `lastAt` 倒序取。
- `stopSampler()`：退出前把表也落一次盘。
- 新增 `scripts/backfill-listen-stats.mjs`：历史一次性回填 + 逐首对账（`--dry` 只算不写）。

回填结果（对账通过）：旧口径 626 首 / 2030 次 / 296065 秒；聚合表 589 首 / 2030 次 / 296065 秒。差的 37 首是「一段都没听满 20 秒」的，旧实现也一样不上榜（`listens > 0` 才出）。表文件 258 KB。

流水 `listening.jsonl` 从此**只写不读**（仍保留，作为原始留痕）。
## 4.0.10 — 2026-12-06

### 满 5 分钟切段：只切时长，不再算成第二次收听

以前 `SEG_MAX_SEC = 300` 一到就开新段，注释写的是「只为统计上算成第二次收听」——本意是给单曲循环用，结果把**本身超过 5 分钟的长歌**也切成了两段，听一遍记两次。

实测现有流水：相邻两段同歌、前段约 300 秒、间隔约 300 秒、且歌长 > 310 秒的共 **47 次**，涉及 **19 首**（《起风了》《后来》《蜉蝣志》《米店》《暧昧》《屋顶》……），约占 2366 段的 2%。

改法（保留第 1、2 条判据不动）：

- 第 1 条「歌名|歌手变了 → 新段」不变；
- 第 2 条「同一首、进度回跳 > REWIND_SEC(5 秒) → 又一遍」不变；
- 第 3 条改成：**这一段读到过进度（`ptSeen`）就永不切段**，长歌 `sec` 一直累加，一遍只算一次；
- 只有这一段一次都没读到过进度（酷狗客户端 `pos = null`，没法用回跳判重播）时，才退回老办法：满 5 分钟当又听了一遍。

影响面：MPV / 网易云客户端进度一直可读，基本不再走兜底；酷狗客户端维持原状。不动读取侧、不动已有流水、不重算任何聚合。
## 4.0.9 — 2026-12-06

### 听歌流水：写入侧也改成增量（同段不再每 10 秒写一行）

早上只做了两件事：把**读**改成字节偏移的增量读、把历史文件**重建**了一次。写入侧一行没动——采样器仍然每 10 秒追加一行，所以文件还会持续长大。

- 采样照旧 10 秒一次，但记录先进内存，攒够 `FLUSH_SEC = 120` 秒、或这一段切歌 / 暂停 / 停止采样时才落盘一行（`sec` 是这段累计秒数）。
- 面板和排名页读的是内存里那份，刚听的那首照样立刻出现，不必等落盘。
- 同样听 1 小时：以前约 360 行，现在约 30 行 + 每段收尾 1 行；长歌一段最多也就两三行。
- 代价说清楚：进程被强杀时，最多丢还没落盘的 ≤120 秒；正常退宿、停采样、暂停都会先补写一次。

## 4.0.8 — 2026-12-06

### 本地搜索、歌手列表都按全量给

用户原话：「本地搜索里面，只要搜了，只要是有的也要把它列出来」「歌手那边就全量显示」。

- 以前快照只要 300 首、60 位歌手，库里 400+ 首、400 位歌手时，排在后面的歌搜不到、歌手也点不到。现在整份都要（上限放到 2000），列表照旧按 30 条滚动加载。
- 配上 4.0.7 的 `artistTracks`，卡片数字、右侧详情、搜索结果三处口径一致。


## 4.0.7 — 2026-12-06

### 歌手页两个毛病：点头像闪一下、点开数量对不上

用户原话：「点击一下歌手后 会出现图片消失 出现文字 一会儿又出现图片 还有 张学友记录是4首 点开是2首」「歌手统计基本上都是错的」。

- **画像闪一下**：点歌手时以前整块 `renderArtists()` 重画，卡片连同头像盒一起重建，本地图还没贴回去就先露首字色块。现在只切选中态，卡片 DOM 不动。
- **数量对不上**：歌手卡上的「N 首」是从全量曲库数的，右边详情列表却是拿前端那 300 行截断表过滤的 —— 库里 400+ 首时，排在 300 之后的歌就列不出来（张学友 4→2、汪峰 5→2）。新增 `rank.artistTracks`，歌手详情也从全量取，两边同一口径。
- 详情列表改成异步取，带序号防串台（快速连点不同歌手时旧结果直接丢弃）。


## 4.0.6 — 2026-12-06

### 换了源点歌还是先走网易云

用户原话：「我点了那个酷狗这边的，我源换成酷狗了，然后我点播放的时候，它先跳一个用网易云播放。」

- **根因**：听歌排名页点歌时 `srcWant` 是空的，源就退到 `sourceOf(item)` —— 记录自己身上存的老源。一首在网易云听过、后来又出现在酷狗栏里的歌，记录里存的还是 `netease`，于是换个栏点它、它照样走网易云。
- **改成**：哪一栏（`nav` 的 ne/kg/qq）就是哪一家；不在分栏里就看播放器当前那一档（`snap.playerSource`）；最后才用记录自带的源兜底。跟「以当前源为准」的老口径对齐。
- **三列时长格子**：以前点哪个格子都拿「当前音源」放，现在点哪一列就用哪一家放，提示文案也跟着改成「用酷狗放这首」。

## 4.0.5 — 2026-12-06

### 整表不自动刷了，只单独刷时间格子（用户口径）

用户原话：「整张表设置为不刷新……打开以后就不刷新了。头像单独刷新，时间单独刷新，其他地方不要整体刷新，整体刷新有的时候太耗资源。」「时间不要二三十秒以后才出现。」

- **整表 tick 删掉**：听歌排名页那个 20 秒一次的全量 `snapshot` 重拉去掉了。表只在打开 / 重新可见时拉一次。
- **格子单独刷**（`rank` 面板新增 `durDelta`）：按**字节增量**读 `data/listening.jsonl`，只解析新写的行，同一个「源|歌名|歌手」只留最新一次；前端带 `since` 版本号去补齐。稳态下每 8 秒只回几十字节（`changes: []`）。
- **点歌当场写格**：`play()` 成功后只要后端带回 `durationMs`，立刻把这一行的 `.npr-du` 写上，不等流水采集。
- **格子带反查键**：列表每颗时长格子加 `data-title / data-artist`（三列模式还有 `data-k`），单独刷时按这组键找格子，不动行序、不动其他列。
- **`web.html` 同步**：新增 `tools/sync-web.mjs`，把 `panel.js` 内联进 `webui/web.html`（网页版和面板共用这份页面，只改 `panel.js` 界面看到的还是旧代码）。
- **版本号升到 4.0.5**：宿主按版本号拼扩展资源 URL（`/assets/extensions/cortico-world-netease-play/4.0.5/panel.js`），不升版本就会一直命中旧模块缓存。

## 4.0.4 — 2026-12-06

### 串号自修复：放错了立刻停、找回、播对、改库（用户口径）

用户原话：「库里已经有这首歌，也记录了 ID 和时间，但是播放之后发现不是这首歌 —— 现况应该就是马上停止，停止以后就去重新搜索这首歌的正确 ID，正确记录，然后删除旧源，把新取到的 ID 值补回去，正确的时间也要补回去。」「用 3 秒的时间确定是可以的，因为歌还没有播起来，感觉就是卡顿了一下。」

- **判据换了**（`src/playerctl.js` 的 `verifyPlayed`）：以前拿「按 ID 查回来的官方信息」当期望值 —— ID 一旦指错，官方就是错的那首歌，两边一比对反而判成完全正确（实测放《平凡之路》被判 match）。现在期望值只用**这条记录自己声明的**：歌名、歌手、时长（新增 `wantSec`）。实际值取 MPV 报的真实时长和 ID3 歌手；ID3 乱码（实测 `ზულ÷`）不算判据。歌名、歌手、时长任一不符 → 判定串号。
- **四步修**（`healIdMismatch`，在 `playerctl.js:750` 写好但一直没接线，本版启用）：① `ctl stop` 立即停 → ② 同源按「记录歌名 + 歌手」硬准入找回（底名一致 + 歌手对得上）→ ③ `playOnBackend` 播起来 → ④ 改库改格子。
- **就地改库**（新增 `src/trackdb.js` 的 `retargetTrack`）：不再「新增一条 + 把旧记录作废」，而是承认歌是对的、只是 ID 指错 —— 删旧 key、新 key 写入、`id/hash/songmid/durationMs` 换成新值、`playCount` 一位不丢、写 `verifyNote:"串号已改正（旧 ID xxx）"`。换条记录时若新 key 上已有一条，次数合并；**旧 key 与新 key 相同时不合并**（否则自己加自己、次数翻倍，实测踩到）。
- **时间格子跟着改**：`rememberTrackDur` 按新 ID + 新时长覆盖写一格，旧格子自然被同名键覆盖。
- **一周一次核对（节流）**：新增 `verifyOkAt` 字段 + `needsVerify(src, keys, 7 天)`。没这个字段（新入库的、老的、只补过元数据的）→ 待查；一周内 → 跳过；超过一周 → 再查。`putTrack` / `fillTrackDuration` **不写**这个字段，否则补个时长就被当成「查过了」（旧的 `verifiedAt` 每次写入都刷新，已删除）。
- **跑通的实测**：库里 `netease:1321617438` 记着《平凡之路》朴树 301s，实际这个 ID 是《永夜》，播放放出 252s → 3 秒内发现（时长 252 vs 301）→ 停 → 搜回 28815250（302s）→ 播起（进度 39.7/301.9 正常）→ 库 402→401 条（旧 key 删除、并入 `netease:28815250`，`verifyNote` 写明旧 ID）→ 时间格子改为 `netease|平凡之路|朴树 = 302s / id 28815250`。再播一次同一条：`identity-errors` 0 新增、`heal` 事件不增，节流生效。
- 自测 `_t_verifyttl.mjs` 18/18（节流三态、核过记时间、就地改库、旧新 key 相同不翻倍）。

### 跨源同 ID 自动清理（用户口径 2026-12-06）

（4.0.2 是中间过渡号，未对外发布，内容一并算进本版。）

### 点歌链路定稿：入口三分类 + 页面点歌不跨源 + 时间标签直放（用户口径）

用户原话：「我当前选择了这个源，我点击的时候仅仅是确认我库里这个歌当前源有没有；选 QQ 就去 QQ 搜，选网易就网易搜，选酷狗就酷狗去搜。点后面实时间标签的时候，就去点 QQ 的时间标签就直接去 QQ 播放这首歌就行了，因为时间标签能出来，肯定是以前播放过、找到过。」

**入口三分类**（`src/playerplay.js` 的 `playOnce`）：进来先定 `origin` —— `ai`（只有歌名+歌手，必须搜）/ `live`（此刻页、榜单、搜索页实时拉回，带 ID 直放）/ `db`（我们库里攒的记录，带 ID 但对一眼）。老调用方没传就按 `direct ? 'db' : 'ai'` 兜底。事后核对只在 `direct && origin === 'db'` 时做。

**按名字找歌的判定收紧**（`src/playlink.js`）：
- 歌名必须**完全相等**（归一全角括号/全角空格 → 小写 → 去空格）。`消愁（Live）` 与 `消愁(Live)` 算同一写法，`消愁` 与 `消愁 (Live)` 是两首。
- 歌手按「拆人名集合 + 重叠率 > 60%」判：三个歌手对上两个就算同一首。
- 删掉 `softPair` 与 `liveBaseTitle`（剥括号、剥 Live 再比的旧路），凡 `exact` 字段一律走 `strictPair`。

**页面点歌不跨源**（本轮新增）：
- 前端按记录点歌（`direct`）＝只问「当前源有没有这首歌」。没有就报「酷狗/网易云/QQ 音乐没有这首歌」，**不去别家搜、不给「换源」按钮**。
- 真机复测补漏：酷狗那条兜底原来还留着「酷狗没有《X》的可播资源」（容易被当成下架/版权），已按 `direct || fullOnly` 改成「酷狗没有这首歌」。三源实测（点一条库里不存在的歌名）：酷狗「酷狗没有这首歌」、QQ「QQ 音乐没有这首歌：《X》/ 歌手」、网易云「网易云没有这首歌」，三个都是 `alt` 为空、`switchedTo` 为空 —— 确实没去别家。
- `playOnce` 里酷狗、网易云失败时那两处 `altAcross` 搜索兜底加 `!direct` 挡住。跨源搜索只剩 AI 报名字那一路（`crossSource`，只有 `src/tools.js` 会传）。

**缺 ID 就正常搜索**（本轮新增）：删掉五处「direct 缺 ID 直接报错」（酷狗客户端、MPV·酷狗、QQ 客户端、MPV·QQ、MPV·网易云），让代码自然落到当前源搜索分支；搜到严格对得上就放，对不上报「当前源没有这首歌」。**保留**「有 ID 但取链失败时 direct 不重搜」—— 那是放不了，不是没有这首歌。

**时间标签直接切源直放**（本轮新增）：
- `webui/panel.js` 的 `playKind` 原来只传 `source`，后端还是播放器卡当前那档 —— 现在补 `forceBackend`，点 QQ 格就真的用 MPV·QQ。
- 时长格原来只存 `{sec, at}`，传的是这条记录自己的 ID（可能是别家的）。现在 `src/listening.js` 记时长时顺手存这一路自己的 ID（酷狗 hash/MixSongID、网易云 id、QQ songmid），`src/trackdur.js` 的 `fillDurByClient` 也带 `id`；点格就用它直放，不按名字搜。
- 顺带修：`fullOnly`（点时长格不许放 60 秒试听）以前传不进 `playOnce`，现在同时读 `s.fullOnly`。

**入库新规矩**（`src/trackdb.js`、`src/listening.js`、`src/playerctl.js`）：一个 ID 一条记录（主键 `源 + ID`，不看歌名）；远端给什么记什么，第一次入库的歌名/歌手定稿、之后不改；同一 ID 再播只 `bumpPlayCount` +1；Live 与非 Live 各记一条。删除旧标准：`VERSION_WORDS`/`hasVersionMark`/`stripVersionMark`、`putTrack` 的 `keepTitle`、「后写覆盖先写」、`applyIdentityFix`（按 hash 串歌改歌手）、事后核对里「歌名不符但歌手时长都对就覆盖曲库 + 改账本」改为只记 `verify.name-diff`。

**酷狗登录失效要分辨清楚**（`src/playlink.js`、`src/playerplay.js`）：本地没有 userid/token 时，先回后台浏览器登录态再取一次 ID；还是取不到，就查**历史记录的会员到期日**（`data/kugou-vip.json`，不会丢）—— 会员还没到期说明是登录掉了，提示「酷狗登录已失效（会员到 X 仍有效）：请重新扫码登录」；会员确实过期才提示续费；从没记录过按登录失效提示。删掉原来那句笼统的「酷狗没有《X》的可播资源」。

**QQ 与网易云的登录失效同样要分清楚**（本轮，接酷狗那条口径）：
- **QQ**（`src/qqpanel.js`）：取链拿不到 purl 且 `invalidq` / `code=104009` / 没有 uin 时，原来只会说一句笼统的「登录已过期」。现在抽成 `qqLoginExpiredHint(cfg)`：先读 `data/qq-vip.json` 的历史会员到期日，会员还有效就报「QQ 音乐登录已失效（会员到 2027-01-03 仍有效）：cookie 过期或换设备了，重新点「登录并获取」」，会员确实过期才按原文案说，从没记录过也按登录失效说。返回带 `needLogin / vipEnd`。
- **网易云**（`src/neteasepanel.js` + `src/playlink.js`）：以前只有「VIP/版权受限」「会员接口没给直链（code=301）」这类说法，看不出是登录掉了。现在 `neteaseVip()` 查成功就落盘 `data/netease-vip.json`（新增 `neteaseVipCached()` 只读副本）；`neteaseUrl` 在「HTML 拦截 / 非 2xx / 不是音频」三处失败时，若 cookie 失效（无 cookie、`-110`/`-460`/`301`/MUSIC_U 失效）就改报「网易云登录已失效（会员到 2027-12-27 仍有效）：直链拿不到了，请重新登录（设置 → 网易云账号）」。判断抽成导出函数 `neteaseLoginHint(cfg)`，便于自测。
- **提示要能到面板**（`src/playerplay.js`）：`finish()` 原来只透传 ok/title/message，把 `needLogin / authExpired / vipEnd / state` 全丢了，而前端 `webui/panel.js` 有 `else if (r && r.needLogin)` 的分支 —— 现在四个字段一并带回去。

自测 `_t_viphint.mjs` 13/13 通过（喂假会员数据覆盖「会员仍有效 / 会员已过期 / 没有记录 / 不注入时回落真实缓存」四种）。真实缓存：QQ `2027-01-03`、网易云 `2027-12-27`（`left 386` 天）、酷狗 `2027-01-04`。宿主重启后实测网易云《十年》、QQ《晴天》仍正常起播，未被新判断波及。

### 跨源同 ID 自动清理（用户口径 2026-12-06）

老 bug 会把一个源的 ID 记到另一个源名下（QQ 的 ID 记进网易云那条）。现在每播成一首，就拿这次的真 ID 扫一遍全库，占着同一个 ID 的别家记录以新的为准清掉。

- `src/trackdb.js` 新增 `purgeCrossSourceId(source, id)`：遍历内存里的库（402 条约 **0.03 毫秒**，冷读盘+解析也只要 0.87 毫秒），别的源 `id` 或 `songmid` 等于这个值的，清空 `id/hash/songmid/mediaMid`、标 `verifyState:'id-mismatch'`，歌名歌手留着等重新认领。**不比歌名、不比歌手**；同源不动；长度 < 6 的值不当证据。`putTrack()` 入库前自动调一次。
- 触发点：`src/playerplay.js` 的 `finish()` 里，`out.ok` 时用本次的 `sid/id/hash` 调一次 —— 播放即扫。
- 时间格子一起抹：新增 `src/durkill.js`（`data/dur-killed.json` 拉黑名单）。为什么不是直接删——时间格子有两个来源（`listening.jsonl` 的 `durByClient` 是增量读的原始流水不能改写；`track-dur.json` 删了会被写回来），而且都按「音源+歌名+歌手」认格子。`trackdur.js` 的 `fillDurByClient()` 先按名单删掉命中的列再补、`rememberTrackDur()` 命中就拒写、`trackDurOf()` 命中返回 0。判断时优先比格子里的 ID（同名的另一版不牵连），任一边没 ID 才按歌名歌手算。
- 实测（真实库副本）：`27987399` 同时被 `kugou:27987399`（《十年》韩红/陈奕迅 307s）和 `netease:27987399`（《My Only Love》Death By Fame 194s）占着，模拟播酷狗《十年》后 —— 酷狗那条保留，网易云那条 `id=""`、`verifyState:"id-mismatch"`，`netease|my only love|death by fame` 进拉黑名单。
- 自测 `_t_purge.mjs` 14/14（清 ID / 同源不误伤 / 短 ID 不误伤 / 格子被删 / 同名不同 ID 不牵连 / 反向清理）；基准 `_t_scancost.mjs` 见上。

### 歌手头像：一次取终身（用户口径 2026-12-06）

用户原话：「歌手取到以后就是记录一，永久确定不再刷新；只取一次。哪端的歌先进来，就去哪端取这个歌手的图片；取下来做记录『已经有图』，以后直接本地读取，不再重新取。」

以前歌手视图的 30 张卡全是首字色块：后端聚合歌手时压根没有 `cover` 字段，前端退化成「把歌手名当歌名去搜封面」，一个都对不上，每次刷新还重试一遍。

- 新增 `src/artistcover.js`：`data/artist-covers.json` 记 `{ 歌手名: { url, via, at } }`，拿到就永不更新；取不到记 `{ miss: 1 }`，以后不再联网。
- 来源按用户口径：**该歌手最早那条歌曲记录的客户端**排第一（账本写入顺序即「谁先进来」），其余两家按网易云 → QQ → 酷狗兜底。实测三端能力：网易云 `cloudsearch type=100` 有 `picUrl`；QQ 搜歌拿 `singer.mid` 拼 `y.gtimg.cn/.../T001R300x300M000<mid>.jpg`；酷狗目前没有可用的歌手头像接口（歌手搜索 404、歌手页 JS 渲染），记录的歌手会落到后两家。
- 后端 `rankSnapshot` 给每位歌手补 `cover / coverLocal / coverMiss / src`；新增面板方法 `artistCover` 批量取图，取到即落进「下载目录/封面」，第二次打开只读磁盘。
- 前端 `webui/panel.js`：歌手卡不再挂 `data-ct`（不再当歌名搜），改挂 `data-an / data-as`，每批 6 个、取完接着下一批；判过没图的（`coverMiss`）永远首字色块，不再发请求。

实测：60 位歌手 58 张真头像（朴树 / 石岩 / 队长 / 陈奕迅 / 周杰伦 / 刘若英 / 毛不易 / 林俊杰 …），剩 2 个冷门名（吴琳珂（莫斯珂）、冀文刚）记 miss；第二次取 0ms 只读盘。`_t_covers_par.mjs` 通过。

### 听歌流水改增量读：不再每次整份重解析（用户口径 2026-12-06）

用户问记忆页要不要建整页缓存，结论是整页快照缓存没必要（会把刚听的歌挡在缓存后），真该改的是流水：`data/listening.jsonl` 已 2.7 万行 / 3.5MB，以前每次缓存过期都从头 `split` + 逐行 `JSON.parse` 一遍，越听越慢。

- `src/listening.js` 的 `readListensRaw` 换成字节偏移增量：记下 `size`/`offset`，下次只 `open` + `read` 追加的那几个字节，按最后一个 `\n` 切完整行，残行留到下轮；文件变小或换了文件（`size < offset`）就自动从头重来，解析失败保上一轮结果。
- 已过 30 分钟的老段冻结进 `frozen`，只有近半小时的段在 `tail` 里等采样器回写，避免同一段被重复计数。
- 新增 `resetListensCache()`：两层缓存一起清，下一次强制从文件头重算（外部替换文件、自检用）。
- 原来的整页快照缓存**不做**：封面 / 歌手头像 / 曲库 / 时长各有一层落盘索引，快照本身 20~30ms，再加一层只会让「刚听的歌」迟到。

验证：同一份数据、同一进程里，增量结果与清缓存后的全量重算逐字段完全一致（1916 次 / 283899 秒 / 568 首）；追加 4 行测试段后增量只解析新增字节，次数秒数全对，不足 `MIN_SEC` 的 6 秒段照旧不计。宿主实测快照第 1 次 67ms、之后 20~33ms（改前冷读 822ms）。

### 流水文件重建一次：2.7 万行 → 2218 行（用户口径 2026-12-06「这个是真的要重建」）

采样器每 5 秒往同一段（歌名#歌手#at#客户端）追加一行 sec 增量，15 天下来 `listening.jsonl` 攒到 27742 行里绝大多数是同一段被写了十几次。按「同一段 + 同一客户端」的多次采样合并成一行（sec 相加，语义与 `readListens` 的累加完全一致）：

- 27742 行 / 3.57MB → **2218 行 / 0.29MB**，压缩到 8%。
- 原文件已备份成 `data/listening.backup-<时间戳>.jsonl`。
- 一致性校验：总次数 1915 / 总秒数 283884 / 566 首歌，逐首的 listens、sec、lastAt、clients、byClient、durByClient **零差异**。
- 重建前已停宿主，避免采样器边写边改；重建后重启，快照数字不变。

### 按音源栏点歌：点哪一栏就用哪一家放（用户报障 2026-12-06）

以前在「网易云 / 酷狗 / QQ音乐」三栏里点歌，走的还是「播放器」卡里选的那一档（当时是 MPV·QQ），点了酷狗栏的歌却用 QQ 放。

- 前端：三栏的行点击改成 `play(x, 该栏的源)`，连 `forceBackend` 一起传（`mpv-netease / mpv-kugou / mpv-qq`）。「最近播放」「点击」「本地」三页行为不变。
- 那一栏没有自己的 ID 时（比如这首歌只在网易云听过，却在酷狗栏点到），不再硬标 `direct`（会回「这一版没有酷狗 hash，放不了」），改成让后端按歌名去那一家搜一版 —— 宁可多花一次搜索，也要按选的源放起来。
- 后端顺手补了 ID：汇总时把流水里那 32 位酷狗 hash 按「歌名|歌手」补到每首歌（`hash`），前端就能直放。全量 529 首里，酷狗相关 164 首有 54 首带 hash、QQ 111 首有 103 首带 songmid、网易云 340 首全带数字 id。
- 实测（内置浏览器）：酷狗栏点《永夜》→「实际在放的音源：MPV · 酷狗」；网易云栏点同一首 →「MPV · 网易云」，而「当前播放器」仍是 MPV·QQ，证明没再跟着播放器档位走。

### 三栏里点歌：时长只显示这一栏的、放不了就说清并停住（用户口径 2026-12-06）

用户原话要点：「选了源以后只显示当前选的那个记录的时间」「没有这首歌就直接返回本源没有这首歌，或者需要 VIP，请选其他源播放」「找不出来就停止播放，不要随便换一首歌去播」。

- 时长列跟着左栏走：在网易云 / 酷狗 / QQ 某一栏，时长只取那一家记到的（`data/track-dur.json` 的 `durByClient`），表头也改成「时长 · 网易云 / 酷狗 / QQ音乐」；「点击 / 最近播放 / 本地」三页仍按播放器那档。
- 失败话术改成人话（`explainFail`）：后端那些「这一版没有酷狗 hash，放不了」「搜不到这首歌的 hash」一律翻成 **「酷狗没有这首歌，请选其他源播放」**；「VIP / 版权 / 试听」翻成 **「网易云这个源要 VIP / 版权受限，请选其他源播放」**。不再把底层报错念给用户。
- 失败即停：点歌失败（含后端说 ok、1.6 秒后核对发现放出来的不是这首）立刻发一条 `ctl stop` 把播放停住 —— 上一首、队列里别的歌都不许继续放着冒充，要换源得用户自己挑。
- 实测：网易云栏点《蜉蝣志》（非常电台 / 萧砚晞 / 林瑾瑶三个版本）都返回「正在用 MPV · 网易云 播放」，表头显示「时长 · 网易云」。

### 全网搜索页同一套：点了就放，放不了说清是哪一家、当场停住（用户口径 2026-12-06）

「这个应用也要再应用到那个全网搜索，是肯定有歌的……如果说是有些版权受限，播不了也会有正确提示吧？」

- 搜索页后端补了 `ctl` / `ctlState` 两个方法（以前只有「听歌排名」那页有，搜索页调过来直接「search 没有 ctl 这个方法」，停也停不了、核对也核不了）。
- 搜索页点一行：成功弹「正在用 MPV · 网易云 播放」；失败统一说 **「XX这个源要 VIP / 版权受限，请选其他源播放」** 或 **「XX没有这首歌，请选其他源播放」**，并立刻 `ctl stop`，不许上一首继续放着冒充。
- 后端说成功但 1.6 秒后核对发现放的不是这首 → 停住 + 「XX这个源没放成：《歌名》——请选其他源播放」。
- 核对发现歌对、但标题带「试听 / preview」（QQ 票据失效只给 15 秒、酷狗会员到期只给 128k 试听）→ 弹 **「XX这个源只给到试听片段（要 VIP / 版权受限）—— 要听整首请选其他源」**；这条不停播，因为确实在放一小段。
- 实测：搜索《蜉蝣志》，网易云栏首行 →「正在用 MPV · 网易云 播放」；QQ 栏首行 →「正在用 MPV · QQ 音乐 播放」，`ctlState` 回报 title=蜉蝣志 / 341 秒整首；后端假 ID 失败返回「这首是 VIP / 版权受限」，前端按上表翻成人话。





## 4.0.1 — 2026-12-05

### 播放列表对齐到正在放的那首（用户报障 2026-12-05）

- 「陪听记忆」的队列抽屉：以前只保证当前那首落在已展开的 30 首范围里，列表却停在顶部，歌在几十行之外。现在打开时把当前行滚到列表中间（抽屉有过渡动画，下一帧再量一次兜底）。
- 此刻页的播放列表：以前只在列表没滚动过时才定位，手动滚过一次就再也不跟随。现在「当前第几首变了」也跟过去并居中；用户刚手动滚过 2 秒内先让着他（程序自己滚的位置不算用户操作）。

### 酷狗模式下「每首歌都要点几次才播」（用户报障 2026-12-05）

现场证据：`data/log/mpv.log` 里同一条酷狗直链被 `loadfile append` 连打 44 次、间隔精确 1.5 秒（等于 `WHEEL_TICK_MS`），而同一时段 `events.jsonl` 里没有任何 `user.action` —— 是程序自己在循环，不是手点。当时的队列有 111 首、重复严重（蜉蝣志 ×24、晴天 ×11 等）。

四处成因与改法：

- **重复入队**：`playUrl` 每点一次就 append 一份副本。现在先认「队列里有没有这一首」，有就**就地更新那一条的直链**（换音源、签名过期都算同一首），不再攒副本；正在放的就是它，就 seek 0 重放一次。
- **认歌只认完整 URL**：酷狗/QQ 直链带时效签名（`/202612051411/<sig>/v3/<32 位 hash>/…`），签名一换就认不出队列里同一首。`findQByUrl` 改成四级：完整 URL → 32 位 hash → id → 同名唯一。
- **窗口映射错位**：`applyPlaylist` 按 URL 反查只返回第一个匹配下标，多个副本都映射到同一 q，`nextQ()` 要的那一份永远不在窗口里 → `wheelTick` 每 1.5 秒判定「缺下一首」再 append。现在用 `used` 集合让每个副本各认各的；「当前」项按 eid 认，不再按下标对。
- **冷启动时队列为空**：宿主刚起来 `state.queue` 还是空的，按 URL 反查一律 -1（`queueIndex` 恒为 -1）。现在 `applyPlaylist` 先把盘上队列读进来再对齐。
- **兜底**：`ensureNext()` 追加前先查 MPV 自己的 playlist，URL 已在里面就只重建窗口、不再 append。

验证：连点同一首两次队列不增长（56→56）；点一首新歌 +1 且正常起播；一分钟内 `loadfile` 只有正常预载那 2 次、零 error；`_t_wheel` / `_t_mpvkeep` / `_t_addplay` / `_t_play` / `_t_playspec` 全通过。

现场脏队列一并清过：`_fix_dupes.mjs` 按「同名 + 同歌手」保首次出现，112 → 56 项，顺序不变，`index` 跟着挪（原文件已备份成 `data/mpv-list.backup-*.json`）。

## 4.0.0 — 2026-12-05

### 搜索三栏：谁取到谁显示，取到就不再重画（用户口径 2026-12-05）

用户原话：「这个做三端 谁取到谁显示 取到就显示 后面不再刷新」。

- 「陪听记忆」全网搜索以前是一次 `netQuery` 等三家齐——最慢的网易要 1.7 秒，整页跟着一起等。现在三栏各发一次（`netQuery` 带 `src` 走 `searchOne`），谁先回来先填自己那一栏，另外两栏继续显示「正在搜…」；骨架一次建好，谁的货到了只往自己栏里填，页面不跳版。
- 每栏填完就**定稿**：新增 `netHand` 记住这次搜索，`renderNet()` 认领之后整片网栏一个字节都不碰。以前 tick 每 20 秒一次 `render → renderNet` 会 `replaceChildren()` 重建三栏，行的封面 `<img>` 全丢、等 `flushCovers` 再挂回来——既是「图片出现又消失」，也会把翻页 `insertBefore` 追加的行和滚动位置一起冲掉。
- 「音乐搜索」页同口径：`doSearch` 三家各发一次，谁回来只画自己那一栏（`applyCol` 单栏重画，不整页重建）。
- 实测单发耗时（刘德华）：酷狗 282ms / QQ 684ms / 网易 1723ms（网易要跑一遍歌手判定再补一次歌手歌单，反而最慢）。现在先出酷狗那一栏，网易最后补上。

### 软件简介换成新文案

市场里显示的就是 `package.json` 的 `description`（`describe.json` 里没有简介这一项）。改成：

> Coopanion 大肥鱼的音乐播放器：不用动鼠标键盘，说歌名就直接放歌，还能一次让她挑多首歌放给你听。支持网易云音乐、酷狗音乐与 QQ 音乐。MPV 模式下可以跨音源播放，某家放不了会自动换到另一家，并告诉你用的是哪个音源。客户端模式同样支持：除酷狗客户端要开它自己的窗口外，全程零窗口、不抢焦点。

版本仍是 4.0.0——npm 上 `dist-tags.latest` 是 3.0.19，4.0.0 从未发布过，不用升号。

### `_t_click_payload` 不再看真数据脸色

`recommend.json` 跟着当前播放器变，播放器是酷狗时那批歌根本没有 `songmid / mediaMid`，这个测试硬取前 3 条去断言 QQ 的键，必然失败（全量里唯一的红）。改成只挑带 QQ 键的条目，一条都没有就退到内置样本（巷口 / 晴天），测试不再依赖推荐池现在装的是哪家的歌。

### 全量回归不再跑客户端那一组（用户口径 2026-12-05）

用户原话：「客户端那边现在一直都没有去研究它的代码东西，那个东西一直都是稳定的，如果以后发现问题再说」——全量只留 MPV 链路 + 网页版 + 纯逻辑。

- `_t_all.mjs` 加 `CLIENT` 名单（15 个），默认跳过并在结尾报「跳过 N 个客户端组」：`_t_addplay` / `_t_fast` / `_t_smoke`（网易云客户端 CDP 与状态读取）、`_t_kugou_vip~vip4`（酷狗浏览器/会员凭据）、`_t_qq` / `_t_qq_wait` / `_t_qq_client` / `_t_qq_client_fix` / `_t_qq_playlist` / `_t_qq_sign3~5`（QQ 登录窗口、客户端放歌、页面签名）。
- 文件一个不删，只是默认不跑；`node _t_all.mjs --with-client` 可以连客户端组一起跑，`--list` 只列清单（含跳过项）。
- 带过滤词（如 `node _t_all.mjs kugou`）按点名跑，不再套客户端过滤。
- 现在默认 **115 个文件**（130 − 15），点名验证：`node _t_all.mjs webport` 只跑 1 个，✔ 通过。

### 网页接口端口：改 `webPort` 立即生效、被占后能自己恢复

`src/webapi.js` 以前只在第一次 `start()` 时读一次 `cfg.webPort`，之后 `if (srv && srv.listening) return` 直接挡掉 —— 配置里换了端口等于没改，非得重启宿主；而且 `boundPort` 在 listen 之前就赋值，被占时报出去的端口是错的。

- 拆成 `ensureServer()`：目标端口与当前绑的一致就什么都不做；不一致先关旧再起新（`noteCfg` 每次递配置都会走一遍，所以改端口下一次面板调用就搬过去，不用重启宿主）。
- listen 成功（`listening` 事件）才写 `boundPort`；`pendingPort` 挡住同一端口被重复 `createServer`；`srv !== s` 的旧回调一律丢弃。
- 端口被占：清干净 `srv / boundPort / pendingPort`，不把宿主搞挂；占用解除后再递一次配置就自己起来了。
- 换端口时顺手 `closeAllConnections()`，旧端口立刻放开，不留悬挂连接。
- 新增 `_t_webport.mjs`：起 58199 → 重复 start 不重复起 → 改配置搬 58200（旧端口 fail）→ 58198 被占时不崩 → 占用解除后自动恢复，**全过**，退出码 0。
- 宿主 14:45:48 重启，`webapi.js` mtime 14:44:49 早于启动；`/api/ping` 回 `port:58123` 正常。

顺带确认：QQ 搜索在生产代码里已无老接口残留，`src/qqpanel.js:36` 只有 `search_for_qq_cp`（`client_search_cp` 仅存于一行注释 History）；榜单/歌词/单曲详情/评论各走自己的接口。

### 封面三端同时查：限速按家独立（用户第二轮口径）

用户口径（2026-12-05）：「三端其实查询的时候可以同时查询的，只要限制每端单独限制就可以了；查询的时候可以三端同时查询。」

- 第一版是**一条全局时间线**（`netGate` 单变量 `gateAt`，所有外网请求 600ms 一步）：酷狗搜索排队时，QQ 那张也得干等，三家互相堵。
- 改成**按通道各一条时间线**（`gateAt` 换成 Map：netease / kugou / qq / other，各 600ms 一步）：
  - `coverDataUrl` 按地址域名认通道（music.126.net / kugou / y.qq），下载图也各走各的；
  - `coverBatch` 先把地址按通道分组，各组并行下，组内仍 600ms 一张；
  - `coverLookupTracks` 把待搜条目按 source 分三组，三组**并行**，组内串行 600ms 一首；「连着 3 首拿不到就停 4 秒」的退避也变成每家自己的。
  - 此刻页的 priority 插队只顺延**那一条通道**。
- 实测（宿主 14:24:31 重启，covers.js mtime 14:24:16）：
  - 闸：三条不同域名地址 289ms / 同一条域名三条 1537ms → 三家是同时放行的。
  - 三源并行补图（句号/说散就散/模特）185ms 全部拿到；三条单跑合计 50ms、最慢 17ms。
  - 网页版三栏（网易云 159/589、酷狗 60/480、QQ 119/45474）同屏出图正常。

### 全天改动检查后修（2026-12-05 14:0x，按检查报告的 1→2→3→4 顺序）

用户要求：「把今天改动的代码整体梳理一遍，看看有没有错误和改动后遗留的痕迹」，检查出问题后一次性全修。

**① 补查会误报（真错误，已污染了日志）**
- 原实现：点歌后 1.8 秒看一次就下结论。点歌返 ok 只代表命令被收下，那时 MPV 往往还在放上一首（预加载/排队/被接力顶掉），于是「点《巷口》→ 看到《珊瑚海》」被记成 id-mismatch。`data/identity-errors.jsonl` 里 6 条全是这么来的（13:38–13:59）。
- 改成轮询（src/playerctl.js `verifyAfterPlay`）：等 1.5 秒，之后每 0.6 秒看一次，最多 9 秒；看到目标 ID（拿不到 ID 时才按歌名）才开始核对；一直没看到只写一条 `play.verify`（reason=not-reached，带 saw/sawId/waitedMs），**不写 identity-errors、不动曲库账本**。
- 实测：点《蜉蝣志》(酷狗) → 0.3 秒后手动跳到队列第 0 首《珊瑚海》 → 9 秒后 identity-errors 0→0，events.jsonl 记 `{"type":"play.verify","reason":"not-reached","want":"蜉蝣志","saw":"珊瑚海","waitedMs":9458}`（旧版本这里必写一条误报）。
- `verifyPlayed` 立即核对的语义保留（测试与手工排查仍在用）；`schedulePlayVerify` 改挂 `verifyAfterPlay`。

**② 试听片段污染曲库/账本**
- listening.js 写库前剥「（试听 60 秒）」后缀、且不把 60 秒当真实时长（保留原时长）；playerplay.js 记账用干净歌名；playspec.js 新增 `stripPreviewTitle` / `isPreviewTitle`。
- 补查里 `durBad` 对 `preview` 片段跳过（60 秒 vs 全曲不算「时长不符」）。
- 存量清洗：trackdb.json 里 4 条 `xxx（试听 60 秒）` 已剥后缀、durationMs 60000→0（备份 trackdb.json.bak-previewfix-20261205）；identity-errors.jsonl 6 条测试期误报整体归档为 `.bak-20261205`。

**③ 清掉改了没删的遗留**
- src/world.js：删 `_probeGlobals()` 临时探针（0.17.56 留的，注释自己写着「便于确认后删掉」，每次启动还在往 data/log 写 globe-probe.json/.jsonl）及其无用的 fs 导入。
- src/webapi.js：头注释从「网页挂在 doubao.link 上（公网）」改成本机口径；CORS 从 `Access-Control-Allow-Origin: *` + 无条件 Private-Network 收紧成**只回本机 origin**（127.0.0.1 / localhost / [::1]），外部网站拿不到 CORS 头；端口被占后 `srv` 正确置空，下次还能重试（以前占一次就永远起不来）。
- webui/panel.js：删「实际在出声 · X」死代码（后端 playerActual 恒为 []，今天加了第二条真音源标签后彻底没用），`lastActual` 一并去掉。

**④ 小瑕疵**
- webui/panel.js 歌手卡 `coverBox('npr-acv', a.name, a.cover, a.name)` → 第 4 参（artist）改传空串（原来补图键「歌手名|歌手名」永远对不上）。
- webui/panel.css：`.np-ctl-src2` 与 `.npr-psrc2` 公共部分合成一组选择器，尺寸各自保留（此刻页胶囊 / 播放条 3px 方块），外观不变。
- 仓库根一次性脚本 181 个（`_probe_*.mjs` 等）移到 `D:\Dev\_archive\netease-play-cleanup-20261205\`（仓库内不再堆）；删 `data/trackdb.json.bak.verify`、`data/log/globe-probe.*`。

验证：全量 126/128 通过；`_t_qq_quality` / `_t_qq_tiers` 失败原因是 QQ `c.y.qq.com/soso/fcgi-bin/client_search_cp` 现在回 500（手工 curl 同样 500），与改动无关。宿主 14:18:09 重启，8 个改动文件 mtime 14:09–14:11 均早于启动；web.html 重建 387.6 KB；网页版截图确认播放条「MPV · QQ 音乐 / MPV · 酷狗」两条标签与搜索三栏正常。

**补（2026-12-05 14:5x）：这两个测试改到生产同款接口，不再打老接口**
- 用户换 IP 后复测：老接口 `client_search_cp` 仍 500 / 5.1s / 空 body（换 IP 无关，是接口整条作废）；新接口 `search_for_qq_cp` 两次都是 200 / 237~291ms / 8.4 KB。
- `_t_qq_quality.mjs`、`_t_qq_tiers.mjs` 的 URL 由 `client_search_cp` 改成 `search_for_qq_cp`，并适配扁结构：`songmid / songname / interval` + 顶层 `size128 / size320 / sizeflac / sizeape / sizeogg`，免费判定从 `pay.pay_play` 改 `pay.payplay`；新接口不返 `media_mid`，按生产口径拿 `songmid` 顶。
- 两个脚本分别单跑通过（tiers 打出 6 首免费歌 × 16 档表，quality 巷口/晴天 10 档全 ✔，mpv 实播退出码 0）。老接口代码里已无引用，只剩 CHANGELOG 的历史记录。
- 顺手修 `_t_qq_quality.mjs` 里 mpv 那两行 `Duration=?`：mpv 0.42 起日志不再打 `Duration: 00:03:51`（实测 166 行无一处），改成从进度行 `A: 00:00:01 / 00:05:20` 取右边总时长（旧写法兜底），音轨行也从 `Audio: ...` 换成 `● Audio ... (mp3 2ch 44100 Hz 128 kbps)` 的读法。另加两条断言：整首应 > 60s、试听段应 ≈ 60s。复跑：巷口 `Duration=00:03:51`(231s)、晴天试听 `00:01:00`(60s)，两条 ✔，退出码 0。


### 缺封面：哪家的歌就去哪家取图，不跨家兜底

用户口径（2026-12-05）：「这个 3 处修改，哪家的歌曲就优先去哪家取；磁盘里已有的（三家谁有都行）直接用；当前是哪家的歌没图就去那家取，别去其他地方兜底。」

起因：正在放的《巷口》/梓渝（QQ，songmid 004N1WI313yVZh）没图。
- QQ 取榜缓存（data/chart-qq.json）的歌曲项里没有 albumMid/cover，入队就是空；
- ctlState 只按本地索引 data/covers.json 补地址，索引里没有「巷口|梓渝」；
- 此刻页兜底调 coverLookupTracks，而它**只搜网易云**，网易云搜「巷口 梓渝」只回 1 条《清风》，对不上 → 永远空。
- 其实 QQ 有图：https://y.qq.com/music/photo_new/T002R300x300M000002NxiF00T5YRT.jpg（HEAD 200 / image/jpeg / 49325 字节），插件取图通道也能转 dataURL（65791 字符）。

改法（4 处）：
- src/covers.js：新增 COVER_SEARCH（netease / kugou / qq 三家搜索各一个取封面的函数，QQ 按 albumMid 拼 T002R300x300M000、酷狗用搜索结果自带 cover）。
  coverLookupTracks 的条目带 source（或 client）时**只搜那一家**；不带 source 的老调用仍走网易云。
  cachedCover 命中（索引/磁盘上已有的图，不管当初哪家）直接返回，不联网。
- src/panel.js playTrack：coverLater 把 forceBackend / 三源 source 归一成音源传给 coverLookupTracks（卡名 reco/wx 不算音源）。
- src/panel.js now 快照：新增顶层 trackSource（取 playerCtl.trackSource），此刻页补图用它。
- webui/panel.js：coverBox 加第 6 参 src（写 data-cs）；needKeys 带上 source；记忆页列表行（item.source||client）、搜索三栏（栏名 k）、队列行（x.source）、播放条（trackSource||source）都传；此刻页 npCovOf 带 st.trackSource。

实测（2026-12-05 13:53 起，宿主 13:52:55 重启，src 三份 mtime 13:51:29 / 13:51:57 / 13:52:39 均早于启动）：
- 指定 netease 查「巷口 梓渝」→ 空（360ms，证明不跨家）。
- 指定 qq → `巷口|梓渝` len=65791（305ms）。
- 指定 kugou 查「小幸运 (Live)/白静晨」→ len=29063（322ms）。
- 指定 kugou 查「不该 (with aMEI)/周杰伦 张惠妹」→ len=43043（385ms）。
- covers.json 由 334 条涨到 337 条，新增 巷口|梓渝（QQ 地址）、小幸运 (Live)|白静晨（酷狗地址）、不该…（酷狗地址）。
- ctlState 队列里三条《巷口》与《小幸运 (Live)》已带地址；此刻页头部封面正常出图（截图 陪听记忆-巷口封面补上.png）。

### 此刻页头部同步：也挂两条音源标签

用户口径（2026-12-05）：「这个很好，然后此刻页同步修改。」

- webui/panel.js：此刻页头部 `ctlSrc`（播放器档位，灰底）之后新增 `ctlSrc2`，
  读 `ctlState.trackSource` 画**实际音源**（`MPV · 酷狗` / `MPV · 网易云` / `MPV · QQ 音乐`），
  取不到就 hidden，绝不用档位冒充。`ctl.append` 顺序改为 ctlSrc、ctlSrc2、ctlVia、…
- webui/panel.css：新增 `.np-ctl-src2`（白底描边）与 `.ne / .kg / .qq` 三色边字，`[hidden]` 不占位。
- 此刻页卡片点歌（`playOne`）**不动**：推荐/天气池本来就是按「播放器」档位取榜取的歌，
  item 不带音源字段，按档位放就是它自己的源；带 `forceBackend` 反而会引入不一致。

实测（2026-12-05 13:44，宿主 13:43:23 重启，panel.js mtime 13:42:39 < StartTime）：
- 面板窗口截屏，头部依次为 `MPV · QQ 音乐`（灰底，档位）→ `MPV · 酷狗`（白底蓝边，实际音源）→ `识别 · MPV 命名管道…`；
  当时放着《珊瑚海》周杰伦/Lara梁心颐，档位是 QQ、实际在酷狗出声，两条正好不同，证明第二条真读了 trackSource。
- 同刻 `/api/invoke ctlState`：label=`MPV · QQ 音乐`、backend=`mpv-qq`、trackSource=`qq`。
- 截图：`陪听记忆-此刻页两条音源.png`、放大件 `陪听记忆-此刻页标签放大.png`。

### 记忆页三栏点歌：点哪栏用哪家的源 + 播放条两条音源

用户口径（2026-12-05）：「搜索到歌以后，我点网易云的，它返回酷狗没有。页面的点击应该就是按实际音源直接播放。」
真因：记忆页搜索三栏 netRowOf 的点击只调了 play(item)，没把栏名带下去 ——
play() 拿不到音源时，后端就用「播放器」卡里选的档位（当时的 MPV·酷狗）去放，
拿网易云的数字 id 到酷狗找，于是弹「酷狗没有这个源」。独立「音乐搜索」页一直是带的，所以只有记忆页中招。

- webui/panel.js netRowOf：点击改成 play(item, k)。
- webui/panel.js play(item, srcWant)：srcWant 是 netease/kugou/qq 时额外带 forceBackend: mpv-<source>（后端只认 forceBackend，单传 source 只是记来源）。
- 播放条：pSub 里新增第二颗标签 .npr-psrc2 —— 第一条仍是播放器档位（ctlState.label），
  第二条是**实际音源**（ctlState.trackSource），例如「MPV · 酷狗」+「MPV · 网易云」；
  取不到 trackSource 就藏起来，绝不用档位冒充。panel.css 加 .npr-psrc2（白底描边，按源上色）。

实测：
- 网页版点网易云栏第 2 行 → play 请求体 {"title":"蜉蝣志 (烟嗓版)","id":"3455006829","direct":true,"source":"netease","forceBackend":"mpv-netease"}。
- 同参数单点：182ms 成功，backend=mpv-netease，MPV 报 298.026 秒（4:58）。
- 播放条两条标签实测 ["MPV · 酷狗","MPV · 网易云"]，截图见 陪听记忆-两条音源标签.png。
- 宿主 13:38:59 重启，panel.js mtime 13:37:38、web.html 13:37:43，均早于启动。


### 播放后补查一次（防数据库污染）

用户口径（2026-12-05）：「歌曲播放之后要补查一次，如果放的不对，要重新核对一次歌名，这是防止数据库的污染。」
原先只有 0.2.33 的 mpvIdentity()（读播放条时核对，3 秒一跳、被动）；点歌那一刻没人管：
inish() 里 
ecordPick 是按「请求的那条」写的账本，实际放出来的是不是同一首，只有放起来才知道。

- src/playerctl.js 新增 schedulePlayVerify() / erifyPlayed()：点歌成功 1.8 秒后补查一次。
  取「实际在放什么」走 mpvio.status() 的**原始标签**（不能读 ctlState：那条标题会被曲库错名反盖，一盖就看不出库错了）；
  MPV 之外的后端退到 ctlState（SMTC 给的就是标签原文）。
- 核对口径完全沿用 0.2.33：先按 ID/hash/songmid 查曲库，没有才 nsureTrack 查官方（查到写回）；
  再对歌手 → 时长（按秒取整，±1 秒）→ 最后回判歌名。
- 三条出口：
  1. 全对 → match，什么都不动；
  2. **歌名不对、歌手和时长都对** → 认定「库里这条 ID 的歌名记错了」→ putTrack 按实际播放的标题纠正曲库 +
     ixPick 纠正点歌账本（只改名、不加次数、不新建条目）；
  3. 歌手或时长也对不上 → 保留当前标题，只写 data/identity-errors.jsonl（phase:"verify"）。
- ID 对不上（点歌说放成了、实际放的是另一首）→ 只记 phase:"verify" + mismatch:["id"]（带 wantId/wantHash 便于对账），
  曲库和账本都不碰。连点两首时用 erifyToken 只核对最后一次，避免把后点的那首记成放错了。
- src/playerplay.js inish()：direct 且成功时挂一次补查，不 await、不阻塞播放。
- src/fastplay.js 新增 ixPick()；py/record_pick.py 新增 mode:"fix"（按候选 id 找已有键，改 name/artist，次数不动；
  找不到键只写 data/log/external.log 退出，绝不新建）。

实测（本机真数据，《蜉蝣志》/冀文刚，kugou hash B99A4444…，203 秒）：

- A 正常：{"ok":true,"why":"match"}，曲库不动。
- B ID 对不上（want 775667336）：{"ok":false,"why":"id-mismatch"}，identity-errors 新增一条 mismatch:["id"]。
- C 库名被改成「污染测试错名」：{"ok":true,"why":"fixed","from":"污染测试错名","to":"蜉蝣志"}，
  曲库回到「蜉蝣志 / 冀文刚 / 203000ms」，xternal.log 记 ix-applied（键 mpv-kugou:809462833）。
- 宿主端接线：点歌后 0.3 秒手动切到《珊瑚海》，1.8 秒那次核对写出
  phase:"verify"、mismatch:["id"]、mpvTitle:"珊瑚海"、wantId:"809462833"。


**「听歌排名」整页重做成「陪听记忆」—— 照 QQ 音乐 PC 21.x 那套骨架**

用户口径：这一页要像 QQ 音乐，不要表格；页签名字叫「陪听记忆」，旁边给个按钮能打开网页版。
样式先在 doubao-html 上逐轮验收（app_17kbfvz3v9h），验收完搬进插件真代码，这次是大版本。

界面（`webui/panel.js` 新 `mount`，旧表格版留作 `mountLegacy` 对照）：

1. 左栏浅灰 `#F7F8FA`：顶部 2×2 四格统计（总点歌 / 总听歌 / 歌手 / 累计时长）；
   三项导航「点击 / 最近播放 / 本地和下载」；下面「按音源」三组（网易云 / 酷狗 / QQ），
   每项右侧带条数；选中态是浅灰胶囊 + 深色字，**不是绿色**。
2. 右栏纯白：54px 通栏十行（内部滚动）、**隔行浅灰斑马纹、不画分隔线**；
   封面 38px 圆角 3px 首字色块（暂无图片，走 base64 的方案另行评估）；
   歌名 13px + 歌手 11.5px 另起一行；数字右对齐 `tabular-nums`。
3. 右上角两个互斥图标：三横线＝歌曲视图，人形＝歌手视图。歌手视图左 214px 歌手卡列
   （圆色块 + 名字 + N 首 · M 次），右侧该歌手歌曲（行内听次数、时长），点行即播。
4. 搜索「本地 / 全网」二选一：本地实时过滤当前列表（计数变 `6 / 300 首`）；
   全网回车触发，走三源并行 `searchAll`，结果逐条带音源标签和「点播」小胶囊。
5. 底部播放条（仿 QQ，64px）：封面色块 + 歌名歌手 / 上一首 · 绿色圆形播放键 · 下一首 /
   3px 进度条（hover 浮白心绿点，点哪跳哪）/ 两端时间码 / 下载当前曲、打开下载文件夹。
   数据全走 `ctlState`，动作走 `ctl`（toggle/prev/next/mode/seek），轮询 3 秒一次，
   只在面板可见时拉。

后端（`src/panel.js`）：

- rank 分支新增四个方法：`ctl`（`ctlDo` + 顺带回 `ctlState`）、`ctlState`、`local`、`netQuery`
  （带 `src` 走 `searchOne`，否则 `searchAll`）。
- 新增 `rankLocalFiles(cfg)`：扫 `dlDirOf(cfg)`（默认 `D:\陪听MP3`），只要
  mp3/flac/m4a/wav/ogg/ape，按 `歌手 - 歌名` 拆名，回 `{ok, dir, count, list:[{title, artist, ext, mb, at, file}]}`，
  按修改时间倒序；读不到目录就回 `ok:false` 并带错误，前端原样显示。
- `import` 补 `dlDirOf`。

页签（`src/world.js`）：`rank` 的标题由「听歌排名」改为「陪听记忆 / Listening memory」，
并新增 `links: [{ label: '打开记忆网页', href: 'https://vcnmumg226kv.doubao.link/app/app_17kbfvz3v9h' }]`，
由宿主的 `pagetitle-actions` 渲染成页面标题行右侧按钮。

样式表：`webui/panel.css` 末尾新增 `.npr-*` 独立命名空间（约 320 行），不动任何旧的 `.np-*` 规则。

实测返工（2026-12-05 下午第一轮）：

- 点本地歌会重启宿主 —— 根因是本地行 `onClick` 调 `dlOpen`（`spawn('explorer.exe')`）。
  **「打开下载文件夹」整块功能删掉**（按钮、方法调用、`dlOpen` 引用全清），
  播放条右侧那个位置换成「播放队列」入口。
- 本地歌点了没声 —— 补 `rankPlayLocal(cfg,a)`：校验文件 → `playerNeeds(cfg).backend`
  必须是 `mpv`（不是就明说去「模型」页切，不偷偷起第二个播放器）→ `mpvPlayUrl(...)`，
  `listMode:'keep'`（选本地歌不清播放列表）。
- 点行没反馈 —— 行 `cursor:pointer`、`:active` 变色、点击后 `.tap` 闪 320ms 浅绿、hover 序号变播放三角。
- 本地列改「时长 / 格式」，时长借 `trackDurOf(source, title, artist)`，借不到留空。
- 播放队列抽屉：标题「播放队列 / 共 N 首歌曲」+ 白卡列表，点行 jump、行尾移除，
  顶部垃圾桶按用户要求删掉。
- 搜索「本地 / 全网」分段控件字号偏大（用户截图）：`.npr-seg button` 提到 10.5px / 18px 高，
  选择器带 `button` 压住 `.npr button { font: inherit }` 的继承。
- **全网搜索恒空**：`renderNet` 只在 `r.netease/r.kugou/r.qq` 上找，而后端 `searchAll` 的形状是
  `{ok,kw,mode,cols:{netease:{ok,list,error},...}}` → 永远取不到。改为先取 `r.cols` 再退回本体，
  条目时长用 `x.duration`（秒）；三家全空时把各自 `error` 拼进空状态文案。
- 本地行把格式拼进了 artist 传参（队列里出现 `泡沫 - G.E.M.邓紫棋 · MP3[local]`）：
  拆成 `artist` 与 `showArtist`，只显示用后者。
- 点「平凡之路」显示播放失败：流水里三次 `play.backend` 都是 `backend:"mpv-qq", ok:true`，
  但 MPV 队列里三条平凡之路都没成当前曲（`playlistPos:-1`，实际停在「碎碎念」）——
  命令被收下、mpv 解不开这条直链（VIP / 版权受限的典型表现）。前端补一道 1.6 秒回看：
  播放条上的歌名对不上就直说「这首没放成」，不再让人猜。
  **后续实测推翻了「VIP/版权」这个判断**：`_probe_qq.mjs` 取到 320k 直链
  （`aqqmusic.tc.qq.com/M800002gKWXE1w1uv4.mp3`，206 / audio-mpeg / 12 042 645 字节 / ID3 头正常），
  `_probe_qqplay.mjs` 直投 MPV 立刻播起来（playing=true，timePos 2.4s，dur 301）。QQ 账号侧
  `qqUin=104105`、`qm_keyst` 95 字、`qq-vip.json` 到 2027-01-03 未过期。**链路本身没问题**。
- 真凶在 `src/mpvio.js` 的 `playUrl`（keep 分支）：`playlist-play-index` 是「发了就不看回执」，
  上一首还在预加载时这条命令会被吞掉 —— 条目进了队列、MPV 还在放上一首，
  函数照样回 `ok:true`。这就是「点了平凡之路、界面上说在放、耳朵里还是碎碎念」。
  改成看回执、失败重试一次、两次都不成回 `{ok:false, reason:'no-switch'}` 并明说
  「这条已经进队列，可以在播放队列里手动点」，不再假装成功。
- 另一个状态坑：MPV 是常驻进程，宿主重启多次它不退出，`mpv-list.json` 落盘的旧队列
  又被 `ensureRunning` 恢复回来，跨重启容易错位（`playlistPos:-1`）。本轮清过一次
  残留队列（`data/mpv-list.json`、`mpv-now.json`），任务 #69「冷启动下标对齐」仍待做。
- 全网搜索结果改成**按音源分组竖排**（照「音乐搜索」页的样子）：一家一块，
  块头「网易云音乐 · N 首 / 酷狗音乐 · N 首 / QQ 音乐 · N 首」，空的块直接写没搜到和原因；
  行内不再挂来源小标签，序号改成通排。
- 搜索框右侧加 `×` 一键清除：有字才出现，点了清关键词、清全网结果、回到初始提示。
- **QQ 点歌放不出的根因（本轮锤死）**：`trackdb` 里 64 条 QQ 记录的 `mediaMid` 被写成了 `songmid`
  （`playspec.js` 老兜底 `if (!o.mediaMid && o.songmid) o.mediaMid = o.songmid`）。
  QQ 拼 filename 用的是 `M800 + mediaMid`，拿 songmid 顶上，服务端照样回 purl、照样标 320k，
  但真去取是 **HTTP 404**（响应体 `{"error":...}`），mpv 放不出、界面还报「正在放」。
  实测同一首《平凡之路》：`mediaMid=000T1Ws32MWrUj`（=songmid）→ 404；
  `mediaMid=002gKWXE1w1uv4` → 206 / 12 042 645 字节。
  修三处：① `playspec.js` 删掉那条兜底；② `playerplay.js` 的 mpv-qq 分支与 `resolveQueueUrl`
  发现 mediaMid 为空或等于 songmid 时，按 songmid 现搜一次拿真 media_mid；
  ③ 清洗 `data/trackdb.json` 里 64 条脏值（备份 `trackdb.json.bak-2026-12-05`）。
  验证：mediaMid 置空后 `resolveQueueUrl` 自动补成 002gKWXE1w1uv4，HTTP 206 / 12MB。
- **点歌记账漏记 QQ/酷狗（用户现场：蜉蝣志听了二十遍，一条都没进账本）**：
  `py/record_pick.py` 里 `key = "%s:%s" % (client, sid) if (client and sid.isdigit()) else ""`
  —— 只收纯数字 id。QQ 的 songmid（`000mvdhJ0oXejQ`）、酷狗 hash 都不是纯数字，
  于是每天的点歌全走 `no-numeric-id` 丢掉（`data/log/external.log` 里一堆）。
  改成有 sid 就记，键仍是 `client:sid`（`mpv-qq:000mvdhJ0oXejQ`），
  前端 `srcsOf` 本来就认 `includes('qq')/includes('kugou')`，音源标签与三栏计数自动跟上。
  验证：手动喂一条 → 账本新增 `mpv-qq:000mvdhJ0oXejQ count=1`。
  注：历史那二十次没有流水可回补，只从现在开始记。
- **全网搜索结果改成三栏卡片**（照「音乐搜索」页那套，用户口径「一眼看到同一首歌在不同平台的信息，
  用颜色区分平台」）：一栏一家，栏头色条 + 名字 + 条数（网易云红 `#c62f2f` / 酷狗蓝 `#2ca2f0` /
  QQ 绿 `#31c27c`），40px 紧凑行（28px 色块封面 + 歌名/歌手两行 + 时长），点行即用那一栏的源自播；
  栏内自己滚动（上限 468px），窄窗口（<662px）自动落成一栏一栏竖排。
- **搜索历史**：本地 / 全网各存 10 条（`localStorage` 的 `npr-hist-local` / `npr-hist-net`，
  去重、最新在前），回车才记（不会把半截词记进去）；点历史 chip 直接复搜那一栏。
  没历史时整行不占位，切换「本地/全网」时跟着换标签（本地最近 / 全网最近）。
- 三栏各栏内部滚动（栏高拉齐、栏头常驻），外层列表在「全网」下不再自己滚、也不再冒页面级滚动条；
  因为能往下滚，单次搜索量从每家 20 条放宽到 **60 条**（`searchpanel.js` `PAGE`，
  三家 `pagesize` 夹取上限 20 → 60，实测网易云/酷狗/QQ 都能一次给 50 条，最慢 413ms）。
- **真封面接上了**（收尾第二步）：搜索三家都带 `cover`（网易云走 `song/detail` 批量补 picUrl、
  酷狗把 `Image` 的 `{size}` 换 240、QQ 用 `albummid` 拼 `T002R300x300M000*.jpg`）；
  图落 `下载目录/封面`，文件名 = URL 的 sha1 前 16 位，**同一张专辑图只存一份**（不是每首歌一份）；
  面板拿 data URL 显示，内存 LRU 400 张，取不到就退回首字色块。
  点歌时把 `歌名|歌手 → 封面地址` 记进 `data/covers.json`，以后播放条 / 队列 / 历史列表都按这条回查，
  不用每次再搜。实测：网易云 7/7、酷狗 59/59、QQ 60/60 都有图，9 张落地 413KB。
- 点歌**当场就把封面刷到播放条**（不再等 1.6 秒的核对），后端同时把这张图预下到 `封面` 目录，
  所以先显示的是本地文件、命中就秒出；本地没有才联网取。实测：无文件 → 127ms 下载落盘，
  新进程读盘 3ms。
- **库里老歌也有图了**：列表 / 歌手卡 / 队列 / 播放条上那些没有封面地址的行，按「歌名+歌手」
  让后端现搜一次（网易云搜 5 条，歌名对得上才认），认下来写进 `data/covers.json` 并把图落到
  `封面` 目录，第二次打开直接命中磁盘。网易云原图常 700KB~4MB（超上限会被丢），统一加
  `?param=360y360` 取缩略图。实测用户截图里那 9 首都出图（828ms），瞎编的歌名正常放弃。
- 按用户口径调了两头：**磁盘随便占、内存卡死**。
  磁盘：网易云统一取 `?param=500y500`（实测平均 30KB/张，1 万首约 290MB，算上专辑复用更低），
  上限放宽到 1.5MB 不再丢图；内存：后端缓存从「400 张」改成「64MB 字节上限」，
  前端 url 缓存和 歌名缓存各封顶 240 条，超了丢最早的并清掉 tried 标记
  （再滚回来重新问一次后端，命中磁盘，不会重复联网）。
- **列表改成分批渲染**（用户口径：一屏全画太慢）：先出 30 行，滚到距底 300px 再续 30，
  行尾有「已显示 x / y 首 · 继续往下滚加载」；换导航 / 换视图 / 改搜索词回到第一批，
  切歌重绘时保留滚动位置不跳回顶部。
- 封面取图只做**视野附近**的格子（上下各留 600px）；滚出两屏的行把 `img` 摘掉
  （首字占位还在、地址和数据都留着），滚回来再挂回去 —— 几千首也不会把图全压在内存里。
- 列表改成分批渲染（用户口径：一屏全画太慢）：先出 30 行，滚到距底 300px 再续 30，
  行尾标「已显示 x / y 首 · 继续往下滚加载」；换导航 / 换视图 / 改搜索词回到第一批，
  切歌重绘保留滚动位置不跳回顶部。**队列抽屉同样分批**（打开时若当前首在 30 之后会一次放到位）。
- 封面只在**视野附近**取图（上下各留 600px）；滚出两屏的行把 img 摘掉（首字占位、地址、
  数据都留着），滚回来再挂 —— 几千首也不会把图全压在内存里。
- **修「列表 113 行以后没图」**：根因是网易云 `api/song/detail` 开始回 `code 405 / songs: []`
  （前几十次还能通，之后一律 405），搜索页和按歌名补图都断在这。改走
  `api/v3/song/detail?c=[{id,v:0}]`（字段 `al.picUrl`），老接口降为兜底。
  实测第 124~140 行那批 15 首从 0/15 变成 **15/15**，1085ms。
  同时把后端单批上限从 24 提到 30，跟前端一批 30 首对齐（之前每批会漏 6 首且被标记成「问过了」）。
- **封面取图降速**（用户判断：太快触发对方拒绝）：搜索并发 5→2、每首之间歇 160ms，
  图片下载并发 6→3、每张歇 80ms；连续 3 首拿不到就停 4 秒再继续。
  前端每批从 30 首降到 15 首、批与批之间隔 400ms。
  失败记录从「本进程永久黑名单」改成 5 分钟时效 —— 之前一次抖动那张图就永远没有。
  实测：15 首一批约 3.7~4 秒，14/15、15/15 成功。
- 取图节奏按用户口径改成**单取、1 秒一次**（不急）：搜索严格串行、每首之间歇 1000ms；
  图片本身走 CDN，串行 2 并发、每张歇 250ms（不跟搜索抢同一把限额）。
  实测 6 首无索引的曲目 8.3 秒补完，6/6 成功。
- 取图间隔 1000ms → **600ms**（用户口径）；曲目索引查询加了「同名兜底」（歌手写法差一个字也能命中）。
- **点歌当场出图**：`playTrack` 分两种——
  `coverMode:'sync'`（陪听记忆页用户主动点）：播放先发出去，再把封面找好随返回带回，
  前端直接画到播放条，不等那一屏慢慢补；
  `'async'`（此刻页推荐 / 接力 / 工具点歌）：后台补图，不拖慢播放，补完下一 tick 就有。
  这样从「此刻」页推荐过去的歌，陪听记忆里也有图。
- 修 `nearView`：播放条不在列表容器里，之前会被「视野过滤」误判成远处而不取图。
- **本地有图立即显示**（用户口径）：`rankSnapshot` 每行多带 `coverLocal`（后端 stat 磁盘判断，
  判断结果带 memo），前端把封面请求拆两路——本地已有的走新方法 `coverLocal`（只读磁盘、不联网、
  不限速、一批 48 张并行，实测 40 张 **11ms**），本地没有的才走原联网小批；重画列表时内存命中的当场画上。
  前端要求不再「有图的也要等 2 秒」。
- **取图全局限速**（用户口径：「QQ 酷狗一起限速」）：`covers.js` 加 `netGate` ——
  补图链上所有外网请求（网易云搜索 + 网易云/QQ/酷狗的图片下载）共用一条 **600ms** 时间线，
  不分域名。之前只限了网易云搜索，图片还并发 2、250ms 打 y.qq.com，等于把 QQ 也刷了。
  实测 3 个跨域名请求 1840ms（第 1 个立即、之后每 600ms 一个），确认是同一条队列。
  前端「按歌名现搜」每批 15 → 6 首，免得一次排 9 秒才回来。
  **读磁盘的 coverLocal 不过闸**，本地有的图依旧立即显示。
- **此刻页头部加封面**（用户口径：「此刻页面的播放条换成现在这个显示图片的」）：
  结构改成 `header > .np-hero`（左 52px 圆角封面 + 右「谁在陪听 / 《歌名》歌手」），
  下面还是原来的控制条。`nowSnapshot` 多返回 `cover` / `coverLocal`（同陪听记忆那套，
  取自 data/covers.json + 磁盘判断）；前端本地有走 `coverLocal` 直接读盘，没有才联网补，
  一首只取一次，没在放时清空回占位。
- **修「此刻页图片不显示」**（真凶）：`cover` / `coverLocal` 两个方法原来只写在 rank 分支里，
  此刻页调 `cover` 会落到「now 没有这个方法」，图永远不显示。现在提到所有 panel 分支**之前**统一处理。
- 此刻页取图**优先级最高**：请求带 `priority:true`，`netGate` 支持插队（立刻发、后面排队顺延），
  不再排在陪听记忆那屏批量补图后面；实测本地命中 **3ms** 返回 48KB。
- 此刻页封面不看 `playing` —— 只要快照里有歌名就画（酷狗/MPV 有时歌名先到、在播状态没跟上，
  按 playing 判会把图吞掉）；轮询 3s → **2s**。
- **不再自动弹 QQ 网页**（用户口径，方案 A）：`qqPreviewRecheck` 里 `allowOpen` 从 true 改成 **false** ——
  票据失效时只在登录窗本来就开着的情况下顺手读 cookie，**不再主动拉起可见的 Edge**。
  （真凶证据：12:04:51 那个 `--remote-debugging-port=9224 --user-data-dir=...qq-profile https://y.qq.com/`
  的 Edge 进程，无 headless，就是这里放出来的。）
- **这种错给文字 + 语音**：`qqVkey` 把 `needLogin` 带到 `playerplay` → `playTrack` 生成 `notice`
  （文字：到「模型 → QQ 音乐」点「打开登录窗」重新登录）并**直接念一句**
  （`speak()`，没配语音就只留文字）；前端 `showPlayResult` 收到 `notice` 单独弹一条 toast，
  陪听记忆 / 此刻 / 搜索三页点歌都覆盖。
- **酷狗 / 网易云同步「文字 + 语音」报错**（用户口径：「看不到文字的时候用语音提示」）：
  `playTrack` 里新增 `noticeOf(r, a)`，三家统一判——
  · `needLogin`（QQ 票据被拒）→ 说「重新登录一下就好」
  · `vipExpired` / `need-vip`（酷狗 / QQ 会员档落试听）→ 说「要会员才能完整播放，现在只能试听」
  · `ok === false`（直链取不到、MPV 没放起来、后台通道出问题）→ 把 `message` 里那句人话念出来（截 40 字）
  · 只拿到试听 → 说「只拿到试听片段」
  文字走 `notice` → 前端 `showPlayResult` 单独弹一条 toast；语音走 `speak()`（cfg.ttsUrl / ttsVoice，已确认配置在）。
  同一首同一种问题 **30 秒内只念一次**。
- 点左栏任意入口（点击 / 最近播放 / 本地和下载 / 网易云 / 酷狗 / QQ音乐）自动切回「本地」，
  全网搜索态下不再出现「点了没反应」；分段按钮高亮和输入框提示一并复位。
- **栏内滚到底自动续页**：每栏到距底 120px 就按 `page+1` 再要一批（只往这一栏追加行，不重画整页，
  滚动位置不丢），栏头条数跟着涨「已载/共」；取空、全重复或够 total 就停。
  实测分页有效：酷狗 p2 新 59 条、QQ p2 新 42 / p3 新 46，网易云 total=7 一页到底。
  三家分页都有轻微错位重条（酷狗 1/60、QQ 18/60），前端按「歌名+歌手」去重。
- 搜索历史改成**点输入框才出现**：`kw` focus 才显、blur 后 160ms 收；chip 用 `mousedown`
  阻止默认防止失焦导致点击落空。
- 全网结果行里多出来的那个重复序号列去掉（截图里「1 平 平凡之路 1 5:02」的那个 1）。
- 播放条「下载」前面加**音量喇叭**：点一下弹出竖条（11px 绿点 + 细轨，`rotate(-90deg)` 的
  native range，走 `ctl volume`），拖动时数字实时跟，停手 160ms 才真发一条命令；
  音量 0 / 静音时喇叭换成带叉图标，点面板别处自动收起。
- **本机端口 + 网页版**（用户口径：「宿主开一个端口，让网页读取和链接控制操作」）：
  · 新增 `src/webapi.js`：只绑 `127.0.0.1:58123`（`cfg.webPort` 可改），两条路由——
    `/api/ping` 探活、`/api/invoke` 把 `{panel, method, args}` 原样转给 `panelInvoke`。
    面板有什么方法网页就能调什么（`snapshot` / `play` / `ctl` / `ctlState` / `netQuery` / `cover`…），
    逻辑不抄第二份，全部一个真源。`srv.unref()` 不拦宿主退出，`EADDRINUSE` 只打日志不抛。
  · 同一端口还多一条 `/`：返回 `webui/web.html`（构建产物），**同源**，跨域 / 混合内容 /
    私有网络预检一律不用管。本机浏览器直接开 `http://127.0.0.1:58123/` 就是完整网页版。
  · `_build_web.mjs` 构建：不抄第二份 UI——内联 `webui/panel.css` + `webui/panel.js`
    （只把 `export default {` 换成挂到 `globalThis.__NPR_PANELS__`），再用假 ctx
    （`root` / `language` / `ui` / `invoke` / `interval`）把 rank 页 `mount` 起来；
    输出两份：项目目录那份（可发 doubao-html）+ 仓库 `webui/web.html`（给端口用）。
  · **改网页不用重启宿主**：`web.html` 是每次请求现读盘的，重跑构建脚本、浏览器刷新就是新版
    （实测 web.html 12:29:30 晚于宿主 12:28:59 启动，网页照样是新行为）；
    只有改 `src/webapi.js` 路由/端口、或改 `src/panel.js` 后端方法才需要重启宿主。
  · 页签右上角「打开记忆网页」改指 `http://127.0.0.1:58123/`（原来指向旧的静态预览稿）。
  · **三端时长（用户 2026-12-05 口径）**：同一首在 网易云 / 酷狗 / QQ 各存一份时长
    （`durByClient`，来源 `data\track-dur.json` + 流水自己记的）。
    · 记忆页（宿主面板）**只显示当前播放器音源那一份**（`snapshot.playerSource`，
      mpv-kugou 就取 kugou），没记到这首的那一版就留空 —— 不再拿「三家最长」冒充。
    · 网页版把时长**拆成三列**（网易云 / 酷狗 / QQ），当前音源那列加粗；
      点任一列（列头或单元格）只切网页自己高亮哪一列，记在 `localStorage.npr-durpick`，
      **不发任何后端请求、不动播放器**。`本地和下载` 那页是文件大小/格式，仍单列。
    · 实现：`webui/panel.js` 里 `isWeb = !!ctx.web`（网页构建脚本给 `ctx.web=true`），
      三列只在网页里建；CSS 用 `.npr.web3.dur3` 控制显隐，面板那边一行样式都不变。
      列宽逐列对齐：`听歌 54 / 三端各 54 / 最近 58`，表头与行的横向 padding 统一 8px，
      行容器与表头都不再留常驻 padding，滚动条宽度由 `syncHeadPad()` 量出来后补到表头右侧
      （第一版漏了这几条，表头「最近」按内容撑宽 + 滚动条宽度差 → 整张表右移，已修）。
    · **搜索页手动点的歌两边都记**（用户 2026-12-05 口径）：以前那页带 `noCount`
      （只进听歌流水、不进点歌账本），现在去掉了 —— 点歌次数与听歌次数一起涨。
      AI「搜一下」替你挑的那两路（`pickSearchPlay` / `pickSearchPlayAll`）仍带 `noCount`，
      程序挑的不算你点的。实测：搜索页放一首 → `totalRequests` 476→477、
      账本 `mpv-kugou:775667336` 12→13；播满一段后 `totalListens` 1809→1810。
    · **播放条按参考图放大、图标同比放大、位置重排**（用户 2026-12-05 口径，
      从他给的截图量的：条高约 104、封面 54、播放键 48、进度条 9）：
      条高 64→104，封面 38→54，播放键 30→48，上一首/下一首/模式/音量/下载/队列
      图标 15→20（音量 19），图标池 26→34；进度条 3px→9px、滑块 9→16、
      时间 10.5→12.5；歌名 12.5→14.5、歌手 11→12.5、播放器标签 10→11；
      左右两栏 200→248 / 80→118，中段按钮间距 10→18。
    · **修播放条封面每 3 秒闪一次**（用户 2026-12-05 报「图片有了以后就不要刷新了」）：
      真因是 `paintCtl` 每次刷新都写 `pCv.textContent = 首字`，把已挂上的封面
      `<img>` 一起清掉，下一句 `setCoverImg` 再重挂同一张 dataURL（591KB 重新解码）。
      改成首字单独一个 `.npr-cvl` span，只改它的文字，图不再被摘。
      实测：修前 20 秒内 `npr-pcv` 的 `src` 被重设 6 次（约每 3 秒一次），
      修后 20 秒 0 次，`imgAdded/imgRemoved/srcSet` 全 0，播放条仍正常出图。
    · **顺着查了同一毛病的其他两处**（用户 2026-12-05 让一并查记忆页 / 此刻页）：
      · 记忆页「播放队列」抽屉：抽屉开着时 tick 每 3 秒无条件 `replaceChildren`，
        整列队列封面跟着重建、重新解码。加了签名判断（歌名/歌手/音源/有没有图/
        当前第几首/展开到第几首），一样就直接返回。实测：抽屉开着 12 秒
        `imgAdded/imgRemoved/srcSet` = 0/0/0（队列 23 张封面都在）。
      · 此刻页：头部封面 `npCovOf` 本来就有「一首只取一次」的 `npCovKey` 守卫、
        队列 `renderQueue` 本来就有签名守卫 —— 这两处没有该问题，未改。
    · **修「搜索页点歌弹出没有完全对得上的版本」**（用户 2026-12-05 口径：
      「页面上的点歌都是固定记录、有明确 ID，播放控制不该生效，只按当前传入的 ID 确定；
      那套版本匹配只留给 AI 报名字」）：
      真因是 `src/play.js` 的「有 ID 走 ID、无 ID 才搜索」只写在网易云客户端那一档，
      MPV 三档直接进 `playOnBackend`，一句 ID 判断都没有；再叠上 `playlink.js` 的
      `if (!hash || !albumId)` —— 有 hash 只缺 albumId（搜索结果里很常见）也被拖去
      `kugouLookup` 按歌名打分，打不过就回那句给 AI 看的「请按候选定准歌名/歌手」。
      改法：前端页面点歌（记忆页列表/歌手页/时长格、搜索页三栏、此刻页卡片、换源按钮）
      一律带 `direct: true`；`play.js` 透传；`playOnce` 各档在 direct 且缺 ID 时直接说
      「这一版没有…hash/songid，放不了」，不再按歌名搜；`kugouUrl` 在 direct 且 hash 在时
      跳过 `kugouLookup`；`friendlyErr` 把那句 AI 话术翻成「这一版没有可播的资源」。
      实测（本机真数据）：酷狗「蜉蝣志 / 云青」版 albumId 为空，direct 559ms 直接放起
      （`MPV 正在放：蜉蝣志`）；direct 但不给 hash → 6ms 回「这一版没有酷狗 hash，放不了」；
      同一首不带 direct（AI 报名字）→ 仍走搜索并回候选，老路原样保留；
      网页点酷狗第 2 行抓到的请求体是 `direct:true + hash`，播放条 `MPV · 酷狗 / 云青`。
    · **搜索三栏不再被 20 秒一次的 tick 整栏重建**（用户 2026-12-05：
      「这边应该是显示以后就不再刷新」「图片载入应该是逐步的」）：
      `render()` 每 20 秒拉一次 snapshot，`renderNet()` 无条件 `replaceChildren` 三栏，
      116 个格子的封面全被摘掉、等 `flushCovers` 再挂回 —— 看着就是图出现又消失。
      加了 `netSig`（关键词 + 三栏条数/错误 + 结果总条数；**不含** `netMore.loaded`，
      因为翻页是往栏里追加行，签名一变就会把追加的行整栏覆盖掉），签名一样就 return。
      实测 50 秒（跨两个 tick）：整栏重建 0 次、图片被摘 0 次、活着的封面 111/116（其余确实没图）。
    · 播放条左侧标明当前播放器（用户 2026-12-05 口径）：歌手名字后面挂一颗小标签，
      直接照抄 `ctlState.label`（`MPV · 酷狗` / `网易云客户端` …），按 `source` 上色
      （网易云红、酷狗蓝、QQ 绿），没在放歌时自动隐藏。`.npr-psub` 一行为
      「歌手 + 标签」，歌手先截断，标签不被挤掉。
  · **入口口径（用户 2026-12-05 定）**：正式入口只有 `http://127.0.0.1:58123/` 这一个；
    doubao-html 那份公网链接（app_17kbfvz3v9h）只当「看样式」的预览，不再作为发布/交付目标，
    以后也不用再为公网环境折腾跨域与私有网络预检。
  · `_build_web.mjs` 保留 `?still=1`：不开定时刷新，只渲一帧，留给截图验收用。
  · `src/manifest.js` 补登记两块漏登的模块：`covers`（封面）、`webapi`（网页接口）。
  · 实测：`/api/ping` → `ok`；`/api/invoke` 拿 300 首真数据（总点歌 463 / 总听歌 1790 /
    歌手 378 / 75.9h）、封面全是真图；`ctl pause` → `playing:false` 且进度冻住，
    `ctl play` → `playing:true` 且进度继续走，播完后自动接下一首。

## 3.0.19 — 2026-12-04

**冷启动收敛：同一音源几十秒内只拉一次，登录页不再反复刷新**

用户现场：本机跑全量时 QQ 音乐 / 酷狗 / 网易云被重复拉起 2–3 次，网页登录窗刷新 2–3 次。

根因三条：

1. `_t_all.mjs` 是每个 `_t_*.mjs` 各起一个子进程，模块级的「最近启动时间」变量**跨进程根本看不见**，
   于是每个碰到客户端的测试都判定「进程不在」再 spawn 一次；客户端单实例会把参数转给已有实例，
   但用户看到的就是窗口被反复唤起。
2. 酷狗 `openKugou()` 原来完全无闸，每次点歌都 `KuGou.exe <url>` 冷启一次。
3. 三个登录页 launcher 在调试口已通时都无条件 `location.href` 导航 —— 于是每次调用都刷新页面。

改动：

- **新增 `src/launchgate.js`**：`launchRecent(name, ms)` / `noteLaunch(name)` / `clearLaunch(name)`，
  状态落盘 `data/.launch-gate.json`，**跨进程可见**。落盘失败不影响主流程（失败即当没闸）。
- **接入闸**：网易云客户端 60s、QQ 客户端 45s、酷狗客户端 45s、三个网页登录窗各 30s。
  命中闸时**只等端口/SMTC 起来，不再 spawn 第二只**，返回 `{ ok:false, started:false, gated:true }` 或 `reused:true`。
- **酷狗 `openKugou` 改 async**：先 `kugouRunning()`（tasklist）看进程，不在跑且 45s 内起过就先等最多 8.4s 再决定，不盲目再起一只。
- **三个 launcher 加 `opts.nav`**：`qqOpenBrowser` / `kugouOpenBrowser` / `neteaseOpenWeb` 都能「复用窗口但不导航」；
  QQ 续票路径改用 `{ nav: false }`，续票不再刷新用户正对着的登录页。
- **`neteaseLogin` 加 45s 闸**：命中直接返回 `{ ok:true, reused:true }`，不再 spawn。
- **`manifest.js`** 的 `py` 块登记 `launchgate.js`。

验证：

- 新增 `_t_launchgate.mjs`（7 项：命中/未命中/窗口过期/清理/子进程写入父进程读得到）全过。
- 全量 `_t_all.mjs`：121 个文件全过，271.5s；期间客户端进程启动时间与 `.launch-gate.json` mtime **均未变**，
  即 0 次新拉起、0 次登录页刷新。

## 3.0.18 — 2026-12-04

**QQ 会员「只能试听」自治：掉到试听档时核会员有效期，没到期就续票重取**

用户现场：QQ 音乐账号会员正常，但陪听点歌只能拿到 60 秒试听。
实测定位到两层原因：

1. 老搜索接口（`search_for_qq_cp`，musicu 偶发 2001 时回退）的列表里**没有 `media_mid`**，
   取链只能拿 songmid 拼 filename，服务端返回 `fnameHitCache_200` 且只给 `RS02` 试听档。
2. `qm_keyst` 是滚动票据，配置里那份失效后服务端按匿名处理（会员接口返回 code=1000），
   而免费歌 128k 匿名也能取到 —— 所以 `qqProbe` 的「验活通过」并不能证明票据有效。

改动：

- **新增 `qqSongMediaMid()`**：落到试听档且 `media_mid` 缺省时，按 songmid 查
  `music.pf_song_detail_svr / get_song_detail_yqq` 补出 `media_mid`，补出别的值就重取一轮（匿名可用）。
- **新增 `qqRefreshLogin()`**：从 QQ 登录窗口的 profile 重读 cookie 续票；
  先读窗口，读不到才按需打开；`qqPersistHook` 把新 `qm_keyst` 写回配置（world 构造时注入）。
- **新增 `qqPreviewRecheck()`**：只掉到试听档时才触发 —— 先 `force` 核一次会员有效期；
  **明确到期就不做任何处理**（账号本来只有 60 秒，不弹窗、不重试），
  其余（会员还有效 / 票据废到查不出来）→ 续票，票据真换了才重试取链。60 秒冷却，避免连点反复开窗。
- **`qqVkey` 重构**：`call()` 每次现取 uin / cookie / g_tk（续票会就地改 cfg）；
  取链抽成可重跑的 `runAll()`；`media`/`attempts` 改为可重建；结果附 `recheck`（会员/续票明细）与 `mediaFix`。
- **`playerplay.js`**：试听提示不再一律甩「VIP 到期」——
  `recheck.vip.ok && expired` 才是真到期，否则提示「登录票据没被认，重新登录一次再试」。

验证：`--check` 三个文件通过；`_t_qq_preview`（4 首会员歌全 flac 整曲）、`_t_qq_vipinfo`、`_t_qq_tiers`、
`_t_qq_quality`、`_t_tier_ladder`、`_t_fullonly`、`_t_playtool`、`_t_manifest`、`_t_world_refs` 全过。
人为把 `qm_keyst` 打坏后实测：第一轮只给 `RS02` → 核会员（ok=false）→ 从 profile 续票（changed=true）
→ 重取拿到 `M800` 320k 整曲。会员有效期实测读到 `2027-01-03 11:54:48`（未到期）。

## 3.0.17 — 2026-12-04


**MPV 与插件/宿主彻底脱钩（Coopanion 安装包升级不再被陪听占住）**

用户口径：「让这几个 MPV 和插件分离，MPV 即使启动的时候也要与插件没有关系」。

根因：`mpvio.js` 起 mpv 时没给 `cwd`，Windows 把宿主的 `resources\app` 当它的当前目录；
mpv 又是 detached 常驻，进程一直持有这个目录的句柄 → Coopanion 安装器备份旧文件时
`rename resources` 被 `Access is denied` → 回滚、退出码 2。

- **新增 `src/detach.js`**：所有外部进程统一的脱钩口径
  - `childEnv()`：剥掉 `ELECTRON_*` / `CHROME_*` / `NODE_OPTIONS` / `NODE_PATH` / `npm_*`，保留 PATH、SystemRoot；
  - `detachOpts(cwd)`：`detached` + 无控制台 + **显式 cwd** + 干净环境。
- **MPV**（`mpvio.js`）：spawn 改用 `detachOpts(mpvHome())`，工作目录落 `D:\Dev\mpvx`（或回退目录），
  不再继承宿主目录；`tasklist` 探测也固定 cwd。
- **所有其它外部进程补显式 cwd**
  - `proc.js`：`cwd: null` 的脚本统一落 `py/`（原来会落到 `resources\app`）；
  - 网易云客户端 `client.js`、酷狗 `playerplay.js`、QQ 客户端两处 `qqclient.js` 与 `qqpanel.js`、
    QQ 评论 headless `qqcomment.js`、浏览器登录窗 `neteasepanel.js` / `kugoupanel.js` / `qqpanel.js`；
  - 语音：`speak.js`（播放 PS）、`winvoice.js`、`edgevoice.js`（python）→ `data/`；
  - `audioout.js`（每 250ms 一次）、`kugoupanel.js` 的 `curl` / `runCmd`、`download.js` 的资源管理器。
- **插件停用/宿主退出带走 MPV**：`world.stop()` 末尾 `await quitMpv('world-stop')`，
  以前 detached 的 mpv 没人收，宿主退了它还在。
- **`manifest.js`**：`py` 块登记 `detach.js`。
- 实测（handle64 对照）：旧 cwd 启动的 mpv 持有 `D:\Programs\Coopanion\resources\app` 句柄；
  新口径启动的 mpv 查不到任何 `resources` 句柄。

## 3.0.16 — 2026-12-04

**版本词不再一票否决；MPV 档接力断了也不停止**

用户口径：「名字带 Live 是优先选 Live，不是必须」；「MPV 这条新建规则，失败就放另外一首，不停止」；
「客户端那条按现在的规则，客户端看得准」。

- **版本匹配（三处统一：网易云 / 酷狗 / QQ）**
  - 目标歌名自带 `Live` / `现场` → 同版候选 **+18**，且不再扣版本分；
  - 目标不带 Live、候选只有 Live 版 → **照样放**（只扣 8），不再报「没有完全对得上的版本」；
  - 目标带 Live 但没有 Live 版 → 放普通版，只标一句「没拿到要的版本」；
  - 除 Live 外的版本词（伴奏 / DJ / remix / 氛围版等）命中目标词同样免扣，对不上统一扣 8（封顶 24）；
  - `playlink.js` 新增 `versionTags` / `softPair` / `rankCandidate`；
    `scoreSong` 版本词计分重写；网易云、酷狗候选判定由「字面完全一致」改成「底名 + 歌手对得上」；
  - `playerplay.js` QQ 客户端 / MPV·QQ 两条搜索路径改用 `softPair` + `rankCandidate`
    （版本吻合 > 字面一致 > 时长），不再因版本不同直接失败；
  - `py/addplay.py` 同口径：`version_tags` + 质量闸 50 → **30**，「版本名」只在版本词确实不同时才标疑点；
  - 顺手修掉 `qq-client` 分支里 `list` 未定义的原有 bug（走到那行会 ReferenceError）。

- **接力点歌按播放器的源自动分档**（`world.js`，`isMpv = needs.backend === 'mpv'`）
  - `mpv-*`：
    - 播放条变了不再判 `not-hers` / `switched` —— `base` 跟到当前这首，接力继续；
    - 30 秒核对没落到目标歌上 → 不关链，`base` 跟随；
    - 点歌 60 秒没落地（`arming-giveup`）→ 只清 `pending`，重新挑；
    - 投递失败 → **不重试同一首**，记进本轮跳过名单直接换一首；
    - 连跳 3 首 → 缓 60 秒再挑，状态仍是「在跑」，面板不显示「已停止」；
    - 历史遗留的 `not-hers` / `switched` / `arming-giveup` / `promise-lost` 关链状态进来自动接回。
  - `*-client`（网易云 / 酷狗 / QQ 客户端）：**一行不改**，仍是原来的判定与反馈。
  - `chain.js`：新一轮开张时把跳过名单一起清掉（`skip` / `skipCount` / `skipPauseUntil`）。

- 单测：`_t_sametrack`、`_t_useraction`、`_t_world_refs`、`_t_manifest`、`_t_pick` 全过；
  另跑 14 条版本匹配断言（Live 优先、反向放行、DJ 轻扣、排序方向）全过。

## 3.0.15 — 2026-12-04

**向量改成永久存盘：只算新歌，重启不再全量重算 15 秒**

之前（0.17.43）为躲磁盘尖峰把向量改成只放进程内存，代价是宿主一重启，
300 多首歌名要从头编码一遍，bge-m3 约 15 秒 —— 每次重算的都是本来不该算的东西。

- 新增 `src/vecstore.js`：歌曲向量持久库，落 `data/vectors/songvec.jsonl`。
  - **只追加，永不整份重写**。老 `embed-cache.json` 那 5.7MB 每 8 秒重写一次的尖峰从此没有。
  - 向量用 base64(Float32) 存（约 5.5KB/条），解码进内存几十毫秒；1024 维不受影响。
  - 键是「歌名 + 歌手」归一化文本（全角转半角、压空白、转小写），
    卡① 的 `title` 与卡⑤ 的 `name` 落到同一个键，一首歌只有一个向量。
  - 换了 embedding 模型：老文件改名 `songvec.<旧模型>.jsonl` 留档，新建一份，两个空间绝不混用。
- 榜单改成两份（用户口径：一份现在取的，一份历史的）：
  - `chart-current-<源>.json` —— 最近一次取下来的 300 首快照，覆盖写，带榜内名次与音源 ID；
  - `chart-history.json` —— 历史上见过的歌，只增不重。
  - 挂在 `ensureChart` 上，同一份榜（`at` 相同）只记一次，面板反复刷新不会重复写盘。
- 跨源身份：同一首歌在网易云 / 酷狗 / QQ 各有各的 ID，一条向量下面挂一张表
  （`id` / `hash+albumId` / `songmid+mediaMid`），从 `SOURCES` 取字段，不在别处重抄。
  切换音源不会再变成两首歌两个向量。
- **天气那 5 句仍然不入库**：那是查询向量，只在内存里活一轮，用完即丢。
- 接入两处：`recommend.js`（卡①「今天听点什么」）、`wxreco.js`（卡⑤「按天气听点什么」）。
- **三个音源的取榜上限统一升到 500，总量按勾选数平均**（2026-12-04 用户口径）：
  - `FETCH_TAKE` / `POOL_CAP` 300 → **500**（`charts.js`，`songpool.js` 同步）；
  - 新增 `fetchTakeOf(n)`：勾 1 个榜整榜取 500、勾 2 个各 250、勾 3 个各 166
    （2026-12-04 晚修正：取数侧改为**每榜都取满 500**，均分只用于进池，见下面「池子口径修正」）；
    （`chartSongs()` 的 `perChartTake` 仍负责第二轮补满与去重后补齐）；
  - 网易云 / 酷狗 / QQ 三条取数路径全部走这条规则：`py/chart.js` 的硬上限 300 → 500，
    酷狗 5 页 × 100，QQ 同配额；
  - 快照 `chart-current-<源>.json` 与 `chart-history.json` 如实存全量，
    旧的两代缓存口径（cur 覆盖、失败退 prev、换榜不兜底）不变；
  - 敢提的原因：向量已固定落盘，一首歌一辈子只编一次 —— 首轮 500 条约 23 秒一次性，
    之后每次换一批都是增量命中，计算量逐日下降。
- **推荐位按榜单名次配额**（2026-12-04 用户口径：「1-100 名要占 50%」）：
  - `src/recommend.js` 新增 `rankScore`（1-10 → 1.0、11-50 → 0.85、51-100 → 0.7、101-200 → 0.3、201-300 → 0.12）
    与 `RANK_W` 微调加成，避免纯相似度把推荐压到榜中段（实测原来前 100 只占 20.6%）；
  - 最终 5 首改成**名额制**：每批从榜前 100 名取 2 首，每 5 批有 1 批取 3 首，
    剩下的名额从 100 名以后补 —— 实测 100 批稳定在 44%（两次跑完全一致）；
    为什么不做成恰好 50%：把取 3 首的批次提到 2/5 就跳到 68%，中间没有可落的值；
  - 「刚推过就硬排除」改成打分软扣 0.18（`SKIP_PENALTY`）——
    原来硬排除在连点几十次时会把 144 首的池掏到只剩 16-29 首，名次配额也就无从发挥。
- **池子口径修正**（2026-12-04 晚，用户口述逐字落）：
  - 取数侧 `fetchTakeOf` 每榜都取满 500（榜本身不够就按接口实给）；
  - 进池规则（`chartSongs`）：先把勾的榜**全取下来**（每榜取满 500），合并去重；
    去重后不超过 500 → 全进池；超过 500 → 按**名次交错**取 500 首
    （各榜第 1 名轮一遍、再各榜第 2 名……），保证每个榜的前段都进得来，不会被某一大榜整条挤掉；
  - 实测池子：酷狗 600（500+100）→ **500**；QQ 399（299+100）→ 去重 **306**；
  - 网易云另修一处（用户查出来的）：`/api/v6/playlist/detail` 的 `n` 参数基本被忽略，
    热歌榜回 200 首、民谣榜（50 首）和网络热歌榜（100 首）只回**前 10 首**，池子被砍到 217；
    改成 detail 只取 `trackIds` / `trackCount`，再用 `/api/song/detail?ids=[...]` 每批 200 个换详情、按原顺序拼回，
    榜里有几首取几首（实测 200 / 50 / 100，池 302）；批量接口不通时退回 detail 自带的那几首，不整榜失败。
  - 「听过就不推」改成**只降权不剔除**（`HEARD_PENALTY = 0.35`）：
    原来台账 559 首把 350 的池剔到 205；现在池子按榜单条数走，听过的只排后面，挑不出别的时候仍会推。
- 个人数据不进包：`package.json` 的 `files` 本就没收 `data/`，`.npmignore` 再补 `data/`、`data/vectors/` 一道。
- **换模型不再扔掉旧向量**（用户口径：换模型要备份，换回来要把旧的取回来继续增量）：
  - 每个模型家族一个备份 `songvec.<家族>.jsonl`，活跃库仍是 `songvec.jsonl`；
  - 切到新模型时：先把活跃库**合并备份**进它自己的家族文件（同键取较新行，并集，不丢老条目），
    再把新模型的备份（若有）取回来当活跃库；没有就从空开始；
  - 切回旧模型：反向再来一次 —— 现模型那份备份留着，旧模型的库原样取回，之后继续 append 增量；
  - 文件名用家族名（`model-a@latest`），老文件里存全名的行也认得出；
  - 自测 `_t_modelswitch.mjs` 12 项：A→B 备份、B→A 取回且不重算、两边各自继续增量、备份完好。
- **模型判定按家族名归一**（12-03 实测：bge-m3 的 CPU 版与 GPU 版是同一套权重，向量逐位相同）：
  比模型时不看完整名字，取 `家族@tag` 并剥掉 `-cpu` / `-gpu` ——
  `bge-m3:latest` 与 `bge-m3-cpu:latest` 算同一个库，切后端不白扔向量；
  量化（`q8_0`）或真换权重（`bge-small-zh`）才整仓留档重建。老文件里存全名的行也按家族名对得上。
- 向量只做差额（用户口径：新榜取来先和旧榜比，只有差额部分算向量并入库）：
  - `recordChart` 除条数外再给出 `addedSongs` 差额清单（带音源 ID）；
  - `ensureChart` 拿到差额后在后台调 `warmVectors` 预编码，**不挡面板**，
    首次取榜约 15 秒补齐 300 首，之后通常 0–几十首；
  - `warmVectors` 自己再按库查一遍，库里已有的直接命中，同批不重复起；
  - 兜底那份（prev）不预热 —— 那是旧榜，预热它没有意义；
  - 每次预热的 `差额 / 已算 / 命中 / 用时` 追加到 `data/log/vec.log`；
  - 自测 `_t_warm.mjs` 8 项（假 Ollama 计数）：只发差额那条、库里已有的不重编码、再跑一轮 0 请求。
- 榜单缓存改成**留两代**（用户口径：以前旧的第一份不丢，再往前的第二份丢掉）：
  - 每次取成功，先把现在这份退成 `chart[-kg|-qq].prev.json`，更早那份直接被覆盖 ——
    磁盘上永远只有 current + prev 两份，不会越攒越多。
  - 取失败时先看 current，不合格（过期 / 换了榜 / 坏）再退 prev，**兜底从一代变两代**；
    失败记录不占 prev 位，但会先把最后一次成功那份保住。
  - 每份带 `gen`（cur / prev）标记，返回上层再补 `via`（这次是现取还是兜底）、`stale`、`staleMs`、`fallback`。
  - 兜底那份**不覆盖当前快照**：几小时前的榜不该盖掉新快照，只记进历史，快照里写 `via/stale` 标记。
  - 换榜不兜底：prev 是旧榜就一律不拿来顶（`matchesIds` 照旧生效）。
  - 自测 `_t_chartgen.mjs` 14 项：两代轮转、第二份旧被丢、失败保住成功份、兜底取 prev、换榜不给旧榜、cur 优先。
- 自测 `_t_vec.mjs` 共 22 项：归一化同键、三源身份校验、榜单双份与同批不重记、命中不重复编码、补身份后追加一行。

## 3.0.14 — 2026-12-03

**真凶：搜索页点下载，后端直接回「search 没有 dlStart 这个方法」**

- 现象：搜索页三栏点「下载」，右下角框弹出来、进度永远 0%，`data/log/dl.log` 一行都没有；
  同一首在「此刻」页点下载却正常。
- 原因：`dlStart / dlStatus / dlOpen` 只登记在 `panel === 'now'` 分支里。搜索页的 panel 是 `search`，
  先撞上 search 那段 `return { error: 'search 没有 dlStart 这个方法' }` 就返回了，下载从未开始。
- 前端认不出这种回复（`{error}` 没有 `ok:false`），还当成「已开始」一直显示准备中。
  → 下载三个方法提到所有 panel 分支之前统一处理；前端把「有 error 且没有 state」也判为失败。
- `_t_dl` 加第 9 项：从 `search` 面板调 `dlStart/dlStatus` 必须走通。

## 3.0.13 — 2026-12-03

**搜索页下载「点了完全没反应」的三个静默点**

- 现场：鼠标悬停能看到按钮提示，点下去却连进度框都不出现，后台日志也没有记录。
- ① 悬浮框挂在搜索页 `root` 上，搜索页重绘/切页时会被一起摘出文档 → 改成挂 `document.body`。
- ② `dlBtnBusy` 一旦中途抛错就永久占住，之后每次点击只弹一句「上一首还在下」，不出框也不下载
  → 加 15 秒自动松开，画框那几句单独 try 包裹。
- ③ 按钮点击原本是 `void dlRow(...)`，函数内抛异常等于石沉大海 → 接住并 toast 出错误原文。

## 3.0.12 — 2026-12-03

**搜索页下载：点下去先探后台通不通，再把结果写明白**

- 现场：搜索页点「下载」只有悬浮框弹出来、进度一直 0%，`data/log/dl.log` 里一行记录都没有 ——
  说明请求根本没走到后端的 `dlStart`，不是下载失败，是调用没送到。
- 点击后先 `dlStatus` 探一次（3 秒上限）：连状态都问不到 → 框里直接写「面板和后台断了，重载一次插件」。
- `dlStart` 加 8 秒上限：超时写「后端 8 秒没回应（下载请求没送到）」，不再无限停在「准备中 0%」。

## 3.0.11 — 2026-12-03

**搜索页点下载卡在 0%：加逐步骤日志 + 读不到状态不再静默消失**

- 现场：搜索页（网易云 / 酷狗 / QQ 三栏都试）点「下载」，悬浮框弹出来但一直 0%，文件没落盘；
  同一首在「此刻」页点下载却正常。
- 下载全流程写入 `data/log/dl.log`：入参（来源 / id / 歌名 / 歌手 / 目录）、按名搜候选数与命中、
  详情与音质档、取链字节数与格式、落盘路径，失败记 error 与前三行堆栈。
- 前端：`dlStatus` 读不到时以前直接把悬浮框藏掉，看起来像「点了没反应」；改成框里写明「后台没回应」。

## 3.0.10 — 2026-12-03

**搜索页下载改成右下角悬浮框 + 进度条，走完才消失**

- 用户口径：点下载要弹一个悬浮框，写明在下载什么，带进度条，一直到完成才消失。
- 形状：右下角固定一张小卡片（288px）：
  - 第一行状态（正在下载 / 下载完成 / 下载失败），完成绿、失败红；
  - 第二行「歌名 - 歌手」；
  - 第三条进度条（0.35 秒平滑推进），下面是百分比 + 后端那句话（准备中 / 下载完成，正在写标签 …）；
  - 右上角一个 × 可以手动关掉。
- 行为：点「下载」立刻出现（先是「准备中」），前端每 0.9 秒读一次 `dlStatus`；
  **完成后再停 2.6 秒才收起**，让人看清存到哪个文件；失败停 5 秒。
- 完成/失败的提示只由悬浮框说，不再额外弹 toast（两处一起弹会打架）。
- 行里那颗小按钮保留：下载中显示百分比、完成后短暂显示「已存」再恢复「下载」，当作这一行的状态灯。

## 3.0.9 — 2026-12-03

**修：下载目录框是空的、说明行变成「默认 。…」**

- 现象（用户截图）：模型页「播放器」卡里，「MP3 下载目录」输入框空白，下面写着「默认 。直接手输路径…」，
  点「确认」后框里和说明行的文字都不对。
- 原因：后端 `playerSnapshot()` 一直返回 `dl:{dir,defaultDir,exists}`，
  但前端 `toPlayer()` 只挑了 backend/needs/charts/tier/list 这些字段，**漏了 `dl`** ——
  所以前端拿到 `undefined`，回填逻辑全都走空值分支。
- 改法：`toPlayer()` 补 `dl: r.dl || {}`。一行。
- 改完：输入框预填 `D:\陪听MP3`，placeholder 也是它，说明行是「默认 D:\陪听MP3。直接手输路径，点「确认」生效，下一首就存到这里。」

## 3.0.8 — 2026-12-03

**「MP3 下载目录」改成手输 + 确认，不再弹系统对话框**

- 用户口径（原话大意）：系统那个选文件夹不好用，每次都会闪一下黑窗；改成空着让人自己填，
  后面放一颗「确认」，手输就行。
- 所以 3.0.6 那套「后台起 PowerShell 弹 FolderBrowserDialog + 结果写文件 + 每秒轮询」整段删掉：
  `dlPickStart` / `dlPickPoll` / `dlPick` / `dlPickPoll` 两个 panelInvoke、`data/dl-pick.json`、
  `data/dl-pick.log` 都不再产生。包里少一段依赖外部进程的路径，也就没有黑窗这回事。
- 现在这一行长这样：`[D:\陪听MP3                        ] [确认]`
  - 输入框预填当前值，直接改；
  - 点「确认」才保存（回车等于点确认），改完不确认不会动设置；
  - 路径不合法（相对路径之类）当场红字 + 弹提示，不会静默「已保存」；
  - 保存成功后把后端归一后的路径（去多余分隔符、去尾斜杠）写回输入框，所见即所存；
  - 正在输入时不会被后台刷新回填覆盖。
- 实测：`D:\陪听MP3` 原样保存；`E:\\音乐\\陪听` 归一成 `E:\音乐\陪听`；`\\NAS\music\` 归一成 `\\NAS\music`；
  填 `音乐\陪听` 被拒并提示「要填绝对路径，例如 D:\陪听MP3」。

## 3.0.7 — 2026-12-03

**「音乐搜索」每条结果后面加「下载」**

- 用户口径：搜到的歌后面也要能直接存下来。做**文字按钮不做图标** —— 这一页动作全是小字按钮，
  文字还能原地变成「43%」「已存」，一个按钮把进度也交代了，不用再备一套图标。
- 位置：每行第二行「歌手 · 时长」的右边，跟文字同一行，不占高度（行高还是 52px）。
- 点它**只下载，不播放**（挡住了事件冒泡），不会顺手把这一行点出去。
- 三栏都能用，但取链方式不一样：
  - 网易云栏：条目的 `id` 就是网易云 songId，直接认，不搜；
  - 酷狗栏（hash / MixSongID）、QQ 栏（songmid / songid）：编号不是网易云的，**按歌名+歌手去网易云搜同一版**再存。
    按钮 title 里写明了这件事，避免以为下的是酷狗那一版。
- 顺手修了个真 bug：`dlStart` 拒绝时（「已经在下了」「不知道要下哪一首」）返回的 `error` 被 `dlStatus()`
  展开覆盖成空串，前端只能弹一句没有内容的报错。改成状态在前、原因在后。
- 自测 `_t_dl` 从 6 项加到 8 项：新增「非网易云来源的数字 id 必须被清掉」（防止把酷狗的 MixSongID
  当成网易云 songId 下成别人的歌）、「下载目录归一」。
- 真机三栏各下一首：网易云栏带 id → `Beyond - 海阔天空 (2).mp3` 12.74 MB；酷狗栏（假 MixSongID 被挡掉）
  → `Beyond - 光辉岁月.mp3` 11.43 MB；QQ 栏（假 songid 被挡掉）→ `Beyond - 真的爱你.mp3` 12.12 MB。

## 3.0.6 — 2026-12-03

**「播放器」卡加「MP3 下载目录」，默认 `D:\陪听MP3`**

- 位置（用户口径）：模型页「播放器」卡里，MPV 那一行下面。一行输入框 + 一颗「选择文件夹…」按钮。
- 默认落点 `D:\陪听MP3` —— 不在插件目录里，装插件、卸插件、重装都不动它；
  设置键是 `dlDir`，进设置白名单，跟着配置一起走。
- 输入框失焦或回车即保存，下一首立刻存到新目录；写错（相对路径、`\\` 之外的东西）会当场提示
  「要填绝对路径」，不会静默存成废值。空字符串 = 回到默认。
- 「选择文件夹…」弹的是系统文件夹对话框（Windows PowerShell 5.1 + `FolderBrowserDialog`，STA）。
  对话框要等用户点，而 panelInvoke 有超时，所以走**后台进程 + 结果写文件**：
  后端 `dlPick` 立刻返回，前端每秒 `dlPickPoll` 一次，选完自动填进输入框并保存；
  取消就什么都不改，10 分钟没动静按取消算。
- 路径写法会归一：多余的分隔符、结尾的斜杠都去掉，UNC（`\\NAS\share`）开头那两个斜杠保留。
- 顺带：`dlStart` / `dlStatus` / `dlOpen` 现在都按当前配置取目录，不再是写死的 `data/downloads`。

## 3.0.5 — 2026-12-03

**「此刻」页播放进度条后面加「下载」——把这一首存到本机**

- 位置（用户口径）：就在播放进度条**后面**，控制条最右端。按钮上直接显示进度百分比，
  下载完弹一句「已存到 <路径>」；点的时候按钮灰着，不会重复起两个 job。
- 存哪：仓库 `data/downloads/`（不进发布包），文件名按「歌手 - 歌名.mp3」自己命名，
  去掉 `\ / : * ? " < > |` 这些 Windows 不让用的字符，重名自动加 `(2)`。
- 音质：走 `neteaseUrl` 那套（会员 MUSIC_U；`sq → 320 → 128` 自动降档），
  直链下载不经过客户端，也不吃客户端的下载次数。
- 标签：MP3 写 ID3v2.3（TIT2/TPE1/TALB/TPE2/TRCK/TDRC，UTF-16LE）+ APIC 封面；
  FLAC 写 Vorbis Comment + PICTURE；封面取不到就跳过，不让整首失败。
- 认歌：当前这首是网易云（带 songId）就直接用；是酷狗 hash / QQ songmid / 只有歌名，
  就先按「歌名 + 歌手」搜一次，只认歌名完全一致且歌手对得上那一条。
- 链路兜底：取到直链后若某个 CDN 节点 403/超时（0.2.50 那个老问题），
  自动换 m701/m8xx 等节点重试；下载按接口给的 size 核对，大小不对就判失败、不留半截文件。
- 后台 job：下载跑在 job 里（一首 320k 约 10MB），面板 0.9 秒读一次 `dlStatus`，
  和「酷狗卡下载 MPV」同一套做法，invoke 不会因为下载超时。
- 来历：这段逻辑原来只是云主机上的独立脚本 `np_dl.mjs`（2026-12-02 实测跑通），
  一直没进 `src/`、没进包；3.0.5 才搬进来接上面板。

## 3.0.4 — 2026-12-03

**选中 MPV 后端且本机没有 mpv.exe 时，自动开始下载**

- 「播放器」卡里把链路切到 MPV·网易云 / MPV·酷狗 / MPV·QQ 任意一档时，先查一次 `kugouMpvStatus`；
  如果 `mpv.exe` 不存在、也没有正在跑的下载 job，就直接发 `kugouMpvDownload`，进度条与 900ms 轮询照旧。
- 只对「本次切到的这个后端」自动触发一次（`autoMpvFor` 记着），不会反复重试；
  之前失败过、或者想重下，仍用旁边那颗按钮手动点。
- 已经装好 mpv、或下载正在进行中的，什么都不做。

**mpv 落点收敛成一处判定，D 盘缺了自动落 C 盘**

- 以前 `D:\Dev\mpvx` 这个字面量在 `kugoupanel` / `qqpanel` / `playerpanel` / `mpvio` 里各写一遍（5 处），
  现在只剩 `kugoupanel.js` 里一个 `mpvHome()`：按 `D:\Dev\mpvx` → `C:\Dev\mpvx` → `%LOCALAPPDATA%\netease-play\mpvx`
  顺序取第一个「建得出来且可写」的目录，判定结果进程内 memo，之后全项目都读这一个值。
- 新增 `mpvExe()`；`MPV_HOME` / `MPV_EXE` / `MPV_DEFAULT_HOME` 三个常量全部删除，快照多给一个 `mpvPath`，
  卡上直接显示真实路径，不再写死 D 盘。
- `mpv 起不来` 的报错文案顺带指出实际路径，并改指「播放器」卡（3.0.3 起下载入口已搬到那里）。

**QQ 音乐卡：缓存是「已过期」时首屏自动重查一次（续费后不再挂旧状态）**

- **起因**：用户续费 30 天后，QQ 卡首屏仍显示「会员已过期（2026-12-03）」。查下来不是会员接口坏了，
  也不是判定算错 —— 那串 `2026-12-03` 是**续费前**那一份 `sOverDateTime`（旧会员 12-02 到期，
  下一段开始时刻就是 12-03 00:00:00）。首屏会员行只读 `data\qq-vip.json`、不发请求，
  缓存 TTL 30 分钟，所以续费后要等它过期或用户手动点「会员到期」那一行才会变。
- **改法**：`refresh()` 里原来自动重查的条件是「登录着但缓存里没有到期日」，
  现在扩成「没有到期日 **或** 算出来已经过期（`left < 0` 或 `expired: true`）」也自动问一次。
  只在异常态触发，正常态（还剩 N 天）依旧只读缓存，不多发请求；`qqVipTried` 兜住重复，
  真过期时卡片只重查一次，不会循环打接口。
- **实测**：改后 `_t_vip_snap.mjs` 读到 QQ `endAt = 2027-01-03 11:54:48`、`expired: false`（剩 30 天），
  与酷狗 `2027-01-03` 一致；面板首屏直接显示「会员 01-03 11:54 到期 · 剩 30 天」。
- 「验一次」的职责不变：仍只验登录态与能不能换出直链，不刷会员信息（点「会员到期」那行才是强制重查）。

> 本版含两份来源：mpv 自动下载 + 落点收敛（云电脑上改的，未提交），
> 与 QQ 会员自动重查（本机改的）。合并成同一个 3.0.4，避免两个同名不同内容。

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



























- **此刻页的播放列表改成右下角弹窗，样式照「陪听记忆」那张队列抽屉**：
  · 结构换成 `.npr-qphd/.npr-qpsub/.npr-qplist/.npr-qrow`（白卡 10px 圆角、列表浅灰 `#f7f8fa`、
    28px 封面、歌名 13px + 音源小标、歌手 11.5px 灰、行尾 24px 移除圆钮、当前行浅绿 `#f1f9f4`），
    容器新类 `.np-qp` 定位 `fixed; right:16px; bottom:16px; 344px`，进场 160ms 上浮淡入；
  · 「播放列表」按钮改为开/关这张弹窗；弹窗右上 × 也能收；
  · **点面板别处自动关闭**（`pointerdown` 捕获阶段判断 `queueBox.contains`，按钮本身除外），
    和记忆页那张抽屉一个手感；
  · 副标题写「共 N 首歌曲 · 正在放第 K 首」，打开时把当前行滚进可视区（只滚列表内部）。

- **此刻页队列弹窗的封面**（用户实测「列表图片不显示」）：根因是 `data/mpv-list.json` 的队列项
  只有歌名/歌手/音源，**没有 cover**，前端只能画首字。改为 `ctlState` 返回前统一补 ——
  `src/playerctl.js` 新增 `withCover()`：对每项 `cachedCover(title, artist)` 查本地封面索引
  （同步、只读内存+磁盘、不联网），命中就填 `cover`，并用 `thumbUrl()` 换成 120px 小图
  （网易云 `?param=120y120`、酷狗 `/stdmusic/240/`→`/120/`、QQ `T002R300x300`→`T002R150x150`）。
  实测队列 3 首全部命中，HTTP 200 / image/jpg / 3~6KB。没命中仍是首字色块（换成柔和彩色底）。

- **此刻页队列封面（第二次修，真因）**：宿主 webview **不加载外链图片**，记忆页那些封面是后端
  下载后转 `dataURL` 才画出来的，而此刻页直接把 `https://...` 塞进 `img.src` → 永远空着。
  改为前端 `covFill()/covPump()`：拿到 url 先查内存缓存，没有就攒批（6 个一批）调后端
  `cover` 方法（`priority:true` 插队）换成 dataURL 再回填所有等这张图的 img；失败就留首字色块。
  `sig` 里加了「有没有图」一位，后端补图后重画一次不会漏。桩测：前两行 img 拿到 dataURL，第三行仍是色块。





**⑥ 读榜意图：TOP500 这类不带「榜」字的榜名，以及平台词被剥掉后 source 丢失（用户实测「AI 说 QQ/酷狗热歌榜读不到」的真凶）**
- 现场：说「用 QQ 音乐播放 QQ 音乐热歌榜前十首」实际放的是网易云热歌榜；说「酷狗 TOP500 前十首都放」直接落回语义层，几个榜都是网易云那份。榜单目录和快照本身四源齐全（netease/kugou/qq/qishui 都在，QQ 热歌榜 id=26、酷狗 TOP500 id=8888 都有 300/500 首）。
- 三处原因全在 `src/intent.js`：
  1. 硬规则 0a 抽榜名只认「…榜」结尾，「酷狗 TOP500」里没有「榜」字，board 直接丢了 → 补一条 `TOP\s*500` 兜底；
  2. 榜名清洗只剥一轮，平台词和动词叠在一起时剥不干净（「用QQ音乐播放QQ音乐热歌榜」剩成「音乐热歌」），且没把平台词映射成 source → 改成循环剥 + `platSrcOf`（酷狗/QQ/汽水/网易云 → 对应源），并把 `chart.top` 加入 `PLAY_SRC_CAPS`，让外层「用某家放」的源判定也能落到 args.source；
  3. 「换到酷狗放 X」那条「这是换源不是点歌」的早退规则只看 `/榜/`，没有「榜」字的榜名被整句放弃 → 放行条件改成 `/榜/ || /TOP\s*500/i`。
- 两家连说（「QQ音乐热歌榜和酷狗TOP500一起放」）现在只解析第一家：榜名遇到「和/跟/与/、」就截断，剩下那个榜单独再说一遍即可（工具一次只吃一个 board）。
- 回归（`routeText` 直接跑）：上面五句 + 「换到酷狗放晴天」（仍正确判成 source=kugou 的点歌，没被误判成读榜）全部符合预期。
