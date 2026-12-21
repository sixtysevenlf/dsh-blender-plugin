# repo-contracts Specification

## Purpose
为跨进程、跨语言的稳定事实提供一个唯一的机器可读声明层，并让所有消费方只使用由该层生成的投影，而不是各自手抄。

## Requirements

### Requirement: 契约声明只有一个源目录

仓库 MUST 在 `contracts/source/` 保存跨进程、跨层或跨语言的稳定事实，至少包括 `protocol.json`、`dispatch.json`、`availability.json`、`routes.json`、`errors.json`、`op-policy.json`、`catalog.json` 和 `tools.json`。同一事实 MUST NOT 在 `config/`、`runtime/`、`src/`、`shared/` 或 `blender/` 中再维护一份手写副本。

#### Scenario: 旧声明文件被迁走
- **WHEN** 本 change 完成
- **THEN** `config/gateway.json`、`config/routing.json` 和 `config/availability.json` 不存在，对应内容只存在于 `contracts/source/`

#### Scenario: 新事实没有第二个源
- **WHEN** 一个开发者新增路由、错误码、op policy 或工具计数
- **THEN** 他只能在 `contracts/source/` 修改对应 JSON，运行生成器后消费方更新

### Requirement: 生成物留在消费方并从唯一入口生成

每个生成物 MUST 位于其消费方目录，文件名以 `.generated.ts` 或 `.generated.py` 结尾，头部包含源文件路径与 source-sha256；生成 MUST 由 `scripts/gen.mjs` 按固定顺序一次完成。生成器 MUST 支持 `--check`，逐字节比对且不写文件。生成物的 payload MUST 只由声明内容决定；provenance 行（源路径、生成入口、source-sha256）MUST NOT 影响 payload。

#### Scenario: 生成物可验证
- **WHEN** 运行 `node scripts/gen.mjs --check`
- **THEN** 所有生成物与源文件哈希一致，退出码为 0

#### Scenario: 手改生成物被拒绝
- **WHEN** 有人直接修改一个 `*.generated.ts` 而不改源 JSON
- **THEN** `--check` 报告不一致并以非零退出，gate 失败

#### Scenario: 只移动或格式化声明文件不改变投影
- **WHEN** 一个声明文件只改变路径或格式化、解析后的字段不变
- **THEN** 重新生成的 payload 逐字节不变，只有 provenance 行变化

### Requirement: 路由声明同时覆盖契约路径与分派路由

`contracts/source/routes.json` MUST 声明 `contractPaths`（对外 29 条路径的有序集合）和 `routes`（实际分派的 23 条 `RouteDef`）。每条路由 MUST 声明 `id`、`handler`、`gate`，并可用 `method`、`paths`、`exact`、`prefix` 描述匹配。生成器 MUST 拒绝重复 id、未覆盖的契约路径、未被任何路由覆盖的路径，以及没有 gate 声明的路由。每个 `handler` 名 MUST 在实现映射中有且只有一个条目，映射也不得出现未被任何路由声明的名字；不一致 MUST 使校验失败，而不是在运行时返回 404 或 500。

#### Scenario: 契约路径未被覆盖
- **WHEN** `contractPaths` 增加一条没有对应 `RouteDef` 的路径
- **THEN** 生成器报错并列出该路径，gate 失败

#### Scenario: 路由缺少 gate
- **WHEN** 一条 `routes` 条目没有 `gate` 字段
- **THEN** 生成器报错，不允许默认放行

#### Scenario: handler 名与实现不一致
- **WHEN** `routes.json` 的某个 `handler` 在 `ROUTE_HANDLERS` 中没有条目，或映射多出一条没有路由声明的名字
- **THEN** `tests/contract/route-gate.test.ts` 失败并指出该名字，不进入运行时

#### Scenario: 29 与 23 的计数可验证
- **WHEN** 生成器运行成功
- **THEN** 生成的契约路径数组长度为 29，生成的分派路由数组长度为 23

