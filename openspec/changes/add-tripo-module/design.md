# Design — TripoModule（官方 v3 全量 API 封装与自有凭据持久化）

## Context

`f001e1d2` 已删除只能走旧 Premium 代理的 Tripo；当前没有可复用的 Tripo 运行时。DSH 的 Gateway 是 TypeScript 独立子进程，已有可注入依赖的 host 模块（如 vision）与 profile 私有 `state/`；Gateway App 独占应用资源生命周期（`runtime/app.ts` 构造阶段不启动 timer，`stop` 释放服务）；`plugin-settings.ts` 不承载秘密。

2026-12-23 复查官方文档：REST v3 使用 Bearer API key，不替客户端保存；官方 CLI 的设备码登录只写 CLI 自己的 profiles，不是公开 REST OAuth。工作区公开 DSH 类型中未发现插件可直接保存/读取秘密的通用服务，因此不能依赖假设的宿主 vault API。OS 凭据库是可由 Gateway 进程按 profile 访问的独立安全层，候选 `@napi-rs/keyring` 提供 N-API 预编译包。

官方全部可调用 REST 操作共 30 个入口：20 个异步任务（含新发现 `POST /mesh/print-autofix`）、4 个会话式分割、2 个任务查询、2 个文件上传入口、2 个账户查询。任务输出不是单一 `model_url`：有嵌套多图、`generated_image_url`、`mask_url`/`seg_model_url`、纯内联检查数据以及条件性产出文件。过期引用的可恢复路径也因 capability 不同而异。因此本设计从“异步任务小接口”扩展为全量 API 深模块，并把先前留给 UI 的持久凭据收回本 change。

## Goals / Non-Goals

**Goals:**
- 在 Gateway host 内提供可独立测试的 `TripoModule`，包装固定快照下全部官方可调用 REST 能力，含流式会话、预签名上传、用量账单。
- 模块自身安全持久化 owner API key：OS 凭据库为唯一生产存储，env 只读优先，重启恢复、断开删除、失败不降级明文。
- 声明式 manifest 驱动操作、模型/参数、输入恢复、输出提取、收费属性与生成投影；不手写多个事实副本。
- 对异步任务给出诚实的文件/数据结果、状态、重试、恢复、工作区原子交付与 App 所有生命周期。

**Non-Goals:**
- OAuth/浏览器设备码流程、读取或依赖 `tripo-cli` 的 `~/.tripo`、自动读取其它产品凭据库。
- 恢复 Premium 授权、复用旧 quality/代理接口；不实现付费/充值/兑换码。
- Console-only Webhooks 接收与配置、SSO、团队管理；不新增公网回调服务器。
- 云/本地模型库、缩略图画廊、收藏、历史资产同步、`AssetRef`、mention、生成表单。
- 本 change 注册 Agent 算子/模型工具/HTTP RPC/Web 组件或修改 Agent prompt/skill/preset；这些由后续 change 接入本模块。

## Decisions

### D1. Gateway host 深模块与窄公共接口

实现位于 `runtime/tripo/`，由 `runtime/gateway/build.ts` 构造，作为 App-owned 服务装配到 engine context。模块不 import bpy、不占 Blender lease，不在 addon 线程跑网络。对外只导出 `TripoModule`、DTO 与稳定错误码；内部能力清单、transport、credential vault、store、reconciler 不泄漏为调用方实现细节。

目标接口（公共方法、DTO 名称/字段形状必须遵守 D1 后的“公共契约规范”；文件拆分、内部类型与私有函数由实现者决定）：

```ts
interface TripoCallContext { workspaceDir: string; signal?: AbortSignal }

interface TripoModule {
  catalog(query?: { group?: string; capability?: string; model?: string }): Promise<TripoCatalogView>
  prepare(request: TripoRequest, context: TripoCallContext): Promise<TripoPreparedView>
  submit(request: TripoRequest, context: TripoCallContext): Promise<TripoTaskView>

  task(ref: string, opts?: { refresh?: boolean }): Promise<TripoTaskView>
  queryTasks(refs: string[]): Promise<TripoBatchTasksView>       // 官方只读批量查询
  tasks(filter?: { active?: boolean; limit?: number }): Promise<TripoTaskView[]> // 仅本地记录
  wait(ref: string, timeoutMs?: number): Promise<TripoTaskView>

  account: {
    balance(): Promise<TripoBalanceView>
    usage(query: TripoUsageQuery): Promise<TripoUsagePage>
  }
  files: {
    upload(input: TripoFileInput, opts?: { mode?: 'auto' | 'multipart' | 'presign'; signal?: AbortSignal }): Promise<TripoFileTokenView>
  }
  maskSessions: {
    open(input: { image: TripoInput; autoAnalyze?: boolean }, context: TripoCallContext): Promise<TripoMaskSessionView>
    send(id: string, input: { content: string; stream?: boolean }, context: TripoCallContext & { onEvent?: (event: TripoMaskStreamEvent) => void }): Promise<TripoMaskMessageResult>
    get(id: string): Promise<TripoMaskSessionView>
    finish(id: string, input: { maskVersion?: number | null } | undefined, context: TripoCallContext): Promise<TripoMaskFinishView>
  }

  connections: {
    state(): Promise<{ connections: TripoConnectionView[]; store: TripoCredentialStoreView }>
    connect(input: { region: 'ov' | 'cn'; apiKey: string; label?: string }): Promise<TripoConnectionView>
    disconnect(id: string): Promise<void>
  }

  /** Gateway App 唯一调用；业务调用方只读其余方法。 */
  start(): Promise<void>
  dispose(): Promise<void>
}
```

`TripoRequest` 由 manifest 的操作/capability、model、参数对象、可选输入/输出目标与可选 `outputDir` 组成；`context.workspaceDir` 必填且为调用方当前工作区的真实目录，`outputDir` 可覆盖最终产物目录。模块永不把 Gateway 安装/启动目录当默认工作区。`TripoTaskView` 含脱敏 task/localRef、capability/model、远端状态/进度、本地状态、文件 artifacts、可选内联 data、credits/cost/currency 与结构化错误；`TripoPreparedView` 只含归一化非敏感摘要，不含密钥。`connections` 与 `start/dispose` 仅 host/owner 使用，不投影给 Agent。

备选：放进 addon Python 可直接复用旧 requests/import，但会阻塞 Blender 主线程、依赖在线会话，重蹈生成写回 addon 的回头路；不采用。直接用 Tripo SDK/CLI 可省 HTTP 代码但引入外部依赖、CLI 配置/分析/阻塞行为且不能控制 v3 流与账单边界；采用标准 fetch/FormData/Blob。

**公共契约规范（D1 的必交部分；用导出 TypeScript 类型与类型测试固定，可增加可选诊断字段，不得把下列语义改换成另一套名字/形状）**

