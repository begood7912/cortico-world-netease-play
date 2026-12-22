# 陪听（cortico-world-netease-play）

Coopanion 的一个 World 插件（`kind: world`，`api: 6`）：让大肥鱼帮你点歌，全程不用动鼠标键盘——
说出歌名就搜索、排到歌单最前、从第一首连续播放，还能记账、聊「换一批推荐」。

**支持网易云音乐、酷狗音乐、QQ 音乐与汽水音乐**（网易云走客户端 CDP；酷狗可用客户端或 MPV·酷狗；QQ 音乐可用客户端或 MPV·QQ；汽水可用客户端或 MPV·汽水），**仅限 Windows 系统**。

**用 MPV 模式可以更快地从多源播放歌曲**——零窗口、不抢焦点；跨源换着放也只有 MPV 模式支持。

**软件声明已压到 1,981 字符**（工具 1,103 + 系统前缀 878，原 11,796 字）：对外只剩 `netease_do` 一个入口，放歌、看榜、切歌、换源这些具体干什么，由插件自己的语义路由判，只多花约 1,030 词元。

**四个音源**：网易云 / 酷狗 / QQ 音乐 / 汽水音乐。榜单、跨平台涨跌、搜歌（每次凑满 12 条）、卡④ 评论与卡② 留言数都按“哪个源听的就查哪个源”。

当前版本号只在 `package.json` 里维护，本文件和其它文档都不写死版本。安装步骤见下，发布流程见 `PUBLISH.md`。

## 安装（一句话版）

**最省事：让大肥鱼帮你装。** 在 Coopanion 里对 AI 说：

```
帮我装「陪听」这个 World 扩展，npm 包名 cortico-world-netease-play，
先读它的 INSTALL.md，照着装好并跑一遍自检；需要我点界面的地方告诉我点哪里。
```

它会在 `data\extensions` 里装包、打开 `worlds["netease-play"].enabled`、跑 `node _check_env.mjs` 核对环境，缺什么补什么。

手动装三步：

1. Coopanion 设置 → **World 扩展** → 搜索填完整包名 `cortico-world-netease-play` → 安装（源用 `https://registry.npmjs.org`）
2. 点「重启进程」→「我的 World」里「陪听」点电源**激活**
3. 面板设置页填歌单名/ID，确认 `cdpPort=9229`

详细步骤、可选组件、逐条排错见 **`PUBLISH.md`（发布/安装说明）** 与 **`INSTALL.md`（给 AI 照做的完整装法）**。

## 它做什么

- **点歌**：按歌名搜 → 排到歌单最前 → 从这批第一首连续播放 → 记点歌次数；第 2 次自动进「我喜欢的音乐」。
- **陪听三张卡**：听满 30 / 60 / 90 秒，各用本机语音说一句（`announce` 是总闸）。
- **接力点歌**：一首接一首，剩约 30 秒播报、剩约 10 秒切；只在「她推、你接受」那条路上接。
- **推荐来源开关**（设置里二选一）：听歌历史 / 按天气。
  **只有被选中的那一路在刷新**；另一张卡显示「已停用」，不拉榜、不算向量。
  接力挑歌、语音播报、安静提议都跟着这个开关走。
- **天气**：后台按固定间隔抓一次，落 `data/weather-cache.json`；其余所有读天气的地方只读这份缓存。
- **面板四个页签**：此刻 / 听歌排名 / 模型 / 设置。

## 工具：一个入口（语义路由）

对外只有 `netease_do` 一个工具，具体干什么由 `src/intent.js` 判，不占模型上下文：

| 工具 | 作用 |
|---|---|
| `netease_do` | 一句话进：`text` 传用户原话（第一行标记、第二行纠正后的原句），查询类填 `ask`；内部按硬规则 + 1024 维向量路由到 12 个内部 handler（另有一个 `netease_help` 只在内部转调用），回执里直接给“实际放了什么 + 该说的话” |

判定顺序：硬规则（书名号 / `点歌 A B` / `放 X` / 第 N 首 / 语种 / 对比涨跌）→ 能力例句向量（`bge-m3:latest`，本地 Ollama，43 项能力）→ 簇阈值 + 动作词门禁，判不准就返回“没动”，让模型接着聊。

**实际进上下文的声明量（4.0.38 实测，口径 = `JSON.stringify(tools())` 无空格）：工具 1,103 字符** —— 说明正文 171、七个参数说明 351、工具名 10、结构键与枚举 571；桌面系统前缀「陪听 · 用法」（`ENV_PROMPT.md`）878 字符；**合计 1,981 字符，约 1,030 词元**（分块折算：纯中文的前缀约 1.6 字/词元 → 约 530；JSON 键占多数的工具约 2.2 字/词元 → 约 500。不要用一个统一系数，中文密、ASCII 密的块差一倍）。

