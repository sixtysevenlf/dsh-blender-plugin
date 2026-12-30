# Tasks

通用规则：每项先写失败测试（Red）确认缺陷，再实现（Green）；不靠放宽断言。命令在仓库根目录执行。

## 1. 修复同实例重连丢失 log_state

- [x] **1.1 写重连场景回归测试（Red）**
  - Red: 在 `tests/unit/js/addon-ws-observability.test.ts` 新增“同实例连接→断开→重连，第二次注册前发送新 log_state”用例，断言新 epoch 视图 `logState.logPath/level` 等于第二次状态。先运行 `npx vitest run tests/unit/js/addon-ws-observability.test.ts`，修改实现前新视图 `logState` 为空而失败。
  - Scope: `tests/unit/js/addon-ws-observability.test.ts`、`runtime/transport/addon-ws.ts`。
  - Out: 不改 Gateway 实例保留策略、不改 wire/payload、不增加全局 pending 缓存。
  - Verify: `npx vitest run tests/unit/js/addon-ws-observability.test.ts` 退出 0，且原有首次连接/降级/断开隔离用例全部保留通过。

- [x] **1.2 修正 onMessage 的已注册连接判定**
  - Red: 1.1 用例失败。Scope: `runtime/transport/addon-ws.ts`、`runtime/transport/addon-handshake-host.ts`（如需签名调整）、`tests/unit/js/addon-ws-observability.test.ts`。
  - 实现：仅当 `view && view.connected === true && view.epoch === conn.epoch` 才直接写 `view.logState`；否则若 `conn.instance?.instanceId === instanceId` 写入 `conn.pendingLogState`；`registerInstance` 消费并清空当前连接的 pending，不触碰旧视图或其他连接。
  - Out: 不修改断开实例视图保留、不改变事件上浮顺序、不调整 metrics。
  - Verify: 1.1 用例转绿；`npx vitest run tests/unit/js/addon-ws-observability.test.ts tests/unit/js/health-collectors.test.ts tests/unit/js/session-presenter-observability.test.ts` 退出 0。

## 2. 修复主动断开产生虚假 connection failure

- [x] **2.1 写主动 stop 的 Python 回归测试（Red）**
  - Red: 在 `tests/unit/python/test_addon_dispatch_observability.py` 新增主动 stop 用例（fake connection 的 `recv_text` 调用 `conn.stop()` 后抛 `OSError`），断言：`gateway_disconnected` 一条且 `level=info`、`reason=stopped`、无 traceback；`gateway_connect_failed` 为 0 条，`_gateway_loop` 返回。先运行 `.venv/Scripts/python.exe -m pytest tests/unit/python/test_addon_dispatch_observability.py -q`，修改前因 error 级 disconnected 与额外 connect_failed 失败。
  - Scope: `tests/unit/python/test_addon_dispatch_observability.py`、`blender/addon/dsh_blender_bridge/connection/gateway.py`。
  - Out: 不改连接/重试逻辑本身，不隐藏 non-stopped 异常，不改变 UI 控件。
  - Verify: `.venv/Scripts/python.exe -m pytest tests/unit/python/test_addon_dispatch_observability.py tests/unit/python/test_addon_connection.py tests/unit/python/test_addon_dispatch.py -q` 退出 0。

- [x] **2.2 实现 stop 语义与异常分流**
  - Red: 2.1 用例失败。Scope: `blender/addon/dsh_blender_bridge/connection/gateway.py`、`tests/unit/python/test_addon_dispatch_observability.py`。
  - 实现：`_log_disconnected` 对 `reason='stopped'` 使用 info 级（其余保持 error）；`_gateway_loop` 的 WebSocketError/OSError/Exception 分支在 `not self.running` 时直接结束循环（不写 `gateway_connect_failed`、不打印）；当 `_reconnect_event` 已置位时也不记录虚假连接失败，仍由后续 `_wait_backoff` 处理立即重连；真实运行中断开保留原 error+traceback+退避。
  - Out: 不吞掉运行时非主动异常、不改变握手失败/settings 更新失败日志、不修改 `reconnect()` 的外部行为。
  - Verify: 2.1 三组 pytest 退出 0，且新用例在“运行中非主动异常”仍断言 error 日志保持。

## 3. 文档、打包与真实 CUA 复测

- [x] **3.1 文档与 OpenSpec 校验**
  - 更新 `docs/操作教程.md` §13.13/13.14 附近 addon 日志说明：同实例重连早期 `log_state` 归属当前连接；用户手动断开只写 info 级 `gateway_disconnected(reason=stopped)`，无 `gateway_connect_failed`；运行中断开仍 error+重试。若行号/契约断言受影响，按仓库规则更新对应 contract fixture。
  - Verify: `npx openspec validate fix-addon-reconnect-observability --strict`、`npm run format:check`、`npx vitest run tests/contract/docs-observability.test.ts` 退出 0。

- [x] **3.2 重建 addon 包并通过门禁**
  - Scope: `blender/addon/dsh_blender_bridge/connection/gateway.py` 对应生成的 `blender/addon/dsh_blender_bridge.zip` 与文档/测试/规划文件。
  - Verify: `npm run build:extension` 后 `git diff --exit-code` 确认 zip 与源一致；`npm run typecheck`、`npm run build`、`npm run gate` 全部退出 0。

- [x] **3.3 真实 Blender GUI CUA 复测与收尾**
  - 备份当前已安装扩展对应文件，将本次重建的 zip/已安装 `connection/gateway.py` 更新到 Blender 4.2.23 已安装扩展，并在 Blender Python 中重载 addon（保持 Blender 进程与用户场景，不强制关闭）。
  - 用 CUA 打开 DSH Blender Bridge 侧栏，观察 Connected；点击 “Disconnect from DSH” 后核对 addon JSONL 只新增一条 `gateway_disconnected`（info、reason=stopped、无 traceback）、无 `gateway_connect_failed`，`/health` 报 addon_not_ready、Gateway 有 `addon_disconnected`；再点击 “Connect to DSH” 后核对 UI 重新 Connected、addon 新增 `gateway_connected`、`/status` 的 `diagnostics.addonLogs` 与 `/health` addon collector `logState` 再次含当前 `addon-20720.log`/pid/level/degraded=false。
  - 将 CUA 截图/命令证据与最终结果写入 `local-workspace/` 验收记录；提交、PR、CI 全通过后合入 dev，并删除本次修复分支；不改动或删除已清理的两个旧分支名。
