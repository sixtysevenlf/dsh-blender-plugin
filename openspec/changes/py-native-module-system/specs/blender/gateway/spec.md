# Spec Delta

## MODIFIED Requirements

### Requirement: Addon handshake identifies an instance

On connect, the addon SHALL send a handshake containing `instanceId`, `kind`, `version`, `protocol`, `project`, and `capabilities`. Gateway SHALL reject a handshake with a missing field or an unsupported protocol version. The reply SHALL carry a `session` block, and the instance MUST NOT become routable until the addon acknowledges it; the gateway SHALL wait within a bounded timeout and record `ack_timeout` when the acknowledgement does not arrive.

#### Scenario: Valid handshake is registered

- **WHEN** an addon sends a complete handshake with protocol 13
- **THEN** Gateway registers the instance, sends the session block, and makes it routable once the acknowledgement arrives

#### Scenario: Protocol mismatch is rejected

- **WHEN** an addon sends protocol 12 or 11
- **THEN** Gateway rejects the connection with a structured protocol mismatch error naming the addon version that must be installed, and never routes requests to it

#### Scenario: Missing acknowledgement keeps the instance out of service

- **WHEN** an addon connects with the right protocol but never acknowledges the session block
- **THEN** the instance is not routable, the handshake error carries `ack_timeout`, and `doctor` shows the instance as connected-but-unusable
