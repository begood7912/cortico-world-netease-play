# 发布说明 / 安装说明

包名：**`cortico-world-netease-play`**（World id `netease-play`，对外名「陪听」，作者 `ailing`）
npm：https://www.npmjs.com/package/cortico-world-netease-play
仓库：https://github.com/begood7912/cortico-world-netease-play

---

## 一句话：直接让大肥鱼帮你装

不用自己找文件、不用记命令。在 Coopanion 里对 AI 说这一句就行：

```
帮我装「陪听」这个 World 扩展，npm 包名 cortico-world-netease-play，
先读它的 INSTALL.md，照着装好并跑一遍自检；需要我点界面的地方告诉我点哪里。
```

AI 会自己做这些事：在 `data\extensions` 里装包 → 把 `worlds["netease-play"].enabled` 打开 → 让你点「重启进程」和电源激活 → 跑 `node _check_env.mjs` 逐项核对 → 缺 Python 包就 `pip install`，缺调试端口就帮你把网易云拉起来。

---

## 手动装（三步）

**前提**：Windows 10/11 x64、Coopanion（支持 `api: 6` 的 World）、Node ≥ 22、Python 3.10+（含 `requests` `websocket-client` `pypinyin`），本机至少装一个音源：官方网易云音乐 PC 客户端，或酷狗客户端 / MPV·酷狗。

1. **装包**：Coopanion 设置 → **World 扩展** → 搜索框填完整包名 `cortico-world-netease-play` → 安装。
   （扩展页的源必须是 `https://registry.npmjs.org`；搜不到时直接填完整包名，npm 搜索索引对新包有延迟。）
2. **启用**：装完点「重启进程」，然后在「我的 World」里找到「陪听」，点电源按钮**激活**（首次默认停用）。
3. **最小配置**：面板 → 设置页，填歌单名/ID、确认 `cdpPort=9229`（跟客户端一致）。

命令行等价做法：

```powershell
cd "D:\Programs\Coopanion\data\extensions"
pnpm add cortico-world-netease-play
```

装不上（网络/Python/端口有问题）看 `INSTALL.md`，里面有逐条排查表和 `node _check_env.mjs` 自检脚本。

---

## 可选组件（不装也能点歌）

| 组件 | 作用 | 说明 |
|---|---|---|
| 大肥鱼语音全能包 | 本机念「现在为你播放…」 | 市场搜「大肥鱼」，本机 9880 提供 `POST /audio/speech` |
| `edge-tts`（pip） | 微软在线神经语音（晓晓/云希…） | 面板 `ttsEngine` 切到「微软在线语音」，需联网 |
| Ollama 或云端 OpenAI 兼容接口 | 三张卡与天气推荐 | 面板「模型」页二选一 |
| 和风天气 Key | 「按天气」推荐来源 | 面板填 `qwApiKey` |

---

## 版本与发布记录

版本号只在 `package.json` 里维护，本文档不写「当前版本是多少」；下表只是历史记录。

