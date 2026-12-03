# blender/job-queue Specification

## Purpose
定义渲染作业的输出路径契约、作业准备阶段的失败归因与渲染引擎标识的解析：`output` 只能是宿主可解析的绝对路径或 `.blend` 相对模板，宿主收集产物的目录与交给 Blender 的模板必须同源；准备阶段的问题按真实阶段上报，不用「Blender 起不来」兜住配置错误；EEVEE 标识按运行中的 Blender 解析，不写死单一名字。

## Requirements

### Requirement: Render output is an absolute path or a blend-relative template

A render job's `output` SHALL be interpreted as either an absolute path or a `//`-prefixed template relative to the opened `.blend` file. A `//` template SHALL require `file`, and a plain relative path that is neither absolute nor `//` MUST be rejected with `render_output_invalid` (stage `config`).

#### Scenario: A blend-relative template writes next to the scene file

- **WHEN** a render job is submitted with `file` pointing at a saved `.blend` and `output="//render/frame_####"`
- **THEN** the job succeeds, artifacts are collected from `<directory of the .blend>/render`, and no directory is created for the `//` string itself

#### Scenario: A blend-relative template without a scene file is rejected

- **WHEN** a render job is submitted with an `output` starting with `//` and no `file`
- **THEN** the job is rejected with `render_output_invalid` (stage `config`) before Blender starts, and the error names the missing scene file

#### Scenario: A plain relative output is rejected

- **WHEN** a render job is submitted with `output="render/frame_####"`
- **THEN** the job is rejected with `render_output_invalid` (stage `config`) and a fix that asks for an absolute path or a `//` template

### Requirement: One resolution serves both Blender and the collector

The directory the host collects artifacts from MUST be derived from the same value that is handed to Blender; there MUST NOT be a second, divergent interpretation of the same string. The value handed to the Blender process MUST be in that process's path form.

#### Scenario: An absolute directory template keeps its trailing separator

- **WHEN** a render job is submitted with an absolute `output` that ends with a separator or names a directory
- **THEN** Blender receives that directory with exactly one separator and artifacts are collected from it

#### Scenario: outdir and output cannot disagree

- **WHEN** a render job is submitted with both `outdir` and an `output` whose resolved directory differs from it
- **THEN** the job is rejected with `render_output_invalid` (stage `config`) naming both paths, instead of completing with no collected artifacts

### Requirement: Frame templates are passed to Blender unchanged

An `output` containing a frame placeholder (`#`) SHALL be handed to Blender verbatim. The runtime MUST NOT append a trailing separator to it, and it MUST NOT rewrite the placeholder.

#### Scenario: A numbered template renders numbered files

- **WHEN** a render job is submitted with `output="//shots/frame_####"`
- **THEN** the render entry receives exactly `//shots/frame_####` and the produced files are `frame_0001.png`, `frame_0002.png`, … in `shots/`

### Requirement: The submitted scene path is mapped for the Blender process

The `.blend` path submitted with a render or headless job SHALL be opened by the Blender process in that process's path form, while the host keeps the host form for cache identity and artifact collection. A host form that the Blender process cannot open MUST NOT be passed through unchanged.

#### Scenario: A WSL host opens a WSL scene with a Windows Blender

- **WHEN** a job is submitted on a WSL host with `file` under the distribution's own filesystem and a Windows Blender is configured
- **THEN** Blender receives the Windows-visible form of that path and the job opens the scene

#### Scenario: Same-OS submission is unchanged

- **WHEN** the host and Blender share an OS and path form
- **THEN** the submitted `file` is passed through unchanged

### Requirement: Job preparation failures are attributed to their own stage

A failure while resolving or creating the output directory SHALL be reported as a configuration-stage failure with an output-specific code and the resolved directory plus the underlying OS error. It MUST NOT be reported as a missing Blender executable; that code stays reserved for an actual spawn failure.

#### Scenario: An unwritable output directory is not blamed on the executable

