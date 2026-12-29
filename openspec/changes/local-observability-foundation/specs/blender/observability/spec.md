# Spec Delta

## Purpose

为 dsh-blender-plugin 定义纯本地的可观测与可调试行为：让人类和 Agent 通过统一关联标识、结构化事件、可信健康、本地黄金信号与离线诊断入口，定位一次失败或静默停止的完整路径和证据，同时不向外部上报任何遥测，也不依赖宿主内部诊断实现。

## ADDED Requirements

### Requirement: 本地诊断不上报且不依赖宿主内部

系统产生的日志、指标、trace、健康与诊断包 MUST 只写本机磁盘或进程内快照；MUST NOT 向远端或宿主产品/会话遥测通道上传，也 MUST NOT 读取或修改宿主的日志、Session 导出或 Inspector。跨层关联只使用插件既有的 caller headers 与本地插件数据。

#### Scenario: 没有网络遥测
- **WHEN** 正常调用工具并触发日志、健康与指标输出
- **THEN** 数据只进入本机文件或内存快照，不产生出站遥测连接或宿主遥测 API 调用

#### Scenario: 宿主不在场也能读取历史诊断
- **WHEN** Gateway 或插件曾产生本地日志，随后 Gateway 不可达
- **THEN** 诊断 CLI 仍读取本地文件并给出历史摘要与时间线，且明确标注这不是实时健康

### Requirement: 结构化诊断事件

诊断日志 MUST 为单行 JSON 对象，至少包含 UTC 时间、级别（debug/info/warn/error）、事件名、服务名、进程标识以及当前可用的关联字段。级别过滤 MUST 在写入前生效；序列化或写入失败 MUST NOT 向业务调用方抛错，且必须以显式降级状态暴露。

#### Scenario: 事件包含基础字段
- **WHEN** Host 或 Gateway 产生一条诊断事件
- **THEN** 落盘的一行可被 JSON.parse，包含时间、级别、事件名、service、pid 与当前关联字段

#### Scenario: 写入失败不影响业务但可见
- **WHEN** 日志文件不可写或日志 writer 报错
- **THEN** 工具调用仍能完成，状态/健康报告日志降级与最近错误，并尝试同步应急记录

#### Scenario: 级别过滤
- **WHEN** 配置级别为 info 且发生一次 debug 事件
- **THEN** 该事件不写入文件，warn/error 事件仍被记录

### Requirement: 日志脱敏与有界字段

事件 MUST 在写盘与展示前脱敏：按字段名隐藏 authorization、cookie、token、secret、password、apiKey 等值，并按文本模式隐藏 Bearer、sk- 密钥与 key=value 凭证。默认 MUST NOT 记录完整脚本、图片/base64、大请求体或环境变量；字符串、数组、堆栈与原始响应摘要 MUST 有长度上限并带截断标记。

#### Scenario: 结构化秘密字段被隐藏
- **WHEN** 事件或错误对象包含嵌套的 authorization 或 apiKey 字段
- **THEN** 落盘内容与 CLI 输出中该值被替换，不出现原始秘密

#### Scenario: 大负载被截断
- **WHEN** 错误携带超长堆栈、超大响应体或图片数据
- **THEN** 只保留有界片段并标明 truncated，不写入完整堆栈、base64 或脚本

### Requirement: 日志轮转与保留

每个 Node 日志 writer MUST 使用独立目录；Python addon 的每个进程 MUST 在自己的实例目录 `<base>/<safe-instance>/` 内使用 pid 唯一的活跃文件 `addon-<pid>.log`，并持有该 pid 的独占活性锁；同 instanceId 的并发进程（包括握手被拒绝的进程）MUST NOT 共用同一写入文件。各 writer 都必须自动轮转清理：达到配置阈值后写新文件，最多保留配置的轮转份数加当前活跃文件；Node 重启后只识别该 writer 的编号文件；Python addon 启动/配置时 MUST 仅清理能通过取得活性锁证明已无活跃 writer 的旧 pid 文件（日志与锁），任何仍被持有的活性锁文件、当前进程文件与其他活跃 writer 的文件 MUST NOT 被删除。大小阈值是软阈值，单次突发可以超出一个写批次，但不得无限累积或损坏 JSON 行。