- **调用与错误**：`submit/prepare` 拒绝时抛 `TripoModuleError`（`Error` 子类）；`task/tasks/wait` 对已存在记录返回 `TripoTaskView`，远端失败、交付失败或轮询暂停放 `view.error`，`wait` 单纯超时只返当前视图；记录不存在的 `task` 抛 `tripo_task_not_found`。所有错误/任务字段脱敏。稳定错误码与自动重试性：不可自动重试 `tripo_auth_invalid、tripo_not_connected、tripo_invalid_configuration、tripo_region_unavailable、tripo_credential_store_unavailable、tripo_connection_readonly、tripo_invalid_request、tripo_model_unsupported、tripo_capability_unsupported、tripo_insufficient_balance、tripo_submission_uncertain、tripo_task_not_found、tripo_output_expired、tripo_session_uncertain`；可稍后显式重试 `tripo_rate_limited、tripo_upstream_unavailable、tripo_task_status_unknown、tripo_task_poll_timeout、tripo_download_failed、tripo_session_busy`。官方数字业务码放 `upstreamCode`，不得冒充本地稳定码。
- **请求信封**：`capability` 用清单的 20 个任务 ID；`model` 只有清单标 Optional 才可省略，必填缺失/未知/退役均本地拒；`params` 只放非来源的官方选项且用官方 snake_case 字段（如 `quad`/`pbr`/`autofix_3d_printer`），不得把来源字段混进去；`inputs` 以官方字段名为 key（如 `prompt/input/inputs/ref_image/image`），数组只在官方字段是数组时允许，`model`/`outputDir` 不重复写进 inputs/params。`text` 只接受非空有界字符串，`url` 只接受 http/https 公开 URL，`file_token` 只接受规范 `file_…` token，`task_id/session_id` 必须符合对应格式。`kind:'file'` 的 `path` 用 `context.workspaceDir` 解析，规范化后（含 realpath）必须留在该工作区，不允许 `..`/绝对路径逃逸；`prepare` 可读文件头/大小但不读取为上传 body。
- **返回形状（规范字段）**：
```ts
type TripoJson = null | boolean | number | string | TripoJson[] | { [key: string]: TripoJson }
type TripoRegion = 'ov' | 'cn'
type TripoSource = 'env' | 'keyring'
type TripoCapabilityId = /* 由 manifest 生成：恰为 D3 的 20 个任务 capability */
  | 'text_to_model' | 'image_to_model' | 'multiview_to_model' | 'image_to_splat'
  | 'text_to_image' | 'image_to_image' | 'image_to_multiview' | 'edit_multiview'
  | 'texture_model' | 'convert_model' | 'import_model' | 'rig_check' | 'rig_model'
  | 'retarget_animation' | 'mesh_segment' | 'mesh_complete' | 'mesh_decimate'
  | 'mesh_smartsegment' | 'mesh_uv' | 'print_autofix'
type TripoInput =
  | { kind: 'text'; value: string }
  | { kind: 'url'; value: string }
  | { kind: 'file'; path: string }
  | { kind: 'file_token'; value: string }
  | { kind: 'task_id'; value: string }
  | { kind: 'session_id'; value: string }
interface TripoRequest {
  capability: TripoCapabilityId
  model?: string
  params?: Record<string, TripoJson>
  inputs?: Record<string, TripoInput | TripoInput[]>
  outputDir?: string
}
interface TripoPreparedView {
  capability: TripoCapabilityId
  model?: string
  params: Record<string, TripoJson>
  inputs: Array<{ field: string; kind: TripoInput['kind']; summary: string }> // 只含非敏感摘要
  outputs: { kind: 'files' | 'data' | 'files-and-data' | 'none'; fileRoles: string[]; dataFields: string[] }
  outputDir: string // 解析后的目标基底目录，不含 API key/token
}
type TripoRemoteStatus = 'queued' | 'running' | 'success' | 'failed' | 'cancelled' | 'unknown'
type TripoLocalStatus = 'pending_download' | 'stored' | 'completed_inline' | 'download_failed' | 'expired'
type TripoPollPausedReason = 'unknown_timeout' | 'active_timeout'
interface TripoErrorData {
  code: string; message: string; retryable: boolean
  requestId?: string; upstreamCode?: string | number; details?: TripoJson
}
interface TripoModuleError extends Error { code: string; retryable: boolean; requestId?: string; upstreamCode?: string | number; details?: TripoJson }
interface TripoArtifact { role: string; path: string; bytes: number; sha256: string } // path 为最终目录内绝对路径
interface TripoTaskView {
  ref: string; localRef: string; remoteTaskId?: string; capability: TripoCapabilityId; model?: string
  submissionUncertain: boolean; externalTaskIdLabel?: string; remoteStatus: TripoRemoteStatus | null; rawRemoteStatus?: string
  localStatus: TripoLocalStatus | null; progress?: number
  pollPausedReason?: TripoPollPausedReason; creditsConsumed?: number; costAmount?: string; currency?: string
  result?: { outcomeKind: 'files' | 'data' | 'files-and-data' | 'none'; artifacts?: TripoArtifact[]; data?: TripoJson }
  error?: TripoErrorData; createdAt: string; updatedAt: string
}
interface TripoRemoteTaskView {
  taskId: string; rawStatus: string; normalizedStatus: TripoRemoteStatus; progress?: number
  filesExpired?: boolean; creditsConsumed?: number; costAmount?: string; currency?: string; error?: TripoErrorData
}
interface TripoBatchTasksView { tasks: Record<string, TripoRemoteTaskView>; missed: string[] }
interface TripoCatalogView {
  docsAsOf: string; sourcePath: string; sourceSha256: string
  operations: Array<{ id: string; group: string; method: 'GET' | 'POST'; path: string; entry: string; taskCapability?: TripoCapabilityId; sourceUrls: string[]; retryClass: 'billable-submit' | 'safe-read' | 'token-upload' }>
  models: Array<{ id: string; selectable: boolean; params: TripoJson; billing: string; sourceUrls: string[] }>
  capabilities: Array<{ id: string; inputPolicy: TripoJson; outcome: TripoJson; validation: TripoJson; billing: TripoJson; sourceUrls: string[] }>
}
interface TripoBalanceView { balance: number; frozen: number; currency: string; balanceAmount: string; frozenAmount: string }
interface TripoUsageQuery { startTime: string; endTime: string; pageSize?: number; cursor?: string }
interface TripoUsageItem { taskId: string; type: string; modelVersion?: string; status: string; createdAt: string; completedAt?: string; creditsConsumed?: number; costAmount?: string; currency?: string }
interface TripoUsagePage { items: TripoUsageItem[]; hasMore: boolean; nextCursor?: string }
interface TripoFileInput { path: string; workspaceDir: string; format?: string }
interface TripoFileTokenView { fileToken: string; kind: 'image' | 'model'; format: string; size: number; mode: 'multipart' | 'presign' }
interface TripoConnectionView { id: string; label?: string; region: TripoRegion; source: TripoSource; status: 'connected'; active: boolean }
interface TripoCredentialStoreView { available: boolean; error?: TripoErrorData }
```
- **引用身份**：`TripoTaskView.ref === localRef`；`task/wait` 先按 localRef 查记录，否则按唯一匹配的 `remoteTaskId` 查本地记录，歧义/不存在不猜。`queryTasks` 只接受官方 task_id 语法且不要求先有本地记录，返回远端只读视图、不写库；`tasks` 只返回本地记录。`connections.disconnect(id)` 只按视图连接 ID（env 为 `env`，stored 为 `conn-<uuid>`）；`maskSessions.get/send/finish` 的 `id` 是 `sessionId`，不接受本地 `localRef`。
- **可空与展示**：`TripoTaskView.result` 只在远端成功并有结果时出现；`artifacts` 只在本地 `stored` 后出现，`pending_download` 不暴露 staging 路径；`data` 按 manifest 白名单。账户金额数值/字符串类型保持官方形状并 camelCase 化，额外诊断字段不得泄漏秘密。`TripoCatalogView` 的 `params/validation/inputPolicy/outcome/billing` 是生成投影中的只读白名单，至少含本设计 D3/D8 规定的规则；过滤查询返回同一形状的子集。
- **Mask 公共形状**：`TripoMaskSessionView = { sessionId,status:'ready'|'awaiting_confirm'|'closed',turnCount,maxTurns,maxMasks,finalMaskVersion:number|null,expiresAt,createdAt,masks:Array<{version:number;maskUrl:string;prompt:string;createdAt:string}>,messages:Array<{role:'user'|'assistant';content:string;createdAt:string}> }`；`maskUrl` 是仅回执/内存的短期元数据，不写任务 JSON/日志。`TripoMaskMessageResult` 是判别联合：`{type:'reply',assistantReply}`、`{type:'mask',assistantReply,maskVersion,maskUrl}`、`{type:'mask_failed',assistantReply}`、`{type:'limit_reached',limitReason:'max_masks'|'max_turns',taskStatus:'success'|'cancelled',assistantReply?,maskVersion?:number|null,maskUrl?,masks:number,llmTurns:number,chargedCredits:number,artifact?:TripoArtifact}`。`TripoMaskStreamEvent` 为 `{type:'progress',assistantReply?:string}` 或同样的终止类型；`onEvent` 只收 progress/终止事件，`send` 最终返回终止结果（不把 progress 当结果）。`TripoMaskFinishView = {sessionId,taskStatus:'success'|'cancelled',maskVersion:number|null,artifact?:TripoArtifact,masks:number,llmTurns:number,chargedCredits:number}`，`artifact` 仅成功选中并完成发布时出现。
- **方法默认**：`wait(ref,timeoutMs?)` 是对本地状态的有界等待，`timeoutMs` 缺省 30000 ms、必须为正有限值；到期返回当前视图不算远端失败。`tasks({limit})` 返回最近更新的有限本地记录。未列出的内部模块/依赖由实现者决定，不构成公共契约。

