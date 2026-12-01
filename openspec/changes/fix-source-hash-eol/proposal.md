# Proposal

## Why

2026-12-01 的 draft PR CI 在 `Gate (coverage)` 的 `build` 阶段失败：`contracts/source/availability.json`、`errors.json`、`op-policy.json` 在 Windows 工作区是 CRLF，而 Linux CI checkout 是 LF；生成器和 `scripts/checks/contracts.mjs` 直接对原始字节做 SHA-256，导致同一份声明在两个平台生成不同的 `source-sha256`。本地 gate 通过、CI 失败，说明当前生成物的 provenance 不是平台无关的。

## What Changes

- 新增共享的 source hash helper，对 UTF-8 源文本先把 `CRLF` 和单独的 `CR` 归一化为 `LF`，再计算 SHA-256。
- 所有输出 `source-sha256` 的生成器统一使用该 helper；`scripts/checks/contracts.mjs` 的新鲜度检查也使用同一规则，避免生成器与检查器再次分叉。
- 重新生成受影响的生成物（至少 `shared/protocol/availability.generated.ts`、`failure-codes.generated.ts`、`op-policy.generated.ts` 和 `blender/addon/dsh_blender_bridge/availability_schema.py`），并重建包含该 schema 的 `blender/addon/dsh_blender_bridge.zip`。
- 增加一个跨换行的回归测试：同一份源文本以 LF 和 CRLF 输入时得到相同 hash；不得通过修改生成物、放宽 `git diff --exit-code` 或改变 CI checkout 来绕过。
- 修正 `kernel-source-characterization` 对 Windows JSON 转义路径的归一化；否则该 characterization 只在父检出路径下通过，独立 worktree 的完整 gate 无法成立。
- 把 `scripts/gen-py-versions.mjs` 的模块入口 hash 也切到归一化文本，并重算 `config/py-versions.json`；否则 Linux CI 的 finalization 行仍会因 engine/view 的 CRLF->LF 差异失败。

## Capabilities

### New Capabilities

- 无。

### Modified Capabilities

- `repo-contracts`: 生成物的 `source-sha256` 以及 `config/py-versions.json` 的模块 hash MUST 与源文件的换行风格无关；生成器、版本冻结器和新鲜度检查器必须使用同一套归一化规则。

## Impact

受影响代码：`scripts/gen.mjs` 及其 `scripts/gen/*.mjs`、`scripts/gen-*.mjs` 中输出 source hash 的模块，`scripts/checks/contracts.mjs`、`scripts/gen-py-versions.mjs`、`config/py-versions.json`，以及重新生成的 `*.generated.ts` / `*.generated.py`。不改变契约 payload、`__version__`、Python 源码、生成入口、gate 表行数或公开计数；不修复 coverage 阈值。
