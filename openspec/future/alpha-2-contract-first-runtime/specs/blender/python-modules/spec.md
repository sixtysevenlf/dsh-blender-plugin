# Spec Delta

## MODIFIED Requirements

### Requirement: The manifest digest is defined byte-for-byte

Both sides SHALL compute the manifest digest over raw file bytes: sha256, lowercase full hex, keyed by every `.py` file under the module package relative to the package root -- `<domain>/<module>.py`, `<domain>/<module>/__init__.py`, or any other `.py` file under `<domain>/<module>/` -- separators always `/`, sorted by key, compared per key -- never as serialized JSON. `__pycache__/` and `*.pyc` are excluded.

#### Scenario: A healthy tree matches on both sides

- **WHEN** a healthy tree is hashed on the host and inside Blender in a WSL-host -> Windows-Blender session
- **THEN** every key matches and the session reports `applied`, and changing one file changes exactly that key

#### Scenario: Separators and line endings do not break the comparison

- **WHEN** the two sides see different path separators, or a file's line endings changed on disk
- **THEN** the comparison still matches on separators because keys are `/`-separated, and the changed file is reported because the digest reads bytes

#### Scenario: An implementation file changes

- **WHEN** a file under `<domain>/<module>/` (for example `render/qc/compare.py`) changes while the module's `__init__.py` is unchanged
- **THEN** the digest key for that file changes, and a peer holding the old tree reports `manifest_mismatch`

### Requirement: Module APIs are reached by address

The kernel SHALL expose one accessor, `K.api("<domain>.<module>")`, importing on demand and returning that module's API table. The per-module kernel attributes and their `ensure*` preload helpers SHALL be removed, including non-`_api` ones carrying module tables (`dsh_kit`, `dsh_measure`, `dsh_render_guard`); non-table session state (`dsh_artifacts`) remains. An unknown address MUST name the address and its form, never a bare attribute error, and MUST NOT return `None` or a placeholder.

#### Scenario: Caller uses a removed attribute

