# Tasks

## 1. 基线与表征（不改生产代码）

- [x] 1.1 固定 cancel/promote 竞态：新增 `tests/unit/js/job-cancel-race.test.ts`，用可控 executor 依次覆盖 cancel 先到、promote 先到、cancel 在 promote 中三种顺序；当前代码的已知缺陷用 `it.fails` 固定，2.4 完成后改为 `it`。
  Scope: `tests/unit/js/job-cancel-race.test.ts`
  Out: 不改 `runtime/core/queue/*`
  Verify: `node scripts/test.mjs unit -- tests/unit/js/job-cancel-race.test.ts` 退出 0，且 3 个场景都被执行。

- [x] 1.2 固定重启恢复：新增 `tests/unit/js/job-restore.test.ts`，断言 queued 保留、assigned/running 变 `gateway_restart`、pid/slot/tempDir 清空、快照重写一次。该文件必须存在于 HEAD；若 4.5 迁移删除旧实现，先在 4.5 补等价的 JobStore restore 测试并同步本任务 Scope/Verify，不能只保留勾选。
  Scope: `tests/unit/js/job-restore.test.ts`
  Out: 不改 restore 实现
  Verify: `node scripts/test.mjs unit -- tests/unit/js/job-restore.test.ts` 退出 0，且测试文件存在。

- [x] 1.3 固定 `/job` 两条旧路径：新增 `tests/integration/js/job-surface.test.ts`，覆盖 `surface: 'queue'` 与 `engine.job.*` 的 start/status/cancel/list/wait，记录当前回执形状。
  Scope: `tests/integration/js/job-surface.test.ts`
  Out: 不改路由
  Verify: `node scripts/test.mjs integration -- tests/integration/js/job-surface.test.ts` 退出 0。

- [x] 1.4 固定 engine surface：新增 `tests/integration/js/engine-surface.test.ts`，用 fake addon 断言 surface 键、`/status`、`/doctor`、一次 plan 调用的形状。
  Scope: `tests/integration/js/engine-surface.test.ts`
  Out: 不改 `runtime/core/engine/*`
  Verify: `node scripts/test.mjs integration -- tests/integration/js/engine-surface.test.ts` 退出 0。

- [x] 1.5 保存 29×5 行基线：用 `A5_MATRIX_OUT` 跑旧矩阵，产出 `tests/fixtures/route-matrix.rows.json`，并确认行数为 145。
  Scope: `tests/fixtures/route-matrix.rows.json`
  Out: 不改矩阵测试；不新增快照脚本
  Verify（在仓库根目录按当前平台二选一）:
  - POSIX: `A5_MATRIX_OUT=tests/fixtures/route-matrix.rows.json node scripts/test.mjs integration -- tests/integration/js/route-matrix.test.ts`
  - PowerShell: `$env:A5_MATRIX_OUT='tests/fixtures/route-matrix.rows.json'; node scripts/test.mjs integration -- tests/integration/js/route-matrix.test.ts; Remove-Item Env:A5_MATRIX_OUT`
  然后 `node -e "const r=require('./tests/fixtures/route-matrix.rows.json'); console.log(Array.isArray(r)?r.length:r.rows.length)"` 输出 145。

## 2. JobModel 与 JobStore

- [x] 2.1 新建 `runtime/services/jobs/model.ts`：拥有 `JobState`、`JobRecord`、`JobEvent`、`JobHandle`、`JobExecutionResult`（从 `runtime/core/queue/types.ts` 迁入，字段形状不变），transition table、纯函数 `transition(record,to,meta,ctx)`（合法返回 `{record,event}`，非法返回 `null`；`ctx.restore` 仅用于启动恢复并清 `slot/pid/tempDir`）、event 形状；不另设 `restoreTransition()`。在 `eslint.config.mjs` 注册 `runtime-services`/`runtime-capabilities` element 和 `runtime-services -> runtime-core, runtime-execution, runtime-capabilities` 边；新增 `tests/unit/js/jobs-model.test.ts` 覆盖全部合法边、非法边、终态吸收、restore 例外。
  Scope: `runtime/services/jobs/model.ts`、`eslint.config.mjs`、`tests/unit/js/jobs-model.test.ts`
  Out: 不接 store/queue/http
  Verify: `node scripts/test.mjs unit -- tests/unit/js/jobs-model.test.ts` 退出 0。

