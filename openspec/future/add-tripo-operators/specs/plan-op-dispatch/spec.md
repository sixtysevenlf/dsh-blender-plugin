# Spec Delta

## MODIFIED Requirements

### Requirement: op policy 同时服务 Gateway 与 host

`contracts/source/op-policy.json` MUST 保存只读、host-local、host-effect、session-read 及按路由的 op 判定列表与 `/plan` dry-run 规则。`hostEffectOps` 与只读/host-local/session-free 集合互斥，表示会话无关但非只读、受 host 侧副作用门约束的外部操作。生成投影 MUST 被 `runtime/http`、`runtime/catalog` 与 `src/tools/op/` 共用；上述消费方不得再维护手写策略列表。

#### Scenario: host 与 Gateway 使用同一只读集合
- **WHEN** 一个 op 被加入只读集合
- **THEN** 运行生成器后，Gateway 的 gate 判定与 host 的只读工具判定同时包含它

#### Scenario: host-effect 不是只读的同义词
- **WHEN** 一个 Tripo 提交算子被声明到 `hostEffectOps` 而不是只读/host-local/session-free 集合
- **THEN** host 不把它当只读查询或免确认调用，Gateway 不因它需要 host 执行就给它 write_scope 或 Blender 租约；生成物与声明逐项一致

#### Scenario: 手写列表被删除
- **WHEN** 检查上述四个文件
- **THEN** 它们 import 生成投影，不包含第二个数组字面量

### Requirement: 会话无关的本地 plan op 必须在会话门前执行

`/plan` MUST 区分会话无关的只读 Gateway-local op、会话无关但产生外部副作用的 host-effect op、需要场景的只读 op 与写 op。声明为会话无关的只读 op 或 host-effect op MUST 在 HTTP 中间件的会话/租约 gate 之前到达自己的处理器并返回结果或领域失败，MUST NOT 因没有已 attach 的 GUI 返回 `session_unavailable`，也不得获取 Blender 写租约。host-effect 仍是受门控的非只读调用，必须满足 host 副作用/费用确认；host 与 Gateway MUST 消费同一份生成分类，需要 Blender 的只读 op 仍附加会话但不需要写 grant。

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

#### Scenario: host-effect 在会话门前到达 host 但不绕过费用确认

- **GIVEN** 没有 attach 的 Blender，Agent 调用合法的 Tripo 任务算子
- **WHEN** `/plan` 的中间件按生成策略分类该 op
- **THEN** 它不因缺少会话/租约被拒，到达 host-effect adapter；没有 `confirm:true` 时只得到 `tripo_confirmation_required` 且没有创建任务/扣费，确认后才调用模块；它不被列入只读或 session-read

#### Scenario: 写 op 不因本规则获得旁路

- **WHEN** 未授权时调用 `material_apply`、`shape_loft`、`tripo_import` 或其他写作用域 op，或调用未列入会话无关清单的 op
- **THEN** 仍执行原有写 gate 或只读会话 gate，不会因 `isReadOnlyRouteOp`、host-local、host-effect 或 hash 名字相近而跳过
