# Spec Delta

## Purpose

仓库里每一个跨语言事实（协议、失败信封、settings 结构、路由、命令、操作策略、能力计数）只有一处声明点，派生文件由生成器产出并被一致性检查守住；边界、预算与共享代码遵循同一原则：一份声明，多处生成，偏差即失败。

## ADDED Requirements

### Requirement: Every cross-language fact has exactly one declaration site

Every fact that crosses a language or layer boundary SHALL have exactly one declaration site: the protocol version, the failure envelope, the settings structure, the HTTP route set, the addon command set, the operation policy, and the capability counts. Any other copy of that fact MUST be produced by a generator, never written by hand.

#### Scenario: A second hand-written copy is rejected

- **WHEN** a second hand-written copy of such a fact appears outside the generated location
- **THEN** the consistency check fails and names the file and line of that copy

#### Scenario: Changing a fact changes every derived artifact

- **WHEN** the single declaration of a fact changes
- **THEN** regeneration updates the TypeScript and Python artifacts together, and the check fails while they are stale

### Requirement: The failure envelope has one stage table and a closed code set

The stage table and the legacy-stage aliases SHALL be derived from one declaration for both the host and the runtime, and the error `code` MUST be validated against a closed set rather than accepted as any string.

#### Scenario: Host and runtime agree on stage values

- **WHEN** the host raises an error and the runtime raises an error of the same kind
- **THEN** both take `stage` from the same table, and an unknown `code` is rejected when the error is constructed

#### Scenario: A stage edit is caught by a test

- **WHEN** someone edits the stage mapping in only one place
- **THEN** a regression test fails, so the two consumers cannot disagree

### Requirement: The settings schema is validated by one implementation

The validation semantics of the settings structure (enum, minimum length, minimum value, required fields, properties, pattern properties, additional properties) SHALL have one implementation. The other side MUST call it or perform only a shape assertion; it MUST NOT re-implement the rules.

#### Scenario: The same invalid value is rejected on both sides

- **WHEN** a settings value that violates `minimum` reaches the handshake
- **THEN** both sides report the same field path and the same reason from the same implementation

### Requirement: Documentation counts are generated

Counts of capability surfaces (tools, families, ops, commands, routes, protocol version) SHALL be written into documentation, skills, and `llms.txt` by a generator at marked placeholders, and the check MUST fail when generated output disagrees with the declared values.

#### Scenario: A catalog change without regenerated docs fails

- **WHEN** an op is added without regenerating the documented counts
- **THEN** the consistency check exits non-zero and lists the files to update

### Requirement: Boundary declarations have one source

Allowed layer dependencies, allowed cycles, and forbidden cross-language edges SHALL be declared in one place and generated into the TypeScript and Python checks. A new directory or a new cross-layer dependency MUST be rejected unless the declaration is updated.

#### Scenario: An undeclared cross-language import is rejected

- **WHEN** `runtime/**/*.ts` imports `py/**`, or `py/**` imports `runtime/**`
- **THEN** the check fails and names the undeclared edge

#### Scenario: A registered cycle stays registered

- **WHEN** a new edge is added to an already registered cycle
- **THEN** the check fails unless the allowed-cycle list is explicitly updated

### Requirement: Budget exemptions expire

Line-count and function-length exemptions SHALL record an owner and a review date, and the check MUST fail when an exempted file is already under budget or when its review date has passed.

#### Scenario: A shrunken file keeps its exemption

- **WHEN** an exempted file drops below its budget and the exemption remains
- **THEN** the check fails and asks for the exemption to be removed

#### Scenario: An expired exemption is caught

- **WHEN** the current date is later than the exemption review date
- **THEN** the check fails and lists that exemption

### Requirement: A missing module is reported only when it is genuinely missing

A cross-module call SHALL report a missing module only when the target is genuinely unregistered or genuinely unloaded. When the kernel is installed and the module is registered and loaded, the call MUST succeed instead of degrading silently.

#### Scenario: A loaded module is never reported missing

- **WHEN** the kernel is installed and the target module is registered and loaded
- **THEN** the cross-module call returns that module's API rather than a missing-module error

#### Scenario: An unregistered name fails loudly

- **WHEN** a caller uses an unregistered module name
- **THEN** the call fails immediately and names the unregistered name together with the available addresses

### Requirement: Shared Python helpers have one implementation

Helpers shared across Python domains (kernel access, number cleanup, 3-D vector parsing, object selection, error construction) SHALL have exactly one implementation in the shared layer. Two same-named functions with different semantics MUST be renamed instead of coexisting.

#### Scenario: A duplicated helper is rejected at review time

- **WHEN** a new module copies an existing shared helper
- **THEN** the structure check lists both locations and the shared layer's export list is the only sanctioned source

#### Scenario: Path rewriting has one owner

- **WHEN** a host path must become a Blender-side path
- **THEN** only the shared layer performs that conversion, and no module rewrites path prefixes on its own
