# Proposal

## Why

npm run gate 的 integration 行在 Windows 上稳定失败：settings-channel.test.ts 与 gateway-lifecycle.test.ts 使用 ensureHomeLayout() 的默认 home，落到真实的 ~/.dsh/dsh-blender/queue/queue.json；integration 45 个文件并行时多个 worker 同时写同一个 queue 文件，JobStore.persist 的 renameSync 出现 EPERM。两次原样重跑都在同一处失败，说明不是本 change 的偶发问题，而是集成测试没有隔离持久化 home。

## What Changes

- 新增一个 integration 测试 helper：为每个测试文件创建唯一的临时 DSH_BLENDER_HOME，在 getHome() 第一次调用前设置并调用 resetHomeCache()，测试结束后恢复环境并删除临时目录。
- 在 tests/integration/js/gateway-lifecycle.test.ts、settings-channel.test.ts 和 gateway-addon-channel.test.ts 中使用该 helper；把 jobs-store-wiring.test.ts 的手写临时环境改为 helper，以获得恢复和清理。job-surface-next.test.ts 已注入临时 JobStore 并删除目录，不改。
- 不改 runtime/services/jobs/store.ts，不加重试、不串行化 integration、不修改 gate 表，也不放宽任何断言。

## Capabilities

### New Capabilities

- 无。

### Modified Capabilities

- repo-gates: integration 测试在创建 Gateway 或 job 持久化状态时必须使用唯一的临时 home，不能共享真实 ~/.dsh/dsh-blender。

## Impact

仅影响测试辅助代码和四个 integration 测试文件；不改变生产 API、queue 持久化语义、gate 行数或公开计数。