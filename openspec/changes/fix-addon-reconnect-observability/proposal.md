# Proposal

## Why

用 CUA 在真实 Blender 4.2.23 UI 的 DSH Blender Bridge 侧栏依次点击 “Disconnect from DSH” 和 “Connect to DSH” 复测时发现两处回归/误报：
- 同实例重连后 `/status` 的 `diagnostics.addonLogs` 再次变为 `[]`：Gateway 在收到重连握手的早期 `log_state` 时，`instances` 中仍有上次断开留下的旧视图（同 instanceId），事件写到了旧视图上；随后 `settings_ack` 注册的全新视图没有继承该状态。上一轮修复只覆盖了“进程首次连接、instances 为空”的路径。
- 手动断开时 addon 日志在 `gateway_disconnected`（reason=`stopped`，error 级）后立即多出一条 error 级 `gateway_connect_failed`，原因是主动 `stop()` 关闭 socket 唤醒读取线程抛 `WinError 10038`；这是正常的用户断开，却被记录成带 traceback 的连接失败，会制造错误告警和误导排障。

## What Changes

- Gateway 判断 `log_state` 时只在“当前连接已注册且视图属于当前连接 epoch”时直接写 `view.logState`；否则（包括同实例旧视图仍存在、重连握手尚未注册、替换连接）一律暂存到该连接的 `pendingLogState`，等该连接注册新视图时应用。断开/失败连接的暂存随连接丢弃，后续 log_state 仍覆盖已注册视图。
- addon 的主动断开不再被记为连接失败：用户手动停止时只写一条 `gateway_disconnected`（`reason=stopped`、`level=info`，无 traceback），连接线程捕获主动关闭导致的 socket 异常后不写 `gateway_connect_failed`、不打印误导性错误并正常退出；连接中断/未预期异常仍保持 error 级日志与重连退避。
- 补齐真实 CUA 操作对应的回归测试与文档，重建 bundled addon zip，复测 UI 断开/重连的日志与诊断。

## Capabilities

### New Capabilities


### Modified Capabilities

- `blender/gateway`: 收紧注册前 `log_state` 的判定，明确同实例重连存在旧视图时也必须保留到新连接注册。
- `blender/addon-bridge`: 明确用户主动断开的生命周期日志级别与不得产生虚假的 `gateway_connect_failed`。

## Impact

- 实现：`runtime/transport/addon-ws.ts`、`blender/addon/dsh_blender_bridge/connection/gateway.py`；重建会随安装包发布的 `blender/addon/dsh_blender_bridge.zip`。
- 测试：`tests/unit/js/addon-ws-observability.test.ts`、`tests/unit/python/test_addon_dispatch_observability.py`。
- 文档：`docs/操作教程.md`（排障说明补充重连与主动断开语义）。
- 不新增依赖、路由、工具、wire command 或协议版本；不更改正常连接失败诊断及重连策略。
