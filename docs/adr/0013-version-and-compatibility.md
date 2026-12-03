# ADR-0013: Version and compatibility

## Status

Accepted.

## Context

Changing the addon import contract while keeping version 2.1.0 would make is-the-installed-addon-compatible unanswerable. A released 2.1.0 addon imports dsh_runtime, which no longer exists after the Blender layout move.

## Decision

Plugin 3.1.0-alpha.1 becomes 3.1.0-alpha.2; protocol stays 13; addon 2.1.0 becomes 2.1.1 (internal refactor plus package rename; 25 registered and 26 wire commands and the protocol do not change). Host and addon must ship together. The 2.1.0 zip is kept only as a regression fixture. The host strict >=2.1.1 gate and the 2.1.0 rejection message are owned by alpha-2e-host-release; alpha-2a only establishes the 2.1.1 identity, fixture, and rebuilt zip. There is no dual-stack and no dsh_runtime shim.

## Consequences

Versions identify delivered code, and an incompatible addon fails with one structured upgrade message instead of an import traceback. The cost is a coordinated release and an unavoidable reinstall for 2.1.0 users.

## Alternatives

Keeping 2.1.0 loses identity and still breaks the import; using 2.2.0 is unnecessary because there is no protocol or command change; keeping a dsh_runtime shim creates two package names and two identities that can drift.

## Implementation

Implementation owner: alpha-2a-foundation (addon 2.1.1 identity and fixture); alpha-2e-host-release (plugin 3.1.0-alpha.2 and strict >=2.1.1 host gate).