#### Scenario: 稳态轮转与保留
- **WHEN** 持续写入超过阈值并产生多于保留份数的轮转文件
- **THEN** 生成连续编号文件，保留数量不超过配置，旧文件被清理，活跃文件均为合法 JSONL

#### Scenario: 重启后保持保留
- **WHEN** 同一 writer 的进程重启后继续写日志
- **THEN** 只识别该 writer 自己的编号文件，旧轮转文件仍按保留策略清理

#### Scenario: addon 重启清理旧 pid 文件
- **WHEN** 同一 addon 实例的新进程启动，实例目录中已有已退出旧 pid 的日志/轮转文件，同时另一仍在运行的 pid 持有自己的活性锁
- **THEN** 新进程只清理可取得锁的旧 pid 日志与锁，保留当前进程文件和锁被持有的活跃 pid 文件；每个活跃 writer 只有当前文件加最多 keep 份轮转且均为合法 JSONL，清理失败只记录降级不影响命令

#### Scenario: 重复实例并发写隔离
- **WHEN** 两个相同 instanceId 的 addon 进程几乎同时启动，其中一个在 Gateway 握手时被拒绝/替换
- **THEN** 两个进程各自写 pid 唯一的日志文件，不存在对同一文件的并发 append/rotate 或交错 JSON 行；被拒绝进程不破坏已注册进程的日志文件和活性锁

#### Scenario: 突发超限不损坏数据
- **WHEN** 短时间突发大量日志使活跃文件超过阈值
- **THEN** 不丢失或截断完整 JSON 行，随后轮转并受保留数量约束，文档不宣称字节级硬上限

### Requirement: 日志生命周期与降级

日志 writer MUST 在就绪后才接收常规事件；启动早期和致命错误 MUST 走同步应急通道；正常关闭 MUST 执行刷新并等待落盘完成；强制终止前尚未刷新的异步缓冲不保证落盘。日志降级 MUST 出现在健康/状态中，不得静默回退。当 Gateway 由带 IPC channel 的父进程启动时，父进程发送的 `shutdown` 控制消息 MUST 触发同一幂等的正常关闭流程；非控制消息 MUST NOT 触发关闭，且该内部载体 MUST NOT 新增 HTTP 路由、工具、wire 命令或协议计数。

#### Scenario: 启动早期失败留有原因
- **WHEN** Gateway 在日志 writer 就绪前因端口冲突或启动失败退出
- **THEN** 同步应急记录或父进程启动捕获文件包含原因，而不是只留下一条无法关联的 stdout 文本

#### Scenario: 正常关闭完整落盘
- **WHEN** Gateway 收到终止信号并完成停止流程
- **THEN** 关闭前已接受的事件全部落盘且无半行非法 JSON

#### Scenario: 可选父进程 IPC 控制正常关闭
- **WHEN** Gateway 由带 IPC channel 的父进程启动，正常处理请求后收到 `{type:'shutdown'}` 或兼容的 `'shutdown'` 控制消息
- **THEN** 它经既有 `app.stop()`/`logger.close()` 流程以 exit 0 退出，关闭前已接受的事件全部落盘且无半行非法 JSON，不产生强制关闭超时应急记录；普通 IPC 消息不触发关闭，无 IPC channel 或仅收到SIGTERM的生产启动路径不因此改变

#### Scenario: 强杀边界被明示
- **WHEN** 进程被强制杀死
- **THEN** 文档不承诺异步尾部事件完整，同时致命错误已通过同步应急通道留存

### Requirement: 关联标识贯通

