# Tasks

## 1. Characterization and contract groundwork

- [ ] 1.1 Capture the pre-refactor Python op surface: at the start of this task, capture the baseline commit with `git rev-parse HEAD` and record it in the `_meta` block together with the capture command; add a characterization test for the 239 catalog entries, the read-only dispatch results and the 12 legacy bare-error paths using fixtures; record family, op, address, args and raw JSON result in tests/fixtures/alpha-2d/op-surface.json. Only ops whose family write_scope is "none" are dispatched; write entries are catalog-only and stay covered by the existing unit/e2e tests. Pin K.out_dir to a temporary directory. Record the 38 module API tables (address, version, sorted op names, default_op) in tests/fixtures/alpha-2d/api-surface.json. The animation numeric surface is not duplicated here: it stays with tests/e2e/blender/native/animation.py and the existing animation unit tests; 1.5 promotes that e2e to the PR Blender job. 1.4 records and verifies the same baseline SHA.
  Scope: tests/unit/python/test_op_characterization.py, tests/fixtures/alpha-2d/op-surface.json, tests/fixtures/alpha-2d/api-surface.json
  Out: no production code; no new animation unit test or animation-surface.json
  Lifecycle: migration oracle only; op-surface.json, api-surface.json and test_op_characterization.py are removed in 9.3. The existing animation e2e and unit tests remain permanent; 1.5 makes the e2e a permanent PR gate.
  Reuses: tests/e2e/blender/native/animation.py, test_animation_dispatch.py, test_animation_pure.py, test_animation_metrics.py, test_kit_api.py, test_facade_contract.py, test_availability_contract.py, catalog.test.ts, op-contract.test.ts, tests/fixtures/README.md
  Verify: python -m pytest tests/unit/python/test_op_characterization.py -q exits 0; op-surface.json contains 36 families, 239 catalog entries and 38 addresses; every read-only entry has args and a result; every write entry is catalog-only; api-surface.json contains 38 addresses with version, sorted op names and default_op; a mutation case that changes one recorded leaf in memory fails; the 12 legacy error rows are present; no animation numeric fixture is added.

- [ ] 1.2 Capture the pre-change addon surface by extending the existing fake Gateway in tests/integration/python/test_addon_protocol_frames.py: record the frame shapes for settings acknowledgement (applied/pending/ignored/failed, one ack per epoch/revision), the pause gate, the current presence parameter of get_viewport_screenshot, FIFO drain order of three queued commands, and the exact outbound frames for ping, get_addon_info, get_scene_info, get_activity_state, get_selection and execute_code. Record the sequence with no timestamps; the queue is unbounded before 6.2, so record drain order only and do not assert overflow. The existing 25-command matrix stays the command-parameter oracle; do not duplicate it. Settings-ack behavior stays with test_addon_session_settings.py; pause behavior stays with the existing pause tests.
  Scope: tests/integration/python/test_addon_protocol_frames.py, tests/fixtures/alpha-2d/addon-surface.json
  Out: no addon code; no second 25-command execution suite; no duplicate settings-ack behavior test
  Lifecycle: fake-gateway tests permanent; addon-surface.json migration-only and may be updated only by 6.2 (queue), 6.4 (pause/Failure code), 6.6 (presence) and 7.1/7.2 (generated receipts), each update listing old→new leaves and reviewed as its own diff; removed in 9.3.
  Reuses: test_addon_protocol_frames.py (extend), test_addon_command_matrix.py, test_addon_session_settings.py, test_addon_readonly_pause.py, test_addon_pause_event.py, test_addon_command_registry.py
  Verify: python -m pytest tests/integration/python/test_addon_protocol_frames.py -q exits 0; fixture records 25 registered / 26 wire commands, settings_ack, pause legacy envelope, presence parameter, FIFO order and the six named receipts; a mutation case that changes one recorded frame fails.

- [ ] 1.3 Add contracts/source/python.json with the target 7 domains, nonAddresses and package-root rules; add an explicit compat projection that maps kernel and workflow back to the legacy core domain; add scripts/gen/python-registry.mjs with --compat and --shadow. Do not switch runtime readers yet. --shadow compares parsed JSON (version, domains, nonAddresses, packages, modules) with the current legacy blender/python/dsh_blender_runtime/modules.json at the start of this task and names the first differing key; do not compare bytes or formatting. --compat writes the legacy 6-domain modules.json from the compat projection.
  Scope: contracts/source/python.json, scripts/gen/python-registry.mjs, tests/unit/js/contract/python-registry.test.ts
  Out: no runtime or addon reader changes
  Lifecycle: contracts/source/python.json and the generated registry are permanent; --compat and --shadow are migration-only, removed in 9.2.
  Reuses: test_modules_registry.py, modules.json
  Verify: node scripts/gen/python-registry.mjs --shadow exits 0 and reports no diff; node scripts/gen/python-registry.mjs --compat regenerates modules.json and git diff --exit-code -- blender/python/dsh_blender_runtime/modules.json is empty.

