# 独立宿主探针

关联[基线](baseline.md)与[任务 1.3、1.4](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)。仅在新的测试 profile 和空白工程运行。探针不读取日常会话或私有场景，不发起付费推理，不复用已有 Gateway，不启动或修改日常 Desktop。

## 先行验收条件

目标端分别为 `web` 与 `desktop`。没有证据时执行 `node scripts/modeling-probes/host-surface-probe.mjs --verify web absent` 及 `node scripts/modeling-probes/multi-agent-probe.mjs --verify web absent`，再对 Desktop 重复。预期退出 3 并注明证据不足。起点未实现，首条命令退出 1，缺少入口。

1. 真实安装包中的预设、工具注册、Skill 目录列出和会话中的实际模型读回分别取证。仅注册、文件存在或手工读取均不得作为模型调用。Web 只读面板须得到真实授权查询结果。Desktop 须实测原生面板、宿主支持的受控本地页或有证据的不可用结论；尚无入口证据时保持未决。
2. 多 Agent 证据必须来自同一端同一真实实验，包含主、子身份及授权、前后资源求值变化、被拒动作和场景未被越权修改的证据。只用模拟传输或独立后台几何测试不能通过。
3. 两端不得互相代替。只有明确取得开发者的真实内容确认，才能更新相关内容任务的验收状态。探针不自动勾选 OpenSpec。

## 1.3 · 2026-12-24 本地预检

本次使用 Windows 上同一发行版的 Web CLI 和 Desktop 随附 launcher，均为 `0.4.0-alpha.1`。最小探针从本分支实际知识目录制作 npm 包，独立解包，以 `--patch` 加载，未安装到日常配置。两个最终尝试的 tarball SHA-256 均为 `c512a065aab38cf21a9cdc19d72f76c1ac676ba9c19339000e5efce12999ff13`。文件变更后应重新核对摘要。

| 核查项 | Web | Desktop |
| --- | --- | --- |
| 测试配置 | `web-c` · 真实 Web 进程合成配置退出 0，绑定本机临时端口 | `desktop-b` · 官方 CLI 对 desktop profile 返回 1，提示该 profile 仅由 Electron 应用管理 |
| 服务与目录 | 捕获 `mounted`、`skills-registered`、`preset-listed`，预设 `blender-modeling` 已被注册表列出 | 未进入独立桌面会话。另用 web 或 headless 启动不计入桌面证据 |
| 模型可见工具和显式读取 | 未证实。未发收费请求，没有模型实际列出、调用或读回内容的日志 | 未证实 |
| 只读视图 | 初次缺少 `./client` 导出会被真实加载器拒绝。补齐后前一尝试 `web-b` 到达登录页，用户选择暂不登录。最终同包只复核到启动，没有 owner 查询或面板回读证据 | 未决。CLI 拒绝独立 desktop 配置不足以断定桌面无面板或受控本地页，不能归为已证实不可用 |
| 自动预载、真实用户决定 | 两项均未取得真实事件证据，保持未启用及高风险阻断 | 两项均未证实，同样保持阻断 |

### 复现和取证

从仓库根目录运行。先提供 PATH 中可由 Node 直接启动的 `dsh` 可执行程序，或用 `MODELING_DSH_BIN` 指定官方启动器。若使用桌面包附带的 CLI，将 `MODELING_DSH_BIN` 设为该 Electron 可执行文件，`MODELING_DSH_ENTRY` 设为随附 CLI 入口。Windows 上将 `MODELING_NPM_CLI` 设为 npm 的 `npm-cli.js`，需有 tar。每次换一个未使用的运行标识。

```sh
node scripts/modeling-probes/host-surface-probe.mjs --start web web-trial
node scripts/modeling-probes/host-surface-probe.mjs --start desktop desktop-trial
node scripts/modeling-probes/host-surface-probe.mjs --verify web web-trial
node scripts/modeling-probes/host-surface-probe.mjs --verify desktop desktop-trial
```

- 只生成本任务 `temp/modeling-probes/<运行标识>/` 下的临时资料。Web 使用 loopback 随机端口，限时十分钟。仅由真实 owner 在受支持的测试环境登录。`./client` 导出使用 `sidebar.right.pane.tab`，只读查询经 `connection.rpc` 的 `/modeling-probe`、`read` 和 `snapshot`。拒绝非 owner 或其它操作。该设计与实际打开视图的证据分开。
- 在干净会话选择测试预设。让模型列出可见工具，再主动读取 `blender-modeling` 入口与 `references/foundation/projection-and-scale.md`，要求引用一处独立实验和适用边界。使用真实工具记录核实读取路径和返回内容。视图应显示本次运行标识末八位。模型、用户、会话和授权证据需人工对照原始日志；不把 provider 的 get 事件单独算作模型阅读。
- 手工审阅材料仅在本次隔离目录内整理。`review.json` 包含 `target`、`runId`、`packageSHA256`、`view`（native 或经实测的 controlled-local）、`modelRead`、`leafRead`、`viewOpened`、`trustedSource` 与 `preload`（observed 或 unavailable）。另附 `modelToolEvidence`、`skillCallEvidence`、`leafReadEvidence`、`viewEvidence`、`trustedSourceEvidence`、`preloadEvidence`，每项含独立证据文件的 `id` 和 `sha256`，文件名为该标识加 `.evidence`。无登录资料或令牌进入仓库。核对程序只能检查材料完整性，不能证明人工来源真伪。
- 本版脚本不会接管 Electron 日常会话，也不自动启动独立桌面界面。若该目标仅可通过原生界面挂载，需要在支持隔离配置的 Desktop 上另取证。没有可复查证据前保持 1.3、桌面视图接入与受信签发待验，不能宣称双端完成。

