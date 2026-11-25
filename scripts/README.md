# scripts/ — developer tooling

This directory is the project's **engineering tool layer**. It is not product code and is not included in the
npm package. npm scripts in package.json call these files; tests live under tests/.

## Rules for new scripts

1. Name checkers check-<topic>.mjs, test runners test*.mjs, build steps build-*.mjs.
2. Exit 0 only on success; exit non-zero on failure. Write failures to stderr.
3. Do not write product files; temporary output goes under coverage/ or an OS temp directory.
4. Register the script in package.json or in an existing composed check. A script with no caller is dead;
   manual probes under `manual/` are the exception, because a developer runs them by hand.
5. Add one row to the table below with its caller and side effects.
6. Bootstrap scripts (build.mjs, typecheck.mjs, test.mjs, ensure-build.mjs) stay JavaScript. Do not make
   them TypeScript or import a compiled artifact before the build exists.

## Script inventory

### Build and packaging

| Script                | Purpose                                                                                                                                      | Main caller                                       | Writes                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------- |
| build.mjs             | One project-reference tsc build (shared → runtime → host) plus the client half                                                               | npm run build                                     | lib/                                                                      |
| build-extension.mjs   | Build the extension zip; --check fails a stale committed zip after a byte comparison with the current sources                                | npm run build:extension / check:extension         | extension zip (build only)                                                |
| build-client.mjs      | Build the hand-written client half into lib/client.js; --check verifies freshness                                                            | build.mjs, check-build.mjs                        | lib/client.js                                                             |
| build.sh              | Deprecated convenience wrapper for optional DSH_CHECKOUT linking; canonical is npm run build                                                 | manual only                                       | node_modules links, lib/ via build.mjs                                    |
| ensure-build.mjs      | Ensure lib/ exists and is fresh before tests/checks                                                                                          | imported by checkers and test helpers             | lib/                                                                      |
| gen-routes.mjs        | Render the worker/GUI route tables from contracts/source/dispatch.json; header carries the source hash                                                  | npm run build                                     | src/plan/routes.generated.ts, runtime/core/dispatcher/routes.generated.ts |
| publish-extension.mjs | Upload one built extension version to extensions.blender.org (multipart version_file + release_notes); dry-run and token-missing fail closed | npm run publish:extension / Manual CD             | network call only on a real publish                                       |
| build-win-helper.mjs  | Build and self-test the Windows hidden-desktop helper with MSVC; Windows only                                                                | npm run build:win-helper / Windows CI             | native/win-hidden-desktop/out/                                            |
| check-win-helper.mjs  | Verify the staged helper's version, source commit, source/protocol, and sha256 against HEAD, then optionally that npm pack includes it       | npm run check:win-helper / Windows CI / Manual CD | none (reads vendor/win-hidden-desktop)                                    |

### Manual probes

Manual probes are developer entry points, not gates: they are not part of `npm test` and are excluded from
the npm package. They require a real Blender session.

| Script                       | Purpose                                                                                             | Needs                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| manual/gui-channel-probe.mjs | Exercise the GUI channel cover set: doctor/status, frame, custom view, kernel K, commands, perf/opt | GUI Blender + connected add-on + backend                |
| manual/skill_probe.py        | Check whether a skill's declared Blender dependencies (add-ons, ops, node groups) are ready         | Run inside Blender through `blender_rt_do`/`blender_py` |

### Test entry points

| Script                    | Purpose                                                                          | Main caller               | Writes                |
| ------------------------- | -------------------------------------------------------------------------------- | ------------------------- | --------------------- |
| test.mjs                  | One entry for unit, integration, contract, python, extension-unit and e2e modes  | npm test / test:*         | none (test temp dirs) |
| install-smoke.mjs         | Pack, install into a clean temp dir, load entry and check doctor/health          | npm run smoke:install     | temp install tree     |
| python_function_budget.py | Emit Python function line counts as JSON; invoked by the function-budget checker | check-function-budget.mjs | stdout only           |

### Quality gates

