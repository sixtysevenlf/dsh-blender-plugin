# Refactor Roadmap: alpha-2 Foundation

> Status: planning record, 2026-11-15; state lines updated 2026-12-14. D and E are archived and there is no active change. This document is the map for the completed changes; it is not a substitute for each change's proposal/specs/tasks.

## Why five changes

The original `alpha-2-contract-first-runtime` combined five boundaries in one 84-task change: gate, shared libraries, composition root, contracts generation, execution ownership, Python/addon layering and host/release. The repository rule is "one module or boundary per change, no behavior change while moving code", and the boundaries have hard dependencies:

```text
A foundation (gate, shared, build DAG, blender/ layout)
  -> B runtime (composition root, stores, contracts, gate middleware, Failure)
      -> C execution (jobs, process supervisor, vision)
          -> D Blender (Python kernel/domains, addon layers, 2.1.1 setting/manifest)
              -> E host + release (supervisor, typed tools, web surface, package)
```

The order is strict. B and C both edit `contracts/source/errors.json` and generated error projections; C and D both touch the job/vision/addon boundary; D and E both touch the 2.1.1 package and the host handshake. Running two in parallel would recreate the multi-owner problem this refactor removes.

Each change must be independently gate-green and revertable. A is deliberately behavior-neutral except for the internal Python package name and the addon 2.1.1 identity. B-E are internal breaking only where the alpha line allows it; the public 6 tools / 36 families / 239 ops / 25 registered (26 wire) commands / 29 HTTP contract paths / 42 GUI dispatch routes (7/11/24) / protocol 13 are frozen throughout.

## Change map

| Change | Scope | Capabilities | Size | Exit condition |
|---|---|---|---|---|
| `alpha-2a-foundation` | one gate table + workflow coverage; characterization; test-layer expected-fail; coverage/budget base; `shared/protocol` + `shared/platform`; project references; `py/dsh_runtime` -> `blender/python/dsh_blender_runtime`; `extension` -> `blender/addon`; addon 2.1.1 identity and 2.1.0 fixture; ADR D1-D15 | new `repo-gates`, `repo-architecture` | 19 tasks | local `npm run gate` equals CI; no source imports a `lib/` path; the old-path checker blocks; 2.1.1 zip committed |
| `alpha-2b-runtime` | composition root `runtime/app.ts`; pure config; stores; RequestContext; `contracts/source|derived|generated`; generated routes/errors/settings/policy; one gate middleware; one Failure; generated settings interpreter; derived counts | new `repo-contracts`; modified `repo-architecture`, `blender/sessions`, `blender/availability`, `plan-op-dispatch` | 23 tasks | two apps in one process are isolated; import has no I/O; one route declaration updates runtime and client; one Failure code table in TS/Python |
| `alpha-2c-execution` | one JobStore/state machine; merge queue/headless/jobs/ledger; one `/job` without `surface`, with `submit`/`kill` as input-only aliases; delete `EngineSurface.job`; import legacy `queue.json` v1 once; awaitable cancel; bounded logs/retention; ProcessSupervisor for 11 spawn sites with per-supervisor pid files; vision single owner, bounded admission, `vision_busy`; explicit engine context (retire the mutable `E`); split the 1,298-line `route-matrix` baseline | modified `blender/job-queue`, `blender/vision`, `repo-architecture` | 38 tasks | cancel/promote race regression green; one job id; no orphan process; vision disposed once; no mutable `E`; no `EngineSurface.job`; `route-matrix` split into contract tests |
| `alpha-2d-blender` | Python kernel/workflow/five domains; one dispatch/Result/address resolver; boot/invoker; literal API declarations; host address projection; catalog op source; SessionFacts; implementation-wide digest; registry-derived ops/addresses; addon connection/session/dispatch/commands/state/ui; bounded queue; generated command table; presence message; code-based pause; 2.1.1 settings/manifest behavior; per-slice address/consumer updates with 9.1 final validation; retire `modules.json`; S0 at the recorded SHA; 1.4 baseline worktree; 1.5 animation PR gate (Ubuntu+Windows CI) | new `blender/addon-bridge`; modified `blender/python-modules`, `blender/addon-extension`, `blender/animation-analysis`, `plan-op-dispatch` | 36 tasks | one dispatch; `_j`/`import *`/`_impl` gone; no core-qualified K.api string; 25/26 commands unchanged; 2.1.1 settings/manifest accepted |
| `alpha-2e-host-release` | host supervisor + gateway-client; typed tool schema/execute/present; generated action/output schema; web surface TS + single-file bundle; TUI shared core; DNN feature; package allowlist; generated doc count fragments; plugin 3.1.0-alpha.2; strict >=2.1.1 host gate; clean-install smoke; delete C legacy job importer and `/job` input aliases; e2e | new `repo-packaging`; modified `repo-architecture`, `repo-gates`, `blender/tool-surface`, `blender/gateway` | 29 tasks | one HTTP client; tool output validated; `npm pack` allowlist only; clean install loads entry/client; no C transitional job importer/aliases; real-Blender e2e green |

