# Spec Delta

## MODIFIED Requirements

### Requirement: One Gateway belongs to one DSH host

Gateway SHALL have exactly one DSH host owner. A second host MUST NOT reuse it and MUST fail closed with `GATEWAY_IN_USE` (stage=config), naming owner/port/process when known. Same-host reload SHALL stop the old Gateway before starting its replacement; no coexist or orphan. An ownerless listener MUST NOT be adopted as current. Only a verified legacy orphan MAY be retired then replaced; otherwise fail closed without terminating it or spawning alongside it.

#### Scenario: Second host is rejected

- **WHEN** a DSH host starts while another DSH host already owns the configured Gateway
- **THEN** the new host fails with `GATEWAY_IN_USE` and does not route any call through the existing Gateway

#### Scenario: Same-host reload replaces the instance

- **WHEN** the plugin reloads inside the host that owns the Gateway
- **THEN** the old Gateway is stopped first, the new plugin instance starts a new Gateway, and the two never coexist

#### Scenario: Verified v3.0.6 orphan is retired before replacement

- **WHEN** a Windows upgrade finds an ownerless listener whose `/health` has only the legacy `backend.pid` shape, its OS listener PID matches, its executable basename is the current host executable, its normalized command line identifies this plugin's legacy `lib/runtime/server.js --port <port>`, its start identity is available, and its creator is absent or that PID now names a later process
- **THEN** the supervisor terminates only that process tree, observes it gone and the port released, starts a current Gateway, and reports `adopted=false` rather than adopting the old process

#### Scenario: A live legacy owner is not killed

- **WHEN** the unowned legacy listener still has its original parent process with a start time not later than the backend's
- **THEN** the supervisor returns `GATEWAY_IN_USE`, terminates nothing, starts no second listener, and names the live parent in evidence

#### Scenario: Health alone cannot authorize a kill

- **WHEN** the legacy PID is missing, is not the OS listener, or the listener is another script, port, or executable
- **THEN** no termination is attempted and the supervisor returns `GATEWAY_IN_USE` with bounded evidence

#### Scenario: Unknown process identity fails closed

- **WHEN** a start time, parent lookup, command line, or platform verifier is unavailable or cannot be parsed
- **THEN** the supervisor treats the occupant as unverified, does not terminate or spawn, and returns `GATEWAY_IN_USE`

#### Scenario: Unconfirmed retirement does not become readiness

- **WHEN** termination is denied or the exit and port release are not observed within the bounded wait
- **THEN** the supervisor starts no replacement, returns `GATEWAY_IN_USE`, and never reports the old process as adopted or ready
