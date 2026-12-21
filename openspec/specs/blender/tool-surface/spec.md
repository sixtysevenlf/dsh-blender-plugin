# blender/tool-surface Specification

## Purpose
定义 3.1 的模型工具面为六个稳定的产品能力：`blender_session`、`blender_op`、`blender_py`、`blender_see`、`blender_run`、`blender_inspect`。六个名字是对 3.0.x 旧工具的等价迁移与重命名，不是新的建模或渲染能力；工具名表达用户任务，而不是内部执行方式；内部 worker、队列、显示提供者不暴露为额外工具。早期叙事中的 `render` 工具在本 change 定名为 `blender_run`，因为它同时承载 render 与 headless 两类作业。`blender_py` 是 `do` 的改名：在 GUI 会话内执行 agent 写的脚本与短 Python，是执行通道，不是建模或渲染引擎；没有会话时拒绝，不启动 headless。

## Requirements

### Requirement: The model surface has exactly six tools

The model-visible tool surface SHALL contain exactly `blender_session`, `blender_op`, `blender_py`, `blender_see`, `blender_run`, and `blender_inspect`. Legacy tool names and internal execution concepts MUST NOT be registered as additional model tools.

#### Scenario: Catalog exposes six tools

- **WHEN** the tool catalog is queried
- **THEN** it lists the six names and no legacy viewport, worker, plan, do, headless, job, perf, commands, or cmd tool

#### Scenario: Legacy name is rejected

- **WHEN** a caller invokes a removed tool name
- **THEN** the call fails with a migration hint that maps the old name to one of the six tools

### Requirement: Public tool names carry the blender_ prefix

Every model-visible tool name SHALL start with `blender_`. The six public names are `blender_session`, `blender_op`, `blender_py`, `blender_see`, `blender_run`, and `blender_inspect`. Internal concepts, handlers, routes, and subcommands MAY omit the prefix; a registered model tool without the prefix MUST fail the tool-catalog contract, and the catalog MUST NOT expose an unprefixed alias.

#### Scenario: Catalog names are prefixed

- **WHEN** the tool catalog is queried
- **THEN** every model-visible tool name starts with `blender_`

#### Scenario: Unprefixed tool name is not registered

- **WHEN** a caller invokes `session`, `op`, `py`, `see`, `run`, or `inspect` as a model tool name
- **THEN** the call fails with a migration hint naming the corresponding `blender_*` tool

### Requirement: Each tool has one product boundary

Each of the six tools SHALL own exactly one product boundary: `blender_session` manages GUI sessions and ownership, `blender_op` executes catalog plan operations, `blender_py` executes GUI-session Python, `blender_see` captures GUI viewpoints, `blender_run` submits jobs, and `blender_inspect` provides read-only inspection. Presence MUST NOT add a seventh tool.

#### Scenario: `blender_py` does not run headless

- **WHEN** `blender_py` is called without a GUI session
- **THEN** it returns a session-boundary error and does not start a background Blender

#### Scenario: `blender_run` does not execute arbitrary GUI Python

- **WHEN** a caller sends an arbitrary script through `blender_run` as a render job
- **THEN** validation rejects the script and points to headless job or `blender_py` with the correct boundary

### Requirement: `blender_inspect` is read-only and lists every command

`blender_inspect` SHALL be read-only. `help` SHALL list only the read-only commands it can execute, with name, description, access, gate, enabled, pause-safe, and args. `blender_inspect` MUST execute only those commands; an internal transport command MUST NOT be listed or executable; a known write command name MUST fail with `wrong_tool`; an unknown name MUST fail with `unknown_command`. There MUST be no execute mode or write receipt.

#### Scenario: Help lists the inspectable read-only commands

- **WHEN** `blender_inspect` is called with command=help
- **THEN** it returns the read-only command list and does not list write or internal transport commands

#### Scenario: Read command executes

- **WHEN** `blender_inspect` is called with a read-only command
- **THEN** it returns that command's result without mutating scene or addon state

#### Scenario: Write command is rejected

- **WHEN** `blender_inspect` is called with a write command such as export_scene or set_texture
- **THEN** it returns wrong_tool naming `blender_py`, `blender_op`, or another owning tool and executes nothing

