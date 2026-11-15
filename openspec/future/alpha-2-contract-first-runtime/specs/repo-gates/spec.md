# Spec Delta

## Purpose

Make one command the definition of a green repository, make CI run exactly that command, and replace source-scanning and gate-mirror tests with behavior and generated-contract tests.

## ADDED Requirements

### Requirement: One gate command is the only green signal

The repository SHALL expose a single `npm run gate` that runs every merge-blocking check. CI verification jobs MUST invoke only that command after installation, or `npm run gate -- --only <step-id>` for a job pinned to an operating system or network; a release job MAY add publish steps after the gate passes. The gate table MUST be the one declaration of check steps shared by pull-request and release workflows, and a coverage check MUST map every workflow invocation to a table step id.

#### Scenario: CI adds a check outside the gate

- **WHEN** a workflow runs a lint, test or check command that is not part of `gate`
- **THEN** the gate-coverage check fails and names the workflow and the command

#### Scenario: A pull request is checked

- **WHEN** CI validates a pull request
- **THEN** it runs the same offline steps, in the same order, as a developer running `npm run gate`, plus the declared platform rows in their own jobs

#### Scenario: A declared platform step cannot run

- **WHEN** a job cannot run a declared platform or Blender step because the runner lacks the prerequisite
- **THEN** the gate reports the step as `blocked`, the job is not green, and the rest of the table still runs

### Requirement: Gate steps are deterministic and locally reproducible

Every gate step SHALL declare whether it needs network access and, when platform-specific, its runner. Offline steps MUST run without network access after dependency installation, write artifacts to a temporary directory, and be invocable alone with the same semantics; network or platform steps MUST be declared as such and MUST NOT run in the local offline subset. A step MUST NOT depend on another step's side effects except declared generation.

#### Scenario: The offline subset runs without network

- **WHEN** the offline steps of `npm run gate` run after dependencies are installed and the network is unavailable
- **THEN** every selected step completes without a network request, and steps declared as network or platform-specific are skipped by the local run

#### Scenario: One step runs alone

- **WHEN** a single step is selected by its id, including a platform-specific step on its declared runner
- **THEN** it produces the same result as when the full gate runs it

### Requirement: Tests verify behavior, not source text or gate mirrors

Unit and contract tests SHALL NOT read repository source files to assert their content, spawn check scripts, or duplicate a gate declaration. Contract tests MUST consume generated artifacts or public exports. A new test that asserts source text or mirrors a gate MUST fail the test-boundary check.

#### Scenario: A test asserts source text

- **WHEN** a test reads a file under `src/`, `runtime/`, `blender/python/` or `blender/addon/` and asserts its text
- **THEN** the test-boundary check fails and names the test and the file

#### Scenario: A gate step is removed

- **WHEN** a check is removed from the gate table
- **THEN** no product test fails because no test mirrors the gate, and the gate-coverage check owns that failure

### Requirement: Test layers have enforced boundaries

The four test layers SHALL have distinct, enforced capabilities: unit (no ambient filesystem, build output or subprocess; fixtures through the harness), contract (generated or public surface only), integration (in-process app with fakes), and e2e (real Blender). A test using a capability outside its layer MUST fail a check naming the layer and file.

#### Scenario: A unit test imports build output

- **WHEN** a test under the unit layer imports `lib/` or starts a subprocess
- **THEN** the layer check fails and names the test

#### Scenario: An integration test needs real Blender

- **WHEN** an integration test starts a real Blender process
- **THEN** the layer check fails and points to the e2e layer

### Requirement: End-to-end results distinguish pass, fail and blocked

E2E runners SHALL exit 0 for pass, 1 for fail, and 3 for blocked because the environment is unavailable, and MUST NOT report blocked as pass. CI MUST report blocked separately and MUST NOT treat it as success. A test MUST NOT call `process.exit(0)` as a fallback.

#### Scenario: Blender is unavailable

- **WHEN** an e2e test cannot find or start Blender
- **THEN** the runner exits 3 and the report marks the case blocked

#### Scenario: CI sees a blocked run

- **WHEN** the e2e job receives exit 3
- **THEN** CI reports the blocked case and does not mark the job green

### Requirement: Coverage and budgets use a current base

Coverage and size or function budgets SHALL be compared against a base computed from the merge-base or the current declaration, and every stored baseline MUST name an owner and an expiry. An expired baseline MUST fail; a missing base MUST report rather than block.

#### Scenario: A baseline expires

- **WHEN** a stored coverage or budget baseline is past its expiry
- **THEN** the gate fails and names the baseline, its owner and the expiry

#### Scenario: No merge-base exists

- **WHEN** the gate runs without a resolvable merge-base
- **THEN** it reports coverage and budgets without failing the gate

### Requirement: Package and install smoke are part of the gate

The gate SHALL verify the packed tarball against the package allowlist, install it into a clean directory, and load the plugin entry and the client export from that installation. Shipping an excluded file or failing to load MUST fail the gate.

#### Scenario: A test file is shipped

- **WHEN** the tarball contains a file outside the allowlist
- **THEN** the package check fails and names the file

#### Scenario: A clean installation loads

- **WHEN** the tarball is installed in an empty directory and the entry and client are loaded
- **THEN** both load without referencing the repository
