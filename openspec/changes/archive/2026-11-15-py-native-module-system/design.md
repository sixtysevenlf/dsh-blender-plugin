# Design

## Context

See `proposal.md` — Why. Current state that shapes the approach, verified against the tree:

- `runtime/py/modules.json` declares **42** modules; **14** are facade + `<name>_impl/` (`runtime/py/_facade.py`, wrappers of 18 lines), **28** are single files. Two loaders coexist with no rule for choosing between them: source injection (`runtime/core/kernel/api.ts:184-275`, fingerprints size+mtime, probes a `ready` marker) and `_facade.py` root discovery (`runtime/py/_facade.py:26-41`, marker `<root>/runtime/py/<domain>/<name>_impl/__init__.py`).
- The kernel carries **38** `dsh_*_api` attributes (`runtime/core/kernel/api.ts:61-100`) and **37** `ensure*` functions (`:280-388`, export table `:417-453`) — not one per module: `kit`, `geo`, `worker`, `offline_bootstrap`, `open3d_check` have none, and some `ensure*` fan out into others (`ensureShape → ensureVehicle → ensureImg + ensureClearance`, `:344-354`; `ensureCalib → ensureGate`, `:365-369`), an implicit preload chain no caller sees.
- Python mentions those attributes in **218** places across **98** tracked `.py` files (170 in 72 files under `runtime/py`, the rest in `tests/e2e/blender/native/*` and one unit test), but only **70 of them are real attribute reads** in 33 files — the rest sit in docstrings and help text and will never become an import. Names have already drifted from the modules they address (`dsh_img_api`/`imgtools`, `dsh_eval_api`/`evalharness`, `dsh_shape_api`/`shapesolve`, `dsh_print_api`/`printcheck`).
- The route table is the real coupling: all **42** routes in `config/routing.json` carry both `api` and `ensure`, generated into `runtime/transport/…`-adjacent `runtime/core/dispatcher/routes.generated.ts:80-86`; `scripts/gen-routes.mjs:31,80,91` hard-validates `/^dsh_[a-z0-9_]+_api$/` and `ensureXxx`; `runtime/core/dispatcher/plan-call.ts` builds `K.<route.api>[op](...)` at `:94,123,134,158,183,210,248` and calls `E[route.ensure]()` at `:122,131,154,179,205,247`. `config/contracts.json` repeats the same names in `families.*.api` and is cross-checked by the parity test. Any rename that skips these makes `check:routes` and parity fail.
- Python genuinely written as TypeScript: `PATH_HELPERS`, **135** lines of Python source in a TS string (`runtime/paths.ts:330-464`). Two more are **not** string constants: `KIT_SRC` and `GEO_SRC` are `readFileSync` results (`runtime/paths.ts:507-522`) of real files (`runtime/py/core/kit.py` 465 lines, `runtime/py/geometry/geo.py` 861 lines, single copies) that are spliced into the injected bootstrap source (`runtime/core/kernel/bootstrap.ts:86`) and executed with the kernel. All three should be imports; the "duplicated source" argument only holds for `PATH_HELPERS`.
- `runtime/py/render/view.py` is 998 lines against the 1000-line budget (`scripts/check-structure.mjs:253-259`), 895 → 976 → 998 across three releases, and it already imports from disk: `:969-978` derives `_ROOT` and calls `importlib.import_module("runtime.py.render.view_host_impl")`.
- Packaging ties the rename to more than source: `package.json` `files` lists `runtime` (with `!runtime/**/*.ts`) as the only Python tree, so a renamed tree is left out of `npm pack` while `extension`/`lib`/`docs`/`tests` still ship; `runtime/paths.ts:16-21` (`PY_ROOT`), `:52` and `:102-105` (KIT/GEO paths) point at `runtime/py`; `scripts/check-runtime-layout.mjs:8,23-26` and `runtime/py/core/offline_bootstrap.py:32-45` (which honours `DSH_BLENDER_RUNTIME=<plugin>/runtime`) encode the same path.
- The module registry has its own contract: `tests/unit/python/test_modules_registry.py:24-39` pins `version == 1`, exactly 42 modules, and one file per module in the domain directory — a `view/` package fails it until the registry and that test change together.
- Handshake facts: required fields `instanceId / kind / version / protocol / project / capabilities`, generated from `config/gateway.json`; validation (`runtime/transport/addon-handshake.ts:53-118`) checks presence and type only and already ignores unknown keys, but `:71` requires exact protocol equality. The reply is built in `runtime/transport/addon-ws.ts:471-477`; the addon's accepted message types are `{"handshake_ok", "handshake_error"}` (`extension/dsh_blender_bridge/server.py:52`). The generator emits **constants only** and hardcodes 12 (`scripts/gen-gateway-schema.mjs:47`); there is no schema and no value validation today.
- Three entry points: dispatcher `plan-call.ts:190-199`, the pause-safe addon command `get_viewport_screenshot` (`extension/dsh_blender_bridge/commands/core/screenshot.py:22-27`, `kernel_not_loaded` at `:267-269`), and headless `blender -b` (`runtime/core/queue/job-args.ts:145-151` turns `preload` into `--python-expr "import <name>"`).
- Package init files are import-safe: `runtime/py/__init__.py` is 3 lines of `__all__`, `runtime/py/core/__init__.py` states "本包自身 import 安全", `runtime/py/render/__init__.py:12-19` is a lazy PEP 562 accessor. `runtime/__init__.py` does not exist, so the tree is a namespace package.