- [x] 2.2 新建 `runtime/services/jobs/store.ts`：实现 D3 的 `JobStore` 公开接口（`newId/load/get/list/collect/snapshot/put/update/applyTransition/cancel/close`；`put` 仅 load/import 新 id，`update` 只改非状态字段，状态只走 `applyTransition`；`cancel` 的终态/竞态语义由 2.4 完成）、单写者、`queue.json` 原子快照、`events.jsonl` 每行 `{jobId,event}` 且超过 8 MiB 轮转为 `.1`、200 条保留（只淘汰最老 terminal，active 永不淘汰）、50 events/job、64 KiB 日志、`job-<uuid>` 分配；把 `defaultQueueFile()`/`migrateLegacyQueueState()` 的路径逻辑迁入新 store（不 import 将被 4.5 删除的 `runtime/core/queue/store.ts`），保留 `legacyWorkDirs()` 复制和 `DSH_QUEUE_STATE` override；旧 `queue.json` 无 `schema: 2` 时按旧 `sanitizeRow` 导入、写新 schema、创建 `home/queue/.legacy-queue-v1`；一次性导入 `home/jobs/index.jsonl` 并创建 `.legacy-import-v1`。新增 `tests/unit/js/jobs-store.test.ts`（临时 home，覆盖原子写、损坏隔离、`update` 改 state 被拒绝、`put` 覆盖已有 id 被拒绝、200 条淘汰且 active 保留、8 MiB events 轮转、日志 cap、旧 queue/ledger 幂等导入、`DSH_QUEUE_STATE` 生效）。
  Scope: `runtime/services/jobs/store.ts`、`tests/unit/js/jobs-store.test.ts`
  Out: 不接 HTTP/queue
  Verify: `node scripts/test.mjs unit -- tests/unit/js/jobs-store.test.ts` 退出 0。

- [x] 2.3 新建 `runtime/services/jobs/queue.ts`、`cache.ts` 与 `index.ts`：从 `runtime/core/queue/manager.ts` 与 `render-cache*.ts` 迁移容量 64/1/2、ownerQuota 8、priority/FIFO、`list` 的 `state/kind/owner`（owner 为 `dshSessionId`）、render cache plan/hit/promote；`index.ts` 只 re-export model/store/queue/cache 的公开接口，作为 coverage/package 入口；新增 `tests/unit/js/jobs-queue.test.ts` 与 `jobs-cache.test.ts`。
  Scope: `runtime/services/jobs/queue.ts`、`runtime/services/jobs/cache.ts`、`runtime/services/jobs/index.ts`、`tests/unit/js/jobs-queue.test.ts`、`tests/unit/js/jobs-cache.test.ts`
  Out: 不删旧 queue，不接路由
  Verify: `node scripts/test.mjs unit -- tests/unit/js/jobs-queue.test.ts` 退出 0；`node scripts/test.mjs unit -- tests/unit/js/jobs-cache.test.ts` 退出 0；容量/配额/FIFO 断言与旧 `job-queue.test.ts` 等价；`npm run typecheck` 退出 0。

- [x] 2.4 完善 `JobStore.cancel` 并实现 `JobQueue.cancel`/cancel-promotion 终态：`JobHandle`（`runtime/services/jobs/model.ts`）的 `cancel: () => Promise<void>`、`JobStore.cancel`/`JobQueue.cancel`、`CANCEL_TIMEOUT_MS=5000`；queued/assigned 无 handle 直接 canceled；running 先调 `handle.cancel()`，确认进程树消失后才写 `canceled`；超时强制 kill tree 并继续等待，确认消失但杀异常写 `failed(job_execution_failed, evidence cancel_timeout)`；仍无法确认消失则抛 `job_execution_failed`，job 保持 `running`，不得伪造终态；`finish`/`promote` 先 `JobStore.applyTransition`，返回 `null` 时丢弃 late result；把 `job-cancel-race.test.ts` 改为导入新 queue，去掉 `it.fails`，增加 queued/assigned/timeout/无法确认场景。
  Scope: `runtime/services/jobs/model.ts`、`runtime/services/jobs/store.ts`、`runtime/services/jobs/queue.ts`、`tests/unit/js/job-cancel-race.test.ts`
  Out: 不改旧 `runtime/core/queue/*`；旧路径由 4.5 删除
  Verify: `node scripts/test.mjs unit -- tests/unit/js/job-cancel-race.test.ts` 退出 0；7 个场景执行；`rg "it.fails" tests/unit/js/job-cancel-race.test.ts` 无结果；`npm run typecheck` 退出 0。

## 3. ProcessSupervisor

