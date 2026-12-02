# ADR-0009: Build with project references

## Status

Accepted.

## Context

The build hand-ordered runtime, host, and client. Source files imported built lib output through a runtime-bridge, so typecheck, tests, and the published artifact could disagree about which copy was running.

## Decision

shared, runtime, and src are composite TypeScript projects. tsc -b tsconfig.build.json determines order, and lib is written only by the build. Source code imports shared source or #shared, never lib. scripts/build.mjs exposes one build entry, and tests resolve source directly through Vitest.

## Consequences

Build order is compiler-owned, and source, tests, and package all execute the same semantics. The cost is a slower cold build and a stricter tsconfig layout; generated route and schema files must be staged before the build diff check.

## Alternatives

Keeping runtime-bridge and the handwritten build order was rejected. Source depending on build output pollutes typecheck, tests, and publishing at the same time.

## Implementation

Implementation owner: alpha-2a-foundation.
