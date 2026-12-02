# ADR-0008: Host supervisor and gateway client

## Status

Accepted.

## Context

The host started the Gateway from eleven ensureBackend call sites, carried three HTTP primitives, parsed six envelope shapes, and kept process lifecycle state in module globals. Two tools could disagree about whether the Gateway was running or paused.

## Decision

src/supervisor.ts is the only Gateway process lifecycle owner: spawn, health, ownership and GATEWAY_IN_USE, reconnect, and exit cleanup. src/gateway-client/ is the only HTTP client and owns single requests, NDJSON streams, lease holder headers, Result decoding, and timeout or abort. src/tools/<name>/{schema,execute,present}.ts separates validation, client calls, and model-facing rendering. The web and TUI surfaces share a core text and state model, and the DNN feature has one owner for config, probing, downloads, and UI state.

## Consequences

One process owner and one client make backend state observable in one place. Tools cannot invent their own retry or error parsing, and the same Result and failure shape reaches every surface. The cost is a central supervisor that must model ownership and reconnect carefully.

## Alternatives

Keeping src/host/http.ts as a thin wrapper was rejected. It is already one of the three primitives, so the claim of a single client would be false.

## Implementation

Implementation owner: alpha-2e-host-release.
