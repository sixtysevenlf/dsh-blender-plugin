# Spec Delta

## ADDED Requirements

### Requirement: HTTP 请求观测只有一个终态 owner

每个 HTTP 请求 MUST 在响应结束、客户端中断或处理失败时恰好记录一次请求观测与对应指标；记录 MUST 区分实际 HTTP 状态与业务 outcome。客户端 abort、NDJSON 流 producer 失败以及 HTTP 200 返回业务 `ok:false` MUST NOT 被记成成功；响应头已发送后发生的异常 MUST NOT 再次写 500 响应。

#### Scenario: 客户端中断不是成功
- **WHEN** 一个已开始的请求在响应完成前被客户端断开
- **THEN** 请求观测记为 aborted（HTTP 状态与实际相符），不增加成功计数，且只记录一次

#### Scenario: 流式失败与业务失败
- **WHEN** NDJSON 流 producer 抛错并在终止行给出失败，或路由以 HTTP 200 返回 `ok:false`
- **THEN** 观测 outcome 为 stream_failed 或 business_error，带稳定且已登记的 errorCode（`stream_failed` 只作为 outcome/reason，不作为公开 Failure code），不记为成功

#### Scenario: headers 已发送后抛错
- **WHEN** handler 在响应头已发送后抛异常
- **THEN** 服务端记录 error 事件与 requestId，不再二次写响应头或发送第二个 500 状态行

### Requirement: HTTP 错误响应安全且可关联

未捕获的路由异常 MUST 先以 error 级别记录服务端事件（含截断的 stack、route、requestId），再向客户端返回由 `shared/protocol/failure.ts` 的 `failure()`/`failureFromUnknown()` 构造的规范 Failure 信封（code 必须已登记在 `contracts/source/errors.json`，含四问字段，不含 stack；requestId 等证据放 details/evidence）。非法 JSON 请求体 MUST 返回 HTTP 400、已登记 code=invalid_params、error=invalid_json 与 requestId（通过 `failure('invalid_params', ...)` 构造，不新增 invalid_json code），不得按空对象继续执行；请求体过大保持 413。

#### Scenario: 路由抛错
- **WHEN** 路由 handler 抛出 Error('boom')
- **THEN** 服务端日志含 http_unhandled_error、stack 与 requestId；客户端收到 internal_error 的规范 Failure 字段与同一 requestId，响应不含 stack 行

#### Scenario: 截断的 JSON body
- **WHEN** 客户端向 POST 路由发送 '{bad'
- **THEN** 得到 HTTP 400、code=invalid_params、error=invalid_json 与 requestId，且日志有对应解析失败事件

#### Scenario: 框架级错误使用规范已登记 Failure
- **WHEN** 客户端请求未知路由(404)、错误方法(405)或超过大小限制的请求体(413/400/500)
- **THEN** 响应分别使用已登记 code not_found、method_not_allowed、body_too_large、invalid_params/internal_error，由 failure(...) 在生成处构造并显式包含 root_cause/fix/fallback/evidence，不再依赖 legacyEnvelope/normalizeAvailability 补齐，且保留既有可读 root_cause 与 fallback.kind='unavailable'

### Requirement: 请求关联与在途状态可观察

Gateway MUST 接受合法的 `x-request-id`，缺失或非法时生成新的合法 ID，并在响应头回显；请求的 caller 字段 MUST 进入该请求的观察上下文并在异步日志中自动携带。进行中的请求与停滞响应 MUST 在状态或健康中可见（至少含归一化 route、开始时间、持续时长或最后进展），正常长任务不得被误报为停滞。

#### Scenario: 请求 ID 回显与上下文
- **WHEN** 请求携带合法 x-request-id 与 X-DSH-* caller headers，handler 在 await 后产生日志
- **THEN** 响应头回显同一 requestId，日志同时含 requestId、sessionId、agentId、callId、turnId

#### Scenario: 停滞请求可被发现
- **WHEN** 一个非流式请求长时间未完成，或流式响应超过活动阈值没有任何进展或心跳
- **THEN** 健康或状态报告对应 stall/in-flight 信息及 route、elapsedMs，继续正常发送心跳的长任务不被标记
