# Spec Delta

## Purpose

Define how cross-language facts (protocol, commands, routes, op policy, errors, settings, counts, architecture) are owned once and consumed everywhere, so host, runtime, Python and addon cannot drift into hand-maintained copies.

## ADDED Requirements

### Requirement: Each cross-language fact has one owner and one declaration

Every fact shared by two or more of host, runtime, Python, addon or docs SHALL have one owner. Code owns facts about executing behavior (which ops exist, their callable form and dispatch key, which handlers are registered); `contracts/source/` owns classification (route prefix to capability, policy, error text, settings, architecture edges); the rest MUST be derived or generated. A hand-written second copy MUST fail the contracts check, and routing entries naming no derived op fail coverage.

#### Scenario: A second table is added

- **WHEN** a change adds a command, route, op-policy, or error-code list outside its owner
- **THEN** `npm run gate` fails naming both the owner and the duplicate file

#### Scenario: A code-owned fact is exported

- **WHEN** an op is added to a Python module and the registration is exported by the generator
- **THEN** the generated catalog and policy contain it without editing a second TypeScript table

### Requirement: Contracts are split into source, derived and generated

`contracts/` SHALL separate handwritten `source/` data from `derived/` exports produced from code. TypeScript and Python consumers MUST read generated projections in their own unit (`generated/`), and documentation MUST read `docs/reference/`. Every derived and generated file MUST carry a header naming its source and generator, and MUST be reproducible byte-for-byte.

#### Scenario: A derived file is hand-edited

- **WHEN** a developer edits a file under `contracts/derived/` without changing the code it is exported from
- **THEN** the contracts check reports the file and its export source, and the gate fails

#### Scenario: A generated file is stale

- **WHEN** a source changes without regeneration
- **THEN** the gate fails before tests and build, and the fix is to run the generator

### Requirement: Code-owned facts are exported, never re-declared

Facts the code can answer (op existence and dispatch keys, addon command names and handler bindings, route, op and command counts) SHALL be exported by the owning code and consumed by generators; a count derived from a source declaration MUST be computed, not written as a literal. A generator MUST fail, naming the file and line, when it finds a registration form it cannot export, instead of silently skipping it.

#### Scenario: An unsupported registration form appears

- **WHEN** a Python module registers ops through a form the exporter does not understand
- **THEN** generation fails with the module path and line, and no partial catalog is written

#### Scenario: A count is needed

- **WHEN** a generator needs the op or command count
- **THEN** it computes the count from the exported facts, and no source file declares the number

### Requirement: Declarations are not a runtime dependency

`contracts/` and `docs/reference/` SHALL be consumed only by generators, checks, tests and documentation. Runtime code under `src/`, `runtime/`, `blender/python/` and `blender/addon/` MUST NOT import, read or path-resolve anything under `contracts/`, and the published package MUST NOT contain that directory.

#### Scenario: Runtime imports the declaration directory

- **WHEN** a file under `src/`, `runtime/`, `blender/python/` or `blender/addon/` imports or reads `contracts/`
- **THEN** the architecture or package check fails, and the import is replaced by a generated artifact

#### Scenario: The installed package has no contracts directory

- **WHEN** the packed tarball is installed in a clean directory and the plugin starts
- **THEN** it loads its generated artifacts without `contracts/` being present

### Requirement: Counts and documentation are projections

Published counts and reference pages SHALL be computed from the same derived facts they describe. A count or reference page MUST NOT be written by hand, and a stale projection MUST fail the gate.

#### Scenario: A count changes

- **WHEN** a contract count or command list changes and the generators run
- **THEN** every published occurrence is updated from the same source

#### Scenario: A stale count remains

- **WHEN** a document or fixture contains a count that differs from the derived facts
- **THEN** the gate fails naming the file and the expected value

### Requirement: Declarations are checked for total coverage

The gate SHALL prove that every declared item is wired exactly once: every op has one dispatch route and one policy entry, every addon command has one handler matching its declared parameters, and every HTTP route declares a gate. Missing or extra entries MUST fail the gate rather than degrade at runtime.

#### Scenario: An op has no policy entry

- **WHEN** an op appears in the derived catalog without a policy entry
- **THEN** the gate fails naming the op and the missing policy kind

#### Scenario: A command has no handler

- **WHEN** an addon command is declared but no handler binds to it
- **THEN** the addon check fails before the addon can start
