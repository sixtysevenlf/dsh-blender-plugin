# repo-gates Specification

## Purpose
The merge-blocking gate table, its rows and statuses, and the checkers that enforce repository layout and release consistency.

## Requirements

### Requirement: One gate table declares merge-blocking steps

The repository SHALL expose one ordered gate table at scripts/gate.mjs. npm run gate MUST execute that table. No workflow, package script, or test may declare a second merge-blocking chain.

#### Scenario: Gate is the only chain

- **WHEN** the operator inspects .github/workflows and package.json
- **THEN** every build, test, check, package, coverage, and validation command is reached through the gate, not through a parallel npm alias chain

### Requirement: Gate rows have fixed fields

Every row MUST contain exactly id, title, commands, layer, local, runsOn, network, timeoutMs, requires, needs, writes. commands MUST be argv arrays executed without a shell. layer MUST be static, test, package, or platform. runsOn MUST list valid platforms. network MUST be false on local rows. timeoutMs MUST be a positive integer. requires MUST use only venv, blender, or msvc; VERSION is validated by release-consistency, not by requires.

#### Scenario: Row shape is machine readable

- **WHEN** npm run gate -- --list runs
- **THEN** every row contains all eleven fields with the declared types

### Requirement: Gate table validation rejects invalid rows

The gate MUST validate duplicate ids, unknown needs or requires, dependency cycles, local:true with network:true, absolute or escaping writes, and a tracked write without a matching git diff --exit-code in the same row. Any violation MUST exit 2 before running a row and MUST print every error.

#### Scenario: Invalid row stops before execution

- **WHEN** a row has a dependency cycle or an unknown needs id
- **THEN** the gate exits 2 and no row runs

### Requirement: Gate statuses map to fixed exit codes

Rows SHALL have exactly passed, failed, and blocked statuses, mapped to exit codes 0, 1, and 3. The gate MUST exit 0 only when every selected row passed, 1 when any row failed, and 3 when no row failed and at least one row was blocked.

#### Scenario: Status codes are stable

- **WHEN** a selected row fails
- **THEN** the row reports failed and the gate exits 1

### Requirement: Failure stops and blocked continues independently

A failed row MUST stop all subsequent rows. A row whose needs include a failed or blocked row MUST be blocked and MUST NOT run. Rows with no dependency on a blocked row MUST still run. A missing requires token MUST be blocked, and an explicitly selected --only row with a runsOn mismatch MUST be blocked; default platform-mismatched rows are skipped.

#### Scenario: Blocked does not stop independent work

- **WHEN** a row is blocked by a missing venv and unit has no dependency on it
- **THEN** unit still runs and the gate exits 3 if nothing failed

### Requirement: Gate CLI supports selection and inspection

npm run gate SHALL select local:true rows whose runsOn includes the current platform; local rows for other platforms MUST be skipped by default, not reported blocked. --only MUST accept id[,id] and --only=id[,id], MAY repeat, and MUST run the transitive needs closure in table order. --list MUST print JSON {version:1, rows:[...]} and exit 0. Every need MUST run before its dependent; table order is only the tie-breaker.

#### Scenario: Only runs needs

- **WHEN** npm run gate -- --only contract runs
- **THEN** only contract and its needs closure execute, in table order

### Requirement: Selected writes are cleaned and tracked writes are diffed

Before the first row of any run (default or --only), the gate MUST delete untracked or ignored paths listed in selected rows' writes exactly once, and MUST NOT clean between rows; a row that consumes an earlier row's write declares a needs edge. A tracked path in writes MUST be paired with git diff --exit-code in the same row.

#### Scenario: Untracked write is removable

- **WHEN** a selected row lists lib/ in writes and lib/ is untracked
- **THEN** the gate removes lib/ before the row runs

### Requirement: Platform and dependency selection is explicit

An explicitly selected --only row whose runsOn excludes the current platform or whose requires is missing MUST be blocked; a default run skips local rows for other platforms instead.

#### Scenario: Default run skips a foreign row

- **WHEN** npm run gate runs on Windows and a local:true row has runsOn ubuntu only
- **THEN** the row is skipped, not reported blocked

#### Scenario: Only run refuses a foreign row

- **WHEN** npm run gate -- --only linux-preview runs on Windows
- **THEN** the row is reported blocked and the gate exits 3 if nothing failed

### Requirement: Static baseline rows cover generation, lint, and finalization

The static baseline SHALL contain typecheck, typecheck-scripts, lint, python-imports, format, build, structure, build-check, parity, git-hygiene, and finalization. lint MUST run eslint plus its six policy checks, workflow-coverage, and test-layers. finalization MUST run the eight checks fixed in design.md A1.

#### Scenario: Static rows are present

- **WHEN** npm run gate -- --list runs after 1.12
- **THEN** the final static rows above are present with the declared commands; 1.1/1.2 stage without workflow-coverage/test-layers is the documented transition

### Requirement: Test baseline rows cover every runner

The test baseline SHALL contain unit, integration, contract, python, matrix, extension-unit, extension-typecheck, and python-static. contract MUST run both the Vitest suites and the Python contract suite.

#### Scenario: Test rows use runners

- **WHEN** the test rows execute
- **THEN** each row invokes scripts/test.mjs with its mode or the declared typecheck/matrix command

### Requirement: Package and platform rows cover packaging and release checks

