# Design

## Context

问题的可观察症状与计数见 `proposal.md`，行为契约见三份 delta spec。这里只记录当前实现中造成偏差的接缝与选定方案。

当前有三套“看起来是同一事实”的来源：`contracts/source/tools.json` 是模型 schema 的源，`contracts/source/catalog.json`/`op-policy.json` 经生成器进入 runtime 和 shared，真实处理器却在 host `src/tools/*`、Gateway `runtime/http/*` 与 Python `dsh_blender_runtime/*`。3.1 迁移把内核路径 helper 改成 `K.paths.*`，把工具面拆成 schema/execute/present，并引入生成表；但若干消费点保留了迁移前的假设。现有 `tests/unit/js/contract/tools-generated.test.ts` 甚至用未加前缀的 `opOrder` 作为期望值，因而错误实现与错误测试同时为绿；`tool-execution.test.ts` 的直接函数调用绕过了 DSH 的 schema 编译和输出校验。

## Goals / Non-Goals

**Goals:**
- **六工具爆炸半径**：产品行为的变化只在六个公开工具被调用时可观察（参数接受/拒绝、回执形状、错误、stdout/作业结果）。允许修改的是这些工具直接依赖的共享 schema/生成器与最小 host/Gateway/kernel 适配；不把修复扩展为建模/渲染/会话平台重构。
- 以运行时真实消费者为准，纠正六个公开工具的生成 schema、host 运行时校验/规范化、Gateway 分派和 Python 调用；让合同测试能在任一环节回归时失败。
- 保持 6 工具 / 36 family / 239 op / 25 registered + 1 ping wire / 29 契约路径 / 23 分派路由 / protocol 13 与 addon 2.1.1 不变，不新增依赖或服务。
- 所有修复对按公开文档使用的模型调用向后兼容；只删除从未成功执行的假名字，扩大对文档化合法输入和真实附件的接受。

**Non-Goals:**
- 不改算子实现、Python 模块公共签名或返回约定（`montage` 等只在 TypeScript 边界适配）；不改 addon 命令注册、worker/vision/display、通用 HTTP 路由 API、lease 数据结构或任何非六工具消费者的功能。支持性内部文件只因这六个工具的契约或调用必须同步而被触及。
- 不重新设计 Blender 建模算法、渲染质量、CUDA/OptiX、AgX 枚举或自带图标资产；不把模型脚本错误（如 `Vector.__round__`、`ShaderNodeTexNoise.linspace`）当插件缺陷修复。
- 不为 `blender_py` 增加新的执行能力或安全旁路；它仍是 GUI-session exclusive 的直接 Python 通道，只修复已承诺的 file 输入和默认截图回传。
- 不处理 `web_fetch` 的 AnySearch 上游 422、`gltf_validate` 缺可选外部依赖、正常权限/txn 状态拒绝，也不把 `render_state` 的普通字段改动为新的调度系统。
- 不改归档实测产物或已归档 Change；新增诊断/实测资料只留在被 gitignore 的 `temp/`。

## Decisions

### D1. op enum 从公开名生成，显式保留 Gateway 元 op（不是简单补前缀）

`scripts/gen/tools.mjs` 的 `catalogOps(root)` 改为遍历 family 时对每个 `opOrder` 应用 `family.prefix || ''`。另外，运行时 `planCall` 在查询 catalog 之前就本地接受的三个元 op `catalog`、`catalog_help`、`help_all` 不属于 `PLAN_CATALOG`，必须作为受控常量并入；`help` 已是 `qc_render` 等公开名及子动作，由 Set 去重。最终不同值为：238 个公开名 + 3 个仅元 op + 13 个仅子动作名（`subaction-only`，因为 status/help 已是公开名）= **254**。

保留 union enum 是因为一个工具的 `op` 字段同时服务 plan/loop/opt/preset，DSH 的简单 enum 不能按兄弟字段 `action` 分支；不在本次冒险改 DSH schema 编译器。运行时按 action 收窄（D2）补足语义。替代方案“只修测试来接受未加前缀的局部名”不可行：这些字符串在 Gateway 没有处理器，等于把 bug 写进合同。

