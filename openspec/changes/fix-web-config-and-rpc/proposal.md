# Proposal

## Why

当前开发中的 Blender 插件在真实 DSH Web 中暴露出两个相互独立的问题：配置卡注册到了 DSH 只留给官方内置插件的 `plugins.item`，因此出现在「内置插件配置」而不是「已安装插件」；同时 `wireConnection` 误把 RPC 清理函数当作 Cordis `effect` 的执行体，`scope.effect` 立即运行清理逻辑，使已绑定的 `presenceRpc` 立刻变回 `null`，配置页与 Presence 面板始终显示「DSH 连接服务不可用」。此外，Gateway 默认端口 39877 落在当前 Windows 主机 WSL2 镜像网络（`.wslconfig` 的 `networkingMode=mirrored`）预留的 36430–40525 端口段内：Windows 侧 bind 返回 `EADDRINUSE` 但没有可见监听进程，Gateway 无法启动，Web Presence 直接请求 `http://127.0.0.1:39877/host/state` 也失败并显示 `Failed to fetch`。

端口与所有权链路还有一层结构性问题：Gateway 生命周期由 DSH host 启动和看护，但端口事实分散在 host 插件配置、spawn 参数、Gateway runtime config、virtual-gui provider 启动环境、浏览器 `DEFAULT_BACKEND`/localStorage 覆盖、addon 独立的 `DEFAULT_DSH_BACKEND` 以及 `hostIdentity()` 兜底等多个地方。host 以插件 `port` 启动 Gateway 后，Gateway runtime config 的 `gatewayPort` 仍可能来自旧 env/配置文件，导致 virtual-gui 拉起的新 Blender 注入错误端口；Web Presence、选区桥与 @ 提及直接请求固定 Gateway 端口；addon 选区 HTTP 使用另一套默认后端地址；同一机器多个 DSH 实例在 `DSH_HOST_ID` 未注入时共享 hostname+username 的 hostId。

随着 Web、Desktop、TUI 等 profile 可以同时运行，问题进一步扩大：多个 host 共用同一个 `DSH_BLENDER_HOME` 时，JobStore 的单写者队列/任务记录、Gateway state、profile 配置与 DNN runtime 配置会互相覆盖；端口只能在 DSH 插件配置或 addon 偏好中手工对齐，配置页没有端口入口，也没有 host 控制的会话占用检测与重启流程；user-gui addon 断线后无法发现新的 host 端点。按已采纳的方向，Gateway 不提供独立 Web UI、不脱离 DSH 独立运行；DSH host 是唯一边界，拥有 effectivePort 与 Gateway 生命周期，浏览器通过 host 认证 RPC 访问 Gateway 数据，addon 统一使用其解析的 Gateway 端点，并通过用户级共享端点登记发现本机 host。

## What Changes

