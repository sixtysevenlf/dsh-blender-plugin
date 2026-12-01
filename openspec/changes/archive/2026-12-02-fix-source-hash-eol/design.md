# Design

## Context

见 proposal.md - Why。当前生成器的 source hash 直接对 `fs.readFileSync` 的原始字节做 SHA-256：`scripts/gen-availability.mjs`、`scripts/gen/errors.mjs`、`scripts/gen/op-policy.mjs` 等模块都是这个模式，`scripts/checks/contracts.mjs` 的新鲜度检查也独立重复了同样的原始字节计算。仓库的 `.gitattributes` 是 `* text=auto eol=lf`，index 存 LF；但 Windows 工作区可能有 CRLF，Linux CI checkout 是 LF，因此同一份声明会产生不同 provenance。

## Goals / Non-Goals

**Goals:**

- 让 `source-sha256` 对 `CRLF`、`LF` 和单独的 `CR` 产生相同结果。
- 生成器与检查器共享同一套 hash 规则，避免两处逻辑再次分叉。
- 重新生成现有生成物，使 Windows 本地 gate 和 Linux CI 的 `git diff --exit-code` 都通过。
- 让 `config/py-versions.json` 的模块 hash 同样与 checkout 换行无关。
- 保持所有生成 payload、`__version__`、生成入口、gate 行数和公开计数不变。

**Non-Goals:**

- 不修改契约 JSON 的字段或语义。
- 不把 CI checkout 改成 CRLF，也不通过 `.gitattributes` 掩盖问题。
- 不手改 `*.generated.ts` / `*.generated.py` 的 hash，不放宽 `git diff --exit-code`。
- 不把本修复塞进 alpha-2c 的 8.4；本 PR stack 在 C 上，合入 C 后由 C 的 PR #118 重跑 8.4。

## Decisions

### D1：在 hash 前归一化换行，而不是改变 checkout

新增一个共享 helper，例如 `scripts/gen/source-hash.mjs`，导出 `sourceSha256(text)`：

1. 接收已经以 UTF-8 解码的字符串。
2. 执行 `text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')`。
3. 对归一化后的字符串按 UTF-8 编码后做 SHA-256，返回 64 位小写 hex。

选择归一化文本而不是依赖 checkout，是因为开发者可能在 Windows 编辑器里重新保存 CRLF；只修一次工作区不能防止回归。保留 BOM 和其他字节，只改变换行。替代方案是让 CI 也 checkout CRLF，或在 `.gitattributes` 里强制工作区 CRLF；两者都把平台差异藏起来，且会让其他工具继续看到不同字节。

### D2：生成器与检查器必须共用 helper

所有输出 `source-sha256` 的生成模块改为调用 `sourceSha256`，包括但不限于：

- `scripts/gen-availability.mjs`
- `scripts/gen/errors.mjs`
- `scripts/gen/op-policy.mjs`
- `scripts/gen/catalog.mjs`
- `scripts/gen/tools.mjs`
- `scripts/gen/http-routes.mjs`
- `scripts/gen/vision.mjs`
- `scripts/gen-gateway-schema.mjs`
- `scripts/gen-routes.mjs`

`scripts/checks/contracts.mjs` 也 MUST 调用同一个 helper，而不是保留自己的 `createHash(...).update(fs.readFileSync(...))`。如果 helper 只改生成器，本地 `contracts` 检查会反向失败，所以两处必须同批修改。

### D3：只重新生成 provenance 变化的产物

修改 helper 后运行 `node scripts/gen.mjs`。预期 payload 不变，只有受 CRLF 源影响的 `source-sha256` 行变化；至少包括：

- `shared/protocol/availability.generated.ts`
- `shared/protocol/failure-codes.generated.ts`
- `shared/protocol/op-policy.generated.ts`
- `blender/addon/dsh_blender_bridge/availability_schema.py`

因为 `availability_schema.py` 被打进扩展 zip，重生成后 MUST 运行 `node scripts/build-extension.mjs` 重建 `blender/addon/dsh_blender_bridge.zip`；否则 `extension-check` 会因 zip 与源码不一致而失败。

如果重生成后发现其他生成物 payload 变化，必须先解释原因，不能把变化混入本次修复。

