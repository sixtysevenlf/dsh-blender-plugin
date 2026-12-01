# Tasks

## 1. 隔离 integration 的持久化 home

- [x] 1.1 新增 `tests/helpers/isolated-home.ts`，导出 `useIsolatedHome(prefix)`：在 `beforeAll` 设置唯一的 `DSH_BLENDER_HOME` 并调用 `resetHomeCache()`，在 `afterAll` 恢复环境、再次清缓存并删除临时目录。把 `tests/integration/js/gateway-lifecycle.test.ts` 和 `tests/integration/js/settings-channel.test.ts` 改为使用它。
  Scope: `tests/helpers/isolated-home.ts`、`tests/integration/js/gateway-lifecycle.test.ts`、`tests/integration/js/settings-channel.test.ts`
  Out: 不改生产 home 解析、`JobStore`/queue、gate 表、测试断言或 integration 并行度
  Verify: `node node_modules/vitest/vitest.mjs run tests/integration/js/gateway-lifecycle.test.ts tests/integration/js/settings-channel.test.ts` 退出 0；`npm run gate -- --only integration` 退出 0；两个测试文件不再写真实 `~/.dsh/dsh-blender/queue/queue.json`。

## 2. 完整验证

- [x] 2.1 在 stack 于 `fix-source-hash-eol` 的分支上跑完整 gate，确认 integration 不再因 home 冲突失败。
  Scope: `openspec/changes/fix-integration-home-isolation/tasks.md`
  Out: 不改代码、生成物、gate 表或 CI；不修 source hash，不处理 issue #116
  Verify: `npm run gate` 26/26 行通过；`openspec validate fix-integration-home-isolation --strict` 输出 valid；`git status --short` 为空。

## Workflow follow-up

- 本 change 是 stack 在 `fix-source-hash-eol` HEAD `6799f77` 上的独立 PR，base 为 `fix-source-hash-eol`；不要直接 base C 或 main。
- 合入 `fix-source-hash-eol` 后，回到该分支重跑完整 gate；通过后再 push source hash 分支、开它的 draft PR。
- 不把本 change 的 test helper 改动塞进 `fix-source-hash-eol` 的 task 2.3 或 C 的 8.4。