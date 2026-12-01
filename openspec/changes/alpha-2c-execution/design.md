# Design

## Context

B 已归档；本 change 接手的执行层仍是四套 owner：`runtime/core/queue` 的数组与 `queue.json`、`runtime/execution/jobs` 的 Map、`runtime/execution/headless` 使用的 `ledger.runs`、以及 `home/jobs/index.jsonl`。`/job` 用 `surface` 字段选分支，queue 分支在中间件里单独放行。vision 在 engine 装配里构造、在 `engine.stop()` 里释放；engine 的 `E` 是 `Record<string, unknown>`，装配阶段用 `Object.assign` 和 `as unknown as` 补字段。

约束：

- ADR-0003 要求 import 无 I/O、组合根只构造；ADR-0005 要求 jobs 单 owner；ADR-0011 要求 runtime 不读 declarations；ADR-0012 要求一次一个边界、移动时代码行为不变。
- 公开计数冻结：6 tools / 36 families / 239 ops / 25 registered commands（26 wire）/ 29 routes / protocol 13。
- 本 change 只做 execution 边界；Python、addon、host 工具、package 留给 D/E。
- 每个 slice 必须 gate-green 且可 revert；旧路径与替代物不能长期并存。

## Goals / Non-Goals

**Goals:**

- 一个 JobStore、一个状态机、一个 id 命名空间、一个 `/job` 表面。
- 一个 ProcessSupervisor，长驻子进程只有一个 spawn 边界。
- vision 由 App 构造/释放一次；admission 有界；协议与 op 集合单一声明。
- `assemble.ts` 用显式 typed context 替换 `E`，行为不变。
- `route-matrix` 拆成可读的小文件，29×5 覆盖不缩水。

**Non-Goals:**

- 不改容量（64 pending / 1 GPU / 2 CPU / ownerQuota 8）、调度优先级、render/headless 输出。
- 不改 6 个工具的参数、36 family、239 op、29 routes、协议 13。
- 不移动 `runtime/vision` 到 `runtime/capabilities`。历史目标树的 `capabilities/vision` 是提案级布局，ADR-0001 只要求按所有权分目录、不要求这个具体路径；C 的退出条件是“vision 只释放一次”。若项目仍要完成目标树，需要 post-E 的独立 layout change（候选 `alpha-2f-layout-cleanup`），不能由 C 或 E 兼任。
- 不重写 Python worker 的视觉算法，只改 host 侧生命周期、admission 和协议声明。

## Decisions

### D1 目录、元素与删除顺序

新建：

- `runtime/services/jobs/{model,store,queue,cache,executors}` 与 `runtime/services/jobs/index.ts`（公开入口；coverage 的 `executionModules` 指向它）。
- `runtime/capabilities/process-supervisor.ts`（proposal 指定的路径）。

保留 `runtime/vision/*`；不创建 `runtime/capabilities/vision`。理由：C 的退出条件是“vision 只释放一次”，不是目录改名；移动 20 多个文件会把一个高风险 change 变成两个边界。

`eslint.config.mjs` 的 runtime element 矩阵新增 `runtime-services`、`runtime-capabilities`，并补齐本 change 需要的边：`runtime-services -> runtime-core, runtime-execution, runtime-capabilities`；`runtime-core -> runtime-capabilities`（`runtime/core/queue/spawn-executor.ts` 在 3.4 迁移）；`runtime-vision|runtime-display|runtime-launch|runtime-execution|runtime-gateway -> runtime-capabilities`；`runtime-http -> runtime-services`（`/job` 路由 import `JobSurface`）；`runtime-gateway -> runtime-services`（`gateway/build.ts` 构造 store/queue）；`runtime-capabilities -> shared/platform, shared/protocol`（`AvailabilityFailure` 来自 `shared/protocol`，不回指 runtime-core）。只声明这些边；旧目录的 element 在最后一个 import 删除后移除。

