# Spec Delta

## MODIFIED Requirements

### Requirement: Catalog op 必须在声明入口可解析

系统必须（SHALL）把 catalog 中声明的每个 plan op 通过其声明路由解析到真实存在的 Python API 分派键。修复后，qc 家族的 `compare_auto` 与 `align_iou` 必须分别命中 `K.api("render.qc")` 的 `compare_auto` / `align_iou` 键，而不是返回 `unknown qc op`。

#### Scenario: qc 漂移 op 可执行

- **WHEN** 调用 `blender_op(op="qc_compare_auto", args={ref_path:"a.png", render_path:"b.png"})` 或 `blender_op(op="qc_align_iou", args={ref_path:"a.png", render_path:"b.png"})`
- **THEN** 请求经 qc 路由进入 `K.api("render.qc")["dispatch"]`，分派键命中真实的 `compare_auto` / `align_iou` 实现并返回结果（成功结果或明确的参数错误），回执不含 `unknown qc op`

#### Scenario: 全家族 parity 无缺口

- **WHEN** 运行 catalog ↔ Python dispatch parity 门禁
- **THEN** 每个非 host-side 家族的每个 catalog op 都映射到一个字面分派键，缺失列表为空

### Requirement: 链接层不得白名单漂移 op

`contracts/source/op-policy.json` 与 `contracts/derived/ops.json` 必须（MUST）只允许 host-side op 通过显式 `host_side` 策略项声明作为例外；任何缺少 Python 分派键的 catalog op 都必须让 parity 门禁失败，而不是以 drift 备注（`catalogExtras`）通过。

#### Scenario: 缺少分派键时门禁失败

- **WHEN** 某个 catalog op 在 `contracts/derived/ops.json` 中没有对应分派键，且未在 `contracts/source/op-policy.json` 中声明为 host-side
- **THEN** parity 测试失败并报告 family、op 与缺失键，该变更不得合入

#### Scenario: host-side op 显式登记

- **WHEN** 一个 op 由 host 侧在分派前处理（例如 `shape_search`）
- **THEN** 它必须在 `contracts/source/op-policy.json` 的 `host_side` 中带 reason 声明，且不得出现在 Python 分派表中；声明与分派表不一致时门禁失败

### Requirement: Animation family is session-bound and addon-dispatched

catalog 新增的 `animation` 家族及其三个 op（`animation_report`、`animation_selftest`、`animation_help`）必须（SHALL）标记 `requires_session=true`，经 `contracts/source/dispatch.json` 的 GUI 路由进入 addon 的 Python dispatch；不得被 host vision 截获，也不得登记为 `contracts/source/op-policy.json` 的 host family。`animation_report`/`animation_help` 必须走 session-read：要求会话，但不要求 write grant、不获取写租约，也不得登记进生成的 read-only op policy；`animation_selftest` 走写门。

catalog 总数必须为 36 family / 239 op，6 工具、29 路由、25 注册 addon 命令、protocol 13 不变。

#### Scenario: Animation requires a session

- **WHEN** 没有已连接的 Blender，调用 `blender_op(op="animation_report", args={objects:["Cube"]})`
- **THEN** 回执为 `stage=session` 的失败，不进入 host vision 路径，也不返回空指标

#### Scenario: Report is session-read, not read-only

- **WHEN** 会话在线但没有 write grant，调用 `animation_report`
- **THEN** 请求经 session-read 门通过并返回报告，不申请 write grant；`animation_report`/`animation_help` 不出现在生成的 read-only op policy 中

#### Scenario: Selftest uses the write gate

- **WHEN** 会话在线但没有 write grant，调用 `animation_selftest`
- **THEN** 回执为写门失败，不创建临时 collection

#### Scenario: Animation is routed to the addon

- **WHEN** 会话在线且调用 `animation_report`
- **THEN** 请求经 animation 的 GUI 路由进入 `K.api("animation.animation")`，addon 收到 execute_code；host 的 `runtime/capabilities/vision` 不被调用

#### Scenario: Animation is not a host family

- **WHEN** 检查 `contracts/source/op-policy.json` 与 catalog parity
- **THEN** animation 不被列为 host family，三个 op 由 Python dispatch 覆盖；缺失路由或 preload 时门禁失败

### Requirement: Host families are declared, not treated as drift

`contracts/source/op-policy.json` 必须（MUST）把 `vision` 声明为 host family（`host_side`），并给出 host 入口与 reason；catalog ↔ Python dispatch parity 必须把该家族计为已覆盖而不是漂移。任何 host family 缺少声明、或声明的 host 入口不存在，都必须让 parity 门禁失败。

#### Scenario: Vision parity is green

- **WHEN** 运行 catalog ↔ Python dispatch parity 门禁
- **THEN** `vision` 的八个 op 全部由 host 声明覆盖，缺失列表为空

#### Scenario: Undeclared host family fails

- **WHEN** `vision` 从 `contracts/source/op-policy.json` 移除但 catalog 仍保留
- **THEN** parity 门禁失败并报告家族名与八个缺失 op，而不是以 drift 备注通过
