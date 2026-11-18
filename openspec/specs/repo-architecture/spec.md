# repo-architecture Specification

## Purpose
The required repository layout: process-based directories, one build graph, no old roots, and the migration rules that keep them that way.

## Requirements

### Requirement: Blender code is grouped by process under blender/

All Blender-side Python SHALL live under blender/. The runtime package MUST be blender/python/dsh_blender_runtime, imported as dsh_blender_runtime, and MUST NOT remain at py/dsh_runtime or be imported as dsh_runtime. The addon MUST be blender/addon/dsh_blender_bridge, with its zip, LICENSE, NOTICE, README.md, and README.zh.md as siblings. extension/ MUST NOT remain.

#### Scenario: New package imports from the new root

- **WHEN** a Python test imports dsh_blender_runtime after 2.5
- **THEN** it resolves blender/python/dsh_blender_runtime and does not resolve py/dsh_runtime or dsh_runtime

#### Scenario: Extension root is gone

- **WHEN** the move is complete
- **THEN** extension/ does not exist and the addon files are under blender/addon/

### Requirement: Root docs link to the new addon path

README.md, CONTRIBUTING.md, docs/zh/README.md, and docs/zh/CONTRIBUTING.md SHALL link the addon license under blender/addon/ after the move. They MUST NOT contain extension/, extension/LICENSE, or extension/NOTICE links. check-doc-paths --enforce and the four-file link scan MUST fail otherwise.

#### Scenario: Root license links are rewritten

- **WHEN** the four root docs are scanned after 2.5
- **THEN** the old extension/ license links are absent and the new blender/addon/ links resolve

### Requirement: The addon zip has one root

blender/addon/dsh_blender_bridge.zip SHALL contain exactly one root directory named dsh_blender_bridge/ and MUST be rebuilt from the new source path. The zip MUST be tracked despite the global *.zip ignore rule.

#### Scenario: Zip root is unique

- **WHEN** the rebuilt zip is listed
- **THEN** every entry starts with dsh_blender_bridge/ and no second root exists

### Requirement: The layout move is atomic

The layout move, package rename, addon 2.1.1 identity, generated artifacts, tests, docs, zip, and fixture SHALL land in one commit. Before moving, the 2.1.0 zip MUST be stored at tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip. Moving MUST create blender/python and blender/addon first, then move the children individually, then remove extension/. The implementation MUST NOT move extension/ wholesale into blender/addon.

#### Scenario: git mv parents exist

- **WHEN** the move commands run
- **THEN** blender/python and blender/addon already exist and no path nests as blender/addon/extension

#### Scenario: Legacy zip is stored first

- **WHEN** the move begins
- **THEN** tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip exists and is tracked

### Requirement: Legacy addon fixture is negative

tests/fixtures/public-contract.json MUST set addon 2.1.1 after the move, add legacyAddon 2.1.0 and legacyAddonSha256, and remove addonTarget. The hash MUST equal the tracked 2.1.0 zip. The fixture MUST be treated as a legacy negative sample, not the current addon.

#### Scenario: Legacy hash is checked

- **WHEN** the addon fixture test runs after 2.5
- **THEN** the zip sha256 equals legacyAddonSha256 and addonTarget no longer exists

### Requirement: settings_apply cleans both old and new stale roots

settings_apply.py MUST treat a sys.path entry as stale when it is not the current root and contains either dsh_runtime or dsh_blender_runtime. The old basename == "py" condition MUST NOT be retained because it is unreachable after the move. A regression test MUST cover an old py/ entry and a non-current blender/python entry.

#### Scenario: Both stale roots are removed

- **WHEN** sys.path contains an old py/ entry with dsh_runtime and a non-current blender/python entry with dsh_blender_runtime
- **THEN** settings_apply removes both and keeps only the current root

### Requirement: Cross-process primitives live in shared/platform

shared/platform SHALL own http-probe, win-proc, file-guard, and ports. runtime MUST import them through #shared/platform/*.js and MUST NOT keep backend_probe.ts, win_proc.ts, file_guard.ts, or ports.ts. The exports and behavior MUST be preserved.

#### Scenario: No duplicate platform module

- **WHEN** the move is complete
- **THEN** the four old runtime files do not exist and their consumers import #shared