- [x] 3.1 新建 `runtime/capabilities/process-supervisor.ts`：`createProcessSupervisor({ homeDir, logCap })`、`ProcessSpec`/`ProcessResult`/`ProcessHandle`/`ProcessSupervisor`/`dispose()`、preflight、timeout、64 KiB 日志环、Windows `taskkill /PID <pid> /T /F`、POSIX 负 pid、`ENOENT/EACCES` 分类、`reapOrphans()` 与 `home/state/supervisor/pids/<supervisorId>.json`；同时创建 `scripts/check-process-boundary.mjs`（`--report`/`--blocking`）与 `tests/unit/js/contract/process-boundary.test.ts`，作为 3.2–3.4 的验收入口（gate 行在 3.5 接入）；在 `eslint.config.mjs` 补齐 `runtime-core|runtime-vision|runtime-display|runtime-launch|runtime-execution|runtime-gateway -> runtime-capabilities` 边；新增 `tests/unit/js/process-supervisor.test.ts`（fake spawn 覆盖成功/超时/ENOENT/取消/孤儿/dispose，以及两个 supervisor 的 pid 表隔离）。
  Scope: `runtime/capabilities/process-supervisor.ts`、`scripts/check-process-boundary.mjs`、`tests/unit/js/contract/process-boundary.test.ts`、`eslint.config.mjs`、`tests/unit/js/process-supervisor.test.ts`
  Out: 不迁移调用点，不接 gate 行
  Verify: `node scripts/test.mjs unit -- tests/unit/js/process-supervisor.test.ts` 退出 0；`node scripts/check-process-boundary.mjs --report` 退出 0（此时只报告未迁移项，不阻塞）。

- [x] 3.2 迁移 launch/worker/jobs/headless 四个启动点：`runtime/launch/spawn.ts`、`runtime/execution/workers/worker-start.ts`、`runtime/execution/jobs/start/spawn.ts`、`runtime/execution/headless/process.ts` 改为 supervisor；生产路径接收 App 注入实例，不得保留 createProcessSupervisor fallback；保留现有 timeout/日志/取消语义。
  Scope: 上述四个文件 + 相关现有测试
  Out: 不改 vision/display/installer
  Verify: `node scripts/test.mjs unit` 与 `node scripts/test.mjs integration` 退出 0；`node scripts/check-process-boundary.mjs --report` 只剩 vision/display/installer 条目；`rg "createProcessSupervisor" runtime/launch runtime/execution/workers runtime/execution/headless` 无结果（测试替身除外）。

- [x] 3.3 迁移 vision 与 display 四个启动点：`runtime/vision/python-detect.ts`、`runtime/vision/manager.ts`、`runtime/display/win-hidden-desktop.ts`、`runtime/display/linux-xvfb-virtualgl.ts`；`taskkill` 调用改走 supervisor 的 kill tree。生产调用必须接收 App 注入的 supervisor，模块内不得再 createProcessSupervisor（测试替身除外）。
  Scope: 上述四个文件 + 相关现有测试
  Out: 不改 installer
  Verify: `node scripts/test.mjs unit` 退出 0；`node scripts/test.mjs integration` 退出 0；`node scripts/check-process-boundary.mjs --report` 只剩 installer 与 queue executor；`rg "createProcessSupervisor" runtime/vision runtime/display` 无结果（测试替身除外）。

- [x] 3.4 迁移 queue executor 与两个 installer：`runtime/core/queue/spawn-executor.ts`、`runtime/display/install.ts`、`runtime/vision/installer.ts`；installer 使用 30 分钟级 timeout，日志环保持有界。生产调用必须接收 App 注入的 supervisor，不得在安装函数内新建实例。
  Scope: 上述三个文件 + 相关现有测试
  Out: 不改 job 业务逻辑
  Verify: `node scripts/test.mjs unit` 退出 0；`node scripts/check-process-boundary.mjs --report` 输出 0 个未迁移条目；`rg "createProcessSupervisor" runtime/display runtime/vision/installer.ts` 无结果（测试替身除外）。

- [x] 3.5 接入边界 gate 与 services ESLint 边：3.1 创建的 `scripts/check-process-boundary.mjs` 已存在（允许 supervisor、type-only `ChildProcess`、5 个同步探针 exemption）；在 `scripts/gate.mjs` 增加 `process-boundary` 行，并在此任务完成 3.2–3.4 后确认 `--blocking` 为 0；在 `eslint.config.mjs` 补齐 `runtime-http -> runtime-services`、`runtime-gateway -> runtime-services` 边（element 与 capabilities 边已由 2.1/3.1 注册）。
  Scope: `scripts/gate.mjs`、`eslint.config.mjs`
  Out: 不改 runtime 调用点，不重建边界脚本
  Verify: `node scripts/check-process-boundary.mjs --blocking` 退出 0；`npm run gate -- --only process-boundary,lint` 退出 0。

- [x] 3.6 接入每 App 的 supervisor 与孤儿清理：`runtime/gateway/build.ts` 为每个 App 构造一个 `ProcessSupervisor`，启动时调用该实例的 `reapOrphans()`，并把实例放进该 App 的 `AppDeps`（`App.stop` 的 `dispose()` 接线在 5.1）；同一实例还要注入 job executor/vision/display/installer，生产路径不得再 createProcessSupervisor；`await reapOrphans()` 必须在 listen 前完成。新增测试断言两个 App 的 pid 表互不清理、`dispose()` 后删除自己的条目。
  Scope: `runtime/gateway/build.ts`、`runtime/app.ts`、`tests/integration/js/process-orphans.test.ts`
  Out: 不改 worker reaper 的公开 API，不改 App.stop 顺序（5.1）
  Verify: `node scripts/test.mjs integration -- tests/integration/js/process-orphans.test.ts` 退出 0；`rg "createProcessSupervisor" runtime` 只命中 supervisor 定义与 build（测试替身除外）；`reapOrphans()` 在 listen 前 await。