删除顺序：新 store 在 feature flag 后接入 → 路由/测试切换 → 删除 `runtime/core/queue/*`、`runtime/execution/jobs/*`、headless 的 `runs` 写路径、`callerFromHeaders`；旧 `route-matrix` 在新矩阵覆盖 29×5 后删除。任何旧文件都不与新文件长期并存。

### D2 JobModel 状态机

`model.ts` 拥有 `JobState`、`JobRecord`、`JobEvent`、`JobHandle`、`JobExecutionResult`（从 `runtime/core/queue/types.ts` 迁入，字段形状不变），并导出 transition table；新 `services/jobs` 不得 import `runtime/core/queue/types.ts`；只有表里的边可以写：

```text
queued   -> assigned | canceled
assigned -> running | failed | canceled
running  -> completed | failed | canceled
terminal -> (none)
```

- `transition(record, to, meta, ctx)` 是纯函数：合法返回 `{ record, event }`，非法返回 `null`，不改变入参、不写 event、不持久化；调用点只记录 debug。
- `ctx` 为 `{ at: number; restore?: 'gateway_restart' }`，`meta`（`TransitionMeta`）为 `{ reason: string; slot?: 'gpu' | 'cpu' | null; pid?: number | null }`；`at` 只用于 event，不在函数内读时钟。
- `ctx.restore` 是 `assigned/running -> failed` 这条表中的边的启动恢复上下文：把 `failed` 的原因固定为 `gateway_restart`，并在返回的 record 上清空 `slot`/`pid`/`tempDir`；它和普通转移共用同一张表与同一个入口，不另设 `restoreTransition()`。
- `JobStore` 是唯一写者：拿到非 null 结果后 append event、执行 `MAX_EVENTS_PER_JOB = 50` 裁剪并 persist；`JobEvent` 形状固定为 `{at, from, to, slot, pid, reason}`，不带 id；`events.jsonl` 每行用 `{jobId, event}` envelope。
- `canceled` 只能在 `handle.done` settle 之后写入；`finish()` 与 `promote().then` 写终态前都先调 `JobStore.applyTransition`，返回 `null` 时丢弃 late result。

### D3 JobStore、id、迁移与保留

- **单写者**：只有 `JobStore` 修改记录；`JobQueue`、executors、路由都通过 store 方法读写。`jobs` Map、`runs` Map 不再存在。

`JobStore` 的公开面固定为（下游只能依赖这些方法）：

```ts
export interface JobListFilter {
  state?: JobState
  kind?: JobKind
  /** dshSessionId，和 /job list payload 一致。 */
  owner?: string
}

export interface JobStore {
  newId(): string
  load(): Promise<void>
  get(id: string): JobRecord | null
  list(filter?: JobListFilter): JobRecord[]
  collect(id: string, tail?: number): JobRecord | null
  snapshot(): JobRecord[]
  /** load/import only：只接受新 id，不能覆盖已有记录。 */
  put(record: JobRecord): void
  /** 只改非状态字段；state/events 变化必须被拒绝。 */
  update(id: string, mutate: (record: JobRecord) => JobRecord): JobRecord
  /** 应用纯 transition 结果、append event、裁剪并 persist；非法返回 null。 */
  applyTransition(
    id: string,
    to: JobState,
    meta: TransitionMeta,
    ctx?: { restore?: 'gateway_restart' },
  ): JobRecord | null
  cancel(id: string, caller: CallerIdentity): Promise<JobRecord>
  close(): Promise<void>
}
```

`put` 只用于 `load()` 和旧数据导入；`update` 不能改 `state`/`events`；所有状态变化只走 `applyTransition`。

