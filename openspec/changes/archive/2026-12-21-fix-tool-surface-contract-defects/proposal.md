# Proposal

## Why

`blender-all` 的马克杯实测暴露出一组同源的契约缺陷：模型看到的工具声明、宿主参数/输出校验、Gateway 分派与 Python 内核在 3.1 重构后没有完全对齐。结果是真实存在的算子被客户端提前拒绝、成功抓到的图片被输出 schema 拒收、文档承诺的参数形态被校验器拒绝，而某些非法组合反而被静默改写为另一种操作；模型被迫读源码并退回 inline `blender_py`，正式工具面的可发现性和可验证性受损。归档前的 preset 契约测试只检查了生成物与声明文本自洽，没有检查生成物是否符合运行时真实接受的输入和返回；扩展实测在同一会话制作骰子和多肉盆栽时再次复现并发现更多同类问题，因此现在需要一次跨工具的统一修复。

## What Changes

- 纠正 `blender_op.op` 的生成来源：plan 使用 catalog family 的公开全名（`prefix + op`），并入 Gateway 实际接受的三个元 op（`catalog`、`catalog_help`、`help_all`）与 tools.json 声明的 loop/opt/preset 子动作；移除没有真实处理器的裸动词。生成 enum 从错误的 140 项变为覆盖 238 个不同公开名＋3 个元 op＋13 个仅子动作名（共 254 个不同值），并继续用运行时 catalog 做对拍。
- `blender_op` 在运行时按 `action` 校验子动作：`opt/help` 真正返回帮助；`loop/opt/preset` 不再把不匹配的子动作静默落到 status/analyze；`plan` 对子动作专有名字给出可执行的 invalid_params 指引。
- 统一图片回传契约：六个工具成功 schema 中的 `image` 与 `images[]` 改为真实的 `AttachmentRef` 对象（`attachmentId/mediaType/bytes/width/height/name?`），与 UI/模型 renderer 的透传语义一致；覆盖 `blender_see` 的 viewport/camera/custom/full/sequence、`blender_py` 默认 `see=true`、`blender_op` plan 的 `attach_images` 及自动附图算子。
- 让各工具的声明参数与运行时一致：`blender_run` 的 `camera` 接受文档中的布尔 `true` 或相机名，tune 的 `args` 接受参数对象（兼容 JSON 字符串），并把文档承诺的 headless 字段 `shots/expect/hard_exit/gpu/run_id` 纳入 `tools.json`；`blender_op action=preset` 的 `data` 同时接受 JSON 字符串和对象，不再对已通过宿主校验的对象执行 `JSON.parse(String(obj))`。
- 修复迁移遗留的执行断链并统一 headless：`blender_py(file=...)` 调用现有的 `K.paths.run`；headless 把已有完整引擎的选项规范化、前导、执行、`expect`/`shots` 判定、产物与失败分类抽成唯一核心，Queue 的 headless executor 只做生命周期 adapter，同步 `/headless` 也只包同一核心。`workdir` 与 `script_file` 前导改用 `K.paths.win_path`，初始化失败 fail-closed；公开 `blender_run(kind=headless)` 真实消费文档化的 `expect/hard_exit/gpu/run_id` 等字段，不再维护会漂移的第二套简化 CLI 拼装或让核心内部再向 Queue 转交作业。`shots` 块必须经与 GUI/asJob 相同的 `K.api("render.qc_render")["render_views"]` 入口调用（preload 的 `import` 不会把模块函数名注入脚本 globals），且 `DSH_SHOTS` 的 `ok:false` 必须映射为 `script_error` 失败，不能以 exit 0/completed 静默成功。
- 在 `/plan` 的声明式 gate 中区分“只读但需要会话的 Blender 检查”与“本就不需要 GUI 会话的本地 op”：catalog 读取、host-local `vision_*`、本地依赖检查与渲染标志读取在未 attach 时也能到达自己的真实处理器并返回其结果或领域内失败，而不是统一的 `session_unavailable`；写操作与需要在场景中执行的只读算子仍走原有授权。
- 修复 `montage` 的声明式分派：按 Python `montage` API 的实际参数与返回类型调用，接受 catalog/文档承诺的 `images`（并兼容 `paths` 别名）等字段，序列化返回结果；改正冲突的文档示例。
- 为生成物、DSH 实际校验器、host 工具和 Gateway/Python 路径补齐契约回归测试与文档，使任何工具声明与运行时不一致都会在 gate 失败；不改变六个工具名、36 family / 239 op、25/26 addon 命令、29 路由、protocol 13。

