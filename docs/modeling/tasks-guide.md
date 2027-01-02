# 建模任务只读视图：双端安装与打开说明（3.11）

关联[主变更任务 3.11](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)、[启用与回退](rollout-and-rollback.md)、[早期宿主探针](early-host-probes.md)与[内核调用说明](kernel-guide.md)。实现来源：[视图注册与挂载](../../src/surfaces/web/modeling-tasks.ts)、[只读客户端契约](../../src/modeling/web/host-read-transport-contract.ts)、[Host 只读传输](../../src/modeling/web/host-read-transport.ts)、[面板组件](../../src/modeling/web/view/component.ts)、[账本路径](../../src/modeling/tasks/ledger-path.ts)。

本文说明如何在 **DSH Web** 与 **DSH Desktop** 两端用同一打包插件打开右侧栏“建模任务”只读视图、用真实 `blender_op` 账本动作建树并更新，以及逐端留证与排错。**3.11 的正式验收必须分别在两端各自真实运行；只完成一端不算通过。** 离线集成夹具 `tests/integration/js/modeling/tasks-host-view.test.ts`（Host fixture）和早期的 1.3 探针记录都不能单独当作 3.11 双端真机证据；两端真实操作与只读传输断连恢复见第 7 节的 2026-12-31 同包记录。

## 1. 它是什么与只读边界

数据流（写入与读取严格分开）：

```text
真实建模会话（DSH Web / DSH Desktop）
  └─ blender_op（建模账本动作，Host-local，不占 Blender 写租约）
       └─ 追加事件 → <profile home>/modeling/tasks/ledger-<sha256>.db（权威 SQLite 账本）
            └─ Host 只读传输：connection.rpc `/dsh-blender-modeling`（仅 owner）
                 └─ 客户端 `lib/client.js`：右侧栏“建模任务”标签（`blender-modeling-tasks`）
```

- **页面只读。** 标签由公开右侧栏接口 `sidebarRightTabs.register` 注册，并挂在 `sidebar.right.pane.tab` 槽，标题“建模任务”，优先级 `extension`。面板只发 `status` / `open` / `snapshot` / `changes` 四个只读 RPC；渲染结果只有 `div` / `p` / `span` / `h2` / `h3` / `svg` / `path`，**没有任何按钮、输入框、表单或点击回调，也没有完成／重开／改验收等写控件**。
- **写入只走模型或受信调用。** 建树、分配、进度、证据、完成、重开、改验收都由 `blender_op` 的 8 个 `modeling_task_*` Host-local 动作完成；角色与范围由宿主注入的真实调用上下文判定，页面不提供写入口，也不直接读取账本文件或数据库。
- **授权与隔离。** 只接受宿主认定的 owner 主体；只读取当前 profile 下可见的主会话（子 Agent 会话、别的会话或已删除会话显示不可用）；能力令牌只在内存中，含 5 分钟有效期与 30 秒长轮询上限；返回中不含服务端绝对路径或密钥。
- **入口条件。** 客户端启动时先调用 `status`，只有返回 `enabled=true` 且 `panel=true` 才注册标签；未启用、未装好或版本不符时不挂载任何新入口。Host 侧只有在 `workflowSelectors(profile).taskTransport` 通过时才注册 `/dsh-blender-modeling`。
- **面板显示的状态。** 顶部阶段文案为 `只读 · 实时` / `正在加载…` / `暂不可用 · 正在重新连接…` / `暂不可用`；断开时保留上次成功快照并注明“最后成功”时间；恢复后重新授权并重新投影。节点状态为已完成／已过期／阻塞／待恢复／进行中／待处理；另显示目标、验收摘要、阻塞与原因、进度、证据归属与新鲜度、已重开与重开记录。空账本明确提示“当前会话还没有建模任务记录……”。
- **交付判定与阻断原因。** 快照带 `deliveryGate` 时，摘要区显示“交付门”状态（阻断／暂缓／已放行；已放行但未洁净会标注“未洁净”）、任务计数与已筛选的中文原因；任务节点带 `delivery` 时显示交付状态、判定与缺口（缺少规则、缺少覆盖、覆盖缺口及原因）。该结果明确标注为“上次真实核验记录”，**任务完成不等于最终交付通过**；离线或重连期间的历史快照只显示“上次记录”，并明确“离线快照：仅为上次真实核验记录，不代表当前放行”，不会借缓存或旧快照宣称当前可交付。旧版未携带 `deliveryGate`／`delivery` 字段的快照仍安全渲染且不显示交付门；原因码按白名单映射，未知代码、未受信字段与未列出的明细不回显。面板仍无任何写控件。

### 从一句需求开始（3.13 运维补充）

用户说“保留底座，做一盏能俯仰的台灯，交付可编辑工程”，主 Agent（main）即可建总卡，分别安排灯罩、支臂和装配净空。发现转轴需要独立复测，再在支臂下加子卡。只修灯罩口沿时一张卡就够了。按能单独检查的成果拆分，无需逐卡请用户批准。要改角度范围或交付格式，用户在原对话说明即可。

已启用本端试用时，**Web** 在浏览器中进入原主会话，**Desktop** 在原配置的桌面窗口中进入该端主会话，各自打开右侧栏的**建模任务**。先看顶部连接状态，再按父子层级看验收版本、进度、证据归属和重开原因。断连时以“最后成功”时间识别旧快照，重连后核对最新备注。两端各读本端 Host，页面不提供审批或编辑。隔离安装步骤见第 4、5 节，实测范围见第 7 节。

