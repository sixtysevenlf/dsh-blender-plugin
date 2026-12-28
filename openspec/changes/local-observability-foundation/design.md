# Design — 本地可观测性与可调试性基座

## Context

动机与范围见 `proposal.md`，外部行为契约见 `specs/`。设计只基于 HEAD `3b00dbfc` 的真实结构。旧 Harden 实验（99 个文件，含旧的 `harden-observability-and-debuggability` change、旧审计与 ADR、旧代码/测试/zip 以及旧的忽略编译产物）已在提交本规划前按用户确认归档到仓库外，并从工作树与索引移除；它不是本变更的基线，不应在其上继续实现，也不属于本 change 的交付物。本 change 的规划文件保留并单独提交。

已确认的约束：

- 只做**本地**诊断，不上报、不接 Sentry/GlitchTip/OTel Collector、不读取或修改 DSH 的日志、Session、Inspector 或遥测通道；只参考 DSH 的工程思路，不依赖其内部实现。沿用项目既有的 `X-DSH-*` caller headers 做本地关联，不引入远端 trace 后端。
- 目标平台为 Windows（原生）与 Linux；当前没有 macOS 设备，不把 macOS 列为验收平台，但实现不故意写死平台。
- 不为日志系统自研 logger、轮转器或收集平台。采用 `pino@10.4.0` + `pino-roll@4.0.0`，并按其实测边界使用；Gateway 指标采用 `prom-client@15.1.3`；Python addon 使用标准库 `logging`。
- 保持公共表面计数不变：6 tools、37 families、246 ops、25 条注册 addon 命令（26 条 wire）、29 条 HTTP 路由、protocol 13；不新增 HTTP 路由或 wire 帧类型，不修改生成计数文件。

### pino-roll 实测结论（决定设计边界）

测试在仓库外的 Windows 原生（Node v24.22.3，win32 x64）与 WSL2 Ubuntu（Node v24.22.3）临时项目上完成，报告见 `C:/Users/ASUS/AppData/Local/Temp/pino-roll-cross-platform-probe-report-20261228.md`。结论直接驱动 D2/D3：

| 实测项 | 观察 | 设计后果 |
| --- | --- | --- |
| 稳态 paced 轮转（3–4 ms/条，size 1KB，count=2） | 两端 3/3 正确，保留 active+2 份，0 非法 JSON，文件约 1110–1215 B | size 只是软阈值；保留数是“活跃+count” |
| 突发写入 | ready 后 120 条仍可产生约 26× 阈值的文件；3000 条 16KB 配置产生约 553KB 文件但 3000/3000 行合法、无丢失 | 文档与状态不得宣称硬上限；不因此放弃库 |
| transport 未 ready 就写 | Linux 3 次中 1 次把 50 条全写进同一小文件并影响重启清理；等 ready 后稳定 | 常规日志只在 ready 后交给 pino；启动早期走同步应急 |
| 重启清理默认关闭 | 只跟踪当前进程创建的文件，旧轮转累积 | 每 writer 独立目录并设置 `limit:{count,removeOtherLogFiles:true}` |
| 编号扫描 | 扫描目录内所有尾部带数字的 .log，不看前缀；`host.9.log` 会让 gateway 从 `.9` 开始 | pino-roll 目录绝不混放其他 writer 或手工日志 |
| Windows/Linux 路径 | 含空格、中文、括号路径与 mkdir:true 均通过 | 路径不转义；创建目录由库与初始化共同保证 |
| 关闭 API | `transport.end(cb)` 回调不触发；须 `flush(cb)` 后 `end()` 并等 `finish`/`close` | adapter 提供带超时的 flush/close |
| 强制终止 | Windows 突发后约 20ms SIGKILL 三次全丢尾部；Linux 保留；正常 flush/end 两端全落盘 | 致命错误同步应急；文档说明强杀不保证异步缓冲 |
| 模拟安装布局 | 依赖 hoisted 到上层 node_modules、cwd 无关时两端可解析 pino-roll | 仍须在真实干净安装 smoke 中验证 |
| 未覆盖 | frequency（daily/hourly）、symlink、dateFormat、extension、多进程共写、网络盘 | 本变更只用按 size 轮转、单 writer；不承诺未测能力 |

## Goals / Non-Goals

**Goals:**

- 提供一套窄、可注入、导入无副作用的观测内核：结构化 JSONL 日志、关联上下文、脱敏/有界、Gateway 私有指标、可信健康与离线诊断 CLI。
- 让失败链有可复现证据：工具 → Host → Gateway → addon/job/worker 的 ID 与错误字段一路保留；任何吞错、静默降级或假健康都可见。
- 用真实库处理成熟问题（日志序列化、轮转、指标注册表），把自研代码限制在契约、适配、领域事件与诊断读取上。
- 每项行为有失败优先的测试；最终通过完整 gate（含打包安装 smoke、Windows 本机验证）。

**Non-Goals:**

- 不做远端遥测、集中式日志/指标/trace 后端、Web 监控面板或新 HTTP 端口/路由。
- 不承诺 pino-roll 的字节级硬上限、不保证 `SIGKILL` 前的异步日志尾部。
- 不改变 Blender 工具语义、路由集合、op catalog、addon wire protocol 或命令数；不重写现有 JobStore 状态持久化格式（只做兼容的附加字段与坏行处理）。
- 不改 Python runtime 的全部业务逻辑，只治理明确列出的吞错点（generator sidecar、asset scan、purge_orphans、loop progress）。
- 不在本变更中提交旧 Harden；旧原型只在仓库外留档，不恢复进仓库、不作为依赖或交付物；不在没有用户确认时执行 apply。

## Decisions

### D1：依赖与职责边界

- **Node 运行依赖**：`pino@10.4.0`、`pino-roll@4.0.0`、`prom-client@15.1.3` 精确锁定在 `dependencies`。不把 `pino-pretty` 放入运行时依赖（CLI 自行输出人类可读文本；需要时开发者可另装）。`pino-roll` 没有类型声明，因此不直接从应用代码导入其 API，只在隔离的 transport 适配器中以 target 字符串 `'pino-roll'` 使用；升级版本必须重跑轮转/打包测试。
- **模块归属**：
  - `shared/observability/`：`types.ts`（`EventLogger`、`LoggerStatus`、`ObservationContext` 等窄接口）、`context.ts`（AsyncLocalStorage）、`redact.ts`（键与文本脱敏，含保留 traceback 帧的 `sanitizeTraceback(text, max=4000)`）、`bound.ts`（截断与预算）、`logger.ts`（pino + pino-roll 适配、ready/emergency/flush/close）。只依赖 Node 内建与 pino/pino-roll；不得导入 `src/` 或 `runtime/` 业务模块。
  - `src/host/observability/`：Host 组合根，按 profile home 创建 Host logger，并把 `EventLogger` 注入 supervisor、gateway-client 与 tools。Host 只通过 `shared/observability` 使用 pino。
  - `runtime/core/observability/`：Gateway 侧适配与领域观测，包括 Gateway logger 创建、`metrics.ts`、`health.ts`、`collectors.ts`、`bpy-evidence.ts`（BpyEvidenceCache）、`monitor.ts` 与组合服务（由 `runtime/gateway` 入口构造并注入 App）。`prom-client` 只出现在 `metrics.ts`。
  - `runtime/diagnostics/`：只读的离线诊断读取器与 CLI（summary/trace/collect）；只依赖 Node 内建、`runtime/home.ts` 与 `shared/observability` 的脱敏/截断纯函数，不创建 logger、不写业务状态、不发起网络请求。CLI 编译后位于 `lib/runtime/diagnostics/cli.js`。
  - `blender/addon/dsh_blender_bridge/log_setup.py`：只用 Python 标准库提供 addon JSONL 日志、轮转、降级状态与 traceback 格式化；其他 addon 模块只调用它。