### Requirement: shared does not depend on src or runtime

shared/protocol SHALL own availability and the small JSON helpers. No file under shared/ MUST import src/ or runtime/. src/host/runtime-bridge.ts MUST be deleted, and src/host/backend/index.ts, process-scan.ts, and spawn.ts MUST import the shared modules directly; they MUST NOT import runtime or lib entries.

#### Scenario: Reverse dependency fails

- **WHEN** lint or typecheck runs
- **THEN** no shared file imports src/ or runtime/ and no bridge file exists

### Requirement: Source never imports build output

Source and test files SHALL NOT import lib/ paths. src/ and runtime/ MUST consume shared code through #shared/*.js mapped to lib/types/shared/*.d.ts and lib/shared/*.js, or through relative source imports inside the same project. The ESLint #shared alias and shared element MUST be configured in 2.1, and the bridge file exception MUST be removed in 2.1. 2.4 MUST only broaden the ban to lib/** and MUST NOT re-handle the bridge exception.

#### Scenario: lib import is rejected

- **WHEN** a src or runtime file imports ../../lib/runtime/x.js
- **THEN** ESLint fails with the lib ban

#### Scenario: shared alias resolves

- **WHEN** tsc -b and ESLint run after 2.1
- **THEN** #shared/platform/http-probe.js resolves to shared source for types and lib/shared at runtime

### Requirement: Project references form one build graph

The repository SHALL provide tsconfig.build.json with files: [] and references to shared, runtime, and the host root tsconfig. shared/tsconfig.json, runtime/tsconfig.json, and the root tsconfig.json MUST be composite.

#### Scenario: Solution file is complete

- **WHEN** tsconfig.build.json is read
- **THEN** it has files: [] and all three references

### Requirement: tests tsconfig is explicitly non-composite

