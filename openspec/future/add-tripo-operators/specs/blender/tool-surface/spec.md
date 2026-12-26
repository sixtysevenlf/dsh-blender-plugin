# Spec Delta

## MODIFIED Requirements

### Requirement: 工具参数和输出是显式 schema

6 个模型工具 MUST 各自声明参数 schema、动作枚举和输出 schema。`action` 枚举 MUST 来自 `contracts/source/tools.json`；`blender_op.op` 枚举 MUST 由 catalog 各 family 的公开全名（`prefix + opOrder`）、Gateway 元 op `catalog`/`catalog_help`/`help_all` 与 `tools.json` 声明的 `loop`/`opt`/`preset` 子动作取并集生成，catalog 仍是 `plan` 算子来源。Tripo family 的任务算子由能力清单投影并进入同一 catalog 与 enum，不新增工具。`opOrder` 里的局部子命令不是公开 op 名；`contracts/derived/ops.json` 只用于 Python dispatch，MUST NOT 进入模型 schema。输出 MUST 是成功文本/附件与失败 envelope 的联合。

#### Scenario: 未知 action 由参数 schema 拒绝

- **WHEN** 调用任一工具并传入该工具 `actions` 之外的值
- **THEN** DSH 参数校验在 execute/HTTP 之前失败并列出该工具的可用 action，工具不执行且不返回工具 failure envelope

#### Scenario: op 枚举包含 catalog 239 与固定子动作

- **WHEN** 检查 `blender_op` 的 `op` 参数枚举并与运行时 `PLAN_CATALOG` 的 `prefix + op` 比较
- **THEN** 枚举与“全部 catalog 公开名（含由能力清单投影的 `tripo_*`）∪ 三个 Gateway 元 op ∪ tools.json 声明的 loop/opt/preset 子动作”的派生气集合逐项相等；含 `catalog`、`catalog_help`、`help_all`、`audit_help`、`material_scan`、`uv_stats`、`sweep_build`、`montage`、`tripo_catalog` 及现行 Tripo 任务算子，不含错误的裸动词 `scene`、`stats`、`build`，也不写死旧的 254 项总数

#### Scenario: plan 拒绝内部非 catalog op

- **WHEN** 调用 `blender_op action=plan` 并传入只存在于 `contracts/derived/ops.json` 的非 catalog op（例如 `asm_fix_clash`）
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
