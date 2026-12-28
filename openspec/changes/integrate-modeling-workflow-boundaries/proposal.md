# Proposal — 建模工作流边界、只读视图选择器与内核接线的独立前置

## Why

主变更 `rebuild-agent-modeling-workflow` 的 4.3 需要新增内部 Python `modeling` 域并把 import-linter 分层扩为原 5 应用域 → `modeling` → `workflow` → `kernel`，但现有 `tests/integration/python/test_runtime_layout.py` 与 `tests/integration/js/contract/boundary-governance.test.ts` 仍锁死旧 7 个公开地址域、`generated` 与三层声明，导致原 4.3 的 Scope 与旧治理测试锁直接冲突。与此同时，后续 3.8／3.9／3.10 的只读视图需要稳定开关和可只读复用的账本路径，4.10 需要限现有 9 个 P 冻结声明与已完成真实路由的安全 SDK／注册依赖接线。若不在独立前置变更中冻结这些边界，原 4.3 会越权改治理测试，3.8／3.9 会复制账本路径或散落旗标，4.10 会绕开 Gateway 或暴露未实现动作。

## What Changes

- **1.1 解除 Python 边界治理测试锁并固定唯一内部 modeling 包。** 只改 `tests/integration/python/test_runtime_layout.py` 与 `tests/integration/js/contract/boundary-governance.test.ts`：保留 7 个公开地址域、`generated`、43 个公开模块与其它治理限制，明确只额外允许唯一内部 `modeling` 包；import-linter 分层固定为原 5 应用域 → `modeling` → `workflow` → `kernel`。先提交预期失败，待原 4.3 的精确 Verify 通过后复验。原 4.0 此次仅由集成 owner 扩展 `scripts/gen/python-registry.mjs`、`tests/contract/modeling/contract-generation.test.ts`、`tests/fixtures/modeling/contract-generation.json`，严格验证 `contracts/source/python.json` 新的 `target.internalDomains=['modeling']`、不增加旧可寻址域、单独登记生成的 `INTERNAL_DOMAINS`、保留旧基线摘要 `06ae144` 并独立复算开发后完整空集摘要；原 4.3 保持现有范围写 `contracts/source/python.json`、注册表、Python 包、测试与 `pyproject.toml`，仍由集成 owner 统一生成。
- **1.2 只读视图与 SDK 用户侧稳定惰性选择器。** 在 `src/modeling/rollout.ts`、`eslint.config.mjs`、对应测试与 `docs/modeling/rollout-and-rollback.md` 增加只读投影／传输／面板选择器，在 `4.1＋4.2＋3.6＋3.7` 之上逐级启用 `3.8`／`3.9`／`3.10`；并为后续 `4.9`／`4.10`／`6.7` 的 SDK 用户侧提供各自惰性开关：所有新路径默认关闭，绝无任何 P 动作默认打开，只有受控开启且具备实现与真实路由时才可启用，不读取硬编码布尔旗标。Web 与 Desktop 仅精确 `0.4.0-alpha.2` 且互相独立；原有 `0.4.0-alpha.1` 保留现有矩阵适用，新选择器仅在准确 `0.4.0-alpha.2` 执行；旧矩阵约束不放宽，禁止任意 flags 散落。
- **1.3 账本唯一路径提取。** 仅改 `src/modeling/tasks/invoker-bridge.ts`、`src/modeling/tasks/read-api.ts`、新建 `src/modeling/tasks/ledger-path.ts` 与 `tests/integration/js/modeling/tasks-invoker.test.ts`、`tests/unit/js/modeling/tasks-projection.test.ts`，统一 `3.8` 新建 `read-api.ts` 的读取路径并仅抽取同一 profile＋root 哈希账本路径纯函数供 `3.8`／`3.9` 只读复用，依赖 `3.8` 就绪；保留路径兼容、无创建副作用并拒绝路径泄露。
- **1.4 后续 4.10 安全 SDK 与注册依赖接线。** 仅改 `src/modeling/rollout.ts`、`src/modeling/operators/adapters.ts`、`src/contracts/modeling-op.ts`、`src/modeling/tasks/invoker-bridge.ts`、`src/tools/op/{index,execute,present}.ts`、`src/plugin.ts` 与新建的两个测试，限现有 9 个 P 冻结声明和已完成真实路由，明确 session、读写策略权限与当前版本；不绕 Gateway、不增加工具／API、不开放未实现动作。
- **1.6 固定受信 Gateway 路由。** 仅改 `runtime/http/middleware.ts`、`runtime/http/routes/plan.ts`、`runtime/http/routes/act.ts`、`runtime/core/dispatcher/index.ts`、`runtime/core/dispatcher/plan-call.ts`、新建 `runtime/core/dispatcher/modeling.ts` 与 `tests/integration/js/modeling/kernel-gateway.test.ts`：只处理现有 9 项已登记 P 动作；读走原 `/plan` 真实 session read（严格绑定 `instanceId`、无写锁），写走原 `/act` 既有 py 互斥、完整 caller、必须 `sessionId`／`instanceId`、`py:true` 且 `write_scope:'exclusive'`；不认 `dry_run`、`force`／任务自报身份、`wait/lease`、任意 `code` 或 `alias`，legacy `modeling_*` 不得被别名误调用；用固定模块名与 JSON 序列化载荷调用 `dsh_blender_runtime.modeling.actions.dispatch.execute(op,input)`，成功统一 `{ok:true,op,result:domain}`，失败返回既有明确失败 envelope 且不回落重放。真实 app 使用既有 Host 门控依赖（完整 caller、SessionRegistry、LeaseStore），不新增路由、秘密、不安全特殊头、全局旗标或改 Gateway 授权，原有其它请求、未启用路径、vision 与 H 旧路径不变。
- **1.7 Python 域调用。** 仅改 `blender/python/dsh_blender_runtime/modeling/actions/{__init__,dispatch}.py` 与 `tests/unit/python/test_modeling_kernel_dispatch.py`、`tests/integration/blender/modeling/kernel_dispatch.py`：依据 4.4–4.8 实际 API 实现 `dispatch.execute(op,input)`，读取不修改资源、写前拒绝越权、核对生成声明，不开放未实现操作，真实 Blender 4.2.23 验证。
- **1.8 受信宿主装配。** 仅改 `src/modeling/operators/kernel-transport.ts`、`src/tools/op/{index,execute,plan}.ts`、`src/contracts/tool.ts`、`src/plugin.ts`、`src/modeling/tasks/invoker-bridge.ts` 与 `tests/integration/js/modeling/kernel-transport.test.ts`：按真实会话、读写权限、版本、回执校验跨 Host→Gateway，必须等 1.4／1.6／1.7，原 4.10 再做端到端；插件组合根及开关不重复实现，保持 H 旧路径。
- **1.9 Host↔Gateway 受信通道绑定。** 仅改 `src/gateway-client/index.ts`、`src/contracts/exec-context.ts`、`src/host/backend/delegation-channel.ts`、`runtime/http/delegation-channel.ts`、`runtime/http/router.ts`、`runtime/http/middleware.ts`、`runtime/core/dispatcher/modeling.ts`、`tests/integration/js/modeling/kernel-gateway.test.ts` 与新建 `tests/integration/js/modeling/kernel-supervised.test.ts`：修复 `requestBody` 自动注入 `holder` 导致封闭请求被拒及 `delegationHeader` 未覆盖 `/plan` 导致真实 sub 读缺授权；仅 modeling 的 `/plan`、`/act` 请求由受信 Host 从闭包真实上下文显式标记并提供活跃校验函数，复用现有受监督 child IPC 与真实会话 `DelegationChannel` 的一次性 ticket，绑定 `hostId/agentId/sessionId/role/turn/call/method/path/实际 body`（5s、断连清空、不可重放或串用）；main 直接证明本次调用且不映射为假子／父，sub 同时复用真实活跃委派并沿用旧验证关系；Gateway 对 modeling 强制要求证明并拒绝裸完整 HTTP caller 头，modeling 路径把可信传输自动注入的 `holder` 绑定到证明后由内部传原 lease gate、保持输入封闭，未验证输入 `holder` 一律拒绝；保留旧 `/act` raw py、`/plan` 非 modeling 与旧 delegation 逻辑，暴露最小受信 wrapper 供 1.8 接入。

