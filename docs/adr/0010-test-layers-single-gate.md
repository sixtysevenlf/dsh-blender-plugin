# ADR-0010: Test layers and one gate

## Status

Accepted.

## Context

CI YAML was the real gate. Local developers could not reproduce its step order, tests spawned check scripts that mirrored YAML, and unit tests read repository source so failures were classified by convention rather than by layer.

## Decision

Four layers have executable rules: unit imports modules and uses fakes or fixtures, contract consumes generated files or public exports, integration uses in-process createApp with fake adapters or an explicit built-artifact spawn, and e2e uses real Blender. scripts/gate.mjs declares every step (id, title, argv, layer, local or CI, runsOn, network, timeout, requires, needs, writes) and owns pass, fail, and blocked semantics. PR workflows only set up toolchains and call npm run gate; platform or Blender rows run through --only. Expected-fail entries carry owner and expiry and are regenerated only by the scanner.

## Consequences

One table is the single local and CI signal, and a missing gate step is reviewable. The cost is a gate table that must move with any new check, plus a baseline that must not become a permanent exemption.

## Alternatives

Keeping pr.yml as the source of truth was rejected. Local reproduction and step-order review were impossible.

## Implementation

Implementation owner: alpha-2a-foundation.
