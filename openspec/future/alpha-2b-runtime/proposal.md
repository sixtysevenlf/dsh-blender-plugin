# Proposal

> Status: parked proposal. Activate after alpha-2a-foundation is archived; see docs/planning/refactor-roadmap.md.

## Why

alpha-2a gives the repository one gate, one build DAG and one Blender-side layout. The Gateway still has no composition root and no contract layer:

- `runtime/config.ts` computes `CFG` at import time, including filesystem probes and writes; `runtime/paths.ts` calls `existsSync` for about 40 constants at import time; `runtime/core/engine/assemble.ts` builds a mutable `E: Record<string, unknown>` that every subsystem patches; `LEASE`, `stats`, `REGISTRY` and seven setters are module globals. Configuration and state cannot be constructed twice in one process.
- The same fact is copied: six read-only/write policy lists, three route tables (29 declared, 23 registered, 21 asserted), and five failure-envelope producers. `runtime/core/availability.ts` still guesses `stage` from legacy fields with a 15-level `||` chain; the host has another copy of the same shape.
- Routes decide their own authorization by calling `leaseGate` in the handler; a new route that forgets the call fails open. The route contract has no declarative gate field.
- The generated route table (`runtime/core/dispatcher/routes.generated.ts`) is a good pattern, but the HTTP surface, failure codes and policy do not use it. `config/gateway.json` is the only generated contract in production; the rest are hand-written mirrors.

If alpha-2c/d/e start from this state, every one of them will add another policy list, another envelope or another route path.

## What Changes

- **One composition root.** Add `runtime/main.ts` (only reader of argv/env, owns probing) and `runtime/app.ts` with `createApp(deps) -> { start, stop, context }`, constructed without I/O. Split `runtime/config/{load,schema,probe}.ts`; move `process.env` reads out of modules; delete import-time `CFG`, `PATHS` probing, `probeWritable` and `CONFIG_WARNINGS` from module scope.
- **Instance-owned state.** Add stores for sessions, leases, presence, settings and selections; delete the module-level `LEASE`, `http/config.ts` `stats`, `session-gate.ts` `REGISTRY`, `presence-publish.ts` publisher and the seven global setters. Two apps with different configs can run in one process.
- **Request context.** Introduce `RequestContext` (caller, request id, cancellation, deadline) and pass it explicitly to handlers. `currentCaller()` becomes a context accessor, not an ambient read.
- **One declaration layer.** Create `contracts/source/{protocol,routes,errors,settings,budget,architecture,python,dispatch,catalog,op-policy}.json`, `contracts/derived/` and `contracts/generated/` projections, plus `scripts/gen.mjs` and `npm run gen -- --check`. Move the working `config/gateway.json` generator onto `contracts/source/protocol.json`; do not retire the generator.
- **One HTTP surface.** Generate the route table with `method`, `paths[]`, `prefix`, `aliases`, `handler` and `gate: none|read|session-read|write|host-local`. Add `http/middleware/{context,gate,envelope,metrics}.ts`; delete the six policy lists and the three route tables. A route without a declared gate fails generation; handlers no longer call `leaseGate`.
- **One Failure.** Generate the code/stage/HTTP/fix/retryable table into TS and Python; one `Failure` constructor with `code,stage,message,root_cause,fix,fallback,retryable,evidence`; delete `normalizeAvailability` and the hand-written envelopes. Legacy pause-message matching stays until alpha-2d, then moves to codes.
- **One settings table.** Generate the settings key/type/default/validation table and a TS plus Python interpreter; delete the hand-written `checkNode` and `_check_node` copies.
- **Counts are derived.** Compute 6/36/239/25/26/29/13/2.1.1 from the declaration/derived files; docs and fixtures consume the generated counts instead of hand-copying them.
- **Job surface compatibility.** Keep the current `surface` job branch and the four job owners through this change (alpha-2c owns the merge); only route it through the new gate and the generated route table.

## Dependencies

Depends on `alpha-2a-foundation` (gate, shared libraries, build DAG, Blender layout). Do not start before A is archived and the gate is green. alpha-2c/d/e depend on this change; do not run them in parallel with it because they touch `contracts/source/errors.json` and generated route/error projections.

## Capabilities

### New Capabilities

- `repo-contracts`: one declaration layer for routes, errors, settings, policy and dispatch; generators produce TypeScript/Python projections and `--check` rejects stale or hand-edited output.

### Modified Capabilities

- `repo-architecture`: composition root, instance-owned state and explicit request context replace module globals and the mutable engine surface.
- `blender/sessions`: session, lease and presence stores are instance-owned; write authorization is a middleware decision from the route declaration, not a per-handler call.
- `blender/availability`: one Failure envelope and one code/stage/fix table; host and Gateway derive fields from the same generated table.
- `plan-op-dispatch`: dispatch routes and op policy come from the declaration layer; a missing or duplicate op route fails generation.

## Impact

- **Code:** `runtime/main.ts`, `runtime/app.ts`, `runtime/config/*`, `runtime/http/middleware/*`, `runtime/services/*` stores, `runtime/core/engine/*` (delete `assemble.ts`'s `E`), `contracts/`, `scripts/gen.mjs`, `scripts/checks/contracts.mjs`, generated projections under each consumer.
- **Behavior:** no public tool/op/route/command/protocol change; HTTP status/body shapes stay byte-compatible until the generated envelope replaces the legacy chain. Known deviations are characterized first and listed in the expected-fail file.
- **Tests:** in-process `createApp` integration tests, import-side-effect fs/spawn spies, two-app isolation, generated-artifact contract tests; source-reading tests removed only after the generated artifact exists; B-owned expected-fail entries are deleted in the same change, and no B-owned entry survives B's archive.
- **Compatibility:** internal only; addon 2.1.1 and protocol 13 unchanged.
- **Out of scope:** job/vision ownership (alpha-2c), Python domain split and addon layering (alpha-2d), host supervisor/tools/package release (alpha-2e).