| 责任人 | 在 `blender_op` 中可做的事 | 操作前要核对的内容 |
| --- | --- | --- |
| main | `modeling_task_create` 创建根卡或指定 `parent_id` 加子卡，`modeling_task_assign` 指派给自己或有效直属 sub | `requirements` 写明目标、限制、交付物、验收办法、参数和预算。未知角度标待核，不虚设硬上限。`mandatory` 省略时为必需项 |
| main 和当前被指派的 sub | `modeling_task_read` 按 `task_id` 读卡，`modeling_task_progress` 说明进度、阻塞或待恢复，`modeling_task_evidence` 登记本卡证据 | sub 仅限明确指给自己的节点，不能凭父卡指派读写整棵树。身份由 Host 绑定，改派或委派失效后先停手。任务指派不授予 Blender 场景写权限 |
| 仅 main | `modeling_task_revise` 修订条件，`modeling_task_reopen` 重开，`modeling_task_complete` 受理本卡完成 | 即使只完成一个子卡也由 main 核对。除创建、读取外，操作均携带 `task_id` 与刚读到的 `acceptance_version`。更改做法可记进度，范围或验收改变才用完整 `requirements`、`source` 和 `reason` 递增版本，保留旧条件 |

### 看懂过期并完成一轮返工

1. **定位变化。** 假定先按验收 v1 检查过灯头净空，随后支臂从修订 4 变成 5。即使灯罩没改，包含支臂依赖的净空证据也要重新核对。main 读根卡，沿 `domain.task.state.unmet_children` 追到必需子项，查看 `stale_reasons` 和各条 `evidence` 的 `fresh`。旧完成事件留在历史里，`stale_done` 表示这次完成已不能用于当前汇总。
2. **按原因重开。** 净空标准未变，main 用当前版本和 `reason` 重开受影响的卡。若用户补充“全程 0° 至 35° 无碰撞”，按来源修订相应验收，重读新版本再继续。只测两个端点无法证明全程，须交代中段或连续扫掠的覆盖缺口。不要为保住旧结论而改松要求。
3. **补取并登记。** 重新核对实际工程中目标和依赖的身份、代次及修订，再按当前条件取证。使用受监督评估时，照[评估指南](evaluation-guide.md)将本卡本版本返回的证据原样登记，核对存档、摘要、规则版本、修订向量和覆盖。重开前的证据留作历史，不能重用旧 ID 或手填修订。无法取证时报告具体缺口。
4. **逐层复核。** main 用本卡新鲜、不重复且非空的 `evidence_ids` 申请完成，再读父卡。递归核对必需子项，单独检查整灯装配和父卡自己的证据，受影响的父卡也要补证。最后复读完成状态和重开历史。完成一张“记录当前几何”的卡仍可能伴随质量 `degraded`、交付 `blocked`。

| 读回或拒绝 | 下一步 |
| --- | --- |
| `modeling_task_stale` | 请求的验收版本已落后。重读本卡并核对变更来源，不把旧提交直接换号重发 |
| `modeling_evidence_missing` 或 `resource-unavailable` | 查受信存档、授权、规则及实际存盘。资源消失、被替换或无法重验时保留缺口，恢复可核对的版本后重新取证 |
| `modeling_task_blocked` | 从必需子项查起。缺授权等普通阻塞用 `state=blocked` 和 `note` 说明，原因消除后再报 `in_progress`。不要靠重复提交父卡消除阻塞 |
| `needs_recovery` | 立即停写受影响资源，保护其他人的改动，核对失败回执及最近可用副本。先查任务历史。受监督评估发现与本卡已登记证据匹配的内核故障时，账本会记录待恢复事件。不要重复上报同一故障。由[恢复提供方](../../src/modeling/tasks/recovery-provider.ts)逐项核对未解决事件，凭据齐全后 main 才能重开、复测和补证。手工报告、进程重启或仅修复工程都不能代替凭据。核验来源缺失时保留故障记录和工程副本，交由维护者处理 |

## 2. 版本与开关（两端独立）

| 项 | 要求 |
| --- | --- |
| 宿主 | DSH Web `0.4.0-alpha.2` 与 DSH Desktop `0.4.0-alpha.2`（Desktop 实测为 Electron `44.11.5`、Node `24.22.3`，官方标签 `dsh-v0.4.0-alpha.2` 固定提交 `22f5e5ba5fe4990824a6d5101e75d752763d9ac0`） |
| 插件 | 本仓库打包的 `dsh-blender-plugin-3.1.0-alpha.3.tgz`，两端必须使用**同一个**归档（记录 SHA-256） |
| Blender | 只读视图与 `modeling_task_*` 账本动作是 Host-local，不要求 Blender 连接或写租约；若同一会话还要做场景建模动作，另需 Blender `4.2.23` 与随包 addon（见[操作教程](../操作教程.md)） |
| 开关 | 默认关闭。该端插件配置 `modelingTrialVersion` 填入实际核对过的 `0.4.0-alpha.2` 可启用完整试用。只测试视图时可使用下方优先级更高的 `DSH_BLENDER_MODELING_ROLLOUT` 环境计划。 |

打开标签需要该端累计启用 `4.1`、`4.2`、`3.6`、`3.7`、`3.8`、`3.9`、`3.10`：`taskTransport` 需要前六项，`taskPanel`（即 `status.panel`）再加 `3.10`。只开 `4.1`、`4.2`、`3.6`、`3.7` 可让真实会话调用 `blender_op` 账本动作，但没有只读传输；缺任一前置或版本不精确时保持旧路径且不挂载标签。要同时使用 `blender-modeling` 预设与软规范，可另行追加 `2.1`、`2.2`、`2.3`、`2.8`、`2.9`。目标端互相独立，另一端的计划不会生效。

