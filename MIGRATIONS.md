# MIGRATIONS —— 从旧版本迁到 v3.1

> **当前版本（2026-12-29）**：插件 **v3.1.0-alpha.3** · **6 个模型工具** · plan catalog **37 family / 246 op** ·
> addon command **25**（+ping = 26 wire）· addon **v2.2.0**（protocol **13**）· Gateway `127.0.0.1:29877` · addon 主动连接 Gateway（无入站监听）。
> **旧 `MCP for Blender` 自 v2.3 起不再支持**；v3.0 是工程重构 + addon 安装方式 breaking，按下文 §0/§1 迁。

## Alpha 3 试用包

从 Alpha 2.1 试用本版本时，建议保留现有配置和工程副本，在独立配置中安装 `dsh-blender-plugin-3.1.0-alpha.3.tgz` 与随包 Bridge `2.2.0`。新会话先确认 `blender_session(action="doctor")` 返回 `kind=ok`。新版建模预设及动作按[试用指南](docs/modeling/user-guide.md)启用。依赖 R54 独立检查脚本的工程应保留原环境，本包未携带该批脚本。

## 0.0 addon 2.1.0 → 2.1.1（3.1.0-alpha.2）

从 3.1.0-alpha.2 起握手要求 addon **>= 2.1.1**；2.1.0 仍会连接但以
`unsupported_addon_version` 被拒绝（`upgrade_required: true`）。在 Blender 4.2 的
Extensions 里移除旧的 `dsh_blender_bridge.zip`，安装本仓 `blender/addon/dsh_blender_bridge.zip`（2.1.1），
重启 Blender 后重新连接；`blender_inspect(command="get_addon_info")` 应显示 `[2,1,1]` / protocol 13。

### 0.0b 旧配置一次性迁移到 profile home（3.2）

3.2 起每个 DSH profile 使用独立的 profile 私有 home（`DSH_BLENDER_PROFILE_HOME` 或 `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>`），共享 runtime/vision 资产位于共享 root（`DSH_BLENDER_SHARED_HOME` 或 `$DSH_HOME/dsh-blender`，默认端口 **29877**）。

- 升级后每个尚未迁移的 profile 首次启动时，会在 profile 单写者锁内、解析有效端口之前执行一次旧配置迁移：只读读取旧用户配置 `~/.dsh/dsh-blender.config.json` 与旧共享 home 配置 `$DSH_HOME/dsh-blender/dsh-blender.config.json`，把已识别的非**端口/监听键**设置合并进当前 profile 的 `dsh-blender.config.json`（旧共享覆盖旧用户同键，已有 profile 键不覆盖）。
- `gatewayPort`/`httpPort`/`workerPort`/`addonHost`/`addonPort` 等**端口/监听键不迁移**，旧配置迁移不会改变当前默认 29877 或 profile 已写的端口；未知/非法键也不迁移并记录在 marker 中。
- 成功后写入 `<profile home>/.dsh-blender-config-migration.json`（`{version:1,completedAt,sources,ignoredPortKeys,ignoredKeys}`）即标记完成；**旧文件不被改写**，迁移后不再读取旧配置层，后续修改或删除旧文件不会影响已迁移 profile，也不会再次迁移（每个 profile 只 seed 一次）。
- 迁移失败不回退旧配置层，不写完成标记；`doctor` 的 home/migration 视图报告 legacy 路径、可重试状态与 ignored keys，下次同一 profile 启动可重试。显式 `DSH_BLENDER_HOME` 与无 profile 的 legacy 回退不执行迁移、不取 profile 锁，也不读取旧配置。
- 旧共享 home 的旧 `queue`/`jobs`/`config`/`state`/`logs` 与旧 `vision/runtime.json` 保留为只读遗留来源，不删除、不覆盖、不复制到多个 profile；默认共享 root 与旧共享根重合时，共享视觉模型/venv/cache 继续保留并可按共享资产规则复用。
- 旧默认端口若在升级前被显式写在 host 或 addon 侧，仍须把两侧同时改为 **29877** 或同一自定义端口并重启 host/重新 Connect（默认值已迁移，不会静默接受两侧不一致）。

