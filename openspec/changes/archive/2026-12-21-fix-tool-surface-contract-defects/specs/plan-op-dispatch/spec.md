# Spec Delta — plan-op-dispatch

## ADDED Requirements

### Requirement: 会话无关的本地 plan op 必须在会话门前执行
`/plan` MUST 区分会话无关的 Gateway-local op、需要场景的只读 op 与写 op。声明为会话无关的 op MUST 在 HTTP 中间件的会话/租约 gate 之前本地短路，并到达自己的处理器返回结果或领域内失败（如依赖缺失、视觉未装配），MUST NOT 因没有已 attach 的 GUI 返回 `session_unavailable`。host 与 Gateway MUST 消费同一份生成分类；需要 Blender 的只读 op 仍必须附加会话但不需要写 grant。

#### Scenario: 未附加任何会话时读取目录
- **GIVEN** Gateway 运行但当前 caller 尚未 attach 任何 GUI 会话
- **WHEN** 调用 `blender_op(action="plan", op="catalog", args={"family":"all"})`、`op="catalog_help"` 或 `op="help_all"`
- **THEN** 得到 `receipt.v2` 的目录结果而非 session_unavailable；不启动、不占用任何 Blender 进程

#### Scenario: host-local vision op 在会话门前放行
- **GIVEN** 没有已连接的 Blender 或 caller 没有 GUI 会话
- **WHEN** 调用 `blender_op(action="plan", op="vision_status")` 或其他 `vision_*`
- **THEN** 请求到达 Gateway 的 vision dispatcher，返回状态或 stage=vision/config 的领域失败；不得返回 stage=session 或 session_unavailable，addon 收不到请求

#### Scenario: 纯本地外部检查与渲染标志读取不依赖会话
- **WHEN** 未 attach GUI 时调用 `gltf_validate`、`ext_mesh_check`、`render_state` 或 `render_wait`
- **THEN** 分别由 ext-check / render-guard 本地处理器响应：`render_state` 返回 busy/stale 字段，`render_wait` 返回 idle/timeout 结果，外部检查返回自身 verdict 或依赖缺失说明；不因 session gate 被提前拒绝，也不获取写租约

#### Scenario: 需要场景的只读检查仍走会话只读门
- **GIVEN** 没有已附加的 GUI 会话，或该 caller 不是会话的 owner/attached agent
- **WHEN** 调用 `audit_mesh`、`audit_connectivity`、`montage` 等需要在 Blender 内读取场景的只读 op
- **THEN** Gateway 仍按 session read gate 拒绝无会话或非 owner 的请求，不将其当作 session-free；有合法会话时无需写 grant 即可执行

#### Scenario: 写 op 不因本规则获得旁路
- **WHEN** 未授权时调用 `material_apply`、`shape_loft` 或其他写作用域 op，或调用未列入会话无关清单的 op
- **THEN** 仍执行原有写 gate 或只读会话 gate，不会因 `isReadOnlyRouteOp`、host-local 或 hash 名字相近而跳过

### Requirement: 声明式 plan 特种处理器必须遵守目标 API 的调用契约
`blender_op(action="plan")` 的特殊分派处理器 MUST 以目标 Python API 的真实参数名与返回类型调用。`montage` MUST 接受 catalog 承诺的 `images`（并兼容 API 的 `paths` 别名）及 `cols`/`tile`/`out`/`labels`/`grid`/`scale_m`，以关键字参数调用真正生成拼图的函数，并把字典结果序列化为单行 JSON 回执；MUST NOT 把整个 payload 当作单个位置参数再对字典做字符串拼接。

#### Scenario: 使用 catalog 示例生成 PNG 拼图
- **GIVEN** 已有 ready GUI 会话且磁盘上有两张可读 PNG
- **WHEN** 调用 `blender_op(action="plan", op="montage", args={"images":[a,b],"cols":2,"tile":256,"out":"…/montage.png"})`
- **THEN** 返回 verdict=pass 的 receipt 与文本，无 `TypeError: can only concatenate str (not "dict") to str`；输出文件存在、可读且为包含两张输入的拼图

#### Scenario: Python API 的 paths 别名同样可用
- **WHEN** 同一请求用 `args={"paths":[a,b],"out":…}`，或同时给 `images` 与不同的 `paths`
- **THEN** 只给 `paths` 时被接受并与 `images` 产生相同结果；两套别名冲突时返回 invalid_params，不猜测用哪组图

#### Scenario: montage 无效输入按领域失败返回
- **WHEN** images/paths 为空、文件不可读、输出目录不可写或输出路径无效
- **THEN** 返回结构化失败/带 ok=false 的结果并说明原因，不会显示成功回执或生成损坏的产物
