# Spec Delta

## ADDED Requirements

### Requirement: Package 与 clean-install 是 gate 行

`npm run gate` MUST 包含 `package` 行的 allowlist 检查和 `smoke-install` 行的自包含 clean-install smoke。smoke MUST 在临时目录从 tarball 安装，加载 entry、在 vm 加载 `./client`，并检查 addon zip、vision worker、requirements lock、GPU-DIY 和 vendor helper；smoke 的 fake WS helper 是仓库 dev 工具，MUST NOT 成为包内测试依赖；CI MUST 只通过 gate 执行这些检查。

#### Scenario: tarball 含 tests 或 docs 时 gate 失败

- **WHEN** `package.json#files` 把 `tests/`、`docs/`、`obj/`、`*.pyc`、`*.tsbuildinfo` 或 `client.next.js` 加入发布包
- **THEN** `package` 或 `smoke-install` gate 行失败并列出违规路径，不生成可发布包

#### Scenario: 安装 smoke 缺少运行资产时 gate 失败

- **WHEN** 从 tarball 安装后 entry、client 或任一运行资产无法加载
- **THEN** clean-install smoke 行失败并指出缺失项，CI 不通过

#### Scenario: CI 只通过 gate 运行 package 检查

- **WHEN** 检查 PR workflow
- **THEN** package/allowlist/install smoke 只出现在 gate 行中，workflow 不直接调用额外脚本

### Requirement: Expected-fail 归零且不再豁免

E 结束时 `tests/expected-fail.json` MUST 是显式空 ledger，任何 layer violation MUST 直接失败；checker MUST NOT 接受 owner/expiry 形式的豁免，也 MUST NOT 用 skip、放宽断言或新增条目替代修复。旧的 staleness/ownership 与 no-gate-spawn baseline 由本要求替代；完整 owned 文件仍保留 version 1 和 entries 数组。

#### Scenario: 空 ledger 下出现 violation 即失败

- **WHEN** `node scripts/checks/test-layers.mjs --check` 在空 ledger 下发现任一 layer violation
- **THEN** 命令以非零退出并列出文件、规则和行号，不自动写入豁免

#### Scenario: 旧豁免条目被拒绝

- **WHEN** 有人向 ledger 写入带 owner 或 expiry 的条目
- **THEN** checker 失败并提示 E 之后不允许新增 expected-fail 条目

## MODIFIED Requirements

### Requirement: No second Python failure list exists

tests/unit/python MUST NOT introduce a KNOWN_FAILURES list or any second exemption mechanism; tests/ currently has no KNOWN_FAILURES. Python API failures MUST fail directly instead of being added to `tests/expected-fail.json`; availability uses its corpus and no expected-fail entry.

#### Scenario: Known failures has one home

- **WHEN** tests/ is searched for KNOWN_FAILURES
- **THEN** no match exists; planning and historical change artifacts are not searched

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