Web 进程示例（仅本次进程）：

```powershell
$env:DSH_BLENDER_MODELING_ROLLOUT = '{"web":{"version":"0.4.0-alpha.2","enable":["4.1","4.2","3.6","3.7","3.8","3.9","3.10"]}}'
```

Desktop 进程示例（仅本次进程）：

```powershell
$env:DSH_BLENDER_MODELING_ROLLOUT = '{"desktop":{"version":"0.4.0-alpha.2","enable":["4.1","4.2","3.6","3.7","3.8","3.9","3.10"]}}'
```

环境计划格式非法、混入其它版本或只为另一端配置时，本端试用保持关闭。用 `blender_session(action="help")` 核实 `profile`、`plan`、`source` 与 `actions`。任务只读页与模型均不能自行启用。只停用视图时，从环境计划中删去 `3.8`、`3.9`、`3.10`。完全回退时同时清空插件试用设置、移除环境变量并重启该端。详见[启用与回退](rollout-and-rollback.md)。

## 3. 准备同一打包插件（两端共用）

在仓库根目录执行。`npm pack --ignore-scripts` 不会触发 `prepack`，所以必须先自行构建：

```powershell
npm ci --legacy-peer-deps
npm run build
New-Item -ItemType Directory -Path <新的空目录> | Out-Null
npm pack --ignore-scripts --pack-destination <新的空目录>
Get-FileHash <新的空目录>/dsh-blender-plugin-3.1.0-alpha.3.tgz -Algorithm SHA256
```

- 产物是 `dsh-blender-plugin-3.1.0-alpha.3.tgz`，其中 `package.json` 的 `exports["./client"]` 指向 `lib/client.js`（含视图与只读调用），`dsh.bundle.patch` 指向 `cordis.patch.yml`。`lib/` 为构建产物，不要手改。
- 记录本次构建提交号与 tarball SHA-256；两端都用这一份归档解包/安装。归档摘要变化就必须重新开始该轮证据。
- 离线环境可在同一次命令前加 `$env:npm_config_offline='true'`，但需已有 `node_modules` 与 npm 缓存；离线安装 profile 时要保证运行时依赖 `@napi-rs/keyring` 可被解析（可从本仓库 `node_modules/@napi-rs/` 复制到插件的 `node_modules/@napi-rs/`，只复制依赖，不触碰系统凭据）。
- 包内不含用户配置、账户或凭据。不要把日常 DSH 的 `DSH_HOME`、用户数据目录或密钥环用于验证。
- Web 与 Desktop 分别使用独立的测试进程。按下文清除该进程继承的 `DSH_BLENDER_HOME` 和 `DSH_BLENDER_PROFILE`，让宿主提供当前端的名称。前一个变量会优先指定目录并关闭 profile 模式，后一个变量若指向另一端也会阻止只读视图注册。核对[目录解析](../../src/host/profile.ts)和[注册条件](../../src/plugin.ts)，确认实际账本位于本次隔离的 `profile_home`。目录不符时停止测试。

## 4. DSH Web：安装、打开与逐项确认

以下每一步只用**新建的隔离目录与干净 profile**；路径尽量短（Windows 下 `<profile home>/modeling/tasks/ledger-<64 位十六进制>.db` 的完整路径需留在 260 字符内）。

1. **准备隔离环境。** 新建一个空目录 `<root>`，在该 PowerShell 进程中只设置本次运行的环境变量（示例）：

   ```powershell
   $root = '<新的空绝对目录>'
   $env:DSH_BLENDER_HOME = $null
   $env:DSH_BLENDER_PROFILE = $null
   $env:DSH_HOME = "$root/dsh_home"
   $env:DSH_BLENDER_PROFILE_HOME = "$root/profile_home"
   $env:DSH_BLENDER_SHARED_HOME = "$root/shared_home"
   $env:DSH_BLENDER_WORKDIR = "$root/work"
   $env:TMP = $env:TEMP = $env:TMPDIR = "$root/tmp"
   New-Item -ItemType Directory -Force -Path $env:DSH_HOME,$env:DSH_BLENDER_PROFILE_HOME,$env:DSH_BLENDER_SHARED_HOME,$env:DSH_BLENDER_WORKDIR,$env:TMP | Out-Null
   ```

   如需空工作区与页面隔离，也可把 `HOME`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`XDG_*` 指到 `$root` 下的新目录。按 §2 设置 `DSH_BLENDER_MODELING_ROLLOUT`（`web` 目标）；若希望测试进程没有写权限，可另设 `DSH_PERMISSION_MODE=read-only`（仅传给本次测试进程）。

2. **把同一归档装进该 profile。** 按[操作教程](../操作教程.md) §1.2／§1.3 的受支持方式安装到上述隔离 profile：`dsh plugin --profile web add <tgz 路径>`（此时 `DSH_HOME` 已指向 `$root/dsh_home`），或离线把归档解包到 `$env:DSH_HOME/profiles/web/node_modules/dsh-blender-plugin`，并在该 profile 的 `package.json` 中登记 `dependencies`（`"dsh-blender-plugin": "file:<解包目录>"`）与 `dsh.profile.bundles`（追加 `"dsh-blender-plugin"`）。**不要**同时启用运行时注入与 bundle 装配，避免重复注册同名工具。

3. **启动本次 Web 进程。** 例如 `dsh --profile web --host 127.0.0.1 --port <空闲端口> --no-open`，在你自己新开的浏览器窗口打开输出地址（不要操作你已有的浏览器窗口或日常 profile）。等待插件加载完成。

