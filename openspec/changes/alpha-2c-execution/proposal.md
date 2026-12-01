# Proposal

> Status: active change, activated 2026-11-29. Depends on archived `alpha-2b-runtime`; see docs/planning/refactor-roadmap.md.

## Why

alpha-2b 已归档，Gateway 有了组合根、一个 Failure 和生成路由表。执行层仍然是四个所有者、三套 id 和两条 `/job` 表面：

- `runtime/core/queue` 的 `JobQueue` 持有 `JobRecord[]` 并整表重写 `home/queue/queue.json`；`runtime/execution/jobs` 另有一个最多 20 条的 `Map`；`runtime/execution/headless` 使用 `ledger.runs`（同样按 20 条淘汰）；`runtime/execution/ledger` 再向 `home/jobs/index.jsonl` 追加记录。`jobStatus`/`jobCollect`/`jobList` 依次回退这三层；队列 id 是 `job-<uuid>`，headless id 是 `run-<time><rand>`。
- `/job` 仍靠 `payload.surface === 'queue'` 选择 `JobSurface` 或 `engine.job.*`；gate 对 queue 分支在 `runtime/http/middleware.ts` 主动放行，不取 lease。
- `JobQueue.transition()` 只赋值，不校验；`cancel()` 同步返回，`finish()` 入口虽有终态保护，但 `promote().then(completed)` 的异步回调仍能覆盖 `canceled`。`jobs` 数组和 `events` 数组不裁剪，每条作业两份 64 KiB 日志，每次状态变化都序列化整表。
- 进程启动点至少有 11 个 spawn 调用点（launch、worker、jobs/start、headless、vision detect、vision manager、display win helper、display xvfb、queue executor、display installer、vision installer），各自实现预检、超时、日志和 kill-tree；另有 5 处同步探针（`execFileSync`/`spawnSync`）。
- vision 在 `runtime/core/engine/assemble.ts` 构造、在 `runtime/core/engine-api/host.ts` 释放；`runtime/http/lifecycle.ts` 与 `runtime/app.ts` 的 `stopApp` 都会调 `engine.stop()`，释放是 fire-and-forget，可能重复。worker 协议版本在 `runtime/vision/protocol.ts` 与 `runtime/vision/worker/protocol.py` 各写一份；Python worker 的 op 集合还有三处声明。

C 是执行层唯一 owner；D/E 只应消费一个 job id 和一个进程 supervisor，不应再学四条路径。

## What Changes

- **One JobStore and one state machine.** 新建 `runtime/services/jobs/{model,store,queue,cache,executors}`。`model.ts` 声明 exhaustive transition table（`queued -> assigned -> running -> completed|failed|canceled`，终态吸收后续写入）；`store.ts` 单写者、原子快照 + event log、有界 retention；`queue.ts` 保留 64 pending / 1 GPU / 2 CPU / ownerQuota 8 与 priority/FIFO；`executors` 在同一个 App 内共享该 App 的 ProcessSupervisor。`cancel()` 返回可等待的终态结果，`promote`/`finish` 的迟到写入被拒绝。
- **One job HTTP surface.** 队列、headless、内存 jobs 与 ledger 记录合并进 store；start/status/collect/wait/cancel/list 只走一条路径；删除 `payload.surface`、`callerFromHeaders` 和 `EngineSurface.job`，host 只读视图改读 `JobStore`；`/job` 的读/写 op 由生成 op-policy 分类，queue 分支不再单独绕过 gate。`submit`/`kill` 只作为 `start`/`cancel` 的输入别名保留到 E；旧 ledger 行在启动时一次性导入 store，保持原 id 可查；旧 `queue.json` 按 schema v1 一次性导入并保留 `DSH_QUEUE_STATE`/`legacyWorkDirs()` 路径。
- **One ProcessSupervisor.** 新建 `runtime/capabilities/process-supervisor.ts`，统一 preflight、timeout、日志环、进程树终止（Windows `taskkill /T /F`、POSIX 负 pid）、`ENOENT/EACCES` 分类和孤儿清理；迁移上述 11 个 spawn 调用点，5 处同步探针明确排除并登记。新边界进 `eslint.config.mjs` element 矩阵，外部模块不得直接 spawn 长驻子进程。
- **One vision service.** 视觉服务由每个 App 构造一次、由该 App 的 stop 释放一次并 await；engine 不再构造/释放 vision。admission 在 `VisionManager.request` 入口检查声明的 pending cap 并生成 `vision_busy` Failure；`stdin.write` 遵守 drain/背压；shutdown 给在途请求终态失败。协议版本与 worker op 集合收敛为一个声明，生成 TS/Python 投影。
- **One explicit engine context.** 替换 `runtime/core/engine/assemble.ts` 的 `E: Record<string, unknown>`：当前有 5 个 `Object.assign` + 8 个直接赋值（共 13 个写点）和 11 处 `as unknown as`；改为在构造点定型的显式 context，工厂接收具名 `EngineDepsInput`，`EngineApiDeps` 保留 `/status` 的 jobs/runs 读视图，行为不变。characterization 先行。
- **Split the HTTP baseline.** `tests/integration/js/route-matrix.test.ts` 当前 1,298 行，29 路由 × 5 方面；按 route declaration / gate / success shape 拆成小文件，先加替代断言，覆盖 29×5 后在同一 change 删除旧文件，不放宽断言。
- **Restart and cancellation semantics.** 保留已实现的 `restore()` 行为（queued 恢复、assigned/running 标 `gateway_restart`），补 characterization；终态吸收与取消等待是新行为。
- **Contracts, coverage, docs and migrations.** `contracts/source/errors.json` 增加 `vision_busy`，`contracts/source/availability.json` 增加 `vision` stage/budget 并生成 TS/Python/addon 投影（不提交 addon zip；package release 留给 alpha-2e）；`contracts/source/vision.json` 成为协议版本/op 集合的唯一来源；C 归档前重测 coverage floors 并清除 `config/coverage-*` 上的 `owner: alpha-2c-execution` 临时期限标记；更新 `docs/architecture.md`、`MIGRATIONS.md`、roadmap 和 `CHANGELOG.md`。