`describe.json` 只是给扩展市场 / 宿主列表页看的元数据，**不参与运行**（文件中仍是 2 个工具：`netease_do` + `netease_help`），现在 **3,768 字符 / 5,763 字节**，按 JSON 长度拆：工具 1,332（do 1,123 + help 209）/ 事件 211 / 提示词 988。

## 自检与排障（可直接让 AI 跑的命令）

```powershell
node tools/warm-vec.mjs        # 预热/补齐能力例句向量（216 条例句 / 43 项能力，热机约 2s）
node tools/upgrade-check.mjs   # 六项自检：声明是不是单入口、提示词是否同步、缓存、模型维度
node _gen_describe.mjs         # 改完声明/提示词后重生成 describe.json（发版前必跑）
node local\_scratch\_t_describe.mjs  # 核对 describe.json 与代码、ENV_PROMPT.md 是否一致（脚本在本地，不进仓库）
Get-Content data\intent.log -Tail 10   # 每句判成什么：cap / how(hard|vec|selection) / 耗时
```

看一次对话花了多少“远端往返”（真正的开销，音乐服务器请求不算）：读
`data\home\companion\data\runs\<run-id>\toolcalls.jsonl`，同一 `round` 号就是同一条回复（可含多个工具），`round` 个数才是模型被调用的次数。

**提示词改了却像没改？先查宿主那份副本。** 宿主第一次挂载世界时会把 `ENV_PROMPT.md` 复制成
`data\home\<bot>\worlds\netease-play\ENV_PROMPT.md`，之后只读副本，插件升级改小也不会跟着变
（本机就卡过 11-24 那份 3,772 字节的旧“AI点歌 / `netease_play`”说明）。4.0.25 起世界启动会**强制替换**成包内那份
（不留旧副本），且**一台机器只换一次**——换完落一个 `ENV_PROMPT.synced.json` 记下哪一版换的，以后有这个标记就不再动：
4.0.25 重启、升到 4.0.26 或 4.0.27 都不会再替换，用户自己改过的内容保留；只有没这个标记的机器才换一次。手工核对：

```powershell
Get-Content "D:\Programs\Coopanion\data\home\companion\worlds\netease-play\ENV_PROMPT.md"
# 路径按实际安装位置换：<安装目录>\data\home\<bot>\worlds\netease-play\ENV_PROMPT.md
```

首行应是“你在「陪听」里。”；仍是“你在「AI点歌」里…”就说明是旧副本，删掉或覆盖后重启宿主即可。

## 目录

```
package.json      World 声明（kind=world, api=6, webUiClient=webui/panel.js）
describe.json     工具/事件自描述（扩展市场 / 宿主自检用，不参与运行；由 _gen_describe.mjs 生成）
ENV_PROMPT.md     用法提示词模板（103 字，由宿主渲染）
src/              宿主侧代码：L1 接口 / L2 业务 / L3 服务 / L4 基础
  intent.js       两个语义入口 + 硬规则/向量路由（43 项能力、195 条例句）
  lastsongs.js    列歌结果登记（10 分钟），让“放第一首/放某首”直接按榜单 id 取
  envprompt.js    启动时把宿主那份 worlds\netease-play\ENV_PROMPT.md 副本强制替换成包内这份
  manifest.js     分层总表（新增模块必须在这里登记，_t_manifest.mjs 会查）
py/               子进程脚本（Python / Node / PowerShell），随包走
tools/            运维脚本（warm-vec.mjs 预热向量、upgrade-check.mjs 升级自检）
webui/            客户端面板（panel.js + panel.css）
```

## 内部能力（不再是工具，由 `netease_do` 路由）

| 旧工具（handler） | 现在怎么到 | 说明 |
|---|---|---|
| `netease_play` | 放歌 / 点歌手 / 随便来一首 / 一次放几首 / 这首换源 | `songs[]` / `playlist` / `auto` / `random` 由路由抽参 |
| `netease_chart` | 看榜 / 榜上第 N 首 / 语种榜 | `board`、`lang`、`index`、`play` |
| `netease_cross` | 跨平台谁在涨 / 这小时变化最大 | `kind`、`win=h|day|week`、`lang=zh|all` |
| `netease_ctl` | 暂停继续切歌 / 音量 / 队列 | `ctl.stop` 不存在，stop 只是 pause 的别名 |
| `netease_ledger` / `netease_quiet` / `netease_reco` / `netease_lyric` / 搜歌 / 听歌记录 / 换源 / 音量 | 其余说法 | 同一套路由，判不准会回“没动”让模型接着聊 |

