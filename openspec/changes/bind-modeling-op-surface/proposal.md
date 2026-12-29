# Proposal — 建模算子表面的受控绑定与激活

## Why

主变更 `rebuild-agent-modeling-workflow` 的 4.1／4.2 与 3.6／3.7 会引入建模算子注册表、统一回执适配和账本动作调用链，但主变更只预留了 `ModelingRollout` 切片位置，没有冻结这些能力如何以惰性选择器接入 `blender_op`、如何保留旧参数与旧输出，以及账本验收如何承载结构化需求与来源原文。若不在独立变更中冻结这些边界，后续任务会各自修改 `blender_op`、破坏旧 schema、让 `tools` 反向依赖 `src/modeling`，或把模型自报来源当成受信决定。

## What Changes

- 在 `src/modeling/rollout.ts` 增加稳定选择器 `operatorSelectors`，以惰性回调提供 `operators`（4.1＋4.2）、`taskActions`（再加 3.6）与 `taskInvocation`（再加 3.7）。矩阵既有行定义保持不变，4.1、4.2、3.6、3.7 作为额外的精确 `0.4.0-alpha.2` 选择；两端默认关闭、每次调用重新判定，缺片只关闭依赖该前置的选择器，不否定已满足的独立选择器；ESLint 对新选择器执行同样限制，不新增 `tools`→`modeling` 依赖边。
- 在 `src/contracts/tool.ts` 与新建的 `src/contracts/modeling-op.ts` 提供专用 `vModelingOpTool`，复用现有 `wrapExecute`、presenters、Signal、`EXEC_CTX`、委派与消毒。旧参数、旧 `op` enum、旧合法输出与 `action=plan` 全部保留；只有该端启用、运行期已注册且在生成表中的动作才追加到 `op` enum。顶层 `op` 是唯一动作标识，`modeling` 字段直接是由生成 `MODELING_ACTION_SCHEMAS` 转作者 DSL 的闭合参数对象组成的闭合 `oneOf`，每分支以 op 名与摘要作描述，不在子对象重复添加 op 常量；实际逐动作校验由 `OperatorInvoker` 完成。输出增加闭合的 `OperatorReceipt` v1 分支，旧输出不变；空注册回旧路径。
- 在 `src/modeling/tasks/types.ts`、`schema.ts`、`reducer.ts` 为验收版本补充可选的结构化 `requirements`（六项，含 `budgets`）与 `sourceText` 变更来源原文；旧 V1 事件保持可读，新字段出现时严格校验、深复制并保留在历史中；模型来源文本不可信，不授予人工决定，不改 SQLite DDL。
- 原变更 4.2 在 `src/tools/op/**` 为 `registerOp` 提供可选接入参数；原变更 4.2、3.6、3.7 的精确 `Verify:` 通过后，组合根 `src/plugin.ts`、`src/plugin-surfaces.ts`、`src/tools/index.ts` 把 profile 私有 home 与一次受控建立的建模接入点传给 `registerOp`。不增工具、不开反向依赖、不改 DNN／Tripo、Gateway 或真实身份规则，不开 P 动作；集成宿主夹具执行真实 `apply`→SDK 调用并分测 Web／Desktop profile，两端测试不冒充真机。
- 缺少受信证据来源时，只阻断依赖证据的提交与完成，其他已授权读写仍按规则运行。

## Capabilities

### New Capabilities

- `blender/modeling-op-binding`: 建模新算子面在旧路径之上的选择器门控、专用工具契约、账本结构化字段与组合根激活边界。

### Modified Capabilities

无。现有 `blender/modeling-operator-surface` 与 `blender/modeling-tasks` 的最终行为仍由原变更任务验收，本变更只绑定其开关、兼容契约与接入顺序。

## Impact

只触及 `src/modeling/rollout.ts`、`src/contracts/tool.ts`、新建 `src/contracts/modeling-op.ts`、`src/modeling/tasks/{types,schema,reducer}.ts`，以及 1.4 的组合根 `src/plugin.ts`、`src/plugin-surfaces.ts`、`src/tools/index.ts` 与对应测试、ESLint 配置和 `docs/modeling/rollout-and-rollback.md`。不新增模型工具，六工具名称与顺序不变；不改 DSH 发行包、Blender 扩展、Gateway、DNN／Tripo、路由、凭据、旧静态 fixture、生成物、SQLite DDL 或迁移。实现保持 opt-in 与默认关闭，不伪造真实双端证据。