| 版本 | 内容 |
|---|---|
| **0.2.67** | 点歌跨源（仅 MPV 两档，网易云 ↔ 酷狗）：手动点歌失败弹「换源放」按钮（记录命中 0 请求、真打取链验活后才出现）；AI 点歌自动跨源并必须交代「原源没有 / 实际用了哪个源」；单首指定音源不改默认音源。同批含酷狗错误码分状态（会员过期 / 该档无资源自动降档 / 单独购买 / 没直链分别提示）、时长落盘切页不丢、失败提示条 3 秒且悬停不消失、账号卡不再变灰（0.2.58~0.2.66） |
| **0.2.57** | 换源进工具清单：重生成 `describe.json`（从 0.2.43 起就没更新过，缺 `netease_source`）+ ENV_PROMPT 里「换播放源」独立成节；同版含 0.2.54 音量默认 100 且落盘、0.2.55 MPV 复用对齐 + 空闲 10 分钟收掉、0.2.56 清点 mpv 不再调 PowerShell |
| **0.2.0** | 正式支持网易云 / 酷狗双音源；对外名改「陪听」（包名/World id 不变）；酷狗完整接入：评论带图筛选、歌词跟随音源、搜索结果点击播放；MPV 保留高品/无损档；面板/采样/出声统一当前曲目 |
| **0.1.17** | B2 慢路径按「包内 op3.py 优先」加载（修运行期旧副本顶掉新模块）；B3 快路径超时 2.5s→4.5s，并在冷态先等页面标题/侧栏渲染；B4 加歌不可用时不再先删歌、加失败自动回滚；B5 天气「刷新（远端）」改成最后一次点击后 30 秒防抖刷新；README 不再写死版本号 |
| 0.1.16 | 新增本文件（发布/安装说明）；README 安装段改为 npm 优先；旧发布元数据的遗留说明清掉 |
| 0.1.15 | `cortico.tags` 换成宿主规范 id：`apps` `companion` `memory` `voice` `sensitive-data` `unofficial-api`（界面显示：应用程序 / 陪伴 / 记忆 / 语音 / 读取隐私 / 非官方接口） |
| 0.1.14 | 作者改为 `ailing`；`py\playmp3.ps1` 转 UTF-8 带 BOM，修 Windows 下微软在线语音（晓晓）不出声 |
| 0.1.13 | 简介改为「让大肥鱼帮你点歌，不动鼠标键盘…仅支持网易云音乐，仅限 Windows」 |
| 0.1.12 | npm 首发版本 |

## 发布流程（照这个清单走，不用回忆）

> 这一段是自包含的：上下文被清掉、换台机器、或者让别的 AI 接手，只读这一段就能发一个版本。

### 0. 前置（一次性，已经配好了）

| 项 | 值 |
|---|---|
| 包名 | `cortico-world-netease-play`（World id `netease-play`） |
| npm 账号 | `begood7912`（`104105@qq.com`），已开 2FA |
| 发布专用配置 | `C:\Users\begoo\.npmrc-npmjs`（granular token `publish-netease-play-1210`，权限 **Read and write (publish and stage)**，只授权 `cortico-world-netease-play`；旧 token `publish-netease-play1012` 已换成它，**token 会过期，过期就重新生成**） |
| 发版必须带 `--userconfig` | **只用 `--userconfig=C:\Users\begoo\.npmrc-npmjs` 发布**；默认 `C:\Users\begoo\.npmrc` 里那串也跟着换成了同一个新 token，但它是日常/镜像用的，别拿它当发版入口（2026-12-10 就是漏了这个参数，用默认配置里的过期 token 报 401） |
| Node / npm | `D:\Dev\node\node.exe`、`D:\Dev\node\npm.cmd`（v22 / npm 12） |
| Git | `D:\Git\cmd\git.exe`，远端 `https://github.com/begood7912/cortico-world-netease-play.git` |
| 开发目录 | `D:\Dev\coopanion-world-netease-play`（宿主以 `link:D:/Dev/...` 挂载，改完重载插件即生效） |
| 宿主扩展目录 | `D:\Programs\Coopanion\data\extensions`（`package.json` 里那条 `link:` 就是挂载点） |

### 1. 发版前自检（在开发目录跑）

```powershell
cd D:\Dev\coopanion-world-netease-play
D:\Dev\node\node.exe --check src\proc.js
D:\Dev\node\node.exe --check py\fastplay.js
D:\Dev\node\node.exe --check webui\panel.js
& 'C:\Users\begoo\AppData\Local\Programs\Python\Python312\python.exe' -m py_compile py\addplay.py
D:\Dev\node\node.exe local\_scratch\_t_all.mjs   # 默认组（纯逻辑 + 只读，不切歌）：末尾看「全部通过」
D:\Dev\node\node.exe local\_scratch\_t_all.mjs --live   # 发版前再补一次会真起播的那组
D:\Dev\node\npm.cmd pack --dry-run              # 末尾看 total files / package size
```

