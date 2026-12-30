# Spec Delta

## ADDED Requirements

### Requirement: Gateway retains pre-registration log_state on reconnects with a stale view

Gateway MUST route a canonical `log_state` event to the current connection's pending state unless the instance view is already registered for that same connection epoch. When the current connection has a stale view for the same instanceId (for example after a disconnect where the old view is retained for diagnostics), Gateway MUST still retain the event on the connection and apply it to the newly registered view. Connection-local pending state MUST NOT leak across connections or instances.

#### Scenario: reconnect after UI disconnect keeps log_state
- **WHEN** 一个已注册实例断开后（旧视图仍保留且 `connected=false`），同 instanceId 的新连接在 `settings_ack` 注册前发送新的 `log_state`
- **THEN** 新 epoch 注册后的视图 `logState` 等于该连接发送的新状态，`/status` 的 `diagnostics.addonLogs` 与 `/health` addon collector 的 `logState` 再次显示该实例日志路径与级别

#### Scenario: already registered connection updates in place
- **WHEN** 当前已注册连接（视图 `connected=true` 且 `epoch` 等于连接 epoch）再次发送 `log_state`
- **THEN** 直接覆盖该视图 `logState`，不进入注册前暂存路径

#### Scenario: failed replacement does not mutate old or new state
- **WHEN** 一个尚未注册、将被拒绝或关闭的连接发送了 `log_state`
- **THEN** 该连接的暂存被丢弃，既有视图与之后注册的其他连接视图都不继承该值

### Requirement: Gateway always summarizes addon registration lifecycle events

Gateway MUST emit exactly one `addon_connected` event on a successful registration and MUST preserve `logState` through the registration event sequence; log retention logic MUST NOT change the registration event order or count.

#### Scenario: reconnect emits one new registration event
- **WHEN** 同实例在 UI 中断开并重新连接完成注册
- **THEN** Gateway 记录新的 `addon_connected`（新 epoch），新视图保留新 `log_state`，旧 epoch 不再作为可路由实例