- **WHEN** a script or an op path reads a per-module kernel attribute such as `K.dsh_qc_api`, `K.dsh_kit` or `K.dsh_measure`
- **THEN** the attribute raises a migration error that names the attribute, the replacement (`K.api(addr)`, the import, or the owning module's table) and an example, and it never silently resolves -- the name is intercepted only to explain itself, not restored. The error MUST subclass `AttributeError`, so `hasattr` and `getattr(..., default)` keep working while callers migrate

#### Scenario: Every module with an op table exposes it under the same name

- **WHEN** a module that registers ops is imported through `K.api`
- **THEN** it exposes its op table as a module-level `API`, the helper that builds tables returns it instead of writing a kernel attribute, and `K.api` returns that same object; helper modules with no op table (`kernel.kit`, `kernel.worker`, `kernel.offline_bootstrap`, `export.open3d_check`) are not required to export `API` and are not addresses

#### Scenario: Cross-module call is an import

- **WHEN** one module needs another module's API
- **THEN** it imports it, so the dependency is visible to static analysis and to import-linter, and a cycle fails at import time naming both modules

#### Scenario: Unknown address is an error

- **WHEN** a caller resolves an address absent from the manifest, or calls `K.api` before the kernel is installed
- **THEN** it fails with a structured unknown-address or kernel-missing error naming the address and the accepted form, never `None` and never a placeholder table

### Requirement: Implementation packages are not addresses

A module path that is not a declared address SHALL NOT resolve. After the `_impl` merge the tree contains no `<module>_impl` packages; `K.api`, the route generator and the `preload` validator MUST still reject a name that is not a declared address -- including any legacy `_impl` name -- and the rejection MUST name the accepted address form.

#### Scenario: An implementation package cannot be addressed

- **WHEN** a route, a `preload` value or a caller names `core.audit_impl` or `render.qc_impl`
- **THEN** the value is rejected with the public module's address and the form `<domain>.<module>`, and no table is returned for it

#### Scenario: The public package still answers for the address

- **WHEN** the same caller names the public address of that module
- **THEN** it receives the table the public module exports, and no `_impl` package exists to expose a second table

### Requirement: `preload` names are module addresses

Every `preload` value SHALL be a comma-separated list of `<domain>.<module>` addresses, in the plan route table, the headless tool parameter, the presets and the documented recipes. A bare module name MUST be rejected with the address form named in the message. Headless runs, job scripts and workers MUST turn each address into a real import after the package root has been installed by the process that launched them.

#### Scenario: A registered helper module is not an address

- **WHEN** a caller submits `preload="kernel.kit"` -- a name the registry knows but that has no op table
- **THEN** the request is rejected at the host with the address form and the accepted values, before Blender is contacted, and `K.api("kernel.kit")` rejects it with the same wording -- both read the same `nonAddresses` list, so a module cannot be an address for one consumer and a helper for the other

#### Scenario: Address form works

- **WHEN** a caller submits `preload="render.qc,render.qc_render"`
- **THEN** both modules are imported before the op runs and the op returns a normal result

#### Scenario: Bare name is rejected

- **WHEN** a caller submits `preload="qc"`
- **THEN** the request fails with a parameter error that names the value, the expected address form and an example, and nothing is imported

### Requirement: Session settings arrive with the handshake

The handshake response SHALL carry a `settings` block. The addon SHALL apply each key before its value is first read -- keys needing no Blender state on the connection thread, keys reading Blender state on the main thread and reported `pending` until applied -- and MUST report exactly one acknowledgement per `(epoch, revision)` listing applied / pending / ignored / failed / blocked-by. An unknown key MUST be ignored and reported, not rejected.

#### Scenario: An added session key does not move the protocol

- **WHEN** a later change adds a session key and the addon ignores it
- **THEN** the connection still succeeds, `protocol` is unchanged, and the key appears in `ignored`

#### Scenario: Keys that need Blender state are applied on the main thread

- **WHEN** the `settings` block carries `engine.default` or `capture.shading`
- **THEN** the acknowledgement reports those keys as `pending`, the main thread applies them without touching `bpy` off-thread, and a follow-up acknowledgement reports them `applied`

#### Scenario: The acknowledgement budget is not the handshake budget

- **WHEN** the addon hashes the manifest over a slow path before acknowledging
- **THEN** the gateway waits for its own measured acknowledgement timeout, the addon keeps answering the gateway's ping on the same socket, and the gateway records `ack_timeout` -- not `dead`, not a silent disconnect -- when it expires

#### Scenario: Unknown key is ignored and reported

- **WHEN** the host sends a session key the addon does not implement
- **THEN** the connection succeeds, the key appears in the acknowledgement's `ignored` list, and the addon's visible behaviour is unchanged

#### Scenario: Root unreadable is reported before any capture

- **WHEN** the addon cannot read the announced package root
- **THEN** the acknowledgement reports `runtime` as failed with a code and a `fix`, `doctor` shows that instance as unusable for pause-safe capture, and no capture is attempted against a guessed path

#### Scenario: Manifest mismatch refuses the tree

- **WHEN** the manifest announced by the host (`modules.json` plus every module file named by the manifest, excluding `__pycache__/` and `*.pyc`) does not match what the addon reads
- **THEN** the addon refuses to import from that tree, reports `manifest_mismatch`, and no op or capture runs against it

#### Scenario: A failed runtime block stops dispatch

- **WHEN** the `runtime` block fails to apply on an instance
- **THEN** the host does not dispatch Python-backed ops or captures to that instance, and reports the acknowledgement's code and `fix` instead of a downstream import or timeout error

#### Scenario: Mid-session update applies a diff

- **WHEN** the host sends a session update during a live session
- **THEN** only the changed keys are re-applied, the acknowledgement reports the resulting values, and subsequent receipts carry the settings revision they ran under