- **不采用**：旧 Harden 的 `shared/observability` 单文件自研内核、自研 Python `EventLog` / 自建轮转；避免继续维护两套日志设施。也不引入 OpenTelemetry SDK、Sentry、pino OpenTelemetry transport、winston/daily-rotate-file（额外体积与第二套轮转边界），不依赖 DSH 的 ctx.logger/HarnessError/Session/Inspector/OTel。
- **注入**：`createApp`、`createRouter`、`createEngine`、`createJobQueue`、`createWorkersApi`、worker 函数与 Host 组合根均接受可选 `logger?`、`metrics?`、`health?`、`clock?` 等 deps；缺省为 no-op/内存实现，不打开文件、不启动 timer、不读 env。生产组合根负责创建真实实现。新目录/跨元素导入在同次变更登记到 `eslint.config.mjs` 等边界配置；导入期不做 I/O。公共 facade（如 `EngineSurface`、`AppDeps`）只加可选字段，旧调用点与单测无需真实日志设施也能构造。**`AppDeps` 既有 `logger?: (line:string)=>void` 字段和回调语义保持不变**（旧调用点与测试继续编译并通过）；结构化日志另增可选 `events?: EventLogger` 入口。真实 `EventLogger` 只经 `events` 注入；`createApp` 缺省使用 no-op EventLogger 并保留原有 `logger` 默认 console 行为；旧 `logger` 仅在显式传入时接收 legacy 文本行，不得与 `events` 双写同一结构化事件。新增函数优先拆到 80 行以内，避免以 allowlist 掩盖复杂度；确需超预算时仅在本任务 Scope 内补 `config/function-budget-allowlist.json` 的必需条目（含分类/owner/reviewBy）。

### D2：Node 本地日志契约与 pino 配置

- **事件 schema**：每行一个 JSON 对象：`ts`（UTC ISO 8601）、`level`（`debug|info|warn|error` 字符串）、`event`（固定 snake_case 事件名）、`service`（`host|gateway|worker|...`）、`pid`，以及可选上下文（`requestId`、`addonRequestId`、`jobId`、`instanceId`、`hostId`、`sessionId`、`agentId`、`agentRole`、`callId`、`turnId`、`route`、`method`、`status`、`outcome`、`durationMs`、`errorCode` 等）。事件字段在规格允许的领域内使用稳定名字，不把整段 error 对象散落为不可检索的字符串。
- pino 选项：`messageKey:'event'`、自定义 `timestamp` 输出 `"ts":"<ISO>"`、`formatters.level` 输出字符串级别、`base:{service}` 加 `pid`、`mixin` 从当前 ALS 快照取关联字段并扁平化输出（caller 的 `dshSessionId` 映射为 `sessionId`，不记录 displayName/color 等无关信息）。事件调用方传入的 `fields` 与 mixin 合并后统一经过脱敏与有界处理；上下文缺失时不得伪造 ID。
- `EventLogger` 窄接口：`debug/info/warn/error(event, fields?)`、`child(fields)`（逻辑绑定，不直接透传未经处理的 pino child）、`whenReady(timeoutMs?)`、`flush(timeoutMs?)`、`close(timeoutMs?)`、`status()`。`createNoopLogger()` 供默认注入；真实实现 `createLocalLogger({service, dir, file, level?, maxBytes?, keep?, emergency?})` 返回同接口。
- **默认值与环境变量**（由共享配置解析器读取，addon 读取同名变量，非法值回退默认并记录/报告降级原因）：
  - `DSH_BLENDER_LOG_LEVEL`：`debug|info|warn|error`，默认 `info`。默认 info 不打成功 addon 细粒度事件；debug 才开启。
  - `DSH_BLENDER_LOG_MAX_BYTES`：软阈值，整数字节，范围 1024..1073741824，默认 `5000000`。传给 pino-roll 时必须转成带单位的字符串 `<maxBytes>b`（例如 `5000000b`；pino-roll 的数字参数默认按 MB 解释，直接传数字会把 5 MB 当成 5 TB）。
  - `DSH_BLENDER_LOG_KEEP`：轮转保留份数（不含活跃文件），范围 1..100，默认 `3`；传给 pino-roll 的 `limit.count`（库要求 >0），并同时设 `removeOtherLogFiles:true`。
  - `DSH_BLENDER_ADDON_LOG_DIR`：addon 实例日志基础目录；未设置时由 addon 按共享根解析规则落到 `<shared root>/runtime/logs/addon/`。
- **脱敏与有界**：脱敏在截断之前执行，覆盖字段名与字符串两类规则；键名规范化（lowercase、去 `_`/`-`）后对精确或后缀键 `authorization`、`cookie`、`setcookie`、`token`、`accesstoken`、`refreshtoken`、`idtoken`、`apikey`、`secret`、`clientsecret`、`password`、`passwd`、`privatekey`、`credential(s)`、`accesskey` 等替换为 `[REDACTED]`；不把 `sessionId`、`callId` 等关联 ID 误列为秘密。文本规则覆盖 `Bearer <token>`、`sk-...` 风格密钥、`key=value` / `"key":"value"` 形式的 token/secret/password/apiKey/authorization/cookie 值以及 URL 查询中的同类键；规则编译为线性扫描，避免灾难性回溯。递归处理对象/数组，限制深度 8、数组 50 项、对象 100 键、循环引用记 `[Circular]`；通用字符串上限 8192 字符，`stack=/traceback` 上限 4000，原始响应摘要 `raw` 上限 512 字符，trajectory 的 `args_head` 保持既有上限但先脱敏；截断值带 `…[truncated N chars]` 标记并在事件中记录 `truncatedFields`（或等价元数据）。默认不记录完整脚本、图片/base64、环境变量或大请求体；日志器对最终单事件序列化大小设预算（约 32 KiB），超限时截断非关键字段并保留 `log_payload_truncated:true`。`redact`/`bound` 导出为纯函数供 CLI、trajectory、tools 调用；不靠 pino 的 `redact` 配置作为唯一防线。**`sanitizeTraceback(text, max=4000)` 必须按键值规则脱敏并保留 `Traceback (most recent call last)`、`File "..."`、`at ...` 等帧行与异常类型，只截断超长尾部；旧 `redactSecrets()` 的去堆栈行过滤和 600 字截断仅用于人类摘要 message/errorLine，严禁用于 `evidence.traceback` 等结构化证据。**
- **事件词汇（最小集合，可随实现补足但保持稳定）**：Host：`host_started`、`host_stopping`、`gateway_spawn`、`gateway_probe_failed`、`gateway_restart`、`gateway_exited`、`tool_failed`、`log_writer_degraded`。Gateway：`gateway_started`、`gateway_listening`、`gateway_start_failed`、`gateway_stopping`、`http_request_completed`、`http_unhandled_error`、`http_invalid_json`、`http_stream_failed`、`http_aborted`、`addon_request_failed`、`addon_connected`、`addon_disconnected`、`addon_handshake_rejected`、`job_submitted`、`job_state`、`job_finished`、`worker_started`、`worker_exited`、`worker_rpc_failed`、`trajectory_write_failed`、`health_collector_failed`、`health_changed`、`log_writer_degraded`、`addon_log_degraded`。Addon：`gateway_connected`、`gateway_disconnected`、`gateway_connect_failed`、`handshake_rejected`、`gateway_settings_update_failed`、`command_failed`、`dispatch_tick_failed`、`human_edit_sync_failed`、`queue_reject_send_failed`、`addon_log_degraded`。事件级别：成功完成用 info（debug 可加细粒度），预期客户端 4xx 用 warn（http_error 的请求完成事件），未处理异常/流失败/超时/断连/降级用 error。

### D3：日志目录、受控轮转与生命周期

- **目录布局**（与 spec 的 plugin-home/home 约定一致，不触碰 legacy 共享 `logs/`）：
  - Host：`<profile home>/logs/host/`；Gateway：`<profile home>/logs/gateway/`；每个目录只属于对应 pino-roll writer。
  - 同步启动/应急文件另放在 `<profile home>/logs/bootstrap/`（例如 `gateway-bootstrap.log`、`host-emergency.log`），不放进 pino-roll 专用目录，避免被 `removeOtherLogFiles` 当作旧日志清理或被编号扫描污染。每个文件在启动时截断/有界追加（上限 1 MiB，超限同步截短），仅用于 writer 就绪前/致命错误与降级。
  - Addon：基础目录为 `<shared root>/runtime/logs/addon/`，每个实例使用独立子目录 `<base>/<safe-instance>/`，其内使用固定基准文件 `addon.log`（RotatingFileHandler 轮转为 `addon.log.1..keep`）；不写入旧共享根 `logs/`；`DSH_BLENDER_ADDON_LOG_DIR` 覆盖基础目录。同一实例由 Gateway 握手保证同一时刻一个活跃 writer；重启复用同一基准文件而不是按 pid 新建文件。启动/配置日志时清理该实例目录中超出 `keep` 的旧轮转文件（按 mtime 保留最新的 `keep` 个轮转文件加当前活跃文件），绝不删除其他实例目录或当前打开的文件；清理失败只置降级状态并写 stderr，不影响命令。基础目录解析顺序与共享根一致：显式 env → `DSH_BLENDER_SHARED_HOME` → `DSH_HOME/dsh-blender` → `~/.dsh/dsh-blender`；在日志状态事件中回报实际目录与 logPath。