#### Scenario: Unknown command

- **WHEN** `blender_inspect` is called with an unregistered command
- **THEN** it returns unknown_command with did_you_mean suggestions

### Requirement: The command surface is read-only plus internal transports

The addon wire surface SHALL contain 25 registered commands (21 read-only plus 4 internal transports) and 26 wire commands (the 25 plus ping). Internal transports (`execute_code`, `get_viewport_screenshot`, `send_selection_to_dsh`, `send_collection_to_dsh`) MUST NOT appear in `blender_inspect` help or model-facing results. Legacy write, telemetry, and asset-preview commands MUST NOT be registered or exposed.

#### Scenario: Counts match the reduced command surface

- **WHEN** the addon registry, catalog, and behavior matrix are inspected
- **THEN** they report 25 registered commands (21 read-only plus 4 internal) and 26 wire commands (the 25 plus ping)

#### Scenario: Write commands are absent

- **WHEN** the command surface is enumerated
- **THEN** no legacy write command, telemetry command, or asset-preview command is registered or listed by `blender_inspect`

#### Scenario: Internal transport is not model-visible

- **WHEN** `blender_inspect` help or a catalog is queried
- **THEN** `execute_code`, `get_viewport_screenshot`, and the two send commands are not listed as callable model commands

### Requirement: Session mutations obey scope and human pause

Mutating `blender_session` operations, including txn `restore`, `mark`, and `revert`, SHALL require an `exclusive` scope grant. A human pause SHALL reject new mutating session operations without interrupting an operation that already started.

#### Scenario: txn restore requires a grant

- **WHEN** an agent calls txn restore without an exclusive grant
- **THEN** the call fails with scope_conflict and does not modify the scene

#### Scenario: Human pause blocks session mutation

- **WHEN** the human pauses agent writes and an agent calls a mutating session operation
- **THEN** the call is rejected with human pause evidence while read and presence calls continue

### Requirement: `blender_run` is the only job submission surface

`blender_run` SHALL be the only model tool that submits render or headless jobs. It SHALL expose submit, status, wait, collect, cancel, list, and `perf` (queue metrics), and it MUST NOT provide a synchronous execution mode or a separate job tool.

#### Scenario: Submit and control use one tool

- **WHEN** an agent submits a render and later checks or cancels it
- **THEN** all operations use `blender_run` with the returned jobId

#### Scenario: No second job tool

- **WHEN** the surface is inspected
- **THEN** there is no headless, job, or render tool beside `blender_run`

### Requirement: Internal execution is not model-visible

The worker, virtual display provider, queue scheduler, and job persistence SHALL be internal. A worker MUST NOT appear as a session kind or a tool, and a headless job MUST NOT appear as a session. Diagnostics MAY expose internal health, but MUST NOT add callable model tools.

#### Scenario: Worker is not a session

- **WHEN** the `blender_session` tool lists kinds
- **THEN** only user-gui and virtual-gui are returned

#### Scenario: Internal diagnostics do not add tools

- **WHEN** `blender_inspect` returns worker, provider, or queue health
- **THEN** the data is diagnostic output and no new model tool is registered

### Requirement: The six-tool count is contractual

The tool count SHALL be six in the tool catalog, behavior matrix, documentation, and package metadata. A contract test MUST fail if a seventh tool is registered or if a legacy name reappears without an explicit version change.

#### Scenario: Count drift is caught

- **WHEN** a new model tool is registered
- **THEN** the contract test fails until the count and every compatibility document are updated

#### Scenario: Six tools remain consistent

- **WHEN** the release gate runs
- **THEN** all tool-count sources report six and the behavior matrix has one row group per tool

### Requirement: 工具参数和输出是显式 schema

6 个模型工具 MUST 各自声明参数 schema、动作枚举和输出 schema。`action` 枚举 MUST 来自 `contracts/source/tools.json`；`blender_op.op` 枚举 MUST 由 catalog 各 family 的公开全名（`prefix + opOrder`）、Gateway 元 op `catalog`/`catalog_help`/`help_all` 与 `tools.json` 声明的 `loop`/`opt`/`preset` 子动作取并集生成，catalog 仍是 `plan` 算子来源。`opOrder` 里的局部子命令不是公开 op 名；`contracts/derived/ops.json` 只用于 Python dispatch，MUST NOT 进入模型 schema。输出 MUST 是成功文本/附件与失败 envelope 的联合。