## 配置

全部 54 项定义在 `src/settings.schema.js`（唯一的类型/默认值/范围来源），
在面板「设置」页与「模型」页里改，宿主设置页不再挂配置组。

最常用的几项：

| 键 | 说明 |
|---|---|
| `chainSource` | `reco`（听歌历史）/ `wx`（按天气）。**来源总开关**：接力挑歌 + 播报 + 只刷新这一路 |
| `chainPick` / `chainSpeak` | 接力总闸 / 是否念「即将播放…」 |
| `chainCharts` | 候选从哪几个榜取（最多 8 个榜、300 首） |
| `qwInterval` 等 `qw*` | 天气抓取（固定间隔，不受其他动作影响） |
| `modelSource` / `chatModel` / `embedModel` | 本机 Ollama 或云端 |
| `ttsEngine` | `gpt`（GPT-SoVITS 服务，默认）/ `windows`（系统自带语音）/ `edge`（微软在线神经语音：晓晓/云希…，需 `pip install edge-tts` 且联网） |
| `ttsUrl` | GPT-SoVITS 地址（随大肥鱼全能语音包，默认 9880） |
| `ttsVoice` | 音色（下拉，跟着引擎走）。Windows TTS 列系统已装语音；微软在线语音列中文神经音色（晓晓、晓伊、云希…）；GPT-SoVITS 随大肥鱼全能语音包配置，此值不生效 |
| `cdpPort` | 网易云调试端口（默认 9229） |
| `autoFav` / `favThreshold` | 点满几次进「我喜欢的音乐」 |

## 数据放在哪

- 状态/缓存：`data/`（`shelf` 相关、`recommend.json`、`weather-cache.json`、`lyric-cache.json`…）
- 日志：`data/log/events.jsonl`（内部事件）、`data/log/external.log`（对端失败）
- 账本：`…\Coopanion\data\home\companion\workspace\notes\`（`点歌次数.json` / `点歌记录.md` / `点歌计数.md`）

## 运行依赖

| 组件 | 用途 |
|---|---|
| Python 3.12 + `requests` / `websocket-client` | `py/` 下的脚本 |
| Node ≥ 22 | `py/` 下的 JS 脚本（全局 fetch / WebSocket） |
| 网易云 PC 客户端 + CDP 9229 | 播放、搜歌、歌单 |
| GPT-SoVITS（9880，随大肥鱼全能语音包） | 本机语音 |
| Ollama（11434）可选 | 三张卡的模型；云端 OpenAI 兼容接口二选一 |
| 和风天气 Key | 「按天气」来源 |

## 安装（详细）

公开版本直接从 npm 装：`cortico-world-netease-play`（步骤如下，含一句话让 AI 代装的说法，见 `PUBLISH.md`）。
开发/离线场景才用本地目录：`data\extensions\` 里 `pnpm add <包目录绝对路径>`（或设置页「手动安装」填路径）→
`config.json` 的 `worlds.netease-play.enabled = true` → 重启 Coopanion。
`world-owners.json` 由宿主加载成功后自己维护，一般不用手写。需要改本机路径常量时看 `INSTALL.md` §5。

## 自测

测试脚本**不在仓库里、也不在 npm 包里**（发布包只含 `src/`、`py/`、`bin/`、`webui/`、`describe.json` 与几份 md）。
它们是开发机上的一次性脚本，放在 `local\_scratch\`，通过 `.gitignore` 挡在仓库外；克隆本仓库的人没有这些东西，
也不需要——它们只用于改代码时自查。

```
node local\_scratch\_t_all.mjs              # 全量：MPV 链路 + 网页版 + 纯逻辑（默认跳过客户端那一组）
node local\_scratch\_t_all.mjs --list        # 只列清单：跑哪些、跳过哪些
node local\_scratch\_t_all.mjs --with-client # 连客户端组（网易云/酷狗/QQ 客户端）一起跑

node local\_scratch\_t_manifest.mjs          # manifest 分层/归属/对端声明
node local\_scratch\_t_source.mjs            # 来源开关：翻译、门控、天气只读缓存
node local\_scratch\_t_schema.mjs            # 设置项 schema
```

客户端那一组（`_t_addplay` / `_t_fast` / `_t_smoke` / `_t_kugou_vip*` / `_t_qq_client*` / `_t_qq_sign*` 等 15 个）
需要音乐客户端本身开着才能跑，那块代码长期稳定、平时不动，所以全量默认不跑。

`_t_source.mjs` 默认不碰 `data/`；要在本包目录里跑「设置页切换」那一段，设 `NCM_TEST_LIVE=1`。

发布流程（含这些命令的完整顺序）见 `PUBLISH.md`。