## Goals / Non-Goals

**Goals:**

- One way to reach Blender-side Python: import it. One root, announced once, verified at connect time.
- Make module dependencies visible to imports, import-linter and pyright instead of hiding them in string lookups.
- Make the pause-safe capture path work in sessions where the host never ran code, and make "cannot work" visible before the first capture.
- Remove the Python source that TypeScript writes or splices into the kernel.

**Non-Goals:**

- No change to gateway topology, lease semantics, receipt convention, three-state verdicts, catalog-as-truth or the addon command registry.
- No new ops, families, tools, routes or addon commands: counts stay 6 / 36 / 239 / 25 / 29.
- No bundling of the Python tree into the extension zip (D10).
- No `runtime` shim and no dual-name window: old attributes and bare `preload` names disappear in the release that replaces them.

## Decisions

### D1 — Import, don't inject

Adopt Python's import machinery; delete the injection layer.

Alternatives: (a) keep injection and add a facade for `view.py` — keeps a third mechanism alive while `view.py:969-978` already reads from disk; (b) inject only a `sys.path` line and let `_facade.py` resolve the rest — keeps the shadow registry and `ready` markers. Both keep two sources of truth for "where is module X". The 14 facades already import from disk, so the "self-contained payload" property ended before this change started.

### D2 — Move the tree to `py/dsh_runtime/` and rename the package

Two problems, one move. `runtime` is generic and the tree is a namespace package, so any foreign `runtime` module earlier on `sys.path` shadows it. And the entry currently placed on `sys.path` is the plugin root (or the shipped `runtime/`), so `docs/`, `tests/` and `skills/` share it with the package.

Target layout, with the `sys.path` entry being `py/`:

```
<plugin>/                         sys.path gets  <plugin>/py
  py/                             contains dsh_runtime and nothing else
    dsh_runtime/
      __init__.py
      modules.json
      core/  geometry/  render/  ...
  runtime/                        TypeScript stays
  docs/  tests/  skills/  src/  lib/
```

Invariant: the inserted entry has exactly one child, the package. A test asserts it. `PY_ROOT` becomes the directory that holds `dsh_runtime/`, `pyModuleFile` resolves `<PY_ROOT>/dsh_runtime/<domain>/<name>.py`, and `K.runtime_dir` (the announced kernel root) becomes `<plugin>/py`.

Renamed in the same step: Python imports (`runtime.py.*` → `dsh_runtime.*`), `modules.json`, `_facade.py` markers, the registry test, route table and preload values, headless imports, `PY_ROOT`, the KIT/GEO paths, `scripts/check-runtime-layout.mjs`, `py/dsh_runtime/core/offline_bootstrap.py`, `package.json` `files` (append `py`, keep `runtime`), and every gate that names `runtime/py` — `check-python-static.mjs` `PYTHON_ROOTS`, `check-structure.mjs:322`'s budget walk, `check-doc-paths.mjs` `PATH_ROOTS`, `check-no-shims.mjs:103`, and `config/contracts.json`'s 32 `"file"` entries.

Cost accepted: every `import runtime.py.*` breaks at once, so a stale snippet or `.pyc` fails loudly instead of resolving to a foreign package.

Not renamed: the TypeScript root `runtime/`. Its element matrix (`eslint.config.mjs:222`) covers `runtime/*.ts` and does not need to move, and `runtime/vision/worker/*.py` ships through the same `files` entry — which is why `files` gains `py` instead of replacing `runtime`.

### D3 — One accessor plus a generated route table replace 38 attributes

`K.api("<domain>.<module>")` imports on demand and returns the module's API table. The table has to come from somewhere: today **no module exports one** — 26 modules end with `_K.dsh_<x>_api = _KIT.Api(...)`, and the rest are registered by `KT.register`, which writes the attribute itself (`py/dsh_runtime/core/kit.py:174`). So the accessor lands with a convention:

- every module (facade packages through their `__init__`, `_impl` packages through `load_impl`) exports a module-level `API` object, and its `__all__` already re-exports it;
- `kit.register` **returns** the table instead of `setattr`-ing it onto the kernel;
- `kit.kapi` (`:208-215`) and `install_kernel` (`:217-230`) are deleted — they are a second accessor and the spec allows one.

Deleted in the same task: `MODULE_ATTR` (38 entries), the 37 `ensure*` functions, `preloadChunk`, `injectModule`, the fingerprint cache, the `ready` marker probes and `injectionFailure`.

**The kernel carries five more attributes that are not `_api` tables**, and a sweep that only greps `_api` leaves them behind. They are part of the inventory, each with its own destination (paths below use the post-rename form; today they are `runtime/py/…`):

| Attribute | Written by | Read by | Destination |
| --- | --- | --- | --- |
| `dsh_kit` | `py/dsh_runtime/core/kit.py:460` | 17 modules through `getattr(_K, "dsh_kit", None)` — `geometry/geo.py:47`, `core/pipeline.py:29`, `assembly/clearance.py:17` and 14 more (51 files mention it) | deleted: those modules `import dsh_runtime.core.kit` |
| `dsh_measure` | `py/dsh_runtime/render/qc_impl/api.py:206` | **generated Python** in `runtime/core/plan/shape-search/search.ts:100,110` | folded into the `render.qc` API table; the shape-search generator imports the table instead of reading the kernel |
| `dsh_render_guard` | `py/dsh_runtime/render/render_guard.py:233` | `runtime/core/kernel/api.ts:84` (`RENDER_GUARD_READY`) | intercepted with the `_api` names |
| `dsh_artifacts` | `py/dsh_runtime/core/pipeline.py:36-39` (lazily) | `py/dsh_runtime/core/kit.py:185` | **stays** — it is session state (an artifact registry), not an address, and the spec says so |
| `dsh_distro` | `runtime/paths.ts:436` | nothing in the tree today — a leftover of the `__DISTRO__` placeholder | moves into the `env` settings block (`env.distro`, D9) |

