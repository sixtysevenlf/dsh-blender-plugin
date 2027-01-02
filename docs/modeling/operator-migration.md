# 算子迁移记录

本页汇总[重建 Agent 建模工作流](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)的首方配方、能力发现、退役候选、世界坐标合并修正和 DNN 消费边界。按[职责约定](parallel-ownership.md)，宿主与 Python 侧分别提供调用和运行证据，集成负责人复核共享契约与文档。`vision_*` 由 DNN change 维护，始终排除在建模退役集合外。[高风险缺陷策略](high-risk-policy.md)的批准范围独立于本页。

## 8.8 首方配方和 8.9 能力发现

`blender_op` 注册时按宿主开关及安装内容组合最多 8 个任务动作、48 个场景动作和 6 个纯计算动作。用 `action=help` 或 `op=catalog` 配合 `args={family:'modeling'}` 查询当前可用项。加上 `args.op` 可查特定动作的参数、角色、错误和持久化选项。未启用或未知的动作不会列出。

[受保护配方](user-guide.md)覆盖原有五个和新增十一个公开计划名，沿用 `args`，独立于上述 62 个 `modeling_*` 动作。启用 8.8 及前置分片后，调用须显式提供 `session_id` 并通过身份、会话和独占授权检查。宿主经受监督的 `/act` 连接[固定 Python 入口](../../blender/python/dsh_blender_runtime/modeling/recipes/entry.py#L576) `execute`。启动时未启用 8.8 仍用原计划。已绑定后撤销开关或缺少实现时拒绝执行，写入结果不明时按 `needs_recovery` 处理。

| 原计划名 | 固定模块和 API 键 | 隔离场景实测与边界 |
| --- | --- | --- |
| `blockout_base` | `geometry.blockout.base` | 三个对象的基础拓扑、求值计数、位置和边界与对照组一致，正宽度倒角保留 live Bevel |
| `blockout_batch` | `geometry.blockout.batch` | 必须显式传 `cleanup:false`。省略、传 `true` 或字符串会在写入前拒绝 |
| `shape_revolve` | `geometry.shapegen.revolve` | 48 段旋转体的基础拓扑、求值顶点和面数、尺寸与边界对齐。重名拒绝并保留原对象 |
| `plan_build` | `workflow.plan.build` | 支持预览。盒体、圆柱和阵列样本对齐，球体计划在受保护路径返回 `unsupported` 且场景为空，旧路径可创建球体 |
| `pipe_run` | `workflow.pipeline.run` | 可预览和运行允许的只读步骤。真实执行时拒绝任意模块转发和旧几何自动固化 |

[宿主装配](../../tests/integration/js/modeling/kernel-transport.test.ts)和[配方传输](../../tests/integration/js/modeling/recipe-transport.test.ts)验证真实注册和 Gateway，使用模拟 Blender 引擎。[配方对照](../../tests/integration/blender/modeling/first_party_recipes.py)和[入口回执](../../tests/integration/blender/modeling/recipe_entry.py)另在 Blender 4.2.23 工厂进程实跑。两层证据分开记录。另有 11 个公开名称接入受保护路径，覆盖车辆与形状生成、人体、曲面放样和装配修复。后端转接名 `fix_clash` 与 `asm_repair` 共用修复逻辑，不单列为公开计划。计划接线不会自动批准旧入口退役。

8.9 的[目录契约](../../tests/contract/modeling/catalog-usability.test.ts)核对可见性、参数和错误。[帮助冒烟](../../tests/integration/blender/modeling/catalog_help_smoke.py)在同版本工厂进程从 6 面盒体开始，添加和调整倒角后为 54 个求值面，再加 Solidify 后为 108 面。只固化倒角后仍为 108 个求值面，栈中保留 Solidify。身份、范围、参数、过期修订、栈顺序和未知动作六种拒绝均未改变场景。示例实跑范围限于上述夹具。开发者在 `ask_9f5cd778a29732797f845f94` 认可了阅读地图和两条新增分册链接。

### 纯计算回执复查

万点曲面的旧展示只返回 8,192 个顶点，保留的面却引用到索引 8,374。[回执投影](../../src/modeling/operators/pure-projection.ts)现将顶点和面作为一个整体检查。成功样本 10,000 点和 32,768 点的最大索引分别为 9,999 和 32,767。36,864 点仍超出适配器预算。数组不完整、计数不符或索引越界时，不输出残缺几何，调用方须检查 `truncated`。形状帮助的 `pure.version` 为 2，外层回执版本仍为 1。对应[对照测试](../../tests/contract/modeling/retired-wave1.test.ts)不替代调用方逐项迁移。

## 8.11 待用户裁决的 22 项候选

[生成审计](operator-retirement-audit.md)逐项核对 218 条历史记录在目录、API、路由或源码中的存在性。29 项公开候选中有 7 项互补，其余 22 项列在下表。35 项部分覆盖或组合中另有 3 项互补，其余 32 项尚缺独立替代。154 项无直接对应。**当前退役、批准、延期、第一波及获准继续运行的已替代旧名例外均为 0。** 这不表示 218 条都已通过迁移验收。

下表记录[台账实测](operator-retirement-ledger.md)、开发者已决定的兼容范围和当前缺口。退役栏仍全部为 `pending_user`。`plan.` 后是计划名，`geometry.` 开头的是 Python 记录。保留原实现归属，未指派审批人或延期负责人。

| 旧项 | 候选动作 | 兼容范围与尚待核验的差异 |
| --- | --- | --- |
| `plan.sculpt_apply` | `modeling_sculpt_displace` | 每笔可带非零三维 `direction`。单件传 `target`，批量改传 `targets`，显式指定会话，按顺序处理 1 至 16 个不同对象。长度为 1 至 64 笔，半径为 0.000001 到 1,000,000。定向双对象位移与旧公式逐点一致，非法后笔必须在写入前拒绝 |
| `plan.sculpt_remesh` | `modeling_sculpt_remesh` | 处理后恢复原活动对象及选择，包括原先无活动对象的情况。仍须核对不同模式的 UV 数值、权重和下游依赖 |
| `plan.fix_repair` | `modeling_mesh_repair` | 可将 `target` 换成 `targets`。每件独立检查和提交，已修好的对象保留。按 `domain.batch.items` 查看逐件结果，部分成功时整体失败；授权失效或结果不明时余项标记 `not_attempted`，不要重做成功项 |
| `plan.fix_decimate` | `modeling_mesh_decimate` | 以真实基础三角面数严格减少为成功前提。未减少时返回失败，`decimation.status` 为 `not_reduced`，前后数值指补偿前的尝试。恢复状态以受信回执为准。双参数仍须二选一 |
| `plan.shape_draft` | `modeling_shape_draft` | 空提示按省略处理。数字类别保留原类型，0 按未指定类别处理，5 与 `"5"` 的警告相同但类型和指纹不同。`pure.next` 和填表说明按本端已启用的动作更新，原始工件摘要及用户文本保留 |
| `plan.shape_draft_check` | `modeling_shape_draft_check` | `record` 可用对象或表示同一对象的合法 JSON 字符串，解码后执行相同的字段与权限检查。家具空白草稿返回 `invalid_params`，在 `pure.errors` 逐项报告 10 处缺失，`pure.warnings` 和 `pure.stats` 同时保留。旧错误字段的调用方仍需迁移 |
| `plan.shape_plan` | `modeling_shape_plan` | `object_class: ""` 按省略处理，沿用 `generic`。SDK 对单字段 `object_class` 共用参数分支。只有草稿接受数字，计划在计算前返回 `invalid_params`。`pure.steps` 优先指向已启用动作 |
| `plan.shape_help` | `modeling_shape_help` | 只在已启用且已登记时优先展示新形状名，关闭时保留旧名。原始帮助版本 2 和其余七个未迁名称不变。类别、交接和目录示例采用对应入口的顶层参数。外部脚本迁移仍须核对 |
| `geometry.geo.apply_mods` | `modeling_modifier_bake`、`modeling_effect_bake` | 独立保留显式整栈固化。两种候选只固化指定项。原生对照确认整栈操作会替换网格，旧网格仍有用户时保留。切槽不得隐式请求这一步 |
| `geometry.geo.shade_auto` | `modeling_shade_auto` | 正常 35° 结果对齐。旧异常回退已移除。真实设锐边失败时恢复原着色和活动属性并报告，不拆边、不固化栈。共享网格也按单用户约束处理 |
| `geometry.geo.shade_flat` | `modeling_shade_flat` | 共享写入先拒绝。由使用方明确分离网格后，只改变所选对象，原共享用户保留。独立网格仍须区分原位写回和替换数据的差别 |
| `geometry.geo.recalc_normals` | `modeling_normals_recalc` | 共享写入先拒绝，明确分离后才重算。闭壳、开放壳与非流形历史样本的绕序对齐。新操作替换网格，使用方应刷新引用 |
| `geometry.geo.box` | `modeling_box_create` | 三轴区间换成毫米尺寸和中心。归属、倒角和平滑允许分步完成。后续失败保留已创建盒体、原始引用和失败原因，逐步核对回执 |
| `geometry.geo.cyl` | `modeling_cylinder_create` | 新建圆柱和圆台默认平直。外观件需要时另调 `modeling_shade_auto`，传 `angle_deg: 32`。16 段样本从 0 个平滑面变为 18 个，标记 32 条锐边，拓扑不变。旧脚本的默认参数仍需区分 |
| `geometry.geo.prism` | `modeling_prism_create` | 三轴与反向拉伸均有对照，归属和精修分步处理。后续失败时保留已成功的几何与引用 |
| `geometry.geo.loft` | `modeling_loft_create` | 禁止相邻重复截面，起点平移或反向后逐点完全相同也算重复。写入前拒绝，`migration.section_error.indices` 标明从 0 起的两个索引。近似但不同的环可以继续使用 |
| `geometry.geo.stack` | `modeling_stack_create` | `sections_mm` 接受 2 至 512 个毫米截面，位置须严格递增或严格递减。重复、折返、超限均拒绝。工厂测试覆盖降序 512 层，旧元组仍须转换 |
| `geometry.geo.hole_cut` | `modeling_hole_cut` | 单个轴向孔样本一致。需确定任意端点斜孔、批量切具合并与失败清理的支持范围 |
| `geometry.geo.slots_cut` | `modeling_slots_cut` | 旧入口和受保护入口都在带栈时拒绝，不自动固化。旧入口拒绝前不创建临时切具或集合。需要固化时使用独立且已明确授权的操作 |
| `geometry.geo.join` | `modeling_join_world_space` | 当前旧名已修正世界坐标。需核对显式消费、共享网格拒绝、旧参数与调用者引用失效，详见下文 8.4 |
| `geometry.surface.surface_spec_normalize` | `modeling_surface_spec_normalize` | 三类规格与哈希对齐。需确定旧 `(norm, errors)` 的消费者怎样处理统一回执，并保留内部计算依赖 |
| `geometry.surface.surface_mesh_data` | `modeling_surface_mesh_data` | 顶点和面索引对齐。需核对内存数组转 JSON 列表、计算预算拒绝及曲面对象构建与验证的内部依赖 |

以上 22 项中，形状和曲面共 6 个纯计算动作仍由旧模块提供算法。迁移公开调用时须查清这些内部依赖。即使静态清单没有命中 `shade_flat`、`recalc_normals` 或 `slots_cut` 的调用者，也仍要核查动态调用和外部脚本。每项均需补齐语义、结果、错误、副作用、输出结构和调用者迁移证据，经过用户明确批准与双人复核后再由集成负责人切换并验证旧名拒绝且场景不变。

如决定继续核验或保留独立用途，请按完整旧项记录适用范围和理由。若已满足替代条件却需延期，须另记用户原话及可追溯来源、具体旧名和受影响调用范围、期限、负责人、作者及不同的复核人。延期只适用于获准范围，不能兼作退役批准。当前无此记录。

### 10 项互补保留

| 旧项 | 保留用途和输出差异 |
| --- | --- |
| `plan.sculpt_setup` | 多模式配置还涉及动态拓扑和全局对称。单独重构、保留多级修改器或添加细分效果的写入范围不同 |
| `plan.blockout_base` | 配方生成一组对象，含独立镜像和可调倒角。单个基体或效果动作只返回对应步骤的资源 |
| `opt.analyze` | 只读分组分析返回优化候选，不消费来源对象 |
| `opt.join` | 按组处理，可预览、另存并逐组报告失败。世界坐标合并要求显式指定并消费目标 |
| `geometry.geo.bevel` | 旧立即倒角会固化已有栈。live 倒角保留可调修改器，独立立即倒角也不等同于整栈固化 |
| `geometry.geo.boolean` | 旧路径默认删除切具并固化。现场对照的受保护立即切割保留切具，live 布尔保留依赖 |
| `geometry.geo.mirror` | 旧函数复制基础网格，输出独立镜像对象。live Mirror 在原对象栈中求值 |
| `geometry.geo.linear_array` | 独立对象列表含原件。live Array 在单一对象上求值，独立新动作另列新建副本引用 |
| `geometry.blockout._add_bevel` | 旧白模内部助手只在正宽度时加 live 修改器，公开动作另返回资源引用和回执 |
| `geometry.blockout._mirror_object` | 旧白模助手固定局部 X 反射并处理世界变换，独立镜像和 live 效果各有自己的目标范围 |

## 9.8 DNN 稳定调用面的消费侧适配

### 边界与归属

- DNN change 拥有 `runtime/vision/**`、`src/features/dnn/**`、DNN 安装器／设置与推理后端；本任务不改其内部、模型、worker、runner、配置或下载行为。
- 现行 `vision_*` 保持自己的类别与调用面：经 `blender_op` 的公开稳定计划接口（`action=plan`，参数 `{op, args}`）调用，由 Gateway 的 host-local 分派执行。模型侧可见操作来自生成协议，而不是建模算子表。
- `vision_*` 不属于建模算子：不进入 `MODELING_ACTION_ENUM`、建模动作描述、建模资源锁、任务账本写入或 Q19 退役清单。建模开关打开或关闭都不改变其可见性与行为。
- 新 Operator 适配（`src/modeling/operators/adapters.ts` 及其同目录算子壳）只消费公开稳定面：工具侧类型经 `src/tools/op/index.ts` 公开导出，建模契约经 `src/contracts/modeling-op.ts`，策略选择器经 `src/modeling/rollout.ts`；不 import `runtime/vision/**`、`src/features/dnn/**` 或视觉内部模块，也不在适配器里维护第二份视觉 op 名单。

### 调用面与既有行为

| 类别 | op | 既有行为（9.8 保护） |
| --- | --- | --- |
| 纯 host-local 只读 | `vision_status`、`vision_help`、`vision_pass` | 不启动 worker、不需要 GUI 会话／lease／写作用域；DNN 关闭时 `vision_status` 报告 `worker.state=stopped` 与 `dnn.enabled=false`；`vision_pass` 的输入校验失败沿用其 `fallback` 字符串信封 |
| DNN 门（host-local） | `vision_detect`、`vision_infer` | 先走 `features.dnn`／切换／环境／backend／device／模型目录门；DNN 关闭时返回 `ok:false, stage:'config', code:'dnn_disabled', retryable:false`，不启动 worker、不下载模型 |
| worker 型输入校验 | `vision_analyze`、`vision_compare`、`vision_track` | 无 GUI 会话时先做输入校验；无效路径／空帧分别返回 `vision_invalid_image`／`vision_input_invalid`，不进入 worker |
| 自检 | `vision_selftest` | 保持公开策略中的 host-local／session-free／read-only 可见性；集成回归不触发 worker，以免在无模型／无用户环境时启动推理进程 |

公共策略（`shared/protocol/op-policy.generated.ts`）：`PLAN_HOST_LOCAL_OPS` 与 `PLAN_SESSION_FREE_OPS` 含全部 9 个 `vision_*`；`planGateMode(op, false)` 对它们返回 `{readOnly:true, sessionRead:false, needsSession:false}`。成功／失败结果均沿用既有 vision 信封字段（`ok`、`op`、`stage`、`code`、`message`、`error`、`root_cause`、`fix`、`fallback`、`evidence`、`retryable`），失败时顶层不带 `handle`／`loadedHandle`／`runtimeResolution`／`runner`／`blender`／`lease`／`session`。`blender_op` 的 `finishPlanResponse` 仍把原 Gateway 结果放在 `text` 的 JSON 中并附 `receipt.v2` 的 `envelope`。

### 保护回归与证据

- 文件：`tests/integration/js/modeling/vision-call-boundary.test.ts`。
- 方式：真实 Cordis Context + 真实 `@deepseek-ai/dsh-tools` ToolRegistry + 真实 `plugin.apply(ctx, config)` 注册六工具，经真实 SDK 的 `blender_op(action=plan)` 调用；在 `temp/test-artifacts/vision-call-boundary` 下以隔离 profile home／workdir／shared root 启动真实临时 Gateway（`lib/runtime/gateway.js`，`DSH_BLENDER_DNN=off`），不使用真实 Blender GUI、不联网、不调用付费服务、不读取真实密钥或用户资料、不下载模型。
- 覆盖：DSH Web 与 DSH Desktop 两种 profile 下分别验证建模开关关闭与开启；断言 `vision_*` 始终在 `blender_op` 枚举中且不重复、建模开启时只追加已注册 `modeling_*` H 动作、调用结果与直接 Gateway `/plan` 结果一致、无 GUI 会话（`/who` 无 session、lease 非活跃）、无建模账本目录／DB 生成、无 worker 启动；静态断言建模算子适配目录无 `runtime/vision`／`features/dnn` 内部 import 且无视觉 op 名称。
- 测试先于实现：本任务所需行为由既有视觉与 `blender_op` 路径已经提供，无需修改 `src/modeling/operators/adapters.ts` 或任何 vision 内部代码；先落地该保护测试并验证通过，防止后续建模改动或错误适配破坏边界。未为了测试通过调整 vision 内部、锁、主开关、生成物或既有断言。
- 精确验证：`node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/vision-call-boundary.test.ts` 退出 0。

### 跨 change 合流

- 并行 DNN change 的隔离基线测试不以本 change 为前置；建模新增的生成物（建模动作 enum、描述、schema 分支）不写入 DNN 基线策略与 `blender_op` 基础参数表，也不改写 `vision_*` 列表或既有视觉回执。
- 共用面（`contracts/source/op-policy.json`、`contracts/source/modeling.json`、生成协议、tool-surface、计数锁、`src/plugin.ts`／`plugin-lifecycle.ts`、`package.json`、`CHANGELOG`／docs）由集成 owner 在合流后串行运行生成器统一重算计数与锁测试；本任务不手改生成物、不写死合并后的计数，也不勾选任务清单。
- 未验边界：本集成测试不执行真实 DNN 推理／模型下载／GPU 路径，不替代 DNN change 自身的 worker、模型与运行时测试；`vision_selftest` 只验证可见性与策略；DSH Web／Desktop 的真实宿主安装验收由相应回放与双端任务另行记录。

## 8.4 world-space join：坐标语义行为修正与显式 breaking 迁移

本条目记录[任务 8.4](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md) 的 `modeling_join_world_space`、旧 `geo.join` 坐标修正与调用者迁移。集成负责人已将正式动作接到中央分派，见[公开路径工厂回归](../../tests/integration/blender/modeling/retired_names_runtime.py#L238)。[旧语义夹具](../../tests/integration/blender/modeling/legacy_geometry_semantics.py)保留[历史黄金记录](../../tests/fixtures/modeling/legacy-geometry-golden.json)的 `legacy_join_discards_world_transform`，单独验证当前修正结果。

### 行为修正（breaking）

- 旧 `geometry.geo.join(objs, name=None, coll=None, owner=None)` 直接合并基础网格并丢弃每个对象的 `matrix_world`：A 在世界 x[0,1]、B 基础数据 x[0,1] 但 `object.location.x=3` 时，旧结果只剩 x[0,1]（历史黄金记录 `legacy_join_discards_world_transform`）。
- 现在 `geometry.geo.join` 保留公开名称与调用签名，但实际行为改为坐标正确：把每个源对象的完整 `matrix_world`（平移、旋转、非均匀缩放；负行列式源自动翻转面绕序）烘焙进顶点，合并材质槽并重映射面 `material_index`，结果对象变换重置为单位阵；共享网格仅在无其他使用者时删除，异常发生在落盘前时不改写基础对象。旧错误语义不可经旧名调用，也不提供隐藏 alias。
- 正式动作 `modeling_join_world_space` 的几何内核位于 `blender/python/dsh_blender_runtime/modeling/immediate/join.py`，正式受保护入口为 `blender/python/dsh_blender_runtime/modeling/actions/protected_join.py` 的 `protected_join.execute(op, value, trusted, *, scene=None)`。输入是闭合 schema：`targets` 为有序互异对象资源列表且至少 2 项，`persistence` 必须为 `bake`，`consume_sources` 必须显式传 `true`，可选 `name` 为非空文本；禁止 `owner` 覆盖及任何旧语义字段（如 `apply_transform`、`preserve_world`），缺少或隐式消耗直接 `invalid_params`。
- 写入保护：仅接受可信 caller／活跃已授权 session／独占 `exclusive` scope；`protected_join.execute` 生成并校验真实 WritePlan，经 `guarded_write.submit_coordinated` 串行执行，先用 `recovery.begin_scoped_transaction` 捕获包含全部目标对象与网格的检查点；缺真实写计划或检查点时不执行任何破坏性写。写后记录 post state 并用真实 `evaluated` 观察与依赖摘要验证提交；失败时按检查点可靠补偿，无法补偿则持久标记 `needs_recovery` 与资源 taint，后续写入 fail-closed。
- 回执：`targets` 覆盖原始有序列表，`affected` 为首个主对象推进后的新引用加其余被消耗对象引用；`observations` 与 `artifacts` 来自真实 evaluated 观察（`obs-<id>` 绑定观察摘要）；`plan` 标记 `exclusive_scope=true` 并列出读、写、消费、删除集，`intent.persistence="bake"`。首个目标保留稳定资源 ID 与 `dsh.owner`，revision 前进 1；其余源对象及其独占网格被消费 tombstone，旧引用解析为 `modeling_resource_missing`，旧 revision 为 `modeling_revision_conflict`。
- 拒绝：空或单目标、重复 targets、非对象引用、非网格对象、带 modifier／子对象／父对象的目标、共享网格（`users != 1`）均在任何写入前拒绝；未知动作名（含旧别名 `modeling_join`）返回 `unsupported`。缺少可信上下文、非独占 scope、过期或缺失引用均保守失败。

### 影响调用者

- 任何依赖 `geo.join` 只合并基础局部坐标、或期待其它对象世界变换被静默丢弃的调用者都受 breaking 影响：合并结果位于世界坐标，结果对象变换为单位阵，先前挂在结果对象上的变换不再参与二次变换。
- 仍需要“局部数据坐标合并”的调用者必须先显式把各对象变换烘焙或清零（使 `matrix_world == identity`）再调用 `geo.join` 或正式 join；两者都不提供旧错误语义选项或兼容开关。
- 带 modifier 的源对象不会被静默丢 modifier：先显式固化或移除 modifier 再走正式动作；共享网格、带子对象或父对象的目标先拆分或解除关系。

### 迁移方式

1. 为待合并对象及其独占网格建立稳定引用：通过 `resources.adopt(mesh, "mesh")` 与 `resources.adopt(ob, "object")`（或既有内核引用）。
2. 构造新调用：`from dsh_blender_runtime.modeling.actions import protected_join`，调用 `protected_join.execute("modeling_join_world_space", {"targets": [base_ref, other_ref, ...], "persistence": "bake", "consume_sources": True, "name"?: "..."}, trusted_context, scene=scene)`；`trusted_context` 必须包含可信 `caller`（`main`／`sub`）、活跃且已授权的 `session` 以及 `{"id": session_id, "kind": "exclusive"}` 写 scope；全部 `targets` 为 `ResourceRef`，首个目标为结果对象。
3. 始终使用回执 `affected[0]`／`joined.base` 的新对象引用与 `joined.mesh` 的新网格引用；不要复用旧 revision 或已消费源引用。`joined.sources` 记录每个源的顶点／面／三角面／材质归属，`joined.materials` 为合并后的槽顺序。
4. 中央分派已接入 `modeling_join_world_space`。旧 `geometry.geo.join` 保留自身调用签名并使用修正后的坐标语义，不提供旧错误行为的兼容开关。

### 接线边界

- 集成负责人维护源契约、生成协议、目录、路由和注册表。公开路径已经接通，可见性仍受运行时开关和就绪条件限制。
- 坐标修正已生效，`geometry.geo.join` 仍有调用入口。8.10 尚无获准切换的旧名，8.11 仍需核对调用者和批准范围。

### 回归证据

- 精确命令：`node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/join_world_space.py` 与 `node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/legacy_geometry_semantics.py`（真实 Blender 4.2.23 隔离背景进程，factory startup）。
- 覆盖：旧例 A/B 的世界范围 `[0,1]`＋`[3,4]` 与顶点／三角面／材质槽／面归属／`dsh.owner`／资源引用与 tombstone；旋转＋非均匀缩放对象矩阵回归（含源与结果边界、体积、材质归属、重命名与 owner 保留）；负行列式镜像源绕序修正；`geo.join` 世界坐标、旋转／非均匀缩放／镜像／材质／共享网格保留与异常安全回归；拒绝例（旧别名、旧语义字段、`owner`、缺失／false `consume_sources`、非 bake persistence、单目标、空／重复 targets、非对象引用、非网格、带 modifier、带子对象、共享网格、缺失或过期引用、上下文与 scope 拒绝、检查点不可用拒绝、公开旧名拒绝）；异常恢复（破坏性删除前失败可靠补偿并恢复场景，删除后失败标记 `needs_recovery` 与 taint 且重试 fail-closed）；迁移文档与 CHANGELOG 契约断言。
- 红绿记录：实现前该 fixture 在真实 Blender 4.2.23 因缺少 `protected_join` 与旧 `geo.join` 丢变换失败（红例提交 `ce5c5f4`）；实现后同命令退出 0。