**测试脚本只在开发机上，不进仓库、也不进 npm 包**（`.gitignore` 里 `_t_*`、`_probe_*`、
`local/` 全挡着；发布包 `files` 白名单里也没有它们）。全部脚本放在 `local\_scratch\`，
在开发目录下用 `local\_scratch\` 前缀调用。`_t_all.mjs` 是全量入口：**只在这一步跑**，
平时改一行只跑相关的那一个，别每次改动都全跑一遍（2026-12-23 梳理后只剩 13 个，默认组十几秒）。

网页探针 / 一次性实验脚本统一用 `_probe_*` 前缀：`_t_all` 只扫 `_t_*.mjs`，`_probe_*` 不会被它跑。

平时改动按这张表挑（下表文件名都在 `local\_scratch\` 下；拿不准就 `node local\_scratch\_t_all.mjs 关键字`）：

| 改了什么 | 跑哪个 |
|---|---|
| 设置项 schema / 键表 / 区间 | `_t_schema.mjs` |
| 进程外壳 / 子进程参数 | `_t_proc.mjs` |
| 硬控制命令（下一首 / 换一首 / 暂停…）路由 | `_t_nextreco.mjs` |
| 评论池 5 条 / 每遍 5 选 1 / 她的话作废 | `_t_pool5.mjs` |
| QQ 音乐安装目录定位 | `_t_qqfind.mjs` |
| 单首取直链耗时（三源） | `_t_link_time.mjs` |
| 汽水解密代理（字节数 / 整曲耗时） | `_t_qsproxy_len.mjs`、`_t_qsproxy_speed.mjs` |
| 播放态快照（歌名/歌手/进度/音源） | `_t_half.mjs`、`_t_snap10.mjs`（live） |
| 身份整对（MPV 报新曲、队列还指旧曲） | `_t_identity_pair.mjs`（live） |
| 汽水整曲能不能放完 | `_t_qsplay_verify.mjs`（live） |
| QQ 登录态 → 换直链 | `_t_qq_chain.mjs`（live，会写配置） |

**没被表覆盖的改动**（账号、点歌快/慢路径、听歌记录、接力判定、安静/空闲、TTS、网易云客户端）
现在没有常驻用例了 —— 2026-12-23 把逐 bug 的临时探针全部归档删除。要验这类改动就：
改完手工点一首歌走一遍真实链路，再 `_t_all.mjs --live` 跑 `_t_half` / `_t_identity_pair` 看播放态对不对。
不要再为了一个 bug 长期囤探针：问题修完就删，要留就先在 `_scratch\README.md` 的表里登记一行。

```powershell
D:\Dev\node\node.exe local\_scratch\_t_all.mjs qq       # 只跑文件名含 qq 的
D:\Dev\node\node.exe local\_scratch\_t_qqfind.mjs       # 直接跑单个
```

`_t_all.mjs` 只看退出码，不用逐个人眼判；默认组跑前会把会被写到的数据文件备份到 `_scratch\_guard\`、跑完还原。

**自检里的两个假失败（2026-12-25 发 4.0.41 踩过，别当产品 bug 查）**

1. **报「酷狗登录已失效（会员到 X 仍有效）」先怀疑脚本没传真实配置。** 账号态不在 `data\` 里，而在宿主
   `D:\Programs\Coopanion\data\home\companion\config.json` 的 `worlds['netease-play']` 子树
   （`kugouUserid` / `kugouToken` / `qqUin` 全在那）。拿 `{}` 去调 `kugouUrl(cfg, …)` 必然判「没登录」，
   于是 8 首里 7 首假失败。`_t_link_time.mjs` 已改成读这份真实子树，并给汽水/网易云/酷狗都加了 6000ms 超时。
2. **探针打完要 `process.exit(0)`。** 改成传真实配置后取链全都会成功，汽水/酷狗会留下常驻句柄
   （解密代理、连接池），node 进程打完不退出，`_t_all` 就按 120s 上限判成
   `TIMEOUT(killed SIGTERM @120000ms)` —— 这不是慢，是没退。看到 TIMEOUT 先查脚本有没有 exit，
   再去看耗时。

### 2. 升版本号

**版本号只在 `package.json` 里维护**——README / PUBLISH / INSTALL 一律不写死版本（写死了就会像 0.1.15 那次一样对不上真实版本）。

```powershell
(Get-Content package.json -Raw) -replace '"version": "旧版本"','"version": "新版本"' | Set-Content package.json -NoNewline -Encoding utf8
```

### 3. 出包 + 发布（默认直发）

> **本文件不进发布包（4.0.42 起，用户口径「发版工作不公布出去」）**
> `PUBLISH.md` 已从 `package.json` 的 `files` 白名单和 `tools\make-package.mjs` 的 `DOCS` 里去掉，
> npm 包里只留 README / INSTALL / CHANGELOG / ENV_PROMPT / `docs/日志规则.md`。README、INSTALL 里
> 提到它的地方改成「仓库里的 `PUBLISH.md`」。别再从 npm 包内容里检查本文件是否存在（`make-package`
> 的 155→156 文件数变化就是这个原因）。

**先出包，别再直接从仓库 publish**——日志不再剥离（发布包与开发包同一套：全部日志集中进 `data/log/app.log`，只留 4 天，规则见 `docs/日志规则.md`）。出包仍走脚本：

```powershell
cd D:\Dev\coopanion-world-netease-play
D:\Dev\node\node.exe tools\make-package.mjs
```

报告里 `forbidden_hits` 和 `syntax_errors` **必须都是 0**，产物是 `dist\cortico-world-netease-play-<版本>.tgz`（约 1.6MB / 155 文件）。
这一步做的事：照 `files` 白名单铺一份（含 `docs/日志规则.md`）→ 扫成品（见到旧的多文件日志名或 `--log-file` 就报错）→ 逐个 `node --check` → `npm pack`。

再发布这个 tgz：

```powershell
D:\Dev\node\npm.cmd publish dist\cortico-world-netease-play-<版本>.tgz --userconfig='C:\Users\begoo\.npmrc-npmjs' --registry https://registry.npmjs.org --access public
```

**直发是实测可行的，别再当成「必然 E403」：**

| 版本 | 方式 | registry 时间（UTC / 北京） | 当时 npm |
|---|---|---|---|
| 3.0.3 | `npm publish` 直发 | 2026-12-02 05:25Z / 12-02 13:25 | 10.9.9 |
| 3.0.14 | `npm publish` 直发 | 2026-12-03 00:28Z / 12-03 08:28 | 12.2.3 |
| 4.0.21 / 4.0.22 | `npm publish` 直发（带 `--userconfig` 指 `.npmrc-npmjs`） | 2026-12-09 06:07Z / 06:18Z（14:07 / 14:18） | 12.x |
| 4.0.25 | `npm publish` 直发 | 2026-12-10 08:57Z / 16:57 | 12.x |

两次都是「一条命令、没要验证码、没走网页」。注意服务端返回的是 `PUT … 202 Accepted`，
CLI 会打「being processed and may take a few minutes」——**这不是失败**。

**202 之后：等，别轮询、别重发（2026-12-25 发 4.0.41 实测）**

- 入库延迟按**5–10 分钟**估（直发正常就是这个量级；2026-12-25 那天的 4.0.41 偏慢，约 15 分钟才生效）。
  所以正确做法是：**看到 `+ 包名@版本` 就当已提交，先去做源码提交/tag/Release，回头只看一次
  `dist-tags.latest`**；别隔几十秒轮询，更别在前几分钟就判「没发上去」。
- **中间不要重发。** 版本已在处理或被暂存时重发必然报
  `E409 Conflict - Cannot publish over previously staged version "x.y.z"`；这不是失败信号，
  也别据此去 stage 流程或改版本号，继续等它自己入库。
- 核对用 registry 直查（绕过 npm 本地缓存）：
  ```powershell
  curl.exe -s -o NUL -w "%{http_code}" "https://registry.npmjs.org/cortico-world-netease-play/<版本>"
  curl.exe -s "https://registry.npmjs.org/cortico-world-netease-play" | % { (ConvertFrom-Json $_).'dist-tags' } | ConvertTo-Json -Compress
  ```
  `npm view` 也会走缓存，服务端已入库但 `npm view` 还报旧版本时以 registry 直查为准。

- 直发报 `E403 E_STAGE_REQUIRED` 才退到暂存：`npm stage publish --userconfig=… --registry …`，
  成功打印 `has been staged with id <uuid>`、`status: validating`，再去网页 Approve。
- 直发报 `E401` / `E404`：先看**用没带 `--userconfig`**。默认 `C:\Users\begoo\.npmrc` 曾经揣着一串 9 月就过期的
  token，不带参数发布会被它挡成 401（2026-12-10 踩过）；发布永远走 `.npmrc-npmjs`，`whoami` 先确认是 `begood7912`。
- **别用镜像 registry**：`extensions\.npmrc` 里是 `registry=https://registry.npmjs.org`，发布也走官方。