## 4. JobQueue、executors、HTTP 与旧路径删除

- [x] 4.1 新建 `runtime/services/jobs/executors/render.ts` 与 `headless.ts`：render 用 supervisor 启动 Blender，headless 同步/异步共用同一 executor，映射 `ProcessResult.code -> JobExecutionResult.exitCode`、`failure -> error`，保留 exit/timeout/log/artifact 语义；executor 接收 App supervisor，start 内不得再 createProcessSupervisor；新增 `tests/unit/js/jobs-executors.test.ts`。
  Scope: `runtime/services/jobs/executors/*`、`tests/unit/js/jobs-executors.test.ts`
  Out: 不接 HTTP
  Verify: `node scripts/test.mjs unit -- tests/unit/js/jobs-executors.test.ts` 退出 0；`rg "createProcessSupervisor" runtime/services/jobs/executors` 无结果；executor 的 supervisor 与 App 实例相同。

- [x] 4.2 接线新 store：`runtime/gateway/build.ts` 与 `runtime/app.ts` 构造 `JobStore`/`JobQueue`，加 `DSH_JOBS_STORE=legacy|next` 开关；新增 `tests/integration/js/jobs-store-wiring.test.ts` 断言两个 App 实例互不共享 store。
  Scope: `runtime/gateway/build.ts`、`runtime/app.ts`、`tests/integration/js/jobs-store-wiring.test.ts`
  Out: 不切路由
  Verify: `node scripts/test.mjs integration -- tests/integration/js/jobs-store-wiring.test.ts` 退出 0；两种 flag 下 `/job` 都能 start/status。

- [x] 4.3 单 `/job` 表面与 canonical ops：新建 `runtime/services/jobs/surface.ts` 的 `JobSurface`，实现 `start/status/wait/collect/cancel/list/perf`；`runtime/http/routes/job.ts` 只留一个 handler，**输入层先归一化 `submit→start`、`kill→cancel`，再进入 op-policy/gate**，回执 `op` 回显输入 op，`surface` 忽略；删除 `surface` 分支与 `engine.job.*` 路由调用；`runtime/http/middleware.ts` 删除 `surface` 特判，`job` gate 统一为 caller-only + ownership；`contracts/source/op-policy.json` 的 `job.readOnlyOps` 改为 `status/collect/list/wait/perf`；`runtime/core/queue/handler.ts` 删除 `callerFromHeaders`；新增 `tests/integration/js/job-surface-next.test.ts`。
  Scope: `runtime/services/jobs/surface.ts`、`runtime/http/routes/job.ts`、`runtime/http/middleware.ts`、`contracts/source/op-policy.json`、`runtime/core/queue/handler.ts`、`tests/integration/js/job-surface-next.test.ts`
  Out: 不改 `src/tools/run/execute.ts`（E 删除 `surface` 与 `submit`/`kill` 别名）
  Verify: `node scripts/test.mjs integration -- tests/integration/js/job-surface-next.test.ts` 退出 0；测试覆盖 `start`/`submit`、`cancel`/`kill`、`list` 的 `state/kind/owner` 过滤和未知 op 的 `queue_unknown_op`。

- [x] 4.4 ledger 只读 adapter 与旧行导入：`runtime/execution/ledger/*` 缩成 store 视图，`home/jobs/index.jsonl` 只读；导入前对旧 `running` 行用 `reconcileLedger` 证据判定，不能证明存活的标 `failed(gateway_restart)`，能证明的保留只读；导入行保留原 id 及 owner/logs/artifacts 映射，且全部只读。新增 `tests/integration/js/jobs-legacy-import.test.ts` 断言旧 `run-` id 可 status/collect、重复启动不重复导入、ledger 文件不被写。
  Scope: `runtime/execution/ledger/*`、`runtime/services/jobs/store.ts`、`tests/integration/js/jobs-legacy-import.test.ts`
  Out: 不改 headless 业务
  Verify: `node scripts/test.mjs integration -- tests/integration/js/jobs-legacy-import.test.ts` 退出 0；旧 running 无证据为 `failed(gateway_restart)`，有存活证据保持 `running` 且只读。

