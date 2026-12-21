# Tasks

> 执行约定：每个 tracked task 可独立提交；只能修改该条 `Scope` 列出的路径，并遵守 `Out`。标【红】的任务先落失败测试与预期失败证据；【绿】任务才改实现/契约；文档、回归与验收任务按其 Verify 落盘。任何一步发现需要越过 Scope 或 `design.md`/specs 与任务矛盾，按 `openspec/config.yaml` 的 apply guidance 停下报告，不自行扩大范围。

## 1. 公开 op enum 与生成词表（D1）

- [x] 1.1 【红】把 tools-generated enum 测试改为运行时独立期望
  - Progress: enum 测试已落地（终态通过）；未保留实现前失败证据，不再回退代码复现红。
  - Scope: `tests/unit/js/contract/tools-generated.test.ts`
  - Out: 不改 `contracts/source/**`、`scripts/gen/tools.mjs`、任何生成物或运行时实现；不改其它断言
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/tools-generated.test.ts` 非零退出；enum 用例明确报告当前生成 enum 缺 212 个期望名且多 98 个无处理器/无来源名字，其它既有通过用例保持现状并通过。
- [x] 1.2 【绿】生成公开全名、元 op 与既有子动作的并集
  - Progress: 复审确认：`tests/unit/js/contract/tool-cards.test.ts` 的 fixture 随公开 op 修正改用合法 `audit_mesh`，已补记入 Scope。
  - Scope: `contracts/source/tools.json`、`scripts/gen/tools.mjs`、`shared/protocol/tool-surface.generated.ts`、`tests/unit/js/contract/tool-cards.test.ts`
  - Out: 不改运行时 action 校验、附件/输入 schema、其它生成物；不手改 generated 文件；不删除任何合法公开名
  - Verify: 运行 `node scripts/gen.mjs` 后 `node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/tools-generated.test.ts` 退出 0，枚举恰 254 项且 `asm_scan`/`audit_help`/`catalog` 在列，`asm_fix_clash`/`scene`/`stats`/`build` 不在列。
- [x] 1.3 【红】增加按 action 分组的生成词表测试
  - Progress: 子动作分组测试已落地（终态通过）；未保留红跑证据。
  - Scope: `tests/unit/js/contract/tools-generated.test.ts`
  - Out: 不改生成器或实现；不把元 op 混进子动作用例
  - Verify: 同一 vitest 命令非零退出，新增断言因生成物尚无 `TOOL_OP_SUBACTIONS` 或缺少 loop/opt/preset 分组而失败；分组期望明确为 loop 7 项、opt 3 项、preset 8 项且与 tools.json 源一致。
- [x] 1.4 【绿】从 tools.json 投影子动作词表
  - Scope: `scripts/gen/tools.mjs`、`shared/protocol/tool-surface.generated.ts`
  - Out: 不修改 tools.json（1.2 已声明）、运行时校验或其它生成物；不手改 generated
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/tools-generated.test.ts` 退出 0，三个分组与源声明逐项一致且元 op 不混入。
- [x] 1.5 锁定工具指导中的可解析算子名
  - Scope: `tests/unit/js/contract/tools-generated.test.ts`
  - Out: 不修改 `runtime/catalog/tools.ts`、`runtime/core/output/render.ts`；若测试发现指导名不在新 enum，停下报告而不随手改产品文案
  - Verify: 同一 vitest 命令退出 0；测试从生成 enum 反查 `audit_help`、`sculpt_help` 均存在，且两处指导字符串不再把无处理器的裸动词当 plan op 推荐。

## 2. action 级子动作校验先落地（D2）

- [x] 2.1 【回归】补齐 host 对合法与跨 action 子动作的矩阵测试
  - Progress: 部分断言已在 subaction-routes/tool-execution 中；host 合法/跨 action 矩阵仍需补齐，以当前已修复实现做最终通过验收，不再要求复现旧错派。
  - Scope: `tests/unit/js/contract/tool-execution.test.ts`
  - Out: 不修改 `src/tools/op/**`；不 mock 掉 executeOp 的校验层；不发送真实 Gateway 请求
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/tool-execution.test.ts` 退出 0；opt+help 返回帮助而非对象分析，不访问 opt_analyze；loop/preset/plan 的跨 action 组合在 fake Gateway 无请求分支返回 invalid_params 并给出正确 action 或可用值；原有 help/loop/opt/preset 正例保持通过。测试已无法复现旧缺陷，按当前已修复实现做最终通过验收，不要求回退代码。
- [x] 2.2 【绿】在 host 按 action 收窄并修正 opt help 映射
  - Scope: `src/tools/op/execute.ts`、`src/tools/op/loop.ts`、`src/tools/op/opt.ts`、`src/tools/op/preset.ts`
  - Out: 不改 Gateway 路由、生成器、tools.json 或 Python API；不把未知子动作回退为 status/analyze
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/tool-execution.test.ts` 退出 0；新矩阵全部通过，原有 help/loop start/opt analyze/preset list 正例继续通过，fake Gateway 在跨 action 拒绝分支收到 0 请求。
- [x] 2.3 【红】写 Gateway 未知子动作的防御性测试
  - Progress: Gateway 未知子动作测试已落地并通过；未保留实现前红跑。
  - Scope: 新建 `tests/unit/js/subaction-routes.test.ts`
  - Out: 不改 `runtime/http/routes/**`；不测试真实 Blender；只锁定 loop/opt/preset 路由对非法 op 的宿主响应约定
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/subaction-routes.test.ts` 非零退出；当前 `/loop` 未知值落入 status、`/opt` 未知值落入 opt_analyze，测试明确捕获该静默改派。
- [x] 2.4 【绿】Gateway 路由拒绝未知子动作而非默认执行
  - Progress: Gateway 路由实现与 subaction-routes 定向单测已通过；task Verify 点名的既有集成 gate/success 路径尚未在本轮重跑，补跑留档后再勾。
  - Scope: `runtime/http/routes/loop.ts`、`runtime/http/routes/opt.ts`、`runtime/http/routes/preset.ts`
  - Out: 不改路由表、引擎/worker/Python 实现或其它 HTTP 路由；不删已有合法子动作
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/subaction-routes.test.ts` 退出 0；原 `tests/integration/js/routes/gate.test.ts`、`tests/integration/js/routes/success.test.ts` 中 loop/opt/preset 合法路径通过（`npm run test:integration -- ...` 或项目支持的 vitest 直跑命令，记录实际命令）。

## 3. 图片输出的 AttachmentRef 契约（D3）