- [ ] 1.4 Record the pre-refactor baseline gate: the baseline commit is the `git rev-parse HEAD` captured at the start of 1.1; record the same SHA in this file and verify it matches the commit under test. Run the existing full gate at that commit and save the row table and the 29 alpha-2d expected-fail entries to tests/fixtures/alpha-2d/baseline-gate.json; baseline-gate.json stores only the gate rows and expected-fail entries, not a registry baseline. 2.x must not start until 1.1-1.5 pass.
  Scope: tests/fixtures/alpha-2d/baseline-gate.json, openspec/changes/alpha-2d-blender/tasks.md
  Out: no production code; no new test suite; no expected-fail entries removed
  Lifecycle: migration-only baseline snapshot; removed in 9.3, after the D-owned expected-fail entries are removed.
  Reuses: tests/expected-fail.json, npm run gate, the existing unit/integration/contract suite
  Verify: npm run gate exits 0 at the baseline commit; baseline-gate.json records every gate row and the 29 alpha-2d expected-fail entries; the recorded SHA equals the SHA captured at the start of 1.1 and matches the commit under test; after committing 1.4, git status --short is empty.

- [ ] 1.5 Promote the existing animation native e2e to a PR gate: add a blender-native-animation row to scripts/gate.mjs that runs the animation module of tests/e2e/blender/test_native_e2e.py, add the row to the Blender job `--only` list in .github/workflows/pr.yml, and update scripts/checks/workflow-coverage.mjs to require it. The row runs on ubuntu with Blender 4.2.10, needs the committed extension zip, and uses the same Python/venv resolution as the other gate rows. Update tests/README.md so the animation e2e is no longer described as release-only.
  Scope: scripts/gate.mjs, .github/workflows/pr.yml, scripts/checks/workflow-coverage.mjs, tests/README.md
  Out: no production Python/TypeScript behavior; no change to the e2e scene; no new e2e test
  Lifecycle: permanent gate row; the existing e2e remains permanent; no migration fixture
  Reuses: tests/e2e/blender/test_native_e2e.py, tests/e2e/blender/native/animation.py, tests/e2e/blender/native_manifest.py, tests/e2e/blender/harness.py
  Verify: npm run gate -- --only blender-native-animation exits 0 on a machine with Blender 4.2.10 and DSH_BLENDER_EXE; the Blender PR job runs blender-validate,linux-preview,blender-native-animation; node scripts/checks/workflow-coverage.mjs exits 0; the row selects only the animation module (pytest -k animation).

## 2. Kernel and workflow split

- [ ] 2.1 Create kernel/ and workflow/ package skeletons and the final import-linter layers (five domains | workflow | kernel); update pyproject.toml, check-python-imports, and the exact assertions in tests/unit/python/test_python_layers.py and tests/unit/js/contract/boundary-governance.test.ts. No modules move yet.
  Scope: blender/python/dsh_blender_runtime/kernel/__init__.py, blender/python/dsh_blender_runtime/workflow/__init__.py, pyproject.toml, tests/unit/python/test_python_layers.py, tests/unit/js/contract/boundary-governance.test.ts
  Out: no module moves; no modules.json change
  Reuses: tests/unit/python/test_python_layers.py, tests/unit/js/contract/boundary-governance.test.ts
  Verify: npm run check:python-imports exits 0; python -m pytest tests/unit/python/test_python_layers.py -q exits 0; npm run typecheck exits 0.