测试的期望必须独立来自运行时构建物：`PLAN_CATALOG` 是 runtime 消费的生成数据，对它做 `prefix + op`；不再复写生成器的局部名算法。更新旧负例：`asm_scan` 实际是公开 `asm_` 算子，应改为正例；真正 internal-only 的负例用 derived ops 中 `catalog:false` 的 `asm_fix_clash`。保留 guidance 中 `audit_help`/`sculpt_help` 推荐，因为它们修复后确实可用。

### D2. action 的合法子动作来自同一个 tools.json 投影

生成器额外导出按 action 分组的 `TOOL_OP_SUBACTIONS`（从已有 `opSubactions` 直接投影，不新增声明源）以及可由生成层计算的合法名字集合。host 在调用任何后端前校验：
- `plan`：公开 catalog op ∪ `{catalog,catalog_help,help_all}`；若传入仅属于子动作的名字，用 `invalid_params` 指明应改用哪个 action。
- `loop`：`start|status|stop|board|export|bench|help`；`opt`：`analyze|join|help`；`preset`：`list|get|apply|save|delete|export|import|help`。不在本 action 集合内的值直接拒绝，不请求 `/loop`、`/opt`、`/preset`。
- `executeOpt` 改为显式映射 `analyze→opt_analyze`、`join→opt_join`、`help→help`；其它值不会落入 analyze。Gateway `/loop` 等路由默认分支也从“把未知当 status/analyze”改为返回 invalid_params，作为第二道防线。

这样，共享 enum 中仍有 `apply` 等词用于 preset，但 plan 传入它不再是“到了 Python 才 unknown”，而是宿主给可执行指引。

### D3. 图片输出采用真实 AttachmentRef 对象，不改 renderer 为字符串查找

`toAttachment()` 从宿主 `attachments.saveImage` 返回值投影出 `{attachmentId,mediaType,bytes,width,height,name?}`；`renderStructured()` 第 27-28 行把这些对象直接作为 `{type:'image',attachment}` 交给 DSH。现有生产者没有发错，错的是声明和仅检查无图样例的测试。若改成字符串 id，renderer/UI 将拿不到宽高、媒体类型和持久句柄，且要重写宿主适配，因此不选。

在 `contracts/source/tools.json` 提供一份共享 `AttachmentRef` 对象定义；生成器校验每个工具的 `image` 是单个 ref、`images` 是 ref 数组，并展开进六个成功分支（保留成功分支 closed object）。`blender_op` receipt-bearing 分支允许 envelope 与顶层 images 同时出现。更新 `tests/unit/js/contract/tools-generated.test.ts`，用实际字段形状对六个输出 schema 调 DSH validator；unit 的 see/py/op-presenter 也应验证带 ref 的结果通过 registry 不再 matched 0。

### D4. 输入声明按真实执行器补齐，运行时按显式规范化器解析

在 `tools.json`：
- `blender_run.camera` 改为 boolean|string（与 `blender_see.camera` 同形），保留字符串相机名；执行器已支持 `camera === true` 选择 scene.camera。
- `blender_run.args` 改为 string|object：headless 接受文档化的命令行字符串（成对引号不拆 token）；tune 将非空 plain object 或等价 JSON 对象字符串统一成同一 record 并随 `/perf` 的 `args` 发送。**空对象 `{}`、字符串 `"{}"`、空字符串与省略都表示“无覆盖参数”**，产生相同的默认请求，不要求 HTTP body 显式出现 `args:{}`。headless 传普通对象/数组或非法 JSON 返回 invalid_params，而不是静默忽略；tune 的非法形态同样 invalid_params 且不发 `/perf`。
- 将 `HEADLESS_KEYS` 中已公开的 `shots`(JSON)、`expect`(JSON)、`hard_exit`(boolean)、`gpu`(boolean|string)、`run_id`(string) 补入 `tools.json`；`include_noise` 已有。类型与公开文档一致，未知字段仍由 DSH 默认 open 策略容忍。**声明与实际消费不是同一件事**：公开 `/job kind=headless` 必须经 D5 的共享核心真实执行这些字段，见 D5/D8。

`src/tools/op/preset.ts` 的 `buildPresetArgs` 不再 `JSON.parse(String(obj))`：字符串经 JSON.parse 后必须是非数组对象；已是 plain object 时浅拷贝直接发送；数组、标量、截断 JSON 返回 `invalid_params`。`tools.json.data` 保持 DSH `json`，描述明确接受两种形态。

### D5. 迁移断链只修调用方；headless 一次性收成一个核心（路线 C）

