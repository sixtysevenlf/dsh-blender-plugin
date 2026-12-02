# Spec Delta

## ADDED Requirements

### Requirement: Vision lifecycle has one owner

The Gateway entry SHALL construct the vision service exactly once and the App SHALL dispose it exactly once on stop, awaiting the result. Engine assembly and the HTTP stop path MUST NOT dispose it independently. A shutdown MUST resolve every in-flight vision request with a terminal failure rather than leaving it pending.

#### Scenario: Shutdown disposes once
- **WHEN** the App stops while a vision worker is running
- **THEN** the worker is terminated once, the dispose promise settles, and no second dispose is invoked

#### Scenario: In-flight request is terminal on shutdown
- **WHEN** a vision request is in flight and the App stops
- **THEN** the request resolves with a structured retryable failure instead of hanging

### Requirement: Vision admission is bounded

The service SHALL declare a maximum number of pending worker-backed requests. A request above the cap MUST fail before writing to the worker with a generated `vision_busy` failure: stage `vision`, retryable true, and a fix that asks the caller to retry after in-flight work drains. The pending map MUST NOT grow without bound.

#### Scenario: Cap rejects before spawn
- **WHEN** the pending cap is reached and another worker-backed request arrives
- **THEN** it returns `vision_busy` without starting a worker or writing to stdin

#### Scenario: Retry after drain succeeds
- **WHEN** an in-flight request completes and the caller retries
- **THEN** admission succeeds and the request reaches the worker

#### Scenario: Concurrent cold start respects the cap
- **WHEN** more than the cap of worker-backed requests arrive before a worker exists
- **THEN** each request reserves its admission slot before `ensureWorker`, only the admitted requests start the worker, and the excess returns `vision_busy`

### Requirement: The vision worker protocol has one declaration

The worker protocol version and the worker op set SHALL have one declaration. The TypeScript host and the Python worker MUST consume generated projections of that declaration; a hand-written second copy MUST NOT remain. A drift between the declaration and either side MUST fail a contract test.

#### Scenario: Version matches on both sides
- **WHEN** the generated TypeScript and Python projections are compared
- **THEN** both report the same protocol version and the same builtin/vision op sets

#### Scenario: Drift fails the gate
- **WHEN** one side changes an op without the shared declaration
- **THEN** the contract test or generator check fails before the runtime starts