- [ ] 2.2 Move kernel helpers from core/ to kernel/ (kit, engine, runner, worker, offline_bootstrap); update imports and the compat modules.json projection in the same commit. First add a test that imports each moved module without bpy.
  Scope: blender/python/dsh_blender_runtime/kernel/**, blender/python/dsh_blender_runtime/core/{kit,engine,runner,worker,offline_bootstrap}.py, blender/python/dsh_blender_runtime/modules.json, tests/unit/python/test_kernel_free_import.py
  Out: no dispatch/Result changes yet; no boot.py or act.py; 2.5 owns them
  Verify: python -m pytest tests/unit/python/test_kernel_free_import.py -q exits 0; node scripts/check-python-imports.mjs exits 0; grep for core.kit/core.engine/core.runner/core.worker/core.offline_bootstrap in runtime code returns no import path.

- [ ] 2.3 Move workflow modules from core/ to workflow/ (txn, gate, audit, contract, planner -> plan, presets, pipeline, evalharness), moving each public package together with its _impl sibling and keeping the facade/impl split; the facade merge is 5.1. First add characterization tests for each public API table and one representative op.
  Scope: blender/python/dsh_blender_runtime/workflow/**, blender/python/dsh_blender_runtime/core/{txn.py,gate,gate_impl,audit,audit_impl,contract,contract_impl,planner.py,presets.py,pipeline.py,evalharness.py}
  Out: no domain moves; no facade merge; no Result envelope yet
  Verify: characterization tests pass; node scripts/check-python-imports.mjs exits 0; modules.json is regenerated by --compat and unchanged except the moved keys.

- [ ] 2.4 Move the domain-specific core modules: core/motion/ (facade) and core/motion_impl/ (implementation) -> animation/motion/ (facade) and animation/motion_impl/ (implementation); core/sweep.py -> geometry/sweep.py; core/perf.py -> render/perf.py; keep the facade/impl split for 5.3. Delete the remaining core/ package and update imports, routing and modules.json projection. Add a test that each target address imports and its API table is unchanged.
  Scope: blender/python/dsh_blender_runtime/animation/motion/**, blender/python/dsh_blender_runtime/animation/motion_impl/**, blender/python/dsh_blender_runtime/core/motion/**, blender/python/dsh_blender_runtime/core/motion_impl/**, blender/python/dsh_blender_runtime/geometry/sweep.py, blender/python/dsh_blender_runtime/render/perf.py, blender/python/dsh_blender_runtime/core/__init__.py, blender/python/dsh_blender_runtime/modules.json
  Out: no dispatch/Result changes; no facade merge yet
  Verify: python -m pytest tests/unit/python/test_domain_moves.py -q exits 0; animation.motion API equals api-surface.json; modules.json has no core.* keys; no core/ directory remains.

- [ ] 2.5 Move the kernel bootstrap, the GPU engine prelude and the act wrapper into kernel/boot.py and kernel/act.py as the only source; switch the host to one PythonInvoker with a fixed prefix plus a JSON payload and one JSON Result; reference the two files by a generated path/sha256 projection; delete the embedded Python source builders. First add tests that boot from the .py entry and that runtime/**/*.ts contains no Python source constant.
  Scope: blender/python/dsh_blender_runtime/kernel/{boot.py,act.py}, runtime/kernel/python-source.ts, runtime/core/engine/context.ts, runtime/core/engine-api/act.ts, runtime/execution/headless/script.ts, runtime/execution/headless/options/gpu.ts, scripts/check-py-source-strings.mjs, shared/protocol/boot.generated.ts, scripts/gen.mjs, tests/unit/js/kernel-source-characterization.test.ts, tests/unit/js/headless-execution.test.ts, tests/fixtures/paths-characterization.json
  Out: no dispatch/Result changes; no second boot path; no embedded TS fallback.
  Lifecycle: permanent; the embedded source, the old fixture hash and the python-source.ts source-string allowlist entry are removed in this task.
  Reuses: tests/unit/js/kernel-source-characterization.test.ts, tests/unit/js/headless-execution.test.ts, tests/fixtures/paths-characterization.json
  Verify: rg "kernelBootstrap\(|GPU_PRELUDE|ACT_WRAPPER" runtime --glob "*.ts" returns no hit; node scripts/check-py-source-strings.mjs exits 0; the rewritten kernel-source-characterization test hashes the .py source; a headless boot test starts from kernel/boot.py and parses one JSON Result; npm run gen -- --check exits 0.