- **快照**：`home/queue/queue.json` 使用 `.tmp` + `rename` 原子替换；损坏文件按现有 quarantine 逻辑处理。快照只含最近 `MAX_JOBS = 200` 条。
- **事件日志**：新文件 `home/queue/events.jsonl`，append-only；每行 `{jobId, event}`，`event` 形状同 D2（不带 id）；`MAX_EVENTS_PER_JOB = 50`；文件超过 `8 MiB` 时轮转为 `events.jsonl.1`（保留一个）。
- **日志**：每条作业 stdout/stderr 各 `64 KiB`（保留现有 `LOG_CAP`），超出取尾部。
- **id**：新记录统一 `job-<uuid>`，由 `JobStore.newId()` 分配。旧的 `run-<time><rand>` 行在启动时从 `home/jobs/index.jsonl` 导入一次，保留原 id；导入后 `home/jobs/index.jsonl` 只读，不再 append。导入用 `home/queue/.legacy-import-v1` 标记保证幂等。导入器与标记是只读过渡：新代码只读 store，`home/jobs/index.jsonl` 不再被写；`alpha-2e` 在发布清理时删除导入器与标记，C 不删除（升级用户可能跨版本）。
- **旧 running 行**：导入前先用 `reconcileLedger` 的 pid/startedAt 证据判定；能证明仍存活的保留 `running`，但只读、不进入新的 promote/cancel 写路径；不能证明的映射为 `failed(gateway_restart)`。导入行保留原 id 及 owner/logs/artifacts 映射，且全部只读、不进入新的 promote/cancel 写路径；`alpha-2e` 删除 importer 和 `.legacy-import-v1` 标记后，启动只读新 store。
- **旧 queue 快照**：把 `defaultQueueFile()`/`migrateLegacyQueueState()` 的路径逻辑迁到 `runtime/services/jobs/store.ts`（或 `runtime/home.ts`），**不 import 将被 4.5 删除的 `runtime/core/queue/store.ts`**；保留 `legacyWorkDirs()` 复制和 `DSH_QUEUE_STATE` override；若 `queue.json` 没有 `schema: 2`，按旧 `sanitizeRow` 解析：`queued` 保留，`assigned`/`running` 按 `transition(..., { restore: 'gateway_restart' })` 变 `failed(gateway_restart)`，终态保留；写新 schema 后创建 `home/queue/.legacy-queue-v1`，旧 schema 读取一次后不再按旧 schema 解析。`alpha-2e` 删除 queue importer 和标记，C 不删除。
- **同步 headless**：不再写 `ledger.runs`，也不再维护 `runs` Map；它通过 `JobStore` 创建一条 `kind: 'headless'`、`mode: 'sync'` 的记录，状态从 `running` 到终态，不占队列 slot，id 统一 `job-<uuid>`。`run-` 只作为旧 ledger 导入 id 保留，新同步 run 不生成 `run-`；新记录必须能通过同一 `/job status`/`collect` 查询。
- **ledger 视图**：`runtime/execution/ledger` 缩成 store 的只读 adapter（`ledgerState`/`ledgerList`/`runSnapshot` 保留签名），doctor 和 tests 不必同时改。旧 `ledgerAppend` 删除。
- **flag**：`DSH_JOBS_STORE=legacy|next`，默认 `next`；S1/S3 期间 `legacy` 保留旧路径；4.5 删除旧路径，4.6 删除 flag。`legacy` 是回滚路径，只保证 start/status 兼容，不承诺本 change 的 awaitable cancel。

### D4 一个 `/job` 表面与 job gate

