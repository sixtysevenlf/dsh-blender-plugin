# Design

## Context

E 接在已归档的 D 之后。D 已交付协议 13 / addon 2.1.1 的负向 fixture、生成 contract 层、单 gate 表和 tool action sets；E 只处理 host、工具边界、surface、发布包和 C 遗留，不改变 Gateway 协议语义。当前约束与事实见 `proposal.md` 的 Why 和 Impact，这里只记录影响实现选择的现状：

- 13 个 `ensureBackend` 调用点分布在 11 个工具和 `src/plugin-lifecycle.ts`；`src/host/backend/index.ts` 同时拥有 spawn、health、restart 和 port ownership，`src/plugin-lifecycle.ts` 另有 15s watchdog 与 `canRestartGateway`。
- 工具动作枚举已经由 `contracts/source/tools.json` 生成到 `shared/protocol/tool-surface.generated.ts`，参数仍是各 `index.ts` 的手写对象；`vTool` 的 `DynamicToolSpec` 把 S/O 擦成 `Record<string, unknown>`。
- `contracts/derived/ops.json` 有 353 条 Python op，其中 221 条 catalog:true；18 条 host-only catalog 使公开 catalog 为 239 条。122 条非 catalog 不应出现在 `plan` 的模型动作枚举里；`loop`/`opt`/`preset` 的固定子动作由 `contracts/source/tools.json` 显式声明，不属于 `ops.json` 的 353 条。没有 `contracts/derived/commands.json`；addon command 目录由 `blender/addon/dsh_blender_bridge/protocol/commands.py` 生成。
- `src/client/index.js` 是 3578 行无模块 JS；`scripts/build-client.mjs` 只做文件拷贝。`esbuild` 未安装，`vite` 已在 devDependencies。
- `package.json#files` 仍包含 `docs`、`tests`；`scripts/install-smoke.mjs` 依赖包内 `tests/helpers/fake-ws-addon.mjs`，且没有 gate 行。
- `tests/expected-fail.json` 的 22 条全部属于 E；`scripts/checks/test-layers.mjs` 对 no-gate-spawn 全层生效，对 no-repo-source 只在 unit 生效，对 source-text/literal-count 只在 contract 生效。
- `docs/reference` 不存在，`scripts/gen.mjs` 没有 docs 投影；ADR-0011 的承诺尚未实现，B 的设计把该决定留给 E。

## Goals / Non-Goals

**Goals:**

- 把 Gateway 进程生命周期和 Gateway HTTP 各自收敛到一个所有者，让工具、TUI、DNN、lifecycle 只依赖公开边界。
- 让 6 个工具的参数、动作和输出在编译期/运行期都有显式 schema，失败只经过一个 envelope。
- 用可重建的 TS 源和单文件 CJS 构建替换手写 client，并保持 loader 契约。
- 让发布包只含运行文件，且 clean install 可加载；把 package/install 检查变成 blocking gate。
- 清掉 C 的 `/job` 别名、surface 回显、schema-v1 importer/marker，同时保留首次启动的 queue 复制兼容。
- 把 E 的 22 条 expected-fail 清零，删除豁免接受路径，保留空 ledger 作为显式基线。
- 交付 `3.1.0-alpha.2`，严格拒绝 protocol 13 但版本 < 2.1.1 的 addon。

**Non-Goals:**

- 不新增第 7 个工具、op/family/route/wire command，不改变 6/36/239/25/26/29/13 的公开计数。
- 不重写 Gateway 协议、不引入双栈、不改变 addon 2.1.1 的 wire 行为。
- 不把 `runtime/vision` 搬进 `lib`，不改变 DNN 模型下载来源与实验状态。
- 不新建 `docs/reference` 树，不重写 docs 正文，不清理 MIGRATIONS/CHANGELOG 中的历史版本段落。
- 不实现 4.0 能力，不扩大 `skills/` 的行为面。

## Decisions

### D1. Host 生命周期归 `src/supervisor.ts`，HTTP 归 `src/gateway-client/`

`supervisor` 是唯一持有 Gateway 子进程状态的模块：spawn、health check、port ownership（`GATEWAY_IN_USE`）、15s watchdog、restart/backoff、退出清理。`plugin-lifecycle`、`virtual-gui-panel`、11 个工具和 DNN 都调用 `supervisor.ensureReady()` 或等价方法；headless receipts 不调用 ensure，只需在 task 1.3 使用 gateway-client；旧的 `src/host/backend/{spawn,process-scan,restart,host-id}` 只保留 supervisor 内部使用的纯 helper，不再导出第二套 ensure/restart。

`gateway-client` 独占 Gateway HTTP：JSON request、NDJSON 流、二进制 `frame.png`/`view`、lease headers、Result/Failure 解码、timeout、AbortSignal。TUI、工具、DNN 的 `/doctor`、headless receipts、virtual-gui panel 和 lifecycle 都通过它；外部模型下载留在 DNN 下载模块，明确标注“非 Gateway HTTP”。health probe 由 supervisor 通过注入的 `healthProbe` 调 `gateway-client`，不另写 fetch。

**Host supervisor / gateway-client 的接口**（1.2 / 1.3 按此实现，不再自行发明）：

```ts
export type Timer = ReturnType<typeof setTimeout>
export type HealthPayload = Record<string, unknown>
export interface GatewayChild {
  readonly pid?: number
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals): boolean
  once(event: 'exit' | 'error', listener: (...args: unknown[]) => void): this
}

export interface SupervisorDeps {
  port: number
  spawnGateway(port: number): GatewayChild
  probePort(port: number): Promise<'free' | 'listening'>
  healthProbe(signal?: AbortSignal): Promise<HealthPayload | null>
  hostId(): string
  killTree(child: GatewayChild): Promise<void>
  now(): number
  setTimeout(handler: () => void, ms: number): Timer
  clearTimeout(timer: Timer): void
}

export type EnsureResult =
  | { ok: true; adopted: boolean; failure?: null }
  | { ok: false; failure?: BackendOwnerFailure }

export interface HostSupervisor {
  ensureReady(): Promise<EnsureResult>
  endpoint(): { port: number; baseUrl: string }
  lastFailure(): BackendOwnerFailure | null
  stop(): Promise<void>
}

export interface GatewayRequest {
  method: 'GET' | 'POST'
  path: string
  body?: unknown
  timeoutMs?: number
}

export type GatewayResult<T> = { ok: true; value: T } | { ok: false; failure: Failure }

export interface BinaryResponse {
  status: number
  headers: Record<string, string>
  bytes: Uint8Array
}

export interface GatewayClient {
  health(signal?: AbortSignal): Promise<HealthPayload | null>
  requestJson<T>(req: GatewayRequest, signal?: AbortSignal): Promise<GatewayResult<T>>
  requestNdjson<T>(
    req: GatewayRequest,
    onEvent: (event: T) => void,
    signal?: AbortSignal,
  ): Promise<GatewayResult<void>>
  requestBytes(req: GatewayRequest, signal?: AbortSignal): Promise<GatewayResult<BinaryResponse>>
}

export function createSupervisor(deps: SupervisorDeps): HostSupervisor

export interface GatewayClientDeps {
  baseUrl: string
  fetch?: typeof fetch
}

export function createGatewayClient(deps: GatewayClientDeps): GatewayClient
export function baseUrlForPort(port: number): string
```

- supervisor 在构造时接收 `port` 和依赖；`ensureReady()` 不再接收 port，`endpoint()` 是工具、lifecycle、TUI 获取 `{ port, baseUrl }` 的唯一来源。生产构造点为 `createSupervisor({ port: resolveHttpPort(), ... })`；13 个调用点不再各自保存或传入 port。supervisor 只使用 `deps.port` 调用 `spawnGateway`/`probePort`，`healthProbe` 不再接收 port，不存在第二个可传入的 port。
- `probePort(port)` 只判断 listener 是否存在，返回 `free`/`listening`；`ensureReady()` 对 `free` 直接 spawn，对 `listening` 调一次 `healthProbe()`：health 为 null 时构造 `GATEWAY_IN_USE` 且不 spawn；`gateway.hostId` 为空（legacy/无 owner）或等于 `hostId()` 时 adopt；非空且不同时构造 `GATEWAY_IN_USE`。不重复探测。`GatewayChild.signalCode` 与 `exitCode` 一起参与存活判断，不能用 `exitCode === null` 单独判断。
- `baseUrlForPort(port)` 是唯一 URL 规则，放在已有 `src/constants.ts`（复用 `HOSTNAME`），不新建 host helper，也不让 gateway-client 反向依赖 host。生产 composition root 固定 `port` 创建 supervisor，再以 `supervisor.endpoint().baseUrl` 创建绑定 client；health probe 用 late-bound closure 注入，并保证在 `ensureReady` 前完成绑定，避免构造循环和 supervisor -> gateway-client 依赖。所有生产消费者从该 binding 获取 supervisor/client，不再自行传 port；详见 D14.4。
- `GatewayRequest` 只有 method/path/body/timeoutMs；caller/lease headers 和 holder 由 `GatewayClient` 内部构造，调用方不拼 header，也不重复序列化 body。`GatewayResult<T>` 是 `{ ok: true; value: T } | { ok: false; failure: Failure }`。
- `requestBytes(req, signal?)` 返回 `BinaryResponse { status, headers, bytes }`，`headers` 的 key 统一小写；它负责二进制 body 和非 2xx 的 Failure 归一。`src/gateway-client/frame.ts` 用它实现 `fetchFrame`/`fetchView`，签名和返回的 `FrameResult`/`ViewResult`（含 `png`/`ms`/`hash`/`meta`）与当前 `src/host/http.ts` 保持一致，读取小写 `x-dsh-view` 并计算 frame hash；工具只 import 该 helper，不直接 `fetch`/`arrayBuffer()`。
- health 只保留一个实现：`GatewayClient.health`。1.2 的 supervisor 通过注入的 `healthProbe` 判活；1.3 在构造 supervisor 时注入 `healthProbe: (signal) => client.health(signal)`。supervisor 不直接 `fetch`，也不依赖 gateway-client 的实现模块；不保留第二个 `probeHealth` 实现。headless receipts 和 virtual-gui panel 也在 1.3 使用 client，不允许保留 `backendJson`/`backendPost`。

**Web UI 的边界**：`src/surfaces/web` 是浏览器 bundle，保留自己的 `fetchJSON` 浏览器 transport；它不是 Host/TUI/tools/headless 的 Gateway HTTP client，也不进入 `tsconfig.web.json` 的 gateway-client 依赖。E 的“一个 HTTP client”指 Host 侧；web bundle 的请求只服务 UI 状态，不得被 Host 模块 import，也不得成为第二个 Host client。task 3.2/3.4 明确保留这一例外。

**与 runtime ProcessSupervisor 的边界**：runtime 的 ProcessSupervisor 只拥有 Gateway 内部子进程；`src/supervisor.ts` 拥有 Gateway 父进程，是 host 侧唯一例外。`src/supervisor.ts` 不构造 runtime ProcessSupervisor；`repo-architecture` delta 需要一个 scenario 明确此范围。

**替代方案**：保留 `src/host/backend` 作为 owner，只把 HTTP 抽成 client。放弃，因为 13 个 ensure 点和 lifecycle 的第二套 watchdog 仍在，E 的“单 owner”退出条件无法验证。另一个替代是让每个工具注入 fetcher；放弃，因为 6 个工具会继续复制 header/parse 逻辑。

### D2. 工具 schema 的源是 `contracts/source/tools.json`，不是 ops.json 或 commands.json

