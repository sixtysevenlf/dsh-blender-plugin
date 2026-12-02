# Spec Delta

## ADDED Requirements

### Requirement: 失败码来自唯一错误表

`contracts/source/errors.json` MUST 是失败码、`stage`、HTTP 状态、`retryable` 和默认 `fix` 的唯一来源。生成物 MUST 提供按 code 查表的 TypeScript 投影；每个失败码 MUST 在表中有且只有一条记录，未知 code MUST 被拒绝而不是猜测。

#### Scenario: 已知失败码
- **WHEN** 构造 `port_conflict` 失败
- **THEN** `stage`、HTTP 状态、`retryable` 和默认 `fix` 都来自 `errors.json`

#### Scenario: 未知失败码
- **WHEN** 代码传入一个未登记的 code
- **THEN** 构造器抛出或返回契约错误，不生成一个 stage 猜出来的假失败体

### Requirement: 一个 Failure 构造器

仓库 MUST 只有一个失败构造器 `failure(code, details)`，返回 `{ ok:false, code, stage, root_cause, fix, fallback, retryable, evidence }`；`failureFromUnknown(error)` MUST 把任意异常归为已登记的兜底 code（例如 `internal_error`），并按该 code 的 stage/HTTP 状态输出。`availabilityFailure` 只能作为该构造器的兼容别名，MUST NOT 维护第二套字段默认值。

#### Scenario: gate 与 router 使用同一构造器
- **WHEN** 路由未找到或 gate 拒绝
- **THEN** 两个响应都由 `failure(...)` 产生，字段集合一致

#### Scenario: 未知异常不再嗅探文案
- **WHEN** 一个 handler 抛出没有 code 的异常
- **THEN** 响应是 `internal_error`，stage 为表里的兜底 stage，不通过正则匹配错误文案决定 stage

### Requirement: HTTP 序列化不再补造失败字段

`json` 和 `stream` MUST 原样序列化已构造的 Failure；MUST NOT 在序列化时对所有 `ok:false` 响应运行 `normalizeAvailability` 来推断 stage、root_cause、fix 或 fallback。新代码 MUST 在产生失败的地方构造 Failure。

#### Scenario: 已构造的失败体不被改写
- **WHEN** handler 返回一个带 `code` 的 Failure
- **THEN** 响应中的 stage/root_cause/fix/fallback 与构造结果逐字段一致

#### Scenario: 普通业务结果不被包装
- **WHEN** `/plan` 返回一个 op 级 `ok:false` 结果
- **THEN** 它保留该 op 自己的结果字段，不被强制改写成 transport 级 Failure

### Requirement: legacy 适配器只处理旧响应

`normalizeAvailability` MUST 被移动到 HTTP 边界的 legacy 适配器，只处理来自旧 addon/旧路由的显式旧字段；它 MUST NOT 作为新 Failure 的默认路径，MUST NOT 用 code 正则猜测新失败的 stage。适配器的输入输出 MUST 有 corpus 覆盖。

#### Scenario: 旧 addon 响应仍可归一化
- **WHEN** 一个旧 addon 响应只有 `{ok:false,error,diagnosis}`
- **THEN** legacy 适配器按 corpus 补齐四问字段，响应保持可读

#### Scenario: 新代码不经过正则表
- **WHEN** 检查新路由和 gate 的失败路径
- **THEN** 它们调用 `failure(...)`，不调用 `stageForFailureCode` 或 `normalizeAvailability`

### Requirement: 失败体保留现有消费者字段

对 gate/session 失败，响应 MUST 同时保留旧客户端读取的 `error`（失败码）和 `hint`（修复建议），并附加 `code`、`stage`、`root_cause`、`fallback`、`retryable`、`evidence`；对 `available=false` 的旧响应，legacy 适配器 MUST 保留原有字段，不得删除。

#### Scenario: 旧字段与新增字段共存
- **WHEN** session gate 返回 `session_in_use`
- **THEN** 响应同时包含 `error:"session_in_use"`、`hint` 和 `code:"session_in_use"`
