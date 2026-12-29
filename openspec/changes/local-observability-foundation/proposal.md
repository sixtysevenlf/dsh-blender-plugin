# Proposal — 本地可观测性与可调试性基座

## Why

项目当前（HEAD `3b00dbfc`）已有 Failure 信封、caller headers、JobStore/队列、trajectory JSONL、原始 `/health`、`/status`、`/doctor` 与 supervisor watchdog，但诊断能力仍是零散的：Host/Gateway 只有少量 `console.*`，Python addon 只有 `print`，没有统一的结构化日志、脱敏、轮转和日志降级通道；一次工具失败缺少可跨 Host → Gateway → addon → job/worker 的关联 ID 和证据；HTTP 层没有请求级 outcome/延迟观测，客户端中断、流失败、HTTP 200 业务失败与成功无法区分，探活失败与工具错误映射会丢失 HTTP 状态、requestId 和 traceback 上下文；`/health` 只返回固定的可达状态，不区分 liveness 与 readiness，也没有统一健康采集器和静默失效检测；job/queue/worker 没有覆盖延迟、流量、错误、饱和度的本地信号；worker/headless 输出有截断、UTF-8、EOF 与错误分类问题；Python 业务域仍有被吞掉的失败。人和 Agent 目前只能读源码、手工 curl 与翻多份日志排障。

之前暂存的 `harden-observability-and-debuggability` 是未评审即直接实验的自研快照（99 个文件），其自研 Diagnostics、EventLog 与轮转曾把采集器抛错用默认值掩盖成假健康、把客户端中断/流失败/HTTP 200 业务失败误记为成功，并存在 caller 未进 ALS、吞错未清等问题，因此不应作为长期基座。本变更回到 HEAD 的真实基线，按“纯本地、不上报、不依赖 DSH 内部实现、通用日志与轮转使用成熟第三方”的方向重建，让人类与 Agent 能靠稳定 ID、可信健康、本地时间线与诊断 CLI 完成调试、测试和除错。

## What Changes

