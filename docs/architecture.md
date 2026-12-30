# Architecture

This is the single architecture guide for the DSH x Blender plugin. It explains the current system
shape, the boundaries that must stay stable, and the constraints that determine how changes are made.
Git history and the local refactor workspace keep older rationale outside the published repository.

<!-- dsh:counts:model:start -->
6 tools · 37 families · 246 ops
<!-- dsh:counts:model:end -->
<!-- dsh:counts:addon:start -->
25 commands · 26 wire · protocol 13
<!-- dsh:counts:addon:end -->
<!-- dsh:counts:version:start -->
plugin 3.1.0-alpha.3 · addon 2.2.0
<!-- dsh:counts:version:end -->

## 1. System shape

The plugin is a DeepSeek Harness host plugin, not a standalone Blender add-on.

    DSH host
      -> src/ tools
      -> Gateway HTTP (127.0.0.1:29877)
      -> engine dispatch
      ^ WebSocket /addon (the addon dials out)
      -> Blender addon
      -> bpy

There are three logical processes and one inbound endpoint:

- the DSH host and the Gateway run in Node (the Gateway may be embedded in the host);
- the Blender addon runs inside Blender and dials the Gateway; it has no inbound listener;
- the addon runs bpy calls in live GUI sessions. Headless jobs run them in separate Blender processes.
- the Gateway owns jobs, leases, sessions, receipts, and routing;
- the host owns the model-facing tools and the headless/fallback policy.

Ownership is reflected in the top-level layout: `src/` is the host unit, `runtime/` is the Gateway
unit, `blender/python/dsh_blender_runtime/` is the Python domain unit, and
`blender/addon/dsh_blender_bridge/` is the addon unit. `shared/` is an internal library used by the
host and Gateway only; it is not a fifth unit and is never published as a standalone package. The
durable rationale for this split is [ADR-0001](adr/0001-ownership-directories.md).

The public model surface is 6 tools (blender_session, blender_op, blender_py, blender_see,
blender_run, blender_inspect), 37 planning families, 246 operations, 25 addon commands
(25 registered commands; the transport-only ping makes 26 wire commands), 29 HTTP routes, and
protocol 13. These counts are facts, not goals; changing one requires updating the catalog, lock,
tests, and migration notes in the same change.

## 2. Host plugin (src/)

