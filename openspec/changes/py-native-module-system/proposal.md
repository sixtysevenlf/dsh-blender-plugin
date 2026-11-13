# Proposal

## Why

The Blender-side Python library is addressed, loaded, cached and wired together by a home-made module system that sits on top of Python's own: a name registry (`runtime/py/modules.json`), two loaders (direct source injection and `_facade.py` + `<name>_impl/`), a size+mtime fingerprint cache, `ready` markers, 38 `K.dsh_*_api` attributes with 37 `ensure*` functions, and a whole extra subsystem that maps a synthetic `__file__` back into the Blender-side path form. The cost is measurable: 218 `K.dsh_<x>_api` lookups across 98 tracked Python files make module-to-module calls invisible to imports, the route table repeats every module name twice (`api` and `ensure` on all 42 routes) and `gen-routes` hard-validates both spellings; `runtime/py/render/view.py` sits at 998 lines against a 1000-line budget that its own comment forbids exceeding; and Python source still reaches the kernel from TypeScript — 135 lines as a string constant, plus `kit.py` (465) and `geo.py` (861) read from disk and spliced into the bootstrap source. The property that once justified the design — "no dependency on files on disk" — was already given up when `runtime/py/render/view.py` started importing `view_host_impl` from disk.

## What Changes

- Replace code-string loading with plain Python imports: the host announces the package root once, the addon installs it on `sys.path`, then `import dsh_runtime.py.<domain>.<module>`.
- **BREAKING** Rename the top-level Python package from `runtime` to `dsh_runtime`. `runtime` is a generic name resolved as a namespace package, so any other `runtime` module earlier on `sys.path` silently shadows the plugin's tree.
- **BREAKING** Remove the 38 `K.dsh_*_api` attributes and the 37 `ensure*` preload functions. Module APIs are reached through one accessor, `K.api("<domain>.<module>")`, which imports on demand and names the address and the file it tried when the import fails; the route table's `api`/`ensure` columns become one address per route.
- **BREAKING** Change the `preload` value form from bare names (`preload="qc,qc_render"`) to module addresses (`preload="render.qc,render.qc_render"`) in the plan route table, the headless tool parameter and every documented recipe. Bare names are rejected with the address form named.
- Convert module-to-module calls in Python from `K.dsh_*_api[...]` lookups to real imports (218 references across 98 tracked files, including the native e2e scripts and test helpers that drive the kernel directly).
- Delete the loading subsystem: source injection, `MODULE_ATTR`/`ensure*` tables, size+mtime fingerprints, `ready` markers, `__file__` injection and its path mapping, `runtime/py/_facade.py`, the 14 facade modules and the `view_host_impl` root-discovery wiring.
- Split `runtime/py/render/view.py` into a `runtime/py/render/view/` package sized by responsibility, not by the line budget; the module registry gains a package form so a module is no longer assumed to be one file.
- Move Python out of the kernel bootstrap: `PATH_HELPERS` becomes a real module, and `KIT_SRC`/`GEO_SRC` stop being `readFileSync` + splice into the injected source — `kit` and `geo` become ordinary imports of the files that already exist.
- Replace fingerprint-based staleness with a `dev_reload()` helper (pop the package prefix from `sys.modules`, re-import) plus a per-package `__version__`, and keep the "module not loaded" diagnosis by moving it into `K.api()`.
- **BREAKING** Make the handshake response carry a `session` block and give `protocol` a narrow meaning: it changes only when the wire shape becomes incompatible, never for an added session key. The addon applies the block, reports one `session_ack` (applied / ignored / failed / blocked_by), and exposes the result to `doctor` before any capture runs. Protocol 12 → 13, addon 2.0.0 → 2.1.0.
- First session blocks: `runtime` (root, path form, manifest, package versions), `env` (Blender-side OS and distro, replacing the `__DSH_NATIVE_POSIX__`/`__DISTRO__` source placeholders), `engine` (preference only — the running Blender still resolves the identifier), `capture` (overlays, background, color management, shading defaults shared by the dispatcher and the addon capture path), `timeouts`, `logging`, `bytecode`, `diagnostics` (readback-probe cadence, timing capture), and `features` negotiation. Every declared key is applied by this change; none is reserved without behaviour.
- Keep the externally visible contracts unchanged: 6 tools, 36 families, 239 ops, 25 addon commands, 29 routes, the receipt convention (`code`/`stage`/`root_cause`/`fix`/`evidence`) and the three-state verdicts. `protocol` moves 12 → 13 once, in the slice that first sends `session`.

