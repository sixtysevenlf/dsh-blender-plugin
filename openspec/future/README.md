# Future changes (not active)

This directory holds change proposals that depend on a later release and are intentionally parked.
They are excluded from `openspec list`; move one back to `openspec/changes/` (or re-scaffold it) when work starts.

- `alpha-2c-execution`, `alpha-2d-blender`, `alpha-2e-host-release`: proposal-only, parked 2026-11-15. They are the serial changes after the archived `alpha-2a-foundation`; `alpha-2b-runtime` was activated into `openspec/changes/` on 2026-11-18, activate the rest one at a time in that order. See `docs/planning/refactor-roadmap.md`.
- `alpha-2-contract-first-runtime`: superseded 2026-11-15 by the five-change split; historical design only, not an active change. Its useful decisions are folded into the A-E proposals and ADRs.
- `single-source-contracts-and-one-gate`: superseded 2026-11-15 by the alpha 2 architecture change (0/40). Its P0 `kit.api` bug and contract/gate direction are retained in the new plan; this copy is historical.
- `asset-library-v1`: parked 2026-11-15. It was designed against the alpha 1 `runtime/py` + `dsh_*_api`/`ensure*` surface; re-plan it on the alpha 2 module and contract model before moving it back.
- `selection-event`: proposal-only; depends on gateway-topology-3-1 and asset-library-v1; parked 2026-11-13.
- `vision-motion-analysis` was merged into `changes/blender-vision-opencv` on 2026-11-11.