内核设计明确把路径 helper 集中到 `K.paths`，归档任务也记录了 K.win_path→K.paths.win_path、K.run→K.paths.run 的迁移；因此：
- `runtime/core/engine-api/act.ts` 文件模式改为 `K.paths.run(<json path>)`，inline code 不变。
- `runtime/core/scripts.ts` 的 `workdirBlock`/`scriptFileBlock` 改用 `K.paths.win_path`，同文件的 `PATH_GUARD` 人读建议同步更新。两个初始化块捕获异常后打印错误再 `raise`，让作业明确失败而不是在缺少 cwd/import/__file__ 时继续并可能误报成功。相关现行文档同步；本次不顺手改 `runtime/core/evidence.ts` 等其它模块。
- 不改 `blender_py` 的持久内核、重载或 exclusive 锁语义；不新增 `K.run` 兼容层，避免两条 API 再漂移。

**headless 的执行路径事实与目标。** `src/tools/run/execute.ts` 把 `action=submit kind=headless` 发往 `/job`；`JobQueue` 的 `HeadlessJobExecutor` 目前走 `SupervisedJobExecutor → headlessArgs`，只写原始 CLI，忽略 `workdir/env/expect/shots/hard_exit/gpu/run_id` 等；完整引擎 `runtime/execution/headless/**` 已实现这些语义，却只被同步 `/headless` 使用，并在内部通过 `jobStart` 再次提交作业。两条实现已漂移。仅把这些字段补进第二套 `headlessArgs` 是持续复制规则，不是最小充分修复。

选择 **C：一份 canonical headless 核心 + 两个薄 adapter**：
1. **一个核心实现**继续位于 `runtime/execution/headless/**`。新增/收拢一个无 Queue 知识的 canonical request 规范化入口：把公开 snake_case（`script_file/out_json/include_noise/factory_startup/timeout_ms/run_id/hard_exit` 等）与同步历史 camelCase 归一为同一 `HeadlessOpts`，解析 JSON 字段及带引号命令行字符串；`prepareHeadlessOptions/buildHeadlessScript/collectHeadlessOutcome/recordCompletedRun` 是唯一语义实现，负责 prelude、cwd/import/`__file__`、expect 哨兵与判定、shots、GPU、环境/args、artifact 过滤、结果解析和 fail-closed。核心不得调用 `jobStart`：是否转作业由外层 transport 决定。
2. **Queue 只是调度 adapter。** `HeadlessJobExecutor` 不再组装脚本/CLI，只把 `JobRecord` 交给注入的 `engine.headlessJob(job)` 并返回 `JobHandle`（pid/done/cancel）。核心默认以 `job.id` 作为 run id；对 queued 作业，显式且合法的公开 `run_id` 只注入子进程 `DSH_RUN_ID`（以及需要时的结构化 error evidence），不替换 `JobRecord.id`，不要求 collect 回执新增同名字段，且因为 queued 模式关闭核心 ledger，不存在“queued ledger 保留显式 run_id”的承诺。同步 legacy 路径继续使用既有台账行为。输出映射为队列既有的 `JobExecutionResult`（exit/stdout/stderr/parsed/artifacts/error）。Queue 继续唯一拥有准入、slot、priority、持久化、取消、状态迁移与终态；queued 模式必须关闭核心自己的 `jobStore.put/applyTransition` 与同步 ledger 收尾，避免同一 JobRecord 被两个 owner 写。核心返回的 `AvailabilityFailure` 映射 `expect`/GPU/超时/启动错误，非零退出仍由 Queue 的 `job_exit_nonzero` 收口。
3. **同步 `/headless` 变薄 facade。** 它调用同一核心并保留原回执/ledger；`as_job/auto_job_ms` 的判断、转交与提交由 `runtime/http/routes/headless.ts` 或等价 transport 外层负责，不再让深层 runner 自行再投队列（具体任务见 D8 与 tasks 5.10）。核心的同步纯执行分支与 queued adapter 都不得在生产路径调用 `jobStart`。旧简化 `headlessArgs` 与 HeadlessJobExecutor 内部 raw-spawn 分支删除，render 的 `RenderJobExecutor/Spawn` 保持现有专用路径。
4. 失败关闭与兼容：同步入口既有输出/字段顺序保持；公开 `blender_run` 使用 route C 后 `workdir` 同目录 import、`script_file` 原身份、`expect` 负向失败、env/args/run_id/hard_exit/gpu 等真实生效。非法 `args` 在 host/Gateway 入口返回 invalid_params，不启动 Blender。