### 0.0c 工具契约与 queued headless 现行约定

- 当前 `blender_py(file=…)` 走 `K.paths.run(path)`；路径辅助函数是 `K.paths.win_path` / `K.paths.wsl_path` / `K.paths.blend_path` / `K.paths.out_dir`。下文 CHANGELOG 或旧版本迁移记录里出现的 `K.run` / `K.win_path` 等顶层写法仅描述当时版本，不应当在新脚本中调用；当前内核也不会复活这些旧别名。
- `blender_run(action="submit", kind="headless", …)` 不再经过简化的第二套 headless 拼装，而是与同步 `/headless` 共用 `runtime/execution/headless/**`。迁移后的脚本若依赖旧 executors 的隐式行为（例如只拼 Blender CLI、忽略 `workdir` / `env` / `args` / `expect` / `shots` / `hard_exit` / `gpu` / `run_id`），现在会真实生效：空跑 `expect` 会得到 `script_error`，`hard_exit` 默认 true，`gpu=false` 可关闭 GPU 前导。
- 调用面仍是六个模型工具；`blender_op` 的可用算子名以生成 enum / catalog 的公开前缀名为准（例如 `audit_mesh`、`material_build`、`gate_run`），子动作 `loop` / `opt` / `preset` 只接受各自的词表，旧的无前缀名字不再被猜成合法算子。
- `preset` 的 `data` 可用对象或等价 JSON 字符串；`tune` 的 `args` 接受对象或等价 JSON 字符串；声明式渲染 `camera` 接受 `true` 或相机名；附件输出是真正的 `AttachmentRef` 对象（`attachmentId` / `mediaType` / `bytes` / `width` / `height`，可选 `name`），不是裸字符串。

### 0.0d Tripo host 模块（host-owned BYOK）

- 新增 Tripo host 模块（`runtime/tripo/`）是 Gateway 内部装配的 BYOK 路径，**不是** v3.0 移除的旧 Tripo 通道的恢复：旧 `get_tripo_status` / `create_tripo_job` / `poll_tripo_job_status` / `import_generated_asset_tripo` 与 N 面板开关仍然不存在，也不新增模型工具、addon 命令、HTTP 路由或连接 UI（6 tools / 36 families / 239 ops / 29 路由保持不变）。
- 现有配置无需迁移：模块从 `TRIPO_API_KEY` + `TRIPO_REGION`（`ov`/`cn`，必须成对）读取只读且优先的环境连接；`connect` 保存的连接写入当前 profile 对应的 OS keyring（service `dsh-blender.tripo`，每个 profile 一条，payload version 1 白名单，不写明文文件）。不设置环境变量时 `catalog()` 仍可离线使用，其它认证调用返回 `tripo_not_connected`。
- `cn` 区域仅由 schema/代码接受，本机未做在线实机验证；旧 v3.0 的 Tripo 命令迁移提示保持不变。模块配置、错误码、重试/对账默认值、上传矩阵、mask 会话与生命周期细节见 `docs/配置参考.md` §13。

## 0. 3.1 连接模型与端口迁移

> 3.1 起唯一入站端口是 Gateway `127.0.0.1:29877`；addon 改为主动连接 Gateway，**不再监听 9876**。
> 升级/替换 addon 后必须重启 Blender：addon 没有热重载，旧 3.0.x addon 的 9876 listener 不会自动释放。
> 历史说明：3.0.x 的后端 9877 与 3.1 的旧默认 39877 已退役；旧配置若显式保留旧端口，需把 host 与 addon 两侧同时改为 29877 或同一自定义端口，然后重启 host 并让 Blender 重新 Connect。
> 旧 `MCP for Blender` 仍不受支持；它可能继续监听 9876，但不要与本 addon 同时启用。