- [x] 4.5 删除旧 owner：删除 `runtime/core/queue/*`、`runtime/execution/jobs/*`、`runtime/execution/headless/run-state.ts` 的 jobs/runs 写路径，更新所有 import；同步 headless 必须写入 JobStore，不再写 `runs` map，也不生成新的 `run-` id（只导入旧 `run-`）；确认 `rg "runtime/core/queue|execution/jobs|callerFromHeaders" runtime src tests` 无残留，且 `rg "runtime/core/queue/types" runtime/services` 无结果。
  Scope: `runtime/core/queue/*`、`runtime/execution/jobs/*`、`runtime/execution/headless/*`、相关测试
  Out: 不删 `runtime/execution/headless` 的同步执行能力
  Verify: `npm run typecheck` 与 `npm run gate -- --only typecheck,lint,structure` 退出 0；`rg "runs\.(set|delete)|'run-'" runtime/execution/headless` 无结果；同步 headless 的 id 能通过 `/job status` 与 `collect` 查到。

- [x] 4.6 删除 `DSH_JOBS_STORE` flag 与旧路径残留，更新 `docs/architecture.md` 的 jobs 段与 `MIGRATIONS.md` 的作业 id/队列说明。
  Scope: `runtime/gateway/build.ts`、`runtime/services/jobs/*`、`docs/architecture.md`、`MIGRATIONS.md`
  Out: 不改 vision/host
  Verify: `rg "DSH_JOBS_STORE" runtime src tests docs` 无结果；`node scripts/check-doc-paths.mjs --enforce` 退出 0。

## 5. Vision 单所有者、admission 与协议

- [x] 5.1 新建 `runtime/vision/service.ts` 并在 `runtime/gateway/build.ts` 构造：`createVisionService({ homeDir, config, store, supervisor })` 返回 `VisionService extends EngineVisionDeps`（7 个方法）并额外提供 `op/status`；`supervisor` 必填并传给 manager/installer，manager、python-detect、installer 不再自建 supervisor（迁移在 3.3/3.4）；`runtime/app.ts` 的 `AppDeps` 接收 service，`App.stop` 改为 `Promise<void>`，依次 `await vision.dispose()`、`await supervisor.dispose()`；`runtime/core/engine/assemble.ts` 删除 vision 构造/释放，`engine-api/host.ts` 删除 dispose；新增 `tests/integration/js/vision-lifecycle.test.ts` 断言只 dispose 一次。
  Scope: `runtime/vision/service.ts`、`runtime/gateway/build.ts`、`runtime/app.ts`、`runtime/core/engine/assemble.ts`、`runtime/core/engine-api/host.ts`、`tests/integration/js/vision-lifecycle.test.ts`
  Out: 不改 vision 算法
  Verify: `node scripts/test.mjs integration -- tests/integration/js/vision-lifecycle.test.ts` 退出 0；destroy 计数为 1；`rg "createProcessSupervisor" runtime/vision` 无结果；service 使用注入的 supervisor。

- [x] 5.2 传播 async stop：`runtime/http/lifecycle.ts` 的 `StartServerOpts` 用 `stop: () => Promise<void>` 取代 `engine` 依赖，`runtime/gateway.ts` 传 `() => app.stop()`；lifecycle 不再直接调 `engine.stop()`，shutdown await `stop()` 并设 5 秒上限后退出；新增 `tests/integration/js/vision-shutdown.test.ts` 断言在途请求得到终态失败。
  Scope: `runtime/gateway.ts`、`runtime/http/lifecycle.ts`、`tests/integration/js/vision-shutdown.test.ts`
  Out: 不改 HTTP 路由
  Verify: `node scripts/test.mjs integration -- tests/integration/js/vision-shutdown.test.ts` 退出 0；进程退出码为 0 且无悬挂 worker。

- [x] 5.3 admission cap：在 `runtime/vision/manager.ts` 的 `request` 入口、`ensureWorker()`/`send()` 之前检查 `MAX_PENDING_VISION = 8`，且必须在第一个 await 前预留 admission 槽（并发冷启动也只能放行 cap 个）；`dispatch` 只做 op 路由；`contracts/source/errors.json` 增加 `vision_busy`（stage `vision`、HTTP 503、retryable true）；`contracts/source/availability.json` 增加 `vision` stage/budget 并生成 TS/Python 投影（不重建 addon zip，package 留给 alpha-2e）；新增 `tests/unit/js/vision-admission.test.ts` 断言 cap 前不写 stdin、并发冷启动不超限、drain 后重试成功。
  Scope: `runtime/vision/manager.ts`、`contracts/source/errors.json`、`contracts/source/availability.json`、`scripts/gen-availability.mjs`、`shared/protocol/availability.generated.ts`、`shared/protocol/failure-codes.generated.ts`、`blender/addon/dsh_blender_bridge/availability_schema.py`、`tests/unit/js/vision-admission.test.ts`、`tests/unit/python/test_availability_contract.py`
  Out: 不改 worker 算法；不重建或提交 `blender/addon/dsh_blender_bridge.zip`（package 留给 alpha-2e）
  Verify: `node scripts/test.mjs unit -- tests/unit/js/vision-admission.test.ts` 退出 0；`npm run build` 后生成失败码表包含 `vision_busy`。

