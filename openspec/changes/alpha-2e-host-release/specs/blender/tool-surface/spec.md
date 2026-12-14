# Spec Delta

## ADDED Requirements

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
