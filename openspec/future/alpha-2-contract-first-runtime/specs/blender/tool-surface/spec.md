# Spec Delta

## ADDED Requirements

### Requirement: Tool parameters are declared schemas

Each of the six model tools SHALL declare its input as an explicit typed schema: every parameter has a type, every enum is generated from the op and command declarations, and an unknown parameter or action MUST be rejected before any backend call. A free-form `Record<string, unknown>` or `ANY_SCHEMA` input MUST NOT remain.

#### Scenario: An unknown action is submitted

- **WHEN** a caller passes an action absent from the generated enum
- **THEN** the call fails validation before any HTTP request, naming the action and the accepted values

#### Scenario: A parameter is added without a schema

- **WHEN** a tool accepts a parameter that its declared schema does not contain
- **THEN** the tool-surface check fails and names the tool and the parameter

### Requirement: Tool results are validated against a declared schema

Each tool SHALL declare its success output schema, and the host MUST validate the result against it, failing with a contract error rather than passing an undeclared shape. Failures MUST render through one Failure card carrying the same fields as the wire result. `ANY_SCHEMA` and free-form output MUST NOT remain.

#### Scenario: A result violates the declared schema

- **WHEN** a backend returns a success payload that does not match the tool's output schema
- **THEN** the tool fails with a contract error naming the field, instead of silently passing the payload

#### Scenario: A failure is rendered

- **WHEN** a tool call fails at any stage
- **THEN** the presented card carries code, stage, message, root_cause, fix, fallback and evidence from the same failure object the wire returned
