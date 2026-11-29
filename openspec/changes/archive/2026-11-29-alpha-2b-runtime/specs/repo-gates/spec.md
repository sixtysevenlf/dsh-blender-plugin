# Spec Delta

## ADDED Requirements

### Requirement: gate 表只修改现有行，不增加行数

`scripts/gate.mjs` 的 `ROWS` MUST 保持 32 行。build 行 MUST 改为运行 `node scripts/gen.mjs`，并对全部生成物执行 `git diff --exit-code`；lint 行 MUST 增加 `node scripts/checks/contracts.mjs`；format 行 MUST 覆盖 `contracts/**/*.json`。本 change MUST NOT 通过新增独立 gate 行来接入生成器。

#### Scenario: 行数不变
- **WHEN** `npm run gate -- --list` 输出
- **THEN** 行数为 32，build/lint/format 三行包含上述命令

#### Scenario: 新增行被拒绝
- **WHEN** 有人为 contracts 增加一条独立 gate 行
- **THEN** repo-gates 的行数断言失败

### Requirement: gate 构建行覆盖全部生成物

build 行的 `writes` MUST 列出所有生成物，且同一行的 `git diff --exit-code` MUST 覆盖这些路径。生成器 MUST 在 build 行中先于编译运行；生成失败时不得继续构建。

#### Scenario: 生成物未暂存
- **WHEN** 本地修改源 JSON 并生成，但没有 `git add`
- **THEN** build 行的 git diff 报告不一致，gate 失败

#### Scenario: 生成器失败短路
- **WHEN** `scripts/gen.mjs` 因源 schema 错误退出非零
- **THEN** build 行失败，后续编译不执行

### Requirement: expected-fail 只保留真正属于本 change 的条目

`tests/expected-fail.json` 中 owner 为 `alpha-2b-runtime` 的条目 MUST 只覆盖本 change 实际替代的镜像；其余条目 MUST 用 `test-layers --write` 显式改派到 `alpha-2c-execution`、`alpha-2d-blender` 或 `alpha-2e-host-release`。本 change 归档前 ledger MUST NOT 含 `alpha-2b-runtime` 条目，且 MUST NOT 通过新增豁免、删除测试或放宽断言来清空条目。

#### Scenario: 归档前 ledger 为空
- **WHEN** 运行 `node scripts/checks/test-layers.mjs --check` 并读取 ledger
- **THEN** 没有 owner=alpha-2b-runtime 的条目

#### Scenario: 非本 change 条目被重派
- **WHEN** 一个 route/gate 镜像的替代物属于 D 或 E
- **THEN** 该条目的 owner 被显式改为对应 change，而不是删除

### Requirement: 测试改写不等于删除

本 change MUST 改写被生成物替代的源读取/镜像测试，使其消费生成的公开投影；MUST NOT 删除测试文件来消除 expected-fail。只有当一个行为的替代测试或 gate 行已经存在，并且该文件在 expected-fail 中的条目被同批移除时，才允许删除该文件的旧断言。

#### Scenario: 源读取测试改为消费生成物
- **WHEN** 一个测试原本读取 `runtime/http/routes/index.ts` 的文本来断言 29 条路径
- **THEN** 它改为 import 生成的 `CONTRACT_ROUTES` 并断言长度与内容，测试文件仍存在

#### Scenario: 没有替代物时不得删除
- **WHEN** 一个测试覆盖的行为尚无生成投影或新测试
- **THEN** 该测试保留，只把 expected-fail owner 改派给后续 change