The package/platform baseline SHALL contain package, extension-check, extension-build, blender-validate, win-helper-build, win-helper-e2e, win-helper-check, linux-preview, coverage-js, coverage-python, coverage-check, and release-consistency. The final table MUST contain 32 rows after old-paths is added; before 1.12 the baseline has 31 rows.

#### Scenario: Package rows are ordered

- **WHEN** the full gate runs
- **THEN** extension-check precedes extension-build by table order; when package is selected with --only package, its needs build and extension-build execute first and extension-check is not selected

### Requirement: Doc paths runs once and check-build is independent

check-doc-paths MUST appear only in lint, not in finalization. check-build and git-hygiene MUST be independent rows and MUST NOT be counted among the sixteen commands moved out of lint and finalization.

#### Scenario: No duplicate doc-paths

- **WHEN** the gate runs
- **THEN** check-doc-paths executes exactly once

### Requirement: Release consistency reproduces the whole version step

release-consistency.mjs MUST reproduce the whole former release.yml:76-109 behavior, including VERSION regex, package.json equality, PLUGIN_VERSION, ADDON_PROTOCOL_VERSION, manifest version, and config/gateway.json equality. It MUST print VERSION OK on success and exit 1 when VERSION is missing, empty, or mismatched.

#### Scenario: Missing VERSION fails

- **WHEN** release-consistency.mjs runs without VERSION
- **THEN** it exits 1 and names the missing input

### Requirement: Workflows contain only setup and gate

The PR and release workflows SHALL invoke the gate for all build, test, check, package, coverage, and validation work. Every other run command MUST be an allowlisted setup, documented post-gate check, or release publish/upload command. The allowlist MUST be fixed in workflow-coverage.mjs.

#### Scenario: Unmapped command is rejected

- **WHEN** a workflow adds npm run build outside a gate invocation
- **THEN** workflow-coverage reports file:line and exits 1

### Requirement: Workflow coverage parses without a YAML dependency

workflow-coverage.mjs MUST parse workflow steps and run blocks without a YAML dependency and accept only gate invocations whose --only ids exist in scripts/gate.mjs. Setup allowlist matching MUST be argv-prefix; the PR blender-gate MUST install the design A1 Xvfb/GL packages; release verify, windows-helper, and package MAY keep smoke:install and check:win-helper post-gate; publish-npm MUST use a version-derived dist-tag.

#### Scenario: Unknown row id is rejected

- **WHEN** a workflow runs npm run gate -- --only no-such-row
- **THEN** workflow-coverage exits 1 naming the unknown id

### Requirement: Commands split only on unquoted separators

workflow-coverage.mjs MUST merge backslash line continuations, split run blocks first on unquoted && and ; and then each command on unquoted | into pipeline stages; every stage MUST be allowlist-checked. A separator inside a quoted argument, including python -c "...; ..." or an if ...; then line, MUST NOT split the command. Parenthesized subshells MUST be inspected recursively.

#### Scenario: Semicolon inside python -c stays one command

- **WHEN** a workflow step runs python -c "import cv2; print(cv2.__version__)"
- **THEN** workflow-coverage sees one command and does not report a bypass

#### Scenario: Pipeline stages are checked

- **WHEN** a step runs curl -fsSL https://example.invalid/x | sh and the second stage is not allowlisted
- **THEN** workflow-coverage reports the stage and exits 1

### Requirement: Workflow coverage self-tests its parser and policy

workflow-coverage.mjs MUST run an in-memory self-test on every invocation and MUST expose --self-test to run only that self-test. The self-test MUST cover quoted separators, backslash continuations, pipeline stages, if/then blocks, parenthesized subshells, unknown --only ids, tag-pinned actions, and publish jobs without a gate.

#### Scenario: Self-test catches a parser regression

- **WHEN** the parser stops splitting pipeline stages
- **THEN** --self-test exits 1 naming the failing fixture

### Requirement: PR workflow policy is enforced

The PR workflow MUST include pull_request and MAY retain workflow_dispatch and push on main for manual re-runs and post-merge verification; every trigger runs the same gate-only jobs. It MUST use top-level contents: read, full 40-character SHA pins for every action, checkout persist-credentials: false, and timeout-minutes on every job, and MUST have no job that bypasses the gate.

#### Scenario: Tag pin fails

- **WHEN** an action is pinned to a tag instead of a 40-character SHA
- **THEN** workflow-coverage fails and names the action

### Requirement: Release workflow policy is enforced

The release workflow MUST use workflow_dispatch with a typed version input, the release environment, a draft release, and npm publish with OIDC provenance and a dist-tag (alpha for prerelease, latest otherwise). It MUST upload exactly one extension zip. It MUST keep the Require main branch, Check tag and release do not exist, Refuse a prerelease marketplace upload, and Require the extension upload token gates.

#### Scenario: Prerelease uses alpha tag

- **WHEN** the version contains a prerelease suffix
- **THEN** publish-npm passes --tag alpha

### Requirement: Release publish flags are asserted

The release policy MUST assert that publish-npm has id-token: write, that npm publish carries --provenance and --tag "$NPM_TAG", and that NPM_TAG is alpha for prerelease versions and latest otherwise.

#### Scenario: Missing provenance fails

- **WHEN** the publish-npm command omits --provenance
- **THEN** workflow-coverage exits 1 and names the step

#### Scenario: Publish job lacks OIDC fails

- **WHEN** the publish-npm job omits id-token: write
- **THEN** workflow-coverage exits 1 and names the job

### Requirement: Release post-gate checks are allowlisted

