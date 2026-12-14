# blender/tool-surface Specification

## Purpose
定义 3.1 的模型工具面为六个稳定的产品能力：`blender_session`、`blender_op`、`blender_py`、`blender_see`、`blender_run`、`blender_inspect`。六个名字是对 3.0.x 旧工具的等价迁移与重命名，不是新的建模或渲染能力；工具名表达用户任务，而不是内部执行方式；内部 worker、队列、显示提供者不暴露为额外工具。早期叙事中的 `render` 工具在本 change 定名为 `blender_run`，因为它同时承载 render 与 headless 两类作业。`blender_py` 是 `do` 的改名：在 GUI 会话内执行 agent 写的脚本与短 Python，是执行通道，不是建模或渲染引擎；没有会话时拒绝，不启动 headless。

## Requirements

### Requirement: The model surface has exactly six tools

The model-visible tool surface SHALL contain exactly `blender_session`, `blender_op`, `blender_py`, `blender_see`, `blender_run`, and `blender_inspect`. Legacy tool names and internal execution concepts MUST NOT be registered as additional model tools.

#### Scenario: Catalog exposes six tools

- **WHEN** the tool catalog is queried
- **THEN** it lists the six names and no legacy viewport, worker, plan, do, headless, job, perf, commands, or cmd tool

#### Scenario: Legacy name is rejected

- **WHEN** a caller invokes a removed tool name
- **THEN** the call fails with a migration hint that maps the old name to one of the six tools

### Requirement: Public tool names carry the blender_ prefix

Every model-visible tool name SHALL start with `blender_`. The six public names are `blender_session`, `blender_op`, `blender_py`, `blender_see`, `blender_run`, and `blender_inspect`. Internal concepts, handlers, routes, and subcommands MAY omit the prefix; a registered model tool without the prefix MUST fail the tool-catalog contract, and the catalog MUST NOT expose an unprefixed alias.

#### Scenario: Catalog names are prefixed

- **WHEN** the tool catalog is queried
- **THEN** every model-visible tool name starts with `blender_`

#### Scenario: Unprefixed tool name is not registered

- **WHEN** a caller invokes `session`, `op`, `py`, `see`, `run`, or `inspect` as a model tool name
- **THEN** the call fails with a migration hint naming the corresponding `blender_*` tool

### Requirement: Each tool has one product boundary

Each of the six tools SHALL own exactly one product boundary: `blender_session` manages GUI sessions and ownership, `blender_op` executes catalog plan operations, `blender_py` executes GUI-session Python, `blender_see` captures GUI viewpoints, `blender_run` submits jobs, and `blender_inspect` provides read-only inspection. Presence MUST NOT add a seventh tool.

#### Scenario: `blender_py` does not run headless

- **WHEN** `blender_py` is called without a GUI session
- **THEN** it returns a session-boundary error and does not start a background Blender

#### Scenario: `blender_run` does not execute arbitrary GUI Python

- **WHEN** a caller sends an arbitrary script through `blender_run` as a render job
- **THEN** validation rejects the script and points to headless job or `blender_py` with the correct boundary

### Requirement: `blender_inspect` is read-only and lists every command

`blender_inspect` SHALL be read-only. `help` SHALL list only the read-only commands it can execute, with name, description, access, gate, enabled, pause-safe, and args. `blender_inspect` MUST execute only those commands; an internal transport command MUST NOT be listed or executable; a known write command name MUST fail with `wrong_tool`; an unknown name MUST fail with `unknown_command`. There MUST be no execute mode or write receipt.

#### Scenario: Help lists the inspectable read-only commands

- **WHEN** `blender_inspect` is called with command=help
- **THEN** it returns the read-only command list and does not list write or internal transport commands

#### Scenario: Read command executes

- **WHEN** `blender_inspect` is called with a read-only command
- **THEN** it returns that command's result without mutating scene or addon state

#### Scenario: Write command is rejected

- **WHEN** `blender_inspect` is called with a write command such as export_scene or set_texture
- **THEN** it returns wrong_tool naming `blender_py`, `blender_op`, or another owning tool and executes nothing

#### Scenario: Unknown command

- **WHEN** `blender_inspect` is called with an unregistered command
- **THEN** it returns unknown_command with did_you_mean suggestions

### Requirement: The command surface is read-only plus internal transports

The addon wire surface SHALL contain 25 registered commands (21 read-only plus 4 internal transports) and 26 wire commands (the 25 plus ping). Internal transports (`execute_code`, `get_viewport_screenshot`, `send_selection_to_dsh`, `send_collection_to_dsh`) MUST NOT appear in `blender_inspect` help or model-facing results. Legacy write, telemetry, and asset-preview commands MUST NOT be registered or exposed.

#### Scenario: Counts match the reduced command surface

- **WHEN** the addon registry, catalog, and behavior matrix are inspected
- **THEN** they report 25 registered commands (21 read-only plus 4 internal) and 26 wire commands (the 25 plus ping)

