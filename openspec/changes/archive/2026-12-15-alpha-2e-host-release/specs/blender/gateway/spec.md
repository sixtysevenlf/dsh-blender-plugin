# Spec Delta

## MODIFIED Requirements

### Requirement: Legacy addons are rejected

Gateway SHALL reject legacy addons that use protocol 11 or the 9876 inbound model, SHALL reject a 2.0.0 addon (protocol 12), and SHALL reject a 2.1.0 addon (protocol 13) because the host requires addon >= 2.1.1. A protocol-13 addon below 2.1.1 MUST be rejected with the registered `unsupported_addon_version` failure; a protocol mismatch MUST use `unsupported_protocol`. The rejection MUST name 2.1.1 and MUST NOT fall back to an older topology or run a dual stack.

#### Scenario: Legacy addon cannot attach

- **WHEN** a 3.0.x addon or a 2.0.0 addon (protocol 12) attempts to connect
- **THEN** Gateway rejects it with an actionable upgrade message naming the version that must be installed, and does not fall back to the old topology

#### Scenario: Protocol 13 but old version is rejected

- **WHEN** a 2.1.0 addon (protocol 13) attempts to connect
- **THEN** Gateway rejects it with `unsupported_addon_version` and an upgrade-required message naming 2.1.1, and does not accept it merely because the protocol matches

#### Scenario: Minimum version is accepted

- **WHEN** a 2.1.1 addon (protocol 13) completes the handshake
- **THEN** Gateway accepts it and reports the negotiated addon version

#### Scenario: No dual stack on rejection

- **WHEN** an addon below 2.1.1 is rejected
- **THEN** Gateway keeps the connection closed and does not expose a compatibility route or a second handshake path

#### Scenario: malformed version is rejected

- **WHEN** a protocol-13 addon reports a missing, non-string, empty, whitespace-only, non-numeric, negative, prerelease or more-than-three-segment version
- **THEN** Gateway rejects it with `unsupported_addon_version` and an upgrade-required message naming 2.1.1, not `invalid_field`; the comparator fails closed instead of throwing