#### Scenario: 未知 action 由参数 schema 拒绝

- **WHEN** 调用任一工具并传入该工具 `actions` 之外的值
- **THEN** DSH 参数校验在 execute/HTTP 之前失败并列出该工具的可用 action，工具不执行且不返回工具 failure envelope

#### Scenario: op 枚举包含 catalog 239 与固定子动作

- **WHEN** 检查 `blender_op` 的 `op` 参数枚举并与运行时 `PLAN_CATALOG` 的 `prefix + op` 比较
- **THEN** 枚举含有全部 238 个不同公开名（覆盖 catalog 的 239 条声明），并含三个 Gateway 元 op 与 tools.json 声明的 loop/opt/preset 子动作；去重后的正确集合恰为 254 项，含 `catalog`、`catalog_help`、`help_all`、`audit_help`、`material_scan`、`uv_stats`、`sweep_build`、`montage`，不含错误的裸动词 `scene`、`stats`、`build`

#### Scenario: plan 拒绝内部非 catalog op

- **WHEN** 调用 `blender_op action=plan` 并传入只存在于 `contracts/derived/ops.json` 的非 catalog op（例如 `asm_fix_clash`）
- **THEN** DSH 参数校验在 execute/HTTP 之前拒绝该 op，模型面不会看到内部 op

#### Scenario: 输出 schema 拒绝错误结构

- **WHEN** execute 返回的对象既不匹配成功结构也不匹配失败 envelope
- **THEN** DSH registry 在 `output.render` 之前拒绝该 canonical value，不把原始对象当作模型输出

#### Scenario: 失败输出通过 schema

- **WHEN** execute 返回 `{ text, envelope: ToolFailureEnvelope }`
- **THEN** 输出 schema 接受该结果，且 envelope 包含 canonical Failure 字段以及人读的 `message`、`next_action`

#### Scenario: 并发和超时元数据保留

- **WHEN** 六个工具注册到 DSH
- **THEN** `vTool` 保留每个工具原有的 `isConcurrencySafe` 和 `timeoutMs`，并发分组和超时预算与 alpha.1 一致，不因拆成 `schema`/`execute`/`present` 而丢失

### Requirement: 工具成功输出有两个合法形状

成功输出 MUST 同时接受 text-only 和 receipt-bearing。text-only 只含必填 `text: string` 与可选 `image`（单个 `AttachmentRef` 对象）或 `images`（`AttachmentRef[]`）；`image`/`images` MUST NOT 被声明为字符串 id 或路径。`AttachmentRef` MUST 是宿主 attachments 实际返回并由 renderer 原样透传的 closed object，字段与附加约束见 Scenario。receipt-bearing 仅 `blender_op` 允许 `envelope: PlanReceipt`，`envelope` MUST NOT 全局 required；`help`/`loop`/`opt`/`preset` MUST 返回 text-only。

#### Scenario: 非 plan 成功输出通过 schema

- **WHEN** `blender_op action=help`、`loop`、`opt` 或 `preset` 成功返回 `{ text }`
- **THEN** registry 的 output schema 接受该结果；text-only success 不要求 `envelope`，也不被误判为 Failure

#### Scenario: 每个 action 的成功输出都被验证

- **WHEN** 表驱动测试对 help/loop/opt/preset/plan 的成功值以及含图片附件、receipt 的成功值运行 DSH 的 `validateJsonSchemaValue`
- **THEN** 每个 action 至少有一个通过的成功形状；带实际 `AttachmentRef` 对象的 `blender_see` 单帧、`blender_py(see=true)`、`blender_op` plan 附图回执也 MUST 通过，不能只在没有图片时通过

#### Scenario: blender_op 成功 receipt 通过 schema

- **WHEN** `blender_op action=plan` 返回 `{ text, envelope: PlanReceipt }`，且 `envelope.contract` 为 `receipt.v2`、没有 `ok` 字段
- **THEN** 只有 `blender_op` 的成功 schema 接受该结果；其他五个工具的成功 schema 不接受 `envelope`，也不把 receipt 当作失败 envelope