每个 Host→Gateway 的 HTTP 请求（每次 attempt，包括重试）MUST 具备一个可关联的 requestId，并传播到 Host、Gateway、addon 请求、job、worker 与 trajectory（字段可用时）。Gateway MUST 接受合法 `x-request-id` 或生成新的 ID 并在响应头回显；caller 的 sessionId、agentId、callId、turnId 进入请求观察上下文，跨 await 与队列交接 MUST 保留。一次工具调用若发出多个 HTTP 请求或重试，各 attempt 各自保留独立 requestId；单请求工具的失败回执使用该请求 ID，多请求工具的工具级失败回执 MUST 带最后一个失败 attempt 的 requestId，并在 evidence 中给出有界的相关 attempt ID 列表。

#### Scenario: 从工具调用追到 addon
- **WHEN** Host 调用工具触发 addon 命令
- **THEN** Host 事件、Gateway 请求事件、Gateway→addon 事件与 addon 命令事件可通过同一 requestId 链关联，并带 addonRequestId 与 instanceId

#### Scenario: 多请求工具与重试各 attempt 独立关联
- **WHEN** 一次工具调用触发多个 Gateway HTTP 请求或重试，其中后续 attempt 失败
- **THEN** 每个 attempt 的事件带各自 requestId，工具级失败回执带最后一个失败 attempt 的 requestId 与有界的先前 attempt ID 证据，不把不同 attempt 混成同一请求

#### Scenario: 提交 job 后可反查
- **WHEN** 携带 requestId 的请求提交 job 并运行完成
- **THEN** JobRecord.trace 保存 requestId 及可用 caller 字段，job 事件和 trajectory 行可反查同一请求

#### Scenario: 非法 requestId 被替换
- **WHEN** 客户端发送超长或含非法字符的 x-request-id
- **THEN** Gateway 生成新的合法 ID 并回显，不把原始值写入日志字段或指标标签

### Requirement: 本地 trace 时间线

系统 MUST 提供按关联 ID（requestId、addonRequestId、jobId 等）合并本地事件的 trace 视图，按时间顺序展示服务、事件、关键阶段、耗时、outcome 与错误码；视图 MUST 不依赖远端 collector 或外部 UI，并在日志缺失、轮转或截断时明确提示。

#### Scenario: 工具失败可按 ID 定位
- **WHEN** 一次工具调用失败并返回 requestId
- **THEN** trace 查询列出 Host、Gateway、addon/job 的相关事件并指出最后的失败阶段与错误码

#### Scenario: 离线或数据缺失有说明
- **WHEN** Gateway 已退出且部分旧日志已被轮转删除
- **THEN** trace 仍从现存文件给出时间线，并标注缺失来源或可能不完整

### Requirement: 本地指标覆盖黄金信号

Gateway MUST 为每个 App 独立维护低基数进程内指标，覆盖请求流量、按 outcome 分类的错误、包含失败样本的延迟分布，以及在途数量、队列深度、最旧等待时间、容量与 worker 状态等饱和度信号，并包含事件循环、堆与 GC 等运行时指标。requestId、jobId、原始路径等 MUST NOT 作为指标标签；指标通过现有 `/status` 诊断快照读取（CLI 提供离线历史摘要，不承诺读取运行中进程的实时指标），不上报远端。

#### Scenario: 失败样本进入指标
- **WHEN** 同一路由先成功一次，再以业务失败或 HTTP 错误失败一次
- **THEN** 请求计数为两次、耗时分布包含两次且失败 outcome 单列，不被记成成功

#### Scenario: 未知路径不产生高基数标签
- **WHEN** 客户端请求任意不存在的路径 /x/<random>
- **THEN** 指标只出现固定的 route 类别如 unmatched，不出现原始随机路径

#### Scenario: 队列与 worker 饱和度可见
- **WHEN** 队列出现积压，或 worker 退出、卡在启动或未就绪
- **THEN** 状态快照与指标能反映队列计数/最旧等待或 worker 状态及退出证据

### Requirement: 可信健康与静默失效检测

