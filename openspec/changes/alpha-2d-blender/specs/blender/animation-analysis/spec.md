# Spec Delta

## ADDED Requirements

### Requirement: Animation behavior survives the address migration

The animation family SHALL keep the same three op names (`animation_report`, `animation_selftest`, `animation_help`), the same catalog metadata and the same numeric outputs after the Python address migration. Its runtime dependencies MUST resolve through the new `animation.motion` and `workflow.*` addresses; no consumer may keep a `core.motion` or `core.planner` address. Old addresses MUST fail with the migration message, not silently resolve.

#### Scenario: animation_report is unchanged

- **WHEN** the characterization scene is measured before and after the migration
- **THEN** the report has the same fields, units and values within the existing tolerance

#### Scenario: Catalog surface is unchanged

- **WHEN** `blender_op(op="catalog")` is read
- **THEN** the animation family still exposes the same three ops with the same descriptions and session requirement

#### Scenario: Old dependency address is rejected

- **WHEN** a route or preload still names `core.motion` or `core.planner`
- **THEN** the generator fails and names the replacement `animation.motion` or `workflow.plan`
