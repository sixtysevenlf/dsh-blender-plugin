# ADR-0012: Migrate one boundary at a time

## Status

Accepted.

## Context

Previous refactors moved files by technical layer and deleted tests and code in one large step. A failure could not be attributed to a boundary, and characterization was removed before replacements existed.

## Decision

Each slice touches one boundary, keeps behavior neutral, deletes the old file in the same change, and ends with a green gate. Characterization and contract tests land before mirror tests are deleted. The alpha.2 sequence is M0-M8, and each slice is independently revertable.

## Consequences

Failures have one owner and one rollback unit. Review sees a boundary-sized diff, and a green gate means the same semantics before and after. The cost is more changes and deliberate sequencing.

## Alternatives

The original S1/S2 plan that deleted six hand-maintained surfaces while moving the composition root at once was rejected. It violates the repository rule and makes a failure impossible to localize.

## Implementation

Implementation owner: alpha-2a-foundation.