- `runtime/http/routes/job.ts` 只保留一个 handler：canonical op 为 `start/status/wait/collect/cancel/list/perf`，交给 `runtime/services/jobs/surface.ts` 的 `JobSurface`；`list` 保留现有 `state/kind/owner` 三个过滤，`owner` 按 `dshSessionId` 字符串匹配；`submit` 仅作为 `start` 的输入别名，`kill` 仅作为 `cancel` 的输入别名，`surface` 字段被忽略，不再分支。**输入层先归一化 `submit→start`、`kill→cancel`，再进入 op-policy/gate；gate 只看 canonical op。** `JobSurface` 只实现 canonical 方法；回执 `op` 回显客户端传入的别名。
- `submit`/`kill` 是输入兼容层，不是第二套实现：目标 owner 是 `JobSurface`，`alpha-2e` 在 `src/tools` 改用 canonical `start/cancel` 后删除别名和回显逻辑；C 不删除，因为 host 工具仍发 `submit`。
- `middleware.ts` 删除 `payload.surface === 'queue'` 特判。`opPolicy: 'job'` 的 gate 统一为：有 `ctx.caller` 放行，没有则返回 `caller_identity_required`；job 的授权由 `canManageJob` 负责，不要求 GUI session lease（headless job 没有 session）。
- `contracts/source/op-policy.json` 的 `routePolicies.job.readOnlyOps` 改为 `status/collect/list/wait/perf`；`start/cancel` 是写操作，`submit` 映射到 `start`、`kill` 映射到 `cancel`，按 canonical op 判定。生成物仍由 `gen.mjs` 产出。
- `src/tools/run/execute.ts` 目前发 `surface: 'queue'`；服务端忽略该字段，工具在 E 中删除它。C 不改 host 工具，`alpha-2e` 删除 `surface` 字段和 `submit`/`kill` 别名。
- 删除 `runtime/core/engine/index.ts` 的 `JobView` 和 `EngineSurface.job`，删除 `runtime/core/engine/assemble.ts` 的 `job` 装配；`/host/jobs` 与 `/host/jobs/log` 改读 `JobStore.list/collect`。C 结束时 runtime 与 src 不再有 `engine.job.*` 调用。
- 未知 op 继续返回现有 `queue_unknown_op`（`contracts/source/errors.json`），不新增第二套错误码；它是稳定错误契约，不是兼容分支。
- `callerFromHeaders` 从 `runtime/core/queue/handler.ts` 删除；测试改用 `ctx.caller` 构造。

### D5 取消与 promotion

- `JobStore.cancel(id, caller): Promise<JobRecord>`：先做 owner 校验；已是终态则直接返回（幂等）；否则调用 executor 的 `cancel()`，以 `CANCEL_TIMEOUT_MS = 5000` 作为 watchdog。
- 超时后必须强制 kill tree，并继续等待进程退出；**在 supervisor/executor 确认目标进程树已消失之前，不得写 `canceled` 或 `failed`**。
- 确认消失后：正常取消写 `canceled`；杀进程异常/超时确认写 `failed(job_execution_failed, evidence {reason: 'cancel_timeout'})`。若在 watchdog 后仍无法确认消失，`cancel` 抛结构化 `job_execution_failed`（evidence `cancel_timeout`），job 保持 `running`，不得伪造终态。
- `JobQueue.cancel(id, caller): Promise<CancelResult>` 只负责回执 flags；`CancelResult` 为 `{ job: JobRecord; canceled: boolean; alreadyFinished: boolean }`。
- `JobHandle` 定义在 `runtime/services/jobs/model.ts`：`cancel: () => Promise<void>`；旧 `runtime/core/queue/types.ts` 的 handle 不进入新 queue，4.5 随旧目录删除。
- `finish()` 入口与 `promote().then` 回调都先调 `JobStore.applyTransition`；terminal 时返回 `null`，promote 结果丢弃。这样 `cancel` 赢的 race 不会被覆盖。
- characterization：新增 `tests/unit/js/job-cancel-race.test.ts`，用可控 executor 依次固定“cancel 先到”“promote 先到”“cancel 在 promote 中”三种顺序，改动前后都要跑。

### D6 ProcessSupervisor

接口：

```ts
export interface ProcessSpec {
  command: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs: number
  logCap?: number
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
}
export interface ProcessResult {
  code: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  canceled: boolean
  stdout: string
  stderr: string
  failure: AvailabilityFailure | null
}
export interface ProcessHandle {
  pid: number | null
  done: Promise<ProcessResult>
  cancel: () => Promise<void>
}
export interface ProcessSupervisor {
  start(spec: ProcessSpec): ProcessHandle
  reapOrphans(): Promise<number>
  dispose(): Promise<void>
}
```

`ProcessResult.failure` 使用 `shared/protocol` 的 `AvailabilityFailure`（`runtime-capabilities -> shared/protocol` 已声明）。executor 负责映射：`ProcessResult.code -> JobExecutionResult.exitCode`、`failure -> JobExecutionResult.error`，stdout/stderr/timeout/artifacts 语义不变。