Publish and upload steps MUST be only in jobs whose needs include a gate job. The verify job MAY keep npm run smoke:install as an allowlisted post-gate check; the windows-helper and package jobs MAY keep npm run check:win-helper as an allowlisted post-gate check.

#### Scenario: Publish without gate fails

- **WHEN** a publish step is in a job that does not need the gate job
- **THEN** workflow-coverage exits 1

### Requirement: Public fixture declares the public surface

tests/fixtures/public-contract.json SHALL declare tools, toolNames, toolActions, routes, routeDefs, families, ops, commands, wireCommands, protocol, addon, and addonTarget. The temporary shape MUST use tools 6, routes 29, routeDefs 23, families 36, ops 239, commands 25, wireCommands 26, protocol 13, addon 2.1.0, addonTarget 2.1.1.

#### Scenario: Fixture is complete

- **WHEN** a characterization test reads the fixture
- **THEN** toolNames, toolActions, and routeDefs exist and equal the public exports

### Requirement: Legacy fixture shape replaces addonTarget

After the move the fixture MUST set addon 2.1.1, add legacyAddon 2.1.0 and legacyAddonSha256, and remove addonTarget. The hash MUST equal the tracked tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip.

#### Scenario: Legacy hash is checked

- **WHEN** the addon fixture test runs after 2.5
- **THEN** the zip sha256 equals legacyAddonSha256 and addonTarget no longer exists

### Requirement: Catalog detail fixture is cross-checked

tests/fixtures/capability.lock.json SHALL remain the catalog detail fixture. Tests MUST cross-check tools and toolNames with public-contract.json, and family name set plus per-family op counts with capability.lock.json; public-contract.json SHALL carry only family/op totals, not family detail. Tests MUST NOT claim public-contract.json is the only count declaration.

#### Scenario: Disagreement fails

- **WHEN** the two fixtures disagree on family count or op sum
- **THEN** the test fails and prints both paths and both values

### Requirement: Contract suites are collected by both runners

Vitest contract SHALL collect tests/contract and tests/unit/js/contract. scripts/test.mjs MUST expose contract and python-contract modes, and package.json MUST provide test:python-contract. pytest python-contract MUST collect tests/contract/python.

#### Scenario: Both runners execute

- **WHEN** the contract row runs
- **THEN** Vitest runs its two directories and pytest runs tests/contract/python

### Requirement: Python contract is not duplicated by testpaths

tests/contract/python MUST NOT be added to pyproject.toml testpaths. booted_runtime MUST live in tests/conftest.py with ROOT=parents[1] and provide bpy stubs, kit loading, and offline bootstrap; package paths come from the installed package __file__ (dsh_runtime before 2.5, dsh_blender_runtime after), not fixture values. Fake bpy MUST install only when a test requests booted_runtime: no autouse, no import-time install; tests/e2e keeps real Blender.

#### Scenario: test:python stays scoped

- **WHEN** npm run test:python runs
- **THEN** pytest collects only the configured unit and integration testpaths

### Requirement: Behavior tests use public entries

Characterization tests SHALL import public exports, not source text. src/tools/action-sets.ts MUST export TOOL_NAMES as a readonly tuple and TOOL_ACTION_SETS as Record<ToolName, readonly string[]>. Routes tests MUST import CONTRACT_ROUTES and createRoutes. Ops tests MUST import the public PLAN_CATALOG re-export.

#### Scenario: Action sets are exported

- **WHEN** public-surface.test.ts runs
- **THEN** it imports TOOL_NAMES and TOOL_ACTION_SETS and compares them with the fixture

### Requirement: Addon commands load without bpy

test_addon_commands.py MUST import blender.addon.dsh_blender_bridge.generated.commands. It MUST NOT import the package __init__ or bpy, and it MUST remove generated commands from sys.modules after the test. Because server.py imports bpy, it MUST assert every handler is a non-empty unique attribute-name string, not resolve the handler.

#### Scenario: Commands load in a bare venv

- **WHEN** test_addon_commands.py runs without bpy installed
- **THEN** it reads 25 registered and 26 wire commands and checks every handler is a non-empty unique attribute-name string without resolving it

### Requirement: Availability corpus defines canonical messages

tests/fixtures/availability-corpus.json SHALL cover all configured stages, missing stage/root_cause/fix/fallback/evidence, unknown fallback kinds, and the execute_code and execute-code aliases. The canonical expectation MUST be one message per missing field, including stage.

#### Scenario: Stage missing yields one message

- **WHEN** the corpus case omits stage
- **THEN** the runtime corpus expects exactly one stage message; 2.2 asserts the same single message from both former call sites and no expected-fail entry exists

### Requirement: Test layers are derived from runners

