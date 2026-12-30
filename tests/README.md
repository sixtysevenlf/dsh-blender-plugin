# Tests

Four layers, one rule: a test belongs to the cheapest layer that can still catch the defect.
The layers are Unit, Contract, Integration, and End-to-end; `scripts/checks/test-layers.mjs`
owns the collection ranges that `scripts/test.mjs` uses.

The gate is the only complete signal: `npm run gate` runs every local row and exits 0 when all
rows pass, 1 on a failure, and 3 when a required prerequisite is unavailable. `--list` prints the
row table and `--only id[,id]` runs a subset for debugging; CI calls the same rows. In GitHub
Actions, the runner also appends the selected rows to `GITHUB_STEP_SUMMARY`.

## Unit

`tests/unit/js` (Vitest) and `tests/unit/python` (pytest), excluding `tests/unit/js/contract`.

Unit tests never start Blender, the HTTP backend, the add-on socket, a browser, or a DSH process;
no real network, no fixed ports, no `process.exit`. They cover pure logic, fixtures, and static
guards. A unit test may read `tests/fixtures` or an OS temp path, but not product source, config,
workflows, or docs.

Run: `npm run test:unit` or `npm run test:python`.

## Contract

`tests/contract`, `tests/unit/js/contract`, and `tests/contract/python`.

Contract tests freeze the public surface: tools and actions, route tables, catalog counts, add-on
commands, availability envelopes, the packaged add-on, and the Python API. They may read fixtures,
generated files, JSON/TOML/Markdown, but not hand-written `.ts`, `.py`, `.yml`, or `.yaml` source;
contract counts come from fixtures, never from source text. A source read is allowed only for a
generated file in the checker's whitelist.

`npm run test:contract` runs both the Vitest contract directories and
`npm run test:python-contract`; the runner keeps the layers in one place.

## Integration

`tests/integration/js` and `tests/integration/python`.

Integration tests may start the local backend (`lib/runtime/gateway.js`), the fake add-on socket, or a
fake DSH host context, but never a real Blender GUI. Ports are ephemeral, every server is stopped in a
fixture, and assertions are explicit (no retrying to hide flakes).

Run: `npm run test:integration`.

## Install smoke

`scripts/install-smoke.mjs` packs the allowlisted tarball, installs it offline into a temp prefix,
imports the installed entry (`lib/index.js`) and exercises its export/register path, materializes
the installed `lib/client.js` factory in a vm and asserts `apply`/`inject`/`__selftest`, boots the
packaged Gateway with the repo's `tests/helpers/fake-ws-addon.mjs` (a dev helper, never shipped),
and checks the allowlist plus the add-on zip, vision worker, `requirements.lock`, `GPU-DIY.md`, and
the staged Windows helper. Missing assets fail with the path and the build command to run; the
helper is required (stage it with `npm run gate -- --only win-helper-check` or the CI artifact).

Run: `npm run smoke:install`; gate row `smoke-install` runs it on Ubuntu and Windows.

## End-to-end

`tests/e2e/blender` and `tests/e2e/gui`.

Real Blender 4.2.23 LTS, the packaged add-on, and a GUI/backend probe. These tests are gated with
`pytest.mark.blender` / `pytest.mark.gui` and are excluded from the default collection by
`pyproject.toml`. The animation native e2e (`tests/e2e/blender/test_native_e2e.py -k animation`) is
the `blender-native-animation` PR gate on Blender 4.2.23, running in CI on Ubuntu and Windows;
local execution is optional (`npm run gate -- --only blender-native-animation`), while the
remaining Blender and GUI e2e tests stay release-only.

Current end-to-end shape:

- H native headless modules: `tests/e2e/blender/native/*.py` run inside Blender by
  `native_runner.py`; host launcher `test_native_e2e.py`.
- G native GUI modules: `tests/e2e/gui/native/*.py` need a real window (OpenGL capture);
  host launcher `test_native_gui.py`.
- B host-side backend test: `tests/e2e/gui/test_qc_backend.py` talks HTTP to a running backend,
  no Blender; skips with a reason when the backend is absent.
- M manual probe: `node scripts/manual/gui-channel-probe.mjs` against a GUI Blender + add-on + backend.
- E extension install/upgrade smoke: `node tests/e2e/addon_extension_install.mjs` (needs `DSH_BLENDER_EXE` and the `v3.0.6` tag for the legacy starting point; checks `bl_ext.*`, 2.2.0/protocol 13 and the Gateway handshake).
- A asset library native modules: `tests/e2e/blender/native/asset.py` (headless save/list/get/import/selftest/current_file/39-ID probe) and `tests/e2e/gui/native/asset_browser.py` (DSH Assets panel + `dshbb.send_asset_to_dsh` + `/host/selection` draft) run on the real Blender 4.2.23 baseline; the 4.2/5.2 header and cross-version matrix live in `tests/unit/python/test_asset_naming.py` and `docs/操作教程.md` §13.