- 迁移清单：`launch/spawn.ts`、`execution/workers/worker-start.ts`、`execution/jobs/start/spawn.ts`、`execution/headless/process.ts`、`vision/python-detect.ts`、`vision/manager.ts`、`display/win-hidden-desktop.ts`、`display/linux-xvfb-virtualgl.ts`、`core/queue/spawn-executor.ts`、`display/install.ts`、`vision/installer.ts`。
- `taskkill`、POSIX 负 pid、`ENOENT/EACCES` 分类都收进 supervisor；Windows 用 `taskkill /PID <pid> /T /F`，POSIX 用 detached group + `process.kill(-pid, 'SIGKILL')`。
- 同步探针明确排除：`blender-detect.ts`、`config/probe.ts`、`catalog/logic.ts`、`core/plan/ext-check.ts`、`core/plan/ext-check-candidates.ts`。它们继续用 `execFileSync`/`spawnSync`，由边界检查列成 exemption。
- 构造：`createProcessSupervisor({ homeDir, logCap })` 返回实例；`runtime/gateway/build.ts` 为每个 App 构造一次，`await reapOrphans()` 后才 listen，并把同一实例注入该 App 的 `AppDeps`、launch/worker/headless、job executors、vision manager/installer、display helpers/installers。生产路径不得再局部 `createProcessSupervisor`（测试替身除外）。不导出全局 singleton，不跨 App 共享。
- 孤儿清理：每个 supervisor 实例维护 `home/state/supervisor/pids/<supervisorId>.json`（pid + startedAt），`supervisorId` 是随机 UUID，不用 gatewayPid；启动时 `reapOrphans()` 只处理本实例文件，退出时删自己的文件。两个 App 同进程/同 home 不共享或互删 pid 表；现有 `killWorkers`/`clearWorkerReaper` 改为调用各自实例，不保留第二份全局 pid 表。
- `dispose()` 标记 closed，取消并等待本实例所有 live handles，删除自己的 pids 文件；幂等。`App.stop` 在 `vision.dispose()` 之后调用 `supervisor.dispose()`，关闭路径不再保留第二套 kill 逻辑。
- 边界检查：3.1 创建 `scripts/check-process-boundary.mjs`，扫描 `runtime/**/*.ts` 的值导入与 `spawn(/execFile(/exec(` 调用；允许 `runtime/capabilities/process-supervisor.ts`，允许 type-only `ChildProcess`，允许 exemption 表里的同步探针。3.5 把它作为 gate 新行 `process-boundary` 插入 `lint` 之后。

### D7 Vision 单所有者、admission 与协议

