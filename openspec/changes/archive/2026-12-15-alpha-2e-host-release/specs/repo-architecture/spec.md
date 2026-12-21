# Spec Delta

## ADDED Requirements

### Requirement: Host 的 Gateway 生命周期只有一个所有者

Host MUST 由 `src/supervisor.ts` 独占 Gateway 进程的启动、健康检查、端口归属、watchdog、重启和退出清理。supervisor MUST 固定端口并通过 `endpoint()` 暴露 `{ port, baseUrl }`；生产 composition root MUST 创建唯一绑定，工具、lifecycle、TUI、DNN、virtual-gui MUST 通过该 owner/binding 获取地址，MUST NOT 自行 ensure/spawn/restart 或逐调用传 port、拼 base URL。`stop()`/disposer MUST 等待 in-flight 状态机；reload 不得与旧 stop 并行；registry/binding MUST 在重叠 reload/dispose 时保持一致。restart budget 记账 MUST 保持 alpha.1 的可观察行为。

#### Scenario: 并发调用只启动一个 Gateway

- **WHEN** 两个工具在同一 host 中同时请求可用 Gateway
- **THEN** supervisor 只 spawn 一个子进程，两个请求共享同一个已就绪实例

#### Scenario: 端口被其他 host 占用时失败关闭

- **WHEN** 配置端口已被另一个 DSH host 的 Gateway 占用
- **THEN** supervisor 返回 `GATEWAY_IN_USE`（stage=config），不启动第二个 Gateway，也不复用现有实例

#### Scenario: 无 owner 的 Gateway 仍可 adopt

- **WHEN** 端口监听中且 `/health.gateway.hostId` 为空
- **THEN** supervisor 采用现有 Gateway，不 spawn 第二个，也不返回 `GATEWAY_IN_USE`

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

### Requirement: Host 的 Gateway HTTP 只有一个客户端

Host MUST 通过 `src/gateway-client/` 发起所有 Gateway HTTP 请求，包括 JSON、NDJSON、frame/view 的二进制响应、caller/lease headers、holder、Result/Failure 解码、timeout 和 abort。`GatewayRequest` 只暴露 method/path/body/timeoutMs；header 和 holder 由 client 内部构造。工具、TUI、DNN、headless receipts、virtual-gui panel 和 lifecycle MUST NOT 直接 fetch Gateway。外部模型下载不是 Gateway HTTP，明确例外；健康探针只由 `gateway-client.health` 实现，supervisor 通过 composition root 注入的 `healthProbe` 使用它，不另写 fetch。

#### Scenario: 工具通过客户端访问 Gateway

- **WHEN** 任一工具或 TUI 需要读取/提交 Gateway 数据
- **THEN** 它调用 gateway-client 的公开方法，不直接调用 `fetch` 或复制 URL/header 逻辑

#### Scenario: frame/view 通过二进制客户端

- **WHEN** `blender_see` 读取 `/frame.png` 或 `blender_py` 提交 `POST /view`
- **THEN** 调用 gateway-client 的 `requestBytes` 取得 `BinaryResponse`，由 frame helper 读取 `x-dsh-view` 并计算 hash；工具不直接调用 `fetch` 或 `arrayBuffer`

#### Scenario: 非 2xx 与坏 NDJSON 归一到 Failure

- **WHEN** Gateway 返回非 2xx、空 body 或不可解析的 NDJSON
- **THEN** `requestNdjson` 返回统一 Failure，包含 code、stage、hint 和 retryable，不把原始解析异常抛给调用方；caller abort 仍按 abort 处理，不误报为 Failure

#### Scenario: transport Failure 保留旧错误码

- **WHEN** session 或 virtual-gui panel 收到 transport Failure
- **THEN** 调用方映射回 alpha.1 的 `gateway_unreachable`/`doctor_failed` 等 code，不把所有连接失败都变成通用 `backend_error`/`virtual_gui_unavailable`