## Dependencies

依赖已归档的 `alpha-2a-foundation` 与 `alpha-2b-runtime`。它使用 app 组合根、一个 Failure 和生成路由表；不得重新引入模块级 job store。C 接管 B 留下的两笔债：可变 `E` 与 1,298 行的 `route-matrix`；两者必须在 alpha-2e 最终 gate 前消失。alpha-2d/e 随后；C 保持单独 PR，characterization 先行。

## Capabilities

### Modified Capabilities

- `blender/job-queue`：一个 store/id/状态形状；exhaustive 终态状态机；可等待取消；有界 retention/logs；删除 `surface` 分支与 `EngineSurface.job` 视图。
- `blender/vision`：App 拥有的生命周期；有界 admission 与可重试 `vision_busy`；协议/op 集合单一声明；shutdown 终结在途请求。
- `repo-architecture`：ProcessSupervisor 是唯一长驻 spawn 边界；显式 typed engine context；新 runtime 目录声明 owner 与允许边。
- `repo-gates`：C 重测 coverage 后清除临时的 owner 标记。

## Impact

- **Code:** `runtime/services/jobs/*`、`runtime/capabilities/process-supervisor.ts`、`runtime/core/queue/*`（删除）、`runtime/execution/jobs/*`（合并/删除）、`runtime/execution/ledger/*`（只读导入）、`runtime/core/engine/{index,assemble}.ts`、`runtime/core/engine-api/{index,doctor}.ts`、`runtime/vision/*`、`runtime/gateway/build.ts`、`runtime/app.ts`、`runtime/http/*`、`runtime/http/host/*`、`runtime/display/*`、`contracts/source/{errors,vision,availability}.json`、生成投影、`eslint.config.mjs`、`tests/integration/js/route-matrix.test.ts`。生成的 addon `availability_schema.py` 是契约投影；`blender/addon/dsh_blender_bridge.zip` 不在 C 内重建或提交。
- **Behavior:** 容量与 render/headless 输出不变；id 一个命名空间；终态不可覆写；cancel 可等待；vision 只释放一次。engine 装配与 HTTP 回执行为中性；route-matrix 拆分只移动断言，不放宽。工具/op/命令/协议计数不变。
- **Risk:** cancel/promote 竞态与重启恢复要 characterization 先行；新旧 store 可在一个 PR 内用 feature flag 共存，随后同一 change 删除旧路径/测试；11 个 spawn 点机械但面广；`E` 跨多个调用点，需要重新盘点；route-matrix 拆分必须在删除旧文件前保持 29×5 全绿。
- **Out of scope:** Python domain split 与 addon layering（alpha-2d）、host supervisor/tools（alpha-2e）、package release、把 `runtime/vision` 搬到 `runtime/capabilities`（目录移动不改变所有权事实，deferred）。
