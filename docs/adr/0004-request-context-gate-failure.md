# ADR-0004: RequestContext, declarative gate, one Failure

## Status

Accepted.

## Context

Handlers read ambient global state and each route hand-wrote lease and pause checks. A missing check failed open, and failure classification depended on matching message text, so a new route could silently bypass policy.

## Decision

Middleware runs in a fixed order: context (caller, session, lease, deadline, signal), envelope (one Result), gate (route-declared none, read, session-read, write, or host-local), handler, metrics. A generated table assigns exactly one gate to every route. Failure has a closed code set and the fields code, stage, message, root_cause, fix, fallback, retryable, and evidence; stage, HTTP status, fix template, and retryable derive from code, while message, root_cause, and evidence come from the call site.

## Consequences

Gates cannot be forgotten because they are not handler code. TypeScript, Python, addon, and host share one code table, and clients receive the same failure shape from every layer. The cost is a strict envelope and a generated route table that must be refreshed.

## Alternatives

Keeping per-route leaseGate calls and the fifteen-level compatibility chain in normalizeAvailability was rejected. A new route could still omit its gate, and classification would still depend on prose.

## Implementation

Implementation owner: alpha-2b-runtime.