#### Scenario: Write commands are absent

- **WHEN** the command surface is enumerated
- **THEN** no legacy write command, telemetry command, or asset-preview command is registered or listed by `blender_inspect`

#### Scenario: Internal transport is not model-visible

- **WHEN** `blender_inspect` help or a catalog is queried
- **THEN** `execute_code`, `get_viewport_screenshot`, and the two send commands are not listed as callable model commands

### Requirement: Session mutations obey scope and human pause

Mutating `blender_session` operations, including txn `restore`, `mark`, and `revert`, SHALL require an `exclusive` scope grant. A human pause SHALL reject new mutating session operations without interrupting an operation that already started.

#### Scenario: txn restore requires a grant

- **WHEN** an agent calls txn restore without an exclusive grant
- **THEN** the call fails with scope_conflict and does not modify the scene

#### Scenario: Human pause blocks session mutation

- **WHEN** the human pauses agent writes and an agent calls a mutating session operation
- **THEN** the call is rejected with human pause evidence while read and presence calls continue

### Requirement: `blender_run` is the only job submission surface

`blender_run` SHALL be the only model tool that submits render or headless jobs. It SHALL expose submit, status, wait, collect, cancel, list, and `perf` (queue metrics), and it MUST NOT provide a synchronous execution mode or a separate job tool.

#### Scenario: Submit and control use one tool

- **WHEN** an agent submits a render and later checks or cancels it
- **THEN** all operations use `blender_run` with the returned jobId

#### Scenario: No second job tool

- **WHEN** the surface is inspected
- **THEN** there is no headless, job, or render tool beside `blender_run`

### Requirement: Internal execution is not model-visible

The worker, virtual display provider, queue scheduler, and job persistence SHALL be internal. A worker MUST NOT appear as a session kind or a tool, and a headless job MUST NOT appear as a session. Diagnostics MAY expose internal health, but MUST NOT add callable model tools.

#### Scenario: Worker is not a session

- **WHEN** the `blender_session` tool lists kinds
- **THEN** only user-gui and virtual-gui are returned

#### Scenario: Internal diagnostics do not add tools

- **WHEN** `blender_inspect` returns worker, provider, or queue health
- **THEN** the data is diagnostic output and no new model tool is registered

### Requirement: The six-tool count is contractual

The tool count SHALL be six in the tool catalog, behavior matrix, documentation, and package metadata. A contract test MUST fail if a seventh tool is registered or if a legacy name reappears without an explicit version change.

#### Scenario: Count drift is caught

- **WHEN** a new model tool is registered
- **THEN** the contract test fails until the count and every compatibility document are updated

#### Scenario: Six tools remain consistent

- **WHEN** the release gate runs
- **THEN** all tool-count sources report six and the behavior matrix has one row group per tool

### Requirement: 工具参数和输出是显式 schema

6 个模型工具 MUST 各自声明参数 schema、动作枚举和输出 schema。`action` 枚举 MUST 来自 `contracts/source/tools.json`；`blender_op.op` 枚举 MUST 由 `contracts/source/catalog.json` 的 239 条 `opOrder` 与 `tools.json` 声明的 `loop`/`opt`/`preset` 子动作并集生成，catalog 仍是 `plan` 的唯一 op 来源；`contracts/derived/ops.json` 的 353 条只用于 Python dispatch，MUST NOT 进入模型 schema。输出 MUST 是成功文本/图片与失败 envelope 的联合。

#### Scenario: 未知 action 由参数 schema 拒绝

- **WHEN** 调用任一工具并传入该工具 `actions` 之外的值
- **THEN** DSH 参数校验在 execute/HTTP 之前失败并列出该工具的可用 action，工具不执行且不返回工具 failure envelope

#### Scenario: op 枚举包含 catalog 239 与固定子动作

- **WHEN** 检查 `blender_op` 的 `op` 参数枚举
- **THEN** 枚举包含 `contracts/source/catalog.json` 的全部 239 条 op，并包含 `contracts/source/tools.json` 声明的 `loop`/`opt`/`preset` 子动作，不包含 `ops.json` 中其他非 catalog 条目

#### Scenario: plan 拒绝内部非 catalog op

- **WHEN** 调用 `blender_op action=plan` 并传入只存在于 `contracts/derived/ops.json` 的非 catalog op（例如 `asm_scan`）
- **THEN** DSH 参数校验在 execute/HTTP 之前拒绝该 op，模型面不会看到内部 op

#### Scenario: 输出 schema 拒绝错误结构

- **WHEN** execute 返回的对象既不匹配成功结构也不匹配失败 envelope
- **THEN** DSH registry 在 `output.render` 之前拒绝该 canonical value，不把原始对象当作模型输出

#### Scenario: 失败输出通过 schema

- **WHEN** execute 返回 `{ text, envelope: ToolFailureEnvelope }`
- **THEN** 输出 schema 接受该结果，且 envelope 包含 canonical Failure 字段以及人读的 `message`、`next_action`