4. **连接本机 Host 并新建建模会话。** 在新建的专用浏览器页面，由 owner 本人用本次启动的官方链接连接。若已打开根地址，可在“连接到此 Host”页粘贴该链接并点“继续”。不要把链接、令牌或 Cookie 发送到聊天、日志或提交中。此处确认的是本机访问权，使用本地模型网关时可保持 DeepSeek 账号未登录。新建会话并选择带 Blender 工具的建模预设（已启用 `2.1` 时选 `blender-modeling`，否则可用 `blender-all`）。

5. **经真实 `blender_op` 建树并更新。** 在**该真实会话**里调用账本动作（可以由模型经 PTC 发起，也可以由隔离测试扩展在该会话内通过宿主 `tools.execute` 的 PTC 发起而不产生推理；回执必须来自本端真实 Host）。调用形状与实测一致，账本动作不需要 Blender 会话：

   ```js
   const created = await tools.blender_op({ action: 'plan', op: 'modeling_task_create', modeling: {
     requirements: { goal: '只读视图验证根任务', constraints: '保持水密', delivery: '可编辑交付', acceptance: '水密闭合', parameters: '单位毫米', budgets: [] },
   } })
   const rootId = created.domain.task.id
   const child = await tools.blender_op({ action: 'plan', op: 'modeling_task_create', modeling: {
     parent_id: rootId,
     requirements: { goal: '车壳子任务', constraints: '保持水密', delivery: '可编辑交付', acceptance: '曲面平顺', parameters: '单位毫米', budgets: [] },
   } })
   const childId = child.domain.task.id
   await tools.blender_op({ action: 'plan', op: 'modeling_task_progress', modeling: {
     task_id: childId, acceptance_version: 1, state: 'in_progress', note: '子任务推进：车壳初始化',
   } })
   ```

   保留每次 `blender_op` 回执（`ok`、`op`、`domain.task.id`、进度记录）；确认该会话的账本文件已在当前 profile home 下生成：`$env:DSH_BLENDER_PROFILE_HOME/modeling/tasks/ledger-<64 位十六进制>.db`。

6. **打开只读视图并核对。** 在右侧栏（引导页或标签栏）打开 **建模任务**。确认：
   - 顶部显示 `只读 · 实时`，树中可见根任务与子任务标题、目标、验收摘要（如“验收 v1 · 用户要求 · 水密闭合”）、子任务“进行中”与进度“子任务推进：车壳初始化”；重开过的节点与“重开记录”也会列出。
   - 页面显示与本端查询一致：用另一条 owner 查询（同一 `/dsh-blender-modeling` 的 `open`，或本端账本只读投影）核对标题、状态、进度备注与节点层级相同；两端账本可各不相同，不要求同步。
   - **没有任何写控件**：标签内没有按钮、输入框、表单、完成／重开／改验收入口，也没有点击回调。
   - 见 §6 完成断开与恢复的观察。

7. **留证。** 保存该端浏览器页面截图（需能看清“建模任务”标签、`只读 · 实时` 与任务树）、本次 Host 日志与账本路径（只写哈希或脱敏别名），以及第 5 步的真实 `blender_op` 回执摘要。

## 5. DSH Desktop：安装、打开与逐项确认

Desktop 端同样使用**全新的隔离 profile、独立 userData 与独立 `DSH_HOME`**，不打开、不最小化、不接管也不退出日常窗口。Windows 发行版 `0.4.0-alpha.2` 按 `userData` 区分单实例锁，所以必须带独立 `--user-data-dir` 启动第二个实例。

1. **准备隔离目录并登记插件 bundle。** 新建 `<root>`（用短路径），创建 `<root>/dsh_home`、`<root>/userdata`、`<root>/dsh_home/profiles/desktop/node_modules` 与临时目录。将同一归档解包到 `<root>/dsh_home/profiles/desktop/node_modules/dsh-blender-plugin`（保留运行时依赖 `@napi-rs/keyring`），并在 `<root>/dsh_home/profiles/desktop/package.json` 中登记（结构同官方 profile 初始化器；已有该 profile 时只增量加入，不覆盖其他内容）：

   ```json
   {
     "name": "dsh-profile-desktop",
     "private": true,
     "dependencies": { "dsh-blender-plugin": "file:<解包目录绝对路径>" },
     "dsh": {
       "profile": {
         "bundles": [
           "@deepseek-ai/dsh-base",
           "@deepseek-ai/dsh-web-app",
           "@deepseek-ai/dsh-desktop-host",
           "dsh-blender-plugin"
         ]
       }
     }
   }
   ```

   同时写 `<root>/dsh_home/profiles/desktop/cordis.patch.yml`（仅本隔离目录的本地配置，例如让 webserver 绑定 `127.0.0.1` 随机端口、插件 `autoStart: false`）。也可先用新目录启动一次官方 Desktop 让初始化器生成 profile，再通过 Plugins 页面安装 bundle；两条路径都必须记录实际使用的包摘要。

