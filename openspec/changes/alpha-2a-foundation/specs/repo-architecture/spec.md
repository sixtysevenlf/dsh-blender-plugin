# Spec Delta

## Purpose

Group the repository by the process that owns each unit, give cross-process primitives one shared home, and make source depend on source rather than on build artifacts.

## ADDED Requirements

### Requirement: Deployment units are grouped by process ownership

The Blender-side Python package and the Blender addon SHALL live under `blender/`, each in the directory of the process that loads it: `blender/python/dsh_blender_runtime/` and `blender/addon/dsh_blender_bridge/`. The Gateway SHALL remain the `runtime/` unit. The Python import name MUST be `dsh_blender_runtime`, and no maintained path may point at the old `py/` or `extension/` roots.

#### Scenario: A new Blender-side file is added

- **WHEN** a change adds a Python or addon file on the Blender side
- **THEN** it is placed under `blender/python` or `blender/addon`, and the layout check rejects a new file under the retired root paths

#### Scenario: A stale path survives the move

- **WHEN** a maintained script, test, config or document still references `py/dsh_runtime`, `py/` or `extension/dsh_blender_bridge`
- **THEN** the path check fails and names the file

### Requirement: Cross-process primitives have one shared home

Shared protocol and platform behavior SHALL live in `shared/protocol/` and `shared/platform/` and be imported by both host and Gateway. The host MUST NOT keep a second copy of HTTP probing, process killing, port parsing, path mapping, WSL detection, file locking or home layout behind a bridge module.

#### Scenario: A host needs an HTTP probe

- **WHEN** the host starts or checks the Gateway
- **THEN** it uses the shared platform primitive, and no host-local copy of the probe exists

#### Scenario: A second availability implementation appears

- **WHEN** host and Gateway carry separate implementations of the same failure or availability shape
- **THEN** the architecture check fails and names both implementations

### Requirement: Source never imports build paths

TypeScript projects SHALL depend on each other through project references. No file under `src/`, `runtime/`, `shared/` or the tests may import a relative or absolute path under `lib/`. A clean `tsc -b` MUST succeed in dependency order without a hand-ordered TypeScript build script.

#### Scenario: Source imports a build path

- **WHEN** a source or test file imports a relative or absolute path under `lib/`
- **THEN** the boundary check fails and names the import and the owning project

#### Scenario: A clean build runs

- **WHEN** `lib/` is deleted and the build runs
- **THEN** `tsc -b` builds every referenced project in dependency order and the build script adds no TypeScript ordering logic

### Requirement: Shared libraries are consumed through a declared project edge

Shared code SHALL be imported through package-import specifiers (`#shared/*.js`) whose type target is the referenced project's declaration output and whose runtime target is `lib/shared`. A consumer MUST NOT reach into shared through a relative path that bypasses the project reference.

#### Scenario: A consumer bypasses the package edge

- **WHEN** a file under `src/` or `runtime/` imports shared code through a relative path
- **THEN** the boundary check fails and names the file and the required `#shared` specifier

#### Scenario: The shared target moves

- **WHEN** the shared project's output path or package-import mapping changes
- **THEN** the build follows the one mapping and no consumer edits its import

### Requirement: The project-reference graph is the only TypeScript build graph

The repository SHALL declare its TypeScript project graph in project references, and the TypeScript build step MUST invoke the compiler only through that graph. `scripts/build.mjs` MAY run non-TypeScript artifact steps (client bundle, extension zip) after `tsc -b`, but a hand-maintained TypeScript order, a temporary copy step, or a runtime-to-host sequencing comment MUST NOT be required for a clean build.

#### Scenario: A new project edge is added

- **WHEN** a module needs a type or value from another TypeScript project
- **THEN** the edge is added to project references and the clean build succeeds without editing a build-order list

#### Scenario: The build script is bypassed

- **WHEN** a contributor runs `tsc -b` directly on a clean checkout
- **THEN** the build succeeds and produces the same artifacts as the package build

### Requirement: Cross-process failures have one implementation

The host and Gateway SHALL import one failure/availability implementation from `shared/protocol/`; the duplicated host and runtime copies MUST be deleted, and both former call sites MUST normalize the same corpus identically.

#### Scenario: A failure crosses the host boundary

- **WHEN** the Gateway returns a failure and the host renders it
- **THEN** both sides use the shared type and the rendered fields are identical

#### Scenario: A duplicate copy is reintroduced

- **WHEN** a change adds a local failure or availability implementation beside the shared one
- **THEN** the architecture check fails and names the duplicate