- **pino-roll 配置**：`pino.transport({ target: 'pino-roll', options: { file: path.join(dir, '<service>.log'), mkdir: true, size: '<maxBytes>b', limit: { count: keep, removeOtherLogFiles: true } } })`。不使用 frequency/symlink/dateFormat/extension/多进程同写；目录中不放非 writer 文件。库按编号生成活跃/轮转文件；adapter 的 `status()` 报 `dir`、配置、级别、ready/degraded/lastError 与可发现的当前文件信息，不假定固定不带编号的文件名。
- **就绪与应急**：创建后监听 transport 的 `ready`/`error`（并保留兼容探测）；在 ready 之前，所有日志调用走同步应急实现（stderr + 有界 `bootstrap` 应急文件），不向 pino 缓冲写常规事件。`whenReady(timeoutMs=5000)` 供组合根在开始正常服务前等待；超时或 error 即标记 `ready:false, degraded:true, lastError`，后续日志继续走应急路径并计数，健康/状态可见；日志调用绝不向业务抛异常，序列化失败同样降级并写应急。
- **关闭**：`flush(timeoutMs)` 封装 `logger.flush(cb)` 带超时；`close(timeoutMs=5000)` 先 flush，再 `transport.end()` 并等待 `finish` 或 `close`，超时则标记降级并记应急；幂等、不挂起。`runtime/gateway.ts` 在监听前等待 logger 就绪、停止时先停监听/健康监测再刷盘关闭；端口冲突等启动早期错误直接写同步应急与 stderr 后退出；Host plugin 初始化/停止同样处理。强杀边界写入 ADR/配置/操作文档，不作为保证。
- **Gateway 子进程启动捕获**：Host 的 `spawn.ts` 在 `<profile home>/logs/bootstrap/gateway-bootstrap.log` 打开有界同步捕获并作为子进程 stdout/stderr 目标之一；打开失败时记录 `gateway_bootstrap_log_unavailable` 并退到 stderr 继承/可见输出，不再静默 `stdio:'ignore'`，不再回落到临时目录或包目录。Gateway 入口在 logger 就绪前的启动失败通过 stderr + 共享应急文件/父捕获留下原因；Host 的失败与退出事件记录 pid、端口、原因、退避/重启次数。
- **Python addon 轮转**：`RotatingFileHandler(maxBytes=maxBytes, backupCount=keep, encoding='utf-8', delay=True)` 打开实例目录下的固定 `addon.log`，启动时按上述 mtime 规则清理旧轮转文件；写入失败由安全 handler 捕获 → 限频同步写 stderr、设置 `degraded/lastError`，不抛出到命令；JSON formatter 字段与 Node 对齐（`ts/level/event/service=addon/pid/instanceId/requestId/...`，另带字段 `stack`）。`close` 在退出/reload 时 flush/close；写入失败后新事件继续尝试或走 stderr。Python 与 Node 的轮转文件命名不同是库能力差异，文档分别说明，不承诺跨实现相同文件名。

### D4：关联上下文与本地 trace

- `shared/observability/context.ts` 用 Node `AsyncLocalStorage` 保存不可变 `ObservationContext`：`requestId`、`hostId/sessionId/agentId/agentRole/parentAgentId/callId/turnId`、`jobId`、`addonRequestId`、`instanceId`、`route` 等可选字段。API：`runWithObservationContext(ctx, fn)`、`getObservationContext()`、`snapshotObservationContext()`、`withObservationContext(ctx, fn)`。上下文值在进入前规范化（trim、长度上限、拒绝控制字符；ID 字段最长 128，其他字段有界）；`requestId` 合法字符集 `[A-Za-z0-9._:-]{1,128}`，缺失或非法时生成 `req-<uuid>`。日志 adapter 的 mixin 在调用时读取当前快照，所以 `await` 后仍自动携带。
- **传播点**：
  - Host：plugin/tool 调用已运行在 `EXEC_CTX`（caller）中；`gateway-client` 为每个 Host→Gateway HTTP 请求（每次 attempt，包括重试）生成一个 `requestId`，加入 `x-request-id`，从 `EXEC_CTX` 取 caller 生成观察上下文，发起请求的过程与失败回执都带该 requestId。工具错误信封/文本保留 requestId 与 caller 摘要；若一次工具调用发出多个 HTTP 请求或重试，各 attempt 独立 ID，不合并为一个 ID。工具级失败回执使用最后一个失败 attempt 的 requestId，并在 `evidence.attemptRequestIds`（有界）和可读文本中列出相关先前 attempt ID；单请求工具的失败回执即使用该请求的 ID。多请求并发时各请求独立。
  - Gateway：router 为每个请求确定/生成 requestId 并在响应头 `x-request-id` 回显（包括未匹配路由、413、非法 JSON 等早期响应）；从 `callerHeaderSnapshot` 取 caller 字段构建上下文，在 ALS 中执行匹配/门禁/handler；最终日志用 observation 保存的快照，避免 finish 回调丢上下文。不要改动既有 caller 门禁的身份判定，只用于观测。
  - Gateway→addon：`AddonGateway.send`（及独立 broker，见 D6）生成 `addonRequestId` 作为 wire `requestId`，从当前上下文快照取 requestId/caller 存入 pending；超时、断连、写入失败、响应解析失败都同时带 `requestId`（Host/请求层）与 `addonRequestId`、`instanceId`、`code/stage`。addon Python 用 wire `requestId` 作为 addonRequestId 记日志，响应继续回显它。Engine 调用 addon 在 ALS 上下文中产生日志与错误，不改 tool 输入。
  - Job：`queue.submit`/`jobStart` 在提交处快照当前上下文，写 `JobRecord.trace = {requestId?, hostId?, sessionId?, agentId?, agentRole?, callId?, turnId?, submittedAt}`（全部可选，保持旧记录可读）。job 事件、worker 执行与 trajectory 使用显式 trace/绑定上下文，不依赖 detached 回调继承 ALS。Worker 子进程的 stdout/stderr/退出事件由 Gateway 侧关联到 job/worker 名字与可用 trace。
  - Trajectory：`trajRecord` 从 ALS 与显式参数取 requestId/caller/jobId/instanceId，参数先脱敏与有界；追加失败计数、记录 `trajectory_write_failed` 事件并降级状态，不影响工具结果。
  - CLI 的 `trace <id>` 读取三类本地文件：Node/addon JSONL 日志、JobStore `queue.json` 与 `events.jsonl`、trajectory JSONL。按已知 ID 字段精确匹配；若命中带多个 ID 的事件（如 addon_request_failed 同时有 requestId/addonRequestId/jobId），做一轮关联扩展把同一链条上的事件并进来；按时间排序输出 `ts, level, service, event, status/outcome, durationMs, errorCode, 关键证据`。这不是 OTel span，不收集/上报 span，不引入 traceId；日志缺失/轮转/读错误显式列入 `missingSources/notes`，不假装完整。

### D5：HTTP 请求终态单一 owner 与安全错误

- 新增 Gateway 内部 `HttpObservation`（建议 `runtime/http/observation.ts` 或并入 context 模块），每个请求恰有一个，由 router 入口创建、由响应协议收口；最终 flush 负责：写一条 `http_request_completed` 事件、调用注入的 metrics hook 一次、从 in-flight 表移除。`finish`/`close`/`error` 事件可能多次触发，用 once 守卫保证只 finalize 一次。
- **outcome 定义**（与 status 分离）：
  - `success`：已完整完成且 `status < 400`，且响应体不是 `ok:false`，没有 abort/stream 失败。
  - `http_error`：已发送/完成且 `status >= 400`（含 400/404/405/409/413/500 等）；日志同时带 status 与稳定 errorCode（若 envelope 有）；metrics 以 outcome 和 status 记录。
  - `business_error`：`status < 400` 但 JSON/NDJSON 终态为 `ok:false`（如 HTTP 200 的 status/act 失败、route 内部 catch 返回 500 则按 status>=400 记 http_error）。
  - `stream_failed`：NDJSON 已发头后 producer 抛错、终止行写失败或流写入失败；只记失败，不算成功。
  - `aborted`：客户端在响应完整结束前关闭连接（`res.close` 且未完成/请求 aborted）；即使 handler 之后正常返回也不再记成功。
  - 边界优先级：若同时发生，按“aborted（完成前断开）> stream_failed > business_error/http_error > success”归类；实际 HTTP status 单独保留为真实值（流已发头后仍为 200），绝不伪造为 500。
  - **实现方式**：`createContext` 把 `ctx.json`/`ctx.stream`/`ctx.raw` 绑定到该请求的 observation 和响应；router 自身的 404/405/409/413/非法 JSON/异常响应也走同一 observation/报告 helper，而不是裸 `json()`。观察响应对象：`json/raw` 发送前调用 `recordResponse(code,obj)`；`stream` 开始即登记 streaming 与 lastProgressAt，心跳写成功更新 lastProgressAt，producer 返回值/异常或终态写成功更新 outcome；socket 写失败/abort 捕获并标记，清除心跳；`res.close` 在完成前触发标记 aborted 并 finalize；`streamJson` 的 producer 捕获不再静默变成普通成功行：记录 error 事件（带 requestId、截断 stack、route），若连接仍可写则写一个规范失败终态——必须经 `shared/protocol/failure.ts` 的 `failureFromUnknown(error)` 或已登记 code 的 `failure()` 构造（失败体含既有必填字段与四问字段，requestId 放 details/evidence；`stream_failed` 只作为 outcome/reason 写日志、指标和 evidence，绝不是公开错误 code），否则仅记录；心跳写异常不再空吞，停止心跳并标记失败/中断。
