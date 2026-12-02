# Spec Delta

## MODIFIED Requirements

### Requirement: Job state machine is explicit

A job SHALL move through `queued`, `assigned`, `running`, and exactly one terminal state: `completed`, `failed`, or `canceled`. The store MUST enforce an exhaustive transition table (`queued -> assigned | canceled`, `assigned -> running | failed | canceled`, `running -> completed | failed | canceled`); terminal states MUST reject later writes. Every accepted transition MUST be appended to the job event log and observable through status.

#### Scenario: State advances in order
- **WHEN** a queued job acquires a slot
- **THEN** it moves to assigned and then running before a terminal state

#### Scenario: Terminal state is stable
- **WHEN** a completed or canceled job is queried again
- **THEN** its state, result, and finishedAt remain unchanged and no new execution starts

#### Scenario: Late terminal write is rejected
- **WHEN** a terminal job receives a promote or finish result after cancellation
- **THEN** the write is rejected without changing state and without appending a transition

### Requirement: Jobs can be controlled and collected

`run` SHALL support status, wait, collect, cancel, and list. Wait SHALL default to 120 seconds and MUST be capped at 600 seconds, returning a timeout result without killing the job. Cancel SHALL be idempotent, terminate only the target process tree, and resolve only after the job reaches `canceled` or `failed`; a `canceled` job MUST NOT be overwritten by a late promote or finish. Collect SHALL return logs and declared output artifacts.

#### Scenario: Wait times out without canceling
- **WHEN** a bounded wait expires on a running job
- **THEN** the response reports a wait timeout and the job remains running

#### Scenario: Cancel removes the process tree
- **WHEN** a running job is canceled
- **THEN** the job reaches canceled and no Blender process from that job remains

#### Scenario: Cancel resolves after the process tree is gone
- **WHEN** a running job is canceled
- **THEN** the call resolves only after the job is terminal and no Blender process from that job remains

#### Scenario: Cancel timeout does not fake a terminal state
- **WHEN** the process tree is still alive after the cancel watchdog
- **THEN** cancel reports a structured failure and the job remains running; no `canceled` or `failed` is written

#### Scenario: Late promote does not overwrite cancel
- **WHEN** cancel wins the race against a promote that is already in flight
- **THEN** the job stays canceled and the late promote result is discarded

#### Scenario: Completed job can be collected
- **WHEN** a job reaches completed
- **THEN** collect returns its exit result, logs, and output artifacts by jobId

## ADDED Requirements

### Requirement: One job store is the only source of job state

Every job id SHALL resolve through one JobStore for status, wait, collect, cancel, and list. The HTTP layer, the headless runner, and the ledger MUST NOT keep a second mutable job map or a second id namespace. Records written by the pre-change ledger SHALL be imported once at startup and remain queryable by their original id.

#### Scenario: Two submit paths share one record
- **WHEN** a job is submitted through the queue and another through headless-only execution
- **THEN** both ids resolve through the same status, collect, and cancel path

#### Scenario: Unknown id has one shape
- **WHEN** the store is asked for an id it never held
- **THEN** it returns one unknown-job shape rather than a different shape per backing map

#### Scenario: Legacy ledger rows are imported once
- **WHEN** the Gateway starts on a home that still has pre-change `home/jobs/index.jsonl` rows
- **THEN** those ids are readable through the store and the ledger file is not written again

#### Scenario: Synchronous headless is stored
- **WHEN** synchronous headless execution creates a run
- **THEN** it creates one `job-` record in the JobStore, writes no `runs` map entry, generates no new `run-` id, and resolves through the same status/collect path

### Requirement: Job retention and logs are bounded

The store SHALL bound retained jobs, per-job events, and captured stdout/stderr. Queued, assigned, and running jobs MUST NOT be evicted; when a bound is exceeded the oldest terminal job SHALL be evicted first. The same bounds MUST apply to the in-memory store and the persisted snapshot.

#### Scenario: Oldest terminal job is evicted
- **WHEN** the store exceeds its job bound
- **THEN** the oldest terminal job is removed and queued or running jobs remain

#### Scenario: Running job is never evicted
- **WHEN** the store is at its bound and a job is still running
- **THEN** that job remains queryable and collectable

#### Scenario: Logs stay within the cap
- **WHEN** a job emits more stdout or stderr than the declared cap
- **THEN** the stored and collected logs stay within the cap