在 `tools.json` 的每个工具下增加 `parameters`、保留 `actions`，并增加 `output`。`parameters` 使用 DSH 的 `ParameterSchemaSpec`（字段 → type/description/enum/required），`output` 使用 DSH 的 `ValueSchemaSpec`（成功/Failure 联合）；不使用 raw JSON Schema。`actions` 仍是 action 词表的唯一来源：只有 `actions.length > 0` 的工具才生成 `parameters.action`（enum 为该工具的 actions），空集合的工具不生成 `action` 属性；现有字段的可选性/默认值保持不变。未知 action 由 DSH 参数 schema 在 execute 之前拒绝（DSH args error，列出可用 action），不进入工具 envelope，也不发 HTTP；这里不做 execute 层的第二套 action 白名单。

`scripts/gen/tools.mjs` 只生成一个文件 `shared/protocol/tool-surface.generated.ts`：

- `TOOL_NAMES` 与 `ToolName`：保留现有消费者（`src/tools/action-sets.ts`）的生成常量，不从手写列表替代。
- `TOOL_ACTION_SETS`。
- `TOOL_PARAM_SCHEMAS`：`as const satisfies Record<ToolName, ParameterSchemaSpec>`。
- `TOOL_OUTPUT_SCHEMAS`：`as const satisfies Record<ToolName, ValueSchemaSpec>`；成功 schema 有两个合法形状：text-only（`text` + 可选 `image`/`images`）和 receipt-bearing（同一组字段 + `envelope: PlanReceipt`）；`envelope` 只允许在 receipt-bearing 分支出现，且只允许 `blender_op`，help/loop/opt/preset 返回 text-only。失败分支是 D3 的 `ToolFailureEnvelope`；成功/失败用 `oneOf` 表达。由于 JSON Schema 不能按 action 分支，plan 的 receipt 由 task 2.1/2.3 的 per-action contract test 保证，MUST NOT 把 `envelope` 设为所有 success 的全局 required。
- `ToolArgs<N> = InferArgs<(typeof TOOL_PARAM_SCHEMAS)[N]>`、`ToolOutput<N> = InferValue<(typeof TOOL_OUTPUT_SCHEMAS)[N]>`，以及 `TOOL_SCHEMA_VERSION`。

不生成 `tool-types.generated.ts`；类型由同一份生成常量推导，避免第二套事实。`vTool<N extends ToolName>(name, spec)` 的 `spec` 只提供 name/description/execute/render，以及现有并发/超时元数据 `isConcurrencySafe?` / `timeoutMs?`；它从生成 map 注入 `parameters` / `output`，保留版本前缀、`cardPresenters` 和 lossless sanitize，工具层不得再传 `ANY_SCHEMA`。每个工具的 `schema.ts` 只 re-export 生成的参数/输出类型和 name/description，不手写 schema 字段。降级诊断是唯一例外：`src/tools/schema-diagnostic.ts` 使用 `vDiagnosticTool(...)` 显式传入 `parameters`/`output`，不读取生成 map，也不进入 `TOOL_NAMES` / `TOOL_OUTPUT_SCHEMAS`；否则 schemastery 解析失败时既不能注册占位工具，也会把诊断 schema 当成第六个公开 surface。

生成器只做 `ValueSchemaSpec` → `defineTool` 的输入；`defineTool` 负责编译成 registry 的 raw `JsonSchemaNode`。生成文件不得同时保存 raw JSON Schema，也不得手写第二个 `validateJsonSchemaValue`。

`blender_op` 的 `op` 参数枚举由 catalog 的 239 条与 `tools.json` 显式声明的 `loop`/`opt`/`preset` 子动作并集生成；catalog 239 仍是 `plan` 的唯一 op 来源，`ops.json` 的 353 条只用于 Python dispatch，不作为模型 catalog。各工具的 `action` 仍来自 `tools.json`。command 帮助文本直接 import `runtime/catalog/commands.generated.ts`，不复制到 `tools.json`。

**替代方案**：直接从 `contracts/derived/ops.json` 生成。放弃，因为会暴露 122 条非 catalog op，且没有参数签名。新建 `contracts/derived/commands.json`。放弃，因为源已经是 addon 的 `commands.py`，再加一层会制造第三份事实。

### D3. 输出是成功/失败联合，失败只经 `failure()`

每个工具的 `output.schema` 是：

```ts
type PlanDefect = {
  id: string
  code: string
  severity?: string | null
  object?: string | null
  measured?: Record<string, unknown> | null
  fix_hint?: string | null
}
type PlanNext = { op: string; args?: Record<string, unknown> | null; why?: string }
type PlanReceipt = {
  contract: 'receipt.v2'
  op: string
  verdict: string | null
  summary: string
  top_defects: PlanDefect[]
  next: PlanNext[]
  images: string[]
  provenance: { ms: number | null }
  counts?: Record<string, unknown>
  detail?: { path: string | null; bytes: number | null; id: string | null }
}

type ToolSuccess = {
  text: string
  image?: string
  images?: string[]
  /** Only blender_op's success branch carries a PlanReceipt; the other five tools omit it. */
  envelope?: PlanReceipt
}
type ToolFailureEnvelope = Failure & {
  message: string
  next_action: string
  detail?: string
  root_cause?: string
  fix?: string
  fallback?: { kind: string; summary: string }
  evidence?: Record<string, unknown>
}
type ToolOutput = ToolSuccess | { text: string; envelope: ToolFailureEnvelope }

interface ToolSpec<N extends ToolName> {
  name: N
  description: string
  execute(args: ToolArgs<N>, exec: ToolRunContext): Promise<ToolOutput<N>>
  render(args: ToolArgs<N>, value: ToolOutput<N>): ContentBlock[]
  isConcurrencySafe?: () => boolean
  timeoutMs?: number
}
function vTool<N extends ToolName>(name: N, spec: ToolSpec<N>): ToolDefinition

interface DiagnosticToolSpec {
  name: ToolName
  description: string
  parameters: ParameterSchemaSpec
  output: { schema: ValueSchemaSpec; render: (args: unknown, value: unknown) => ContentBlock[] }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
  isConcurrencySafe?: () => boolean
  timeoutMs?: number
}
function vDiagnosticTool(spec: DiagnosticToolSpec): ToolDefinition
```

`vTool` MUST 把 `isConcurrencySafe` / `timeoutMs` 原样传给 `defineTool`，六个工具的这两个值与 alpha.1 保持一致。`vDiagnosticTool` 只允许 `src/tools/schema-diagnostic.ts` 使用：它接受显式 `parameters`/`output`，不读取生成 map，不进入 `TOOL_NAMES` / `TOOL_OUTPUT_SCHEMAS`；这是 schemastery 解析失败时的降级占位路径，不是第七个公开工具。`ToolFailureEnvelope` 是 canonical `Failure` 的扁平扩展，不是现有嵌套 `envelope.error` 对象：`Failure` 提供 `ok:false`、`code`、`error`（code 字符串）、`hint`、`stage`、`http`、`retryable`；`message` / `next_action` / `detail` 是人读字段，`root_cause` / `fix` / `fallback` / `evidence` 是可选细节。`toolError(code: FailureCode, details: { message: string; next_action: string; detail?: string; root_cause?: string; fix?: string; fallback?: { kind: string; summary: string }; evidence?: Record<string, unknown> }, stage?: AvailabilityStage)` 内部调用 `failure(code, { ...details }, { stage })`；未注册 code 由 `failure()` 拒绝，不再走 `availabilityFailure`。`src/ui/cards.ts` 从扁平 `envelope` 读字段，不再读 `envelope.error.message`；`text` 仍是人读通道。成功分支和嵌套的 `PlanReceipt` 都使用 `additionalProperties: false`；失败分支允许 canonical `Failure` 的扩展字段；`__losslessNote` 不得作为额外字段进入成功对象，sanitize 提示只追加到 `text`，否则由 schema 拒绝。

成功/失败判别 MUST 使用 `envelope.ok`：失败分支要求 `envelope.ok === false`，成功 `PlanReceipt` 没有 `ok` 字段；`oneOf` 的两个分支不能靠“有 envelope”判别。`blender_op` 的成功输出允许可选 `PlanReceipt`，其他五个工具的成功 schema 不出现 `envelope`。这不是通用 `SuccessEnvelope`；`PlanReceipt` 的 TS 形状只在 `src/tools/op/plan-response.ts` 声明，`tools.json` 中 `blender_op` 的 output 是它的 runtime schema，task 2.3 的 schema 测试保证两者一致。R1 明确 success schema 同时接受 text-only 和 receipt-bearing；plan 必须返回 receipt 由 per-action contract test 证明，因为 schema 不能按 action 分支。

`output.schema` 是唯一结构校验点：`vTool` 把生成 map 中的 `ValueSchemaSpec` 传给 `defineTool`，由 DSH 编译为 raw `JsonSchemaNode`；registry 在调用 `output.render` 之前用 `validateJsonSchemaValue` 校验 canonical value，非法结构抛 `ToolOutputError`。工具层不得手写 raw schema，也不得再调用第二个校验器。`present.ts` 只做纯 model-facing 投影：共享的 `renderStructured` 放在 `src/surfaces/core/render.ts`，`present.ts` 用它实现 `render`；它不校验、不对 schema-valid 值抛错。JSON Schema 无法表达的语义检查放在 `execute` 内，失败返回 `toolError`。`vTool` 的 lossless sanitize 在 registry 校验之前完成，schema 必须覆盖 sanitize 后的形状。`vTool<N extends ToolName>(name, spec)` 用 D2 的 `ToolArgs<N>` / `ToolOutput<N>` 约束 `execute` 参数和返回值，`defineTool` 只在最后做一次窄化；`spec` 不接受 `parameters` / `output` / `ANY_SCHEMA`。

**替代方案**：为 239 个 op 各生成一个输出 schema。放弃，因为 op 签名大量是 `**kwargs` / `()`，逐 op schema 既不可信又会膨胀生成物。只做 TypeScript 类型、不做运行期校验。放弃，因为模型输出仍可能把 undefined/NaN 或错误 envelope 透传。

### D4. Web 用 esbuild 直接构建 CJS，保留 loader 包装

新增 `esbuild` devDependency（版本以 lockfile 为准），`scripts/build-client.mjs` 改为：

- 入口 `src/surfaces/web/index.ts`，`bundle: true`、`format: 'cjs'`、`platform: 'browser'`、`external: ['react']`、`sourcemap: true`。`src/surfaces/web` 按 `index.ts` + `context.ts` + `data.ts` + `presence.ts` + `settings/` 目录组织：`index.ts` 只做 `apply`/`inject`/`__selftest` 与 React/ctx/rpc 注入，`data.ts` 只放浏览器 transport、backend/selection/draft 数据逻辑，`presence.ts` 承接 Presence 面板与 selection bridge，`settings/index.ts` 只做组装，`settings/config.ts`/`settings/config-page.ts` 承接配置卡/页，`settings/dnn.ts`/`settings/dnn-modals.ts` 承接 DNN UI。每个切出的文件 MUST ≤600 行；超过时继续拆 `data/transport.ts`/`data/selection.ts`、`presence-bridge.ts` 或 `settings/*.ts`，不得提高 `check-structure` 的 600 上限或登记 per-file waiver。每个迁移出的函数 MUST ≤120 行；81–120 行仅当函数是内聚单元时登记 `config/function-budget-allowlist.json`，>120 不允许。slice MUST NOT 反向 import `index.ts`。
- 用 banner/footer 包住 `window.__ModuleLoader__.load({ id: 'dsh-blender-plugin', factory: (require) => { var module = { exports: {} }; var exports = module.exports; ... return module.exports } })`。
- 构建后校验 bundle 内没有 `node:` / 顶层 await / ESM export，并检查 factory 只被调用一次。

