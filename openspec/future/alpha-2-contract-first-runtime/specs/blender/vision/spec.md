# Spec Delta

## ADDED Requirements

### Requirement: Vision admission is bounded and backpressure is explicit

Vision requests SHALL be admitted through a queue with a declared maximum. When the bound is reached, the request MUST fail with a retryable `vision_busy` failure carrying the limit, and MUST NOT write a partial frame to the worker. Writes to the worker's stdin MUST honor backpressure, and shutdown MUST drain or cancel in-flight requests and report a terminal outcome for each.

#### Scenario: The admission bound is reached

- **WHEN** the vision queue holds its declared maximum and another request arrives
- **THEN** the request fails with retryable `vision_busy` carrying the limit, and nothing is written to the worker

#### Scenario: The worker is not reading

- **WHEN** the worker's stdin reports backpressure
- **THEN** the request waits within its budget and then fails with a structured write/backpressure failure, without dropping bytes silently

#### Scenario: Shutdown with work in flight

- **WHEN** vision shuts down while requests are queued or executing
- **THEN** each receives a canceled or completed outcome, and no worker process is left running