**shots 的 canonical 调用与失败收口（9.5 E 真实验收补充）。** headless 的 shots 前导由 `runtime/core/scripts.ts` 的 `shotsBlock` 生成 Python 片段。preload 只执行 `import dsh_blender_runtime.render.qc_render`，不会把模块级函数名注入脚本 globals，所以此前生成的裸名 `qc_render_views(...)` 在真实 queued/sync 运行中必报 `NameError`；同时异常被 `try/except` 收成 `DSH_SHOTS {"ok":false,...}` 后进程仍 exit 0，`runOk`/queued `outcomeFailure` 未消费 `shotsSummary.ok`，作业看起来成功。修复采用路线 A：`shotsBlock` 改为与 `plan-call` 的 GUI/asJob 路径相同的唯一 canonical 入口 `K.api("render.qc_render")["render_views"](...)`；不选 B（新增 `from ... import qc_render_views` 第二入口，模块拆分/改名即断）或 C（让 preload 注入 globals，恢复已废弃的隐式约定并掩盖同类裸名错误）。同时把 `shotsSummary.ok === false` 纳入 `runOk`，并让 queued 的 `outcomeFailure` 返回 `script_error`（root cause 取 shots error），使同步回执与 queued 结果都不把 shots 失败当成功。回归测试必须断言 canonical `K.api` 调用并覆盖 `DSH_SHOTS ok:false` 的失败映射，不能再只检查字符串包含 `qc_render_views`。

### D6. 将会话无关显式声明为第四个互斥维度，只在 /plan 会话门前短路

`PLAN_READ_ONLY_OPS` 同时包含纯本地读取（catalog/gltf/render_state/render_wait）与必须在 Blender 内读取的检查（audit_*/montage），所以不能以 `readOnly` 直接等于“免会话”。新增 `contracts/source/op-policy.json` 的 `PLAN_SESSION_FREE_OPS`，生成同名常量/判定函数；初始成员精确为：
- `catalog`, `catalog_help`, `help_all`
- `gltf_validate`, `ext_mesh_check`
- `render_state`, `render_wait`
- `PLAN_HOST_LOCAL_OPS` 的 8 个 `vision_*`（可直接展开或生成时并集，但最终声明集合必须可枚举、可对拍）

`render_reset/install/selftest` 有状态变化或 Blender 往返，本次不放进免会话集合；shape_search 走 addon 且原本需要会话，也不放。生成时校验 session-free 与 session-read 不相交，并且不包含写 op。

Gateway `createRouteGate` 的 `opPolicy==='plan'` 分支第一步判断 `isSessionFreePlanOp(op)` → 直接返回 null（在 `leases.gate` 前）；dry-run 的非 session-read 仍按旧规则短路；session-read 与场景只读仍 `gate(readOnly:true)`；写 op 保持原写 gate。host 的 `opGateMode` 与 `planRequestBody` 消费同一生成判定：session-free 不解析会话也不声明 write_scope。`gate` 仍只在中间件执行一次；不修改 handler，也不修改 global lease 结构。

这样 `catalog` 不依赖 attach，`vision_*` 能满足既有 plan-op-dispatch 合同；audit_mesh/foreign caller 的读写边界不会被放宽。

### D7. montage 采用边界适配器，公开名 `images`，兼容 Python 关键字 `paths`

Python `montage(paths, cols=None, tile=..., out=None, labels=None, grid=None, scale_m=None)` 实际返回 dict（成功时 ok/path/size/…，无图时 ok:false）。`handleMontage` 目前把整个 payload 当作一个位置实参，随后在 Python 里做 `"LOOP " + dict`，必然 TypeError；即使只给 dict 序列化，参数仍然错位。

在 TypeScript 边界先构建规范化 kwargs：`images` 与 `paths` 取其一（同时给且不一致则 invalid_params），其余仅透传上述函数签名中的已知字段；调用 `A["montage"](**_json.loads("..."))`，再对返回值 `_json.dumps(..., ensure_ascii=False)` 后加 `LOOP ` 前缀。公共面不新增 `montage_help` op；Python API 的 `help` 保留给直接调用者。公共合同/catalog 示例统一用 `images`；Python API 的 `paths` 作为兼容别名并同步文档。不要改 Python 函数签名为 positional dict——它会破坏已直接调用 `K.api("render.montage")["montage"](paths=…)` 的脚本/自测。