**Web TS 的类型/构建边界**：

- 新增根 `tsconfig.web.json`：`lib: ["ES2023", "DOM", "DOM.Iterable"]`、`noEmit: true`、`jsx: "react"`；include `src/surfaces/web/**/*`、`src/surfaces/core/**/*` 和 `src/features/dnn/client.ts`。根 `tsconfig.json` exclude `src/surfaces/web/**`，`tsconfig.build.json` 不 emit web。web 不 include `src/gateway-client`；Browser `fetchJSON` 是 UI transport 的显式例外（D1）。
- `npm run typecheck` 追加 `tsc -p tsconfig.web.json`；`scripts/check-build.mjs` 对 host/web 分别 typecheck，host 的临时 tsconfig 继续排除 web。
- 新增 `@types/react` devDependency；不新增 runtime dependency。web 代码使用 classic `React.createElement` / `jsx: "react"`，不得 import `react/jsx-runtime`，因为 loader 只注入 `require('react')`。
- `scripts/build-client.mjs --check` 用 esbuild 构建到临时目录，比较 sha256 与 `lib/client.js`（含 map）；不一致即失败。
- `scripts/build.mjs` 删除 build-client 缺失时的静默 skip；构建失败必须非零。

**替代方案**：用现有 Vite/Rollup。放弃，因为 CJS + 自定义 loader 包装需要额外的 output 配置，且 Vite 的 library mode 会引入不必要的浏览器目标假设。继续手写拷贝。放弃，因为无法给 3578 行 JS 提供类型和单文件构建验证。

### D5. Surfaces 只移动需要共享的部分

新增 `src/surfaces/web/`（TS 源 + 入口）和 `src/surfaces/core/`（纯文本/状态选择与 `render.ts` 纯 projection helper，无 DOM/Node API）。`src/tui/` 保持原路径，改为 import core 和 gateway-client；`src/ui/cards.ts` 保持原路径，只保留 `presentCall` / `presentResult` 卡片适配，不再定义 `renderOne` / `renderStructured` 或模型侧输出。`src/tools/<name>/present.ts` 是 model-facing render 的唯一 owner，使用 `src/surfaces/core/render.ts` 的共享 helper；`renderStructured` 及其 `safeStringify` 等 JSON helper 一并迁到该文件，`cards.ts` 只保留卡片专用的 `isEnvelopeBlock` / 格式化逻辑。

ESLint 元素矩阵登记 `src/surfaces/core`、`src/surfaces/web`、`src/gateway-client`、`src/features/dnn` 和 `src/supervisor.ts`；新增/变更的 allowed edges 固定如下（不允许 per-file waiver）：

| from | 新增允许的 to |
|---|---|
| `tools` | `gateway-client`、`surfaces/core` |
| `tui` | `gateway-client`、`surfaces/core` |
| `host` | `gateway-client` |
| `headless` | `gateway-client` |
| `plugin` | `supervisor`、`features/dnn` |
| `gateway-client` | `constants`、`contracts`、`utils`（不依赖 host/tools） |
| `supervisor` | `constants`、`contracts`、`host` |
| `surfaces/core` | `contracts`、`utils` |
| `surfaces/web` | `surfaces/core`、`features/dnn`、`contracts`、`utils` |
| `features/dnn` | `constants`、`contracts`、`host`、`gateway-client`、`utils` |

`surfaces/web -> features/dnn` 只允许 `src/features/dnn/client.ts`；`config`/`probe`/`download`/`home`/`pins` 是 Node-only，web MUST NOT import，也不得 import `index`/barrel 或 `card`。ESLint 的 element 级允许边不能替代这条文件级限制，task 3.2 用 import 检查收口。

`src/gateway-client` 和 `src/supervisor.ts` 的 root category、以及上述新元素的 allowed edges 必须在同一个 `eslint.config.mjs` 变更中登记；现有 `default: disallow` 和 `boundaries/no-unknown-files` 不放宽。

R1（2026-12-14）确认：表中没有 `supervisor -> gateway-client`，也没有 `gateway-client -> host/exec-context`；当前实现的两条边是 W5 的偏差，不是许可。修复 MUST 把生产 wiring 移到 composition root、把 caller/exec context 移到中性模块，且 MUST NOT 通过新增边或 per-file waiver 收口。如果实现只能通过新增边完成，停下来提交 design review，不得静默放宽边界。

**替代方案**：把 TUI 和 cards 一起搬到 `src/surfaces/tui`。放弃，因为 E 的目标是共享核心，不是目录美学；大搬家会扩大 diff 和测试改动。

### D6. DNN 归 `src/features/dnn/`

把 `src/host/dnn-config.ts`、`dnn-download.ts`、`dnn-home.ts`、`dnn-pins.ts`、`dnn-probe.ts` 和 client 里的纯 DNN 选择/格式化函数迁到 `src/features/dnn/`，按 config/probe/download/home/pins/card 分文件。`src/plugin.ts` 只负责注册 settings/card；`src/host/dnn-home.ts` 的 `GPU-DIY.md` 读取移入 feature。client 的 DNN 纯函数放 `src/features/dnn/client.ts`，不得 import Node API；Node-only 的 config/probe/download/home/pins 不进入 web tsconfig。client 的 DNN 纯函数改为 import TS 模块，使 `client-dnn.test.ts` 不再读 `src/client/index.js`。`docs/配置参考.md` 和 `docs/vision-custom-backend.md` 的旧路径由 task 3.6 在迁移时一并更新；`docs/architecture.md` 中的 DNN 路径由 task 6.3 更新，task 3.6 的 Verify 不扫描 architecture。

**替代方案**：继续留在 `src/host/`。放弃，因为 host 已经拥有进程/HTTP/插件生命周期，DNN 的模型状态和 probe 是产品 feature，不是 host 基础设施。

### D7. 发布包用正向 allowlist + 自包含 smoke

`package.json#files` 改为正向 allowlist + 显式否定：

- `lib/index.js`、`lib/client.js`、`lib/client.js.map`、`lib/**/*.js`、`lib/**/*.d.ts`、`lib/**/*.js.map`；用 `!lib/client.next.js`、`!lib/client.next.js.map`、`!lib/surfaces/web/**`、`!lib/tsconfig.tsbuildinfo` 排除中间产物。
- `blender/python/**`、`blender/addon/dsh_blender_bridge.zip`；用 `!**/__pycache__/**`、`!**/*.pyc` 排除缓存。
- `runtime/vision/worker/**/*.py`、`runtime/vision/requirements.lock`、`runtime/vision/assets/GPU-DIY.md`。
- `vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe`、`vendor/win-hidden-desktop/build.json`；不再收整个 vendor 目录。
- `skills/**`，以及根 `README` / `LICENSE` / `CHANGELOG` / `MIGRATIONS` / `cordis.patch.yml` / `dsh-blender.config.example.json`。

`tests/`、`docs/`、`contracts/`、`src/`、`runtime/**/*.ts`、`**/*.obj`、`**/*.tsbuildinfo`、`lib/client.next.js*`、`lib/surfaces/web/**` 不进入包。package-contract 和 install smoke 断言以上禁止路径，而不是只断言“每个路径都在 allowlist”。

`scripts/install-smoke.mjs` 保持自包含：fake WS addon helper 保留在 `tests/helpers/fake-ws-addon.mjs`（dev-only，不进包），smoke 从仓库 dev 路径加载它，不移动现有测试 consumer；smoke 在临时目录 `npm install <tarball>`，加载 `lib/index.js`，用 vm 加载 `lib/client.js`，检查 zip/worker/lock/GPU-DIY/vendor，并在缺资产时输出缺失路径 + 修复方向。`scripts/gate.mjs` 增加 `smoke-install` 行（依赖 build，local true，Ubuntu+Windows），release workflow 通过 gate 选择该行。

**替代方案**：保留 tests/docs 在包里，只加 allowlist 测试。放弃，因为 tarball 仍会很大且测试 fixture 成为运行依赖。用 `npm pack` 后删文件。放弃，因为 packlist 不再是声明式事实，无法从 `package.json` 审计。

### D8. 最低 addon 版本是生成常量，handshake 与 launch 共用

`contracts/source/protocol.json` 增加 `addon.minimumVersion: "2.1.1"`；`scripts/gen-gateway-schema.mjs` 输出 `ADDON_MINIMUM_VERSION = "2.1.1"` 到 `runtime/transport/gateway-schema.generated.ts` 和 `blender/addon/dsh_blender_bridge/gateway_schema.py`。`runtime/transport/addon-version.ts` 的 `compareAddonVersion(version, minimum): -1 | 0 | 1` 只接受 2–3 段十进制数字（缺省 patch 归一为 0），按数值逐段比较；空串、非数字、负数、前导 `+`、prerelease/build 后缀一律返回 `-1`（视为不兼容），不抛异常、不引入 semver/range。`runtime/transport/addon-handshake.ts` 用 `compareAddonVersion(version, ADDON_MINIMUM_VERSION) >= 0` 判断。`runtime/launch/resolve.ts` 的 Python 片段插值同一个 `ADDON_MINIMUM_VERSION` 字符串，并在片段内做相同的 2–3 段数字校验后转 tuple；不写 `(2, 1)` 或其他最小版本字面量。失败 code 采用 `unsupported_addon_version`（与现有 `unsupported_protocol` 同形）并带 `upgrade_required: true`，消息必须包含 2.1.1。

**替代方案**：分别硬编码在 TS 和 Python 片段。放弃，因为两处已经漂移（launch >=2.1，handshake 只查非空）。只改 handshake、不改 launch。放弃，因为 launch 的 addon_ok 会继续接受 2.1.0。

### D9. 文档计数用标记片段，不新建 docs/reference

新增 `scripts/gen-docs.mjs`，从 `contracts/derived/counts.json` 和 `package.json` 生成 **3 个固定片段**，每个片段一个独立 marker block：

```text
<!-- dsh:counts:model:start -->
6 tools · 36 families · 239 ops
<!-- dsh:counts:model:end -->
<!-- dsh:counts:addon:start -->
25 commands · 26 wire · protocol 13
<!-- dsh:counts:addon:end -->
<!-- dsh:counts:version:start -->
plugin {{package.version}} · addon {{counts.addonVersion}}
<!-- dsh:counts:version:end -->
```

模板中的 `{{package.version}}`/`{{counts.addonVersion}}` 是来源占位，不是写字面量；英文文件使用上面的结构，`docs/zh/README.md` 和 `llms.txt` 使用中文模板：`6 个工具 · 36 families · 239 ops`、`25 个命令 · 26 条 wire · protocol 13`、`插件 {{package.version}} · addon {{counts.addonVersion}}`。三个 block 必须按 model、addon、version 顺序连续出现，各项值只从 `counts.json` 的 `tools/families/ops/commands/wireCommands/protocol/addonVersion` 和 `package.json#version` 读取，不允许其他分隔符或换行。task 4.3 生成的是当前 package 的 `3.1.0-alpha.1`；task 6.2 bump 到 `3.1.0-alpha.2` 后重新生成并更新 golden，最终值以 6.2 为准。

docs 的 ownership 固定：task 4.3 只插入 marker block 和 alpha.1 golden，不改 marker 之外的 prose；task 6.2 只更新版本源、marker 生成区和 golden，不改 docs 散文；task 6.3 只改 marker 之外的安装/架构/ADR 正文，计数和版本以 `gen-docs` 为准，任何任务都不得手改 marker 内容。