The four layers SHALL be unit, contract, integration, and e2e. unit MUST be Vitest tests/unit excluding tests/unit/js/contract plus pytest tests/unit/python. contract MUST be Vitest tests/contract plus tests/unit/js/contract and pytest tests/contract/python. integration MUST be Vitest tests/integration plus pytest tests/integration/python. e2e MUST be pytest tests/e2e. The tests/e2e/*.mjs platform scripts MUST pass node --check; they are run by platform rows and are not pytest collection items.

#### Scenario: Runner mapping is shared

- **WHEN** scripts/test.mjs and scripts/checks/test-layers.mjs are inspected
- **THEN** both import the same LAYERS mapping

### Requirement: Python layers stay on the python row

The LAYERS sets MUST define test-layers scans only. scripts/test.mjs unit and integration modes MUST stay Vitest-only; pytest tests/unit/python and tests/integration/python MUST be executed by the python row, not duplicated in the unit/integration rows.

#### Scenario: unit mode does not run pytest

- **WHEN** npm run gate -- --only unit runs
- **THEN** Vitest tests/unit runs and the python row remains the only executor of pytest tests/unit/python

### Requirement: Layer rules ban targets, not node:fs

unit MAY use node:fs for temp files but MUST NOT read repository source, workflow, or config text, import lib/**, or spawn gate/check scripts. contract MUST NOT read .ts/.mts/.cts/.py/.yml/.yaml source text, assert literal count numbers, or spawn gate/check scripts. Detection MUST use the TypeScript AST and Python ast.

#### Scenario: Unit source read fails

- **WHEN** a unit test reads runtime/paths.ts
- **THEN** test-layers --check fails with unit/no-repo-source and the file path

### Requirement: Contract source reads are detected conservatively

For contract tests, a file read whose resolved path cannot be proven to be .json/.toml/.md/.txt/.mjs or under tests/fixtures MUST count as source text. Resolution covers literals, non-interpolated templates, path.join/path.resolve arguments, top-level const, and local helper calls at call sites. pkgPath(...), readTree(...), read(file), and path.join(variable, ...) MUST be reported.

#### Scenario: Helper-mediated source read is caught

- **WHEN** route-contract.test.ts calls pkgPath(...) and then fs.readFileSync with the result
- **THEN** test-layers reports contract/no-source-text for that line

#### Scenario: Existing expected-fail files stay detectable

- **WHEN** test-layers scans boundary-governance.test.ts and command-contract.test.ts
- **THEN** their read(file) and path.join(addonDir, ...) calls are detected, so the two entries created in 1.9 for their existing violations are not stale

### Requirement: Generated whitelist precedes extension checks

For a contract read, the generated whitelist MUST be checked before the extension rule. The whitelist is *.generated.ts, blender/addon/dsh_blender_bridge/{gateway,availability}_schema.py (extension/ before 2.5), and config/py-versions.json. addon-pack's read(relative) is exempt when every call resolves to the generated gateway_schema.py or to .json/.toml/.md/.txt/.mjs; any call resolving to another .py/.ts/.yml MUST be reported.

#### Scenario: addon-pack generated read is allowed

- **WHEN** addon-pack's read(relative) resolves to gateway_schema.py
- **THEN** test-layers does not report contract/no-source-text for that call

### Requirement: Literal counts are checked per file

no-literal-count MUST be file-level: a file with at least one resolved source-text read may not contain toHaveLength(<integer>), expect(<expr>.length).toBe(<integer>), or expect(<expr>).toBe(<integer>). Files without a source-text read are not checked, so fixture counts are allowed there.

#### Scenario: Literal count in a source-reading file fails

- **WHEN** a contract test reads runtime source and asserts expect(routes).toHaveLength(29)
- **THEN** test-layers --check fails with contract/no-literal-count

### Requirement: Expected-fail is one complete owned file

tests/expected-fail.json SHALL have version 1 and entries of kind layer or behavior. Every entry MUST have id, kind, owner, expires, and reason; layer entries MUST have file and rule; behavior entries MUST have address (no rule, no case field). The owner MUST be one of alpha-2b-runtime, alpha-2c-execution, alpha-2d-blender, alpha-2e-host-release; expires MUST be YYYY-MM-DD and is expired before the current day.

#### Scenario: Incomplete entry fails

- **WHEN** a layer entry has no owner or a behavior entry has a rule field
- **THEN** test-layers --check exits 1 and names the entry

### Requirement: No second Python failure list exists

tests/unit/python MUST NOT introduce a KNOWN_FAILURES list or any second exemption mechanism; tests/ currently has no KNOWN_FAILURES. Python API failures MUST fail directly instead of being added to `tests/expected-fail.json`; availability uses its corpus and no expected-fail entry. `tests/contract/python/test_python_api.py` MUST NOT read `kind:"behavior"` entries or skip failures by address; the `BEHAVIOR_OWNER`/`_behavior_entries` path MUST be removed.

#### Scenario: Known failures has one home

- **WHEN** tests/ is searched for KNOWN_FAILURES
- **THEN** no match exists; planning and historical change artifacts are not searched

#### Scenario: behavior entry cannot skip an API failure

- **WHEN** a Python API test has a matching `kind:"behavior"` ledger entry or calls `_behavior_entries`
- **THEN** the contract test fails instead of skipping that address; any API failure fails directly

### Requirement: Workflow gate-mirror tests are replaced

ci-workflow.test.ts and release-workflow.test.ts MUST be deleted after their 20 cases are mapped to gate rows or scripts.

#### Scenario: Workflow tests are not exempted

- **WHEN** the two workflow tests are deleted
- **THEN** their 20 cases have named destinations and neither file appears in expected-fail.json

### Requirement: addon-pack keeps behavior without Python source reads

addon-pack.test.ts MUST keep package version/engines, protocol 13, manifest, zip, and the install-doc .md plus addon_reverse_connect.mjs assertions, remove only the tests/e2e/blender/runner.py array element, and not read command_registry.py (retired), __init__.py, or tests/e2e/blender/runner.py source text. The runner.py legacy-installer source assertion is removed as a test-harness static constraint; the e2e install test covers installation.

#### Scenario: addon-pack reads no Python source

- **WHEN** test-layers --check runs after 1.9
- **THEN** addon-pack has no contract/no-source-text entry and the e2e install test covers the extension installation behavior

### Requirement: Coverage base has one resolver

scripts/coverage-base.mjs SHALL be the only code resolving the coverage base. It MUST use COVERAGE_BASE_REF when set, otherwise git merge-base origin/main HEAD, and MUST validate with git rev-parse --verify REF^{commit}. scripts/coverage-diff.mjs SHALL call coverage-base.mjs --require and pass its output to diff-cover.

#### Scenario: Base is resolved once

- **WHEN** coverage-base.mjs runs with COVERAGE_BASE_REF=HEAD
- **THEN** it prints the HEAD commit and exits 0

### Requirement: Workflows run coverage only through the gate

In 1.3, pr.yml MUST invoke npm run gate -- --only coverage-js,coverage-python and release.yml MUST invoke npm run gate -- --only release-consistency,parity,blender-validate,coverage-js,coverage-python. After 1.10 creates coverage-diff.mjs, both MUST add coverage-check to that --only list. Neither workflow may call diff-cover directly or set a release tag as base.

#### Scenario: Workflow does not call diff-cover directly

- **WHEN** workflow-coverage scans a coverage step that runs diff-cover outside the gate
- **THEN** it reports file:line and exits 1

### Requirement: Missing coverage base is non-blocking by default

coverage-base.mjs MUST print a diagnostic and exit 0 without a base. With --require it MUST exit 1. scripts/check-coverage.mjs MUST NOT resolve a base or run merge-base; it MUST read coverage/coverage-summary.json, coverage/diff-cover.json, coverage/python-coverage.json, and the policy inputs config/coverage-thresholds.json and config/coverage-baseline.json. It MUST NOT spawn check-behavior-matrix.

#### Scenario: Local no-base run succeeds

- **WHEN** COVERAGE_BASE_REF is unset, origin/main is unavailable, and coverage-base.mjs runs without --require
- **THEN** it exits 0 with a diagnostic

#### Scenario: CI no-base run fails

- **WHEN** coverage-base.mjs --require runs without a base
- **THEN** it exits 1

### Requirement: Coverage config has no release tag

config/coverage-thresholds.json and config/coverage-baseline.json MUST NOT contain v2.6.2. After alpha-2c-execution re-measures the floors against the post-change tree, both files MUST NOT carry a change-owner marker; the measurement MUST be recorded in the policy text. Every function-budget allowlist entry MUST retain owner and reviewBy, and the checker MUST fail when the date passes.

#### Scenario: Tag is gone
- **WHEN** the repository is searched for v2.6.2
- **THEN** no maintained coverage config, workflow, or script contains it; config/coverage-move-manifest.json keeps it only as a historical generatedFrom value and its note says the baseline was re-measured against the prior release tag

#### Scenario: Temporary owner marker is cleared
- **WHEN** alpha-2c-execution archives
- **THEN** neither coverage config contains the alpha-2c-execution owner/expires pair, and the policy text records the new measurement date and tree

### Requirement: Old paths are detected by a Node checker

scripts/checks/old-paths.mjs SHALL provide --report (exit 0) and --blocking (exit 1 on a hit). It MUST detect py/dsh_runtime as a word-boundary path, bare py/ without a preceding identifier character, extension/dsh_blender_bridge, the dotted extension.dsh_blender_bridge, and dsh_runtime as a word-boundary identifier.

#### Scenario: Dotted import is detected

- **WHEN** a tracked Python file contains from extension.dsh_blender_bridge import x
- **THEN** old-paths --blocking prints file:line:pattern and exits 1

#### Scenario: Bare py is not a false positive

- **WHEN** a file contains a directory named copy/ but no bare py/ path
- **THEN** the checker does not report the file

### Requirement: Old-path checker has an in-memory self-test

scripts/checks/old-paths.mjs SHALL provide --self-test. It MUST exercise all six patterns, the segmented path rule, docs/architecture Superseded and non-Superseded lines, both historical tag lines, and the docs/adr and docs/planning allowlists without reading git, and exit 0 on success.

#### Scenario: Self-test is independent of the worktree

- **WHEN** old-paths --self-test runs on a clean checkout
- **THEN** it uses in-memory fixtures, exits 0, and does not require any temporary tracked file

### Requirement: Old-path scan set is all tracked text

scripts/checks/old-paths.mjs MUST scan every tracked text file returned by `git ls-files`, excluding binaries and the node_modules, .git, lib, and coverage directories. No path root may narrow the set; only the fixed allowlist or the scoped exemptions defined below may exempt content.

#### Scenario: Spec tree is scanned

- **WHEN** a tracked file under openspec/specs contains an old path outside the allowlist
- **THEN** old-paths --blocking reports it and exits 1

### Requirement: Old-path scan scope is fixed

The 2.1.0 scan MUST be limited to the addon identity files and the explicit addon-copy list in design.md A6 (a fixed array in the script, not a directory walk). It MUST exclude config/py-versions.json, tests/fixtures/addon/**, CHANGELOG.md, and MIGRATIONS.md. The row MUST be report-only in 1.12 and blocking in 2.5.

#### Scenario: Version scan skips module versions

- **WHEN** the 2.1.0 scan runs
- **THEN** config/py-versions.json is excluded and no module __version__ is reported

### Requirement: Old-path allowlist is fixed

The allowlist MUST contain CHANGELOG.md, MIGRATIONS.md, openspec/future/**, openspec/changes/**, openspec/specs/repo-gates/**, openspec/specs/repo-architecture/**, docs/planning/**, docs/adr/**, tests/fixtures/addon/**, blender/addon/dsh_blender_bridge.zip (binary skipped), and the two historical tag lines in tests/e2e/addon_extension_install.mjs. Checker and test-layer sources that must name the old patterns are exempted by the separate tooling requirement below.

#### Scenario: Normative spec text does not block

- **WHEN** old-paths --blocking scans repo-gates or repo-architecture spec content that names the old paths to define the ban
- **THEN** those two spec paths are allowlisted and the command exits 0

#### Scenario: Historical ADR paths do not block

- **WHEN** old-paths --blocking runs over docs/adr content that quotes old paths
- **THEN** those lines are allowlisted and the command exits 0

#### Scenario: Historical tag lines do not block

- **WHEN** old-paths --blocking scans `execFileSync('git', ['show', tag + ':extension/dsh_blender_bridge.zip', ...])` or `legacyZip: hasLegacy ? 'v3.0.6:extension/dsh_blender_bridge.zip' : null`
- **THEN** both lines are allowlisted in either quote style, including their trailing `, {` or `,`

### Requirement: Checker sources are allowlisted

scripts/checks/old-paths.mjs MUST be exempt for its own pattern definitions; scripts/checks/test-layers.mjs and scripts/checks/test_layers_py.py MUST be exempt when they contain both the pre-move and post-move patterns.

#### Scenario: Checker literal does not block itself

- **WHEN** old-paths --blocking scans its own source
- **THEN** its pattern literals are allowlisted and the command does not fail on them

### Requirement: Segmented old paths are quote-insensitive

The segmented rule MUST report a line that contains both `extension` and `dsh_blender_bridge.zip`, or both `py` and `dsh_runtime`, inside a path.join/path.resolve/Path/pathlib `/` expression/execFileSync/git show/`legacyZip:` string argument. Single and double quotes, and segment concatenation through variables or ternaries, MUST be treated the same. A prose line that merely mentions both segments MUST NOT be reported.

#### Scenario: Single-quoted path.join is caught

- **WHEN** old-paths --blocking scans `path.join(root, 'extension', 'dsh_blender_bridge.zip')`
- **THEN** it reports segmented-old-path for that line

#### Scenario: The two historical tag lines stay exempt

- **WHEN** old-paths --blocking scans the execFileSync or legacyZip line in tests/e2e/addon_extension_install.mjs
- **THEN** neither line is reported

### Requirement: Scoped old-path exemptions are narrow

settings_apply.py MUST allow `dsh_runtime` only in the stale-root cleanup condition, not as a whole-file exemption; 1.12 uses extension/dsh_blender_bridge/settings_apply.py and 2.5 flips it to blender/addon/dsh_blender_bridge/settings_apply.py. docs/architecture.md MUST allow only lines that also contain `Superseded by ADR-`.

#### Scenario: Scoped exemptions do not hide other lines

- **WHEN** old-paths --blocking scans settings_apply.py and docs/architecture.md
- **THEN** only the stale-root condition and the Superseded lines are exempt; every other old-path line still fails

### Requirement: Addon identity version is 2.1.1

The addon identity SHALL be 2.1.1 in config/gateway.json, blender_manifest.toml, gateway_schema.py, the protocol.py re-export, and runtime/transport/gateway-schema.generated.ts. __init__.py MUST NOT gain a bl_info version literal. config/py-versions.json MUST keep its nine module __version__ values at 2.1.0 and MUST be excluded from the addon version scan.

#### Scenario: Identity is consistent

- **WHEN** release-consistency runs after the move
- **THEN** the manifest and config both report 2.1.1 and py-versions is not treated as addon identity

### Requirement: gate 表只修改现有行，不增加行数

`scripts/gate.mjs` 的 `ROWS` MUST 保持 32 行。build 行 MUST 改为运行 `node scripts/gen.mjs`，并对全部生成物执行 `git diff --exit-code`；lint 行 MUST 增加 `node scripts/checks/contracts.mjs`；format 行 MUST 覆盖 `contracts/**/*.json`。本 change MUST NOT 通过新增独立 gate 行来接入生成器。

#### Scenario: 行数不变
- **WHEN** `npm run gate -- --list` 输出
- **THEN** 行数为 32，build/lint/format 三行包含上述命令

#### Scenario: 新增行被拒绝
- **WHEN** 有人为 contracts 增加一条独立 gate 行
- **THEN** repo-gates 的行数断言失败

### Requirement: gate 构建行覆盖全部生成物

build 行的 `writes` MUST 列出所有生成物，且同一行的 `git diff --exit-code` MUST 覆盖这些路径。生成器 MUST 在 build 行中先于编译运行；生成失败时不得继续构建。

#### Scenario: 生成物未暂存
- **WHEN** 本地修改源 JSON 并生成，但没有 `git add`
- **THEN** build 行的 git diff 报告不一致，gate 失败

#### Scenario: 生成器失败短路
- **WHEN** `scripts/gen.mjs` 因源 schema 错误退出非零
- **THEN** build 行失败，后续编译不执行

### Requirement: expected-fail 只保留真正属于本 change 的条目

`tests/expected-fail.json` 中 owner 为 `alpha-2b-runtime` 的条目 MUST 只覆盖本 change 实际替代的镜像；其余条目 MUST 用 `test-layers --write` 显式改派到 `alpha-2c-execution`、`alpha-2d-blender` 或 `alpha-2e-host-release`。本 change 归档前 ledger MUST NOT 含 `alpha-2b-runtime` 条目，且 MUST NOT 通过新增豁免、删除测试或放宽断言来清空条目。

#### Scenario: 归档前 ledger 为空
- **WHEN** 运行 `node scripts/checks/test-layers.mjs --check` 并读取 ledger
- **THEN** 没有 owner=alpha-2b-runtime 的条目

#### Scenario: 非本 change 条目被重派
- **WHEN** 一个 route/gate 镜像的替代物属于 D 或 E
- **THEN** 该条目的 owner 被显式改为对应 change，而不是删除

### Requirement: 测试改写不等于删除

本 change MUST 改写被生成物替代的源读取/镜像测试，使其消费生成的公开投影；MUST NOT 删除测试文件来消除 expected-fail。只有当一个行为的替代测试或 gate 行已经存在，并且该文件在 expected-fail 中的条目被同批移除时，才允许删除该文件的旧断言。

#### Scenario: 源读取测试改为消费生成物
- **WHEN** 一个测试原本读取 `runtime/http/routes/index.ts` 的文本来断言 29 条路径
- **THEN** 它改为 import 生成的 `CONTRACT_ROUTES` 并断言长度与内容，测试文件仍存在

#### Scenario: 没有替代物时不得删除
- **WHEN** 一个测试覆盖的行为尚无生成投影或新测试
- **THEN** 该测试保留，只把 expected-fail owner 改派给后续 change

### Requirement: Integration tests isolate their persistent home

Integration tests that construct a Gateway or write job state MUST use a unique temporary `DSH_BLENDER_HOME` for each test file. The environment MUST be set and the cached home resolution reset before the first `getHome()` call; the test MUST NOT read or write the real `~/.dsh/dsh-blender` queue or state. Cleanup MUST restore the previous environment and remove the temporary home.

#### Scenario: Parallel integration files do not share a queue
- **GIVEN** two integration test files each start a Gateway in parallel
- **WHEN** both files persist job state
- **THEN** each file writes under its own temporary home, and no worker renames the same `queue.json`

#### Scenario: A Gateway-only test is isolated
- **GIVEN** an integration test builds a Gateway without submitting a job
- **WHEN** it calls `ensureHomeLayout()` or constructs its `JobStore`
- **THEN** it uses a temporary home and does not read or create state under `~/.dsh/dsh-blender`

#### Scenario: A test file leaves no real-home state
- **GIVEN** an integration test file uses the isolation helper
- **WHEN** the file finishes
- **THEN** `DSH_BLENDER_HOME` is restored, the cached home is reset, and the temporary directory is removed

### Requirement: Package 与 clean-install 是 gate 行

`npm run gate` MUST 包含 `package` 行的 allowlist 检查与 `smoke-install` 行的自包含 clean-install smoke。smoke MUST 在临时目录从 tarball 安装并实际加载 entry、在 vm 中 materialize `./client` factory 并断言 `apply`/`inject`/`__selftest`；只做语法/loader 检查或读取仓库 `lib/` 不算通过。smoke MUST 检查 addon zip、vision worker、requirements lock、GPU-DIY 和 vendor helper，缺任一资产（含 helper）MUST 失败，不得 skip 成功；fake WS helper 不得进包；CI MUST 只经 gate 执行。诊断测试 MUST 使用 fixture tarball 删除 GPU-DIY/client/zip 并断言结构化失败含缺失路径、修复方向和 no raw ENOENT。

#### Scenario: tarball 含 tests 或 docs 时 gate 失败

- **WHEN** `package.json#files` 把 `tests/`、`docs/`、`obj/`、`*.pyc`、`*.tsbuildinfo` 或 `client.next.js` 加入发布包
- **THEN** `package` 或 `smoke-install` gate 行失败并列出违规路径，不生成可发布包

