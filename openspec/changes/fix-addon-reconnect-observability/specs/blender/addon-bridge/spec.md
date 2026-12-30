# Spec Delta

## ADDED Requirements

### Requirement: Intentional addon disconnect is not reported as connection failure

When the addon stops its Gateway connection intentionally (for example the Blender sidebar Disconnect action), it MUST record one `gateway_disconnected` event with `reason=stopped` at `info` level and MUST NOT emit `gateway_connect_failed` or a failure traceback for socket errors caused by closing its own connection. Unexpected disconnects while running MUST keep error-level structured logs, traceback, and retry behavior.

#### Scenario: sidebar Disconnect produces no false failure
- **WHEN** 用户点击 “Disconnect from DSH” 或调用 `GatewayConnection.stop()` 主动停止已连接实例
- **THEN** addon JSONL 中出现一条 `gateway_disconnected`（`reason=stopped`、`level=info`、消息 stopped），不出现 `gateway_connect_failed`，不写入因关闭本端 socket 产生的 traceback

#### Scenario: unexpected socket failure remains visible
- **WHEN** 连接仍在运行且未被要求停止，socket 中断或读取抛错
- **THEN** 仍记录 `gateway_disconnected` 或 `gateway_connect_failed`（error 级、含 errorType/message/traceback 可用时）并按既有退避重试

#### Scenario: stop during failed reconnect does not log a failure
- **WHEN** 连接线程正在等待/建立连接时调用 `stop()` 使关闭触发异常
- **THEN** 连接循环正常结束且不新增 `gateway_connect_failed`