## Capabilities

### New Capabilities
- `blender/python-modules`: how the Blender-side Python library is addressed, imported, reloaded and called from the host — the durable contract that replaces the shadow module system.

### Modified Capabilities
- `plan-op-dispatch`: retire the two requirements that describe injected module `__file__` values and injection failures. They are introduced by the in-flight `fix-cross-platform-paths-and-capture` change (implemented, not yet archived); this change ships a `REMOVED` delta and requires that change to be archived first, so the baseline never holds a requirement about a mechanism that no longer exists.

## Impact

- Host kernel and dispatch: `runtime/core/kernel/api.ts` (injection, `MODULE_ATTR`, `ensure*`, `injectionFailure`), `runtime/core/kernel/bootstrap.ts` (PEP 562 `K.__getattr__`, `PATH_HELPERS`/`KIT_SRC`/`GEO_SRC` installation), `runtime/core/dispatcher/plan-call.ts`, `runtime/core/dispatcher/routes.generated.ts`, `runtime/core/engine-api/{view,host,loop}.ts`, `runtime/classes.ts` help text.
- Path and queue layer: `runtime/paths.ts` (three source constants, `pyModuleFile`, injected `__file__` helper), `runtime/core/queue/job-args.ts` (headless `preload` → `--python-expr` imports), `src/tools/run/index.ts` (parameter description), `src/tools/op/loop.ts` (`preload: 'runner'` preset).
- Registry and generation: `runtime/py/modules.json`, `config/routing.json` (`preload` values), `config/contracts.json` if it carries module names, `scripts/gen-routes.mjs`, `scripts/check-routes.mjs`, `scripts/sync_counts.mjs` inputs.
- Python tree: `runtime/py/**` (95 files touch `K.dsh_*_api`), `runtime/py/_facade.py` and 14 facades deleted, `runtime/py/render/view.py` → `runtime/py/render/view/`, package `__init__.py` files, `runtime/` → `dsh_runtime/` rename.
- Blender addon: `extension/dsh_blender_bridge/commands/core/screenshot.py` (read-only capture path imports the view package when the session root is known).
- Gates and configuration: `pyproject.toml` import-linter prefix and the disappearing `_facade` exception, both pyright configs, `npm run check:python-static` scope, `scripts/check-structure.mjs` budgets (the `view.py` compression stops being needed), `npm run check:no-shims` if the facade list shrinks.
- Docs: `docs/操作教程.md` (`preload=`/`K.dsh_*_api` recipes at 5 sites), `docs/配置参考.md`, `docs/architecture.md` (loading section), `docs/EEVEE-工作要点.md` if it cites module loading, `CHANGELOG.md`, and `MIGRATIONS.md` for the renamed surface.
- Ordering: this change retires the `__file__` injection requirements introduced by `fix-cross-platform-paths-and-capture`. That change must be applied and archived first; when it archives, its `plan-op-dispatch` requirement about injected `__file__` is superseded here and should be rewritten to this capability's import-root requirement.
- Protocol surface: `config/gateway.json` (source), `runtime/transport/gateway-schema.generated.ts`, `extension/dsh_blender_bridge/gateway_schema.py`, `runtime/transport/addon-handshake.ts` (validation + `session_ack` handling), `extension/dsh_blender_bridge/protocol.py`, `runtime/transport/gateway-addon-client.ts`, `runtime/http/*` doctor view, `docs/宿主集成-接口契约-v2.3增补.md`, and the protocol count in `AGENTS.md`.
- Blender addon release: 2.1.0 (protocol 13). Because the host rejects a mismatched protocol, every installed addon must be reinstalled; the handshake error already carries that instruction.
- Release line: part of 3.1.0 (the alpha cycle), not a later major version. The renames ship as one breaking change inside the unreleased 3.1.0 line, so no dual-name compatibility window exists.
