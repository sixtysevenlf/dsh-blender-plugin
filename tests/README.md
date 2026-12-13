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
loads the entry, vm-loads `lib/client.js`, boots the packaged Gateway with the repo's
`tests/helpers/fake-ws-addon.mjs` (a dev helper, never shipped), and checks the add-on zip, vision
worker, `requirements.lock`, `GPU-DIY.md`, and the Windows helper when present. Missing assets fail
with the path and the build command to run.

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
- E extension install/upgrade smoke: `node tests/e2e/addon_extension_install.mjs` (needs `DSH_BLENDER_EXE` and the `v3.0.6` tag for the legacy starting point; checks `bl_ext.*`, 2.1.1/protocol 13 and the Gateway handshake).

Headless + add-on: `DSH_BLENDER_EXE=/path/to/blender npm run test:e2e`
GUI + backend: `DSH_BLENDER_EXE=/path/to/blender npm run test:e2e:gui`

## Expected-fail ledger

`tests/expected-fail.json` (`version: 1`, `entries`) is the only exemption file for the layer
scanner. Every entry has `owner`, `expires`, and `reason`; legal owners are `alpha-2b-runtime`,
`alpha-2c-execution`, `alpha-2d-blender`, and `alpha-2e-host-release`.

- `kind: "layer"` records `layer`, `file`, `rule`, and `lines` for an existing violation.
- `kind: "behavior"` records an `id` and `address` for a known Python API failure; the contract test
  exercises that address and requires it to fail, so a fixed behavior must remove the entry.

`node scripts/checks/test-layers.mjs --write` rewrites the layer baseline and preserves existing
`owner`/`expires`; `--assign` is the deliberate owner-assignment step. `--check` fails on a new
violation, a stale entry, an expired entry, an illegal owner, an `UNASSIGNED` entry, or an entry for
A_REPAIRED_FILES (`tests/unit/js/contract/addon-pack.test.ts`). The route-contract,
boundary-governance, and command-contract entries are ordinary baseline entries, not permanent
exceptions. A repaired file must lose its entry; deleting a test or adding a waiver is not a fix.

## Fixtures and coverage

`tests/fixtures` holds stable snapshots (`capability.lock.json`, `plan_readonly.baseline.json`,
`public-contract.json`, the availability corpus, and the packaged add-on fixture). The capability
lock owns catalog counts and family membership; `public-contract.json` owns tool names, action sets,
route counts, add-on identity, and protocol. Contract tests assert those facts directly instead of
grepping source.

Coverage is resolved in one place: `scripts/coverage-base.mjs` uses `COVERAGE_BASE_REF` or the
merge-base with `origin/main`, `scripts/coverage-diff.mjs` compares against that commit, and
`scripts/check-coverage.mjs` reads only `config/coverage-thresholds.json`. The `coverage-check` gate
row owns the final verdict.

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
