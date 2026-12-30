# Design — 建模算子表面的独立绑定与激活

## Context

主变更 `rebuild-agent-modeling-workflow` 已有 `ModelingRollout` 矩阵、`src/modeling/operators/{types,registry,invoker,receipt}.ts` 与 `src/modeling/tasks/*` 的内部模型，但 `blender_op` 仍只接受旧的 `plan|loop|opt|preset|help`，`src/tools/op` 也未消费建模注册表。原 4.2、3.6、3.7 的任务写面覆盖 `src/tools/op/**` 与建模调用链；本变更只冻结开关选择器、工具兼容契约、账本字段与组合根接入，不重复其实现。

现状：`rollout.ts` 仅对 2.1、2.2、2.3、2.8、2.9 开放 `0.4.0-alpha.2`；ESLint 的 `no-restricted-syntax` 只识别 `preset|catalog|router|preload|softNorms`，并禁止 `src/tools` 到 `src/modeling` 的依赖边；`vTool` 的参数与输出取自生成表；`blender_op` 的 `op` enum 为固定生成值；`OperatorReceipt` v1 已存在于 `src/modeling/operators/types.ts`；任务账本的 `AcceptanceVersion` 只有 `criteria/source/reason/parentVersion`，`source` 是 `user-request|main-decision` 枚举。

## Goals / Non-Goals

**Goals：** 让建模新算子面与账本扩展在受控、可回退、默认关闭的开关后接入既有 `blender_op` 与任务账本；保留旧参数、旧输出与旧 V1 事件兼容；不新增工具、不破坏模块边界、不改存储 DDL，并用可失败测试冻结 1.1–1.4 的契约与顺序。

**Non-Goals：** 不实现原变更 4.1／4.2／3.6／3.7 的算子核心、适配器、账本动作或受信调用本身；不新增模型工具或 P 类 blender-session 动作；不改 Gateway、真实身份规则、DNN／Tripo、Blender 扩展、旧静态 fixture、生成物或 SQLite DDL；不授予人工决定或豁免；不把集成宿主夹具测试当作真实双端真机证据。

## Decisions

1. **选择器与版本门控。** `operatorSelectors(profile, env)` 与 `modelingSelectors` 同源，暴露 `operators`（需 4.1＋4.2）、`taskActions`（需 4.1＋4.2＋3.6）与 `taskInvocation`（需 4.1＋4.2＋3.6＋3.7）。矩阵既有行定义（`targets`、guidance 的 `versions` 与其它切片行）保持不变，`0.4.0-alpha.1` 仍是基线；4.1、4.2、3.6、3.7 作为额外的精确 `0.4.0-alpha.2` 选择处理，3.1 等内部切片不因同组放宽。Web 与 Desktop 各自独立、默认关闭、每次调用重新判定；缺片只关闭需要该前置的选择器，已满足的独立选择器照常开启（仅启用 4.1＋4.2 时 `operators` 生效，`taskActions`／`taskInvocation` 保持关闭）；版本不精确、未知片或格式非法按既有策略失败关闭。ESLint 的选择器正则扩展到 `operators|taskActions|taskInvocation`，外部仍只能传两个惰性回调，不新增 `tools`→`modeling` 边。

2. **专用工具契约与旧路径隔离。** `src/contracts/modeling-op.ts` 只承载面向模型的契约类型与纯辅助，不 import `src/modeling`；`src/contracts/tool.ts` 增加 `vModelingOpTool`，复用同一 `wrapExecute`（Signal、`callerFromExec`、`EXEC_CTX`、delegation、`losslessSanitize`）、`cardPresenters`、`isConcurrencySafe`、`timeoutMs` 与版本前缀。旧 `blender_op` 参数、旧 `op` enum、旧合法输出与 `action=plan` 全部保留；仅当动作同时满足“该端启用”“运行期已注册”且“在生成 `MODELING_ACTION_ENUM`／`MODELING_ACTION_SCHEMAS` 表内”时，把其 op 名追加到 `op` enum。顶层 `op` 是唯一动作标识；新动作通过独立的 `modeling` 字段调用，其 schema 直接是由 `MODELING_ACTION_SCHEMAS[op]` 转作者 DSL 的闭合参数对象组成的闭合 `oneOf`，每分支以 op 名与摘要作描述，不在子对象中重复添加 op 常量；禁止 `{type:'json'}` 与 `oneOf` 重叠或任意 JSON 黑洞。若未来新增动作形状重复，同构分支必须合并，并须先验证可无歧义投影。schema 只约束入口形状，实际逐动作校验由 `OperatorInvoker` 执行。输出在旧 `oneOf` 之外增加闭合的结构化 `OperatorReceipt` v1 分支，旧输出不变；运行期注册为空或该端未启用时回旧 `vTool` 与旧 `executeOp` 路径。旧静态 fixture 与生成物不改。

