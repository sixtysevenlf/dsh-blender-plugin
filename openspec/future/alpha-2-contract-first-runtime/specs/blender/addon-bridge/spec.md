# Spec Delta

## Purpose

Give the Blender addon -- the half of the product that runs inside Blender -- explicit layers, bounded queues, one settings store, one validated command envelope and a first-class presence channel, so transport, session state and command behavior can be tested without Blender and cannot corrupt each other.

## ADDED Requirements

### Requirement: Bridge layers have explicit dependencies

The addon SHALL be layered as connection (transport and framing, no `bpy`) -> session (command queue, settings store, main-thread dispatcher) -> dispatch (lookup, validation, envelope) -> commands (behavior with an explicit context) -> ui. Commands MUST NOT call another command's private helpers, and the UI MUST read session state rather than transport objects or module globals.

#### Scenario: Connection imports without Blender

- **WHEN** the connection layer is imported in a test process where `bpy` is stubbed out
- **THEN** it imports, binds no Blender API, and its socket and framing tests run

#### Scenario: A command reaches into another command

- **WHEN** a command module calls a private helper owned by a different command module
- **THEN** the addon boundary check fails and names both modules

### Requirement: The command queue is bounded and reports backpressure

The command queue SHALL have a declared maximum taken from the budget declaration. When the queue is full, the addon MUST reject new work with a retryable `busy` failure carrying the limit, and MUST NOT drop queued or in-flight commands silently. `stop()` MUST give every queued and in-flight command a terminal outcome.

#### Scenario: The queue is full

- **WHEN** the queue holds its maximum number of commands and another arrives
- **THEN** the addon responds with a retryable `busy` failure carrying the limit, and the new command is not executed

#### Scenario: The addon stops with work pending

- **WHEN** `stop()` runs while commands are queued or executing
- **THEN** each command receives a terminal success, failure or canceled outcome, and none is silently discarded

### Requirement: Settings updates are atomic and never abort the command loop

All session settings SHALL live in one store guarded by one lock, applied and read as immutable snapshots keyed by `(epoch, revision)`. An update MUST NOT mutate a container while the command loop iterates it, and unknown keys MUST be ignored and reported. A concurrent update and `stop()` MUST NOT raise.

#### Scenario: An update arrives while the loop drains

- **WHEN** a settings update arrives while the command loop is executing a command
- **THEN** the running command keeps its snapshot, the next command sees the new revision, and the acknowledgement reports the applied values

#### Scenario: Unknown key is ignored

- **WHEN** the host sends a session key the addon does not implement
- **THEN** the connection succeeds, the key appears in `ignored`, and no command fails

#### Scenario: Update and stop race

- **WHEN** a settings update and `stop()` run concurrently
- **THEN** neither raises, and the store ends in a consistent closed or applied state

### Requirement: Commands are validated against their declaration

Each command's parameters SHALL be declared (name, type, required, bounds) and checked before the handler runs. An unknown parameter or a missing required parameter MUST fail with a structured validation error and MUST NOT reach the handler; parameters from the previous patch's wire contract are accepted for compatibility. At startup, every declaration MUST bind to a real handler whose signature matches it.

#### Scenario: Unknown parameter is rejected

- **WHEN** a caller sends a parameter absent from the command declaration
- **THEN** the addon returns `invalid_params` naming the parameter, and the handler is not called

#### Scenario: Declaration and handler disagree

- **WHEN** a command declaration and the bound handler's signature do not match
- **THEN** the addon refuses to start and names both

### Requirement: Bridge failures use one envelope

A bridge response SHALL be either `{status: "success", result}` or `{status: "error", error: Failure}`, where `Failure` carries the shared `code`, `stage`, `message`, `root_cause`, `fix`, `fallback`, `retryable` and `evidence` fields, with `stage`, `fix` and `retryable` derived from `code`. The gateway MUST translate a legacy `{status: "error", message}` response into a declared code. Pause detection MUST use the code, never a localized message regex.

#### Scenario: A paused session rejects a command

- **WHEN** the session is paused and a mutating command arrives
- **THEN** the response carries the declared `ai_paused` code and its derived stage and fix

#### Scenario: A legacy addon response arrives

- **WHEN** an addon that only sends `{status: "error", message}` answers the gateway
- **THEN** the gateway maps it to a declared legacy code with stage and fix, and the caller never sees only a message

### Requirement: Presence is a first-class message

Agent presence SHALL be its own protocol message (`presence_update`) produced by one state owner in the session. Capturing a viewport MUST NOT change presence, and a presence update MUST NOT require a capture. The UI MUST read presence from the session state, not from a screenshot result.

#### Scenario: Presence is updated without a capture

- **WHEN** the host sends a presence update for an agent
- **THEN** the addon records it and the viewport overlay reflects it without a viewport capture

#### Scenario: A capture does not alter presence

- **WHEN** a viewport capture runs while an agent has presence
- **THEN** the capture returns a frame and the recorded presence is unchanged

### Requirement: Presence updates are capability-negotiated

The addon SHALL advertise `capabilities.presence_update` in its handshake. The gateway MUST send the `presence_update` message only to an addon that advertises it; otherwise it MUST use the legacy screenshot presence parameter and MUST NOT send the message. An addon that receives an unknown message MUST ignore it without failing the command loop.

#### Scenario: A capable addon receives presence messages

- **WHEN** the addon advertises `capabilities.presence_update` and the host updates an agent's presence
- **THEN** the gateway sends `presence_update` and no viewport capture is requested

#### Scenario: An old addon receives no new message

- **WHEN** the addon omits `capabilities.presence_update`
- **THEN** the gateway uses the legacy screenshot presence parameter and never sends `presence_update`

#### Scenario: A new addon ignores the legacy parameter

- **WHEN** a 2.1.1 addon receives a screenshot request carrying the legacy presence parameter
- **THEN** the capture succeeds, the legacy field is ignored, and the command loop keeps running

### Requirement: Addon versions are compatible within a protocol

The addon and gateway SHALL negotiate on `protocol`; an addon patch MUST NOT change it. For alpha.2 the Python runtime package is renamed, so the gateway MUST accept only addon 2.1.1 at protocol 13 and reject 2.1.0 with a structured reinstall failure; it MUST NOT enable a dual-stack compatibility mode. The gateway MUST report `addon_version` and `protocol` in the handshake and refuse a protocol mismatch with a structured upgrade failure.

#### Scenario: A 2.1.0 addon is rejected

- **WHEN** an addon at version 2.1.0 connects at protocol 13
- **THEN** the handshake fails with an upgrade-required failure naming the reinstall of 2.1.1, and no request is routed

#### Scenario: A 2.1.1 addon connects

- **WHEN** an addon at version 2.1.1 connects at protocol 13
- **THEN** the handshake succeeds and the reported addon version is 2.1.1

#### Scenario: A different protocol connects

- **WHEN** an addon announces a protocol other than 13
- **THEN** the gateway refuses the handshake with a structured upgrade failure naming both versions
