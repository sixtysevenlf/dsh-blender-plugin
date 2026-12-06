# Proposal

> Status: active change, activated 2026-12-03. Depends on archived `alpha-2b-runtime`; runs after archived `alpha-2c-execution`; see docs/planning/refactor-roadmap.md.

## Why

alpha-2a moves the Blender-side directories and renames the Python package, but the internals are unchanged. The Python side still has:

- 25 hand-written `*_dispatch` functions and 744 `_j(` calls with 357 success shapes; 12 bare `{"error"}` JSON paths (nested fields/tuple returns; top-level returns 0); `core/kit.py:133-135` `api(name)` returns `None` at runtime, and six consumers treat that as "optional dependency not injected" (the pipeline self-test records `skip`).
- 15 facades plus 98 `import *`, 32,837 lines of `_impl` that the manifest digest does not cover; `backend_digest` freezes 1,654 facade lines while the implementation can change underneath.
- `_kit.py` placeholder, `K.dsh_kit`, `_session.py` scanning `sys.modules` for settings, and `_paths_live.py` reverse-injecting 19 attributes; `import-linter` forbids cross-domain imports, so 175 `K.api(...)` address strings outside the resolver/migration helper (47 core-qualified lines) remain and cause in-process JSON round trips.

The addon side still has a 566-line `server.py` with six responsibilities, three threads sharing `self` without a lock, an unbounded `command_queue`, three settings stores, a `handler(**params)` dispatch with no parameter validation, a presence flag hidden inside `get_viewport_screenshot`, and four copies of the command parameter table. A 2.1.0 addon cannot import the renamed package; the strict host gate and final settings schema are not complete.

## What Changes

### Python runtime

- Create `blender/python/dsh_blender_runtime/kernel/` (kit, dispatch, result, errors, paths, env, facts, engine, runner, worker, offline_bootstrap, boot, act) and `workflow/` (txn, artifacts, gate, audit, contract, plan, presets, pipeline, evalharness). Five business domains keep their implementations; `_impl` merges into the public package and facades/star imports are deleted.
- Move the kernel bootstrap and act wrapper to `kernel/boot.py` and `kernel/act.py`; the host references their path and sha256 and uses one invoker with a fixed prefix plus a JSON payload.
- Make `K.api(address)` the only resolver: import on demand, reject unknown addresses with the accepted form, never return `None` or a placeholder. Delete `_kit` and `K.dsh_kit`.
- Normalize the 38 module API declarations to `API = api({...})`. Generate `ops.json` from those literal API declarations and the modules' declared Python dispatch tables, and `addresses.json` from the literal API declarations. Host-only catalog ops stay in catalog `hostOps` metadata with a reason; aliases resolve to existing ops.
- Add one `dispatch(addr, op, args)`, one `Result`/`Failure` envelope and one parameter error code; delete `_j`, the 12 bare-error JSON paths and the duplicated serializers.
- Replace the `sys.modules` scan and reverse injection with one explicit `SessionFacts` object (os/distro/home/engine/capture/diagnostics/features/runtime) applied once from the handshake settings block at kernel boot; remove the addon's LAST_* facts.
- Export one op registry per module; generate `contracts/derived/ops.json` and `contracts/derived/addresses.json` from code. One `contracts/source/python.json` owns domains, non-addresses, package-root rules and per-module target domains plus legacy module names; --compat only reproduces the 1.3 baseline, from 2.2 the generated modules.json is the target projection, and `modules.json` is retired in the 9.2 atomic unit, after the generated manifest spec and the 2.1.1 addon ship together; delete the transitional projection, the `--compat`/`--shadow` generator modes, its readers and every expected-fail entry whose owner is alpha-2d-blender in that same unit.
- Generate a host-readable address projection from `addresses.json` and delete `modules.json` and its readers.
- Make catalog op existence derive from `ops.json` for Python-backed ops, with catalog `hostOps` for host-only ops and aliases resolving to existing ops; retire `config/contracts.json` and the catalog-dispatch parity mirror. The 239 total stays; the 15 host-only + 17 dispatch-only + 1 API-backed qc_render help alias + 1 render.status alias are classified, not treated as 34 missing Python ops.
- Make manifest digest cover every `.py` in the package (including nested implementation files), and remove the duplicate `_otsu` implementations, the 38 zero-consumer path constants and the private cross-module helpers.
- Apply the address migration table per slice (core.txn/gate/... -> workflow.*, core.motion -> animation.motion, core.sweep -> geometry.sweep, core.perf -> render.perf, core.kit/worker/... -> kernel.*): each 2.x slice updates routing, dispatch.json, routes.generated.ts, addresses.generated.ts and its K.api callers in the same commit; 9.1 does final validation, catalog/preload/docs and old-address rejection.

