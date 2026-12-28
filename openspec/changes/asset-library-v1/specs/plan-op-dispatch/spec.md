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

### Requirement: GUI 路由的 asset 回执保持结构化对象

Gateway 经 GUI addon 执行返回 `dict` 的 asset 逻辑时，MUST 在 Python 侧将 dispatch 结果 JSON 序列化后再通过既有 `LOOP`/headless 输出标记交给 Gateway 解析，客户端最终得到结构化对象，而不是字符串拼接异常。该要求对写 op、自检与 `current_file` 只读路径一致；历史字符串返回的其它模块 dispatch MUST 不回归。

#### Scenario: 自检成功结果经过真实 GUI 路由

- **WHEN** GUI addon 已就绪、通过 `/plan` 调用 `asset_selftest`
- **THEN** 返回的 `ok:true` 与步骤摘要为可解析对象，不再出现 `can only concatenate str (not "dict") to str`

#### Scenario: 当前文件列表经过真实 GUI 路由

- **WHEN** 当前场景存在已标记资产并调用 `asset_list(source="current_file")`
- **THEN** 返回结构化 items/total，不因模块 dispatch 返回字典而抛 TypeError

### Requirement: Host-local 文件库查询看见真实 headless 根环境

Gateway 本地 asset 处理器为同步 headless 传入的 `DSH_ASSET_ROOT` MUST 对实际执行的 Python 进程和 `K.api("workflow.asset")` 可见；`dsh` 与 `all` 查询 MUST 扫描该根，`dsh` 资产 get/import 的路径归属 MUST 使用该根。手写变量映射或直接调用 `from_environment` 的单测不足以替代 bootstrap 集成验证。

#### Scenario: GUI 保存的托管资产被 host-local 查到

- **WHEN** GUI `asset_save` 将资产保存到当前 profile 的 managed `assets` 根，随后调用 session-free 的 `asset_list(source="dsh")`
- **THEN** 列表包含该文件及其资产，不返回假空；对返回/保存的 `dsh` ref 调用 `asset_get` 能进入实际读取或仅因真实文件兼容性返回领域错误，而非 `DSH asset root is unavailable`

