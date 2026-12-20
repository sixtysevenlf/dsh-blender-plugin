# Proposal — gitignore-aware gate scanners (parked)

> Parked future work. This is not an active OpenSpec change and must not be implemented from `openspec/future/`.
> Move it to `openspec/changes/` only when the work starts.

## Why

`scripts/check-plan-ids.mjs` 和 `scripts/check-ports.mjs` 各自维护一份手写的 `skipDirs`/`SKIP_DIRS`，与仓库根 `.gitignore` 并不同源。`temp/` 是 gitignored 的诊断/评估产物目录（`design.md` 约定新增证据只留在 `temp/`），但两个扫描器都会遍历它：一旦 `temp/` 里有旧计划 ID 或旧端口文本，`npm run gate` 就会被既有 ignored 证据误拦。

`fix-tool-surface-contract-defects` 的 9.3 只做了最小豁免（把 `temp` 补进两个忽略列表）。这能让当前 gate 通过，但下次新增 ignored 目录或临时目录时还会出现同类漂移。

## What Changes

- 两个扫描器优先以 git 可见文件集作为候选集，例如 `git ls-files --cached --others --exclude-standard`（含未跟踪但不被 ignore 的文件），让 `.gitignore` 成为忽略规则的单一来源。
- 当 `--root` 指向没有 `.git` 的测试 fixture 目录时保留现有文件系统遍历 fallback，避免破坏扫描器单测。
- 保留策略性排除与逐行规则（如 `check-ports` 跳过 `tests/`、`CHANGELOG.md`、`docs/archive` 并放行明确标注历史的行），不改变对产品文件/文档的判定语义。
- 删除不再需要的手写 scratch 目录条目，避免多份忽略列表继续漂移；必要时只保留 git 不可推导的排除项。
- 补 `check-ports` 与 `check-plan-ids` 的忽略目录/未跟踪非忽略文件行为回归。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `repo-gates`: gate 扫描器候选文件集以 `.gitignore`/git 可见文件为准，不再维护会漂移的 scratch 忽略清单。

## Impact

- 影响 `scripts/check-plan-ids.mjs`、`config/plan-ids.json`、`scripts/check-ports.mjs` 与对应 gate 单测。
- 不改变门禁的 enforce 语义、基线或历史行规则；不涉及六个模型工具的产品行为。
- 不属于 `fix-tool-surface-contract-defects` 的范围，实施时另开独立 change。