#### Scenario: 并发和超时元数据保留

- **WHEN** 六个工具注册到 DSH
- **THEN** `vTool` 保留每个工具原有的 `isConcurrencySafe` 和 `timeoutMs`，并发分组和超时预算与 alpha.1 一致，不因拆成 `schema`/`execute`/`present` 而丢失

### Requirement: 工具成功输出有两个合法形状

成功输出 MUST 同时接受 text-only 和 receipt-bearing。text-only 只含 `text` 与可选 `image`/`images`；receipt-bearing 在同一组字段上允许 `envelope: PlanReceipt`，且只允许 `blender_op`。`envelope` MUST NOT 成为所有 success 的全局 required；`help`/`loop`/`opt`/`preset` MUST 返回 text-only。由于 JSON Schema 不能按 action 分支，plan receipt 由表驱动 contract test 保证。

#### Scenario: 非 plan 成功输出通过 schema

- **WHEN** `blender_op action=help`、`loop`、`opt` 或 `preset` 成功返回 `{ text }`
- **THEN** registry 的 output schema 接受该结果；text-only success 不要求 `envelope`，也不被误判为 Failure

#### Scenario: 每个 action 的成功输出都被验证

- **WHEN** 表驱动测试对 help/loop/opt/preset/plan 的成功值运行同一套 `validateJsonSchemaValue`
- **THEN** 每个 action 都至少有一个通过的成功形状；plan 的 receipt 仍是必测场景，不能只测参数 schema

#### Scenario: blender_op 成功 receipt 通过 schema

- **WHEN** `blender_op action=plan` 返回 `{ text, envelope: PlanReceipt }`，且 `envelope.contract` 为 `receipt.v2`、没有 `ok` 字段
- **THEN** 只有 `blender_op` 的成功 schema 接受该结果；其他五个工具的成功 schema 不接受 `envelope`，也不把 receipt 当作失败 envelope

### Requirement: 降级诊断工具不扩展公开 surface

当 schemastery 解析失败、六个模型工具无法注册时，插件 MUST 仍注册一个名为 `blender_session` 的降级诊断占位工具；该工具 MUST 通过显式的 `parameters`/`output` 表达原因和修法，MUST NOT 读取生成工具 schema，MUST NOT 进入 `TOOL_NAMES` / `TOOL_OUTPUT_SCHEMAS` 或成为第七个公开工具。正常加载时 MUST NOT 注册该占位工具。

#### Scenario: schema 解析失败仍可诊断

- **WHEN** host 无法解析 schemastery，插件进入降级加载
- **THEN** 调用 `blender_session` 返回 schema 解析错误、试过的名字和修法，而不是让六个工具无提示消失

#### Scenario: 诊断工具不污染生成 surface

- **WHEN** 检查 `TOOL_NAMES` / `TOOL_OUTPUT_SCHEMAS`
- **THEN** 它们只包含六个公开工具，降级诊断的显式 schema 不出现在生成 map 中

### Requirement: 工具失败使用注册 envelope

所有工具失败 MUST 由 `contracts/source/errors.json` 注册的 failure code 经 `failure(code, details, opts)` 构造。失败 envelope MUST 是扁平结构：canonical `Failure` 的 `ok:false`、`code`、`error`（code 字符串）、`hint`、`stage`、`http`、`retryable`，加上 `message`、`next_action` 和可选 `detail`/`root_cause`/`fix`/`fallback`/`evidence`；MUST NOT 使用嵌套 `error` 对象、ad-hoc error 或第二套 failure 构造器。端口冲突 MUST 返回注册的 `GATEWAY_IN_USE` 扁平 failure envelope，不得抛出未注册 code。presentation MUST 只做纯投影，MUST NOT 重复做结构校验或对 schema-valid 值抛错。

#### Scenario: 未注册 code 被拒绝

- **WHEN** 工具代码尝试用未注册的 failure code 构造失败
- **THEN** `failure()` 拒绝该 code 并指出未知 code，而不是发送自由格式错误

#### Scenario: 端口被其他 host 占用时返回结构化 failure

- **WHEN** supervisor 的 `ensureReady` 因 foreign host 或不可识别的 listener 返回 `GATEWAY_IN_USE`，且模型工具执行
- **THEN** 工具返回 `{ text, envelope }` failure，`code=GATEWAY_IN_USE`、`stage=config`、`next_action` 给出可执行的端口/启动处理方式；不 spawn 或复用 foreign Gateway，不抛出 `unregistered failure code`

#### Scenario: 失败卡片字段来自扁平 envelope

- **WHEN** 工具返回失败并在 DSH 中渲染
- **THEN** 渲染读取统一扁平 envelope 的 `code`、`error`、`hint`、`message` 和 `next_action`，不依赖各工具自有的错误形状

#### Scenario: present 不重复校验

- **WHEN** schema-valid 的输出进入 present
- **THEN** present 只投影文本和卡片字段，不抛出第二个结构校验错误