首次插入位置固定为：README 首段之后、`## Contents` 之前；docs/zh/README 首段之后、`## 目录` 之前；docs/architecture 首段之后、`## 1. System shape` 之前；AGENTS 首段引用块和其后的导语段落之后、`## 1. Commands` 之前；llms 第一个 blockquote 之后、`## Blender 原生选中` 之前。生成器不创建 marker、不猜锚点；**三个 marker 任一缺失、重复或乱序即失败**。`npm run gen -- --check` 校验，`gen-docs` 只替换标记区，不格式化全文。ADR-0011 的“docs/reference + count fragments”措辞在 docs 任务中改为“generated fragments”，不新建目录。

**替代方案**：生成 `docs/reference/*.md`。放弃，因为当前没有导航/站点消费这些页面，ADR 的承诺可以先以最小投影兑现。手写计数并加测试。放弃，因为测试只能发现漂移，不能消除手工复制。只用单个 `dsh:counts` 区块。放弃，因为会把 7 个值锁成一个跨语言模板，无法同时保持中英文文案和单项校验。

### D10. Expected-fail 保留为空 ledger，删除豁免接受路径

`tests/expected-fail.json` 最终为 `{"version":1,"entries":[]}`，保留文件是因为 repo-gates 仍要求一个完整 owned 文件（空 entries 是合法基线）；staleness/ownership、no-gate-spawn baseline 和 A/B 过渡豁免要求在 `repo-gates`/`repo-architecture` 的 delta 中 REMOVED。`scripts/checks/test-layers.mjs` 的 `--check` 不再接受 owner/expiry 条目，也 MUST NOT 把 ledger entries 当作 expected map；任何 violation 直接非零退出，任何非空 ledger 也直接失败。`--write` 仍可用于本地诊断，但只能输出到 stdout 或 `local-workspace/`，MUST NOT 写入 tracked fixture 并通过后续 `--check`；E 的任务逐条清除，禁止用 skip/放宽断言。Python 的 `tests/contract/python/test_python_api.py` MUST NOT 读取 `kind:"behavior"` 条目或按 entry 跳过 API 失败；行为错误必须直接失败。

**替代方案**：删除文件并删除相关 requirement。放弃，因为这会在 archive 时移除三条仍然有价值的 gate 约束，且“空基线”本身就是可验证的退出条件。保留条目到过期。放弃，因为 E 的退出条件就是清零。

### D11. C 清理只删过渡层，保留首次启动复制

删除：`/job` 的 `submit`/`kill` host 归一化、`surface` 输入、`JobSurface.inputOp` 回显、schema-v1 `restoreLegacyRow`、ledger `importLedger`、`.legacy-queue-v1` / `.legacy-import-v1` marker。保留：`DSH_QUEUE_STATE` 覆盖、`legacyWorkDirs()` 的目录发现、`migrateLegacyQueueState` 对每个 workDir `queue.json` 的一次性复制（这是用户数据迁移，不是 C 协议过渡）。

**替代方案**：连 workDir 复制一起删。放弃，因为老用户的排队作业会静默丢失。保留 marker 作为“已迁移”标记。放弃，因为 marker 是 C 的双写痕迹；用 schema=2 的 queue 本身判断即可。

### D12. 版本 bump 覆盖所有事实源

`package.json`、`src/constants.ts`、`tests/BEHAVIOR_MATRIX.json`、`tests/fixtures/route-matrix.rows.json`、`scripts/checks/workflow-coverage.mjs` 的默认版本、docs 安装串、`docs-bilingual.test.ts`、`addon-pack.test.ts`、三个 docs marker 和 `tests/fixtures/docs-generated.golden.json` 同步到 alpha.2；`CHANGELOG` 合并 A/B/D/E 的用户可见条目，`MIGRATIONS` 增加 2.1.0 → 2.1.1 的升级说明。`tests/expected-fail.json` 不参与版本。

**替代方案**：只改 package.json 和 constants。放弃，因为 release-consistency 会失败，文档/矩阵会继续显示 alpha.1。

### D13. 修复轮 R1：只关闭验证发现，不扩大 E 的边界

R1 不新增 capability，也不改变 E 的计数、协议、owner 或 package 边界；它只把已经声明的行为补到可验证状态。所有 R1 修复必须有一个在修复前会失败的测试，且不得用降低阈值、永久排除、expected-fail 或强制 kill 换取绿色。

#### D13.1 工具 success 的两个形状

`contracts/source/tools.json` 的 success 同时接受 text-only 和 receipt-bearing；`envelope` 只允许 `blender_op` 的 receipt 形状，help/loop/opt/preset 不需要 envelope。生成器必须保持单源；不允许手改 `tool-surface.generated.ts`，也不允许把 `envelope` 改成所有 success 的 required。plan/receipt 的必填性由 per-action contract test 证明，因为 JSON Schema 不能按 action 分支。见 D2/D3。

#### D13.2 expected-fail 只有一个入口，且不能压制

Node checker MUST NOT 读取 `tests/expected-fail.json` 的 entries 作为 expected set；`--check` 在任何 violation 或任何非空 entry 时失败；`--write` 只产生诊断输出，不写 tracked fixture。Python API contract MUST 删除 `BEHAVIOR_OWNER`/`_behavior_entries`，任何 API failure 直接失败。见 D10。

#### D13.3 supervisor 恢复 alpha.1 的可观察生命周期

W3 的三处差异按 behavior-preserving 处理，不静默改变语义：

- `autoStart=false` 时 watchdog 仍按 alpha.1 的无条件 15s 规则工作；如果团队以后要改成“完全不自动探测”，必须另有 design/spec 变更，不在 R1 内做。
- spawn 后 health 探测在旧实现的同一点（第 6 次探测）重试 spawn，避免 Gateway 释放端口的竞争；
- restart budget 耗尽时先 SIGTERM/SIGKILL 并清理 owned 进程，再返回失败，不留下卡死进程。

这些行为由 task 1.1 的 fake deps 测试覆盖；不得为测试新增 production-only hook。见 W3。

#### D13.4 gateway-client 的 Failure 与错误码

`requestNdjson` MUST 返回 `GatewayResult<void>` 或在等价结果上报告 Failure；非 2xx、空 body、坏 NDJSON 不得 throw 原始解析异常。caller abort 仍按 abort 处理。调用方在 `session/execute.ts` 和 `virtual-gui-panel.ts` MUST 把 transport Failure 映射回 alpha.1 的 `gateway_unreachable`/`doctor_failed` 等 code，不得退化成通用 `backend_error`/`virtual_gui_unavailable`。`/view` 是 read gate，请求体 MUST 保持旧形状，不额外注入 holder。见 W1/W4/S1。

#### D13.5 supervisor 与 gateway-client 的边

W5 的修复是让实现回到 D5，而不是修改 D5 迁就实现：supervisor MUST NOT import gateway-client 的实现模块，gateway-client MUST NOT import host 的高层模块。生产 wiring 通过 composition root 注入 health probe；caller headers/exec signal 移到中性 `constants`/`contracts`/`utils` 或通过 deps 注入。ESLint 的 element 表和文件级 import 检查必须在同一变更中收口；如果无法在不新增边的前提下完成，停止并提交 design review。

#### D13.6 CI 只走 gate

release workflow MUST NOT 直接运行 `npm run smoke:install`；package/allowlist/install smoke 只通过 gate 行执行。`workflow-coverage.mjs` 的 allowlist/required row 同步更新，并有 self-test 证明直接 smoke 调用会失败。见 W2。

#### D13.7 Web 源测试与 coverage

当前 coverage include 覆盖全部 `src/**/*.ts`（`vitest.config.ts`），E 新增的 `src/surfaces/web` 在 Node 测试中接近 0%，导致 PR coverage job 失败。R1 的修复策略是：

- 新增 `tests/unit/js/web-*.test.ts`，优先用现有 Vitest + `jsdom` devDependency 直接 import `src/surfaces/web` 源文件；纯逻辑用 Node 环境，DOM/React-like 组件用 jsdom 或 fake `ReactLike`。不引入新的单元测试框架。
- Playwright 是后续浏览器 E2E 层，不能替代 Vitest 的 V8 coverage；R1 不把 Playwright 作为 coverage job 的修复。
- 如果某个 browser-only 模块确实无法在源级覆盖，必须有明确的范围、理由和替代验证，作为有时限的 coverage 例外；MUST NOT 永久排除整个 `src/surfaces/web`，MUST NOT 降低全局或 changed-lines 阈值。
- 修复后重新运行 `npm run gate -- --only coverage-js,coverage-python,coverage-check`（即 JavaScript/Python coverage + coverage-diff 的完整 gate 序列），不得只改阈值。

#### D13.8 linux-preview 的 stale 诊断与有界关闭

`tests/e2e/linux_preview_see.mjs` MUST 删除对已删除 `getLastBackendFailure` 的 import/调用，保留 `/health` 日志和 `blender_see` 的失败 detail。E2E MUST 在 catch/finally 中停止 session 并以 timeout 等待 `app.close()`，记录 Blender/Xvfb 残留；任何 cleanup 失败仍退出 1。MUST NOT 用 `pkill`、`process.exit(0)` 或吞异常绕过。若 `app.close()` 本身在 supervisor dispose 卡住，先修生产 shutdown 并加回归测试；Blender E2E 只验证 runtime 平台链路，host supervisor/gateway-client 的行为回归由 task 1.1/1.3 的测试负责。

#### D13.9 package allowlist 与注释

`blender/addon/README.md` 和 `LICENSE` 被 npm 自动打入 tarball（实测当前 packlist 只有这两个 addon 文档），MUST 在 `package.json#files` 和 package-contract 中显式声明，不能留在 allowlist 之外。`tests/integration/js/job-surface.test.ts` 的注释 MUST 描述新 surface，不再声称 legacy submit→start/kill→cancel 归一化存在。见 S2/S3。

#### R1 验收

所有 R1 任务必须有可失败的 Verify；C1-C3 关闭后才允许归档；W1-W5 与 S1-S3 必须有测试或静态门禁证明；coverage 与 Blender rows 必须在 PR gate 通过。修复提交放在单独分支/PR，#133 的原始 run 保留为 E 基线证据。

### D14. 修复轮 R2：关闭复核发现的 3 CRITICAL / 8 WARNING / 8 SUGGESTION

R2 不新增 capability、tool/op/family/route/wire command、runtime dependency 或协议，也不改变正常路径行为；唯一保留的历史收紧是 D1 已记录的“端口监听但 /health 不可识别时返回 GATEWAY_IN_USE”。每个修复 MUST 先有在修复前会失败的测试或 gate 自检，完成后更新对应 task 的 Evidence。完整证据见 `local-workspace/reports/alpha-2e-host-release-verification-r2.md`。

#### D14.1 GATEWAY_IN_USE 是注册 failure code，工具边界不得抛出未注册 code

`contracts/source/errors.json` MUST 注册 `GATEWAY_IN_USE`（stage=config），并通过生成器更新 `shared/protocol/failure-codes.generated.ts`；不得手改生成物，也不得把它映射为其他 code。`ensureGateway` MUST 把 supervisor 的注册 failure 还原为 `{text, envelope}` 工具 failure（保留 code/stage/root_cause/fix），不得把未注册 code 交给 `toolError`/构造器抛异常。为六个工具的端口冲突路径至少各加一个 fake Gateway/supervisor 用例，断言返回 failure envelope、不 spawn、不复用 foreign Gateway。见 C1。

#### D14.2 stop 的竞态、in-flight ensure 与 disposer 等待