## 0.1 最短路径（任何旧版 → v3.0.0）

1. 更新 DSH 插件包到 **v3.0.0**：`dsh plugin --profile <profile> add dsh-blender-plugin@3.0.0` → **重启 DSH**；旧「Blender 视口」tab / 点击进消息在 v2.3 已删除，这是预期。
2. Blender 里停用并移除旧 addon（含旧的单文件 `dsh_blender_bridge.py`）→ 安装本仓 `extension/dsh_blender_bridge.zip`（**v2.1.0**）→ 启用 → N → Connect。
3. `blender_inspect(command="get_addon_info")` → `addon_version=[2,1,0]`、`protocol=13`；
   GUI 路线 `curl http://127.0.0.1:29877/doctor` → `kind=ok`（纯无头路线用 `blender_run(action="submit", kind="headless", …)` + `wait`/`collect` 取产物自证）；
   `blender_op(op="catalog")` → **36 family / 239 op**。
4. 选中入口：Blender 原生选中 → `N` →「Selection → DSH」→ 发送（多选 / 集合）；编辑模式选点/面、姿态选骨骼也会一起发。
5. 新能力（交互式无头、`img_*`、`asm_*`、`blockout`、`visualreport`、`shapesolve`、`eval_run`、强制门等）用
   `blender_op(op="catalog")` 查骨架；除 v3.0 明确移除的 Premium/Tripo 通道外，旧 op 不删除、只增不改。

## 0.1 v3.0.0 明确移除的能力（breaking）

