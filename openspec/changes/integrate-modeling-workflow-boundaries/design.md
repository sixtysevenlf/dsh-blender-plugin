# Design — 建模工作流边界前置的最小契约

## Context

主变更 `rebuild-agent-modeling-workflow` 已具备 2.0 的 `ModelingRollout` 矩阵、4.1／4.2 的算子注册与回执壳、3.6／3.7 的账本动作与受信调用桥（见 `bind-modeling-op-surface`），但原 4.3 尚未通过：`tests/integration/python/test_runtime_layout.py` 断言运行时包目录精确等于 7 个公开域加 `generated`、`registry.DOMAINS` 精确为 7 个公开域、`MODULES` 为 43；`tests/integration/js/contract/boundary-governance.test.ts` 断言 import-linter 的 runtime layers 精确为三层且总共 3 个契约。原 4.3 一旦新增内部 `modeling` 域与四层声明，这两个旧治理测试就会失败。另外，`src/modeling/rollout.ts` 尚无 3.8／3.9／3.10 与 SDK 用户侧 4.9／4.10／6.7 的稳定选择器；账本路径算法私有在 `src/modeling/tasks/invoker-bridge.ts`；`src/contracts/modeling-op.ts` 与 `src/tools/op/**` 目前只接入 H host-local 动作，尚未为 4.10 的 P 动作提供安全 SDK／注册依赖接线。

## Goals / Non-Goals

**Goals：** 用极简独立前置任务解除原 4.3 的旧治理测试锁，冻结只读视图与 SDK 用户侧的稳定惰性选择器，提取可只读复用的账本唯一路径，并为后续 4.10 提供限现有 9 个 P 冻结声明与已完成真实路由的安全 SDK／注册依赖接线。

**Non-Goals：** 不实现原 4.0 的生成器扩展、原 4.3 的 Python modeling 域／包／注册表生成或 `pyproject.toml` 改动；不实现 3.8／3.9／3.10 的投影、传输或面板，也不实现原 4.9／4.10／6.7；不修改原主变更任务文件、既有实现或测试断言；不新增模型工具、顶层 API、路由或 P 类动作；不改 Gateway、真实身份规则、DNN／Tripo、旧静态 fixture、生成物或 SQLite DDL；不把集成夹具测试当真实双端或真实 Blender 证据。

## Decisions

1. **治理测试只解除旧锁，不扩大允许面。** 1.1 只改两个治理测试：`test_runtime_layout.py` 保留 7 个公开地址域、`generated`、公开 `DOMAINS` 与 43 个模块断言，目录集合精确改为 7 个公开域＋`generated`＋唯一内部 `modeling` 包，并校验生成注册表的 `INTERNAL_DOMAINS` 精确为 `['modeling']`；任何其它文件夹仍失败。`boundary-governance.test.ts` 只把 runtime layers 字符串改为 `["animation | assembly | export | geometry | render", "modeling", "workflow", "kernel"]`，仍断言 3 个契约、assets／panels 禁止规则、`exhaustive` 与 `exhaustive_ignores`。先提交预期失败，待原 4.3 的精确 Verify 通过后复验。原 4.0 此次仅由集成 owner 扩展 `scripts/gen/python-registry.mjs`、`tests/contract/modeling/contract-generation.test.ts`、`tests/fixtures/modeling/contract-generation.json`：严格验证 `contracts/source/python.json` 新的 `target.internalDomains=['modeling']`，不增加旧可寻址域，单独登记生成的 `INTERNAL_DOMAINS`，保留旧基线摘要 `06ae144`（23 文件、`a382f148c568c1bfd28af70a80c8b613aeb48abfeba15c2d456447f86e64ca89`）并禁止删掉任何原对照，独立复算开发后完整空集摘要，只有此次内容影响的 Python registry 变化。原 4.3 保持现有范围写 `contracts/source/python.json`、生成注册表与 Python 包、测试与 `pyproject.toml`，仍由集成 owner 统一生成。