- `stop()` MUST 先置 `stopped` 并等待/取消 `state.starting`；`runEnsure`、`spawnAndWait`、`waitForHealth`、`retrySpawnDuringWait` 和 watchdog 的每个 await 之后 MUST 重新检查 stopped；stop resolve 后不得再 spawn、写回 child 或留下 own child。
- 插件 lifecycle disposer MUST 返回 `supervisor.stop()` 的 Promise，使 Cordis 能 await；不得 `void supervisor.stop()` 后立即让 disposer 完成。
- `supervisorFor` 的 registry MUST 在旧 stop settle 后才释放，或在同 port 新实例开始 ensure 前等待旧 stop settle；reload 不得与旧 Gateway 并行 spawn。实现不得通过新增依赖边或生产专用测试 hook 绕过。
- 重叠 reload/dispose：旧 stop 未 settle 时创建的新 binding 若先 stop，不得把已停止 supervisor 提升为 registry 当前实例，也不得删除仍被需要的绑定；旧 stop settle 后不得留下已停止 supervisor 或让 `gatewayBindingFor` 返回 `undefined`。后续同 port reload 必须能重新构造可用实例；补该重叠场景的回归测试。
- 补 stop-during-ensure（延迟 probe）、stop-during-watchdog、Cordis disposer await、同 port reload 顺序的回归测试。见 C2。

#### D14.3 平台 E2E 的失败、清理与退出码

`tests/e2e/linux_preview_see.mjs` MUST 删除失败/缺运行资产路径上的所有 `process.exit(0)`：缺少 Blender/zip 或 add-on 安装失败必须记录失败并以非零退出（或由 gate row 明确标记 blocked/fail），不能在 `record(..., false)` 后退出 0。正常路径的 `registry.stop` MUST 与失败清理一样使用有界 timeout；`stopped` 只能在实际 stop 成功后置真。`catch/finally` 必须覆盖 stop 超时/抛错并清理 session/display；Blender/Xvfb 残留检查 MUST 进入最终 summary/JSON 且影响最终退出码，`record` 失败不能只写日志不影响退出状态。仍禁止 `pkill`、强杀无关进程或吞异常。见 C3/W8/S5。

#### D14.4 endpoint() 是生产地址来源，composition root 拥有唯一 Gateway binding

生产 composition root（host element，`src/host/supervisor-wiring.ts` 或其等价位置）在构造期固定配置 port，创建一个绑定对象（至少包含 supervisor 与使用该 supervisor 地址的 client）；client 的 baseUrl MUST 来自 `supervisor.endpoint().baseUrl`，health probe 用 late-bound closure（构造后立即绑定，且 `ensureReady` 前必须完成）注入，保持 supervisor 不 import gateway-client、gateway-client 不 import host。`baseUrlForPort(port)` 仍是唯一 URL 规则，放在 `src/constants.ts`；supervisor 的 `endpoint()` 内部使用它。

`plugin.apply` 只从该 binding 获取 runtime 并传给工具、lifecycle、TUI、DNN config、virtual-gui panel 和 headless receipts；这些生产消费者 MUST NOT 再接收/保存 port、调用 `ensureGateway(port)` / `gatewayJson(port, ...)` / `gatewayPost(port, ...)` / `clientFor(port)`，也不得自行拼 base URL。`gateway-client` 的 `clientFor(port)`、`gatewayJson`、`gatewayPost` 可迁移为接收绑定 client/runtime 或删除；DNN 的 `portOf` 39877 回退 MUST 从生产路径移除。binding 的接口可放在允许的中性层或通过 deps 注入，但 MUST NOT 新增 D5 的依赖边或 per-file waiver；若无法在现有边表内完成，停止并提交 design review。测试必须覆盖 endpoint 的生产消费与禁止传 port 的静态/行为断言。见 W1。

#### D14.5 空/非字符串 addon version 走 unsupported_addon_version

`runtime/transport/addon-handshake.ts` MUST 在通用字段校验把 version 判成 `invalid_field` 之前，把缺失、非字符串、空串和纯空白 version 归为 malformed version：返回注册的 `unsupported_addon_version`（`upgrade_required: true`），message 命名 2.1.1；不得抛异常。其他 malformed（非数字、负数、prerelease、超过三段）保持同一 code；protocol 不匹配仍用 `unsupported_protocol`，2.1.1 仍被接受。补 handshake 层的空串、空白串、非字符串和既有 comparator malformed 用例。见 W2。

#### D14.6 clean-install smoke 真正加载 entry/client，vendor 不得静默跳过

`scripts/install-smoke.mjs` MUST 从临时目录安装的 tarball 实际 import entry（至少验证模块可加载及导出/注册路径；允许用现有 stub/fake 环境，不新增生产 hook），并在 vm 中 materialize 安装目录的 client factory，实际断言 `apply`/`inject`/`__selftest`；只做 `node --check`、只检查 loader 的 id/factory 描述、或读取仓库 `lib/` 都不算通过。vendor helper 检查 MUST 在运行 `smoke-install` 的门禁环境中强制执行：gate/CI 必须在前置步骤构建/stage helper，或由包含 helper 的 blocking job 执行完整 smoke；缺少 helper 时 MUST 失败或明确 blocked，不得 `SMOKE vendor skipped` 后成功。task 4.2 指定的 `tests/integration/js/install-smoke-diagnosis.test.ts` MUST 存在，并使用 fixture tarball（从 tarball 条目中删除 GPU-DIY/client/zip 等资产，走实际诊断路径）断言结构化失败、缺失路径和修复方向、无未处理 ENOENT；只对内存文件列表调用纯函数不算满足。见 W3/W4/W5。

#### D14.7 doctor 使用 canonical Failure，不把失败投影成 text success

`src/tools/session/execute.ts` 的 doctor 分支 MUST 按 gateway-client 的 canonical Failure（`ok:false` + 注册 `error`/`code`）判定失败，不再使用 alpha.1 raw-body 的 `!body.checks && !body.kind && !body.error` 条件。200 空 body、坏 JSON、非 2xx 必须返回 `backend_error` 工具 failure envelope（或 failure 自带的注册 code；transport Failure 按 D13.4 映射），不得落入 `{text}` 成功。补 fake Gateway 的 200 空 body、坏 JSON、500 三个用例并断言 envelope.code/stage/retryable。见 W6。

#### D14.8 版本一致扫描活跃来源，release 默认版本不得硬编码旧值

`.github/workflows/release.yml` 的 version 默认值 MUST 从 `package.json` 动态推导或与当前版本同步，不得保留 `3.1.0-alpha.1`。`scripts/checks/release-consistency.mjs` MUST 扫描所有活跃版本来源并失败闭合，至少包括 `package.json`、`package-lock.json` 根版本、`src/constants.ts`、生成的 `runtime/transport/gateway-schema.generated.ts`、`blender/addon/dsh_blender_bridge/blender_manifest.toml`、`contracts/source/protocol.json`、release workflow 默认值、`scripts/checks/workflow-coverage.mjs` 默认/fixture、`tests/BEHAVIOR_MATRIX.json`、`tests/fixtures/route-matrix.rows.json`，以及 docs 的活跃安装/marker 区（README.md、docs/zh/README.md、docs/architecture.md、docs/AI-安装提示词.md、docs/操作教程.md、docs/配置参考.md、docs/DSH-更新适配.md、docs/部署SOP.md、docs/给第三方的安装清单.md、docs/vision-custom-backend.md、AGENTS.md、llms.txt、skills/blender-modeling/SKILL.md、tests/e2e/gui/test_qc_backend.py）；活跃文档中的 addon 引用 MUST 与 manifest 的 `2.1.1` 一致（`2.1.0` 漂移失败）。历史 CHANGELOG/MIGRATIONS 段落可以显式排除，但必须把排除理由写在脚本中。任一活跃来源漂移 MUST 失败并列出源文件。补每个新增活跃来源（含锁文件与 addon 漂移）的 synthetic test，以及不误报历史段落的测试。见 W7/R3-W2。

#### D14.9 expected-fail ledger 必须严格校验形状

`scripts/checks/test-layers.mjs` MUST 校验 ledger 文件存在、是 JSON 对象、`version === 1`、`entries` 是数组且为空；文件缺失、畸形或 `entries` 非数组时 `--check` MUST 非零退出并指出路径/字段，不能把它归一为空 ledger 继续扫描。`--write` 继续只输出本地诊断，不写 tracked fixture。补缺失文件、错误 version、entries 非数组、合法空 ledger 四个 self-test/测试用例。见 S1。

#### D14.10 restart budget、测试脆弱点与清理入口收口

- **S2 budget**：恢复 alpha.1 的可观察记账：初始 `autoStart` 的 `ensureReady` 失败必须记一次 failure，成功必须调用 `noteGatewayRestartSuccess()` 清空已有 budget；普通工具调用的 `ensureReady` 成功不得重置 budget；watchdog 健康成功和 watchdog 重启的 success/failure 继续按 alpha.1 记账。supervisor 统一拥有记账，不新增 production-only hook；补初始失败、初始成功清理已有 budget、tool ensure 不重置和 watchdog 变化的测试。
- **S7 测试与旧入口**：stop-wait 测试的 fake `killTree` 必须延迟 exit 并断言 `stop()` 等它完成；`tests/integration/js/backend-owner-reload.test.ts` 不得继续依赖旧 `spawnChild`/`killChildHandle` 第二套启动/杀死路径，改走 `createSupervisor` 的 adopt/`GATEWAY_IN_USE` 行为测试；迁移后如 `src/host/backend/index.ts` 的旧入口只被测试使用，删除或收敛到 composition root，生产只保留 wiring 使用的 spawn/kill deps。
- **S8 requestNdjson 与重试守卫**：保留 spec 要求的 `requestNdjson` 公共接口及测试；`emitNdjson` 坏行提前返回前 MUST `reader.cancel()`（不虚构生产 consumer；若未来删除接口，先改 repo-architecture spec）。`retrySpawnDuringWait` 在第 6 次 probe 失败后、kill/spawn 前 MUST 先做一次 already-running health/probe 检查；端口已恢复时 adopt，不杀掉刚恢复的 Gateway；只有仍不健康才执行有界 respawn。见 S2/S7/S8。

#### D14.11 任务记录、design 同步与注释

S4 的 `requestNdjson` 返回类型已在本修订的 D1 中同步为 `Promise<GatewayResult<void>>`，与 D13.4 和实现一致；S3 的 task Scope/Evidence 偏差在本修订的 tasks.md 中更正，修复完成后由 Pi 更新 Evidence；`tests/integration/js/job-surface-next.test.ts` 的注释在 task 8.12 更新，不再声称 legacy submit/kill alias 存在。见 S3/S4/S6。

#### R2 验收

R2 的全部 8.x 任务必须有失败的 Verify 或修复前复现；C1-C3、W1-W8 关闭且 S1-S8 有对应修复/记录。full gate、smoke-install、coverage、Blender rows/linux-preview 必须通过；#133 的原始 E run 保持不变；不得新增依赖边、waiver、expected-fail 或 coverage 例外。R2 完成后由 lead 重新复核，不能把 R2 结果混写为 E 基线，也不在本轮自动归档。

### D15. 修复轮 R3：关闭复核发现的 3 WARNING / 2 SUGGESTION

R3 复核报告为 `local-workspace/reports/alpha-2e-host-release-verification-r3.md`。本轮不新增 capability、task、runtime dependency 或协议；只重开既有受影响任务 4.2、8.2、8.4、8.7、8.9、8.11、8.13，并同步修订 proposal/design/specs/tasks。每个修复 MUST 有修复前会失败的测试或 gate 自检；完成后由 Pi 更新对应 Evidence，再按完整 gate/CI 验收。

