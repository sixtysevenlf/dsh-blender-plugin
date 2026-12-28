# Tasks

> 同一时刻只执行一个任务，顺序为 1.1 → 1.2 → 1.3 → 原变更 4.2 → 原变更 3.6 → 原变更 3.7 → 1.4；原变更任务写面保持在其自身 Scope，不复制到本变更。每个任务的新行为 MUST 先提交失败测试再提交实现，一次提交只包含一个任务，且只改该任务 `Scope:` 声明的路径并遵守 `Out:`。任务勾选权归开发者，未经明确授权不得勾选。测试临时文件只放项目内忽略目录；不联网、不请求付费模型、不操作用户工程、不伪造真实双端真机证据。

## 1. 建模算子表面的开关、契约与组合根接入

- [x] 1.1 增加 operatorSelectors 并为四个面向用户切片提供额外精确 alpha.2 选择
  - Scope: src/modeling/rollout.ts、eslint.config.mjs、tests/unit/js/modeling/rollout.test.ts、tests/contract/modeling/rollout-contract.test.ts、docs/modeling/rollout-and-rollback.md
  - Out: 不修改 src/plugin.ts、src/plugin-surfaces.ts、src/tools/**、src/modeling/operators/**、src/modeling/tasks/** 或 src/contracts/**；不激活任何产品切片；不改矩阵既有行定义（targets、guidance 的 versions 与其它切片行）；不把 3.1 或 3.2–5 内部切片加入 alpha.2；不新增 tools→modeling 依赖边；不造通用远程配置或永久双轨；不改旧静态 fixture 或生成物；不在本任务勾选后续任务
  - Verify: 先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/rollout.test.ts tests/contract/modeling/rollout-contract.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/modeling/rollout.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0。核对：矩阵既有行定义与断言保持；Web 与 Desktop 各自默认关闭、每次调用重判；4.1／4.2／3.6／3.7 仅精确 0.4.0-alpha.2 作为额外选择；operators 需 4.1+4.2、taskActions 需 4.1+4.2+3.6、taskInvocation 需 4.1+4.2+3.6+3.7；缺片只关闭依赖该前置的选择器，不否定已满足的独立选择器；3.1 的 alpha.2 仍被拒；错版本与非法格式失败关闭；ESLint 拒绝外部读取/构造/对新选择器分支且不放开 tools→modeling；文档写明四片额外选择与累计前置
- [x] 1.2 提供专用 vModelingOpTool、闭合 modeling 参数与 OperatorReceipt v1 输出契约
  - Scope: src/contracts/tool.ts、src/contracts/modeling-op.ts、tests/contract/modeling/op-sdk.test.ts
  - Out: 不改 src/tools/op/** 或 src/modeling/**；不改旧静态 fixture 或生成物；不新增顶层工具、不改六工具名称/顺序、不删改旧 blender_op 参数、旧 op enum 与旧合法输出；不新增第二份权威动作表或手写 op 清单；不把通用 json 与 oneOf 重叠；不在 modeling 子对象重复添加 op 常量；不放宽 wrapExecute 的 Signal、EXEC_CTX、委派、消毒或 presenters；不开启 P 类 blender-session 动作、不改 Gateway 或真实身份规则；不把证据载荷或来源文本当受信
  - Verify: 先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/contract/modeling/op-sdk.test.ts tests/unit/js/tool-schema.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/contracts/tool.ts src/contracts/modeling-op.ts tests/contract/modeling/op-sdk.test.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0。核对：旧参数/enum/输出形状与 action=plan 保留；仅该端启用、运行期已注册且在生成表中的动作追加到 op enum；modeling 字段直接是生成的闭合参数对象构成的闭合 oneOf，每分支以 op 名与摘要作描述、无内部 op 常量、无 json+oneOf 重叠，同构分支合并且无歧义；顶层 op 为唯一标识；OperatorReceipt v1 输出闭合且旧输出分支保留；空注册回旧 vTool 路径；vModelingOpTool 复用 wrapExecute、presenters、Signal、EXEC_CTX、委派与消毒；OperatorInvoker 逐动作拒绝畸形或越权参数
- [x] 1.3 为账本验收补充可选结构化 requirements 与 sourceText
  - Scope: src/modeling/tasks/types.ts、src/modeling/tasks/schema.ts、src/modeling/tasks/reducer.ts、tests/unit/js/modeling/tasks-reducer.test.ts
  - Out: 不改 src/modeling/tasks/store.ts、migrations.ts 或 SQLite DDL／迁移；不改 service.ts、evidence.ts、freshness.ts、rollup.ts；不新增事件类型或改变既有 12 类事件语义；不授予人工决定、不把模型 sourceText 或预算来源当受信批准或 HumanDecisionRef；不接受模型自报身份；不以当前状态覆盖历史；不破坏旧 V1 事件读取与派生
  - Verify: 先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-reducer.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/modeling/tasks/types.ts src/modeling/tasks/schema.ts src/modeling/tasks/reducer.ts tests/unit/js/modeling/tasks-reducer.test.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0。核对：旧 V1 事件可解析且派生不变；可选 requirements 六项 goal／constraints／delivery／acceptance／parameters／budgets 与 sourceText 可解析并保留于历史；缺失、未知字段、非法预算（负值、非有限、未知 kind、空文本）严格拒绝；深复制隔离调用方与派生结果；模型 sourceText 仅作不可信文本，不产生人工决定；DDL 未变
- [x] 1.4 在组合根接入 profile 私有 home 与一次受控建模接入点并分 profile 验证
  - Scope: src/plugin.ts、src/plugin-surfaces.ts、src/tools/index.ts、tests/integration/js/modeling/op-activation.test.ts
  - Out: 不修改 src/tools/op/**（registerOp 可选接入参数由原 4.2 在其 Scope 内引入）、src/modeling/**、Gateway、身份规则、DNN／Tripo、旧静态 fixture 或生成物；不新增工具；不建立 tools→modeling 反向依赖；不开启 P 类动作；不在原变更 4.2、3.6、3.7 的精确 Verify 通过前执行；不把集成宿主夹具测试称为真实双端真机证据；不在本任务勾选原变更任务
  - Verify: 前置原变更 4.2、3.6、3.7 的精确 Verify 均通过；先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/op-activation.test.ts tests/unit/js/contract/tools-generated.test.ts tests/integration/js/tool-output-schema.test.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0；node node_modules/eslint/bin/eslint.js src/plugin.ts src/plugin-surfaces.ts src/tools/index.ts 退出 0。核对：真实 apply(ctx, config) 后经 SDK 调用 blender_op，Web 与 Desktop profile 分别验证默认关闭走旧路径、显式开启且已注册时新动作可见并返回 OperatorReceipt v1、缺受信证据来源只阻断依赖证据的提交/完成而其他已授权读写按规则运行；测试与说明明确集成宿主夹具非真实双端真机；六工具集合与既有输出回归不变

## Workflow follow-up

- 原变更 `rebuild-agent-modeling-workflow` 的 4.1、4.2、3.6、3.7 任务描述保持有效；1.4 的前置是原变更 4.2、3.6、3.7 的精确 `Verify:` 通过，不以勾选状态作为前置。
- 若原变更 Scope 或接口与本变更冲突，停下报告任务 id 与冲突路径，不擅自扩大 Scope。