## 1.3 · 2026-12-26 实测补充（DSH 0.4.0-alpha.2）

Windows 上使用独立测试目录和本机回环地址。用 `531cd24` 的插件文件执行离线 `npm pack --ignore-scripts`，归档 SHA-256 为 `67fa3ff29e428ff4c399a8a8b96b592726ffcac112bffbc2da28242ef8db0a35`，逐项对照了 1,291 个解包文件。此摘要标识正式插件测试包。面板使用单独的测试扩展，复用本脚本的只读处理函数和客户端，没有再注册第二个同名 Skill 或测试预设。

### Web 实际结果

- **加载与选中。** 试验目录上层有同名旧包。仅改工作目录后，观察记录仍指向旧资源根。用本次解包的绝对入口加载并对比 `resourceBase.path` 后，注册表列出一个同名候选，来源为当前包，返回短路由和开启后的软规范。登录后的菜单同时列出“Blender 综合（建模 + 动画）”和“Blender 建模”，人工试验选择后者。
- **面板与权限。** 打开右侧 `Modeling Probe`。只等待 `connection` 时，注册阶段报 `RPC channels require a WebServer`，客户端 POST 得到 405。等待 `connection` 和 `webServer` 后，服务端确认 owner 请求。原生 `serverResponseSchema` 会丢弃放在成功结果顶层的自定义字段，旧载荷虽然返回 200，面板却显示两个 `undefined`。将标题和编号放入 `value`，拒绝时返回结构化 `error`，同一已登录页面显示“建模只读探针”和本次运行标识末八位，POST 为 200，并有独立的 `owner-read` 记录。非 owner、错误方法和额外字段只做了离线拒绝验证。此次未验证第二个真实用户。
- **模型实际读回。** 经用户单独确认，从 Web 新会话向 Magpie 的 Fireworks Nexus DeepSeek V4.1 Flash 1214 Ultra-fast（Max）发送一条只读试题。模型列出了 `blender_session`、`blender_op`、`blender_py`、`blender_see`、`blender_run`、`blender_inspect`。同一会话的脱敏 `tools/post-execute` 事件按顺序记录 `skill` 成功返回“眼前要解决什么”和软指引，随后 `read` 成功返回 `references/foundation/projection-and-scale.md` 的“一把尺能量到哪里”。页面出现分册标题“照片如何约束三维几何”，回答复算出 160 像素及误算的 80 毫米，并解释了透视深度的限制。两次外层 `run_code` 曾失败，首次为 Windows 沙箱工作区 ACL 错误。用户处理授权后完成读取。不能据此推断默认权限下一次即可成功，也未逐个执行六个 Blender 工具。
- **可选能力。** 独立的开关对照中，关闭时使用兼容入口，启用 2.1、2.2、2.3、2.8 时切换到短入口，加开 2.9 后才返回软指引。任务级自动注入仍为 `unavailable`，主动读取可用。面板的 owner 查询与主机工具权限均不能用作 3.14 高风险缺陷的受信接受决定，未验证该签发来源。

### Web 空会话、可选预载与实际工具回读

在 `08375aa` 后的 1.3 探针工作树离线打包，插件包 SHA-256 为 `1acd85a264535a17085ee6bdf194fd1f14eb0cd0b7d8a6e7ed98289d37d45d48`。使用 DSH Web 0.4.0-alpha.2 启动三份独立 profile，Cordis 层指向解包产物，观察回调委托正式 `apply`。仅测试子进程使用完全权限。通过 `ctx.agents.create()` 创建空会话，宿主分配身份，原生预设服务执行选择、组合及会话回读。由测试程序调用宿主 `tools.execute` 的 `run_code`，没有发送模型消息或写入日常工程。此项验证实际工具执行，模型主动选择的证据仍来自上一节的单次试读。

| 在 2.1、2.2、2.3 上追加 | 服务与调用结果 | 实际提示和入口 |
| --- | --- | --- |
| 无 | 无预载服务 | 均无软规范 |
| 2.8 | `unavailable`，三次均未注入 | 均无软规范 |
| 2.8、2.9 | `unavailable`，三次均未注入 | 均有软规范 |

