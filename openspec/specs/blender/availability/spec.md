# blender/availability Specification

## Purpose
定义 3.1 首次调用与诊断失败的统一可执行契约，让 agent 能从错误本身判断停在哪一层、为什么、怎么修、降级到哪，而不是在 start、status、doctor 之间反复试探。

## Requirements

### Requirement: Every failure carries the four-question envelope

Every failed tool, route, and job response SHALL include `stage`, `root_cause`, `fix`, `fallback`, and `evidence`. A response that only says unreachable, timeout, or failed MUST NOT be emitted.

#### Scenario: First call fails without Blender
- **WHEN** a tool is called and no Blender executable is configured or detected
- **THEN** the response names `stage=config`, gives the concrete root cause, a fix command or setting, and an explicit unavailable fallback

#### Scenario: Generic error is rejected
- **WHEN** a failure has no stage or no actionable fix
- **THEN** the tool treats the response as a contract violation and surfaces the missing fields instead of a success-looking message

### Requirement: Stage identifies the failing layer

`stage` SHALL be one of the documented layers, at minimum `config`, `session`, `spawn`, `transport`, `handshake`, `addon`, `bpy`, `queue`, and `render`. A failure MUST report exactly one stage and MUST NOT collapse distinct layers into a generic unknown state.

#### Scenario: Addon is connected but bpy is busy
- **WHEN** the control connection is healthy but the Blender main thread does not answer
- **THEN** the failure reports `stage=addon` with timeout evidence, not `stage=transport` or backend unreachable

#### Scenario: Missing executable is a config failure
- **WHEN** the Blender executable path is null
- **THEN** the failure reports `stage=config` even if a later spawn would also fail

#### Scenario: No attached session is a session failure
- **WHEN** a session-bound tool is called with no ready GUI session and no explicit virtual-gui request
- **THEN** the failure reports `stage=session` with the two explicit choices, not `stage=addon` or a transport error

#### Scenario: Occupied Gateway port is a config failure
- **WHEN** the Gateway port is already held by another process
- **THEN** the failure reports `stage=config` with the port and the occupying process, not `stage=addon` or a Blender-unreachable message

### Requirement: Start and doctor agree

For the same instance and moment, a successful start SHALL imply that doctor reports the same instance and a usable bpy session. If doctor reports an unavailable addon or bpy, start MUST NOT report ready. The two surfaces MUST share the same readiness source.

#### Scenario: Start and doctor share readiness
- **WHEN** start returns ready for an instance
- **THEN** doctor for the same instance returns the same identity and a ready bpy state

#### Scenario: Contradictory readiness is a defect
- **WHEN** start reports ready while doctor reports the addon as unavailable
- **THEN** the contract test fails and the readiness source is fixed rather than documenting both outcomes

### Requirement: Liveness is not readiness

An HTTP or control-channel health check SHALL only prove liveness. Status and doctor MUST separately report addon readiness and bpy readiness, and MUST NOT derive readiness from a listening socket or a successful transport handshake alone.

#### Scenario: Gateway is up but Blender is absent
- **WHEN** Gateway answers its health endpoint with no addon instance connected
- **THEN** status reports no ready session and does not present the gateway liveness as a usable Blender

#### Scenario: Handshake success is not bpy success
- **WHEN** the addon handshake succeeds but the first bpy probe fails
- **THEN** status reports the addon as connected and bpy as unavailable with a bpy-stage failure

### Requirement: First-call diagnosis is bounded

On a local loopback deployment, a failed first call SHALL return a diagnostic envelope with P95 at or below 3 seconds. Every diagnosis path MUST have a hard timeout and MUST NOT leave the caller waiting on the legacy nested retry chain.

#### Scenario: Half-open addon returns in budget
- **WHEN** the addon accepts the control connection but never replies to a probe
- **THEN** the failed call returns within the documented budget with timeout evidence and an actionable fallback

#### Scenario: Timeout remains structured
- **WHEN** a diagnosis timeout expires
- **THEN** the response is a structured timeout failure with the same envelope, not a transport-level connection reset

### Requirement: First-call P95 population

The P95 measurement population SHALL be the first session-bound call in a fresh DSH session with Gateway already ready, across the A1–A6 failure classes, at least 20 cold calls per class, timed from tool entry to envelope return; it SHALL exclude install, consent, and Gateway spawn and SHALL be aggregated over the combined samples.

#### Scenario: Cold samples aggregate across classes
- **WHEN** each A1–A6 class has at least 20 cold first-call samples
- **THEN** the combined samples are aggregated for the P95 verdict, and no sample is discarded for being slow

### Requirement: Fallback is explicit and safe

`fallback` SHALL name a safe degraded path or state that the capability is unavailable. It MUST NOT silently start a visible GUI, pretend a render succeeded, or switch to an unverified transport. When no safe fallback exists, the response MUST say so.

#### Scenario: Render cannot run headless
- **WHEN** a render job cannot acquire a GPU slot or a display provider
- **THEN** the response states that rendering is unavailable and does not fabricate output files

#### Scenario: Fallback never hides an installation problem
- **WHEN** the addon extension is not installed
- **THEN** the fallback points to installation or upgrade steps and does not launch an unrelated legacy addon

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
