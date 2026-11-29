# Spec Delta

## ADDED Requirements

### Requirement: 写租约由 App 实例拥有

每个 Gateway App MUST 持有一个 `LeaseStore` 实例，保存 holder、token、TTL、scope、续期次数和回收计数；租约 MUST NOT 存在于可变的模块级单例。`/lease`、`/release` 和写请求的续期 MUST 操作该实例。

#### Scenario: 租约随 App 生命周期结束
- **WHEN** 一个 App 被 stop 并创建新的 App
- **THEN** 新 App 的 `/lease` 不继承旧 App 的 holder 或 TTL

#### Scenario: 同一进程两个 App 不共享租约
- **WHEN** App A 持有写租约
- **THEN** App B 的写请求不被 A 的租约拒绝

### Requirement: session gate 从请求上下文读取 caller

`sessionWriteGate`、`sessionReadGate` 和 `authorizeWrite` MUST 使用中间件放入 `RequestContext` 的 caller 与 App 实例的 `SessionRegistry`；MUST NOT 使用 `AsyncLocalStorage`、`currentCaller()` 或模块级 `REGISTRY`。没有 caller 的旧客户端仍然沿用现有兼容语义，但该选择 MUST 在中间件策略中显式表达。

#### Scenario: caller 随请求传入
- **WHEN** 两个请求带不同 caller 并同时写
- **THEN** 每个请求的授权只针对自己的 caller 和 session

#### Scenario: 无 caller 的兼容路径
- **WHEN** 请求没有 caller 头，且策略声明允许 legacy lease
- **THEN** 中间件走 legacy 兼容分支，行为与改造前一致

### Requirement: 路由 gate 由声明和中间件执行

每条 HTTP 路由 MUST 在 `contracts/source/routes.json` 声明 `gate`，取值为 `none`、`read`、`write` 或 `policy`；`policy` MUST 引用 `op-policy.json` 中的具名策略。gate MUST 在 handler 之前执行一次，handler MUST NOT 再调用 `leaseGate` 或 `sessionWriteGate`。

#### Scenario: /job 的 queue surface 不能绕过 gate
- **WHEN** 请求带 `surface=queue` 且 op 是写操作
- **THEN** 中间件在 queue surface 处理之前执行写 gate，未授权时返回 409

#### Scenario: 只读路由不要求写授权
- **WHEN** 请求 `GET /frame.png` 或只读 op 的 `/cmd`
- **THEN** 只执行 session read gate，不要求写 grant

### Requirement: 特殊 gate 策略是声明的一部分

`/act` 的 py lock、`/txn` 的 exclusive scope、`/worker` 的 `isolated:true` 旁路、`/cmd` 的 read-only 命令判定以及 `/plan` 的 dry-run/session-read 规则 MUST 在 `op-policy.json` 中声明，并由同一个 policy 求值器实现；MUST NOT 在各 handler 里各写一份。

#### Scenario: txn 始终要求 exclusive
- **WHEN** 调用 `/txn` 的 restore，即使 body 声明了更窄的 collection scope
- **THEN** 中间件按 exclusive 授权，窄 scope 不会降低要求

#### Scenario: worker isolated 旁路
- **WHEN** `/worker` 请求带 `isolated:true`
- **THEN** 该请求跳过全局写租约，但仍执行 session 归属校验

#### Scenario: plan dry-run 不取写 gate
- **WHEN** `/plan` 的 `args.dry_run=true` 且 op 不是 session-read
- **THEN** 请求按只读处理，不要求写租约

### Requirement: 路由拒绝时响应体保持现有消费者契约

gate 拒绝 MUST 返回 HTTP 409，并保留现有客户端读取的 `ok:false`、`error`（等于失败码）和 `hint`（等于修复建议）；新增的 `code`、`stage`、`root_cause`、`fallback` 字段只做加法，不得删除或改名旧字段。

#### Scenario: 旧客户端仍能读到 leased
- **WHEN** 写请求被另一个 holder 的租约拒绝
- **THEN** 响应包含 `ok:false`、`error:"leased"`、`hint` 和 `expiresInMs`
