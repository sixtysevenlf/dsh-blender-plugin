# Design

## Context

见 proposal.md - Why。`runtime/home.ts` 的 `getHome()` 在进程内缓存首次解析结果；integration 默认没有设置 `DSH_BLENDER_HOME`，所以 `gateway-lifecycle.test.ts` 和 `settings-channel.test.ts` 的 `ensureHomeLayout()` 都落到真实 home。Vitest 默认按文件隔离 worker，但 45 个 integration 文件并行，仍会在同一个真实 queue 文件上竞争。

## Goals / Non-Goals

**Goals:**

- 每个使用 Gateway/JobStore 的 integration 文件有独立的临时 home。
- 在 `getHome()` 首次调用前设置环境并清掉缓存，测试结束后恢复环境、清缓存、删除临时目录。
- 不改变生产 home 解析、queue 持久化或 gate 表。

**Non-Goals:**

- 不把 integration 整体串行化。
- 不给 `JobStore.persist` 加 retry、sleep 或文件锁。
- 不改 `runtime/services/jobs/store.ts` 的生产行为。
- 不扩大 `fix-source-hash-eol` 的 Scope。

## Decisions

### D1：按测试文件使用唯一临时 home

新增 `tests/helpers/isolated-home.ts`，导出 `useIsolatedHome(prefix)`：

1. 用 `fs.mkdtempSync(path.join(os.tmpdir(), prefix))` 建临时目录。
2. 记录原 `DSH_BLENDER_HOME`。
3. 在 `beforeAll` 中设置 `process.env.DSH_BLENDER_HOME`，调用 `resetHomeCache()`。
4. 在 `afterAll` 中恢复/删除环境变量，再次 `resetHomeCache()`，最后删除临时目录。

两个测试文件在模块顶层调用 helper。helper 使用 Vitest 的 `beforeAll`/`afterAll`，而不是 `beforeEach`，因为 `getHome()` 缓存是进程级的；每个文件一个 home 足以隔离并行 worker，也避免每个测试重复创建目录。

### D2：复用已有的 test seam，不新增生产 API

`runtime/home.ts` 已经导出 `resetHomeCache()`，注释明确它是 test-only seam。直接使用它，避免为了测试给 `buildGatewayApp` 增加 `homeDir` 参数或改变生产签名。替代方案是修改 `getHome()` 为每次重新解析；那会改变生产缓存语义，不采用。

### D3：只修这两个共享真实 home 的文件

`job-surface-next.test.ts` 已经用 `mkdtempSync` 建 home 并注入 `JobStore`，不需要改。只改 `gateway-lifecycle.test.ts` 和 `settings-channel.test.ts`，避免把“所有 integration 测试”都重写成同一套 helper。

## Risks / Trade-offs

- **缓存已在模块导入时填充** → helper 在 `beforeAll` 中显式 `resetHomeCache()`，且测试不在模块顶层创建 Gateway。
- **环境变量污染其他文件** → Vitest 默认文件级隔离；`afterAll` 恢复原值并清缓存。
- **临时目录残留** → `afterAll` 使用 `fs.rmSync(home, { recursive: true, force: true })`，失败不掩盖测试结果。

## Migration Plan

1. 在 stack 于 `fix-source-hash-eol` 的独立分支实现 helper 和两个测试文件的改动。
2. 合并到 `fix-source-hash-eol` 后，重跑完整 gate；通过后再开 source hash 的 PR。