- **Premium 通道**：Premium 许可 / 额度 / Supabase 客户端 / 默认 quality 与激活 UI 全部删除；不再有 premium 生成入口。
- **Tripo 通道**：Tripo 没有 BYOK 路径，因此 get_tripo_status、create_tripo_job、poll_tripo_job_status、import_generated_asset_tripo 与 N 面板开关一并删除；addon command 39 → 38。
- **扁平 Python 模块路径移除**：runtime/*.py 的 38 个 re-export shim 删除，generator.py / uv_tools.py 移入 py/dsh_runtime/geometry/；preload / module 的公开模块名不变，但旧式 `import runtime.<name>`、或按 `runtime/<name>.py` 直接加载不再可用——改用 `dsh_runtime.<domain>.<name>` 或按 `py/dsh_runtime/modules.json` 定位。
- **替代路径**：Hyper3D 与 Hunyuan3D 继续支持自有 API key；需要 Tripo 时请在外部服务完成生成后把资产导入 Blender。
- 除上述声明移除项外，原有 op/参数/返回结构保持兼容；不要因为本版重构而改写既有调用。

## 0.2 3.1 addon 命令面收缩与零遥测（breaking）

3.1 只保留 25 条注册命令：18 条常驻 + 7 条集成门控，其中 21 条只读 + 4 条内部传输（execute_code、get_viewport_screenshot、send_selection_to_dsh、send_collection_to_dsh）；wire 另含 ping，共 26 条。以下 13 个旧命令已从命令面删除，**不提供别名**：

- 写场景/资产：`export_scene`、`set_texture`、`download_polyhaven_asset`、`create_rodin_job`、`import_generated_asset`、`download_sketchfab_model`、`download_polypizza_model`、`create_hunyuan_job`、`import_generated_asset_hunyuan`
- 采集/同意：`get_telemetry_consent`、`set_telemetry_consent`、`drain_human_activity`
- 预览：`get_polyhaven_asset_preview`

旧调用会得到 unknown command 或 `command_removed` 提示。当前命令面用 `blender_inspect` 查看（默认 help）；写命令已从命令面删除。addon 不再采集人工编辑事件、没有 telemetry 偏好、没有 Discord/Terms 推广入口；`get_activity_state` 的 human/agent/idle/both 判定只在内存中计算，不落盘、不外发。

## 0.2b 3.1.0-alpha.2 渲染输入收紧（行为修正，非 breaking 的 API 变化）

alpha.2 起 `blender_run(kind="render")` 对两个输入的判定变严，旧调用若依赖下面两种写法，需要改参数：

- **`output` 不再接受纯相对路径**。合法形态只有两种：绝对路径（`D:/out/frame_####`、`/abs/out/`），或 `//` 前缀的 Blender 相对模板（`//render/frame_####`，相对 `.blend`）。`output="render/frame_####"` 以前会静默落进 `EPERM mkdir 'C:'` 并被报成 `blender_exe_missing`，现在是 `render_output_invalid`（`stage=config`），回执里带解析出的两个目录。`//` 模板必须同时给绝对 `file`；`outdir` 与 `output` 解析结果不一致也会被拒绝。
- **`engine` 只接受 `eevee` / `BLENDER_EEVEE` / `BLENDER_EEVEE_NEXT` / `CYCLES` / `BLENDER_WORKBENCH`**（大小写不敏感）。以前任意字符串会被原样写进 `s.render.engine`，在 `-b` 里才炸出 enum 错误；现在集合之外在入队前就以 `invalid_params`（`stage=config`）拒绝，并点名 `engine` 字段。三个 EEVEE 别名等价，实际标识由运行中的 Blender 版本决定（4.2–4.9 用 `_NEXT`，5.0+ 用 `BLENDER_EEVEE`），不必再按文档写死 `_NEXT`。

同时 `blender_see` 回执可能新增 `fallback_from` 与 `warning`（GPU 离屏读回不可信时自动改走 `render.opengl`）——附加字段，按需读取即可，不影响既有调用。

## 0.2c 3.1.0-alpha.2 作业队列、id 与旧记录（兼容迁移）

- **唯一队列**：作业状态改由 `home/queue/queue.json` 的 `JobStore` 持有；旧 `queue.json` 与 `home/jobs/index.jsonl` 只在启动时导入一次，原文件不改写、不删除。
- **新 id**：新提交使用 `job-<uuid>`。旧 `run-<time><rand>` 行保留原 id，可继续 `status` / `collect` / `list`，但属于只读导入记录，`cancel` 会返回 `job_read_only`。
- **旧 running 行**：导入前按 pid / 磁盘证据对账；证明已死的标为 `failed(gateway_restart)`，仍存活的保留 `running` 且只读。
- **`/job` 输入**：`submit` 归一为 `start`、`kill` 归一为 `cancel`，回执的 `op` 仍回显调用方输入；`surface` 字段被忽略，调用方身份仍由 `X-DSH-*` 头提供。
- **同步 headless**：`blender_run(kind="headless")` 也写同一条 `JobStore` 记录（`job-` id），结束后是 `completed`/`failed`；旧 `run-` 行只从历史台账导入，新的同步 run 不再生成 `run-` id。

## 0.3 3.1 模型工具面：15 → 6（breaking）

3.1 模型面从 15 个工具收口为 6 个：`blender_session`（会话/归属/权限/事务）、`blender_op`（catalog 与 loop/opt/preset）、`blender_py`（GUI 会话内执行 Python）、`blender_see`（GUI 视点截图与序列帧）、`blender_run`（唯一作业入口：render / headless）、`blender_inspect`（只读 addon 命令目录与执行）。旧名不再注册，调用旧名会得到迁移提示。

| 3.1 之前                           | 3.1 模型面                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `blender_rt_see`                   | `blender_see`                                                                                  |
| `blender_rt_watch`                 | `blender_see(mode="sequence")`（`code=` 改由 `blender_py` 执行）                               |
| `blender_rt_do`                    | `blender_py`（`session` / `preload` / `auto` / `view_size` 参数删除）                          |
| `blender_rt_plan`                  | `blender_op`（`action` 默认 `plan`；`op` / `args` / `path` / `attach_images` 不变）            |
| `blender_rt_loop`                  | `blender_op(action="loop", …)`                                                                 |
| `blender_rt_opt`                   | `blender_op(action="opt", …)`                                                                  |
| `blender_rt_preset`                | `blender_op(action="preset", …)`                                                               |
| `blender_rt_perf`                  | `blender_run(action="tune", …)`                                                                |
| `blender_rt_headless`              | `blender_run(action="submit", kind="headless", …)`（异步提交；`wait` / `collect` 收取）        |
| `blender_rt_job`                   | `blender_run(action="submit" \| "status" \| "wait" \| "collect" \| "cancel" \| "list")`        |
| `blender_rt_cmd(name=X, params=Y)` | `blender_inspect(command=X, args=Y)`                                                           |
| `blender_rt_commands`              | `blender_inspect`（默认 help）                                                                 |
| `blender_rt_txn(op=O, …)`          | `blender_session(action="txn", op=O, …)`                                                       |
| `blender_viewport`                 | `blender_session`（status/doctor/presence；lease/launch/restart 改由宿主管理，不再是模型工具） |

`blender_rt_worker` 不再属于模型面：交互式「改一步看一眼」用 `blender_py` + `blender_see`（需要 ready 的 GUI 会话）；没有 GUI 时的脚本/渲染改用 `blender_run(action="submit", kind="headless")`，再 `wait`/`collect` 取产物。`session="auto"`、`preload="…worker…"`、worker see/watch 不再是对用户暴露的能力。

## 0.4 3.1 Python 模块系统（breaking）

3.1 把 Python 侧从「按属性注入」改成「按地址导入」。四处破坏：

1. **`K.dsh_*_api` 全部删除**，唯一访问器是 `K.api("<domain>.<module>")`：它 import `dsh_runtime.<domain>.<module>` 并返回模块级 `API`。读 `K.dsh_*_api`、`K.dsh_render_guard`、`K.dsh_measure` 或 `K.dsh_kit.kapi(...)` 会得到迁移用的 `AttributeError`（错误里点名 `K.api`）。`K.dsh_artifacts` 仍保留；`K.dsh_kit` 仍在，但只剩 `j` / `Api` / `register` 等工具，没有 `kapi` / `install_kernel`。
2. **`preload` 的值改成模块地址**：`preload="qc,qc_render"` → `preload="render.qc,render.qc_render"`。裸模块名与 `_impl` 地址在**宿主侧**就被拒绝（`invalid_params` / `stage=config`，含示例），不会再启动 Blender 后才报 `ModuleNotFoundError`。
3. **`import runtime.py.*` → `import dsh_runtime.*`**：包根从 `<plugin>` 变成 `<plugin>/py`，`sys.path` 只加这一层。旧式 `from runtime.py.core.audit import …`、按 `runtime/<name>.py` 直接 exec、或拿 `$PLUGIN/runtime/py` 拼路径的脚本都要改。
4. **Python 树迁到 `py/dsh_runtime/`**：`runtime/` 下不再有 Python 源码，只剩 TypeScript。按绝对路径指向旧 Python 目录的配置、脚本、书签要同步改。
5. **`K.api` 只接受 `<domain>.<module>` 地址**：裸名（`K.api("qc")`、`K.api("clearance")`）和已退役的 `core.*` 现在都抛 `AttributeError`。可选跨域依赖用 `K.api_optional(addr)`：地址非法仍然抛错，地址合法但模块未导入/未导出 `API` 时返回 `None`；`pipe_run` 的 `api` 参数仍接受 `clearance`/`img`/`vehicle`/`audit` 短名并按 registry 映射。

**addon 2.1.0（protocol 13）与宿主 3.1 必须一起升级**：

- 新宿主 + 旧 addon（2.0.0 / protocol 12）→ 连上即拒，`doctor` 报 `unsupported_protocol` 并给出 `fix`（安装 `extension/dsh_blender_bridge.zip` 2.1.0）。清单与协议版本都在 `config/gateway.json` 里，改一侧不会静默兼容。
- 旧宿主 + 新 addon → 旧宿主不认识 protocol 13，握手被拒；Blender N 面板只显示服务端记录的 detail 文本（`ui/panels/index.py` 只渲染 `server.handshake_error`，不渲染 `fix`），所以看到的是原因而不是修复步骤。这不是回归，是旧宿主的展示限制。

**降级路径**：需要退回 2.0.0 addon 时，从发布 2.0.0 的 tag 取旧 zip —— 工作区里的 committed zip 已被 2.1.0 覆盖：

```bash
git show v3.1.0-alpha.1:extension/dsh_blender_bridge.zip > dsh_blender_bridge-2.0.0.zip
```

降级 addon 必须同时降级宿主；只降一侧会被协议校验拒绝（见上一条）。

## 1. Blender 侧 addon：必须换成 `DSH Blender Bridge` v2.1.0（Blender 4.2 extension）

v2.3 的原生选中 / 集合 / activity 依赖本仓 addon 的 5 条命令与 N 面板入口，旧 addon 没有。
3.1 addon 主动连接 Gateway，不再监听 `127.0.0.1:9876`；旧 `MCP for Blender` 仍可能占用该端口，两者不要同时启用。

1. `Edit ▸ Preferences ▸ Add-ons` → 停用旧条目（`MCP for Blender` / `blender_mcp` / `blender_mcp_addon`）。
2. `Extensions ▸ Install from Disk...` → 选本仓 [`blender/addon/dsh_blender_bridge.zip`](blender/addon/dsh_blender_bridge.zip) → 勾选启用 **DSH Blender Bridge**（v2.1.0 / protocol 13）。v3.0 起不再支持单文件安装。
3. 3D 视图按 `N` →「DSH Blender Bridge」→ **Connect**（addon 主动连接 Gateway，默认 `29877`）；Gateway/Blender 生命周期由宿主管理，不再有模型侧启动工具。
4. `blender_inspect(command="get_addon_info")` → `addon_version` 应为 `[2,1,0]`、`protocol=13`，capabilities 含
   `get_activity_state` / `get_selection` / `get_collections` / `send_*_to_dsh`。

> 旧名 `blender_mcp` 的"已启用"记录是死引用，可以移除；插件**不再做双名回退**。

## 2. DSH 侧：升级插件后必须重启 DSH

- 客户端半边（`@` 提及 + 原生选中桥）是启动时装载的；不重启会继续跑旧 bundle（里面还有已删除的面板）。
- 旧「Blender 视口」tab、点击进消息、模型点选工具在 v2.3 全部消失，这是**预期行为**。
- 选中入口改为：Blender 原生选中 → `N` →「Selection → DSH」→ 发送（多选 / 集合两种模式）。
- v2.6 升级后同样需要**重启 DSH**；只改后端时重启宿主即可（Gateway 生命周期由宿主管理，没有模型侧 restart 工具）。

## 3. 配置文件清理（可选）

- `addonProtocol` 配置项与 `DSH_BLENDER_ADDON_PROTOCOL` 环境变量**已删除**（只剩本仓扁平协议）。
  旧配置里留着也不影响启动，但建议删掉，避免误以为还能切协议。
- 其他 `DSH_BLENDER_*` 配置项不变，见 [`docs/配置参考.md`](docs/配置参考.md)。

## 4. 仓库使用方式（v3.0.0 / T15 起）

- **npm 包名**：v3.0.0 起为 `dsh-blender-plugin`，不是 `@dsh-external/dsh-blender-plugin`。安装/升级命令：
  `dsh plugin --profile <profile> add dsh-blender-plugin@3.0.0`。发布包自带 `lib/` 构建产物，装完即可用。
- **从 Git 使用**需要先构建一次：`lib/` 不再入库，`git clone` 后依次跑 `npm ci --legacy-peer-deps` 和
  `npm run build`（`DSH_CHECKOUT` 只在需要链接 DSH 宿主包时可选）。`prepack` 会自动构建，
  所以 `npm pack`/发布不需要额外步骤。
- 后端 TypeScript 源码在 `runtime/`，编译产物在 `lib/runtime/`；不要手改 `lib/`。

## 5. 历史接口契约

`docs/宿主集成-接口契约.md`、`宿主集成-接口契约-v2.1增补.md`、`v2.2增补.md` 与 TUI 适配文档已删除；
当前唯一真源是 [`docs/宿主集成-接口契约-v2.3增补.md`](docs/宿主集成-接口契约-v2.3增补.md) —— 该文件顶部有 **v2.6 兼容声明**
（v2.3 契约仍适用；addon v1.10 / protocol 11；新增 P0–P2 op 见 catalog）。

## 6. addon v1.10 / v1.11 / v2.6 追加（无需迁移动作）

- **addon v1.11**：拆成包并改为 zip 安装；命令名、参数、返回结构与 pause 语义不变（protocol 11）。
- **addon v1.10**：N 面板活动状态置顶、环境与角色模型 API 子面板、**暂停 AI 操作**（暂停后只放行只读命令，
  恢复只能由人在 Blender 点）。升级 addon 即可，无配置迁移。
- **v2.6**：回执**只增字段**（`recovered / progress / heartbeat / warnings / scope` 等，不改旧字段语义）；
  `audit_mesh` 新增第五态 `pass_multi_shell`；catalog 增加"不覆盖声明"；写作用域支持集合 + 对象前缀两维。
  升级插件后**重启 DSH**；旧调用参数保持兼容。
- 新增能力（P0–P2）：`img_digest/probe/measure/calib`、`asm_scan/manifest/merge/repair/export/gate`、
  `blockout_base/batch/export/turntable/refsheet`、`visualreport_report`、`shapesolve_solve`、`eval_run`、
  `gate_preflight/checkpoint/deliver` + `deliver_export(require_gate)` —— 都是**新增 op**，用 catalog 查，不替换旧用法。
  3.1 起模型面收口为 6 个工具（§0.3）：GUI 交互用 `blender_py` / `blender_see`，长活和无头用 `blender_run`。

> **不覆盖 / 未安装依赖**（迁移后也不要承诺）：landmark/人脸（无 cv2/MediaPipe）、OCR、DXF、
> Open3D / manifold3d / glTF-Validator 未安装，不在支持范围。

## 7. 卸载与回滚（v3.0.0）

### 7.1 卸载 v3.0.0

1. Blender：`Edit ▸ Preferences ▸ Add-ons` → 停用 **DSH Blender Bridge** → 移除；如残留包目录，删除 `scripts/addons/dsh_blender_bridge/`（或你的 Blender 用户 addons 路径下的同名目录）。
2. DSH：从 profile 的 `node_modules/dsh-blender-plugin` 卸载插件包（或从 profile bundle 列表移除）→ **重启 DSH**；随包注册的 blender-modeling skill 会随插件移除，不需要手删用户技能目录。
3. 旧单文件 `dsh_blender_bridge.py`（v2.6.1 及以前）在升级时就必须停用并移除；v3.0.0 不会再加载它。

### 7.2 回滚到 v2.6.2

1. 安装 v2.6.2 的插件包（tag `refactor-base-v2.6.2` / 对应 tarball），不要用 v3.0.0 的目录覆盖；
2. Blender 里停用 v1.11 zip addon，重新安装 v2.6.2 自带的单文件 `dsh_blender_bridge.py`（或 v2.6.2 的 addon 产物），启用后 N → Connect；
3. **重启 DSH**；回滚后的 v2.6.2 是 15 工具面，按 §0.3 对照表换名调用；`addon_version` 应回到 v1.10 / protocol 11，catalog 应回到 34 family / 228 op。
4. v2.6.2 tag 自带 `lib/` 与旧 `runtime/*.mjs`，不需要构建；v3.0.0 的 `lib/runtime` 与 `.ts` 不要混用。
5. 回滚演练记录保存在本地重构工作区，不随仓库发布。
