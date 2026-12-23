# Design — Tripo Agent 算子与 host-effect 门禁

## Context

`add-tripo-module` 提供 host 侧 `TripoModule`：`catalog/prepare/submit/task/tasks/wait/account` 与 host-only `connections`，产物默认落工作区。现有 `blender_op action=plan` 通过 `contracts/source/catalog.json` → 生成 `runtime/catalog/data.generated.ts` / `shared/protocol/tool-surface.generated.ts`；`op-policy.json` 生成 Gateway 与 host 共享的 `planGateMode`。现有 `hostLocalOps`/只读集合都被当作 `readOnly` 且跳过会话与租约，不适合会扣 credits 的提交。

## Goals / Non-Goals

**Goals:**
- Agent 只经 `blender_op` 发现/调用全部 Tripo 任务能力与必要控制；无新模型工具。
- 声明式门禁分清只读查询、付费 host-effect、Blender 写；host 与 Gateway 不写第二份名单。
- 薄算子只适配协议；所有真实校验/提交/任务逻辑仍在 TripoModule。

**Non-Goals:**
- 不改 TripoModule API/transport/存储，不增加模型库/选择引用；不改 UI、RPC、addon 或 Python 网格算法。
- 不修改任何 Agent prompt/persona/skill/preset；不强调“保存到工作区”。
- 不实现 OAuth、CLI、官方未文档化的 cancel。

## Decisions

### D1. 一个 `tripo` family，由 manifest 投影任务算子

`contracts/source/tripo.json` 继续是任务 capability 唯一真源。`scripts/gen/tripo.mjs` 产出给 catalog/op-policy/tools 使用的投影；`contracts/source/catalog.json` 只声明 `tripo` family 的描述、固定控制 ops 与 `manifest: "tripo"` 引用，`scripts/gen/catalog.mjs` 在生成时把每个任务 capability 投影为 `tripo_<capability>`，把结果写入 `data.generated.ts` 的 op 顺序/公开名与工具 enum。不得在 catalog.json 再手写一份任务 op 名或参数规则。`contracts/derived/ops.json`（Python dispatch 地址表）不包含 Tripo host ops；`tripo_import` 若需要 Python 侧单入口，只登记其明确的 Blender helper，不把全部 Tripo ops 塞进 Python。

固定控制面：
- 只读：`tripo_status`、`tripo_catalog`、`tripo_balance`、`tripo_task_get`、`tripo_task_list`、`tripo_wait`；
- host-effect：每个任务 capability 对应 `tripo_<capability>`；初始清单示例 `tripo_text_to_model`、`tripo_image_to_model`、`tripo_multiview_to_model`、`tripo_texture_model`、`tripo_convert_model`、`tripo_rig_model`、`tripo_retarget_animation`，最终以清单投影为准；
- Blender 写：`tripo_import`。

`tripo_catalog` 的描述来自 manifest 的族级摘要和模型/参数说明，不新增每 op 的手写提示词；`tripo_task_list` 只是本地最近任务元数据，不读 usage history、不冒充云模型库。

### D2. 三层 adapter 与调用流程

1. **只读 host-local adapter**：`tripo_status`/`catalog` 不联网或只读环境状态；`balance`/`task_get`/`wait` 委托模块的只读方法。`tripo_wait` 只做有界等待（建议默认/上限 30s 且不超过 host tool timeout），不建 queue、不持 Blender lease，超时只返回当前状态。
2. **付费 host-effect adapter**：所有 manifest 任务算子入口共同调用一个 helper：`module.prepare({capability,input,params,outputDir?})` → 校验/规范化；若无 `confirm:true`，返回 `tripo_confirmation_required`（不是 task/ref，不产生 credits）；有 `confirm:true` 才 `module.submit(...)` 一次并格式化回执。`prepare` 由模块拥有，所以算子不复制模型矩阵。确认回执带 capability、model、关键非敏感选项、官方可能计费的说明，绝不带 key。提交后只返回 module 的任务视图；`submission_uncertain`/限流/失败原样透传。
3. **Blender 写 adapter**：`tripo_import` 走现有写授权，host 侧解析 module 的任务记录（`stored` + artifact role）后调用既有 Blender 导入 helper。只允许模块登记的本地产物；拒绝未登记的路径/URL。导入不调用 Tripo API，不新增下载/资产库。

`runtime/tripo/operators.ts`（或同职责的单文件）是唯一 plan→module adapter。`plan-dispatch.ts` 像现有 `visionOp` 一样接收注入的 host ops 入口；`assemble.ts` 仅传递已装配的 TripoModule。host 工具 `src/tools/op/**` 不 import Gateway runtime 内部，继续走 `/plan`。

### D3. 声明式 host-effect 门禁，不复用只读语义