- **未处理异常与 headersSent**：router 的 catch 统一走 `handleUnhandledError`：记录 `http_unhandled_error`（error + 截断 stack + requestId + route/method），若 `!res.headersSent && !res.destroyed` 发送稳定 Failure 信封（不包含 stack），否则不再写任何响应字节并安全结束/销毁连接。旧 `errorDetail(e)` 返回 stack 的行为从客户端响应中移除。**客户端、工具、作业与 stream 终态的所有错误信封必须且只能经 `shared/protocol/failure.ts` 的 `failure(code, details)` / `failureFromUnknown(error)` 构造，`code` 必须是 `contracts/source/errors.json` 已登记的值；保持既有必填字段（ok:false、code、error、hint、stage、http、retryable、root_cause、fix、fallback、evidence）及既有可选 message/next_action/detail/legacyAliases 语义，禁止另造一套可选字段或未登记 code 的 Failure。** requestId/addonRequestId/jobId、截断 stack/traceback 只通过 `details`/`evidence` 附加（如 `evidence.requestId`、`evidence.stack`、`evidence.traceback`），不泄露内部堆栈给客户端。既有测试若断言响应含 stack 或普通旧错误形状，须按新契约更新。
- **非法 JSON**：`middleware` 的解析改为显式结果（不再 `payloadOf` 返回 `{}` 继续执行）：仅对非 GET/HEAD 的 JSON body 解析，失败返回 HTTP 400，经 `failure('invalid_params', { error:'invalid_json', requestId, ... })` 构造（已登记 code 为 `invalid_params`，`invalid_json` 只是 error 细节，不新增/不登记为公开 code）；413 行为保留；路由期望对象/数组的校验不变，但不再把语法错误伪装成空 body。请求体大小上限保持。
- **route 归一化与指标标签**：route 来自 RouteSpec 的稳定 exact/prefix/registry 标识，不取原始 path/query；未匹配路径统一 `unmatched`；method 仅保留已知 HTTP 方法集合，否则 `OTHER`；errorCode 只进入日志字段，不做高基数指标标签。raw path 仍仅在日志的 route/url 有界字段中按需记录（默认不记 query 值中的 token）。
- **in-flight 可观察**：Observation 注册表按 requestId 保存 `{requestId, method, route, startedAt, lastProgressAt, streaming, hbMs}`；成功/失败/abort 移除；状态/健康可读取快照。流式心跳与写入更新 lastProgressAt，故正常长流不会因总时长被误报；非流式超过 5 分钟或流超过 `max(2*hbMs, 30s)` 无进展才报 stall（阈值在 D8 统一 policy；测试用注入时钟）。

### D6：Add-on 通道错误分类、pending broker 与握手状态

- `GatewayChannelError` 扩展为结构化错误：`{code, stage, message, instanceId?, instanceIds?, requestId?, addonRequestId?, retryable?, fix?, evidence?, cause?}`。code 区分传输类（如 `addon_timeout`、`connection_closed`、`addon_disconnected`、`addon_write_failed`、`addon_connect_failed`、`handshake_failed`、`ambiguous_instance`、`invalid_response`）与 addon 业务失败（`command_failed/internal_error` 等带 `stage:'bpy'`）；stage 区分 `transport`/`addon`/`handshake`/`bpy` 等。**这些是内部通道分类码，不直接充当公开 Failure code**；engine/tool/HTTP 对外仍必须用已登记公开 code 的 `failure()`/`failureFromUnknown()` 构造，内部通道码与两级 ID 放 `evidence.addonCode`/`evidence.requestId`/`evidence.addonRequestId`，不得把未登记内部码塞进公开 `code`。
- 把 pending 超时、断连清扫、写入失败、响应解析抽为 `runtime/transport/addon-requests.ts` 内的 `AddonRequestBroker`（拥有 pending Map、clock/timer、logger、metrics hooks），`AddonGateway` 组合它并负责 socket/instances；不再把 map+log+clock+write 作为 8 个自由函数参数到处传递。broker 提供测试可用的 `send(type,params,timeoutMs,opts,context)`、`handleResponse(connection,msg)`、`failForInstance(instanceId,reason)`、`close()`；测试通过公开构造/假连接驱动，不依赖 `Object.create(AddonGateway.prototype)` 或访问私有字段。
- 响应处理：保留 wire 既有成功结果形状；失败信封映射为 `GatewayChannelError` 或 addon failure 对象时保留 `code/stage/root_cause/fix/retryable/evidence/requestId(从 msg.requestId 作 addonRequestId)`，无消息时用 `code/type/requestId` 构成可诊断消息（禁止裸 `'addon error'`）；无效/空响应按 `invalid_response` 失败并记录；每次 send/超时/断连/解析失败都有结构化事件（含两级 ID）。pending 定时器在 resolve/reject/timeout/disconnect 全部清理，避免泄漏。
- 发送失败/超时/断连错误附带当前请求的 `requestId`（从发送时 ALS/显式上下文快照）与 `addonRequestId`、instanceId；engine `installAddonSend` 用 `classifyAddonFailure(err)` 依据 `instanceof GatewayChannelError`、`code`、`stage`、`retryable` 等结构化字段判定传输失败/超时/业务失败，彻底移除对 message 的中英文正则 `isTransportFailure`；普通 bpy 异常消息里即使含 `closed`/`socket` 也是业务失败，`ambiguous_instance` 则稳定归为传输/路由失败。engine 仍兼容维护旧 `metrics()` 字段（calls/errors/timeouts/inflight/lastCmd/lastError/lastDiagnosis），但按 outcome 分别计数并由事件/诊断暴露最近请求 ID；成功不无条件清空最近失败诊断（保留 lastErrorAt/lastOutcome 供查询）。
- 握手与连接：
  - 每个实例保存当前连接状态（connected/ready/lastSeen/lastHandshake）与历史 `lastHandshakeFailure`/`lastDisconnect`（code/message/at），不再用一个粘滞的 `lastHandshakeError` 同时充当当前状态与历史。连接成功/register 清当前错误并记录 connected 事件；断开清除 ready/实例登记、记录 `addon_disconnected` 原因与 at，健康由此报 addon 未就绪；重复/替换/rebind 握手被拒绝时记录 `addon_handshake_rejected`（含 instanceIds、code、原因）并更新历史/最近拒绝，不能因为旧拒绝阻塞之后成功的新实例，也不能在断开后仍把旧拒绝当“已就绪”。若其他实例仍 ready，整体 addon ready 保持 true，但拒绝/历史在 diagnostics 可见（warn issue 可选）。
  - Addon 日志状态：`AddonGateway` 只识别既有 event 帧的 canonical 事件名 `log_state` 并保存在实例视图/diagnostics；负载固定含 `logPath/pid/level/maxBytes/keep/degraded/lastError/instanceId`（`degraded` 为布尔，不另发 `log_degraded` 事件），不新增命令、不改 wire 帧结构。该状态用于健康 `addon_log_degraded` 与 CLI 展示。

### D7：Job/Worker/Headless/Trajectory 数据完整性与关联

