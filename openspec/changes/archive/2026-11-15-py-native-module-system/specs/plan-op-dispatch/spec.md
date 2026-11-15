# Spec Delta

## REMOVED Requirements

### Requirement: Injected module paths use the Blender-side form

**Reason**: Modules are no longer injected. The package root is announced once in the handshake and the tree is imported with Python's own machinery, so there is no synthetic `__file__` for the host to map and no per-module load for a second path rule to serve.

**Migration**: `K.dsh_*_api` callers use `K.api("<domain>.<module>")`; Python modules import each other; scripts that relied on the injected `__file__` import `dsh_runtime.<domain>.<module>` after the session handshake has installed the root.

### Requirement: A failed module injection names the path it tried

**Reason**: With injection gone there is no injection failure to attribute. The equivalent diagnosis lives in `K.api()` (unknown address names the address, the root and the file tried) and in the addon's `session_ack` (`root_unreadable`, `manifest_mismatch`), both of which report before the first capture rather than during it.

**Migration**: Read the `settings_ack` failure code and its `fix` in `doctor`; an op that fails on a missing package now reports the address and root instead of an injected path.

## MODIFIED Requirements

### Requirement: worker/无头入口与主入口一致

worker/headless 入口对 plan op 必须（SHALL）使用与主入口相同的模块地址与 preload：路由表给出 `<domain>.<module>` 地址，两侧都经 `K.api(addr)` 取分派表，无头脚本由启动方先把包根装进 `sys.path`。不支持的 op 必须返回带 op 名的结构化错误，不得误路由到另一模块或静默给出错值。

#### Scenario: qc_render 走专属 API

- **WHEN** 带 session 调用 `blender_rt_plan(op="qc_render_views", ...)`
- **THEN** worker 路由使用地址 `render.qc_render` 且 `preload` 为同一地址，`K.api("render.qc_render")` 返回该模块的 `API`，结果不是 `unknown op`

#### Scenario: 无映射时明确失败

- **WHEN** worker 路径请求一个没有 headless 映射的 plan op
- **THEN** 回执为 `ok=false`，错误文本包含该 op 名，并提示改走 GUI 通道或先查 catalog；不执行任何几何写入

#### Scenario: 无头脚本自己装根

- **WHEN** 无头进程启动，且从未发生握手
- **THEN** 启动方在同一条 `--python-expr` 里先插入包根再 import 地址，缺少该步时以命名的 `ModuleNotFoundError` 诊断失败
