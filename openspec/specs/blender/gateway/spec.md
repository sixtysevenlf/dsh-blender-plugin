# blender/gateway Specification

## Purpose

定义 Gateway 作为唯一服务端、addon 反向连接的连接契约，使多实例 Blender 能被稳定发现、路由和重连，并拒绝旧拓扑。

## Requirements

### Requirement: Gateway is the only server

Gateway SHALL be the only server in the 3.1 topology. Host and tools SHALL connect only to Gateway, and the addon SHALL initiate its control connection to Gateway. The addon MUST NOT create any inbound TCP listener; its process MUST own no listening socket.

#### Scenario: Addon starts without an inbound listener
- **WHEN** a Blender addon instance starts
- **THEN** it opens an outbound connection to Gateway and creates no local listener

#### Scenario: Addon process owns no listener
- **WHEN** an addon instance is connected to Gateway
- **THEN** the addon process owns no listening TCP socket, and the retired 3.0.x listener port is not part of the 3.1 contract

### Requirement: Gateway fails closed on port conflict

Gateway SHALL bind only its configured loopback port. If that port is already in use, Gateway MUST refuse to start, MUST NOT share the socket with the existing listener, and MUST report the port and the occupying process identity when it can be determined.

#### Scenario: Occupied port blocks startup
- **WHEN** another process already listens on the configured Gateway port
- **THEN** Gateway exits with a structured error naming the port and the occupying process and starts no listener

#### Scenario: Conflict is not reported as an addon failure
- **WHEN** Gateway cannot bind its port
- **THEN** the failure reports `stage=config` with the port and owner, and does not claim the addon is missing or unresponsive

### Requirement: One Gateway belongs to one DSH host

Gateway SHALL be owned by exactly one DSH host process. A second DSH host MUST NOT attach to, reuse, or share an existing Gateway; it MUST fail closed with `GATEWAY_IN_USE` (stage=config), naming the owning host, port, and process when known. A plugin reload within the same host SHALL stop the old Gateway before the new plugin instance starts a replacement; two Gateways MUST NOT coexist and no orphan Gateway may remain.

#### Scenario: Second host is rejected
- **WHEN** a DSH host starts while another DSH host already owns the configured Gateway
- **THEN** the new host fails with `GATEWAY_IN_USE` and does not route any call through the existing Gateway

#### Scenario: Same-host reload replaces the instance
- **WHEN** the plugin reloads inside the host that owns the Gateway
- **THEN** the old Gateway is stopped first, the new plugin instance starts a new Gateway, and the two never coexist

### Requirement: Addon handshake identifies an instance

On connect, the addon SHALL send `instanceId`, `kind`, `version`, `protocol`, `project`, and `capabilities`; Gateway SHALL reject a missing field or unsupported protocol. The reply carries a `settings` block, and the instance MUST NOT become routable until the addon acknowledges it within a bounded timeout. Immediate keys release it; `pending` keys are applied on Blender's main thread and acknowledged later without blocking routing.

#### Scenario: Valid handshake is registered

- **WHEN** an addon sends a complete handshake with protocol 13
- **THEN** Gateway registers the instance, sends the settings block, and makes it routable once the acknowledgement arrives

#### Scenario: Protocol mismatch is rejected

- **WHEN** an addon sends protocol 12 or 11
- **THEN** Gateway rejects the connection with a structured protocol mismatch error naming the addon version that must be installed, and never routes requests to it

#### Scenario: Missing acknowledgement keeps the instance out of service

- **WHEN** an addon connects with the right protocol but never acknowledges the settings block
- **THEN** the instance is not routable, the handshake error carries `ack_timeout`, and `doctor` shows the instance as connected-but-unusable

#### Scenario: Pending keys do not hold the instance back

- **WHEN** the acknowledgement reports `engine` and `capture` as `pending` and nothing as failed
- **THEN** the instance becomes routable, `doctor` shows those two keys as pending until the follow-up acknowledgement arrives, and a failed `runtime` key still keeps it out of service

### Requirement: Gateway routes by instance identity

Gateway SHALL route a request to the addon instance identified by `instanceId`. If multiple instances are connected, an operation without an explicit instance MUST fail with an ambiguity error instead of choosing one silently. Work execution, view capture, frame capture, and other operations bound to a user-gui session SHALL carry that session's instance identity from the host through the HTTP route and engine to the transport, so they do not become ambiguous while the session remains attached.

#### Scenario: Two instances are routed independently
- **WHEN** two addons with different instanceIds are connected
- **THEN** a request targeting one instance is delivered only to that instance

#### Scenario: Ambiguous target is rejected
- **WHEN** two instances are connected and an operation omits the instance
- **THEN** Gateway returns a structured ambiguity error listing the available instanceIds

#### Scenario: Session-bound operations use the session instance
- **WHEN** two instances are connected and a request is bound to a session attached to one of them
- **THEN** execution, view, and frame requests are delivered to that session's instance without an ambiguity error

#### Scenario: Missing session instance still fails closed
- **WHEN** a session-bound request has no resolvable instance and more than one instance is connected
- **THEN** Gateway returns a structured ambiguity error and does not guess

### Requirement: Reconnect replaces a stale connection

Gateway SHALL mark an instance offline when its control connection closes. A later handshake with the same `instanceId` MAY replace a stale registration after validation, and requests in flight on the old connection MUST fail rather than being silently replayed. A connection that is still answering heartbeats MUST NOT be replaced.

#### Scenario: A live instance is not taken over
- **WHEN** a second connection handshakes with the `instanceId` of a connection that is still answering heartbeats
- **THEN** the newcomer is closed with `instance_in_use`, the first connection keeps its epoch and routing, and no request is lost

#### Scenario: A browser page cannot upgrade
- **WHEN** a WebSocket upgrade to `/addon` carries an `Origin` that is not loopback or `dsh-app://app`
- **THEN** Gateway refuses the upgrade and no addon channel is created

#### Scenario: Addon reconnects after a network drop
- **WHEN** an addon loses its connection and reconnects with the same instanceId
- **THEN** Gateway restores routing to the new connection and does not duplicate the instance

#### Scenario: In-flight request is not replayed
- **WHEN** the connection drops while a request is in flight
- **THEN** the caller receives an error identifying the disconnected instance and the request is not executed twice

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

### Requirement: Injected runtime modules are tracked per instance

When Gateway injects a runtime module into an addon instance, it SHALL remember the injection for that instance only. A module already present in one instance MUST NOT cause injection to be skipped for another instance.

#### Scenario: Second instance receives its own injection
- **WHEN** a view module is injected into instance A and a view request targets instance B
- **THEN** Gateway injects the module into instance B before serving the request

#### Scenario: Repeat request does not re-inject
- **WHEN** two consecutive view requests target the same instance after a successful injection
- **THEN** the module is not injected a second time for that instance
