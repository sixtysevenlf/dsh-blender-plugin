# Spec Delta

## ADDED Requirements

### Requirement: Package 与 clean-install 是 gate 行

`npm run gate` MUST 包含 `package` 行的 allowlist 检查与 `smoke-install` 行的自包含 clean-install smoke。smoke MUST 在临时目录从 tarball 安装并实际加载 entry、在 vm 中 materialize `./client` factory 并断言 `apply`/`inject`/`__selftest`；只做语法/loader 检查或读取仓库 `lib/` 不算通过。smoke MUST 检查 addon zip、vision worker、requirements lock、GPU-DIY 和 vendor helper，缺任一资产（含 helper）MUST 失败，不得 skip 成功；fake WS helper 不得进包；CI MUST 只经 gate 执行。诊断测试 MUST 使用 fixture tarball 删除 GPU-DIY/client/zip 并断言结构化失败含缺失路径、修复方向和 no raw ENOENT。

#### Scenario: tarball 含 tests 或 docs 时 gate 失败

- **WHEN** `package.json#files` 把 `tests/`、`docs/`、`obj/`、`*.pyc`、`*.tsbuildinfo` 或 `client.next.js` 加入发布包
- **THEN** `package` 或 `smoke-install` gate 行失败并列出违规路径，不生成可发布包

#### Scenario: 安装 smoke 缺少运行资产时 gate 失败

- **WHEN** 从 tarball 安装后 entry、client 或任一运行资产无法加载
- **THEN** clean-install smoke 行失败并指出缺失项，CI 不通过

#### Scenario: fixture tarball 缺失资产给出结构化诊断

- **WHEN** 测试从 fixture tarball 删除 GPU-DIY、client 或 addon zip 后运行诊断
- **THEN** 失败结果是结构化诊断，包含缺失路径和修复方向，不包含未处理 ENOENT，也不能只用手工验证

#### Scenario: smoke 真正加载 entry 与 client factory

- **WHEN** clean-install smoke 从 tarball 安装包
- **THEN** 它 import 安装目录的 entry，并在 vm 中调用安装目录的 client factory，断言 `apply`/`inject`/`__selftest`；仅 `node --check` 或只检查 loader 描述不通过

#### Scenario: vendor helper 缺失不是 skip

- **WHEN** 运行 smoke-install 的门禁环境缺少 vendor helper
- **THEN** gate 行失败或明确 blocked 并指出缺少的 helper；不得打印 `SMOKE vendor skipped` 后成功，PR/release gate 不因跳过而变绿

#### Scenario: CI 只通过 gate 运行 package 检查

- **WHEN** 检查 PR 和 release workflow
- **THEN** package/allowlist/install smoke 只出现在 gate 行中，workflow 不直接调用额外脚本

#### Scenario: release workflow 不得直跑 smoke

- **WHEN** release workflow 直接调用 `npm run smoke:install` 或等价脚本
- **THEN** workflow-coverage 检查失败，要求改成 gate 行

### Requirement: Expected-fail 归零且不再豁免

E 结束时 `tests/expected-fail.json` MUST 是显式空 ledger，任何 layer violation MUST 直接失败；checker MUST NOT 接受 owner/expiry 形式的豁免，也 MUST NOT 读取 ledger entries 作为 expected map，任何非空 entries MUST 直接失败，MUST NOT 用 skip、放宽断言或新增条目替代修复。`--write` 只能输出本地诊断，MUST NOT 写 tracked fixture 后让后续 `--check` 通过。旧的 staleness/ownership 与 no-gate-spawn baseline 由本要求替代；完整 owned 文件仍保留 version 1 和 entries 数组。ledger 形状 MUST 严格校验，缺失或畸形直接失败，不得归一成空 ledger。

#### Scenario: 缺失或畸形 ledger 失败

- **WHEN** `tests/expected-fail.json` 缺失、`version` 不为 1 或 `entries` 不是数组
- **THEN** `node scripts/checks/test-layers.mjs --check` 以非零退出并指出 ledger 路径/字段，不把它当作空 ledger 继续扫描

#### Scenario: 空 ledger 下出现 violation 即失败

- **WHEN** `node scripts/checks/test-layers.mjs --check` 在空 ledger 下发现任一 layer violation
- **THEN** 命令以非零退出并列出文件、规则和行号，不自动写入豁免

#### Scenario: 旧豁免条目被拒绝

- **WHEN** 有人向 ledger 写入带 owner 或 expiry 的条目
- **THEN** checker 失败并提示 E 之后不允许新增 expected-fail 条目

#### Scenario: 匹配条目也不能压制 violation

- **WHEN** 存在一个 layer violation，同时 ledger 中有一条 file/rule 完全匹配的 entry
- **THEN** `--check` 仍以非零退出并列出该 violation，不把匹配 entry 当作 expected

### Requirement: Web 源级 coverage 不被排除

新增或变更的 `src/surfaces/web` 源 MUST 由 Vitest 源级测试覆盖；测试 MUST import TS 源模块，而不是只加载 `lib/client.js`。无法在 Node/jsdom 源级覆盖的 browser-only 模块 MAY 作为有时限的例外，但 MUST 有明确范围、理由和替代浏览器验证；MUST NOT 降低 global/changed-lines 阈值，MUST NOT 永久排除整个 `src/surfaces/web`。Playwright E2E 是补充验证，不是当前 coverage gate 的替代。

#### Scenario: Web 源测试直接 import 源文件