- 从 DSH 插件页的 `plugins.item` 内置插件配置列表移除 Blender 配置卡；改为在已安装插件行注册 `plugins.row.config`（key 为 `dsh-blender-plugin#dsh-blender-plugin`），并在设置界面注册 `settings.section`（id 为 `blender`），两个入口复用现有 Blender 配置页（virtual-gui 许可/依赖安装、DNN 配置与新的 Gateway 端口配置）。
- 修复客户端 authenticated RPC 的 effect 生命周期：连接服务可用期间保持 `presenceRpc` 绑定；只有在 connection scope 被 dispose 且当前仍是同一个绑定时才清空为 `null`。
- 补强测试：更新 slot 契约与注册断言；新增使用真实 `@deepseek-ai/cordis` `Context` 的回归测试，验证插件加载后 RPC 已绑定并在 fiber dispose 后清空；保留既有配置/Presence 组件测试并扩展覆盖「RPC 可用时不再误报不可用」。
- 将 Gateway 生命周期与端口所有权收敛到 DSH host：host 解析唯一 effectivePort，并传入 Gateway `--port` 与显式 `DSH_BLENDER_GATEWAY_PORT`，使 Gateway runtime config、诊断、host 工具和 virtual-gui 启动环境都使用同一端口；host 端口解析与 runtime 配置层对齐（含 home config）；不提供 Gateway Web UI，不支持 Gateway 脱离 DSH 独立运行。
- 在 Blender 配置页增加当前 host/profile 的 Gateway 端口输入与状态显示；保存端口后由 host 执行内部切换：先查询 Gateway 最新会话占用，若无活跃会话直接切换；若有活跃会话，默认拒绝并返回结构化确认信息，用户确认后停止会话再重启 Gateway。切换 guard 期间拒绝新的 attach/start、写和 Python 启动，确认后的清理使用 host-scoped `/lease` 动作并覆盖 ownerless 会话；新 Gateway 以 boot guard 启动，配置/共享登记提交并激活后才接受会话；写 profile 配置、共享登记或激活失败必须停止新 Gateway、回滚并报告，不得报成功。失败时必须报告已停止会话及后续需重新 attach/start，不得声称会话恢复；host 崩溃/退出时 Gateway 子进程必须随之终止，不留下孤儿或持久 guard，重启按已提交 profile 配置恢复。停止/启动失败保留或恢复旧 Gateway；插件重载时停止旧 Gateway、等待旧端口释放的行为继续保留。
- 会话占用与停止遵循已确认规则：过滤 stopped 记录；计入 user-gui 的 owner/agents/grants/activePy/ready 连接与 virtual-gui 的可确认 ready 会话（含 ownerless grace 窗口，用现有 provider 存活状态排除 dead、保守计入 unknown）；starting 只计预留数并直接阻塞且不可确认；在途 activePy 始终硬拒绝切换；user-gui 的停止只释放会话/租约，不关闭 Blender；virtual-gui 必须确认 provider 清理完成。
- 将插件数据 home 改为 profile 私有：默认 `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>/`，显式 `DSH_BLENDER_HOME` 仍最高优先；DSH host 必须向插件提供 profile 标识/路径，插件不能通过扫描 profile 目录猜测。host 私有配置、queue/jobs、state、sessions、logs 与 DNN 活动选择按 profile 隔离；跨 profile 协调数据与共享视觉资产放到独立的用户级共享目录，共享 root 覆盖不改变 profile 私有 home；每个 profile 首次启动时一次性迁移旧用户配置与旧共享 home 配置中的已识别非端口设置（旧共享优先，已有 profile 配置键不覆盖；端口/监听键不迁移），迁移后不再读取旧配置层；显式 `DSH_BLENDER_HOME` 与无 profile 的 legacy 回退只读取当前 home 配置，不读取旧回退层；旧共享 home 保留为只读遗留数据来源，不自动复制 queue/jobs 或 vision runtime；由 `doctor` 报告迁移状态与 legacy 路径。
- 新增用户级共享端点登记：所有 profile/host 共用同一登记目录，每个活跃 host 按 hostId 原子写入一个文件（hostId、profile 标签、pid、port、时间等），停止时删除，addon 校验 loopback/端口/TTL 并忽略损坏或过期记录。该登记只作为不可信发现提示，不参与端口配置优先级，也不是认证来源；Gateway owner/端口占用信息同样跨 profile 可见。
- user-gui addon 使用共享登记：N 面板列出发现的多个 host 端点供用户选择，保留手工端口；选择端点后绑定 hostId；断线后发现绑定 host 的端口变化时提示用户确认再跟随，自动跟随是默认关闭的选项；显式 env/偏好作为锁定值。virtual-gui 由 host 注入端口，不依赖登记；一个 addon 一次只连接一个 host；不修改 protocol 13 或握手必填字段。
- 共享视觉资产与默认模型规则：`vision/models/`（其中 `models.yml` 位于 `vision/models/models.yml`）、labels、安装/下载缓存放在用户级共享视觉资产目录，供所有 profile 复用；`vision/runtime.json`、当前 `vision.model`、backend/device 与活动选择仍按 profile 保存。插件默认模型仍是 `yolov5n`，不自动下载模型；其他 profile 使用相同模型 id 且共享文件/清单已存在时直接复用，不同 id 仍需显式选择或另下；一个 profile 的选择不会隐式改写其他 profile 的默认值。共享模型下载、`models.yml`/labels 更新与 venv 安装/升级共用唯一 `<shared root>/vision/install.lock` 跨进程串行化并原子合并；不新增 YOLO26/YOLOv8 等模型支持，当前仍只支持 `postprocessing: yolov5`。
- 浏览器侧 Gateway 数据继续走 owner-only DSH host RPC（现有 `/dsh-blender` 认证通道）代理：Presence 状态、@ 提及 scene-items、选区 latest/consume 都由 host 使用现有 Gateway binding 转发；删除浏览器 `DEFAULT_BACKEND`、localStorage/`__DSH_BLENDER_BACKEND__`/ctx.config backend 覆盖和直接 Gateway fetch；配置页端口操作也只走 owner-only host RPC；切换中代理返回 `switch_in_progress`，不误报为 `gateway_unreachable`。
- 统一 addon 的 Gateway 端点：selection HTTP 与 WebSocket 使用同一解析端口（`DSHBB_GATEWAY_PORT` → 手工端口偏好 → 已选绑定 host 端点 → 生成默认端口），删除独立的 `DEFAULT_DSH_BACKEND` 默认后端与相冲突的场景覆盖；失败提示使用解析后的端点。
- 确认并修正 DSH host 身份：优先使用 DSH 注入的 `DSH_HOST_ID`；若宿主未注入，必须提供每个 DSH 实例唯一且跨插件重载稳定的 host 身份，避免同机多 DSH 实例共享或误接管 Gateway；同一 profile 同一时间只允许一个活跃 host/Gateway，第二个 host 必须 fail closed，不能共享 queue/jobs。
- 将默认 Gateway 端口从 39877 迁移到 29877：把 `contracts/source/protocol.json` 的 `gateway.defaultPort` 改为 29877，重新生成 `runtime/transport/gateway-schema.generated.ts` 与 `blender/addon/dsh_blender_bridge/gateway_schema.py`（并重建 addon zip）；同步 host 端口解析默认值、addon 默认与提示、示例配置、脚本、活跃文档、默认端口测试与行为矩阵；扩展 `scripts/check-ports.mjs` 把 39877 当成旧默认端口拦截。浏览器不再保存 Gateway 端口默认值。
- 更新受影响的规格、用户文档、用户可见提示与 `CHANGELOG.md`；同步双语文档与测试。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `blender/agent-presence-ui`：配置入口从 `plugins.item` 改为已安装插件行与设置页；authenticated RPC 在 scope 存活期间保持绑定；配置页增加 Gateway 端口输入/状态/确认反馈与失败后已停止会话报告；Web Presence、选区桥与 @ 提及通过 owner-only host RPC 读取/更新 Gateway host 数据，不再依赖浏览器硬编码 Gateway 端口，切换中不把 `switch_in_progress` 误报为 Gateway 不可达。
- `blender/plugin-home`：Blender 配置必须出现在已安装的 `dsh-blender-plugin` 插件行配置与 Settings → Blender，不得注册 `plugins.item`；数据 home 按 profile 隔离，共享 runtime 与共享视觉资产与 profile home 分离；每个 profile 首次启动时一次性迁移旧用户/旧共享配置中的非端口设置到当前 profile home（迁移后旧配置层不再读取），旧共享 home 保留为只读遗留数据来源，不自动复制 queue/jobs 或 vision runtime。
- `blender/sessions`：配置入口文案指向新位置；端口切换时的实时会话占用检测、starting/activePy 不可确认阻塞、用户确认后停止会话、host-scoped ownerless 清理、user-gui 释放规则、virtual-gui 清理校验、切换中旧/新 Gateway 都拒绝新会话/写/Python，以及停止后失败时如实报告已停止会话。
- `blender/gateway`：默认端口迁移为 29877；DSH host 拥有唯一 effectivePort、Gateway 生命周期与端口内部热重启；配置页端口操作、会话占用确认、新 Gateway boot guard 与激活、配置/共享登记/激活失败的回滚、旧 Gateway 保留/恢复、失败后已停止会话报告、host 崩溃时 Gateway 子进程退出且无持久 guard；共享端口 owner 与端点登记；host 身份按 DSH 实例唯一；addon 的 WS 与 selection HTTP 共用同一 Gateway 端点。
- `blender/addon-bridge`：addon 从共享端点登记发现多 host、N 面板选择目标、绑定 hostId、端口变化提示与默认关闭的自动跟随；手工端口与显式覆盖规则；不改变 protocol 13/握手契约。
- `blender/vision`：共享视觉资产目录与并发安全的 `models.yml` 更新；每个 profile 独立保存活动模型选择和 DNN runtime；默认模型仍为 `yolov5n`，共享文件不会隐式改变其他 profile 的默认选择，插件不自动下载模型。