`dsh_measure` is the sharpest case: it is a TypeScript→Python contract (the host generates the code that reads it), so no Python-side grep sees it and no test fails when it disappears. Task 4.5 owns the generator and asserts the emitted snippet contains no `K.dsh_`.

The route table loses both columns and gains addresses: `config/routing.json` routes carry `api: "render.qc"`-style addresses, `gen-routes.mjs` validates that form instead of `dsh_<name>_api`/`ensureXxx`, and every `plan-call.ts` site (`route.api` at `:94,123,134,158,183,210,248`, `route.ensure` at `:122,131,154,179,205,247`) calls `K.api(route.api)[op](...)` without a separate ensure step (importing is the preload). `config/contracts.json` `families.*.api` follows the same form; the parity test (`tests/unit/js/contract/catalog-dispatch-parity.test.ts:209` validates the `dsh_*_api` suffix) is updated in the same change.

Alternative kept on record: keep the 38 attributes as lazy properties. Rejected — they are what hid the dependency graph, their names already drifted, and the route table would still need an `ensure` step that a plain import makes redundant.

The PEP 562 help text (`bootstrap.ts:11-24`) moves into `K.api()`: an unknown address names the address, the root and the file tried, plus the available addresses. One narrow `__getattr__` stays on `K`, intercepting only four name families — `dsh_*_api`, `dsh_render_guard` (the 38th `MODULE_ATTR` entry, `runtime/core/kernel/api.ts:84`, the only one without the `_api` suffix, written by `py/dsh_runtime/render/render_guard.py:233`), `dsh_kit` and `dsh_measure` — and raising a migration error that names the replacement (`K.api(addr)`, `import dsh_runtime.core.kit`, or the `render.qc` table). It restores nothing; it only replaces the bare `AttributeError` that cost four agents a debugging session, and it must subclass `AttributeError` so `hasattr`/`getattr` with a default keep working during migration. `dsh_artifacts` is deliberately **not** intercepted: it survives. That is what keeps the spec's "removed attribute" scenario honest after the attributes are gone.

### D4 — `preload` names become addresses

Form: `<domain>.<module>`, comma-separated, in `config/routing.json`, the headless `preload` parameter (`src/tools/run/index.ts:74`), the `runner` preset (`src/tools/op/loop.ts:35`), `runtime/classes.ts:199` and every documented recipe. Bare names are rejected with the address form named. Domain qualification matches the import path, so one string works in `preload`, `K.api()` and `import`.

Headless maps each address through `modules.json` to an import, so an unknown address fails before Blender starts.

Validation runs against the registry plus a **non-address list**, not against assumptions: four modules are not addresses (`core.kit`, `core.worker`, `core.offline_bootstrap`, `export.open3d_check` — helpers with no op table; note `open3d_check` lives in the `export` domain, `runtime/py/modules.json:43`). Left as is, `preload="core.kit"` passes the host and then fails inside Blender at `K.api`, which is the "bare name fails late" failure in a different costume. So `modules.json` gains a **top-level** `nonAddresses` array (every other entry is an address by default), and both the host validator and `K.api` read `modules.json` directly — a generated build artifact does not exist inside Blender. A per-entry `address` field is rejected: `modules` is `Record<string, string>` (`runtime/paths.ts:45-49`) and `pyModuleFile` (`:88`) joins its value at module load, so an object there throws on `import runtime/paths.js` and the gateway never starts. The generator only does a **static** check (an address entry must contain a module-level `API =` binding; it cannot import `bpy`), and the real import check lives in `test_modules_registry.py`, which already runs under `bpy_stub`.

### D5 — Python dependencies become imports

218 mentions in 98 files, of which **70 real reads** in 33 files become imports. Where two modules would form a cycle, the import goes inside the function that needs it with a comment naming the cycle; the module-level graph stays acyclic and `npm run check:python-imports` enforces it (contracts renamed to `dsh_runtime.py`, `_facade` ignore removed). The old `ensure*` fan-out chain disappears with the attributes: a module that needs another imports it, so the chain becomes visible in the file that triggers it.

**Cross-domain references are the part of this that does not fall out of the attribute cleanup.** The layers contract (`pyproject.toml:36-41`) declares `core | geometry | assembly | render | export | animation` as siblings that may not import each other, and today the tree honours it — there is not one cross-domain module-level import. But **22 `K.dsh_*_api` references cross a domain boundary**: `assembly→core` 9, `core→render` 5, `core→assembly` 3, `geometry→render` 2, and `assembly→geometry`, `core→export`, `export→core` once each. Replace them with imports and `check:python-imports` turns red; keep them on the kernel and the change's premise ("dependencies are visible") is false for exactly the edges that matter. Three options, in order of preference:

1. **Move the shared code** into the domain both sides may import (`core` is the natural host) and import it. This is the only option that leaves the contract as written; it costs a refactor per pair, listed one pair per task in 4.1–4.3.
2. **Widen the contract for the pairs that remain**, one exception with the reason in the same commit. Honest, but it codifies a layering that was previously accidental.
3. **Keep a late-bound lookup for those 22 sites.** Rejected: it keeps 22 invisible edges in the exact subsystem this change exists to make visible.

Function-local imports (the cycle escape) are invisible to import-linter, so they must not become the de-facto answer for cross-domain edges: tasks 4.1–4.3 verify that the only function-local imports are intra-domain cycles, each named in a comment.

Files outside `runtime/py` (`tests/e2e/blender/native/*`, helpers) are converted in the same slice, because they read the same kernel attributes.

### D6 — `view.py` becomes `py/dsh_runtime/render/view/`

Layout by responsibility: `__init__.py` (`__all__`, `__version__`, `API`), `capture.py`, `probe.py`, `matrices.py`, `png.py`, `gui.py`, `diagnostics.py`, `host.py` (absorbs `view_host_impl`). The registry entry changes shape (a package, not a file), and `test_modules_registry.py:24-39` changes with it — pinning "one file per module" would otherwise contradict the split.

Consequence: the 1000-line budget stops shaping edits and the next capture feature adds a module instead of lines.

The other fourteen facades converge on the same shape when they go: `X.py` becomes `X/__init__.py` holding `__all__`, `__version__` and the `API` re-export, while `X_impl/` stays an internal package that is not an address. `X_impl` must not export `API` — today `audit_impl/__init__.py:3-13` copies every public name of its submodules into the package globals, so after the attribute cleanup `audit_impl.API` would exist by accident and `K.api("core.audit_impl")` would return the same table. The address form is `dsh_runtime.<domain>.<module>`, never a segment ending in `_impl`; the route generator, `K.api` and the `preload` validator enforce it (see the requirement "Implementation packages are not addresses").

### D7 — Source leaves the kernel bootstrap

- `PATH_HELPERS` (135 lines of Python in a TS string) becomes `py/dsh_runtime/_paths_live.py` reading the session `env` record.
- `KIT_SRC` / `GEO_SRC` stop being `readFileSync` + splice into the bootstrap source (`bootstrap.ts:86`); `kit` and `geo` become ordinary imports wherever they are needed.
- `__DSH_NATIVE_POSIX__` / `__DISTRO__` (`runtime/paths.ts:326-341`) are replaced by the `settings.env` block. Headless runs and workers have no session, so they get the same record from the launching host (the `env` block is also written into the generated script header); there is one producer, not two.
- Three separate path producers must move together or the move half-lands: `PY_ROOT` (`runtime/paths.ts:16-21`, including the packaged fallback), the two joins that append a `py` segment (`loadPyModuleManifest` `:52`, `pyModuleFile` `:88`), and `K.runtime_dir` (`:446`, whose value is `blenderPath(HERE)` at `:474`). A fourth, `kit.find_runtime_file` (`py/dsh_runtime/core/kit.py:33-59`, the `<root>/py/<domain>` join at `:57-59`), repeats the same `<root>/py/<domain>/<name>` shape in Python.
- `py/dsh_runtime/core/offline_bootstrap.py` is a second loader and retires with the question of whether it survives at all: it hardcodes `<rt>/py/core/kit.py` (`:47-54`), a `basename == 'py'` check (`:57-60`), `<root>/py/modules.json` (`:63-70`) and `<root>/py/<domain>` (`:98`), and its `boot()`/`kapi()`/`_main` (`:151-215`) depend on the attributes that slice 4 removes. It becomes an import-based bootstrap or it is deleted in the same slice that removes the attributes — leaving it untouched would ship a path that cannot return an API.

Nothing is duplicated afterwards: the files on disk are the only copies, so a change cannot drift from what Blender executes.

### D8 — Reload is an operation, not a timestamp check

`K.reload("<domain>.<module>")` pops the address and its submodules from `sys.modules` and re-imports; without an argument it reloads the tree. Per-package `__version__` replaces the size+mtime fingerprint as the staleness signal, and a mismatch against the handshake manifest is reported in receipts and `doctor`. `importlib.reload` alone is rejected: it does not reload submodules, producing exactly the mixed tree the manifest check exists to catch.

What a prefix purge does not do is replace objects that callers already hold: a module-level `from .helper import f` keeps the old `f`. That is a property of Python, not a bug to fix here, so the contract says it out loud — the receipt and `doctor` carry the loaded `__version__` next to the announced one, and the documented advice is to re-fetch through `K.api(addr)` after a reload. Pretending otherwise would put a requirement in the baseline that no implementation can meet.

### D9 — The settings block: one channel, additive forever

`handshake_ok` (built at `runtime/transport/addon-ws.ts:471-477`) gains `settings`; the addon answers with one `settings_ack`, which requires adding a message type next to `HANDSHAKE_MESSAGE_TYPES` (`extension/dsh_blender_bridge/server.py:52`) and a handler on the gateway side. The name is deliberate: the repository already has a DSH caller session (`runtime/core/sessions/types.ts:24` `dshSessionId`, `runtime/http/session-gate.ts` `sessionId`), so a wire block called `session` would be read as that one in receipts and logs.

