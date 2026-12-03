# ADR-0003: Composition root

## Status

Accepted.

## Context

Construction and execution were mixed: modules read process.argv or env, created directories, probed ports, or started timers while being imported, and assemble-style patching let callers mutate a partially built runtime.

## Decision

runtime/app.ts exports createApp(deps: AppDeps): App; it only constructs objects and performs no I/O. runtime/main.ts is the only reader of process.argv or env and the only caller of probes and app.start(). AppDeps explicitly lists clock, logger, config, stores, and capabilities so tests can pass fakes. Configuration is split into parsing, schema, and probe modules, and probing is reachable only from main.

## Consequences

Importing a module is side-effect free and testable. Two applications can run in one process without shared globals. The cost is a larger dependency object and an explicit construction path for every entry point.

## Alternatives

Keeping the existing assemble function and adding types was rejected. Types only defer the mistake to runtime; the defect is allowing a second assembly phase after construction.

## Implementation

Implementation owner: alpha-2b-runtime.
