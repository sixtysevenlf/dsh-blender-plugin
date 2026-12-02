# Spec Delta

## ADDED Requirements

### Requirement: Every mutating agent request passes one declared gate

Every HTTP request that mutates state for an agent SHALL pass one gate middleware before its handler. Each route SHALL declare `none`, `read`, `session-read`, `write` or `host-local`; an undeclared gate MUST fail generation. Queue job control MUST use the same policy as other agent routes. Missing caller or session MUST fail closed, except the pre-session endpoints (`/health`, `/status`, `/doctor`, `/who`, `/lease`, `/release`, `/launch`).

#### Scenario: A mutating route omits its declaration

- **WHEN** a route can mutate state but declares no gate
- **THEN** route generation fails and names the route

#### Scenario: A caller is missing on a write

- **WHEN** a write request arrives without caller identity
- **THEN** the gate rejects it with a structured identity failure and no state changes

#### Scenario: Job control is gated

- **WHEN** a caller cancels or collects a job it does not own
- **THEN** the gate rejects it before the job store is touched, using the same policy as any other write

### Requirement: Host-local surfaces use a local gate, not agent identity

The browser and host surfaces under `/host/*` SHALL declare a `host-local` gate that enforces loopback access and an allowed `Origin` instead of an agent caller. A host-local route MUST NOT be reachable with an allowed Origin from a non-loopback address, and it MUST NOT grant agent write scope.

#### Scenario: A cross-origin host call is rejected

- **WHEN** a request to a `/host/*` route carries an `Origin` outside the allowed set
- **THEN** the gate rejects it and no scene or selection state changes

#### Scenario: The browser surface still works

- **WHEN** the DSH web client calls `/host/scene-items` from an allowed origin on loopback
- **THEN** the request passes the host-local gate without an agent caller

#### Scenario: A host-local route tries to write agent state

- **WHEN** a `/host/*` route attempts a mutation reserved for agent write gates
- **THEN** the gate rejects it and the route declaration fails review