#### D15.1 重叠 reload/dispose 的 registry 与 binding 一致性

沿着 D14.2/D14.4 的 registry 与 binding 生命周期，`gatewayBindingFor(port)` 在旧 supervisor 的 `stop()` 未 settle 时创建新 binding 后，如果新 binding 先 `stop()`，新 stop 的 finally 不得在旧 stop settle 前把已停止 supervisor 提升进 `supervisors`，也不得删除仍被后续 reload 需要的绑定；旧 stop settle 时也不得留下停止的 supervisor 或让 `gatewayBindingFor` 返回 `undefined`。后续同 port 的 `gatewayBindingFor`/`plugin.apply` MUST 得到可用 binding/supervisor，且不得与旧 stop 并行 spawn。不得新增依赖边、waiver 或 production-only hook。补重叠场景的回归测试（例如在 `tests/integration/js/gateway-binding.test.ts` 或 `tests/integration/js/host-gateway-lifecycle.test.ts`），并用真实 Gateway 子进程或现有 supervisor 注入 seam 复现修复前返回 `undefined`/遗留停止实例。见 R3-W1。

#### D15.2 活跃版本来源完整扫描与 addon 版本漂移检查

扩展 D14.8 的 `scripts/checks/release-consistency.mjs` 读取与校验：

- 固定源：`package.json`、`package-lock.json` 根版本、`src/constants.ts`、生成的 `runtime/transport/gateway-schema.generated.ts`、`blender/addon/dsh_blender_bridge/blender_manifest.toml`、`contracts/source/protocol.json`、release workflow 的 version 默认值、`scripts/checks/workflow-coverage.mjs` 默认/fixture、`tests/BEHAVIOR_MATRIX.json`、`tests/fixtures/route-matrix.rows.json`。
- 活跃文档/标记区：`README.md`、`docs/zh/README.md`、`docs/architecture.md`、`docs/AI-安装提示词.md`、`docs/操作教程.md`、`docs/配置参考.md`、`docs/DSH-更新适配.md`、`docs/部署SOP.md`、`docs/给第三方的安装清单.md`、`docs/vision-custom-backend.md`、`AGENTS.md`、`llms.txt`、`skills/blender-modeling/SKILL.md`、`tests/e2e/gui/test_qc_backend.py`。
- 活跃文档中的 addon 版本引用必须与 manifest 的 `2.1.1` 一致；任一活跃来源写旧插件版本或 addon `2.1.0` MUST 失败并列出源文件。历史 `CHANGELOG.md`/`MIGRATIONS.md` 段落按脚本记录的理由显式排除，不误报。
- 补 synthetic tests：每个新增活跃来源的漂移都失败且错误信息命名来源；活跃文档 addon 版本漂移失败；历史段落不误报；保持当前树（含 `package.json` 与 `package-lock.json`）通过。

见 R3-W2/S2（S2 的行为矩阵路径已在本修订改为 `tests/BEHAVIOR_MATRIX.json`）。

#### D15.3 install-smoke 诊断测试使用 fixture tarball

task 4.2/8.7 的 `tests/integration/js/install-smoke-diagnosis.test.ts` MUST 从 fixture tarball 出发（读取 tarball 条目、删除 GPU-DIY/client/addon zip 等资产后走实际诊断路径），断言结构化失败包含缺失路径与修复方向，且不出现未处理 ENOENT；只把内存数组传给 `checkPackFiles` 不算满足。测试可复用现有 `npm pack`/tar 工具或在测试中构造最小 tarball，不新增 runtime dependency，也不新增 production-only hook；若需 helper 或 fixture 文件，只放在测试范围并更新对应 task 的 Scope/Evidence。见 R3-W3。

#### D15.4 初始 autoStart 成功清空 restart budget

D14.10 S2 的 alpha.1 对齐补齐最后一点：`src/plugin-lifecycle.ts` 在初始 `autoStart` 的 `ensureReady` 成功时 MUST 调用 `noteGatewayRestartSuccess()` 清空已有 budget；失败仍记一次 failure；`autoStart=false` 不执行首次 ensure；普通工具 ensure 成功仍不重置 budget；watchdog 健康/重启的 success/failure 继续按 alpha.1 记账。补测试：先制造一次 budget failure，再触发初始 autoStart 成功，断言 `gatewayRestartState()` 的 failures 归零且 nextAt 归零；现有“tool ensure 不重置”和“autoStart=false”断言保留。见 R3-S1。

#### D15.5 记录路径同步与 R3 验收

S2 的 design D12/D14.8 与 proposal Impact 行为矩阵路径已统一为实际文件 `tests/BEHAVIOR_MATRIX.json`，不得再去创建 `tests/fixtures/BEHAVIOR_MATRIX.json`。tasks.md 已重开既有受影响任务（4.2、8.2、8.4、8.7、8.9、8.11）并以既有 8.13 作为 R3 最终验收（记录完整 gate/CI 结果），不新增 task；修复完成后更新对应 Scope/Evidence 并重新勾选。R3 验收要求：修复前失败的回归测试/自检在修复后通过；`npm run gate`、`npm run gate -- --only smoke-install`、coverage gate、Linux/Blender 4.2.23 `linux-preview` 通过；PR #134 的 CI green；#133 的原始 run 不变；6/36/239/25/26/29/13 计数、protocol 13、addon 2.1.1、任务总数 52 不变；不新增依赖边、waiver、expected-fail 或 coverage 例外。

### D16. 修复轮 R4：关闭复核发现的 1 WARNING / 1 SUGGESTION

R4 复核报告为 `local-workspace/reports/alpha-2e-host-release-verification-r4.md`。本轮不新增 capability、task、runtime dependency 或协议；只重开既有任务 8.9、8.13，并同步修订 proposal/design/specs/tasks。每个实现修复 MUST 有修复前会失败的测试或自检；完成后由 Pi 更新对应 Evidence 并重新勾选。

#### D16.1 活跃文档 addon 版本引用完整检测

`scripts/checks/release-consistency.mjs` MUST 识别活跃文档中明确表述 addon 版本的引用，不得只匹配紧邻 `addon` 的形式。至少覆盖：紧邻写法（`addon 2.1.1`、`addon **v2.1.1**`、`addon（v2.1.1`）以及非紧邻写法（`addon version is 2.1.1`、`**v2.1.1 / protocol 13**`、`v2.1.1+` 等）；对 `local-workspace/reports/alpha-2e-host-release-verification-r4.md` 列出的 8 行，单独把该行的 addon 版本改为 `2.1.0` 时 `checkRelease` MUST 返回失败、列出对应源文件并指出 `2.1.0`。检查 MUST NOT 把 Blender 版本（如 `4.2.23`）、插件版本（如 `3.1.0-alpha.2`）或历史 `CHANGELOG.md`/`MIGRATIONS.md` 段落误报为 addon 漂移。测试 MUST 对上述每个实际写法逐行构造 synthetic 漂移（不只测试一个示例字符串），并保留历史不误报和现有插件版本/来源漂移测试；不新增 runtime dependency，不改运行时行为。见 R4-W2。

#### D16.2 任务记录同步与 R4 验收

把 tasks.md 中已完成任务的 7 处 `R3 (open)` 标签改为 `R3 (closed)`；8.13 标题统一为 R2/R3/R4 最终验收，Evidence 补记当前 HEAD `983a690a` 的 CI run `49319788884`（四个 job 全 success），并重开 8.9、8.13 为 R4 修复与最终验收。R4 验收要求：修复前失败的逐行 addon 漂移测试在修复后通过；`VERSION=3.1.0-alpha.2 node scripts/checks/release-consistency.mjs`、`npx vitest run tests/integration/js/contract/release-consistency.test.ts`、`npm run gate`、smoke-install、coverage gate、Linux/Blender 4.2.23 `linux-preview` 通过；PR #134 CI 全绿；#133 原始 run 49194547489 不变；任务总数 52、计数 6/36/239/25/26/29/13、protocol 13、addon 2.1.1 不变；无新增依赖边、waiver、expected-fail 或 coverage 例外。

### D17. 修复轮 R5：关闭复核发现的 1 WARNING / 1 SUGGESTION

R5 复核报告为 `local-workspace/reports/alpha-2e-host-release-verification-r5.md`。本轮不新增 capability、task、runtime dependency 或协议；只重开既有任务 8.9、8.13，并同步修订 proposal/design/specs/tasks。每个实现修复 MUST 有修复前会失败的测试或自检；完成后由 Pi 更新对应 Evidence 并重新勾选。

#### D17.1 收紧 addon 协议相邻版本检测，消除其他组件版本误报

> R6 起，本节的黑名单收紧方案由 D18 取代；D17.1 保留为 R5 历史记录，不再作为实现依据。

`scripts/checks/release-consistency.mjs` 的 `PROTOCOL_VERSION_PATTERN` MUST 只把明确的 addon 版本作为 addon 版本检查，不得因同一行出现 `addon` 就把任意“版本 + protocol <n>”当作 addon 版本。修复后必须满足：

- 现有 `docs/architecture.md:373`、`docs/AI-安装提示词.md:97`、`docs/操作教程.md:72`、`docs/配置参考.md:284`、`docs/给第三方的安装清单.md:18`、`:53`、`AGENTS.md:66`、`llms.txt:4` 的 addon 版本漂移仍被拦截，当前活跃文档 35/35 个 `2.1.1` 引用逐行漂移仍失败（不能通过删除 `PROTOCOL_VERSION_PATTERN` 或放宽 8 行覆盖换绿）。
- 以下合成输入 MUST NOT 被报为 addon 漂移（`checkRelease` 不产生 `active-addon-version` 错误）：`addon supports Blender 4.2.23 / protocol 13`、`addon supports plugin 3.1.0-alpha.2 / protocol 13`、`addon version is 2.1.1 and Blender 4.2.23 / protocol 13`、`addon is compatible with DSH 2.1.0; plugin 3.1.0-alpha.2 / protocol 13`，以及 `Blender 4.2.23 addon is compatible with DSH 2.1.0; plugin 3.1.0-alpha.2` 等现有误报用例。
- 测试 MUST 在修复前复现至少一个上述假阳性；修复后增加对应误报测试，并保留既有 8 行真实引用逐行漂移、历史 CHANGELOG/MIGRATIONS 不误报、插件版本/锁文件/活跃来源测试。不得新增依赖、生产 hook、运行时行为或放宽检查条件。见 R5-W1。

#### D17.2 任务记录同步与 R5 验收

本轮 OpenSpec 修订已将 tasks.md 中 8.9/8.13 的 `R4 (open)` 行改为 `R4 (closed)`，8.13 标题更新为 R2/R3/R4/R5 最终验收，R4 Evidence 补记当前 HEAD `cac44e90` 的 CI run `49327885642`（四 job 全 success），并重开 8.9、8.13 为 R5 修复与最终验收。R5 验收要求：修复前失败的假阳性测试在修复后通过；`scripts/checks/release-consistency.mjs` 保留 8 行与 35/35 漂移检测；`npx vitest run tests/integration/js/contract/release-consistency.test.ts`、`VERSION=3.1.0-alpha.2 node scripts/checks/release-consistency.mjs`、`npm run gate`、smoke-install、coverage gate、Linux/Blender 4.2.23 `linux-preview` 通过；PR #134 CI 全绿；#133 原始 run 49194547489 不变；任务总数 52、计数 6/36/239/25/26/29/13、protocol 13、addon 2.1.1 不变；无新增依赖边、waiver、expected-fail 或 coverage 例外。

### D18. 修复轮 R6：显式归属模型替换组件名黑名单

