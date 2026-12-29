# Tasks

> 同一工作树内同一时刻只执行一个任务，一次提交只包含一个任务；1.2 与 1.3 不依赖 Python 域，可与 1.1 分树并行，不设全局串行限制；1.6 与 1.7 为独立任务，可在不同工作树并行，1.8 必须等 1.4、1.6、1.7 完成。每个任务的新行为 MUST 先提交失败测试再提交实现，且只改该任务 `Scope:` 声明的路径并遵守 `Out:`。1.1 先提交预期失败，最终复验以原变更 4.3 的精确 Verify 通过为前置；1.3 依赖 3.8 就绪；1.4 以原变更 4.1、4.2、3.6、3.7 的精确 Verify 通过为前置，不以勾选状态为前置；1.7 依赖 4.4–4.8 实际 API 就绪。任务勾选权归开发者，未经明确授权不得勾选。测试临时文件只放项目内忽略目录；不联网、不推送、不请求付费模型、不操作用户工程、不伪造真实双端或真实 Blender 证据。

## 1. 建模工作流边界的独立前置

- [ ] 1.1 固定 Python 运行时边界测试为 7 个公开地址域、generated、唯一内部 modeling 包与四层导入契约
  - Scope: tests/integration/python/test_runtime_layout.py、tests/integration/js/contract/boundary-governance.test.ts
  - Out: 不修改 pyproject.toml、contracts/source/python.json、scripts/gen/**、blender/python/**、src/** 或任何生成物（原 4.0／4.3 在其自身 Scope 内完成）；不新增公开可寻址域、任意文件夹白名单或 per-file waiver；不放宽 assets／panels 契约、exhaustive、exhaustive_ignores 或其它 ESLint 边界规则；不在原 4.3 精确 Verify 通过前宣称本任务复验通过或勾选后续任务
  - Verify: 先提交本任务的测试改动作为预期失败：随后运行 npm run test:python -- tests/integration/python/test_runtime_layout.py 与 node node_modules/vitest/vitest.mjs run tests/integration/js/contract/boundary-governance.test.ts，两者必须因缺少唯一内部 modeling 包、INTERNAL_DOMAINS 与四层 import-linter 声明而非零退出或断言失败。待原 4.3 的精确 Verify 通过后复验：npm run test:python -- tests/integration/python/test_runtime_layout.py 退出 0；node node_modules/vitest/vitest.mjs run tests/integration/js/contract/boundary-governance.test.ts 退出 0；npm run check:python-imports 退出 0。核对：test_runtime_layout.py 仍固定 7 个公开地址域（kernel、workflow、geometry、assembly、render、export、animation）与 generated，明确只额外允许唯一内部 modeling 包，生成注册表的 INTERNAL_DOMAINS 精确为 ['modeling']，任何其它文件夹被拒；registry.DOMAINS 仍为 7 个公开域、公开 MODULES 仍为 43 个；boundary-governance.test.ts 断言 runtime 契约 layers 精确为 ["animation | assembly | export | geometry | render", "modeling", "workflow", "kernel"]，contracts 仍为 3 个，assets／panels／exhaustive／exhaustive_ignores 等原断言不变

- [ ] 1.2 为只读投影、传输、面板与 SDK 用户侧后续切片增加稳定惰性选择器
  - Scope: src/modeling/rollout.ts、eslint.config.mjs、tests/unit/js/modeling/rollout.test.ts、tests/contract/modeling/rollout-contract.test.ts、docs/modeling/rollout-and-rollback.md
  - Out: 不修改 src/plugin.ts、src/plugin-surfaces.ts、src/tools/**、src/modeling/web/**、src/modeling/tasks/**、src/modeling/operators/**、src/contracts/** 或 src/modeling/guidance/**；不激活或注册任何产品切片、视图、传输或 SDK 行为；不改矩阵既有行定义（targets、guidance versions 与既有切片行）；不把 3.1–3.5、3.11–3.14 或未列内部切片加入 alpha.2；不新增 tools→modeling 依赖边；不造通用远程配置、永久双轨或把旗标散落到 rollout.ts 之外；不改旧静态 fixture 或生成物；不让任何 P 动作或新路径默认打开、不读取硬编码布尔旗标、不绕过实现与真实路由
  - Verify: 先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/rollout.test.ts tests/contract/modeling/rollout-contract.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/modeling/rollout.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0。核对：既有 modelingSelectors（preset／catalog／router／preload／softNorms）与 operatorSelectors（operators／taskActions／taskInvocation）全部行为与断言保持；新增只读投影／传输／面板三个稳定惰性选择器，按累计前置逐级启用：投影需 4.1＋4.2＋3.6＋3.7＋3.8，传输再加 3.9，面板再加 3.10；新增 SDK 用户侧 4.9／4.10／6.7 各自惰性选择器，依赖以主变更对应任务为准；所有新路径（含 SDK 用户侧）默认关闭，绝无任何 P 动作默认打开，只有受控开启且具备实现与真实路由时才可启用，不读取硬编码布尔旗标；Web 与 Desktop 仅精确 0.4.0-alpha.2 且互相独立，原有 0.4.0-alpha.1 保留现有矩阵适用，新选择器仅在准确 0.4.0-alpha.2 执行；缺片只关闭依赖它的选择器；错版本、非法格式与 3.1 等未暴露内部切片失败关闭；ESLint 对外部只允许调用选择器并传两个惰性回调，拒绝读取／构造策略或按选择器结果分支，且不放宽 tools→modeling；文档写明新选择器、累计前置、默认关闭、受控开启与显式开关及回退方式

- [ ] 1.3 将 profile 与 root 哈希的唯一账本路径提取为无副作用纯函数并统一 3.8 read-api 读取路径供只读复用
  - Scope: src/modeling/tasks/invoker-bridge.ts、src/modeling/tasks/ledger-path.ts、src/modeling/tasks/read-api.ts、tests/integration/js/modeling/tasks-invoker.test.ts、tests/unit/js/modeling/tasks-projection.test.ts
  - Out: 不修改 src/modeling/tasks/ 下其它文件（store.ts、service.ts、reducer.ts、schema.ts、rollup.ts、freshness.ts、evidence.ts、actions.ts、types.ts、migrations.ts）、rollout.ts 或 src/tools/**；不改变账本文件名格式、哈希输入、目录布局或 SQLite schema／DDL；不创建账本目录或文件作为路径计算副作用；不在日志、回执、错误或投影中暴露 profile、rootId、home、绝对路径或密钥；不改变 3.8 投影、排序、游标、断连语义或读接口形状，仅让 read-api.ts 调用同一纯路径函数；不实现 3.9 传输；不超出 3.8 就绪前使用 read-api.ts
  - Verify: 前置 3.8 就绪（src/modeling/tasks/read-api.ts 已存在）；先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/tasks-invoker.test.ts tests/unit/js/modeling/tasks-projection.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/modeling/tasks/invoker-bridge.ts src/modeling/tasks/ledger-path.ts src/modeling/tasks/read-api.ts tests/integration/js/modeling/tasks-invoker.test.ts tests/unit/js/modeling/tasks-projection.test.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0。核对：ledger-path 导出供 3.8／3.9 只读复用的唯一路径函数，按 profile 与 rootId 计算与既有 ledger-<sha256('dsh-modeling-tasks-v1\0' + profile + '\0' + rootId)>.db 完全一致的路径；invoker-bridge.ts 与 read-api.ts 均调用同一函数且不保留第二份路径算法，3.8 原投影／游标／断连断言保持；同 profile／root 结果稳定，不同 profile 或 root 隔离；调用路径计算前后不创建 home／modeling／tasks 目录或账本文件；非法 profile、空或占位 rootId、非绝对或路径穿越的 home 被拒绝且不拼接进文件名；既有 tasks-invoker 全部用例保持通过，并新增用例证明复用路径、无创建副作用与拒绝路径泄露

- [ ] 1.4 为后续 4.10 提供限现有 9 个 P 冻结声明与已完成真实路由的安全 SDK 及注册依赖接线
  - Scope: src/modeling/rollout.ts、src/modeling/operators/adapters.ts、src/contracts/modeling-op.ts、src/modeling/tasks/invoker-bridge.ts、src/tools/op/index.ts、src/tools/op/execute.ts、src/tools/op/present.ts、src/plugin.ts、tests/contract/modeling/kernel-binding.test.ts、tests/integration/js/modeling/kernel-authorization.test.ts
  - Out: 不修改 contracts/source/**、shared/protocol/**、runtime/**、blender/python/**、src/modeling/operators/{registry,invoker,receipt,types,descriptors}.ts、src/modeling/tasks/ 其它文件、src/modeling/web/** 或任何生成物；不新增第七工具、顶层 API、路由或 P 类 blender-session 动作；不开放现有 9 个 P 冻结声明之外的未实现动作，也不在真实路由完成前把未实现动作追加到模型可见枚举或调用处理器；不绕过 Gateway、会话、租约、授权或读写策略；不把模型参数中的身份、会话、权限或版本当受信；不改 3.6／3.7 账本动作语义、DNN／Tripo、旧静态 fixture 或生成物；不实现原 4.10 的目录／生成物／内核动作，也不实现原 4.9／6.7；不把夹具测试当真实双端或真实 Blender 证据
  - Verify: 前置原变更 4.1、4.2、3.6、3.7 的精确 Verify 通过（不以勾选状态为前置）；先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/contract/modeling/kernel-binding.test.ts tests/integration/js/modeling/kernel-authorization.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/modeling/rollout.ts src/modeling/operators/adapters.ts src/contracts/modeling-op.ts src/modeling/tasks/invoker-bridge.ts src/tools/op/index.ts src/tools/op/execute.ts src/tools/op/present.ts src/plugin.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0；既有回归 node node_modules/vitest/vitest.mjs run tests/contract/modeling/op-sdk.test.ts tests/contract/modeling/operators-contract.test.ts tests/contract/modeling/contract-freeze.test.ts tests/integration/js/modeling/tasks-invoker.test.ts tests/integration/js/modeling/op-activation.test.ts tests/unit/js/contract/tools-generated.test.ts tests/integration/js/tool-output-schema.test.ts 退出 0。核对：安全 SDK 与注册依赖接线仅覆盖现有 9 个 P 冻结声明（modeling_observe、modeling_modifier_list、modeling_bevel_add、modeling_bevel_set、modeling_modifier_move、modeling_modifier_enable、modeling_modifier_remove、modeling_modifier_bake、modeling_boolean_add）及已完成真实路由；每个 P 动作显式携带并校验 session 要求、读写策略权限（effect、roles、写范围／消费约束）与当前版本（声明与回执版本 1，工具版本前缀不变），不绕过 Gateway、不新增工具或 API；未注册、未实现或未完成路由的动作不进入模型可见 op enum／modeling 分支、不调用处理器；非法或伪造身份、会话、范围、版本被结构化拒绝且无状态变更、无 secrets 或绝对路径泄露；六工具集合、旧 blender_op 参数与输出、H 账本动作路径回归不变；集成夹具测试分别覆盖 Web／Desktop profile 并明确不是真实双端或真实 Blender 证据

- [ ] 1.5 将旧 Python 层契约测试同步精确四层并补强 modeling 不得反向引用应用域
  - Scope: tests/integration/python/test_python_layers.py
  - Out: 不修改 pyproject.toml、生产源码、生成物、其它治理测试或任何豁免；不放宽既有五应用域互不 import 断言、exhaustive_ignores 或属性通道退役检查；不新增 per-file waiver；不勾选任务
  - Verify: 当前旧三层断言已实测失败；仅按本任务改测试后 npm run test:python -- tests/integration/python/test_python_layers.py 退出 0；npm run check:python-imports 退出 0（3/3 契约 kept）。核对：runtime layers 精确断言更新为 ["animation | assembly | export | geometry | render", "modeling", "workflow", "kernel"]；原五应用域互不 import、exhaustive_ignores = ["_migration"] 与属性通道退役检查保持；新增 modeling 不得直接反向引用任一应用域的断言覆盖绝对与相对导入；其余文件未改

- [ ] 1.6 固定 Gateway /plan 与 /act 的受信 modeling 路由、Host 门控与固定模块序列化调用
  - Scope: runtime/http/middleware.ts、runtime/http/routes/plan.ts、runtime/http/routes/act.ts、runtime/core/dispatcher/index.ts、runtime/core/dispatcher/plan-call.ts、runtime/core/dispatcher/modeling.ts、tests/integration/js/modeling/kernel-gateway.test.ts
  - Out: 不新增路由或第七工具、不改 runtime/app.ts、runtime/gateway/**、shared/protocol/**、生成物、Gateway 授权、DNN／Tripo、旧静态 fixture 或 H 账本路径；不新增秘密、不安全特殊头或全局旗标；不处理 H 或未登记／未实现动作，不放宽既有 Gate／lease／session／py 互斥；不认 dry_run、force、wait/lease、alias、任意 code 或任务自报身份；不改既有 /plan、/act raw py、vision 或其它请求语义；不回落旧路径或重放失败写入；不勾选任务
  - Verify: 先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/kernel-gateway.test.ts 退出 0；node node_modules/eslint/bin/eslint.js runtime/http/middleware.ts runtime/http/routes/plan.ts runtime/http/routes/act.ts runtime/core/dispatcher/index.ts runtime/core/dispatcher/plan-call.ts runtime/core/dispatcher/modeling.ts tests/integration/js/modeling/kernel-gateway.test.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0；既有回归 node node_modules/vitest/vitest.mjs run tests/unit/js/plan-session-free-gate.test.ts tests/contract/route-gate.test.ts tests/integration/js/routes/gate.test.ts tests/integration/js/routes/success.test.ts tests/integration/js/server-routes.test.ts tests/integration/js/modeling/op-activation.test.ts tests/integration/js/modeling/tasks-invoker.test.ts 退出 0。核对：/plan 读仅接受闭合 {modeling:{version:1,op,input},sessionId,instanceId} 的已登记 P 读动作，走真实 session read（严格绑定 instanceId、无写锁），固定调用 dsh_blender_runtime.modeling.actions.dispatch.execute(op,input) 并返回 {ok:true,op,result:domain}；/act 写仅接受闭合外层 + py:true + write_scope:'exclusive' + sessionId/instanceId 的已登记 P 写动作，走既有完整 caller、py 互斥与 exclusive 门控；拒绝 dry_run/force/wait/lease/holder/code/alias/任务自报身份、错版本、错路由／读写效果、未登记／未实现动作及 legacy modeling_* 别名；直接无完整 caller／未授权 session／instance 拒绝；失败返回既有明确失败 envelope 且不回落／重放；其它请求、未启用路径、vision 与 H 旧路径不变，无新路由／秘密／特殊头／全局旗标／Gateway 授权改动

- [ ] 1.7 实现 Python modeling.actions 固定分派 execute(op,input) 并核对生成声明与写前拒绝越权
  - Scope: blender/python/dsh_blender_runtime/modeling/actions/__init__.py、blender/python/dsh_blender_runtime/modeling/actions/dispatch.py、tests/unit/python/test_modeling_kernel_dispatch.py、tests/integration/blender/modeling/kernel_dispatch.py
  - Out: 不实现 4.4–4.8 之外未完成能力、不开放未实现操作、不复制实验原型或空壳；不修改既有 4.4–4.8 模块、生成声明、shared/protocol、Python registry 或 Gateway；不绕过既有权限／会话／资源规则；读不得修改资源、写前必须拒绝越权；不改其它域或 DNN／Tripo；不勾选任务
  - Verify: 前置 4.4–4.8 实际 API 就绪；先提交失败用例，再实现使 npm run test:python -- tests/unit/python/test_modeling_kernel_dispatch.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/kernel_dispatch.py 退出 0（真实 Blender 4.2.23）；npm run check:python-static 退出 0。核对：dispatch.execute(op,input) 仅支持生成声明中现有 9 个 P 动作并核对声明；读取不修改资源；写前拒绝越权、非法参数与未实现操作；返回 JSON 安全域对象或明确失败；不开放未实现操作

- [ ] 1.8 提供 Host→Gateway 受信 kernel 传输并校验真实会话、读写权限、版本与回执
  - Scope: src/modeling/operators/kernel-transport.ts、src/tools/op/index.ts、src/tools/op/execute.ts、src/tools/op/plan.ts、src/contracts/tool.ts、src/plugin.ts、src/modeling/tasks/invoker-bridge.ts、tests/integration/js/modeling/kernel-transport.test.ts
  - Out: 不修改 runtime/**、shared/protocol/**、生成物、Gateway 授权、contracts/source/**、src/modeling/rollout.ts 或 DNN／Tripo；不新增工具／API／路由；不重复实现插件组合根或开关；不提前做原 4.10 端到端；不绕过真实会话／读写权限／版本／回执校验；不破坏 H 旧路径或旧 blender_op 参数／输出；不把夹具测试当真实双端或真实 Blender 证据；不勾选任务
  - Verify: 前置 1.4、1.6、1.7 完成（不以勾选状态为前置）；先提交失败用例，再实现使 node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/kernel-transport.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/modeling/operators/kernel-transport.ts src/tools/op/index.ts src/tools/op/execute.ts src/tools/op/plan.ts src/contracts/tool.ts src/plugin.ts src/modeling/tasks/invoker-bridge.ts tests/integration/js/modeling/kernel-transport.test.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0；既有回归 node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/op-activation.test.ts tests/integration/js/modeling/tasks-invoker.test.ts tests/contract/modeling/op-sdk.test.ts tests/contract/modeling/operators-contract.test.ts tests/contract/modeling/contract-freeze.test.ts tests/unit/js/contract/tools-generated.test.ts tests/integration/js/tool-output-schema.test.ts 退出 0。核对：kernel-transport 经真实 Host→Gateway 通道校验真实会话、读写权限、当前版本与回执；H 旧路径与旧 blender_op 输出不变；未新增工具／API／路由；开关与组合根复用既有实现；原 4.10 再做端到端

- [ ] 1.9 绑定 Host↔Gateway 受信通道、一次性 modeling 证明与 holder 兼容
  - Scope: src/gateway-client/index.ts、src/contracts/exec-context.ts、src/host/backend/delegation-channel.ts、runtime/http/delegation-channel.ts、runtime/http/router.ts、runtime/http/middleware.ts、runtime/core/dispatcher/modeling.ts、tests/integration/js/modeling/kernel-gateway.test.ts、tests/integration/js/modeling/kernel-supervised.test.ts
  - Out: 不修改 1.8 Scope 的 src/modeling/operators/kernel-transport.ts、src/tools/op/**、src/contracts/tool.ts、src/plugin.ts、src/modeling/tasks/invoker-bridge.ts 或其它文件；不新增公开路由、第七工具、长效密钥、秘密头或全局旗标；不伪造子代理或生成假委派；不改旧 /act raw py、/plan 非 modeling、旧 delegation 逻辑或既有 Gate／lease／session／py 互斥；不把凭据写入模型参数、回执、URL、日志或磁盘；不把旧成功测试简单改成拒绝，不去除 auth 或把 mock 凭据当真实；不改原主变更任务或勾选任务；不联网、不推送、不请求付费模型、不操作用户工程
  - Verify: 先提交失败用例（含 tests/integration/js/modeling/kernel-supervised.test.ts），再实现使 node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/kernel-gateway.test.ts tests/integration/js/modeling/kernel-supervised.test.ts 退出 0；node node_modules/eslint/bin/eslint.js src/gateway-client/index.ts src/contracts/exec-context.ts src/host/backend/delegation-channel.ts runtime/http/delegation-channel.ts runtime/http/router.ts runtime/http/middleware.ts runtime/core/dispatcher/modeling.ts tests/integration/js/modeling/kernel-gateway.test.ts tests/integration/js/modeling/kernel-supervised.test.ts 退出 0；node node_modules/prettier/bin/prettier.cjs --check src/gateway-client/index.ts src/contracts/exec-context.ts src/host/backend/delegation-channel.ts runtime/http/delegation-channel.ts runtime/http/router.ts runtime/http/middleware.ts runtime/core/dispatcher/modeling.ts tests/integration/js/modeling/kernel-gateway.test.ts tests/integration/js/modeling/kernel-supervised.test.ts 退出 0；node scripts/typecheck.mjs -b tsconfig.build.json 退出 0；node scripts/typecheck.mjs -p tests/tsconfig.json 退出 0；node scripts/check-structure.mjs 退出 0；node scripts/check-function-budget.mjs 退出 0；npm run check:python-imports 退出 0；既有回归 node node_modules/vitest/vitest.mjs run tests/unit/js/delegation-channel.test.ts tests/integration/js/delegation-channel.test.ts tests/unit/js/gateway-client.test.ts tests/integration/js/native-member.test.ts tests/unit/js/plan-session-free-gate.test.ts tests/contract/route-gate.test.ts tests/integration/js/routes/gate.test.ts tests/integration/js/routes/success.test.ts tests/integration/js/server-routes.test.ts tests/integration/js/modeling/op-activation.test.ts tests/integration/js/modeling/tasks-invoker.test.ts 退出 0。核对：真实 createGatewayClient 与同进程 Router＋真实临时 child IPC（仅本地回环）覆盖读写、锁、冲突与权限，有效请求经 fixture 正式签发，拒绝案例保持确切语义；仅 modeling 的 /plan、/act 由受信 Host 从闭包真实上下文显式标记并提供活跃校验函数；一次性 ticket 绑定 hostId/agentId/sessionId/role/turn/call/method/path/实际 body，5s 且断连清空，不可重放或串用；main 直接证明且不映射为假子／父，sub 复用真实活跃委派并沿用旧验证关系；Gateway 对 modeling 强制要求证明并拒绝裸完整 HTTP caller 头，旧 /act raw py、/plan 非 modeling 与旧 delegation 逻辑不变；modeling 路径把可信传输自动注入的 holder 绑定到证明后由受信内部取值传原 lease gate，保持输入封闭，未验证输入 holder 一律拒绝，普通请求不变；原子验证 caller identity、scope 与锁且无取消后使用；暴露给 1.8 的最小受信 wrapper 实际签名为 withSupervisedModelingCall({ isLive, link? }, run)，无新路由／长效密钥，凭据不写模型参数、回执、URL、日志或磁盘

- [ ] 1.10 在已授权的 Gateway 内为固定 Python 分派绑定独立调用上下文
  - Scope: runtime/core/dispatcher/modeling.ts、runtime/http/routes/plan.ts、runtime/http/routes/act.ts、tests/integration/js/modeling/kernel-gateway.test.ts、tests/integration/js/modeling/kernel-bound-call.test.ts
  - Out: 不新增公开参数、路由、工具、秘密或用户决定，不改变授权体系、旧 py、旧计划、超时保锁和历史断言，不信任输入声明的身份、授权、范围或检查点，不改 Python 实现、生成物、DNN 或 Tripo
  - Verify: 先提交失败测试，后实现。node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/kernel-bound-call.test.ts tests/integration/js/modeling/kernel-gateway.test.ts tests/integration/js/modeling/kernel-supervised.test.ts tests/integration/js/routes/gate.test.ts tests/integration/js/routes/success.test.ts 退出 0。经真实受监督 IPC 及原门产生 main/sub 上下文，读不带写权，写只在取得原互斥并最终确认存活后执行。核对模型注入、无证明、错误会话、撤销和暂停拒绝，失败不重放，工具参数与回执无传输凭据。与 1.7 合流后用真实 Blender 4.2.23 运行实际组装的语句，验证绑定前后不可复用、写后真实求值可读、失败关闭。node scripts/typecheck.mjs -b tsconfig.build.json 与 node scripts/typecheck.mjs -p tests/tsconfig.json 均退出 0

- [ ] 1.11 将既有脚本栅栏和视图证据选择器分别注入六工具注册链
  - Scope: src/plugin.ts、src/plugin-surfaces.ts、src/tools/index.ts、src/tools/py/index.ts、src/tools/see/index.ts、tests/integration/js/modeling/workflow-tool-bindings.test.ts
  - Out: 不改 rollout 实现、schema、生成物、工具数量和顺序、Gateway、旧回执或授权，不新增 tools 到 modeling 依赖，不替原 4.9 或 6.7 实现具体行为，不在开关关闭时采集或写入数据
  - Verify: 先提交失败测试，后实现。node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/workflow-tool-bindings.test.ts tests/integration/js/modeling/op-activation.test.ts tests/contract/modeling/rollout-contract.test.ts tests/unit/js/contract/tools-generated.test.ts 退出 0。经真实插件注册链证明 Web 与 Desktop 精确版本各自 opt-in，错误 profile、缺失前置、无有效 home 和动态关闭均保持旧通道，只有对应入口能收到选择器并且按调用惰性求值。npm run typecheck 与 node node_modules/eslint/bin/eslint.js src/plugin.ts src/plugin-surfaces.ts src/tools/index.ts src/tools/py/index.ts src/tools/see/index.ts 退出 0

- [ ] 1.12 让批准的评估规则在独立安装后可用并拒绝伪造的替代数据
  - Scope: config/modeling-policy-approval-v1.json、scripts/build.mjs、scripts/build-modeling-policy.mjs、scripts/ensure-build.mjs、package.json、blender/python/dsh_blender_runtime/modeling/evaluation/rulepacks.py、blender/python/dsh_blender_runtime/modeling/evaluation/delivery_policy.py、blender/python/dsh_blender_runtime/modeling/evaluation/approved_policy.py、tests/integration/python/test_modeling_packaged_policy.py、docs/modeling/high-risk-policy.md
  - Out: 不改原批准 fixture、规则包源摘要、既有生成器和受控 op 声明，不把 tests、原始用户原话、事件标识、账号或工作目录打包，不更改校准值、回放决策、豁免规则或勾选状态，不接受模型提供的策略路径、信任开关或授权布尔值
  - Verify: 先提交能复现独立安装失败的测试再实现。npm run build、npm run test:python -- tests/integration/python/test_modeling_packaged_policy.py tests/unit/python/test_modeling_rulepacks.py tests/unit/python/test_modeling_exceptions.py tests/unit/python/test_modeling_high_risk_policy.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_exception_invalidation.py 退出 0。另行运行 python tests/integration/python/test_modeling_packaged_policy.py --installed-verify 退出 0，使用 npm pack --offline --ignore-scripts 生成实际包，只解包到独立项目测试目录，以隔离 Python 和 Blender 4.2.23 从包内加载，输出 PACKAGED_LOAD_OK、PACKAGED_BLENDER_OK 与 PACKAGED_INSTALL_VERIFY_OK。普通 pytest 的内容与失败用例不要求本机预装 Blender，独立安装实证是本任务必跑的另一项。另验移除批准材料或保留时间戳篡改时构建缓存无法冒充有效包。条件缺失应明确报错，不能跳过实际安装检查。断言五类风险、规则版本与三个规范摘要和源文件一致，校准空位仍降级或给通用建议。批准缺失、伪造或越权、规则或分类改写、重算本地自报摘要、过期版本、缺包及错误路径均失败关闭。清点包内无 tests 和私人审批原文，禁止从源码回退。检查构建缓存输入、文档链接和 Python 静态门

- [ ] 1.13 让已受信调用的正式内核写动作使用真实写集、串行协调和范围恢复
  - Scope: blender/python/dsh_blender_runtime/modeling/actions/dispatch.py、blender/python/dsh_blender_runtime/modeling/actions/guarded_write.py、blender/python/dsh_blender_runtime/modeling/writesets.py、blender/python/dsh_blender_runtime/modeling/coordination.py、blender/python/dsh_blender_runtime/modeling/checkpoint.py、blender/python/dsh_blender_runtime/modeling/recovery.py、tests/unit/python/test_modeling_guarded_dispatch.py、tests/integration/blender/modeling/guarded_dispatch.py
  - Out: 不改任何 Host／Gateway 或公开输入输出契约，不增加授权字段，不根据模型参数决定身份或范围，不打开消费权限、不改变旧 public op、脚本、控制开关和 DNN／Tripo，不以全场景恢复覆盖其他合法写入
  - Verify: 先提交可复现的失败测试，再实现。npm run test:python -- tests/unit/python/test_modeling_guarded_dispatch.py tests/unit/python/test_modeling_kernel_dispatch.py tests/unit/python/test_modeling_writesets.py tests/unit/python/test_modeling_shared_resource_policy.py 退出 0。分别执行 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/guarded_dispatch.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/kernel_dispatch.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/scoped_compensation.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/failure_taint.py 退出 0。核对正式 dispatch 的读无写副作用，七个写动作使用派生依赖、共享范围、持久恢复检查和真实提交后复验。未授权、过期、竞争、异常后部分写入、补偿失败与保存重开均保守处理。真实成功不遗留多余检查点，原用户数据与无关合法写入受保护

- [ ] 1.14 拆分交付检查并确保类别来自获准版本
  - Scope: src/modeling/tasks/delivery-gate.ts、src/modeling/tasks/delivery-gate-*.ts、tests/unit/js/modeling/delivery-gate.test.ts
  - Out: 不改旧 gate_deliver、投影／读接口、签发方、密码实现、已批准规则数据、生成物、门禁或任意豁免清单，不扩大通过条件
  - Verify: 新行为先提交失败测试，再实现。node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/delivery-gate.test.ts tests/unit/js/modeling/tasks-projection.test.ts tests/unit/js/modeling/evaluation-ledger-bridge.test.ts、npm run typecheck、node scripts/check-structure.mjs 与 node scripts/check-function-budget.mjs 均退出 0。保留现有公开导出，批准以外的分类、替换规则或伪造干净判定不能通过，已批准证据正例及高风险披露回归。新增模块每份不超过 600 行，移除本组逐段 prettier-ignore，Prettier、ESLint 通过

- [ ] 1.15 在真实内核中按已批准确定性规则产生标准评估证据
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/assess.py、blender/python/dsh_blender_runtime/modeling/evaluation/assessment_*.py、tests/unit/python/test_modeling_assessment.py、tests/integration/blender/modeling/eval_assessment.py
  - Out: 不更改已批准规则、分类或其它知识正文，不推断用途、调整阈值、臆造授权或自动清除 finding，不改分派、Host、Gateway、生成物或任何模型可见动作
  - Verify: 先提交失败测试再实现。npm run test:python -- tests/unit/python/test_modeling_assessment.py tests/unit/python/test_modeling_rulepacks.py tests/unit/python/test_modeling_exceptions.py 与 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_assessment.py 均退出 0。核对真实封闭立方体、开放展示布片、明示打印要求的开放体、面朝向错误、空输出、全退化、非有限坐标、求值失败与未覆盖域，保持原始观察、规则／提取器版本、修订、覆盖缺口与 6.9 证据一致。实际修改后旧摘要失效。未覆盖、未知或不可信结果不得显示干净通过

- [ ] 1.16 修正 Web 面板和跨端协议的根文件重复归属
  - Scope: tsconfig.json、tsconfig.web.json、tests/contract/modeling/view-surfaces.test.ts
  - Out: 不修改布局检查器、脚本、依赖、TypeScript 严格选项、客户端构建内容或授权行为，不放宽任何服务端误包、六工具和装配测试，不用白名单排除源码
  - Verify: 先复现 node scripts/check-tsconfig-layout.mjs 的五处重复并提交失败回归，再调整工程归属。node scripts/check-tsconfig-layout.mjs、npm run typecheck、npm run build、node scripts/build-client.mjs --check、node node_modules/vitest/vitest.mjs run tests/contract/modeling/view-surfaces.test.ts tests/unit/js/modeling/web-task-view.test.ts 均退出 0。核对协议在 Host 根工程，面板仅在 Web 根工程，Web 真实编译依赖与生产 source map 包含纯协议和面板四个模块，禁止服务端实现和数据库进入客户端

- [ ] 1.17 把真实编译依赖和客户端构建映射的核对放到集成层
  - Scope: tests/integration/js/modeling/view-bundle-ownership.test.ts、tests/contract/modeling/view-surfaces.test.ts
  - Out: 不改变生产代码、tsconfig、分层守卫、构建产物、六工具及其它公开断言，不在契约层读取源映射或手写实现
  - Verify: 1.16 的契约测试读取 lib/client.js.map 时 node scripts/checks/test-layers.mjs --check 已经失败。迁移后该命令退出 0；node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/view-bundle-ownership.test.ts tests/contract/modeling/view-surfaces.test.ts tests/unit/js/modeling/web-task-view.test.ts 退出 0，实际 TypeScript Web 程序与 esbuild source map 均有纯契约和全部四个面板模块，没有服务端模块或 SQLite

- [ ] 1.18 在真实 Cordis 环境逐项核对新增的只读状态发现与现有权限通道
  - Scope: tests/integration/js/web-cordis-rpc.test.ts
  - Out: 不改生产代码、权限、默认开关或客户端通道，不删旧虚拟 GUI 调用参数、次数、返回与卸载断言，不忽略多余请求
  - Verify: 全量集成测试已实测在 web-cordis-rpc.test.ts 因新增只读 status 请求失败。更新为精确断言所有调用及顺序，原虚拟 GUI 请求不变，建模只允许一次无数据的状态发现、无效能力回应不挂载标签，不得查询任务；卸载后 signal 中断且旧通道解绑。node node_modules/vitest/vitest.mjs run tests/integration/js/web-cordis-rpc.test.ts tests/unit/js/modeling/web-task-view.test.ts tests/contract/modeling/view-surfaces.test.ts 退出 0

- [ ] 1.19 将 5.10 已声明的几何节点动作接到受信调用、写前保护与失败恢复
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/{actions,action_inputs,action_results,guard,checkpoint_graph,__init__}.py、blender/python/dsh_blender_runtime/modeling/actions/{dispatch,guarded_write}.py、blender/python/dsh_blender_runtime/modeling/{intents,writesets,checkpoint,recovery}.py、src/modeling/rollout.ts、src/modeling/operators/{kernel-transport,adapters,registry,receipt,graph-readiness,graph-projection}.ts、src/contracts/{modeling-op,modeling-op-branches}.ts、tests/unit/python/test_modeling_gn_{actions,guard}.py、tests/integration/blender/modeling/gn_{actions,guard}.py、tests/integration/js/modeling/gn-kernel-transport.test.ts
  - Out: 不新增工具、路由、第二份权威声明或无保护写入口，不复用模型自报身份，不放宽旧九项验证，不让缺模块的动作可见，不用全场景回滚，不改主任务验收或生成物
  - Verify: npm run test:python -- tests/unit/python/test_modeling_gn_actions.py tests/unit/python/test_modeling_gn_guard.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_actions.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_guard.py、node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/gn-kernel-transport.test.ts 退出 0。关闭与缺失实现维持原面，开启后读写按声明分流，拒绝过期引用、越权和隐式共享，局部异常得到安全补偿或明确待恢复。正式 PTC 仍由 5.10 独立验收。

- [ ] 1.20 向建模参数位置错误的调用提供可执行提示并保持闭合回执
  - Scope: src/tools/op/{execute,present}.ts、tests/integration/js/modeling/modeling-args-guidance.test.ts
  - Out: 不改变旧工具、原有错误码、输出 schema 或合法参数，不回显用户载荷，不将 args 自动提升，不修改既有契约断言
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/modeling-args-guidance.test.ts tests/contract/modeling/operators-contract.test.ts 退出 0。已启用动作省略或错放 modeling 时模型看到顶层修正方法，结构回执合法，无业务写入、无 Gateway 调用。

- [ ] 1.21 对照已合入资产库的 dev 生成基线并验证历史调用完整性
  - Scope: tests/contract/modeling/contract-generation.test.ts、tests/fixtures/modeling/contract-generation.json、tests/unit/python/test_modeling_inventory.py
  - Out: 不修改资产库、旧算子清单、旧基线摘要、生产代码或生成器，不以派生实现表替代完整目录
  - Verify: node node_modules/vitest/vitest.mjs run tests/contract/modeling/contract-generation.test.ts tests/contract/modeling/python-boundary.test.ts 与 npm run test:python -- tests/unit/python/test_modeling_inventory.py 退出 0。核对 58e9719 的 23 件产物，去掉私有域后逐文件摘要与上游一致，私有域只影响 Python registry，历史目录无删除，增量正好是 Vision 一项和资产六项。

- [ ] 1.22 对照首批声明与新增图动作的并集，独立校验安装、公开模块及旧分片可见性
  - Scope: tests/contract/modeling/{contract-freeze,first-ops-surface,kernel-binding,python-boundary,contract-generation}.test.ts、tests/fixtures/modeling/contract-generation.json、tests/unit/python/test_modeling_{boundary,kernel_dispatch}.py、tests/integration/js/modeling/{kernel-transport,kernel-ptc-smoke,kernel-authorization,kernel-supervised}.test.ts、tests/unit/js/modeling/rollout.test.ts、docs/modeling/interface-freeze-v1.md
  - Out: 不改原始签名样例、不可变历史清单或应用代码，不缩减原 17 项逐字段校验，不把新声明当作实际已启用的处理器。声明与派生工具仍由主任务 5.10、4.0 分别维护。
  - Verify: npm run test:contract 与 npm run test:python -- tests/unit/python/test_modeling_boundary.py tests/unit/python/test_modeling_kernel_dispatch.py 退出 0。node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/kernel-transport.test.ts tests/integration/js/modeling/kernel-ptc-smoke.test.ts tests/unit/js/modeling/rollout.test.ts 退出 0。未开 5.10 的旧面完整，新增声明、读写、错误、实际可见集合与权威投影逐项一致，资产模块登记且原 43 项仍在。

- [ ] 1.23 让建模任务与只读投影用同一受信作用域查找评估证据
  - Scope: src/modeling/tasks/{evaluation-provider-resolver,invoker-bridge}.ts、src/modeling/web/host-read-transport{,-state}.ts、tests/integration/js/modeling/evaluation-host-wiring.test.ts、tests/unit/js/modeling/evaluation-provider-resolver.test.ts、tests/contract/modeling/rollout-contract.test.ts、eslint.config.mjs
  - Out: 不扩充模型身份、UI 权限或自动签发批准，不从账本回填信任，不复制规则摘要，不把 Host 缓存的最后一次观察当实时资源，不把作用域测试冒充正式安装联合验收。生产评估与组合根独立接入。开关仍归 rollout 模块。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/evaluation-provider-resolver.test.ts tests/integration/js/modeling/evaluation-host-wiring.test.ts tests/integration/js/modeling/tasks-invoker.test.ts tests/contract/modeling/rollout-contract.test.ts 退出 0。按 profile 与根隔离，缺源或来源失效拒绝，写与读可重查同一作用域，过期后禁止父完成，历史与同名外部会话不能伪造存档，既有选择器键与新增开关均逐项验证。

- [ ] 1.24 以正式只读内核动作产出绑定任务版本的评估观察与判定
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/action.py、blender/python/dsh_blender_runtime/modeling/actions/dispatch.py、tests/unit/python/test_modeling_evaluation_action.py、tests/integration/blender/modeling/evaluation_action.py、contracts/source/modeling.json、tests/contract/modeling/evaluation-surface.test.ts。跨语言声明对照沿用 1.22 的全部测试与冻结说明路径，仅限这一个动作的增量。仅集成 owner 用 4.0 唯一生成器更新 shared/protocol/{tool-surface,op-policy}.generated.ts、runtime/catalog/data.generated.ts、contracts/derived/counts.json、blender/python/dsh_blender_runtime/generated/registry.py。
  - Out: 不新增工具，不让模型提供结论、规则、授权、角色或修订来源，不把局部采样当最终验收，不修改评估规则、历史审批或校准值
  - Verify: npm run test:python -- tests/unit/python/test_modeling_evaluation_action.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/evaluation_action.py、node scripts/gen.mjs --check、node node_modules/vitest/vitest.mjs run tests/contract/modeling/evaluation-surface.test.ts 退出 0。真实对象的几何证据、规则、用途、覆盖和修订相符，缺资源或伪造字段拒绝，修改后不能沿用旧观察。

- [ ] 1.25 绑定获权内核评估与当前资源再核验
  - Scope: src/plugin.ts、src/modeling/rollout.ts、src/modeling/operators/{adapters,kernel-transport}.ts、src/modeling/tasks/{evaluation-runtime,evaluation-refresh}.ts、tests/integration/js/modeling/evidence-reopen-e2e.test.ts、tests/unit/js/modeling/evaluation-runtime.test.ts、tests/contract/modeling/rollout-contract.test.ts、tests/unit/js/modeling/rollout.test.ts、eslint.config.mjs
  - Out: 不默认启用，不从模型请求或 SQLite 恢复信任，不转交用户凭据，不要求旧 H 账本调用建立 Blender 会话，不把无实时来源的 UI 标为新鲜，不以本地测试代替 9.2 双端验收
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/evaluation-runtime.test.ts tests/integration/js/modeling/evidence-reopen-e2e.test.ts tests/contract/modeling/rollout-contract.test.ts 退出 0。仅开启并具有可信绑定的调用能登记，重新观测后旧修订或缺来源阻断，跨根隔离，关闭时保持旧路径，实际双端状态另记。

- [ ] 1.26 将 8.3 可恢复的长方体创建接入受监督写路径，独立核对新建资源回执
  - Scope: src/modeling/rollout.ts、src/modeling/operators/{registry,invoker,receipt,adapters,kernel-transport}.ts、src/contracts/{modeling-op,modeling-op-branches}.ts、blender/python/dsh_blender_runtime/modeling/actions/{dispatch,create_primitive}.py、blender/python/dsh_blender_runtime/modeling/immediate/{primitives,common}.py、tests/integration/blender/modeling/immediate_geometry_family.py、tests/unit/python/test_modeling_primitive_dispatch.py、tests/integration/js/modeling/{primitive-transport,gn-kernel-transport,kernel-transport,kernel-ptc-smoke}.test.ts、tests/unit/js/modeling/{rollout,operators-core}.test.ts、tests/contract/modeling/{rollout-contract,primitive-surface,contract-freeze,first-ops-surface,kernel-binding,python-boundary}.test.ts、tests/unit/python/test_modeling_{kernel_dispatch,boundary}.py、tests/fixtures/modeling/contract-generation.json、docs/modeling/interface-freeze-v1.md、eslint.config.mjs。8.3 的 contracts/source/modeling.json 与 4.0 唯一生成器派生的 1.24 同组产物仅由集成 owner 更新。
  - Out: 禁止无会话创建、模型传入所有者、目标或执行权；禁止放开未支持的立即动作、弱化已有写入的目标约束或在失败时删除无关资源。不改旧 join，不声明替代动作已获退役批准。
  - Verify: node scripts/gen.mjs --check、npm run test:python -- tests/unit/python/test_modeling_primitive_dispatch.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/immediate_geometry_family.py、node node_modules/vitest/vitest.mjs run tests/contract/modeling/primitive-surface.test.ts tests/integration/js/modeling/primitive-transport.test.ts tests/unit/js/modeling/operators-core.test.ts 退出 0。旧开关未开启时不暴露，独占权创建得到两个新引用、真实尺寸及求值证据，越权、缺依赖、伪造回执和异常恢复均不声称成功。

- [ ] 1.27 由唯一生成器扩展增量声明、纯计算分类与嵌套参数
  - Scope: contracts/source/modeling.json、scripts/gen/{modeling,modeling-schema,python-registry}.mjs、scripts/gen.mjs、scripts/gen/** 中建模投影、tests/fixtures/modeling/contract-generation.json、tests/contract/modeling/{migration-surface,contract-generation,contract-freeze,first-ops-surface,kernel-binding,python-boundary}.test.ts、docs/modeling/interface-freeze-v1.md、tests/unit/python/test_modeling_{kernel_dispatch,boundary}.py、4.0 生成的 shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**、blender/python/dsh_blender_runtime/generated/registry.py
  - Out: 不手改生成物，不移除既有签名和历史基线，不开放任意代码、写权字段或额外顶层工具。各能力的声明归主任务 8.2–8.7，生成链仍归 4.0。
  - Verify: node scripts/gen.mjs --check、node node_modules/vitest/vitest.mjs run tests/contract/modeling/migration-surface.test.ts tests/contract/modeling/contract-generation.test.ts tests/contract/modeling/contract-freeze.test.ts tests/contract/modeling/first-ops-surface.test.ts tests/contract/modeling/kernel-binding.test.ts tests/contract/modeling/python-boundary.test.ts 退出 0。首批 30 项逐项保持，新声明和 Python 分派无遗漏，计算通道无写操作。

- [ ] 1.28 绑定场景内核、真实算法与受保护恢复
  - Scope: blender/python/dsh_blender_runtime/modeling/actions/{dispatch,migration,protected_effects,protected_immediate,protected_join,protected_adapters}.py、modeling/{writesets,intents,checkpoint,recovery,modifier_stack}.py、modeling/{effects,immediate,adapters}/**、blender/python/dsh_blender_runtime/{__init__,modeling_providers}.py、blender/python/dsh_blender_runtime/kernel/{boot,dispatch}.py 的可信装配、runtime/core/dispatcher/modeling.ts 的装配、tests/integration/blender/modeling/{modifier_family_live,immediate_geometry_family,join_world_space,mesh_fix_adapters,sculpt_adapters,migrated_dispatch,migrated_effects,migrated_geometry,migrated_adapters}.py、tests/unit/python/test_modeling_{migrated_dispatch,migrated_effects,migrated_geometry,migrated_adapters,mesh_fix_contract,sculpt_contract,modifier_effects}.py
  - Out: 不新增公开 Python 地址，不让原生算法绕过授权或从模型输入取得回调，不允许无补偿的破坏性成功，不丢失共享资源及世界变换。
  - Verify: npm run test:python -- tests/unit/python/test_modeling_migrated_dispatch.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/migrated_dispatch.py 与分别运行 migrated_effects.py、migrated_geometry.py、migrated_adapters.py 退出 0，未授权、过期及异常场景与真实求值都可复核。

- [ ] 1.29 无 Blender 的纯计算公式与受限宿主入口
  - Scope: blender/python/dsh_blender_runtime/{pure_modeling,geometry/shapegen,geometry/surface/{__init__,common,build,objects,api,validate},modeling/adapters/{surface,shape}}.py、src/modeling/operators/{pure-transport,pure-projection}.ts、src/host/{process-start,modeling-compute}.ts、tests/unit/python/test_modeling_pure_adapters.py、tests/integration/python/test_modeling_pure_worker.py、tests/integration/js/modeling/pure-transport.test.ts、scripts/check-process-boundary.mjs 中模块所有权描述
  - Out: 不重写公式、不模拟 bpy、不启动 Blender 或访问场景，不允许任意脚本、路径和可执行文件，不改其他进程的安全限制或增加豁免。
  - Verify: npm run test:python -- tests/unit/python/test_modeling_pure_adapters.py tests/integration/python/test_modeling_pure_worker.py、node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/pure-transport.test.ts 退出 0，真实无 bpy 进程数值与旧公式一致，缺依赖、畸形输入、非准入动作拒绝，调用不需要会话或 Gateway。

- [ ] 1.30 接通各分片选择、安装检查、SDK 输入、可信调用与特种回执
  - Scope: src/plugin.ts、src/modeling/rollout.ts、src/modeling/operators/{adapters,registry,invoker,receipt,types,descriptors,kernel-transport,migration-readiness,migration-projection,migration-receipt,migration-schema,migration-input}.ts、src/contracts/{modeling-op,modeling-op-branches,modeling-migration,modeling-schemas}.ts、src/tools/op/{index,execute,present,schema}.ts、eslint.config.mjs、tests/unit/js/modeling/{rollout,operators-core,operators-adapters,migration-receipt}.test.ts、tests/contract/modeling/{rollout-contract,operators-contract}.test.ts、tests/integration/js/modeling/{migration-transport,migration-sdk,gn-kernel-transport,kernel-transport,kernel-ptc-smoke,primitive-transport,kernel-supervised,kernel-authorization}.test.ts
  - Out: 不把输入当成调用权限、不扩大旧分片、无真实实现不开放；不触及 Vision、Tripo 和资产库，保持六工具。新增分片默认关闭。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/migration-transport.test.ts tests/integration/js/modeling/migration-sdk.test.ts tests/unit/js/modeling/migration-receipt.test.ts tests/contract/modeling/rollout-contract.test.ts 与 npm run typecheck 退出 0。旧面独立启用，所有新动作均可用真实 SDK 合法表达，非法混入及无权调用拒绝。

- [ ] 1.31 把真实质量档案与最终交付门、只读投影绑定
  - Scope: src/modeling/tasks/{evaluation-runtime,evaluation-refresh,evaluation-provider-resolver,evaluation-evidence,evaluation-delivery,delivery-provider,delivery-gate,read-api,projection,invoker-bridge,actions}.ts、src/modeling/tasks/delivery-gate-*.ts、src/modeling/web/host-read-transport{,-state,-projection,-contract}.ts、blender/python/dsh_blender_runtime/modeling/evaluation/{action,evidence}.py、tests/unit/js/modeling/{evaluation-runtime,evaluation-delivery}.test.ts、tests/integration/js/modeling/{evaluation-host-wiring,evidence-reopen-e2e,delivery-runtime}.test.ts、tests/integration/blender/modeling/evaluation_action.py、docs/modeling/evaluation-guide.md
  - Out: 不以旧缓存授予通过、不伪造人工决定、不调低覆盖要求、不向只读 UI 注入执行权，不发布未批准规则。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/evaluation-delivery.test.ts tests/integration/js/modeling/delivery-runtime.test.ts 及 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/evaluation_action.py 退出 0。正常完整证据可判定，缺来源、旧版本、跨根、失效、未覆盖与真实异常均保守阻断。

- [ ] 1.32 按实际可用能力生成目录与指南，联通首方配方
  - Scope: src/tools/op/{index,execute,present,schema}.ts、src/modeling/operators/{discovery,descriptors}.ts、src/contracts/modeling-discovery.ts、blender/python/dsh_blender_runtime/modeling/recipes/**、blender/python/dsh_blender_runtime/geometry/{geo,shapegen}.py、blender/python/dsh_blender_runtime/geometry/blockout/**、blender/python/dsh_blender_runtime/workflow/** 的建模调用方、tests/contract/modeling/catalog-usability.test.ts、tests/integration/js/modeling/catalog-discovery.test.ts、tests/integration/blender/modeling/{first_party_recipes,catalog_help_smoke,legacy_geometry_semantics}.py、tests/unit/python/test_modeling_no_private_bypass.py、docs/modeling/{kernel-guide,user-guide,architecture,operator-migration}.md、skills/blender-modeling/references/**、CHANGELOG.md
  - Out: 不改动画、视觉或资产库，不借清理删除互补能力，不把未获开发者审核的知识正文标成已批准，不移除历史黄金数据。
  - Verify: node node_modules/vitest/vitest.mjs run tests/contract/modeling/catalog-usability.test.ts tests/integration/js/modeling/catalog-discovery.test.ts、npm run test:python -- tests/unit/python/test_modeling_no_private_bypass.py、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/first_party_recipes.py 与 catalog_help_smoke.py 分别退出 0；真实目录按启用状态发现，配方有明确写入范围，无隐式全栈固化。

- [ ] 1.33 保留原有的逐项对照与授权记录，增加迁移候选审计
  - Scope: docs/modeling/operator-{retirement-audit,retirement-ledger,migration}.md、tests/fixtures/modeling/operator-retirement.json、tests/unit/python/test_modeling_migration_ledger.py、tests/contract/modeling/retired-wave1.test.ts、tests/integration/blender/modeling/retired_names_runtime.py、scripts/modeling-migration-audit.mjs
  - Out: 不授予审批、不越权删除旧名、不伪造延期或用户验收，不隐式激活替代项。
  - Verify: npm run test:python -- tests/unit/python/test_modeling_migration_ledger.py、node scripts/modeling-migration-audit.mjs --check 和 node node_modules/vitest/vitest.mjs run tests/contract/modeling/retired-wave1.test.ts 退出 0；原清单逐项对应，未具备退役条件的名称逐项保留理由，审批为空时退役集合为空。

- [ ] 1.34 登记无场景执行器、可信算法装配及真实模块版本变化
  - Scope: pyproject.toml、tests/integration/python/test_python_layers.py、config/py-versions.json（仅通过 node scripts/gen-py-versions.mjs）、tests/integration/python/test_runtime_layout.py、测试中的既有 Python 模块版本映射
  - Out: 不扩大 exhaustive_ignores、不允许建模反向导入应用域、不添加豁免、不变更公开模块目录、不手改模块摘要。
  - Verify: npm run check:python-imports、node scripts/gen-py-versions.mjs --check、npm run test:python -- tests/integration/python/test_python_layers.py 均退出 0。顶层装配允许依赖实现层，各应用域依然相互隔离，原有公开名不变。

- [ ] 1.35 在现有首方计划名的真实调用边界启用受保护配方
  - Scope: src/modeling/operators/{recipe-transport,kernel-transport,discovery}.ts、src/modeling/rollout.ts、src/tools/op/{execute,plan}.ts、src/plugin.ts、runtime/core/dispatcher/{modeling,recipe}.ts、runtime/http/routes/act.ts、blender/python/dsh_blender_runtime/modeling/recipes/{__init__,common,entry}.py、blender/python/dsh_blender_runtime/geometry/blockout/ops.py、blender/python/dsh_blender_runtime/workflow/{pipeline,plan}.py、tests/integration/js/modeling/recipe-transport.test.ts、tests/integration/blender/modeling/recipe_entry.py、tests/contract/modeling/rollout-contract.test.ts、tests/unit/js/modeling/rollout.test.ts、eslint.config.mjs
  - Out: 不让旧计划字段绕开现有授权，不从模型输入构造调用者，不增加工具或公开 Python 地址，不改未启用的旧计划，不降低其它动作的写入或证据要求。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/recipe-transport.test.ts 和 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/recipe_entry.py 退出 0；实走签发、独占、真实 API、scope 清理、拒绝无授权、断连与未知结果，不把未接线内部函数记作成功。

- [ ] 1.36 对照正式内核回执与宿主解析器，核实安装态发现及交付权限
  - Scope: tests/integration/blender/modeling/migrated_dispatch.py、tests/integration/js/modeling/{migration-roundtrip,catalog-discovery,pure-transport,migration-transport,delivery-runtime}.test.ts、tests/unit/python/test_modeling_primitive_dispatch.py、tests/contract/modeling/{python-boundary,kernel-binding,contract-generation,catalog-usability}.test.ts、src/modeling/operators/{migration-input,migration-receipt,migration-readiness,discovery}.ts、src/modeling/tasks/{evaluation-runtime,delivery-provider}.ts、src/plugin.ts、docs/modeling/evaluation-guide.md、scripts/modeling-probes/migration-roundtrip.mjs
  - Out: 不用桩替代真实 Blender 输出，不假借旧会话重验，不允许旧缓存直接放行，未安装的能力保持关闭，不修改角色、审批和旧测试范围。
  - Verify: node scripts/modeling-probes/migration-roundtrip.mjs、node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/migration-roundtrip.test.ts tests/integration/js/modeling/delivery-runtime.test.ts tests/integration/js/modeling/catalog-discovery.test.ts 退出 0。实际输入能走唯一路径、实际回执能被正式解析、篡改会被拒绝，未确认状态不作为有效交付。

- [ ] 1.37 在现有只读任务侧栏呈现交付判定和可核验的阻断原因
  - Scope: src/modeling/web/view/{component,state}.ts、tests/unit/js/modeling/web-task-view.test.ts、tests/integration/js/modeling/tasks-host-view.test.ts、docs/modeling/tasks-guide.md
  - Out: 不引入可写 UI，不从状态反推授权，不以缓存冒充当前放行，不显示未经筛选的服务端字段，不改变旧协议版本或生成物归属。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/web-task-view.test.ts tests/integration/js/modeling/tasks-host-view.test.ts 退出 0；同一只读客户端显示阻断原因和验收状态，离线时不能以历史快照宣称当前可交付，未携带该字段的旧快照仍安全渲染。

- [ ] 1.38 按职责抽出 Host 输入快照、恢复证据及注册表校验，满足标准格式和文件预算
  - Scope: src/modeling/operators/{invoker,invoker-snapshot,receipt,receipt-recovery,registry,registry-facts}.ts、tests/unit/js/modeling/operators-core.test.ts
  - Out: 不改授权、动作、有效输入输出和补偿规则，不引入忽略项或调整预算，不改生成器或冻结证据。
  - Verify: node node_modules/prettier/bin/prettier.cjs --check 'src/modeling/operators/*.ts'、node scripts/check-structure.mjs、node scripts/check-function-budget.mjs、node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/operators-core.test.ts tests/unit/js/modeling/operators-adapters.test.ts tests/unit/js/modeling/migration-receipt.test.ts 退出 0；快照安全、身份守卫、未知写入与补偿判定保持相同。

- [ ] 1.39 对照首方真实回执和绑定输入，拒绝无依据的成功或未写入声明
  - Scope: blender/python/dsh_blender_runtime/modeling/recipes/{entry,common,blockout,plan_build,revolve}.py、src/modeling/operators/{recipe-transport,recipe-receipt}.ts、tests/integration/js/modeling/recipe-transport.test.ts、tests/integration/blender/modeling/recipe_entry.py、tests/unit/python/test_modeling_no_private_bypass.py
  - Out: 不放宽现有断言，不改变未启用的旧调用，不增授权来源，不用猜测的字段当作真实写入或恢复证据。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/recipe-transport.test.ts、node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/recipe_entry.py、npm run test:python -- tests/unit/python/test_modeling_no_private_bypass.py 均退出 0。真实写入和只读预览分别可核验；跨操作、字段残缺、执行结果不明均不能报成功或冒充写前拒绝。

- [ ] 1.40 验证六工具生产装配、目录分组与首方配方开关缺件时的行为
  - Scope: src/plugin.ts、src/modeling/operators/discovery.ts、src/tools/op/{index,execute}.ts、src/contracts/modeling-discovery.ts、tests/integration/js/modeling/{catalog-discovery,kernel-transport}.test.ts、tests/contract/modeling/catalog-usability.test.ts、docs/modeling/{user-guide,operator-migration}.md
  - Out: 不新设工具、回调或权限，不改关闭时旧目录和旧签名，不让装配缺件降级为旧写路径，不把测试替身当作正式用户回放。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/catalog-discovery.test.ts tests/integration/js/modeling/kernel-transport.test.ts tests/contract/modeling/catalog-usability.test.ts 退出 0；两端通过实际 plugin.apply 发现注册且在用的能力，计算单独可用，配方在受控路径转发，撤销与缺件均拒绝写入。

- [ ] 1.41 同步既有跨语言治理测试与 1.34 的精确五层声明
  - Scope: tests/integration/js/contract/boundary-governance.test.ts、tests/integration/python/test_python_layers.py、docs/modeling/architecture.md
  - Out: 不放宽 1.1 的原四层相对顺序和五个应用域之间的隔离，不新增地址、豁免或忽略项，不改生产源码及属性通道。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/contract/boundary-governance.test.ts tests/contract/modeling/python-boundary.test.ts、npm run test:python -- tests/integration/python/test_python_layers.py 及 node scripts/check-python-imports.mjs 退出 0。只有固定 pure_modeling 装配程序可居原四层上方，三个契约继续整体执行。

- [ ] 1.42 按本次实际注册补齐模型可见的目录指路与受保护配方说明
  - Scope: src/tools/op/{index,execute,schema}.ts、src/contracts/modeling-discovery.ts、tests/integration/js/modeling/{catalog-discovery,kernel-transport}.test.ts、docs/modeling/operator-retirement-ledger.md
  - Out: 不改旧注册工具和无参帮助，不公开未签发的能力，不改已经批准的知识正文或迁移批准记录，不以说明替代授权。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/catalog-discovery.test.ts tests/integration/js/modeling/kernel-transport.test.ts tests/integration/js/modeling/op-activation.test.ts、node scripts/check-modeling-knowledge.mjs 退出 0。启用后可直接发现目录查询及分层参数，配方的预览与清理约束清晰，关闭时原工具描述不变。

- [ ] 1.43 同步架构文档新增建模章节后失效的扩展版本定位测试
  - Scope: tests/integration/js/contract/release-consistency.test.ts
  - Out: 不修改实际版本、文档或发布检查器，不删除任何原始文档或反例，不新增跳过、重试、排除或白名单。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/contract/release-consistency.test.ts 和 node scripts/checks/release-consistency.mjs 退出 0。原有 8 个上下文逐个唯一命中，单项版本被改成 2.1.0 后仍逐个失败，段落平移时仍检查原句。

- [ ] 1.44 消除迁移后仍声称基体不可用的用户和开发说明，恢复原有文档预算
  - Scope: AGENTS.md、tests/README.md、docs/architecture.md、README.md、docs/zh/README.md、docs/操作教程.md、CHANGELOG.md、tests/unit/js/contract/agents-doc.test.ts
  - Out: 仅同步建模和既有文档预算，不改安装动作、版本、资产库、DNN、已批准知识正文和生成的计数块；不放宽现有预算、版本断言、路由与权限约束。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/contract/agents-doc.test.ts tests/integration/js/contract/release-consistency.test.ts、node scripts/check-doc-paths.mjs --enforce、node scripts/gen.mjs --check 退出 0。中英文声明区分任务、真实场景与仅计算三类动作，真实运行证据与正式宿主验收分列，AGENTS 正文不超过 120 行、测试指南不超过 140 行。

- [ ] 1.45 保留受监督建模的整条回执，避免真实倒角评估被诊断日志截断
  - Scope: runtime/http/routes/{plan,act}.ts、runtime/core/engine/index.ts、runtime/core/engine-api/act.ts、runtime/kernel/python-source.ts、blender/python/dsh_blender_runtime/kernel/act.py、tests/integration/js/modeling/kernel-gateway.test.ts、tests/unit/js/kernel-source-characterization.test.ts、tests/unit/python/test_modeling_act_output.py
  - Out: 不改公开工具、请求格式、权限、调用者、固定分派指令或普通 Python 的尾部输出上限。禁止从用户代码、请求值或 stdout 标记推断受监督模式。禁止截去超额回执的前缀后继续当作成功，不重新执行已提交的写入。
  - Verify: python -m pytest -q tests/unit/python/test_modeling_act_output.py、node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/kernel-gateway.test.ts tests/unit/js/kernel-source-characterization.test.ts tests/unit/js/py-file-mode.test.ts 和 npm run typecheck 均退出 0。仅受监督读写分支可整条保留至 1 MiB 的 UTF-8 输出，超过限额失败关闭。先提交红例，内核源码摘要由 1.46 单独生成后完成复验。使用 9.2 的双端隔离流程复测实际产生额外面的倒角，按端记录结果。

- [ ] 1.46 刷新 1.45 变动的内核源码摘要
  - Scope: shared/protocol/boot.generated.ts
  - Out: 只经既有生成器同步 act.py 的摘要，不改生成器、boot.py 摘要、协议版本或任何已批准证据。
  - Verify: node scripts/gen.mjs 后仅该文件的 act 摘要发生变化，node scripts/gen.mjs --check 与 node node_modules/vitest/vitest.mjs run tests/unit/js/kernel-source-characterization.test.ts 退出 0。

- [ ] 1.47 逐件验证受监督输出修复与历史资产库基线的唯一生成差异
  - Scope: tests/contract/modeling/contract-generation.test.ts、tests/fixtures/modeling/contract-generation.json
  - Out: 保留全部历史基准、23 件清单与原资产库检查。不得排除启动清单、通过改写旧摘要消除失败、使用动态期望值或放宽私有域仅影响注册表的约束。
  - Verify: node node_modules/vitest/vitest.mjs run tests/contract/modeling/contract-generation.test.ts tests/contract/modeling/python-boundary.test.ts 与 node scripts/gen.mjs --check 退出 0。两种空集均核对新全量摘要和旧全量摘要。只反向替换已逐字核准的 act 摘要两处，即可复原 58e9719 的启动清单。任一其他内容偏移仍失败。

- [ ] 1.48 为本轮受控建模试用包同步 Alpha 3 插件版本、安装指引与发布检查
  - Scope: package.json、package-lock.json、src/constants.ts、.github/workflows/release.yml、scripts/checks/workflow-coverage.mjs、tests/integration/js/contract/release-consistency.test.ts、tests/unit/js/contract/{addon-pack,docs-bilingual}.test.ts、tests/contract/modeling/kernel-binding.test.ts、tests/e2e/gui/test_qc_backend.py、README.md、AGENTS.md、llms.txt、CHANGELOG.md、MIGRATIONS.md、docs/zh/README.md、docs/{architecture,操作教程,配置参考,DSH-更新适配,部署SOP,给第三方的安装清单,AI-安装提示词,vision-custom-backend}.md、docs/modeling/{user-guide,tasks-guide,kernel-guide}.md
  - Out: 只变更插件当前版本和相应说明，不更改 DSH 宿主版本和开关、新旧功能逻辑、Bridge 版本、协议、已冻结样本或历史实测，不发布到 npm、扩展商店或 GitHub Release。自动标记块仅由原有生成器更新。
  - Verify: 先以 VERSION=3.1.0-alpha.3 执行 node scripts/checks/release-consistency.mjs，原树应因仍为 Alpha 2 失败。新版本测试先确认旧树失败再合入。同步 1.49 后，node scripts/checks/release-consistency.mjs、node scripts/gen.mjs --check、node node_modules/vitest/vitest.mjs run tests/integration/js/contract/release-consistency.test.ts tests/unit/js/contract/addon-pack.test.ts tests/unit/js/contract/docs-bilingual.test.ts tests/contract/modeling/kernel-binding.test.ts 均退出 0。插件为 3.1.0-alpha.3，扩展为 2.2.0，协议为 13。

- [ ] 1.49 根据当前生成结果更新 Alpha 3 的文档和状态响应样本，验证实装包
  - Scope: tests/fixtures/docs-generated.golden.json、tests/fixtures/route-matrix.rows.json、tests/BEHAVIOR_MATRIX.json
  - Out: 从 renderDocs 与真实路由测试输出派生，仅刷新所需版本字段，保留既有路由、计数、反例、历史建模验收与原始审批记录。不得以改文件名替代编译。
  - Verify: node scripts/check-behavior-matrix.mjs --release、node node_modules/vitest/vitest.mjs run tests/unit/js/contract/docs-generated.test.ts tests/integration/js/routes/success.test.ts、node scripts/gate.mjs、node scripts/check-win-helper.mjs --packed 均退出 0。离线安装并核对打包清单、运行时版本、Windows helper 版本及归档 SHA-256。

- [ ] 1.50 修复 Alpha 3 路由矩阵采集依赖的旧版测试替身
  - Scope: tests/integration/js/routes/{success,gate}.test.ts
  - Out: 只修复状态测试的硬编码插件版本。保留实际 HTTP 请求、全部 29 条路由和五项检查，不改产品行为和历史建模证据。
  - Verify: 将路由中返回的插件版本与运行时读取的插件版本作精确对照，先验证 Alpha 1 常量会造成失败。再从实际引擎版本来源构造替身。分别执行 node node_modules/vitest/vitest.mjs run tests/integration/js/routes/success.test.ts 和 node node_modules/vitest/vitest.mjs run tests/integration/js/routes/gate.test.ts 均退出 0，合计 145 行，状态证据为 3.1.0-alpha.3。

- [ ] 1.51 在后台作业异常退出时保留真实的失败状态
  - Scope: tests/e2e/headless-script-failure.mjs、runtime/execution/headless/**、runtime/services/jobs/executors/headless.ts、tests/unit/js/headless-*.test.ts、tests/unit/js/queued-headless-core.test.ts、tests/integration/js/modeling/headless-script-failure.test.ts
  - Out: 不接管 GUI，不吞掉异常、超时与取消，不将普通文本中的 Traceback 一律当错，不修改渲染或通用日志系统。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/headless-job-failures.test.ts tests/unit/js/headless-stages.test.ts 退出 0。真实 Blender 运行异常脚本后 wait 与 collect 终态为失败，普通脚本和已捕获异常仍可成功。

- [ ] 1.52 执行前锁定验收范围，识别事后筛选与未核准排除
  - Scope: blender/python/dsh_blender_runtime/workflow/gate/**、tests/unit/python/test_gate*.py、tests/integration/blender/modeling/gate_scope.py
  - Out: 不把通过的对象倒推为完整验收集，不将声明例外当审批，不丢弃原审计事实，不改资产库、原规则包和用户决定。
  - Verify: python -m pytest -q tests/unit/python/test_gate_scope.py 与 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gate_scope.py 退出 0。覆盖 50 件筛至 40 件、缺件、作用域变更、例外、完整复查及正常全量路径。

- [ ] 1.53 未连接 GUI 时提供只读的本地帮助与发现
  - Scope: scripts/gen-offline-help.mjs、src/contracts/{offline-help,offline-help-data}.ts、src/tools/op/{execute,plan,session-read,offline-help,offline-help-data,schema}.ts、tests/unit/js/modeling/offline-help.test.ts、tests/integration/js/modeling/offline-help.test.ts
  - Out: 不注册额外工具、op 或路由，不伪造 GUI，不放行场景读写，不改 62 项实际可见性、DNN 及资产模块。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/offline-help.test.ts 退出 0。无 GUI 仍能读可用帮助及限制。非法名称不执行，带副作用的计划不得走帮助分支。

- [ ] 1.54 对照参考、重测同一机位并独立复核未参与拟合的观察
  - Scope: blender/python/dsh_blender_runtime/render/visualreport/**、tests/unit/python/test_visualreport*.py、tests/integration/blender/modeling/visual_review.py
  - Out: 不动 DNN，不以掩膜指标充当真人评分，不用非等比或任意变形掩盖偏差，不将同一图或训练视角当成独立复核。
  - Verify: python -m pytest -q tests/unit/python/test_visualreport_review.py 与 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/visual_review.py 退出 0。检查有界配准、局部误差、不同版本的前后复测、保留视角独立证据与无效输入降级。

- [ ] 1.55 核实最终交付文件清单和校验命令的实际结果
  - Scope: blender/python/dsh_blender_runtime/export/deliver/**、tests/unit/python/test_deliver*.py、tests/integration/blender/modeling/delivery_consistency.py
  - Out: 不写调用方现有工程或清单，不将文件存在等同质量通过，不忽略校验失败、过期哈希和遗漏文件，不改变授权、导出格式和资产库。
  - Verify: python -m pytest -q tests/unit/python/test_delivery_consistency.py 与 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/delivery_consistency.py 退出 0。完整回执可核，文件消失、替换、越界或最终校验失败均不可干净通过。

- [ ] 1.56 减少后台反复轮询和重复输出，保留完整诊断的获取入口
  - Scope: src/tools/run/{execute,presenter,present,schema,summary}.ts、tests/unit/js/run-*.test.ts、tests/integration/js/modeling/job-feedback.test.ts
  - Out: submit 仍立即返回，保留 wait 超时语义、现有队列和 collect，禁止靠缓存省略写入与失败，不读取用户历史。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/run-feedback.test.ts 退出 0。一个 wait 可获取足够的终态、失败及产物摘要，大日志受限且可用 collect 明确取回，未完成的作业不误称已完成。

- [ ] 1.57 在独占的工厂空场景中按建模动作声明执行后台批次
  - Scope: blender/python/dsh_blender_runtime/modeling/actions/{batch,batch_validation,batch_results,batch_io}.py、tests/unit/python/test_modeling_batch.py、tests/integration/blender/modeling/headless_batch.py
  - Out: 不接受调用方设置身份、授权、脚本、表达式或恢复状态。只使用已声明并获准的建模分派，保持资源引用与修订校验，不触达 GUI 或原工程，不把部分写入当成功。
  - Verify: python -m pytest -q tests/unit/python/test_modeling_batch.py 与 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/headless_batch.py 退出 0。真实空场景下创建、可调效果、求值复查、固化和新文件输出均可核对，错误及越权不输出成品。

- [ ] 1.58 将受控批次连接到 blender_run 正式后台队列
  - Scope: blender/python/dsh_blender_runtime/modeling/actions/batch_entry.py、src/tools/run/{index,batch,schema,execute,presenter}.ts、src/modeling/operators/headless-batch.ts、src/tools/index.ts、src/plugin.ts、src/plugin-surfaces.ts、src/contracts/exec-context.ts、src/modeling/rollout.ts、tests/unit/js/modeling/headless-batch.test.ts、tests/integration/js/modeling/headless-batch.test.ts
  - Out: 不增加工具、op 枚举或路由，不以用户输入决定身份或绕过开关，保留旧脚本、渲染和可见 GUI 边界，不更改已批准回放协议。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/headless-batch.test.ts 退出 0。正式归档经受控调用创建工厂场景并回读对象，验证无 GUI、禁用、无身份、未知动作、脚本注入、异常、只读回执及不覆盖源文件。

- [ ] 1.59 提供 Web 与 Desktop 分端的显式试用开关与工作流诊断
  - Scope: src/modeling/{rollout,activation}.ts、src/modeling/guidance/{native-catalog,preset,host-adapter}.ts、src/tools/session/{execute,index,presenter,schema}.ts、src/tools/index.ts、src/plugin.ts、src/plugin-surfaces.ts、src/host/context.ts、src/contracts/modeling-discovery.ts、src/tools/op/{index,execute,schema}.ts、tests/unit/js/modeling/activation.test.ts、tests/integration/js/modeling/activation.test.ts
  - Out: 保持默认关闭，旧入口继续支持，不跳过未经验证的版本检查，不能由模型自启或以技能名称推断实际加载，状态不暴露隐私。原回放、知识及交付审批不变。
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/activation.test.ts tests/integration/js/modeling/activation.test.ts 退出 0。分别对两端验证未配置、错误版本、兼容技能、用户显式启用及缺件，提供无 GUI 可读的版本、实际注册、可用数量和修复提示。

- [ ] 1.60 补齐实装自检、单 Agent 复核、交付与回退说明
  - Scope: docs/modeling/{user-guide,tasks-guide,evaluation-guide,rollout-and-rollback}.md、README.md、docs/zh/README.md、docs/操作教程.md、CHANGELOG.md、src/modeling/guidance/preset.ts、scripts/modeling-probes/alpha3-acceptance.mjs、tests/integration/js/modeling/alpha3-workflow.test.ts、docs/modeling/operator-retirement-audit.md、tests/fixtures/modeling/operator-retirement.json
  - Out: 只由既有生成器同步审计引用，不改旧证据、知识正文批准、迁移结论与发布渠道，不联网、不操作用户日常配置或工程。
  - Verify: node scripts/modeling-migration-audit.mjs --check、node scripts/gen.mjs --check、node scripts/check-doc-paths.mjs --enforce、node scripts/gate.mjs 退出 0。隔离实装后以公开工具进行后台建模、异常、帮助与复查，报告实测结果及未覆盖项。

- [ ] 1.61 合流后清理过期预算登记、显式依赖和安装边界验证
  - Scope: config/function-budget-allowlist.json（仅移除 buildHeadlessScript 的过期条目）、blender/python/dsh_blender_runtime/export/deliver/{verify,consistency}.py、blender/python/dsh_blender_runtime/workflow/gate/**、blender/python/dsh_blender_runtime/render/visualreport/**、blender/python/dsh_blender_runtime/modeling/actions/batch*.py、tests/integration/blender/modeling/{visual_review,gate_scope,delivery_consistency,headless_batch}.py、tests/unit/python/test_{gate_scope,visualreport_review,delivery_consistency,modeling_batch}.py、src/modeling/operators/headless-batch.ts、src/tools/run/{execute,presenter}.ts、tests/integration/js/modeling/headless-batch.test.ts、tests/e2e/headless-script-failure.mjs
  - Out: 不增加预算白名单、静态豁免、跳过项或测试重试，不改无关日志系统与非建模能力，不改变历史证据。
  - Verify: node scripts/check-function-budget.mjs、node scripts/check-structure.mjs、node scripts/check-python-imports.mjs、npm run check:python-static、node tests/e2e/headless-script-failure.mjs 退出 0。新提交与基线相比无新增静态豁免，改动的执行路径由安装包实测。

- [ ] 1.62 同步模块版本、派生签名与离线帮助
  - Scope: blender/python/dsh_blender_runtime/{workflow/gate,render/visualreport,export/deliver}/__init__.py、config/py-versions.json、contracts/derived/ops.json、src/contracts/offline-help-data.ts
  - Out: 只按已有生成器更新变更模块的签名、版本和帮助，不改公开工具、算子集合、核心计数和历史样本。
  - Verify: node scripts/gen.mjs --check、node scripts/gen-py-versions.mjs --check、node scripts/gen-offline-help.mjs --check 退出 0，列出全部变化的签名，新增选项保留原参数。

- [ ] 1.63 精确核验本轮生成签名，同时保留旧 23 件对照
  - Scope: tests/contract/modeling/contract-generation.test.ts、tests/fixtures/modeling/contract-generation.json
  - Out: 仅增加变动签名及当前整体摘要，原 23 件完整历史摘要和原断言均保留，不忽略签名文件，不降低测试要求。
  - Verify: node node_modules/vitest/vitest.mjs run tests/contract/modeling/contract-generation.test.ts tests/contract/modeling/python-boundary.test.ts 退出 0。只回退指定的签名变动便能重算原始完整摘要，任意其他变化仍失败。

- [ ] 1.64 绑定验收、实际导出对象与最终归档清单
  - Scope: blender/python/dsh_blender_runtime/workflow/gate/**、blender/python/dsh_blender_runtime/export/deliver/**、tests/unit/python/test_{gate_scope,delivery_consistency}.py、tests/integration/blender/modeling/{gate_scope,delivery_consistency}.py
  - Out: 保留原位置参数。范围不一致和未执行不能用强制导出补齐。仅在公开 verify 增加尾部 required_files 参数，逐项只读核对用户明确列出的目录内文件，不运行外部命令，不改变导出格式和交付审批。
  - Verify: python -m pytest -q tests/unit/python/test_gate_scope.py tests/unit/python/test_delivery_consistency.py 退出 0。真实 Blender 检查范围错配不写出、正确范围可复核、任意格式非空清单的内容与大小、遗漏、同尺寸替换和越界。

- [ ] 1.65 复查像素重复和配准截边
  - Scope: blender/python/dsh_blender_runtime/render/visualreport/**、tests/unit/python/test_visualreport_review.py、tests/integration/blender/modeling/visual_review.py
  - Out: 保留原始指标、文件摘要和阈值。不允许通过平移裁掉多余前景，不将同一画面改编码后当成新证据，不改变 DNN、人工评审及历史结论。
  - Verify: python -m pytest -q tests/unit/python/test_visualreport_review.py 和 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/visual_review.py 退出 0，覆盖无损改编码和边缘前景。

- [ ] 1.66 对齐配置参考、用户操作和可用能力提示
  - Scope: docs/配置参考.md、docs/modeling/{user-guide,tasks-guide,evaluation-guide,rollout-and-rollback}.md、README.md、docs/zh/README.md、docs/操作教程.md、CHANGELOG.md、src/modeling/{activation,rollout}.ts、src/modeling/guidance/preset.ts、src/tools/run/{execute,schema}.ts、src/plugin.ts、tests/integration/js/modeling/{activation,alpha3-workflow,headless-batch}.test.ts、tests/unit/js/modeling/{activation,headless-batch}.test.ts
  - Out: 不强启试用，不把声明目标当实测版本，不调整对端配置和旧兼容预设，不动正式知识正文、主流程审批和历史回放。
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/alpha3-workflow.test.ts tests/integration/js/modeling/activation.test.ts tests/unit/js/contract/docs-bilingual.test.ts 和 node scripts/check-doc-paths.mjs --enforce 退出 0，隔离运行两端帮助和批次验收。

- [ ] 1.67 保留 dev 现有诊断与 Alpha 3 后台作业的合并结果
  - Scope: config/function-budget-allowlist.json（仅移除合并后已不超行的 buildHeadlessReceipt）、docs/modeling/operator-retirement-audit.md、tests/fixtures/modeling/operator-retirement.json
  - Out: 仅用原生成器同步合并后的来源指纹和引用。不删除已有诊断、日志和 Bridge 更新，不改审批、迁移决定、质量标准、历史样本或测试阈值，不新增豁免。
  - Verify: node scripts/check-function-budget.mjs、node scripts/modeling-migration-audit.mjs --check、node scripts/gen.mjs --check 和 node tests/e2e/headless-script-failure.mjs 均退出 0。确认远端 dev 与已验收的 Alpha 3 均为待推送提交的祖先。

## Workflow follow-up

- 原变更 `rebuild-agent-modeling-workflow` 的 4.0、4.3 任务描述保持有效；原 4.0 此次仅由集成 owner 扩展 `scripts/gen/python-registry.mjs`、`tests/contract/modeling/contract-generation.test.ts`、`tests/fixtures/modeling/contract-generation.json`，严格验证 `contracts/source/python.json` 新的 `target.internalDomains=['modeling']`，不增加旧可寻址域，单独登记生成的 `INTERNAL_DOMAINS`，保留旧基线摘要 `06ae144` 并独立复算开发后完整空集摘要，禁止删掉任何原对照，只有此次内容影响的 Python registry 变化；原 4.3 写现有范围内的 `contracts/source/python.json`、注册表和 Python 包、测试、`pyproject.toml`，仍由集成 owner 统一生成。
- 1.2 与 1.3 不依赖 Python 域，可与 1.1 分树并行；每个工作树内串行、一任务一提交，不设全局串行限制；1.3 依赖 3.8 就绪且仅抽取同一纯路径函数统一 read-api.ts。
- 1.1 先提交预期失败，最终复验以原 4.3 的精确 `Verify:` 通过为前置；1.4 的前置是原 4.1、4.2、3.6、3.7 的精确 `Verify:` 通过，不以勾选状态作为前置；1.5 在原 4.3 四层声明落地后仅改 `tests/integration/python/test_python_layers.py` 同步精确四层并补强 `modeling` 不得反向引用应用域，不修改生产、放宽断言或新增豁免。
- 1.6 与 1.7 为独立任务，可在不同工作树并行；1.8 必须等 1.4、1.6、1.7 完成，原 4.10 再做端到端；1.6–1.8 保持原 H 旧路径，不新增路由、秘密、不安全特殊头、全局旗标或放宽既有 Gate，不改生成物或勾选任务。
- 1.9 为 1.8 的 Host↔Gateway 受信通道前置，须先于 1.8 完成；仅改 1.9 Scope 声明文件，复用现有受监督 child IPC 一次性凭据，不新增公开路由、工具、长效密钥、秘密头或全局旗标；真实集成测试只用本地回环与真实临时 child IPC，不把 mock 凭据或夹具当真实双端／真实 Blender 证据，不修改原主变更任务或勾选任务。
- 若原变更 Scope 或接口与本变更冲突，停下报告任务 id 与冲突路径，不擅自扩大 Scope。
