# 建模工作流架构（开发）

本文记录面向 Agent 的建模工作流重构在仓库中的真实边界、接缝与当前接入状态，面向维护者与并行开发者。使用步骤见[内核调用说明](kernel-guide.md)、[评估与交付门说明](evaluation-guide.md)、[启用和回退](rollout-and-rollback.md)；接口冻结历史见[接口冻结草案](interface-freeze-v1.md)；任务与验收口径见[任务清单](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)。架构总览见[架构指南](../../docs/architecture.md)，测试分层见[测试说明](../../tests/README.md)。

## 1. 当前状态与不变量

- **六工具不变。** 模型可见顶层工具仍是六个：`blender_inspect`、`blender_op`、`blender_py`、`blender_run`、`blender_see`、`blender_session`；不新增第七个工具。建模动作都作为 `blender_op` 的 `op` 值（`modeling_` 前缀）与闭合的 `modeling` 参数对象承载，旧动作保留原调用入口，`geometry.geo.join` 的世界坐标语义变更见[算子迁移记录](operator-migration.md)。
- **Host-local、Blender 会话与纯计算分层。** `modeling_task_*` 共 8 项由 Host 账本执行，不占 Blender 会话租约；48 个场景动作经 `blender_op` 调用时需要就绪且已授权的 Gateway 会话，写操作另需独占作用域。`blender_run` 的 `modeling_batch` 只在独立后台工程中执行已启用的部分场景动作。6 个纯计算动作（`modeling_surface_*`、`modeling_shape_*`）走无 bpy 的计算通道，不需要 Blender 会话或写租约。
- **当前声明与接入数。** [contracts/source/modeling.json](../../contracts/source/modeling.json) 声明 **62** 个动作（8 Host + 48 Blender 会话 + 6 纯计算），由 [scripts/gen.mjs](../../scripts/gen.mjs) 投影到共享协议、目录、派生计数与 Python 注册表。运行时只注册**实际实现就绪且所在分片已启用**的动作：`kernel-transport.ts` 按真实打包运行时与 `dispatch.py`／`evaluation/` 实现做就绪探测，`graph-readiness.ts` 覆盖 GN，`primitiveCreationReady` 覆盖创建类动作，纯计算由独立宿主通道提供；目录与帮助按注册集合和当前可用动作的交集展示。用 `op=catalog` 配合 `args={"family":"modeling"}` 查询，追加 `args.op` 可查看具体参数和角色要求。执行时另行校验调用者权限。
- **双端分别试用，默认关闭。** 分别核实 DSH Web 和 DSH Desktop 的宿主版本。仅在 `0.4.0-alpha.2` 上将该端插件设置 `modelingTrialVersion` 填为这一精确值，重启该端后新建会话并选择 `blender-modeling`。[rollout.ts](../../src/modeling/rollout.ts) 的 `trialPolicy` 优先采用进程环境变量 `DSH_BLENDER_MODELING_ROLLOUT`，即使为空或格式错误也不回退到插件设置。模型没有开启入口。用 `blender_session(action="help")` 的 `WORKFLOW` 核对配置来源、当前预设和可用动作数。
- **分片依赖。** 缺少前置切片时，对应选择器保持旧路径。8.2 效果、8.3 立即几何、8.4 join、8.5 网格、8.6 雕刻各自需要 `4.1`、`4.2`、`4.9`、`4.10` 加自身分片。8.7 纯计算需要 `4.1`、`4.2` 加 `8.7`。
- **未完成边界。** 正式回放尚未结束；旧建模算子未获批准退役（8.10／8.11 未执行）；不新增豁免；DSH Desktop 只读 UI 尚未完成真实宿主验收，不宣称桌面 UI 已通过；`catalog_help_smoke.py` 在 Blender 后台检查建盒、效果编辑、观察、烘焙与部分失败边界，8.2–8.7 **未**在真实双端 PTC 全路径逐项实测。文档与变更日志不得把上述项写成已交付。

## 2. 真实 Host 组合与模块所有权

组合根在 [src/plugin.ts](../../src/plugin.ts) 的 `apply()`：