### D2. 唯一 REST transport 与按副作用的错误/重试分类

生产 transport 使用 Node 内置 `fetch/FormData/Blob`，不引入 Tripo SDK、CLI 或第三方 HTTP 库。每个请求受 AbortSignal 与单请求超时约束；统一解码 `{code,status?,data}` 与 HTTP 错误，归一化 `request_id`、建议、可重试性、进度/费用等白名单字段并脱敏。错误类保留原始 `rawRemoteStatus`/`safetyClass` 供对账，不把任意异常猜成 Tripo 业务码。

| 调用类别 | 操作 | 超时/断网/5xx | 明确 429/可重试只读 503 |
| --- | --- | --- | --- |
| `billable-submit` | `submit` 的 20 个异步任务 POST、`maskSessions.open/send/finish` 等状态或计费写入 | 记 `submission_uncertain`/会话待对账，不自动重放；会话后续只能先只读恢复 | 仅官方明确 429 未受理语义才按下方统一预算重试；仍不重复已受理写入 |
| `safe-read` | GET 任务/会话/账户/usage，以及只读 `POST /tasks/list` | 按下方统一预算退避重试；优先遵循 `Retry-After` | 429/503 按下方统一预算重试同一只读请求，预算耗尽返结构化错误 |
| `token-upload` | `POST /files`、`POST /files/presign`、向 presigned URL 的 PUT | 不扣 credits，按下方统一预算重试/重新 presign；不记录签名 URL | 429/过期 URL 按下方统一预算重试，持久化只留 `file_token` |

任务创建 4xx 或明确业务拒绝为确定失败；5xx/超时不确定。安全 GET 与 `POST /tasks/list` 均无副作用，后者虽为 POST 也属于安全查询。重试使用注入的 sleep/clock/random，不在测试中真等。

**统一预算（默认值，配置必须正有限）**：`requestTimeoutMs=30000` 是普通 REST JSON 每次尝试的总超时（含读响应）；`fileTimeoutMs=300000` 用于 `POST /files` multipart、预签名 PUT 与 `maskSessions.send`（含等待非流/流终止）；`maxAttempts=3` 是每次逻辑调用的总尝试次数（含首次）；`retryBaseMs=250`、`retryFactor=2`、`retryMaxDelayMs=2000`，退避 `min(retryMaxDelayMs,retryBaseMs*factor^(n-1))` 后按注入 random 做 ±20% jitter 并夹到 `[0,retryMaxDelayMs]`（下界 0、上界 2000 ms）；`retryAfterMaxMs=5000`。`safe-read`/`token-upload` 可对网络错、超时、HTTP 5xx、429 在上述 attempts 内重试；`billable-submit` 仅对官方明确“未受理/未扣费”的 429 可重试，突发超时/断网/5xx 立即不确定不重试。可解析的合法 `Retry-After`（秒数或 HTTP-date）若在 `retryAfterMaxMs` 内，等待取它与退避的较大值；若超过上限，不截短后提前重试，直接返回可重试的 `tripo_rate_limited`（429）或 `tripo_upstream_unavailable`（503）并在 `details.retryAfterMs` 给官方等待值。缺失/非法/已过去的头按正常退避；预算耗尽时 429 → `tripo_rate_limited`、其它安全读/token 失败 → `tripo_upstream_unavailable`，均 `retryable:true` 且 `details.attempts` 为实际尝试数。usage 服从同一预算，不再单独约定另一套次数。

### D3. `contracts/source/tripo.json` 是官方全量 API 的唯一声明源

新增 `contracts/source/tripo.json`，带 `docs_as_of: "2026-12-23"`、每条官方来源 URL/章节、模型与版本、每个操作的 ID/组/HTTP 方法/路径/输入与输出 schema/是否状态变更/重试类别/UI 隐藏属性、任务 capability、模型兼容与收费提示。`scripts/gen/tripo.mjs` 作为 `scripts/gen.mjs` 固定步骤生成 `runtime/tripo/capabilities.generated.ts`（源路径与 source-sha256）；运行时不得抓网页猜。退役模型（如 `v2.5-20250123` 与清单标为 retiring 的图像模型）不得出现在可选列表。清单更新只能显式改源并重生成。

**完整覆盖表（30 个官方可调用 REST 入口；H/P 共用前三个端点）**

| 组 | 官方方法与路径 | 模块入口/清单角色 | 结果/注意 |
| --- | --- | --- | --- |
| 生成任务 | `POST /generation/text-to-model` | `submit` capability `text_to_model`，按 model 校验 H/P | `model` 必填；模型/参数/结果按条目 |
| 生成任务 | `POST /generation/image-to-model` | `image_to_model` | 图片/任务引用输入；同上 |
| 生成任务 | `POST /generation/multiview-to-model` | `multiview_to_model` | 多视图输入；同上 |
| 生成任务 | `POST /generation/image-to-splat` | `image_to_splat` | splat 文件角色 |
| 图像任务 | `POST /generation/text-to-image` | `text_to_image` | `generated_image_url` → generated_image artifact |
| 图像任务 | `POST /generation/image-to-image` | `image_to_image` | 图像文件角色，按官方输出 selector |
| 图像任务 | `POST /generation/image-to-multiview` | `image_to_multiview` | 嵌套 `generate_multiview_image` 多 URL |
| 图像任务 | `POST /generation/edit-multiview` | `edit_multiview` | 特定上游 task_id 限制 |
| 模型处理 | `POST /models/texture` | `texture_model`（模型处理） | 标准 task_id/file_token/URL 输入按清单 |
| 模型处理 | `POST /models/convert` | `convert_model` | `model_url` 可能指向 zip 等复杂 artifact，原样下载完整文件 |
| 模型处理 | `POST /models/import` | `import_model` | 外部模型导入为新 task；file_token/URL，不接受 task_id |
| 动画 | `POST /animations/rig-check` | `rig_check` | 纯数据 `riggable`/`rig_type`，`completed_inline` |
| 动画 | `POST /animations/rig` | `rig_model` | 模型/骨骼产物按官方 output |
| 动画 | `POST /animations/retarget` | `retarget_animation` | 只接受 rigged `task_id`；不接受 file_token/URL |
| 网格 | `POST /mesh/segment` | `mesh_segment` | 模型输出；`ref_image` 可用 file_token/URL 或成功 session_id |
| 网格 | `POST /mesh/complete` | `mesh_complete` | 特定上游 task_id，不通用备份重传 |
| 网格 | `POST /mesh/decimate` | `mesh_decimate`（Retopology） | 官方端点仍为 decimate，能力名不做错误推断 |
| 网格 | `POST /mesh/smartsegment` | `mesh_smartsegment` | 同时 `mask_url` + `seg_model_url` |
| 网格 | `POST /mesh/uv` | `mesh_uv` | 模型产物；textures/rig/anim remap 的官方输出角色 |
| 网格 | `POST /mesh/print-autofix` | `print_autofix` | 异步 task_id；check-only 免费 inline，修复条件收费且可能产出 `model_url` |
| 会话 | `POST /mesh/segment-mask/sessions` | `maskSessions.open` | 创建返回 session_id=task ID、额度/轮次、消息/mask |
| 会话 | `POST /mesh/segment-mask/sessions/{id}/messages` | `maskSessions.send` | 非流式或 `stream=true` SSE；按轮计费/可能结束 |
| 会话 | `GET /mesh/segment-mask/sessions/{id}` | `maskSessions.get` | 读全部 mask 版本与 messages，只读 |
| 会话 | `POST /mesh/segment-mask/sessions/{id}/finish` | `maskSessions.finish` | 选版本成功结算或省略/null 取消 |
| 任务查询 | `GET /tasks/{task_id}` | `task(ref,{refresh})`、`wait`、后台 reconcile | 单个已知任务；不创建新任务 |
| 任务查询 | `POST /tasks/list` | `queryTasks`、reconciler 批量刷新 | 1–100 已知 ID，返回 tasks map + missed；只读查询 |
| 文件 | `POST /files` | `files.upload` multipart 分支；submit/session 内部复用 | 仅 JPEG/PNG 图片 ≤20 MB、GLB/GLTF/FBX/OBJ/STL 模型 ≤150 MB |
| 文件 | `POST /files/presign` + storage PUT | `files.upload` presign 分支 | `format` 图片 jpeg/jpg/png/webp/bmp/tiff、模型 glb/gltf/fbx/obj/stl/3mf/usdz；先取 presigned_url/file_token 再直传；不向存储发 Bearer；含 3MF/USDZ/WebP 等 multipart 不支持的格式 |
| 账户 | `GET /account/balance` | `account.balance`、connect 免费验证 | balance/frozen/currency/balance_amount/frozen_amount |
| 账户 | `GET /account/usage/history` | `account.usage` | 仅成功任务计费摘要；时间窗 ≤31 天，分页；非资产库 |