### Requirement: op policy 与错误码各自只有一个声明

`contracts/source/op-policy.json` MUST 声明只读、host-local、session-read 以及按路由的 op 判定所需列表；`contracts/source/errors.json` MUST 声明每个失败码的 `stage`、HTTP 状态、`retryable` 与 `fix`。消费方 MUST 使用生成投影，不得在 `runtime/catalog/data.ts`、`runtime/http/lease.ts`、`src/tools/op/` 或 `runtime/vision/dispatch.ts` 再维护手写列表。Python worker 的 op 集合（`runtime/vision/worker/protocol.py`）是 worker 能力表而非策略名单，不属本 change；它由 alpha-2c 收敛。

#### Scenario: 只读集合只有一个来源
- **WHEN** 一个 op 从只读改为可写
- **THEN** 只修改 `op-policy.json` 并运行生成器，运行时与 host 的判定同时改变

#### Scenario: 错误码表可对拍
- **WHEN** 运行契约测试
- **THEN** 生成错误码表与 `errors.json` 的键集合完全一致，没有未知码

### Requirement: 计数从声明派生

`contracts/derived/counts.json` MUST 由 `contracts/source/`、`blender/addon/dsh_blender_bridge/protocol/commands.py` 和 2.1.0 fixture 计算得出，至少包含 6 工具、36 family、239 op、25 registered/26 wire 命令、29 契约路径、23 分派路由、protocol 13 和 addon 2.1.1。`tests/fixtures/public-contract.json` 与文档展示 MUST 消费该派生结果，不得手写这组数字。

#### Scenario: 计数可由生成器重算
- **WHEN** 运行计数生成器两次
- **THEN** 输出字节完全一致，且不读取任何手写计数常量

#### Scenario: 计数与声明不一致
- **WHEN** 声明中的路由数或工具数与已有 fixture 不一致
- **THEN** 契约检查失败并指出具体字段

### Requirement: 生成器与检查器是唯一入口

`scripts/gen.mjs` MUST 是唯一生成入口；`scripts/gen.mjs --check` MUST 从单一源重生成两侧产物并逐字节比对，以此保证跨语言投影一致性。`scripts/checks/contracts.mjs` MUST 检查生成物新鲜度、源文件 schema 和“不得手写生成事实”的名单；它不重复检查跨语言一致性。现有 `gen-routes.mjs`、`gen-gateway-schema.mjs`、`gen-availability.mjs` MUST 变成 `gen.mjs` 的实现细节或被删除，不得继续作为独立入口被 gate 调用。

#### Scenario: 旧入口不再被调用
- **WHEN** 检查 `scripts/gate.mjs` 的 build 行
- **THEN** 它只调用 `scripts/gen.mjs`，不直接调用三个旧生成脚本

#### Scenario: 手写名单被检测
- **WHEN** `runtime/http/lease.ts`、`src/tools/op/read-only.ts` 或 `runtime/vision/dispatch.ts` 出现一段与生成投影重复的字面量
- **THEN** `scripts/checks/contracts.mjs` 在 gate 中失败并指出文件

### Requirement: source-sha256 与换行风格无关

生成物头部的 `source-sha256` 以及 `config/py-versions.json` 的模块 `sha256` MUST 由源文件的 UTF-8 文本内容决定，而不是由工作区的换行字节决定。计算 hash 前 MUST 把所有 `CRLF` 和单独的 `CR` 归一化为 `LF`；除换行外不得改写源文本。生成器、Python 版本冻结器与 `scripts/checks/contracts.mjs` 的新鲜度检查 MUST 使用同一规则。

#### Scenario: Windows CRLF 与 Linux LF 得到相同 hash
- **GIVEN** 同一份契约声明分别以 CRLF 和 LF 保存
- **WHEN** 生成器对两份文本计算 `source-sha256`
- **THEN** 两个 hash 完全相同，生成的 payload 也逐字节相同