Headless + add-on: `DSH_BLENDER_EXE=/path/to/blender npm run test:e2e`
GUI + backend: `DSH_BLENDER_EXE=/path/to/blender npm run test:e2e:gui`

## Expected-fail ledger

`tests/expected-fail.json` is `{"version":1,"entries":[]}` and stays empty. The checker reads the
file strictly: missing files, non-object JSON, a version other than 1, or non-array entries exit
non-zero with the path/field instead of being normalized to an empty ledger.

`node scripts/checks/test-layers.mjs --check` exits non-zero on every layer violation; there is no
entry that can suppress it. `--write` records a local diagnostic snapshot only, and a tree with
recorded entries still fails the gate.

## Fixtures and coverage

`tests/fixtures` holds stable snapshots (`capability.lock.json`, `plan_readonly.baseline.json`,
`public-contract.json`, the availability corpus, and the packaged add-on fixture). The capability
lock owns catalog counts and family membership; `public-contract.json` owns tool names, action sets,
route counts, add-on identity, and protocol. Contract tests assert those facts directly instead of
grepping source.

Asset library behavior is covered by the asset family contract/policy tests, `tests/unit/js/selection-asset.test.ts`, `tests/unit/js/asset-local.test.ts`, `tests/unit/js/plan-response-asset.test.ts`, `tests/integration/js/asset-library-flow.test.ts`, the Python `test_asset_*` / `test_addon_asset_*` / `test_addon_settings_schema.py` suites, and the native/GUI asset modules above.

Coverage is resolved in one place: `scripts/coverage-base.mjs` uses `COVERAGE_BASE_REF` or the
merge-base with `origin/main`, `scripts/coverage-diff.mjs` compares against that commit, and
`scripts/check-coverage.mjs` reads only `config/coverage-thresholds.json`. The `coverage-check` gate
row owns the final verdict.

## Modeling workflow

See [architecture](../docs/modeling/architecture.md) for ownership and [rollout](../docs/modeling/rollout-and-rollback.md) for profile settings.

- **Pure rules and contracts.** Run `npm run test:python -- tests/unit/python/test_modeling_evaluation_rules.py` for coverage and verdict rules. Vitest suites in `tests/unit/js/modeling` and `tests/contract/modeling` check the 62 declared actions (8 H + 48 P + 6 C), v1 receipts and delivery gates. Slice 8.3 includes `modeling_box_create`.
- **Real Blender 4.2 semantics.** Set `DSH_BLENDER_EXE` or `BLENDER_BIN`, or prepare `.cache/blender-4.2.23`. Run `node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_guard.py` or another fixture in that directory. The runner requires factory startup, offline mode, isolated user directories and a completion receipt. Report missing prerequisites as unverified. Fake bpy only covers isolated logic.
- **Migration.** Run `node scripts/modeling-probes/migration-roundtrip.mjs` to check 26 successful actions and 43 rejections against the compiled invoker. Run `node scripts/modeling-migration-audit.mjs --check` to compare the inventory, binding and evidence references.
- **Host and dual-target evidence.** `tests/integration/js/modeling/activation.test.ts` checks Web and Desktop trial settings and environment precedence with local host fixtures. The same directory covers `evidence-reopen-e2e`, `gn-ptc` and `vision-call-boundary`. Keep real DSH Web/Desktop sessions separate. Formal replay and visible Desktop acceptance remain open.

## Gate rows

Gate rows own the checks that used to have mirror tests; the mirrors are deleted and the rows run
the scripts directly:

- `git-hygiene` — `scripts/check-git-hygiene.mjs`.
- `matrix` — `scripts/check-behavior-matrix.mjs --release`.
- `lint` — doc paths, exceptions registry, plan ids, ports, and tsconfig layout checks.
- `finalization` — generated routes and the function-budget registry.
- `python-static` — the Python static scope check.

Run `npm run gate -- --only <row>` for one row; `npm run gate -- --list` prints them all.

## Adding a test

1. Pick the layer by dependency, not by convenience.
2. Put the file under `tests/<layer>/<js|python>/` with a descriptive name.
3. Reuse `tests/helpers`; add a fixture only when two tests need the same non-trivial setup.
4. Never use `retry`, a bare `skip`, a source read in a contract test, or a `pyproject.toml`
   override to make a red test green.