- 新增 `runtime/vision/service.ts`：`createVisionService({ homeDir, config, store, supervisor })` 构造 manager/installer/dispatch，返回 `VisionService`——它 `extends EngineVisionDeps`（7 个方法）并额外提供 `op/status`，不是只给 `{op,status,dispose}`。`supervisor` 必填，并传给 manager/installer；manager、python-detect、installer 不得自建 supervisor。`runtime/gateway/build.ts` 为每个 App 构造一次；`createApp(deps)` 接收 `vision`；`createEngine({ vision })` 把 service 注入 `EngineSurface.vision`，`assemble.ts` 不再 import `vision/manager/installer/dispatch`。
- `AppDeps` 增加 `vision` 与 `supervisor`；`App.stop` 改为 `Promise<void>`，`stopApp` 依次 `await vision.dispose()`、`await supervisor.dispose()`，再 close 其他资源；`stopApp` 用同一个 promise 做幂等。`gateway.ts` 和 `http/lifecycle.ts` 的 shutdown 都 await 这个 stop。`StartServerOpts` 用 `stop: () => Promise<void>` 取代 `engine` 依赖；`gateway.ts` 传 `() => app.stop()`，lifecycle 不再直接调 `engine.stop()`。
- admission cap：`MAX_PENDING_VISION = 8`，在 `runtime/vision/manager.ts` 的 `request` 入口、`ensureWorker()`/`send()` 之前检查并**预留** admission 槽；槽必须在第一个 await 前占用，并发冷启动也只能放行 cap 个，超限返回 `failure('vision_busy', ...)`。`dispatch` 只做 op 路由，不维护第二份 cap。`vision_busy` 写入 `contracts/source/errors.json`：stage `vision`、HTTP 503、retryable true、fix“等 in-flight 请求结束后重试”；`contracts/source/availability.json` 增加 `vision` stage/budget 并生成投影，但 C 不重建 addon zip。
- 背压：`runtime/vision/manager.ts` 的 `writeFrame` 在 `stdin.write` 返回 false 时 await `drain`（带超时）；超时按 `rpc_unavailable` 处理并重启 worker；`protocol.ts` 只保留编码器职责，不承担 writer。不得无界 buffer。
- 关闭：`service.dispose()` 先 mark closed，把所有 pending 以 `rpc_unavailable`（retryable，evidence `{reason: 'shutdown'}`）拒绝并清空，再走 2 秒优雅关闭 + supervisor kill tree；dispose 本身幂等。
- 协议单一声明：新增 `contracts/source/vision.json`（`version`、`builtinOps`、`visionOps`、`workerBackedOps`），`scripts/gen-vision.mjs` 生成 `runtime/vision/protocol.generated.ts` 与 `runtime/vision/worker/protocol_generated.py`；`protocol.ts`/`protocol.py` 只做 re-export。`scripts/gen.mjs` 增加一次生成，`scripts/checks/contracts.mjs` 的 source 计数从 8 改 9；新增 `tests/contract/vision-protocol.test.ts` 对拍 TS/Python。

### D8 显式 engine context

- 新建 `runtime/core/engine/context.ts`，定义 `EngineContext`：`addon`、`metrics`、`runtime`、`paths`、`config`、`flags`、`kernelBootstrap`、`pySource`、`ledger`、`jobs`、`jobQueue`、`jobStart`、`workers`、`txn`、`preset`、`engineApi`、`dispatch`、`planDispatch`、`perfCall`、`vision`、`headless`、`supervisor`。
- `createEngineContext(input: EngineDepsInput)` 接收 app 注入的 `ledger/jobs/jobQueue/jobStart/supervisor/vision` 及配置；`EngineOptions` 只保留 addon/runtime 兜底，不接受未注册字段（禁止 `[k: string]: unknown`），也不作为这些依赖的载体。`jobQueue`/`jobStart` 必须在构造时注入，禁止创建后给 engine 补字段。`assembleEngine(ctx)` 只调用工厂，不做 `Object.assign`。
- `EngineApiDeps` 的读视图必须覆盖 doctor 的 jobs/runs 展示：`jobs`/`jobSnapshot` 从 `JobStore` 的 snapshot 读，`runs`/`runSnapshot` 从 ledger 读；`doctor.ts` 的 `statusView` 形状不变。不要只给 `get/list` 却删掉 snapshot 函数。
- 13 个写点（5 个 `Object.assign` + 8 个直接赋值）全部消失；不再有 `Record<string, unknown>` 的 `E`，也不再保留任何 `as unknown as`/创建后补字段。`/status.jobs` 必须读构造时注入的同一个 store，不能因 engine 创建后再补 `jobQueue` 而为空。
- characterization：新增 `tests/integration/js/engine-surface.test.ts`，用 fake addon 断言 surface 键、`/status`、`/doctor`、一次 `plan` 调用的形状；改动前后各跑一次。

### D9 route-matrix 拆分

目标文件：

- `tests/integration/js/routes/declaration.test.ts`：29 条路径/method/handler/gate。
- `tests/integration/js/routes/gate.test.ts`：lease/session/caller/CORS。
- `tests/integration/js/routes/success.test.ts`：normal、invalid input、error mapping。
- `tests/integration/js/routes/helpers.ts`：`createApp` + fake engine + fetch 包装。

