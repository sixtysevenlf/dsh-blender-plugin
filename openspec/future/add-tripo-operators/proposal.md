# Proposal — 把 TripoModule 暴露为 Agent 算子

## Why

`add-tripo-module` 提供 host 侧实现，但 Agent 还看不到任何 Tripo 能力。需要一层薄算子和可发现目录把官方生成与后期处理交给现有 `blender_op`；同时这些调用会消耗 credits、却不修改 Blender 场景，不能伪装成只读 host-local op，也不该占 Blender 写租约。

## What Changes

- 在 `blender_op action=plan` 下新增 `tripo` family，**不新增第七个模型工具**。任务型 capability 由 `contracts/source/tripo.json` 投影为 `tripo_<capability>` 算子；另提供 `tripo_status`、`tripo_catalog`、`tripo_balance`、`tripo_task_get`、`tripo_task_list`、`tripo_wait` 与 `tripo_import`。薄算子只做协议适配，全部调用 `TripoModule` 接口，不直接发 HTTP。
- `tripo_catalog` 可发现官方 H/P 系列 text/image/multiview→3D、四边面/PBR/纹理/多视图参数及全部现行任务型生成、图像、模型处理、网格、绑定/动画/重定向能力；`tripo_status`/`balance`/任务查询不创建任务。默认 model、PBR 等以模块清单为准，不照抄 CLI 默认。
- 新增显式 **`hostEffectOps` 算子类别**：可计费提交在 Gateway/host 侧不需要 Blender GUI 或写租约，但**不是只读**，必须有独立的费用确认门。首次调用任一任务型算子且未带 `confirm:true` 时只返回规范化请求与将消耗 credits 的确认回执，不发创建请求；带 `confirm:true` 才调用模块提交。失败/不确定结果原样归一化，不自动重放。
- `tripo_import` 是唯一改变 Blender 场景的 Tripo 算子：只接受本模块已落盘的任务产物引用，走现有 ready session + write grant/lease 和既有 Blender 导入路径，不另写网格加载器，也不暴露任意路径导入。
- 更新声明式策略、catalog、错误与计数生成：`/plan` 与 host 对 host-effect、host-local 只读和普通 Blender 写 op 使用同一分类；三态门禁不因跳过 session 就把付费操作标成只读。计数从源重算并更新文档，保留六工具/25 命令/协议边界。
- 产物已由模块默认写入当前工作区；本 change **不改 Agent prompt、persona、skill、preset 或任何保存位置提示**，不增加模型库、资产列表或 mention。

## Capabilities

### New Capabilities

- `blender/tripo-operators`: Agent 可见的 Tripo family、manifest 投影命名、费用确认、异步任务/导入算子行为与可发现元数据。

### Modified Capabilities

- `blender/tool-surface`: `blender_op.op` 生成 enum/catalog 加入 `tripo_*`；明确它们是 host 侧扩展能力，不新增工具名，也不进入 addon/Python dispatch。
- `plan-op-dispatch`: 新增 host-effect 门类并纳入生成策略；host-effect 不需会话/Blender 租约但不是只读、仍需费用确认；只读 Tripo ops 保持 session-free，`tripo_import` 仍是 Blender 写 op。
- `repo-contracts`: 计数与公开 op 契约从 manifest 派生，加入 tripo family 后更新派生计数/文档/夹具，不再把 36 family / 239 op 写死为永久常量。

## Impact

- 依赖 `add-tripo-module` 的接口与 `contracts/source/tripo.json`；本 change 只实现 adapter/投影/策略/导入接线，不重复 transport、任务状态或凭据存储。
- 预计影响 `contracts/source/{catalog,op-policy,errors}.json`，`scripts/gen/{catalog,tools,op-policy,errors,tripo}.mjs` 与生成物 `runtime/catalog/data.generated.ts`、`shared/protocol/{op-policy,tool-surface}.generated.ts`、错误/计数投影；`runtime/tripo/operators*`、`runtime/core/plan-dispatch.ts`、`runtime/core/engine/assemble.ts`、`/plan` 门控和 host `src/tools/op/**`。
- 不新增模型工具、addon command、HTTP 路由或协议版本；不改 `tripo_module` 产物默认目录。新增 catalog `tripo` family 与由 manifest 决定数量的 op，因此家族/op 计数与文档会上升，具体值由生成器产出并锁定，不能手改生成物。
- 测试：manifest→catalog/enum 对拍、费用确认零请求、host-effect 门禁、无 Blender 会话提交/查询、导入需要 grant/lease、错误码透传与计数一致性；更新架构/教程/CHANGELOG，保留中英文同步。
