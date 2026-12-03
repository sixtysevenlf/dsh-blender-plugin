# Spec Delta

## ADDED Requirements

### Requirement: ProcessSupervisor is the only long-running spawn boundary

All long-running child processes (Blender launch, worker, job executor, headless run, vision probe/worker, display helpers, queue executor, and installers) SHALL start through `runtime/capabilities/process-supervisor.ts`. Modules outside the supervisor MUST NOT call `child_process.spawn`; synchronous probe helpers (`execFileSync`/`spawnSync`) are out of scope and MUST be listed in the boundary check.

#### Scenario: New spawn site fails the boundary check
- **WHEN** a module outside the supervisor imports and calls `spawn`
- **THEN** the boundary check fails and names the module

#### Scenario: Synchronous probes are exempt but listed
- **WHEN** a module uses `execFileSync` or `spawnSync` for a bounded probe
- **THEN** the boundary check accepts it only if the file and call are listed in the exemption table

### Requirement: ProcessSupervisor owns child process lifecycle

The supervisor SHALL own executable preflight, timeout, log ring, process-tree termination, `ENOENT`/`EACCES` classification, and orphan cleanup. A canceled process MUST be terminated as a tree on Windows and POSIX, and the supervisor MUST resolve only after the child exits or the timeout expires.

#### Scenario: Missing executable is classified
- **WHEN** the executable does not exist
- **THEN** the supervisor returns a structured spawn failure with evidence and leaves no child or timer behind

#### Scenario: Process tree is terminated
- **WHEN** a supervised process is canceled on Windows or POSIX
- **THEN** the supervisor terminates the whole tree and resolves only after the child exits

#### Scenario: Orphan is reaped on startup
- **WHEN** a previous Gateway left a supervised child running
- **THEN** startup cleanup terminates it before new work is admitted

### Requirement: Engine assembly uses an explicit typed context

`runtime/core/engine/assemble.ts` SHALL expose an explicit engine context whose fields are typed at the construction site. The `E: Record<string, unknown>` bag, the `Object.assign` patching, and `as unknown as` factory casts MUST NOT remain. Factories MUST receive named dependencies, and the assembled surface MUST behave exactly as before.

#### Scenario: Unregistered field fails typecheck
- **WHEN** a factory is given a context without a required field, or `EngineOptions` is given an unregistered dependency
- **THEN** TypeScript fails at the construction site instead of at runtime

#### Scenario: Dependencies are injected before assembly
- **WHEN** the engine is constructed
- **THEN** `jobQueue`/`jobStart` and the other dependencies are supplied before assembly; no code patches them onto the constructed engine, and `/status.jobs` reads the injected store

#### Scenario: Behavior is unchanged
- **WHEN** the characterization suite runs before and after the replacement
- **THEN** status, doctor, plan dispatch, and vision dispatch return the same shapes

### Requirement: ProcessSupervisor lifetime is per App

The Gateway SHALL construct exactly one `ProcessSupervisor` per App and pass that instance to launch, worker, headless, job executors, vision, display, and installer consumers. Production modules outside the supervisor MUST NOT construct another instance; test doubles may. Startup orphan cleanup MUST complete before the App accepts work.

#### Scenario: Job executor uses the App supervisor
- **WHEN** a render job is submitted
- **THEN** its child process is started by the same supervisor instance the App disposes on stop, and no second pid table is created

#### Scenario: Vision uses the App supervisor
- **WHEN** the vision worker or installer starts
- **THEN** it uses the injected App supervisor, not a locally constructed one

#### Scenario: Startup cleanup is awaited
- **WHEN** the Gateway starts on a home with orphan pid entries
- **THEN** `reapOrphans()` completes before the listener accepts work

### Requirement: New runtime directories declare owner and edges

`runtime/services` and `runtime/capabilities` SHALL be registered in the ESLint runtime element matrix with an explicit owner and an explicit allowed-edge list. Imports MUST follow the declared edges; a wildcard or an unregistered directory MUST fail the boundary check.

#### Scenario: Unregistered directory fails
- **WHEN** a new runtime directory is added without an element entry
- **THEN** the boundary check fails

#### Scenario: Illegal edge fails
- **WHEN** `runtime/services/jobs` imports a module outside its declared edges
- **THEN** the boundary check fails and names the edge