- **Node 日志内核（pino + pino-roll，受控使用）**：新增内部观测适配层，使用 `pino@10.4.0` 与 `pino-roll@4.0.0`（运行依赖，锁定版本）；Host 与 Gateway 各自写独立子目录下的 JSONL。按实测结论固化 guardrails：等待 transport ready、每个 writer 独立目录、`limit: { count, removeOtherLogFiles: true }`、明示 `size` 为软阈值、`flush → end() → 等待 finish/close` 关闭、同步 bootstrap/应急日志、写入失败降级可见。**不实现自研 logger、自研轮转或自建日志收集平台。**
- **Python addon 标准库 logging**：用标准库 `logging` + JSON formatter + `RotatingFileHandler`/Write failure adapter，按实例写入独立子目录，每个 addon 进程写唯一的 `addon-<pid>.log` 并用标准库活性锁隔离并发/被拒绝实例；启动/配置时只清理能证明已无活跃 writer 的旧 pid 日志，每个活跃 writer 保留当前文件加最多 keep 份轮转。连接、握手、dispatcher tick、handler 异常输出结构化事件与 traceback 证据，日志状态（含降级）通过已有 WebSocket event 帧 `log_state` 回报 Gateway。不新增 Python 第三方依赖。
- **关联 ID 与本地 trace**：Host 为每个 Gateway HTTP 请求生成/传递 `requestId`（`x-request-id`），Gateway 校验或生成并回显，用 AsyncLocalStorage 绑定 requestId + caller + job/addon/instance 等上下文；pino mixin 自动带入。Gateway→addon 继续使用 wire 的 `requestId`（addonRequestId），pending 与超时/断连保留两层 ID；JobRecord 增加可选 `trace`，trajectory 行带关联字段；Python 日志带 requestId/instanceId。CLI 按 ID 合并本地事件为时间线。**不引入 OpenTelemetry/Sentry/遥测上传，不读取或修改 DSH 日志系统。**
- **错误保真与不吞错**：HTTP 终态由唯一 owner 记录一次（区分 HTTP 状态与业务 outcome；覆盖 abort、stream 失败、HTTP 200 `ok:false`、headers 已发后抛错、非法 JSON 400、未捕获异常仅服务端留 stack 并返回由既有唯一构造器和已登记错误码产生的稳定 Failure + requestId，不新增第二套信封或未登记公开 code）；Host gateway-client 保留 typed 探活原因与真实 HTTP 状态/解析错误/有界 raw 摘要，工具层保留 requestId、stage、fix、retryable、evidence、traceback；worker RPC 用正确 UTF-8 解码并监听 EOF/close 立即失败（worker_closed/worker_eof 作为内部 RPC 原因记录在证据中）、输出截断带元数据、spawn errno 分类且非 ENOENT 复用既有 `job_spawn_failed`、JobStore 坏行隔离且不静默、trajectory 写失败可见；治理 generator/asset/purge/runner 等关键 Python 业务吞错。
- **可信健康与黄金信号**：Gateway 引入 `prom-client@15.1.3` 私有 Registry（每 App 独立），覆盖延迟、流量、错误、饱和度与运行时默认指标；`/health`、`/status`、`/doctor`、`/host/state` 仅新增字段，不给新 HTTP 路由、不改工具/路由/命令计数；健康由带显式失败结果的采集器组成，绝不把 collector 异常降级为“健康”；修复/明确 worker 状态机、握手 active/history、队列不推进、addon 日志降级、事件循环滞后等静默失效检测；Host supervisor 探活失败/重启有原因，Blender 未就绪不触发 Gateway 重启。
- **本地诊断入口**：新增 `runtime/diagnostics` 编译产物 CLI（`summary` / `trace <id>` / `collect`），离线读取本地日志、JobStore 事件与队列快照，输出有界、脱敏、可解释的时间线与摘要；status/doctor/TUI 显示问题、证据与日志位置；失败回执带 ID 便于 Agent 下一步定位。
- **Host 表面与浏览器 UI 的本地诊断**：DSH 加载的插件 Host 侧两个 owner-only RPC 通道——`/dsh-blender`（Virtual GUI、DNN 配置、Web 代理、授权等端点）与 `/dsh-blender-runtime`（DNN runtime 控件端点，endpoint 记为 `runtime`）——统一经注入的 Host EventLogger 记录 RPC 完成/失败/异常及注册失败到本地 `<profile home>/logs/host/`；浏览器渲染端（侧边栏 Blender Presets、设置页面等）在事件/RPC/全局异常捕获处生成/复用可读 `requestId`（RPC 失败复用 `error.details.requestId`，本地异常生成 `clientRequestId` 并由 Host 采纳为事件 `requestId`），把脱敏、有界的错误（view/action/phase/errorName/message/stack/clientRequestId；Host 侧事件字段为 requestId）经既有 owner-only RPC 的 `ui-event` 端点上报给 Host，Host 记录 `host_ui_error`；后台轮询持续失败只在状态变化时上报一次。DSH/浏览器开发者工具仅作开发期辅助视图，不作为唯一诊断手段或验收依据；不新增对 DSH `ctx.logger` 的诊断依赖，现有零散 `ctx.logger` 调用只保留为宿主提示。
- **旧快照归档**：旧 Harden 暂存快照已按确认归档到仓库外并从工作树/索引清理（含旧 change、代码、测试、文档与旧编译产物），仓库恢复到 HEAD；不提交旧原型，不在其上打补丁。

## Capabilities

### New Capabilities

- `blender/observability`: 本地诊断的事件契约、分级/脱敏/有界字段、pino + pino-roll 受控日志生命周期、关联 ID 与本地 trace、prom-client 黄金信号快照、可信健康/静默失效检测、诊断 CLI 与证据包，以及“无遥测、无 DSH 内部依赖”的边界。

### Modified Capabilities

