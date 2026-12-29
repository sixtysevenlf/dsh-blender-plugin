# Spec Delta

## ADDED Requirements

### Requirement: Gateway retains addon log_state received before registration

Gateway MUST retain the last canonical `log_state` event received on a connection after its handshake and before `settings_ack` registers the instance, and MUST apply it to that instance view on registration. Later `log_state` events MUST replace the stored state. State from an unregistered, rejected or closed connection MUST NOT leak to another connection or instance. This MUST NOT change wire frames, protocol version, tool/route counts or require reinstalling the addon.

#### Scenario: log_state arrives before settings_ack
- **WHEN** addon 发送 handshake 并收到 `handshake_ok` 后在发送 `settings_ack` 之前发送合法 `log_state`
- **THEN** Gateway 在注册完成时把该状态保留到实例 `logState`，`/status` 的 `diagnostics.addonLogs` 列出该实例的 `logDir`、`logPath`、`pid`、`level`、`maxBytes`、`keep`、`degraded=false`、`lastError` 与 `instanceId`，`/health` addon collector 的 `logState` 不再为 `null`

#### Scenario: degraded state arrives before settings_ack
- **WHEN** 注册前收到的 `log_state` 中 `degraded=true` 且 `lastError` 非空
- **THEN** Gateway 仍只产生一条 `addon_log_degraded` 事件/错误日志，注册后的实例视图、健康 issue 与诊断列出降级状态及原因

#### Scenario: later state replaces retained state
- **WHEN** 实例注册后同连接再收到新的 `log_state`（例如级别或降级状态变化）
- **THEN** 实例视图与诊断使用最新值，不保留旧路径或旧 `degraded` 值

#### Scenario: rejected or closed connection state is isolated
- **WHEN** 一条连接在注册前发送了 `log_state`，随后握手拒绝、超时或断开，之后另一连接注册同/不同实例
- **THEN** 前一条连接的暂存状态被丢弃，新实例不继承它的日志路径或降级状态

### Requirement: HTTP business failure errorCode contains only stable machine codes

Gateway HTTP observation MUST populate `http_request_completed.errorCode` only from an explicit stable machine `code` field in the response envelope. It MUST NOT derive `errorCode` from human-readable `error`, `root_cause`, `message` or stack/traceback text. A legacy `{ok:false,error:"..."}` response without a stable code MUST still be classified as `business_error` when the HTTP status is 200 and MUST omit `errorCode`; HTTP response bodies and metric outcome classification MUST NOT change.

#### Scenario: canonical business failure logs its code
- **WHEN** 路由返回 HTTP 200 且响应体为 `{ok:false,code:"business_code",error:"human text"}`
- **THEN** `http_request_completed` 具有 `outcome=business_error` 与 `errorCode=business_code`，不包含人类可读错误文本作为 code

#### Scenario: legacy business failure has no fabricated code
- **WHEN** 路由返回 HTTP 200 且 legacy 响应体只有 `{ok:false,error:"RuntimeError: ...\nTraceback..."}`（无 `code` 字段）
- **THEN** `http_request_completed` 仍为 `outcome=business_error`、保留 status/route/requestId 等字段，但省略 `errorCode`，其值不包含 `Traceback` 或异常消息

#### Scenario: framework HTTP errors keep their stable codes
- **WHEN** 路由返回 400 非法 JSON、404 未找到、405 方法不允许、413 请求过大或 500 未处理异常
- **THEN** 对应 `http_request_completed.errorCode` 仍为 `invalid_params`/`not_found`/`method_not_allowed`/`body_too_large`/`internal_error` 等稳定 code