#### Scenario: Python 版本冻结不因换行变化
- **GIVEN** 同一份 Python 模块在 Windows 工作区是 CRLF、在 Linux CI 是 LF
- **WHEN** `scripts/gen-py-versions.mjs` 重算 `config/py-versions.json` 并执行 `--check`
- **THEN** 模块 `sha256` 与 `version` 在两边一致，`--check` 退出 0

#### Scenario: 新鲜度检查不因 checkout 换行而失败
- **GIVEN** 仓库 index 保存 LF，Windows 工作区 checkout 为 CRLF，Linux CI 为 LF
- **WHEN** 在任一 checkout 上运行 `node scripts/gen.mjs --check` 和 `git diff --exit-code`
- **THEN** 生成物被判定为最新，命令退出 0

#### Scenario: 旧的手写 hash 不会被接受
- **GIVEN** 生成物头部的 `source-sha256` 是按 CRLF 原始字节计算的，而源文件在 CI 中是 LF
- **WHEN** CI 重新生成并比较生成物
- **THEN** 检查报告 `source-sha256` 不一致并以非零退出；不得通过手改生成物或放宽 diff 检查来通过

### Requirement: 生成契约必须与运行时语义对拍

生成器 MUST 不仅让生成物与声明 JSON 自洽，还 MUST 用运行时真实公开名、DSH 编译后的参数/输出校验器和真实生产者形状做对拍。契约测试 MUST 以运行时 catalog 的 `prefix + op`、实际 `AttachmentRef`、文档化的合法入参为期望值；不得再以生成器自身的局部名算法作为唯一期望来源，否则错误会同时出现在实现与测试中。

#### Scenario: op enum 与运行时公开名对拍

- **WHEN** 契约测试读取运行时 `PLAN_CATALOG`，对每个 family 计算 `prefix + op`，并入 Gateway 元 op `catalog/catalog_help/help_all` 与 `tools.json` 的全部 `opSubactions` 去重
- **THEN** 结果恰为 254 项且与生成 `TOOL_PARAM_SCHEMAS.blender_op.op.enum` 逐项相等；测试同时断言 `audit_help`、`material_scan`、`uv_stats`、`sweep_build` 的真实公开名存在且 `scene/stats/build` 不存在，旧的 `asm_scan` 负例被移除，因为它是真实 assembly op

#### Scenario: 附件输出用真实生产者夹具验证

- **WHEN** 契约测试把 `toAttachment` 的实际对象形状分别作为 `image` 与 `images[]` 放进成功输出，并用 DSH `validateJsonSchemaValue` 检查六个工具
- **THEN** 六个 schema 对 text-only、单对象、对象数组及适用的 receipt-bearing 输出都无错误；裸字符串 image/images 被拒绝

#### Scenario: 文档化的入参夹具由 DSH 实际校验器验证

- **WHEN** 契约测试用 DSH `parameterSchemaSpecToJsonSchema` 与 `validateJsonSchemaValue` 检查公开文档样例
- **THEN** `camera:true`、tune 的 `args:{}`、`shots/expect/hard_exit/gpu/run_id`、preset 的 `data:{"inputs.Roughness":0.4}` 都通过；任何一项从生成 schema 回归丢失都会使测试失败

#### Scenario: action 与子动作矩阵防止静默改派

- **WHEN** 表驱动测试遍历每个 action 的合法子动作及至少一个来自其他 action 的子动作
- **THEN** 合法组合进入对应处理器，跨 action 组合在 host 返回 invalid_params 且不发出后端请求；新增/删除子动作只改 `tools.json` 并重新生成后矩阵与运行时同步

#### Scenario: 生成物偏离源声明时 check 失败

- **WHEN** 运行 `node scripts/gen.mjs --check`，源码或运行时公开名改变但生成物未更新
- **THEN** 生成物哈希或语义对拍测试失败并指出具体工具/字段；不得通过修改测试的期望副本或放宽校验来变绿
