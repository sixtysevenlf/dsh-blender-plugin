# ADR-0007: Addon layers

## Status

Accepted.

## Context

The addon mixed connection, session state, command dispatch, bpy access, and UI in a few large shared objects. Three threads shared one self, settings had multiple owners, and command handlers called private methods across mixins.

## Decision

The addon is layered as connection (WebSocket, framing, backoff, send mutex, no bpy), session (bounded queue, settings store with epoch and revision, main-thread dispatcher), dispatch (lookup, generated parameter validation, Failure envelope, pause gate), commands (one module per family, handler(ctx, **params)), state (scene, pause, presence), and ui (read-only session views). All bpy access runs on the main thread. Protocol 13 stays; optional Failure and presence_update are additive.

## Consequences

Thread ownership and bpy access become structural instead of conventional. Commands can be tested with a context object, and settings have one lock and one snapshot. The cost is a dispatcher layer and generated command metadata.

## Alternatives

Keeping mixins plus the server class and only extracting settings was rejected: the shared mutable self and cross-mixin private calls are the structural defect, not file size.

## Implementation

Implementation owner: alpha-2d-blender.
