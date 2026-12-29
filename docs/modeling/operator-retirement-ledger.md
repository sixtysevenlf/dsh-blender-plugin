# 旧建模算子迁移与退役台账

[旧建模算子清单](legacy-operator-inventory.md) · [逐项台账](../../tests/fixtures/modeling/operator-retirement.json) · [1.33 迁移候选审计](operator-retirement-audit.md) · [独立审计脚本](../../scripts/modeling-migration-audit.mjs) · [离线校验](../../tests/unit/python/test_modeling_migration_ledger.py) · [职责与合流](parallel-ownership.md)

本页对应[任务 8.1](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)与[算子面规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-operator-surface/spec.md)的“逐能力替代验收后旧入口立即退役”。台账是版本化数据文件，本文解释字段口径、变更管制与当前限制。**截至本版本，真实开发者未对任何旧建模 op 作出退役或延期授权；218 条记录全部为未验待定，没有任何条目可调用 retired，也没有任何延期被当作批准。**

## 1.33 迁移候选审计（保留原 8.1 记录）

[任务 1.33](../../openspec/changes/integrate-modeling-workflow-boundaries/tasks.md) 在**不改动**本页所述 218 条逐项对照、冻结基点、审批签字与 `change_control` 记录的前提下，于同一夹具新增顶层 `migration_audit`，并由独立脚本 `scripts/modeling-migration-audit.mjs --check` 防漂移复算；完整逐项审计与需用户决策的具体集合见 [旧建模算子迁移候选审计](operator-retirement-audit.md)。

| 审计事实 | 值 |
| --- | --- |
| 新声明动作 | 62 个：H host-local 8、P blender-session 48、C pure-compute 6（生成 enum 62、Python registry P 48、目录 8 H + 48 P + 6 C） |
| 真实公开接线 | 62 个：8 个 H 任务动作 + `dispatch.py` 48 个 P 动作 + Host `pure-transport.ts`/`modeling-compute.ts` 6 个 C 纯计算读动作；未公开接线 0 个（均受 rollout/就绪/证据门控） |
| 旧名保留 | 218 条全部仍可定位（catalog 149／ops 58／dispatch 7／source 4），未改名、未删除任何旧入口 |
| 候选关系 | public_replacement_candidate 29；kernel_replacement_candidate 0；partial_or_composed 35；none 154 |
| 需用户决策 | 22 项非互补旧项存在具体替代候选但缺完整证据与批准，已逐项列出证据、缺证理由、未迁调用者与阻塞，不得自动退役 |
| 互补保留 | 10 项（1.7 互补分类）逐项列出互补差异，不进入退役决策 |
| 退役/批准/延期 | retired 0；approved 0；deferred 0；wave1 0 |

1.33 不授予审批、不激活替代项、不伪造延期；测试或孤立内核存在不等于六项验收证据齐全。`operator-migration.md` 仍由 8.4 join owner 维护，本审计不改动该文件。

## 版本与基线

| 项 | 值 |
| --- | --- |
| 台账版本 | `version = 1`，`task = 8.1` |
| 1.7 清单 | [legacy-operator-inventory.json](../../tests/fixtures/modeling/legacy-operator-inventory.json)，基线 `2f08157b4f4e4748cd9fee3e6b01df456bf559a2`，239 个目录槽（160 纳入、79 排除），共 218 条记录 |
| 黄金夹具 | [legacy-geometry-golden.json](../../tests/fixtures/modeling/legacy-geometry-golden.json) 与 [legacy_geometry_semantics.py](../../tests/integration/blender/modeling/legacy_geometry_semantics.py)，覆盖 `bevel`、`boolean`、`mirror`、`array`、`join`、`shade_auto` 六组旧语义 |
| 冻结接口 | [modeling.json](../../contracts/source/modeling.json) 与 [interface-freeze-v1.md](interface-freeze-v1.md)：17 个候选动作名，状态 `declaration-only`，尚未注册 |
| 复验记录 | 1.7 的 `review_run`：基线 `53bff48c1838f7e4caa47b3c16beef9866af86ab`，Blender `4.2.23 LTS (d0cbe84903e8)`，两次新建工厂进程，每次 51 个观察点 |
| 视觉边界 | DNN `vision_*` 共 8 条历史排除项，加 [contract-generation.json](../../tests/fixtures/modeling/contract-generation.json) 的 `vision_infer` 合流增量，均不在台账 `operators` 中 |

台账 `operators` 与 1.7 清单逐条一一对应：每条保留原始 `legacy` 快照（`effects`、`source`、`mode`、`access`、`consumes`、`classification`、`candidate`、可选 `variants` / `golden_case` / `review` 等）和 `inventory_ref`。多个入口可能指向同一实现，218 条记录不是 218 个独立能力。

