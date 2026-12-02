# Spec Delta

## ADDED Requirements

### Requirement: Failure codes are a closed declaration

Every failure returned by host, gateway, Python or addon SHALL carry a `code` from one closed declaration; `stage`, `fix` and `retryable` MUST be derived from that code, never inferred from message text. `message`, `root_cause` and `evidence` are supplied by the call site; `fallback` is selected by the capability from declared kinds, explicitly `unavailable` when none is safe. An unknown code MUST fail construction, and one code MUST derive the same stage, fix and retryable in every layer.

#### Scenario: An unknown code is constructed

- **WHEN** a handler returns a failure whose code is absent from the declaration
- **THEN** construction fails in development and the gate names the value and the handler

#### Scenario: A legacy message-only failure arrives

- **WHEN** an addon or old client returns a failure with only a message and no code
- **THEN** the gateway maps it to a declared legacy code with derived stage, fix and retryable plus an explicit fallback, and the caller never receives an undeclared shape

#### Scenario: The same code crosses layers

- **WHEN** the same failure is produced in Python and surfaced by a host tool
- **THEN** its stage, fix and retryable values are identical in every layer, and the fallback kind is identical when both layers share the capability