2. **启动隔离的可见窗口。** 用同版官方 Desktop 可执行文件（核实签名与版本 `0.4.0-alpha.2`；官方安装器 SHA-256 实测为 `3DA817331EDE4360702E6C382958AF70316560E36B35FF4D9236616E731F3043`）带独立用户数据目录启动，并在该进程环境中设置：

   ```powershell
   $env:DSH_BLENDER_HOME = $null
   $env:DSH_BLENDER_PROFILE = $null
   $env:DSH_HOME = "$root/dsh_home"
   $env:DSH_BLENDER_PROFILE_HOME = "$root/profile_home"
   $env:DSH_BLENDER_SHARED_HOME = "$root/shared_home"
   $env:DSH_BLENDER_WORKDIR = "$root/work"
   $env:TMP = $env:TEMP = $env:TMPDIR = "$root/tmp"
   $env:DSH_BLENDER_MODELING_ROLLOUT = '{"desktop":{"version":"0.4.0-alpha.2","enable":["4.1","4.2","3.6","3.7","3.8","3.9","3.10"]}}'
   # 可选：$env:DSH_PERMISSION_MODE = 'read-only'
   Start-Process -FilePath '<官方 Desktop 可执行文件>' -ArgumentList '--user-data-dir=<root>/userdata'
   ```

   不要给日常窗口加参数、不要共用日常的 `DSH_HOME` 或 userData；不要触碰系统凭据存储或密钥环。若欢迎页提供“添加 API Key”，可进入后选择“稍后配置”，直接打开工作区。此操作无需填写密钥或登录 DeepSeek 账号。如果所选功能另需本人验证，请由本人完成。

3. **新建建模会话并调用账本动作。** 进入工作区后在该隔离实例新建会话，选择带 Blender 工具的建模预设；按 §4 第 5 步同样的 `blender_op` 调用（`modeling_task_create` 建根与子任务、`modeling_task_progress` 更新）在**本端**真实会话中建树并更新。Desktop 与 Web 各自写入自己的账本文件，不共享、不同步。

4. **打开右侧栏“建模任务”并核对。** 在隔离窗口的右侧栏打开 **建模任务** 标签；按 §4 第 6 步核对 `只读 · 实时`、真实树／状态／进度、与本端查询一致、无写控件。Desktop 的公开入口与 Web 相同：`sidebarRightTabs.register` + `sidebar.right.pane.tab`，查询走 `connection.rpc` 的 `/dsh-blender-modeling`；1.3 的可见窗口最小只读探针已经证实这条公开入口可用（结论 (a)，见[早期宿主探针](early-host-probes.md)），本次正式插件可见链路的日志与结果见第 7 节。

5. **留证。** 保存该端版本记录（Desktop、Electron／Node 版本、插件归档 SHA-256、开关计划）、可见窗口截图（能看清右侧栏标签与任务树）、Host 日志与账本路径脱敏摘要、真实 `blender_op` 回执与恢复观察。

## 6. 断开与恢复的观察（两端相同）

1. 在面板显示 `只读 · 实时` 且能看到真实任务树后，让本次测试的 Host／插件只读传输不可用（例如停止本次自启的 Host 进程，或使 `/dsh-blender-modeling` 的 RPC 传输断开）。页面不应再显示“实时成功”。
2. 预期面板出现 `暂不可用`（重连期间为 `暂不可用 · 正在重新连接…`），并附“最后成功”快照时间，或保留最后一次成功快照；此时**不要**把旧快照当作实时状态，旧快照也不能显示为成功。
3. 期间可以通过真实 `blender_op` 继续更新账本（新进度备注），以区分“旧快照”和“恢复后的重新投影”。
4. 恢复 Host／插件后端。面板会自动重新 `open`（重新授权）并重新拉取权威账本；预期回到 `只读 · 实时`，并显示恢复期间写入的新状态。如果宿主页面连接本身中断，恢复后端后重新加载页面并重新打开标签，应看到最新账本。
5. 记录断开与恢复两次截图／日志及对应账本游标或备注。离线 Host fixture 测试 `tasks-host-view.test.ts` 已覆盖同一状态机的断连与恢复，但不能代替两端真机观察。

## 7. 逐端报告与证据边界

3.11 的报告按端分别记录下列字段（不得只写一端，也不得把离线夹具或既有 Web 探针记为本次双端）：

| 字段 | 要求 |
| --- | --- |
| 端与版本 | `web` 或 `desktop`；DSH 版本（Desktop 另记 Electron／Node）；插件归档 SHA-256；`DSH_BLENDER_MODELING_ROLLOUT` 计划；`DSH_PERMISSION_MODE`（若设置） |
| 隔离与来源 | 新 profile、userData、`DSH_HOME`、临时目录、回环端口均为本次新建；同一打包插件安装成功 |
| 真实会话链 | 真实建模会话中经 `blender_op` 建树并更新；给出脱敏的 `modeling_task_create`／`modeling_task_progress` 回执与账本文件（仅哈希或别名） |
| 页面与查询一致 | 可见页面（截图或可复核日志）显示本端权威账本状态，并与本端 owner 查询一致；两端各自记录，不要求内容相同 |
| 只读与断连 | 页面无写控件；后端断开显示不可用／最后成功，恢复后重新投影到最新状态 |
| 结论 | 各自 `pass`／`fail`／`degraded`（`degraded` 不是通过）；附截图／日志与命令；任何一端缺失则整体未通过 |

**证据边界。** `tests/integration/js/modeling/tasks-host-view.test.ts` 使用隔离 Host 夹具，另有[早期宿主探针](early-host-probes.md)记录了 1.3 的最小只读入口。下表仅使用本轮两端的实际页面和对应宿主事件。开发者须按第 4–6 节核对双端真机记录后再更新任务状态，不用夹具或单端结果代替。

### 2026-12-31 同包可见面板与只读通道恢复（3.11）

