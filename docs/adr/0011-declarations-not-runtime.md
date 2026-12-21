# ADR-0011: Declarations do not enter runtime

## Status

Accepted.

## Context

Runtime code read contracts and documentation to discover declarations, and documentation duplicated counts by hand. Runtime behavior therefore changed when a declaration file changed, and docs could drift without a gate failure.

## Decision

Runtime, src, and blender code never import or read contracts. Published packages contain only generated projections. Count fragments are generated in place by `scripts/gen-docs.mjs` markers; there is no `docs/reference` directory. Hand-written top-level docs use generated fragments or explicit placeholders. ESLint boundary data is a data file consumed by the config; Python boundaries use the same data through an AST scan. The generator does not emit eslint config or pyproject.

## Consequences

Declaration changes cannot alter runtime behavior by accident, and published packages have a small, explicit surface. The cost is a generation step and a strict distinction between data and executable code.

## Alternatives

Generating the full eslint config and pyproject was rejected because it locks tool versions into the generator and makes upgrades fight generated output.

## Implementation

Implementation owner: alpha-2b-runtime.
