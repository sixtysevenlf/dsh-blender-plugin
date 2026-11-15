# Spec Delta

## Purpose

门禁是仓库对自身一致性与边界的承诺。本能力要求这些承诺可被一条命令完整执行、在持续集成中真实运行、且扫描范围与声明一致——不允许"看起来在管、实际没扫"的门禁存在。

## ADDED Requirements

### Requirement: One command runs every gate

The repository SHALL provide one command that runs every check gate, and its composition MUST equal the union of all gates declared in the repository. A check reachable only through another script, a separate CI step, or a release script is a missing member of that union.

#### Scenario: A new gate joins the one command

- **WHEN** a check gate is added
- **THEN** it is included in the single command, and running that command in CI executes it

#### Scenario: A gate outside the union is rejected

- **WHEN** a check can only be triggered by its own script and the single command never reaches it
- **THEN** the consistency check fails and lists that gate

### Requirement: Every gate runs in continuous integration

Every declared check gate SHALL run in continuous integration. A gate that runs only locally or only at release time MUST declare its trigger, and MUST NOT be counted as required for a pull request.

#### Scenario: A gate that CI never runs is reported

- **WHEN** a declared gate does not appear in the CI configuration
- **THEN** the check fails and names the gate and its declaration site

#### Scenario: Release-only gates are declared as such

- **WHEN** a gate genuinely runs only in the release flow
- **THEN** its declaration carries that trigger and it is excluded from the pull-request set

### Requirement: A gate's declared scope is what it scans

A gate's declared scope (directories, file types) SHALL match the tree it actually traverses. Excluding a directory or a file type MUST be declared explicitly and reported in the gate's output.

#### Scenario: A silently skipped tree is detected

- **WHEN** a gate declares a directory but its implementation traverses only part of it
- **THEN** the check fails and reports the difference between the declared and actual scope

#### Scenario: Exclusions are visible in the output

- **WHEN** a gate skips declared exclusions
- **THEN** its output lists the skipped paths instead of passing over them silently

### Requirement: A gate failure names the rule, the file, and the fix

Every gate failure SHALL report the violated rule identifier, the offending file and position, and one actionable repair hint. A gate MUST NOT end with a bare statement that errors exist.

#### Scenario: Failure output is actionable

- **WHEN** any strict gate fails
- **THEN** its output contains the rule identifier, the file path, a line number (or a stated reason why none applies), and a repair hint

#### Scenario: A gate without a fix hint is rejected

- **WHEN** a new gate reports only a boolean failure
- **THEN** that gate's own contract test fails

### Requirement: Rules are not re-implemented per gate

Each policy (layer boundaries, file and function budgets, path references, capability counts) SHALL be judged by exactly one gate. Other gates MAY consume its result but MUST NOT re-implement the same judgement.

#### Scenario: Boundary policy has one judge

- **WHEN** a cross-layer dependency is introduced
- **THEN** one gate reports it and no other gate re-implements the same rule

#### Scenario: Duplicate policy implementations are reported

- **WHEN** two gates implement the same policy
- **THEN** the check fails and names both gates