Task counts are planning estimates; each change's `tasks.md` is authoritative once activated. The 2.1.1 addon identity is established in A; `alpha-2e-host-release` completes the strict >=2.1.1 host gate, and the Blender change completes settings/manifest behavior. This split is intentional: A cannot leave the rebuilt zip labeled 2.1.0 while changing its import contract, the Blender change cannot write a schema for a package that does not exist yet, and E owns the plugin 3.1.0-alpha.2 release where the 2.1.0 artifact is refused.

## Where the designs live

- **Durable decisions:** `docs/adr/0001-...` to `0015-...`. A creates all fifteen ADRs with `Status: Accepted`, names the implementation owner change in each (A, B, C, D, E), and later changes cite the ADR rather than re-litigating D1-D15 in prose.
- **Current state:** `docs/architecture.md` remains the living architecture guide. It is updated in place for each change; it links to the ADRs for rationale and keeps current structure, invariants and how-to-change guidance. It is not migrated wholesale into ADRs.
- **Planning record:** `docs/planning/refactor-roadmap.md` (this file) describes how the changes are sequenced and where docs live. It is not an ADR; archive it after E rather than converting it. `docs/architecture/` is intentionally absent: `docs/architecture.md` is the only architecture guide, so there is no directory that differs from it by one slash.
- **Archived plan:** `openspec/changes/archive/2026-12-02-alpha-2c-execution/` (proposal, four spec deltas, design, tasks).
  Activated 2026-11-29 after B archived and archived 2026-12-02 after the four CI rows
  (ubuntu, windows, coverage, Blender rows) passed. C owns the execution boundary: one JobStore/id/surface,
  one ProcessSupervisor, app-owned vision with bounded admission, explicit typed engine context,
  and the route-matrix split. The jobs/process/vision/context slices use constructor injection: build creates the App
  store/queue/supervisor/vision before the engine, and factories receive them by name. Its proposal and design use
  the tree's 1,298-line matrix and 11 spawn call sites, not the pre-B estimates.