- **Job**：`JobRecord` 新增可选 `trace`（D4）与 `promoteError?/lastErrorAt?` 等诊断字段；`JobQueue.submit` 在提交处捕获 ALS caller/requestId，`queue.json` 持久化时保持旧记录可读。事件（`events.jsonl`）增加结构化字段而不是只写字符串：`job_submitted` 含 jobId/kind/trace/queuedAt；状态事件含 from/to/at、trace；`job_finished` 含 outcome/exitCode/errorCode/durationMs/queueWaitMs/trace。队列新增 `stats()`（或等价只读快照）：`{queued,assigned,running,completed,failed,canceled,capacity,oldestQueuedAt,oldestRunningAt,lastProgressAt,promoteFailures}`，在状态迁移/提交/完成/失败时更新 lastProgressAt；失败/取消的 promote、清理与持久化错误保留原因（如 `promoteError:{message,code,at}`、`storageError`），不只是 `skipped:'promote_failed'`。`JobStore` 读取 `events.jsonl` 的坏行跳过并把原行隔离/记录（corrupt 计数 + 样例 + 事件），不静默；`queue.json` 损坏已有 rename 逻辑保留并记录；persist/rename 失败进入诊断计数与事件。旧数据与状态机不变。
- **Worker**：`WorkerRecord` 增加显式 `state`（`stopped|starting|ready|busy|stopping|exited|failed`，保留旧 `ready` 字段同步）、`lastExit:{code,signal,at}`、`lastErrorAt`、`startedAt/startDeadlineAt`、捕获元数据 `stdout/stderr`（tail 字符串兼容 + `totalBytes/capturedBytes/omittedBytes/truncated/path?`）。启动成功后仍挂接子进程退出监听（不只在启动 Promise 未 settle 时），退出时立即清 ready、记 lastExit/lastErrorAt、状态置 exited/failed（显式 stop 为 stopped），写 `worker_exited` 事件（pid、code、signal、name、trace 可用字段）并计数；health 用显式 state/lastExit 判断 `worker_dead`，不依赖 `ready && !alive`（该组合在真实退出路径不可达）。启动失败区分 errno/阶段并保留 stderr 尾部与捕获元数据。stdout/stderr 累积有界（滚动 tail，stdout 协议行另设最大帧长度），不能用无界字符串拼接。
- **Worker RPC**：使用增量 UTF-8 解码（如 `StringDecoder('utf8')` 或按 Buffer 累积至完整行再解码），不再逐 chunk `toString('utf8')`；监听 socket `end`/`close`/`error`，未收到完整响应即 `reject`，其内部结构化原因 `rpcReason` 为 `worker_closed` 或 `worker_eof`（附 name、已读字节、malformedLines、stderr 尾部），立即清定时器；`worker_closed`/`worker_eof` 是内部 RPC 原因码，不是公开 Failure code；对外失败信封/回执必须映射到已登记公开 code（例如 `addon_error`/`job_execution_failed`/`internal_error` 中语义匹配的既有码），并把 `rpcReason` 放入 evidence；非法 JSON 行计数（含样例摘要）并继续等合法响应；超时错误与 EOF 错误区分；失败事件/指标记录 RPC outcome。`workerStop`/`workerReset`/reaper 的 catch 不再空吞，记录事件并保留 lastError。
- **Headless / ProcessSupervisor**：`ProcessSupervisor` 保持现有的进程树管理、超时、ring 与 `ENOENT/EACCES` 分类职责；扩展输出结果与回调暴露 `totalBytes/capturedBytes/omittedBytes/truncated`（cap 262144 保持）及日志文件路径；`headless/process.ts` 的 stdout/stderr 累积与日志流写入使用同一有界捕获与元数据，写流失败记录 `log_capture_failed` 并保留内存尾部；`logs.ts` 回退日志写失败不再静默返回 null，要在结果/事件记录原因。`headless/failure.ts` 的 classifyFailure 读取 `spawnErr.code`/ProcessSupervisor Failure 的结构化字段：ENOENT→已登记的 `blender_exe_missing`（stage config）；EACCES/EPERM 或其他非 ENOENT spawn/预检失败→复用已登记的 `job_spawn_failed`（通过 `failure('job_spawn_failed', details, { stage:'spawn' })`，可覆写 root_cause/fix 并在 evidence 保留原始 errno/command/cwd），不新增错误码、不把其他失败标成 missing；超时/退出码失败不伪装成成功。
- **Trajectory**：`trajRecord` 先对参数做键+文本脱敏再截断 `args_head`（保持现有长度上限并加截断标记），附加 requestId/caller/jobId/instanceId 等可用字段；写/轮转失败增加计数器、记录事件并写入诊断降级，绝不向业务抛错；导入/加载轨迹失败同样只影响旁路并在 CLI/诊断中标注。计数器可从 app diagnostics/CLI summary 读取。
- **Python 业务域**（`geometry/generator.py`、`workflow/asset/scan.py`、`workflow/audit/mesh.py`、`kernel/runner.py`）：
  - generator：`_load_sidecar`/`_save_sidecar` 不再吞异常返回空/False；保存失败必须让 `generator_save` 返回失败（`ok:false` + code/error，不宣称 metadata 已保存）；`generator_list` 目录读取失败返回结构化失败而非空列表 `ok:true`；单个资产 sidecar 缺失/损坏/源文件 hash 失败以 warnings/errors 列出（含名称与原因），不静默丢弃。
  - asset scan：`list_assets` 目录/集合读取失败传播为结构化失败或带明示错误的 partial 结果（按现有 API 契约；不得返回无解释的 `ok:true` 空列表）；单资产坏数据保留其他可读资产并附 warning/error。
  - `purge_orphans`：每次 `coll.remove` 失败收集 `{name,error}` 到 `failed` 数组，结果包含 `removed/failed`，有失败时 `ok:false`（或契约等价失败标志）+ `partial:true`，不把失败当成功清理。
  - `dsh_loop_sync`：进度写入失败记录到结果/状态（`progressErrors` 计数与 `lastProgressError`，并写 stderr/日志），循环继续运行而非静默丢弃；测试用只读/故障写注入验证。

### D8：Gateway 指标、健康与静默检测

- **私有 Registry**：每个 Gateway App 创建独立 `prom-client.Registry`，`collectDefaultMetrics({register})` 收集事件循环/GC/堆/进程指标；不使用全局 `register`，不暴露新 HTTP 端点；`/status` 的 `diagnostics.metrics` 输出 `registry.getMetricsAsJSON()`（或等价结构化快照）和 `collectedAt`。默认不自动推送、不上报。
- **指标目录（名称固定，标签只允许低基数值）**：
  - HTTP：`dsh_gateway_http_requests_total{method,route,outcome}` Counter；`dsh_gateway_http_request_duration_seconds{method,route,outcome}` Histogram（buckets `[0.01,0.025,0.05,0.1,0.25,0.5,1,2.5,5,10,30,60,120,300]`）；`dsh_gateway_http_inflight_requests{kind}` Gauge（`kind=http|stream`）+ in-flight 明细在健康/状态快照（不把 requestId 放指标标签）。每次 finalize 一次：requests counter +1、duration observe 一次（失败/中断样本也 observe）、inflight 递减。route 只用归一化路由/RouteSpec 标识/unmatched；method 白名单；outcome 为 D5 枚举。
  - Addon/Engine：`dsh_gateway_addon_requests_total{outcome}` Counter（outcome: success/business_error/transport_error/timeout/disconnected/invalid_response）；`dsh_gateway_addon_request_duration_seconds{outcome}` Histogram；`dsh_gateway_addon_inflight` Gauge；不把 type/op 原始字符串作为无限标签（如需可见放日志/状态）。
  - Jobs/Queue：`dsh_gateway_jobs{state}` Gauge（只表示当前队列快照中各状态的 job 数量，state 固定六态 `queued|assigned|running|completed|failed|canceled`，六个数都从 `queue.stats()` 同步设置，终态只统计仍在当前队列快照中的记录）；`dsh_gateway_queue_depth` Gauge（`queued+assigned+running`）；`dsh_gateway_jobs_submitted_total{kind}` Counter；`dsh_gateway_jobs_finished_total{kind,outcome}` Counter；`dsh_gateway_job_duration_seconds{kind,outcome}` Histogram；`dsh_gateway_queue_capacity` Gauge；`dsh_gateway_queue_oldest_wait_seconds` Gauge；`dsh_gateway_queue_promote_failures_total` Counter（只在队列 promote 失败迁移递增，不属于 Addon/Engine）；kind 只允许 `render|headless|unknown`（未知归 unknown），outcome 固定枚举。**刷新规则：`jobs{state}`、`queue_depth`、`capacity`、`oldest_wait_seconds` 等 gauge 在每次 HealthMonitor 采样和每次 `/status` 读取快照前调用 `queue.stats()` 重新计算（不要依赖状态迁移触发后才刷新；oldest_wait 随时间变化）；计数器只在状态迁移/事件发生时递增，不能由 gauge 刷新重复加计数。**
  - Workers：`dsh_gateway_worker_state{state}` Gauge（worker 数量按显式 state）；`dsh_gateway_worker_rpc_total{op,outcome}` Counter（op 白名单 internal exec/see/watch/reset/status/start/stop，其他归 other；outcome success/error/timeout/worker_closed/malformed）；`dsh_gateway_worker_rpc_duration_seconds{outcome}` Histogram；`dsh_gateway_worker_malformed_lines_total` Counter；`dsh_gateway_worker_exits_total{reason}` Counter（reason 固定 exit/error/stop/spawn_failed）；`dsh_gateway_worker_starts_total{outcome}` Counter。
  - 日志/健康：`dsh_gateway_log_degraded` Gauge（1/0）；`dsh_gateway_health_ready` Gauge；`dsh_gateway_health_issues{code}` Gauge（仅固定 issue code 集合）；`dsh_gateway_health_collector_failures_total{collector}` Counter（collector 名固定）；`dsh_gateway_trajectory_write_failures_total` Counter；`dsh_gateway_addon_log_degraded_instances` Gauge（数量，不用 instanceId 标签）。
