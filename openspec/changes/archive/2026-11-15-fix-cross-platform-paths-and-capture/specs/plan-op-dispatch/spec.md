# Spec Delta

## ADDED Requirements

### Requirement: Injected module paths use the Blender-side form

When the kernel injects a runtime module into a Blender process, the module's `__file__` SHALL be a path that process can open. The value MUST come from the same host→Blender path mapping the runtime already uses to decide Blender-side paths, so that host OS, WSL, and the configured Blender executable are judged once and consistently.

`preloadChunk` (GUI plans and headless preload) SHALL use the same rule as `injectModule`.

#### Scenario: WSL host with a Windows Blender resolves the facade

- **WHEN** an op whose module is loaded through the facades runs on a WSL host with a Windows Blender, and the plugin is installed under a path visible to Windows
- **THEN** the injected `__file__` is the Windows-visible form of that path, the facade import succeeds, and the op returns its normal result instead of failing with a missing package root

#### Scenario: A Windows Blender never receives a POSIX host path

- **WHEN** any module is injected into a Windows Blender from a non-Windows host
- **THEN** the injected `__file__` is not a POSIX path without a drive or UNC prefix

#### Scenario: Same-OS combinations stay identity

- **WHEN** the host and the Blender process run on the same OS (Windows host, macOS host, native Linux, or a WSL host with a Linux Blender in the same distribution)
- **THEN** the injected `__file__` is the host path unchanged and no UNC form is introduced

#### Scenario: Runtime directory handed to scripts matches

- **WHEN** a script or module reads the injected runtime directory to locate a sibling domain file
- **THEN** that directory is also in Blender-side form, so the lookup does not silently fail on a cross-OS host

### Requirement: A failed module injection names the path it tried

When an injected module cannot import its package root, the failure SHALL carry: the `__file__` value that was injected, whether the plugin root is on a mount the Blender process can see (shared / not shared / undetermined), and a fix that points at the install location or the Blender executable configuration. It MUST NOT be reported as a Blender installation problem.

#### Scenario: Plugin installed on a mount Windows cannot see

- **WHEN** the injected facade fails because the plugin root lives on a mount the Windows Blender cannot open
- **THEN** the error names that root, reports the mount as not shared, and suggests moving the install to a shared location

#### Scenario: Ordinary import failure keeps its message

- **WHEN** the injected module fails for any other reason
- **THEN** the existing error text and stage are preserved, with the injected `__file__` appended to the message
