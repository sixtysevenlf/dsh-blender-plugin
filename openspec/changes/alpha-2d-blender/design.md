# Design

## 1. Context and current state

alpha-2d-blender is the Blender-side refactor after A (layout/identity), B (contracts/Failure) and C (execution/jobs). The counts below were re-measured on 2026-12-03 before this design was written.

| Fact | Current value |
|---|---|
| Python package | blender/python/dsh_blender_runtime, 188 .py files |
| Python top-level areas | core, geometry, assembly, render, export, animation |
| *_dispatch functions | 25 |
| _j( calls | 744 (literal substring count) |
| import * lines | 98 |
| Bare {"error"} JSON paths | 12 (nested fields/tuple returns; top-level returns 0) |
| _impl files / lines | 127 / 32,833 |
| K.api( address strings | 175 outside _kit.py/_migration.py; 47 core-qualified lines (49 occurrences; mostly docstrings/comments) |
| Addon server.py | 566 lines, one class, unbounded queue.Queue() |
| Addon settings owners | settings_apply.py, settings_channel.py, settings_manifest.py |
| Commands | 25 registered / 26 wire, protocol 13, addon 2.1.1 |
| Contracts | 9 contracts/source/*.json; contracts/derived has only counts.json |
| modules.json | 43 modules, 6 domains, 5 nonAddresses, still read by runtime and addon |
| API declarations | 38: `_DshApi` 10, `_KIT.Api` 17, `_KIT.register` 11; literal `API = api({...})` 0 |
| modules.json functional readers | runtime/app-context.ts, runtime/kernel/python-source.ts, runtime/paths/manifest.ts, runtime/transport/settings.ts, scripts/gen-routes.mjs, kernel/offline_bootstrap.py (currently core/offline_bootstrap.py) |
| Host manifest walker | runtime/transport/settings.ts::buildManifest hashes modules.json entry files only; MANIFEST_ROOT_KEY is modules.json |

The target is consistent with ADR-0006 (kernel/workflow/domains), ADR-0007 (addon layers), ADR-0011 (declarations never enter runtime), ADR-0013 (2.1.1 identity, strict host gate in E) and ADR-0014 (one Python invoker, boot source in Python).

## 2. Goals and non-goals

Goals:

- Split the Python package into kernel/, workflow/ and five business domains; delete core/, _impl, facades and import *.
- Make dispatch(addr, op, args) and one Result/Failure envelope the only Python call and failure shape.
- Replace the addon's shared mutable server with connection/session/dispatch/commands/state/ui layers, a bounded queue, one settings store, generated command/parameter tables, independent presence and code-based pause.
- Generate op/address/command/settings projections from declarations; retire modules.json in one atomic unit.
- Keep every externally visible behavior: 6 tools / 36 families / 239 ops / 25 registered / 26 wire commands / 29 HTTP contract paths / 42 GUI dispatch routes (7/11/24) / protocol 13 / addon 2.1.1, op names, arguments and outputs.

Non-goals:

- No protocol change, no new wire command, no new op or family.
- No host supervisor, tool schema, package release or strict >=2.1.1 gate (alpha-2e).
- No Gateway job/vision ownership change (alpha-2c).
- No path-only move of runtime/vision or other host directories.
- No compatibility shim for 2.1.0; the old addon is a negative fixture only.

## 3. Target tree

    blender/python/dsh_blender_runtime/
      kernel/                 # K, address resolution, dispatch, Result/Failure,
                              # paths, env, facts, engine, runner, worker,
                              # offline_bootstrap, boot, act
      workflow/               # txn, gate, audit, contract, plan, presets,
                              # pipeline, evalharness
      geometry/ assembly/ render/ export/ animation/   # algorithms only
      generated/              # registry.py and other projections

    blender/addon/dsh_blender_bridge/
      __init__.py             # register + assemble only
      connection/             # socket, framing, backoff, send mutex; no bpy
      session/                # bounded queue, settings store, main-thread dispatcher
      dispatch/               # lookup, validation, Failure, pause gate
      commands/               # one module per family, handler(ctx, **params)
      state/                  # scene, pause, presence snapshots
      ui/                     # read-only session views / panels
      protocol/               # wire constants and the command declaration
      generated/              # command table, settings schema, failure codes

    contracts/
      source/python.json      # 7 domains, nonAddresses, package-root rules
      source/catalog.json     # family and link metadata; replaces the retired config/contracts.json
      derived/ops.json        # generated from Python API declarations and dispatch tables
      derived/addresses.json  # generated from the literal API declarations

    shared/protocol/
      addresses.generated.ts  # generated from contracts/derived/addresses.json
      boot.generated.ts       # path + sha256 for kernel/boot.py and kernel/act.py

The addon artifact keeps the existing extension layout; only Python module structure and generated files change.

## 4. Boundaries and ownership

| Fact / state | Owner | Consumers | Form |
|---|---|---|---|
| Python domains, non-addresses, package root | contracts/source/python.json | generator, boundary checks | generated Python registry |
| Op names/signatures and addresses | literal API = api({...}) plus declared Python dispatch tables for names/signatures; literal API only for addresses | derived/ops.json, addresses.json, catalog, routing | generated JSON |
| Host address table | contracts/derived/addresses.json | runtime/app-context.ts, runtime/kernel/python-source.ts, runtime/paths/manifest.ts, scripts/gen-routes.mjs | generated TS under shared/protocol/ |
| Catalog op existence | Python API/dispatch -> ops.json; host-only -> catalog hostOps | scripts/gen/catalog.mjs, catalog parity | generated JSON |
| Boot/act source | kernel/boot.py and kernel/act.py | PythonInvoker, headless | Python file + path/hash |
| Result / Failure shape | kernel/result.py | every Python module, invoker, addon receipt | one envelope |
| Session facts | kernel/facts.py | kernel, workflow, domains | explicit object |
| Manifest digest | host + addon, same algorithm | handshake, settings ack, diagnostics | full-tree sha256 |
| Wire commands / params | protocol/commands.py | addon, TS catalog, tests, docs | generated projections |
| Settings schema | contracts/source/protocol.json | host, addon, generated validators | generated schema |
| Queue capacity and settings | session/ constants and store | addon dispatcher, tests | bounded runtime state |

Dependency direction: domains -> workflow -> kernel. Domains never import each other. Kernel does not import bpy at module import time. Addon commands depend on state and dispatch, never on connection or UI. Runtime and addon code read generated projections under generated/ or shared/protocol/, never contracts/.

## 5. Key designs

### 5.1 Address resolver and dispatch

- generated/registry.py contains DOMAINS, MODULES, NON_ADDRESSES and PACKAGE_ROOT derived from python.json and the Python declarations. python.json records each module's target domain, legacy domain and legacy module name; the generated registry uses the target domain, and --compat only reproduces the 1.3 baseline.
- kernel/kit.py keeps the K object and K.api(addr). K.api, including the kernel/boot.py and kernel/offline_bootstrap.py installers, uses the same generated address resolver as dispatch, imports the public module on demand, and returns its literal API. It never returns None or a placeholder and never writes a per-module attribute. A retired core.* address names its replacement, not only a generic unknown list.
- kernel/dispatch.py exposes dispatch(addr, op, args). It resolves the address through the same registry, gets the module's API, and calls the op. Unknown address, non-address, _impl address or unknown op returns a Failure naming the accepted form.
- kernel/result.py defines the success and failure constructors. kernel/errors.py owns stable codes and fixes. The 744 _j calls and the 12 bare-error JSON paths migrate domain by domain to these constructors.
- Public modules declare one literal API = api({...}); the generator reads that form and the function signatures without importing bpy. A module without API is a helper, not an address.
- Declared Python dispatch tables are a second op source for ops.json; they are not a second API declaration form. Dispatch-only rows resolve through the module's declared dispatch table and do not add an API key. The literal API rule and the 2.6 rejection of _KIT.Api/_KIT.register/_DshApi stay unchanged.
- The only declaration form is API = api({...}); the api factory lives in kernel/kit.py. Task 2.6 normalizes the 38 declarations before the generator reads them.
- tests/fixtures/alpha-2d/api-surface.json records each stable module with the S0 legacy address, version, sorted op names and default_op. It does not record a hand-written target address: 2.4/2.6/5.x derive the module's target address from contracts/source/python.json (or the generated address projection) and compare version/op names/default_op. The S0 legacy address stays unchanged.
- _KIT.Api, _KIT.register and _DshApi are migration-only and are removed in 2.6.
- The generator rejects the old forms; it does not support two permanent syntaxes.

### 5.2 SessionFacts and paths

- kernel/facts.py defines SessionFacts (os, distro, home, engine, capture, diagnostics, features, runtime). Boot applies it once from the handshake settings block; headless/worker uses documented defaults.
- kernel/paths.py owns the 19 attributes currently installed by _paths_live.install, split by ownership: K.paths.win_path / wsl_path / blend_path / slashes / run / stage / progress / reload_modules / reload plus K.paths.out_dir / runtime_dir / workdir; K.facts.dsh_env / dsh_distro / env / run_id / session / outdir_env; the args list stays K.args. They read K.facts/K.args and are not exposed as reverse-injected K.<name> attributes. Call sites migrate in the same slice; 4.2 removes all old path/facts names, not only the nine path callables, and keeps K.args.
- _session.py and _paths_live.py are deleted. No sys.modules scan for settings_apply and no reverse injection remains.
- The addon sends facts through the existing settings block; the host's generated settings schema validates them.
- The addon's session/settings.py is not a facts store: it removes LAST_ENV/LAST_DIAGNOSTICS/LAST_FEATURES/LAST_ENGINE/LAST_CAPTURE/LAST_RUNTIME and passes the handshake settings block through the single facts handoff; no sys.modules scan remains.

### 5.3 Manifest digest and settings schema

- The digest covers every shipped .py file under the package root, including nested kernel/, workflow/ and domain files. Keys are relative paths with /; bytes are hashed; __pycache__ and *.pyc are excluded.
- contracts/source/protocol.json updates settings.schema.runtime.manifest so nested paths are valid, not only <domain>/<module>.py entry files.
- The addon's session/settings.py applies keys through the generated schema; unknown keys are ignored and reported. The three current settings modules collapse into one store with epoch/revision and one snapshot lock.
- settings_manifest.py walks the tree instead of reading modules.json; addon and host compare per-key digests and refuse a mismatch.
- runtime/transport/settings.ts::buildManifest is the host walker: it walks the package root, hashes every .py raw byte, excludes __pycache__ and *.pyc, keys with /, and has no modules.json root key. settings_manifest.py uses the same algorithm.
- protocol.json accepts nested keys. Tests: tests/unit/js/contract/settings-payload.test.ts plus the addon Python test cover a nested file, EOL, cache exclusion and manifest_ms.

### 5.4 Addon layering and failure semantics

- connection/ owns the socket, framing, reconnect/backoff and one send mutex. It never touches bpy.
- session/ owns the bounded queue (COMMAND_QUEUE_CAPACITY, default 64), the settings store and the main-thread dispatcher. Overflow returns a retryable busy Failure; stop rejects queued work.
- dispatch/ looks up the generated command spec, validates parameters, constructs the Failure envelope and runs the pause gate before calling a handler. The Failure builder lives in dispatch/ or a shared protocol module; session/queue.py may import it, but dispatch must not import session merely to obtain the builder.
- commands/ handlers receive (ctx, **params); ctx exposes pause, settings, scene and presence snapshots. No handler calls a private method on another mixin. pause/settings/presence session state is read through context/dispatcher; full bpy scene content may still be read from `bpy.context` on the main thread, and handlers must not read server private fields.
- state/ owns scene/pause/presence snapshots on the main thread. ui/ reads those snapshots. Host consumers decide failure and pause from ok/code, not from localized text or the transitional status field alone.
- Pause and termination are decided by Failure.code, not by localized text. presence_update is an independent additive Gateway→addon message: the Gateway sends it only to an addon that declared the capability, the addon only receives it, and presence state stays Gateway-owned.

### 5.5 Generated command and settings projections

- protocol/commands.py declares each command once: name, params, gate, pause-safe, network, handler name. scripts/gen/commands.mjs emits generated/commands.py and runtime/catalog/commands.generated.ts; the hand-written command_registry.py and runtime/catalog/commands.ts shells were deleted in 9.3 and must not be recreated; the generated declaration is the only table. The handler-name map is generated from or validated against that declaration, so commands/registry.py is not a second source. 6.4 uses the current generated declaration (protocol/commands.py -> generated/commands.py) and must not reintroduce command_registry.py; 7.1 extends CommandSpec with the param schema (type, required, minimum, maximum, enum) for every command that has params, including polling job keys, and regenerates both projections.
- scripts/gen-gateway-schema.mjs emits the addon settings validator from protocol.json.settings.schema; session/settings.py calls it.
- Counts remain 25 registered / 26 wire / protocol 13. A declaration change without regeneration fails npm run gen -- --check.

### 5.6 modules.json retirement

modules.json is a transitional projection, not a source. contracts/source/python.json records every module's target domain, legacy domain and legacy module name; the complete compat map includes kernel/workflow -> core, motion -> animation, sweep -> geometry, perf -> render and the plan/planner module rename. scripts/gen/python-registry.mjs --compat reproduces the legacy 6-domain modules.json from that map only for the 1.3 baseline; no one hand-edits modules.json. From 2.2 onward the generated modules.json is the target projection, and readers resolve the moved package paths; 2.3/2.4 may change only the moved keys. --shadow compares the compat projection, not the target python.json. 1.3 emits the address projection (contracts/derived/addresses.json and shared/protocol/addresses.generated.ts) from the target module list; 3.2 refreshes addresses.json from the literal API declarations; 9.2 only switches the host reader. --compat is not a runtime reader and is removed in 9.2.

The 9.2 unit settles the 20 alpha-2d expected-fail entries in 9.2a/9.2b, then stops --compat and --shadow and switches every reader:

- Python and the addon read generated/registry.py.
- The host reads shared/protocol/addresses.generated.ts, generated by scripts/gen.mjs from contracts/derived/addresses.json.
- scripts/gen-routes.mjs and check-routes.mjs read contracts/derived/addresses.json at build time.
- modules.json, runtime/paths/manifest.ts, the readPyManifest/moduleNameOf readers, the runtime/transport/settings.ts manifest dependency, and the --compat/--shadow modes are deleted.
- kernel/offline_bootstrap.py uses generated/registry.py; the runtime/paths/create.ts error text is updated.
- scripts/check-runtime-layout.mjs reads contracts/derived/addresses.json and contracts/source/python.json instead of modules.json, so the finalization gate still checks that every module resolves on disk.
- The 20 alpha-2d-blender expected-fail entries are settled inside the 9.2 unit before the retirement commit: 9.2a fixes the three behavior entries (motion traceback import, view dispatch, audit stub-gap envelope), and 9.2b moves or rewrites the 17 test-layer tests under tests/integration or imports generated counts. The retirement commit deletes modules.json, its readers and test_modules_registry.py; the alpha-2e entry for test_modules_registry.py is migrated to tests/unit/python/test_generated_registry.py with its owner unchanged.

Acceptance: rg "modules\.json" runtime blender scripts returns only historical comments, no functional reader.

### 5.7 Boot source and invoker

- kernel/boot.py is the persistent kernel bootstrap entry, including the engine prelude; kernel/act.py is the act wrapper; kernel/offline_bootstrap.py remains an offline/headless helper, not a second bootstrap source.
- scripts/gen.mjs emits shared/protocol/boot.generated.ts with BOOT and ACT entries; each entry exports `path` (the relative .py path) and `sha256` (the file hash).
- PythonInvoker uses one fixed prefix (install package root, import kernel, call invoke) plus a JSON payload and parses one JSON Result; all stdout marker parsing lives there.
- kernelBootstrap, GPU_PRELUDE and ACT_WRAPPER are deleted from runtime/kernel/python-source.ts; runtime/core/engine/context.ts, runtime/core/engine-api/act.ts, runtime/execution/headless/script.ts and runtime/execution/headless/options/gpu.ts consume the generated boot projection instead of embedded source.
- tests/unit/js/kernel-source-characterization.test.ts is rewritten against the .py source, and tests/fixtures/paths-characterization.json is updated.
- Acceptance: no Python source constant in runtime/**/*.ts; headless boot starts from kernel/boot.py; one JSON Result.

### 5.8 Catalog op source

- contracts/source/catalog.json keeps family metadata (f, prefix, requires_session, write_scope, when, not, sk, key) and the non-derivable link metadata (mode, aliases, hostOps, pythonExtras, host reasons).
- contracts/source/catalog.json loses its ops arrays; config/contracts.json is retired, and its pythonTables/table/addr fields are replaced by ops.json/addresses.json.
- scripts/gen/catalog.mjs merges the catalog metadata with ops.json and derives short names from prefix.
- config/contracts.json, scripts/catalog_dispatch_keys.py and tests/unit/js/contract/catalog-dispatch-parity.test.ts are retired.
- ops.json contains one row per Python-backed op: family, op, full name, address, signature. It includes the 17 dispatch-only rows and the API-backed qc_render help alias to the canonical render_help row (18 catalog additions in total), and keeps every non-catalog API row with catalog:false. The 16 host-only ops are catalog hostOps with a reason and never enter ops.json; aliases resolve to an existing ops.json row. addresses.json maps API declarations to module/API. An API name wins over a dispatch key; kernel dispatch checks the API table first and uses DISPATCH only as a fallback. scripts/gen/python-registry.mjs declares each dispatch table's module/file/function in DISPATCH_SPECS; that declaration must be validated against the current Python tables and must not contain op names or become a second op list.
- Tests: adding an API or dispatch op makes the catalog include it; removing it fails the generator/parity test; a hostOp without reason or an alias to a missing op fails; true CATALOG + ops.json parity is 239; opOrder is order-only and never decides membership.
- No new source file.

### 5.9 D residual closure

- 3.2: boot/offline K.api and dispatch share one address resolver; retired core.* names the replacement.
- 3.4: only _migration.py may mention a retired per-module name; no implementation path points at core/, including returned receipt strings.
- 6.3: unknown-only settings revisions are acknowledged with the ignored key in settings_update_ack.ignored.
- 6.7: host transport accepts ok=false without the legacy status and decides pause from code, not localized text.
- 6.8: dispatch owns the Failure builder; CommandContext and state/ expose pause/settings/scene/presence snapshots; the handler map is generated or declaration-validated. The main-thread tick refreshes the scene snapshot before dispatch; a context port without a producer is not accepted. The snapshot is session state, not a replacement for full scene data.
- 7.1: every real handler parameter, including polling job keys, is declared and schema-checked; a real-handler smoke does not replace resolve_handler.
- S-1: 3.4 deletes the dead _kit.py shim and the stale dsh_*_api kernel-module statistic; 6.3 removes the unused _check_node re-export; 6.7 removes the message-regex isPauseError or makes it code-based.
- S-2: 6.8 strengthens test_addon_commands.py and the addon dispatch status assertions; 7.1 removes the test helper's inspect.signature parameter inference.
- S-3: 9.4 makes the default pytest import mode collect and pass without --import-mode=importlib; 9.5 reruns the four PR jobs after 9.4.

Acceptance: a checkbox count is not sufficient until all tasks are checked again; re-run npm run gate, openspec validate --strict, python -m pytest -o addopts= tests/unit/python tests/integration/python tests/contract/python -q and the four PR jobs after the fixes.

## 6. Migration slices and TDD gates

Each slice is independently gate-green and revertable. Moving code does not change behavior; behavior changes (queue, Failure, settings) have their own failing test first.

| Slice | Change | Test-first evidence |
|---|---|---|
| S0 Characterization | Capture the pre-refactor interface behavior at the capture-entry commit recorded by 1.1 (the entry is test/config-only and committed before capture; 1.4 runs the gate at the 1.1 fixture commit and records both the capture-entry SHA and the worktree SHA): 239 catalog entries, read-only dispatch results from the PLAN_READ_ONLY_OPS ∩ resolved-address candidate set, the 12 legacy bare-error JSON paths, the 38 API tables, fake-gateway frames (settings ack, pause, presence, FIFO) and the existing catalog/animation/route contracts. The animation e2e is promoted to the Ubuntu Blender gate and the existing Windows gate in 1.5. No production code. | fixtures generated by the capture command on the clean baseline tree; tests pass there; existing permanent tests named in Reuses; snapshots are migration-only; both PR gates run blender-native-animation |
| S0.4 Baseline gate | Run the existing full gate in a separate `git worktree` at the 1.1 fixture commit (the test/config-only commit immediately after the capture-entry commit; the capture-entry SHA remains in the fixtures) (`npm run setup:dev` then `npm run gate` in the worktree) and save the row table plus every expected-fail entry whose owner is alpha-2d-blender. No production code. | baseline-gate.json records the worktree path, worktree_sha and capture_entry_sha; owner-filtered entries (20 on the current tree, not a line count); 1.1-1.5 green before 2.x |
| S0.5 Animation PR gate | Promote the existing animation native e2e to a permanent gate row and run it in the Ubuntu Blender gate and the existing Windows gate. | blender-native-animation row; both PR gates green; only the animation module runs; local e2e remains optional; the row is reported in the existing Windows job's `GITHUB_STEP_SUMMARY`, so no separate job is added |
| S1 Registry groundwork | Add contracts/source/python.json with the target 7 domains and per-module target domains plus legacy module names; the compat projection maps kernel/workflow -> core, motion -> animation, sweep -> geometry, perf -> render and plan/planner; add python-registry.mjs --compat and --shadow. Shadow compares the compat projection with the current legacy modules.json, not the target python.json; 1.3 also emits the address projection (addresses.json + addresses.generated.ts) from the target module list; --compat only reproduces the 1.3 baseline; no runtime switch. | shadow no diff against legacy modules.json; compat regenerates modules.json; address projection has 38 addresses; generator --check |
| S2 Kernel/workflow skeleton | Create packages and move kernel/workflow modules; update import-linter layers, dispatch.json, routes.generated.ts, addresses.generated.ts, the moved K.api callers and modules.json from the target projection in the same commit. | imports, boundary tests and unit suite green; route addresses resolve; no behavior diff |
| S2.5 Boot/invoker | Move the embedded Python source into kernel/boot.py and kernel/act.py; switch to one PythonInvoker with a fixed prefix plus JSON payload and one JSON Result; reference path/hash from a generated projection. | no Python source constant in runtime/**/*.ts; headless boot from the .py entry; one JSON Result |
| S2.6 API declaration normalization | Normalize the 38 module API declarations to the literal API = api({...}) form; add the api factory to kernel/kit.py. Dispatch tables remain a separate op source and are not a second API declaration form. | 38 literal declarations; old forms rejected; API tables equal S0 |
| S3 Dispatch/Result | Add kernel/dispatch.py, result.py, errors.py; migrate _j and the 12 bare-error JSON paths one domain at a time. | success fields equal op-surface.json; only the 12 legacy_errors rows may use allowed_delta; _j count reaches 0 |
| S3.5 Catalog op source | Make contracts/derived/ops.json the only Python-backed op-existence source; strip the catalog ops arrays and retire config/contracts.json (its pythonTables/table/addr fields are replaced by ops.json/addresses.json) and the catalog-dispatch parity mirror; host-only ops stay in hostOps and opOrder is order-only. | add/remove API or dispatch-op tests; hostOp/alias negative tests; true CATALOG + ops.json parity 239; catalog.test.ts and op-contract.test.ts stay permanent; only the parity mirror is retired and its assertions are carried into the new parity test |
| S4 SessionFacts | Add facts.py, paths.py with the full os/distro/home/engine/capture/diagnostics/features/runtime fields; migrate path helpers, delete kernel/session.py and the env scan, and remove addon LAST_*. | settings fixtures unchanged; four session-facts scenarios and paths-migration tests pass; one handoff; no sys.modules scan |
| S5 Facade merge | Merge _impl into public packages one facade group at a time; delete import * and facade loops. | public API/table equality; boundary tests green |
| S6 Addon layers | Extract connection/session/dispatch/state; add bounded queue, non-empty stop Failure, explicit ctx, code-based pause and the Gateway→addon presence_update. | fake gateway tests for overflow, non-empty stop, pause, thread ownership, explicit ctx and presence direction |
| S7 Generated commands/settings | Replace hand-written command and settings tables with generated projections; the thin re-exports were deleted in 9.3 and must not be recreated. | 25/26 counts, bounds/enum parameter errors, settings ack parity |
| S8 Manifest/2.1.1 | Full-tree digest, generated settings schema, rebuilt zip, 2.1.0 fixture. | host and addon full-tree digests agree; nested file, EOL and cache exclusion; no modules.json root key; extension validator; artifact hash |
| S9 Address migration | Final address validation and cleanup: per-slice moves already updated routing and consumers; update catalog/preload/tests/docs, retire modules.json and both generator modes, and keep the 42 GUI route contract. | real CATALOG + ops.json parity 239; 42 GUI routes (7/11/24) field-by-field equal; no core-qualified K.api string; no modules.json reader; old address rejection; full gate |

Address migration and its consumers are one boundary: each 2.x slice updates contracts/source/dispatch.json, runtime/core/dispatcher/routes.generated.ts, shared/protocol/addresses.generated.ts and the K.api callers for its moved modules in the same commit; 9.1 is the final validation, not the first switch.

The slice order follows ADR-0012: one boundary per slice, no behavior change while moving. S6/S7 touch the addon; S2-S5 touch Python. They may be developed in parallel only after S1, S0, S0.4 and S0.5 are green, but each lands as its own gate-green slice.

## 7. Address migration table

| Current | Target |
|---|---|
| core.kit, core.engine, core.runner, core.worker, core.offline_bootstrap | kernel.* |
| core.txn, core.gate, core.audit, core.contract, core.planner, core.presets, core.pipeline, core.evalharness | workflow.* (planner -> workflow.plan) |
| core.motion | animation.motion |
| core.sweep | geometry.sweep |
| core.perf | render.perf |

The generator emits the migration table into derived/addresses.json; old addresses raise a migration error naming the new address. No second alias table is kept at runtime. A migrated caller that the import-linter allows to import directly must do so; a caller that must stay dynamic keeps K.api with the new address. The gate forbids the old core-qualified string, not K.api itself.

## 8. Compatibility and verification

- Public invariants: 6 tools, 36 families, 239 ops, 25 registered / 26 wire commands, 29 HTTP contract paths, 42 GUI dispatch routes (7/11/24), protocol 13, addon 2.1.1.
- Permanent contract checks: host and addon manifest digests agree on the full tree; Python-backed catalog op existence comes from ops.json, with hostOps for host-only ops and aliases for existing ops; boot has one source; there is no second command table; the 42 GUI route fields equal contracts/source/dispatch.json.
- Op names, parameter names, output fields and error codes remain compatible; behavior changes are limited to addon queue overflow, Failure codes and presence transport, each covered by a failing test first. During S3, success payloads remain equal to op-surface.json for the read-only candidate; the 12 legacy bare-error JSON Pointer paths (nested fields/tuple returns; top-level `return {"error": ...}` is 0) are the only exception, with allowed_delta keys fixed to ok/code/stage/fix/retryable. Write-op success shapes are not pinned by S0; that risk is carried by 3.3/3.4 and the existing tests named there. Success shape is never relaxed.
- The addon 2.1.0 artifact is a negative fixture; the strict host gate and rejection message remain in alpha-2e. The "Old addon is rejected" scenario is verified by alpha-2e-host-release, not by D; D only keeps the 2.1.0 fixture and ships the 2.1.1 artifact.
- Every slice runs the gate rows for its layer; local finalization runs the full Windows gate, and the draft PR runs the four CI jobs (ubuntu, windows, coverage, Blender rows).
- Manifest digest and settings apply are measured (manifest_ms) so the full-tree hash does not silently exceed the acknowledgement budget.

## 9. Risks and rollback

| Risk | Mitigation |
|---|---|
| 744 _j replacements change payloads | one domain per commit; characterization fixtures; parity tests |
| Address migration breaks 175 K.api address strings (47 core-qualified lines) | generated address table; per-slice consumer updates; migration errors; grep gate for core. |
| _impl merge changes import order | one facade group per commit; public API equality tests |
| Addon thread regressions | fake gateway tests for thread ownership, overflow, stop, pause; real Blender smoke |
| Digest cost on UNC/read-only roots | measure manifest_ms; exclude caches; no writes under root |
| modules.json window | generator --compat keeps one derived projection until the atomic retirement |
| 2.1.0 compatibility drift | fixture negative test; no dual stack; strict gate owned by E |
| Host projection becomes a hand-written source | generated from addresses.json by scripts/gen.mjs; npm run gen -- --check; runtime never imports contracts/ |
| Catalog metadata and ops drift apart | one generator merge; add/remove-op parity tests; 239 ops stay the count |
| boot .py lands before the TS switch | one atomic slice (2.5): add boot.py, switch the invoker, delete the embedded source |
| 38 API declaration forms coexist | 2.6 normalizes all 38 before 3.2; the generator rejects old forms; API equality against S0 |

Rollback is per slice: each commit is a gate-green unit; reverting it restores the previous tree without changing the public contract.

## 10. Test strategy

- Characterization first (S0): capture the pre-refactor interface behavior at the capture-entry commit recorded by 1.1 (the entry is test/config-only and committed before capture; 1.4 runs the gate at the 1.1 fixture commit and records both the capture-entry SHA and the worktree SHA), not a moving HEAD. S0 pins public interface behavior: op JSON, API tables, wire frames and catalog counts. Internal layout is covered by permanent import, layer and registry tests, not by S0. These tests pass before any refactor. The snapshots are migration oracles, retired in 9.3; permanent regression stays in the existing tests named in Reuses.
- Existing tests are the permanent regression layer. Each 1.x task names its Reuses: the existing tests that stay, the existing fixture/scene it reuses, and the layer the new fixture adds. Do not duplicate an existing assertion in a migration fixture; do not move a numeric e2e assertion into a unit test.
- Fixture lifecycle: a fixture is either a permanent contract snapshot or migration-only. Migration-only fixtures and modes (op-surface.json, api-surface.json, addon-surface.json, baseline-gate.json, --compat, --shadow) must name the task that removes them. A migration-only fixture may be updated only in the task that declares the corresponding behavior change; the update must list old→new leaves as JSON Pointer paths with old and new values (for example `/result/error`) and be reviewed as its own diff. The 1.1 capture entry is implemented and committed before capture, and the capture command records that commit as `_meta.baseline_sha`; `git status --porcelain` is empty before writing; the committed fixture must be generated only by that command. Re-recording a fixture from a refactored tree is a review failure. A permanent fixture changes only in a task that declares the behavior change.
- Baseline gate: 1.1 implements the test/config-only capture entry, commits it first, and records that commit as `_meta.baseline_sha`. The generated fixtures are committed in the next 1.1 fixture commit. 1.4 creates a separate `git worktree` at that fixture commit, runs `npm run setup:dev` and `npm run gate` inside it, records the worktree path, `worktree_sha` and `capture_entry_sha`, and records every gate row plus every expected-fail entry whose owner is alpha-2d-blender (20 on the current tree; filter by owner during recording, not by file line count). baseline-gate.json stores only the gate rows and the owner-filtered expected-fail entries, not a registry baseline. 1.1-1.5 must be green before any 2.x task starts. The snapshot is historical; the permanent gate stays the existing one.
- Plan-ID gate: new characterization tests must not use plan-ID-shaped labels (S0/S1/T1 etc.) in test names, docstrings, comments or log strings; use CHARACTERIZATION or PRE_REFACTOR. Raw fixture business values may contain such tokens; exactly one narrow config/plan-ids.json exemption covers tests/fixtures/alpha-2d/op-surface.json because those tokens are modeling-stage/draft-table business values, not plan IDs. The exemption is added only after the fixture exists (so its path is not dangling), is scoped to that file, and is removed in 9.3 together with the fixture. The 1.1 fixture commit also regenerates config/plan-id-baseline.json with check-plan-ids --write-baseline; the only expected baseline changes are the new op-surface fixture entry, the totals and generatedAt, and the full plan-ids contract test must pass. Never sanitize, rewrite or re-capture raw fixture values to satisfy the checker; only _meta.baseline_sha in op-surface.json and api-surface.json may change when the capture-entry commit is rebuilt. node scripts/check-plan-ids.mjs --enforce must exit 0 at the capture-entry commit and after the fixture commit.
- Baseline rebuild invariant: the capture-entry commit is test/config-only. If it is rebuilt after 1.1 changes, amend/rebase 1.1-1.3, update _meta.baseline_sha in op-surface.json and api-surface.json, and recreate the 1.4 worktree at the new 1.1 fixture commit. The new baseline must differ from the previous capture-entry commit only in tests/config and the baseline SHA metadata; the capture-entry SHA in _meta.baseline_sha must be the new capture entry, while worktree_sha is the new 1.1 fixture commit. A commit containing 1.2/1.3 production changes is never a baseline. If the commits are already pushed, do not rebase and do not force-push: stop and get an explicit new-baseline decision; do not use a follow-up commit on top of 1.2/1.3 as the baseline.
- Test-layer placement: characterization and generator/registry tests that read repo source or assert exact counts live under tests/integration; do not weaken unit/no-repo-source or contract/no-source-text/no-literal-count with exceptions. True CATALOG + ops.json parity belongs under tests/integration/js/contract; no migration fixture is re-recorded or restored after 9.3. Keep the moved test's assertions and fixture values unchanged; adjust only import/path resolution. The 20 alpha-2d-blender entries are settled under this rule in 9.2a/9.2b, before the 9.2 retirement commit. 9.4 repairs the permanent module-basename collection shadow and the integration-only baseline after 9.3; 9.5 reruns the final CI only after 9.4 is green.
- Blender test version: pin 4.2.23 LTS in the scripts/gate.mjs fallback, the PR and release workflow cache/download/checksum entries, and workflow-coverage; never use a floating 4.2 LTS label. All Blender gate rows run on that exact version. The existing Windows gate uses https://download.blender.org/release/Blender4.2/blender-4.2.23-windows-x64.zip with sha256 82e791475779a7342424a480bdde9a20b43710da9264c60346125aa16cd910cb; the Linux PR/release jobs keep the Linux SHA. The PR CI jobs are the automated gate; a real Windows/GPU/installed-Blender smoke remains a manual release check, not a per-change local requirement.
- Verify command convention: Python tests run through python -m pytest <path> -q with the same Python that npm run test:python selects. node scripts/test.mjs unit/integration -- ... is Vitest-only and must not receive Python paths. If a single-file Python entry is needed, add a pytest passthrough to scripts/test.mjs first; do not fake it with a Vitest filter.
- Determinism: normalize absolute paths, temporary directories, timestamps, generated IDs, float precision and key order before comparing; animation numeric values stay in the real-Blender e2e with the existing tolerance; use the .linux fixture variants where the existing fixture convention requires them. A migration snapshot must not depend on machine locale, time zone or temp path.
- Interface vs internal: S0 fixes public interface behavior (op JSON, API tables, wire frames, catalog output). Internal moves are guarded by permanent import-linter, layer, registry and ownership tests; a characterization test must not assert private module paths, queue implementation details or facade structure. When an internal change has an observable interface, assert the interface, not the internal shape.
- The animation tests (tests/e2e/blender/native/animation.py and the existing animation unit tests) remain permanent; 1.5 promotes the animation native e2e to a permanent PR gate row, and no permanent floating-point snapshot is added. The 42 GUI route/field contract test is permanent.
- op-surface schema: the fixture's `legacy_errors` array records the 12 measured legacy error paths, each with file, line, addr, op, args, json_path (JSON Pointer), legacy_value and allowed_delta; the allowed_delta keys are fixed to ok/code/stage/fix/retryable. These are nested field/tuple paths, not 12 top-level error returns. S0 dispatches only the read-only policy/address candidate; write-op success shapes are not pinned by S0 and stay with the existing tests named in 3.3/3.4.
- Catalog metadata: the new catalog-op-parity test compares the animation family's when/not/sk/key/requires_session fields against contracts/source/catalog.json; counts alone are not enough.
- SessionFacts tests: 4.1/4.2 cover engine preference, pause-safe capture defaults, headless defaults and apply-deletes-nothing.
- API tables: api-surface.json is read-only after 1.1; comparisons map by stable module and derive the target address from python.json, then compare version/op names/default_op. The S0 legacy address is never re-recorded.
- Address strings: K.api stays the resolver; the gate only requires no core-qualified string for moved modules. 2.2/2.3/2.4 migrate their callers; 9.1 does the final zero check.
- Unit: import only the module under test; fake bpy, sockets and timers. Test queue capacity, failure codes, address rejection and settings diffing.
- Contract: generated ops/addresses/commands/counts; catalog parity; command matrix; manifest key shape; 25/26 counts.
- Integration: fake Gateway/addon channel; one in-process addon session; verify thread ownership and acknowledgement ordering.
- E2E: real Blender 4.2 only for the smoke path (handshake, one read, one write, pause, capture); no CI-only relaxation.
- TDD protocol: every behavior task starts with a failing test (red), then the smallest implementation (green), then refactor. No skip, no retry, no relaxed assertion; known pre-existing failures use the existing expected-fail ledger with an owner and expiry, and D removes its own entries.