归档来自 `e8d0d69afdb6a3fc193edb5c875f6616082261ab`，版本 `3.1.0-alpha.3`，SHA-256 `1fd67495b636b27f7b119ff414f4e373aec649f222aa6d01f5ba9f71cac97ba7`。Web 和 Desktop 分别解包到本次新建的专用 profile，独立 `DSH_HOME`、临时目录和本机回环端口，Desktop 另有独立 `userData`。两个安装目录的插件与 21 个运行依赖一致，客户端 SHA-256 `2c9c3e44ef14374e9678f49b50e6b29571f1a8d7477c1b6cb2e06d70e5ba447e`。

两端 DSH 均为 `0.4.0-alpha.2`，Electron `44.11.5`、Node `24.22.3`。权限为 `read-only`，按端启用 `2.1/2.2/2.3/2.8/2.9/4.1/4.2/3.6/3.7/3.8/3.9/3.10`。主会话预设 `blender-modeling`，模型选择为 Magpie 的 `qoder/dfmodel`、`max`。测试扩展禁止推理，在本端真实主会话按 `run_code` 分发一次 `skill`、五次 `read` 和十三次 `blender_op`。账本操作包括两次 `modeling_task_create`、三次 `modeling_task_progress` 和八次 `modeling_task_read`。每次均有内外回执和单次分发。测试未调用模型，不属于正式回放。

| 本端观察 | DSH Web | DSH Desktop |
| --- | --- | --- |
| 专用会话和账本文件名摘要前缀 | `WF38-mq02r-web`，`6709ca0a3dbf433f` | `WF38-mq02-desktop`，`22749f889ae526ea` |
| 打开 | 本人完成本机 Host 连接，在侧栏选新工作区和同名会话，打开右侧栏“建模任务” | 原生欢迎页选择“添加 API Key”及“稍后配置”，在对应会话右侧栏打开“建模任务” |
| 实时 | 15:47:49 显示备注 01，15:48:13 更新为 02 | 15:23:52 显示备注 01，15:24:08 更新为 02 |
| 只读通道停用 | “暂不可用”，保留 15:48:13 的备注 02 和上次阻断记录 | “暂不可用”，保留 15:24:08 的备注 02 和上次阻断记录 |
| 通道恢复 | 15:48:59 自动显示备注 03 | 15:25:07 自动显示备注 03 |
| 可见日志 SHA-256 | `1fd1021834112d3ba7ee51f5d9f658498f507086a950d06c2ddc8199bbac565a` | `eed0a77b0a22ea1483f659c8a2f4a2c894a774b6a0ec9581ce40fe59eb9acdc4` |
| 本项结论 | `pass`，四次实页 DOM 核对，写控件为零 | `pass`，四次实际窗口 UI Automation 核对，面板仅显示文本 |

两端分别显示父卡“车壳验收”、子卡“车壳子任务”，对应验收为“水密闭合”“曲面平顺”，子卡进行中，父卡待处理，放行 0、阻断 2。初始为“01 车壳子任务已建立”，在线更新为“02 正在核对车壳轮廓”。仅停用本端 `3.9` 读取通道，账本经正式动作写入“03 断开期间新增轮廓复核项”。通道恢复后，页面无需刷新即显示第三条备注，未再写进度。两端记录的根卡、子卡、会话和账本独立。汇总日志 SHA-256 `36df0f579f4808d98b3db782932a2cc918f3b0bacee39bb1a735fc181e330f79`。`node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/tasks-host-view.test.ts` 退出 0，2 项通过。

**保留未完成尝试。** Desktop 首个测试控制模块未加载守卫，工具调用前停止。Web 首次建树后本机服务中断，退出文件为空，原因未明。恢复同一专用 Web 配置后旧树可见，旧聊天历史另报 PTC 分发事件不在开放回合内。使用同包、同一已授权浏览器与全新主会话，从头完成 Web 四阶段。此前的中止记录未计入本次通过。此处核实只读投影与传输恢复，未证明 3.12 正式上下文交接或 9.2 真实场景过期与重开的可见全流程。下列旧批次结论仅指各自当时的测量。

### 2026-12-29 双端真实工具记录

使用 DSH `0.4.0-alpha.2` 和 Blender `4.2.23` 的独立空白测试工程。两端加载相同插件归档，构建提交为 `e62c14ea76eed37b76ca8a29bfb592571c2021f7`，包 SHA-256 为 `b8c0daea87e2931f51027ef923297dc490693a2998e2185fb663bb0299461d97`。每端均由真实主 Agent 进入一次 PTC 控制回合，单次 `doctor` 为 `ok`，未调用模型。仅基体创建和收养使用了一次 `blender_py`。

| 观测项 | Web | Desktop |
| --- | --- | --- |
| 几何节点 | 45 次调用，11 种动作 | 45 次调用，11 种动作 |
| 同一节点树的两个实例控制值 | 2.5 与 5 | 2.5 与 5 |
| 任务和评估联测 | 19 次调用，4 次独立评估 | 19 次调用，4 次独立评估 |
| 修改后复查 | 修订 3 → 4，父卡被拒绝 | 修订 3 → 4，父卡被拒绝 |
| 主会话重开、重验 | 父子卡各留两条证据 | 父子卡各留两条证据 |
| 最终质量与交付 | `degraded`，`blocked` | `degraded`，`blocked` |

两项任务的验收条件仅要求记录当前求值几何。旧证据过期后，完成父任务返回 `modeling_task_blocked`。重新登记新观察后可以完成相应记录任务。完整评估缺失的覆盖仍阻止最终交付。详情见[评估指南](evaluation-guide.md)。