R6 复核报告为 `local-workspace/reports/alpha-2e-host-release-verification-r6.md`。R5 的 `OTHER_COMPONENT_LABEL_PATTERN` 只检查版本前一个 token 是否在有限组件名集合，无法满足“其他组件版本不被误报”的一般要求。R6 用显式归属模型取代 D17.1；D17.1 保留为 R5 历史记录，不再作为实现依据。本轮不新增 capability、task、runtime dependency 或协议；只重开既有任务 8.9、8.13，并同步修订 proposal/design/specs/tasks。每个实现修复 MUST 有修复前会失败的测试；完成后由 Pi 更新对应 Evidence 并重新勾选。

#### D18.1 addon 版本归属模型

`scripts/checks/release-consistency.mjs` MUST 只在版本能明确归属 addon 时才把它当作 addon 版本检查；不归属的版本 MUST NOT 产生 `active-addon-version` 错误。

1. **预处理**：按行处理；忽略 Markdown 链接目标/URL、空白、格式符和标点，但保留链接标签和代码 span 内的制品名/路径文本。版本 token 为 `v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\+?`；版本后的句末标点（如 `.`）不是版本的一部分，不得因尾随边界使已锚定版本漏检；插件版本检查保持独立，不复用本归属判定。
2. **addon 锚点（有限 allowlist，大小写不敏感）**：独立的 `addon` 词；`DSH Blender Bridge`；`dsh_blender_bridge.zip`（含 `blender/addon/dsh_blender_bridge.zip` 路径）；`Blender 扩展包`。实现必须能识别锚点到版本之间的 Markdown 链接语法（例如 `dsh_blender_bridge.zip` 后接链接目标再跟版本）。
3. **连接窗口**：对每个版本 token，取其前方最近的 addon 锚点；锚点结束到版本开始之间只允许空白/标点/Markdown 噪声，以及下列连接词（完整词/字面匹配）：`version`、`版本`、`is`、`是`、`为`、`of`、`the`、`only`、`bundled`、`supports`、`支持`、`requires`、`需要`、`compatible`、`兼容`、`with`、`本仓`、`当前`、`不是`、`的`，以及版本前缀 `v`。窗口内出现任何其他内容词、其他组件名、其他版本或无法识别的内容时，该版本 MUST NOT 归类为 addon。
4. **判定结果**：版本通过步骤 3 才加入 addon 版本集合；没有前置 addon 锚点或窗口不满足时忽略该版本（不报错、不猜测归属）。同一行有多个版本时逐个独立判定。`PROTOCOL_VERSION_PATTERN` 的协议相邻特例、`OTHER_COMPONENT_LABEL_PATTERN`、`TRAILING_MARKUP_PATTERN`、`isOtherComponentProtocolVersion` 及任何有限组件名黑名单 MUST 删除；不得把黑名单改名为更大的组件名单。
5. **覆盖边界**：只有按上述锚点和连接窗口写出的 addon 引用属于检查保证范围；归属不明的新写法不会被当作 addon（避免误报），需要更新锚点/连接词白名单并补测试才能纳入保证。当前活跃文档 35 处 `2.1.1` 引用（含 8 行非紧邻写法）全部落在该语法内，必须由逐行漂移测试锁定。

#### D18.2 测试与验收

- 修复前先新增会失败的误报测试，至少覆盖：`addon supports Blender 4.2.23 / protocol 13`、`addon supports Blender version 4.2.23 / protocol 13`、`addon supports Electron 35.0.0 / protocol 13`、`addon supports Vite 6.0.0 / protocol 13`、`addon supports Foo 1.2.3 / protocol 13`、现有 `addon supports plugin 3.1.0-alpha.2 / protocol 13`、`addon version is 2.1.1 and Blender 4.2.23 / protocol 13`、`addon is compatible with DSH 2.1.0; plugin 3.1.0-alpha.2 / protocol 13`；这些输入 MUST 无 `active-addon-version` 错误。
- 正例保持：`addon 2.1.1`、`addon version is 2.1.1`、`addon 是 **v2.1.1+**`、`DSH Blender Bridge **v2.1.1 / protocol 13**`、`dsh_blender_bridge.zip（**v2.1.1+ / protocol 13**）`、`Blender 扩展包，v2.1.1+ / protocol 13` 等均能识别为 addon 版本。
- 漂移覆盖：现有 8 行非紧邻真实引用测试继续通过；覆盖全部 35 行活跃文档 `2.1.1` 行逐行改为 `2.1.0`（一行内全部 `2.1.1` 替换）均返回失败并列出源文件；历史 `CHANGELOG.md`/`MIGRATIONS.md`、插件版本、锁文件、活跃来源测试继续通过。不得通过删除版本匹配或放宽断言换绿。
- 只改 `scripts/checks/release-consistency.mjs`、`tests/integration/js/contract/release-consistency.test.ts` 及 tasks 记录；保持导出 `checkRelease`/`readReleaseInputs` 与现有调用契约不变；不新增依赖、生产 hook、运行时行为、waiver、expected-fail 或 coverage 例外；不改文档正文。
- 验收命令：`npx vitest run tests/integration/js/contract/release-consistency.test.ts`、`VERSION=3.1.0-alpha.2 node scripts/checks/release-consistency.mjs`、`npm run gate`、`npm run gate -- --only smoke-install`、coverage gate、Linux/Blender 4.2.23 `linux-preview`（PR #134 GitHub Actions）全部通过；PR #134 CI 全绿、#133 原始 run `49194547489` 不变；任务总数 52、计数 6/36/239/25/26/29/13、protocol 13、addon 2.1.1 不变。

#### D18.3 任务记录与 R6 最终验收

本轮 OpenSpec 修订重开 8.9、8.13，8.13 标题更新为 R2/R3/R4/R5/R6 最终验收，保留 R5 历史记录并新增 R6 open 行；Pi 完成后追加 R6 Evidence 再勾选。`repo-packaging` 新增 1 条 ADDED requirement 和 2 个 scenarios（同时扩展现有“其他组件版本不被误报为 addon 版本”场景的例子），使 change 的 requirements 从 19 增至 20、scenarios 从 80 增至 82；不新增 task（仍为 52）。不得修改或合并 #133，不自动归档。

### D19. 修复轮 R7：修复句末标点漏检与设计正则笔误

R7 复核报告为 `local-workspace/reports/alpha-2e-host-release-verification-r7.md`。R6 的显式归属模型已修复其他组件误报，但 `ADDON_VERSION_TOKEN_PATTERN` 的尾部边界 `(?![0-9A-Za-z._-])` 把句末 `.` 当作版本/标识符的一部分，导致 `addon v2.1.0.`、`addon version is 2.1.0.` 漏检；D18.1 的版本 token 正则还把可选 `+` 写成必选 `+`。本轮只重开既有任务 8.9，不重开 8.13、不新增 task；R6 的 8.13 最终验收（含 full gate/CI）保持有效，本轮只做目标测试与轻量检查，不要求重复跑 full gate/smoke/coverage/linux-preview 或等待新 CI，除非目标检查失败暴露更大问题。

#### D19.1 句末标点不得阻止已锚定版本匹配

`scripts/checks/release-consistency.mjs` MUST 调整版本 token 的尾部边界，使锚点+窗口已满足的版本在句末带 `.` 时仍被归类并检查（例如 `addon v2.1.0.`、`addon version is 2.1.0.` 必须失败并列出源文件），同时不得把更长数字/点分版本片段误匹配（例如 `2.1.1.2` 不能只截出 `2.1.1`）。保留现有 10 条反例、6 条正例、8 行真实引用与 35/35 活跃行 sweep；`addon v2.1.1.` 不误报。示例实现方向：将尾部 `(?![0-9A-Za-z._-])` 改为允许句末 `.` 但拒绝 `.` 后接数字的等价边界（如 `(?![0-9A-Za-z_-]|\.\d)`），以测试锁定行为。

#### D19.2 测试与轻量验收

- 修复前先在 `tests/integration/js/contract/release-consistency.test.ts` 增加会失败的测试：`addon v2.1.0.`、`addon version is 2.1.0.` 返回失败并包含源文件与 `2.1.0`；同时增加 `addon v2.1.1.` 不误报、`2.1.1.2` 不被截断匹配等边界断言；保留现有 10 条反例、6 条正例、8 行真实引用测试。
- 只运行目标测试、`VERSION=3.1.0-alpha.2 node scripts/checks/release-consistency.mjs`、一次 35 行活跃文档 sweep 和 `openspec validate alpha-2e-host-release --strict`；不要求 full gate、smoke-install、coverage gate、linux-preview 或等待/重跑 CI（除非目标检查失败并证明需要更大范围验证）。
- 只改 `scripts/checks/release-consistency.mjs`、`tests/integration/js/contract/release-consistency.test.ts` 及 tasks Evidence；不改运行时、协议、依赖、文档正文或打包内容；不改 #133，不自动归档。

#### D19.3 任务记录与文档同步

本轮 OpenSpec 修订把 D18.1 的版本 token 正则从 `\+` 更正为 `\+?`，在 `repo-packaging` 增加“句末标点不阻止锚点后的版本检出”scenario（requirements 仍 20、scenarios 增至 83），只重开 8.9，8.13 保持关闭（R6 最终验收证据仍有效）；不新增 task（仍为 52）。Pi 完成后在 8.9 追加 R7 Evidence 并重新勾选。

## Risks / Trade-offs

