# Spec Delta

## MODIFIED Requirements

### Requirement: The manifest digest is defined byte-for-byte

Both sides SHALL compute the manifest digest over raw file bytes for every `.py` file under the package root, including nested kernel, workflow and domain implementation files: sha256, lowercase full hex, keyed by the path relative to the package root with `/` separators, sorted by key, compared per key — never as serialized JSON. `__pycache__/` and `*.pyc` are excluded.

#### Scenario: A healthy tree matches on both sides

- **WHEN** a healthy tree is hashed on the host and inside Blender in a WSL-host → Windows-Blender session
- **THEN** every key matches and the session reports `applied`, and changing one file changes exactly that key

#### Scenario: Separators and line endings do not break the comparison

- **WHEN** the two sides see different path separators, or a file's line endings changed on disk
- **THEN** the comparison still matches on separators because keys are `/`-separated, and the changed file is reported because the digest reads bytes

#### Scenario: A nested implementation change is visible

- **WHEN** a file inside a domain package changes without changing its public entry file
- **THEN** the digest reports that nested key as changed and the addon refuses the mismatched tree

### Requirement: Module APIs are reached by address

The kernel SHALL expose one accessor, `K.api("<domain>.<module>")`, that imports on demand and returns that module's API table. `K.api` and `dispatch` MUST use the same generated address resolver; a retired `core.*` address MUST fail with the current replacement address. The per-module kernel attributes and their `ensure*` preload helpers SHALL be removed, including the non-`_api` ones that carry module tables (`dsh_kit`, `dsh_measure`, `dsh_render_guard`); session state that is not a module table (`dsh_artifacts`) remains. An unknown address MUST name the address and its form, never a bare attribute error.

#### Scenario: Caller uses a removed attribute