- [ ] 2.6 Normalize the 38 module API declarations to the literal API = api({...}) form, add the declaration factory to kernel/kit.py, and add API-equality tests. First add a failing test that the old _KIT.Api, _KIT.register and _DshApi forms are rejected.
  Scope: blender/python/dsh_blender_runtime/kernel/kit.py, blender/python/dsh_blender_runtime/kernel/runner.py, every module under blender/python/dsh_blender_runtime/{geometry,assembly,render,export,animation,workflow}/** that declares API, tests/unit/python/test_api_declaration.py, tests/unit/python/test_api_equality.py
  Out: no behavior change; no facade merge yet.
  Lifecycle: the old declaration forms are migration-only and are removed in this task.
  Reuses: test_kit_api.py, test_facade_contract.py, test_availability_contract.py
  Verify: rg "API = (_KIT\.(Api|register)|_DshApi)" blender/python returns no hit; every API table equals api-surface.json; python -m pytest tests/unit/python/test_api_declaration.py -q exits 0; python -m pytest tests/unit/python/test_api_equality.py -q exits 0.

## 3. Dispatch and Result envelope

- [ ] 3.1 Add kernel/result.py and kernel/errors.py with the success/Failure constructors, stable codes and the code-to-stage/fix mapping; add unit tests for success, failure, unknown op and retryable. No caller migration yet.
  Scope: blender/python/dsh_blender_runtime/kernel/result.py, blender/python/dsh_blender_runtime/kernel/errors.py, tests/unit/python/test_result.py
  Out: no _j replacement
  Verify: python -m pytest tests/unit/python/test_result.py -q exits 0.

- [ ] 3.2 Add kernel/dispatch.py, the generated registry and the ops/addresses projections: extend scripts/gen/python-registry.mjs to emit contracts/derived/ops.json, contracts/derived/addresses.json and generated/registry.py; dispatch(addr, op, args) resolves through the registry, imports the public module, calls its API and returns Result/Failure; K.api uses the same resolver and rejects unknown, non-address, _impl and retired core.* addresses. Add tests for each rejection. The generator reads only the literal API = api({...}) form and does not support _KIT.Api, _KIT.register or _DshApi; 2.6 must be complete first. Add a generator test that reads the declarations without importing bpy.
  Scope: blender/python/dsh_blender_runtime/kernel/dispatch.py, blender/python/dsh_blender_runtime/generated/registry.py, scripts/gen/python-registry.mjs, contracts/derived/ops.json, contracts/derived/addresses.json, blender/python/dsh_blender_runtime/kernel/kit.py, tests/unit/python/test_dispatch.py
  Out: no _j migration; old K.dsh_* attributes still work
  Verify: python -m pytest tests/unit/python/test_dispatch.py -q exits 0; the no-bpy generator test passes; grep for _impl address acceptance returns no hit.

- [ ] 3.3 Migrate _j and the 12 bare {"error"} returns in geometry and render to kernel/result.py, one module group per commit; compare each op against op-surface.json. Remove the _j definition only after all callers are migrated.
  Scope: blender/python/dsh_blender_runtime/geometry/**, blender/python/dsh_blender_runtime/render/**, blender/python/dsh_blender_runtime/kernel/kit.py, tests/unit/python/test_op_characterization.py
  Out: no assembly/export/animation changes
  Reuses: tests/unit/python/test_generator_dispatch.py, tests/unit/python/test_qc_dispatch_pure.py
  Verify: python -m pytest tests/unit/python/test_op_characterization.py -q exits 0; success fields equal op-surface.json; only the 12 legacy error rows may use allowed_delta ok/code/stage/fix/retryable; grep -r "_j(" blender/python/dsh_blender_runtime/geometry blender/python/dsh_blender_runtime/render returns no hit.

- [ ] 3.4 Migrate _j and bare errors in assembly, export, animation and workflow; compare the assembly, export, animation and workflow ops against op-surface.json; delete the _j helper and the duplicated serializers, and replace the remaining K.dsh_* attribute shims with the migration error from ADR-0006. Assert that the removed-attribute migration error subclasses AttributeError and that hasattr/getattr(..., default) still work; keep K.dsh_artifacts and test that it still works. First add a test for each removed attribute.
  Scope: blender/python/dsh_blender_runtime/assembly/**, blender/python/dsh_blender_runtime/export/**, blender/python/dsh_blender_runtime/animation/**, blender/python/dsh_blender_runtime/workflow/**, blender/python/dsh_blender_runtime/kernel/kit.py, tests/unit/python/test_kernel_migration.py, tests/unit/python/test_op_characterization.py
  Out: no addon changes
  Reuses: tests/unit/python/test_animation_dispatch.py, tests/unit/python/test_surface_fit_contract.py
  Verify: python -m pytest tests/unit/python/test_op_characterization.py -q exits 0; success fields equal op-surface.json; only the 12 legacy error rows may use allowed_delta ok/code/stage/fix/retryable; grep -r "_j(" blender/python/dsh_blender_runtime returns no hit; python -m pytest tests/unit/python/test_kernel_migration.py -q exits 0; the removed attributes raise an AttributeError subclass while hasattr/getattr(..., default) still work; K.dsh_artifacts still works.

- [ ] 3.5 Make contracts/derived/ops.json the only source of op existence: contracts/source/catalog.json keeps family metadata and the non-derivable link metadata (mode, aliases, hostOps, pythonExtras, host reasons) but loses its ops arrays; scripts/gen/catalog.mjs merges the metadata with ops.json; retire config/contracts.json (its pythonTables/table/addr fields are replaced by ops.json/addresses.json), scripts/catalog_dispatch_keys.py and tests/unit/js/contract/catalog-dispatch-parity.test.ts; add tests that a new op appears and a removed op fails parity. Keep catalog.test.ts and op-contract.test.ts as permanent contract; only the parity mirror is retired, with its assertions carried into the new parity test; do not add a catalog fixture.
  Scope: contracts/source/catalog.json, runtime/catalog/data.generated.ts, scripts/gen/catalog.mjs, config/contracts.json, scripts/catalog_dispatch_keys.py, tests/unit/js/contract/catalog-dispatch-parity.test.ts, tests/unit/js/contract/op-contract.test.ts, tests/fixtures/alpha-2d/op-surface.json
  Out: no address migration yet; no hand-written op list remains.
  Lifecycle: catalog.test.ts and op-contract.test.ts stay permanent; only the parity mirror is retired, with its assertions carried into the new parity test.
  Reuses: catalog.test.ts, op-contract.test.ts
  Verify: npm run gen -- --check exits 0; 36 families/239 ops; catalog.test.ts and op-contract.test.ts stay permanent; adding an op to a Python API updates ops.json and the catalog; removing it fails the parity test; config/contracts.json and scripts/catalog_dispatch_keys.py are gone.

## 4. SessionFacts and paths

- [ ] 4.1 Add kernel/facts.py with SessionFacts and kernel/paths.py with the 20 path helpers as K.paths.*; add tests for os/distro/home defaults and Windows/WSL/native POSIX forms. No call-site migration yet.
  Scope: blender/python/dsh_blender_runtime/kernel/facts.py, blender/python/dsh_blender_runtime/kernel/paths.py, tests/unit/python/test_session_facts.py
  Out: no _session/_paths_live deletion
  Verify: python -m pytest tests/unit/python/test_session_facts.py -q exits 0.

- [ ] 4.2 Migrate all K.win_path/K.wsl_path/K.blend_path/K.run/K.stage/K.progress call sites to K.paths.* and apply SessionFacts at kernel boot; delete _session.py and _paths_live.py, their sys.modules scan/reverse injection, and the test_paths_live.py that pins the deleted module. Add a test proving no sys.modules scan remains.
  Scope: blender/python/dsh_blender_runtime/**, tests/unit/python/test_session_facts.py, tests/unit/python/test_paths_migration.py, tests/unit/python/test_paths_live.py
  Out: no addon changes
  Verify: python -m pytest tests/unit/python/test_session_facts.py -q exits 0; python -m pytest tests/unit/python/test_paths_migration.py -q exits 0; grep for _session.py/_paths_live.py or "settings_apply" scan in runtime returns no hit; node scripts/check-python-imports.mjs exits 0.

## 5. Facade and _impl merge

- [ ] 5.1 Merge the workflow facades and their _impl packages (audit, contract, gate) into the public workflow packages; delete the _impl directories and the facade re-export loops. First add public API equality tests.
  Scope: blender/python/dsh_blender_runtime/workflow/{audit,contract,gate}/**, tests/unit/python/test_facade_contract.py
  Out: no dispatch changes
  Reuses: test_kit_api.py, test_facade_contract.py, test_availability_contract.py
  Verify: API tables equal api-surface.json; grep for import * in workflow returns no hit; boundary tests pass.

- [ ] 5.2 Merge render facades and their _impl packages (imgtools, qc, qc_render, visualreport, view_host) into the public packages; delete the _impl directories and facade loops. First add public API equality tests.
  Scope: blender/python/dsh_blender_runtime/render/**/**, tests/unit/python/test_facade_contract.py
  Out: no geometry/assembly changes
  Reuses: test_kit_api.py, test_facade_contract.py, test_availability_contract.py
  Verify: API tables equal api-surface.json; grep for import * in render returns no hit; boundary tests pass.

