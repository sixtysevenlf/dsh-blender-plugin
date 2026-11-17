# blender/python-modules Specification

## Purpose
本 capability 定义 Blender 侧 Python 库如何被寻址、导入、重载与调用：宿主通过一次握手下发唯一的包根与会话策略，Blender 侧用 Python 自己的 import 系统加载模块，宿主、addon 与文档共享同一份地址、同一份默认值与同一份失败诊断。

## Requirements

### Requirement: The Blender-side library loads through Python's import system

After one session handshake the system SHALL make every shipped Blender-side Python module importable as `dsh_blender_runtime.<domain>.<module>`, and SHALL NOT load module source by sending code strings to Blender. Importing MUST NOT require earlier host code execution or a previously installed shared kernel. The directory inserted on `sys.path` MUST contain the package and nothing else: the shipped layout guarantees it, and the addon does not police a root announced by a peer.

#### Scenario: Import works without the shared kernel

- **WHEN** a module that used to read `sys.modules["dsh_rt_kernel"]` at module scope is imported in a session where no host code has run
- **THEN** the import succeeds, and anything it needed from the kernel is either an ordinary import or an optional injection whose absence is tolerated

#### Scenario: Cold session first call imports the module

- **WHEN** a Blender session connects and the first request is an op or a capture, with no prior code execution in that session
- **THEN** the addon installs the announced package root on `sys.path`, imports the module through Python's normal import machinery, and the request returns a normal result

#### Scenario: A process without a handshake installs the root itself

- **WHEN** the caller is a headless run or a worker — no addon is loaded, so no handshake can arrive
- **THEN** the launching host inserts the announced package root at the head of the script it generates, before the first `import dsh_blender_runtime...`, and a missing or unreadable root fails with the same named diagnosis as the addon path

#### Scenario: Import failure names the address and the root

- **WHEN** the module cannot be imported (missing file, unreadable root, wrong path form)
- **THEN** the error names the module address, the package root in the form Blender was given, the module file that was tried, and a `fix` naming the next step — it does not report a bare `ModuleNotFoundError`

#### Scenario: The package directory is read-only

- **WHEN** the package root lives on a read-only or network path, so CPython cannot write `__pycache__`
- **THEN** the import still succeeds, the session writes nothing under the package root, and the acknowledgement records `manifest_ms` and `import_ms` (integer milliseconds) so both costs are visible in `doctor`

### Requirement: The manifest digest is defined byte-for-byte

Both sides SHALL compute the manifest digest over raw file bytes: sha256, lowercase full hex, keyed by `<domain>/<module>.py` or `<domain>/<module>/__init__.py` relative to the package root, separators always `/`, sorted by key, compared per key — never as serialized JSON.

#### Scenario: A healthy tree matches on both sides

- **WHEN** a healthy tree is hashed on the host and inside Blender in a WSL-host → Windows-Blender session
- **THEN** every key matches and the session reports `applied`, and changing one file changes exactly that key

#### Scenario: Separators and line endings do not break the comparison

- **WHEN** the two sides see different path separators, or a file's line endings changed on disk
- **THEN** the comparison still matches on separators because keys are `/`-separated, and the changed file is reported because the digest reads bytes

### Requirement: Module APIs are reached by address

The kernel SHALL expose one accessor, `K.api("<domain>.<module>")`, that imports on demand and returns that module's API table. The per-module kernel attributes and their `ensure*` preload helpers SHALL be removed, including the non-`_api` ones that carry module tables (`dsh_kit`, `dsh_measure`, `dsh_render_guard`); session state that is not a module table (`dsh_artifacts`) remains. An unknown address MUST name the address and its form, never a bare attribute error.

#### Scenario: Caller uses a removed attribute

