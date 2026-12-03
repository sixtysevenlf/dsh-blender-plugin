# Tasks

## 1. 共享 source hash

- [x] 1.1 新增 `scripts/gen/source-hash.mjs`，导出 `sourceSha256(text)`：先把 `CRLF` 和单独的 `CR` 归一化为 `LF`，再按 UTF-8 做 SHA-256。新增 `tests/unit/js/source-hash.test.ts`，用同一段 JSON 的 LF、CRLF、CR 三个版本断言 hash 相同，并断言 CRLF 原始字节 hash 与归一化 hash 不同。
  Scope: `scripts/gen/source-hash.mjs`、`tests/unit/js/source-hash.test.ts`
  Out: 不改任何生成器、生成物或 gate 配置
  Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/source-hash.test.ts` 退出 0；测试明确覆盖 LF/CRLF/CR 三种输入，且包含“原始字节 hash 不同”的反例。不要用 `node scripts/test.mjs unit -- <file>`，它会把整层和过滤串作为 OR 位置参数。

## 2. 接入生成器与检查器并重生成

- [x] 2.1 把所有输出 `source-sha256` 的生成模块改为调用 `sourceSha256`：`scripts/gen-availability.mjs`、`scripts/gen-gateway-schema.mjs`、`scripts/gen-routes.mjs`、`scripts/gen/catalog.mjs`、`scripts/gen/errors.mjs`、`scripts/gen/http-routes.mjs`、`scripts/gen/op-policy.mjs`、`scripts/gen/tools.mjs`、`scripts/gen/vision.mjs`；`scripts/checks/contracts.mjs` 的新鲜度检查也必须使用同一 helper。运行 `node scripts/gen.mjs` 重生成，只接受 provenance 行变化；随后运行 `node scripts/build-extension.mjs` 重建扩展 zip。
  Scope: `scripts/gen-availability.mjs`、`scripts/gen-gateway-schema.mjs`、`scripts/gen-routes.mjs`、`scripts/gen/catalog.mjs`、`scripts/gen/errors.mjs`、`scripts/gen/http-routes.mjs`、`scripts/gen/op-policy.mjs`、`scripts/gen/tools.mjs`、`scripts/gen/vision.mjs`、`scripts/checks/contracts.mjs`、`shared/protocol/*.generated.ts`、`runtime/transport/gateway-schema.generated.ts`、`runtime/core/dispatcher/routes.generated.ts`、`runtime/catalog/data.generated.ts`、`runtime/http/routes.generated.ts`、`blender/addon/dsh_blender_bridge/*_schema.py`、`blender/addon/dsh_blender_bridge.zip`、`contracts/derived/counts.json`、`tests/fixtures/public-contract.json`
  Out: 不改 `contracts/source/*.json` 的字段或语义；不改 gate 行、CI workflow、coverage 配置；不接受 payload 变化；不手改生成物 hash 或 zip
  Verify: `node scripts/gen.mjs --check` 退出 0；`node scripts/build-extension.mjs --check` 退出 0；`npm run gate -- --only build,lint,extension-check` 退出 0；`git diff` 中除 `source-sha256` 和 zip 外没有生成物内容变化；`rg "sourceSha256" scripts/gen* scripts/checks/contracts.mjs` 显示所有 hash 入口都已接入。

- [x] 2.2 修正 `tests/unit/js/kernel-source-characterization.test.ts` 的 `normalize`：除原始 `root`/`home` 外，同时替换 `JSON.stringify(root).slice(1, -1)` 和 `JSON.stringify(home).slice(1, -1)`；用修复后的归一化重算并更新 `tests/fixtures/paths-characterization.json` 的 `kernelBootstrapSha256`。
  Scope: `tests/unit/js/kernel-source-characterization.test.ts`、`tests/fixtures/paths-characterization.json`
  Out: 不改 kernel 生成逻辑、不改其他 characterization 值、不放宽或删除断言
  Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/kernel-source-characterization.test.ts` 在当前嵌套 worktree 退出 0；测试文档说明新 fixture hash 是由修复后的归一化得到的。

- [x] 2.3 把 `scripts/gen-py-versions.mjs` 的 `sha256(file)` 和 `entryDigest()` 改为使用归一化文本 hash（需要时从 `scripts/gen/source-hash.mjs` 导出归一化 helper）；运行 `node scripts/gen-py-versions.mjs` 重算 `config/py-versions.json`，只接受 `sha256` 字段变化。
  Scope: `scripts/gen/source-hash.mjs`、`scripts/gen-py-versions.mjs`、`config/py-versions.json`
  Out: 不改 `__version__`、不改 Python 源码、不改其他 config、不删除模块、不放宽 `--check`
  Verify: `node scripts/gen-py-versions.mjs --check` 退出 0；`npm run gate -- --only finalization` 退出 0；`git diff -- config/py-versions.json` 只出现 `sha256` 值变化，`version` 与模块集合不变。

- [x] 2.4 修正 `kernel-source-characterization` 的跨平台归一化：当前 Windows fixture 是 `cd39d207...`，Linux CI 实际算出 `c5198869...`。在 `normalize` 中统一 checkout root/home 之外嵌入的平台路径和分隔符（或等价的 canonical 文本），重算 fixture；不得按平台分支、跳过断言或改 kernel 生成逻辑。
  Scope: `tests/unit/js/kernel-source-characterization.test.ts`、`tests/fixtures/paths-characterization.json`
  Out: 不改 kernel 生成逻辑、不改其他 characterization 值、不按平台分支/跳过、不放宽断言、不改 gate/CI
  Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/kernel-source-characterization.test.ts` 退出 0；`npm run gate` 26/26；推送后 CI `Gate (ubuntu)` 和 `Gate (coverage)` 不再因该测试的 hash 断言失败。

## 3. 完整验证

- [x] 3.1 在本 PR 的 CI 上完成最终验证：确认 Windows/Linux 的 provenance 一致，且 kernel characterization 不再跨平台分叉。
  Scope: `openspec/changes/fix-source-hash-eol/tasks.md`
  Out: 不改代码、生成物、gate 表或 CI；不修 alpha-2c 的既有失败或其他 characterization 失败
  Verify: `npm run gate` 26/26 行通过；`node scripts/gen.mjs --check` 退出 0；`openspec validate fix-source-hash-eol --strict` 输出 valid；`git status --short` 为空；推送后 CI `Gate (ubuntu)` 和 `Gate (coverage)` 中不再出现本 change 范围的失败（其他 C 既有失败不计入本任务）。

## Workflow follow-up

- fix 分支必须从 alpha-2c 的 HEAD `1810d12` 切出，保留 C 的 229 个 commit；不要从落后的 `main` 切，也不要把 fix 直接合入 main。
- PR #119 已存在（draft，base `feat/gateway-topology-3-1`）；2.4 完成后更新同一个 PR，不要另开 PR。
- 2.4 单独提交 test/fixture；3.1 必须在 CI 确认 kernel 失败消失后再勾选。`Gate (ubuntu)` 和 `Gate (coverage)` 中的其他失败是 C 的既有基线，不在本 change 处理。
- 合入 C 分支后，PR #118 的 CI 会重跑；8.4 仍保持 open 直到 CI 绿，之后再归档 alpha-2c。
- 本 fix 只处理文本 hash / characterization fixture 的跨平台确定性；issue #116 的 BOM、coverage 阈值、linux-preview 和 C 的语义改动均不在本 change。