#### Scenario: 安装 smoke 缺少运行资产时 gate 失败

- **WHEN** 从 tarball 安装后 entry、client 或任一运行资产无法加载
- **THEN** clean-install smoke 行失败并指出缺失项，CI 不通过

#### Scenario: fixture tarball 缺失资产给出结构化诊断

- **WHEN** 测试从 fixture tarball 删除 GPU-DIY、client 或 addon zip 后运行诊断
- **THEN** 失败结果是结构化诊断，包含缺失路径和修复方向，不包含未处理 ENOENT，也不能只用手工验证

#### Scenario: smoke 真正加载 entry 与 client factory

- **WHEN** clean-install smoke 从 tarball 安装包
- **THEN** 它 import 安装目录的 entry，并在 vm 中调用安装目录的 client factory，断言 `apply`/`inject`/`__selftest`；仅 `node --check` 或只检查 loader 描述不通过

#### Scenario: vendor helper 缺失不是 skip

- **WHEN** 运行 smoke-install 的门禁环境缺少 vendor helper
- **THEN** gate 行失败或明确 blocked 并指出缺少的 helper；不得打印 `SMOKE vendor skipped` 后成功，PR/release gate 不因跳过而变绿

#### Scenario: CI 只通过 gate 运行 package 检查

- **WHEN** 检查 PR 和 release workflow
- **THEN** package/allowlist/install smoke 只出现在 gate 行中，workflow 不直接调用额外脚本