清单为每个**异步任务条目**声明：
- `inputPolicy`：每种输入/引用字段接受 `text/url/file_token/task_id{specific types}/session_id` 中的哪些，以及过期时是否可直接用上传后的 `file_token`。只对 docs 明确允许的目标开启 direct reupload；不得按端点名猜。
- `outcome`：`files`（role → 官方响应 selector，如 `output.generated_image_url`、`output.generate_multiview_image.{front_view_url,left_view_url,back_view_url,right_view_url}`；可多个/嵌套）、`data`（白名单内联字段，如 riggable/rig_type/printable）、`files-and-data` 或仅成功状态；每个 artifact role 声明默认文件名/后缀与是否必需。2026-12-23 官方还列出了后处理的可选预览字段（如 `rendered_image_url`、`uv_render_url`）与 convert zip；它们按官方必需性声明为可选/必需 artifact（响应含该字段就归一并完整交付，不静默遗漏），非 URL 的官方输出元数据（如 `normalize_scale`/`normalize_translation` 或需要保留的引用 ID）按官方语义列入 inline data 白名单或明确作为非交付诊断排除，不静默丢失；未知 response 字段/URL 仍不猜。
- `billing`：`free` / `conditional` / `billable` 提示及官方收费说明；例如 print check-only 为 free、repair 为 conditional，真实费用以官方任务字段为准，不承诺固定报价。
- `validation`：必填、类型、枚举、模型兼容、文件格式/大小与互斥组合。文本/图片长度、P/H 模型、PBR/quad/smart_low_poly、multiview 等均声明式校验。`prepare` 只对异步任务给出非敏感摘要，读取本地文件头/大小校验但不上传、不联网、不消费 credits。

### D4. 凭据由 TripoModule 自有，OS 凭据库保存，env 只读优先

内部定义 `TripoCredentialVault` 端口（可用性/load/save/delete）；生产 `OsKeyringVault` 使用 `@napi-rs/keyring`（MIT，N-API 预编译；registry 查询 latest `2.1.3`，实现时固定确切版本到 dependencies 与 lockfile）。模块/Gateway 自己访问 OS keyring，不把 key 从 host 发给子进程；future UI 仅持 host-only `connections` 调用权。原生包懒加载/动态 import，缺失绑定或 OS 服务不可用只影响 stored 连接，不阻止 env-only/catalog 和 Gateway 启动；不得降级写明文、编码、自制 XOR/机器标识派生等弱方案。

- **命名与范围**：keyring service `dsh-blender.tripo`，account 由规范化 profile home 派生（如 `profile-<sha256(realpath(profileHome))[:24]>`），不暴露路径/key；每 profile 至多一条 host-managed stored 连接。payload 是版本化 JSON：`{version:1,id:'conn-<uuid>',region:'ov'|'cn',apiKey,label?}`。env 永不写入 vault。
- **连接流程/优先级（唯一规则）**：`connections.connect` 先做 region/输入本地校验与 vault 可用性检查；用候选 key 对新 transport 调免费 `GET /account/balance` 验证，验证不使用旧 stored/env key，也不把候选当 active。完整有效 env 已存在时允许验证并保存/替换 keyring stored 以便以后用，但 active 始终为 env；成功回执 `{...,source:'keyring',status:'connected',active:false}`，任何业务认证仍只用 env。没有完整有效 env 时才可在 save 成功后把 stored 设为 active并返回 `active:true`。半配置/非法 env 先返回 `tripo_invalid_configuration`，connect 不写 vault、不静默改用 stored。已有 stored 时新候选验证失败或 save 失败保持旧 id/region/凭据/active（active:false若 env 优先）；save 成功才替换该条目，OS 写入原子性由单条目覆盖保证。回执/错误绝不带 key 或可逆掩码。
- **启动/优先级**：`start` 加载 env 与 stored 状态。完整有效 env（key + region）为只读 active，stored 可列出但非 active、允许删除；env 连接 id 独立（如 `env`），`disconnect` 对其返回 `tripo_connection_readonly`。只有一半/非法 env 为结构化 `tripo_invalid_configuration`，不静默回落 stored。无有效 env 时 stored 从 vault 读入内存 active；vault 不可用则 `connections.state` 返回 `store.available=false` 与 `tripo_credential_store_unavailable` 原因，需要认证调用为未连接，catalog 仍可离线。
- **断开**：只允许删除 source=keyring 且 id 匹配当前 stored 条目的连接（即使完整 env 正 active 也可删非活动的 stored）；先 vault.delete 成功，再清内存引用/仅当它不是 env 时才清 active，随后重启也不恢复。删除失败保持旧状态并返回 store 错误；`disconnect('env')` 始终 `tripo_connection_readonly`，env 不受任何 stored 操作影响。
- **生命周期/安全**：JS 无法可靠擦除不可变字符串，尽量缩短候选/key 引用生命并禁止结构化日志。key 只出现在 OS keyring payload、进程内存和出站 `Authorization` header。测试扫描任务 JSON/日志/错误/DTO/状态无测试密钥。原生库包为 production 依赖，CI/自动测试注入 fake vault，不读取开发者真实 keyring；实现任务另用随机非秘密值在当前 Windows Node 做真 adapter set/get/delete smoke 后删除，失败则停下报告而非降级。

### D5. 任务记录、结果与本地状态模型

任务记录写 `<profile home>/state/tripo/tasks/<localRef>.json`，原子替换，只含白名单非敏感字段：`schemaVersion`、`localRef`、可选 `remoteTaskId`、`capability/model`、非敏感归一化请求摘要、`externalTaskIdLabel`、创建/更新时间、`pollWindowStartedAt`、可选 `pollPausedReason`（unknown_timeout/active_timeout）、`remoteStatus`/`rawRemoteStatus`（若未知）、`progress`、费用字段（credits/cost/currency）、`outcomeKind`、已持久化 `inlineData`、`outputDir`、`stagingDir`、`finalDir`、`localStatus`、可选 `publication`、错误/不确定原因。`publication` 是发布事务记录：`{ state:'publishing'|'stored', targetDir:string, expected:Array<{role,relativePath,bytes,sha256}> }`，只在文件下载完整后写入；`expected` 的 relativePath 相对 targetDir、bytes 为正整数、sha256 为 64 位小写 hex，发布后视图的 artifact.path 才是最终绝对路径。不存 key、Authorization、临时 headers、带签名的长期 URL、staging 临时文件内容。`tasks()` 只读本地记录，不是模型库；`usage` 不写入记录。