2. **只读视图与 SDK 用户侧只加稳定惰性选择器。** 1.2 在 `src/modeling/rollout.ts` 保持既有矩阵与 `modelingSelectors`／`operatorSelectors` 的既有键和行为不变，新增只读投影／传输／面板三个稳定惰性选择器：投影需 `4.1＋4.2＋3.6＋3.7＋3.8`，传输再加 `3.9`，面板再加 `3.10`；并新增 `4.9`／`4.10`／`6.7` 的 SDK 用户侧各自惰性选择器。`3.8`／`3.9`／`3.10` 与 `4.9`／`4.10`／`6.7` 只把精确 `0.4.0-alpha.2` 作为额外选择，Web 与 Desktop 各自独立、默认关闭、每次调用重新判定；`3.1`–`3.5`、`3.11`–`3.14` 等内部切片不因同组放宽。所有新路径（含 SDK 用户侧选择器）一律默认关闭，绝无任何 P 动作默认打开，不读取硬编码布尔旗标；只有受控开启且具备实现与真实路由时才可启用，未具备实现或真实路由时保持旧路径且不暴露未实现动作；依赖与显式开关以主项为准。原有 `0.4.0-alpha.1` 保留现有矩阵适用，新选择器仅在准确 `0.4.0-alpha.2` 执行。旗标定义、默认值与分支只留在 `rollout.ts`；ESLint 扩展新选择器的外部只读／构造／分支限制，不新增 `tools`→`modeling` 边。

3. **账本路径提取保持字节级兼容。** 1.3 将 `invoker-bridge.ts` 的 `ledgerFileName` 与 `modeling/tasks` 目录拼接提取到新 `src/modeling/tasks/ledger-path.ts`，导出纯函数供 `3.8`／`3.9` 只读复用；同时统一 `3.8` 新建 `src/modeling/tasks/read-api.ts` 的读取路径，仅让其调用同一纯路径函数而不改投影、排序、游标或断连语义，1.3 依赖 `3.8` 就绪。输入校验拒绝非法 profile、空／占位 rootId、非绝对或路径穿越的 home，输出路径与既有 `ledger-<sha256('dsh-modeling-tasks-v1\0' + profile + '\0' + rootId)>.db` 完全一致；调用无任何目录或文件创建副作用；错误、日志、回执与投影不泄露 profile、rootId、home、绝对路径或密钥；不改账本 schema、DDL 或其它任务模块。

4. **4.10 前置接线限现有 9 个 P 冻结声明与已完成真实路由。** 1.4 在原 4.1、4.2、3.6、3.7 的精确 Verify 通过后，为后续 4.10 提供安全 SDK 与注册依赖接线：仅接受现有 9 个 P 冻结声明（`modeling_observe`、`modeling_modifier_list`、`modeling_bevel_add`、`modeling_bevel_set`、`modeling_modifier_move`、`modeling_modifier_enable`、`modeling_modifier_remove`、`modeling_modifier_bake`、`modeling_boolean_add`）与已完成真实路由；每个动作明确 session 要求、读写策略权限（effect、roles、写范围／消费约束）与当前版本（声明与回执版本 1，工具版本前缀不变）；未注册、未实现、未完成路由或超出 9 个声明的动作不进入模型可见 op enum／modeling 分支、不调用处理器；不绕 Gateway、不新增工具／API、不把模型参数中的身份／会话／权限／版本当受信。集成夹具测试分别覆盖 Web／Desktop profile，明确不是真实双端或真实 Blender 证据。

5. **分树并行、工作树内串行与单任务单提交。** 每个工作树内同一时刻只执行一个任务，一次提交只含一个任务且只改该任务 `Scope:` 路径。1.2 与 1.3 不依赖 Python 域，可与 1.1 分树并行，不设全局串行限制；同一工作树内仍按 1.1 → 1.2 → 1.3 → 1.4 → 1.5 → 1.6 → 1.7 → 1.8 串行以避免共享写面冲突。1.1 先提交预期失败，最终复验以原 4.3 精确 Verify 通过为前置；1.3 依赖 3.8 就绪；1.4 以原 4.1、4.2、3.6、3.7 精确 Verify 通过为前置，不以勾选状态为前置；1.5 在原 4.3 四层声明落地后执行；1.6 与 1.7 为独立任务，可在不同工作树并行；1.8 必须等 1.4、1.6、1.7 完成，原 4.10 再做端到端。任务勾选权归开发者，未经明确授权不得勾选。测试临时文件只放项目内忽略目录；不联网、不推送、不请求付费模型、不操作用户工程。

