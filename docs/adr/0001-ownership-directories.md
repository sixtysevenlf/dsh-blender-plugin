# ADR-0001: Ownership directories

## Status

Accepted.

## Context

Code must be split by the process that owns it, not by a technical layer. Directories answer who owns what: the host owns the DSH seam and model-facing tools, the Gateway owns dispatch and state, the Python library owns geometry and render algorithms, and the addon owns the bpy main thread.

## Decision

Every cross-directory call goes through a declared seam. A new directory declares its owner and its allowed edges in the same change that creates it.

## Consequences

Ownership becomes reviewable: a misplaced module has one obvious home, and boundary lint rules can name the owner. Moving a module changes its directory, import path, and gate entry together.

## Alternatives

The rejected alternative was a core/domain/adapters split. It leaves core owning dispatch, config, errors, and transport at once, which is the old runtime/core tree with new names.

## Implementation

Implementation owner: alpha-2a-foundation (directory and build foundation); alpha-2b-runtime, alpha-2c-execution, alpha-2d-blender, alpha-2e-host-release (ownership migration).
