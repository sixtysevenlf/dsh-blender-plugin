# ADR-0015: Blender layout and package name

## Status

Accepted.

## Context

Blender-side code lived in top-level py and extension directories grouped by language, while runtime/vision/worker was a Gateway-spawned Python process that belonged with the Gateway. The package name dsh_runtime did not say which process owned it.

## Decision

Blender code lives under blender/: blender/python/dsh_blender_runtime (PY_ROOT and import name) and blender/addon/dsh_blender_bridge (extension package root). runtime/vision/worker stays under runtime. The rename is mechanical: modules.json keys, K.api addresses, 239 ops, 36 families, the addon internal package name, and the extension id do not change. PY_ROOT, settings_manifest.PACKAGE_DIR_NAME, settings_apply imports, pyproject import-linter, pyright config, check scripts, tests, docs, and the stale sys.path cleanup condition move in one atomic change.

## Consequences

Directories now answer which process owns the code, and old paths fail the blocking checker. The addon identity 2.1.1 matches the new import contract. The cost is a large atomic diff and a rebuilt zip that must ship with the host.

## Alternatives

Keeping py and extension and only renaming the package was rejected: directories would still be organized by language and the ambiguity with runtime/vision/worker would remain.

## Implementation

Implementation owner: alpha-2a-foundation.
