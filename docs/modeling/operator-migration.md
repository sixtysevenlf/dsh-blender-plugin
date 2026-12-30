# 算子迁移记录

本文件记录[重建 Agent 建模工作流](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)各迁移波的消费侧边界、替代关系与回归证据。不同纵向片只追加自己负责的条目；当前记录 9.8 对 DNN 稳定调用面的消费侧适配与跨 change 合流回归，不代替 6.x 的旧建模算子迁移清单，也不把 `vision_*` 纳入 Q19 退役规则。

关联：[旧建模算子迁移与退役台账](operator-retirement-ledger.md) 记录 8.1 版本化旧算子分类、证据与批准状态；[高风险缺陷分类策略](high-risk-policy.md) 记录 `high-risk-v1` 的分类原则与开发者批准边界。本页 9.8 仅记录 DNN 稳定调用面的消费侧适配，不改变上述台账的未验状态或高风险策略的批准范围。

## 8.8 首方配方和 8.9 能力发现

`blender_op` 注册时根据宿主配置和安装内容组合 8 个任务动作、48 个场景动作和 6 个纯计算动作。运行中可通过 `op=catalog, args={family:'modeling'}` 查当前有效交集。指定 `args.op` 可查单个动作的完整参数、角色、错误和持久化选项。

启用 8.8 后，五个原计划名 `blockout_base`、`blockout_batch`、`shape_revolve`、`plan_build`、`pipe_run` 由插件注册入口保留并转至受监督的 `/act`。同一进程中撤销开关或缺少实现时拒绝执行。配方的输入格式、预览限制和开关依赖见[用户指南](user-guide.md)。其余车辆、装配等调用方需分别核对，不能据此认定所有旧调用都已替换。

生产装配和撤销见 `tests/integration/js/modeling/kernel-transport.test.ts`，独占授权和断连见 `tests/integration/js/modeling/recipe-transport.test.ts`，Blender 真实 API 结果见 `tests/integration/blender/modeling/recipe_entry.py`。签署退役、解除兼容或批准延期均需另行记录。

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

本条目对应[任务 8.4](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)，记录正式 `modeling_join_world_space` 受保护入口、旧 `geo.join` 修正、真实 Blender 4.2 回归与迁移说明。契约声明、生成物、Host 描述与中央分派接线由集成 owner 负责；本提交提供可被中央分派调用的 `protected_join.execute(op, value, trusted, *, scene=None)`。旧 [1.2 黄金语义夹具](../../tests/integration/blender/modeling/legacy_geometry_semantics.py) 仍保留原黄金文件 `tests/fixtures/modeling/legacy-geometry-golden.json` 的 `legacy_join_discards_world_transform` 历史缺陷记录，不改写 1.2 历史证据。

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

- 协议与生成物：`contracts/source/modeling.json`、`contracts/source/**`、`contracts/derived/**`、`shared/protocol/**`、`runtime/catalog/data.generated.ts`、`runtime/core/dispatcher/routes.generated.ts`、`blender/python/dsh_blender_runtime/generated/registry.py` 与 Host 描述由集成 owner 按 4.0 生成器流程接线；本次不改契约、生成器、TS、OpenSpec 或计数锁。
- 未退役任何旧名：8.10 的旧建模名退役、迁移台账勾选、算子目录／帮助／计数更新均未执行；8.3 的其它立即几何搬移未混入本提交。

### 回归证据

- 精确命令：`node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/join_world_space.py` 与 `node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/legacy_geometry_semantics.py`（真实 Blender 4.2.23 隔离背景进程，factory startup）。
- 覆盖：旧例 A/B 的世界范围 `[0,1]`＋`[3,4]` 与顶点／三角面／材质槽／面归属／`dsh.owner`／资源引用与 tombstone；旋转＋非均匀缩放对象矩阵回归（含源与结果边界、体积、材质归属、重命名与 owner 保留）；负行列式镜像源绕序修正；`geo.join` 世界坐标、旋转／非均匀缩放／镜像／材质／共享网格保留与异常安全回归；拒绝例（旧别名、旧语义字段、`owner`、缺失／false `consume_sources`、非 bake persistence、单目标、空／重复 targets、非对象引用、非网格、带 modifier、带子对象、共享网格、缺失或过期引用、上下文与 scope 拒绝、检查点不可用拒绝、公开旧名拒绝）；异常恢复（破坏性删除前失败可靠补偿并恢复场景，删除后失败标记 `needs_recovery` 与 taint 且重试 fail-closed）；迁移文档与 CHANGELOG 契约断言。
- 红绿记录：实现前该 fixture 在真实 Blender 4.2.23 因缺少 `protected_join` 与旧 `geo.join` 丢变换失败（红例提交 `ce5c5f4`）；实现后同命令退出 0。