#### Scenario: release workflow 不得直跑 smoke

- **WHEN** release workflow 直接调用 `npm run smoke:install` 或等价脚本
- **THEN** workflow-coverage 检查失败，要求改成 gate 行

### Requirement: Expected-fail 归零且不再豁免

E 结束时 `tests/expected-fail.json` MUST 是显式空 ledger，任何 layer violation MUST 直接失败；checker MUST NOT 接受 owner/expiry 形式的豁免，也 MUST NOT 读取 ledger entries 作为 expected map，任何非空 entries MUST 直接失败，MUST NOT 用 skip、放宽断言或新增条目替代修复。`--write` 只能输出本地诊断，MUST NOT 写 tracked fixture 后让后续 `--check` 通过。旧的 staleness/ownership 与 no-gate-spawn baseline 由本要求替代；完整 owned 文件仍保留 version 1 和 entries 数组。ledger 形状 MUST 严格校验，缺失或畸形直接失败，不得归一成空 ledger。

#### Scenario: 缺失或畸形 ledger 失败

- **WHEN** `tests/expected-fail.json` 缺失、`version` 不为 1 或 `entries` 不是数组
- **THEN** `node scripts/checks/test-layers.mjs --check` 以非零退出并指出 ledger 路径/字段，不把它当作空 ledger 继续扫描