- **健康模型**：
  - 新 `HealthService`（`runtime/core/observability/health.ts`）持有注入的采集器、时钟、策略与日志器；`HealthCollector = { name, collect(): CollectorResult | Promise<CollectorResult> }`（登记到 HealthService 的所有 collector 都视为 required，没有可选的第三态）；`CollectorResult = { status:'ok'|'warn'|'error', issues: Issue[], evidence? }`；`Issue = { code, severity:'warn'|'error', source, message, evidence?, at }`。`HealthService.snapshot({fresh?})` 对每个 collector 单独 `try/catch`，并给每个 collector 的同步/异步采集套上 `policy.collectorTimeoutMs` 超时（`Promise.race` 后清除定时器）；任何抛错、超时或非法结果变成 `health_collector_failed`（severity error，source=collector 名，evidence 含错误/超时摘要），并继续执行其余 collector；不得用 0/空默认值覆盖。`ready = 所有 collector 都成功完成且没有 status='error' 的 collector 且 issues 中没有 severity='error' 的 issue`；若 collector 返回 `status='error'` 却没有 error issue，按非法结果转为 `health_collector_failed`。`status = ready ? 'ready' : (核心 addon/bpy 不可用 ? 'not_ready' : 'degraded')`（仅用于人类展示，`ready` 为契约布尔）。快照缓存短暂 TTL（约 500ms–1s），`/health`/`/status`/`/doctor` 的就绪与 health 字段读同一 snapshot/service；**HealthService 计算就绪绝不向 Blender 发命令，`/health` 从不主动探测 Blender**。
  - **bpy 证据缓存（F-01 的显式设计）**：基线没有可读取的 bpy 缓存；本变更新增 App 拥有的 `BpyEvidenceCache`（`runtime/core/observability/bpy-evidence.ts`），由组合根注入 engine/status/doctor 与 health collector。每次真实 bpy 命令或真实探测的结果更新 `{instanceId, ok, checkedAt, source, errorCode?, error?}`：成功记 ok=true，bpy 阶段失败记 ok=false，addon 断连/实例替换清空对应 instanceId 的条目；禁止从 addon 握手、HTTP 可达或实例数量推导 bpy 成功。`bpy` collector 只读该缓存：无条目、`instanceId` 不匹配、`ok=false` 或 `now - checkedAt > policy.bpyEvidenceMaxAgeMs`（默认 30000ms，注入时钟）时产生 `bpy_not_ready`，evidence 写明 `missing/stale/not_ready` 与 instanceId/checkedAt/source。`/health` 只读；`/status`、`/doctor` 如需保留既有 legacy live 探测字段（region、flags、集成检查等）可按原逻辑调用 Blender，但这些调用的结果只更新缓存并作为 legacy 字段返回，其 readiness/health 必须在探测后从 HealthService/同一缓存读取；任何路径不能把一次 live 探活/握手本身当作 bpy 就绪证据。
  - 固定 issue 码与 severity 映射：以下为 error（使 ready=false）：`health_collector_failed`、`addon_not_ready`、`addon_handshake_failed`、`bpy_not_ready`、`engine_inflight_overdue`、`queue_stalled`、`worker_dead`、`worker_start_stalled`、`event_loop_lag`、`http_request_stalled`、`stream_stalled`、`log_writer_degraded`、`addon_log_degraded`；`trajectory_write_failed` 固定为 **warn**（可见但不单独使 ready=false）。除上述固定码外不得新增未列举的 issue code；`health_issues{code}` 指标只接受此集合。
  - 采集器（每个都只读内存快照/已有缓存，不阻塞 I/O；登记为 required collector）：`addon`（ready 实例数、当前连接状态、最近握手/断连历史；无 ready 实例→`addon_not_ready` + 最近原因；仅历史拒绝且当前有 ready 实例时不阻塞 ready，但历史记录在诊断；握手被拒但无 ready→`addon_handshake_failed`）；`bpy`（只读上述 `BpyEvidenceCache`；无/过期/不 ok→`bpy_not_ready` + 原因；不把对象强转 truthy，也不在 collector 内发命令）；`engine`（inflight 记录含 startedAt/deadline/timeoutMs/requestId/type/instanceId，`now - startedAt > timeoutMs + policy.inflightGraceMs` 报 `engine_inflight_overdue`；默认 grace 5000ms，实际阈值使用 policy，不仅写文案）；`queue`（`queue.stats()`：queued>0 且 running===0 且 `now-oldestQueuedAt > queueStallMs` 报 `queue_stalled`，证据含 queued/running/capacity/oldest；running 正常长任务不被误报；assigned 长期无法进入 running 可按 threshold 报告；stats() 抛错走 collector_failed）；`workers`（任一记录 state 为 exited/failed/意外丢失→`worker_dead` 并附 lastExit/stderr 摘要；starting 超过 startDeadline+race→`worker_start_stalled`；显式 stopped 不报）；`events`（事件循环延迟采样 p99/max 超阈值如 500ms→`event_loop_lag`，或读取 prom-client/node 默认延迟指标；监控器可注入采样）；`http`（ObservationRegistry 中非流式 >5 分钟或流 `now-lastProgressAt > max(2*hbMs, 30s)` → `http_request_stalled`/`stream_stalled`，附 route/requestId/elapsed；正常心跳持续更新 progress，长流不误报）；`logs`（logger.status().ready===false 或 degraded→`log_writer_degraded`，附 lastError/dir；AddonGateway 任一连入实例 logState.degraded→`addon_log_degraded`；trajectory 写失败计数>0→`trajectory_write_failed`（固定 warn，至少可见，不使 ready=false））。
  - 默认 policy（模块常量、通过构造注入可覆盖，测试用注入时钟）：`inflightGraceMs=5000`、`queueStallMs=5000`、`workerStartGraceMs=5000`、`workerStartTimeoutMs=90000`、`eventLoopLagThresholdMs=500`、`httpRequestStallMs=300000`、`streamIdleFloorMs=30000`、`monitorIntervalMs=5000`、`snapshotTtlMs=1000`、`collectorTimeoutMs=500`、`bpyEvidenceMaxAgeMs=30000`。`httpRequestStallMs` 高于常见同步调用超时，流式长任务用心跳而不是总时长。
  - 监测：`HealthMonitor`（`monitor.ts`）在 App start 后启动 `setInterval` 并 `unref()`，stop 时清除并等待在途采样结束（或避免更新已停服务）；每次采样调用 HealthService，**同时调用 queue metrics 刷新入口用 `queue.stats()` 重算 queue gauges**，再更新 metrics gauges（ready/issues/collector failures），仅当 `ready` 或排序后的 issue code 集合变化时写一条 `health_changed`（added/removed codes、ready、checkedAt），不每轮刷屏；初始采样/首错也记录一次。停止/重启幂等。
  - 响应形状：`/health` 保留旧字段（`ok:true` 作为 liveness、backend、provenance、rtt 等）并附加 `live:true, ready, status, checkedAt, readiness, issues, collectors`；`/status`、`/doctor` 保留旧字段并附加 `readiness` 与 `diagnostics:{health, metricsSnapshot, log, addonLogs, storage, trajectory}`（doctor 可只放摘要，避免无限大）；`/status` 读取 metricsSnapshot 前也调用 queue gauges 刷新；`/host/state` 对内部读取失败不再伪装默认真实值，添加 `diagnostics.degraded/errors`（保留原有字段形状，失败数据字段为 null/空但带 error 说明）。supervisor 探活只把 typed 探活的失败原因写入事件/`lastFailure`，不以 Blender 未就绪触发 Gateway 重启，只有 HTTP 探活连续失败才按既有预算重启。
