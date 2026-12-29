# Proposal

## Why

在最新合并的本地可观测性基础之上，用真实 Blender 4.2.23 LTS GUI（protocol 13、最新 addon 包）实测时发现两处仍然存在的可观测性缺口：第一，正常连接后 `/status` 的 `diagnostics.addonLogs` 为空、`/health` 的 addon collector `logState` 为 `null`，因为 addon 在 `settings_ack` 之前发出的首个 `log_state` 被 Gateway 丢弃；第二，legacy `/cmd`/`/act` 返回 `{ok:false,error:"..."}` 时，`http_request_completed.errorCode` 被填成人类可读错误文本（截断到 128 字符的异常/回溯片段），而不是稳定错误码。两者都会让排障时误以为没有 addon 日志状态或得到不可依赖的错误分类。

## What Changes

- Gateway 在握手连接上暂存注册前到达的 canonical `log_state`，在 `settings_ack` 成功注册实例时将其附着到实例视图；正常启动与降级状态都会出现在 `/status` diagnostics、`/health` collector 与 `addon_log_degraded` 中，后续状态更新仍覆盖暂存值，失败/关闭的连接不泄漏到其他连接。保持 wire/protocol、计数与已安装 addon 兼容，不要求用户重装 Blender 扩展。
- HTTP 观测仅从响应体的稳定机器字段 `code` 提取 `errorCode`，不再用人类可读 `error` 文本回退；canonical Failure 与框架错误仍记录其稳定 code，legacy `{ok:false,error}` 仍归类为 `business_error` 但省略 `errorCode`，响应体与指标 outcome 分类不变。
- 新增 Gateway 回归测试，覆盖注册前正常/降级 `log_state`、后续更新、失败连接隔离，以及稳定/legacy 业务失败的 `errorCode` 分离；同时修复实测暴露的 `tests/unit/js/diagnostics-cli.test.ts` 环境隔离缺陷（测试继承真实 `~/.dsh/dsh-blender` 共享根目录，真实 addon 日志会让单元测试看到额外事件）：测试环境显式使用空的临时共享根目录，保证与真实本地日志隔离。现有 Python addon 与全量 gate 回归保留。

## Capabilities

### New Capabilities


### Modified Capabilities

- `blender/gateway`: 增加握手阶段 `log_state` 保留与注册时应用的要求，以及 HTTP 业务失败日志中 `errorCode` 只来自稳定机器字段的要求。

## Impact

- 受影响实现：`runtime/transport/addon-ws.ts`、`runtime/transport/addon-handshake-host.ts`、`runtime/http/observation.ts`。
- 受影响测试：`tests/unit/js/addon-ws-observability.test.ts`、`tests/unit/js/http-observation.test.ts`。
- 不新增 HTTP 路由、工具、wire command、协议版本、运行时依赖或配置项；不改 addon zip；不改变 HTTP 响应体。
