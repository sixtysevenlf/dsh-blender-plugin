# Spec Delta

## REMOVED Requirements

### Requirement: Injected module paths use the Blender-side form

**Reason**: Modules are no longer injected. The package root is announced once in the handshake and the tree is imported with Python's own machinery, so there is no synthetic `__file__` for the host to map and no per-module load for a second path rule to serve.

**Migration**: `K.dsh_*_api` callers use `K.api("<domain>.<module>")`; Python modules import each other; scripts that relied on the injected `__file__` import `dsh_runtime.py.<domain>.<module>` after the session handshake has installed the root.

### Requirement: A failed module injection names the path it tried

**Reason**: With injection gone there is no injection failure to attribute. The equivalent diagnosis lives in `K.api()` (unknown address names the address, the root and the file tried) and in the addon's `session_ack` (`root_unreadable`, `manifest_mismatch`), both of which report before the first capture rather than during it.

**Migration**: Read the `session_ack` failure code and its `fix` in `doctor`; an op that fails on a missing package now reports the address and root instead of an injected path.
