# Spec Delta

## ADDED Requirements

### Requirement: Integration tests isolate their persistent home

Integration tests that construct a Gateway or write job state MUST use a unique temporary `DSH_BLENDER_HOME` for each test file. The environment MUST be set and the cached home resolution reset before the first `getHome()` call; the test MUST NOT read or write the real `~/.dsh/dsh-blender` queue or state. Cleanup MUST restore the previous environment and remove the temporary home.

#### Scenario: Parallel integration files do not share a queue
- **GIVEN** two integration test files each start a Gateway in parallel
- **WHEN** both files persist job state
- **THEN** each file writes under its own temporary home, and no worker renames the same `queue.json`

#### Scenario: A Gateway-only test is isolated
- **GIVEN** an integration test builds a Gateway without submitting a job
- **WHEN** it calls `ensureHomeLayout()` or constructs its `JobStore`
- **THEN** it uses a temporary home and does not read or create state under `~/.dsh/dsh-blender`

#### Scenario: A test file leaves no real-home state
- **GIVEN** an integration test file uses the isolation helper
- **WHEN** the file finishes
- **THEN** `DSH_BLENDER_HOME` is restored, the cached home is reset, and the temporary directory is removed