- **Host 探活与错误保真**：`gateway-client` 的 `health()` 返回 `HealthProbeResult`（成功含 payload/status/durationMs/requestId；失败含 `reason:'timeout'|'connect'|'http_status'|'malformed'|'unknown_occupant'`、httpStatus、contentType、有界 raw 摘要、durationMs、requestId）；supervisor 使用并记录，watchdog 判据仍是“可解析/可用的健康结果”，但失败原因可查，不再只返回 `null`。`gateway-client` 的 requestJson/ndjson/bytes：统一注入 x-request-id 与 caller headers；非 JSON 响应保留 `httpStatus`、`contentType`、`rawExcerpt`（≤512，脱敏）、`parseError`，不把 502 HTML 说成笼统 unreachable；工具层 `src/tools/**` 投影错误时保留 requestId/addonRequestId/jobId/stage/root_cause/fix/retryable/evidence（证据仍按脱敏/有界规则，不因清理 stack 丢根因）；`py_error` 从结果中的 traceback/exception 字段提取有界摘要并保留 requestId，不只是一行 `str(err)`；结构化 `evidence.traceback` 必须用 `sanitizeTraceback(text, max=4000)`（D2）脱敏并保留帧/异常类型，message/errorLine 沿用现有去堆栈摘要。Host 在收到工具失败/未处理错误时写 `tool_failed` 事件，并让失败回执文本含可读 ID 与下一步提示；工具失败信封仍须由既有 `toolError`/canonical Failure 构造，新增 ID/evidence 不改变错误 code 表。

### D9：Python addon 日志与异常证据

- `log_setup.py` 公开：`configure_addon_logging(instance_id, ...)`（幂等，返回状态/logger）、`get_logger()`、`get_log_state()`、`log_event(level, event, **fields)`、`flush_logs()` / `close_logs()`、`format_traceback(exc)`（≤4000 字符）。只用标准库；文件 handler 以延迟创建/可写检测初始化，不可写或 `emit` 异常捕获后写限频 stderr、设置 `degraded=True,lastError`，绝不让日志失败冒泡成业务失败。默认级别/阈值/保留份数读取与 Node 同名 env；实例 id 清理为安全目录名片段（允许字母数字、`_.-`，其余替换为 `_` 并限制长度），目录为 `<base>/<safe-instance>/`，固定打开 `addon.log`（不把 pid 放进基准文件名；同一实例由握手保证单活跃 writer，重启复用同一文件），启动时按 mtime 清理该目录中超出 `keep` 的旧轮转 `addon.log.N`（保留最新 keep 个加当前活跃文件，绝不删当前文件或其它实例目录；清理失败只降级并写 stderr）。`RotatingFileHandler` 的 backupCount=keep。
- `failure.py` 的 `failure()` 保持既有键（status/ok/code/stage/fix/retryable/message），允许附加 `evidence`（含 `traceback`）；`dispatch/__init__.py` 的 handler 异常分支生成 `internal_error` + `evidence.traceback=format_traceback(exc)`，记录 `command_failed`（requestId/command/instanceId/stage/耗时/error_code），并继续返回带 wire `requestId` 的响应。`commands/core/__init__.py` 的 execute_code 失败路径沿用旧返回字段，同时记录结构化事件（不改变用户脚本输出形状）。
- `session/dispatcher.py`：tick 活动/状态同步/pause/presence/human_edit/队列拒绝/响应发送的所有 `except` 不再 `pass`/只 print；统一 `log_event('error'|'warn', ...)`。主线程 tick 的重复异常采用首错立即记录 + 窗口节流（例如每 5s 或每 100 次最多一条，事件带 `suppressed` 计数），tick 继续；human_edit drain 发送失败不丢数据并记录；队列拒绝发送失败记录错误；连接建立/关闭/重连/握手拒绝/settings 更新失败在 `connection/gateway.py`/`server.py` 记录含 instanceId/原因（settings 事件名用 `gateway_settings_update_failed` 避免旧门禁 token）。连接建立/重连/状态变化时通过既有 event 帧发送 `log_state` 负载（logPath/pid/level/maxBytes/keep/degraded/lastError/instanceId），不新增命令/不改变 protocol 13；Gateway D6 接收并用于健康/诊断。
- 更新 addon 包内文件时重建 `blender/addon/dsh_blender_bridge.zip`（通过 `npm run build:extension`，不手改二进制），更新 Python packaging 计数/条目断言；单元测试可用 fake-bpy 环境与临时目录验证 JSON 行、轮转、降级、traceback、tick 节流、连接事件（不要求真实 Blender，真实 Blender E2E 不在此自动化范围）。
- Python 业务域按 D7 最后一条实现，返回结构与现有 API 契约兼容（新增错误/警告字段，旧成功字段保留）；为新失败路径写单测（monkeypatch 故障）。

### D10：离线诊断 CLI 与诊断面向人与 Agent

- CLI 使用 Node 内建参数解析，无新第三方 CLI 框架；入口 `runtime/diagnostics/cli.ts`，`package.json` 加脚本 `"diagnostics": "node lib/runtime/diagnostics/cli.js"`（仅在 T8.1 加入；不新增 tool/route）。通用参数：`--home <profile-home>`（默认按现有 home 解析规则，不写文件）、`--json`、`--help`；home 参数无效/不存在目录退出码 2，未知命令/非法参数退出 2，命令执行 I/O 失败（如 collect 目录不可写）退出 1，成功完成退出 0（缺失可选数据写入 notes，不算失败）。`--help` 退出 0 并列出命令/选项/退出码。
- `summary`：只读扫描 `<home>/logs/{host,gateway,bootstrap}`、`<shared>/runtime/logs/addon`（或 `DSH_BLENDER_ADDON_LOG_DIR`）与 `<home>/queue/{queue.json,events.jsonl}`、trajectory；列出解析后的路径/存在性/大小/最新文件、日志级别配置（来自 env 解析，不依赖 Gateway）、最近 error/warn 事件摘要（按时间尾部有界）、队列计数/状态（从 queue.json/events 可读部分，标注可能滞后于未落盘状态）、trajectory/坏行/降级提示（如能从数据判断）、缺失来源说明。明确标注“离线快照，不含运行中进程内存指标/实时健康”；不探测端口、不发 HTTP。
- `trace <id>`：校验 id（非空、≤128、安全字符）；读取日志文件（含轮转编号文件，按 mtime/编号顺序）与 job/trajectory 文件，按 D4 合并、去重（同一事件跨文件只出现一次）、排序；输出默认人类可读表（限制默认 500 条，`--limit` 可设 1..5000）或 `--json`；每条含时间、service、event、level、关键 ID、outcome/status/duration/error 摘要；显示读取的来源与 `missing/truncated` 说明；无匹配返回 0 并明确提示；读取单文件错误记录 notes 不崩溃整条命令（若所有来源不可读可返回非 0）。CLI 自身读取时再次应用脱敏与长度上限（双保险）。
- `collect --home <home> --out <dir>`：`--out` 必需（不接受网络目标）；在本地目录生成 `manifest.json` 与包内文件：对每类来源取有界尾部（例如每文件最多 1 MiB、总计约 10 MiB，具体常量写文档/测试），经脱敏；只读日志/队列/事件/trajectory/最近错误摘要，绝不复制原始图片、完整脚本、请求体或凭证；manifest 含 schemaVersion、生成时间、平台/Node/插件版本（从 package.json 本地读取）、每个来源的原始路径/包含字节/是否截断/原文大小/跳过原因、CLI 退出状态；不发起网络请求、不调用 Gateway。输出目录创建/写入失败退出 1 且不留下半写 manifest（临时文件+rename 或失败清理）。
- **Presenter/TUI**：`src/tools/session/presenter.ts` 对 `readiness.bpy`/`readiness.addon` 等做类型安全读取：布尔值直读；对象读取 `ok` 布尔（或 `.ready`），没有则显示 unknown，绝不以对象真值显示 ready；status/doctor 输出包含 health issues（code/severity/message/最近证据摘要）、ready/checkedAt、日志目录、指标摘要可读行，控制长度；TUI footer/状态栏显示 degraded/未就绪与 issue 数（数据来自既有 status 结果，不新增请求）。失败工具回执（T2 起）在文本和结构化字段带 requestId/addonRequestId/jobId 与下一步行动（status/doctor/diagnostics trace）；保持旧文本兼容，不增工具参数。

### D11：测试、文档与打包验证策略

