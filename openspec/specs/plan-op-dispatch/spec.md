# plan-op-dispatch Specification

## Purpose
plan catalog 是 plan op 的对外契约。本 capability 让该契约可被机械验证：目录声明的每个 op 都能通过其声明入口解析到真实的 Python 分派键，链接层不得把不可分派的 op 当作"已知漂移"放过，worker/无头入口与主入口保持同一 API 与 preload。

## Requirements

### Requirement: Catalog op 必须在声明入口可解析

系统必须（SHALL）把 catalog 中声明的每个 plan op 通过其声明路由解析到真实存在的 Python API 分派键。修复后，qc 家族的 `compare_auto` 与 `align_iou` 必须分别命中 `dsh_qc_api` 的 `compare_auto` / `align_iou` 键，而不是返回 `unknown qc op`。

#### Scenario: qc 漂移 op 可执行

- **WHEN** 调用 `blender_rt_plan(op="qc_compare_auto", args={ref_path:"a.png", render_path:"b.png"})` 或 `blender_rt_plan(op="qc_align_iou", args={ref_path:"a.png", render_path:"b.png"})`
- **THEN** 请求经 qc 路由进入 `dsh_qc_api["dispatch"]`，分派键命中真实的 `compare_auto` / `align_iou` 实现并返回结果（成功结果或明确的参数错误），回执不含 `unknown qc op`

#### Scenario: 全家族 parity 无缺口

- **WHEN** 运行 catalog ↔ Python dispatch parity 门禁
- **THEN** 每个非 host-side 家族的每个 catalog op 都映射到一个字面分派键，缺失列表为空

### Requirement: 链接层不得白名单漂移 op

`config/contracts.json` 必须（MUST）只允许 host-side op 通过显式 `hostOps` 声明作为例外；任何缺少 Python 分派键的 catalog op 都必须让 parity 门禁失败，而不是以 drift 备注（`catalogExtras`）通过。

#### Scenario: 缺少分派键时门禁失败

- **WHEN** 某个 catalog op 在声明表中没有对应分派键，且未声明为 host-side
- **THEN** parity 测试失败并报告 family、op 与缺失键，该变更不得合入

#### Scenario: host-side op 显式登记

- **WHEN** 一个 op 由 host 侧在分派前处理（例如 `shape_search`）
- **THEN** 它必须在 `hostOps` 中带 reason 声明，且不得出现在 Python 分派表中；声明与分派表不一致时门禁失败

### Requirement: worker/无头入口与主入口一致

worker/headless 入口对 plan op 必须（SHALL）使用与主入口相同的模块地址与 preload：路由表给出 `<domain>.<module>` 地址，两侧都经 `K.api(addr)` 取分派表，无头脚本由启动方先把包根装进 `sys.path`。不支持的 op 必须返回带 op 名的结构化错误，不得误路由到另一模块或静默给出错值。

#### Scenario: qc_render 走专属 API

- **WHEN** 带 session 调用 `blender_rt_plan(op="qc_render_views", ...)`
- **THEN** worker 路由使用地址 `render.qc_render` 且 `preload` 为同一地址，`K.api("render.qc_render")` 返回该模块的 `API`，结果不是 `unknown op`

#### Scenario: 无映射时明确失败

- **WHEN** worker 路径请求一个没有 headless 映射的 plan op
- **THEN** 回执为 `ok=false`，错误文本包含该 op 名，并提示改走 GUI 通道或先查 catalog；不执行任何几何写入

#### Scenario: 无头脚本自己装根

- **WHEN** 无头进程启动，且从未发生握手
- **THEN** 启动方在同一条 `--python-expr` 里先插入包根再 import 地址，缺少该步时以命名的 `ModuleNotFoundError` 诊断失败

### Requirement: Host-local vision ops bypass the session and addon

catalog 新增的 `vision` 家族及其八个 op 必须（SHALL）在 Gateway/host 侧完成分派：`blender_op` 不得为它们要求 GUI 会话，`planCall` 不得把它们发送到 addon 的 Python dispatch，worker/headless 入口也不得把它们当作 Blender 端 op。缺少视觉运行时，或 `vision_detect` 遇到 `features.dnn` 关闭、DNN 配置切换中、自定义 backend/device 不可用、没有可用模型时，必须返回视觉自身的结构化失败，而不是 `stage=session` 或 `unknown op`。