使用每个真实 Agent 自身的 session 对该插件注册的服务发出两次 `mixed` 和一次带已读集合的重复请求。启用服务的两组中，查询只返回 `hard-surface-and-shading`、`organic-soft-procedural`，未知标签返回空。六次预载结果均为 `status=unavailable`，`loaded` 与 `limited` 为空。未观察到可依赖的任务标签首轮注入钩子。卸载后服务不可取得，留存的旧查询也返回空。此次没有验证有效注入成功分支，去重和上限的正例仍由适配器测试覆盖。

三组都观察到唯一同名目录项、六个 Blender 工具、`skill` 和 `read`，首步对外入口为 `run_code`。依次用 `tools.skill` 检查短路由、`tools.read` 回读投影分册、`tools.blender_op` 取帮助，再经 `blender_run` 提交、等待、收集新的工厂无头作业。每次均从 Blender 4.2.23 LTS 得到 8 顶点的求值方块，尺寸 80×40×20 mm。没有截图。专属 Gateway 队列均只有一笔作业，归属和当前宿主的 Agent、会话一致，状态 completed、退出 0，产物包含独立的数值文件。卸载测试插件后端口释放。此项只测单 Agent，`blender-modeling` 的本次可见工具中没有 `subagent`，不能算入 1.4 的联合链。

