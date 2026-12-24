# Spec Delta

## MODIFIED Requirements

### Requirement: op policy 与错误码各自只有一个声明

`contracts/source/op-policy.json` MUST 声明只读、host-local、host-effect、session-read 以及按路由的 op 判定所需列表；`contracts/source/errors.json` MUST 声明每个失败码的 `stage`、HTTP 状态、`retryable` 与 `fix`，包括 Tripo 的确认/未连接/能力/提交不确定等稳定失败码。消费方 MUST 使用生成投影，不得在 `runtime/catalog/data.ts`、`runtime/http/lease.ts`、`src/tools/op/`、`runtime/vision/dispatch.ts` 或 Tripo adapter 再维护手写策略列表。Python worker 的 op 集合是 worker 能力表而非策略名单，不属本 change。

#### Scenario: 只读集合只有一个来源
- **WHEN** 一个 op 从只读改为可写或从 host-effect 改为只读
- **THEN** 只修改 `op-policy.json` 并运行生成器，运行时与 host 的判定同时改变，host-effect 与只读不会同时命中

#### Scenario: 错误码表可对拍
- **WHEN** 运行契约测试并触发 Tripo 适配层返回的每种失败
- **THEN** 生成错误码表与 `errors.json` 的键集合完全一致，没有未知码，envelope 含稳定 stage/retryable/fix 且不回显密钥

### Requirement: 计数从声明派生

`contracts/derived/counts.json` MUST 由 `contracts/source/`（含 `tripo.json` 的能力投影）、`blender/addon/dsh_blender_bridge/protocol/commands.py` 和 2.1.0 fixture 计算得出，包含工具、family、op、registered/wire 命令、契约路径、分派路由、protocol 与 addon 版本计数。加入 Tripo family 后 family/op 总数以生成器从 catalog 与能力清单算出的值为准；`tests/fixtures/public-contract.json`、公开工具 enum 与文档展示 MUST 消费派生结果，不得把它写死为旧的 36/239 或某个手抄新数字。

#### Scenario: 计数可由生成器重算
- **WHEN** 从一个 Tripo 能力清单版本运行计数生成器两次，再增删一个清单任务条目并重新生成
- **THEN** 同一输入两次输出字节完全一致；清单变化后仅派生计数/投影随之变化并可由声明重算，不读取手写计数常量

#### Scenario: 计数与声明不一致
- **WHEN** 声明中的路由数、工具数、catalog op 或 Tripo manifest 投影与已有 fixture 不一致
- **THEN** 契约检查失败并指出具体字段及派生期望，不能通过手改生成物或旧常量掩盖

#### Scenario: Tripo family 进入派生计数而非挤压其它契约
- **WHEN** 生成器读取加入 `tripo` family 后的 catalog
- **THEN** `counts.json` 的 families/ops 等于运行时可解析的公开 catalog 计数，工具仍为 6、addon registered/wire 与 protocol 计数不变，op enum 与公开名集合对拍通过

### Requirement: 生成契约必须与运行时语义对拍

生成器 MUST 不仅让生成物与声明 JSON 自洽，还 MUST 用运行时真实公开名、DSH 编译后的参数/输出校验器和真实生产者形状做对拍。契约测试 MUST 以运行时 catalog 的 `prefix + op`（含 Tripo manifest 投影）、实际 `AttachmentRef`、文档化的合法入参为期望值；不得再以生成器自身的局部名算法作为唯一期望来源，否则错误会同时出现在实现与测试中。

#### Scenario: op enum 与运行时公开名对拍

- **WHEN** 契约测试读取运行时 `PLAN_CATALOG`，对每个 family 计算 `prefix + op`，并入 Gateway 元 op `catalog/catalog_help/help_all` 与 `tools.json` 的全部 `opSubactions` 去重
- **THEN** 结果与生成 `TOOL_PARAM_SCHEMAS.blender_op.op.enum` 逐项相等，集合包含全部 `tripo_*` 公开名而不是旧的固定 254 项；测试同时断言 `audit_help`、`material_scan`、`uv_stats`、`sweep_build`、`tripo_catalog` 的真实公开名存在且 `scene/stats/build` 不存在，旧的 `asm_scan` 负例不再作为未知名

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