#### Scenario: 空 ledger 下出现 violation 即失败

- **WHEN** `node scripts/checks/test-layers.mjs --check` 在空 ledger 下发现任一 layer violation
- **THEN** 命令以非零退出并列出文件、规则和行号，不自动写入豁免

#### Scenario: 旧豁免条目被拒绝

- **WHEN** 有人向 ledger 写入带 owner 或 expiry 的条目
- **THEN** checker 失败并提示 E 之后不允许新增 expected-fail 条目

#### Scenario: 匹配条目也不能压制 violation

- **WHEN** 存在一个 layer violation，同时 ledger 中有一条 file/rule 完全匹配的 entry
- **THEN** `--check` 仍以非零退出并列出该 violation，不把匹配 entry 当作 expected

### Requirement: Web 源级 coverage 不被排除

新增或变更的 `src/surfaces/web` 源 MUST 由 Vitest 源级测试覆盖；测试 MUST import TS 源模块，而不是只加载 `lib/client.js`。无法在 Node/jsdom 源级覆盖的 browser-only 模块 MAY 作为有时限的例外，但 MUST 有明确范围、理由和替代浏览器验证；MUST NOT 降低 global/changed-lines 阈值，MUST NOT 永久排除整个 `src/surfaces/web`。Playwright E2E 是补充验证，不是当前 coverage gate 的替代。