**bypass-2FA 到底免了什么（2026-12 核对口径，别记错）**

| 能做 | 不能做 |
|---|---|
| 命令行 `publish` / `stage publish` / `stage list` 不用输一次性验证码（已实测凭它直发上线两次） | 走 stage 流程时**网页 Approve 那一步免不了**：必须本人过 2FA |
| 读私有包、按权限拉取 | 账号/包治理类操作（建删 token、改包权限、加维护者、unpublish）——2026-08 起一律要交互式 2FA，token 会被 403 |

- npm 已公告：**2027-01 起 bypass-2FA token 失去直发能力**，发布面只剩「读私有包 + 暂存发布，再由人工 2FA 批准」。到那时直发这条路才会断，现在还能用。
- 一句话记法：**现在 token 能直发（一条命令入库）；只有走 stage 时才需要人点 Approve**。

核对暂存：

```powershell
D:\Dev\node\npm.cmd stage list --userconfig='C:\Users\begoo\.npmrc-npmjs'
```

### 4. 网页点批准（只能人点）

1. https://www.npmjs.com/settings/begood7912/staged-packages
2. 找到新版本 → **Approve** → 弹框再点 **Approve packages**
3. 页面出现 `x.y.z published successfully` 即完成

坑：

- 自动审核没跑完时 Approve 是灰的，等几分钟刷新。
- 命令行 `npm stage approve` 要 WebAuthn（EOTP），日志里 auth URL 被打码，实操只能网页点。
- 忘了 2FA 恢复码就只能走账号申诉，恢复码自己存好。