#### Scenario: No session required
- **WHEN** 没有已连接的 Blender，调用 `blender_op(op="vision_compare", args={ref:"a.png", candidate:"b.png"})`
- **THEN** 请求进入 host 的视觉路径并返回结果或 `stage=vision`/`config` 的失败，不返回 `stage=session`

#### Scenario: Not routed to Blender
- **WHEN** 调用 `vision_analyze` 且 Gateway 已连接 addon
- **THEN** addon 收不到该 op 的 execute_code 请求，Python dispatch 表也不需要新增 `vision_` 键

#### Scenario: DNN gate fails before dispatch
- **WHEN** `features.dnn=false` 时调用 `vision_detect`
- **THEN** 回执为 `stage=config`、`code=dnn_disabled`、`retryable=false`，addon 收不到请求，也不会被误报为 `stage=session` 或 `unknown op`

#### Scenario: DNN backend gate fails before dispatch
- **WHEN** `features.dnn=true`、`vision.dnn.backend=onnxruntime` 且自定义 venv 缺少 ONNX Runtime
- **THEN** 回执为 `stage=config`、`code=dnn_backend_unavailable`，addon 收不到请求，host 不自动安装包或改用 OpenCV 后端

#### Scenario: DNN config switching fails before dispatch
- **WHEN** DNN 配置切换登记为 pending，调用 `vision_detect`
- **THEN** 回执为 `stage=config`、`code=dnn_config_switching`、`retryable=true`，带 active/pending revision，addon 收不到请求，也不被误报为 `stage=session` 或 `unknown op`

### Requirement: Animation family is session-bound and addon-dispatched

catalog 新增的 `animation` 家族及其三个 op（`animation_report`、`animation_selftest`、`animation_help`）必须（SHALL）标记 `requires_session=true`，经 `config/routing.json` 的 GUI 路由进入 addon 的 Python dispatch；不得被 host 的 vision 短路截获，也不得登记为 `config/contracts.json` 的 host family。`animation_report`/`animation_help` 必须走 session-read：要求会话，但不要求 write grant、不获取写租约，也不得登记进 read-only 列表；`animation_selftest` 走写门。

catalog 总数必须为 36 family / 239 op（vision 8 + animation 3），6 工具、29 路由、25 注册 addon 命令、protocol 12 不变。

#### Scenario: Animation requires a session
- **WHEN** 没有已连接的 Blender，调用 `blender_op(op="animation_report", args={objects:["Cube"]})`
- **THEN** 回执为 `stage=session` 的失败，不进入 host vision 路径，也不返回空指标

#### Scenario: Report is session-read, not read-only
- **WHEN** 会话在线但没有 write grant，调用 `animation_report`
- **THEN** 请求经 session-read 门通过并返回报告，不申请 write grant；`animation_report`/`animation_help` 不出现在 `READ_ONLY_OPS` 或 `PLAN_READ_ONLY_OPS`

#### Scenario: Selftest uses the write gate
- **WHEN** 会话在线但没有 write grant，调用 `animation_selftest`
- **THEN** 回执为写门失败，不创建临时 collection

#### Scenario: Animation is routed to the addon
- **WHEN** 会话在线且调用 `animation_report`
- **THEN** 请求经 animation 的 GUI 路由进入 `dsh_animation_api`，addon 收到 execute_code；host 的 `runtime/vision/dispatch.ts` 不被调用

#### Scenario: Animation is not a host family
- **WHEN** 检查 `config/contracts.json` 与 catalog parity
- **THEN** animation 不被列为 host family，三个 op 由 Python dispatch 覆盖；缺失路由或 preload 时门禁失败

### Requirement: Host families are declared, not treated as drift

`config/contracts.json` 必须（MUST）把 `vision` 声明为 host family，并给出 host 入口与 reason；catalog ↔ Python dispatch parity 必须把该家族计为已覆盖而不是漂移。任何 host family 缺少声明、或声明的 host 入口不存在，都必须让 parity 门禁失败。

#### Scenario: Vision parity is green
- **WHEN** 运行 catalog ↔ Python dispatch parity 门禁
- **THEN** `vision` 的八个 op 全部由 host 声明覆盖，缺失列表为空

#### Scenario: Undeclared host family fails
- **WHEN** `vision` 从 `contracts.json` 移除但 catalog 仍保留
- **THEN** parity 门禁失败并报告家族名与八个缺失 op，而不是以 drift 备注通过

### Requirement: plan 分派路由来自声明表