#### Scenario: 字符串 id 不能冒充图片附件

- **WHEN** 任一工具的成功值把 `image` 或 `images[]` 填成裸字符串而不是 AttachmentRef 对象
- **THEN** 输出 schema 拒绝该结构；真实宿主保存图片后产生的对象形状被接受并由 renderer 生成同对象的 image block

#### Scenario: AttachmentRef 只允许封闭字段集

- **GIVEN** 宿主 attachments 的 `saveImage` 返回真实引用，`toAttachment` 投影出对象
- **WHEN** 输出 schema 校验该对象，以及缺少任一必填字段、包含未知额外属性的变体
- **THEN** 只允许必填 `attachmentId`、`mediaType`、`bytes`、`width`、`height` 与可选 `name`；真实对象无 name 或有 name 均通过，缺必填或含额外属性被拒绝

### Requirement: 工具参数声明必须接受文档化的运行时输入

六个工具的生成参数 schema MUST 与公开文档及真实执行器一致。文档化的合法值 MUST 被 DSH 编译后的参数校验接受并到达执行器，MUST NOT 因生成 schema 过窄而被宿主提前拒绝；枚举收窄时不得误删仍被运行时支持的值。

#### Scenario: render 的 camera 同时接受布尔值与相机名

- **GIVEN** 场景中已有活动相机
- **WHEN** 调用 `blender_run(action="submit", kind="render", camera=true, …)` 或传 `camera="Camera"`
- **THEN** 两种值都通过 DSH 参数校验；`true` 到达渲染执行器表示使用 scene.camera，字符串表示指定相机名

#### Scenario: tune 的 args 接受对象并兼容 JSON 字符串

- **WHEN** 调用 `blender_run(action="tune", op="status", args={})`、`args="{}"`、省略 `args`，或传非空对象 `args={"engine":"cycles"}` 与等价字符串
- **THEN** 全部通过 DSH 参数校验，不再出现 `"args" must be a string`；空对象、`"{}"` 与省略都规范化为“无覆盖参数”，产生的 `/perf` 请求相同（不要求显式附带 `args:{}`）；非空对象与等价 JSON 字符串得到同一个非空记录并随 `/perf` 的 `args` 发送

#### Scenario: headless 文档字段进入生成的参数 schema

- **WHEN** 检查 `blender_run` 的生成参数定义并传入 headless 作业
- **THEN** `shots`、`expect`、`hard_exit`、`gpu`、`run_id` 与既有 `include_noise` 等文档字段都被声明并按值转发，不再只存在于运行时或文档

### Requirement: JSON 对象参数不得被二次字符串化损坏

`blender_op action=preset` 的 `data` MUST 同时接受 JSON 对象和对象字符串；对象 MUST 原样到达 preset 执行层，字符串 MUST 解析为对象；无法解析或不是对象的输入 MUST 返回结构化 `invalid_params`。执行器 MUST NOT 对已通过宿主校验的对象执行 `String(obj)` 后再 JSON.parse。

#### Scenario: preset save 接受 data 对象

- **WHEN** 以 `data={"inputs.Roughness":0.4}` 调用 `blender_op action=preset op=save`
- **THEN** DSH 校验通过，Gateway 收到同名嵌套对象而非 `[object Object]` 或解析错误

#### Scenario: preset save 兼容 data JSON 字符串

- **WHEN** 以 `data="{ \"inputs.Roughness\": 0.4 }"` 调用同一操作
- **THEN** 解析后到达 Gateway 的对象与直接传对象时一致

#### Scenario: 非法 data 返回 invalid_params

- **WHEN** `data` 是截断的 JSON、数组或标量
- **THEN** 在发往 Gateway 前返回注册的 invalid_params envelope，消息指出 data 必须是 JSON 对象

### Requirement: blender_op 的 action 只执行本 action 声明的子动作