健康 MUST 由显式采集器结果组成；所有登记的采集器都是必需的，采集器抛错、超时或返回非法结果 MUST 形成固定的 `health_collector_failed` issue 并使健康降级，不能用 0 或空值冒充健康。健康 MUST 覆盖 addon 就绪与握手、bpy 就绪证据、engine 在途超时、队列不推进、worker 异常退出或启动卡住、事件循环滞后、请求/流停滞与日志 writer/addon 日志降级；证据不足（包括 bpy 证据缺失、实例不匹配、不 ok，或在没有在途真实 bpy 操作时超过策略时效）MUST 为未就绪；合法的长时 bpy 操作在途时只由引擎在途超时检测悬挂，不得仅因最后完成证据过期而误报未就绪。

#### Scenario: 采集器抛错仍暴露问题
- **WHEN** 任一健康采集器抛出异常
- **THEN** /health 含 collector 失败 issue、错误来源与 checkedAt，必要时 ready=false，且其它采集器继续执行并记录事件

#### Scenario: 静默停止被检测
- **WHEN** addon 断连、worker 真实退出、队列有 queued 但无 running 且无进展，或日志 writer 降级
- **THEN** 健康出现对应 issue 或 stall 及证据；HTTP 可应答本身不等于 ready

### Requirement: 健康监测与生命周期变化

Gateway MUST 周期采样健康并在停止时清理定时器；issue 或 ready 集合变化时 MUST 记录一条 `health_changed` 事件并更新 gauge，避免重复刷屏。HealthService 计算就绪与 `/health` MUST 不向 Blender 发起同步往返（bpy 证据只读缓存）；`/health`、`/status`、`/doctor` 的就绪 MUST 同源，`/status`、`/doctor` 既有 legacy live 探测字段可保持自身语义但不得把探活成功当作 bpy 就绪证据，新增字段附加性保留旧字段；Blender 缺失 MUST NOT 触发 Gateway 进程重启。

#### Scenario: 状态变化产生事件
- **WHEN** 健康 issue 集合出现新增或消失
- **THEN** 记录一条包含 added、removed、ready、checkedAt 的事件，且同一稳定集合不会每轮重复记录

#### Scenario: 旧消费者保持兼容
- **WHEN** 既有消费者读取 /health.ok、backend.pid、provenance、rtt 或 /status 的旧字段
- **THEN** 这些字段仍存在且语义不被破坏，新增 diagnostics 字段可同时读取

### Requirement: 离线诊断入口与证据包

打包产物 MUST 提供可执行的本地诊断 CLI，至少支持 `summary`、`trace <id>`、`collect`：summary 展示本机日志位置、降级、最近问题与队列摘要；trace 输出按 ID 合并的时间线；collect 只写入指定本地目录并生成含来源、大小、截断、时间的 manifest，且内容脱敏有界。CLI MUST 不依赖 Gateway 存活，错误与退出码可供脚本判断。

#### Scenario: 离线摘要可运行
- **WHEN** 给定有效的 profile home 且在 Gateway 未运行时执行 summary
- **THEN** CLI 读取本地文件，输出日志路径、可用事件或队列摘要及缺失说明，并返回可预期的成功退出码

#### Scenario: 收集包脱敏有界
- **WHEN** 执行 collect 到指定目录
- **THEN** 只产生有界脱敏文件与 manifest，不含原始图片、完整脚本或凭证，也不发起网络请求

### Requirement: 诊断面向人和 Agent 可发现

状态与 doctor 工具回执及 TUI MUST 以正确类型展示就绪、问题、证据与日志位置，不得把就绪对象当作布尔值。失败的工具回执 MUST 在文本或结构化字段中包含 requestId（以及可用的 addonRequestId、jobId），使 Agent 可在下一步直接查询。

#### Scenario: 就绪对象不被误判
- **WHEN** readiness.bpy 是对象且 ok=false
- **THEN** presenter 与 TUI 展示未就绪及原因，不显示为 ready

