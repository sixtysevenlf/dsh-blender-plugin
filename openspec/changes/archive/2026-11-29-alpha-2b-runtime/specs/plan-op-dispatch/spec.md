# Spec Delta

## ADDED Requirements

### Requirement: plan 分派路由来自声明表

`contracts/source/dispatch.json` MUST 保存 Gateway 到 Python 的 42 条 GUI 分派路由（main 7、module 11、ext 24）；`runtime/core/dispatcher/routes.generated.ts` MUST 由 `scripts/gen.mjs` 生成，MUST NOT 再出现手写的 `MAIN_ROUTES`、`MODULE_ROUTES` 或 `EXT_ROUTES`。路由的 `id`、`kind`、`match`、`op`、`prefix`、`strip`、`addr`、`timeoutMs`、`sub`、`preload` 和 `subAliases` MUST 与现有表逐项一致。

#### Scenario: 生成表覆盖 42 条
- **WHEN** 生成器运行
- **THEN** 生成的 GUI 路由总数为 42，分 family 计数为 7/11/24

#### Scenario: 生成物替代手写表
- **WHEN** 搜索 dispatcher 目录
- **THEN** 没有手写的 `MAIN_ROUTES`/`MODULE_ROUTES`/`EXT_ROUTES` 数组，只有生成的表和消费代码

### Requirement: catalog 是 plan op 元数据的唯一源

`contracts/source/catalog.json` MUST 保存 36 个 family 和 239 个 op 的名称、family、描述元数据与顺序；`runtime/catalog/data.generated.ts` MUST 由它生成，`runtime/catalog/data.ts` MUST 被删除。catalog 的公开类型 `PlanFamily`、字段顺序和 `catalogHash` 算法 MUST 保持兼容。

#### Scenario: 计数与哈希不变
- **WHEN** 运行 catalog 契约测试
- **THEN** family 为 36、op 为 239，`catalogHash` 与改造前一致

#### Scenario: data.ts 不存在
- **WHEN** 检查 `runtime/catalog/`
- **THEN** 只有 `data.generated.ts` 和消费它的 `index.ts`，没有手写 `data.ts`

### Requirement: op policy 同时服务 Gateway 与 host

`contracts/source/op-policy.json` MUST 保存 `PLAN_READ_ONLY_OPS`、`PLAN_HOST_LOCAL_OPS`、`PLAN_SESSION_READ_OPS`、`/job`、`/loop`、`/perf`、`/opt`、`/preset`、`/txn`、`/worker`、`/cmd` 的判定列表，以及 `/plan` 的 dry-run 规则。生成的共享投影 MUST 被 `runtime/http`、`runtime/catalog` 和 `src/tools/op/` 同时消费；MUST NOT 在 `runtime/catalog/data.ts`、`runtime/http/lease.ts`、`src/tools/op/read-only.ts` 或 `src/tools/op/session-read.ts` 保留手写列表。

#### Scenario: host 与 Gateway 使用同一只读集合
- **WHEN** 一个 op 被加入只读集合
- **THEN** 运行生成器后，Gateway 的 gate 判定与 host 的只读工具判定同时包含它

#### Scenario: 手写列表被删除
- **WHEN** 检查上述四个文件
- **THEN** 它们 import 生成投影，不包含第二个数组字面量

### Requirement: 缺失或重复的 op 路由使生成失败

生成器 MUST 校验每个 catalog op 恰好有一条分派路由，且每条路由的 `addr`/`sub` 合法；重复 op、没有路由的 op、路由指向未知 addr、以及未登记的 host-local/session-read op MUST 使生成失败。该检查 MUST 与现有 catalog-dispatch parity 门禁共用同一份声明，而不是再维护一份白名单。

#### Scenario: 重复 op 失败
- **WHEN** `dispatch.json` 中同一个 op 出现在两条路由
- **THEN** 生成器报错并列出 op 与两个 route id

#### Scenario: 缺失路由失败
- **WHEN** catalog 中一个非 host-side op 没有任何分派路由
- **THEN** 生成器报错，gate 失败

### Requirement: 工具面声明与计数的唯一来源

`contracts/source/tools.json` MUST 保存 6 个模型工具名和每个工具的 action 集合；`shared/protocol/tool-surface.generated.ts` MUST 由它生成，并被 `src/tools/action-sets.ts` 与计数生成器消费。`contracts/derived/counts.json` MUST 从 `tools.json`、`catalog.json`、`routes.json`、`dispatch.json`、`protocol.json` 和命令注册表派生，不手写 6/36/239/29/23 这组数字。

#### Scenario: 工具 action 变化可追踪
- **WHEN** 一个工具的 action 集合新增一项
- **THEN** 修改 `tools.json` 并生成后，host 的类型/枚举与 counts 同时变化

#### Scenario: 文档计数来自派生值
- **WHEN** 运行计数生成器并检查 public-contract fixture
- **THEN** fixture 的计数字段与 `counts.json` 完全一致