`blender_op` 的共享 `op` enum MAY 列出所有动作的合法名字，但运行时 MUST 按 `action` 从 `tools.json` 的 `opSubactions` 收窄并校验。`opt/help` MUST 返回帮助文本而不是执行分析；loop、opt、preset 收到不属于本 action 的名字、plan 收到仅属于子动作的名字时 MUST 返回 `invalid_params` 并给出正确 action 或可用值，MUST NOT 静默改派为 status/analyze。

#### Scenario: opt help 返回帮助而非对象分析

- **GIVEN** 有一个 ready 的 GUI 会话
- **WHEN** 调用 `blender_op(action="opt", op="help")`
- **THEN** 返回 opt 的 help 文本/回执，不含 `objects`、`groups`、`joinable` 等分析结果，也不以 opt_analyze 访问场景

#### Scenario: 跨 action 的子动作被拒绝

- **WHEN** 调用 `blender_op(action="loop", op="apply")` 或 `action="opt", op="start"` 或 `action="preset", op="join"`
- **THEN** 在调用 Gateway 前返回 invalid_params，列出该 action 的合法子动作；不会请求 /loop 或 /opt 后被静默当作 status/opt_analyze

#### Scenario: plan 不执行子动作专有名字

- **WHEN** 以默认 `action=plan` 或显式 `action=plan` 传入 `op="apply"`、`op="start"` 或 `op="bench"`
- **THEN** 在宿主侧以 invalid_params 拒绝，并提示 `apply` 属于 preset、`start/bench` 属于 loop；不会到达 Python dispatch 才报 unknown contract op

### Requirement: blender_py 的 code 与 file 模式执行等价

`blender_py` MUST 接受 `code` 或 `file` 至少之一并在同一 ready GUI 会话、同一持久内核中执行。`file` MUST 读取并执行指定磁盘脚本，返回与等价 inline `code` 相同的成功/失败 envelope 和 stdout/stderr 投影；文件不存在或脚本异常 MUST 返回结构化 `py_error`，MUST NOT 因调用不存在的内核属性而失败。

#### Scenario: file 模式执行工作区脚本

- **GIVEN** 一个内容为 `print("HELLO_FROM_FILE")` 的 UTF-8 `.py` 文件位于工作区且已有 ready GUI 会话
- **WHEN** 调用 `blender_py(file="…/脚本.py", see=false)`
- **THEN** 返回 `PY ok` 且 stdout 含 `HELLO_FROM_FILE`；同一内容的 inline `code` 也得到相同输出形状，不再出现 `AttributeError: run`

#### Scenario: 不存在的脚本文件明确失败

- **WHEN** 调用 `blender_py(file="…/不存在.py", see=false)`
- **THEN** 返回 `py_error` envelope，根因包含找不到脚本或 `FileNotFoundError`，不返回成功回执

### Requirement: headless 的 workdir 与 script_file 上下文必须实际生效

`blender_run(action="submit", kind="headless")` MUST 落实文档化的 `workdir` 与 `script_file` 语义：workdir 在用户脚本前设置为进程 cwd 并插入 import 根；script_file 在用户脚本前把 `__file__` 设为原脚本路径并使其目录可 import。初始化失败 MUST NOT 只打印被吞掉的错误后仍假装上下文已生效。

#### Scenario: workdir 使同目录模块可导入

- **GIVEN** 工作区目录 `probe/` 中有 `helper.py`（定义 `VALUE=42`）和入口脚本 `print("GOT", helper.VALUE)`，启动器的默认 cwd 不是 `probe/`
- **WHEN** 提交 `blender_run(kind="headless", script=…, workdir="…/probe", outdir=…, engine="none")` 并 wait/collect
- **THEN** 作业 completed、退出码 0、stdout 含 `GOT 42`，不含 `DSH_WORKDIR_ERR` 或 `ModuleNotFoundError`

#### Scenario: script_file 保留原文件身份

- **GIVEN** `probe/02_entry.py` 导入同目录 `helper.py` 并打印 `__file__`
- **WHEN** 用 `blender_run(kind="headless", script_file="…/probe/02_entry.py", outdir=…)` 执行
- **THEN** stdout 的 `__file__` 指向原 `02_entry.py` 而不是临时 wrapper，导入成功且无 `DSH_SCRIPT_FILE_ERR`

#### Scenario: 路径上下文初始化失败不得被静默吞掉