### D8. 验收分层：便宜的结构测试每次跑，真实消费者作为最终门

1. 生成物/DSH 校验层：`node scripts/gen.mjs --check`、tools-generated 测试用 `parameterSchemaSpecToJsonSchema`/`valueSchemaSpecToJsonSchema`/`validateJsonSchemaValue` 对 254 项枚举、真实输出去重、refs、object/string 夹具和 action 矩阵断言。
2. host 单元/集成：fake Gateway 断言 opt help 返回帮助、跨 action 无 HTTP 请求、preset data 的最终 body、tune 空对象/`"{}"`/省略产生相同默认请求而非空对象收到 `args:{}`，以及非空对象与等价字符串的 `args` record 相同、headless 文档字段（含 `shots/expect/hard_exit/gpu/run_id/include_noise`）逐项按值进入 `/job` payload、act.ts 生成 `K.paths.run`、montage handler 的 Python 源码/回执与现有 dispatcher 测试夹具更新。
3. Gateway 单元：middleware 在未 attach caller 下对完整 session-free 清单放行、对 audit_mesh/foreign caller仍拒、写 op仍需授权；生成的策略与三个消费点同源。
4. Python/Blender 实测与加载判据：先构建本次修复的插件并做**只读环境发现**——记录当前运行中的 DSH 进程实际加载的插件/PTC/Gateway 路径，找受支持的本地开发重载或重绑定方式；若找不到，不修改用户已安装副本、不重启桌面，只记录证据并把 9.4/9.5 标为环境阻塞，仍完成其余离线验收。若可加载，再用只读探针确认本次新生成的 enum/AttachmentRef/执行器确实生效后才开始真实 smoke。
5. 真实 GUI smoke（生效后）：在可用 Windows Blender 4.2 + 运行中的 `user-gui` 做小规模真实调用并保存原始回执：`blender_op(plan,audit_mesh)`、`opt help`、`montage(images)`、`blender_see(1:1,544)` 与 sequence、`blender_py(file)` 成功/缺文件、`blender_py()` 默认 see、`blender_run(camera=true)`、tune 对象与非空参数。
6. 真实公开 queued headless smoke 与离线 adapter 回归**两层都要有证据，不能互相替代**：
   - **workdir/script_file**：`engine="none"` 的 queued 实例导入同目录 `helper.py` 得 `GOT 42`；`script_file` 打印的 `__file__` 为原入口且可导入同目录 helper；两条均 completed exit0、无 `DSH_WORKDIR_ERR`/`DSH_SCRIPT_FILE_ERR`。
   - **expect/超时/GPU 失败**：公开 queued 的 expect 负向终态失败并含 `script_error`，去掉 expect 的对照成功，正向满足的对照成功；offline queued-core fake supervisor/outcome 必须分别锁定 `timedOut → job_timeout`、`gpuFailed → gpu_required_missing`、`expectEval.ok=false → script_error` 的 JobExecutionResult.error 与队列终态，不能当成功。真实环境可用时再跑一个短 `timeout_ms` 的超时实例；GPU 硬件条件不可用不强求，但 deterministic outcome 映射不能省。
   - **环境与退出语义**：真实脚本通过 `os.environ`/`K.args` 观察 `env`、带引号 `args`、显式 `DSH_RUN_ID`、`gpu=false` 与 `hard_exit=false` 的无强制 `_exit(0)` 前导，stdout/parsed 回传观察值；核对 `JobRecord.id == job.id`，显式 run_id 只等于子进程 `DSH_RUN_ID`，queued 不写核心 ledger。
   - **辅助字段逐项消费**：`shots`、`include_noise`、`out_json` 分别有 queued 路径证据（真实 queued 优先；shots 若依赖本机 GPU/渲染条件，可用 queued-core fake supervisor 产生文档化 `DSH_SHOTS` 输出并通过真实 JobQueue adapter 提交的集成层补足，写明层级与限制）；`include_noise=false/true` 对照产物清单，`out_json` 文件存在且可解析；不能以只测其中一个或同步 `/headless` 的成功替代。
   - 核心单测/fake-supervisor 只作快速回归；真实 queued 路径环境可用时是最终门。环境不可用时 9.4/9.5 保持未完成并如实记录阻塞，不伪造通过。

