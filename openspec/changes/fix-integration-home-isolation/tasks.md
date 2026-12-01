# Tasks

## 1. 隔离 integration 的持久化 home

- [x] 1.1 新增 `tests/helpers/isolated-home.ts`，导出 `useIsolatedHome(prefix)`：在 `beforeAll` 设置唯一的 `DSH_BLENDER_HOME` 并调用 `resetHomeCache()`，在 `afterAll` 恢复环境、再次清缓存并删除临时目录。把 `tests/integration/js/gateway-lifecycle.test.ts` 和 `tests/integration/js/settings-channel.test.ts` 改为使用它。
  Scope: `tests/helpers/isolated-home.ts`、`tests/integration/js/gateway-lifecycle.test.ts`、`tests/integration/js/settings-channel.test.ts`
  Out: 不改生产 home 解析、`JobStore`/queue、gate 表、测试断言或 integration 并行度
  Verify: `node node_modules/vitest/vitest.mjs run tests/integration/js/gateway-lifecycle.test.ts tests/integration/js/settings-channel.test.ts` 退出 0；`npm run gate -- --only integration` 退出 0；两个测试文件不再写真实 `~/.dsh/dsh-blender/queue/queue.json`。

- [ ] 1.2 把其余构造 Gateway 的 integration 文件接入同一隔离路径：`gateway-addon-channel.test.ts` 顶层调用 `useIsolatedHome('dsh-gateway-addon-')`；`jobs-store-wiring.test.ts` 删除 `vi.hoisted`/手写 `beforeAll`，改用 `useIsolatedHome('dsh-jobs-wiring-')` 以获得恢复和清理。`job-surface-next.test.ts` 已注入临时 `JobStore` 并删除目录，不改。
  Scope: `tests/integration/js/gateway-addon-channel.test.ts`、`tests/integration/js/jobs-store-wiring.test.ts`
  Out: 不改生产代码、`job-surface-next.test.ts`、测试断言或 helper API
  Verify: `node node_modules/vitest/vitest.mjs run tests/integration/js/gateway-addon-channel.test.ts tests/integration/js/jobs-store-wiring.test.ts` 退出 0；`npm run gate -- --only integration` 退出 0；这两个文件不再读写真实 `~/.dsh/dsh-blender`。

## 2. 完整验证

- [ ] 2.1 在当前 worktree 准备可用的 `.venv` 后跑完整 gate。可以在本 worktree 把外层 `fix-source-hash-eol\.venv` 链接为 `.venv`（环境操作，不提交）；`PYTHON` 只满足 gate 的 `requires`，不能解锁 `extension-typecheck` 的 pyright 配置。
  Scope: `openspec/changes/fix-integration-home-isolation/tasks.md`
  Out: 不改代码、生成物、gate 表或 CI；不提交 `.venv`；不修 source hash，不处理 issue #116
  Verify: `Test-Path .venv` 为 True；`npm run gate` 26/26 行通过；`openspec validate fix-integration-home-isolation --strict` 输出 valid；`git status --short` 为空。

## Workflow follow-up

- 本 change 是 stack 在 `fix-source-hash-eol` HEAD `6799f77` 上的独立 PR，base 为 `fix-source-hash-eol`；不要直接 base C 或 main。
- 1.1 已提交 b08f417；1.2 单独提交；2.1 已因完整 gate 未通过而重新打开，不要在 1.2 完成前勾选。
- 合入 `fix-source-hash-eol` 后，回到该分支重跑完整 gate；通过后再 push source hash 分支、开它的 draft PR。
- 不把本 change 的 test helper 改动塞进 `fix-source-hash-eol` 的 task 2.3 或 C 的 8.4。