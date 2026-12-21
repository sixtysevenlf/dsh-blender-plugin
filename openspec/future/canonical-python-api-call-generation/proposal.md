# Proposal — canonical Python API call generation for script snippets (parked)

> Parked future work. This is not an active OpenSpec change and must not be implemented from `openspec/future/`.
> Move it to `openspec/changes/` only when the work starts.

## Why

TypeScript 侧的若干 headless/后台入口直接拼接 Python 脚本片段。2026-12-21 的真实 queued `shots` 验收暴露了 `runtime/core/scripts.ts` 的 `shotsBlock` 调用裸名 `qc_render_views(...)`：headless preload 只执行 `import dsh_blender_runtime.render.qc_render`，不会把模块级函数名绑定到脚本 globals，导致运行时 `NameError`。同时 `try/except` 把异常收成 `DSH_SHOTS {"ok":false,...}`，作业仍以 exit 0 结束；既有单测只断言生成字符串包含 `qc_render_views`，因此没有拦住这个 bug。

`fix-tool-surface-contract-defects` 已按最小充分路线 A 修复 `shotsBlock`，改用唯一 canonical 入口 `K.api("render.qc_render")["render_views"]`，并把 `DSH_SHOTS ok:false` 映射为失败。但这只是修了 `shots` 这一个调用点；只要 TS 仍手工拼接跨模块 Python 调用，未来新增片段仍可能再次写出依赖 preload 裸名或绕过 `K.api` 的代码，而只做子串断言的单测也可能再次放过。

## What Changes

- 为 TS→Python 的跨模块调用收拢一个统一的生成 helper/seam，统一输出 `K.api("<domain>.<module>")["<op>"](...)` 形式；headless preflight/shots、plan-call driver、worker bootstrap 等所有由 TS 生成 Python 的调用点改走该 helper，不再各自手写入口字符串。
- 为生成片段增加结构性回归：测试应执行/解析生成代码或使用共享调用生成器断言，而不只是检查字符串是否包含某个函数名；至少锁定生成脚本不出现 `qc_render_views(` 这类裸名调用，且调用必须经 `K.api`。
- 保持 `K.api` 作为唯一 Python 模块入口（3.1/3.2 约定），不恢复 preload 向脚本 globals 注入公共符号的旧机制，也不在 TS 侧新增 `from ... import ...` 第二入口。
- 不改 Python 算子实现或公开 API 签名；不改 Queue、lease 或六工具契约。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `repo-contracts`: TS 生成的 Python 片段必须统一经 canonical `K.api` 调用生成器，回归测试必须能拦住裸名调用而非只做子串检查。

## Impact

- 影响 `runtime/core/scripts.ts` 及所有由 TS 拼接 Python 调用片段的入口（如 `runtime/core/dispatcher/plan-call.ts`、worker/headless preload 生成处）与对应单测；具体清单在实施前重新核对。
- 不改变 Python 模块公共 API、算子实现、队列语义或本次六工具对外行为；不改变 preload 仅 import 模块的既有约定。
- 属于 9.5 E 修复后的根因加固，不属于 `fix-tool-surface-contract-defects` 的范围，实施时另开独立 change。