#### Scenario: /view 是 read gate

- **WHEN** `blender_py` 提交 `POST /view`
- **THEN** 请求体保持 alpha.1 的 read-gate 形状，不额外注入 holder；holder 只用于需要 lease 的写路径

#### Scenario: abort 释放请求

- **WHEN** 调用方在请求完成前 abort
- **THEN** 底层连接被取消，后续结果被丢弃，且不会误报为 Gateway 失败

### Requirement: Web UI 浏览器传输是显式例外

Web UI（`src/surfaces/web`）的浏览器 `fetchJSON` MAY 直接请求 Gateway 的 `/host/*` UI 端点；它 MUST NOT 被 Host/TUI/tools/headless 复用，MUST NOT 替代 gateway-client。E 的 “one HTTP client” 只约束 Host 侧。

#### Scenario: Web UI 浏览器传输是显式例外

- **WHEN** 检查 `src/surfaces/web` 的请求路径
- **THEN** 它可以使用浏览器 `window.fetch` 请求 `/host/*` UI 状态，但 Host/tools/headless/TUI 不 import 它，Host Gateway HTTP 仍然只经 gateway-client

### Requirement: Host 依赖边保持单向

`src/supervisor.ts` MUST NOT import `src/gateway-client` 的实现模块，`src/gateway-client` MUST NOT import host 的高层模块。生产 wiring MUST 在 composition root 注入 health probe；caller headers/exec signal MUST 放在中性的 `constants`/`contracts`/`utils`，或通过 deps 注入。ESLint 的 element 表和文件级 import 检查 MUST 在同一个变更中收口，MUST NOT 用 per-file waiver。

#### Scenario: supervisor 不依赖 client 实现

- **WHEN** 检查 `src/supervisor.ts` 的 import
- **THEN** 不出现 `src/gateway-client`；health probe 由 composition root 注入

#### Scenario: gateway-client 不依赖 host 高层

- **WHEN** 检查 `src/gateway-client` 的 import
- **THEN** 不出现 `src/host` 的高层模块；caller/exec context 来自中性模块或 deps

## MODIFIED Requirements

### Requirement: ProcessSupervisor is the only long-running spawn boundary

`runtime/capabilities/process-supervisor.ts` SHALL own only Gateway-internal long-running child processes; modules outside it MUST NOT spawn those. Synchronous probes are exempt only when listed in the boundary check. The Gateway parent is the single host-side exception: `src/supervisor.ts` SHALL own its spawn/restart/stop and MUST NOT construct the runtime ProcessSupervisor; no other host module SHALL spawn it.

#### Scenario: New spawn site fails the boundary check

- **WHEN** a runtime module outside the supervisor imports and calls `spawn`
- **THEN** the boundary check fails and names the module

#### Scenario: Synchronous probes are exempt but listed

- **WHEN** a module uses `execFileSync` or `spawnSync` for a bounded probe
- **THEN** the boundary check accepts it only if the file and call are listed in the exemption table

#### Scenario: Host Gateway parent has one owner

- **WHEN** the host starts, restarts, or stops the Gateway parent
- **THEN** only `src/supervisor.ts` calls `spawn` for that parent, and neither the runtime ProcessSupervisor nor another host module creates a second Gateway parent

## REMOVED Requirements

### Requirement: Expected-fail exceptions are scoped

**Reason**: E 清除全部 expected-fail 条目并迁移 source-reading 测试后，route-contract/boundary-governance/command-contract 不再需要豁免；保留该要求会与空 ledger 冲突。

**Migration**: source-reading 测试移到 integration；contract 层不再接受源码读取；没有新的豁免。

### Requirement: Checker-spawning baseline is explicit

**Reason**: E 删除或改为纯函数 import 的 checker-spawning 测试后，十个条目不再存在；基线改为空。

**Migration**: 对应检查由 gate 行拥有；任何新的 gate-script spawn 直接失败。