## Impact

- 浏览器客户端：`src/surfaces/web/index.ts`、`src/surfaces/web/data.ts`、`src/surfaces/web/data/{transport,constants,mentions,selection,types}.ts`、`src/surfaces/web/{presence,presence-bridge}.ts`、配置页组件与测试；配置页新增端口输入/状态与确认交互；相关设置页组件与测试按新 RPC 数据路径和配置入口调整。
- host/runtime/addon：`src/plugin.ts`、`src/host/backend/{index,spawn,host-id}.ts`、`src/host/virtual-gui-permission.ts`、`src/plugin-lifecycle.ts`、`src/host/supervisor-wiring.ts`、`src/host/backend/restart.ts`、新 host 端点登记/端口切换/会话占用查询/Web RPC 代理模块、runtime `home.ts`、`gateway.ts`、`services/jobs/store.ts`、`vision/*`、`runtime/config/load.ts`、virtual-gui providers、`contracts/source/protocol.json`、生成的 gateway schema、addon `config.py`/`registration.py`/`commands/selection.py`/面板与偏好、addon 扩展 zip、示例配置与脚本。
- 数据目录与迁移：profile 私有 home 的创建/解析、用户级共享 runtime 端点与 owner、共享视觉资产目录；每个 profile 首次启动的旧配置一次性迁移、迁移后旧配置退场与 `doctor` 状态报告；默认端口旧配置的升级说明。
- 测试：配置入口与 RPC 的回归测试；host effectivePort 传播、配置页端口输入、端口内部热重启/确认/失败回滚/旧端口释放、新 Gateway boot guard/激活、host 崩溃时无孤儿 Gateway/guard、失败会话恢复报告、Web RPC 代理白名单/owner-only 与切换中 `switch_in_progress` 归因、会话占用检测与停止语义、addon 端点统一/发现/选择/重连、host 身份隔离、profile home 解析与共享目录（含非默认 shared root 不移动私有 home）、旧配置一次性迁移与迁移后旧文件修改不生效、共享模型复用与默认模型隔离、并发锁、默认端口相关契约/单元测试与行为矩阵；新增的真实 Cordis 回归测试。
- 文档与提示：`docs/操作教程.md`、`docs/配置参考.md`、`docs/architecture.md`、`docs/vision-custom-backend.md` 及所有活跃文档、README、`llms.txt`、源码用户可见引导文本、`CHANGELOG.md`、`tests/BEHAVIOR_MATRIX.md`。
- 不涉及：同用户恶意进程防护；协议/握手版本、addon 版本、工具目录计数与数据格式（端点绑定保存在 addon 本地，不要求新增握手必填字段）；Gateway Web UI、Gateway 独立运行、跨 host 共享 Gateway、named pipe/UDS 控制通道；WSL `.wslconfig` 或网络模式修改；YOLO26/YOLOv8 等后处理支持；自动下载模型或隐式跨 profile 共享默认模型选择。