- **WHEN** the resolved output directory cannot be created
- **THEN** the job fails with a configuration-stage output error naming the directory and the OS error, and the response does not suggest changing the Blender executable

### Requirement: A render engine request is resolved against the running Blender

A render job's `engine` SHALL accept `eevee`, `BLENDER_EEVEE`, `BLENDER_EEVEE_NEXT`, `CYCLES`, and `BLENDER_WORKBENCH`. The EEVEE aliases MUST all select the identifier the running Blender exposes, and any other value MUST be rejected as an invalid parameter before Blender starts.

#### Scenario: An alias selects the version’s EEVEE identifier

- **WHEN** a render job requests any EEVEE alias on Blender 4.2–4.9 or on 5.0+
- **THEN** the emitted setup selects `BLENDER_EEVEE_NEXT` on 4.2–4.9 and `BLENDER_EEVEE` on 5.0+, rather than writing one literal

#### Scenario: Other engines pass through unchanged

- **WHEN** a render job requests `CYCLES` or `BLENDER_WORKBENCH`
- **THEN** that identifier is written unchanged and no version branch is added

#### Scenario: An unknown engine is rejected before the job runs

- **WHEN** a render job requests an engine string outside the accepted set
- **THEN** the job is rejected as an invalid parameter naming the accepted set, and no Blender process is spawned

### Requirement: EEVEE preparation reports what it applied

Engine preparation (headless worker warmup, the GPU prelude, perf tuning, and QC render setup) SHALL select the EEVEE identifier the running build exposes. If the preferred identifier is rejected, it SHALL try the other supported identifier before reporting failure, and a failure MUST name the attempted identifiers instead of being dropped.

#### Scenario: The preferred identifier is rejected

- **WHEN** the version-derived identifier is not accepted by the running build
- **THEN** the other identifier is tried, the settings are applied, and the result records which identifier was used

#### Scenario: Both identifiers are rejected

- **WHEN** neither identifier is accepted
- **THEN** the result is a failure that names both attempted identifiers and the exception, and it is not reported as a successful preparation

#### Scenario: Settings apply on every supported era

- **WHEN** EEVEE preparation runs on 4.2–4.9 and on 5.0+
- **THEN** raytracing, shadows, and render samples are applied in both cases

### Requirement: Render passes own their output directory

When `passes` is present, the render-pass entry SHALL own the output directory. `output` MUST NOT silently redirect it, and the parameter description and user documentation SHALL state that `output` has no effect when `passes` is given.

#### Scenario: passes with output keeps pass artifacts under outdir

- **WHEN** a render job is submitted with both `passes` and `output`
- **THEN** the pass entry writes under `outdir` (or the default work directory), the returned artifact list comes from there, and the documented parameter description says `output` is ignored in this case

### Requirement: Every job is submitted with an id

`run` SHALL submit a job and return a stable `jobId` immediately. The response MUST NOT wait for completion. A caller that needs completion MUST wait separately with a bounded wait or poll status; there MUST NOT be a second synchronous submission path.

#### Scenario: Submit returns immediately
- **WHEN** a render or headless job is submitted
- **THEN** the response contains a jobId and state queued or assigned without blocking on Blender

#### Scenario: No promoted wait ID
- **WHEN** a submit response is returned
- **THEN** it uses the same jobId namespace for all later operations and does not create a second run ID

### Requirement: Job kinds are render and headless

The queue SHALL support exactly two job kinds: `render` for a declarative final render, and `headless` for a one-shot Blender background task. `render` MUST NOT execute arbitrary Python, and `headless` MUST run in a fresh `blender -b` process without a GUI session or interactive see.

#### Scenario: Render is declarative
- **WHEN** a render job is submitted
- **THEN** it accepts render parameters such as file, frames, camera, engine, resolution, samples, format, and output, and executes them without a script argument

#### Scenario: Headless is a scripted one-shot task
- **WHEN** a headless job is submitted
- **THEN** it runs the supplied script or file in a fresh background Blender and returns its structured result

### Requirement: Render supports camera animation preview

