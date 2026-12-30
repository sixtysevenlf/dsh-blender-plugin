# Design

## Context

真实 CUA 证据（2026-12-30 本地时间，Gateway PID 7144、Blender PID 20720、instanceId `531fb334219151e4adc98b4d2113df1d`）：
- 初始连接：`/status` 的 `diagnostics.addonLogs` 含 `addon-20720.log`，`logState.degraded=false`。
- 点击 UI “Disconnect from DSH”：addon 日志出现 `gateway_disconnected reason=stopped`（error）及紧随其后的 `gateway_connect_failed`（`WebSocketError: Gateway connection failed while reading: [WinError 10038] ...` + traceback）；Gateway 日志有 `addon_disconnected`，`/health` 报 `addon_not_ready`。
- 点击 UI “Connect to DSH”：addon 日志出现新的 `gateway_connected`，Gateway 出现 `addon_connected` epoch=2；但 `/status` 的 `diagnostics.addonLogs` 为 `[]`。

## D1: Gateway 以“当前连接已注册”而不是“视图存在”判断 log_state 去向

- **根因**：`AddonGateway.onMessage` 对 `log_state` 使用 `const view = this.instances.get(instanceId); if (view) view.logState = logState`。手动断开不会立刻从 `instances` 删除实例视图（保留 `ready=false` 供诊断），所以同实例重连时旧视图仍然存在；早到的 `log_state` 写到旧 epoch 的视图，随后 `registerInstance` 用新对象替换，导致新视图 `logState` 为空。
- **判定**：只有 `view && view.connected === true && view.epoch === conn.epoch` 才视为当前连接已注册的视图并直接更新；否则若 `conn.instance?.instanceId === instanceId`（握手已接受、等待 `settings_ack`）就写 `conn.pendingLogState`。条件同时覆盖首次连接（无 view）、同实例重连（旧 view 的 epoch 更小/connected=false）与替换消息；注册前多次 `log_state` 以最后一次为准。
- **注册**：`registerInstance(view, superseded, conn)` 继续在 `conn.pendingLogState?.instanceId === view.instanceId` 时复制到新视图并清空连接槽。旧视图不提前修改，避免把未注册连接的状态误认为旧连接已经更新。
- **降级事件**：`addon_log_degraded` 仍按到达事件记录一次（与上轮行为一致）；注册不重复记录。
- **不变**：wire payload/schema、事件名、`addon_connected` 顺序、`instances` 对断开实例的保留（诊断需要）、无全局 pending 缓存。

## D2: 主动停止是可预期的本地生命周期，不是连接失败

- **根因**：`GatewayConnection.stop()` 在主线程先设置 `running=False`、`connected=False` 并关闭 socket；读循环被唤醒后抛 `WebSocketError`/`OSError`，`_gateway_loop` 的 except 分支不区分主动停止，走到 `else: self._log_connect_failed(...)`，写入带 traceback 的 error 日志并 print。
- **停止语义**：`stop()` 保持线程管理与关闭资源顺序不变；`_log_disconnected(reason, exc)` 对 `reason=='stopped' && exc is None` 使用 `info` 级别，其余意外断开仍为 `error`。`_gateway_loop` 的异常处理在 `not self.running` 时直接 `break`（finally 仍清理连接），不写 `gateway_connect_failed`、不打印“connection failed”；`reconnect()`/设置变更设置的 `_reconnect_event` 时跳过失败日志但仍由 `_wait_backoff` 消费事件并重连（不把主动重连当故障）。
- **保持真实失败可见**：socket 在后台意外断开且 `self.running` 为真、未请求 reconnect 时，仍根据 `connected` 记录 `gateway_disconnected`（带 error/traceback）或 `gateway_connect_failed`，并继续既有 backoff 重试；握手拒绝、settings ack 失败等路径不变。
- **替代方案**：仅把日志级别全局降为 info 会丢失真实连接失败；仅在测试忽略该行不修复真实用户 UI 路径，故不采用。

## D3: Tests

- TS：`tests/unit/js/addon-ws-observability.test.ts` 新增同实例“连接→断开→重连”场景：第一次正常注册后关闭，旧视图保留；第二次在新连接上先发不同 `log_state` 再 `settings_ack`，断言新 epoch 视图的 `logState` 为新值且不等于旧视图值。
- Python：`tests/unit/python/test_addon_dispatch_observability.py` 新增主动 stop 场景：fake socket 的 `recv_text` 在模拟退出时触发 `conn.stop()` 然后抛 `OSError('socket closed during stop')`，断言仅一条 `gateway_disconnected(reason=stopped, level=info)`、无 `gateway_connect_failed`、无 traceback，且 `_gateway_loop` 返回。另保留原有真实错误日志测试。
- 现有 `tests/unit/python/test_addon_connection.py` 与 `tests/unit/python/test_addon_dispatch.py` 回归；`npm run extension-check`/package contract 验证 zip 已重建。

## D4: Live verification

- 重建 zip 并更新当前 Blender 4.2.23 已安装扩展（不丢弃用户文件），重载 addon 后通过 CUA 点击侧栏 Disconnect/Connect；核对 addon 日志、Gateway `/status` `diagnostics.addonLogs`、`/health` addonLogs 与 CLI trace。
- 若重载扩展无法在不关闭 Blender 的情况下完成，先记录并停下询问用户；不强制结束用户 Blender。