#### Scenario: 失败回执可行动
- **WHEN** 工具因 addon、job 或 worker 失败
- **THEN** 回执含稳定错误码、requestId 与证据摘要，next_action 指向 status/doctor 或诊断查询

### Requirement: 诊断数据保留与清理

本地诊断数据 MUST 有界：日志按阈值与份数轮转清理；JobStore 事件与 trajectory 维持既有容量与字段上限，字段截断带元数据；collect 输出有界。日志目录不可写时 MUST 显式降级，不得静默改用未约定的临时目录冒充正常。

#### Scenario: 日志目录不可写时显式降级
- **WHEN** 配置的日志目录只读或 home 不可写
- **THEN** 业务仍可用，降级状态与错误在健康或状态中可见，日志仅回退到同步 stderr/应急通道，不报告为健康

#### Scenario: 多次重启后旧文件被清理
- **WHEN** writer 跨多次启动产生的文件超过保留份数
- **THEN** 旧轮转文件被清理，不因默认配置无限累积，诊断包也只含有限片段与 manifest

### Requirement: Host RPC 的本地诊断

插件 Host 的两个 owner-only RPC 通道 `/dsh-blender` 与 `/dsh-blender-runtime` MUST 经注入的 Host EventLogger 把调用结果写入本地 `<profile home>/logs/host/`，记录 `requestId`、endpoint、op、outcome、耗时与错误摘要；失败信封或异常 MUST 返回既有 RPC failure 形状并在 `error.details.requestId` 携带该 ID，不向客户端泄露未脱敏 stack；成功响应形状不变。

#### Scenario: Host RPC 失败与异常落盘
- **WHEN** owner 调用 `/dsh-blender` 的 virtual-gui/dnn/web/permission 端点或 `/dsh-blender-runtime` 的 runtime 端点，handler 返回失败信封或抛出异常
- **THEN** `logs/host/` 的 JSONL 出现 `host_rpc_completed`（含 endpoint 白名单含 runtime、op、outcome=failure/exception、requestId、durationMs、errorCode 或脱敏异常摘要）；失败信封与抛异常转换的 `{ok:false,error:{code:'internal_error',message:'internal RPC error',details:{requestId}}}` 的 details.requestId 与日志一致；成功响应形状不变，客户端不收到未脱敏 stack

#### Scenario: Host RPC 注册失败可见
- **WHEN** `/dsh-blender` 或 `/dsh-blender-runtime` 注册时 connection 缺失、runtime 模块加载失败或 `connection.rpc.handle` 抛错
- **THEN** Host EventLogger 写一条 `host_rpc_registration_failed`（含 channel、stage、errorName、脱敏有界 message），插件启动保持 best-effort 不抛异常；该事件不只依赖 ctx.logger

#### Scenario: 不依赖 DSH 宿主日志
- **WHEN** 运行两个 Host RPC 通道的诊断场景且 DSH ctx.logger/开发者工具不可用或未收集日志
- **THEN** Host 本地 `logs/host/` 仍包含完整结构化事件与 requestId，诊断 CLI 可离线读取；新增诊断路径不调用 ctx.logger 且不依赖 DSH Inspector/OTel

### Requirement: 浏览器 UI 错误本地上报

浏览器渲染端对经可见错误界面或可选通知出口展示的 UI 错误，MUST 先展示可读错误与 `requestId` 再经 owner-only `/dsh-blender` 的 `ui-event` 上报脱敏有界 payload；没有通知出口的全局未捕获异常仍 MUST 生成 ID 并上报但不得声称已展示；Host MUST 校验 owner/字段/大小，并在限频范围内接受时写 `host_ui_error`；上报失败 MUST NOT 阻塞或使 UI 崩溃；持续失败的后台轮询 MUST 按状态迁移抑制重复上报。