- **GIVEN** workdir 或 script_file 的生成前导需要调用路径 helper，而该 helper 缺失或抛出异常
- **WHEN** headless 作业执行初始化前导并到达该失败点
- **THEN** 作业不得报告 completed/success，诊断包含该初始化异常（非零退出或明确 `script_error`/失败回执），且不把缺少 cwd、import 根或 `__file__` 的上下文当作已生效后继续报告成功

### Requirement: 公开 queued headless 必须真实执行文档化的全部选项

`blender_run(action="submit", kind="headless")` 经 `/job` 调度的作业 MUST 与同步无头入口共用同一份选项规范化、脚本/前导生成、执行收集与失败分类实现；Queue 只拥有准入、取消、持久化和终态。`expect` 不满足、GPU 必需项不可用或超时必须使作业终态为失败且带对应失败理由，MUST NOT 以 `completed`/ok 返回到模型。`env`、`args`、`run_id`、`gpu`、`hard_exit`、`include_noise`、`out_json`、`shots` 等文档字段 MUST 对真实子进程、回执或解析结果产生其文档所述作用，不得只停留在 HTTP 请求体或 schema。`shots` MUST 经与 GUI/asJob 相同的 `K.api("render.qc_render")["render_views"]` 公开入口执行，MUST NOT 依赖 preload 把模块函数名注入脚本 globals；`DSH_SHOTS` 返回 `ok:false` 时该作业 MUST 以 `script_error` 失败（同步回执 `ok` 为 false），MUST NOT 以 exit 0/completed 表示成功。对 queued 作业，`JobRecord.id` 始终是队列分配的 `job.id`；显式合法的公开 `run_id` 只保证作为子进程的 `DSH_RUN_ID`（经 `os.environ` 可观察）生效，不改变队列身份，也不要求 queued 核心写同步 ledger 或 collect 回执新增同名字段。

#### Scenario: queued 作业的 expect 负向断言使作业失败

- **GIVEN** 一个使用 `engine="none"`、不创建任何 Blender 对象的小脚本，经 `blender_run(action="submit", kind="headless", script=…, expect={"minNewObjects":1})` 提交到 `/job`
- **THEN** 脚本正常退出后 `expect` 判定仍为不满足，作业终态不是 completed，回执/错误含 expect 或观察结果说明；相同脚本不带 `expect` 时为 completed

#### Scenario: queued 作业真实传递运行环境与命令行

- **WHEN** 同一文档化 headless 作业提供 `env={"DSH_PROBE_ENV":"v1"}`、`args='--probe "two words"'`、`run_id`、`gpu=false` 与 `hard_exit=false`
- **THEN** 脚本在 `os.environ`/`K.args` 等文档入口观察到 `DSH_PROBE_ENV=v1`、带引号参数 `two words`、`DSH_RUN_ID=<显式 run_id>`、GPU 关闭信号及 `hard_exit=false` 对应的无强制 `_exit(0)` 前导；`JobRecord.id` 仍是队列的 `job.id`，不以显式 `run_id` 替换，也不要求 queued 路径写同步 ledger；回执从子进程 stdout/stderr/parsed 确实反映这些观察值。不实现或忽略这些字段的第二套 queued executor 不能满足本 Scenario

#### Scenario: queued 作业的 GPU 必需项不可用或超时以失败收口

- **GIVEN** 一个已入队的 headless 作业：要么其核心执行结果报告必需 GPU 不可用（`gpuFailed`），要么进程超过 `timeout_ms` 被终止（`timedOut`）；adapter 单测可以 fake supervisor/outcome 确定性地构造这两种状态
- **WHEN** queued adapter 把结果交还 JobQueue 并形成终态
- **THEN** 前者返回带 `gpu_required_missing` 的结构化 error，后者返回带 `job_timeout` 的结构化 error；队列终态均为失败而非 completed/ok，错误能定位到该 `job.id`，且不得静默回落 CPU 或继续等待

#### Scenario: queued 作业真实消费 shots、include_noise 与 out_json