| Script                    | Purpose                                                                                                                                                         | Main caller                    | Writes                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------- |
| check-any.mjs             | Explicit-any AST gate                                                                                                                                           | gate: lint                     | stdout only                              |
| check-behavior-matrix.mjs | Validate the behavior coverage matrix against live catalogs (tools, routes, addon commands, plan ops)                                                           | npm run test:matrix            | coverage/matrix artifacts when requested |
| check-build.mjs           | Verify lib/ is current and entry/client are synchronized                                                                                                        | npm run check:build            | stdout only                              |
| check-coverage.mjs        | Single coverage gate: JS global/changed, critical/execution, Python, E2E                                                                                        | npm run check:coverage         | stdout only                              |
| check-doc-paths.mjs       | Check doc links, commands, inbound links and nonexistent path refs; --enforce ratchets against config/doc-links-baseline.json (orphan list intentionally empty) | gate: lint                     | stdout only                              |
| check-exceptions.mjs      | Validate config/exceptions.json: kind enum, path exists, owned and unexpired                                                                                    | gate: lint                     | stdout only                              |
| check-plan-ids.mjs        | Inventory plan-ID-shaped tokens; warn by default, --enforce ratchets against config/plan-id-baseline.json                                                       | gate: lint                     | stdout only                              |
| check-ports.mjs           | Reject the legacy 9877 Gateway default in current docs/config; tests, archives and migration history are exempt                                                 | gate: lint                     | stdout only                              |
| check-routes.mjs          | Assert the generated route tables match contracts/source/dispatch.json byte for byte                                                                                       | gate: finalization             | stdout only                              |
| check-function-budget.mjs | File and function line budgets; 80-120 line functions register in config/function-budget-allowlist.json                                                         | gate: finalization             | stdout only                              |
| check-git-hygiene.mjs     | Ensure lib/ is untracked; requires a git checkout                                                                                                               | npm run check:git-hygiene / CI | stdout only                              |
| check-no-shims.mjs        | No flat compatibility shims or retired dual-entry files; config/facades.json lists registered public facades                                                    | gate: finalization             | stdout only                              |
| check-parity.mjs          | Contract/catalog/package parity snapshot                                                                                                                        | npm run test:parity            | stdout only                              |
| check-python-imports.mjs  | import-linter contracts from pyproject.toml: runtime domains exhaustive, addon forbidden edges                                                                  | npm run check:python-imports   | stdout only                              |
| check-python-static.mjs   | Ruff over every tracked Python root, scope admission, plus pure-logic pyright                                                                                   | npm run check:python-static    | stdout only                              |
| check-runtime-layout.mjs  | modules.json is the only Python module map; every module resolves                                                                                               | gate: finalization             | stdout only                              |
| check-structure.mjs       | Entry/file map, module budgets and import cycles                                                                                                                | gate: finalization             | stdout only                              |
| check-tsconfig-layout.mjs | Every .ts file belongs to one project; four projects exist; references resolve; no retired config names                                                         | gate: lint                     | stdout only                              |
| engine-probe.sh           | Manual engine/HTTP probe; not part of the pytest or npm gate                                                                                                    | manual                         | none                                     |

### Typecheck and development utilities

| Script            | Purpose                                                                                                                                                      | Main caller                     | Writes                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | --------------------------------------------------------------------------- |
| setup-dev.mjs     | One-command dev environment: Python discovery, .venv, requirements, npm deps, optional .vscode/settings.json (create or merge missing keys), --check/--force | npm run setup:dev               | .venv/, node_modules/ and .vscode/settings.json when absent or missing keys |
| editor-config.mjs | Pure planning for the optional .vscode/settings.json bootstrap (create, JSONC merge, manual snippet)                                                         | imported by setup-dev.mjs       | .vscode/settings.json when absent or missing keys                           |
| typecheck.mjs     | Reproducible tsc lookup and typecheck entry                                                                                                                  | npm run typecheck / typecheck:* | lib/runtime when build is requested                                         |
| sync_counts.mjs   | Refresh catalog counts in display text; --dry reports drift                                                                                                  | manual plus single-source test  | docs/AGENTS text (normal mode)                                              |

## Checked scripts and type coverage

The following scripts are included in scripts/tsconfig.json and run through the typecheck-scripts gate row:

- check-behavior-matrix.mjs
- check-coverage.mjs
- check-structure.mjs

They use // @ts-check and JSDoc at dynamic boundaries. The config starts with strict disabled so the
existing JavaScript can be checked without a mass rewrite; the next tightening step is to enable
strictNullChecks and noImplicitAny file by file. Do not add // @ts-nocheck to make this pass.

Build/test bootstrap scripts intentionally stay out of this config.

### TypeScript project layout

`check-tsconfig-layout.mjs` runs from the lint gate row and enforces four rules:
R1 every tracked `.ts`/`.mts`/`.cts` file (except `.d.ts`) belongs to exactly one project;
R2 the four projects exist and the repository root has no `tsconfig.*.json`;
R3 the config targets referenced by `package.json` `-p`, `scripts/ensure-build.mjs`, and
`scripts/check-doc-paths.mjs` resolve to existing files;
R4 live files no longer mention the retired root-level configuration names.

Whitelists are deliberate and narrow: the root `vitest.config.ts` is a fixed-location tool entry that
belongs to no source project; `CHANGELOG.md`, `MIGRATIONS.md`, `openspec/**`, this checker and its
negative-fixture test may still name the retired files because they are history or the rule itself.
Run it against a fixture with `--root <dir>`.

## Removed

The following were deleted in the scripts cleanup because they had no callers and no current docs:

- kit_converge.py
- kit_migrate.py
- kit_uniform_api.py
- pyrun.mjs
