# ADR-0005: Jobs have one owner

## Status

Accepted.

## Context

Jobs were represented in a queue map, a headless map, a Blender-side ledger, and per-session bookkeeping. Cancel and promote raced, restart recovery had no explicit state machine, and a job id could mean different things in different layers.

## Decision

services/jobs owns the JobModel state machine (queued, assigned, running, completed, failed, canceled with an exhaustive transition table), a single-writer JobStore with atomic snapshots and an event log, a bounded JobQueue with capacity, priority, owner quota, and FIFO, and executors for render and headless. cancel() resolves to a terminal state and later promote or finish writes are rejected. ProcessSupervisor is the only spawn entry and owns preflight, timeout, log ring, process-tree termination, and launch error classification.

## Consequences

One job id is valid across the chain. Cancel and promote behavior is a table instead of an accident, and restart recovery has a defined source of truth. The cost is a store abstraction and one supervisor every executor must use.

## Alternatives

One Map shared by queue and headless without a state machine was rejected. It cannot answer cancel/promote races or recovery ordering.

## Implementation

Implementation owner: alpha-2c-execution.