A `render` job SHALL accept a camera and a frame range and SHALL evaluate camera keyframes, constraints, and drivers in the background render process. It MUST NOT change the user GUI current frame, and it MUST NOT be implemented by stepping frames inside `see`.

#### Scenario: Keyframed camera preview renders frames
- **WHEN** a render job is submitted with a camera and a frame range at low resolution and samples
- **THEN** it renders the requested frames in the background and returns their artifacts without touching the GUI session

#### Scenario: Camera animation does not use see
- **WHEN** a caller requests camera animation through see's sequence mode
- **THEN** see rejects it and points to run(kind=render)

### Requirement: Job state machine is explicit

A job SHALL move through `queued`, `assigned`, `running`, and exactly one terminal state: `completed`, `failed`, or `canceled`. The store MUST enforce an exhaustive transition table (`queued -> assigned | canceled`, `assigned -> running | failed | canceled`, `running -> completed | failed | canceled`); terminal states MUST reject later writes. Every accepted transition MUST be appended to the job event log and observable through status.

#### Scenario: State advances in order
- **WHEN** a queued job acquires a slot
- **THEN** it moves to assigned and then running before a terminal state

#### Scenario: Terminal state is stable
- **WHEN** a completed or canceled job is queried again
- **THEN** its state, result, and finishedAt remain unchanged and no new execution starts

#### Scenario: Late terminal write is rejected
- **WHEN** a terminal job receives a promote or finish result after cancellation
- **THEN** the write is rejected without changing state and without appending a transition

### Requirement: Capacity is bounded and not oversold

The queue SHALL hold at most 64 pending jobs. Render jobs SHALL use one GPU slot, and headless jobs SHALL use a CPU slot by default and a GPU slot only when explicitly requested. Each virtual-gui session SHALL reserve one GPU slot. The default capacity SHALL be one GPU slot and two CPU slots, and a submit that exceeds capacity MUST fail with a `QUEUE_FULL` error rather than waiting unbounded.

#### Scenario: Full queue is rejected
- **WHEN** 64 jobs are pending and another job is submitted
- **THEN** the submit fails with a structured queue-full error including current limits

#### Scenario: GPU slot is not oversold
- **WHEN** a render job is running on the GPU slot
- **THEN** another render job waits queued and no second render shares that slot

#### Scenario: Headless uses CPU by default
- **WHEN** a headless job is submitted without a GPU request
- **THEN** it can run on a CPU slot while a render occupies the GPU slot

#### Scenario: Virtual-gui reserves a GPU slot
- **WHEN** a virtual-gui session is running while the GPU slot is occupied
- **THEN** the virtual-gui startup is queued or rejected by the same resource ledger, and a render job waits rather than oversubscribing the GPU

### Requirement: Queue state survives a Gateway restart

Queued and terminal jobs SHALL be persisted. After a Gateway restart, queued jobs SHALL remain queued, terminal jobs SHALL keep their result and artifact references, and a job that was running MUST be marked failed with a `gateway_restart` root cause rather than being silently retried.

#### Scenario: Queued job survives restart
- **WHEN** Gateway restarts with a queued job
- **THEN** the job remains queued and later executes with the same jobId

#### Scenario: Running job is not replayed
- **WHEN** Gateway restarts while a job was running
- **THEN** the job becomes failed with gateway_restart and its partial artifacts remain inspectable

### Requirement: Jobs can be controlled and collected

`run` SHALL support status, wait, collect, cancel, and list. Wait SHALL default to 120 seconds and MUST be capped at 600 seconds, returning a timeout result without killing the job. Cancel SHALL be idempotent, terminate only the target process tree, and resolve only after the job reaches `canceled` or `failed`; a `canceled` job MUST NOT be overwritten by a late promote or finish. Collect SHALL return logs and declared output artifacts.

#### Scenario: Wait times out without canceling
- **WHEN** a bounded wait expires on a running job
- **THEN** the response reports a wait timeout and the job remains running

#### Scenario: Cancel removes the process tree
- **WHEN** a running job is canceled
- **THEN** the job reaches canceled and no Blender process from that job remains