6. **旧层契约测试同步精确四层。** 1.5 只改 `tests/integration/python/test_python_layers.py`：把 runtime layers 的精确三层断言更新为精确四层 `["animation | assembly | export | geometry | render", "modeling", "workflow", "kernel"]`，保留原五个应用域互不 import、`exhaustive_ignores = ["_migration"]` 与属性通道退役检查，并补强 `modeling` 不得直接反向引用任一应用域的断言（绝对与相对导入均覆盖）。不改生产、放宽断言或新增豁免，不改动其它治理测试。

7. **1.6 固定受信 Gateway 路由与 Host 门控依赖。** 1.6 只改 `runtime/http/middleware.ts`、`runtime/http/routes/plan.ts`、`runtime/http/routes/act.ts`、`runtime/core/dispatcher/index.ts`、`runtime/core/dispatcher/plan-call.ts`、新建 `runtime/core/dispatcher/modeling.ts` 与 `tests/integration/js/modeling/kernel-gateway.test.ts`。现有 `/plan`、`/act` 通道的身份来源是 Host 注入的 caller 头（`X-DSH-Host-Id`／`X-DSH-Session-Id`／`X-DSH-Agent-Id`）与 `SessionRegistry`／`LeaseStore` 门控，没有额外的加密插件身份证明；1.6 复用这一既有 Host 门控依赖，不新增秘密、不安全特殊头、新路由或修改 Gateway 授权，并在缺完整 caller、session、instance 或授权时失败关闭。只处理生成声明中的现有 9 个 P 动作；读请求在 `/plan` 为闭合 `{modeling:{version:1,op,input},sessionId,instanceId}`，经真实 session read 门控（严格绑定 instanceId、无写锁）；写请求在 `/act` 外层固定 `py:true,write_scope:'exclusive'`，经既有完整 caller、py 互斥与 exclusive scope 门控，必须提供 sessionId／instanceId。顶层与 `modeling` 对象均为闭合键，不认 `code`、`force`、`wait/lease`、`dry_run`、`alias`、任务自报身份或任意动态 Python；legacy `/plan` 的 `modeling_*` 明确拒绝，不得被别名误调用。固定模块调用仅以 JSON 序列化载荷加载并调用 `dsh_blender_runtime.modeling.actions.dispatch.execute(op,input)`；成功统一 `{ok:true,op,result:domain}`，失败返回既有明确失败 envelope，且不回落旧路径或重放。其它请求、未启用路径、vision 与 H 旧路径不变，不新增全局旗标。

8. **1.7 Python 域调用。** 1.7 只改 `blender/python/dsh_blender_runtime/modeling/actions/__init__.py`、`blender/python/dsh_blender_runtime/modeling/actions/dispatch.py` 与 `tests/unit/python/test_modeling_kernel_dispatch.py`、`tests/integration/blender/modeling/kernel_dispatch.py`。`dispatch.execute(op,input)` 依据 4.4–4.8 实际 API 实现并核对生成声明，只支持现有 9 个 P 动作；读取不修改资源，写前拒绝越权、非法参数与未实现操作，返回 JSON 安全域对象或明确失败，不复制原型或绕过既有权限；真实 Blender 4.2.23 集成夹具验证。

9. **1.8 受信宿主装配。** 1.8 只改 `src/modeling/operators/kernel-transport.ts`、`src/tools/op/index.ts`、`src/tools/op/execute.ts`、`src/tools/op/plan.ts`、`src/contracts/tool.ts`、`src/plugin.ts`、`src/modeling/tasks/invoker-bridge.ts` 与 `tests/integration/js/modeling/kernel-transport.test.ts`。按真实会话、读写权限、当前版本与回执校验跨 Host→Gateway，必须等 1.4、1.6、1.7 完成，原 4.10 再做端到端；插件组合根与开关不重复实现，不新增工具／API，保持 H 旧路径。