### 5. 发完核对

```powershell
D:\Dev\node\npm.cmd view cortico-world-netease-play version dist-tags author --userconfig='C:\Users\begoo\.npmrc-npmjs'
# 期望：version = 新版本，dist-tags.latest = 新版本

# 下载量（新版本刚发时接口可能返回 not found＝0，属正常）
curl.exe -s "https://api.npmjs.org/downloads/point/last-week/cortico-world-netease-play"
curl.exe -s "https://api.npmjs.org/downloads/point/last-month/cortico-world-netease-play"
```

下载量只统计 tarball 拉取次数（含机器人/CI），公开可见、有延迟，**没有独立的访问 PV 或真实装机人数**。

### 6. 推源码

```powershell
cd D:\Dev\coopanion-world-netease-play
D:\Git\cmd\git.exe add -A
D:\Git\cmd\git.exe commit -m "x.y.z: 改动摘要"
D:\Git\cmd\git.exe push origin main
```

- 提交信息首段写版本号 + 一句话摘要，和 PUBLISH 表里那行对应。

**顺手打个 tag（版本号在 GitHub 上一眼可见）**

```powershell
D:\Git\cmd\git.exe tag -a v<版本号> -m "<版本号> — 一句话摘要"    # 例：v4.0.28
D:\Git\cmd\git.exe push origin v<版本号>
```