- **WHEN** 新增或变更 `src/surfaces/web` 中的纯逻辑或 DOM/React-like 组件
- **THEN** 至少有 Vitest 用例直接 import 该源模块，coverage 能归因到该文件；只加载 bundle 的测试不算源级覆盖

#### Scenario: coverage 例外必须可解释

- **WHEN** 某个 browser-only 模块无法在 Vitest/jsdom 中覆盖
- **THEN** 记录模块范围、原因和替代验证，例外有时限；不得用一条永久 exclude 覆盖整个 web 目录

#### Scenario: 降阈值或永久排除失败

- **WHEN** 为了让 PR 变绿而降低 `js.global`/`js.changedLines` 阈值或永久排除 `src/surfaces/web`
- **THEN** coverage review 失败，修复必须补源测试或改为可解释的有时限例外

### Requirement: 平台 E2E 失败必须可观察

Blender 平台 E2E 行 MUST 在断言失败或未预期异常时以非零退出；异常路径 MUST 在行超时内清理自己的 session/display，并记录残留进程；MUST NOT 依赖已删除的 host API，MUST NOT 用强制 kill 无关进程、`process.exit(0)` 或吞异常来报告成功。缺少 Blender、addon zip 或 add-on 安装失败等环境/运行资产路径 MUST 非零退出，或由 gate row 明确标记 blocked/fail，MUST NOT 在记录 FAIL 后调用 `process.exit(0)`。正常路径的 session stop MUST 同样有 timeout 并等待，`stopped` 标志只能在实际 stop 成功后置真；finally 的 Blender/Xvfb 残留检查 MUST 纳入最终 summary/JSON 和退出码，记录失败不得只写日志而不影响退出状态。

#### Scenario: 未预期异常仍清理并退出

- **WHEN** E2E 在断言前抛出异常
- **THEN** 测试记录失败、停止自己的 session/display、以非零退出，并在 row timeout 前结束，而不是先打印 FAIL 再挂起

#### Scenario: 清理失败不得被吞掉

- **WHEN** session/display 清理失败或留下 Blender/Xvfb 进程
- **THEN** E2E 仍以非零退出并报告残留 pid，不把清理失败当作通过

#### Scenario: 缺少运行资产或安装失败不假绿

- **WHEN** E2E 发现 Blender/zip 缺失，或 committed add-on 安装失败
- **THEN** 记录失败并以非零退出（或由 gate 明确 blocked/fail），不调用 `process.exit(0)`；CI 不通过

#### Scenario: 正常路径 stop 也有界

- **WHEN** E2E happy path 调用 registry/session stop
- **THEN** stop 在 timeout 内等待；超时或抛错被 catch/finally 捕获并以非零退出；`stopped` 只在实际成功 stop 后为真

#### Scenario: 残留检查进入最终结果

- **WHEN** finally 检查 Blender/Xvfb 残留
- **THEN** 结果写入最终 summary/JSON 并影响退出码；记录 FAIL 后不会仍以 0 退出

## MODIFIED Requirements

### Requirement: No second Python failure list exists

tests/unit/python MUST NOT introduce a KNOWN_FAILURES list or any second exemption mechanism; tests/ currently has no KNOWN_FAILURES. Python API failures MUST fail directly instead of being added to `tests/expected-fail.json`; availability uses its corpus and no expected-fail entry. `tests/contract/python/test_python_api.py` MUST NOT read `kind:"behavior"` entries or skip failures by address; the `BEHAVIOR_OWNER`/`_behavior_entries` path MUST be removed.

#### Scenario: Known failures has one home

- **WHEN** tests/ is searched for KNOWN_FAILURES
- **THEN** no match exists; planning and historical change artifacts are not searched

#### Scenario: behavior entry cannot skip an API failure

- **WHEN** a Python API test has a matching `kind:"behavior"` ledger entry or calls `_behavior_entries`
- **THEN** the contract test fails instead of skipping that address; any API failure fails directly

## REMOVED Requirements

### Requirement: Expected-fail is checked for staleness and ownership

**Reason**: E 把 22 条全部清除后，owner/expiry/staleness 机制没有可检查的条目；保留它只会让空 ledger 无法通过或诱使新增豁免。

**Migration**: 任何 layer violation 直接失败；`tests/expected-fail.json` 保留为 version 1 的空 ledger，替代行为见“Expected-fail 归零且不再豁免”。

### Requirement: No-gate-spawn baseline is explicit

**Reason**: E 删除或改为纯函数 import 的 10 个 gate-spawn 镜像测试后，不再有需要列出的 no-gate-spawn 条目；空基线由新的“Expected-fail 归零且不再豁免”约束。

**Migration**: 对应检查由 gate 行拥有，任何新的 spawn 直接失败，不进入 baseline。

### Requirement: A-touched surface tests are repaired without new exemptions

**Reason**: B 已移除 `route-contract`/`command-contract` 的旧条目；E 清除 `boundary-governance` 的剩余条目后，该 A/B 过渡态不再存在。

**Migration**: 相关 source-reading 测试移到 integration；contract 层不再接受源码读取；没有新的豁免。

### Requirement: Pre-existing source-text exemptions keep their owner

**Reason**: B 已移除 `route-contract`/`command-contract` 的旧条目，E 清除 `boundary-governance` 的剩余条目后，该 A/B 过渡态不再存在。

**Migration**: B 已移除其条目；`boundary-governance` 的 source-reading 断言迁移到 integration 或改为消费生成投影；ledger 保持为空。
