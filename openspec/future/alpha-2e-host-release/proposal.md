# Proposal

> Status: parked proposal. Activate after alpha-2d-blender is archived; see docs/planning/refactor-roadmap.md.

## Why

alpha-2a-d make the Gateway and Blender sides explicit. The host still carries four products in one directory and the package ships development material:

- `src/` mixes the six model tools, a TUI (about 900 lines), the 3,578-line browser bundle `src/client/index.js`, the DNN feature (about 2,000 lines) and the DSH seam. Tool schemas are hand-written prose, `output.schema` is `ANY_SCHEMA` + `renderOne`, and the parameter schema and execute whitelist are two sources. `vTool` expands the DSH `DefineToolOptions<S,O>` and erases the output type, so the host cannot validate or render a typed failure.
- `ensureBackend` appears 11 times, the host has three HTTP primitives and six failure parsers, and `src/client/index.js` hardcodes `/host/*` paths that the Gateway also declares. The browser bundle cannot use import/export/top-level await and has no types.
- `package.json#files` ships `tests` and `docs`, the pack test asserts those directories must be present and uses an entry-count floor; `docs/architecture.md`, `tests/README.md` and the tool docs already drift. There is no release allowlist or clean-install smoke.
- alpha-2d leaves 2.1.1 accepted but not yet a released 3.1.0-alpha.2 package; the plugin version, migrations and packaging need one finishing change.

## What Changes

- **Host supervisor and client.** Add `src/supervisor.ts` as the only Gateway process lifecycle owner (spawn, health, ownership/GATEWAY_IN_USE, reconnect, exit cleanup) and `src/gateway-client/` as the only HTTP client (request, NDJSON stream, lease holder headers, Result decode, timeout/abort). Delete the 11 `ensureBackend` calls, the three HTTP primitives and the six envelope parsers.
- **Typed tools.** Split each tool into `schema.ts`, `execute.ts` and `present.ts`. The schema is explicit input/output types generated from `contracts/derived/ops.json` and `commands.json`; `execute` only validates, calls the client and maps Failure; `present` renders the model-visible success shape and Failure card. The DSH tool output schema is restored, so a wrong output shape fails at the host boundary. The host uses canonical `/job` ops `start`/`cancel`, drops `surface`, and no longer depends on the C `submit`/`kill` aliases.
- **One web surface.** Migrate `src/client/index.js` to `src/surfaces/web/*.ts`, keep the DSH web platform constraint (single file, no Node builtins), bundle with the existing esbuild/Vite toolchain, and share text/state selection with `src/surfaces/core` for the TUI. `/host/*` paths come from generated route constants, not literals.
- **DNN as a feature.** Move DNN state, probe, download and settings card into `src/features/dnn/`; one state owner, one download/probe implementation. Default-off behavior is unchanged.
- **Package and release.** Replace `package.json#files` with an allowlist: `lib`, `blender/python`, `runtime/vision/worker` (Python worker; `__pycache__` excluded), `runtime/vision/requirements.lock`, `blender/addon/dsh_blender_bridge.zip`, `vendor/win-hidden-desktop`, `skills`, root README/LICENSE/CHANGELOG/MIGRATIONS/cordis.patch.yml/config example. Remove `tests` and `docs` sources from the tarball. `lib/` contains compiled JavaScript only, so the Python worker and its lock are runtime assets; `npm pack --dry-run` and the clean-install smoke must assert both paths. Update package-content tests to assert the allowlist, not an entry-count floor. Add a clean-directory install smoke that loads the entry, client and generated assets.
- **Release finish.** Bump the plugin to `3.1.0-alpha.2`, update CHANGELOG/MIGRATIONS and both language docs, regenerate `docs/reference/`, and run the full gate plus the real-Blender e2e rows (headless and GUI). Delete the old host HTTP/backend files, the old browser bundle and the duplicated availability/route/command constants after their replacements are in use; delete their tests in the same change. Delete the C-owned legacy job importer and `.legacy-import-v1` marker, the legacy `queue.json` v1 importer and `.legacy-queue-v1` marker, and the C input aliases `submit`/`kill` after the host tools use `start`/`cancel`; update the `/job` contract tests. The final gate requires `tests/expected-fail.json` to be empty, then deletes the file and its exemption code, and fails if any C transitional job artifact remains. Enforce the strict `>=2.1.1` host gate and reject the 2.1.0 artifact with the upgrade-required failure.
- **Docs and ADR cleanup.** Update ADR statuses for D1-D15, point the architecture doc at the final tree, and delete stale `py/`/`extension/`/`tools/win-hidden-desktop` references that A-D intentionally left in historical sections.

## Dependencies

Depends on `alpha-2a-foundation`, `alpha-2b-runtime`, `alpha-2c-execution` and `alpha-2d-blender`. This is the only change that bumps the published plugin version and rewrites package contents; do not start it until the 2.1.1 addon, one gate and the generated contract layer are all in place.

## Capabilities

### New Capabilities

- `repo-packaging`: one package allowlist, no test/doc sources in the tarball, generated assets declared, clean-install smoke and versioned release contents.

### Modified Capabilities

- `blender/tool-surface`: typed input/output schemas, generated action/op enums, one Failure rendering path and one host HTTP client.
- `blender/gateway`: the host supervisor owns Gateway lifecycle; the host client is the only HTTP surface.
- `blender/plugin-home`: plugin settings, home layout and generated reference docs follow the final package layout.
- `blender/agent-presence-ui`: the browser surface is TypeScript modules bundled to one file, sharing text/state with the TUI.

## Impact

- **Code:** `src/supervisor.ts`, `src/gateway-client/*`, `src/tools/*/{schema,execute,present}.ts`, `src/surfaces/{web,core}`, `src/features/dnn/*`, `runtime/services/jobs/*` (legacy importer only), `runtime/http/routes/job.ts` (input aliases only), generated action/output schemas, `scripts/build-client.mjs`, `package.json`, tests, docs, CHANGELOG/MIGRATIONS.
- **Behavior:** six tool names, 36/239 ops, 29 routes, 25/26 commands and protocol 13 unchanged; tool output validation becomes stricter, Failure cards become one shape, DNN packaging unchanged by default. Plugin version becomes 3.1.0-alpha.2; addon stays 2.1.1.
- **Risk:** the web bundle is the highest-risk frontend change; keep the old bundle until the new one passes a real DSH Web load and one e2e, then delete it. Package allowlist changes can break installation; the clean-install smoke and `npm pack --dry-run` are blocking.
- **Out of scope:** new user capabilities, new MCP/Blender integrations, 4.0, or changes to Gateway product semantics.