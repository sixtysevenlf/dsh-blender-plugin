# AGENTS.md — repository guide for AI assistants

> Loaded automatically by DSH, Claude Code, Cursor, and Codex. Read it before your first edit (~3 minutes).
> Humans: [README.md](README.md) (English) · [docs/zh/README.md](docs/zh/README.md) (Chinese).
> Contribution entry: [CONTRIBUTING.md](CONTRIBUTING.md) · [docs/zh/CONTRIBUTING.md](docs/zh/CONTRIBUTING.md).

This repository is the **DSH × Blender plugin** (v3.1.0-alpha.2): a DeepSeek Harness plugin that drives a live
Blender session over a loopback TCP bridge. Model surface: **6 tools** (`blender_session` / `blender_op` / `blender_py` / `blender_see` / `blender_run` / `blender_inspect`); planning surface:
**37 families / 246 ops**; Blender addon **v2.2.0 / protocol 13** (Blender extension install); Gateway `127.0.0.1:29877`, addon dials the Gateway (no inbound port). Historical note: the retired defaults 39877/9877 appear only in historical records. Ports, config keys, and paths are facts of [docs/配置参考.md](docs/配置参考.md) — never invent them.

<!-- dsh:counts:model:start -->
6 tools · 37 families · 246 ops
<!-- dsh:counts:model:end -->
<!-- dsh:counts:addon:start -->
25 commands · 26 wire · protocol 13
<!-- dsh:counts:addon:end -->
<!-- dsh:counts:version:start -->
plugin 3.1.0-alpha.2 · addon 2.2.0
<!-- dsh:counts:version:end -->

## 1. Commands (single source)

Every other document links here instead of repeating commands.

| Task                                           | Command                                                                                                                     |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Full gate / format check                       | `npm run gate` (exit 0/1/3; `--list`; `--only id[,id]`) / `npm run format:check`                                            |
| Install dependencies                           | `npm run setup:dev` (npm ci + fake-bpy stubs + venv; bare `npm ci --legacy-peer-deps` is the CI minimal path)               |
| Build `shared/` + `runtime/` + `src/` → `lib/` | `npm run build` (optional `DSH_CHECKOUT` links DSH host packages)                                                           |
| Build / verify the addon extension             | `npm run build:extension` / `npm run check:extension`                                                                       |
| Typecheck                                      | `npm run typecheck`; addon typed-core `npm run typecheck:extension`                                                         |
| Unit tests                                     | `npm run test:unit`; addon unit `npm run test:extension-unit`                                                               |
| Integration tests                              | `npm run test:integration`                                                                                                  |
| Contract tests                                 | `npm run test:contract`                                                                                                     |
| Full suite (Vitest + pytest)                   | `npm test`                                                                                                                  |
| Python tests only                              | `npm run test:python` with `PYTHON=/path/to/venv/python`                                                                    |
| Python static gate                             | `npm run check:python-static` (ruff + scope admission + pure-logic pyright; no allowlist)                                   |
| Python import boundaries                       | `npm run check:python-imports` (import-linter; contracts in `pyproject.toml`)                                               |
| Package contents check                         | `npm pack --dry-run`                                                                                                        |
| Refresh counts after catalog edits             | `node scripts/sync_counts.mjs` then update `tests/fixtures/capability.lock.json` ([tests/MIGRATION.md](tests/MIGRATION.md)) |

Addon typing: install `requirements-typecheck.txt` (fake-bpy stubs + NumPy for legacy imports; type-only; behavior is real-Blender E2E). Addon IDE: root `pyrightconfig.json` = whole-addon editor config; it ignores legacy `tests/e2e/blender/native` and `blender/python/dsh_blender_runtime` diagnostics. `pyrightconfig.extension.json` = typed-core gate; `pyrightconfig.python.json` = pure-logic runtime scope; `pyproject.toml` = pytest/Ruff/import-linter configuration.

Node `^24.22.3 || >=26.13.1` (24.22.3+ on the 24.x line, or 26.13.1+; aligned with upstream DSH) is the supported range; CI runs on Node 24. Python tests need a venv with `pytest`, selected through `PYTHON` (`PYTHONIOENCODING=utf-8`, `PYTHONUTF8=1` on Windows); layers and fixtures: [tests/README.md](tests/README.md).

## 2. Architecture map

Flow: DSH host → `src/` tools → backend HTTP → engine dispatch → Blender addon → bpy.

