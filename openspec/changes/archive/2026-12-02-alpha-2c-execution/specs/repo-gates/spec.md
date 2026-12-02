# Spec Delta

## MODIFIED Requirements

### Requirement: Coverage config has no release tag

config/coverage-thresholds.json and config/coverage-baseline.json MUST NOT contain v2.6.2. After alpha-2c-execution re-measures the floors against the post-change tree, both files MUST NOT carry a change-owner marker; the measurement MUST be recorded in the policy text. Every function-budget allowlist entry MUST retain owner and reviewBy, and the checker MUST fail when the date passes.

#### Scenario: Tag is gone
- **WHEN** the repository is searched for v2.6.2
- **THEN** no maintained coverage config, workflow, or script contains it; config/coverage-move-manifest.json keeps it only as a historical generatedFrom value and its note says the baseline was re-measured against the prior release tag

#### Scenario: Temporary owner marker is cleared
- **WHEN** alpha-2c-execution archives
- **THEN** neither coverage config contains the alpha-2c-execution owner/expires pair, and the policy text records the new measurement date and tree
