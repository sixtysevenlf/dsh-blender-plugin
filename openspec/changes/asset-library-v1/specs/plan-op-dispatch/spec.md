# Spec Delta

## ADDED Requirements

### Requirement: Asset 文件查询的 session-free 规则

`asset_list`、`asset_get`、`asset_help` MUST 在生成的 op-policy 中列入只读清单与会话无关清单，并按请求参数规则判定：`asset_list` 的 `source="current_file"`、`asset_get` 的 `ref.source="current_file"` MUST 判为 session-read（需要合法 GUI 会话、不需写授权，`dry_run=true` MUST NOT 绕过）；其余 source 的 `asset_list` / `asset_get` 与 `asset_help` MUST 按 session-free 由 Gateway 本地 asset 处理器响应，不解析、不要求 GUI 会话，也不启动 addon。

#### Scenario: 文件库查询在没有会话时直达 Gateway 本地处理器

- **GIVEN** 没有已连接的 Blender，或调用方没有 GUI 会话
- **WHEN** 调用 `blender_op(action="plan", op="asset_list", args={"source":"dsh"})`、`args={"source":"all"}` 或 `op="asset_help"`
- **THEN** host 不要求会话、不附带 `write_scope`，Gateway 不经过租约/会话门，由本地 asset 处理器返回结果或领域失败，addon 收不到请求

#### Scenario: 有会话时 current_file 走 GUI 只读但不需写授权

- **GIVEN** 已有合法 GUI 会话且没有写授权
- **WHEN** 调用 `asset_list(source="current_file")` 或 `asset_get(ref.source="current_file")`
- **THEN** 请求经 GUI 会话只读当前场景资产并返回结果；不获取写租约、不声明写作用域

#### Scenario: dry_run 的 current_file 查询仍要求会话只读门

- **GIVEN** 没有合法 GUI 会话
- **WHEN** 调用 `asset_list(source="current_file", dry_run=true)` 或 `asset_get(ref.source="current_file", dry_run=true)`
- **THEN** host 与 Gateway 都按 session-read 门返回 `session_required`，不启动 headless，也不把 dry_run 当 session-free

### Requirement: Asset 会话判定由共享生成判定统一服务 host 与 Gateway

生成的共享会话判定 MUST 同时被 Gateway `/plan` 路由门与 host 的 `blender_op(action="plan")` 会话门消费并接受请求参数输入；host 与 Gateway MUST 对同一组请求参数得出一致判定。既有 host-local 家族仍只包含 `vision_*`，MUST NOT 把 asset 写 op、`current_file` 查询或任意未列入清单的 op 当作 session-free。`asset_save` / `asset_import` / `asset_selftest` MUST 继续走既有写租约与会话门。

#### Scenario: current_file 查询被条件规则判为 session-read

- **GIVEN** 调用参数指定 `current_file`（`asset_list.source` 或 `asset_get.ref.source`）
- **WHEN** 没有合法 GUI 会话时调用，或调用方不是该会话的 owner/attached agent
- **THEN** host 与 Gateway 按 session-read 门拒绝并返回 `session_required` 或对应会话拒绝，不落入 Gateway 本地 headless 分支、不返回空列表

#### Scenario: 写 op 不因 asset 规则获得旁路

- **WHEN** 未授权或没有会话时调用 `asset_save`、`asset_import`、`asset_selftest`
- **THEN** 仍执行既有写 gate / 会话门并返回结构化错误，不创建文件、不导入数据块