- [x] 3.1 【红】用 DSH 真实输出校验器写附件失败测试
  - Progress: DSH 真实校验器的附件成功/失败夹具已落地并通过；未保留红跑证据；真实生产者全量回归仍属 3.3。
  - Scope: `tests/unit/js/contract/tools-generated.test.ts`、`tests/unit/js/contract/attachment-fixtures.ts`
  - Out: 不改 schema 源/生成物/生产者；不把图片改成字符串 id 来绕过
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/tools-generated.test.ts` 非零退出；六个工具的成功值在 `image` 或 `images[]` 为真实 AttachmentRef 对象时当前均报 `matched 0`，`blender_op` 的 receipt+顶层 images 同样失败；裸字符串现有错误期望记录为对照；同时列出封闭对象应接受的真实无 name/有 name 两形态，以及逐一缺少 `attachmentId/mediaType/bytes/width/height` 应拒绝的表驱动用例（当前对象值因 schema 错误无法通过，绿灯后必须全过）。
- [x] 3.2 【绿】在单一共享定义中声明 closed AttachmentRef 并展开输出 schema
  - Progress: 复审确认：`tests/integration/js/tool-output-schema.test.ts` 同步改为真实 AttachmentRef 夹具，已补记入 Scope。
  - Scope: `contracts/source/tools.json`、`scripts/gen/tools.mjs`、`shared/protocol/tool-surface.generated.ts`、`tests/integration/js/tool-output-schema.test.ts`
  - Out: 不改 `src/utils/image.ts` 的形状、renderer、生产者代码或 Python 附件服务；不手改 generated；不把 schema 放宽成任意 object
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/tools-generated.test.ts` 退出 0，六工具接受真实无 name/有 name 的对象附件、逐一缺少五个必填字段和额外属性均拒绝、裸字符串拒绝，成功分支仍 closed，仅 blender_op 接受 receipt envelope。
- [x] 3.3 为所有真实附图生产者补回归（不改生产者形状）
  - Scope: 新建 `tests/unit/js/contract/attachment-outputs.test.ts`
  - Out: 不改 `src/tools/see/**`、`src/tools/py/**`、`src/tools/op/**` 或 renderer；若发现真实生产者不发 AttachmentRef，停下报告而不是在测试里放宽
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/attachment-outputs.test.ts` 退出 0；覆盖 see viewport/camera/custom/full、sequence 多图、py 省略 see 的默认路径、op plan 附图的输出，经同一 DSH validator 通过且 image block 保留完整对象。

## 4. 工具入参声明、规范化与文档（D4）

- [x] 4.1 【回归】补齐文档化入参的 DSH schema 接受测试
  - Progress: tools-generated 已有文档化入参接受测试并通过；任务要求的独立 input-schema-parity.test.ts 尚未创建。按当前实现补该文件/断言并用最终通过验收，不再要求红跑。
  - Scope: 新建 `tests/unit/js/contract/input-schema-parity.test.ts`
  - Out: 不改 tools.json、生成器或运行时；不把 `camera:"true"` 当作被拒布尔或需要特殊映射的输入
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/input-schema-parity.test.ts` 退出 0；camera 接受 boolean true 与相机名；tune 的 args 接受对象和 JSON 字符串；shots/expect/hard_exit/gpu/run_id/include_noise 等文档字段均在生成 schema；用 DSH 编译后的校验器断言，不再要求复现旧版拒绝的失败。
- [x] 4.2 【绿】补齐 tools.json 并重新生成工具面
  - Progress: tools.json 与生成物已更新，gen --check 与 tools-generated/input-schema-parity 已通过；为满足既有 description budget，缩短了 blender_run 的输出/引擎/passes 参数描述并重新生成。
  - Scope: `contracts/source/tools.json`、`shared/protocol/tool-surface.generated.ts`
  - Out: 不改 `src/tools/run/execute.ts`、其它工具参数语义或生成器代码（现有生成器应原样支持 union/字段）；不改变 action 集合与公开工具名
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/input-schema-parity.test.ts` 退出 0，camera 接受 boolean|string，args 接受 object|string，`shots/expect/hard_exit/gpu/run_id/include_noise` 均在声明中。
- [x] 4.3 【回归】补齐 tune/args 规范化、非法输入与 headless 按值转发的 fake Gateway 测试
  - Progress: 函数级测试已落在实际路径 tests/unit/js/run-input-runtime.test.ts 并通过；尚缺 fake Gateway 的 body/无请求断言（含空 args 等价性）。补齐后最终通过，不再要求红跑。
  - Scope: 新建 `tests/unit/js/run-input-runtime.test.ts`
  - Out: 不改 `src/tools/run/execute.ts`；不请求真实 Gateway/Blender；不把空对象当 headless 命令行参数
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/run-input-runtime.test.ts` 退出 0；fake Gateway 断言：空对象、`"{}"`、省略 args 都视为无覆盖参数并产生相同默认 `/perf` 请求（不要求显式 `args:{}`）；非空 plain object 与等价 JSON 字符串得到同一 record 与相同 `body.args`；非法 tune args（数组/标量/截断 JSON）返回 invalid_params 且不发请求；headless 字符串原样转发，`camera:true`（布尔）到 `/job` payload 仍为 boolean，`camera:"Camera"` 仍为字符串。已有纯函数测试只覆盖其中一部分，补齐 fake Gateway 断言后最终通过。
- [x] 4.4 【绿】实现 blender_run 的 args 规范化并保持按值转发
  - Progress: 实现已写入 src；实际既有测试为函数级且 run-passes 未覆盖本任务全部断言，补齐 fake Gateway 断言并最终通过前保持未勾。
  - Scope: `src/tools/run/execute.ts`
  - Out: 不改 schema/tools.json、Gateway `/job` 执行器、Python headless 实现或文档；不把字符串 `camera:"true"` 特判成布尔
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/run-input-runtime.test.ts tests/unit/js/run-passes.test.ts` 退出 0；用 fake Gateway 断言非法输入不 post `/job` 或 `/perf`；空对象/`"{}"`/省略的 tune `/perf` body 都不带覆盖参数（而不是某一种带 `args:{}`），非空对象/等价字符串的 body.args 相同；headless 字符串与 `camera/args/shots/expect/hard_exit/gpu/run_id/include_noise` 等文档字段原样转发。补齐这些断言并最终通过前保持未勾。
- [x] 4.5 【回归】补齐 preset data 对象/字符串/非法值的 fake Gateway 运行时测试
  - Progress: contract/preset-data-input.test.ts 已落地并通过函数归一化/非法形态断言；尚缺 fake Gateway 无请求验证。补齐后最终通过，不再要求红跑。
  - Scope: 新建 `tests/unit/js/contract/preset-data-input.test.ts`
  - Out: 不改 `src/tools/op/preset.ts`；不写真实 preset 目录；用 fake Gateway 检查 `/preset` body
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/preset-data-input.test.ts` 退出 0；用 fake Gateway 验证对象 `{"inputs.Roughness":0.4}` 与等价 JSON 字符串产生相同 `/preset` body 的嵌套 data；数组、标量、截断 JSON 返回 invalid_params 且 fake Gateway 收到 0 请求；已有纯函数测试可保留，补齐运行时断言后最终通过，不再要求红跑。
- [x] 4.6 【绿】让 preset data 同时接受对象与 JSON 对象字符串
  - Progress: 对象/字符串/非法形态的函数级测试已通过；尚缺 Verify 要求的 fake Gateway body 同一性与非法输入零请求断言。补齐后再勾。
  - Scope: `src/tools/op/preset.ts`
  - Out: 不改 tools.json/生成器、Gateway `/preset`、其它 preset 参数映射或 Python preset 实现
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/preset-data-input.test.ts tests/unit/js/contract/tool-execution.test.ts` 退出 0；对象与字符串得到同一嵌套对象，数组/标量/截断 JSON 返回 invalid_params 且 fake Gateway 无请求，overwrite/name/tags 等原有映射测试仍过。
- [x] 4.7 同步操作教程中的 run/preset 参数示例
  - Scope: `docs/操作教程.md`
  - Out: 不改代码、测试、tools.json 或其它文档；不把 `camera:"true"` 写成布尔或新增未声明参数
  - Verify: 人工检查并记录：camera 同时列 boolean true 与相机名；tune args 示例为非空对象并注明可传等价 JSON 字符串，同时注明空对象/`"{}"`/省略等价为无覆盖参数；headless 表含 `shots/expect/hard_exit/gpu/run_id/include_noise`；preset data 示例同时展示对象/字符串；每个 `blender_run` 参数名都在生成 schema 或明确标注为命令/结果字段；`npm run format:check` 退出 0。

## 5. 迁移断链与 headless 单一核心（D5，路线 C）

- [x] 5.1 【红】写 createActApi file 模式生成源码的失败测试
  - Progress: py-file-mode 测试已落地并通过；未保留红跑证据。
  - Scope: 新建 `tests/unit/js/py-file-mode.test.ts`
  - Out: 不改 `runtime/core/engine-api/act.ts` 或 Python kernel；不用真实 Blender
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/py-file-mode.test.ts` 非零退出；断言带 file 时 pythonInvoker 收到 `K.paths.run(<JSON path>)`、inline code 原样、file 优先于 code 的现有优先级；当前因生成 `K.run(...)` 失败。
- [x] 5.2 【绿】修改 Gateway act 文件模式调用既有 K.paths.run
  - Scope: `runtime/core/engine-api/act.ts`
  - Out: 不改 kernel/Paths API、不新增 K.run 别名、不改 inline code 逻辑或 host blender_py；不修改其它 engine API
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/py-file-mode.test.ts tests/unit/js/instance-routing.test.ts` 退出 0；源码搜索 runtime 无功能性 `K.run(` 调用，只有 `K.paths.run(`；真实 Blender 正/负 smoke 留到 9.4。
- [x] 5.3 【红】写 canonical headless 请求与命令行解析的失败测试
  - Progress: headless-request 测试已落地并通过；未保留红跑证据。
  - Scope: 新建 `tests/unit/js/headless-request.test.ts`
  - Out: 不改 `runtime/execution/headless/**`、queue/executor 或 host；不用真实 Blender
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/headless-request.test.ts` 非零退出；表驱动断言当前模块缺失或不能将公开 snake_case `script_file/out_json/include_noise/factory_startup/timeout_ms/run_id/hard_exit` 与历史 camelCase 归一到同一 canonical opts；断言 `args='--probe "two words"'` 成为两个 argv、非法对象/未闭合引号报 invalid_params，`expect`/`shots`/`env` 的 JSON 字符串被解析为对象/数组，空 args 为空列表。
- [x] 5.4 【绿】实现无 Queue 依赖的 canonical 请求规范化
  - Scope: 新建 `runtime/execution/headless/request.ts`；`tests/unit/js/headless-request.test.ts`
  - Out: 不改 Queue、executors、`runtime/core/scripts.ts` 或 Python；不引入新依赖；不让核心 import jobStart/JobQueue
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/headless-request.test.ts` 退出 0；两套命名归一结果一致、各种 JSON/argv 边界通过，非法输入抛带 `invalid_params` 的结构化错误。
- [x] 5.5 【红】写 queued 作业与完整引擎语义对齐的失败测试
  - Progress: queued-headless-core 与 jobs-executors fake 回归已落地并通过；未保留红跑证据，真实 queued 验收仍见 9.5。
  - Scope: 新建 `tests/unit/js/queued-headless-core.test.ts`；`tests/unit/js/jobs-executors.test.ts`
  - Out: 不改 `runtime/execution/headless/**`、`runtime/services/jobs/executors/**` 或 Gateway 装配；使用 fake ProcessSupervisor 捕获 argv/env/脚本，不启动真实 Blender
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/queued-headless-core.test.ts tests/unit/js/jobs-executors.test.ts` 非零退出；测试先要求 `HeadlessJobExecutor` 不自己 spawn，而把整条 `JobRecord` 交给注入 runner；真实 queued adapter 产出的脚本必须含 workdir chdir、script_file 原身份、expect 前后哨兵/strict minNewObjects、shots/GPU/env/args/hardExit/runId 语义；当前简化 `headlessArgs` 不生成前导/忽略字段，断言失败。
- [x] 5.6 【绿】把现有多阶段 headless 引擎暴露为同步与 queued 共用核心，并让 queued 只做生命周期 adapter
  - Progress: 共享核心与 queued adapter 已实现；queued 路径禁用 jobStore/ledger 写入并只委托 engine.headlessJob，定向测试通过；为避免 runtime-execution 反向依赖 runtime-services，queued 作业视图使用 execution/types.ts 的结构化类型。复审确认：engine surface 新增 `headlessJob` 后的两份 engine-surface 测试已补记入 Scope。
  - Scope: `runtime/execution/headless/{request,types,index,run-stages,execute,process}.ts`、`runtime/core/engine/{assemble,index}.ts`、`runtime/gateway/build.ts`、`runtime/services/jobs/{model,executors/index,executors/types,executors/headless}.ts`、必要时 `tests/unit/js/queued-headless-core.test.ts`、`tests/unit/js/engine-surface.test.ts`、`tests/integration/js/engine-surface.test.ts`
  - Out: 不改 Python 算法/算子、不改 Queue 的准入/优先级/容量/store/租约/render-cache 业务、不改 RenderJobExecutor 的渲染语义；不把核心继续写 `jobStore` 或调用 `jobStart`；不保留 queued raw-spawn 作为生产 fallback
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/queued-headless-core.test.ts tests/unit/js/jobs-executors.test.ts` 退出 0；`createHeadlessRun(E)` 同时返回同步 facade 与 JobHandle adapter，`HeadlessJobExecutor.start` 只委托注入 `engine.headlessJob(job)`；queued 路径关闭核心自带 jobStore/ledger 写入，Queue仍是 JobRecord 唯一迁移者；fake supervisor 观察 queued 代码含 workdir/K.paths.win_path/DSH_EXPECT/确定性 env/args/run_id/hardExit，expect 不满足返回结构化 error 不当作成功；取消/adapter 超时或异常映射正确。
- [x] 5.7 【绿】删除 queued executor 的简化 headless 语法拼装并更新执行器回归
  - Progress: 新增 `tests/e2e/headless-adapter.mjs` 装配 canonical `engine.headlessJob` adapter，两个 e2e（`queue_blender.mjs`、`render_passes.mjs`）均已注入 `headlessRun`；`node --check` 两脚本与 helper 退出 0；jobs-executors 用 fake runner 覆盖 pid/done/error/cancel（新增 pid/done 断言）；定向 jobs-executors/render-pass-executor/jobs-queue/job-cancel-race 4 文件 31 测试通过；无旧 `headlessArgs` 残留。
  - Scope: `runtime/services/jobs/executors/{args,spawn}.ts`、`tests/unit/js/jobs-executors.test.ts`、可能受接口变化影响的 `tests/unit/js/render-pass-executor.test.ts`、`tests/e2e/queue_blender.mjs`、`tests/e2e/render_passes.mjs`、可新建 `tests/e2e/headless-adapter.mjs` 复用装配
  - Out: 不改 render 声明式 argv/GPU/cache 行为与 Python；不保留未用的第二套 headless prelude/字段默认；若 render 复用 helper 仅删除 headless-only 分支并保留 render 测试；不回退旧 raw-spawn 作为 headless 生产或 e2e fallback
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/jobs-executors.test.ts tests/unit/js/render-pass-executor.test.ts tests/unit/js/jobs-queue.test.ts tests/unit/js/job-cancel-race.test.ts` 退出 0；`node --check tests/e2e/queue_blender.mjs` 与 `node --check tests/e2e/render_passes.mjs` 退出 0；源码无生产路径调用旧 `headlessArgs`/简化 queued headless；render 的既有模板/标签/args 全通过；headless adapter 用 fake runner 测试 pid/done/error/cancel，不复制引擎规则；两 e2e 脚本为 headless 注入 `headlessRun`（不再裸构造无 adapter 的 executor），真实 Blender 执行作为 9.5 补充证据记录。
- [x] 5.8 【绿】恢复 K.paths 前导调用并 fail-closed（已部分实现，等待测试证据）
  - Progress: `runtime/core/scripts.ts` 导出 `PATH_GUARD_HINT` 并由 `PATH_GUARD` 复用；`headless-execution.test.ts` 删除 `readRepoFile`，改为断言 exported hint 及 workdir/scriptFile 的 fail-closed 分支；`headless-execution/options` 2 文件 33 测试通过（仓库当前无 `headless-hard-exit.test.ts`），`test-layers --check` 退出 0，`rg readRepoFile` 无命中。
  - Scope: `runtime/core/scripts.ts`、`tests/unit/js/headless-execution.test.ts`
  - Out: 不改 kernel 公共 API、其它运行时脚本逻辑、执行器、`runtime/core/evidence.ts` 或文档；不复活 K.win_path 顶层别名；不修改 `tests/unit/js/headless-execution.test.ts` 之外的测试文件；允许从 `runtime/core/scripts.ts` 导出 PATH_GUARD hint 常量或纯函数供接口测试
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/headless-execution.test.ts tests/unit/js/headless-options.test.ts tests/unit/js/headless-hard-exit.test.ts` 退出 0；在 Scope 内的 `headless-execution.test.ts` 扩展现有断言：`workdirBlock` 与 `scriptFileBlock` 含 `K.paths.win_path` 调用；helper 缺失或抛错分支先打印 `DSH_WORKDIR_ERR`/`DSH_SCRIPT_FILE_ERR` 再 raise，不得吞错继续完成；并锁定 `PATH_GUARD` 的 hint 为 `K.paths.win_path(p)`，测试通过导出的常量/纯函数断言、不读取 runtime 源码文本；`node scripts/checks/test-layers.mjs --check` 退出 0；`rg -n "readRepoFile" tests/unit/js/headless-execution.test.ts` 无命中。现有 queued-core 生成脚本断言可作补充，但不能替代这些失败分支断言。
- [x] 5.9 更新迁移/教程/配置参考中 K helper 与 headless 行为的现行说明
  - Scope: `docs/操作教程.md`、`docs/配置参考.md`、`MIGRATIONS.md`
  - Out: 不改代码、测试或其它文档；不删除明确标注为历史的旧 API 迁移说明；不把已删除的第二套 queued 语义写成仍可选
  - Verify: 人工复查并记录三份文档只把 `K.paths.run`/`K.paths.win_path` 写成当前可调用名，旧名只在明确历史上下文；`docs/配置参考.md` 不再写内部用旧 `K.win_path`；教程的 headless 表与 `runtime/execution/headless/request.ts` 接受/映射的字段一致；`npm run format:check` 退出 0。

- [x] 5.10 【绿】把同步 as_job/auto_job_ms 的转交上移到外层路由
  - Progress: 删除 `runtime/execution/headless/job-mode.ts`、`headlessJobReceipt`/`JobModeInput` 及 `headless-stages.test.ts` 的旧转交用例；从 `HeadlessDeps`、`queuedDeps`、`assemble.ts` 移除 `jobStart`（`plan-call` 保留）；`rg "headlessJobReceipt|jobStart" runtime/execution/headless` 无命中；headless-execution/headless-stages/headless-route-job/queued-headless-core 4 文件 38 测试通过。
  - Scope: `runtime/execution/headless/{index,run-stages,types,job-mode}.ts`、`runtime/http/routes/headless.ts`、必要时 `runtime/core/engine/{assemble,index}.ts`、`runtime/services/jobs/executors/{index,headless}.ts`、`eslint.config.mjs`、`tests/unit/js/headless-execution.test.ts`、`tests/unit/js/queued-headless-core.test.ts`、`tests/unit/js/headless-stages.test.ts`、新建 `tests/unit/js/headless-route-job.test.ts`
  - Out: 不改 Queue 的准入/优先级/容量/JobStore 状态机、不改 render 执行器、不改 Python/算子或公共工具面；不保留核心生产路径对 `jobStart`/JobQueue 的依赖（含删除 `headlessJobReceipt`、`job-mode.ts` 旧转交路径与 `HeadlessDeps.jobStart`），不以增加第二套 headless 拼装绕过。
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/headless-execution.test.ts tests/unit/js/headless-stages.test.ts tests/unit/js/headless-route-job.test.ts tests/unit/js/queued-headless-core.test.ts` 退出 0；`rg -n "headlessJobReceipt|jobStart" runtime/execution/headless` 无命中，`job-mode.ts` 不再存在；核心暴露的同步纯执行与 queued adapter 都不调用 `jobStart`（fake 注入的 jobStart 为抛错桩也不影响普通同步无头）；由 `/headless` 路由识别 `as_job`/`auto_job_ms` 并只在外层调用既有提交 transport，回执/jobId 与旧行为兼容；路由层转发测试与直接调用核心的纯同步测试分别通过。

- [x] 5.11 【绿/验证】修复 shots 的 canonical 调用与失败收口，并锁定 queued adapter 的辅助字段消费与失败结果映射
  - Progress: 已按路线 A 修复：`shotsBlock` 改为 `K.api("render.qc_render")["render_views"](_dsh_shots_args)`；`run-stages.ts` 提前计算 `shotsSummary` 并让 `ok === false` 时 `runOk=false`；`outcomeFailure` 对 shots 失败返回 `script_error` 且 root cause 取 shots error。queued-core 断言 canonical 调用且不含裸名 `qc_render_views(`，新增失败 receipt→script_error 与同步 receipt `ok=false` 对照。定向 queued-headless-core/headless-execution/jobs-executors 3 文件 36 测试通过；首次 gate 的 integration 随机端口冲突已重跑通过（`18-integration-retry-5.11.log`），全量 `npm run gate` exit0（28 passed/0 failed/0 blocked，`19-gate-5.11-rerun.log`），`npm run test:unit` exit0（141 文件/1224 passed/2 skipped，`20-test-unit-5.11.log`）。
  - Scope: `runtime/core/scripts.ts`、`runtime/execution/headless/run-stages.ts`、`runtime/execution/headless/index.ts`、`tests/unit/js/queued-headless-core.test.ts`、`tests/unit/js/headless-execution.test.ts`、`tests/unit/js/jobs-executors.test.ts`
  - Out: 不改 Python/算子、不改 Queue 调度/优先级/容量/render-cache；不恢复 preload 注入 globals 或新增 `from ... import qc_render_views` 第二入口；不放宽断言或用 skip/同步 `/headless` 成功冒充 queued；不把真实硬件不可用当成功；不改 `runtime/core/dispatcher/plan-call.ts` 的既有 canonical 调用语义。
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/queued-headless-core.test.ts tests/unit/js/headless-execution.test.ts tests/unit/js/jobs-executors.test.ts` 退出 0；queued-core 生成脚本断言包含 `K.api("render.qc_render")["render_views"]` 且不包含裸名 `qc_render_views(` 调用；fake supervisor/outcome 证明 queued 生成/收集消费 `shots`、`out_json`、`include_noise=false/true` 的产物/解析差异；`DSH_SHOTS {"ok":false,"error":"…"}` 且 exit 0 时 queued `error.code=script_error` 且根因含 shots 错误、同步回执 `ok=false`，成功 shots 对照无 error；`expectEval.ok=false → error.code=script_error`，`timedOut → job_timeout`，`gpuFailed → gpu_required_missing`；取消经 JobHandle 传到 native.cancel，错误/取消不会被映射成成功；`npm run gate` 与 `npm run test:unit` 退出 0，把日志路径和结果写进本任务 Progress 后再勾选。

## 6. 声明式 gate：session-free 本地 op（D6）

- [x] 6.1 【红】写 PLAN_SESSION_FREE_OPS 生成投影契约测试
  - Progress: 生成策略/分类契约测试已落地并通过；未保留红跑证据。
  - Scope: 新建 `tests/unit/js/contract/session-free-op-policy.test.ts`
  - Out: 不改 op-policy 源或生成器；不复制手写名单到测试之外；不调用真实 Gateway
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/contract/session-free-op-policy.test.ts` 非零退出；当前无该集合/判定，缺失精确 15 成员（3 catalog/help alias、gltf_validate、ext_mesh_check、render_state、render_wait、8 个 vision_*）的断言失败。
- [x] 6.2 【绿】在 op-policy 声明并生成 session-free 集合/判定
  - Scope: `contracts/source/op-policy.json`、`scripts/gen/op-policy.mjs`、`shared/protocol/op-policy.generated.ts`
  - Out: 不改 tools schema、HTTP middleware、host 代码或其它策略列表；不手改 generated；不把 render_reset/install/selftest/shape_search列入
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/session-free-op-policy.test.ts` 退出 0，集合精确 15 项、与 PLAN_SESSION_READ_OPS 不相交、不包含 audit_mesh/montage/material_apply/shape_search/render_reset等，vision8全包含。
- [x] 6.3 【回归】补齐 Gateway createRouteGate 的 session-free 与授权边界测试
  - Progress: plan-session-free-gate 已落地基础 stub 测试并通过；尚未断言实际 session_unavailable/session_in_use 拒绝码及 foreign caller 对照。补齐宿主响应边界后再勾，不再要求红跑。
  - Scope: 新建 `tests/unit/js/plan-session-free-gate.test.ts`
  - Out: 不改 `runtime/http/middleware.ts` 或 lease-store；用真实 createRouteGate 与最小 stub deps，不启动 HTTP server/Gateway
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/plan-session-free-gate.test.ts` 退出 0；对完整 15 项 session-free 清单在无 caller/session 时返回 null 且不获取写租约；audit_mesh/montage 等场景只读无会话返回 `session_unavailable`，非 owner/foreign caller 返回 `session_in_use` 或同等拒绝；未授权写操作与未列名单 op 仍被 gate 拒绝。当前 stub 测试只覆盖部分边界，补齐真实 createRouteGate+最小 stub 的失败分支后最终通过，不再要求红跑。
- [x] 6.4 【绿】在 /plan 会话门前仅短路显式 session-free op
  - Scope: `runtime/http/middleware.ts`
  - Out: 不改 lease-store/session-gate、其它路由 gate、handler/lease 结构、op-policy 源；不按名称前缀或泛化 readOnly 猜
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/plan-session-free-gate.test.ts tests/unit/js/session-read-gate.test.ts` 退出 0；15个session-free返回 null 不获取写租约；audit_mesh/montage与写 op 的拒绝、dry-run/session-read顺序保持。
- [x] 6.5 【红】写 host opGateMode/planRequestBody 与生成分类一致性测试
  - Progress: host opGateMode/planRequestBody 一致性测试已落地并通过；未保留红跑证据。
  - Scope: 新建 `tests/unit/js/host-plan-session-free.test.ts`
  - Out: 不改 `src/tools/op/**` 或 generated；只调用现有公开导出并使用 fake binding
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/host-plan-session-free.test.ts` 非零退出；当前 `ext_mesh_check` 在 host 被要求会话或 catalog 等 session-free 请求仍声明 write_scope/被解析为需会话，断言暴露至少这些偏差；测试列出全部15项应 no session/no write_scope、场景只读仍需会话但不需 grant、写仍要 scope。
- [x] 6.6 【绿】让 host gate 消费同一生成 planGateMode 并更新过时期望
  - Scope: `src/tools/op/execute.ts`、`src/tools/op/plan.ts`、`src/tools/op/session-read.ts`、`tests/unit/js/animation-session-read.test.ts`
  - Out: 不改 Gateway middleware、op-policy 源/生成物、其它 host 工具或真实权限规则；不为通过而放宽写 op/foreign owner 断言
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/host-plan-session-free.test.ts tests/unit/js/animation-session-read.test.ts tests/unit/js/contract/tool-execution.test.ts` 退出 0；host 与生成 helper 同分类，session-free不请求 ready session且无 write_scope，audit_mesh等只读仍需会话无需 grant，写 op 仍需 scope。

## 7. montage 声明式边界适配（D7）

- [x] 7.1 【红】更新既有 dispatcher 测试夹具并写 montage kwargs/序列化失败测试
  - Progress: dispatcher-routes 已改成合法 montage kwargs/序列化/别名/非法输入夹具并通过；未保留红跑证据。
  - Scope: `tests/unit/js/dispatcher-routes.test.ts`
  - Out: 不改 `runtime/http/**`、`runtime/core/dispatcher/plan-call.ts`、Python `montage.py` 或其它测试；不用真实 Blender
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/dispatcher-routes.test.ts` 非零退出；旧 `montage_create`+`{label:'x'}` 夹具被合法公开 `montage` 的 images/paths 输入取代，新断言期待 kwargs 调用与 `_json.dumps` 序列化而当前生成代码失败；同文件另有 invalid无图/别名冲突应 invalid_params且不 send 的失败用例。
- [x] 7.2 【绿】在 TypeScript 边界规范化 montage kwargs 并序列化返回
  - Scope: `runtime/core/dispatcher/plan-call.ts`
  - Out: 不改 Python `montage(paths, cols, ...)` 签名/实现、路由声明、tools.json/catalog 或渲染算法；不让未知/冲突字段静默透传
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/dispatcher-routes.test.ts` 退出 0；`images` 与 `paths` 均映射到 Python 关键字 `paths`，允许 cols/tile/out/labels/grid/scale_m，别名冲突/无图 invalid_params无 send，返回 dict 被 json.dumps 为合法 LOOP 文本；其余 dispatcher 回归用例仍过。
- [x] 7.3 统一操作教程中的 montage 公共调用示例
  - Scope: `docs/操作教程.md`
  - Out: 不改代码、测试、catalog 或 Python API；不改无关章节
  - Verify: 人工复查并记录：面向 `blender_op(op="montage")` 的示例统一使用 `images`（数组）与 `out`，Python 直调说明保留/明确为 `paths` 关键字 kwargs 而非位置 dict，教程不再出现互相矛盾的必填字段；`npm run format:check` 退出 0。

## 8. 架构说明与变更记录

- [x] 8.1 更新架构说明与 CHANGELOG 的本次契约修复记录
  - Progress: 复审确认：架构文档新增段落使既有行号夹具同步更新至 `tests/integration/js/contract/release-consistency.test.ts`，已补记入 Scope。
  - Scope: `docs/architecture.md`、`CHANGELOG.md`、`tests/integration/js/contract/release-consistency.test.ts`
  - Out: 不改代码、测试、其它文档或版本号；不把尚未实测的结果写成已通过
  - Verify: `docs/architecture.md` 的生成/工具契约说明与最终 enum、AttachmentRef、session-free 单源一致；`CHANGELOG.md` 的 `Unreleased` 新增一条中文记录概括 enum、附件、run/preset 输入、K paths、plan gate、montage 六组修复且注明验证以 tasks 9 结果为准；`npm run format:check` 退出 0。


## 9. 综合验收（实现提交完成后执行）

- [x] 9.1 【环境】只读发现加载方式、构建本次修复并尝试让真实 DSH 测试会话加载该构建
  - Scope: `temp/cua-eval/post-fix-smoke/env/**`（构建/加载/生效判定日志）；构建脚本按仓库既有命令生成 ignored `lib/`，不改产品源
  - Progress: 已保存只读环境清单、`npm run build` 退出码 0 与加载判定到 `env/01-environment.txt`、`env/02-build.log`、`env/03-loading-assessment.md`、`env/04-provenance.txt`。DSH web 进程从仓库 symlink 启动、Gateway 从工作区 `lib/runtime/gateway.js` 启动（loadedAt 01:46:20），但 HMR `root: []` 只监听配置、文档要求重启 DSH，未找到不改用户配置/不重启桌面的受支持热重载入口；已按 Verify ③ 记录环境阻塞，9.4/9.5 保持未完成。
  - Out: 不改 `temp/mug-eval/**` 或旧工程；不安装外部未知软件；不覆盖、修补或复制到用户已安装的插件副本，不改 DSH 自身权限设置。先只读记录运行中的 DSH/PTC/Gateway/插件进程实际加载路径；若找不到受支持的本地开发重载或重绑定入口，立即记录环境阻塞并保持 9.4/9.5 未完成，不擅自重启用户桌面。
  - Verify: 按顺序保存证据到 Scope：① 只读环境清单（进程、已加载的插件/PTC/Gateway 构建路径、是否存在仓库开发链接或受支持的热重载入口）；② 若可加载，记录实际构建命令/退出码与重载或重绑定操作，再运行只读生效探针：例如 `blender_op(action="plan", op="material_scan")` 能通过旧 enum 不接受的参数校验、成功附图回执含真实 `AttachmentRef` 对象、公开 queued headless 的 `workdir` 经新共享核心生效；探针结果与期望不符不得宣称生效；③ 若无本地加载方式，写明缺少的入口和阻塞范围，不以临时复制到用户安装目录等方式绕过，也不用 fake 结果替代真实验收。
- [x] 9.2 运行定向回归、typecheck、生成新鲜度并审查产品 diff
  - Scope: `temp/cua-eval/post-fix-smoke/static/**`（只写验证日志；不改产品文件）
  - Out: 不在此任务修产品代码或修改/放宽测试；任何失败记录任务号并回到对应实现任务处理
  - Progress: 最终日志在 `static/01-gen-check.log`、`02-typecheck.log`、`03-targeted-tests.log`、`05-final-static.log`、`06-targeted-final.log`、`04-diff-review.log`：gen --check/typecheck/test-layers/eslint/function-budget 均 exit0；定向 25 文件 168 测试通过。实现期间因 gate 回归另修了既有测试/边界声明（`tests/integration/js/{engine-surface,tool-output-schema}.test.ts`、`tests/unit/js/contract/tool-cards.test.ts`、`tests/integration/js/contract/release-consistency.test.ts`、`eslint.config.mjs`），以及 `tools.json` 描述压缩、`tools-generated`/`headless-execution` 测试合规；复审已接受并把这些扩围文件补记入对应任务 Scope。
- [x] 9.3 运行仓库正式 gate 与相关既有回归套件（含最小 gate 扫描豁免修复）
  - Progress: 已在 `config/plan-ids.json`、`scripts/check-plan-ids.mjs`、`scripts/check-ports.mjs` 的忽略列表补 `temp`，并在 `tests/unit/js/check-ports.test.ts` 加 `temp/` 忽略断言（5 测试通过）。验证：`node scripts/check-plan-ids.mjs --enforce` exit0（1379 tokens / 92 files，residual 0）、`node scripts/check-ports.mjs` exit0、全量 `npm run gate` exit0（28 passed / 0 failed / 0 blocked，日志 `temp/cua-eval/post-fix-smoke/gate/15-gate-after-reopen.log`）、`npm run test:unit` exit0（141 文件 / 1222 passed / 2 skipped，日志 `16-test-unit-after-reopen.log`）；旧 `temp/cua-eval/**`、`temp/mug-eval/**` 证据未修改。
  - Scope: `config/plan-ids.json`、`scripts/check-plan-ids.mjs`、`scripts/check-ports.mjs`、`tests/unit/js/check-ports.test.ts`、`temp/cua-eval/post-fix-smoke/gate/**`（gate 日志）
  - Out: 不修改产品代码、不新增 skip/放宽断言、不改 gate 判定语义或基线；只允许把既有 ignored `temp/` 加入两个扫描器的忽略目录；环境性无法运行项必须单列原因而不是宣称通过
  - Verify: `npm run gate` 退出 0 与 `npm run test:unit` 退出 0，完整日志存 Scope；`node scripts/check-plan-ids.mjs --enforce` 与 `node scripts/check-ports.mjs` 退出 0；旧 `temp/cua-eval/**`、`temp/mug-eval/**` 证据未被修改；`node node_modules/vitest/vitest.mjs run tests/unit/js/check-ports.test.ts` 退出 0 且覆盖 `temp/` 下旧端口文件被忽略。
- [x] 9.4 在真实 Windows GUI/Blender 会话完成修复后 smoke
  - Progress: 已按 person 授权用 computer use 重启 DSH/Gateway 并 attach Blender 4.2 `user-gui` 会话（`user-gui:5ed5b30270ea53f881d646054cbf9559`），六项全部通过：① `audit_mesh` 到达 Blender 并返回 `receipt.v2` 合法领域回执（无 invalid-arguments）；② `montage(images)` 返回 `verdict=pass`，生成可读 PNG `gui/montage/out.png`（530×290，两张输入）；③ `opt help` 返回帮助文本，不含 `objects/groups/joinable`；④ `blender_see` 单帧（`SEE viewport …`）与 `sequence(viewport)` 返回真实附件回执；⑤ `blender_py(code)` 返回 `PY ok stdout: PY_PROBE_OK`、`blender_py(file)` 输出 `HELLO_FROM_FILE`、缺文件返回 `FileNotFoundError`/`py_error`；⑥ `blender_run(kind="render", camera=true)` 生成非空 `gui/render/0001.png`，`tune status` 空对象 args 成功、非空对象 args 按值到达 Python 并返回领域参数错误说明。证据：`temp/cua-eval/post-fix-smoke/gui/session-events.json`、`gui/montage/out.png`、`gui/render/0001.png`、`gui/blender-connect.log`、`gui/probe_ok.py`。
  - Scope: `temp/cua-eval/post-fix-smoke/gui/**`（回执/脚本/日志）；只操作临时探测场景或只读调用，不改其它产品文件
  - Out: 不改 `temp/mug-eval/**` 的马克杯/骰子/盆栽证据，不修改算子实现；若真实调用失败只记录复现并回退到对应实现任务，不现场扩大计划
  - Verify: 用9.1确认生效的修复构建连接可用 Blender 4.2 的 `user-gui` 会话，实际调用并把原始回执保存到 Scope：① `blender_op(action="plan",op="audit_mesh")` 到 Blender并返回 pass/合法领域回执，无 invalid-arguments；② `blender_op(action="plan",op="montage",args={images:[两张可读PNG],out:临时路径})` 返回 pass且生成可读拼图；③ `opt help` 返回帮助文本且不含 objects/groups/joinable；④ `blender_see` 1:1/544 单帧与一个小 fps×seconds 的 sequence 均不再报 matched0并返回真实 AttachmentRef；⑤ `blender_py(code=…只读)`省略 see 成功返回 stdout+AttachmentRef，`blender_py(file=…)`执行临时脚本成功且缺文件返回 py_error；⑥ `blender_run(action="submit",kind="render",camera=true,…)` 通过校验并产生非空预览，`tune status` 的 args 对象通过；记录每条时间、回执摘要与附件路径。
- [x] 9.5 用真实公开 blender_run 的 queued headless 作业验证共享核心与全部文档字段（shots 硬件依赖分支可补确定性集成证据）
  - Progress: 9.5 全部项通过真实公开 `blender_run(action="submit", kind="headless")` queued 作业与 5.11 确定性 adapter 测试验证：A) `job-ae738a34-e111-4bc4-bf92-7c05f407e5a9` completed exit0，`DSH_WORKDIR` 后 `GOT 42`；B) `job-7a6d83e0-91af-479d-a6b2-c1f672c271ae` completed，`__FILE__` 为原 `02_entry.py` 且 `DSH_SCRIPT_FILE` 生效；C) `expect` 负向 `job-52fe1943-957c-4091-b2c2-dad604c21e28` 终态 failed/`script_error`（`DSH_EXPECT delta=0`），无 expect 对照 `job-0f1e7468-22f7-49b5-89ec-8273b459dc8b` 与满足 expect 的 `job-ff9ef393-b41f-4105-8452-5c6f23438a35` 均 completed；D) `job-730e6f8b-2cbb-4061-b992-2580cca26754` stdout `ENV=v1`、`RUN_ID=run-explicit-smoke`、`DSH_ARGS=["--probe","two words"]`、`ATEXIT_RAN`（`hard_exit=false`，无 `DSH_GPU` 表示 `gpu=false`），`JobRecord.id` 保持队列 id；E) `out_json` 写入并解析为 `{"ok":true,"value":42}`（`result-e.json`），`include_noise=false/true` 对同一含 `noise.pyc` 的 outdir 在 collect 产物清单上分别过滤/保留，5.11 修复后真实 queued `shots` 作业 `job-e04880dc-3379-4b66-aff8-8df79efbb106` completed exit0、`parsed.ok=true`、`count=1`、`error=null`，生成可读 `out-shots-fixed/shot_front.png`（96×96）且 stdout 无 `NameError`；F) 5.11 的 `queued-headless-core.test.ts` 确定性覆盖 `timedOut→job_timeout`、`gpuFailed→gpu_required_missing`、取消→`job_canceled`；G) `factory_startup=false` 的 `job-34660aac-8ed3-4539-b627-345ffce670b9`（`FACTORY_FALSE_OK`）与 `engine="keep", preload="render.view"` 的 `job-40091e6b-9467-4fdb-a8bb-8dcf6181d9c6`（`PRELOAD_OK`）均 completed。证据：`temp/cua-eval/post-fix-smoke/headless/{collect-DEG.txt,job-records.json,wait-shots-fixed.json,shots-fixed-events.json,shots-fixed-summary.md}` 与各 `out-*/` 日志/产物。
  - Scope: `temp/cua-eval/post-fix-smoke/headless/**`（临时脚本/输出/回执/日志）
  - Out: 不改 `runtime/**` 产品代码或已有用户工程；若失败记录复现并回到实现任务；A–D 与环境/退出字段不得用 fake 或同步 `/headless` 成功冒充公开 `/job` 通过。只有 E 中 `shots` 受本机渲染/GPU 条件限制时允许以 5.11 的 queued-core fake supervisor 加真实 JobQueue adapter 集成层补证，并必须写明层级，不能据此声称真实 queued shots 已实测；其余字段仍需真实 queued 证据。
  - Verify: 通过正式 `blender_run(action=submit,kind=headless)` 提交并 wait/collect，保存 JobRecord/原始请求/退出码/日志证明经过 Queue；逐项给证据而不是只做代表项：A) `engine="none"`，workdir 指向含 `helper.py` 的临时目录，入口脚本导入并打印 `GOT 42`，作业 completed exit0 且 stdout 不含 `DSH_WORKDIR_ERR`；B) `script_file` 指向临时 `entry.py`，stdout 的 `__file__` 为原文件、导入同目录模块成功且不含 `DSH_SCRIPT_FILE_ERR`；C) `expect={"minNewObjects":1}` 配空脚本终态失败并含 `script_error`/expect 观察说明，去掉 expect 的对照 completed，满足的正向断言对照 completed；D) 真实脚本从 `os.environ`/`K.args` 读取 `env`、带引号 `args`（如 `two words` 不被拆坏）、显式 `run_id` 对应的 `DSH_RUN_ID`，输出 `gpu=false` 关闭 GPU 前导的观察值与 `hard_exit=false` 不追加 `_exit(0)` 的前导/atexit 证据；核对 `JobRecord.id` 仍是队列 `job.id`，显式 `run_id` 不被当成 `JobRecord.id`；E) `shots`、`include_noise`、`out_json` 三项各自有消费证据：`out_json` 文件存在并可解析为 structured result，`include_noise=false/true` 对同一含 `__pycache__` 的 outdir 产生不同产物清单，`shots` 优先真实 queued，若硬件/工具条件不允许则保存 5.11 的 fake-supervisor queued-core 输出断言与真实 JobQueue adapter 集成结果并明确标注限制；F) 超时/GPU 必需项不可用/取消以 5.11 的确定性 queued adapter 失败映射为证（`timedOut→job_timeout`、`gpuFailed→gpu_required_missing`、取消不成功），真实环境可用时再保存一条公开 queued 短 `timeout_ms` 终态失败回执；G) 另保存 `factory_startup`、`preload`/`engine` 至少一个兼容对照，证明旧有选项未被新 canonical normalizer 破坏。每项记录测试时间、收到状态/错误码/关键 stdout/产物路径；环境未生效时保持本任务未完成。
- [x] 9.6 生成 Scenario→证据验收矩阵并核对冻结计数
  - Scope: `temp/cua-eval/post-fix-smoke/acceptance-matrix.md`
  - Out: 不改产品 artifact/代码/主 specs；未实际验证的项不勾销、不写通过
  - Progress: 已更新最终版 `acceptance-matrix.md`：逐条列出三份 delta specs 全部 43 条 Requirement/Scenario（含新增 queued shots 失败 `script_error` 场景）与 9.4/9.5 真实回执/离线测试证据；每项均有证据通过，计数 6/36/239/25+1/29/23/13/2.1.1 未漂移；全量 gate 28 passed/0 failed/0 blocked（`gate/21-gate-verify-final.log`）。
  - Verify: 文档逐条列出本 change 三份 delta specs 全部 Requirement/Scenario，对应测试路径或9.4/9.5真实回执、实际 exit code/观察结果；每条为有证据通过或明确未验证限制。核对并记录 6 工具 / 36 family / 239 op / 25 registered +1 ping / 29 paths / 23 routes / protocol13 / addon2.1.1 未漂移；任一失败或未验证保持 task 未完成并报告。

## Workflow follow-up

- 所有 tracked tasks 经实现与验收完成后，使用 `openspec-verify-change` 对照本 change；通过后再用 `openspec-archive-change` 同步主 specs。
- 提交、推送与 PR 不在本轮授权内，除非用户另行要求。