1. 先解析宿主 profile（`web` 或 `desktop`）、私有 home 与共享根；profile 私有 home 是单写者。
2. `registerProfileGuidance` 调用 [rollout.ts](../../src/modeling/rollout.ts) 的 `trialPolicy`，将 `policy.env` 传给 `modelingSelectors` 和 `workflowSelectors`。知识、预设与引导分别经 `registerModelingKnowledge`、`registerModelingPreset`、`registerGuidance` 接入，外部入口不保存或分支读取旗标。
3. 仅当 `profileMode` 有效、home 布局可用且 `ctx.profileContext.name` 与解析出的 profile 一致时，`resolveModelingOp` 才建立受控接入点：`createKernelTransportBinding`（Host→Gateway 受信内核传输）、`createEvaluationRuntime`（只读评估与证据核验，仅在 `workflow.evaluationEvidence` 打开时创建）、`createTaskInvokerBridge`（Host 账本动作桥接）。`mergeModelingOpBindings` 合并账本和内核绑定，`composeOperatorSurface` 再接入纯计算和受保护配方，交给 `registerToolSurface`。
4. `registerModelingReadSurface` 仅在 `workflow.taskTransport` 打开时，经真实 `connection.rpc` 的 `/dsh-blender-modeling` 通道注册只读传输；缺服务或非法配置 fail closed。
5. 知识目录、预设与可选基础预载不依赖建模算子开关；预载只是可选增强，宿主能力不可用即退回显式读取。

所有权与接缝：

| 模块 | 路径 | 职责 |
| --- | --- | --- |
| 建模策略 | [src/modeling/rollout.ts](../../src/modeling/rollout.ts) | 集中维护旗标定义、默认值和目标适用性，由 `trialPolicy` 解析试用来源，惰性选择器决定启用路径 |
| 引导与知识 | [src/modeling/guidance/service.ts](../../src/modeling/guidance/service.ts) | 预设建模部分、知识目录元数据、短路由、原生 Skill 接入与可选预载适配 |
| 算子入口与发现 | [src/modeling/operators/registry.ts](../../src/modeling/operators/registry.ts) · [src/tools/op/execute.ts](../../src/tools/op/execute.ts) | OperatorRegistry／Invoker／适配器／受信传输／回执规范化；按真实注册与启用能力生成目录与帮助；薄层，不实现几何算法 |
| 任务与证据 | [src/modeling/tasks/service.ts](../../src/modeling/tasks/service.ts) | 持久账本、验收版本、证据绑定、新鲜度、评估证据核验、交付门聚合、可信决定与 Host-local 动作 |
| 只读视图 | [src/modeling/web/host-read-transport.ts](../../src/modeling/web/host-read-transport.ts) | 只读投影契约、只读传输与视图控制器／组件；不提供写入口 |
| Web 挂载 | [src/surfaces/web/modeling-tasks.ts](../../src/surfaces/web/modeling-tasks.ts) | 仅把共享只读视图挂到宿主右栏 tab／slot |
| 建模内核域 | [blender/python/dsh_blender_runtime/modeling/actions/dispatch.py](../../blender/python/dsh_blender_runtime/modeling/actions/dispatch.py) | 唯一 bpy 适配与建模语义：资源身份、依赖修订、WritePlan、协调、检查点、恢复、效果／立即几何／修改器／GN／评估／网格／雕刻 |

Gateway 与 addon 传输继续拥有 GUI 会话、租约、独占写作用域、撤销与路由。建模域使用这层授权，不能自行签发权限。

纯计算程序 `pure_modeling` 只负责装配固定的形状和曲面公式。导入方向为 `pure_modeling` → 五个互相隔离的应用域 → `modeling` → `workflow` → `kernel`。计算程序没有公开模块地址，下层也不能反向导入它。宿主通过已配置的 Python 执行计算，无需 Blender 会话。

## 3. 唯一声明生成（单写者）

- [contracts/source/modeling.json](../../contracts/source/modeling.json) 是建模动作、参数类型、错误、回执与可信决定契约的唯一声明源（`version: 1`、`owner: I`）。声明中的 `status` 为 `declaration-only`，表示生成投影本身不是运行时启用证明；具体动作是否可调用由真实实现就绪与已启用分片共同决定。
- [scripts/gen.mjs](../../scripts/gen.mjs) 是唯一生成入口：按固定顺序读取 `contracts/source/` 并渲染投影，在文件头写入源路径与 sha256；`--check` 只逐字节比较、不写入。建模声明投影到 [shared/protocol/tool-surface.generated.ts](../../shared/protocol/tool-surface.generated.ts)、[shared/protocol/op-policy.generated.ts](../../shared/protocol/op-policy.generated.ts)、[runtime/catalog/data.generated.ts](../../runtime/catalog/data.generated.ts)、[blender/python/dsh_blender_runtime/generated/registry.py](../../blender/python/dsh_blender_runtime/generated/registry.py) 与 [contracts/derived/counts.json](../../contracts/derived/counts.json) 等文件。
- 生成物只由集成 owner 运行生成器更新，禁止手改，不新增 per-file waiver；域任务只提交自己的声明与域测试。运行时域目录与目录／帮助必须逐项对拍生成结果，禁止维护第二份手写模型名单或双写计数。
- `counts.json` 的 `modeling` 计数（62 total／8 hostLocal／48 blenderSession／6 pureCompute）是**声明计数**，不等于某一进程的运行时暴露数；实际可见动作按第 1 节所述的注册集合与当前可用动作取交集。