- **Archived plan (D):** `openspec/changes/archive/2026-12-09-alpha-2d-blender/` (proposal, five spec deltas, design, tasks). Activated 2026-12-03; archived 2026-12-09 after all 41 tasks and the gate passed. D owns the Python kernel/workflow/domain split, one dispatch/Result envelope, SessionFacts, the full-tree manifest digest, the addon connection/session/dispatch/commands/state/ui layers, generated command/settings tables and the `modules.json` retirement.
- **Archived plan (E):** `openspec/changes/archive/2026-12-14-alpha-2e-host-release/` (proposal, five spec deltas, design, tasks). Activated 2026-12-09 after D archived; archived 2026-12-14 after all 29 tasks and the real-Blender gate passed. E owns host supervisor + gateway-client, typed tools, web/TUI/DNN surface consolidation, package allowlist and clean-install smoke, strict >=2.1.1 gate, C transitional cleanup and the 3.1.0-alpha.2 release. Its baseline is the archived D tree (2.1.1 addon, protocol 13, 6/36/239/25/26/29/13), not pre-C estimates.
- **Parked plans:** the remaining entries in `openspec/future/README.md` are not active and are excluded from `openspec list`; E is archived and no longer parked.
- **Historical design:** the former `alpha-2-contract-first-runtime` design is parked under `openspec/future/` as a reference. It is not an active change and must not have a second owner for any A-E boundary. Its `capabilities/vision` target-tree entry is not an alpha-2 target: `runtime/vision` is the final path for the Gateway-owned vision worker, and a path-only move would be a separate post-E layout change with no behavior change.
- **C+ registry draft:** `local-workspace/design/alpha-2-c-plus/alpha-2-c-plus-registry-draft.md` and its reviews are historical design input for D, not a handoff source and not a separate change; external implementers cannot read `local-workspace`. Its path/registry work is folded into D's `python-modules` and `addon-bridge` scopes and the decisions still needed live in D's design/tasks.

## How to activate a parked change

1. Confirm the previous change is archived and its gate is green on `main`.
2. Move the directory: `git mv openspec/future/<name> openspec/changes/<name>`; keep `.openspec.yaml`.
3. Run `openspec status --change <name>` and write the missing artifacts in order: specs, design, tasks. Do not reuse the parked proposal without re-checking it against the current tree; at minimum re-verify every path, count and capability name.
4. Add `Depends on: <previous change>` to the proposal if it is not already there.
5. Keep exactly one active change. This is a project-management constraint, not an OpenSpec limitation; the shared `contracts/` and generated files make parallel changes unsafe even though the tool would allow them.

## Migration artifact cleanup

A records the mirror tests and migration shims it does not touch and does not delete those; tests broken only by A's own move, rename, version or fixture change are A-owned mechanical repairs and are fixed or deleted in A. The later change that lands the replacement deletes the old test, table or shim in the same change. E is the hard stop: its final gate fails on any transitional artifact still present — every row in the table below, including an un-converged `E` or an unsplit `route-matrix` baseline — and on a non-empty `tests/expected-fail.json`.

| Artifact | Left by | Replaced by | Removed in |
|---|---|---|---|
| `tests/expected-fail.json` entries for TypeScript route/gate/count mirrors | A | B generated routes/errors/counts and gate coverage | `alpha-2b` |
| C `/job` input aliases `submit`/`kill` in `runtime/http/routes/job.ts` | C; canonical ops are `start`/`cancel` | Host tools use canonical ops; aliases and response echo removed | `alpha-2e` |
| Legacy `home/jobs/index.jsonl` importer and `.legacy-import-v1` marker | C | One-time read-only import into JobStore; no new writes | `alpha-2e` |
| Legacy `home/queue/queue.json` schema v1 importer and `.legacy-queue-v1` marker | C | One-time schema v1 import; `DSH_QUEUE_STATE`/`legacyWorkDirs()` preserved | `alpha-2e` |
| Python registry/API/command-parameter mirrors (`tests/expected-fail.json` entries, `config/contracts.json`, `scripts/catalog_dispatch_keys.py`, `catalog-dispatch-parity` test) | A | D generated ops/addresses/commands/manifest | `alpha-2d` |
| `modules.json` transitional projection and its readers | A move | D generated manifest spec | `alpha-2d`, the 9.2 atomic unit |
| Hand-coded counts in `tests/fixtures/public-contract.json` | A | B derived counts | `alpha-2b` |
| Availability re-export shells in `src/contracts/availability.ts` and `runtime/core/availability.ts` | A 2.2 | B single shared implementation and generated schema | `alpha-2b` |
| `isRecord`/`text` re-export in `src/contracts/dynamic.ts` | A 2.2 | B imports `shared/protocol/json-util.ts` directly and deletes the re-export | `alpha-2b` |
| `tests/expected-fail.json` entries for host/package/doc mirrors and test-spawn check scripts | A | E supervisor, typed tools, package allowlist and docs | `alpha-2e` |
| Old host HTTP/client/browser-bundle files and package/tests/docs assertions | current tree / B | E gateway-client, surfaces and package allowlist | `alpha-2e` |
| `tests/expected-fail.json` 的 22 条与 owner/expiry 豁免接受路径 | A | 空 ledger，只允许零条目 | `alpha-2e`, after the list is empty; the file stays as an explicit empty baseline |
| `docs/planning/refactor-roadmap.md` | A | none | `alpha-2e`, archive after the release |
| `tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip` | A | Negative fixture, not migration residue | Keep while 2.1.0 is the rejected legacy |

