# Proposal

> Status: parked proposal. Activate after alpha-2b-runtime is archived; see docs/planning/refactor-roadmap.md.

## Why

alpha-2b will give the Gateway a composition root and one Failure. Execution is still split across four owners and two id systems:

- `runtime/core/queue` has `JobQueue` + `SpawnJobExecutor` and rewrites `queue.json`; `runtime/execution/jobs` has another `JobRecord` map that evicts the oldest key above 20; `runtime/execution/headless` has a third `runs` map; `runtime/execution/ledger` appends a fourth record to `home/jobs/index.jsonl` and infers terminal state by scanning stdout for `DSH_STAGE done`, `HEADLESS` and `Traceback`. The HTTP `/job` route branches on a magic `payload.surface === 'queue'` field, and the queue branch returns before `leaseGate`.
- `JobQueue.transition()` only assigns a status; `cancel()` can set `canceled` while `finish()` is inside `promote().then(completed)`, so a canceled job can be overwritten to completed. `cancel()` is not awaitable. `this.jobs` is never trimmed, every job keeps two 64KB logs, and every state change serializes the whole store.
- Nine process start sites each implement preflight, logging, timeout and kill-tree differently; vision owns its own installer, supervisor, protocol, config state machine and pending map without a cap.
- Vision is constructed in `assemble.ts` and disposed again in `engine-api/host.ts`; shutdown can dispose twice. The worker protocol version is hand-copied in TS and Python.

Once the jobs and process layer is stable, alpha-2d/e can rely on one job id and one process supervisor instead of re-learning four paths.

## What Changes

- **One JobStore and one state machine.** Add `runtime/services/jobs/{model,store,queue,cache,executors}` with an explicit transition table (`queued -> assigned -> running -> completed|failed|canceled`, terminal states absorb writes), atomic snapshot plus event log, bounded retention, bounded logs and a bounded in-memory map. `cancel()` returns an awaitable terminal result and cannot be overwritten by `promote/finish`.
- **One job HTTP surface.** Merge queue, headless, in-memory jobs and ledger records into the store; delete the `surface` magic field; one status/collect/cancel/list path with the normal gate, one id across the whole chain. Keep the current 64/1/2 capacity, owner quota and priority rules.
- **One ProcessSupervisor.** Add a supervisor for spawn preflight, timeout, log ring, process-tree kill (Windows `taskkill /T /F`, POSIX negative pid), `ENOENT/EACCES` classification and orphan cleanup; migrate the nine start sites (launch, worker, jobs/start, headless, vision detect, vision manager, display win helper, display xvfb, queue executor). No module outside the supervisor calls `child_process.spawn`.
- **One vision service.** Construct and dispose vision only in the app; remove the second disposal; give admission a declared pending cap and a generated `vision_busy` Failure; honour `stdin.write` drain/backpressure; give in-flight requests a terminal outcome on shutdown.
- **One explicit engine context.** Take over the debt alpha-2b defers: `runtime/core/engine/assemble.ts` builds an `E: Record<string, unknown>` and patches it at 11 write points (5 × `Object.assign`, 6 direct assignments, with `as unknown as` assertions) before handing it to the `createX(...)` factories. Replace the bag with an explicit engine context whose fields are typed at the construction site; characterization tests first, behavior unchanged. This is C's debt, not alpha-2e's: alpha-2e is the last change and must not inherit an unowned transitional assembly.
- **Split the HTTP baseline.** `tests/integration/js/route-matrix.test.ts` is 1,350 lines covering 29 routes × 5 aspects and is the only end-to-end HTTP baseline; alpha-2b only moves it to `createApp`. Split it by concern (route declaration, gate rejection, success shape) using TDD: add the replacement assertions first, keep the old matrix green until they cover the same 29×5 cases, then delete the old file in the same change. No behavior change and no relaxed assertions.
- **Restart and cancellation semantics.** Persist enough state to recover `queued` jobs and mark `running` jobs `gateway_restart` after a crash; add characterization tests for the current cancel/promote race before changing it.
- **Docs and migrations.** Update the job receipt/id explanation, queue limits, vision diagnostics and `MIGRATIONS.md`.

## Dependencies

Depends on `alpha-2a-foundation` and `alpha-2b-runtime`. In particular it uses the app composition root, the one Failure and the generated route table; it must not reintroduce a module-global job store. C also owns the two debts alpha-2b leaves open: the mutable `E` in `runtime/core/engine/assemble.ts` and the 1,350-line `route-matrix` baseline. Both must be gone before alpha-2e's final gate; alpha-2e is the last change and must not inherit a transitional assembly or an unsplit baseline. alpha-2d/e follow this change; C is the highest-risk slice and should be its own PR with characterization first.

## Capabilities

### Modified Capabilities

- `blender/job-queue`: one job store, one id, one status shape, bounded retention/logs and an explicit terminal-state machine; the `surface` branch is removed.
- `blender/vision`: the app is the only owner of vision lifecycle; admission is bounded and returns a retryable `vision_busy` Failure; the worker protocol version has one declaration.
- `repo-architecture`: `ProcessSupervisor` is the only process-spawn boundary; execution modules depend on it rather than on `child_process` directly; `runtime/core/engine/assemble.ts` exposes an explicit engine context instead of a mutable `Record<string, unknown>` bag.

## Impact

- **Code:** `runtime/services/jobs/*`, `runtime/execution/*` (merge/delete old paths), `runtime/core/queue/*`, `runtime/core/engine/assemble.ts`, `runtime/capabilities/process-supervisor.ts`, `runtime/capabilities/vision/*`, `runtime/display/*`, job/vision routes, generated error codes and `tests/integration/js/route-matrix.test.ts`.
- **Behavior:** same job capacities and render/headless outputs; job ids become one system, terminal states become final, cancel becomes awaitable, shutdown disposes vision once. Engine assembly and HTTP responses are behavior-neutral; the `route-matrix` split moves assertions into smaller files, it does not relax them. No tool/op/command count change.
- **Risk:** the cancel/promote race and restart recovery need characterization tests before the merge; the old and new stores may co-exist for one PR behind a feature flag, then the old path, its tests and its expected-fail entries are deleted in the same change. The mutable `E` spans 51 sites in 19 files and also needs characterization first; the `route-matrix` split must keep all 29×5 cases green before the old file is deleted.
- **Out of scope:** Python domain split and addon layering (alpha-2d), host supervisor/tools (alpha-2e), package release.