tests/tsconfig.json MUST set composite:false, noEmit:true, rootDir .., and include **/*.ts. It MUST NOT inherit composite behavior that forces declaration output.

#### Scenario: Tests do not emit

- **WHEN** node scripts/typecheck.mjs -p tests/tsconfig.json runs
- **THEN** it typechecks without emitting or requiring a tsbuildinfo

### Requirement: build.mjs all is tsc -b plus client only

scripts/build.mjs all MUST run exactly one tsc -b tsconfig.build.json followed by build-client. It MUST NOT build the extension and MUST NOT use the old runtime-to-host compile order. extension build remains a separate gate row.

#### Scenario: Clean build succeeds

- **WHEN** lib/ is removed and npm run build runs
- **THEN** one tsc -b produces shared, runtime, and host output, build-client runs, and no extension build occurs

### Requirement: typecheck uses -b without noEmit

npm run typecheck MUST run node scripts/typecheck.mjs -b tsconfig.build.json and then node scripts/typecheck.mjs -p tests/tsconfig.json. scripts/typecheck.mjs MUST NOT append --noEmit in -b mode and MUST NOT build runtime implicitly.

#### Scenario: Typecheck commands are exact

- **WHEN** npm run typecheck runs
- **THEN** the first command is tsc -b without --noEmit and the second is tsc -p tests

### Requirement: Bypass build scripts are deleted

build:runtime, build:host, typecheck:src, and typecheck:runtime MUST be deleted from package.json. scripts/tsconfig.json MUST include the new scripts. check-tsconfig-layout.mjs MUST permit tsconfig.build.json only with files: [] and the full references list.

#### Scenario: Bypass scripts are gone

- **WHEN** package.json is inspected
- **THEN** the four bypass scripts are absent and tsconfig.build.json is the only build entry

### Requirement: Availability generators produce exactly two files

config/availability.json SHALL remain the only source. scripts/gen-availability.mjs MUST generate exactly shared/protocol/availability.generated.ts and extension/dsh_blender_bridge/availability_schema.py in 2.2, with contents [renderTs, renderPy] and sameOrder validation. After 2.5 the Python target MUST be blender/addon/dsh_blender_bridge/availability_schema.py and the list MUST remain two. The old src and runtime generated availability files MUST be deleted.

#### Scenario: Two generated targets

- **WHEN** gen-availability --check runs after 2.2
- **THEN** exactly the shared TS and addon Python targets exist in that order and config matches

### Requirement: Gateway generated paths move together

config/gateway.json#generated and scripts/gen-gateway-schema.mjs GENERATED_FILES MUST both have two entries and agree in order. After 2.5 the Python target MUST be blender/addon/dsh_blender_bridge/gateway_schema.py.

#### Scenario: Gateway paths are current

- **WHEN** check:gateway-schema runs after 2.5
- **THEN** config and generator both point at the new path and the generated file is current

### Requirement: py-versions follows the moved package

scripts/gen-py-versions.mjs PACKAGE_DIR MUST point at blender/python/dsh_blender_runtime and its generated config/py-versions.json MUST be refreshed by rerunning the generator; config/py-versions.json has no PACKAGE_DIR field. gen-py-versions --check MUST pass after the move. config/py-versions.json MUST keep its nine module __version__ values at 2.1.0.

#### Scenario: py-versions survives the move

- **WHEN** the tree is at the new layout and gen-py-versions --check runs
- **THEN** it resolves blender/python/dsh_blender_runtime and exits 0

#### Scenario: Module versions survive the move

- **WHEN** the tree is at the new layout
- **THEN** the nine source module files under blender/python/dsh_blender_runtime (assembly/clearance.py, core/evalharness.py, core/perf.py, core/pipeline.py, core/planner.py, core/presets.py, core/txn.py, render/calib.py, render/montage.py) keep their __version__ values at 2.1.0; these are module versions, not addon versions

### Requirement: Availability has one canonical implementation

shared/protocol/availability.ts SHALL provide the single constructor, validator, stage mapping, and normalizeAvailability. The validator MUST report exactly one message per missing required field, including stage. The host and runtime MUST both consume it and MUST NOT keep a second validator.

#### Scenario: Stage missing yields one message

- **WHEN** a payload has no stage and no other missing field
- **THEN** the shared validator returns one message and the host adds no second stage message

### Requirement: Legacy availability normalization is preserved

execute_code and execute-code MUST keep normalizing to the configured stage. The behavior corpus MUST cover both aliases and all configured stages.

#### Scenario: Legacy alias passes

- **WHEN** a legacy payload carries execute_code
- **THEN** normalizeAvailability maps it to the configured stage and the corpus case passes

### Requirement: All maintained consumers move in the same change

The move SHALL update runtime modules, generators/checks, config JSON, pyproject/pyright/package files, .gitignore, workflows, tests, READMEs, architecture/operations/install docs, AGENTS.md, llms.txt, SECURITY.md, skills, eslint, check-doc-paths, the seven e2e .mjs path files plus four tests/e2e/blender/*.py files, and release-consistency's path table. .gitignore MUST allow blender/addon/dsh_blender_bridge.zip and tests/fixtures/addon/*.zip.

#### Scenario: Zip paths are tracked

- **WHEN** git check-ignore runs on the new addon zip and the legacy fixture
- **THEN** both exit 1 and git ls-files lists both

### Requirement: Structure scan fails on an empty path

check-structure.mjs MUST walk blender/python and blender/addon and MUST assert a non-zero scanned Python file count. A wrong path MUST NOT silently skip line budgets.

#### Scenario: Empty scan fails

- **WHEN** check-structure points at a path with no Python files
- **THEN** it fails instead of reporting success

### Requirement: Old-path checker is blocking after the move

scripts/checks/old-paths.mjs MUST be a report row in 1.12 and blocking in 2.5. It MUST detect slash paths, bare py/, dotted imports, the dsh_runtime identifier, segmented path.join/path.resolve/Path/pathlib `/`/execFileSync/git show/legacyZip string forms (quote-insensitive), and 2.1.0 in the explicit addon identity/doc array.

#### Scenario: Remaining old path fails the move

- **WHEN** a maintained source or doc still contains extension.dsh_blender_bridge after 2.5
- **THEN** old-paths --blocking exits 1 and names file:line

### Requirement: Old-path exemptions are fixed and narrow

The allowlist MUST be limited to CHANGELOG.md, MIGRATIONS.md, openspec/future/**, openspec/changes/**, openspec/specs/repo-gates/**, openspec/specs/repo-architecture/**, docs/planning/**, docs/adr/**, tests/fixtures/addon/**, the two historical tag lines in tests/e2e/addon_extension_install.mjs, scripts/checks/old-paths.mjs and the two test-layer sources for their own patterns, and architecture lines marked “Superseded by ADR-”.

#### Scenario: A maintained file is not exempt

- **WHEN** a maintained source file contains an old path outside the fixed allowlist
- **THEN** old-paths --blocking reports it and exits 1

### Requirement: Architecture decisions are recorded as ADRs

docs/adr/README.md and exactly 15 ADRs SHALL exist. ADR numbering and slugs MUST match the fifteen entries fixed in design.md A8, from 0001-ownership-directories through 0015-blender-layout-package-name.

#### Scenario: ADR index is complete

- **WHEN** docs/adr is listed
- **THEN** the index and all fifteen numbered ADR files exist, and every slug matches design.md A8

### Requirement: Every ADR has the six sections

Each ADR MUST contain the six literal headings `## Status`, `## Context`, `## Decision`, `## Consequences`, `## Alternatives`, and `## Implementation`. ADR-0013 MUST name alpha-2a-foundation for the addon 2.1.1 identity and fixture and alpha-2e-host-release for plugin 3.1.0-alpha.2 and the strict >=2.1.1 gate.

#### Scenario: D13 has two owners

- **WHEN** ADR-0013 and the roadmap are read
- **THEN** A owns the addon identity and fixture, E owns the plugin alpha.2 and strict gate, and no document assigns the strict gate to D

### Requirement: docs/architecture directory stays absent

docs/architecture/ MUST NOT be created. docs/architecture.md SHALL remain the architecture guide and MUST mark decisions superseded by D1-D15 as Superseded by ADR-xxxx. docs/planning/refactor-roadmap.md MUST assign the strict host gate to alpha-2e and MUST leave alpha-2d with settings/manifest only.

#### Scenario: No parallel architecture tree

- **WHEN** the repository is checked
- **THEN** docs/architecture/ does not exist and the roadmap assigns the strict gate to E

### Requirement: Public compatibility counts stay frozen

The public surface SHALL remain 6 tools, 36 families, 239 ops, 25 registered and 26 wire commands, 29 contract routes, 23 RouteDefs, and protocol 13. public-contract.json SHALL declare the surface and capability.lock.json SHALL remain catalog detail.

#### Scenario: Public counts are frozen

- **WHEN** characterization suites run
- **THEN** they report the declared counts from public exports and fixtures

### Requirement: Count cross-checks use the catalog fixture

Tests MUST cross-check tools and names between public-contract.json and capability.lock.json, plus family count and op sum. Per-family op counts MUST be checked against capability.lock.json, because public-contract.json carries only totals. Command counts MUST be checked against command_registry.py.

#### Scenario: Family detail comes from the catalog fixture

- **WHEN** the contract suites cross-check counts
- **THEN** public-contract.json supplies totals only and capability.lock.json supplies per-family op counts

### Requirement: Counts are not asserted from source text

No A_REPAIRED_FILES test or gate MUST assert a public count from source text; generated files in the contract whitelist are not source text.

#### Scenario: Generated routes are not source text

- **WHEN** a contract test reads a generated file from the whitelist
- **THEN** it is not reported as contract/no-source-text

### Requirement: Expected-fail exceptions are scoped

route-contract.test.ts MUST be the only new A-caused source-text layer exemption, owned by alpha-2b-runtime, until B replaces source reads with generated routes. boundary-governance.test.ts and command-contract.test.ts have two source-text entries each, created in 1.9 for their existing violations (no-source-text and no-literal-count) under the same owner; they are not new exemptions.

#### Scenario: Only route contract is exempted

- **WHEN** expected-fail.json is checked
- **THEN** route-contract.test.ts is the only new A-caused source-text file listed; boundary-governance.test.ts and command-contract.test.ts may also appear with exactly two rules created in 1.9 and owner alpha-2b-runtime

### Requirement: Checker-spawning baseline is explicit

The ten checker-spawning tests named in tasks 1.9 MUST have exactly one no-gate-spawn expected-fail entry each, owner alpha-2e-host-release. They are not source-text exemptions.

#### Scenario: Checker tests are listed

- **WHEN** expected-fail.json is checked after 1.9
- **THEN** each named test has exactly one no-gate-spawn entry with owner alpha-2e-host-release