#### Scenario: 浏览器 UI 脱敏上报并可见
- **WHEN** 侧边栏 Blender Presets 或设置页面（Virtual GUI/DNN）的事件、RPC 或全局异常被捕获
- **THEN** 本地异常由 UI 先调用 `createRequestId()` 生成 `clientRequestId`，在 Presence/设置页 Virtual GUI/DNN/`notifyError` 的可见错误文本或元素中显示原始可读错误与该 requestId，再上报；RPC 失败复用 `error.details.requestId` 作为展示 ID 与 `clientRequestId`；Host 采纳合法 clientRequestId 为 `host_ui_error.requestId` 并写入 host_ui_error（含 source=web-ui、view、action、phase、errorName、message、bounded stack、requestId）；由 RPC 失败信封触发的 UI 错误，其原失败 RPC 的 `host_rpc_completed.requestId`、响应 `error.details.requestId`、`host_ui_error.requestId` 与 UI 展示 ID 一致，且 `diagnostics trace <requestId>` 可查到原失败 RPC 的 `host_rpc_completed` 与 `host_ui_error`；本地/全局异常只要求 trace 查到 `host_ui_error`，不伪造原 RPC 的 `host_rpc_completed`；`ui-event` 自身 `host_rpc_completed` 访问事件使用独立访问 requestId，不要求相等；原始秘密/DOM/输入值不出现，关闭开发者工具仍落盘

#### Scenario: 缺失与非法 clientRequestId
- **WHEN** `ui-event` 缺少 `clientRequestId`，或携带格式/长度非法的 `clientRequestId`
- **THEN** 缺失时 Host 生成 `req-<uuid>` 并接受写入 `host_ui_error`，返回 `value.requestId`；存在但非法或含其他非法字段时返回既有 `invalid_params` failure，不写 `host_ui_error` 且不记录原始非法 payload

#### Scenario: 非法、越权与限频上报
- **WHEN** 非 owner 调用 `ui-event`，payload 超限/字段非法，或同一 Host 进程 10 秒内超过 20 条合法上报
- **THEN** 非 owner/非法请求返回既有 failure/envelope 且不写原始非法 payload；超限合法请求返回 logged=false、reason=rate_limited 与 requestId，不写第 21 条 `host_ui_error`，但该 `ui-event` RPC 仍按统一规则写一条 `host_rpc_completed` 访问事件（不记原始 payload）；UI 不因上报失败崩溃

#### Scenario: 全局未捕获异常的通知出口
- **WHEN** 浏览器入口安装全局 `error`/`unhandledrejection` 监听，且可选 `notify` 通知出口存在或缺失/抛错
- **THEN** 每个事件生成合法 requestId；`notify` 存在时先以有界脱敏文本显示可读错误与 requestId 再上报，notify 抛错只记本地摘要且不阻断上报；`notify` 缺失时仍尝试上报 host_ui_error 并明确不声称已显示；上报失败不阻塞/不使 UI 崩溃

#### Scenario: 上报 RPC 不可用时不阻断 UI
- **WHEN** 浏览器 UI 捕获到错误但 Host connection/RPC 暂不可用
- **THEN** UI 仍显示用户可读错误与已有/生成的 requestId，不循环重试或抛出二次异常；只做有界本地摘要，不把该情况报告为已落盘

#### Scenario: 重复轮询失败不刷屏
- **WHEN** Presence 或 Virtual GUI 安装状态等后台轮询连续多轮失败，或失败后恢复再失败
- **THEN** 持续失败只在首次状态迁移写一条 host_ui_error，轮询周期内不重复写；恢复成功后再次失败可重新上报（仍受 5s 同签名去重）；用户主动操作失败不受后台轮询状态屏蔽

#### Scenario: 诊断不扩展协议面与敏感数据边界
- **WHEN** 接入两个 Host RPC 通道与 UI 上报诊断
- **THEN** 不新增 HTTP 路由、工具、wire 命令/帧或计数；日志不记录 DOM、用户输入原文、token、cookie、环境变量或原始非法 payload；新增诊断路径不调用 ctx.logger；开发者工具可见与否不影响本地日志验收