| Block | Fields | Why it is a session fact |
| --- | --- | --- |
| `runtime` | `root` (already mapped), `form` (`posix`/`drive`/`unc`), `manifest`, `versions`, `manifest_ms`, `import_ms` | the only way the addon imports without prior code execution; the manifest makes a half-updated tree visible at connect, `manifest_ms` is what a cold `\\wsl$` hash actually costs, and `import_ms` is the package import alone (integer milliseconds, measured on the connection thread) |
| `env` | `os`, `distro` | replaces `__DSH_NATIVE_POSIX__`/`__DISTRO__` |
| `engine` | `default` (`eevee`/`cycles`/`workbench`) | preference only — the running Blender resolves the identifier |
| `capture` | `overlays`, `background`, `color_management`, `shading` | the pause-safe path has no per-call parameters, so it must read session defaults; the dispatcher must use the same values |
| `diagnostics` | `readback_probe` (`once`/`always`), `timings` | probe cadence is a real user choice (#98); timings feed receipts |
| `features` | `string[]` | negotiation so an older addon degrades instead of failing |

Where the block is applied is part of the contract, because the addon has two threads and only one of them may touch `bpy`. `_gateway_loop` (`extension/dsh_blender_bridge/server.py:206-217`) owns the socket and calls `_await_handshake` (`:262-285`); the main-thread timer (`:385-415`) drains commands synchronously, so acknowledging from there would delay the ack by the whole running op. The split is therefore:

| Half | Keys | Thread | Ack field |
| --- | --- | --- | --- |
| immediate | `runtime` in slice 1 (`sys.path` replace, manifest check); `env`, `diagnostics`, `features` in the slices that consume them (3, 5, 5) | connection thread, before the socket returns to the read loop | `applied` |
| pending | `engine`, `capture` (both read Blender state), in slice 5 | main thread, at its next tick | `pending`, then `applied` in one `settings_update_ack` |

**A key is only sent in a slice whose code reads it.** Slice 1 sends `settings.runtime` alone: `env` is consumed by `_paths_live.py` (slice 3), `diagnostics` by the capture probe (slice 5), `features` by the degradation paths (slice 5) — acknowledging them in slice 1 would be the same "reports `applied` while doing nothing" defect that keeps `bytecode` out of this change. The two pending keys follow the same rule: `capture` is read by the pause-safe path's defaults and `engine.default` by the render prelude, both first consumers in slice 5, so slice 1 sends `runtime` alone and its tests drive the pending half with a synthetic key. The block table above therefore reads as the target state, not as slice 1's payload.

The instance becomes routable when the immediate half reports `applied`; a `pending` key is reported in `doctor` and resolved on the main thread, and each revision gets exactly one acknowledgement — the second one for a revision is a `settings_update_ack` for its pending half, never a second `settings_ack`. Two consequences the tasks must spell out: the manifest hash runs **outside** the read loop or the loop keeps answering `OP_PING` with `pong` meanwhile (the addon answers pings only while `recv_text` runs, `transport.py:314-316`; the gateway's `deadMs` is 45 s while its ping interval is 15 s), and the ack timeout is its own constant measured against a real `\\wsl$` run — `AVAILABILITY_BUDGETS_MS.handshake` is 3000 (`extension/dsh_blender_bridge/availability_schema.py:18`), which is shorter than a cold 43-file hash over UNC.

Manifest: `modules.json` plus every module entry, excluding `__pycache__/` and `*.pyc` — and **"entry" resolves per shape**: `<name>.py` today, `<name>/__init__.py` once a module becomes a package. `modules.json` itself is keyed as `modules.json` at the package root (it lives inside `dsh_runtime/`, so the same walker sees it; leaving it out would let a hand-edited manifest pass verification). `pyModuleFile` (`runtime/paths.ts:88`) returns the file form only, so the manifest producer and the addon's verifier must share a resolver that knows both shapes, and task 2.1 updates the set in the same commit that converts `render/view` — otherwise every session after slice 2 reports `manifest_mismatch` and refuses to import, with no gate turning red. Entry files are enough to detect a half-updated tree; hashing the whole tree would walk every `_impl` directory at connect, and `_impl` never enters the set. **The digest is defined byte-for-byte, because two implementations must agree**: sha256 over the file's raw bytes (binary read, so a line-ending change is a content change), lowercase full hex, keyed as `<domain>/<module>.py` or `<domain>/<module>/__init__.py` relative to the package root, separators always `/`, sorted by key, compared **per key** — never as serialized JSON, where separator escaping and key order would differ between `JSON.stringify` and `json.dumps`. Both precedents in the tree disagree (`runtime/paths.ts:514` hashes a decoded string and truncates to 12 characters; `runtime/py/assembly/assembly_impl/common.py:158-166` hashes raw bytes at full length), which is exactly why the contract has to state it: on a WSL host driving Windows Blender the host would key `core/kit.py` while Blender sees `core\kit.py`, and every session would report `manifest_mismatch` with no test able to see the match side. The host produces it — `scripts/gen-gateway-schema.mjs` and the session builder share one function so the hash set and the announced `versions` cannot disagree. `versions` needs `__version__` in every module, which is why that rollout is the first commit of task 1.2, before the settings code that reads it. The host never executes Python to learn a version: `scripts/gen-py-versions.mjs` reads each entry's module-level `__version__` line and hashes the same bytes, writing a committed `config/py-versions.json` (`module → {version, sha256}`); `--check` is wired into `check:finalization` and fails when content or version changes alone. Without that check a stale `__version__` passes every gate, and `stale_tree` (D8) would never fire — the size+mtime fingerprint it replaces was automatic, so the replacement has to be too.

Rules, enforced by contract tests:

1. Adding, removing or renaming a session key never changes `protocol`; only an incompatible wire shape does.
2. Unknown keys are ignored and reported in `ignored`.
3. Values are validated by the **host** before sending; the addon does not depend on a schema library. This requires extending `scripts/gen-gateway-schema.mjs` — today it emits constants only (`:47` hardcodes protocol 12) and validates nothing. The generator gains a JSON Schema for `settings` as a host-side artifact and a contract document; the addon applies keys one by one and reports the ones it cannot apply in `failed` — and it must **survive a malformed value**: type-check each key before applying, record the failure, and never raise out of `_await_handshake` (a raise is caught by `_gateway_loop`'s catch-all at `server.py:206-240`, so one bad key becomes a reconnect loop with a traceback every cycle instead of a reported `failed`). "Emitted to both sides" means both sides share the generator's field list and defaults, not that the addon ships a validator. Two costs follow: `scripts/gen-gateway-schema.mjs` hardcodes a two-entry `GENERATED_FILES` and `validateGatewaySchema` requires `config/gateway.json`'s `generated` list to match it exactly, so a third artifact is added in three places; and `package.json` has no `dependencies`, so validation is hand-written in the `addon-handshake.ts` style rather than by adding a runtime schema library.
4. `runtime` is a prerequisite: dependent keys report `blocked_by: "runtime"`, and the host does not dispatch Python-backed ops to an instance whose `runtime` block failed.
5. Applying is idempotent; `settings_update` sends a diff with the same ack shape. `settings_rev` is scoped to the connection `epoch` (`runtime/transport/addon-ws.ts:72,274,466`, incrementing per connection) and resets to 1 on every new connection; the addon starts a fresh revision series for a new epoch, and re-applying identical values is a no-op reported as `applied`. Receipts carry `epoch` together with `settings_rev`, so a host restart is never confused with a duplicate revision and a monotonic guard cannot silently drop the first update after a restart.
6. Precedence: `settings` > the host-side `dsh-blender.config.json` > built-in default. The addon never writes back and never deletes anything under the package root.
7. The `sys.path` entry is replaced, not appended to: the addon removes **only entries it inserted itself** (tracked in addon state) or, after a bridge restart, entries whose directory contains `dsh_runtime/__init__.py` — it never removes an unrelated `<something>/py` that another addon or the user put on `sys.path` — then inserts the announced one, and the ack resolves `dsh_runtime.__file__` under the announced root for all three `form` values. A suffix test on `/py` is POSIX-only: `blenderPath` (`runtime/config.ts:775-781`) hands the addon `D:\...\py` on Windows and `\\wsl.localhost\<distro>\...\py` over UNC, neither of which ends in `/py`, so any string comparison that assumes the POSIX form silently matches nothing and a reinstall at a new path would keep importing the old tree while the manifest check — which reads the disk — reports `applied`. Compare with `os.path.normcase(os.path.normpath(p))` instead, and test all three `form` values.
8. The ack reports `loaded_versions` read from `sys.modules`, next to the manifest's on-disk hashes: Blender's "Reload Scripts" re-executes the addon but leaves `dsh_runtime.*` in `sys.modules`, so a disk-only report would claim a version the process is not running.

**Three blocks are deliberately not in this change.** `timeouts`, `logging` and `bytecode` each fail the "a declared key must do something" test with the code as it stands:

- `timeouts`: `command_ms` and `pause_grace_ms` do not exist anywhere in the repository (the addon's real budgets are per stage in `availability_schema.py`, and `availability_budget_ms` in `availability.py:92` has no caller), and a `handshake_ms` carried *inside* the handshake cannot govern the handshake that delivers it — `HANDSHAKE_TIMEOUT_SECONDS = 5.0` is read at `server.py:212` and `:263` before the session arrives.
- `logging`: `grep "^import logging"` finds **zero** hits in `runtime/py` and in the addon; the addon prints. A level and module filter would have nothing to filter until the hand-written prints become logger calls, which is a change of its own.
- `bytecode`: `sys.dont_write_bytecode` and `sys.pycache_prefix` are process-global and take effect at the next import, so setting them after the tree is loaded acknowledges `applied` while doing nothing — the same false-report class this project has been chasing.

A follow-up change can add all three once it has: named loggers with `propagate=False` (never the root logger), a teardown rule that says what happens to process-global flags on disconnect, and a `handshake_ms` that is read before the handshake starts. The block table above is the extension point; no wire change is needed to add them later (rule 1).

Out of scope for the channel: per-call parameters (resolution, frames, camera, samples), host-only policy (ports, exe path, instance selection), anything that executes code or names a callable. It carries declared values with defaults, never commands.

### D10 — The addon does not ship the Python tree

Considered: bundle `py/` into `extension/dsh_blender_bridge.zip` so the addon is self-sufficient with no protocol change. Rejected — the tree's contract is with the host (239 ops, dispatch keys, receipt fields), so an addon-carried copy would lag the host's catalog while the host keeps its own copy for headless: two versions, the older one serving the pause-safe path. Considered too: an addon preference field for the root — turns an invariant into user configuration and leaves `doctor` unable to verify it.

### D11 — Protocol 13, bumped once, in slice 1

`ADDON_PROTOCOL_VERSION` becomes 13 and the addon 2.1.0 **in the slice that first sends `settings.runtime`**, not at the end of the work: a 2.0 addon must not silently receive a settings block it cannot apply, and after this bump the remaining blocks (`env`, `engine`, `capture`, `diagnostics`, `features`) arrive additively with no further bump. Slice 1 therefore carries exactly one key — `runtime`; the others travel with the slices noted in D9, so "additive" describes the wire, not a batch of early no-ops.

The literal 12 appears in more places than the constant: `scripts/gen-gateway-schema.mjs:47` (hard failure when it is not 12), `scripts/build-extension.mjs:117`, `scripts/build-extension.mjs:117` (hard fails when it is not 12), `scripts/check-behavior-matrix.mjs:378-379`, `scripts/install-smoke.mjs:133`, `tests/BEHAVIOR_MATRIX.md`, `tests/README.md:44`, `tests/e2e/addon_extension_install.mjs:274`, `tests/integration/js/gateway-addon-channel.test.ts:154`, `tests/integration/js/package-contract.test.ts:156` (pins addon `2.0.0`), `tests/helpers/fake-addon.mjs:17`, `tests/helpers/fake-ws-addon.mjs:15,69`, `tests/e2e/blender/package_check.py` (`manifest_version` and `protocol_version` at `:58,65`), the addon's `blender_manifest.toml:5` and `gateway_schema.py`, the upgrade hints in `runtime/transport/addon-handshake.ts:34,58,90`, `runtime/core/engine-api/doctor.ts:187,202`, `runtime/core/engine/lifecycle.ts:102`, `runtime/launch/resolve.ts:188`, five docs under `docs/`, `AGENTS.md`, and a rebuilt committed `extension/dsh_blender_bridge.zip` — one task, so the sweep is not partial.

### D12 — Six slices, each removing the old path

0. **Rename** — `git mv runtime/py py/dsh_runtime` plus every path and import that names the old tree (`PY_ROOT` and its packaged fallback, the two `'py'` joins, `K.runtime_dir`, `kit.find_runtime_file`, `offline_bootstrap`'s hardcoded layouts, `package.json` `files`, `PYTHON_ROOTS`, import-linter `containers`, pyright includes, the function-budget and plan-id registries, `config/contracts.json`'s 32 paths, the structure walk, doc-path roots, the 25 doc references, the tests that pin paths). No behaviour change: injection still runs, the marker still resolves, routes still name attributes, the protocol stays 12. One commit with its own verification set.
1. **Foundation** — every gate path that names the old tree is already moved by slice 0, so this slice starts from a tree where the rename is green; protocol 13 and the version sweep as its own task (`build-extension.mjs:117` hard-fails on 12, and `package_check.py`/`package-contract.test.ts` pin `2.0.0`); `settings.runtime` + host-side ack state + addon-side `sys.path` + cold-session capture; `K.api` + routing `api`/`ensure` rewrite + `contracts.json`; `preload` addresses; the four `preloadChunk` sites (dispatcher, headless GPU prelude, job scripts, workers) rewritten together, because headless and workers have no handshake and must insert the root themselves; delete injection, markers, fingerprints; e2e/helpers/docs migration. The slice is large because the route table, the accessor and the wire change together; splitting it would leave `check:python-static`, `check:routes` or the handshake failing in between.
2. `view.py` → `view/` package, registry schema/test, `view_host_impl` wiring removed.
3. `PATH_HELPERS` → `_paths_live.py`, `KIT_SRC`/`GEO_SRC` spliced source removed, `env` block wired.
4. Remaining 14 facades and 27 single-file modules converted; `_facade.py` deleted; import-linter and pyright scopes renamed; `docs/architecture.md` §4 rewritten (it describes the facade contract and names `_facade` as the only declared exception — a path rename does not touch that prose).
5. Remaining settings blocks (`engine`, `capture`, `diagnostics`, `features`), `settings_update`, `doctor` rendering — additive, no protocol change. `timeouts`, `logging` and `bytecode` are not part of this slice: see the deferral note in D9.

**Delivery.** `CONTRIBUTING.md:152` targets at most 400 changed lines per pull request and `:139` asks for one logical change per task; four tasks exceed that as written — 0.1 (176 renames plus every path constant), 1.2 (wire, schema generator, four addon files, two fake addons, 42 versions), 1.4+1.5 (42 routes, 170 call sites, the injection deletion) and 4.4 (14 facades). They are delivered as stacked PRs inside their slice (0.1: renames and imports first, then registries and gates; 1.4: accessor and routes first, then the preload consumers and the deletions), and the slice — not the task — is the unit that must stay green. 2.4, 6.2 and 6.3 are verification-only and produce no pull request of their own.

Each slice is a commit and leaves the tree green; slices 2–5 can be reverted individually.

## Risks / Trade-offs

- **Published package loses the Python tree** → `package.json` `files` keeps `runtime` (it ships `runtime/vision/worker`) and appends `py` in slice 0, and `npm pack --dry-run` is part of that slice's verification.
- **The `sys.path` entry makes neighbouring directories importable** → the entry is `py/`, whose only child is `dsh_runtime/`; a test asserts the entry's children are exactly `{dsh_runtime}`. Inserting the plugin root would put `docs/`, `tests/`, `skills/` on the path (namespace packages today, shadowing risk later), which is what the extra directory level buys.
- **Session root is a code-execution path** → the host validates shape and the addon refuses a root whose manifest does not match; a hostile peer can still point at a different tree, which is out of scope for a loopback bridge, but the manifest makes accidental skew unmistakable.
- **`offline_bootstrap.py` escape hatch breaks silently** → its `DSH_BLENDER_RUNTIME` default and the `PY_ROOT` constant move together in slice 1, with its own test.
- **24 native e2e scripts, one unit test and the docs example are not in CI** (26 files outside `runtime/py` mention the attributes) → convert them in slice 1 and run the native e2e suite once locally; a stale example is a doc bug that the address form makes greppable.
- **Stale `sys.modules` after Blender's "Reload Scripts"** → `K.reload()` is the only supported path; manifest/version comparison surfaces mismatches.
- **Import cycles that only appear at call time** → module-level graph acyclic (`check:python-imports`); function-local imports allowed with a comment; a cycle still fails loudly naming both modules.
- **The manifest only hashes entry files** → an edited `_impl/*` file under an unchanged entry file is invisible; the manifest detects half-updated trees, not tampering, and `doctor` prints the hashed set so the limit is visible.
- **`sys.path` insertion has no removal path** → the entry is inserted once per session and stays if the bridge disconnects; documented, and the root basename test keeps the inserted entry narrow (`dsh_runtime` only, never the repository root).
- **`K.api()` returns a fresh object after `K.reload()`** → callers must re-fetch after a reload; the reload receipt carries the new `__version__` so a stale reference is visible, and the addon capture path re-fetches on every call.
- **A bare `preload` name fails inside Blender, not at the boundary** → `runtime/core/queue/job-args.ts:148-151` currently filters silently with a regex that `qc` passes; the host rejects a name without a dot and names the address form, and a test pins it.
- **The "no Python source in TypeScript" gate would flag legitimate code** → `render-passes-py-setup.ts`, `render-passes-py-capture.ts` and `renderPrelude` are Python by design; the gate carries an explicit allowlist, and the requirement keeps its qualifier ("for the purpose of installing modules or helpers") so the gate and the spec say the same thing.
- **The session channel grows into a second configuration system** → declared values only, host validates, addon never writes back, no callables, `doctor` prints applied/failed per key.
- **Every user must reinstall the addon** → the established mechanism; the handshake error already carries the instruction, MIGRATIONS records it, and it happens once.

## Migration Plan

- Slice 0 is a pure rename: `git mv runtime/py py/dsh_runtime`, every path and import that names the old tree, no behaviour change. It has its own verification set (`check:python-static`, `check:python-imports`, `check:runtime-layout`, `check:structure`, `check:doc-paths`, `test:python`, `test:contract`, `npm pack --dry-run`) and nothing in slices 1–5 depends on it staying merged with the protocol bump, so it lands first and alone.
- Slice 1 lands the breaking surface (accessor, `preload` form, protocol 13); slices 2–5 are additive or internal.
- Rollback is per slice **after** slice 1; slice 1 itself reverts only together with the addon, which is why it is one commit with its own release note and why the downgrade path is written down rather than implied: reinstall addon 2.0.0 from the tag that shipped it (`git show v3.1.0-alpha.1:extension/dsh_blender_bridge.zip`), because the committed zip in the working tree has been overwritten by then. A host still on 12 rejects a 2.1 addon with its own upgrade text, and the addon shows only the detail line (`extension/dsh_blender_bridge/ui/panels/index.py:97-99` truncates the `fix`), so the release note has to say "upgrade host and addon together" — the wire cannot.
- Users: reinstall addon 2.1.0; `MIGRATIONS.md` lists `K.dsh_*_api` → `K.api(addr)`, `preload="qc"` → `preload="render.qc"`, `import runtime.py.*` → `import dsh_runtime.*`, the new `py/` root, and the downgrade procedure.
- Archive order: `fix-cross-platform-paths-and-capture` → `gateway-topology-3-1` → `blender-vision-opencv` → `agent-presence-v2` → this change. The first four each add something this change removes or contradicts — the two injected-`__file__` requirements, the 2.0.0/protocol-12 statements in `blender/addon-extension`, the presence scenario "a view module is injected into instance A", and the vision scenario that asserts routing into `dsh_animation_api`. Archived after them, this change's `REMOVED`/`MODIFIED` blocks hit real headers; archived before them, those headers do not exist yet, OpenSpec warns and archives, and the later archives resurrect the deleted subsystem in the baseline. `validate --strict` gives no signal for any of this: it checks delta shape, not cross-change meaning. Verify with `openspec show <capability> --type spec` that each target requirement exists before archiving, and check `openspec list --json` that the four changes are archived. `asset-library-v1` (0/42 tasks) plans its work on the surface this change deletes — its first `gen-routes` run fails loudly, which is the intended outcome, but whoever picks it up must start from the new address form.

## Open Questions

- UNC first-import latency on a real WSL host driving Windows Blender: unmeasured. It sets only the ack-timeout default in slice 1.
- A read-only package directory (`<plugin>/py` on a locked or network path): CPython then skips `__pycache__` silently (PEP 3147) and recompiles on every process, which is slow but correct. Not a design question — the session must not try to write there — but the first-import timing in the ack should be recorded for this case too, since it is the worst one.
- Whether `capture` defaults should also be overridable per call once the session owns them; nothing in the spec depends on the answer.