- **1.10 Gateway 到 Python 的调用上下文。** 固定的 `execute(op,input)` 不能从输入推断权利。Gateway 经 1.9 核验且通过读写门后，在本次 Python 调用期间独立绑定实际 caller、会话与已获范围。写入先取得互斥，失败保持原恢复和超时语义。
- **1.11 脚本与只读图像接线。** 在六工具装配中传入 1.2 的惰性选择器，供原 4.9、6.7 消费。关闭时保留旧构建和调用，接线本身不生成证据。

- **1.12 随包交付已批准的评估规则。** 仅开发检出包含 `tests/fixtures`，当前安装包执行默认交付策略加载会报 `missing-rulepack`。为开发者确认的 `evaluation-rules:v1` 增加内容绑定的脱敏批准记录，由正式构建从既有规则与分类来源制作运行资源。缺失、损坏、换版或超范围批准都须拒绝。

- **1.13 正式写入的资源保护。** 让现有建模分派对已开放的写动作调用实际写集、协调器和范围恢复逻辑。只读不申请写锁，保持 Gateway 现有授权优先级。
- **1.14 交付判定边界整理。** 将判定数据、校验、授权验证与聚合拆入内部模块，移除逐段格式豁免，保留兼容导出和授权规则。
- **1.15 已批准评估的可追踪产物。** 在 Python 侧按指定的规则包对真实 evaluated 产物生成观察和交付判定，输出已存在的账本交换格式，供后续独立宿主接线使用。

- **1.16 面板与协议的 TypeScript 项目归属。** 全量布局检查在生产打包后发现五个重复根文件。浏览器组件仅归 Web 工程，服务端与浏览器共用的纯协议仅归 Host 根工程，同时通过实际浏览器依赖图确认被消费。

## Capabilities

### New Capabilities

- `blender/modeling-workflow-boundaries`: 主流程前置的 Python 边界治理测试锁、只读视图与 SDK 用户侧惰性选择器、账本唯一路径纯函数，以及后续 4.10 的受限安全 SDK／注册接线、固定受信 Gateway 路由、Python 域分派与 Host→Gateway 受信装配。

### Modified Capabilities

无。既有 `blender/modeling-tasks`、`blender/modeling-operator-surface` 与 `blender/modeling-guidance` 的最终行为仍由原主变更任务验收；原 4.0、4.3 与 1.1–1.8 的依赖关系在本变更冻结，不复制或移动原任务写面。

## Impact

只触及 1.1–1.16 各自 `Scope:` 声明的文件与新建的 `src/modeling/tasks/ledger-path.ts`、`runtime/core/dispatcher/modeling.ts`、`blender/python/dsh_blender_runtime/modeling/actions/{__init__,dispatch}.py`、`src/modeling/operators/kernel-transport.ts`、`tests/integration/js/modeling/kernel-supervised.test.ts` 及各自新测试；不改原任务、生成物、`contracts/source/**`、既有 Gateway 授权、DNN／Tripo、旧静态 fixture 或 SQLite DDL。六工具集合、旧 `blender_op` 参数与输出、H 账本动作路径保持不变。不联网、不推送、不请求付费模型、不操作用户工程。
