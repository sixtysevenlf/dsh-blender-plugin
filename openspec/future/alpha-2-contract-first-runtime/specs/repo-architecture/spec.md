# Spec Delta

## Purpose

Make process construction, module loading, state ownership, layer boundaries and cross-language messages explicit and enforceable, so the codebase can be read as a set of owned components instead of ambient globals and build-order coupling.

## ADDED Requirements

### Requirement: Each process has one composition root

The Gateway SHALL construct its object graph in one `createApp(deps)` composition root that performs no I/O and reads no environment; a thin `main` MUST be the only place that reads argv and environment and calls `start()`. The DSH plugin host SHALL construct its objects in `apply(ctx, config)`, the composition root for that process, which MUST NOT read argv or perform I/O at import. Each app object MUST own explicit `start`, `stop` and a typed context.

#### Scenario: Construction is pure

- **WHEN** the composition root is called with an explicit configuration and fake adapters
- **THEN** it performs no filesystem, network, port or process access, and returns a startable app

#### Scenario: Two apps share one process

- **WHEN** a test constructs and starts two apps with different configurations in one process
- **THEN** each uses only its own configuration, stores and adapters, and stopping one leaves the other running

#### Scenario: The plugin host applies without import-time I/O

- **WHEN** the plugin module is imported and `apply(ctx, config)` is called with a test context
- **THEN** objects are constructed from the supplied config, no argv or environment is read, and importing the module performed no I/O

### Requirement: Importing a module has no observable side effects

Importing a module SHALL NOT read or write files, read environment variables, probe ports, start processes or capture configuration. Configuration MUST be passed explicitly to construction; import-time errors MUST be reserved for code defects, and environment problems MUST surface at construction or start.

#### Scenario: A config-dependent module is imported without environment

- **WHEN** a module is imported in a process with no Blender-related environment variables
- **THEN** no file, environment or process access occurs and no error is raised

#### Scenario: A module probes at import

- **WHEN** a module performs filesystem, environment or network access at import time
- **THEN** the architecture check fails and names the module and the access

### Requirement: State is owned by instances

Mutable runtime state SHALL be owned by an instance created by the composition root and passed explicitly. A module MUST NOT export a mutable singleton or expose a global setter used to inject a service. Session, job, presence, settings, lease and selection stores are injected into their consumers.

#### Scenario: Two apps do not share state

- **WHEN** two apps are constructed in one process
- **THEN** sessions, leases, metrics and presence written through one are invisible to the other

#### Scenario: A global setter is added

- **WHEN** a change exports a mutable singleton or a `setX` global setter for a service
- **THEN** the architecture check fails and names the declaration

### Requirement: Source never depends on build output

TypeScript projects SHALL depend on each other through project references and source imports; `lib/` MUST be build output only. No file under `src/`, `runtime/`, `shared/` or the tests may import from `lib/`, and a clean `tsc -b` MUST succeed in dependency order without a hand-ordered build script.

#### Scenario: Source imports a build artifact

- **WHEN** a source or test file imports a path under `lib/`
- **THEN** the boundary check fails and names the import and the owning project

#### Scenario: A clean build runs

- **WHEN** `lib/` is deleted and the build runs
- **THEN** `tsc -b` builds every referenced project in dependency order and the build script adds no ordering logic

### Requirement: Layer boundaries are declared once and enforced

Allowed dependency edges between host, shared, gateway, Python and addon layers SHALL be declared once as data in `contracts/source/architecture.json`, and the TypeScript boundary check and the Python import check MUST both read that declaration. Per-file waivers MUST NOT exist; a waiver whose exception no longer occurs MUST fail.

#### Scenario: A cross-layer import appears

- **WHEN** a file imports a layer not allowed by its declared element
- **THEN** the check fails naming the source file, target layer and the declaration

#### Scenario: A waiver goes stale

- **WHEN** a declared exception no longer matches any import
- **THEN** the check fails and asks for the waiver to be removed

### Requirement: Language boundaries carry typed messages

Cross-language calls SHALL carry typed messages: host to gateway through a generated client over declared routes, gateway to addon through protocol messages, and gateway to Python through one invoke path returning the shared result envelope. TypeScript MUST NOT embed Python source constants, and only the kernel boundary may parse Python stdout markers.

#### Scenario: TypeScript embeds Python source

- **WHEN** a change adds a Python source string constant under `src/` or `runtime/`
- **THEN** the Python-source check fails and names the file and the Python module that should own it

#### Scenario: A second stdout parser appears

- **WHEN** a module outside the kernel parses a stdout marker produced by Blender
- **THEN** the architecture check fails and names the parser