`contracts/source/op-policy.json` 增加 `hostEffectOps`，生成 `PLAN_HOST_EFFECT_OPS`/`PLAN_HOST_EFFECT`。生成器断言：host-effect 与 `readOnlyOps`、`hostLocalOps`、`sessionFreeOps`、host-local 只读集合互斥，且每个 host-effect 名是真实 catalog public op。分类表：

| 类别 | 需要 Blender 会话 | 占用 Blender 写租约 | 语义 |
| --- | --- | --- | --- |
| 只读 Tripo 控制 op（纳入只读 host-local/session-free） | 否 | 否 | 不扣费，不写场景 |
| Tripo 任务 op（`hostEffectOps`） | 否 | 否 | 外部副作用/扣 credits；必须 `confirm:true` |
| `tripo_import`（普通写 op） | 是 | 是，按既有 grant | 只写当前场景 |

`planGateMode` 返回值增加显式的 `hostEffect`（或等价判定），host-effect 的 `readOnly=false`、`sessionRead=false`、`needsSession=false`。`planRequestBody` 仅在普通 Blender 写路径附加 `write_scope`，host-effect 不附加。Gateway middleware 对 host-effect 跳过 session/lease gate，但把请求交给 host-effect adapter 的确认门；不要在 `isReadOnlyRouteOp` 里把 host-effect 当只读返回 true。现有 `vision_*`/只读/catalog/写路径结果不变。

### D4. 错误与输出映射

`contracts/source/errors.json` 收录 Tripo 对外稳定码：`tripo_not_connected`、`tripo_region_unavailable`、`tripo_invalid_request`、`tripo_capability_unsupported`、`tripo_model_unsupported`、`tripo_confirmation_required`、`tripo_insufficient_balance`、`tripo_output_expired`、`tripo_submission_uncertain`、`tripo_artifact_unavailable` 等，stage 统一 `tripo`，retryable 按语义。算子 adapter 将模块失败转为既有 canonical failure envelope + 文本，成功保留 task ref/status/localStatus/artifacts/costs；不把上游原始响应或认证头泄漏到回执。未知内部异常不伪装成 Tripo 业务码。

### D5. `tripo_import` 只做已验证产物的 Blender 导入

`tripo_import` 的正常写 gate 由既有 session/lease 机制处理，不因名字前缀绕过。过了 gate 后 host adapter 用 `module.task(ref)` 确认 task 已 `stored`、选择请求的 artifact role（默认主模型），并只把该模块记录里的绝对本地路径交给既有 Blender 导入 helper/算子。导入 helper 与 `blender_py` 可用路径共享加载器，不另写 glTF/FBX 解析。它不重新下载、不写工作区资产库；导入报告对象/集合名与源 task ref。具体 Python helper 名在实现时沿现有资产导入/算子接线选择，不改算法。

### D6. 生成器、计数与文档

扩展 `scripts/gen/tripo.mjs`、`catalog.mjs`、`tools.mjs`、`op-policy.mjs`、`errors.mjs` 及 `gen.mjs` 顺序；`counts.json`、`tests/fixtures/public-contract.json`、工具 enum 与文档数字从派生结果更新。`scripts/checks/contracts.mjs` 检查手写旧数字/名单；`tests/unit/js/contract/*` 对拍 runtime PLAN_CATALOG、工具 enum、host/Gateway policy。测试路径约定 `tests/unit/js/tripo/ops*.test.ts` 与现有 contract 测试目录；不得手改 generated。

## Risks / Trade-offs

- **付费操作被误当只读或写 op** → host-effect 与只读集合互斥的生成期断言、Gateway/host 矩阵测试、adapter 确认门三层；未知新 op 不会默认为 host-effect。
- **Agent 多调用一次确认导致重复提交** → 无 confirm 永不 POST；有 confirm 每次是新的显式子意图，不缓存“已同意”或自动重试。结果不确定时提示核对而非让模型自动重点。
- **`tripo_import` 成为任意文件读取/代码执行口** → 只接受模块登记且 localStatus=stored 的 artifact ref/role，不接受 URL/路径；写权限仍由会话 owner/grant 门把守。
- **生成目录计数漂移** → manifest 单一真源，运行时 catalog/工具 enum/计数全部生成并对拍；更新/撤销能力无需在 adapter 手删多处。
- **提示词/UI 膨胀** → 显式非目标与测试：Agent prompts/skills/presets 无 diff；不注册 asset/library/mention 类 op。

## Migration Plan

依赖 `add-tripo-module` 先落地。算子只在宿主策略/catalog 新增 family；旧 op 无删除、无参数改名。可回滚生成源并重新生成以撤回 Tripo ops；用户任务/工作区文件不受影响。

## Open Questions

（无会改变规格或任务拆分的未决问题；`tripo_import` 复用的具体既有 Blender helper 名在 apply 时按实际代码接线选择，不改变行为契约。）