保留 `A5_MATRIX_OUT` 的 JSON 输出，新增 `tests/fixtures/route-matrix.rows.json` 记录 29×5 行；新测试必须覆盖同一行集合，旧 `route-matrix.test.ts` 在最后一行迁移后删除。断言逐条搬，不放宽；旧的 1,298 行只作为对照，不复制实现。

### D10 Coverage 与文档

- 所有 slice 完成后跑 `npm run test:coverage`，与 `config/coverage-baseline.json` 对比；floor 只能上调，不能因为移动代码下调。若触及模块低于 floor，补测试而不是降门槛。
- 更新 `config/coverage-thresholds.json`/`coverage-baseline.json` 的 `policy` 文本（记录本次实际测量日期与 post-change tree/commit），删除 `owner`/`expires` 字段；任务 commit 只含这两个 JSON，不改测试、不改 addon zip。`repo-gates` delta 已描述该行为。
- 更新 `docs/architecture.md` 的 `3. Backend runtime`（jobs/vision/process 三段）、`MIGRATIONS.md` 的作业 id/队列说明、`docs/planning/refactor-roadmap.md` 的状态表与 active-plan 段，以及 `CHANGELOG.md` 的下一个版本条目。

## Risks / Trade-offs

- **cancel/promote 竞态** → 先写 characterization，再改 `transition`；三种顺序都要固定。若测试无法稳定复现旧行为，允许用可控 executor 的延迟注入，不引入 sleep。
- **store 迁移丢历史** → 导入幂等 + 标记文件；导入失败只读告警，不阻塞启动；旧 `jobs/index.jsonl` 永不改写。
- **11 个 spawn 点迁移面广** → 按 launch/worker/jobs、vision、display、installers 四组提交；每组单独 gate；supervisor 的 fake spawn 单测先绿。
- **vision stop 变 async** → `App.stop` 改 Promise 会波及 `gateway.ts`/`lifecycle.ts`/tests；用一次性 promise 保证幂等，shutdown 设 5 秒上限后强制退出。
- **E 重构看似机械但跨文件** → 先做 `engine-surface` characterization，再逐个工厂收窄 deps；typecheck 是主要护栏。
- **route-matrix 拆分丢行** → 行集合落 JSON fixture，新旧行数必须相等；旧文件删除前跑一次全量 integration。
- **job gate 行为变化** → 明确 job 是 caller-only + ownership，不要求 session lease；用 `blender_run` 的四种 action 做回归，避免把 headless job 误判成需要 GUI 会话。
- **coverage 可能下降** → 先测后调；只补测试，不降 floor；若确实因删除旧代码导致分母变化，在 policy 文本记录并只调整对应模块的 floor。

## Migration Plan

1. **S0 表征**：cancel/promote、restore、`/job` 四种 action、engine surface、29×5 矩阵快照。只加测试，不改生产代码。
2. **S1 jobs model/store**：`services/jobs/model.ts` + `store.ts` + 单测；旧 store 保留，flag 控制。
3. **S2 supervisor**：`capabilities/process-supervisor.ts` + 边界检查 + 分组迁移；每组合并前 gate 绿。
4. **S3 jobs queue/executors + HTTP**：`queue.ts`/`cache.ts`/`executors` 接 supervisor；`/job` 单表面；删除旧 queue/execution 路径与 `callerFromHeaders`。
5. **S4 vision**：service 上移、`App.stop` async、cap/`vision_busy`、协议生成。
6. **S5 engine context**：替换 `E`，删除 casts 与 `Object.assign`。
7. **S6 route-matrix 拆分**：新文件覆盖 29×5，删旧文件。
8. **S7 清理**：coverage 重测、文档、roadmap、全量 gate；删除 flag 与旧路径残留。

每步都是独立 commit；S1/S3 的 store 切换可用 `DSH_JOBS_STORE` 回退，其余按 slice revert。公开 API/计数不变。

## Open Questions

无。所有会改变 spec、方案或任务拆分的决策都已在上面的 D1-D10 定下；剩余只是实现顺序和命名。