#### Scenario: Web 源测试直接 import 源文件

- **WHEN** 新增或变更 `src/surfaces/web` 中的纯逻辑或 DOM/React-like 组件
- **THEN** 至少有 Vitest 用例直接 import 该源模块，coverage 能归因到该文件；只加载 bundle 的测试不算源级覆盖

#### Scenario: coverage 例外必须可解释

- **WHEN** 某个 browser-only 模块无法在 Vitest/jsdom 中覆盖
- **THEN** 记录模块范围、原因和替代验证，例外有时限；不得用一条永久 exclude 覆盖整个 web 目录

#### Scenario: 降阈值或永久排除失败

- **WHEN** 为了让 PR 变绿而降低 `js.global`/`js.changedLines` 阈值或永久排除 `src/surfaces/web`
- **THEN** coverage review 失败，修复必须补源测试或改为可解释的有时限例外

### Requirement: 平台 E2E 失败必须可观察

Blender 平台 E2E 行 MUST 在断言失败或未预期异常时以非零退出；异常路径 MUST 在行超时内清理自己的 session/display，并记录残留进程；MUST NOT 依赖已删除的 host API，MUST NOT 用强制 kill 无关进程、`process.exit(0)` 或吞异常来报告成功。缺少 Blender、addon zip 或 add-on 安装失败等环境/运行资产路径 MUST 非零退出，或由 gate row 明确标记 blocked/fail，MUST NOT 在记录 FAIL 后调用 `process.exit(0)`。正常路径的 session stop MUST 同样有 timeout 并等待，`stopped` 标志只能在实际 stop 成功后置真；finally 的 Blender/Xvfb 残留检查 MUST 纳入最终 summary/JSON 和退出码，记录失败不得只写日志而不影响退出状态。

#### Scenario: 未预期异常仍清理并退出

- **WHEN** E2E 在断言前抛出异常
- **THEN** 测试记录失败、停止自己的 session/display、以非零退出，并在 row timeout 前结束，而不是先打印 FAIL 再挂起

#### Scenario: 清理失败不得被吞掉

- **WHEN** session/display 清理失败或留下 Blender/Xvfb 进程
- **THEN** E2E 仍以非零退出并报告残留 pid，不把清理失败当作通过

#### Scenario: 缺少运行资产或安装失败不假绿

- **WHEN** E2E 发现 Blender/zip 缺失，或 committed add-on 安装失败
- **THEN** 记录失败并以非零退出（或由 gate 明确 blocked/fail），不调用 `process.exit(0)`；CI 不通过

#### Scenario: 正常路径 stop 也有界

- **WHEN** E2E happy path 调用 registry/session stop
- **THEN** stop 在 timeout 内等待；超时或抛错被 catch/finally 捕获并以非零退出；`stopped` 只在实际成功 stop 后为真

#### Scenario: 残留检查进入最终结果

- **WHEN** finally 检查 Blender/Xvfb 残留
- **THEN** 结果写入最终 summary/JSON 并影响退出码；记录 FAIL 后不会仍以 0 退出