An entry may move to an earlier change only by updating this table and the owning proposal; it may not be deleted without deleting the test or shim it exempts. A's contract/behavior characterization tests (`tests/contract/*`, the availability corpus and the public count fixture) are permanent and are not cleanup targets.

## What not to do

- Do not start B before A's gate is green and the 2.1.1 zip/fixture are committed.
- Do not start C/D/E in parallel, and do not split one of them into "half a boundary" just to reduce PR size; split by boundary, not by file count.
- Do not delete the roughly 150 source-reading/gate-mirror tests before the generated artifact or public entry that replaces them exists. A records the untouched ones as expected-fail; B/C/D/E remove them in the change that owns the replacement. The A-touched files listed in A3 are the exception: A repairs or deletes their facts immediately and does not enter those failures in expected-fail. The only A-caused expected-fail entries are route-contract's two rules; boundary-governance and command-contract retain their pre-existing two rules each.
- Do not fold C+ back into A or B. The registry, manifest and addon settings changes are D's atomic 2.1.1 unit.
- Do not bump the plugin version before E. A-D are internal alpha changes; E is the release finish.

## Global-optimum guardrails

Every A-E change is judged against these rules, not only against its own exit condition. A change that passes its gate but violates one of these rules is not done.

1. **One root cause, one final owner.** A transitional mechanism is allowed only when the target owner and the replacing change are named. Two permanent mechanisms for the same fact are a regression even when both pass tests.
2. **No permanent second source.** A transitional projection MUST be generated from the target source, read-only, unused by new code, and deleted together with its readers. A hand-written second table is not a transition.
3. **Design decisions close implementation choices.** A boundary decision names the mechanism, owner, inputs/outputs, failure behavior and acceptance. "The implementer decides" is acceptable only for local naming or formatting, never for ownership, contract shape, version/compatibility or migration order.
4. **Tasks are executable without the author.** Every task names exact paths, commands, expected output and dependencies. No step may depend on an unstated decision or on a fact inherited from an older proposal.
5. **Each slice is gate-green and revertable.** If a slice cannot be reverted without breaking the next one, the split is wrong. Do not start a later change until the previous change is archived and its gate is green.
6. **Facts are verified before activation.** Paths, counts, commands, versions and test-collection rules are checked against the current tree. A stale fact is a P0 planning defect, not a documentation nit.

## Status

| Change | State | Location |
|---|---|---|
| `alpha-2a-foundation` | archived 2026-11-18 | `openspec/changes/archive/2026-11-18-alpha-2a-foundation/` |
| `alpha-2b-runtime` | archived 2026-11-29 | `openspec/changes/archive/2026-11-29-alpha-2b-runtime/` |
| `alpha-2c-execution` | archived 2026-12-02 | `openspec/changes/archive/2026-12-02-alpha-2c-execution/` |
| `alpha-2d-blender` | archived 2026-12-09 | `openspec/changes/archive/2026-12-09-alpha-2d-blender/` |
| `alpha-2e-host-release` | archived 2026-12-14 | `openspec/changes/archive/2026-12-14-alpha-2e-host-release/` |
| `alpha-2-contract-first-runtime` | superseded, historical | `openspec/future/alpha-2-contract-first-runtime/` |