## 4. DSH Web 与 DSH Desktop：共用核心与薄适配

- **共用核心。** `src/modeling/` 负责任务账本、证据核验、算子注册与回执、知识目录和只读投影，Python 建模内核负责场景语义。Host 按 profile 选择适配器，不为单端复制业务逻辑。每端独立判定开关与目标版本，一端开启不打开另一端，不能以 Web 通过代替 Desktop。
- **薄适配接缝。**
  - 预设、知识目录与引导：经 `modelingSelectors(profile, policy.env)` 选择；原生 Skill 主动读是主路径，可选基础预载不可用时记录能力不可用并退回主动读。
  - 可信用户决定来源：[host-user-source-web.ts](../../src/modeling/tasks/host-user-source-web.ts) 与 [host-user-source-desktop.ts](../../src/modeling/tasks/host-user-source-desktop.ts) 是当前两端适配；两端都因未取得可验证的专项用户事件而报告 `status: 'unavailable'`、`highRiskExemption: 'blocked'`，高风险豁免保持阻断，绝不退化为信任 Agent 自报。
  - 只读进度视图：共享视图与客户端契约在 [src/modeling/web/view/component.ts](../../src/modeling/web/view/component.ts) 与 [host-read-transport-contract.ts](../../src/modeling/web/host-read-transport-contract.ts)；Web 侧经 [modeling-tasks.ts](../../src/surfaces/web/modeling-tasks.ts) 挂载，经真实 RPC 通道读取权威账本投影。桌面端真实宿主 UI 挂载／打开尚未完成验收，不宣称桌面 UI 已通过。

## 5. 建模内核、受保护写与恢复

- **稳定引用与修订。** `ResourceRef {id, kind, revision, generation}` 使用持久 UUID，不依赖显示名或内存指针；成功提交后修订推进，修改与几何无关元数据不推进几何修订；共享网格、被引用切割体、节点图或材质变化经依赖传播使旧观察失效；外部 `blender_py` 保持 exclusive 并发布外部变更栅栏。
- **写入流程。** 先校验意图与作用集（WritePlan 的 reads／writes／consumes／deletes／affected），再取资源协调锁、建立范围检查点、执行固定处理器、按真实身份／修订／摘要验证提交。失败状态只有三种：`rejected_before_write`（未改）、`compensated`（已验证补偿回原状态）、`needs_recovery`（已改或不确定，需恢复）；不承诺任意脚本事务或通用 undo。
- **GN 受保护写。** [guard.py](../../blender/python/dsh_blender_runtime/modeling/gn/guard.py) 重新校验受信 exclusive Gateway 上下文与闭合参数，从实时资源与已提交依赖推导真实 WritePlan 并核对与动作匹配，经共享协调锁提交，对写集建范围检查点，执行固定 GN 处理器一次，提交后核对主资源修订推进、写集存活以及创建／挂载的图与实例；部分失败时补偿或标 `needs_recovery`。写共享节点树必须显式 `shared: true`，否则 `scope_forbidden`；实例控制写对应 modifier 实例的命名空间属性，不串改同图其他实例；接口与数值修改受类型、枚举、范围与有限数校验。
- **观察口径。** `base` 与 `evaluated` 分离：`evaluated` 走独立 depsgraph 读取完整求值栈（含实例），覆盖不足返回 `modeling_coverage_incomplete`，不以零通假。
- **族边界。** 立即几何（8.3）、可调效果（8.2）、world-space join（8.4）、网格修复／减面（8.5）、雕刻／重拓扑（8.6）与纯计算曲面／形状（8.7）共享同一资源、意图、写集与回执模型：效果 `keep_live` 保留可调修改器、显式 `bake` 固化；立即几何与网格／雕刻（`modeling_sculpt_multires` 除外）为 `bake` 语义；join 显式消费源对象并保留世界变换；纯计算适配不依赖 bpy、不需会话或写租约，不产生修订。旧 `geometry.geo.join` 的 world-space 修正与旧建模名未退役状态见[算子迁移记录](operator-migration.md)。

## 6. 评估观察与交付状态分离

