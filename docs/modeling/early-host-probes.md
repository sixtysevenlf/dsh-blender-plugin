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

## 补充对照 · Desktop 发行版的原生 headless 会话

这是用户单独授权的人工试读。没有将模型接入回归测试，未复制密钥或修改默认模型。它独立于前面的干净 Web 和 Desktop 目标。以下是本次记录，复测应使用新的隔离目录、同一提交的打包文件和已批准的原生路由。

1. 从 `1efe0a6` 工作树执行离线 `npm pack --ignore-scripts`，解到本轮独占目录。包 SHA-256 为 `b07a5de95a69df6e75708e8bd244bd23cb534e6d6d4e24813a05824ddec70099`。插件 `SKILL.md` 原字节 SHA-256 为 `f7b34e2d639ee8af2d0c622f1f88dcbfaa165bce2f29b4fc2f4a8fbad137f22f`。本次测试没有使用用户级同名副本。
2. 使用同一 Desktop 发行版 `0.4.0-alpha.1` 的官方 CLI，选择 `headless`，单次 `--patch` 指向本次插件和测试预设。将插件 home、临时目录、历史与 .blend 工作区分开，每个试验使用空工作区和独立端口。先用 `--dump-config` 在内存核实路由、插件与预设。保留宿主已有的已授权模型配置，不读取或导出认证材料，不把这一步描述为全新宿主账号。工具权限只读，禁止自行批准或执行终端。
3. 在 `agent/created` 事件检查预设可选、已应用及写入会话的 id 均为 `blender-modeling`。在实际 Agent 上观察到六个 Blender 工具、`skill` 和 `read`。只登记一项同名 Skill，资源根目录与本轮打包目录一致。此检查本身不算模型读回。
4. 使用用户指定的 Fireworks 路由 `fireworks-nexus/deepseek-v4p1-flash-1214-ultrafast`（max）发送单次只读问题，要求加载入口并解释投影分册的例子。真实 `tool/ptc-dispatch` 显示先 `skill` 返回“眼前要解决什么”，再 `read` 读取 `references/foundation/projection-and-scale.md` 并返回“一把尺能量到哪里”。两次均无工具错误，最终回答包含例中的 160 与 80。没有用预读文本代替模型调用。

本地对照命令为 `node scripts/modeling-probes/host-surface-probe.mjs --native-report native-manual control`。它只处理本次临时目录的 `issued.json`、`observed.jsonl` 和原生 `.jsonl.zstd` 事件，输出匿名事实；不启动模型、不提交原始记录。复测时将 `native-manual`、`control` 换成新试验标识。此对照确认原生 CLI 可以读取知识。Web 与 Desktop 的独立 UI、用户决定来源及真实自动预载仍缺实证。
