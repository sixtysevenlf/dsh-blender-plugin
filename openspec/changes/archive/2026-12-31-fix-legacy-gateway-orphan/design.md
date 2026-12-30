# Design

## Context

`src/supervisor.ts` 已独占 Gateway 生命周期（ADR-0008），但 `ownershipFailure()` 把空 `gateway.hostId` 当可收养对象，且 `stop()` 只能终止 `state.child`。3.0.6 后端没有新 parent watcher，所以已是孤儿的进程无法被新宿主回收。当前 `detach=false` / `DSH_BLENDER_HOST_PID` 对当前代码 spawn 的后代已有效，本设计只补旧进程的升级交接。

可复现的失败闭环：真实旧式 `detached:true + unref()` fixture 在创建者退出后成为孤儿，返回旧 `/health` 形状 `{ok:true,backend:{pid,...}}`；当前 Supervisor 对真实监听端口返回 `{ok:true,adopted:true}`，`stop()` 后 fixture 仍响应。

## Goals / Non-Goals

**Goals:**

- 已有 v3.0.6 孤儿在 Windows 升级到含修复的版本时，被证明归属后自动回收，随后由当前 Supervisor 启动并持有新 Gateway。
- 没有足够证据时不把监听者当成当前 Gateway，也不终止它。
- 保持 `HostSupervisor` 公开接口和其他生命周期路径不变，行为知识留在深模块内部。

**Non-Goals:**

- 不重新设计当前 Gateway 的 parent watcher、detached、进程 supervisor、端口切换或 watchdog。
- 不做跨版本 API 兼容或让旧后端继续服务请求。
- 不在 POSIX 上自动杀旧孤儿；缺少已验收的平台核验器时只失败关闭。
- 不改 extension、HTTP 路由、工具 catalog、配置键，不增加 npm 依赖。

## Decisions

### D1：策略留在 Host Supervisor，OS 能力注入内部 seam

`HostSupervisor` 仍只暴露 `ensureReady / endpoint / lastFailure / stop`。`SupervisorDeps` 增加可选的 `retireLegacyGateway({port,health})`；生产由 `src/host/supervisor-wiring.ts` 注入 `createLegacyGatewayRetirer()`，测试注入受控结果。Supervisor 决定何时调用、如何等待、失败如何映射及成功是否重启；适配器只回答“这个旧进程是否可证明为孤儿，以及是否已确认结束”。

不把进程表、PowerShell/CIM 或 taskkill 塞进 Supervisor，也不在 plugin lifecycle/工具中加旁路。这样调用方仍不需要了解 PID、命令行或回收顺序，状态机可完全用 fake 驱动，OS 适配器另用真实进程验收。

### D2：先回收，再启动自有进程；不采用旧后端

端口监听且 owner 为空时进入 retirement，而不是 `adoptGateway()`：

1. 无适配器或适配器失败/超时 → `GATEWAY_IN_USE`（stage=config），不 spawn。
2. 适配器确认旧进程已结束 → 有界等待端口 free；仍 listening 则失败，不 spawn。
3. `spawnAndWait()` 启动当前子进程、记入 `state.child`、注册退出监听；之后 `stop()` 走原有 owned-tree 清理。

备选“收养后等新宿主退出再杀”会让旧协议进程在升级后继续服务，也给正常 reload 的 adopted 当前 Gateway 引入误杀权；备选“仅拒绝收养”仍让安装目录锁着；备选“直接用 killBackendByCmd(port)”只有端口/映像提示，可能杀活着的旧宿主或同名监听者。均不采用。

### D3：Windows 归属证据与 fail-closed 规则

旧 `/health` 只提供候选 PID 线索。`src/host/backend/legacy-gateway.ts` 的适配器要求同时满足：