- **WHEN** a script or an op path reads a per-module kernel attribute such as `K.dsh_qc_api`, `K.dsh_kit` or `K.dsh_measure`
- **THEN** the attribute raises a migration error that names the attribute, the replacement (`K.api(addr)`, the import, or the owning module's table) and an example, and it never silently resolves — the name is intercepted only to explain itself, not restored. The error MUST subclass `AttributeError`, so `hasattr` and `getattr(..., default)` keep working while callers migrate

#### Scenario: Every module with an op table exposes it under the same name

- **WHEN** a module that registers ops is imported through `K.api`
- **THEN** it exposes its op table as a module-level `API`, declared literally as `API = api({...})`, and `K.api` returns that same object; helper modules with no op table (`kernel.engine`, `kernel.worker`, `kernel.offline_bootstrap`, `export.open3d_check`) are not required to export `API` and are not addresses

#### Scenario: Cross-module call is an import

- **WHEN** one module needs another module's API
- **THEN** it imports it, so the dependency is visible to static analysis and to import-linter, and a cycle fails at import time naming both modules

#### Scenario: Unknown address names the accepted form

- **WHEN** a caller passes a bare module name, a retired `core.*` address or an `_impl` address
- **THEN** the resolver rejects it with the accepted `<domain>.<module>` form and the nearest current address, without importing anything

#### Scenario: K.api and dispatch share one resolver

- **WHEN** a caller names `core.motion` through `K.api` or `dispatch`
- **THEN** both reject it and name `animation.motion` as the current replacement

### Requirement: Implementation packages are not addresses

A `<module>_impl` package is retired. The public module SHALL own its implementation files directly; no `_impl` package, facade re-export layer or `import *` may remain. The route generator, `K.api` and the `preload` validator MUST reject any address whose last segment ends in `_impl`, and the rejection MUST name the public address to use instead.

#### Scenario: An implementation package cannot be addressed

- **WHEN** a route, a `preload` value or a caller names `core.audit_impl` or `render.qc_impl`
- **THEN** the value is rejected with the public address and the form `<domain>.<module>`, and no table is returned for it

#### Scenario: The public package still answers for the address

- **WHEN** the same caller names the public address of that module
- **THEN** it receives the same table the module exports, and no `_impl` package exists in the tree

### Requirement: Session-owned facts have one source

Blender-side OS identity, distro, engine preference, capture defaults and diagnostics policy SHALL be owned by the `settings` block and applied once as an explicit `SessionFacts` object at kernel boot. The system MUST NOT scan `sys.modules` for the addon's settings module, reverse-inject path attributes into the kernel, or re-derive facts from source-string placeholders or per-call parameters that disagree with the session.

#### Scenario: Engine preference resolves against the running Blender

- **WHEN** the `settings` block asks for `eevee`
- **THEN** the identifier the running Blender accepts is used first, the other EEVEE identifier is tried only after a rejection, and a failure names both

#### Scenario: Pause-safe capture honours the same defaults

- **WHEN** the addon captures while the session is paused
- **THEN** it uses the session's capture defaults (overlays, background, color management, shading) — the same values the dispatcher path uses — and the receipt reports them

#### Scenario: Headless run has explicit defaults

- **WHEN** a headless run or worker has no addon settings module
- **THEN** `SessionFacts` supplies the same documented defaults, and no `sys.modules` entry is required

#### Scenario: Facts do not scan sys.modules

- **WHEN** the addon settings module is absent or monkeypatched
- **THEN** the explicit `SessionFacts` handoff produces the same documented defaults; no `sys.modules` scan is performed and no old reverse-injected path or fact name resolves

#### Scenario: Applying a session deletes nothing

- **WHEN** any `settings` block is applied
- **THEN** no file or directory under the package root is removed; caches left by earlier versions stay in place and are excluded from the manifest

## ADDED Requirements

### Requirement: The package has kernel, workflow, and five domains

The Python package MUST have `kernel/`, `workflow/`, and exactly five business domains: `geometry/`, `assembly/`, `render/`, `export/`, `animation/`. The transitional `core/` package MUST be deleted.

#### Scenario: core is gone

- **WHEN** the package tree is inspected
- **THEN** no `core/` directory or `core.*` address remains; the same modules are reachable under `kernel/`, `workflow/` or a business domain

#### Scenario: Top-level areas are explicit

- **WHEN** a new top-level directory is added
- **THEN** the boundary check fails unless it is one of the declared areas

### Requirement: Domains depend only on kernel and workflow

Business domains MUST NOT import each other. They depend only on explicit kernel and workflow interfaces; the boundary gate names both modules when a cross-domain import appears.

#### Scenario: Domains do not import each other

- **WHEN** a module under `geometry/` imports a module under `render/` directly
- **THEN** the Python boundary gate fails and names both modules

#### Scenario: Workflow is the only cross-domain seam

- **WHEN** two domains need the same cross-domain operation
- **THEN** the operation lives in `workflow/` and both domains import it from there

### Requirement: Kernel imports without bpy

Kernel modules MUST NOT import bpy at module import time; bpy access stays behind lazy functions invoked on the main thread.

#### Scenario: Kernel imports without bpy

- **WHEN** a kernel module is imported in a process where bpy is unavailable
- **THEN** the import succeeds and any bpy use is deferred to a call

### Requirement: One dispatch and one Result envelope

The kernel SHALL provide one `dispatch(addr, op, args)` entry and one Result shape for success and one Failure shape for failure. Every module API SHALL be callable through that entry. The `_j` helper, the 12 bare `{"error"}` returns and duplicated serializers MUST be deleted; failures MUST carry `ok=false`, code, stage, fix and retryable.

#### Scenario: One call shape

- **WHEN** a caller invokes an op through the Python kernel
- **THEN** the request enters `dispatch(addr, op, args)` and returns a JSON-serializable Result or Failure

#### Scenario: Success shape is unchanged

- **WHEN** an existing op succeeds after the migration
- **THEN** its payload fields match the S0 characterization fixture while the migration is active; the fixture is removed in 9.3

#### Scenario: Failure shape is one envelope

- **WHEN** an op fails
- **THEN** the receipt has `ok=false` with code/stage/fix/retryable, and no bare `{"error"}` remains in the tree

### Requirement: The op registry is derived from Python declarations

The system SHALL generate `contracts/derived/ops.json` from the literal `API = api({...})` declarations, their signatures and the modules' declared Python dispatch tables, and `contracts/derived/addresses.json` only from the literal API declarations, without importing bpy. Python-backed routing, catalog, preload and parity checks MUST consume these projections. `modules.json` MUST be retired after the generated registry and the 2.1.1 addon ship together; no runtime reader may remain.

#### Scenario: Generator check is deterministic

- **WHEN** `npm run gen -- --check` runs twice on the same tree
- **THEN** both runs are byte-identical and exit 0

#### Scenario: A new op appears everywhere

- **WHEN** an op is added to a module's `API` declaration or its declared dispatch table and the generator runs
- **THEN** ops.json and the catalog projections include it; addresses.json changes only for an API addition

#### Scenario: modules.json is gone

- **WHEN** the package tree and runtime readers are searched
- **THEN** no `modules.json` file or reader remains

### Requirement: Kernel boot source lives in Python

The kernel bootstrap and act wrapper SHALL live in `.py` files under `kernel/`. TypeScript MUST reference their path and hash, not embed Python source. The host MUST send one fixed invocation prefix plus a JSON payload and parse one JSON Result; stdout marker parsing stays in one invoker.

#### Scenario: No Python source constant in TypeScript

- **WHEN** `runtime/**/*.ts` is searched for a Python source constant
- **THEN** none is found; the check names any reintroduced constant

#### Scenario: Boot runs from the Python file

- **WHEN** a headless run starts
- **THEN** it installs the package root, imports the kernel boot module from its `.py` path and receives a JSON Result
