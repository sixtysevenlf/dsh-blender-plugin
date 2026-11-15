# Proposal

## Why

3.1.0-alpha.1 has working tools, but two foundation problems block every later ownership fix. First, there is no single green signal: the real gate is a 275-line CI workflow plus 22 independent `check:*` scripts, source-reading tests mirror gate declarations, and a stale Windows-helper path is already drifting. Second, the source depends on its own build output: four files import `lib/runtime/*.js` through `src/host/runtime-bridge.ts`, so `scripts/build.mjs` must build runtime before host, and `tsc -b` alone cannot build the repository.

The Blender-side layout compounds both problems. `py/` and `extension/` sit at the repository root, far from the process they serve; moving them later would touch hundreds of paths after the contract and composition changes are already in flight. This change is deliberately foundation-only: make one gate, one build DAG, one shared set of cross-process primitives, and move the Blender-side units to `blender/` before the runtime, execution, Blender-boundary and host changes start.

## What Changes

- **One gate.** Add `scripts/gate.mjs` with one ordered table of every merge-blocking check, `npm run gate`, `--only <id>` and `--list`; make PR and release workflows run only install plus the gate; add a workflow-coverage check that rejects any check, build, test or publish command outside a declared step.
- **Characterization before motion.** Add contract tests for the six tool names/actions, the 29 routes, 36 families/239 ops and 25 registered (26 wire) addon commands, plus Python address/API/result characterization. Freeze the public counts in one fixture consumed by those tests.
- **Test layers and baselines.** Enforce unit/contract/integration/e2e capabilities in the gate; record existing violations in an expected-fail list where each entry names the later change that removes it, instead of migrating them in this change; the release change cannot archive until the list is empty. Replace the coverage and budget baselines with current merge-base baselines that name an owner and expire.
- **Shared primitives.** Add `shared/protocol/` (failure, result, route and command constants, NDJSON framing) and `shared/platform/` (spawn/kill-tree, ports, path mapping, WSL detection, file lock, home layout). Move the seven exports currently behind `src/host/runtime-bridge.ts`; delete that bridge. Keep one failure implementation and delete the duplicated host/runtime availability copies.
- **Build DAG.** Add TypeScript project references for `shared -> runtime` and `shared -> src`; make tests import source; delete the build-order workaround in `scripts/build.mjs:66-77` and the source-to-`lib` import exception. A clean `tsc -b` must build without a hand-ordered script.
- **Blender-side layout.** Move `py/dsh_runtime` to `blender/python/dsh_blender_runtime` and `extension` to `blender/addon`, rename the Python package/import to `dsh_blender_runtime`, and update every runtime path, addon import, manifest, build script, pyright/ruff/import-linter declaration, package allowlist, test and document in the same change. Copy the current 2.1.0 addon zip to `tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip` before any rebuild, then rebuild the source zip at the new paths so the source/zip packaging test stays green.
- **ADRs and documentation.** Record the fifteen cross-change decisions D1–D15 in `docs/adr/`, each with Status and an Implementation owner change; `docs/architecture.md` remains the living current-state guide and is updated in place for the four units, shared layer, build graph and `blender/` layout, not migrated wholesale into ADRs. `docs/planning/refactor-roadmap.md` stays a planning record until the last change is archived; the `docs/architecture/` directory is removed so it cannot be mistaken for a second architecture tree beside `docs/architecture.md`. This change implements D9/D10/D12/D15 and the directory/build foundation of D1; D2–D8, D11, D13 and D14 are owned by later changes.

**BREAKING (internal, alpha line):** Python package `dsh_runtime` becomes `dsh_blender_runtime` and moves under `blender/python`; the addon package moves under `blender/addon`. A released 2.1.0 addon imports `dsh_runtime` and cannot connect after this change; this change establishes the 2.1.1 identity, while the strict `>=2.1.1` host gate and settings-schema completion land in the Blender-boundary change. The six tool names, 36 families, 239 ops, 25 registered / 26 wire commands, 29 routes and protocol 13 are frozen.

## Capabilities

### New Capabilities

- `repo-gates`: one gate command is the only green signal, CI maps to the same table, gate steps are deterministic and locally reproducible, tests verify behavior rather than source text or gate mirrors, test layers are enforced, and coverage/budget baselines use a current merge base.
- `repo-architecture`: the four deployment units are grouped by process ownership, cross-process primitives live in one shared library, source never imports build output, and a clean project-reference build is the only build.

### Modified Capabilities

- None. This change deliberately changes no product behavior and no existing spec requirement; it only introduces the foundation capabilities above.

## Impact

- **Code:** new `shared/protocol/`, `shared/platform/`, `scripts/gate.mjs`, `tests/contract/` characterization suites, `docs/adr/`; `py/` and `extension/` move under `blender/`; `src/host/runtime-bridge.ts` and the duplicated availability implementations are deleted; `src/`, `runtime/`, tests, config and docs update their path/package references.
- **Build/CI:** TypeScript project references replace the hand-ordered runtime→host build; PR and release workflows call `npm run gate`; coverage and budget baselines are recomputed from the merge base.
- **Package:** `package.json#files` follows the new `blender/` paths; the addon zip is rebuilt from the moved source; no test, documentation source or TypeScript source is added to the package in this change.
- **Compatibility:** internal TypeScript/Python paths and the Python package name change; public tool/op/route/protocol counts do not. A 2.1.0 addon is no longer import-compatible; the rebuilt addon is versioned 2.1.1 here, but the strict host rejection lands with the Blender-boundary change.
- **Out of scope:** composition root, contracts generation, job/vision ownership, Python kernel/domain split, addon layering, host supervisor/tools, package allowlist and release. Those are the four later changes listed in `docs/planning/refactor-roadmap.md`.