- `gateway.hostId` 为空且 legacy `backend.pid` 是正安全整数；没有该形状即 `legacy_identity_unavailable`。
- `winPortListenerPids(port)` 的真实监听 PID 集合包含候选 PID；否则 `legacy_process_mismatch`。
- `winProcessInfo(pid)` 能读到完整命令行、可执行路径和可解析启动时间；读取“不存在”“未知/失败”分开，未知不当作孤儿。
- 可执行体 basename 与当前 `process.execPath` 相同；规范化（小写、统一 Windows 分隔符）命令行包含当前安装的旧入口 `<pkg>/lib/runtime/server.js` 且有精确 `--port <port>`。默认入口由当前 `GATEWAY_PATH` 的同级 `server.js` 推出，匹配 v3.0.6 的构建布局。
- 查询创建者 PID：不存在，或其启动时间严格晚于后端（说明 PID 已复用）才认为无 live owner；存在且启动不晚于后端即 `legacy_owner_alive`。父进程信息未知则拒绝。

启动时间来自 CIM `CreationDate`，作为进程代次 token。终止前重新读取候选，若已不存在则成功（`alreadyExited`）；若启动时间、命令行或可执行体变化则不杀。仅此时调用现有的定点 `winKillPids([pid])`（taskkill `/PID /T /F`），不遍历端口邻居。随后每 100ms、最多 5 秒读取，必须观察到进程不存在；Supervisor 还要观察到端口 free。任何权限失败、CIM/解析失败或超时都带原因 fail closed。

`shared/platform/win-proc.ts` 增加窄的 `winProcessInfo()` 与纯解析器；保留原有按命令行的 win helper，不扩展其启发式端口兜底作为杀进程依据。非 win32 不构造 OS 探针，直接返回 `legacy_reclaim_unsupported`。

### D4：保留当前 owned Gateway 的收养语义

`gateway.hostId === self` 的当前 Gateway 仍可被同宿主 reload 收养（其自身仍绑定原宿主 PID watcher），有别的非空 hostId 仍拒绝。仅空 owner 分支改变。成功 retirement 返回 `{ok:true,adopted:false}`，当前 Gateway 永远不是旧进程。`stop()` 在 retirement 进行时置 `stopped` 并等待 in-flight ensure；retire 完成后若已 stopped 则不 spawn。

## Risks / Trade-offs

- [CIM 被策略禁用或启动时间不可读] → 不能证明归属，返回 `GATEWAY_IN_USE`，不降级为按端口杀；用户仍可手动结束进程或重启。
- [PID 在核验与终止间被复用] → 启动时间 token + 终止前重读；变化则拒绝。OS taskkill 自身仍按 PID，窗口极小且仅允许同用户已核验旧后端。
- [旧后端仍在合法旧宿主服务] → 父进程存在且启动不晚于子进程即拒绝，避免多 DSH 窗口互杀。
- [旧插件路径来自不同安装位置/非 Windows] → 证据不匹配则 fail closed；本修复保证 Windows 3.0.6→当前构建的明确迁移路径，不承诺任意自定义安装。
- [等待拖慢启动] → 仅 legacy 分支触发；终止等待最多 5 秒、端口等待沿用 1 秒有界轮询，失败可解释。

## Migration Plan

无数据/配置迁移。升级到含此代码的构建后，首次 Gateway ensure 在旧孤儿仍监听时走回收路径；成功即正常启动自有 Gateway，旧进程不再锁安装目录。回滚为恢复旧收养行为不会损坏数据，但会重新留下旧孤儿，需手动清理。

验证分层：纯解析器单测；适配器用 fake probe 覆盖正向、活父进程/PID 复用、假冒 PID、错误命令行/端口/可执行体、未知进程信息、拒绝终止、退出超时；Supervisor 用 fake retirer 覆盖委托/成功后 spawn/失败/spawn 前仍 listening/停止竞态；真实 Windows integration 用旧式 detached 继承者 → 已死父进程 → 当前全栈 Supervisor 回收并启动新 Gateway，最后正常 dispose 无残留。