#### Scenario: Cancel resolves after the process tree is gone
- **WHEN** a running job is canceled
- **THEN** the call resolves only after the job is terminal and no Blender process from that job remains

#### Scenario: Cancel timeout does not fake a terminal state
- **WHEN** the process tree is still alive after the cancel watchdog
- **THEN** cancel reports a structured failure and the job remains running; no `canceled` or `failed` is written

#### Scenario: Late promote does not overwrite cancel
- **WHEN** cancel wins the race against a promote that is already in flight
- **THEN** the job stays canceled and the late promote result is discarded

#### Scenario: Completed job can be collected
- **WHEN** a job reaches completed
- **THEN** collect returns its exit result, logs, and output artifacts by jobId

### Requirement: Jobs have owners and a bounded scheduling policy

Every job SHALL record its owner as `(hostId, dshSessionId, agentId, parentAgentId)`. `collect` and `cancel` SHALL be allowed for the owner, its parent agent, and the Team Lead. The queue SHALL schedule jobs with FIFO plus explicit priority and per-owner quota, and a quota or priority decision MUST be observable in the job status.

#### Scenario: Non-owner cannot cancel
- **WHEN** an unrelated DSH session attempts to cancel a job it does not own
- **THEN** the call is rejected with a job-ownership error and the job continues

#### Scenario: Priority does not starve FIFO
- **WHEN** a high-priority job is queued behind a lower-priority job in the same slot
- **THEN** the scheduler admits the high-priority job at the next slot boundary without changing the state of queued jobs

### Requirement: Job failures use the same envelope

A failed job SHALL include the same stage, root cause, fix, fallback, and evidence contract as a failed tool call. The job state and the failure envelope MUST be retrievable after the process has exited.

#### Scenario: Spawn failure is attributable
- **WHEN** the job process cannot spawn Blender
- **THEN** the failed job records stage spawn with executable and environment evidence

#### Scenario: Queue rejection is actionable
- **WHEN** a job is rejected for capacity
- **THEN** the error names the limit and a retry or priority action rather than a generic failure

### Requirement: One job store is the only source of job state

Every job id SHALL resolve through one JobStore for status, wait, collect, cancel, and list. The HTTP layer, the headless runner, and the ledger MUST NOT keep a second mutable job map or a second id namespace. Records written by the pre-change ledger SHALL be imported once at startup and remain queryable by their original id.

#### Scenario: Two submit paths share one record
- **WHEN** a job is submitted through the queue and another through headless-only execution
- **THEN** both ids resolve through the same status, collect, and cancel path

#### Scenario: Unknown id has one shape
- **WHEN** the store is asked for an id it never held
- **THEN** it returns one unknown-job shape rather than a different shape per backing map

#### Scenario: Legacy ledger rows are imported once
- **WHEN** the Gateway starts on a home that still has pre-change `home/jobs/index.jsonl` rows
- **THEN** those ids are readable through the store and the ledger file is not written again

#### Scenario: Synchronous headless is stored
- **WHEN** synchronous headless execution creates a run
- **THEN** it creates one `job-` record in the JobStore, writes no `runs` map entry, generates no new `run-` id, and resolves through the same status/collect path

### Requirement: Job retention and logs are bounded

The store SHALL bound retained jobs, per-job events, and captured stdout/stderr. Queued, assigned, and running jobs MUST NOT be evicted; when a bound is exceeded the oldest terminal job SHALL be evicted first. The same bounds MUST apply to the in-memory store and the persisted snapshot.

#### Scenario: Oldest terminal job is evicted
- **WHEN** the store exceeds its job bound
- **THEN** the oldest terminal job is removed and queued or running jobs remain

#### Scenario: Running job is never evicted
- **WHEN** the store is at its bound and a job is still running
- **THEN** that job remains queryable and collectable

#### Scenario: Logs stay within the cap
- **WHEN** a job emits more stdout or stderr than the declared cap
- **THEN** the stored and collected logs stay within the cap