- `blender/gateway`: HTTP 请求终态由单一 owner 记录；requestId 接收/回显与错误脱敏；流式/中断/业务失败的准确归类。
- `blender/availability`: 健康/状态/doctor 使用同一可信就绪来源；collector 失败显式暴露；工具/探活失败保留 requestId、证据与真实原因（含 py_error traceback 摘要）。
- `blender/addon-bridge`: addon 改用标准库 logging 的独立实例日志；命令异常带 traceback 证据；dispatcher tick/连接生命周期异常结构化记录；日志降级通过 event 回报。
- `blender/job-queue`: job trace 与状态事件；队列/worker 统计与失败原因；worker RPC 快速 EOF 失败、UTF-8 完整性、输出截断元数据；JobStore 坏行隔离与 headless spawn 分类。
- `blender/plugin-home`: Node writer 与 addon 实例日志在 profile home / shared root 下的目录归属、环境变量覆盖和不可写时的显式降级。
- `repo-architecture`: 新增 `shared/observability`、`runtime/core/observability`、`runtime/diagnostics` 的模块归属/依赖方向/注入边界；pino 依赖与 Python 标准库约束。
- `repo-packaging`: pino/pino-roll 作为 dependencies 随包安装；干净安装 smoke 验证 transport 解析与可用性；CLI 在打包产物中可执行；addon zip 包含 stdlib 日志模块。

## Impact

- **依赖**：`package.json`/`package-lock.json` 保留既有运行时依赖 `@napi-rs/keyring@2.1.3`（不移除、不降级），新增运行时依赖 `pino@10.4.0`、`pino-roll@4.0.0`（精确锁定），并在 `devDependencies` 精确加入开发用格式化工具 `pino-pretty@13.2.0`（仅开发查看，不进入运行时依赖），Gateway 新增 `prom-client@15.1.3`；开发工具依赖 `pino-pretty@13.2.0` 精确锁定在 `devDependencies`（仅用于开发期 `npm run logs:pretty -- <日志文件>` 查看，不进入运行时 `dependencies` 或生产安装路径，不改变 JSONL 落盘格式）；不引入 OTel/Sentry/GlitchTip，不引入 Python 第三方包。
- **代码**：新增 `shared/observability/**`、`runtime/core/observability/**`、`runtime/diagnostics/**`、`src/host/observability/**`、`src/host/ui-diagnostics.ts`、`src/host/rpc-wiring.ts`、`blender/addon/dsh_blender_bridge/log_setup.py`；修改 Host gateway-client/supervisor/spawn/tools presenter、`/dsh-blender` RPC 分发、`runtime/vision/runtime-rpc.ts`（`/dsh-blender-runtime` 观测 wrapper）与 `src/surfaces/web/**`（UI 错误捕获/上报）、Gateway HTTP/router/health/app/engine/addon-ws/jobs/workers/headless/trajectory、Python addon 与核心 Python 领域文件及 ESLint 边界配置。
- **接口与数据**：HTTP/响应/JobRecord 仅新增可选/附加字段；不改变 6 工具 / 37 families / 246 ops / 25 注册命令（26 wire）/ 29 路由 / protocol 13；不改 wire 帧结构；`/dsh-blender` RPC 新增 owner-only `ui-event` 端点（不新增 HTTP 路由/工具计数），`/dsh-blender` 与 `/dsh-blender-runtime` 失败/异常响应统一在 `error.details.requestId` 携带可追查 ID；新增本地日志文件与可选 `trace` 字段，旧 JobStore 记录继续可读。日志 `size` 明确为软阈值，不承诺字节级硬上限。
- **文档与门禁**：新 ADR（`docs/adr/0016-local-observability.md`）、`docs/architecture.md`、`docs/配置参考.md`、`docs/操作教程.md` 同步；新增/更新单元、集成、Python 与打包 smoke 测试并跑完整 `npm run gate`。旧 Harden change 及其暂存改动已归档到仓库外并从仓库清理，不属于本变更交付物。