### D4：回归测试直接对 LF/CRLF 文本断言

新增一个 unit 测试（建议 `tests/unit/js/source-hash.test.ts`），构造同一段 JSON 的 LF 和 CRLF 版本，断言：

- 两者调用 `sourceSha256` 得到相同 hash；
- 用原始字节直接算出的 hash 与 CRLF 版本不同，证明测试确实覆盖了旧缺陷；
- 单独 `CR` 也得到同一 hash。

测试使用临时字符串，不读取仓库源文件，符合 unit 层规则。

### D5：验证按本地和 CI 两侧进行

本地完整跑 `node scripts/gen.mjs --check`、`npm run gate`，确认 Windows CRLF 工作区通过；CI 的 `Gate (coverage)` 和 `Gate (ubuntu)` 必须在 Linux LF checkout 上通过。C 的 8.4 不修改本 change 的文件；本 change 合入后再 rebase C。

### D6：修正 characterization 的跨平台路径归一化

`tests/unit/js/kernel-source-characterization.test.ts` 的 `normalize` 先只替换了单反斜杠的 `process.cwd()` 和 home；`kernelBootstrap` 用 `JSON.stringify` 嵌入路径，Windows 上实际是双反斜杠，所以 fixture 的 hash 绑定父检出路径。补上 JSON 转义形式后，独立 worktree 通过，但 Linux CI 仍算出 `c5198869...`，而 Windows fixture 是 `cd39d207...`：说明 bootstrap 里还有不随 root/home 替换的平台路径或分隔符。

修复方式是在测试的归一化中把 checkout root/home 及其 JSON 转义形式都替换，并统一/替换 bootstrap 中嵌入的平台路径与分隔符，形成同一份 canonical 文本；再用该 canonical 文本重算 `tests/fixtures/paths-characterization.json` 的 `kernelBootstrapSha256`。这是测试夹具修复，不改变 kernel 生成逻辑；不得按平台分支、跳过断言，或用“只在 Windows 跑”掩盖问题。

### D7：Python 版本冻结也使用归一化文本

`scripts/gen-py-versions.mjs` 有两处原始字节 hash：`sha256(file)` 和 `entryDigest()` 中逐文件 `fs.readFileSync(f)` 的拼接。前者用于包入口，后者用于 `__init__.py` 的多文件摘要。两处都必须改为先按 UTF-8 解码并归一化换行；`entryDigest` 的相对路径和 `\0` 分隔保持不变，只替换文件内容的换行。

修改后运行 `node scripts/gen-py-versions.mjs` 重算 `config/py-versions.json`。预期只改变 engine/view 等 CRLF 入口的 `sha256` 字段，`version`、模块集合和 Python 源码不变；不得通过 bump `__version__` 或删除模块来消除差异。

## Risks / Trade-offs

- **漏改某个生成器** → 用 `rg "source-sha256" scripts` 和 `sourceSha256` 的双向核对；所有计算点必须只剩 helper。
- **测试只证明 helper 正确，未证明所有生成器都接入** → 在验证任务中用 `rg "createHash\('sha256'\).*update\(raw|readFileSync" scripts/gen*` 确认没有旧的原始字节 hash。
- **重生成引入无关 payload 变化** → 先比较 `git diff`，只接受 provenance 行；发现 payload 变化就停止并报告。
- **本地看不到 CI 的 LF 行为** → 在本地生成 LF 临时副本做 helper 单测；最终由 Linux CI 验证真实 checkout。

## Migration Plan

1. 从 alpha-2c 的 HEAD 切出独立 fix 分支，保留 C 的 229 个 commit；不要从落后的 main 切。
2. 在独立分支实现 helper、接入所有生成器和检查器、接入版本冻结器、补回归测试。
3. 运行生成器并提交生成物；确认 payload 未变。
4. 修正 kernel-source-characterization 的平台路径归一化（2.4），更新同一 PR #119。
5. 本地 `npm run gate` 通过后推送，等待 CI；3.1 只在 kernel 失败消失后勾选。
6. 合入 C 分支后，PR #118 的 CI 会重跑；8.4 继续保持 open，等 CI 绿后再收口。
7. 若本修复本身失败，回滚整个独立 commit；不回滚 C 的 8.3。