- **只读评估。** `modeling_evaluate` 是只读动作：不写场景、不占写集、`committed=false`，返回完整求值观察与独立质量判定；模型不能提交结论、规则、授权、角色或修订来源，未签发证据被拒绝。
- **Host 核验。** [evaluation-runtime.ts](../../src/modeling/tasks/evaluation-runtime.ts) 只在受信调用上下文内重放同一只读评估来核验证据，输出 `domain.evaluation { delivery, verdict, coverage, evidence, verdict_evidence }`；核验通过后返回几何证据。仅当 `delivery=released`、`coverage=complete` 且原始判定为 `pass` 或 `fail` 时才返回 `verdict_evidence`，否则该字段为 `null`。例外放行仍保留原始 `fail`。
- **与交付状态分离。** 观察事实（Observation）、覆盖（Coverage）与三态判定（pass／fail／degraded）不等于任务完成或交付放行：评估通过不自动把节点标 done，也不自动通过交付门。任务 done 由账本按当前验收版本与当前资源修订派生新鲜度；资源推进或场景未保存使旧证据过期／不可用，历史保留。
- **交付门 fail closed。** [delivery-gate.ts](../../src/modeling/tasks/delivery-gate.ts) 聚合账本证据与当前状态，逐项复查绑定、新鲜度、验收版本、规则版本、资源修订、覆盖与原始 verdict；缺少已绑定评估记录、规则版本或可信决定时默认 blocked／degraded，不显示干净通过。
- **例外与人工决定。** 例外声明不修改原始 finding 或原始 verdict；高风险只有宿主签发并核验的 `HumanDecisionRef`／RS256 `DecisionGrant` 才能放行，Agent 自报无效；改拓扑、重生成、规则或指纹变化使声明失效。两端可信用户事件当前 unavailable，故高风险豁免持续阻断。

## 7. 版本化回执

- Host 统一回执为 `OperatorReceipt` version 1（[receipt.ts](../../src/modeling/operators/receipt.ts) 的 `OPERATOR_RECEIPT_VERSION = 1`）：包含 `version`、`ok`、`op`、`targets`、`affected`、`persistence`、`observations`、`artifacts`、`failure`、`domain` 和 `summary`，失败时 `failure` 含 `code`、`scene_changed`、`recovery`；原始域结果只放在受控 `domain` 字段，渲染投影只输出已知安全字段与计数／失败三元组，不泄露场景或异常文本。
- 声明源 `receipt.version` 同为 1，生成描述与参数校验拒绝多余／未知字段、非法引用与非法修订；建模参数是闭合对象。
- [账本 schema](../../src/modeling/tasks/types.ts) 与[评估证据格式](../../src/modeling/tasks/evaluation-evidence.ts) 均为版本 1。各任务的验收版本从 1 开始，每次修订验收条件时递增。
- 评估回执在 `domain.evaluation` 同时给出 `delivery`、`verdict`、`coverage` 与证据输入，不改变既有六工具 envelope 的根本形状。

## 8. 真实 Blender 验证、纯规则测试与降级

- **纯规则与静态逻辑：** 运行 `npm run test:python -- tests/unit/python/test_modeling_evaluation_rules.py` 检查覆盖与判定规则，无需启动 Blender。fake bpy 只用于纯逻辑，不能作为真实 bpy 语义的最终证据。
- **真实 bpy 语义：** 使用 [scripts/modeling-bpy-fixture.mjs](../../scripts/modeling-bpy-fixture.mjs) 在隔离 Blender 4.2 后台进程（`--factory-startup`、离线、禁用 autoexec、独立用户目录、完成后写回执）运行 `tests/integration/blender/modeling/` 下的夹具，例如 `node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/catalog_help_smoke.py`；通过 `DSH_BLENDER_EXE`、`BLENDER_BIN` 或 `.cache/blender-4.2.23` 指定受支持的 4.2 版本。夹具覆盖资源身份、依赖修订、live 修改器、效果族、立即几何、world-space join、网格／雕刻适配、纯计算、GN 守卫／图编辑／求值、评估、失败污点、范围补偿与外部 py 栅栏；`catalog_help_smoke.py` 经 `dispatch.bound_call` + `dispatch.execute` 黑盒执行公开帮助示例链（box → effect_add → effect_set → observe → effect_bake，含保留栈验证）与失败边界，不依赖用户工程。
- **Host 与集成：** Vitest 覆盖合同冻结、账本、只读传输、评估核验、回执与 GN 传输；真实 DSH Web／Desktop 会话与真实 Blender GUI 的联测是独立证据，缺少环境时只能如实标未验证，不能用 fake 或单端通过冒充。
- **何时降级：** 缺少受支持 Blender 或宿主能力时，相关真实测试报告未验证／降级而不是 pass；预载不可用退显式读取；桌面 UI 未验不宣称通过；高风险决定来源不可用保持阻断。正式回放结束前新路径保持 opt-in，旧算子未获批准前不宣称退役。