- **WHEN** a script or an op path reads a per-module kernel attribute such as `K.dsh_qc_api`, `K.dsh_kit` or `K.dsh_measure`
- **THEN** the attribute raises a migration error that names the attribute, the replacement (`K.api(addr)`, the import, or the owning module's table) and an example, and it never silently resolves — the name is intercepted only to explain itself, not restored. The error MUST subclass `AttributeError`, so `hasattr` and `getattr(..., default)` keep working while callers migrate

#### Scenario: Every module with an op table exposes it under the same name

- **WHEN** a module that registers ops is imported through `K.api`
- **THEN** it exposes its op table as a module-level `API`, the helper that builds tables returns it instead of writing a kernel attribute, and `K.api` returns that same object; helper modules with no op table (`core.kit`, `core.worker`, `core.offline_bootstrap`, `export.open3d_check`) are not required to export `API` and are not addresses

#### Scenario: Cross-module call is an import

- **WHEN** one module needs another module's API
- **THEN** it imports it, so the dependency is visible to static analysis and to import-linter, and a cycle fails at import time naming both modules

### Requirement: Implementation packages are not addresses

A `<module>_impl` package is an implementation detail and SHALL NOT be reachable as an address. The route generator, `K.api` and the `preload` validator MUST all reject an address whose last segment ends in `_impl`, and the rejection MUST name the address form to use instead.

#### Scenario: An implementation package cannot be addressed

- **WHEN** a route, a `preload` value or a caller names `core.audit_impl` or `render.qc_impl`
- **THEN** the value is rejected with the address of the public module and the form `<domain>.<module>`, and no table is returned for it

#### Scenario: The public package still answers for the address

- **WHEN** the same caller names the public address of that module
- **THEN** it receives the same table the module exports, and `_impl` packages expose no `API` of their own

### Requirement: `preload` names are module addresses

Every `preload` value SHALL be a comma-separated list of `<domain>.<module>` addresses, in the plan route table, the headless tool parameter, the presets and the documented recipes. A bare module name MUST be rejected with the address form named in the message. Headless runs, job scripts and workers MUST turn each address into a real import after the package root has been installed by the process that launched them.

#### Scenario: A registered helper module is not an address

- **WHEN** a caller submits `preload="core.kit"` — a name the registry knows but that has no op table
- **THEN** the request is rejected at the host with the address form and the accepted values, before Blender is contacted, and `K.api("core.kit")` rejects it with the same wording — both read the same `nonAddresses` list, so a module cannot be an address for one consumer and a helper for the other

#### Scenario: Address form works

- **WHEN** a caller submits `preload="render.qc,render.qc_render"`
- **THEN** both modules are imported before the op runs and the op returns a normal result

#### Scenario: Bare name is rejected

- **WHEN** a caller submits `preload="qc"`
- **THEN** the request fails with a parameter error that names the value, the expected address form and an example, and nothing is imported

### Requirement: Session settings arrive with the handshake

The handshake response SHALL carry a `settings` block. The addon SHALL apply each key before its value is first read — keys needing no Blender state on the connection thread, keys reading Blender state on the main thread and reported `pending` until applied — and MUST report exactly one acknowledgement per `(epoch, revision)` listing applied / pending / ignored / failed / blocked-by. An unknown key MUST be ignored and reported, not rejected.

#### Scenario: An added session key does not move the protocol

- **WHEN** a later change adds a session key and the addon ignores it
- **THEN** the connection still succeeds, `protocol` is unchanged, and the key appears in `ignored`

#### Scenario: Keys that need Blender state are applied on the main thread

- **WHEN** the `settings` block carries `engine.default` or `capture.shading`
- **THEN** the acknowledgement reports those keys as `pending`, the main thread applies them without touching `bpy` off-thread, and a follow-up acknowledgement reports them `applied`

#### Scenario: The acknowledgement budget is not the handshake budget

- **WHEN** the addon hashes the manifest over a slow path before acknowledging
- **THEN** the gateway waits for its own measured acknowledgement timeout, the addon keeps answering the gateway's ping on the same socket, and the gateway records `ack_timeout` — not `dead`, not a silent disconnect — when it expires

#### Scenario: Unknown key is ignored and reported

- **WHEN** the host sends a session key the addon does not implement
- **THEN** the connection succeeds, the key appears in the acknowledgement's `ignored` list, and the addon's visible behaviour is unchanged

#### Scenario: Root unreadable is reported before any capture

- **WHEN** the addon cannot read the announced package root
- **THEN** the acknowledgement reports `runtime` as failed with a code and a `fix`, `doctor` shows that instance as unusable for pause-safe capture, and no capture is attempted against a guessed path

#### Scenario: Manifest mismatch refuses the tree

- **WHEN** the manifest announced by the host (`modules.json` plus every module entry file, excluding `__pycache__/` and `*.pyc`) does not match what the addon reads
- **THEN** the addon refuses to import from that tree, reports `manifest_mismatch`, and no op or capture runs against it

#### Scenario: A failed runtime block stops dispatch

- **WHEN** the `runtime` block fails to apply on an instance
- **THEN** the host does not dispatch Python-backed ops or captures to that instance, and reports the acknowledgement's code and `fix` instead of a downstream import or timeout error

#### Scenario: Mid-session update applies a diff

- **WHEN** the host sends a session update during a live session
- **THEN** only the changed keys are re-applied, the acknowledgement reports the resulting values, and subsequent receipts carry the settings revision they ran under

### Requirement: Session-owned facts have one source

Blender-side OS identity, distro, engine preference, capture defaults and diagnostics policy SHALL be owned by the `settings` block. The system MUST NOT re-derive them from source-string placeholders or from per-call parameters that disagree with the session.

#### Scenario: Engine preference resolves against the running Blender

- **WHEN** the `settings` block asks for `eevee`
- **THEN** the identifier the running Blender accepts is used first, the other EEVEE identifier is tried only after a rejection, and a failure names both

#### Scenario: Pause-safe capture honours the same defaults

- **WHEN** the addon captures while the session is paused
- **THEN** it uses the session's capture defaults (overlays, background, color management, shading) — the same values the dispatcher path uses — and the receipt reports them

#### Scenario: Applying a session deletes nothing

- **WHEN** any `settings` block is applied
- **THEN** no file or directory under the package root is removed; caches left by earlier versions stay in place and are excluded from the manifest

### Requirement: Reload is explicit and complete

Development reload SHALL be an explicit operation that reloads a named module subtree, including its submodules, and MUST NOT be triggered implicitly by file timestamps. Already-bound references to the old objects are not replaced by a reload; the receipt and `doctor` MUST report the reloaded version next to the announced one, and callers obtain the new objects through `K.api()`.

#### Scenario: Edited module is reloaded

- **WHEN** a developer edits a submodule of a package and requests a reload of that package
- **THEN** the next call runs the new code, and a module that was not reloaded keeps reporting its own version

#### Scenario: Stale tree is visible

- **WHEN** the loaded tree's versions differ from the manifest the host announced
- **THEN** the mismatch is reported in the receipt or `doctor` output naming both versions

### Requirement: No Python source is stored inside TypeScript

Blender-side Python source SHALL live in `.py` files under the package root. TypeScript MUST NOT contain Python source as string constants for the purpose of installing modules or helpers.

#### Scenario: Source constant is reintroduced

- **WHEN** a change adds a Python source constant to `runtime/**/*.ts`
- **THEN** the check fails and names the file, so the source moves back into the Python tree

### Requirement: The read-only capture path works without a code channel

The addon's pause-safe capture SHALL use the session package root directly, so it works in a session where the host has never executed code. When the root is unknown or unreadable, the addon MUST return a structured error naming the reason and the next step, and MUST NOT fall back to a guessed path.

#### Scenario: Paused session still captures

- **WHEN** the session is paused, the handshake has been applied, and the caller asks for a viewport capture
- **THEN** the addon imports the capture module from the session root and returns a frame

#### Scenario: Root unknown

- **WHEN** the addon has no session root (handshake not applied)
- **THEN** the addon returns `kernel_not_loaded` with a `fix` naming the step that establishes the root