3. **账本可选结构化字段。** `AcceptanceVersion` 增加可选的 `requirements` 与 `sourceText`。`requirements` 六项固定为 `goal`、`constraints`、`delivery`、`acceptance`、`parameters`、`budgets`；每条预算为闭合对象 `{kind:'hard'|'planned', metric, unit, scope, limit, source}`，`limit` 为非负有限数，`source` 为文本。`sourceText` 承载变更来源原文，与既有 `source` 枚举分离。字段可选，旧 V1 事件不带它们时解析与派生不变；出现时按闭合对象严格校验，拒绝缺失、未知字段与非法值；`parseTaskEvent` 与 `deriveLedger` 深复制，历史保留每次版本。模型提供的 `sourceText` 与预算 `source` 仅作不可信描述文本，不构成用户批准、豁免或 `HumanDecisionRef`。不改 `store.ts`、`migrations.ts` 或 SQLite DDL；仅保证旧 V1 事件可读，回退关开关保留数据。

4. **组合根一次接入。** 原变更 4.2 在 `src/tools/op/**` 为 `registerOp` 提供可选建模接入参数，3.6／3.7 完成调用链；前置条件是原变更 4.2、3.6、3.7 的精确 `Verify:` 通过。1.4 只在 `src/plugin.ts` 解析 `hostProfile.home` 与 `operatorSelectors`，一次受控建立接入点，经 `src/plugin-surfaces.ts`、`src/tools/index.ts` 传给 `registerOp`；未启用或未注册时传空或走旧路径。`src/tools/**` 只依赖 `src/contracts/modeling-op.ts`，不 import `src/modeling`；不新增工具，不改 DNN／Tripo、Gateway、真实身份规则、P 类动作、旧静态 fixture 或生成物。集成测试用集成宿主夹具执行真实 `apply(ctx, config)` 后再经 SDK 调用 `blender_op`，分别以 `web` 与 `desktop` profile 运行；这是夹具下的测试，不冒充真实双端真机。

5. **失败关闭边界。** 选择器未满足、注册表为空或版本不精确时，新路径不激活并保持旧路径。缺少受信证据来源时，只阻断依赖证据的提交与完成，其他已授权读写仍按规则运行；模型提供的证据载荷、`sourceText` 与预算不是受信来源。候选已执行后发生异常时，不回退调用旧回调重放写入。

## Risks / Trade-offs

- 部分启用若被误判为整份计划失败会错误关闭可用能力；按选择器各自的前置集合判定，缺片只影响依赖它的选择器。
- `modeling` 若复用旧 `args` json 或把 `oneOf` 叠在 json 上会产生歧义；以独立闭合字段与生成表派生约束，并在形状重复时先验证无歧义合并。
- `tools` 直接 import `src/modeling` 会破坏依赖方向与清旗标目标；以 `src/contracts/modeling-op.ts` 与组合根注入避免。
- 1.4 早于原 4.2／3.6／3.7 精确 Verify 通过会引用不存在的接入点；以严格顺序与 Out 阻止。
- 把模型来源原文或证据载荷当受信会绕过人工决定边界；保持不可信文本，且缺证据来源只阻断证据路径。
- 集成宿主夹具可能被误读为真实双端证据；测试命名与说明明确其为夹具。

## Migration Plan

顺序为 1.1 → 1.2 → 1.3 → 原变更 4.2 → 原变更 3.6 → 原变更 3.7 → 1.4；1.4 以原变更 4.2、3.6、3.7 的精确 `Verify:` 通过为前置。每个任务先提交可失败测试再提交实现，一次提交只含一个任务，任务勾选只在开发者明确授权后进行。回退时从目标端计划移除对应 `enable` 条目或删除本次环境设置即可回到旧路径，关闭开关保留数据；不改 SQLite DDL，不删除账本、工程或历史；仅保证旧 V1 事件可读。原变更任务写面不因本变更移动或复制。