| Layer            | Path                                                                                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host entry       | `src/index.ts` — entry-only; re-exports the plugin API and frame cache                                                                                                                                                             |
| Host modules     | `src/plugin.ts`, `src/tools/*` (one file per tool), `src/plan/*`, `src/host/*`, `src/ui/*`, `src/contracts/*`, `src/tui/*`, `src/plugin-lifecycle.ts`, `src/plugin-surfaces.ts`                                                    |
| Backend HTTP     | `runtime/http/*` — routes, lease, host views                                                                                                                                                                                       |
| Backend engine   | `runtime/core/*` (dispatch, kernel, scripts), `runtime/execution/*` (headless, jobs, workers), `runtime/transport/*`                                                                                                               |
| Backend language | `runtime/**/*.ts` compiled to `lib/runtime/**/*.js`; `lib/` is never committed                                                                                                                                                     |
| Python domains   | `blender/python/dsh_blender_runtime/{kernel,workflow,geometry,assembly,render,export,animation}` (generated registry `blender/python/dsh_blender_runtime/generated/registry.py`; no flat `runtime/*.py` after the v3 domain split) |
| Native helper    | `native/win-hidden-desktop/` — C++17 helper for Windows virtual-gui; `npm run build:win-helper` writes `native/win-hidden-desktop/out/` (gitignored), and releases stage the binary under `vendor/win-hidden-desktop/`             |
| Blender addon    | `blender/addon/dsh_blender_bridge/` package and the committed `blender/addon/dsh_blender_bridge.zip`                                                                                                                               |
| Built output     | `lib/` built by `prepack`; source maps carry inline sources                                                                                                                                                                        |

## 3. Hard rules

- **Installed means verified.** GUI: `doctor` returns `kind=ok`; headless: `blender_run(kind="headless")` submit + `wait`/`collect` returns outputs. Never report success otherwise.
- **Install, config, and troubleshooting facts** live in [docs/操作教程.md](docs/操作教程.md) and [docs/配置参考.md](docs/配置参考.md); read them before advising.
- **Only the bundled addon is supported** (`blender/addon/dsh_blender_bridge.zip`, v2.2.0 / protocol 13); MCP for Blender is unsupported since v2.3; migration is in [MIGRATIONS.md](MIGRATIONS.md).
- **Tool and op names come from the catalog**: `blender_op(op="catalog")`; fix from `did_you_mean`.
- **Not installed / not covered**: landmark and face (no cv2 or MediaPipe), OCR, DXF, Open3D / manifold3d / glTF-Validator. Never document them as supported.
- **GUI first, headless jobs.** Work over one minute goes to `blender_run(action="submit", kind=render|headless)`; poll by job id — a client timeout is not a failed job.
- **Verdicts are three-state** (`pass` / `fail` / `degraded`); `degraded` is not a pass; delivery gates use `gate_preflight` / `gate_checkpoint` / `gate_deliver` and `deliver_export(require_gate=true)`.
- **Migrate in slices** ([architecture](docs/architecture.md)): one module or boundary per change,
  no behavior change while moving code, and the old file is deleted in the same change.
- **Boundaries are explicit.** Every tracked `.py` must live under a declared ruff root (`blender/python/dsh_blender_runtime`, `tests`, `blender/addon/dsh_blender_bridge`, `scripts`, `docs/examples`) and respect the declared import-linter contracts; every `src` / `runtime` directory and root-file category is registered in `eslint.config.mjs`. New scope or a cross-element import updates the declaration, never a per-file waiver.
- **Workspace hygiene.** Test artifacts go under `temp/test-artifacts` (gitignored, created on
  demand, cleaned automatically) and must not be left at the repository root. Do not redirect the
  product's own OS-temp/home behavior in tests. `local-workspace/` is disposable agent scratch; fix
  generators rather than hiding junk in `.gitignore`.
- **No new rule files.** A lesson learned goes into this file or the architecture guide.
- **Modeling kernel boundary.** All Blender modeling writes go through the modeling kernel under
  `blender/python/dsh_blender_runtime/modeling/` with stable resource refs, dependency revisions,
  WritePlan, coordination and scoped checkpoints; operators only discover, validate, dispatch and
  normalize versioned receipts and never reimplement geometry. `blender_py` stays an explicit
  exclusive escape hatch with an external-change fence. Guidance is read on demand as native Skills;
  the completion right for knowledge content belongs to the developer, never the agent.
- **Modeling flags and generation surface.** Feature opt-ins live only in `src/modeling/rollout.ts`
  lazy selectors (default off; DSH Web and DSH Desktop judged separately). `contracts/source/modeling.json`
  is the single declaration source; generated projections are updated only by the integration owner
  via `node scripts/gen.mjs` — never hand-edit generated files, never add per-file waivers, and never
  present a declaration-only action (such as `modeling_box_create`) as registered.
- **Evidence vs delivery.** Evaluation observations and verdicts stay separate from task delivery
  state: `done` requires fresh evidence bound to the current acceptance version and resource
  revisions, and delivery gates fail closed. Real bpy semantics require the supported Blender 4.2 via
  `scripts/modeling-bpy-fixture.mjs`; fake bpy is never final proof, and a missing environment is
  reported as degraded/unverified, not pass.
