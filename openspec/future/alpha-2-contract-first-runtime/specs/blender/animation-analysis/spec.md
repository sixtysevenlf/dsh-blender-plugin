# Spec Delta

## MODIFIED Requirements

### Requirement: Animation analysis is a separate session-bound family

catalog 必须（SHALL）新增 `animation` 家族，prefix 为 `animation_`，包含 `animation_report`、`animation_selftest` 和 `animation_help`，并标记 `requires_session=true`。`animation_report`/`animation_help` 是 session-read，不是 read-only；`animation_selftest` 允许在临时 collection 创建测试数据并在结束时清理。该家族不得被 host-local vision 短路截获，也不得登记为 `contracts/source/op-policy.json` 的 host family。

#### Scenario: Animation needs a Blender session
- **WHEN** 没有已连接的 Blender，调用 `blender_op(op="animation_report", args={objects:["Cube"]})`
- **THEN** 回执为 `stage=session` 的结构化失败，不返回空指标、不启动 vision worker

#### Scenario: Catalog exposes three ops
- **WHEN** 调用 `blender_op(op="catalog")`
- **THEN** catalog 包含 `animation` 家族及 `animation_report`、`animation_selftest`、`animation_help`，并标明需要会话

#### Scenario: Animation is not a host family
- **WHEN** 检查 `contracts/source/op-policy.json` 与 catalog parity
- **THEN** animation 不被列为 host family，三个 op 由 Blender Python dispatch 覆盖