- [x] 5.4 背压与关闭：`runtime/vision/manager.ts` 的 `writeFrame` 在 `stdin.write` 返回 false 时 await `drain`（带超时）；`service.dispose()` 拒绝全部 pending（`rpc_unavailable`，evidence `{reason:'shutdown'}`）后 supervisor kill tree；`protocol.ts` 只保留编码器；新增 `tests/unit/js/vision-writer.test.ts`。
  Scope: `runtime/vision/manager.ts`、`runtime/vision/service.ts`、`runtime/vision/protocol.ts`、`tests/unit/js/vision-writer.test.ts`
  Out: 不改 manager 的 DNN 状态机
  Verify: `node scripts/test.mjs unit -- tests/unit/js/vision-writer.test.ts` 退出 0。

- [x] 5.5 协议单一声明：新增 `contracts/source/vision.json`（version/builtinOps/visionOps/workerBackedOps），新增 `scripts/gen-vision.mjs` 生成 `runtime/vision/protocol.generated.ts` 与 `runtime/vision/worker/protocol_generated.py`，`scripts/gen.mjs` 串联，`scripts/checks/contracts.mjs` 的 source 计数改为 9；新增 `tests/contract/vision-protocol.test.ts` 对拍 TS/Python。
  Scope: `contracts/source/vision.json`、`scripts/gen-vision.mjs`、`scripts/gen.mjs`、`scripts/checks/contracts.mjs`、`runtime/vision/protocol.generated.ts`、`runtime/vision/worker/protocol_generated.py`、`tests/contract/vision-protocol.test.ts`
  Out: 不改 worker op 实现
  Verify: `npm run build` 退出 0；`node scripts/test.mjs contract -- tests/contract/vision-protocol.test.ts` 退出 0。

- [x] 5.6 删除手写副本：`runtime/vision/protocol.ts` 与 `runtime/vision/worker/protocol.py` 只 re-export generated 常量，`dispatch.ts`/`manager.ts` 使用 generated op 集合；确认 `rg "PROTOCOL_VERSION = 1" runtime/vision` 只剩 generated 文件。
  Scope: `runtime/vision/protocol.ts`、`runtime/vision/worker/protocol.py`、`runtime/vision/dispatch.ts`、`runtime/vision/manager.ts`
  Out: 不改 vision 行为
  Verify: `npm run typecheck` 与 `npm run test:extension-unit` 退出 0。

## 6. 显式 engine context

- [x] 6.1 新建 `runtime/core/engine/context.ts`：定义 `EngineContext` 与 `createEngineContext(input: EngineDepsInput)`；`EngineDepsInput` 接收 app 注入的 ledger/jobs/jobQueue/supervisor/vision/jobStart 与配置，`EngineOptions` 只保留 addon/runtime 兜底；字段覆盖 addon/metrics/runtime/paths/config/flags/kernelBootstrap/pySource/ledger/jobs/workers/txn/preset/engineApi/dispatch/planDispatch/perfCall/vision/headless/supervisor/jobStart；依赖字段必须有具体类型，禁止 `unknown` 或 `[k: string]: unknown` 作为注入面。
  Scope: `runtime/core/engine/context.ts`、`runtime/core/engine/index.ts`、`tests/unit/js/engine-context.test.ts`
  Out: 不改工厂行为；不得把 supervisor/vision 的构造留在 engine 内
  Verify: `npm run typecheck` 退出 0；`rg "unknown" runtime/core/engine/context.ts` 无结果；未注入 supervisor/vision 时构造失败而不是静默新建。

- [x] 6.2 重写 `runtime/core/engine/assemble.ts`：删除 `E: Record<string, unknown>`、5 个 `Object.assign`、8 个直接赋值、全部 `as unknown as`，工厂改为具名 deps；`runtime/core/engine/index.ts` 直接构造 `EngineContext`；`runtime/gateway/build.ts` 在构造 engine 前注入同一个 `jobQueue`/`jobStart`，删除 `engine as unknown as { jobQueue }` 的创建后补字段；`runtime/core/engine-api/{index,doctor}.ts` 的 `EngineApiDeps` 改为 store/ledger 读视图，`/status.jobs` 必须返回已提交 job；`doctor.ts` 同步迁移。
  Scope: `runtime/core/engine/assemble.ts`、`runtime/core/engine/index.ts`、`runtime/core/engine-api/index.ts`、`runtime/core/engine-api/doctor.ts`、`runtime/gateway/build.ts`、`tests/integration/js/engine-surface.test.ts`、相关工厂 deps 类型
  Out: 不改路由/HTTP 行为
  Verify: `rg "as unknown as|Object.assign|engine as unknown" runtime/core/engine runtime/gateway/build.ts` 无结果；`npm run typecheck` 退出 0；`node scripts/test.mjs integration -- tests/integration/js/engine-surface.test.ts` 退出 0；`/status.jobs` 至少包含一个已提交 job。

