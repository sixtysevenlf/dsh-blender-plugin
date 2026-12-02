# Test fixtures

Immutable inputs shared by more than one test. Do not read state from a live
Blender/backend here; tests that need those belong in `tests/e2e/`.

- `capability.lock.json`: frozen 36 family / 239 op / 15 tool surface (copied from
  `tests/capability.lock.json` during the T1 skeleton; the legacy file is removed in T11).
- `plan_readonly.baseline.json`: frozen read-only op whitelist (same migration path).
- `config-characterization.json`: pre-migration CFG recorded on Windows; kept as-is.
- `config-characterization.linux.json`: pre-migration CFG captured from `bfdc66e`
  on `ubuntu-latest` (run `46790527370`, job `143151517309`, Node `v24.22.3`;
  baseline commit `8e57185` = `bfdc66e` + capture-only commits).
- `paths-characterization.json`: pre-migration path constants recorded on Windows;
  kept as-is.
- `paths-characterization.linux.json`: pre-migration path constants captured from
  `bfdc66e` on `ubuntu-latest` (run `46790527370`, job `143151517309`, Node
  `v24.22.3`; baseline commit `8e57185` = `bfdc66e` + capture-only commits).