- **Asset library (`asset_*`)**: six ops (`asset_save/list/get/import/selftest/help`) share `AssetRef` over `dsh/user/essentials/current_file` (36 assetable ID types verified on Blender 4.2.23; KEY/LIBRARY/WINDOWMANAGER excluded); managed root is `<profile home>/assets` via `settings.assets.root`/`DSH_ASSET_ROOT` (no host `assetLibraryDir`); saves only create new atomic files with filename sanitization, Essentials are locally importable, `asset_get` attaches max 1 temp PNG and cleans it, `asset_not_local` is addon-send-only, current_file session-read applies even with `dry_run`; see [docs/配置参考.md](docs/配置参考.md) §14.

## 4. Task routing

| Task                                     | Start here                                                                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Install, deploy, configure, troubleshoot | [docs/操作教程.md](docs/操作教程.md) → [docs/配置参考.md](docs/配置参考.md) → [MIGRATIONS.md](MIGRATIONS.md)                  |
| Use the plugin or model a scene          | [skills/blender-modeling/SKILL.md](skills/blender-modeling/SKILL.md) → [docs/操作教程.md](docs/操作教程.md)                   |
| Host side (`src/`)                       | [src/index.ts](src/index.ts) → [tests/README.md](tests/README.md) → [architecture](docs/architecture.md)                      |
| Backend (`runtime/`)                     | [runtime/engine.ts](runtime/engine.ts) · [runtime/gateway.ts](runtime/gateway.ts) → [tests/README.md](tests/README.md)        |
| Blender addon                            | [blender/addon/README.md](blender/addon/README.md) → [docs/宿主集成-接口契约-v2.3增补.md](docs/宿主集成-接口契约-v2.3增补.md) |
| Catalog, op, or route change             | section 1 count-sync commands → [tests/README.md](tests/README.md) contract tests                                             |
| Tests, CI, coverage                      | [tests/README.md](tests/README.md)                                                                                            |
| Architecture and invariants              | [docs/architecture.md](docs/architecture.md): read the relevant section first                                                 |
| Modeling workflow (`src/modeling/`, kernel) | [docs/modeling/architecture.md](docs/modeling/architecture.md) → [tests/README.md](tests/README.md)                        |

## 5. Definition of done

- Typecheck and the tests for the touched layer pass; contract counts stay 6 tools / 37 families /
  246 ops / 25 addon commands / 29 routes / protocol 13 unless the change declares a new count.
  The addon count is 25 **registered** commands; the transport-only `ping` makes 26 wire commands.
  The single truth is `blender/addon/dsh_blender_bridge/protocol/commands.py` (see architecture §5).
- Every spec MUST has a task and a verification that can fail; the plan review checks it.
- New behavior has a failing test first. No `skip`, no retry, and no relaxed assertion to hide a failure.
- Boundary declarations move with the code: Python scope/import-linter contracts and the ESLint element matrix are updated in the same change.
- Docs are updated in the same change, and both language versions stay in sync.
- No secrets, no build artifacts, no `node_modules` or venv; `lib/` is regenerated, never hand-edited.
- The pull request uses one of the templates in [.github/PULL_REQUEST_TEMPLATE/](.github/PULL_REQUEST_TEMPLATE/): `bug_fix.md`, `feature.md`, `docs_update.md`, or `refactor.md`.

## 6. Disclosure

Agent-authored work must be disclosed in two places; hiding it, or presenting it as human work, is a
review failure.

- **Commit**: add the trailer `AI-Assisted: <assistant> (<model>)`, for example
  `AI-Assisted: DeepSeek Harness (deepseek-flash)`. Keep an existing `Co-Authored-By:` trailer.
- **Pull request**: fill the disclosure section of the template with the assistant, the model, and
  which parts it wrote or reviewed. Write `none` when no agent was involved.

## 7. Facts and where they live

| Fact                                         | Source                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Install, upgrade, uninstall, troubleshooting | [README.md](README.md) · [docs/zh/README.md](docs/zh/README.md) · [docs/操作教程.md](docs/操作教程.md) |
| Install prompt for another AI assistant      | [docs/AI-安装提示词.md](docs/AI-安装提示词.md)                                                         |
| Config keys, ports, environment variables    | [docs/配置参考.md](docs/配置参考.md)                                                                   |
| Tool parameters, ops, families               | `blender_op(op="catalog")` · [docs/操作教程.md](docs/操作教程.md)                                      |
| Addon and host integration contract          | [docs/宿主集成-接口契约-v2.3增补.md](docs/宿主集成-接口契约-v2.3增补.md)                               |
| Architecture and constraints                 | [docs/architecture.md](docs/architecture.md)                                                           |
| Test layers and fixtures                     | [tests/README.md](tests/README.md)                                                                     |
| Version history and migrations               | [CHANGELOG.md](CHANGELOG.md) · [MIGRATIONS.md](MIGRATIONS.md)                                          |
