# blender/python-modules

## MODIFIED Requirements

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