S0 characterization is captured through a capture entry on a clean baseline worktree at a recorded SHA and reuses the permanent suite; migration-only fixtures cover only the interface layers the existing tests do not pin. The S0 dispatch candidate is computed from PLAN_READ_ONLY_OPS ∩ resolved addresses − host-local − session-read; write ops stay catalog-only and are not covered by S0. The 12 legacy bare-error JSON paths are the only allowed failure-shape delta; every read-only success field stays equal to the S0 fixture. The existing animation native e2e is promoted to permanent Ubuntu and Windows CI PR gate rows; local e2e remains optional, so animation numeric behavior is checked before the refactor without making every local task run the heavy e2e.

### Addon

- Split `server.py` into `connection/` (socket, framing, backoff, send mutex; no bpy), `session/` (bounded command queue, one settings store with one lock and snapshots, main-thread dispatcher), `dispatch/` (command lookup, generated parameter validation, Failure envelope, pause/gate decision), `commands/` (pure command handlers with explicit ctx), `state/` (scene/pause/presence), `ui/` (read-only session model) and `protocol/` (wire constants and command declaration).
- Generate the command table and parameter validators from one pure-Python declaration; stop hand-maintaining `command_registry.params`, the test matrix and `runtime/catalog/commands.ts`. Keep the old module names as thin re-exports until 9.3 deletes them, so no importer breaks and no second table remains.
- Make presence an independent `presence_update` message: the Gateway sends it only when the addon advertises the capability, and the addon keeps presence state only from that message. Accept and ignore the legacy `get_viewport_screenshot` presence parameter during the transition; remove it after old-host support ends.
- Bound the command queue with a declared capacity and return a structured `busy` Failure on overflow; never drop in-flight requests silently on `stop()`.
- Move pause/termination classification to `Failure.code`; delete the localized `/AI_PAUSED|AI 操作已暂停/` regex and the duplicated handshake/settings vocabularies.
- Complete the 2.1.1 identity: generated settings schema, new manifest/digest, zip rebuilt, 2.1.0 fixture retained as negative. The strict `>=2.1.1` host gate, and refusal of the 2.1.0 artifact, belong to `alpha-2e-host-release` (ADR-0013); D only makes the 2.1.1 artifact that gate accepts.

## Dependencies

Depends on `alpha-2a-foundation` (directory move, package rename, 2.1.1 identity, gate) and `alpha-2b-runtime` (generated errors/settings and one Failure). It runs after `alpha-2c-execution` by release order, although the job store is not a code dependency; contracts/source/errors.json and generated projections are shared, so D and C must not run in parallel.

## Capabilities

### New Capabilities

- `blender/addon-bridge`: the Gateway/addon wire contract has one declared command/settings/protocol table, generated validators, a bounded session queue and one Failure envelope.

### Modified Capabilities

- `blender/python-modules`: kernel/workflow/domain ownership, one dispatch/result/address resolver, explicit SessionFacts, implementation-wide manifest digest, no `_impl`/facade/`import *`.
- `blender/addon-extension`: connection/session/dispatch/commands/state/ui layers; bounded queue, single settings store, generated command table, independent presence message, code-based pause.
- `blender/animation-analysis`: addresses move to the `animation` domain; op names and behavior stay unchanged.
- `plan-op-dispatch`: Python op registry is the source for `derived/ops.json` and the host catalog; dispatch routes resolve through one address table.

## Impact

- **Code:** `blender/python/dsh_blender_runtime/**`, `blender/addon/dsh_blender_bridge/**`, `contracts/source/python.json`, `contracts/derived/{ops,addresses,commands}.json`, `shared/protocol/{addresses,boot}.generated.ts`, `runtime/kernel/python-source.ts`, `runtime/transport/settings.ts`, `config/contracts.json`, `scripts/gen/catalog.mjs`, generated Python/TS projections, `runtime/core/kernel/*` callers, routing/catalog/preload, tests and docs.
- **Behavior:** 239 op and 25/26 command names stay; the addon artifact becomes 2.1.1; the strict host gate and refusal of the 2.1.0 artifact land in `alpha-2e-host-release`. No protocol version change.
- **Risk:** Python address migration touches 175 `K.api` address strings (47 core-qualified lines); do it slice by slice, with parity tests and one commit per slice. The addon settings/manifest/schema change is atomic with the 2.1.1 review. The boot source move and the host/catalog projections are the highest-risk boundaries; each must land as one atomic slice with no second source.
- **Out of scope:** Gateway jobs/vision (alpha-2c), host supervisor/tools/package release (alpha-2e).