- [x] 6.3 更新 `docs/architecture.md` 的 engine 装配段与 `docs/planning/refactor-roadmap.md` 的 C 状态，说明 `E`/`as unknown as` 已删除、jobQueue/jobStart 在构造时注入、工厂接收显式 deps。
  Scope: `docs/architecture.md`、`docs/planning/refactor-roadmap.md`
  Out: 不改其他文档
  Verify: `node scripts/check-doc-paths.mjs --enforce` 退出 0。

- [x] 6.4 删除 `EngineSurface.job`：删除 `runtime/core/engine/index.ts` 的 `JobView`/`job` 字段与 `runtime/core/engine/assemble.ts` 的装配；给 `HostRoutesDeps` 注入同一个 `JobStore`（`runtime/gateway/build.ts` 传入），`runtime/http/host/routes.ts` 与 `scene-items.ts` 改读 `JobStore.list/collect`；更新 `tests/unit/js/engine-surface.test.ts`，并删除/改写 `tests/integration/js/job-surface.test.ts` 里对 `engine.job.*` 的表征。
  Scope: `runtime/core/engine/index.ts`、`runtime/core/engine/assemble.ts`、`runtime/http/host/index.ts`、`runtime/http/host/routes.ts`、`runtime/http/host/scene-items.ts`、`runtime/gateway/build.ts`、`tests/unit/js/engine-surface.test.ts`、`tests/integration/js/job-surface.test.ts`
  Out: 不改 `/job` 路由行为，不新增第二个 store
  Verify: `rg "JobView|engine\.job\." runtime src` 无结果；`node scripts/test.mjs unit -- tests/unit/js/engine-surface.test.ts` 退出 0；`node scripts/test.mjs integration -- tests/integration/js/route-matrix.test.ts` 退出 0。

## 7. route-matrix 拆分

- [x] 7.1 新增 `tests/integration/js/routes/helpers.ts` 与 `declaration.test.ts`：覆盖 `CONTRACT_PATHS` 的 29 条路径、method、handler、gate；用 `tests/fixtures/route-matrix.rows.json` 做行集合对照。
  Scope: `tests/integration/js/routes/helpers.ts`、`tests/integration/js/routes/declaration.test.ts`
  Out: 不删旧矩阵
  Verify: `node scripts/test.mjs integration -- tests/integration/js/routes/declaration.test.ts` 退出 0，声明行数 29。

- [x] 7.2 新增 `gate.test.ts`（lease/session/caller/CORS）与 `success.test.ts`（normal/invalid input/error mapping），覆盖 success 87 + gate 58 = 145 行；declaration 的 29 条 metadata 另算，不再写 116。每行的断言从旧文件逐条搬，不放宽。
  Scope: `tests/integration/js/routes/gate.test.ts`、`tests/integration/js/routes/success.test.ts`
  Out: 不删旧矩阵
  Verify: `node scripts/test.mjs integration -- tests/integration/js/routes` 退出 0；行集合与 fixture 的 145 行完全一致。

- [x] 7.3 删除 `tests/integration/js/route-matrix.test.ts`，更新 `tests/README.md` 的 integration 说明与 `tests/expected-fail.json`（如新增规则命中，按 `test-layers --write` 归属，不手工加豁免）。
  Scope: `tests/integration/js/route-matrix.test.ts`、`tests/README.md`、`tests/expected-fail.json`
  Out: 不改生产代码
  Verify: `node scripts/test.mjs integration` 退出 0；`node scripts/checks/test-layers.mjs --check` 退出 0；`npm run gate -- --only integration` 退出 0。

## 8. Coverage、文档与最终 gate

- [x] 8.1 重测 coverage：执行 `npm run test:coverage`，与 `config/coverage-baseline.json` 对比；floor 只上调，不因移动代码下调；把 `coverage-thresholds.executionModules` 与 baseline 旧 key（`runtime/execution/jobs/index.ts`、`runtime/execution/jobs.ts`）迁到 `runtime/services/jobs/index.ts`；更新 `policy` 文本，记录**本次实际测量日期与 post-change tree/commit**，删除 `owner`/`expires`。本任务只改两个 coverage JSON，不改测试、不改 addon/package。
  Scope: `config/coverage-thresholds.json`、`config/coverage-baseline.json`
  Out: 不降门槛、不删测试
  Verify: 两个 JSON 的 `baselineCommit`/`commit`、`baselineDate`/`date` 一致；都不含 `owner`/`expires`；policy 文本含本次测量日期与 tree/commit；本任务 commit 的 changed paths 只有这两个 JSON。