## 分类口径与当前数量

| 类别 | 中文 | 数量 | 口径 |
| --- | --- | ---: | --- |
| `equivalent_replacement` | 等价替代 | 0 | 已具备真实语义、结果、错误、副作用、输出结构与调用者迁移验收证据，并经用户明确批准；当前无条目达到 |
| `semantic_correction` | 语义修正 | 1 | 旧语义存在明确缺陷，需单独修正并声明 breaking；当前仅 `geometry.geo.join`（黄金记录 `legacy_join_discards_world_transform`，归 8.4） |
| `complementary_retention` | 互补保留 | 10 | 输出结构或持久性有独立用途，保留为正式能力；不得按同义入口合并或删除 |
| `pending_organization` | 待整理 | 207 | 1.7 仅有候选方向或待核状态，尚未完成替代验收、目标未冻结或证据不足；保持旧实现 |

按 1.7 的 `classification` 直接映射：`complementary` 进互补保留，`correction` 进语义修正，其余 `candidate` / `pending` 在未验前一律留在待整理。测试拒绝未知类别、`重复` / `duplicate` 等泛泛状态，也拒绝把互补能力标成可退役替代。

## 目标新名与候选标记

1.7 明确“不承诺新名称、波次、批准或等价结论”。因此台账不编造 8.2–8.9 的新动作名：

- 仅当旧条目与冻结 v1 的 17 个候选动作有直接语义对应时，`target_new_name` 填冻结名，`target_name_status = frozen_v1`。当前共 3 条：`geometry.geo.bevel`、`geometry.blockout._add_bevel` 对应 `modeling_bevel_add`（保留 live 与显式 bake 两种持久性）；`geometry.geo.boolean` 对应 `modeling_boolean_add`（默认保留切割体，显式固化才可能消费）。冻结名仍是 `declaration-only` 候选动作，不等于已实现或已验收。
- 互补保留且没有直接冻结名的条目为 `target_new_name = null`、`target_name_status = retained`，共 7 条。
- 其余未命名条目为 `target_new_name = null`、`target_name_status = unassigned`，共 208 条，并保留 `candidate_direction`、`candidate_task` 与 `candidate_note`，来源是 1.7 的候选方向映射（8.2–8.9、第 6 组、第 4/7 组或未定）。
- 若后续版本引入任何不在 `baseline.frozen_actions` 的新名，必须标 `target_name_status = candidate`；测试会把伪装成 `frozen_v1` 的未冻结新名判为失败。

## 语义证据与证据等级

每条 `semantic_evidence` 至少包含 `inventory_source`（仓库相对路径与行号）、`effects`（1.7 原记录）、`inventory_evidence`、`evidence_kind` 与 `acceptance`。`acceptance` 当前全部为 `unverified`，`retirement_evidence` 全部为 `null`。

| 证据等级 | 数量 | 含义 |
| --- | ---: | --- |
| `source_static` | 194 | 仅来自 1.7 对源码与 `effects` 的静态记录；不等于运行时语义验收 |
| `blender_golden_fixture` | 6 | 引用 1.2 真实 Blender 黄金夹具与旧语义测试；证明旧行为，不代表新实现已等价 |
| `blender_review` | 18 | 引用 1.7 对 `needs_review` 分支的两次真实 Blender 复验；结果包含失败、部分写入、陈旧缓存与未确认分支，不代表替代通过 |

只有补齐六项验收检查（`semantic_comparison`、`result_equivalence`、`error_contract`、`side_effects`、`output_structure`、`caller_migration`）并写入完整 `retirement_evidence`，才可能进入 `verified_pending_approval`；再取得真实开发者批准与第二人复核后，才可能转 `retired`。测试用合成副本验证：缺任一检查、缺用户批准、批准人为模型/Agent、缺第二人或复核人与作者相同、延期冒充批准，均被拒绝。

## 调用者清单

`callers` 记录仓库中真实的静态引用/调用位置（`path`、`line`、`kind`），`caller_status` 为 `found` 或 `none_found`。当前共 1778 个调用点，198 条有调用者，20 条在扫描范围内未找到调用者；未找到不代表外部无调用者，只表示本仓库当前静态扫描未命中。

扫描范围与规则：