- **结果归一化**：任务成功后按 manifest outcome 提取 namespace：`TripoTaskView.result = { outcomeKind, artifacts?: [{role,path,...}], data?: JsonValue }`。文件角色和官方 selector 一一对应；嵌套多图与 mask+model 都生成不同 role。数据只保留清单允许字段并校验 JSON 可序列化/有界；未知字段忽略，未知 URL 不下载。
- **本地状态**：`localStatus` 仅表示交付，不等于远端状态。
  - 远端非 success（queued/running/failed/cancelled）时无文件交付状态（可为 `null`/`not_applicable`）；
  - 远端 success 且 outcome 有必需文件 → `pending_download`；全部 staging 文件校验并原子发布完成后 `stored`；
  - 远端 success 且 outcome 为纯 data 或所有文件角色皆可选而官方未产出文件 → 持久化 data 后 `completed_inline`（例如 rig-check、check-only print、无需修复的 repair 成功）；
  - 文件需交付但下载/写盘/发布失败 → `download_failed`，保留可重试原因；`files_expired=true` 或输出省略且必需文件未存储在最终目录 → `expired`。
  - files-and-data 混合任务先持久化 data，再按必需文件走 pending_download/stored；若最终无文件而 data 完整则 completed_inline。 `expired` 是本地文件交付状态，绝不与远端旧内部 `expired` 混用。
- **远端归一化**：`queued/running/success/failed/cancelled` 为 canonical；旧响应出现 `banned`/`expired` → remoteStatus `failed` 并保留 raw/reason；未知值保存 `rawRemoteStatus`、不是终态。失败/取消不清掉已 successful 保存的完整本地 artifacts（如适用），但通常终态在下载前。任务错误保留 error_code/error_message/progress/费用并脱敏，不回显 prompt 原文到诊断。

### D6. Reconciler 是 App-owned 服务，有界退避与可恢复等待

`runtime/gateway/build.ts` 创建 `tripo = createTripoModule({ home, env, ... })`，传入 `createEngine` 的显式 deps 与 `createApp`；不注册 HTTP route。`runtime/app.ts` 的 `CreateAppDeps/App` 增加可选 `tripo`（类型为内部 `TripoRuntime`）：`buildGatewayApp` 构造但不启动 timer；`startApp` 仅在监听成功并写 owner 后 `await tripo.start()`，若意外抛错则关闭 listener/owner 并返回结构化启动失败；`stopApp` 在释放 vision/supervisor 前先 `await tripo.dispose()`，确保旧 App 不再查/写后才能切换端口或退出。模块未注入时（纯 engine 单测）不启用后台对账但仍可手动调用业务方法。

- `start` 幂等：初始化 env/vault（vault 不可用记录状态但不阻塞启动）、从 store 恢复记录并先完成 D7 的 `publishing` 发布恢复、挂 seed/wake。`dispose` 幂等：先设 disposed 拒绝新工作，清 timer、abort 在途 fetch/SSE/下载、等待当前 reconcile 结束；旧 disposer 不影响新实例。`submit` 成功/记录恢复通过 wake 通知同一 reconciler，不自行开第二个 timer。
- **调度常量**：初始延迟 `1000ms`，每次未成功倍增因子 `1.5`，上限 `5000ms`；注入 `random` 做 ±20% jitter（结果限制在 ≥初始/≤上限）。安全只读错误/限流只按 D2 的统一预算重试，本调度器不另叠加 transport 尝试次数；成功被观察后立即执行下载唤醒而不等下一轮。已知 queued/running 不因单次请求超时当失败，但每任务有可配置 `activePollTimeoutMs`（默认 `1800000ms`/30 分钟，以记录中的 `pollWindowStartedAt` 持久计时）：到期停止自动轮询并返回可重试 `tripo_task_poll_timeout`，保留真实 remoteStatus/进度、不标失败/不下载/不重提；显式 `task(ref,{refresh:true})`/`wait` 只读刷新仍在运行时重置并持久化 `pollWindowStartedAt`，同时清除 `pollPausedReason`；自动轮询因未知/活跃超时暂停的原因写回记录，重启后仍保持暂停直到显式恢复。未知状态单独用 `unknownTimeoutMs`（默认 `120000ms`，可配置）停止自动轮询并返回 `tripo_task_status_unknown`。所有时间/计时器走注入 clock/sleep，timer `unref` 仅作额外防退出悬挂，不能替代 dispose。
- **下载注入端口**：reconciler 不直接 import 具体 download 实现，而通过内部构造依赖 `TripoDownloadPort { requestDownload(localRef: string): Promise<void> }` 工作。Module 在任务提交后/恢复后提供该端口；reconciler 在观察到带必需文件的 `success` 时，同一次处理内立即 `await requestDownload(localRef)` 恰好一次，再安排下一次退避，不等 timer。3.3 用 spy port 证明同步触发，3.4 在 module 装配真实 downloader（下载失败由真实 downloader 写 `download_failed`，不向 reconciler 抛致命错），dispose 等待在途调用。
- reconciler 用 `POST /tasks/list` 每次最多 100 个已知活跃 remote ID，返回 missed 保留本地等待/不确定，不探测未知 ID；单任务刷新用 GET。安全只读的 transport 重试与 `Retry-After` 仅用 D2 的一套预算，不叠加第二套次数。`wait` 只等待当前本地状态变化/有界等待超时，默认不启动新任务；`timeoutMs` 缺省 30000 ms，到期返回当前视图不伪造失败。
- 重启：读取 records；先按 D7 处理 `publishing`，`submission_uncertain` 永不自动重提；有 remoteTaskId 的活跃任务恢复轮询，`pending_download` 恢复交付。已持久 `download_failed` 的远端成功任务由新 reconciler 自动重新 GET 刷新签名 URL 并重试下载恰一次；再次失败保持 `download_failed` 与该次可重试原因，不把旧失败当成永久终态，也不在自动轮询中无界忙重试。同一进程内下载失败后不会自动循环；调用方显式 `task(ref,{refresh:true})`（`wait` 的显式刷新段同规则）若确认远端仍 success 且本能力应有文件交付，应清除本进程旧的在途 latch、从 `download_failed` 重新置为 `pending_download` 并触发一次下载，成功后走 D7 发布为 `stored`，失败则重新记录可再次显式重试。重挂条件仅限持久 `download_failed` 需重试，或记录 `publication.state='publishing'` 需恢复；若记录是正常 `pending_download` 且本进程 `downloadRequested` 已含该 localRef（原 `requestDownload` 尚未结束），显式刷新/wait 必须保留既有 latch，不得删除或再调用 `requestDownload`，只能返回当前视图并让原 single-flight 交付自行完成。`publication.state='publishing'` 的直接恢复同样必须登记并释放同一single-flight，后台cycle与并发显式刷新/Wait都要看到该守卫，实际requestDownload并发数只能为1。若 rename 后仅 stored 记录写失败，磁盘最终目录已完整而记录仍为 `publishing`；新实例重启或同进程显式刷新都可清除旧 latch，只做完整性校验并补记 `stored`，不重新 GET、不下载、不再次 rename。`expired/failed/cancelled/stored/completed_inline` 终态不自动网络复跑。`submit` 前记录写失败则不 POST；POST 成功但记录更新失败要返结构化且 mark 本地不确定供恢复，不盲目重提。

### D7. 工作区任务事务：localRef 固定目录、staging 整组发布

`prepare`/`submit` 必须收到 `context.workspaceDir`（真实绝对目录）；目标基底 `baseDir = request.outputDir ?? context.workspaceDir`，显式目录不存在可原子创建，无法写则在 POST 前失败。`localRef` 在 POST 前生成随机唯一 ID；`finalDir = <baseDir>/tripo-<localRef8>`，`stagingDir = <baseDir>/.tripo-staging/<localRef>`（同文件系统）。若 final 意外存在则扩展 localRef 后缀直到唯一；记录在 POST 前持久化 outputDir/stagingDir/finalDir，之后不改用远端 taskId 命名。