`contracts/source/dispatch.json` MUST 保存 Gateway 到 Python 的 42 条 GUI 分派路由（main 7、module 11、ext 24）；`runtime/core/dispatcher/routes.generated.ts` MUST 由 `scripts/gen.mjs` 生成，MUST NOT 再出现手写的 `MAIN_ROUTES`、`MODULE_ROUTES` 或 `EXT_ROUTES`。路由的 `id`、`kind`、`match`、`op`、`prefix`、`strip`、`addr`、`timeoutMs`、`sub`、`preload` 和 `subAliases` MUST 与现有表逐项一致。

#### Scenario: 生成表覆盖 42 条
- **WHEN** 生成器运行
- **THEN** 生成的 GUI 路由总数为 42，分 family 计数为 7/11/24

#### Scenario: 生成物替代手写表
- **WHEN** 搜索 dispatcher 目录
- **THEN** 没有手写的 `MAIN_ROUTES`/`MODULE_ROUTES`/`EXT_ROUTES` 数组，只有生成的表和消费代码

### Requirement: catalog 是 plan op 元数据的唯一源

`contracts/source/catalog.json` MUST 保存 36 个 family 和 239 个 op 的名称、family、描述元数据与顺序；`runtime/catalog/data.generated.ts` MUST 由它生成，`runtime/catalog/data.ts` MUST 被删除。catalog 的公开类型 `PlanFamily`、字段顺序和 `catalogHash` 算法 MUST 保持兼容。

#### Scenario: 计数与哈希不变
- **WHEN** 运行 catalog 契约测试
- **THEN** family 为 36、op 为 239，`catalogHash` 与改造前一致

#### Scenario: data.ts 不存在
- **WHEN** 检查 `runtime/catalog/`
- **THEN** 只有 `data.generated.ts` 和消费它的 `index.ts`，没有手写 `data.ts`

### Requirement: op policy 同时服务 Gateway 与 host

`contracts/source/op-policy.json` MUST 保存 `PLAN_READ_ONLY_OPS`、`PLAN_HOST_LOCAL_OPS`、`PLAN_SESSION_READ_OPS`、`/job`、`/loop`、`/perf`、`/opt`、`/preset`、`/txn`、`/worker`、`/cmd` 的判定列表，以及 `/plan` 的 dry-run 规则。生成的共享投影 MUST 被 `runtime/http`、`runtime/catalog` 和 `src/tools/op/` 同时消费；MUST NOT 在 `runtime/catalog/data.ts`、`runtime/http/lease.ts`、`src/tools/op/read-only.ts` 或 `src/tools/op/session-read.ts` 保留手写列表。

#### Scenario: host 与 Gateway 使用同一只读集合
- **WHEN** 一个 op 被加入只读集合
- **THEN** 运行生成器后，Gateway 的 gate 判定与 host 的只读工具判定同时包含它

#### Scenario: 手写列表被删除
- **WHEN** 检查上述四个文件
- **THEN** 它们 import 生成投影，不包含第二个数组字面量

### Requirement: 缺失或重复的 op 路由使生成失败

生成器 MUST 校验每个 catalog op 恰好有一条分派路由，且每条路由的 `addr`/`sub` 合法；重复 op、没有路由的 op、路由指向未知 addr、以及未登记的 host-local/session-read op MUST 使生成失败。该检查 MUST 与现有 catalog-dispatch parity 门禁共用同一份声明，而不是再维护一份白名单。

#### Scenario: 重复 op 失败
- **WHEN** `dispatch.json` 中同一个 op 出现在两条路由
- **THEN** 生成器报错并列出 op 与两个 route id

#### Scenario: 缺失路由失败
- **WHEN** catalog 中一个非 host-side op 没有任何分派路由
- **THEN** 生成器报错，gate 失败

### Requirement: 工具面声明与计数的唯一来源

`contracts/source/tools.json` MUST 保存 6 个模型工具名和每个工具的 action 集合；`shared/protocol/tool-surface.generated.ts` MUST 由它生成，并被 `src/tools/action-sets.ts` 与计数生成器消费。`contracts/derived/counts.json` MUST 从 `tools.json`、`catalog.json`、`routes.json`、`dispatch.json`、`protocol.json` 和命令注册表派生，不手写 6/36/239/29/23 这组数字。

#### Scenario: 工具 action 变化可追踪
- **WHEN** 一个工具的 action 集合新增一项
- **THEN** 修改 `tools.json` 并生成后，host 的类型/枚举与 counts 同时变化

#### Scenario: 文档计数来自派生值
- **WHEN** 运行计数生成器并检查 public-contract fixture
- **THEN** fixture 的计数字段与 `counts.json` 完全一致