**爆炸半径只限六个公开工具的产品行为。** 用户或模型可观察到的改动仅发生在 `blender_session`、`blender_op`、`blender_py`、`blender_see`、`blender_run`、`blender_inspect` 的入参、回执、错误或执行结果上。为让这六个工具按文档工作，必然要配套修改其共享 schema/生成器、host 适配、`/plan` gate 与既有内核 helper 的调用点；这些是支持性改动，不新增工具、action、算子、路由、配置项或产品能力，也不改任何算子的建模/渲染算法或 Python 公共签名。

## Capabilities

### New Capabilities

（无。本次只纠正现有工具面、分派与生成契约，不新增工具或产品能力。）

### Modified Capabilities

- `blender/tool-surface`: 修正 `blender_op.op` 生成 enum；明确图片附件对象输出；新增工具参数/文件执行/headless 参数与运行时一致的契约要求。
- `plan-op-dispatch`: 明确会话无关本地 plan op 绕过只读会话门，并要求特殊 plan 处理器（如 montage）遵守目标 Python API 的真实调用形状。
- `repo-contracts`: 生成物必须与运行时公开名、DSH 校验器和真实返回形状语义对拍，不能只与错误的声明副本自测。

## Impact

- 影响 `contracts/source/tools.json`、`contracts/source/op-policy.json`、`scripts/gen/tools.mjs` 及由其生成的 `shared/protocol/tool-surface.generated.ts`、`shared/protocol/op-policy.generated.ts`。
- 影响 host `src/tools/{run,session,op,py,see}/` 与其共享 `src/utils/image.ts`、`src/surfaces/core/render.ts` 合同；Gateway 侧只动支持这六个工具的最小适配点：`runtime/http/middleware.ts`（仅 `/plan` 的显式 session-free 判定）、`runtime/core/dispatcher/plan-call.ts`（仅 montage 边界适配）、`runtime/core/engine-api/act.ts`（仅 file 模式调用既有 `K.paths.run`）、`runtime/core/scripts.ts`（workdir/script_file 前导调用既有 `K.paths.win_path`，shots 走 `K.api("render.qc_render")["render_views"]` canonical 入口），以及 headless 单一核心的抽整与失败收口：`runtime/execution/headless/**`、`runtime/services/jobs/executors/**`、`runtime/services/jobs/model.ts` 的 result 错误映射（如需）、`runtime/gateway/build.ts` 与引擎装配。Queue 的调度、优先级、容量、租约与 render-cache 语义不变；不改 `blender/python/dsh_blender_runtime/**` 的公共 API、算子实现或 worker 算法。
- 不新增依赖、不改服务端口/协议版本、不改变生成文件清单；主要是行为纠正和契约收紧。删除的 enum 值从未能成功执行；合法公开名与 action 集合不减少，按文档调用者不构成破坏性迁移。
- 文档：`docs/操作教程.md` 的 montage 参数示例、有关 `K.run`/路径 helper 的说明及 `MIGRATIONS.md`/架构 map 中与本修复有关的条目需同步；测试主要在 `tests/unit/js/contract/` 的生成物/工具执行测试、相关 runtime 单元与集成测试。
- 9.3 验收为消除既有 ignored `temp/` 证据对 gate 的误报，只在 `config/plan-ids.json`、`scripts/check-plan-ids.mjs`、`scripts/check-ports.mjs` 的最小忽略列表补入 `temp`；扫描器改由 git 可见文件集驱动的根因修复不在本 change 实施，单独记录在 `openspec/future/gitignore-aware-gate-scans/`。
- 本次 9.5 E 只修正 `shotsBlock` 的 canonical `K.api` 调用并补 `DSH_SHOTS ok:false` 的失败收口；把“统一 TS 侧生成 Python 调用模板 / 防止未来片段再写 preload 裸名”的结构性防护作为根因后续记录在 `openspec/future/canonical-python-api-call-generation/`，不在本 change 实施。