- 所有声明 artifact 下载在同一任务 staging 内，文件名由 manifest role + 清洗后的 basename/官方后缀组成；拒绝 `/`、`\`、`..`、绝对路径、设备名、控制字符，最终路径必须解析为 staging 子路径。流式写盘验证长度/完整性并 flush/close；每个实际 artifact 都记录精确 `bytes` 与内容 `sha256`（发布校验必需），不信任服务端名字。部分下载/写盘失败保持 `download_failed`，最终目录不存在；staging 仅作可重试内部区（不返回 artifact 路径），重试可清掉自己 staging 内文件后重下。终态失败/取消清理 staging；dispose 可留下已记录 staging 供重启重试，不把半文件当 stored。
- **两阶段发布与崩溃恢复（D7 的唯一提交协议）**：① 全部必需文件写入 staging、flush/close 且 `expected` 的 role/相对路径/bytes/sha256 全部核验后，先把记录原子更新为 `publication={state:'publishing',targetDir:finalDir,expected}`、`localStatus:'pending_download'`；该写入失败则绝不 rename。② 同一父目录一次 `fs.rename(stagingDir,targetDir)`；若 rename 报错/目标已被外部占用，最终目录不得出现半套，记录 `download_failed`，若为外部占用先选唯一新 targetDir 并按①持久化 publishing 后再试。③ rename 成功后才原子更新 `publication.state='stored'`、`localStatus='stored'`，之后视图才暴露 artifact.path。若③写记录失败/进程崩溃，记录仍是 publishing 而 final 已是本任务完整产物：重试/重启只做完整性校验并补记 stored，不再 GET/下载/rename；记录写失败调用返回可重试结构化错误，磁盘上只保留一份。
- **重启对账 `publishing`**：启动时先于轮询处理。若 `targetDir` 存在且其中预期文件集合/相对路径/bytes/sha256 全部吻合，直接补记 stored；绝不删除/覆盖不匹配目录。若 targetDir 不存在、staging 仍完整可核验，则无需重新下载，重试发布步骤；若 staging 缺失/不完整，保持 download_failed 并仅在需要下载时 GET 刷新签名 URL。若 targetDir 被外部占用而不匹配，保留外来目录、持久化新的唯一 targetDir 再下载/发布。
- `download_failed` 重试需要新签名 URL时 GET 目标任务，不把过期 URL 持久化；已有 publishing 完整最终目录的恢复分支不联网下载。最终发布后不再复制到 profile home/npm 包/其它目录，不建缩略图/云索引。同名不同内容永不覆盖：唯一 finalDir 由 localRef 预定，targetDir 以 latest persisted publication 为准。会话的最终 mask 复用 staging/哈希/rename 助手，但其会话状态仅内存，崩溃后不自动恢复未结束会话。
- outcome 纯 data（无文件角色实际产出）不创建最终模型目录，只持久化 inlineData；artifact 与 data 混合按上述规则。会话最终 mask 复用同一 staging/发布助手。

### D8. 文件、任务查询、账户与 usage 的辅助接口细节

- **文件格式×模式矩阵与路由**：格式先按官方扩展名归一化（大小写/前导点无关，`.jpg` 归一为 `jpeg`，其余仅接受表列官方小写值）并读内容签名/大小确认 kind；不支持的格式、内容与扩展名/kind 冲突、空文件、不可读或超限均本地 `tripo_invalid_request` 零 HTTP。本 change 对本地文件统一采用图片 ≤20 MB、模型 ≤150 MB 的产品安全上限（即使官方 presign 页未重述大小）。

| 归一化 format | kind | multipart `POST /files` | presign `POST /files/presign` | 自动模式 |
| --- | --- | --- | --- | --- |
| jpeg / png | image | 是 | 是 | ≤20 MB 用 multipart |
| webp / bmp / tiff | image | 否 | 是 | 任何允许大小都用 presign |
| glb / gltf / fbx / obj / stl | model | 是 | 是 | ≤60 MB 用 multipart，>60 MB 用 presign |
| 3mf / usdz | model | 否 | 是 | 任何允许大小都用 presign |

  `auto` 不是“只看 60 MB”，而是先过矩阵：只有该格式 multipart 允许且自动规则选中时才 `POST /files`（multipart 字段 `file`）；presign-only 格式即使几 MB 也走 `POST /files/presign`（body 只带规范 `format`，不带点），成功取同响应 `presigned_url`/`file_token` 后向 storage 标准 PUT，不发送 Tripo Bearer。显式 `mode=multipart` 对 presign-only 格式本地拒绝；显式 presign 仍须在矩阵允许内。上传只返回脱敏 `TripoFileTokenView {fileToken,kind,format,size,mode}`（token 可用于后续调用但不是 API key，不写普通日志）。`TripoFileInput.path` 用必填 `workspaceDir` 解析并检查 realpath 留在工作区；任务 submit/open 本地输入传各自 context，复用同一 files 服务。
- **上传重试/持久化**：presign URL 过期或 PUT 临时网络错时，只在 D2 的 `maxAttempts=3` 总预算内重新申请/PUT（包括首次，不另加次数）；每次 presign 返回的 URL/token 只留本次尝试内存，重签用新的，最终只返回成功那次 `file_token`，不持久化签名 URL；PUT 不发送 Bearer。任务 submit 的本地文件上传 token 只在请求期内存/短期任务输入摘要中，不存最终任务 JSON。
- **任务查询**：`queryTasks(refs)` 去重后 1–100 个官方格式 ID，只调 POST `/tasks/list`；返回 `{tasks: Record<id,TripoRemoteTaskView>, missed:string[]}`，不改变本地记录除非显式经 module refresh 合并。Reconciler 对 >100 自有活跃 ID 分块。空/超限/非法格式本地 `tripo_invalid_request`。`task(ref,{refresh:true})` 只查询该已知远端 ID；`tasks()` 仅本地。
- **余额/usage**：`account.balance()` GET 免费，返回 balance/frozen/currency/balance_amount/frozen_amount 等白名单元数据。`account.usage({startTime,endTime,pageSize?,cursor?})` 在本地解析 RFC 3339（带偏移）、end>start、跨度≤31 天、pageSize 1–100，可选 cursor 必须是非空字符串；透传官方同名 snake_case 字段到 GET query（opaque cursor 原样，保持 start/end 不变；格式合法但过期/不属于窗口由官方拒绝并归一化 `tripo_invalid_request`，不猜 cursor 内部格式）。只映射 items.task_id/type/model_version/status/created_at/completed_at/credits_consumed/cost_amount/currency 与 has_more/next_cursor。响应只返回给调用方，不写 `state/tripo`、不作为 tasks/catalog。重试完全遵守 D2 的默认 `maxAttempts=3`（含首次）、`retryAfterMaxMs=5000` 与 `details.retryAfterMs` 规则，不另设次数；不做自动跨页汇总成资产、不补不存在的成功任务。Usage docs 只成功任务，不保证与账本逐项匹配；这是计费对账而非模型库。

### D9. 会话式分割：四操作、SSE、会话串行与最终 mask 交付

`maskSessions` 是独立交互命名空间，不进入 20 个异步 `submit` 表，也不由通用 reconciler 自动轮询打开会话（会话 queued while open 不是后台生成任务）。

- `open({image,autoAnalyze?}, context)` 校验图片来源（本地文件用 context 工作区按 D8 矩阵先经 `files.upload`，WebP/BMP/TIFF 等自动走 presign；或 `file_token`/URL）后 POST sessions；归一化 `sessionId`(=task ID)、session status ready/awaiting_confirm/closed、turnCount/maxTurns/maxMasks/finalMaskVersion/expiresAt/createdAt/masks/messages。只返回/保留内存会话协调状态，不自动结束。
- `send(id,{content,stream},context)`：`stream` false/缺省用 JSON 响应；true 用 `fetch` 读取 `text/event-stream` 到归一化事件（progress/mask/reply/error/limit_reached 等白名单位）。transport 解析 `event:`、可多行 `data:`、忽略 `: ping`/空行/CRLF，保留事件顺序，支持 context.signal abort 与单请求上限（默认 300000ms 可配置）。每 session 进程内一条串行锁：同进程并发 send 等前一条完成或返回可重试 `tripo_session_busy`，禁止并行 POST；上游 `previous message still running` 归一化 `tripo_session_busy` retryable，不自动重发。流中断/超时/5xx/abort 不确认受理则记该 session 为 needsReconcile/uncertain（内存）并返回结构化不确定；只允许 `get`/只读任务查询对账，不重发；下一次显式调用由调用方负责。
- `get(id)` 只 GET，返回所有 mask 版本、messages、状态/额度；uncertain 的解除必须与发送前已确认的会话基线比较：只有只读结果证明上一轮已落地（`turnCount`/messages/masks 出现上一轮实际进展，或看到明确终态）才清除不确定；仍返回相同 ready 状态、相同 turnCount 且无新 assistant 结果时不解除。基线必须是发送前已确认且未过期的服务器状态；若之前只有 send 尚未建立已确认视图，或成功写入已使缓存过期，就不得用缺失/陈旧缓存自动清障（可先用安全只读 GET 建立基线，或保守保持 uncertain）。每次成功 send 后必须推进或失效该基线，不能让上一次已确认成功的 turn/messages/masks 被误当成下一次超时 send 的新进展。mask 身份只比较稳定字段（version/prompt/createdAt 等），临时 `maskUrl` 重签本身不算新 mask。GET 自身失败不清除；解除后也不自动继续或重发。
- `finish(id,{maskVersion?},context)` 本地校验版本为正整数或 null/缺省取消；POST finish。成功且 `taskStatus=success` 且有 `maskUrl` 时把最终选中的 mask 作为 artifact role `mask` 走 D7 staging 原子发布到调用方工作区，视图返回本地路径；取消/无版本 `cancelled` 不存文件。`send` 收到 `limit_reached`/自动结束且返回最终 `mask_url` 与 `taskStatus=success` 时视为同一最终 mask，立即按 context 下载发布，返回最终结果；中间 mask 版本只在响应/元数据中返回签名 URL 的短期元数据，不复制至工作区、不做画廊/缩略图，不持久化签名 URL。真实扣费以响应 `charged_credits`/`llm_turns`/任务查询为准，不自行估算。

## Risks / Trade-offs

- **原生依赖/平台差异** → `@napi-rs/keyring` 的 N-API 预编译可覆盖主流桌面；实现首步实测当前 Windows Node 的加载/读写删除。Linux 无 Secret Service、受限钥匙串或 optional binary 缺失都 fail-closed，env-only 可用，不写弱备用。若实际不可用则停下报告，不暗换明文或其它依赖。
- **官方文档漂移** → 固定 `docs_as_of`、逐项来源与生成 hash；清单/模型/收费属性更新只能改源重生成；未知文档操作不猜。
- **重复扣费/流断重扣** → 只读、token 上传及官方明确“未受理”的 429 才可在 D2 预算内重试；任务创建/会话写入在超时、断网、5xx 或受理状态不明时不重放；SSE 断流先只读对账，会话显式恢复。
- **长任务/未知状态** → 活跃任务有界退避不误判，未知状态默认120s后停止自动轮询并报错保留 task_id；不会无限快轮询或假装失败。
- **产物不完整/路径攻击** → manifest selector、role 文件名、staging 同目录整组 rename、basename/路径约束、不跟随任意返回 URL，签名 URL 不落库。
- **凭据泄漏** → OS keyring 为唯一持久存储；权限边界同 OS 用户。防日志/DTO/任务泄漏，测试密钥扫描；原生模块与 Node 内存保护能力有限，不声称防同用户恶意进程。
- **App 停机挂起** → 单一 owner start/dispose，abort+await，取消 timer；既有 App 生命周期测试回归。

### 第三轮独立 Verify 补充契约（F1–F6）

- **F1 纯数据/无实际文件成功的自动交付**：reconciler 无论通过后台批量刷新、显式 `task({refresh:true})` 还是等待观察到一个 `success`，都必须进入结果归一化与交付判定，不能只对可能产生文件的 capability 调用交付路径。对纯 `data` 或所有文件角色可选而本次确无文件的成功，必须提取 manifest 白名单 `inlineData`、持久化并进入 `completed_inline`，随后 `task/tasks/wait` 返回成功的 `result.data`；不得停在 `remoteStatus=success && localStatus=null`、无 `result`，不得创建空最终目录。混合结果仍先保存 data，再按 D7 交付实际文件。
- **F2 所有计费 POST 同一边界，包括过期恢复的后续 POST**：提交路径在首个 POST 明确返回输出过期后，可按 manifest 做本地备份重传并发起恢复 POST；该后续 POST 与首次创建 POST 受同一不确定分类约束。超时、断网、5xx、响应无法解析等无法确认是否受理的结果，必须把最终任务记录写为 `submissionUncertain:true`/本地 `submission_uncertain`，返回结构化 `tripo_submission_uncertain`，不得写 `submissionUncertain:false` 或把它视作确定拒绝。只有明确不可自动重试的官方拒绝才可记录确定失败；异常即使已被包装成 `tripo_submission_uncertain`，恢复路径也不得走清空不确定标志的通用失败分支。
- **F3 mask 串行与待对账边界覆盖 finish**：同一 session 的计费写入都必须先过状态/串行守卫，再进行凭据解析或任何网络调用。`send` 因超时/断流/5xx/无法解析结果进入 uncertain 后，仅 `get` 只读对账可解除；`finish` 与后续 `send` 都必须本地返回 `tripo_session_uncertain`、HTTP=0，包含有效 `maskVersion` 或取消值也不例外。与在途 send 重叠的 finish 返回可重试 `tripo_session_busy` 且不发 POST；finish 自身仍在途或会话已确认 closed 时重叠写入同样不得发 POST。finish 一旦已获确认的成功/取消响应，应先记住 closed 终态再下载/发布最终 artifact；artifact 发布失败可以返回可重试 download 错误，但不得让再次 finish 重发已经确认的结算/取消 POST。
- **F4 dispose 后拒绝新工作**：`dispose()` 被调用即进入不可逆 disposed 状态（先于等待在途任务）；此后新的 `submit`、`task(refresh:true)`、`wait`、`queryTasks`、`account.*`、`files.upload`、`maskSessions.open/send/get/finish`、`connections.connect/disconnect` 必须本地拒绝且零 HTTP、零任务/会话写入。拒绝使用既有稳定 `tripo_invalid_configuration`、`retryable:false`，details 可带 state=`disposed` 与 operation，不新增公开模态/错误码。纯同步只读 `catalog/prepare` 与纯本地 `tasks/task(refresh:false)/connections.state` 可继续读取历史；已由共享 App owner 停止的模块不会被重新唤醒，重复 dispose 幂等。
- **F5 声明的传输长度必须核验**：artifact（普通任务与 mask）读取成功响应体时，若未发生内容解码（无 `Content-Encoding` 或等价 identity）且存在合法非负十进制 `Content-Length`，实际写入 staging 的字节数必须与之完全相等；不等即 `tripo_download_failed` retryable，清理 `.partial`/staging，不得 rename 或返回 artifact。缺少长度（如 chunked）不能伪造期望值，继续按正常流终止、非空、实际 bytes 与内容 sha256 核验；有压缩/内容解码时不得把解码后的字节数与编码长度直接比较。普通任务下载与 mask 下载共享此长度语义。
- **F6 queryTasks 先校验成员、再去重、后限量**：每个传入元素先校验为官方 UUID 格式；按首次出现顺序去重；去重后的数量必须为 1–100。原始数组可因重复而超过 100 项，只要去重后合法；超过 100 个唯一 ID、去重后为空、非数组或任一格式非法均在零 HTTP 本地 `tripo_invalid_request`。请求体只发送去重后的官方 `task_ids`。

## 第四轮独立 Verify 补充契约（最终产物失败恢复与已准入请求边界）

- **第四轮-1 已确认的最终 mask 下载失败可在同进程恢复，不再产生任何计费或结束 POST**：`send` 收到归一化 `limit_reached` 且 `taskStatus=success`、带最终 `maskUrl` 时，与已确认成功的 `finish` 采用同一最终交付协议：在任何 fetch/暂存/rename 之前先持久于进程内标记会话 closed，并保存这份已确认的最终结果（最终版本、临时 URL、原始 `limit_reached` 终端字段）为待本地发布结果。若 `publishFinalMask` 下载或发布失败，首次调用仍返回既有可重试 `tripo_download_failed` 且不返回伪 artifact；pending 结果不得丢失。调用方随后对该会话显式调用 `send` 或 `finish`（包括省略/空版本）时，只重试尚未完成的本地下载/staging 校验/原子发布，零新增 messages/finish/open/GET 网络请求、零新增轮次、不消费新 content；`send` 重试返回原已确认的 `limit_reached` 完整终端结果并带成功 artifact，`finish` 重试返回同一最终 mask 的 `TripoMaskFinishView` 并带 artifact。成功后清 pending；再次调用属 closed 重复写入，返回既有 `tripo_invalid_request` 且零 POST。若重试仍下载失败则继续保留 pending 并返回可重试 `tripo_download_failed`；发布重试在途时其他重叠调用返回 `tripo_session_busy`，不得并行下载/发布或切回 POST。`limit_reached` 的取消/无最终 mask URL 分支仍不创建文件、不保存 pending；pending 和签名 URL 只存在会话内存，不写入任务 JSON、日志或重启恢复。
- **第四轮-2 `finish` 的结算已发出但响应无法确认时与 `send` 同样进入 uncertain**：`finish` 的计费 POST 已收到正常 HTTP 响应，但归一化解析失败（缺失/非法 task_status、session_id、mask_version、mask_url、masks、llm_turns、charged_credits 等）或响应中的 `session_id` 与请求不符时，服务端可能已执行结算/取消，调用方不能安全地再次 POST。该结果必须按“无法确认的写入”处理：保留发送前的 confirmed/uncertain 基线，将会话置 `uncertain` 并返回不可自动重试的 `tripo_session_uncertain`（details 可说明 malformed_response/session_mismatch），不得把该解析失败作为普通 retryable `tripo_upstream_unavailable` 返回后仍允许直接再次 finish。后续 send/finish（含有效版本、取消版本、重复原版本）全部本地返回 tripo_session_uncertain 且 HTTP=0；只有安全只读 `get` 观察到相对该基线的真实进展/终态才可解除。明确 HTTP 错误仍按既有 definite/uncertain 分类；已成功解析的 confirmed success/cancel 继续走第四轮-1/既有 closed+pending 协议。
- **第四轮-3 dispose 只拒绝尚未获准的新工作，已准入的直接只读请求按自身信号自然收敛**：`dispose()` 从入口同步置不可逆 disposed、幂等清理并拒绝后续新调用，并继续主动中止其拥有的 reconciler timer、后台查询、默认下载和 mask 写入；但“此后新的调用”不包括调用 dispose 前已经通过入口 guard 获准、正在等待响应的直接只读请求（如 account.balance/account.usage）。这些已准入直接读不因 dispose 被强制转为失败或取消，也不阻塞 dispose 完成；它们仍受调用方自带的 signal/timeout 与 transport 既有错误归一化约束，晚到结果只是原调用的结算，不是 disposed 后的新工作，不触发新 timer、新后台写入或新的模块调用。调用方若需立即取消已准入读取应使用其 context.signal。disposed 之后再发起的同名调用仍一律本地 `tripo_invalid_configuration` 零 HTTP；本补充不改变显式 submit 的调用方 signal 与既有不确定分类。

## Migration Plan

纯新增 Gateway host 模块与 OS keyring 条目，不迁移旧 Premium 数据。新增 production 依赖及 lockfile；在实现全部落地后的最终验收任务 4.3 执行项目 build/pack/install smoke：打包物必须含生成后的 `lib/runtime/tripo/**` 与依赖声明，在临时目录干净安装 tarball 后能解析 `@napi-rs/keyring` 并在当前 Windows Node 对 adapter 做随机非秘密 dummy smoke，最后清理临时包/条目；任一失败停下报告，不降级明文。env-only 用户无需 keyring。首次写入 stored 前无旧条目；回滚代码/装配并还原依赖后，env 和用户工作区文件不受影响，已保存的 OS 凭据条目可由系统凭据管理器手工删除（不自动删除其它 profile 数据）。旧 `state/tripo` 任务记录不危及运行，可保留诊断或手工清理。先模块、后算子/owner RPC，future UI 再经模块 connections 使用；本 change 不调用真实 Tripo/付费生成。

## Open Questions

- 官方中国区独立 API base 在实现时若仍无法从一手资料确认，继续 `tripo_region_unavailable` 并在交付说明；不阻塞 ov、catalog 或 env 只读机制。
- `@napi-rs/keyring` 在当前宿主 Node 的实际加载与 Windows 成功率作为实现首步实测门，不是产品范围未决；若失败停止按风险预案报告选项。无其它会影响规格的产品未决问题。

## CI delivery gates（PR #140 首轮实证）

- 代码功能测试通过不等于仓库全部交付门通过。PR首轮 `Gate (windows)` 在unit的function-budget静态门失败：12个hard函数>120（含runtime/app.ts::startApp123与11个runtime/tripo实现）与18个未登记81–120行band函数（含本次触及的runtime/app.ts::createApp96、runtime/gateway/build.ts::buildGatewayApp88）。硬上限无waiver；本轮不新增allowlist债务：把本次新增/触及的函数真实拆小到≤80行，行为与测试不变，不改checker/限制/baseline。
- `Gate (coverage)` 的4项失败与缓存均为交付接缝：新增合法生成物令generated-contract的固定数22过时；Tripo架构文档真实增长令release-consistency的固定行定位过时（断言本身有效，应更新真实坐标而不放宽）；D4批准的production依赖使旧install-smoke allowlist与空隔离cache的offline安装假设过时，实际`scripts/install-smoke.mjs`与`package-contract.test.ts`都需要可定位的离线registry缓存。PR第二轮实跑证明GitHub Windows/Linux runner仅靠`npm ci`后的默认cache仍缺`@napi-rs/keyring` packument/tarball而ENOTCACHED；因此准备方案必须确定且可复现（显式预热/供应pinned包及当前平台可选native包到隔离cache，并能在全新cache复测），不能依赖开发者本机历史cache，测试安装过程保持严格`--offline`。修复必须保留真实验证强度：依赖仍必需且锁定2.1.3、离线安装仍真实离线且可解析原生包、未批准依赖仍拒绝。
- PR第三轮Gate(ubuntu)在Windows与coverage已通过后首次跑到全量format门，发现早期27个`runtime/tripo`/对应单测文件未经过项目固定Prettier（Windows行与定向lint不覆盖全量format）。这是纯形式债务：新增5.9只做固定格式化，再验证函数预算、生成物零漂移、类型/测试/构建/探针不回归，绝不顺手改逻辑或规则。
- PR第四轮format已PASS，随后首次到达structure门发现7个Tripo源文件超过仓库单文件600行硬预算（capabilities/download/mask-sessions/reconciler/store/tasks/transport）：新增5.10要求按职责真实拆成`runtime/tripo/*.ts`内部模块并保留原公共入口兼容，禁止例外表/阈值绕过，同时function-budget、format、类型/测试/生成物/探针全部复验。PR第五轮Windows/coverage/Blender rows已PASS，Ubuntu首次到达finalization-no-shims，发现5.10的拆分把capabilities.ts、mask-sessions.ts及已有的runtime/tripo/index.ts变成纯多语句export...from中间层；5.10因此重开：要求这些入口吸收专用实现成为真实实现模块，不登记exceptions、不改门禁/allowlist，导出与全部行为/预算/覆盖保持，最终由真实PR Ubuntu完整门禁取证。这些是完成PR验收的修复项5.1–5.10，不是功能需求变更；重构后的语义由既有单测和lead对抗探针双重回归，最终由推送后的真实PR CI重跑确认平台差异。