10. **1.9 Host↔Gateway 受信通道绑定。** 1.9 只改 `src/gateway-client/index.ts`、`src/contracts/exec-context.ts`、`src/host/backend/delegation-channel.ts`、`runtime/http/delegation-channel.ts`、`runtime/http/router.ts`、`runtime/http/middleware.ts`、`runtime/core/dispatcher/modeling.ts`、`tests/integration/js/modeling/kernel-gateway.test.ts` 与新建 `tests/integration/js/modeling/kernel-supervised.test.ts`，作为 1.8 的受信通道前置。`gateway-client` 保留 `requestBody` 对普通请求自动注入 `holder` 的行为；仅 modeling 的 `/plan`、`/act` 请求由受信 Host 从闭包真实上下文显式经 `withSupervisedModelingCall({ isLive, link? }, run)` 标记并提供活跃校验函数，`delegationHeader` 为 modeling `/plan` 与 `/act` 签发证明。Host 复用现有受监督 child IPC（`bindChildChannel` 与真实会话 `DelegationChannel`）的一次性 ticket：绑定 `hostId/agentId/sessionId/role/turn/call/method/path/实际 body`，有效期 5s，断连／退出清空，单次消费且不可重放或跨模式串用；活跃函数在签发与消费时重新校验，取消后不使用。main 直接证明本次调用，proof 不含也不映射为假子／父关系；sub 必须提供真实活跃委派并在 Gateway 沿用旧 `binding` 校验与 `bindNativeRelation` 关系。不新增公开路由、工具或长效密钥，凭据不写模型参数、回执、URL、日志或磁盘。Gateway 仅 modeling 请求强制要求证明，裸完整 HTTP caller 头即使 owner／matching 也必须拒绝；Router 在门控前完成证明校验并同步绑定已验证调用，Middleware 原子校验 caller、scope 与锁；modeling 路径把经证明绑定且由可信传输自动注入的 `holder` 在内部提取传给原 lease gate，同时从封闭 envelope 中剥离该传输字段，未验证输入 `holder` 一律拒绝，普通请求与旧 `/act` raw py、`/plan` 非 modeling、旧 delegation 逻辑不变。集成测试使用真实 `createGatewayClient`、同进程 Router 与真实临时 child IPC（仅本地回环），有效请求必须经测试 fixture 正式签发后继续覆盖读写、锁、冲突与权限，拒绝案例保持确切语义。

### 受保护的内核上下文与两个独立选择器

1.7 在 Python 侧提供调用期上下文管理器 `dispatch.bound_call(context)`，1.10 在已通过原 Gateway 门的固定代码中以 `with` 调用它。`context` 与模型 `input` 分开序列化，只有 `caller: {id, role}`、`session: {id, active, authorized}` 和写动作所需的 `scope: {id, kind}`。其中 `caller.id` 取已验 `agentId`，角色从 `main` 或 `subagent` 映射到内核 `main` 或 `sub`，`session.id` 是门控过的 Blender 会话，写范围由已通过的 exclusive 门产生。读动作无 scope。上下文随调用结束清除，不写磁盘或公开回执。无真实检查点不得推断有消费权限。任意脚本仍受原独占通道约束，不视为只读 Agent 可以直接执行的代码。Gateway 在获得写锁后的异步边界复核权限，回收后不得写入。1.10 与 1.7 分树并行，集成检查必须等两侧都完成，先于 1.8。

1.11 只在正常 profile 与可用 home 上由 `src/plugin.ts` 注入 `externalFence` 和 `viewEvidence` 两个选择器，通过已有的工具注册链分别传给 `registerPy` 和 `registerSee`。工具层只依赖中性回调签名，不导入 modeling、解析开关或推导目标。既有三参数调用兼容。原 4.9、6.7 各自实现实际效果，证据无法归属时明确缺失。

