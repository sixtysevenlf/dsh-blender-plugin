# 算子迁移记录

本文件记录[重建 Agent 建模工作流](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)各迁移波的消费侧边界、替代关系与回归证据。不同纵向片只追加自己负责的条目；当前记录 9.8 对 DNN 稳定调用面的消费侧适配与跨 change 合流回归，不代替 6.x 的旧建模算子迁移清单，也不把 `vision_*` 纳入 Q19 退役规则。

关联：[旧建模算子迁移与退役台账](operator-retirement-ledger.md) 记录 8.1 版本化旧算子分类、证据与批准状态；[高风险缺陷分类策略](high-risk-policy.md) 记录 `high-risk-v1` 的分类原则与开发者批准边界。本页 9.8 仅记录 DNN 稳定调用面的消费侧适配，不改变上述台账的未验状态或高风险策略的批准范围。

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