- **GIVEN** 经公开 queued 路径提交的小型 headless 作业分别提供有效的 `shots` 配置、一个包含普通输出和应过滤文件（如 `__pycache__`）的 `outdir` 并切换 `include_noise`，以及指向临时路径的 `out_json`
- **WHEN** 作业完成并由 wait/collect 读取结果与产物清单
- **THEN** `shots` 的观察结果出现在解析/回执中而不是被忽略；`out_json` 指定文件被写出并可解析为结构化结果；`include_noise=false` 时过滤项不进入产物清单，为 true 时按文档保留；每项都必须有该 queued 路径的独立证据，不能以只验证其中一项或同步入口结果代替

#### Scenario: queued shots 失败按 script_error 收口

- **GIVEN** 经 queued 路径提交的 headless 作业产生了 `DSH_SHOTS {"ok":false,"error":"…"}`（例如视图或渲染失败），子进程仍 exit 0
- **WHEN** queued adapter 收集并映射作业结果
- **THEN** 结果 `error.code` 为 `script_error` 且根因包含 shots 错误，队列终态不是 completed/ok；同配置成功 `DSH_SHOTS ok:true` 对照无 error；生成脚本中的 shots 调用必须使用 `K.api("render.qc_render")["render_views"]`，不能出现裸名 `qc_render_views(` 调用

### Requirement: 降级诊断工具不扩展公开 surface

当 schemastery 解析失败、六个模型工具无法注册时，插件 MUST 仍注册一个名为 `blender_session` 的降级诊断占位工具；该工具 MUST 通过显式的 `parameters`/`output` 表达原因和修法，MUST NOT 读取生成工具 schema，MUST NOT 进入 `TOOL_NAMES` / `TOOL_OUTPUT_SCHEMAS` 或成为第七个公开工具。正常加载时 MUST NOT 注册该占位工具。

#### Scenario: schema 解析失败仍可诊断

- **WHEN** host 无法解析 schemastery，插件进入降级加载
- **THEN** 调用 `blender_session` 返回 schema 解析错误、试过的名字和修法，而不是让六个工具无提示消失

#### Scenario: 诊断工具不污染生成 surface

- **WHEN** 检查 `TOOL_NAMES` / `TOOL_OUTPUT_SCHEMAS`
- **THEN** 它们只包含六个公开工具，降级诊断的显式 schema 不出现在生成 map 中

### Requirement: 工具失败使用注册 envelope

所有工具失败 MUST 由 `contracts/source/errors.json` 注册的 failure code 经 `failure(code, details, opts)` 构造。失败 envelope MUST 是扁平结构：canonical `Failure` 的 `ok:false`、`code`、`error`（code 字符串）、`hint`、`stage`、`http`、`retryable`，加上 `message`、`next_action` 和可选 `detail`/`root_cause`/`fix`/`fallback`/`evidence`；MUST NOT 使用嵌套 `error` 对象、ad-hoc error 或第二套 failure 构造器。端口冲突 MUST 返回注册的 `GATEWAY_IN_USE` 扁平 failure envelope，不得抛出未注册 code。presentation MUST 只做纯投影，MUST NOT 重复做结构校验或对 schema-valid 值抛错。

#### Scenario: 未注册 code 被拒绝

- **WHEN** 工具代码尝试用未注册的 failure code 构造失败
- **THEN** `failure()` 拒绝该 code 并指出未知 code，而不是发送自由格式错误

#### Scenario: 端口被其他 host 占用时返回结构化 failure

- **WHEN** supervisor 的 `ensureReady` 因 foreign host 或不可识别的 listener 返回 `GATEWAY_IN_USE`，且模型工具执行
- **THEN** 工具返回 `{ text, envelope }` failure，`code=GATEWAY_IN_USE`、`stage=config`、`next_action` 给出可执行的端口/启动处理方式；不 spawn 或复用 foreign Gateway，不抛出 `unregistered failure code`

#### Scenario: 失败卡片字段来自扁平 envelope

- **WHEN** 工具返回失败并在 DSH 中渲染
- **THEN** 渲染读取统一扁平 envelope 的 `code`、`error`、`hint`、`message` 和 `next_action`，不依赖各工具自有的错误形状

#### Scenario: present 不重复校验

- **WHEN** schema-valid 的输出进入 present
- **THEN** present 只投影文本和卡片字段，不抛出第二个结构校验错误