- tag 名固定 `v` + `package.json` 里的版本号，和 CHANGELOG 的标题对得上。
- 想再让 Releases 里也有条目：GitHub 页 → Releases → Draft a new release → 选这个 tag，
  正文贴 CHANGELOG 对应那段即可（不贴不影响商店，商店的版本号与说明都取自 npm / 索引仓）。
- tag 推送和源码一样会被 443 挡，报 `Failed to connect` 就 `push ssh v<版本号>`。

**443 不通就补推 22（不要删提交、不要重做提交）**

本机到 `github.com:443` 经常被挡（或撞上 GitHub 对同一 IP 的每小时访问次数上限，
超了会直接表现为 `Failed to connect ...:443` / `Recv failure: Connection was aborted`）。
此时改走 SSH 的 22 端口补推，两条 remote 都常备：

```powershell
# origin = https（默认）；ssh = 22 端口备用
D:\Git\cmd\git.exe remote -v
D:\Git\cmd\git.exe push ssh main
```

- 先判端口，再判该走哪条：
  ```powershell
  Test-NetConnection github.com -Port 443 -WarningAction SilentlyContinue | Select-Object TcpTestSucceeded
  Test-NetConnection github.com -Port 22  -WarningAction SilentlyContinue | Select-Object TcpTestSucceeded
  ```
- `443=False` 且 `22=True` → 直接 `push ssh main`。
- 两条都不通 → 只能等（GitHub 每小时限额通常一小时内自解），提交留在本地，别重做。
- SSH 身份靠 `C:\Users\begoo\.ssh\id_ed25519`；自检：
  ```powershell
  ssh -T git@github.com   # 期望 Hi begood7912!
  ```
  没配过钥匙就 `ssh-keygen -t ed25519 -C "begoo@local"`，把 `id_ed25519.pub` 贴到
  GitHub → Settings → SSH and GPG keys。配好一次，以后 443 被挡也不影响推源码。

### 7. 市场里什么时候能看到

宿主缓存：`D:\Programs\Coopanion\data\extensions\market-catalog.json`（含 `version` / `description` / `tags` / `discussion` / `downloads`）。

- 发布后要等宿主自己刷一次目录（几十分钟级），市场卡片版本号才会变。
- **市场只显示 `package.json` 里的 `description`（一两句话），不显示 README / 本文件的长文**——所以「安装说明」想让别人在市场里看到，只能压缩进 `description`；长说明靠卡片上的 npm / 仓库链接点过去。
- 讨论区（💬/▲▼）来自 `Pal-AI-Lab/cortico-extensions` Discussions，包进市场索引后会自动建一条线程。

### 常见报错对照

| 报错 | 原因 | 处理 |
|---|---|---|
| `E403 ... E_STAGE_REQUIRED` | token 权限是 **stage only**，却拿它去 `npm publish` 直发（2026-12-03 至今未实测到过；当前 token 直发 3.0.3 / 3.0.14 都成功） | 真要遇到就改走 `npm stage publish` 或换 `Read and write (publish and stage)` 的 token |
| `E404` / `404 Not Found` on PUT | 包名拼错、或 token 无该包权限 | 核对包名、token 权限（Packages: read and write） |
| `EOTP` / `Authentication requires a one-time password` | ① 在 `stage publish` 上出现：token 没勾 bypass-2FA、权限不是 stage、或已过期，重新生成；② 在 `stage approve` 或网页点批准上出现：这是正常的，那一步本来就要人过 2FA | ① 重新生成 granular token（Read and write stage only + 勾 bypass 2FA）写进 `.npmrc-npmjs`；② 去网页点 |
| `npm search` 搜不到 | 新包索引延迟 | 等；用 `npm view` 核对，别据此判断发布失败 |
| 市场卡片还是旧版本/看不到 | 宿主目录缓存未刷新 / 未收录 | 等刷新；必要时重启宿主 |