- [x] 8.2 更新文档：`docs/architecture.md` 增加 jobs/process/vision 三段并说明 `/job` 单表面；`MIGRATIONS.md` 记录旧 `run-` id、旧 `queue.json` schema v1 导入与新 `job-` id；`docs/planning/refactor-roadmap.md` 更新 B archived、C active、状态表与 active-plan 段；`CHANGELOG.md` 在下一个版本标题下记录 job id/queue、supervisor、vision 生命周期的变更。
  Scope: `docs/architecture.md`、`MIGRATIONS.md`、`docs/planning/refactor-roadmap.md`、`CHANGELOG.md`
  Out: 不改 README/操作教程
  Verify: `node scripts/check-doc-paths.mjs --enforce` 退出 0；architecture/MIGRATIONS/roadmap 不再出现“B 是 active change”的过期表述；`CHANGELOG.md` 下一个版本标题下出现 job id/queue、supervisor、vision 生命周期条目。

- [x] 8.3 coverage 收口：补 worker facade 与 router 错误分支测试；修 `coverage-policy.test.ts` 的旧 floors 与 move manifest 断言；重测 coverage，更新 `coverage-thresholds.json` 与 `coverage-baseline.json`。
  Scope: `config/coverage-thresholds.json`、`config/coverage-baseline.json`、`tests/unit/js/execution-workers-api.test.ts`、`tests/contract/route-gate.test.ts`、`tests/unit/js/contract/coverage-policy.test.ts`
  Out: 不降 floor；不改 `config/coverage-move-manifest.json` 的 `generatedFrom`；不改 addon/package；若测试暴露生产缺陷，停止并报告，另开任务
  Verify: `node scripts/test.mjs unit -- tests/unit/js/execution-workers-api.test.ts` 退出 0；`node scripts/test.mjs contract -- tests/contract/route-gate.test.ts` 退出 0；`node scripts/test.mjs contract -- tests/unit/js/contract/coverage-policy.test.ts` 退出 0；随后本地依次运行 `npm run test:coverage`、`.venv\Scripts\python.exe -m pytest tests/unit/python tests/integration/python --cov=blender/addon --cov-branch --cov-report=json:coverage/python-coverage.json`、`node scripts/coverage-diff.mjs`，三者都退出 0；`npm run gate -- --only lint` 退出 0。CI coverage-gate 属于 8.4，不作为本任务验收。

- [x] 8.4 最终验证（8.3 完成后）：确认所有重新打开的 task 已按各自 Scope/Verify 完成；删除 `DSH_JOBS_STORE` flag 和旧路径残留，保留 E-owned `submit`/`kill` 输入别名；清理 `tests/contract/route-gate.test.ts` 的 `void wait` 死代码；跑全量 gate；跑 `openspec validate alpha-2c-execution --strict` 与 `openspec status --change alpha-2c-execution`；确认公开计数 6/36/239/25/29/13 未变；确认没有 addon zip/生成物/测试被意外带入。
  Scope: `runtime/services/jobs/*`、`runtime/gateway/build.ts`、`tests/contract/route-gate.test.ts`、生成物
  Out: 不新增第二套豁免
  Verify: `npm run gate` 26/26 行通过；CI 四行（ubuntu/windows/coverage/Blender rows）全绿；draft PR 的 CI coverage-gate 通过；`openspec validate alpha-2c-execution --strict` 输出 valid；`git diff --stat` 不含意外生成物、addon zip、测试或计数变化；若本任务产生实现提交，`git show --name-only --format= HEAD` 的 paths 均在本任务 Scope 内；若本任务为纯验收、无实现改动，允许 HEAD 只含 `tasks.md` 勾选元数据并在报告中说明；`rg "void wait" tests/contract/route-gate.test.ts` 无结果，测试标题不再声称覆盖已删除的 engine surface。

## Workflow follow-up

- 重新打开的 task 各自一个 commit；不得把多个 task、无关测试或生成物打包进同一个 commit。每个 commit 的 changed paths 必须是该 task Scope 的子集。
- 不回填已经越界的 addon zip；`blender/addon/dsh_blender_bridge.zip` 留给 alpha-2e。
- 按仓库 review 要求完成 review 后归档 change，并确认归档后的 main specs 与 `docs/architecture.md` 一致。
- 归档前重跑一次 `npm run gate`，确认 integration 的 readiness-agreement 端口竞争 flake 未复现；若复现，单独修 `tests/helpers/backend.ts`，不折进本 change。
- alpha-2e 删除 legacy ledger importer、`home/queue/.legacy-import-v1` 标记，以及 C 的 `submit`/`kill` 输入别名；C 只保留只读导入和别名。