### 安装态与开发态使用同一份获准规则

开发者已批准 `high-risk-v1` 的五类风险及正文，并在本次明确批准修复当前规则包。对现有 `evaluation-rules:v1` 的规范内容、被引用的 `high-risk-v1` 记录和五类分类分别固定摘要。批准只涵盖该版本的确定性规则和待校准空位，保留拒绝不完整批准、未校准降级、逐缺陷确认和正式回放的独立边界。`config/modeling-policy-approval-v1.json` 记录批准日期、来源类型、会话事件标识的单向摘要和批准范围，不收录对话、身份标识原文、密钥或路径。运行代码以固定的批准记录摘要核验完整性，无法凭自行改写批准和重算邻接摘要获得新授权。

现有 fixture 保持唯一规则输入，开发态继续验证其完整批准记录，不能由旧构建输出替代缺失源记录。`scripts/build.mjs` 在打包前核验源文件与开发者批准记录，再写入 `lib/modeling/evaluation-policy-v1.json`，只含脱敏批准、原规则数据和已批准分类，禁止复制完整批准对话或其余测试资产。安装态直接读取这一项并复用相同的解析、版本、分类和未知项验证，不能从工作目录、网络或原仓库兜底。禁止额外的算子生成链和自动签发。源数据、批准及构建脚本变化必须使已有构建失效。

### 正式分派应使用真实写集和可验证的范围恢复

已有 7.1、7.2 和 7.4–7.6 的内部组件不会仅因存在就保护一次修改。固定 `dispatch.execute` 对写动作派生范围，拒绝未知目标、过期修订和待恢复资源。仅在 Gateway 既有写门、真实 actor、本次已验证范围、内核写集均通过后，在当前 Blender 主线程建立局部检查点并执行一次。无关联账本节点的独立动作使用内核生成的本次事务标识作为操作范围，不能伪造账本任务、外部授权或个别批准。执行后观察与修订复核失败必须补偿或明确标为待恢复。专用检查点不能替代显式允许消费的权限。原生脚本继续走既有独占与观察复核通道。

### 判定代码的职责与可读性

现有聚合文件混合类型、格式校验、证据核对、授权和最终判定，多个格式忽略注释隐藏了超长单行。拆分时保留既有公开导出和输入输出契约。分类不得接受任意调用方提交的放宽替代版本，批准的分类内容与既有批准数据对拍。新增情况先有失败测试，再补保护。

### 真实评估产物和批准边界

输入是已解析的稳定引用、受信的当前验收版本与明示交付要求。只读提取器使用完整求值栈，按获准五类分类映射可定位的确定性事实。预算或用途承诺缺失时不得凭自然语言猜测。未实现覆盖、缺少证据或不支持的域均保留降级，普通开口不自动判打印失败。输出按 6.9 的 `EvaluationEvidenceBundle` 保存原摘要、身份、依赖、提取器、判定和已批准规则版本。禁止接口将模型填入的判定或用户决定当成实测证据。1.15 本身不新增模型可见动作或开启任何切片。

### 共用协议的类型检查边界

按 `check-tsconfig-layout.mjs` 的单一项目规则，Host 排除纯客户端 `src/modeling/web/view/`，`tsconfig.web.json` 直接包含视图。纯协议由 Host 唯一收录，客户端经现有静态导入参与 Web 类型检查和 esbuild 打包。以真实构建源映射验证协议与四个面板模块进入客户端，服务端 RPC、SQLite 和授权模块不进入客户端。保留六工具断言、客户端入口与默认关闭行为。

## 几何节点的增量调用与上游合流

主任务 5.10 持有动作声明，4.0 持有唯一的生成器扩展权。1.19 仅接通实际处理器、分片选择与资源保护。目录、查看和取样走读路径，创建、编辑、挂接和实例控制走现有受保护写路径。目标总是带修订的资源。变更图时检查依赖实例，作用到多个实例须显式声明共享意图，实际写权只取可信调用上下文。参数错误和处理器未就绪都不得修改场景。回执保留已登记的原因、真实引用、求值样本与恢复状态。