- 扫描 `blender/python/dsh_blender_runtime/`、`src/`、`runtime/`、`scripts/`、`tests/`、`skills/`、`docs/`（排除 `docs/archive/`）以及 `cordis.patch.yml`、`AGENTS.md`、`README.md`。
- 排除定义/导入行、字典注册表、派发表、生成物、`contracts/`、`shared/protocol/`、`runtime/catalog/`、`openspec/`、`tests/fixtures/`、历史清单文档与清单单测本身，避免把登记或自引用当成调用者。
- 具名 plan op 用词边界匹配；通用短名（如 `status`、`help`、`evidence`、`report`、`verify`、`ledger`）只接受显式 `blender_op(op=...)` / `blender_rt_plan(op=...)`、Host plan 分支或策略测试等上下文，并补充 5 个经人工核对的具体调用点（例如 `src/tools/op/plan.ts` 的默认 `status` 与 `report` 分支、`runtime/core/dispatcher/plan-call.ts` 的 `evidence` 预处理、`src/tools/op/opt.ts` 的 `opt` 帮助分支）。
- Python 侧按模块别名、`geometry.geo.<key>` 或同模块直接调用匹配；`opt` 按 `opt_analyze` / `opt_join` 与 Host 分支匹配。

调用者清单是迁移验收输入而非运行时遥测；退役前必须逐项迁移并更新证据，不得以“没有在文档里看到”推断无调用者。

## 波次、状态与批准

| 字段 | 当前值 | 说明 |
| --- | --- | --- |
| `wave` | `unassigned` 208；`not_applicable` 10 | 互补保留项不排退役波次；其余未验未批，不排入 `wave1`（8.10）或 `later`（8.11）。未获证据与批准却标 `wave1`/`later` 会被测试拒绝 |
| `status` | `pending_verification` 218 | 全部未验待定；`retired` 仅允许已验的等价替代或语义修正且证据、批准齐全 |
| `approval_status` | `pending_user` 218 | 待真实开发者决定；`approval` 全为 `null`，`deferral` 全为 `null` |
| `retired` / `approved` | 0 / 0 | 无任何退役或批准记录 |

**双人变更管制**（`change_control`）：

1. 退役批准必须来自真实开发者（`approver_kind = real_developer`），带可追溯来源；模型、Agent、助手或 worker 不得批准，也不得自批准延期。
2. 批准对象必须含互不相同的作者与复核人（`author_id != reviewer_id`），即双人复核；`scope` 必须是 `retirement`。
3. `deferral` 使用独立 `scope = deferral`，同样需真实开发者批准与双人复核，但**延期不是退役批准**：带延期记录的条目不得同时为 `approved` 或 `retired`；`approval_status = deferred` 不是合法枚举值，会被拒绝。
4. 当前 `recorded_approvals` 与 `recorded_deferrals` 均为空；任何新增批准都必须更新台账、文档与测试，并保留原话来源、范围与负责人。

## 如何更新与验证

1. 先改 [operator-retirement.json](../../tests/fixtures/modeling/operator-retirement.json) 与 [test_modeling_migration_ledger.py](../../tests/unit/python/test_modeling_migration_ledger.py) 的期望，再按任务 8.2–8.9 取得真实语义对照、错误、副作用、输出结构与调用者迁移证据；不得在 8.1 未验先删旧实现。
2. 只有证据齐全且用户明确批准后，才可把条目从 `pending_verification` 推进到 `verified_pending_approval` / `approved_not_retired` / `retired`，并由集成 owner 在对应波次重新生成目录与路由；DNN `vision_*` 永不进入本台账待退役集合。
3. 按仓库测试分层执行 `npm run test:python -- tests/unit/python/test_modeling_migration_ledger.py`；该单测只读取 `tests/fixtures`，不读取产品源码、配置或文档。文档链接与路径检查按仓库门禁执行。

## 当前局限

- 8.1 台账的 `target_new_name` 仍保持原 1.7 口径（仅 3 条对应冻结 v1、208 条未命名）；1.33 的具体新动作对应记录在 `migration_audit.entries`，不反向改写 8.1 的逐项字段或冻结基点。
- 62 个新声明动作均已公开接线（8 H + 48 P + 6 C），但公开路径仍受 rollout/就绪/证据门控；8.8 配方适配器与 `first_party_recipes.py`、`test_modeling_no_private_bypass.py` 已存在，仍缺生产 caller 绑定（`bound_recipe_call` 仅在测试中出现，生产入口回退旧路径）；8.9 目录发现与 `catalog-usability.test.ts` 已存在，仍缺真实 Blender 的 `catalog_help_smoke.py`。
- 194 条证据仅为源码静态记录，18 条真实复验含失败/部分写入/未确认分支，6 条黄金只证明旧语义；没有任何替代等价验收证据。测试通过或孤立内核存在不等于六项验收证据齐全。
- 调用者清单来自静态扫描，未覆盖运行时动态拼接、外部仓库或未入库脚本；20 条记录未命中调用者。1.33 逐项列出未迁移真实调用者路径与参考引用数量，未把“无命中”当作外部无调用者。
- 真实开发者未作任何退役或延期授权；本页、`migration_audit` 与夹具不授予任何模型或 Agent 自批准权限。22 项需用户决策集合已在审计产物中逐项列出，等待真实开发者决定与双人复核。
