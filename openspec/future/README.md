# Future changes (not active)

This directory holds change proposals that depend on a later release and are intentionally parked.
They are excluded from `openspec list`; move one back to `openspec/changes/` (or re-scaffold it) when work starts.

`alpha-2e-host-release` was activated on 2026-12-09 and now lives under `openspec/changes/`; it is no longer a parked change.
- `alpha-2-contract-first-runtime`: superseded 2026-11-15 by the five-change split; historical design only, not an active change. Its useful decisions are folded into the A-E proposals and ADRs.
- `single-source-contracts-and-one-gate`: superseded 2026-11-15 by the alpha 2 architecture change (0/40). Its P0 `kit.api` bug and contract/gate direction are retained in the new plan; this copy is historical.
- `asset-library-v1`: parked 2026-11-15. It was designed against the alpha 1 `runtime/py` + `dsh_*_api`/`ensure*` surface; re-plan it on the alpha 2 module and contract model before moving it back.
- `selection-event`: proposal-only; depends on gateway-topology-3-1 and asset-library-v1; parked 2026-11-13.
- `gitignore-aware-gate-scans`: parked 2026-12-21. Root-cause follow-up so `check-plan-ids`/`check-ports` derive candidate files from git-visible paths instead of hand-maintained skip lists; `fix-tool-surface-contract-defects` only adds the minimal `temp` ignore entry.
- `canonical-python-api-call-generation`: parked 2026-12-21. Root-cause follow-up so TS-generated Python snippets call through one `K.api` call-generation seam and tests reject preload bare-name calls; `fix-tool-surface-contract-defects` only fixes the `shotsBlock` call and maps `DSH_SHOTS ok:false` to failure.
- `vision-motion-analysis` was merged into `changes/blender-vision-opencv` on 2026-11-11.