模型省略顶层 `modeling` 时保持 `invalid_params` 闭合回执，在安全呈现层追加固定纠错说明。对照资产库合入以后的 `dev` 逐文件重算空动作摘要，保留先前 Vision 和原始历史摘要，单独核对新增目录与 Python 公开边界。

## 评估证据的作用域与读取

每次调用由 Host 验证主会话，使用 profile 和会话根共同定位证据库。只读传输以已经认证的会话限定相同作用域。只有正式评估成功路径能够登记，模型、视图与 SQLite 历史都不能补建档案。资源当前修订、规则来源及恢复状态必须另行获取，缺失即降级。注册能力与真实源接通分别验收。

## 正式评估与证据时效

评估动作使用带版本的已管理资源，携带任务和验收版本以定位证据，模型不能传任意评估结论。正式分派经已批准规则生成几何观察和判定，分别记录各自覆盖。完整的几何观察可证明本次采样，但整体判定有缺口时不得转为完整交付。通过同一获权会话重新取样复核，读取时拿不到当前来源按不可用处理。UI 没有独立内核写入或代行用户的权限。关闭即停止登记、清掉本次内存信任，不从历史事件恢复权利。

## 新建基体的授权和提交

主任务 8.3 增加长方体基体，9.1 才可从空场景进入可调栈。新资源没有已有目标，不能以虚构的对象引用满足旧修改类回执。仅对已声明的新建动作，在独占授权下验证完整的新对象和网格引用、初始版本、真实求值和观察摘要。单位统一为毫米，进入现有几何函数时换算到米。其它写入仍需旧目标和修订推进。未实现的立即操作不能一起暴露。

## 第八组的统一分派

模型声明仍由集成维护者通过 4.0 一条生成链维护。前 30 项动作保留原合同，新增动作按分片显式开放。场景操作沿用 P 的真实 Gateway、租约、协调与统一回执，后端按声明和实际模块交叉检查。调用方不得提交授权、所有者或内部函数，不能用生成声明代表实际可用。创建、独立复制、已有目标变更和多对象合并分别验证身份与修订。数值参数的单位写入名字或帮助。旧合并不再静默丢失变换，正式合并明确列出消耗对象。

纯计算声明使用 C / pure-compute，仅允许无场景读取，固定调用真实公式，不能请求 Blender 会话或复用修改租约。算法从几何应用层注入，建模域不得反向导入，缺少依赖时不开放。保持六工具与 DNN、资产库的旧通道。配方调用同一受保护内核，任何固化都要有明确范围和失败回执。

评估判定在当前可信调用内重验，交付投影只读取同一受信根作用域、验收版本、规则与修订绑定的资料。几何观察不能替代质量判定。没有实时来源、覆盖缺失或决定来源不完整一律阻断最终交付。只读视图绝不冒充用户发起模型工具调用。迁移台账保留原始清单与逐项差异，新旧对照与授权不齐不得退役或擅自延期。

## 首方配方的生产调用

保留现有计划名，仅在目标 profile 明确启用 8.8 时，将需要写场景的首方配方在正式调用层转发到受监督的独占写通道。沿用现有 Host 凭据、Gate 与 Python 上下文管理器，固定配方标识与闭合数据载荷分离。普通工具调用不能提供内部绑定或原生身份；退化、错误、缺件均不转入旧写路径。既有纯校验、未启用的原路径保持兼容。

## Risks / Trade-offs

