# Tasks

通用规则：每项先写失败测试（Red），确认因目标缺陷失败后再实现（Green）。命令在仓库根目录执行；Windows 下 `npm run test:unit -- -- <files>` 的第二个 `--` 必须保留。不修改 `openspec/config.yaml`。

## 1. Gateway 保留握手阶段的 addon log_state

- [x] **1.1 注册前正常/降级 log_state 的回归测试**
  - Red: 在 `tests/unit/js/addon-ws-observability.test.ts` 添加注册前收到 `log_state`（normal 和 degraded 各一）的测试；使用 `startGateway`/`openAddon(..., {autoHandshake:false})`，在收到 `handshake_ok` 后、发送 `settings_ack` 前发送 `log_state`。运行 `npm run test:unit -- -- tests/unit/js/addon-ws-observability.test.ts`，修改实现前因实例注册后 `gateway.instances.get(id)?.logState` 为 `undefined`/`null` 而失败。
  - Scope: `tests/unit/js/addon-ws-observability.test.ts`、`runtime/transport/addon-ws.ts`、`runtime/transport/addon-handshake-host.ts`。
  - Out: 不改 addon Python、不改 `log_state` payload/wire schema、不改 `addon_connected`/`handshake_ok` 事件顺序、不增加依赖或协议版本。
  - Verify: `npm run test:unit -- -- tests/unit/js/addon-ws-observability.test.ts` 退出 0；断言 normal 注册后视图含完整 `logDir/logPath/pid/level/maxBytes/keep/degraded=false/lastError/instanceId`；degraded 注册前只有一条 `addon_log_degraded` 且视图 `degraded=true`、`lastError` 非空。

- [x] **1.2 Gateway 按连接暂存并在注册时应用 log_state**
  - Red: 1.1 的测试失败。Scope: `runtime/transport/addon-ws.ts`、`runtime/transport/addon-handshake-host.ts`、`tests/unit/js/addon-ws-observability.test.ts`。
  - 实现：`Connection` 增加 `pendingLogState`；`HandshakeHost.register` 增加第三参 `conn` 并由 `onSettingsAck` 传入；`onMessage` 在实例视图不存在但 `conn.instance.instanceId === logState.instanceId` 时保存到 `conn.pendingLogState`，否则照旧写 `view.logState`；`registerInstance` 将 pending 复制到 `view.logState` 并清空 pending；不重复记录 `addon_log_degraded`。
  - Out: 不把状态存到全局/按 instanceId 的永久缓存；不改变后续 log_state 覆盖行为；不改 metrics。
  - Verify: 1.1 测试转绿；再补并运行同一文件中“注册后更新覆盖旧状态”和“注册前断开不污染下一实例”的测试，断言 `gateway.instances.get(...).logState` 为最新值/无旧值；`npm run test:unit -- -- tests/unit/js/addon-ws-observability.test.ts tests/unit/js/health-collectors.test.ts` 退出 0。

## 2. HTTP 业务失败日志的 errorCode 只来自稳定 code

- [x] **2.1 稳定 code 与 legacy error 文本分离的回归测试**
  - Red: 扩展 `tests/unit/js/http-observation.test.ts` 中 `business_error` 用例：canonical `{ok:false,code:'business_code',error:'no'}` 的 `http_request_completed.errorCode` 必须为 `business_code`；新增路由返回 `{ok:false,error:'RuntimeError: secret\nTraceback...'}` 的响应，断言 outcome 仍为 `business_error` 且 `errorCode` 为 `undefined`（当前实现会写入 `RuntimeError...` 并失败）。运行 `npm run test:unit -- -- tests/unit/js/http-observation.test.ts` 预期失败。
  - Scope: `tests/unit/js/http-observation.test.ts`、`runtime/http/observation.ts`。
  - Out: 不改 HTTP 响应体、不改 metrics 的 outcome/status 标签、不改脱敏实现或错误事件。
  - Verify: `npm run test:unit -- -- tests/unit/js/http-observation.test.ts` 退出 0；保留 400/404/405/413/500 稳定 errorCode 断言和 `stream` 终态断言。

- [x] **2.2 收紧 errorCodeOf**
  - Red: 2.1 新断言失败。Scope: `runtime/http/observation.ts`、`tests/unit/js/http-observation.test.ts`。
  - 实现：`errorCodeOf` 只接受响应体顶层非空字符串 `code`（最多 128 字符），移除从 `record.error` 的回退；legacy 200 `{ok:false,error}` 仍由 `bodyIsFailure` 分类为 `business_error`。
  - Out: 不新增错误码注册表条目、不修改 `Failure` 构造器、不从 `errorKind` 或 `root_cause` 猜 code。
  - Verify: `npx vitest run tests/unit/js/http-observation.test.ts tests/unit/js/golden-signals.test.ts tests/unit/js/metrics-observability.test.ts` 退出 0。

- [x] **2.3 隔离 diagnostics CLI 单测的共享根目录**
  - Red: 真实 Blender addon 日志存在时运行 `npx vitest run tests/unit/js/diagnostics-cli.test.ts`，`separates raw bootstrap/emergency text from structured warn/error stats` 报 `expected 3 to be 1`、`keeps summary structured problems and bootstrap raw tails bounded` 报 `expected 'command_failed' to be 'RECENT_WARN_89'`。
  - Scope: `tests/unit/js/diagnostics-cli.test.ts`。
  - 实现：`baseEnv` 在无显式 `DSH_BLENDER_SHARED_HOME`/`DSH_BLENDER_ADDON_LOG_DIR` 时创建一个由 `tempDir` 登记清理的空临时目录作为 `DSH_BLENDER_SHARED_HOME`，再合并 `overrides`；不修改产品或读取真实共享目录。
  - Out: 不删除真实用户日志、不改 `resolveSharedHome`、不修改 CLI 输出。
  - Verify: `npx vitest run tests/unit/js/diagnostics-cli.test.ts` 退出 0 且 14 个用例全部通过；在真实 addon 日志仍存在时复跑仍通过。

## 3. 文档、门禁与真实复测

- [x] **3.1 文档与契约检查**
  - 检查 `docs/操作教程.md` 已有 log_state/排障说明是否需要补充“握手阶段事件由 Gateway 保留”的一句话；如有变更同步 `tests/contract/docs-observability.test.ts` 的契约断言，不改其它 OpenSpec change。
  - Scope: `docs/操作教程.md`（仅在需要时）、`tests/contract/docs-observability.test.ts`（仅在需要时）、本 change 规划文件。
  - Verify: `npx openspec validate fix-observability-live-gaps --strict` 退出 0；`npm run test:contract -- -- tests/contract/docs-observability.test.ts` 退出 0。

- [x] **3.2 全量门禁与真实 Blender 复测**
  - Scope: 上述代码/测试/文档变更、本 change。
  - Verify: `npm run typecheck`、`npm run format:check`、`npm run gate` 全部退出 0；`npm run build` 后用修复后的 Gateway 重新连接当前 Blender 4.2.23 GUI addon，确认 `/status` 的 `diagnostics.addonLogs` 非空且含 `logPath/pid/level/degraded=false`，`/health` addon collector `logState` 匹配；对 `/cmd` handler 失败确认结构化 `addon_request_failed` 事件保留 `errorCode === 'internal_error'` 及两级 requestId，而 legacy 响应对应的 `http_request_completed` 省略 `errorCode`；对 `/act` legacy 失败确认 `http_request_completed` 省略 `errorCode` 且不含异常/回溯文本。
  - Out: 不重建/重装 addon zip（修复在 Gateway 接收端）；不改 Blender 用户文件；验证后清理临时产物，不留下后台进程。