src/index.ts is entry-only. It exports the plugin API (from src/plugin.ts) and the frame cache
helpers, and wires the host modules; it must not grow feature logic. Its export set is registered in
`config/facades.json` and enforced by the no-shims gate row (see
[Public facades and the dual entry](#public-facades-and-the-dual-entry)). The rest of the tree is
split by responsibility:

- src/tools/: one model-facing tool per directory (registration, execution, presenter/receipt
  pieces) plus a shared session helper;
- src/host/: backend port and lifecycle helpers, profile resolution (`profile.ts`), profile single-writer lock (`profile-lock.ts`), host identity, shared endpoint registry, Gateway binding and port-switch transaction, and host-scoped RPC; HTTP transport lives in `src/gateway-client/`;
- src/gateway-client/: the single Gateway HTTP/NDJSON client;
- src/supervisor.ts: per-port Gateway supervisor (spawn/probe/restart/stop);
- src/features/dnn/: DNN config, probe, download, home, pins, and card schema;
- src/surfaces/: TUI/Web shared core and the Web bundle;
- src/contracts/: typed contracts and schema helpers;
- src/ui/ and src/tui/: DSH UI cards and terminal behavior;
- src/plugin*.ts: plugin lifecycle and surfaces.

Boundaries are enforced, not just described: `eslint.config.mjs` declares each src
subdirectory as an element and treats `src/index.ts`, `src/constants.ts`, and
`src/plugin*.ts` as file categories, then applies a default-deny matrix. Adding a
directory or root file means registering it; adding a cross-element import means
changing the matrix (see section 8).

Host code uses strict TypeScript. Any value from the backend, addon, model, or user file system is
parsed at one boundary before it enters typed logic. Explicit any is not accepted in foundation files;
the remaining type-debt ledger must have an owner, reason, and expiry.

### Modeling workflow (src/modeling/)

The modeling workflow keeps the six model-facing tools unchanged: modeling actions are `op` values of
`blender_op` with a closed `modeling` argument object. The composition root is `src/plugin.ts`:
`apply()` resolves the host profile (web or desktop) and private home, registers the guidance,
preset and native knowledge catalog, and — only when the profile mode, home layout and profile name
all agree — builds the profile-scoped modeling binding from the kernel transport, the read-only
evaluation runtime, task invoker bridge, pure computations and guarded recipes.
`registerModelingReadSurface` registers the read-only RPC transport only when its selector opens.
`src/modeling/rollout.ts` owns modeling flags, defaults and branches. Other entries use its lazy selectors.

All slices default off. For each DSH Web or DSH Desktop profile, verify the host runs
`0.4.0-alpha.2`, set `modelingTrialVersion` to that exact value in the plugin settings, restart
that host and select `blender-modeling` in a new session. `trialPolicy` gives an explicit
`DSH_BLENDER_MODELING_ROLLOUT` plan precedence even when empty or malformed. Check the source,
current preset and available actions in `WORKFLOW` via `blender_session(action="help")`.
See [trial settings and rollback](modeling/rollout-and-rollback.md).

`src/modeling/` is split by ownership: `guidance/` (preset, knowledge catalog metadata, optional
preload adapter), `operators/` (registry, invoker, adapters, kernel transport, versioned
`OperatorReceipt` v1), `tasks/` (ledger schema v1, acceptance revisions, evaluation evidence v1 and freshness,
evaluation verification, fail-closed delivery gate, trusted human decisions) and `web/` (read-only
projection contract, read transport and view). The Python side is the internal `modeling` domain
under `blender/python/dsh_blender_runtime/modeling/`, the only bpy adapter for resource identity,
dependency revisions, WritePlan, coordination, scoped checkpoints, recovery and guarded Geometry
Nodes writes. The Gateway and addon transport remain dependencies that own sessions, leases,
exclusive write scope and revocation.

DSH Web and DSH Desktop share this core and differ only in thin adapters: profile-scoped selectors,
the read-only transport and view mount (`src/surfaces/web/modeling-tasks.ts`), and the trusted
user-decision source (`src/modeling/tasks/host-user-source-web.ts` and
`host-user-source-desktop.ts`, both currently `unavailable` so high-risk exemptions stay blocked).
Keep geometry observations, quality verdicts and task completion separate. A completed task may still have a blocked delivery gate.
The integration owner generates the projections from `contracts/source/modeling.json` with `node scripts/gen.mjs`. Never hand-edit them.
The 62 declared actions (8 H + 48 P + 6 C) cover eight local ledger operations, 48 scene operations and six fixed computations. Slice 8.3 includes `modeling_box_create`.
`blender_run` accepts a limited subset of enabled scene actions through `modeling_batch` in a fresh headless project.
`blender_op` exposes only installed and enabled actions. `op=catalog` with `args={"family":"modeling"}` lists the current set. The five guarded recipe names retain their plan interface under slice 8.8.
The formal replay and visible Desktop acceptance remain open. No operator retirement has been approved. See [modeling architecture](modeling/architecture.md) for receipt versions, evidence, validation and recovery.

## 3. Backend runtime (runtime/, built to lib/)

The backend is strict TypeScript under runtime/. It is compiled with runtime/tsconfig.json into
lib/runtime/**/*.js. Published packages contain built JavaScript, not backend TypeScript sources.

`shared/` is the internal code the host and Gateway share: `shared/platform/` owns platform
primitives (HTTP probing, Windows process control, file guards, ports) and `shared/protocol/` owns
wire-shape helpers and the availability envelope. It is a composite project below `runtime/` in the
build graph and must not import `src/` or `runtime/` implementation modules. The rationale is
[ADR-0009](adr/0009-build-project-references.md).

Layout:

- runtime/core/: dispatch, kernel, scripts, catalog, engine;
- runtime/execution/: headless, jobs, workers, recovery;
- runtime/http/: routes, lease, host views;
- runtime/gateway/: the Gateway process, addon WebSocket channel, ownership, and lifecycle;
- runtime/transport/: frames, sockets, protocol helpers;
- contract tables: `contracts/source/catalog.json` is the catalog <-> Python link layer (described in section 8); there is no separate runtime contract-table directory;
- blender/python/dsh_blender_runtime/: the Blender-side Python library described below;
- native/win-hidden-desktop/: the C++17 hidden-desktop helper used by Windows virtual-gui. `npm run build:win-helper` builds it into `native/win-hidden-desktop/out/` (gitignored); releases stage the binary under `vendor/win-hidden-desktop/`, so published packages contain the binary but not the C++ source.

Runtime dependency directions are frozen in `eslint.config.mjs`: each runtime
subdirectory is an element, loose `runtime/*.ts` modules are the `runtime-root`
file category, and the policy matrix allows only the measured edges. Existing cycles
are registered as-is; this gate does not reorder them.

The runtime build precedes the host build because host modules import boundary helpers from the built
runtime. The Gateway entry used by GATEWAY_PATH is lib/runtime/gateway.js. Source maps are emitted so a
crash still points at a TypeScript line.

### Public facades and the dual entry

The build has exactly two public facades, one per entry:

- `src/index.ts` is the host entry consumed by the DSH host: `name`, `inject`, `Config`, `apply`,
  `__internals`, `frameDedupe`, `resetFrameCache`;
- `runtime/engine.ts` is the backend runtime entry, compiled to `lib/runtime/engine.js`. It exposes
  only the consumed surface: `createEngine` plus the catalog tables and helpers, the class-guide
  helpers, flags, `PATH_GUARD`, `PLUGIN_VERSION`, and `engineProvenance`. Internal runtime, src, and
  test code imports implementation modules directly (`runtime/app-context.ts`,
  `runtime/core/evidence.ts`, `runtime/transport/probes.ts`, ...); a facade copy that insulates nobody
  is dead code and is removed in the same change.

`config/facades.json` is the checked-in machine-readable inventory: each facade file, its exports, and
for each export the consumer files that use it. The no-shims gate row enforces the registry: the
facade set is exactly the two files, every export is registered with at least one consumer file that
mentions it, an unregistered export fails the gate, a stale registration fails, wildcard exports are
rejected, and the retired list cannot come back. Curation is a review step, not script-generated:
grep the consumers, update the registry and the facade together.

Two entry paths share the same engine core. External scripts, tools, and tests import
`lib/runtime/engine.js` (check-parity, install-smoke, sync_counts, GUI probes, unit and integration
tests); `runtime/gateway/build.ts` imports the created engine and `engineProvenance` from source;
`runtime/catalog/logic.ts` runs the built facade in a child process to fingerprint it.
`engineProvenance` hashes the facade file on disk, so facade edits are observable, and `check:build` /
`ensure-build` keep `lib/runtime/engine.js` as a required artifact. check-parity declares public
surface removals in `DECLARED_ENGINE_REMOVALS`: a declared name that is still present in the current
facade fails, which is what makes the shrink auditable against the base commit.

Engine assembly is explicit: `runtime/gateway/build.ts` constructs the App `JobStore`, the
`JobQueue` and `jobStart` first, then calls `createEngine(options, deps)` with the supervisor,
vision owner, store, queue view and job entry point. `EngineOptions` keeps only `addonClient`
and `runtime`; `EngineDepsInput` carries every App-owned dependency. `context.ts` builds one
typed `EngineContext` and `assemble.ts` composes the kernel, ledger, trajectory, workers, txn,
preset, dispatch, engine API and headless APIs from it. The mutable `E` bag and its
`Object.assign`/cast write points are gone, and no factory falls back to constructing a second
supervisor or vision owner. `/status` reads jobs from the same `JobQueue`/`JobStore` instance
that serves `/job`; synchronous headless runs publish and transition a job row there too.

Queued headless has one canonical execution engine (`runtime/execution/headless/**`) behind a thin lifecycle
adapter. `JobQueue` owns admission, priority, capacity, persistence, cancellation and every transition of the
queued `JobRecord`. `HeadlessJobExecutor` only delegates to `engine.headlessJob(job)` and exposes the native
pid/done/cancel handle; the core runs the full generated prelude, disables its own store/ledger writes for a
queued job, and never calls `jobStart`. The synchronous `/headless` facade calls the same normalizer and stages.
`runtime/execution/headless/request.ts` is the single declaration of accepted fields and aliases, including
quoted `args` tokenization, `env`/`expect`/`shots` parsing and the `gpu`/`hard_exit`/`run_id` semantics. Render jobs
use their separate declarative executor; they do not enter this headless core.

### Tripo host module (BYOK)

The Gateway owns one host-only Tripo module (`runtime/tripo/`, assembled in
`runtime/gateway/build.ts` and started/disposed by `runtime/app.ts`). It adds no model tool, addon
command, HTTP route, or prompt/model library; its public surface is `runtime/tripo/index.ts`
(factory, stable error codes, DTO types) and the injected `TripoModule` instance on the engine deps
and `App`. The generated manifest (`runtime/tripo/capabilities.generated.ts`, source
`contracts/source/tripo.json`) pins 30 OpenAPI operations, 20 capabilities, 28 models, and the
`docsAsOf=2026-12-23` snapshot. Credentials come from env (`TRIPO_API_KEY` + `TRIPO_REGION`, read-only
and active-first) or an OS keyring entry per profile (`@napi-rs/keyring`); there is no plaintext
fallback and `cn` is schema-accepted but not live-verified. Requests use explicit `safe-read`,
`token-upload`, and `billable-submit` classes; only explicit unaccepted 429 submissions retry,
network/timeout/5xx billable submissions become `tripo_submission_uncertain`. Task records are per-localRef JSON files updated only through short
serialized transactions (`runtime/tripo/store.ts`, `runtime/tripo/store-transaction.ts`): a writer
reads the latest committed record, applies a pure synchronous reducer from
`runtime/tripo/record-transitions.ts`, and writes the result; file and network I/O stay outside the
mutator. Explicit task refresh, wait refresh, background batch polls, and downloader reads reserve a
strictly monotonic per-record observation sequence in a transaction before the network call
(`observationIssued`/`observationAccepted`, internal and omitted from public DTOs); only a strictly
newer accepted sequence may merge remote fields (sticky terminal remote status, non-regressing
progress), and stale or duplicate responses return the latest record without clearing local errors
or triggering downloads. Submitting creates a new record from `null` in a transaction and rejects an
existing key instead of overwriting it; submit results and recovery merge only their own fields onto
the latest record and never replace an existing task's `remoteTaskId`/`externalTaskIdLabel`
identity. Inline data, delivery pending, download failure/expiry, and two-phase publication
(`publishing`/retarget/`stored`) also commit through transactions with field ownership. `stored` and
`completed_inline` are monotonic local delivery terminal states: exactly one result (files with
verified count/SHA-256, or inline data) is preserved, and late observations, failures, or recovery
cannot downgrade it or clear publication. This contract covers normal records written by the fixed
version and legacy records with missing internal fields; it does not repair or claim already
corrupted historical records, and upgrades never delete or auto-claim leftover directories from the
old race bug. Task artifacts are downloaded/verified in staging and published by two-phase rename
with crash-recovery write-back. The App-owned reconciler is single-owner per Gateway process; the
store transactions serialize writers within that owner and do not provide multi-process or
cross-host concurrent write coordination. The App start/dispose lifecycle guarantees publishing
recovery before credentials/tasks, stop after dispose, and idempotent timers. Mask sessions add
streaming SSE parsing and final-mask publication under the same module; D2 timeouts/retry defaults
and DTO/error details are in `docs/配置参考.md` §13.

### GUI sessions and presence

The Gateway keeps an in-memory session per attached GUI Blender instance: owner, caller agents,
scope grants, human pause, human edits, and presence. A session is best-effort state, not scene
data: it disappears on release or Gateway restart and is rebuilt from addon handshakes.

Presence rows hold each caller's display name, colour, stable id and short id, last activity,
view pose, selected `session_uid`s, activity, and held scopes. On every view/selection update the
Gateway pushes the current snapshot to the add-on over the existing internal `execute_code`
transport. `blender/addon/dsh_blender_bridge/presence_draw.py` installs `SpaceView3D`
POST_VIEW/POST_PIXEL draw handlers that draw frusta, short-id labels, and selection boxes; it
never writes scene data, selection, the camera, or the frame, and it does not move the user's view.

A view pose is frozen when the capture succeeds, not re-read from the user's viewport on every
draw. Each pose carries the view matrix, the projection matrix, and the captured width/height, so
the add-on reconstructs the four frustum corners from the projection and reproduces the same lens,
sensor fit, shift, aspect ratio (including 1:1), and orthographic scale as the capture. A
`viewport` observation therefore remains visible after the user moves the viewport; a full-window
`full=true` capture has no independent pose and publishes a transient status-bar notice instead.
Poses without a projection fall back to the lens/aspect approximation and are labelled
`(approx)`.

Per-agent identity is stable across observations: the Gateway hashes the caller key for the
backend id and assigns an `A1`..`A8` short id per GUI session. The add-on defaults to one blue
colour, can use the Gateway's per-agent palette through a preference, can show or hide short ids,
and keeps per-agent hide toggles local to that Blender instance. Its N-panel lists connected
agents with their last activity and a per-row visibility button. The DSH Web client mirrors the
same rows in a right-sidebar tab refreshed from `GET /host/state`; the tab type also contributes
a right-sidebar guide entry, and `/blender-presence` opens the tab without submitting a prompt.
Session presence queries read the same rows from the Gateway, so a read-only query and the
viewport overlay cannot disagree.

### Persistent home and layered configuration

Every profile resolves a private home independently from the shared root. Private home priority is `DSH_BLENDER_HOME` (explicit, no profile mode), else host-injected `DSH_BLENDER_PROFILE_HOME`, else `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` for the host profile (or the legacy `$DSH_HOME/dsh-blender` / `~/.dsh/dsh-blender` when no profile identity exists). The shared root is `DSH_BLENDER_SHARED_HOME`, else `$DSH_HOME/dsh-blender`, else `~/.dsh/dsh-blender`; overriding it never moves the profile home, profile lock, or queue/jobs. Resolution happens once per process (`runtime/home.ts`); `ensureHomeLayout()` idempotently creates `logs/`, `state/`, `jobs/`, `sessions/`, `queue/`, `cache/`, and `vision/`, then probes a real write. It runs from plugin `apply()` and from Gateway startup, never at import. An unwritable root returns a structured `home_unwritable` error instead of falling back to the package directory or the OS temp dir; doctor exposes it as `config.home.layout = {code, path, reason, fix}`, read-only ops keep working, and write-heavy subsystems (for example the render cache) skip their own directory instead of failing the whole process.

In profile mode the plugin acquires a single-writer lock at `<profile home>/.dsh-blender-profile.lock` at the front of `apply()`, before any home write or Gateway spawn. The lock records hostId, pid, processStartedAt and an ownership token; a live second host fails closed with `profile_in_use`, while a stale lock is reclaimed only after proving the pid is dead or its start time differs (an unreadable start time fails closed). Same-host reload waits a bounded time for the previous disposer. Explicit `DSH_BLENDER_HOME` and legacy homes take no profile lock and do not support concurrent hosts. Host identity comes from DSH-injected `DSH_HOST_ID` or a stable derivation of profile, pid and process start time. Each host publishes its own endpoint record at `<shared root>/runtime/host-<sha256(hostId)[:16]>.json` (strict schema, loopback only, 4 KiB limit, 5 s heartbeat, 20 s TTL, atomic write); add-ons read these records without writing the shared directory.

The jobs service (`runtime/services/jobs`) is the single owner of queue state and job identity: `JobStore` persists one snapshot at `home/queue/queue.json`, new ids are `job-<uuid>`, and `/job` is one surface with canonical `start`/`status`/`wait`/`collect`/`cancel`/`list`/`perf` ops (`submit`/`kill` are input aliases). `home/jobs/index.jsonl` is imported once, reconciled and then read-only; imported `run-` ids stay queryable but cannot be canceled. `runtime/execution/ledger` is a view over the store, not a second writer; synchronous headless runs
publish a `job-` row and apply the terminal transition there too, so `/job` can query them.


`runtime/capabilities/process-supervisor.ts` is the single child-process boundary. It resolves the executable/PATH without spawning, owns the timeout, bounded stdout/stderr capture, tree kill (`taskkill /T /F` on Windows, process group on POSIX), the per-App pid table under `home/state/supervisor/pids/`, and orphan cleanup. Launch, workers, headless, job executors, vision and display call it instead of `child_process`; the only synchronous probe exemptions are declared in `scripts/check-process-boundary.mjs`.

Queue state, the job ledger, job artifacts, sessions, render-cache entries and the profile DNN runtime snapshot live under the profile home; shared runtime records and shared visual assets live under the shared root. Legacy `dsh-blender-rt` directories are read-only compatibility sources and are never deleted. In profile mode old shared-home `queue`/`jobs`/`config`/`state`/`logs` and old `vision/runtime.json` are preserved read-only, never copied across profiles or automatically read as runtime fallbacks; when the default shared root overlaps the legacy root, existing shared models/venv/cache remain reusable under the shared-asset rules. `workDir` remains a deprecated alias for the temporary-artifact directory and defaults to the profile home; `DSH_BLENDER_WORKDIR` no longer moves persistent data.

Configuration is merged in layers (`runtime/config/load.ts`): built-in defaults, the package `dsh-blender.config.json`, the current profile home config, explicit `DSH_BLENDER_CONFIG`, the serialized DSH plugin settings (`DSH_BLENDER_PLUGIN_CONFIG`), and per-key `DSH_BLENDER_*` overrides; legacy user/shared config files are not runtime fallback layers. Port/listener keys are resolved only from package, explicit file, and a profile home (never an explicit/legacy home) plus host port source precedence. The plugin-settings layer contains only keys whose value differs from the plugin defaults (deleted or untouched fields are not serialized), so it cannot shadow the home config with stale defaults and `configSource()` reports `home`/`default`/`plugin` truthfully. Later layers win per key and every effective value keeps a source label; doctor reports the layer list, the per-key sources, the resolved home, and the DNN feature flag with its source and lock state. DNN fields are additionally hot-applied through `<profile home>/vision/runtime.json` (host-written atomically with a monotonic revision), which outranks the startup plugin snapshot; `DSH_BLENDER_DNN` stays highest and locks `features.dnn`. The Gateway reconciles that snapshot at `/doctor` and at each `vision_*` boundary; see the vision section below and [配置参考](配置参考.md).

On a profile's first start, while holding the profile lock and before resolving the effective port, host migrates recognized, valid, non-port/listener settings once from the legacy user config and legacy shared-home config into the profile's `dsh-blender.config.json` (legacy shared overrides legacy user for the same key, existing profile keys never overwritten), then writes `.dsh-blender-config-migration.json` last. The port/listener keys (`gatewayPort`, `httpPort`, `workerPort`, `addonHost`, `addonPort`) are ignored and recorded in the marker. The old files are untouched; after success they are never read again, so editing or deleting them cannot change the profile. Failed migration leaves no marker and is retryable via doctor; explicit/legacy homes do not migrate. `doctor` reports legacy paths, migration complete/retryable state and ignored keys.

### Gateway binding, port switching, and add-on reconnect

`src/host/gateway-binding.ts` holds one mutable target behind the unchanged public binding shape (`supervisor`/`client`/`endpoint()`/`ensureReady()`). During a switch the control layer records a phase and makes consumer requests fail fast with `switch_in_progress` (HTTP 409, `retryable: true`) rather than reaching the old or new Gateway; `health()` stays raw for supervisor probes. The port-switch transaction in `src/host/port-switch.ts` queries occupancy (`switch_occupancy`), sets the switching guard (`switch_begin`), stops confirmed sessions with host-scoped `/lease` actions (`switch_release`/`switch_stop`), stops the old Gateway and waits for its port to free, starts a new Gateway with a boot guard, atomically commits profile config and the shared endpoint record, then activates it with `switch_end` and swaps the binding. Confirmation discloses interrupted headless jobs/vision workers and reports stopped sessions truthfully: sessions are not restored automatically.

The switch is exposed only through owner-only web RPC `gateway-port-get` / `gateway-port-set` on `/dsh-blender` (no standalone Gateway UI); failures use the common error envelope with stable `details` fields (`switch_in_progress` phase/startedAt/targetPort, `switch_failed` failedStage/retryable/recovery, `confirmation_*` occupancy, `gateway_unreachable` operation/targetPort/cause). A failed switch stops any new Gateway and restores the old Gateway/config/shared record where possible; it never reports the new port active. Every Gateway child is tied to the host process lifetime: if the host exits or crashes, old and replacement Gateways terminate with no guard, listener or orphan; the next start uses the committed profile config and rebuilds shared records without synthesizing sessions. Process supervision uses the App-level `ProcessSupervisor` pid table and tree kill for cleanup.

The add-on reads the shared registry through `DSH_BLENDER_SHARED_HOME` or its own `shared_home` preference (env wins) and validates file names, schema, TTL, loopback address and port. Preferences are written only on Blender's main thread as an immutable snapshot; the connection thread only reads that snapshot and reports a bound-host port change through a callback. The main-thread state machine surfaces confirm/reject actions by default (`auto_follow` default off) or follows automatically when enabled; explicit env/manual port locks suppress prompts, and unbound connections never prompt. Selecting a host clears the manual port and a manual port clears the binding; old non-zero manual ports remain manual. Discovery and reconnect do not change the add-on protocol version.
### Render passes and the render-pass cache

`blender_run(kind="render", passes=[...])` is the only path that produces per-frame pass
artifacts and the only path the render cache touches; omitting `passes` keeps the 3.1
behaviour (one beauty output, no manifest, no cache lookup).

- Host validation (`src/tools/run/execute.ts`): `RENDER_PASSES` is the closed set
  (`beauty`/`depth`/`normal`/`object_index`/`alpha`); empty arrays, duplicates and unknown
  names are rejected before the job is posted, and `passes` is accepted only for `render`
  (a `render` job still takes no script).
- Executor (`runtime/services/jobs/executors/spawn.ts`): with passes, `buildJobArgs` writes two
  fixed files into the job temp dir — `render_passes.py` (the embedded script exported as
  `RENDER_PASSES_PY` by `runtime/services/jobs/render-passes-script.ts`; it lives in TypeScript
  because `blender/python/dsh_blender_runtime/*` is a registered Python domain with a frozen module list) and
  `render-config.json` (passes, frames, outdir, camera, resolution, samples, engine, format) —
  then launches `blender -b --factory-startup <file> --python render_passes.py -- <config>`.
  This branch forwards no caller Python and no `--python-expr`, and adds no `-s/-e/-a`.
  The script enables the view-layer passes, builds one compositor File Output per pass
  (`beauty` in the requested format; depth = Z mapped to `[0,1]` as 16-bit PNG; normal =
  `n*0.5+0.5` as 8-bit RGB in camera space; `object_index` = IndexOB divided by 65535 as
  16-bit PNG with a stable `(name,type)`-sorted `pass_index` map; alpha 8-bit), writes
  `manifest.json` last, and prints one `PASSES_DONE {json}` line. A requested pass that
  produced no file is listed in `degraded`; fatal setup problems emit `PASSES_ERROR`
  (e.g. `pass_unsupported`). Non-beauty passes are written with `view_transform="Raw"`, so
  consumers must read them as Non-Color. `object_index` is Cycles-only on every supported
  Blender: 4.2 / 4.5 / 5.x expose no Object Index output under EEVEE or Workbench (4.x keeps
  the socket name but `outputs.get()` resolves only for Cycles; 5.x rebuilds the outputs per
  engine and names it `Object Index`). That is an engine precondition, not a version
  difference — the failure is the same structured `pass_unsupported`, never a silent
  all-zero or all-one index image. The Python text is one program split across
  `render-passes-py-setup.ts` (scene preparation + compositor graph) and
  `render-passes-py-capture.ts` (per-frame capture + entry point) purely for the per-file
  line budget; `render-passes-script.ts` concatenates both. Blender 4.2/4.5 use
  `scene.node_tree` + `base_path`/`file_slots` + `CompositorNode*` math nodes, while 5.x
  needs `scene.compositing_node_group` + `directory`/`file_name`/`file_output_items` +
  `format.media_type="IMAGE"` + `ShaderNode*` math nodes; the script branches internally so
  the manifest contract stays identical (verified by `npm run test:e2e:passes` on 4.2/4.5/5.2).
- The manifest is the only decoding contract (`manifestVersion`, per-pass dtype/range/
  colorspace/encoding, depth near/far + formula, normal coordinate space, object-index map);
  receipts carry paths, sizes and digests only — never pixel arrays or base64.
- Cache (`runtime/services/jobs/render-cache-key.ts` + `render-cache.ts`, wired in
  `runtime/services/jobs/queue.ts`): the key is sha256 over canonical JSON of the scene
  identity (path, size, mtime), frame, camera, resolution, samples, engine, sorted pass set and
  manifest version. A hit creates a `completed` job with `result.cache.hit` and artifacts
  pointing at the cache, without admission and without spawning Blender. A miss renders into
  `home/cache/render/.staging/<jobId>/`; on success each frame directory is renamed atomically to
  `home/cache/render/<key>/` (manifest pass paths are rewritten to the new home), the index in
  `home/cache/render/index.json` is written temp-file + rename, then TTL/LRU pruning runs. Staging
  lives inside the cache tree on purpose: `home/queue/staging` is the legacy render work root (still
  used for job temp files), is never cleared by the cache, and may belong to another live Gateway.
  Failure, cancellation, an incomplete manifest or one entry over 2 GiB never writes an index
  entry: artifacts move to `home/jobs/<jobId>/` (and are copied to a caller `outdir` when one
  was given) and the receipt carries `cache_skipped`. A corrupt index rebuilds empty; a hit
  whose manifest/artifacts disappeared deletes that entry and falls back to a miss.
- Limits are read once at Gateway start from `cache.render.maxEntries|maxBytes|ttlDays`
  (defaults 8 entries / 4 GiB / 7 days; documented ranges 1–32 / 512 MiB–16 GiB / 1–30 days).
  Out-of-range values fall back to the documented default and are surfaced by doctor, never
  clamped.

### Vision worker and DNN runtime snapshot

`runtime/vision/` owns the long-lived Python worker and the DNN configuration state machine. The host exposes no new HTTP route: the owner-only `/dsh-blender` RPC multiplexes `virtual-gui`, `permission`, `dnn` (`src/features/dnn/config.ts`) and the Gateway port RPCs. The host writes `<profile home>/vision/runtime.json` atomically with a monotonic revision and no secrets; the Gateway only reads it, at `/doctor` and at each `vision_*` boundary, and reconciles. Fields that need a new worker (`vision.python`, `vision.venv`, `backend`, `device`) use two-phase switching: idle applies immediately, whereas in-flight requests keep the old revision and new worker-backed calls get `dnn_config_switching` (retryable). A failed start keeps the old active configuration and reports `dnn_config_switch_failed` with a pending revision that can be cancelled or rolled back. Changing only `features.dnn` or `vision.model` does not restart the worker.

The shared visual assets live under `<shared root>/vision/` (models, `models.yml`, labels, managed venv, cache, the single cross-process `install.lock`, install state/log and notices), while each profile keeps only its runtime snapshot, active model selection and private caches. A profile reuses matching shared model files instead of copying or re-downloading them; other profiles' selections never change a profile's default (`yolov5n`). `features.dnn` defaults off and there is no automatic download or model substitution: only human-confirmed fixed YOLOv5 presets may be downloaded; the legacy `models.yml`/`vision_detect` path is YOLOv5 only, while general models use `model.json` manifests via `vision_infer`; missing default models fail explicitly (`vision_model_unconfigured` / `vision_model_missing`) with no automatic download. All shared model/manifest/venv writes serialize on the one `install.lock` with atomic renames and never overwrite existing same-name manifest keys; legacy shared vision assets (models, venv, cache) stay in place and remain reusable. Probe is a one-shot Python process with a 10 s timeout; it validates imports, execution providers, and `models.yml` without loading ONNX, writing snapshots, or using the network. Model downloads are host-side and single-concurrency, use `.part` → byte/SHA-256 check → atomic rename, and never bypass the pinned URL table.

### Vision ops and pass analysis

The eight `vision_*` ops are host-local and session-free: `runtime/vision/dispatch.ts` validates every
argument (local existing file paths only, 64 MP decode ceiling, bounded ROI/object lists), applies the D6
gate order for worker-backed calls (`dnn_disabled` → `dnn_config_switching` → `dnn_config_switch_failed`
→ custom-env/backend/device errors → `dnn_no_model`), and then either serves the request itself
(`vision_status`, `vision_help`, `vision_pass`) or forwards it to the single worker through the manager.
`runtime/core/plan-dispatch.ts` short-circuits the same eight names before any session resolution, so a
`vision_*` call never becomes `stage=session`, never starts Blender and never reaches `execute_code`.
The `/plan` route treats them as host-local read-only ops: `PLAN_HOST_LOCAL_OPS` in
`runtime/catalog/data.generated.ts` is consumed by `runtime/http/lease-store.ts`, so they take no lease, need no
session, and require no `write_scope` grant.
Worker-backed Python op modules (`analyze.py`, `compare.py`, `detect.py`, `track.py`, `selftest.py`) live
under `runtime/vision/worker/` next to the protocol/models/inference modules; each exposes
`run(args, ctx)` and raises `VisionError(code, stage, message, fix, retryable, details)`, which the worker
main loop turns into the standard failure envelope and echoes `configRevision` on success.

`vision_pass` is pure host TypeScript (`runtime/vision/pass.ts`) with a bounded PNG decoder
(`runtime/vision/png.ts`): it reads 1–240 render `manifest.json` files, validates the manifest contract
(version/frame/resolution/pass dtype+range/near+far/normal space/object mapping, and pass paths confined to
the manifest directory), decodes depth to meters (`near + (v/65535)*(far-near)`), normals as camera-space
unit vectors, object_index through the manifest mapping (0 = background) and alpha coverage, and returns
bounded per-frame statistics plus cross-frame aggregation. Raw pixels, depth, normals and index arrays are
never returned. A pass missing from a manifest is `vision_pass_manifest_invalid` unless that frame listed it
in `degraded` (then the frame carries a `frame_degraded` warning and its other passes are still analysed); a
pass requested by the caller but absent from every manifest is `vision_pass_unsupported`. Object ordering is
a visible-coverage/median-depth approximation, reported as such, never a hidden-surface reconstruction.

### Asset library and Asset Browser (asset family)

The `asset` family adds six planning ops — `asset_save`, `asset_list`, `asset_get`, `asset_import`,
`asset_selftest`, `asset_help` — with no new model tool, addon command or HTTP route (6 tools /
37 families / 246 ops; one asset GUI dispatch route makes 43 GUI dispatch routes). Every reference is
a uniform `AssetRef` with fields `{source, library, id_type, name}` and four local sources: `dsh`
(managed `<profile home>/assets`, passed to the addon as `settings.assets.root` and to headless as
`DSH_ASSET_ROOT`), `user` (registered writable Blender asset library), `essentials` (built-in
Blender Essentials, local and importable) and `current_file` (live GUI file). `library` is an
absolute `.blend` path when available or `null` for current-file/built-in Essentials cases; `id_type`
is one of the 36 assetable Blender ID types verified on Blender 4.2.23 (KEY, LIBRARY and WINDOWMANAGER are non-linkable and rejected by asset_mark in 4.2.23; see task 6.1a). The managed root is derived from the profile private
home; there is no host `assetLibraryDir` config key. Refs/selection inputs reject `sourceVersion`,
`thumbnail` and pixels; `asset_not_local` is returned only by the add-on send boundary for
online/not-downloaded items and never for Essentials or `asset_import`.

`runtime/core/plan/asset/` serves `asset_help` locally and runs file-library `asset_list`/`asset_get`
synchronously through the existing headless path (no new HTTP route; 60 s bound with structured
`asset_query_timeout`/`blender_exe_missing`/`asset_query_failed` failures). `current_file` list/get
are session-read operations routed to the GUI addon. `asset_save`, `asset_import` and
`asset_selftest` are write-gated ops served by the shared Python `workflow.asset` module in both GUI
and Gateway. Saves only create new files (never overwrite), use atomic placement with temp files plus
`os.link`/`O_EXCL` fallback and race handling, refuse the current file as target, sanitize Windows
reserved names and illegal characters cross-platform, plan `-2..-100` suffixes, and treat thumbnails
as best-effort with a structured thumbnail receipt. If temporary unlink fails after a successful
save, the save still succeeds and returns a warnings entry with code `temp_cleanup_failed` and
`message`; scans ignore `.tmp-*`. The add-on resolves the target Blender library and subfolder through
its own preferences (`asset_library_name` default `DSH Assets`, `asset_subfolder`, read-only
`resolved_library_path`). A user-selected external library owns the saved asset; the
`register_target_provider` / `SaveTarget` seam keeps the Python saver independent of addon
preferences or host config. `asset_import` appends or links 1–20 local refs, rolls back newly created
data on failure, returns `asset_already_in_scene` when already present (no `.001` copy), and imports
Essentials locally. `asset_selftest` runs an isolated save → list → get → import loop in a temporary
directory and cleans up without touching real libraries or the scene.

`asset_list`/`asset_get`/`asset_help` are in `readOnlyOps` and `sessionFreeOps`, but the generated
args-aware policy gives `asset_list.source=current_file` and `asset_get.ref.source=current_file` a
`sessionRead`/`needsSession` mode that requires a ready GUI session even when `dry_run=true`; host
`opGateMode`, Gateway middleware and `/plan` all consume the same args-aware result. `asset_save`,
`asset_import` and `asset_selftest` remain behind the normal write gate. `asset_get` attaches at most
one image by default and always best-effort unlinks its returned temporary PNGs (success, read/save
failure or explicit `attach_images:false`) with `toWslPath` compatibility; cleanup failure is
diagnostic only. Asset lists and metadata never return pixels in JSON; temporary PNGs live in the OS
temp directory with `dsh-asset-*.png` names.

The add-on `DSH Assets` panel in the Asset Browser sidebar (`FILE_BROWSER`/`TOOL_PROPS`) reads
`context.selected_assets`, shows names/id types/source labels/paths and multi-select counts, disables
sending at 0 or 21+ with a max-20 hint (never truncates), catches draw errors via `log_panel_error`,
and is read-only (no scene/selection/thumbnail/version work). `dshbb.send_asset_to_dsh` polls 1–20
and reuses the existing `/host/selection` POST via `build_asset_payload`/`send_asset_to_dsh` with
`selection.kind=asset`, active-first deduped refs and optional metadata tags only. The host
`selectionstore` validates `kind=asset` wholesale: 1–20 refs, four sources, 36 host id types, name
non-empty and at most 200 chars, `library` null or at most 500 chars with absolute-path form for
`dsh`/`user`, optional tags max 20 with each item at most 100 chars and deduped; any violation returns
structured `invalid_asset_selection` (HTTP 400) and does not advance `seq`. Server-derived
`count`/`names` come from cleaned refs; legacy objects/collection behavior is unchanged. Web and TUI
share the `selectionMessageText` asset plain-text draft; TUI additionally uses `selectionChipTitle`, while DSH desktop/Web `InputActions.insertText` inserts plain text without creating a native reference chip.

### Animation analysis (animation family)

`blender/python/dsh_blender_runtime/animation/` is one of the seven Python domains: a lazy `__init__.py`, the `animation/animation/` package (common, plan, metrics, report, selftest, help, api) and the `animation/motion/` package. `contracts/source/python.json` declares the module and `pyproject.toml` adds
`animation` to the exhaustive import-linter layer, so the domain is a sibling of the other four application domains with
no cross-domain imports. `animation_report` samples the evaluated depsgraph frame by frame
(`Object.matrix_world`, `PoseBone.matrix`) — never `Action.fcurves` — and restores
`frame_current`/`frame_subframe` in a `finally` block; `animation_selftest` builds a temporary
keyframed object/armature and removes it in `finally`; `animation_help` exposes generic options only
(no rig-profile examples or control/mechanism/DEF role inference).

GUI routing lives in `contracts/source/dispatch.json` (`prefix: animation_`, `addr: animation.animation`,
`preload: animation.animation`); `scripts/gen-routes.mjs` validates the address against
`blender/python/dsh_blender_runtime/generated/registry.py` and renders it, and `K.api("animation.animation")` imports
`dsh_blender_runtime.animation.animation` and returns its module-level `API` (the package `__init__` re-exports
it from `animation/animation/api.py`). Session semantics are
three-state: `animation_report` and `animation_help` are listed in `PLAN_SESSION_READ_OPS`, so the
host still resolves a ready GUI session (even for `dry_run`) while the route gate runs
`LeaseStore.gate(..., { readOnly: true })`; they never take the write lease or a scope grant and are not
in `READ_ONLY_OPS` or `PLAN_READ_ONLY_OPS`. `animation_selftest` mutates the scene and stays behind
the normal write gate. Limits (240 samples, 16 objects / 16 contact bones / 16 intersection objects,
64 bones / 64 contact intervals / 64 intersection pairs, 240 reference frames, 200k triangles per
frame) and the metric definitions are documented in [docs/animation-analysis.md](animation-analysis.md).

### Failure semantics

`shared/protocol/failure.ts` is the constructor for new failures: `failure(code, details, opts)`
looks the code up in `contracts/source/errors.json` (stage, HTTP status, retryability, fix) and
`failureFromUnknown()` always maps an exception to `internal_error`/`stage=internal`; it never guesses
a stage from message text. `runtime/http/response.ts` serializes the object it is given. Legacy
addon/route shapes are normalized exactly once, in `runtime/http/legacy-envelope.ts`, by
`normalizeAvailability` from `shared/protocol/legacy.ts`; the seven shapes are pinned in
`tests/fixtures/failure-corpus.json`. Gate and session rejections use
`failure(..., { legacyAliases: true })` so the typed envelope still carries `error`, `hint`, and
`code` for 3.0 clients. Op-level `ok:false` results from `/plan` and `/job` are never rewritten by the
HTTP edge.

## 4. Python domain library (blender/python/dsh_blender_runtime/)

Python code is grouped into seven public domains, not a flat file list, plus the internal `modeling`
domain that sits between the application domains and `workflow` (declared in
`contracts/source/python.json` and the import-linter layers contract; see
[docs/modeling/architecture.md](modeling/architecture.md)):

- kernel: act, boot, dispatch, engine, errors, facts, kit, offline bootstrap, paths, result, runner,
  session, worker;
- workflow: asset, audit, contract, evalharness, gate, pipeline, plan, presets, txn;
- geometry: blockout, faceeval, generator, geo, mesh_fix, sculpt, shapegen, shapesolve, surface,
  sweep, uv_tools;
- assembly: assembly, clearance, human, vehicle;
- render: calib, imgtools, material, montage, perf, qc, qc_render, render_guard, view, visualreport;
- export: deliver, open3d_check, printcheck;
- animation: animation, motion.

`contracts/source/python.json` is the declaration source. It names each public module's target domain,
form (single file or package), the five non-address loaders/guards (`engine`, `kit`,
`offline_bootstrap`, `open3d_check`, `worker`), and the package list. `scripts/gen/python-registry.mjs`
renders `blender/python/dsh_blender_runtime/generated/registry.py` and
`shared/protocol/addresses.generated.ts`; `generated/registry.py` is the only Python registry. There is
no modules.json, no hand-written second table, and no flat `runtime/<name>.py` fallback. The declared
form is enforced: a file-form module with a package on disk (or the reverse) fails the runtime-layout
gate row.

A public module keeps the stable name at
`blender/python/dsh_blender_runtime/<domain>/<name>/__init__.py` for packages and
`.../<domain>/<name>.py` for single files. It exports a module-level `API` and `__version__`;
`K.api("<domain>.<name>")` imports it and returns `API`, and `preload` values use the same address.
There is no `_impl` implementation package and no `_facade.py` helper: package modules import their
implementation submodules directly and define `API` in one of them. Addresses are validated at the
host boundary, so `K.api("<domain>.<name>_impl")` is rejected.

The layers contract is exhaustive and directional: `kernel` is the foundation, `workflow` sits above
it, and the five application domains (`geometry`, `assembly`, `render`, `export`, `animation`) may
import both but never import each other. Cross-domain services that need a bpy scene or a delivery
context (view capture, `render.qc`, `geometry.geo`, `export.deliver`) stay runtime lookups through
`K.api("<domain>.<module>")`, which is why those edges do not appear in the import graph. The only
declared exception is the package-root helper `_migration` (retired-attribute hints); path facts
live in `K.paths` (`kernel/paths.py`), not in a package-root shim. A module under
`blender/python/dsh_blender_runtime` that is not listed fails `npm run check:python-imports` until its
domain is declared.

The addon manifest digest is implementation-wide: `settings_manifest.py` and
`runtime/transport/settings.ts` hash every shipped `.py` under the package root, keyed by relative
path with `/`, and exclude `__pycache__` and non-Python files. Both sides use the same walk and the
same algorithm; a nested generated file or an EOL-only change is a real manifest change.

## 5. Blender addon (blender/addon/dsh_blender_bridge/)

The addon is a package, not a single file. Its modules are split into connection, session, dispatch,
commands, state, protocol, selection, recorders, assets, integrations, and UI layers. `command_registry.py`
is gone; `protocol/commands.py` is the declaration and `generated/commands.py` is the projection. The release artifact is a deterministic zip built from that
package.

The addon version is 2.2.0 and protocol is 13; it installs only as a Blender extension. A
register/unregister round trip is part of the tests.
`blender/addon/dsh_blender_bridge/protocol/commands.py` is the only command declaration; the
generated projections are `generated/commands.py` and `runtime/catalog/commands.generated.ts`.
There are 25 registered commands plus the transport-only `ping` (26 wire commands). `get_addon_info`
derives its handshake capabilities from the generated `COMMAND_NAMES`, and the host catalog is
parity-checked in both directions against it.
The launcher and plugin refuse an incompatible protocol and name the expected addon version. Existing
users migrate by removing the old single-file addon and installing the release zip; the backend and
protocol do not change during that migration.

The addon has two enforced internal boundaries: `assets.io` may not import `commands`, and
`ui.panels` may not import `integrations`. Both are import-linter contracts in `pyproject.toml`.
The Asset Browser sidebar (`ui/panels/asset_browser.py`, `DSHBB_PT_AssetBrowser`) and
`dshbb.send_asset_to_dsh` are thin read-only adapters over `commands.selection`; sending reuses the
existing selection POST and adds no wire command. Add-on preferences expose `asset_library_name`
(default `DSH Assets`), `asset_subfolder` and read-only `resolved_library_path`; the SaveTarget
provider seam is registered lazily before GUI execution.

Credentials have one owner: the add-on preferences. `config.get_credential` reads a process-local
session override (the Hyper3D free-trial button), then the preferences, then the `DSHBB_*` environment
variable with the legacy `BLENDERMCP_*` name as fallback. There is no Scene-property mirror: a saved
.blend cannot silently override the stored key, and the panels point at preferences instead of
rendering a second editor.

The add-on also holds endpoint preferences (`gateway_port=0` unset, `bound_host_id`, `bound_port`,
`auto_follow=false` default, optional `shared_home`). It discovers active hosts read-only from
`<shared root>/runtime/host-<sha256(hostId)[:16]>.json` (`DSH_BLENDER_SHARED_HOME` overrides its
preference), validates schema/TTL/loopback/port/file name, and presents multiple hosts plus bind,
manual-port, and confirm/reject controls in the N-panel. Preferences are written on the Blender main
thread and published as an immutable snapshot; the connection thread only reads that snapshot and
reports bound-port changes through a callback. `auto_follow` is off by default, explicit env/manual
port locks suppress prompts, and unbound hosts never prompt. This discovery/reconnect layer does not
change the handshake or protocol version (still 2.2.0 / protocol 13).

## 6. Build, package, and release

- npm run build regenerates the route tables from contracts/source/dispatch.json, then runs one
  `tsc -b tsconfig.build.json` over the `shared`, `runtime`, and `src` composite projects and builds
  the client bundle.
- lib/ is generated and is not committed; source code imports source or `#shared`, never `lib/`.
- The build graph is `shared -> runtime -> src`; `tsc -b` owns ordering and `lib/` is only an output.
- prepack builds lib/; the build-check gate row verifies the artifact.
- CI workflows only install toolchains and call `npm run gate`; the gate table is the single CI signal.
- npm pack produces the published tarball from a positive allowlist: `lib/` (entry, client bundle, compiled JS/declarations), the Blender python tree and extension zip, the vision worker/requirements/GPU-DIY asset, the Windows helper under `vendor/`, skills, and the root documentation/config files. `docs/`, `tests/`, `src/`, and TypeScript sources are excluded.
- The extension zip is built from blender/addon/dsh_blender_bridge/ and attached to the release.
- npm run smoke:install installs the tarball into a clean directory and checks that the entry loads,
  the Gateway starts from lib/runtime/gateway.js, and doctor returns kind=ok.
- Production package dependencies are exactly `@napi-rs/keyring@2.1.3` (with its platform native package), `pino@10.4.0`, `pino-roll@4.0.0` and `prom-client@15.1.3`; `pino-pretty@13.2.0` stays a devDependency only for `npm run logs:pretty` and is never installed or loaded in production. `lib/runtime/diagnostics/cli.js` and the addon zip (containing `log_setup.py`) ship in the tarball. Clean-install smoke (`npm run smoke:install`, with pure contract checks in `scripts/checks/install-smoke-contract.mjs`) installs the tarball `--offline` from a prepared cache of the pinned runtime dependency closure without substituting the repository `lib/` or `node_modules`, resolves all four runtime dependencies at their exact versions plus the keyring native package, rejects `pino-pretty` from the production install, writes a valid JSONL event through the installed logger from an unrelated cwd, and runs the installed diagnostics CLI `--help` from that unrelated cwd.
- Release is a separate, human-owned gate: the foundation can be complete before release is approved.

The package must never ship backend TypeScript sources, a committed lib/, a legacy single-file addon,
or a venv/node_modules tree.

## 7. Test layers

Four layers, with a different job each:

- Unit: Vitest and pytest under `tests/unit`, excluding the contract directories; no Blender, no
  network, no real display. Host uses fake DSH/addon; Python uses fake bpy stubs for pure logic.
- Contract: `tests/contract`, `tests/unit/js/contract`, and `tests/contract/python`. These freeze the
  public surface from fixtures (`capability.lock.json`, `public-contract.json`) and may not read
  hand-written source; generated-file reads are whitelisted by the scanner.
- Integration: real backend HTTP and in-memory or fake addon; route, lease, job, and server behavior.
- End-to-end: real Blender 4.2 LTS headless and GUI. The native runner loads modules inside Blender,
  resets the scene per test, writes JSON, and the host pytest launcher asserts the report.

`scripts/checks/test-layers.mjs` owns the collection ranges and enforces the layer rules;
`tests/expected-fail.json` is the owned ledger for existing violations. Every entry carries an owner
and an expiry, `--write` preserves them, and `--check` fails on a new violation, a stale entry, an
expired entry, or an unowned entry. `tests/README.md` documents the schema and lifecycle.

Python static checks are part of the same quality surface: ruff over every tracked Python root
(`blender/python/dsh_blender_runtime`, `tests`, `blender/addon/dsh_blender_bridge`, `scripts`, `docs/examples`), plus a narrow
pyright scope over pure-logic runtime modules. The pyright scope is explicit; it is not a claim that
all runtime Python is typed. There is no checked-in ruff baseline: every violation fails the gate.

## 8. Quality gates and invariants

These are the rules that protect the architecture:

- 6 tools / 7 capabilities / 37 families / 246 ops / 25 addon commands / 29 routes / protocol 13 stay stable unless a
  declared migration changes them. The 25 addon commands are the registered dispatch surface; the
  transport-only ping is the 26th wire command.
- src/index.ts stays entry-only; production files stay under the line budgets enforced by the
  structure gate row.
- The public surface is two registered facades (`src/index.ts`, `runtime/engine.ts`) whose exports and
  consumers are inventoried in `config/facades.json`. The no-shims gate row fails on an
  unregistered facade export, a stale registration, a wildcard export, or a retired file that
  reappears; other multi-statement re-export barrels need a `kind=single-line-reexport` exception.
- Functions target <=80 lines and never exceed 120. The 80-120 soft band is a registered debt
  ledger, not a warning: every band function has an entry in config/function-budget-allowlist.json
  with a classification, a real reason, the class owner, and a future reviewBy. The function-budget
  gate row fails on an unregistered, unclassified, expired, or stale entry, and cannot
  waive a function over 120 lines; the classes are dispatch-table, linear-pipeline, generated-catalog,
  orchestration, formatting, validation, parsing, and integration-io (see [Exceptions](#exceptions)).
- blender/python/dsh_blender_runtime implementation files stay <=1,000 lines; TS and addon files stay <=600 lines. Path-level
  size exceptions live in config/exceptions.json (kind=file-budget, with reason/owner/reviewBy) and are
  checked by the exceptions gate row; the plan catalog data table runtime/catalog/data.generated.ts is the
  single registered one.
- Every Python module is in `contracts/source/python.json`; there are no flat shims and no second registry.
- No explicit any in foundation host/runtime files; type debt is a ledger, not a whole-file exemption.
- Coverage floors are enforced by the coverage-check gate row; E2E scenario coverage is separate from line coverage.
- Every behavioral change needs a failing test first and evidence in the pull request.

### Static scope and import boundaries

Python scope and import boundaries are enforced at three points:

- `npm run check:python-static` runs ruff over every tracked Python root (`blender/python/dsh_blender_runtime`, `tests`,
  `blender/addon/dsh_blender_bridge`, `scripts`, `docs/examples`), asserts that every tracked `.py`
  lives under one of those roots, and asserts that every include in `pyrightconfig.python.json` and
  `pyrightconfig.extension.json` exists, is a file, and is unique. There is no ruff baseline and no
  per-file waiver.
- `npm run check:python-imports` runs import-linter with the contracts in `pyproject.toml`. `kernel` is the
  foundation layer, `workflow` sits above it, and the five application domains (`geometry`, `assembly`,
  `render`, `export`, `animation`) may import both but never import each other — cross-domain services stay `K.api("<domain>.<module>")`
  lookups. The layers contract is exhaustive: a module under `blender/python/dsh_blender_runtime` that is not listed fails the
  contract; the only declared exception is the package-root helper `_migration` (retired-attribute
  hints); path facts live in `K.paths` (`kernel/paths.py`). The two
  addon contracts forbid `assets.io` from importing `commands` and `ui.panels` from importing
  `integrations`; the latter checks direct imports only to match the current import chain.
- Adding a Python module means placing it under an existing root and domain. Adding a domain means
  registering it in `contracts/source/python.json` and in the layers contract; the exhaustive check fails
  until both are updated. Do not add a per-file waiver: fix the import instead.

TypeScript boundaries use `eslint-plugin-boundaries` in `eslint.config.mjs`:

- src subdirectories and the runtime subdirectories are elements; root-level source files are file
  categories (`entry`, `constants`, `plugin` for src; `runtime-root` for runtime). The
  `boundaries/dependencies` matrix is default-deny, and `boundaries/no-unknown-files` rejects a file
  that belongs to no registered element or category. `eslint-import-resolver-typescript` resolves
  `.js` specifiers to `.ts` before classification, so the matrix sees real targets.
- `src/surfaces/web/**` is a separate TypeScript project (`tsconfig.web.json`: DOM + React types)
  bundled by esbuild into `lib/client.js`.
- `src` and `runtime` may not import any `lib/` path directly; cross-process primitives live in
  `shared/` and are imported through `#shared`. The `shared/` block is the mirror rule: it may import
  node built-ins and shared-internal files, never `src/`, `runtime/`, or `lib/`. The removed bridge
  exception is not coming back.
- Adding a TypeScript directory or root file means registering it; adding a cross-element import means
  updating the matrix. There are no per-file waivers; the previous ad-hoc boundary checker is retired.

### Comment conventions

New and changed file and module headers describe what the file is responsible for now, not the
refactor step that created it. New and changed source comments never cite T*/F*/B*/C* step IDs or
"split from"/"behavior frozen" narratives; when the split history is genuinely useful it is at most
one `History: split from <file> (<version>)` line. Pre-existing headers outside the files a change
touches are cleaned opportunistically when those files are next edited; a one-off baseline sweep is
allowed only when a change declares it explicitly (the terminal-state closeout did, in a
comment-only diff).
Behavior history belongs in [tests/BEHAVIOR_MATRIX.md](../tests/BEHAVIOR_MATRIX.md) and
[CHANGELOG.md](../CHANGELOG.md), not in the implementation comments. Plan IDs are still allowed
where they identify an accepted item in the plan-ID baseline, but they are identifiers, not file
history.

### Contract and routing sources

Cross-process, cross-language and cross-layer facts live in `contracts/source/`: `protocol.json`,
`availability.json`, `dispatch.json`, `catalog.json`, `routes.json`, `op-policy.json`, `tools.json`,
`errors.json` and `modeling.json` (modeling action declarations; see
[docs/modeling/architecture.md](modeling/architecture.md)). `contracts/derived/counts.json` is computed from those sources, the addon command
registry and the committed legacy add-on fixture; `tests/fixtures/public-contract.json` is rendered from it.
`scripts/gen.mjs` is the only generation entry: it reads the sources in a fixed order, writes each
projection next to its consumer with an AUTO-GENERATED header naming the source and its sha256, and
`--check` compares every projection byte for byte without writing. `npm run build` regenerates and
the build row fails on any missing, stale or hand-edited projection; generated tables are excluded
from the size scanners and validated by that row.

- `dispatch.json` is the single GUI routing table (op prefix or exact alias, strip length, python api,
  preload, timeout, ensure hook) and renders `runtime/core/dispatcher/routes.generated.ts`. The
  host-side worker table was removed with the 3.1 worker plan channel: headless work belongs to
  `blender_run(kind="headless")`.
- `catalog.json` renders `runtime/catalog/data.generated.ts`; `routes.json` renders
  `runtime/http/routes.generated.ts` (29 contract paths plus 23 RouteSpec entries with their gate);
  `op-policy.json` renders `shared/protocol/op-policy.generated.ts`; `tools.json` and `errors.json`
  render their `shared/protocol/*.generated.ts` projections; `protocol.json` and `availability.json`
  render both the TypeScript projection and the addon's Python schema.
- `tools.json` is the one source for the six public tool schemas. The `blender_op.op` enum is projected from
the runtime catalog's public `prefix + local name` values, three local meta ops and the action-scoped
`loop`/`opt`/`preset` subactions: 246 raw catalog entries collapse to 245 unique public names, plus 3 meta and
13 unique subactions gives 261 values. The host uses the generated plan-name set for early validation, and each
HTTP subaction route validates against its own group before dispatch. `AttachmentRef` is an expanded object
schema (`attachmentId`, `mediaType`, `bytes`, `width`, `height`; optional `name`) on all six tools; host producers
return that shape directly rather than error strings. `blender_run` preserves the boolean-or-name `camera` union,
plain-object-or-JSON-string `tune.args`, and the full headless field set documented in the tutorial.
- `op-policy.json` separates three axes: no write grant (`readOnly`), whether a real GUI scene is needed
(`needsSession` / `sessionRead`), and membership in the explicit 19-op `sessionFreeOps` allowlist
(including `asset_list`/`asset_get`/`asset_help`, with args-aware `current_file` rules that require a
read-only session even under `dry_run` so `dry_run` never bypasses the session gate). The generated
`planGateMode`, host `opGateMode` and Gateway middleware all consume the same args-aware result. Session-free ops bypass only the `/plan` session gate;
`audit_mesh` and other scene reads still need an attached session without acquiring a write lease, and writes
remain gated. Unknown or cross-action names are rejected as `invalid_params`, not guessed.
- `runtime/core/dispatcher/plan-call.ts` adapts declarative `montage` arguments at the TypeScript boundary:
`images` and the `paths` alias normalize to keyword `paths`, only documented keys pass, conflicts/empty lists are
rejected before sending, and the Python dict result is JSON-serialized in a `LOOP` line. The Python
`montage(paths, cols, tile, out, labels, grid, scale_m)` signature is unchanged.

Python-side parity keeps one more declaration outside `contracts/source/`:

- `contracts/source/catalog.json` is the catalog <-> Python link layer: family -> python api ->
  declared extraction of the literal dispatch table. `contracts/derived/ops.json` is the generated
  projection, and `tests/unit/js/contract/catalog-op-parity.test.ts` fails when a catalog op has no
  generated dispatch row. Host-side families (`host`), host-side ops inside a Python family
  (`hostOps`, each with a reason, for example `shape_search` before the dispatcher), aliases, and
  python-only keys (`pythonExtras`) are declared explicitly; the retired `catalogExtras` field fails
  the parity test, so an advertised-but-undispatchable op cannot pass as known drift.

### Exceptions

Exceptions are owned at two levels; an unowned, expired, or stale entry fails a gate.

`config/exceptions.json` is the path-level registry behind every known file exception in this guide.
Each entry has `id`, `kind`, `path`, `reason`, `owner`, and `reviewBy`; the exceptions gate row
rejects an unknown kind, a missing path, a duplicate id,
a reason shorter than 16 characters, and an expired `reviewBy`. Kinds: `file-budget`,
`function-budget`, `python-static`, `single-line-reexport`, `facade-export`, `doc-path`,
`matrix-row`, `python-private-import`. Eleven entries exist today: the `file-budget` one for
`runtime/catalog/data.generated.ts`; `single-line-reexport` for `runtime/catalog/index.ts` and
`src/headless/receipts/index.ts` (two barrels); and eight `python-private-import` entries for the addon command modules
that reuse private `_polyhaven_*` / `_polypizza_*` helpers from `integrations/*_client.py`.
`tests/integration/python/test_private_import_contract.py` scans the addon with `ast` for every
`_`-prefixed name imported from `integrations/*_client.py`, derives the expected count from
`config/exceptions.json`, and fails on an unregistered pair or a stale entry, so the registry and
the source tree cannot drift apart.
`facade-export` is reserved for the facade registry; `python-static` exists for future owned
static-check waivers but currently has no entries because the static gate has no checked-in baseline.
No `function-budget` entries are used: function-level debt is registered at the second level instead.

`config/doc-links-baseline.json` is the document-side exception list: it freezes five historical
missing path refs (v2.3 host-contract and MIGRATIONS targets). While it accepts missing refs it must
carry `review: {owner, reviewBy, reason}`; the doc-path gate row runs with `--enforce` and fails on a missing,
empty, or expired review, so the frozen links stay owned instead of becoming a silent allowlist.

`config/function-budget-allowlist.json` is the function-level registry for the 80-120 line soft band.
Every band function has one entry keyed `file::name` with a `classification`, `reason`, class
`owner`, and future `reviewBy` (current ledger: 2027-06-30). Classes and their owners:
`dispatch-table` (runtime), `linear-pipeline` (runtime), `generated-catalog` (catalog),
`orchestration` (runtime), `formatting` (host), `validation` (qa), `parsing` (host),
`integration-io` (addon). The function-budget gate row (also run by `npm run test:unit` and
`npm run test:contract`) fails when a band function is unregistered, its classification is unknown,
its owner differs from the class owner, its `reviewBy` has expired, or its entry went stale
(registered but no longer in the band). Functions over 120 lines always fail and cannot be waived.
`node scripts/check-function-budget.mjs --refresh` rewrites the ledger for the current tree, preserving
classified entries and adding new ones as `unclassified`; unclassified entries fail until a real role
and reason are written, so a refresh cannot silently re-bless debt. Design D11 chose registration over
splitting: the band is catalogued by class and no function was split, because none had an
independently cohesive part worth the churn.

### Addon serial queue and startup probes

The addon bridge serializes requests: `AddonClient` sends one request at a time and the next one waits
behind it, so an unawaited background request at the queue head delays every foreground caller by up
to its full timeout. Two places used to pay that tax: the host startup probe (an unawaited
`get_addon_info` with a 3s timeout issued right after connect) and a failed-call diagnose in
`lifecycle.installAddonSend` (about 2.0s, reused by /doctor instead of diagnosing twice).

Current rules: startup only awaits the socket connect (`addon.ensure()`); no informational request is
queued before the first real call. A failed request may attach one diagnosis, and /doctor reuses the
attached diagnosis. The budgets are therefore honest: `ADDON_STATUS_TIMEOUT_MS = 5000` for /status
and `ADDON_DOCTOR_STATUS_TIMEOUT_MS = 4000` for /doctor in `runtime/core/engine-api/doctor.ts`, with
the 12s viewport start budget in `src/constants.ts`. `tests/integration/js/doctor-bounded.test.ts`
pins the behavior: against a half-open addon both endpoints answer with addon attribution, and the
cold call is less than 2s slower than the warm call (measured 2026-11-05: cold/warm /status
7531/7528ms and /doctor 6540/6521ms; before the fix the cold call paid about 3s more:
8983/6026ms and 8495/5526ms). A new background request at the queue head must be avoided or deduped
with diagnose.

### Coverage policy

Coverage is measured with Vitest's single-file mode plus pytest branch coverage, and the gate reads
only `config/coverage-thresholds.json`. The floors were re-baselined on 2026-11-01 when
`@vitest/coverage-v8` moved from 3 to 5: the provider switched to AST-aware remapping, which changed
the measurement scale on the same tree (branch points 3934 -> 6567, executable lines 17819 -> 6294),
so the previous 73.2/68.7/70.4 floors were no longer comparable. Canonical CI run
[41315467806](https://github.com/sixtysevenlf/dsh-blender-plugin/actions/runs/41315467806) at commit
`8299acf` measured JS 71.91% lines / 55.99% branches / 69.5% functions and 67.698 changed lines
against the prior release tag (7724 changed / 2495 missing). Applying the unchanged rule (round down to 0.1pp,
subtract 1.5pp) gives the current floors: lines 70.4, branches 54.4, functions 68, changed lines 66.1.
This is a documented policy change required by the measurement-tool upgrade; no tests or modules were
removed, and the previous "never below the prior floor" rule does not apply across a provider change.
Critical contract modules stay >=90/75; execution-module floors are unchanged except
`runtime/execution/headless/process.ts` branches 60 -> 55.6 (re-measured 57.14). Python pure logic has a recorded
baseline of 82.5/74.36 and floors 80/70; after W1 added `generated/commands.py`, the measured value is
82.07/73.03, above the floors; the baseline is retained. Future ratchets use the next canonical CI run and the manual +2/PR
policy; a floor must not be lowered without a documented policy change in this guide.

## 9. Key choices and consequences

The durable rationale now lives in the [ADR index](adr/README.md); later changes cite an ADR instead
of re-opening these decisions. The former snapshot table is retained only as pointers:

- Strict TypeScript compiled to `lib/`, with source never importing the build output — Superseded by
  [ADR-0009](adr/0009-build-project-references.md).
- One test-layer model and one gate table — Superseded by
  [ADR-0010](adr/0010-test-layers-single-gate.md).
- Ownership directories instead of technical layers — Superseded by
  [ADR-0001](adr/0001-ownership-directories.md).
- Contracts split into source, derived, and generated — Superseded by
  [ADR-0002](adr/0002-contracts-source-derived-generated.md).
- Composition root and side-effect-free imports — Superseded by
  [ADR-0003](adr/0003-composition-root.md).
- One RequestContext, declarative gate, and Failure — Superseded by
  [ADR-0004](adr/0004-request-context-gate-failure.md).
- One job owner and one process supervisor — Superseded by
  [ADR-0005](adr/0005-jobs-single-owner.md).
- Python kernel, workflow, and domains — Superseded by
  [ADR-0006](adr/0006-python-kernel-workflow-domains.md).
- Addon connection, session, dispatch, and command layers — Superseded by
  [ADR-0007](adr/0007-addon-layers.md).
- Host supervisor and one Gateway client — Superseded by
  [ADR-0008](adr/0008-host-supervisor-client.md).
- Declarations do not enter runtime — Superseded by
  [ADR-0011](adr/0011-declarations-not-runtime.md).
- One boundary per migration slice — Superseded by
  [ADR-0012](adr/0012-migration-one-boundary.md).
- Version and compatibility policy — Superseded by
  [ADR-0013](adr/0013-version-and-compatibility.md).
- Language boundaries pass messages, not source — Superseded by
  [ADR-0014](adr/0014-language-boundary-messages.md).
- Blender layout and package name — Superseded by
  [ADR-0015](adr/0015-blender-layout-package-name.md).

## 10. How to change safely

1. Read AGENTS.md for commands and hard rules.
2. For a boundary or contract change, update the code, the catalog/lock, the contract tests, and the
   migration notes together. Routing changes start in contracts/source/dispatch.json and regenerate through
   node scripts/gen-routes.mjs; catalog op changes must also update contracts/source/catalog.json.
3. Add or update a failing test before the behavior change. Keep unit tests free of Blender, display,
   network, and user profile dependencies.
4. Run the layer gates for what changed, then the full test and static gates. Run real-Blender E2E for
   addon, protocol, native runner, or bpy behavior changes.
5. If a size, coverage, or type exception is unavoidable, add an owned, expiring entry rather than a
   blanket ignore.
6. Keep release steps out of the foundation plan; release has its own checklist and human sign-off.

## 11. Narrative history

The refactor plan, the working spec, and the debt ledger are historical evidence and live outside git;
this repository documents behavior and the terminal state only. Plan-shaped IDs (D1, F2.3, S3, ...) are
no longer a maintained narrative: config/plan-ids.json carries the remaining exemptions, and
scripts/check-plan-ids.mjs is the ratchet that keeps new ones out.

Two historical analyses are kept for traceability, not as current guidance:
[Procedura fusion analysis](Procedura-融合分析.md) (2026-09-17) and
[flash capability analysis](flash建模上限-整合方案.md). The OpenSpec change archive is the story going
forward.

## Local observability foundation (ADR-0016)

The plugin keeps diagnostics purely local: no telemetry upload, no OpenTelemetry/Sentry/OTel collector, and no dependency on DSH internal logger, session, inspector, or telemetry APIs. Node logs are structured single-line JSONL through `pino@10.4.0` and `pino-roll@4.0.0`; `shared/observability` owns the narrow logger/context/redaction/budget interfaces and is the only shared layer allowed to depend on those libraries. Host adapters live in `src/host/observability`, Gateway adapters and private metrics/health in `runtime/core/observability`, and the offline read-only CLI in `runtime/diagnostics`. The Python Blender bridge uses standard-library `logging` only.

`shared/observability` owns `types.ts`, `context.ts`, `redact.ts`, `bound.ts`, `logger.ts` and the generic RPC wrapper; it may import only Node built-ins and the approved logging libraries, and must never import `src/` or `runtime/`. `runtime/core/observability` owns the per-App private metrics registry (`prom-client@15.1.3`), trusted health collectors, BpyEvidenceCache and the monitor; `runtime/diagnostics` only reads local files (Host/Gateway shared logs, addon instance logs, JobStore events and trajectory) and never writes business state or opens a network connection. All observability dependencies are optional/injected with no-op or in-memory defaults so importing modules never creates files, timers or transports, and unit tests stay side-effect free. Production composition roots create the real writers, wait for readiness, and flush/close on stop. Log rotation size is a soft threshold: a burst may exceed one batch and SIGKILL can drop asynchronous tails; fatal startup errors therefore use synchronous bounded emergency logs in `logs/bootstrap/` separate from writer-owned `logs/host/` and `logs/gateway/` directories. Correlation IDs flow from Host `x-request-id` attempts into Gateway observation context, addon pending requests, job trace and trajectory without introducing a remote trace backend. Development-only viewing uses `pino-pretty@13.2.0` (never a production dependency); on-disk JSONL remains the single production format.

### Local observability: Host RPC and browser UI diagnostics boundary

The two owner-only Host RPC channels `/dsh-blender` and `/dsh-blender-runtime` share `shared/observability/rpc.ts` `withRpcDiagnostics` to emit `host_rpc_completed`; registration failures emit `host_rpc_registration_failed`; browser errors are reported through `ui-event` and recorded as `host_ui_error`. Dependencies are one-way: `src/host/ui-diagnostics.ts` depends only on the shared wrapper and UI event validation, never imports `virtual-gui-permission.ts`, and `src/host/rpc-wiring.ts` is the single acyclic composition root wiring both the permission and runtime channels; `src/plugin.ts` only calls that wiring helper and passes the T2.1 Host logger plus the exported `loadRuntimeRpcModule` (runtime loader path resolution stays in plugin, not wiring). Browser `createUiDiagnostics` sends only redacted bounded JSON (<=16384 UTF-8 bytes) through the existing `/dsh-blender` `ui-event` endpoint; requestId matches display/failure receipts. DSH developer tools are auxiliary only; Host local `<profile home>/logs/host/` is the acceptance source.

### Gateway HTTP single terminal observation and local logging boundary

Gateway request observation is owned by `runtime/http/observation.ts` (`HttpObservation` and `ObservationRegistry`): the router creates exactly one observation per request, resolves/echoes `x-request-id` and installs the ALS caller context; response primitives call `recordResponse/startStream/recordStreamResult/markStreamFailure` before sending, and `finish`/`close`/`error` once-guards finalize exactly once, writing one `http_request_completed`, invoking the injected metrics hook once, and removing the in-flight entry. Outcome priority is `aborted > stream_failed > business_error/http_error > success`, while actual HTTP status is preserved separately; stream producer failures use a registered fallback code to construct a canonical Failure, and `stream_failed` is only an outcome/reason/evidence value, never a public error code.

Error boundary: router framework 404/405/413/409/invalid JSON/unhandled exceptions migrated from `legacyEnvelope` to canonical Failure from `shared/protocol/failure.ts` (`root_cause/fix/fallback/evidence` are explicit at construction); unknown exceptions call `failureFromUnknownWithContext`, client responses never include stack, and server `http_unhandled_error` records a truncated stack plus requestId. Once `headersSent`, no second headers are written. `runtime/core/observability/gateway-logger.ts` uses the same pino@10.4.0 + pino-roll@4.0.0 adapter as Host, writing only `<profile home>/logs/gateway/`; pre-ready/fatal startup errors synchronously write `<profile home>/logs/bootstrap/gateway-emergency.log`. It never opens `gateway-bootstrap.log` (Host capture only) or `host-emergency.log` (Host only). This boundary introduces no telemetry/OTel/Sentry.

### Addon channel pending broker, handshake history and engine failure classification

Gateway pending addon requests are owned by `runtime/transport/addon-requests.ts` `AddonRequestBroker` (pending map, timers, clock/logger injection, public `send`/`handleResponse`/`failForInstance`/`close`); `AddonGateway` owns sockets/instances and supplies resolver/writer callbacks. Every timeout, disconnect, write failure, gateway close, invalid/empty response and structured addon error produces `GatewayChannelError` (`runtime/transport/addon-errors.ts`) with `stage`, `code`, `requestId`, `addonRequestId`, `instanceId`/`instanceIds`, `retryable`, `fix`, `evidence`, `cause` and `root_cause`; internal channel codes never leak as public API Failure codes. Responses preserve `code/stage/root_cause/fix/retryable/evidence` and derive `addonRequestId` from the wire `requestId`; empty or malformed responses fail as `invalid_response` rather than a bare `addon error`, and all pending entries/timers are cleaned up on every path. Request events `addon_request_failed` carry both IDs and instanceId.

Addon handshake state separates the current connection view from history: `AddonInstanceView` exposes `connected`, `lastHandshakeFailure` and `lastDisconnect`; `AddonGateway.handshakeHistory` keeps bounded rejections; `addon_handshake_rejected` (with `instanceIds`, `code`, reason), `addon_connected` and `addon_disconnected` (with reason and `at`) are emitted to injected logger/events. Successful registration clears the current handshake error so an old rejection cannot block a later reconnect, and disconnected instances are never left looking ready. Engine `installAddonSend` classifies failures with structured `classifyAddonFailure` (transport/timeout/business) instead of message regex; bpy errors whose text mentions socket/closed remain business failures, while `ambiguous_instance` and timeouts are transport failures. `createEngine`/`createEngineContext`/`buildGatewayApp` accept and wire injected `events`/`logger` and `clock`; `EngineMetrics` keeps legacy fields and adds last outcome and request/addonRequest/instance correlation, retaining the most recent failure diagnosis after a later success.

### Job trace, lifecycle events, JobStore integrity and trajectory diagnostics

Every submitted job snapshots available `requestId` and caller fields into optional persisted `JobRecord.trace` (`requestId/hostId/sessionId/agentId/agentRole/parentAgentId/callId/turnId/submittedAt`); legacy records without `trace` remain readable. `JobQueue` and `JobStore` emit structured `job_submitted`, `job_state` and `job_finished` events (logger plus `events.jsonl`) with `jobId`, `kind`, trace identifiers, outcome/state, `exitCode`, `errorCode`, `durationMs`, `queueWaitMs`, and queue `stats()` (six-state counts, capacity, oldest queued/running timestamps, `lastProgressAt`, `promoteFailures`). Promote failures persist `JobRecord.promoteError`, record `result.cache.skipped=promote_failed` with reason/error, emit `job_promote_failed`, and cleanup failures retain `storageError`/`job_cleanup_failed`; the job still completes per existing semantics. `JobStore` isolates corrupt `events.jsonl` lines into a `.corrupt-<ts>` file, counts/samples them via `diagnostics()` and structured events, and keeps appending; snapshot quarantine and persist/append/rotate failures are diagnosable without hiding the in-memory authoritative state. `createJobQueue`/`createAppJobQueue` pass injected logger and clock into the queue (and build wires them into `JobStore`), so production-visible events enter the injected logger.

Trajectory rows (`runtime/execution/trajectory/record.ts`, `runtime/execution/trajectory/read.ts`) carry available `requestId/addonRequestId/jobId/instanceId` and caller IDs from ALS/result context, redact secrets before bounding `args_head` (preserving its existing limits), and record truncation metadata. Trajectory write/rotate failures increment `TrajectoryStatus` (`failures/writeFailures/lastError/lastErrorAt`), emit `trajectory_write_failed` with bounded context, and never change the wrapped tool result; `trajectoryStatus` is exposed on the Engine surface for diagnostics.

### Worker RPC, captures and spawn classification

Worker RPC (`runtime/execution/workers/api.ts`) uses an incremental UTF-8 `StringDecoder`, immediate EOF/close failure and encoded-line counting. `WorkerRpcError` carries internal evidence `rpcReason=worker_closed|worker_eof|worker_timeout`, `bytesRead`, `malformedLines`, `malformedSamples` and `stderrTail`; worker operations rethrow the same error without dropping those fields, and the job boundary maps timeouts to `job_timeout` and other RPC failures to `job_execution_failed` while preserving evidence. Direct HTTP worker failures use `failureFromUnknownWithContext` (`internal_error`) and keep internal RPC reasons only in evidence. Worker records expose an explicit state machine (`stopped`, `starting`, `ready`, `busy`, `stopping`, `exited`, `failed`), `lastExit`, `lastErrorAt`, bounded `stdout`/`stderr` captures with `totalBytes`, `capturedBytes`, `omittedBytes`, `truncated`, `cap` and `path`, plus `worker_exited` events. Headless receipts (`runtime/execution/headless/process.ts`, `receipt.ts`) carry `stdoutCapture`, `stderrCapture` and `logCaptureFailures` (`log_capture_failed`); spawn EACCES/EPERM maps to `job_spawn_failed` (stage `spawn`, original errno in evidence), while ENOENT remains `blender_exe_missing`. Log truncation is metadata-only and never changes job success.

### Gateway metrics and trusted health

`runtime/core/observability/metrics.ts` owns one prom-client Registry per App (`collectDefaultMetrics` only there). Metric families: HTTP `dsh_gateway_http_requests_total`, `dsh_gateway_http_request_duration_seconds`, `dsh_gateway_http_inflight_requests{kind}`; addon `dsh_gateway_addon_requests_total`, `dsh_gateway_addon_request_duration_seconds`, `dsh_gateway_addon_inflight`; jobs/queue `dsh_gateway_jobs{state}`, `dsh_gateway_queue_depth`, `dsh_gateway_jobs_submitted_total`, `dsh_gateway_jobs_finished_total`, `dsh_gateway_job_duration_seconds`, `dsh_gateway_queue_capacity`, `dsh_gateway_queue_oldest_wait_seconds`, `dsh_gateway_queue_promote_failures_total`; workers `dsh_gateway_worker_state`, `dsh_gateway_worker_rpc_total`, `dsh_gateway_worker_rpc_duration_seconds`, `dsh_gateway_worker_malformed_lines_total`, `dsh_gateway_worker_exits_total`, `dsh_gateway_worker_starts_total`; health/logs `dsh_gateway_log_degraded`, `dsh_gateway_health_ready`, `dsh_gateway_health_issues{code}`, `dsh_gateway_health_collector_failures_total`, `dsh_gateway_trajectory_write_failures_total`, `dsh_gateway_addon_log_degraded_instances`. Labels use fixed enums only; route/method/worker-op/job-kind normalize unknown values to `unmatched`/`OTHER`/`other`/`unknown`. `/status` includes `diagnostics.metrics` with strictly `{collectedAt, metrics}` from `registry.getMetricsAsJSON()`. `runtime/core/observability/metrics-wiring.ts` exports zero-required-argument `refreshQueueMetrics(now?)` bound to the current App queue; HealthMonitor and `/status` refresh queue gauges through `queue.stats()`.

`health-types.ts` defines fixed issue codes and `DEFAULT_HEALTH_POLICY` (TTL, collector timeout, bpy evidence max age, stall thresholds). `health.ts` (`HealthService`) runs all required collectors with timeout/error/invalid-result handling (`health_collector_failed`), aggregates `ready`/`status`/`issues`/`collectors`, caches for `snapshotTtlMs` unless `fresh`, and maps warn-only issues to ready. `runtime/core/observability/collectors.ts` provides addon, bpy, engine, queue, workers, events, http and logs collectors; collectors never send addon commands and only read memory/cache snapshots. `bpy-evidence.ts` (`BpyEvidenceCache`) records real bpy operations (`inFlight`, `lastStartedAt`, entries `{instanceId, ok, checkedAt, source, errorCode?, error?}`), is cleared on addon disconnect/replacement, and exempts existing ok evidence from stale while an operation is in flight; it is updated by engine addon sends and status/doctor probes, and cache updates invalidate HealthService snapshots. `runtime/core/observability/monitor.ts` starts after App start (unref interval), stops idempotently, refreshes queue metrics, samples health, updates health gauges and emits `health_changed` only when ready or sorted issue codes change. `/health` is read-only (no addon command) and includes `live/ready/status/checkedAt/readiness/issues/collectors`; `/status` and `/doctor` include merged readiness and `diagnostics` (`health`, `log`, `addonLogs`, `storage`, `trajectory`, and metrics snapshot on `/status`); `/host/state` returns legacy fields plus `diagnostics.degraded/errors` and records `host_state_degraded` when sections fail.
