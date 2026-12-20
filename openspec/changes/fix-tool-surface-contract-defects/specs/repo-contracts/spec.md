# Spec Delta — repo-contracts

## ADDED Requirements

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