- 每个领域切片按失败优先补测试：真实 pino-roll 使用临时目录、等待 ready、带超时 flush/close；轮转测试在 Windows/Linux 都可跑（paced 写入 + 明确关闭，不依赖未测 frequency）；应急/降级用“目录位置为文件”等跨平台故障注入；pino-roll 编号隔离验证同父目录不同 writer 子目录互不影响。HTTP 行为用真实 `http`/fake req/res 与集成 app（测试 logger 用真实 pino 到临时目录，默认生产入口不产生测试文件）；abort 用真实 socket destroy 或带 close 事件的 fake res 并断言最终事件/指标恰一次。健康测试用注入时钟与可抛错 collector；worker RPC 用本地 TCP server 发送拆分 UTF-8、提前 FIN、非法行；Python 测试用 stdlib/tempfile/monkeypatch；CLI 用临时 profile home 夹具运行编译产物或 tsx/vitest 导入，断言 stdout、退出码与文件/manifest。
- 文档归属：T1 落 ADR-0016（记录上述决策、pino-roll 软阈值/就绪/目录/关闭/强杀边界）、`docs/adr/README.md` 索引、`docs/architecture.md` 模块边界与依赖、`docs/配置参考.md` 日志 env/默认值/范围/软阈值；后续各组在 `docs/架构`/操作教程/配置参考中各自增量补自己引入的行为（Host 日志与 supervisor、HTTP 观测与 requestId、addon 通道与分类、job/worker/headless、健康/指标快照、addon 日志 env、Python 业务错误、CLI、presenter/TUI、打包依赖），不把文档集中在最终组。最终组只做全量集成校验和文档契约/行号相关测试的收尾。文档契约测试 `tests/contract/docs-observability.test.ts` 从 T1 起存在，随各组更新断言。
- 打包：`scripts/install-smoke.mjs` 在干净安装的 prefix 内用装好的 package path 执行一个小型 Node 脚本（或脚本内直接动态 import 安装产物），从无关 cwd 导入日志适配器、写一条事件并等待 flush/close，验证日志在指定临时 profile 目录中为合法 JSONL；同时运行安装后的 `lib/runtime/diagnostics/cli.js --help` 并断言退出 0；检查安装的 package.json dependencies 精确含三个库；保留现有入口/client/addon zip/helper 检查。最终全量 `npm run gate` 在当前改动后的环境（Windows 原生；必要时 WSL Linux 复跑日志与打包测试）通过，`openspec validate local-observability-foundation --strict` 通过。

## Risks / Trade-offs

- **[pino-roll 软阈值与突发放大]** → 文档、ADR 与健康状态明确 `softLimit`，不宣称硬上限；保留份数仍受 limit 约束；测试覆盖 paced 与 burst 场景，若业务需要硬字节上限再单独立项，不在此处自研轮转。
- **[异步 transport 在强杀时丢尾部]** → 启动早期/致命错误走同步应急文件/stderr；正常关闭 flush→end→等 finish/close；文档明示 SIGKILL 不保证；Windows 探针结果纳入测试注意。
- **[启动 ready 延迟（约 0.1–0.5s）]** → `whenReady` 有 5s 超时；超时/失败显式 degraded 并继续应急通道，不挂起启动；Gateway/Host 不在 ready 前写常规日志，避免未就绪大批次。
- **[独立目录与 removeOtherLogFiles:true 会清理该目录旧日志]** → 每个 writer 独占 `logs/host` / `logs/gateway`，应急文件放 `logs/bootstrap`；文档提醒用户勿往专用目录放手写日志；Python 用自身 backup 文件，不依赖 pino-roll 扫描。
- **[真实库升级/解析风险]** → 三个依赖精确锁版本、`pino-roll` 无类型只经适配器使用、打包 smoke 从安装目录且无关 cwd 实测、Windows/Linux 跨平台单测；升级需跑专项测试。
- **[健康误报或漏报]** → 所有阈值集中 policy 并可注入时钟；只读内存/缓存、不访问 Blender；流式用心跳/进展而非总时长；worker 用显式状态机与退出事件；collector 异常变成显式 issue；测试覆盖正常长任务不误报与静默停止能报。
- **[高频日志/内存/磁盘开销]** → 默认 info；成功 addon 细粒度仅 debug；字段/行预算有界；轮转/保留有界；health 约 5s 一次且不阻塞关键路径；诊断快照仅在请求/工具读取时序列化。
- **[ALS 在 detached 回调/子进程中丢失]** → 关键异步边界（job 提交、addon pending、HTTP observation）显式快照/绑定；worker 日志在 Gateway 侧以 worker/job 标识关联；CLI 明示缺失关联的局限。
- **[脱敏规则漏网或误伤]** → 双层（key + text）并把脱敏放在截断之前；避免误伤 sessionId/callId；测试覆盖嵌套 JSON/引号键/Bearer/sk-/URL query、循环引用、数组；CLI/collect 再应用一次；不以 pino redact 配置为唯一依赖。
- **[Python 多实例日志共写]** → 文件名含实例 + pid，每进程 own handler；不共享写文件；日志目录不可写显式降级；zip 重新生成并跑 extension-unit/packaging 测试。
- **[指标基数/注册表污染]** → 每 App private Registry；route/method/kind/outcome/op 全部白名单归一化，ID 与路径不入标签；不新增路由；测试随机路径与多 App 隔离。
- **[监控快照与 HTTP 路由测试耦合]** → 新字段附加性保留旧字段，先更新契约/集成测试理解；不改变 29 路由/工具计数；`status` 返回业务失败仍按 D5 归类为 business_error。
- **[旧 Harden 残留污染]** → 已在提交本规划前归档到仓库外并清理旧 Harden 的工作树/索引与旧 change；本 change 文件独立。如果 apply 时发现旧 Harden 文件或暂存记录回潮，停止并请用户确认处理，不混入提交。

## Migration Plan

1. **仓库清理（已完成，不计入功能提交）**：按用户确认，旧 Harden 的 99 个暂存文件完整副本与 binary patch、旧 `harden-observability-and-debuggability` change、旧审计/ADR 及旧的忽略编译产物（原 `lib/`）已归档到项目上层 Local Workspace 的 `D:/Workbench/Agent/Local Workspace/local-workspace/archive/dsh-blender-plugin/dsh-blender-plugin-harden-archive-20261228-2132`；随后已退出暂存、恢复被修改的跟踪文件到 HEAD `3b00dbfc`、删除旧 Harden 新增文件与空目录，使工作树/索引干净，只保留并提交本 change 的规划文件。之前的相关备份也保留在同一归档目录的 `dsh-blender-plugin-wip-20261228-1955`。两份归档原先误放到 C 盘临时目录，现已迁到该位置并移除 C 盘副本。apply 无需重复清理；若发现旧 Harden 回潮则停下报告。
2. **按任务组顺序实现并提交**：每组任务一任务一 commit（提交信息带 `AI-Assisted: DeepSeek Harness (deepseek-flash)`），Scope 外文件不夹带；先写失败测试，再实现，文档和测试随所属组落地。建议顺序：T1 日志内核/依赖/边界 → T2 Host 日志/探活/错误保真 → T3 Gateway HTTP → T4 addon/engine 关联 → T5 jobs/workers/headless/trajectory → T6 指标/健康 → T7 Python addon/业务域 → T8 CLI/呈现 → T9 打包与全量集成校验。T1 的 ADR 与配置文档、T2 的 Host 排障文档、T3 的 HTTP/requestId 文档、T4 的关联/错误分类文档、T5 的作业/worker/headless 文档、T6 的健康/指标运维手册、T7 的 addon/Python 排障与配置文档、T8 的 CLI/呈现使用说明随任务提交；最终组不补欠账。
3. **兼容与回退**：公共 HTTP/工具/协议/路由计数不变；旧 JobStore 记录与旧响应字段保持可读，新增字段可选。每组改动可独立 revert；若 pino 日志接入出现问题，组合根可暂时注入 no-op logger，业务调用不受影响（但健康会显式标记缺失/degraded，不能当常驻生产状态）；prom-client 仅 Gateway 本地，回退不涉及数据迁移；Python addon 回退需重建 zip。旧 Harden 永不提交。
4. **验收**：全量 `npm run gate` 通过（含类型检查、unit/integration/contract、Python、extension check、格式/结构/函数预算、package/smoke/install）；Windows 原生验证日志轮转/打包；必要时 WSL Linux 复跑日志与打包单测。通过后在用户确认下归档本 change 并核对归档结果（follow-up，不在此规划阶段执行）。

## Open Questions

无阻塞性开放问题。可延后调优的非阻塞项：健康阈值（如队列/停滞/事件循环）与日志默认 5 MB×3 可在真实使用中按数据调整，但不改变接口或规格；`pino-pretty` 仅作为开发者可选工具，不纳入运行时范围。
