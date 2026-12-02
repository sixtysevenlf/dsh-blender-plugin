# ADR-0002: Contracts: source, derived, generated

## Status

Accepted.

## Context

Contracts need one direction of truth. Hand-maintained declarations, code-owned facts, and generated projections were mixed together, so a new op or route could require edits in several places with no way to tell which copy was authoritative.

## Decision

contracts/source/ holds human-maintained data (categories, messages, routes, error codes, limits, allowed edges). contracts/derived/ exports facts owned by code (Python ops and addresses, addon commands, counts). Generated projections land in each consumer unit generated/ directory. Runtime and packages consume projections, never contracts/.

## Consequences

One change adds a handler and, when needed, one declaration; generators produce the rest. Drift becomes a stale-generated-file failure instead of a silent mismatch, and published packages do not ship contracts/.

## Alternatives

A single hand-written contracts/ops.json was rejected: it moves duplication from six places to one and still requires two edits per op. Generating from runtime/catalog/data.ts was rejected because Python would keep a TypeScript-owned truth.

## Implementation

Implementation owner: alpha-2b-runtime.