- 治理测试若使用通配目录或把 `modeling` 加入公开可寻址域，会为未来任意域开后门；以显式 7 公开域＋`generated`＋唯一 `modeling` 与 `INTERNAL_DOMAINS` 精确断言避免。
- 原 4.0 若删除或重写旧基线摘要 `06ae144` 对照，会掩盖其它生成物漂移；保留旧对照并新增独立复算的开发后完整空集摘要，且只允许 Python registry 因本次内容变化。
- 只读视图或 SDK 用户侧若在外部读取或分支旗标，会让 9.11 无法清零；选择器仍只接受两个惰性回调，ESLint 覆盖新键。
- SDK 用户侧或任何 P 动作若默认打开、读取硬编码布尔旗标或绕过实现与真实路由，会违反迁移门；要求所有新路径默认关闭，只有受控开启且具备实现与真实路由时才可启用。
- 账本路径若含创建副作用或拼接原文，会让只读投影触发写盘或泄露路径；以纯函数、无副作用测试与路径泄露拒绝用例约束。
- 1.4 若早于原 4.1／4.2／3.6／3.7 通过或引用不存在的路由，会造平行实现或绕 Gateway；以精确前置与 `Out:` 阻止。
- 集成夹具可能被误读为真实双端证据；测试命名与说明明确其为夹具。
- 旧 `test_python_layers.py` 若保留三层断言或只做字符串替换，会让四层契约测试失真；以精确四层断言、原五应用域互斥与 `modeling` 反向依赖守卫共同约束。
- 现有 Gateway `/plan`／`/act` 通道依赖 Host 注入 caller 头与 SessionRegistry／LeaseStore 门控，不能额外证明加密插件身份；1.6 仅复用既有受信通道并失败关闭，不新增秘密、特殊头、新路由或改 Gateway 授权；若后续要求更强身份证明须单独授权设计。
- 1.6 若把 `code`、`force`、`wait/lease`、`dry_run`、`alias` 或任务自报身份带入门控，会让请求绕过既有授权或重放写入；以闭合 envelope、固定路由/读写效果与失败不回落约束。
- 1.7 若在 4.4–4.8 实际 API 未就绪时开放占位动作或写入前不拒绝越权，会违反内核与权限边界；以生成声明核对、写前拒绝、真实 Blender 夹具与不开放未实现操作约束。
- 1.8 若早于 1.4／1.6／1.7 或重复实现组合根/开关，会形成平行路径或绕过 Host 门控；以依赖前置与 Scope 阻止。
- 1.9 若让裸完整 HTTP caller 头直接激活 modeling，或把 `holder` 当作可信而绕过证明，会伪造 Host／插件身份或绕过租约；以 modeling 强制一次性 IPC 证明、实际 body 指纹绑定、单次消费与断连清空、内部 holder 提取及未验证 holder 拒绝约束。
- 1.9 若为 main 伪造子／父委派，或让 sub 绕过旧验证关系，会污染原生会话成员与授权；以 main 直接证明且不绑定 `NativeRelation`、sub 必须携带真实活跃 `Delegation` 并沿用旧 `binding`／`bindNativeRelation` 约束。
- 1.9 若把旧成功测试简单改成拒绝，或直接移除 auth／mock 凭据为真，会掩盖读写、锁、冲突与权限回归；以真实 `createGatewayClient`、同进程 Router、真实临时 child IPC 正式签发并保留拒绝语义约束。
- 1.9 若在证明校验与 caller／scope／锁门控之间留下 await，或在取消／断连后继续使用已验证凭据，会产生竞态；以同步绑定已验证调用、门控前复核 live 状态且无取消后使用约束。

## Migration Plan

每个工作树内按 1.1 → 1.2 → 1.3 → 1.4 → 1.5 → 1.6 → 1.7 → 1.9 → 1.8 串行推进（1.9 为 1.8 的 Host↔Gateway 受信通道前置），1.2 与 1.3 可与 1.1 分树并行；1.1 先提交预期失败测试，待原 4.3 精确 Verify 通过后复验；1.3 依赖 3.8 就绪；1.4 前置原 4.1、4.2、3.6、3.7 精确 Verify 通过；1.5 在原 4.3 四层声明落地后执行；1.6 与 1.7 为独立任务，可在不同工作树并行；1.8 必须等 1.4、1.6、1.7 完成，原 4.10 再做端到端。回退时删除对应端 `enable` 条目或移除本次环境设置即可回到旧路径；路径提取、选择器与接线本身不持久化新状态、不改账本或生成物。原主变更 4.0／4.3 的写面不因本变更移动或复制；若原任务 Scope 或接口与本变更冲突，停下报告任务 id 与冲突路径，不擅自扩大 Scope。