Web 和 Desktop 的原始联测摘要由本机保管，SHA-256 分别为 `51b7be8a5b41b3222369824590133d5b27eb5f86782faaa31fb4d5ceb7c13a61` 和 `9c5acf51c4f39849a66efdedb6d3f84f0c845815436c34d7ec0971b0e339fd31`。发布材料不含原始会话标识。上述记录验证真实 Host 的工具、内核与账本。Desktop 可见页面在干净 profile 需要本人登录，两个页面的同包只读、断连与恢复仍待单独确认。

### 2026-12-29 原生重编译包的独立复测

以下记录对应 `f488b89` 编译包，SHA-256 为 `11d3f0777fb934ceba54aefe3d91a76bec8754fc18ba90c40d23de572d096a6b`。宿主版本为 `0.4.0-alpha.2`，使用本次测试专用目录和回环端口。可见侧栏、进程恢复与评估联测分别取证。关于同包的正式操作、几何预算与四次取景，参见[双端车壳任务报告](golden-task-report.md)。

- **Web 可见侧栏（3.11）**。本人登录隔离 Web Host 后，在 `PanelReview` 打开主会话的“建模任务”。该端按 `read-only` 模式启用 `2.1/2.2/2.3/2.8/2.9/4.1/4.2/3.6/3.7/3.8/3.9/3.10`。核对客户端来自实装包，根任务和子任务由 11 次正式 PTC `blender_op` 调用创建、更新并回读，未调用模型。初始游标 2，更新为 3。只读通道停用期间账本推进至 4，页面仍显示游标 3 对应的历史进度及“暂不可用”“离线快照”，明确提示不代表当前放行。恢复通道后，页面自动重读游标 5 对应的“恢复后已重读证据”，回到“只读 · 实时”。四次观察均无写控件，实时状态下放行 0、阻断 2。此项验证只读传输失联与恢复。早期另一个包的空白会话强制重启曾报 `SessionPersistenceCorruptionError`，该尝试保留为失败。
- **Desktop 可见侧栏（3.11）**。下述进程级测试未观察桌面窗口，不能据此判定可见侧栏通过。
- **独立进程重启（3.12）**。Web 与官方 `DesktopHostProcess` 两端分别通过 `agents.create` 建立测试会话，在受控回合登记真实 Blender 评估和未完成节点。资源修订从 1 变为 2 后，已完成子任务转为过期，父任务被拒。各自重启宿主并经 `agents.resume` 读取，进程标识已变化，同端会话、根任务、已完成及未完成子节点、账本路径和事件历史保持一致。两次测试均为零推理，未据此认定已完成官方上下文压缩。
- **证据新鲜度与重开（9.2）**。两端各取 5 份只读 RPC 快照，逐一核对完成、过期、重开补证、再次汇总和未保存资源消失的状态。每端 13 条事件连续，拒绝时账本未改写。实际质量仍为 `degraded`，交付仍为 `blocked`。参数及当时的回执长度限制见[评估指南](evaluation-guide.md)。

### 修复包 `aabf88e` 的逐端结论

2026-12-29，同包 SHA-256 `5536dc67d5625cae4fbc40f2d93e392c921a57800fa1cf462f717f09fe016570`。Web 仍使用上述测试专用登录环境，另建隔离的插件数据目录、工作区与账本。Desktop Host 使用 Electron `44.11.5`、Node `24.22.3`。两端均为 DSH `0.4.0-alpha.2`。

| 项目 | Web | Desktop |
| --- | --- | --- |
| 3.11 真实可见侧栏 | 11 次 PTC 正式调用，4 次页面观察均无写控件。游标 2、3 实时，断连时账本为 4 且页面标明历史快照，恢复后自动重读 5 | 已测官方 Host 只读查询，专用窗口尚未完成可见验收 |
| 3.12 独立进程重启 | 两阶段共 0 次模型调用，同一组 3 个任务与 8 条历史事件一致 | 两阶段共 0 次模型调用，同一组 3 个任务与 8 条历史事件一致 |
| 9.2 真实评估与重开 | 16 项检查通过，旧证过期，父卡拒绝，重验后可以完成记录 | 16 项检查通过，旧证过期，父卡拒绝，重验后可以完成记录 |

两端重启复测均确认宿主进程变更而会话身份相同，修订 1 → 2 后已完成任务继续显示过期。重启脱敏核对源的 SHA-256 为 Web `55efd5249b380d0d307918c9b5f4e6dcc9e1e3af3591bd937caf7b92cd4778e0`、Desktop `106d78a21f0210564fac07f89204d851e1415adc9f07bb6ca48348b70432b8d1`。