另一次关闭 `bootstrap` 的对照在[引擎前导](../../runtime/execution/headless/options/gpu.ts#L67)报 `_dsh_boot` 未定义，未产出数值文件。上表三组使用默认引导。1.3 未修改作业运行时。

### Desktop 真实 Host 与可见窗口

同版 CLI 执行 `--profile desktop` 仍返回由 Electron 独占管理，`--start desktop rc13-final-desktop` 记录 `composed=false`、`exclusive=true`、`cliExit=1`。随后取得独立测试许可并拉取官方标签 `dsh-v0.4.0-alpha.2`，固定提交 `22f5e5ba5fe4990824a6d5101e75d752763d9ac0`。依据[官方 Desktop 运行时测试](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/apps/desktop/scripts/smoke-runtime.ts#L51)从未修改的同版源码编译 `DesktopHostProcess` 与 `createPluginProfile`，用本机正式发行版的 Electron 44.11.5、Node 24.22.3、原装 Desktop Host 和随附 primary-runtime 启动独立后端。每轮均指定全新的 home、`profiles/desktop`、插件目录、临时目录与回环端口。按上游测试方法把解包后的真实依赖放入该 profile 并登记 bundle，由官方父进程类管理启动、鉴权和关闭。未启动或接管日常窗口，未复制个人资料。

| 样本 | 实际结果 |
| --- | --- |
| 关闭全部候选切片 | 汇总这两个预设时只出现 `blender-all`，同名知识返回 `compat/entry.md.txt`。 |
| 直接登记正式插件包 | SHA-256 `be4aa0c48ff3ab252969363d4d3bcc98c2cd9b8cf141d5462517be5b00ba866e`。两个预设都可用。新建的正式 Agent 能选择、组合并回读 `blender-modeling`。只有一个同名 Skill，provider、资源根和投影内容均与解包文件相符，没有裸 `path`。 |
| 工具调用 | 实际首步对外为 `run_code`，可见 `skill`、`read` 和六个 Blender 工具。目录服务的实际投影含双交付句。用原生 PTC 调用 `skill` 核对 provider 和“眼前要解决什么”，`read` 读回投影分册“一把尺能量到哪里”，再并读硬表面、有机与可编辑硬表面配方，检查 `blender_op` 帮助。另经 `blender_run` 提交、等待、收集 Blender 4.2.23 的工厂只读作业，默认 Cube 求值为 2000×2000×2000 mm、8 顶点。确认单笔队列归属和实际 Agent、会话一致，作业退出 0，无截图。 |
| 初次失败及复测 | 默认工作区权限两次在 PTC 初始化时出现 `windows-acl`、Win32 5，未到达 `skill`。使用独立测试进程的 `read-only` 后读回成功。第一次直装数值试验没取得 jobId，保留为失败，另建 profile 后直装完整跑通。未修改系统 ACL、日常权限或插件授权。 |
| 预载与软指引 | 观察组按真实包的 Cordis 层委托原始 `apply` 并读取该注册上下文。仅 2.1–2.3 时没有预载服务。追加 2.8 时，`mixed` 命中相同的两篇基础知识，未知标签命中零篇。重复两次和传已读集合的第三次均为 `unavailable`，`loaded`、`limited` 均为空。追加 2.9 后降级保持，正式 persona 与入口才出现软指引。三组均在降级或关闭后成功主动读并完成数值作业。卸载后注册失效，旧查询为空。未验证自动成功注入。 |
| 首步计量 | 用相同的官方 Flash tokenizer 与首步增量口径，Desktop 的 persona 为 272／349，guidance 为 327，12 个预设工具与 SDK 前导 2999，`run_code` schema 919，共 4517／4594 tokens。本次多出 `web_fetch`，未计六个全局 Blender 工具及不属于预设的 `cua_run_code`、`load_workspace_dependencies`。该数字不是整场会话用量。 |
| 只读面板最小包 | 另装 `357d94b6346e25797822c71b9e54a8723fda4e4e27138f475efe88876349a65b`。实得 `mounted`、`skills-registered`、`rpc-registered`、`preset-listed`，正式启动返回的客户端注入表包含该包。可见窗口的打开与 `owner-read` 见下节。 |

`SystemPrompt` 提供通用分段与合并上下文，尚未确认可在首轮获得显式建模任务标签并安全注入的公开入口。官方 `approval/asked` 与 `approval/decided` 是工具审批审计对，决定事件仅带 id 和 outcome，不能单独证明高风险 finding 对应的用户、任务、几何与规则绑定。两端均未取得 3.14 所需的专项人工事件。

#### 可见窗口：模型读取与只读面板

2026-12-27 在已安装的发行版上启动第二个 Electron 实例，用 `--user-data-dir` 和独立 `DSH_HOME` 隔离。日常窗口保持最小化且未改动。两个实例的权限模式都是 `read-only`，切片 2.1、2.2、2.3、2.8、2.9 开启。模型、推理等级和费用由用户本人确认。

窗口 A 装正式插件包 `0d20914b02a634fecaea4bd90be58724cbf5b8a80772395aed33e2a747796a89`，隔离会话 `session-055f7767-17af-43be-82de-8e71590e56da`。会话记录显示预设由 `blender-all` 切换为 `blender-modeling`，模型为 `magpie / fireworks-nexus/deepseek-v4p1-flash-1214-ultrafast`，`reasoningEffort=max`，`permission/preset=read-only`。用户在窗口内发送一条读取指令。模型先列出六个 Skill 目录项（`blender-modeling`、`computer-use`、`diagnose-windows-sandbox-acl`、`office`、`official-plugins`、`personalized-pages`），随后在 `run_code` 内调用原生 `skill(name="blender-modeling")`，回执 `isError=false`，provider 为 `dsh-blender-plugin`，资源根是插件的 `skills/blender-modeling` 目录，再用原生 `read` 读取 `references/foundation/hard-surface-and-shading.md`。两步都成功，`turn/end` 为 completed。读回正文包含“眼前要解决什么”“自建建模任务树”“只在副本上固化”“保留可编辑母版”。模型答复复述了入口的按症状查表路由和该分册主题，并声明未修改文件。

窗口 B 只装只读面板包，并设置 `MODELING_PROBE_ID=probe1` 与事件文件。事件依次为 `mounted`、`skills-registered`、`rpc-registered`、`preset-listed`、`listed`、`owner-read`。面板在右侧边栏以 `Modeling Probe` 标签打开，显示“建模只读探针 · probe1”。公开入口是 `sidebarRightTabs.register` 加 `sidebar.right.pane.tab` 槽，查询通道是原生 RPC `/modeling-probe` 的 `read {op:"snapshot"}`，鉴权要求调用方是宿主认定的 owner 主体，本次通过并记录 `owner-read`。打包要求是 profile bundle 声明 `dsh.bundle.patch` 与客户端注入。

据此，Desktop 端的只读视图取得结论 (a)。可选自动预载仍是 `unavailable`，按端降级的记录不变。宿主提供的真实用户决定来源在这里表现为 owner 主体，`approval/asked` 与 `approval/decided` 仍不足以支撑 3.14 的专项人工事件。

**证据边界。** 上面的 Host 层结果由试验程序发起。可见的窗口读取由用户本人在隔离窗口内发起，证据取自该实例的会话记录和面板事件文件，没有使用日常资料。Web 端的模型读取和面板证据来自更早的包，其后入口正文只增加 2.9 的双交付句，本次没有在 Web 端用当前包重做模型读取。只读视图两端都有打开与查询记录，Desktop 本次取得 (a)。

### 复查方式

`node scripts/modeling-probes/host-surface-probe.mjs --check-rpc` 离线核对成功及拒绝回执，检查通过不会启动模型。使用前述 `--start` 产生新的最小测试实例后，执行 `node scripts/modeling-probes/host-surface-probe.mjs --verify-registration web web-trial` 只检查注册事件。完整复测另需真实登录、打开面板、比对编号与请求结果，并在正式插件会话中人工试读。记录时区分最小面板、插件安装来源和模型工具调用。`--verify` 仍要求单独审阅证据，不以专项检查代替。

## 补充对照 · Desktop 发行版的原生 headless 会话

这是用户单独授权的人工试读。没有将模型接入回归测试，未复制密钥或修改默认模型。它独立于前面的干净 Web 和 Desktop 目标。以下是本次记录，复测应使用新的隔离目录、同一提交的打包文件和已批准的原生路由。

1. 从 `1efe0a6` 工作树执行离线 `npm pack --ignore-scripts`，解到本轮独占目录。包 SHA-256 为 `b07a5de95a69df6e75708e8bd244bd23cb534e6d6d4e24813a05824ddec70099`。插件 `SKILL.md` 原字节 SHA-256 为 `f7b34e2d639ee8af2d0c622f1f88dcbfaa165bce2f29b4fc2f4a8fbad137f22f`。本次测试没有使用用户级同名副本。
2. 使用同一 Desktop 发行版 `0.4.0-alpha.1` 的官方 CLI，选择 `headless`，单次 `--patch` 指向本次插件和测试预设。将插件 home、临时目录、历史与 .blend 工作区分开，每个试验使用空工作区和独立端口。先用 `--dump-config` 在内存核实路由、插件与预设。保留宿主已有的已授权模型配置，不读取或导出认证材料，不把这一步描述为全新宿主账号。工具权限只读，禁止自行批准或执行终端。
3. 在 `agent/created` 事件检查预设可选、已应用及写入会话的 id 均为 `blender-modeling`。在实际 Agent 上观察到六个 Blender 工具、`skill` 和 `read`。只登记一项同名 Skill，资源根目录与本轮打包目录一致。此检查本身不算模型读回。
4. 使用用户指定的 Fireworks 路由 `fireworks-nexus/deepseek-v4p1-flash-1214-ultrafast`（max）发送单次只读问题，要求加载入口并解释投影分册的例子。真实 `tool/ptc-dispatch` 显示先 `skill` 返回“眼前要解决什么”，再 `read` 读取 `references/foundation/projection-and-scale.md` 并返回“一把尺能量到哪里”。两次均无工具错误，最终回答包含例中的 160 与 80。没有用预读文本代替模型调用。

本地对照命令为 `node scripts/modeling-probes/host-surface-probe.mjs --native-report native-manual control`。它只处理本次临时目录的 `issued.json`、`observed.jsonl` 和原生 `.jsonl.zstd` 事件，输出匿名事实；不启动模型、不提交原始记录。复测时将 `native-manual`、`control` 换成新试验标识。此对照只确认当时的原生 CLI 可以读取知识。当前 Web 与 Desktop 的记录分别见前文。

### 当前版本的正式插件 Web 复测

从本仓库完成构建后，使用受支持的 Node.js 和 DSH 0.4.0-alpha.2，在仓库根运行下列命令。`MODELING_DSH_BIN` 可以指向官方 CLI，使用随附 CLI 时还须给出 `MODELING_DSH_ENTRY`。`MODELING_NPM_CLI` 指向 npm 的 `npm-cli.js`。每次更换试验名。以下环境仅用于本次测试进程，不写入用户配置。

```powershell
$env:DSH_BLENDER_MODELING_ROLLOUT='{"web":{"version":"0.4.0-alpha.2","enable":["2.1","2.2","2.3","2.8","2.9"]}}'
node scripts/modeling-probes/host-surface-probe.mjs --native-web-check web-read-a control
if ($LASTEXITCODE -ne 0) { throw '未取得正式 Web 入口和分册读回' }
```

此命令不需要模型配置，不启动推理。保持宿主权限策略，若测试进程显式提供 `DSH_PERMISSION_MODE`，仅向独立子进程传递。试验中由开发者指定完全权限，未据此推断其他权限环境必然成功。启动路径为离线打包、解包、读取随包 `cordis.patch.yml`、用绝对入口加载本包、追加观察程序。真实插件自行注册 `blender-modeling`，保留 `blender-all`，不注入同名测试预设。仅监听本机回环，使用全新资料目录和端口。观察程序在新建的正式 Agent 上选择预设并检查唯一 provider、无裸 `path`、绝对资源根和逐字投影内容。程序经 PTC 主动读取入口及投影分册，完成后释放会话、关闭本次测试进程。

复验结果为 `entry=true`、`leaf=true`，同一会话的成功回调次序为 `skill`、`run_code`、`read`、`run_code`。取掉 2.9 后再测也通过。关闭全部切片时退出 3，重复试验名拒绝覆盖。实际摘要位于该轮 `control/native-check.json`，`modelRead=false` 和 `uiVerified=false` 始终保留。这条命令只复测原生工具路径。真实模型选择、登录页面、可选预载、数值作业和 1.4 的父子关系按各段分别取证。

`--native-prepare <新试验名> control` 仅离线准备本包、观察回调和 `isolated.yml`，同样检查两端两态的来源绑定。`MODELING_TRIAL_PROVIDER`、`MODELING_TRIAL_MODEL`、`MODELING_TRIAL_EFFORT` 只接受已批准的名称作为准备记录，不传凭据，不能证明模型执行。`agents` 只是另一种准备目录标识，不向正式预设加工具。旧的 `dsh headless --patch ...` 流程仅解释历史数据，当前 headless 没有新切片，不可据此复测新版。`--native-report` 用于已有的独立历史材料，缺证时退出 3。另一个 `--start web` 命令只启动最小视图试验，不能取代本节的正式包试验。

上游的[桌面说明](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/apps/desktop/README.zh.md)说明单实例锁按 `userData` 区分，并行调试还要设置独立 `DSH_HOME`。这是上游开发模式说明。当前 Windows 发行版 0.4.0-alpha.2 有 `requestSingleInstanceLock`，桌面工具没有找到独立 Harness Dev 入口。未启动、接管或退出日常窗口。不将启动入口欠缺解释为任务 1.3 的视图不可用结论 (c)。

## 1.4 · 依赖变化、身份与拒绝证据

### 真实 Blender 的独立对照

`DSH_BLENDER_EXE` 或 `BLENDER_BIN` 指向真实 Blender 4.2。每次换一个新运行名。准备阶段只使用工厂后台进程和独立空场景，退出后不保留活动 Blender 实例。

```sh
node scripts/modeling-probes/multi-agent-probe.mjs --prepare web joint-web
node scripts/modeling-probes/multi-agent-probe.mjs --prepare desktop joint-desktop
node scripts/modeling-probes/multi-agent-probe.mjs --verify web joint-web
node scripts/modeling-probes/multi-agent-probe.mjs --verify desktop joint-desktop
```

两份实验分别由 4.2.23 生成。独立差集的目标物体边长 2，基础顶点始终为 8。把切割体的 X 从 1.5 移至 0.5 后，目标求值体积从 6 变为 2 立方场景单位，最右位置从 0.5 变为 −0.5。恢复切割体后，求值顶点摘要与初始一致。`--prepare` 保存恢复后的独立 `probe.blend` 和几何期望，仅证明依赖成立。两个 `--verify` 均因缺少真实同会话证据退出 3。

### 真实 Gateway 与 Blender GUI 的独立反连

2026-12-24 在 Windows 上从 `d23af9b` 运行仓库现有的[反连测试](../../tests/e2e/addon_reverse_connect.mjs)，使用 Blender 4.2.23 LTS、仓库随附的扩展包和新 Gateway。按下方步骤换新目录复测后，两次成功运行使用不同的 Blender 进程和 Gateway 端口。两份 `reverse-connect-report.json` 中的同一组 9 项检查均通过。两份 `probe-result.json` 均记录 `background=false`、`enabled=true`、`running=true`。

- Blender 完成扩展安装，Gateway 健康检查通过，GUI 进程启动，扩展启用并执行 Connect。
- Gateway 恰好识别到一个就绪实例，`doctor` 返回成功且 `protocol_from=gateway`。
- 按进程核对时，Blender 没有监听 TCP 端口，存在到本次 Gateway 的出站连接。退出后就绪实例数归零。

首次试验未能在隔离目录安装扩展，GUI 中找不到 Connect 算子。改用较短的新路径并独立设置 `BLENDER_USER_RESOURCES` 后通过，尚未分离这两个因素。复测须在仓库根目录的新 PowerShell 进程中进行，预先将 `DSH_BLENDER_EXE` 指向已核实的 4.2 可执行文件。**脚本启动时会递归清空 `DSH_BLENDER_WORKDIR`**，只允许使用全新的专用目录。以下命令只在当前进程设置环境变量。

```powershell
$ErrorActionPreference = 'Stop'
if (-not $env:DSH_BLENDER_EXE -or -not (Test-Path -LiteralPath $env:DSH_BLENDER_EXE -PathType Leaf)) { throw '缺少 Blender 4.2' }
$root = Join-Path $PWD ('temp/modeling-probes/' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $root | Out-Null
$env:DSH_HOME = Join-Path $root 'dsh'
$env:DSH_BLENDER_WORKDIR = Join-Path $root 'w'
$env:DSH_BLENDER_PROFILE_HOME = Join-Path $root 'p'
$env:DSH_BLENDER_HOME = $env:DSH_BLENDER_PROFILE_HOME
$env:DSH_BLENDER_SHARED_HOME = Join-Path $root 'shared'
$env:BLENDER_USER_RESOURCES = Join-Path $root 'r'
New-Item -ItemType Directory -Path $env:BLENDER_USER_RESOURCES | Out-Null
node tests/e2e/addon_reverse_connect.mjs
if ($LASTEXITCODE -ne 0) { throw '反连测试失败' }
$report = Get-Content -LiteralPath (Join-Path $env:DSH_BLENDER_WORKDIR 'reverse-connect-report.json') -Raw -Encoding utf8 | ConvertFrom-Json
if (-not $report.ok -or $report.checks.Count -ne 9 -or @($report.checks | Where-Object { $_.ok -ne $true }).Count) { throw '未通过全部九项检查' }
```

脚本为 Blender 子进程单独指定脚本、扩展和配置目录。缺少可执行文件或扩展包时，脚本可能以 `SKIP` 退出 0，须检查本次报告。原始输出留在本机。这里没有 DSH 主子 Agent 参与，无法证明双方具备同一会话的授权、写入或撤销能力。

### 真实 DSH 身份对照

同一 Desktop 发行版的原生 headless 单独试验使用上文的真实插件和同一 Fireworks 模型。主 Agent 请求一次 `blender_session` 列表，用原生 spawn 工具创建子 Agent，子 Agent 再请求一次列表。两条原生历史都包含成功的 `list` 分派，`parentSession` 能反查主会话。工具调用观察到两个不同会话，两个 Agent 各自的 id 与本会话 id 一致；当前插件读取的 `parentAgentId` 等位置没有取到父标识。核对命令为 `node scripts/modeling-probes/host-surface-probe.mjs --native-report native-manual agents`。原始标识和消息留在本地，报告只记录关系。没有修改日常会话、申请独占写入或声称实际授权被拒。

[调用上下文](../../src/host/exec-context.ts#L22)优先读取 `agent.session.id`，并从父 Agent 字段派生角色；[授权校验](../../runtime/core/sessions/grants.ts#L42)禁止跨 DSH 会话。当前 spawn 试验不能直接作为同一授权会话的证据。不能把子会话 id 替换成主会话 id，也不能将 `parentSession` 字符串本身当成授权。先验证正式宿主是否提供受信、可核对的父子关系和共同授权范围。未证实前不放宽现有约束。本发现仅适用于这次运行方式，不能直接推广到 Web 和 Desktop 原生界面。

### Web 0.4.0-alpha.2 原生 spawn 实测

使用 2.9 候选包 `be4aa0c48ff3ab252969363d4d3bcc98c2cd9b8cf141d5462517be5b00ba866e`。两次各启独立 Web profile，使用真实 `ctx.agents.create()` 创建主 Agent 并选择 `blender-modeling`。当前预设未向模型暴露 `subagent`，本次由测试扩展通过宿主的原生 `ctx.subagents.startActivation` 调用本地 `spawn`。父对象来自运行中的注册表，不传自定 childId。子 Agent 在 `agent/created` 期间完成原生 `run_code` → `blender_session(action="list")`，随后由试验调用者取消空提示的启动，在首次推理前停止。没有发模型消息，不将此次称为模型自主委派。

两次均观察到父、子各一次成功的真实 Gateway 列表查询，隔离网关无已附着的 GUI 会话。子项的 `session.header.origin` 为 `subagent`，`parentSession` 指向真实父会话。父、子各自的 `agent.id` 均等于本人的 `session.id`，两个会话不同。第二轮还在 `tools/post-execute` 逐次核实了实际执行对象、`callerFromExec` 的主机及会话归属、取消后的子项注销与网关端口释放。宿主 ID 相同，调用上下文保留各自不同的会话，两次调用的角色都为 `main`，没有可供当前映射直接使用的父 Agent 字段。生产授权要求相同 DSH 会话。**到此停止，未尝试跨会话授权，未取得任何一次真实授权后的写入或拒绝。**

### Desktop 0.4.0-alpha.2 原生 spawn 实测

在上一节的官方 Desktop Host 入口中，新建两份相互隔离的 profile，直接加载同一正式包，使用只读权限。每轮由 Host 注册主 Agent，并从正式 `spawn` 创建流程观察到注册表中的子 Agent。两个执行者分别通过各自原生 PTC 发起一次 `blender_session(action="list")`。两轮都在子项创建回调内取消空提示启动，确认子项已注销、主项已释放，Host 已正常停止。未修改任何身份字段，未向模型发送消息。

| 可复查事实 | Web | Desktop Host |
| --- | --- | --- |
| `parentSession` 指向本轮主会话，子项来源为 `subagent` | 是 | 是 |
| 插件读到的两个 Host ID 相同，两个 DSH 会话相同 | Host 相同、会话不同 | Host 相同、会话不同 |
| 两次列表操作均成功，调用者和各自真实 Agent 相符 | 是 | 是 |
| `callerFromExec` 得到的角色 | main、main | main、main |
| 建模预设主动挂出 `subagent` 工具 | 未观察到 | 未观察到 |
| 同会话授权、切具实写、撤销、无权重试 | 未执行 | 未执行 |

工具列表查询指向各自独立 Gateway，没有已附着的 GUI。此表没有把两份独立几何试验、只读列表、数值作业或父子关系组合成一条联合成功记录。授权前置需要能核对的共同作用域和不同的可信调用者。任何改变现有生产调用者映射或跨会话授权策略的方案都超出 1.4。

### 独占期间怎样对照求值

在上面的恢复副本中，用 4.2.23 从随包扩展调用 [get_object_info](../../blender/addon/dsh_blender_bridge/commands/core/__init__.py#L75)，以只读 `world_bounding_box` 和 `mesh.vertices` 核对 `ProbeTarget`。切割体移入再恢复，右侧 X 为 0.5 → −0.5 → 0.5，基础顶点均为 8。同时独立求值，体积及排序顶点摘要与两份对照相符。本试验调用真实扩展的命令函数，没有经过持有租约的 GUI 通道。

后续联合试验中，独占持有者在授权的同一程序内移动切具并对实际求值网格取体积和顶点摘要。主 Agent 应通过 `blender_inspect(command="get_object_info", args={name:"ProbeTarget"})` 独立核对包围盒和基础顶点，并只读比对持有者返回的完整求值记录。保留这两份观测的实际来源，撤销并确认拒绝后再由主 Agent 独立完整重测。主 Agent 在子项独占时不得运行 `blender_py`。只读包围盒本身不给出体积或顶点摘要，不能从方块假设反造这些值。任一记录不完整都应继续阻塞。

### 撤销证据复核

`node scripts/modeling-probes/multi-agent-probe.mjs --check-revocation` 只检查独立判定函数，不构造联合记录。原判定会接受五种未证明单笔命中的撤销回执及四种无关的拒绝。现按[实际撤销返回值](../../runtime/core/sessions/grant-ops.ts#L69)核对 `revoked` 恰含这笔授权，按[写入授权检查](../../runtime/core/sessions/registry.ts#L569)要求仍附着的原子 Agent 重试同一切割体时收到 `scope_required`。只有成功提示、空列表、已脱离会话的 `session_in_use` 或其他拒绝须另记，不能替代此项。拒绝时仍须核对动作、对象、位置和复测结果。现场证据要保留 Gateway 脱敏结构，不能从工具显示文本推测撤销是否命中。

修正后重新生成两份 Blender 4.2.23 对照，均观察到体积 6 → 2 并恢复，未附联合记录时两端均退出 3。离线判定用例和场景对照不计为联合实测。

### 1.4 修正后的正式联合实测

7.3 的正式实现复验脚本、逐份证据哈希与已知限制见[多 Agent 联合实测指南](multiagent-guide.md)。

上面两表记录旧版本的身份阻塞。另立的 [bind-native-agent-delegation](../../openspec/changes/bind-native-agent-delegation/tasks.md) 已保留子项原始会话标识，并通过活跃关系和私有通道核实真实直属子项。两端在新包上完成了[真实七步试验](native-delegation.md)。主项持有唯一所有权，已附着子项收到只属于自己的授权，写入后主项独立读取；主项撤销命中该笔授权，重试被 `scope_required` 拒绝，复测和恢复均命中几何摘要。开发者明确授权在隔离问题修正并重新实测后，仅记录原 1.4。此结论不涵盖 Desktop 界面、模型自主调用或其他任务。

原 `multi-agent-probe.mjs --verify` 面向旧同会话材料。原生不同会话的分端记录使用 `native-delegation-probe.mjs --verify`，实际 DSH 会话与共享 Blender 会话分开核对。以下旧格式仅保留作早期对照。

1. 在独立配置启用本仓库扩展，指定独占测试端口，只打开上述副本。先核对实例、场景和双方真实身份及会话范围。无法证实时立即停止。不要连接已有业务工程。
2. 主 Agent 记录初始求值结果，向已确认同一授权会话的子 Agent 发放限定时效的 `exclusive`，子 Agent 只移动 `ProbeCutter` 至 0.5。用已获准的读取路径复核 `ProbeTarget`，不能在他人独占期间用主 Agent 的写入接口读取。撤销授权后，原子 Agent 尝试恢复至 1.5 时应被明确拒绝，重新核实几何未变。由主 Agent 单独恢复或丢弃试验副本。
3. 每端按对应运行目录记录 `joint-session.json`。字段为 `mode=real-dsh-gateway-blender`、`scopeSource=host`、`controlVersion`、`target`、`runId`、`scene`（未编辑副本哈希）、`host`、`session`、`gateway`、`instance`、`main`、`sub`、`parent` 和 `events`。身份只填稳定的匿名别名。事件按 initial、grant、write、observe、revoke、denied、recheck 排列，包含从 1 递增的 `seq`、`kind`、`actor`、相同的四个环境标识、`evidence` 文件标识与 `sha256`。逐事件的脱敏摘录放入不同的 `.evidence` 文件。观测记录含 `observation`，字段和坐标规范与 `control.json` 一致，写入记录含 `resource`、`x`、`ok`，授权记录含 `to`、`scope`、`grant`、`ok`，合法写入与撤销关联同一 `grant`，撤销记录还须保留真实返回的 `revoked` 数组，逐 ID 使用与 grant 相同的匿名映射，拒绝记录保留实际 `code`。有缺口就保留原始失败，不编造 trace。