- **Web bundle 行为回归** → 保留旧 `lib/client.js` 直到 client bundle 的 vm 测试（`build-check` / `unit` / `contract`）和 DSH 实际加载都通过；新旧 bundle 用同一组 apply/inject/__selftest 断言，不靠人工目测。
- **web TS 绕过 host typecheck** → `tsconfig.web.json` 单独检查 DOM/React，host tsconfig 排除 web；`check-build` 两条都跑，避免用 `skipLibCheck` 或 `any` 混过。
- **工具 schema 生成物与手写参数漂移** → `tools.json` 是唯一源，生成器在 build 时重写并 `--check`；6 个工具的参数对象不再手写。
- **description-budget 1600→2100** → 只作为度量修正：旧源码切片漏计 `blender_run` 后 10 个参数描述；新度量按生成的 `TOOL_PARAM_SCHEMAS` 统计，总预算仍 12000，模型面描述内容不变；2100 不是可继续上调的通用预算。
- **239 vs 353 误用** → 生成器把 catalog 的 239 条与 `tools.json` 声明的 `loop`/`opt`/`preset` 子动作合并用于 `blender_op.op`；contract test 断言 239 条全部存在、子动作集合完整、`ops.json` 其他 122 条不出现，并断言工具 action 只含 `tools.json` 的值；review 时检查 `ops.json` 未被 import 到工具层。
- **esbuild 新依赖/离线安装** → 只加 devDependency，锁进 lockfile；CI 的 `npm ci` 已缓存/联网；不用 postinstall 下载二进制。
- **allowlist 漏资产** → install smoke 检查 zip/worker/lock/GPU-DIY/vendor，package-contract 检查路径集合；两个检查都失败关闭。
- **严格 2.1.1 拒绝 2.1.0 用户** → MIGRATIONS 给出“安装 2.1.1 zip 后重连”的明确步骤；保留 2.1.0 fixture 只做负向测试；不做兼容分支。
- **expected-fail 清零掩盖真实违规** → 按 20 个文件逐条处置，先替换/迁移测试，再清条目；每批跑 `test-layers --check`，最后才允许空 ledger。
- **C 清理破坏老队列** → 只删 importer/marker/别名，保留 workDir 复制；新增临时 home 的首次启动测试，断言旧 `queue.json` 被复制且不写 marker。
- **成功 receipt 被泛化** → 只允许 `blender_op` 的 `PlanReceipt`；其他工具成功 schema 不带 `envelope`，不新增通用 `SuccessEnvelope`，否则会形成第二套 envelope 契约。
- **present/cards 双渲染** → `present.ts` 是 model-facing render 的唯一 owner；`src/surfaces/core/render.ts` 是共享纯 helper；`cards.ts` 只做卡片适配，禁止第二套 envelope 拆解/图片排序。
- **supervisor port/health 双源** → port 只在构造期固定，`endpoint()` 是唯一地址来源；health 只由 `gateway-client.health` 实现，supervisor 不另写 fetch。
- **版本 comparator 变成 semver** → 只接受 addon 实际使用的 2–3 段十进制版本；非法输入 fail closed；不引入 semver/range/prerelease。
- **文档片段 churn** → 固定 5 个文件、固定 3 个片段和锚点；生成器只替换标记区，不格式化全文；marker 缺失/重复即失败；`--check` 在 gate 中阻塞。
- **R1 用 coverage 排除换绿** → 先补 Vitest + jsdom 的源测试；只有无法源级覆盖的 browser-only 模块才允许带理由和替代验证的有时限例外；禁止降阈值或永久排除整个 web 源。
- **R1 用强杀掩盖 shutdown** → E2E 只做有界关闭并保留失败退出；若 `app.close()` 在 supervisor dispose 卡住，修生产代码并加回归测试，不用 `pkill`/`process.exit(0)`。
- **R1 再次扩大 design 边** → W5 必须修实现回到 D5；若实现无法在不新增边的前提下完成，停下提交 design review，不静默加 edge 或 waiver。
- **R1 静默改变 autoStart 行为** → D13.3 选择恢复 alpha.1 的可观察 lifecycle 语义；任何后续语义改进另开 design/spec 变更，不在 R1 内做。
- **R2 endpoint 绑定破坏依赖边** → binding 只在 composition root 构造并注入；supervisor 不 import gateway-client，gateway-client 不 import host；不新增 D5 边或 waiver；无法满足就停下提交 design review。
- **R2 stop 等待导致死锁** → stop 先置 stopped、取消并等待 starting，所有 await 后检查 stopped；disposer 返回 stop Promise；补 stop-during-ensure/watchdog 与 reload 测试。
- **R2 smoke 在缺 vendor 的 Linux gate 误伤或再次跳过** → gate/CI 先 stage helper 或由含 helper 的 blocking job 运行完整 smoke；缺 helper 是失败/blocked，不得 skip 成功。
- **R2 版本扫描误报历史** → 只扫描明确的活跃来源，历史 CHANGELOG/MIGRATIONS 段落显式排除并在脚本中写明；synthetic drift 与历史豁免都有测试。
- **R3 reload 竞态留下停止实例或 undefined binding** → registry 只在安全时提升新 supervisor，stale 项清理干净；用旧 stop 未完成且新 binding 先 stop 的回归测试覆盖，并验证后续 `gatewayBindingFor`/`plugin.apply` 仍可用且不并行 spawn。
- **R3 活跃版本扫描误报或再次漏扫** → D15.2 固定完整活跃来源列表；每个新增来源与 addon 漂移都有 synthetic test；历史 CHANGELOG/MIGRATIONS 排除理由写在脚本中。
- **R3 fixture tarball 测试引入生产钩子或依赖** → 只在 integration 测试和测试 helper 中构造/读取 fixture tarball，不新增 runtime dependency 或 production-only hook，走真实诊断逻辑并断言路径/修复方向/无 ENOENT。

## Migration Plan

按可独立回滚的 slice 推进，每个 slice 结束时 gate 绿、工作树可提交：

1. **S0 基线**：在当前 HEAD 跑 `npm run gate`，记录 22 条 expected-fail、6/36/239/25/26/29/13 计数和 alpha.1 版本位置。
2. **S1 supervisor**：先加并发/归属/清理测试，再把 13 个 ensure 点迁到 `src/supervisor.ts`；supervisor 通过注入的 `healthProbe` 判活，此时可接旧 `probeHealth` 作为临时实现，但 S2 必须删除该 helper，最终只有 `gateway-client.health`；旧的 ensure/restart 导出删除。回滚：恢复 `src/host/backend` 导出与调用点。
3. **S2 gateway-client**：加 JSON/NDJSON/非 2xx/abort 测试，迁移工具、TUI、DNN、lifecycle；删除旧 HTTP primitive。回滚：恢复 `src/host/http.ts` / `src/tui/http.ts` 的调用。
4. **S3 tool schema**：扩 `tools.json`、单文件生成器、`vTool<N>`；先让 6 个工具用生成 schema 但保留旧 execute，`output.schema` 由 DSH registry 校验；再拆 `schema/execute/present`。回滚：生成物和 `vTool` 回到 alpha.1 签名。
5. **S4 tool split**：按工具逐个拆 `schema/execute/present`，2.3 可以是一个可编译的原子 commit；若拆分，每个中间 commit MUST 可构建。`ANY_SCHEMA`/`renderOne` 删除。回滚：单个工具的旧 `index.ts`。
6. **S5 web/DNN**：先加 `tsconfig.web.json` 和 web typecheck，再抽 core/DNN 纯函数并让测试直接 import，再上 esbuild 构建，最后迁 client；旧 bundle 保留到 vm + DSH 加载通过。回滚：旧 `src/client/index.js` 和手写拷贝脚本。
7. **S6 package/smoke**：先改 allowlist 和 pack test，再改 smoke 从仓库 dev 路径加载 `tests/helpers/fake-ws-addon.mjs`（helper 不移动、不进包），最后加 gate 行。回滚：恢复 `files` 与旧 smoke；已发布的 tarball 不回滚，只前向修复。
8. **S7 C cleanup**：先改 host 到 start/cancel 并删 surface 回显，再删 alias/inputOp，最后删 importer/marker；workDir 复制测试先绿。回滚：单个 commit revert；marker 数据不回滚。
9. **S8 release/docs/gates**：版本、CHANGELOG/MIGRATIONS、生成片段、expected-fail 归零、删除豁免接受路径；最后跑完整 gate 和 release-only e2e。

10. **S9 R1 修复**：先 C1/C2/C3（schema、Node ledger、Python 豁免），再 W1/W4/W5（NDJSON、错误码、依赖边），然后 W3/W2/S1-S3，最后 CI-1/CI-2（Web 源测试、linux-preview cleanup）。每个 slice 先加失败测试，再修实现；R1 结束跑 full gate、smoke-install、coverage 和 Blender rows，并保留 #133 的原始 run。
11. **S10 R2 修复**：先 C1/C2/C3（GATEWAY_IN_USE 注册、stop/disposer 竞态、E2E exit 0），再 W1/W2/W6/W7（endpoint binding、addon version、doctor failure、版本一致性），然后 W3/W4/W5/W8 与 S1-S8 的 smoke、E2E、ledger、budget 和记录/测试收口。每个 slice 先加失败测试或自检；R2 结束由 lead 复核 full gate、smoke-install、coverage、Blender rows/linux-preview，保留 #133 的原始 run。

没有数据库 schema 迁移；唯一的持久化变化是 queue 目录不再写 marker，旧 queue 复制仍执行。发布回滚策略是“前向修复 + 重新发 alpha.2”，不恢复对 2.1.0 addon 的接受。

## Open Questions

无。D1-D13 已把影响 specs/approach/task breakdown 的选择定完；D2 已固定单生成文件与类型推导；D13 固定 R1 的 autoStart 恢复、coverage 测试策略和 E2E cleanup；D14 固定 R2 的注册 failure/停止竞态/E2E 退出、composition-root endpoint binding、addon malformed version、smoke 真实加载、doctor failure、版本扫描、ledger 严格校验与测试收口；D15 固定 R3 的重叠 reload/dispose、活跃版本完整扫描、fixture tarball 诊断测试与初始 autoStart 成功清理 budget；esbuild 的具体版本由 lockfile 固定，不构成 design 决策。Playwright 明确是后续 E2E 层，不在本 change 内实现。

## Appendix: expected-fail disposition

| 文件 | 规则/行 | 处置 |
| --- | --- | --- |
| tests/unit/js/check-git-hygiene.test.ts | unit/no-gate-spawn:31 | 删除镜像测试；gate 的 `git-hygiene` 行（check-git-hygiene.mjs）拥有该检查 |
| tests/unit/js/client-dnn.test.ts | unit/no-repo-source:6 | DNN 纯函数迁到 TS 后直接 import，删除读 client 源 |
| tests/unit/js/contract/behavior-matrix.test.ts | contract/no-gate-spawn:21,39,62 | 删除镜像测试；gate 的 `matrix` 行（check-behavior-matrix.mjs --release）拥有 |
| tests/unit/js/contract/boundary-governance.test.ts | contract/no-literal-count:28; no-source-text:67 | 移到 tests/integration/js/contract，并从生成配置取边界，不读源码字面量 |
| tests/unit/js/contract/description-budget.test.ts | contract/no-literal-count:81-82; no-source-text:54,88,98 | 移到 integration，计数从 tools.json/生成物派生 |
| tests/unit/js/contract/doc-paths-gates.test.ts | contract/no-gate-spawn:54 | 删除镜像测试；gate 的 `lint` 行（check-doc-paths.mjs --enforce）拥有 |
| tests/unit/js/contract/exceptions-registry.test.ts | contract/no-gate-spawn:25 | 删除镜像测试；gate 的 `lint` 行（check-exceptions.mjs）拥有 |
| tests/unit/js/contract/function-budget-registry.test.ts | contract/no-gate-spawn:96 | 删除镜像测试；gate 的 `finalization` 行（check-function-budget.mjs）拥有 |
| tests/integration/js/contract/plan-ids-gates.test.ts | integration/no-gate-spawn:96 | 删除；gate 的 `lint` 行（check-plan-ids.mjs）拥有 |
| tests/unit/js/contract/ports-gate.test.ts | contract/no-gate-spawn:18 | 删除镜像测试；gate 的 `lint` 行（check-ports.mjs）拥有 |
| tests/integration/js/contract/python-static-scope.test.ts | integration/no-gate-spawn:11 | 删除；gate 的 `python-static` 行拥有 |
| tests/unit/js/contract/routes-generated.test.ts | contract/no-gate-spawn:36,132 | 删除；gate 的 `finalization` 行（check-routes.mjs）拥有 |
| tests/unit/js/contract/runtime-fingerprint.test.ts | contract/no-source-text:49,64 | 移到 integration |
| tests/unit/js/contract/surface-fit.test.ts | contract/no-source-text:14,23 | 移到 integration |
| tests/unit/js/contract/tsconfig-layout.test.ts | contract/no-gate-spawn:32 | 删除；gate 的 `lint` 行（check-tsconfig-layout.mjs）拥有 |
| tests/unit/js/worker-exe-guard.test.ts | unit/no-repo-source:178 | 移到 integration |
| tests/unit/python/test_engine_compat.py | unit/no-repo-source:46,54 | 移到 tests/integration/python |
| tests/unit/python/test_generated_registry.py | unit/no-repo-source:130,152 | 移到 tests/integration/python |
| tests/unit/python/test_private_import_contract.py | unit/no-repo-source:44 | 移到 tests/integration/python |
| tests/unit/python/test_runtime_layout.py | unit/no-repo-source:20,230,234 | 移到 tests/integration/python |

22 条 entry 对应 20 个文件；boundary/description 各 2 条。清除顺序：先迁移/重写，再逐条删除 entry，最后只留空 ledger 和拒绝新增 entry 的检查。
