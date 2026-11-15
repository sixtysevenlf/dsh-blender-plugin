# Spec Delta

## Purpose

Make one command the definition of a green repository, make CI run exactly that command, and keep tests honest about behavior instead of mirroring source text or gate declarations.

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

Every gate step SHALL declare whether it needs network access, its runner when platform-specific, and any workspace artifact it writes. Offline steps MUST run without network access after dependency installation and MUST declare prerequisites instead of relying on an undeclared earlier step; network or platform steps MUST be declared and MUST NOT run in the local offline subset. A step selected alone MUST run its declared prerequisites or fail with a message naming them.

#### Scenario: The offline subset runs without network

- **WHEN** the offline steps of `npm run gate` run after dependencies are installed and the network is unavailable
- **THEN** every selected step completes without a network request, and steps declared as network or platform-specific are skipped by the local run

#### Scenario: One step runs alone

- **WHEN** a single step is selected by its id, including a platform-specific step on its declared runner
- **THEN** it produces the same result as when the full gate runs it

### Requirement: Public contract counts are frozen in one fixture

The public contract counts SHALL be recorded in one fixture consumed by the contract tests: six tool names, 36 families, 239 ops, 25 registered (26 wire) addon commands, 29 contract routes, protocol 13 and addon 2.1.1. Changing a count without updating the fixture MUST fail; the 2.1.0 addon zip is a negative fixture only.

#### Scenario: A count changes without the fixture

- **WHEN** a tool, op, command or route count changes and the shared fixture is not updated
- **THEN** the contract test fails and names the changed count and the fixture

#### Scenario: The old addon becomes a positive fixture

- **WHEN** a test treats the 2.1.0 addon zip as a compatible positive case
- **THEN** the contract test fails and points to the 2.1.1 compatibility rule

### Requirement: Tests verify behavior, not source text or gate mirrors

Unit and contract tests SHALL NOT read repository source files to assert their content, spawn check scripts, or duplicate a gate declaration. Contract tests MUST consume generated artifacts or public exports. The gate MUST reject a new test that asserts source text or mirrors a gate; pre-existing violations MUST be recorded in an expected-fail list with an owner and an expiry rather than silently exempted.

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

### Requirement: Coverage and budgets use a current base

Coverage and size or function budgets SHALL be compared against a base computed from the merge-base or the current declaration, and every stored baseline MUST name an owner and an expiry. An expired baseline MUST fail; a missing base MUST report rather than block.

#### Scenario: A baseline expires

- **WHEN** a stored coverage or budget baseline is past its expiry
- **THEN** the gate fails and names the baseline, its owner and the expiry

#### Scenario: No merge-base exists

- **WHEN** the gate runs without a resolvable merge-base
- **THEN** it reports coverage and budgets without failing the gate

### Requirement: Migration exemptions are temporary

Pre-existing test-boundary violations MAY be recorded in an expected-fail list. Each entry MUST name the later change that removes it and an expiry. The release change's gate MUST fail while the list is non-empty.

#### Scenario: An exemption has no removal owner

- **WHEN** an expected-fail entry has no later change that will remove it
- **THEN** the test-boundary check fails and names the entry

#### Scenario: Release runs with open exemptions

- **WHEN** the release gate runs while the expected-fail list is non-empty
- **THEN** the gate fails and names every open entry and its removal change
