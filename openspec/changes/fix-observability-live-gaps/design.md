# Design

## Context

实测环境：Windows 上运行的 Blender 4.2.23 LTS 与已连接 Gateway；addon 扩展文件与仓库 `blender/addon/dsh_blender_bridge.zip`（sha256 `93c65661a8fcf6d27fc32e3374afbd832c7cf0e85cae45c2ad3ba360772d6b52`）逐文件一致，Gateway 运行时来自当前仓库 `lib/runtime`。真实 `/cmd` 失败返回已验证 addon 的 `command_failed` 能带 `requestId`/`addonRequestId` 并由 CLI trace 关联；本次只修复实测暴露且与既有 local-observability 规格不一致的两处。

## D1: Gateway retains pre-registration log_state per connection

- **现状与根因**：`AddonGateway.onMessage` 收到 `event(name=log_state)` 时只执行 `this.instances.get(instanceId)` 并写 `view.logState`。握手阶段 `AddonHandshakeHost.onHandshake` 已把 `conn.instance` 设为候选 handshake，但实例视图要等 `settings_ack` 后由 `registerInstance` 写入 `instances`。`GatewayConnection._mark_connected` 在 `settings_ack` 发送前调用 `_send_log_state`，因此首个事件到达时 `view` 尚不存在，被静默忽略且不会重发。
- **选择**：在 Gateway 接收端按握手连接保留该事件，不改 addon 发送时序。理由：protocol 13 的 event 在握手后即可到达；修复接收端同时兼容已经安装、不会自动升级的 2.2.0 addon，无需改 zip 或要求用户重装/重启 Blender。
- **状态归属**：`Connection` 增加可选的 `pendingLogState`。`HandshakeHost.register(view, superseded, conn)` 的第三参传入发起注册的连接（`AddonHandshakeHost.onSettingsAck` 内已有 `conn`）；`AddonGateway.registerInstance` 在设置 `instances` 同时把 `conn.pendingLogState` 复制到 `view.logState` 并清空该连接待处理槽。
- **到达路径**：`onMessage` 的 `log_state` 分支规范化 payload 后，若 `this.instances.get(instanceId)` 存在则照旧写入 `view.logState`；否则若 `conn.instance?.instanceId === instanceId` 则写 `conn.pendingLogState`。`degraded=true` 的 `addon_log_degraded` 错误日志与事件仍在收到时按旧逻辑发出一次，注册时不重复发。后续 `log_state` 无论来自连接线程状态监听还是其他更新，都覆盖已注册视图上的旧值。
- **隔离与清理**：暂存值只属于该 `Connection`；握手超时/拒绝、连接关闭、被替换连接都会随该连接对象销毁，不按实例或全局缓存，因此不会把失败连接的日志路径粘到下一次连接或另一个实例。registration 消费后清空 pending 槽。
- **不更改**：`log_state` payload schema、`normalizeAddonLogState`、wire 事件名、`addon_connected`/`handshake_ok` 事件顺序、工具计数和 addon zip。

## D2: HTTP observation errorCode comes only from stable machine codes

- **现状与根因**：`runtime/http/observation.ts` 的 `errorCodeOf` 在缺少顶层 `code` 时回退到 `record.error`（人类可读字符串），导致 legacy `/cmd`/`/act` 的 `http_request_completed.errorCode` 变成异常消息或 traceback 首 128 字符（真实日志见 `{"exception_type": "KeyError"..."traceback":...`）。同名 `errorCode` 字段在 canonical 路径中表示稳定错误码（如 `internal_error`/`invalid_params`），两种语义混用使诊断 CLI、日志查询和排障规则不可依赖该字段。
- **选择**：`errorCodeOf` 只读取顶层非空字符串 `code`（仍截断到 128 字符），删除 `ok===false && typeof error==='string'` 回退。canonical Failure（含 `code`）和 router 框架失败（含 `code`）保持不变；legacy `/cmd`、`/act` 旧回执没有稳定 code 时，`http_request_completed` 仍有 `outcome:"business_error"`、status、route、requestId、durationMs，仅省略 `errorCode`。
- **关联语义**：错误的可读信息仍保留在各路由/引擎原有的遥测事件、trajectory 以及 HTTP 响应体中；日志 sink 的脱敏与截断规则不变。本次不修改任何 HTTP 响应体，也不改指标标签（metrics 仍按 `outcome` 与 status 归类，不按错误文本做标签）。
- **替代方案**：给 legacy 回执补造一个 `legacy_error` code 会把 code 语义扩大且需改动计数器/规格；把 `error` 文本规范化成短 slug 仍会不稳定并污染字段，均不采用。

## D3: Tests and boundaries

- `tests/unit/js/addon-ws-observability.test.ts` 使用现有真实 WebSocket fake addon 测试夹具，新增四类断言：注册前 normal `log_state` 在 `settings_ack` 后可见；注册前 degraded `log_state` 产生一条 `addon_log_degraded` 且视图/collector 为 degraded；注册后新 `log_state` 覆盖；握手未完成即断开的连接不会污染后续实例。另保留已有公共 API 的回归。
- `tests/unit/js/http-observation.test.ts` 扩展现有 `business_error` 用例：带 `code` 的 canonical 业务失败记录 `errorCode='business_code'`；legacy `ok:false,error`（含换行 traceback 文本）只记录 `business_error` 且 `errorCode` 不存在/不包含错误文本；框架 400/404/405/413 的 errorCode 断言保持。
- 不新增依赖、不新增模块；`register` 的第三参由唯一实现 `AddonGateway` 传入，现有测试夹具不需要实现新 host。若函数预算门禁触发，只做等价的小函数提取，不改行为。

## D4: 诊断 CLI 单测隔离真实共享根目录

- **实测发现**：`tests/unit/js/diagnostics-cli.test.ts` 的 `baseEnv` 清除 `DSH_BLENDER_*` 与 `DSH_HOME`，但 `resolveSharedHome` 在这些环境变量缺失时回落到 `~/.dsh/dsh-blender`。当真实 Blender addon 在本机生成 `runtime/logs/addon/.../addon-4560.log` 后，`diagnostics-cli.test.ts` 的临时 `--home` 仍发现该真实 addon 日志，导致 `separates raw bootstrap/emergency text from structured warn/error stats` 与 `keeps summary structured problems and bootstrap raw tails bounded` 两个用例多出 2 条 error 及 `command_failed`，在 gate 中失败。
- **选择**：在 `baseEnv` 中为每次调用创建并登记清理一个空的临时 `DSH_BLENDER_SHARED_HOME`（仅当测试没有显式覆盖时；显式 `DSH_BLENDER_ADDON_LOG_DIR` 用例继续优先），使所有单元测试只读取 fixture；不改产品解析逻辑。这是测试隔离缺陷，不是产品行为问题。

## Risks / Trade-offs

- Gateway 现在在注册前保留最多一个 log_state；若 addon 明示 degraded 后又在 ack 前恢复 normal，以最后到达的值为准，与“最后报告状态”一致。
- 省略 legacy 失败的 errorCode 是刻意的语义收紧；需要稳定分类的调用方应使用 canonical Failure 或读取各自的 route/engine 事件/HTTP code，不依赖被截断的人类文本。

## Migration

无需数据或协议迁移。已安装 addon 保持兼容；Gateway 更新后重连即可看到 addon 日志状态。
