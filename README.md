# DSH × Blender

[简体中文](docs/zh/README.md)

DSH × Blender connects DeepSeek Harness to Blender so an agent can build, inspect, validate, and export 3D scenes in a real Blender session. The normal workflow is GUI-first: start Blender, connect the addon, and let the agent look, change, and verify. When no GUI is available, background headless jobs (`blender_run(kind="headless")`) still execute scripts and return rendered frames.

<!-- dsh:counts:model:start -->
6 tools · 37 families · 246 ops
<!-- dsh:counts:model:end -->
<!-- dsh:counts:addon:start -->
25 commands · 26 wire · protocol 13
<!-- dsh:counts:addon:end -->
<!-- dsh:counts:version:start -->
plugin 3.1.0-alpha.3 · addon 2.2.0
<!-- dsh:counts:version:end -->

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Tools](#tools)
- [Agent preset (`blender-all`)](#agent-preset-blender-all)
- [Modeling workflow (experimental, opt-in)](#modeling-workflow-experimental-opt-in)
- [Documentation](#documentation)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Support](#support)
- [License](#license)

## Features

- **GUI-first interactive modeling.** The agent works against the Blender session you are looking at. It can inspect the scene, run Python in a persistent kernel, take a viewport or custom-angle frame, and iterate one step at a time.
- **Headless jobs with visual feedback.** If Blender has no GUI, the agent submits a background headless job (`blender_run(kind="headless")`) and collects scripts, logs, and rendered frames from it. Live step-by-step interaction needs a GUI session; the job path exists so long or fresh-scene work still gets done.
- **Reference-image measurement.** Measure silhouettes, holes, symmetry, readable features, and scale from a reference image before modeling. If no scale is known, the tools return pixel units instead of inventing millimeters.
- **Parametric surfaces.** Build reproducible surface meshes from sections (loft), a profile swept along a rail, or a four-sided patch; run continuity, curvature, self-intersection, and thickness checks; then export GLB. The same spec yields the same `spec_hash` and vertices instead of hand-sculpted geometry.
- **Assembly audit and repair.** Validate an assembly manifest, classify clashes, hidden overlaps, contacts, gaps, floating parts, and contained parts, apply safe repairs, gate the result, and export GLB, FBX, or OBJ with a manifest and merge ledger.
- **Blockout and video-reference packs.** Build low-poly blockouts from declarative parts, render orthographic and perspective reference views, and produce a turntable MP4 for video models such as Seedance.
- **Visual acceptance and delivery gates.** Compare renders against references from the same camera, report defects with crops and measurements, run defect-injection evaluation, and block delivery when the gate is not pass.
- **Automation and long jobs.** `blender_run` submits render or headless work and returns a job id immediately; parameter searches and batch validation run inside the GUI session through `blender_op`. Neither occupies the GUI for the whole run.
- **Native selection.** Select objects or collections in Blender and send them into the current DSH draft.
- **Asset library and Asset Browser.** Six `asset_*` ops (`asset_save` / `asset_list` / `asset_get` / `asset_import` / `asset_selftest` / `asset_help`) use a uniform `AssetRef` `{source, library, id_type, name}` over four local sources (`dsh`, `user`, `essentials`, `current_file`; 36 assetable ID types verified on Blender 4.2.23, excluding non-linkable KEY/LIBRARY/WINDOWMANAGER). Saving only creates new files atomically (never overwrites), protects the current file, sanitizes Windows filenames, treats thumbnails as best-effort and returns a `temp_cleanup_failed` warning object without failing when temp unlink fails; Essentials are local and importable while `asset_not_local` applies only at the add-on send boundary. The Asset Browser sidebar adds a read-only `DSH Assets` panel that sends 1–20 selected local assets into the current DSH draft (`selection.kind=asset`). See [docs/配置参考.md](docs/配置参考.md) §14.
- **Works in dsh-TUI too.** In dsh-TUI, a Blender selection is attached to your next message as a context chip; the footer shows the Blender channel state (connected / AI paused / rendering / jobs); `@` mentions scene objects, materials, and collections; and `/blender status|doctor|jobs|presence` checks the channel or lists which agents observed Blender, without going through the model. Each part needs the matching dsh-TUI seam and stays off when the seam is missing.

## Quick start

**Before anything else: install the bundled addon first.** Use the addon shipped in this repository: **blender/addon/dsh_blender_bridge.zip**. It must be your only Blender-side _agent bridge_: do not install or run `MCP for Blender`, `blender_mcp`, or any other addon that serves Blender over its own socket. The 3.1 addon dials the Gateway and opens no inbound port, but a legacy MCP bridge still listens on 127.0.0.1:9876; two Blender-side agent bridges confuse the host. Unrelated addons (modeling, materials, rendering, asset libraries) are fine and are neither checked nor blocked. Install and enable this addon in Blender before the other steps. If the installation below does not work, first check that this exact addon is installed, enabled, and connected.

### Requirements

- DSH (DeepSeek Harness) installed and working.
- Node.js `^24.22.3 || >=26.13.1` (24.22.3+ on the 24.x line, or 26.13.1+) is needed only for source builds; installing from npm uses the runtime bundled with DSH. This matches upstream DSH's `engines.node`; CI runs on Node 24.
- Blender 4.2 LTS is the tested version. Blender 4.x may work; Blender 5.x is not yet validated. GUI mode requires the bundled addon (install it first); headless mode only needs the Blender executable.
- Addon compatibility: the bundled addon is the only required addon and the only supported agent bridge. Other addons do not conflict; an old `MCP for Blender` / `blender_mcp` is unsupported (it still listens on 127.0.0.1:9876) — disable it, no need to uninstall.
- Optional: a DSH source checkout when rebuilding the host side; otherwise the build links against this repository's installed dependencies.

### Option A: install from npm

> **Alpha 3 test build.** For a local test, use the supplied `dsh-blender-plugin-3.1.0-alpha.3.tgz` in an isolated profile and install its matching Blender Bridge `2.2.0`. The registry commands below apply once that version is published. The new modeling workflow remains opt-in.

This is the supported installation path. It does not require `git clone`, `npm ci`, or `npm run build`.

1. **Install the bundled addon first.** Download `dsh_blender_bridge.zip` from the [latest GitHub Release](https://github.com/sixtysevenlf/dsh-blender-plugin/releases/latest), then in Blender open `Edit > Preferences > Extensions > Install from Disk...`, select the zip, enable **DSH Blender Bridge**, open the `N` panel in the 3D view, and click **Connect**.

2. **Install the DSH plugin from npm.** Choose the path for your DSH host:

   - **DSH Web or DSH TUI:** install into the profile you actually run:

         dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.3

     Then restart DSH in step 3.

   - **DSH Desktop:** open the Plugins page and install the bundle `dsh-blender-plugin@3.1.0-alpha.3`. DSH Desktop applies the bundle from the Plugins page and does not need a DSH restart.

3. **Restart DSH (DSH Web and DSH TUI only).** If you installed from the DSH Desktop Plugins page, skip this step.

4. **Verify the installation.** The only acceptance criterion for the GUI route is `doctor` returning `kind` equal to `ok`:

        curl -sS http://127.0.0.1:29877/doctor

   GUI route: `curl -sS http://127.0.0.1:29877/health` and `/doctor`; `doctor.kind` must be `ok`.

   Headless-only route (no addon): `blender_run(action="submit", kind="headless", script="print('ok')")` followed by `wait`/`collect` must return the job and its outputs.

The addon remains the only supported Blender-side agent bridge. Disable any other Blender-side agent bridge (a legacy MCP bridge still serves port 9876); ordinary modeling, material, rendering, and asset addons are unaffected.

### Option B: ask an AI agent

Copy this prompt into an agent that can run commands:

    First install and enable the bundled addon dsh_blender_bridge.zip
    from the latest GitHub Release. If a bridge addon is already enabled
    (MCP for Blender / blender_mcp, or anything else serving Blender on
    ), disable it; do not uninstall the user's other addons and
    do not ask them to.
    Then install the DSH × Blender plugin from npm for my DSH profile:
    dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.3
    Read docs/AI-安装提示词.md first, follow it exactly,
    and finish with the acceptance check: doctor must return kind=ok for the
    GUI route, or a blender_run headless submit + wait must return outputs for the headless-only route.
    Do not skip the check and do not claim success without it.

Fetch the full install prompt locally:

    curl -fsSL https://raw.githubusercontent.com/sixtysevenlf/dsh-blender-plugin/main/docs/AI-安装提示词.md -o AI-安装提示词.md

Install the standalone modeling skill (only needed for hosts that do not load the plugin; DSH gets it bundled):

    curl -fsSL https://raw.githubusercontent.com/sixtysevenlf/dsh-blender-plugin/main/skills/blender-modeling/install.sh | bash

### Option C: build from source (developers)

1. **Install the bundled addon first.**

   Download **blender/addon/dsh_blender_bridge.zip** from the blender/addon/ folder of this repository. In Blender, open Edit > Preferences > Extensions > Install from Disk..., select that zip, enable DSH Blender Bridge, open the N panel in the 3D view, and click Connect. The addon dials the DSH Gateway at 127.0.0.1:29877 after Connect; it does not listen on a port. Replacing or upgrading the addon requires a Blender restart: there is no hot reload, and a 3.0.x addon keeps its old 9876 listener until Blender exits. If you previously installed the single-file `dsh_blender_bridge.py`, disable and remove it first: 3.1 installs only this Blender extension.

   Keep this addon as your only agent bridge. If `MCP for Blender` / `blender_mcp` (or any other Blender-side agent bridge) is enabled, turn it off — uninstalling is not required. Your other addons can stay. If the rest of the installation does not work, check this step first.

2. **Developer path:** clone the repository and build it. `lib/` is a build artifact and is not committed, so a fresh clone must build once before use. `npm run setup:dev` installs the npm and Python development dependencies (creating `.venv`); unless you are developing the plugin, use the npm install above.

        git clone https://github.com/sixtysevenlf/dsh-blender-plugin.git
        cd dsh-blender-plugin
        npm run setup:dev
        npm run build
        # Optional: DSH_CHECKOUT=/path/to/dsh-harness npm run build links DSH host packages

3. Add the package to your DSH profile as a bundle. Link the checkout into the profile, then add the dependency and bundle entry to the profile package.json.

        ln -s /absolute/path/to/dsh-blender-plugin <profile>/node_modules/dsh-blender-plugin

   Profile package.json:

        {
          "dependencies": {
            "dsh-blender-plugin": "link:/absolute/path/to/dsh-blender-plugin"
          },
          "dsh": {
            "profile": {
              "bundles": ["dsh-blender-plugin"]
            }
          }
        }

   Validate the profile and restart DSH:

        dsh --profile <profile> --dump-config

4. Verify the installation.

   GUI route:

        curl -sS http://127.0.0.1:29877/health
        curl -sS http://127.0.0.1:29877/doctor

   The only acceptance criterion for the GUI route is doctor returning kind equal to ok. If it does not, the plugin is not installed correctly.

   Blender and the Gateway are started by the host: open Blender yourself, enable the addon, and click Connect. There is no model-facing launch tool in 3.1.

   Headless-only route (no addon):

        blender_run(action="submit", kind="headless", script="print('ok')")
        blender_run(action="wait", id="<jobId>")

   A returned job whose outputs include the script log means the headless path is working. The doctor bpy round-trip is expected to be unreachable in this mode.

## Profiles, configuration, and port switching

Each DSH profile gets a private home (priority: `DSH_BLENDER_HOME` → host-injected `DSH_BLENDER_PROFILE_HOME` → `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` → legacy fallback). The shared root (`DSH_BLENDER_SHARED_HOME` → `$DSH_HOME/dsh-blender` → `~/.dsh/dsh-blender`) holds cross-profile runtime endpoint records and shared vision assets; overriding it does **not** move the profile home, profile lock, queue or jobs. A profile single-writer lock (`.dsh-blender-profile.lock`, failure `profile_in_use`) stops two live hosts from sharing one profile's queue/jobs/state.

- **Gateway port**: default **29877**. The DSH Web settings page (Settings → Blender, and the installed plugin row config) edits the current profile's port, confirms stopping active sessions (stopped sessions are **not** automatically restored), and hot-restarts the Gateway without reloading the plugin. Requests during a switch fail fast with `switch_in_progress` (HTTP 409); failed switches report `switch_failed` and restore the old Gateway/config where possible. The host's Gateway children exit with the host (no guard or orphan left behind).
- **Blender add-on discovery**: the add-on reads shared endpoint records (`host-<sha256(hostId)[:16]>.json`) from `DSH_BLENDER_SHARED_HOME` (or its `shared_home` preference), lists multiple hosts in the N-panel, and stores `bound_host_id`/`bound_port` or a manual `gateway_port`. `auto_follow` defaults off: bound-host port changes ask for Confirm/Reject unless enabled; explicit env/manual ports lock the endpoint.
- **Migration and vision**: profile mode migrates old user/shared config once into the profile home and writes `.dsh-blender-config-migration.json`; old port/listener keys are not migrated and old files are never modified. Shared vision assets live under `<shared root>/vision/` and are reused across profiles; the legacy `vision_detect`/`models.yml` path remains YOLOv5 only (`YOLOv5 only`, default `yolov5n` per profile), while general `vision_infer` supports `model.json` manifests for classification, embedding, object_detection, semantic_segmentation and face_detection with real evidence (see [docs/vision-models.md](docs/vision-models.md)). DNN has three parallel paths — default OpenCV CPU, optional managed ONNX Runtime (CPU/CUDA/DirectML, human-confirmed install only), and self-provided `vision.venv`/advanced `executionProfile` — and never downloads models or installs runtimes automatically. See [docs/配置参考.md](docs/配置参考.md) §2.2 and §6, [docs/vision-custom-backend.md](docs/vision-custom-backend.md), [docs/vision-runtimes.md](docs/vision-runtimes.md), and [MIGRATIONS.md](MIGRATIONS.md).
- **Asset library**: the managed DSH library root is `<profile home>/assets`, derived from the current profile private home and sent to the add-on as `settings.assets.root` (headless reads `DSH_ASSET_ROOT`); there is no host `assetLibraryDir` config key. A user-selected writable external Blender library owns saves made to it, while the Python saver only writes an explicit `SaveTarget` supplied through the `register_target_provider` seam. `asset_list` / `asset_get` / `asset_help` are session-free except `current_file` arguments, which require a read-only GUI session even with `dry_run`; `asset_save` / `asset_import` / `asset_selftest` require the write gate. `asset_get` attaches at most one temporary PNG and always best-effort cleans it up; lists never return pixels. See [docs/配置参考.md](docs/配置参考.md) §14 and [docs/操作教程.md](docs/操作教程.md) §13.

## Tools

The plugin exposes exactly 6 model-facing tools; all planning, audit, assembly, export, and evaluation operations live behind `blender_op` (37 families / 246 ops), so the surface stays small.

| Tool            | What it gives you                                                                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| blender_session | GUI session lifecycle and ownership: list/status/doctor, attach, claim/release, grant/revoke write scopes, pause state, presence, and `action=txn` snapshots/marks for rollback. Blender and the Gateway are host-managed. |
| blender_op      | The capability catalog (`op="catalog"`, 37 families / 246 ops) and the execution surface for modeling, audit, assembly, delivery, and evaluation; also `action=loop                                                        | opt                                                                                                                       | preset`. Executing ops needs a ready GUI session. |
| blender_py      | Runs Python in the attached GUI session with a persistent kernel; `see=true` returns a frame. GUI-only: there is no headless fallback.                                                                                     |
| blender_see     | GUI capture only: `viewpoint=viewport                                                                                                                                                                                      | camera                                                                                                                    | custom`, `mode=frame                              | sequence`, fixed aspect/size tiers. Camera animation and batch renders go to `blender_run(kind="render")`. |
| blender_run     | The only job entry point: `action=submit` with `kind=render                                                                                                                                                                | headless`returns a job id immediately;`status/wait/collect/cancel/list`manage it;`action=tune` covers render performance. |
| blender_inspect | Lists the addon's executable read-only commands and runs one with `command=` + `args=`; removed write commands return a `wrong_tool` hint.                                                                                 |

Old 3.0 tool names are no longer registered; the migration table is in [MIGRATIONS.md](MIGRATIONS.md) §0.3.

## Agent preset (`blender-all`)

The plugin bundle ships one DSH agent preset: id `blender-all`, display name **Blender 综合（建模 + 动画）** (Blender comprehensive: modeling + animation), order 40. It is a PTC session: the only directly callable tool is `run_code`; the six `blender_*` tools and the preset's general tools (the platform shell, file read/read_image/write/edit, glob/grep, background jobs, web search/fetch) are called through the generated `tools.*` SDK inside `run_code`.

- **Native composition:** `persona` (a one-sentence English prefix plus a concise English suffix aligned with DSH's built-in and Flash preset style), `tool-registry-ptc`, `tool-bash` (disabled on Windows) / `tool-pwsh` (disabled off Windows), `tool-jobs`, `tool-fs` (`applyPatch: false`), `tool-fs-search` (`sampleOverCapGlobResults: false`), `tool-web` (`fetch: true`), and the compaction group (`compaction-basic`, `command-compact`, `tool-result-pruner` with thresholds 8192 / 4096 / 1024).
- **No third-party filtering:** the preset declares no allow/deny/restrict rules for global tools and does not disable or rewrite other plugins' rows; tools registered by additional profile plugins stay visible in the SDK and callable from `run_code`.
- **Host support:** DSH 0.3.x only, verified on DSH Desktop 0.3.0-rc.3. Older DSH versions are unsupported and unverified.
- **Activation:** the preset ships in the bundle patch. Fully quit and restart DSH Desktop, or refresh the DSH Web page, for it to load; existing sessions keep their recorded preset, so create a new session to use `blender-all`.
- **Prompt budget (tokens, not characters):** the persona prefix + suffix is capped at 16,000 tokens (conservative estimate: 4,943 tokens). The prompt is a concise English version aligned with DSH's built-in and Flash presets; it keeps the minimal modeling/animation workflow skeleton and hard constraints, prioritizes DSH Blender plugin tools for Blender/3D work (bpy/Blender Python goes through `blender_py` or `blender_run(kind="headless")`, with shell/CLI only as a fallback for tasks the plugin tools do not cover), does not inline skill pitfalls or deep-experience lists, and does not restate auto-injected PTC instructions, tool guidance, or PTC SDK declarations, nor repeat op lists or parameter tables available from `blender_op(op="catalog")` / family help / `animation_help`. For the prompt added by this preset—persona prefix/suffix, guidance from the preset's mounted tool plugins, the PTC-only instruction and fixed SDK prose, the `run_code` schema, and the PTC SDK declarations of the preset's mounted DSH tools—the target is ≤16,000 tokens and the hard cap is ≤20,000 tokens. In a clean profile with only `dsh-blender-plugin` installed (DSH 0.3.0-rc.3), the measured preset-added prompt is 8,517 tokens with DeepSeek Messages `count_tokens`. Excluded from this budget: DSH base/web fixed sections, Computer Use (`computer-use:dsh-cua` and `cua_run_code`), the six Blender tool declarations, and other global or third-party plugin tools and prompts. The whole system prompt total depends on the host and extra plugins and is not the object of this budget. Measurement scope, conditions, and the measured value are documented in [docs/操作教程.md](docs/操作教程.md).

## Agent presence frusta

After each successful `blender_see`, the Gateway freezes that observation's pose, projection matrix, and dimensions into presence. Moving the viewport later does not move the cone: it stays where the agent looked. Blender draws a blue frustum and a short-id label (A plus a number by default). The Agent Presence section of the N-panel can change the colour, switch to the Gateway's per-agent palette, show or hide short ids, and hide individual cones. Short ids are display-only; the backend identity is a stable hash.

The DSH Web client provides a Blender Presence tab in the right sidebar (also reachable from its guide page), listing each agent's short id, latest activity, and observation mode. Running `/blender-presence` in the composer opens that tab without submitting a message. A `full=true` whole-window capture has no independent observation pose; it shows a transient status-bar notice and never overwrites the previous cone.

## Virtual display (virtual-gui)

On Windows and Linux the Gateway can launch an isolated Blender GUI for the agent. It defaults to `auto` on Windows after the V0 acceptance and is opt-in preview on Linux. Agent starts are still denied by default: the plugin config `allowVirtualGui` defaults to `false`, and a human must enable the switch in the DSH Blender Presence tab (the switch is runtime-only and resets on reload). The tab also shows how many user-started Blender windows are connected. Missing prerequisites never start silently: `blender_session start kind=virtual-gui` returns `stage=config` with the exact command, and `/blender doctor --fix` (or the add-on preferences button) installs only the same plan. One-click is limited to `xvfb` on Ubuntu 22.04/24.04 and Debian 12 through `pkexec`; VirtualGL must come from its official repository, GPU drivers are detected but never installed, and unsupported platforms get the manual command. See [configuration §5.7](docs/配置参考.md).

## Modeling workflow (experimental, opt-in)

The `blender-modeling` preset, native knowledge catalog, task ledger, read-only progress view, modeling kernel and evaluation workflow remain **off by default**. The 9.11 change to the recommended entry is pending. Check the DSH version separately for Web and Desktop. On `0.4.0-alpha.2`, set `modelingTrialVersion` to that exact value in the chosen profile's plugin configuration. Restart the host and create a session with the new preset. An explicit `DSH_BLENDER_MODELING_ROLLOUT` environment value takes priority, even when empty or invalid. Clear both settings to opt out. Agents cannot turn the trial on.

Run `blender_session(action="help")` offline. `WORKFLOW` reports the configured target, registered skill entry, active preset when known and available actions. Confirm which skill the agent actually loaded. For a new background project, `blender_run(action="help")` lists the active `modeling_batch` subset. Use `wait` for the terminal summary and `collect` for omitted details. Check the original `scope_lock` and verify the final files before claiming completion.

- **Install and start:** install as above (DSH Web: `dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.3` then restart; DSH Desktop: install the bundle from the Plugins page, no restart), reload the plugin, then create a **new** session and choose the `blender-modeling` preset (requires slice `2.1`; the knowledge catalog and short router use `2.2`/`2.3`, optional preload `2.8` may be unavailable and active reading still works, soft guidance `2.9`). Ledger actions and the read-only view are Host-local and need no Blender connection; kernel and Geometry Nodes actions need a ready GUI session with `doctor` kind `ok`.
- **Parameter shapes and recovery:** every modeling action is a `blender_op` op with a closed top-level `modeling` object: task tree `modeling_task_*` (`modeling_task_create` takes `requirements {goal, constraints, delivery, acceptance, parameters, budgets}`), kernel `modeling_observe` / `modeling_bevel_*` / `modeling_boolean_add`, Geometry Nodes `modeling_gn_*` (shared-tree writes need explicit `shared: true`), and read-only evaluation `modeling_evaluate` whose evidence is recorded with `modeling_task_evidence` before `modeling_task_complete`. Failures return `failure {code, scene_changed, recovery}`. Stop writing on `needs_recovery` and inspect the scene. For stale evidence, reopen with `modeling_task_reopen`, re-evaluate and complete with the current `acceptance_version`. Numeric budgets are overridable `planned` values unless marked `hard`; screenshots are soft norms that neither block nor create a pass.
- **Discover actions** with `blender_op` using `op=catalog` and `args={"family":"modeling"}`. A fully enabled installation offers 62 actions (8 H + 48 P + 6 C). These cover eight host tasks, 48 scene operations and six calculations without a Blender session. The 8.3 slice includes `modeling_box_create`. For an adjustable result use `modeling_effect_add` with `keep_live`. Baking requires `bake`. Scene actions take `session_id`. The 16 protected plans in 8.8 use `args` and require an exclusive session even for previews. Use `cleanup:false` for `blockout_batch`. Preview `asm_repair` with `dry_run:true` before changing an assembly. For node edits, inspect `domain.gn.edits` and read the current control identifiers again after rewiring.
- **Try an editable scene.** Use the first JavaScript blocks in sections 4, 5 and 6 of the [modeling guide](docs/modeling/user-guide.md) in order, in one `run_code` call. Use an authorized empty scene. Keep the box and grid separate. Read the bevel from `added.domain.modifier`, update the tree reference after each edit, and use `domain.gn.interface.bpy_identifier` for connections and `domain.gn.interface.identifier` for instance edits. The four-row grid should grow from 12 to 20 vertices. The child task records an observation. Check the assessment and delivery decision separately.
- **Check the measured budget.** A mesh with two additional live cube instances contributes 36 triangles when each cube has 12. After realizing all three cubes, the triangle count stays at 36 and the live instance count drops to zero. See the [measurement report](docs/modeling/calibration-report.md) for this fixture and the limits of the measurements. The five recommended budget values remain unset.
- **Current evidence and limits.** Earlier controlled Web and Desktop sessions ran 45 Geometry Nodes operations, one setup script and 19 ledger events per target without model inference. The assessment was `degraded` and delivery remained `blocked`. The read-only Modeling Tasks panel was checked in both visible clients. Web requires an authorized connection to its own Host. On Desktop, choose **Add API Key** and then **Set up later** to enter without signing in to a DeepSeek account. On disconnect, check the last successful update. After reconnection, confirm that the panel shows progress recorded during the outage. A visible geometry and evidence recovery test is still pending. The new actions remain opt-in and the legacy operators are retained. DNN work is tracked separately.

See [docs/modeling/user-guide.md](docs/modeling/user-guide.md) for the full guide, [docs/modeling/tasks-guide.md](docs/modeling/tasks-guide.md) for the read-only view on both hosts, [docs/modeling/rollout-and-rollback.md](docs/modeling/rollout-and-rollback.md) for enabling and rollback, and [docs/操作教程.md](docs/操作教程.md) §1.11.

## Documentation

- Surface algorithm: [skills/blender-modeling/references/曲面算法.md](skills/blender-modeling/references/曲面算法.md)
- Step-by-step guide: [docs/操作教程.md](docs/操作教程.md)
- Modeling workflow (experimental, opt-in): [docs/modeling/user-guide.md](docs/modeling/user-guide.md)
- Read-only modeling task view (DSH Web / DSH Desktop): [docs/modeling/tasks-guide.md](docs/modeling/tasks-guide.md)
- Configuration: [docs/配置参考.md](docs/配置参考.md)
- AI install prompt: [docs/AI-安装提示词.md](docs/AI-安装提示词.md)
- Deployment SOP: [docs/部署SOP.md](docs/部署SOP.md)
- Third-party checklist: [docs/给第三方的安装清单.md](docs/给第三方的安装清单.md)
- DSH upgrade compatibility: [docs/DSH-更新适配.md](docs/DSH-更新适配.md)
- Architecture: [docs/architecture.md](docs/architecture.md)
- Modeling skill: [skills/blender-modeling/](skills/blender-modeling/)
- Release notes: [GitHub Releases](https://github.com/sixtysevenlf/dsh-blender-plugin/releases) and [CHANGELOG.md](CHANGELOG.md)

## Troubleshooting

| Symptom                                                     | What to do                                                                                                                                                                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doctor does not return kind equal to ok                     | Check that Blender is running and the addon is connected. For the GUI route this is the only valid acceptance check.                                                                                                                  |
| No GUI is available                                         | Live interaction needs a GUI session. Submit background work with `blender_run(kind="headless")` and collect it with `action="wait"`/`collect`; rendered frames come from the job outputs.                                            |
| Another session is writing to the same scene                | Claim a write scope with `blender_session(action="grant", scopes=...)`, or attach a separate GUI session; parallel jobs are fine through `blender_run`.                                                                               |
| An old MCP for Blender / blender_mcp addon is still enabled | Disable it (uninstalling is not required) and use the bundled DSH Blender Bridge addon; the 3.1 bridge dials the Gateway, but two Blender-side agent bridges still confuse the host; the legacy MCP bridge listens on 127.0.0.1:9876. |
| Images are generated but not attached                       | Update to the latest build; the Windows path fix is included. If it persists, open the returned path directly.                                                                                                                        |
| Followed the steps and it still does not work               | Check the bundled addon first: only blender/addon/dsh_blender_bridge.zip is supported, and it must be enabled and connected.                                                                                                          |

## Development

- Node.js `^24.22.3 || >=26.13.1` is the supported range, aligned with upstream DSH; CI runs on Node 24.
- Development environment: `npm run setup:dev` after cloning discovers Python 3.11+, creates or reuses
  `.venv`, installs `requirements-dev.txt`, `requirements-typecheck.txt`, and npm dependencies
  (`npm ci --legacy-peer-deps` only when `node_modules` is missing). `npm run setup:dev -- --check`
  verifies without writing; `npm run setup:dev -- --force` recreates `.venv`. `.venv` and
  `node_modules` are never committed.
- Python tests need a virtualenv with `pytest` (created by `npm run setup:dev`). Tests auto-detect
  `.venv`; point `PYTHON` at another interpreter when needed (`PYTHONIOENCODING=utf-8` and
  `PYTHONUTF8=1` on Windows); tests import the TypeScript sources directly.
- The complete signal is `npm run gate` (exit 0 pass, 1 fail, 3 blocked). The canonical command table — build, typecheck, test, lint, pack — is
  [`AGENTS.md` §1](AGENTS.md#1-commands-single-source). `lib/` is rebuilt from `runtime/` and `src/`; never hand-edit it.
- Test layers, fixtures, and per-layer commands: [`tests/README.md`](tests/README.md).
- Contribution workflow: [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`docs/zh/CONTRIBUTING.md`](docs/zh/CONTRIBUTING.md).
- Bundled skill source: `skills/blender-modeling/`.

## Support

If this project is useful to you, you can support its development on Afdian (爱发电): <https://afdian.com/a/sixtysevenlf>

## License

The DSH host plugin is BSD-3-Clause (see [LICENSE](LICENSE)). The bundled Blender extension under [
`blender/addon/`](blender/addon/) is GPL-3.0-or-later (see [blender/addon/LICENSE](blender/addon/LICENSE)) and contains
MIT-licensed code derived from [ahujasid/blender-mcp](https://github.com/ahujasid/blender-mcp), whose
copyright and MIT notice are preserved in [blender/addon/NOTICE](blender/addon/NOTICE). The bundled modeling skill is MIT; see
skills/blender-modeling/LICENSE and NOTICE.md. Blender is a trademark of the Blender Foundation.