- [ ] 5.3 Merge the remaining geometry, assembly, export and animation facades and _impl packages; delete all _impl directories and import * lines. Add a repository check that fails if any _impl directory or import * returns. Rewrite test_facade_contract.py so it no longer asserts _impl or facade files and keeps public API equality.
  Scope: blender/python/dsh_blender_runtime/{geometry,assembly,export,animation}/**, scripts/check-python-imports.mjs, tests/unit/python/test_facade_contract.py
  Out: no addon changes
  Reuses: test_kit_api.py, test_facade_contract.py, test_availability_contract.py
  Verify: grep -r "import \*" blender/python/dsh_blender_runtime returns no hit; find *_impl directories returns none; API tables equal api-surface.json; test_facade_contract.py asserts public API equality without _impl; boundary tests pass.

## 6. Addon layers

- [ ] 6.1 Extract connection/: move socket, framing, reconnect/backoff and the send mutex out of server.py; keep it bpy-free. Add tests that import the layer without bpy and assert one send lock.
  Scope: blender/addon/dsh_blender_bridge/connection/**, blender/addon/dsh_blender_bridge/server.py, tests/unit/python/test_addon_connection.py
  Out: no queue/settings changes
  Verify: python -m pytest tests/unit/python/test_addon_connection.py -q exits 0; connection imports no bpy.

- [ ] 6.2 Add session/queue.py with a declared capacity (default 64), FIFO main-thread drain, busy Failure on overflow and structured stop rejection; wire the existing server queue to it. First write tests for overflow, FIFO, stop and thread ownership. Update only the FIFO rows of tests/fixtures/alpha-2d/addon-surface.json (old→new leaves); do not add an assertion for the old unbounded overflow behavior.
  Scope: blender/addon/dsh_blender_bridge/session/queue.py, blender/addon/dsh_blender_bridge/server.py, tests/unit/python/test_addon_queue.py, tests/fixtures/alpha-2d/addon-surface.json
  Out: no settings/dispatch changes
  Verify: tests cover full queue, drain, stop; @bpy access only on the main thread; no unbounded queue.Queue remains.

- [ ] 6.3 Add session/settings.py as the single settings store with epoch, revision, one lock and immutable snapshots; move the connection-thread and main-thread key handling and the hand-written validation from settings_apply.py, and delete the second store in settings_channel.py; delete settings_apply.py once the store owns its behavior. First add tests for ack-per-revision, unknown keys, pending/applied and mid-session diff.
  Scope: blender/addon/dsh_blender_bridge/session/settings.py, blender/addon/dsh_blender_bridge/settings_apply.py, blender/addon/dsh_blender_bridge/settings_channel.py, tests/unit/python/test_addon_settings.py
  Out: no generated schema yet; settings_apply.py is deleted in this task, and settings_channel.py keeps no second settings store
  Verify: one ack per (epoch,revision); unknown key reported; no second settings dict; settings_apply.py is deleted and settings_channel.py has no store.

- [ ] 6.4 Add dispatch/ with lookup, declaration-based parameter validation, the Failure envelope and the pause gate; route every command through it before the handler. First add tests for missing/unknown/wrong-type params, paused write, pause-safe read and stable code mapping. When the pause envelope changes, update tests/fixtures/alpha-2d/addon-surface.json and tests/integration/python/test_addon_protocol_frames.py with an old→new leaf list.
  Scope: blender/addon/dsh_blender_bridge/dispatch/**, blender/addon/dsh_blender_bridge/server.py, tests/unit/python/test_addon_dispatch.py, tests/integration/python/test_addon_protocol_frames.py, tests/fixtures/alpha-2d/addon-surface.json
  Out: no command table generation yet
  Verify: handler is never called on validation failure; pause is decided by code, not localized text; failure shape is stable.

- [ ] 6.5 Convert handlers to commands/ modules with handler(ctx, **params) and make server.py an assembly/registration entry only; remove the mixins and shared mutable self. Add a test that two contexts do not share state.
  Scope: blender/addon/dsh_blender_bridge/commands/**, blender/addon/dsh_blender_bridge/server.py, blender/addon/dsh_blender_bridge/__init__.py, tests/unit/python/test_addon_commands.py
  Out: no presence/settings generation
  Verify: server.py has no queue or command table; handlers receive explicit ctx; two sessions are isolated.

- [ ] 6.6 Add state/presence and the independent presence_update message; remove presence as a get_viewport_screenshot parameter and send the message only when the capability is negotiated. First add fake-gateway tests for both capability states. When presence changes, update tests/fixtures/alpha-2d/addon-surface.json and tests/integration/python/test_addon_protocol_frames.py with an old→new leaf list.
  Scope: blender/addon/dsh_blender_bridge/state/**, blender/addon/dsh_blender_bridge/server.py, tests/integration/python/test_presence_message.py, tests/integration/python/test_addon_protocol_frames.py, tests/fixtures/alpha-2d/addon-surface.json
  Out: no protocol version change
  Reuses: test_addon_command_matrix.py, test_addon_protocol_frames.py
  Verify: presence_update only with capability; screenshot parameter shape unchanged; old host path passes.

## 7. Generated commands and settings

- [ ] 7.1 Add protocol/commands.py as the single command declaration and scripts/gen/commands.mjs to emit generated/commands.py and runtime/catalog/commands.generated.ts; delete the hand-written command_registry.py table and runtime/catalog/commands.ts. First add contract tests for 25/26 counts, names, params, gates and pause-safe flags. Rewrite test_addon_command_registry.py against the generated commands and point test_addon_command_matrix.py at commands.generated.ts; keep their count, gate and pause assertions. Add a stale-declaration test: edit a command declaration without regeneration and assert npm run gen -- --check fails and names the stale generated file. When generated receipts change, update tests/fixtures/alpha-2d/addon-surface.json and tests/integration/python/test_addon_protocol_frames.py with an old→new leaf list.
  Scope: blender/addon/dsh_blender_bridge/protocol/commands.py, blender/addon/dsh_blender_bridge/generated/commands.py, runtime/catalog/commands.generated.ts, scripts/gen/commands.mjs, tests/unit/js/contract/command-contract.test.ts, tests/unit/python/test_addon_command_registry.py, tests/integration/python/test_addon_command_matrix.py, tests/integration/python/test_addon_protocol_frames.py, tests/fixtures/alpha-2d/addon-surface.json
  Out: no settings schema change
  Reuses: test_addon_command_registry.py, test_addon_command_matrix.py
  Verify: npm run gen -- --check exits 0; 25 registered / 26 wire; no hand-written command table remains; the stale-declaration test fails the generator check and names the stale generated file; python -m pytest tests/unit/python/test_addon_command_registry.py -q exits 0; python -m pytest tests/integration/python/test_addon_command_matrix.py -q exits 0.

- [ ] 7.2 Generate the addon settings validator from protocol.json.settings.schema into generated/settings_schema.py; replace the hand-written _check_node/validate_payload in session/settings.py with it and delete duplicate validators. First add tests for every key, unknown keys and one wrong type. When generated receipts change, update tests/fixtures/alpha-2d/addon-surface.json and tests/integration/python/test_addon_protocol_frames.py with an old→new leaf list.
  Scope: blender/addon/dsh_blender_bridge/generated/settings_schema.py, blender/addon/dsh_blender_bridge/session/settings.py, scripts/gen-gateway-schema.mjs, tests/unit/python/test_addon_settings_schema.py, tests/integration/python/test_addon_protocol_frames.py, tests/fixtures/alpha-2d/addon-surface.json
  Out: no manifest digest change yet
  Reuses: test_addon_session_settings.py
  Verify: generated validator is byte-identical on regenerate; unknown key ignored; wrong type is a stable Failure.

- [ ] 7.3 Update command/settings consumers: tests, docs/reference fragments and public counts derive from the generated projections; remove any second hand-maintained list. First add a test that fails if a consumer embeds a command name or count.
  Scope: tests, docs/reference, scripts/gen-counts.mjs, tests/unit/js/contract/counts.test.ts
  Out: no runtime behavior change
  Verify: npm run gen -- --check exits 0; counts remain 6/36/239/25/26/29/13; no hand-written duplicate command list.

## 8. Manifest and 2.1.1 identity

- [ ] 8.1 Change the manifest digest to cover every shipped .py file under the package root, update contracts/source/protocol.json so nested keys are valid, and make runtime/transport/settings.ts::buildManifest and settings_manifest.py walk the tree instead of reading modules.json; add mismatch tests for a nested file and a generated projection. The host walker hashes every .py raw byte, keys with /, excludes __pycache__ and *.pyc, and has no modules.json root key; the addon uses the same algorithm.
  Scope: blender/addon/dsh_blender_bridge/settings_manifest.py, runtime/transport/settings.ts, contracts/source/protocol.json, scripts/gen-gateway-schema.mjs, tests/unit/python/test_addon_session_settings.py, tests/unit/js/contract/settings-payload.test.ts
  Out: no version bump; no 2.1.0 rejection
  Reuses: tests/unit/js/contract/settings-payload.test.ts, tests/unit/python/test_addon_session_settings.py
  Verify: host and addon digests agree on a nested file; an EOL difference is reported; __pycache__ and *.pyc are excluded; protocol schema accepts nested keys; manifest_ms is recorded.

- [ ] 8.2 Rebuild the extension zip from the refactored package, keep the 2.1.0 fixture as a negative sample, and update the manifest/validator tests to 2.1.1; the strict host gate stays in alpha-2e. First add a test that the committed zip digest matches the source tree, and a no-dual-stack check that no second 2.1.0 command table or compatibility shim exists.
  Scope: blender/addon/dsh_blender_bridge.zip, blender/addon/dsh_blender_bridge/blender_manifest.toml, tests/unit/js/contract/addon-pack.test.ts, tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip
  Out: no host strict-gate change; the rejection scenario is E-owned and D only keeps the 2.1.0 fixture and ships the 2.1.1 artifact
  Verify: npm run check:extension exits 0; zip digest matches; 2.1.0 fixture remains; addon reports 2.1.1/protocol 13; no second 2.1.0 command table or compatibility shim exists.

## 9. Address migration and final retirement

- [ ] 9.1 Apply the address migration table to routing, catalog, preload, tests and docs: core.kit/engine/runner/worker/offline_bootstrap -> kernel.*; core.txn/gate/audit/contract/planner/presets/pipeline/evalharness -> workflow.*; core.motion -> animation.motion; core.sweep -> geometry.sweep; core.perf -> render.perf. Extend tests/unit/js/contract/route-contract.test.ts and tests/unit/js/contract/routes-generated.test.ts with a permanent contract test that the 42 GUI routes keep the 7/11/24 main/module/ext distribution and match contracts/source/dispatch.json field by field; do not start a second route suite. First add a migration test that every old address fails with the new one.
  Scope: contracts/source/dispatch.json, contracts/source/catalog.json, runtime/catalog/**, runtime/core/dispatcher/routes.generated.ts, tests, docs
  Out: no modules.json deletion yet
  Reuses: route-contract.test.ts, routes-generated.test.ts, tests/fixtures/route-matrix.rows.json
  Verify: 239-op parity; 42 GUI routes (7/11/24) field-by-field equal to contracts/source/dispatch.json; old address rejection test; npm run gen -- --check exits 0.

- [ ] 9.2 Retire modules.json in one atomic unit: stop --compat and --shadow, drop the shadow cases from python-registry.test.ts, switch the addon manifest and host to the generated readers, delete modules.json, its readers, test_modules_registry.py and the D-owned expected-fail entries in the same commit; add tests/unit/python/test_generated_registry.py with the same ownership, file-existence and version-digest assertions as the retired test_modules_registry.py, and update test_addon_session_settings.py to stop writing a synthetic modules.json. Add the functional readers: runtime/app-context.ts, runtime/kernel/python-source.ts (address-map part; 2.5 owns the boot part), runtime/paths/manifest.ts, runtime/core/kernel/api.ts, scripts/gen-routes.mjs, scripts/check-routes.mjs, kernel/offline_bootstrap.py and the runtime/paths/create.ts error text. Create and switch shared/protocol/addresses.generated.ts, generated by scripts/gen.mjs from contracts/derived/addresses.json; rewrite scripts/check-runtime-layout.mjs to read contracts/derived/addresses.json and contracts/source/python.json instead of modules.json. Add a test that the generator rejects core.* and *_impl addresses in dispatch.json or preload and names the replacement. Delete modules.json and verify no functional reader remains; runtime/transport/settings.ts is handled by 8.1 and is not duplicated here. First add a test that no reader exists.
  Scope: blender/python/dsh_blender_runtime/modules.json, blender/python/dsh_blender_runtime/generated/registry.py, blender/addon/dsh_blender_bridge/settings_manifest.py, shared/protocol/addresses.generated.ts, scripts/gen.mjs, scripts/gen-routes.mjs, scripts/check-routes.mjs, scripts/check-runtime-layout.mjs, runtime/app-context.ts, runtime/kernel/python-source.ts, runtime/paths/manifest.ts, runtime/paths/create.ts, runtime/core/kernel/api.ts, tests/expected-fail.json, scripts/gen/python-registry.mjs, tests/unit/js/contract/python-registry.test.ts, tests/unit/python/test_modules_registry.py, tests/unit/python/test_generated_registry.py, tests/unit/python/test_addon_session_settings.py
  Out: no later cleanup commit; no --compat or --shadow mode remains
  Reuses: test_modules_registry.py, test_addon_session_settings.py
  Verify: no modules.json file or functional reader (rg "modules\.json" runtime blender scripts returns only historical comments); shared/protocol/addresses.generated.ts is fresh; the generator rejects core.* and *_impl addresses with the replacement address; no --compat/--shadow mode or shadow test; generated registry test passes; python -m pytest tests/unit/python/test_addon_session_settings.py -q exits 0; manifest digest still matches; npm run gate -- --only python,lint exits 0.

- [ ] 9.3 Local finalization and migration-fixture retirement: after the full gate passes with the 1.x migration oracles, delete test_op_characterization.py, test_api_equality.py, op-surface.json, api-surface.json, addon-surface.json and baseline-gate.json; remove the boot fixture hash from tests/fixtures/paths-characterization.json; update docs/architecture.md for the kernel/workflow/domain split, addon layers, generated registry and full-tree digest; sync docs/planning/refactor-roadmap.md, openspec specs and this tasks file. Do not delete the existing animation native e2e or animation unit tests; the 1.5 blender-native-animation gate row stays permanent. No production behavior change in this task.
  Scope: tests/unit/python/test_op_characterization.py, tests/unit/python/test_api_equality.py, tests/fixtures/alpha-2d/op-surface.json, tests/fixtures/alpha-2d/api-surface.json, tests/fixtures/alpha-2d/addon-surface.json, tests/fixtures/alpha-2d/baseline-gate.json, tests/fixtures/paths-characterization.json, docs/architecture.md, docs/planning/refactor-roadmap.md, openspec/changes/alpha-2d-blender/tasks.md, openspec/specs/**
  Out: no production code; migration-only tests and fixtures are removed
  Verify: npm run gate exits 0 on Windows with the 1.x oracles present; test_op_characterization.py, test_api_equality.py, op-surface.json, api-surface.json, addon-surface.json and baseline-gate.json are absent; paths-characterization.json has no boot fixture hash; the animation native e2e and animation unit tests remain; the blender-native-animation gate row remains; openspec validate alpha-2d-blender --strict exits 0; openspec status --change alpha-2d-blender reports 4/4; git status --short is empty.

- [ ] 9.4 Draft PR and CI verification: open a draft PR from the branch that carries D (dev for this plan) to main; wait for the four PR jobs: Gate (ubuntu), Gate (windows), Gate (coverage) and Gate (Blender rows), which runs the blender-native-animation row from 1.5 alongside the existing Blender rows; the four-job count is unchanged. Keep the PR in draft; do not merge or archive. If a job fails, stop, report the job and log, and fix only failures within this change's scope in a separate task; never relax tests or coverage.
  Scope: openspec/changes/alpha-2d-blender/tasks.md
  Out: no merge, no archive, no production code in this task, no threshold relaxation
  Verify: gh pr view --json isDraft,statusCheckRollup shows isDraft=true and the four rows green; gh pr checks exits 0; openspec validate alpha-2d-blender --strict exits 0; git status --short is empty.