**官方上下文压缩仍未验收。** 独立的 `f488b89` 压缩试验中，宿主附加的上下文含本机目录。Web 在转发前被本地检查拦截 5 次，Desktop 只做零推理预演。两端各向模型服务发送 0 次，均未取得官方摘要。修复包仅复测无推理进程恢复。故 3.11 与 3.12 保持未完成。评估和任务记录的区别见[真实倒角复测](evaluation-guide.md#61-受监督建模整条回执的修复复测)。

### 2026-12-31 新会话压缩与进程重启复测

此次另建 Web 和 Desktop 两套独立配置，使用 `ecd3d7bf` 的 Alpha 3 包、DSH `0.4.0-alpha.2` 和 Blender `4.2.23`。测试程序只创建非私有样例历史。两端分别通过官方命令注册表调用 `/compact`。宿主附加的上下文带有本机目录等信息，隐私检查在模型适配器调用前各拦截一次。两端均有启动和失败结束事件，转发与正式摘要均为 0。没有用程序答复生成摘要。

| 独立目标 | 原场景与重启后的复核 | 脱敏复核记录 SHA-256 |
| --- | --- | --- |
| Web | 主机进程已变，会话与 9 条历史一致。1 项未完，1 项旧完成已过期 | `55832cfc8df94921f3ac3dfdbaab90d1c06d5c91e94766f86373bff5531c59d2` |
| Desktop 后台宿主 | 主机进程已变，会话与 9 条历史一致。1 项未完，1 项旧完成已过期 | `ba1441bbc62169478e7de8b8b577ce05fb311ca3048d679a82c52d8657747f99` |

两个工厂场景中都由正式动作把同一方块从修订 1 改到 2，求值面由 6 变为 26。旧证据不能再次完成子卡，父卡受阻。关闭工厂前已核对过期状态，重启后按原根卡读回，未把未存盘的几何当作已恢复。此次证据支持进程恢复，仍缺真实摘要交接和可见客户端复核。

## 8. 排错

| 现象 | 检查与处理 |
| --- | --- |
| 右侧栏没有“建模任务”标签 | 确认 `DSH_BLENDER_MODELING_ROLLOUT` 是在**实际运行的宿主进程**里设置、`version` 精确为 `0.4.0-alpha.2`、该端 `enable` 同时含 `4.1`、`4.2`、`3.6`、`3.7`、`3.8`、`3.9`、`3.10`；确认插件已按 bundle 装入该干净 profile（`lib/client.js` 在包内）并在安装／改开关后重启该端进程；不要把另一端的计划写给本端；不要同时用运行时注入与 bundle。 |
| 面板显示“暂不可用” | 说明只读传输、owner 授权或会话可见性失效；看“最后成功”时间判断是否为旧快照。恢复 Host／插件后端后等待自动重连，或重新加载页面并重开标签。持续不可用时检查插件是否仍在运行、会话是否仍是本 profile 的可见主会话。 |
| 面板提示“当前会话还没有建模任务记录” | 该会话账本尚无事件。经 `blender_op` 调用 `modeling_task_create` 后再看；不要在子 Agent 会话打开视图（子会话不可见，应使用主会话）。 |
| `open`／`snapshot` 返回 `forbidden`／`session_unavailable`／`task_unavailable`／`disabled` | 需 owner 主体、本 profile 可见主会话与存在的任务；`disabled` 表示缺少切片或版本精确匹配失败。视图对所有拒绝只显示不可用，不泄露路径或其它会话内容；检查本端开关与调用方。 |
| 账本文件找不到 | 位于当前 profile home 的 `modeling/tasks/` 下，文件名只由 profile 与根会话 ID 的 SHA-256 决定；先确认 `DSH_BLENDER_PROFILE_HOME`／`DSH_BLENDER_HOME` 实际生效值（见[配置参考](../配置参考.md) §2.2），不要在 profile 之间搬用。 |
| Windows 路径过长或 SQLite 打不开 | 缩短隔离根路径与运行标识，使 `<profile home>/modeling/tasks/ledger-<64 位>.db` 完整路径保持在 260 字符内。 |

## 9. 持久、备份与限制

- 账本是按 profile 与根会话隔离的追加事件 SQLite 文件，位于 `<profile home>/modeling/tasks/ledger-<sha256>.db`；页面显示的 done／stale_done／blocked／needs_recovery 由账本事件与资源修订派生，不以当前状态覆盖历史。
- **备份时先固定恢复点。** 记下本端 profile、原主会话、根卡与当前子卡标识、最近进度或游标、未完成项和对应工程版本。先另存可编辑 `.blend`，一并保护外部依赖和可留存的证据原件。未存盘的部分要单列。账本只保存事件与引用。
- **停写后整目录复制。** 由维护者正常关闭使用该 profile 的宿主与写入方，确认已退出，按[配置参考](../配置参考.md) §2.2 定位私有 home。将 `modeling/tasks/` 完整复制到受限的新备份目录，包括仍存在的 `-wal`、`-shm` 等伴随文件。核对清单、大小与摘要，保留原件。不要只拷活动数据库、混入别次日志或把整个 profile 发给他人。
- **先在隔离副本恢复。** 按第 3 节核对恢复进程的有效目录，确保同一 profile 和原主会话的宿主记录仍可用，停写并另存现状，再把同一批备份作为完整的 `modeling/tasks/` 目录放入空的恢复位置。保持原文件名和归属，避免覆盖同目录其他会话的较新历史。仅有账本不能重建宿主已删除的会话。打不开、版本不兼容或历史对不上时停下，保留两份副本和脱敏错误，交由维护者排查，不手改数据库。
- **恢复后先读再写。** 用原主会话重连，核对根卡、当前节点、指派、验收版本、最近备注与历史是否对应备份时点。正常重启或上下文交接也先做这一步，无需先覆盖目录。另开对应工程副本，核对依赖、权限和证据新鲜度，按上文补证。明确列出备份以后尚未找回的变更。两端分别验证，不承诺跨机同步。
- 资源未保存到 Blender 场景时，不保证资源戳仍可核对；证据新鲜度与完成由账本与受信提供方判定，页面只显示，不会替用户完成或重开。
- 只读视图不提供写操作、通用任务管理或旧时间线改动；手动验证不启动 Blender／GPU、不联网、不消耗模型额度。
- 安全边界：只使用本次新建的隔离 profile、userData 与临时目录；不打开日常 DSH、Blender、账户或系统密钥；只停止自己启动的进程；不改共享目录与历史证据；不改宿主；不伪造身份或绕过登录。需要登录或其它真人操作时，在此停住并明确记录需要用户完成的动作。