## Risks / Trade-offs

**9.3 gate 误报的最小豁免。** 既有 ignored `temp/` 评估证据会被两个仓库扫描器命中；本次只在扫描 ignore 列表补 `temp` 并加回归断言，不改扫描器判定语义或基线。长期修复（扫描器从 git 可见文件集取候选，自动继承 `.gitignore`）作为 parked change 记录在 `openspec/future/gitignore-aware-gate-scans/`，不在本 change 处理。

**生成 Python 片段的裸名调用是类风险。** 本次只修正 `shotsBlock` 并加回归，无法在编译期阻止未来新增的 TS→Python 片段再次调用 preload 模块的裸名函数；统一的 Python 调用生成 helper / 结构性约束作为 parked change 记录在 `openspec/future/canonical-python-api-call-generation/`，不在本 change 处理。

- **共享 enum 本来就允许跨 action 的子动作名**：当前生成器已把 `apply/export/start` 等所有子动作并入 enum，并非 D1 新暴露；漏洞是这些名字可能被误传给 plan 后被静默当作 status/analyze。Mitigation：D1 后仍需 D2 在宿主按 action 收窄并单测，且 D2 紧随生成投影落地；不把多 action 分字段重构塞进本 change。
- **把 AttachmentRef 定为 closed object**：若宿主 saveImage 将来增加字段，当前 `toAttachment` 仍只投影六个字段，所以不会受额外字段影响；若宿主修改这六个字段名则合同测试失败，需要同步 plugin 的类型。绝不以放宽为任何 object 来掩盖生产者错误。
- **session-free 扩大攻击面**：只允许显式声明表的并集在 `/plan` 前置短路；不以 `op.startsWith('vision_')`、`readOnly` 或 `dryRun` 推断。保留 owner 校验给场景只读；对每次新增清单要求证明处理器没有 session/lease 依赖。`ext_mesh_check` 当前不在 readOnly 生成表，但因纯本地将进入新清单；生成校验确保它不会被当成写操作或授予写权限。
- **headless 在前导阶段抛错可能让原本“带警告完成”的坏环境变成明确失败**：这是期望的 fail-closed；合法输入修复后不再触发。调用方若不关心 cwd/__file__ 应omit这些参数，而不是吞错。
- **headless 合并时两个生命周期 owner 可能重复写状态**：Queue 的 JobStore 与核心的 runRec/ledger 都可能写同一 id。Mitigation：queued 模式注入禁用 jobStore/ledger 的 deps 或显式 observer，仅 Queue 迁移 JobRecord；核心提供只读 outcome，同步 receipts 由外层 facade 组装。回归测试锁定 queued 完成不覆盖 JobRecord，cancel 由 Queue/Handle cancel 协作，且核心不再调用 jobStart。
- **抽取核心可能改变同步旧行为**：D5 是行为保持的重构 + 一个 adapter；先用现存 headless/运行台账/golden 测试锁行为，再删除简化 executor。保留同步 receipt 字段顺序和历史 camelCase 输入；公开工具只多接受文档化输入，不改变 render 路径或算子算法。
- **实际 Blender smoke 受本机 GPU/配置影响**：合同行为与渲染质量无关；测试用小脚本/低分辨率，记录耗时与退出码，不把 OIDN/CUDA 可用性当合同前提。
- **改生成文件与文档涉及大量格式差异**：只通过 `node scripts/gen.mjs` 重新生成，不手改 `.generated.ts`；提交前跑生成物新鲜度、typecheck、相关单测/集成与格式检查。
- **部分 apply 已发生，任务清单不能再假设干净基线**：已完成实现但缺验证的任务保持未勾；测试已写好但没保留红跑证据的任务用进度备注说明，不要求回退代码凑失败；具体对账以 tasks.md 各任务备注为准。

## Migration Plan

这是仓库内插件契约修复，不是数据/端口迁移。实施顺序：先补会失败的契约测试（尤其修正现有错误期望的 tools-generated），再改源声明与生成器、重新生成；随后按 D1→D2→D3→D4→D5→D6→D7 顺序修复运行时；最后文档、全量相关测试、真实 GUI/headless smoke。回滚按单个提交反转即可；生成物必须与源一起回滚，不能只回滚生成物或手改它。发布说明注明生成的 enum 去除了从未可执行的假值，并列出新恢复的真实算子与输入形态。
