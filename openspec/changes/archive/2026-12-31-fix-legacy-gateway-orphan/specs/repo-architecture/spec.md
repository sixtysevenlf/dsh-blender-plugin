# Spec Delta

## ADDED Requirements

### Requirement: Host Gateway lifecycle keeps one owner

Host MUST 由 `src/supervisor.ts` 独占 Gateway 进程的启动、健康检查、端口归属、watchdog、重启和退出清理。supervisor MUST 固定端口并通过 `endpoint()` 暴露 `{ port, baseUrl }`；生产 composition root MUST 创建唯一绑定，工具、lifecycle、TUI、DNN、virtual-gui MUST 通过该 owner/binding 获取地址，MUST NOT 自行 ensure/spawn/restart 或逐调用传 port、拼 base URL。`stop()`/disposer MUST 等待 in-flight 状态机；reload 不得与旧 stop 并行；registry/binding MUST 在重叠 reload/dispose 时保持一致。restart budget 记账 MUST 保持 alpha.1 的可观察行为。

#### Scenario: 并发调用只启动一个 Gateway

- **WHEN** 两个工具在同一 host 中同时请求可用 Gateway
- **THEN** supervisor 只 spawn 一个子进程，两个请求共享同一个已就绪实例

#### Scenario: 端口被其他 host 占用时失败关闭

- **WHEN** 配置端口已被另一个 DSH host 的 Gateway 占用
- **THEN** supervisor 返回 `GATEWAY_IN_USE`（stage=config），不启动第二个 Gateway，也不复用现有实例

#### Scenario: 卸载清理子进程

- **WHEN** 插件被卸载或 host 退出
- **THEN** supervisor 停止并等待其拥有的 Gateway 子进程结束，不留下 orphan

#### Scenario: endpoint 是唯一地址来源

- **WHEN** 任一工具、lifecycle 或 TUI 需要 Gateway 地址
- **THEN** 它读取 supervisor 的 `endpoint()` 或 composition root 基于该 endpoint 构造的绑定，不调用带 port 的 ensure/client，也不自行拼 base URL

#### Scenario: 生产调用点不再传 port

- **WHEN** 检查工具、lifecycle、TUI、DNN、virtual-gui 和 headless receipts 的生产入口
- **THEN** 没有 `ensureGateway(port)`、`clientFor(port)`、`gatewayJson(port, ...)`、`gatewayPost(port, ...)` 或等价的逐调用 port 参数；它们使用 composition root 注入的绑定

#### Scenario: stop 与进行中的 ensure 竞态

- **WHEN** `ensureReady` 正在探测或等待 health 时 `stop()` 被调用
- **THEN** stop 等待/取消该 in-flight 状态机；stop resolve 后没有新 spawn、没有存活的 own child；in-flight ensure 不得返回成功

#### Scenario: 卸载 disposer 等待 stop

- **WHEN** 插件卸载或 reload 触发 lifecycle disposer
- **THEN** disposer 返回 `supervisor.stop()` 的 Promise 并可被宿主 await；registry 不在旧 stop settle 前释放，新实例不会提前 spawn

#### Scenario: 重叠 reload 后新 binding 先 stop

- **WHEN** 旧 supervisor 的 `stop()` 尚未 settle 时创建新 binding，且新 binding 在旧 stop 前先 `stop()`，随后再次请求 `gatewayBindingFor(port)` 或 `plugin.apply`
- **THEN** registry 不留下已停止 supervisor，binding 不是 `undefined`，后续 reload 得到可用实例，且不与旧 stop 并行 spawn

#### Scenario: 初始 autoStart 成功清空 restart budget

- **WHEN** restart budget 已有失败记录，插件初始 `autoStart` 的 `ensureReady` 成功
- **THEN** budget 的 failures 和 nextAt 归零；`autoStart=false` 不执行首次 ensure；普通工具 `ensureReady` 成功仍不重置 budget；watchdog 健康/重启仍按 alpha.1 记录 success/failure

#### Scenario: 初始 autoStart 失败记录一次 failure

- **WHEN** 插件初始 `autoStart` 的 `ensureReady` 失败
- **THEN** restart budget 记录一次 failure 并设置 nextAt；普通工具 `ensureReady` 成功不重置该 budget

#### Scenario: autoStart=false 不关闭 watchdog

- **WHEN** `autoStart=false` 且插件已加载
- **THEN** 15s watchdog 仍按 alpha.1 的规则保持 armed；`autoStart` 只控制启动时的首次 ensure，不改变 watchdog 的健康维护和 spawn 语义

#### Scenario: spawn 后健康探测重试一次

- **WHEN** Gateway 子进程已 spawn，但端口释放竞争导致前几次 health probe 失败
- **THEN** supervisor 在 alpha.1 的同一点重试一次 spawn，再按正常失败路径返回；不无限重启，也不静默留下半启动进程

#### Scenario: restart budget 耗尽仍清理

- **WHEN** restart budget 已耗尽
- **THEN** supervisor 先 SIGTERM/SIGKILL 并清理 owned Gateway 子进程，再返回失败；不留下卡死或 orphan 进程

### Requirement: Ownerless legacy Gateway is replaced only after verified retirement

On Windows, a Supervisor MAY retire a verified v3.0.6 legacy orphan and start an owned replacement. The legacy `/health` PID is only a lead: listener, executable, script, port, start identity and absent-or-reused creator MUST corroborate it. The Supervisor MUST confirm process exit and port release within bounds before spawning. Unproven occupants MUST fail closed with `GATEWAY_IN_USE`; health alone MUST NOT authorize termination.

#### Scenario: Verified orphan is retired then replaced

- **WHEN** the OS listener PID equals the legacy `backend.pid`, the process command line points to this plugin's legacy `lib/runtime/server.js` with the exact port, its executable basename matches the host, and its creator is absent or its PID was reused after the backend started
- **THEN** the supervisor terminates only that PID tree, waits until it is gone and the port is free, then spawns and owns a current Gateway with `adopted=false`

#### Scenario: Reused creator PID is not a live owner

- **WHEN** the original parent PID now names a process whose start time is strictly later than the backend's
- **THEN** the backend is treated as an orphan and may be retired after all other identity checks pass

#### Scenario: Live owner is preserved

- **WHEN** the parent PID names a process that started no later than the backend
- **THEN** the supervisor returns `GATEWAY_IN_USE`, does not terminate the backend, and does not spawn a second Gateway

#### Scenario: Unverified or unsupported occupant is preserved

- **WHEN** identity is incomplete, mismatch, the probe errors, or the platform has no verifier
- **THEN** the supervisor returns `GATEWAY_IN_USE`, performs no termination, and includes only bounded evidence

#### Scenario: Failure or timeout stays closed

- **WHEN** termination is denied or the process still exists after the bounded wait
- **THEN** the supervisor returns `GATEWAY_IN_USE`, spawns no replacement, and reports no adoption or readiness

## REMOVED Requirements

### Requirement: Host 的 Gateway 生命周期只有一个所有者

**Reason**: 原要求包含“无 owner 的 Gateway 仍可 adopt”的旧行为，它允许新的 Supervisor 把没有子进程句柄的 3.0.6 孤儿当作当前 Gateway；该行为正是 #152 升级后旧进程无法回收的来源，不能继续保留在主规格。

**Migration**: 同一生命周期所有者继续由 `src/supervisor.ts` 实现；其余行为与场景原样迁至下面重新加入的要求，旧无 owner 直接收养场景由新的核验回收要求取代，无调用方迁移或配置变化。
