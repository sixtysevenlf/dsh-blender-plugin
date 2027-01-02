# 旧建模算子迁移与退役台账

[旧建模算子清单](legacy-operator-inventory.md) · [逐项台账](../../tests/fixtures/modeling/operator-retirement.json) · [1.33 迁移候选审计](operator-retirement-audit.md) · [独立审计脚本](../../scripts/modeling-migration-audit.mjs) · [离线校验](../../tests/unit/python/test_modeling_migration_ledger.py) · [职责与合流](parallel-ownership.md)

本页对应[任务 8.1 与 8.11](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)及[算子面规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-operator-surface/spec.md)的“逐能力替代验收后旧入口立即退役”。**218 条旧记录都能定位，尚无一项完成整套替代验收。没有记录退役批准、延期授权或第一波退役项。** [算子迁移记录](operator-migration.md)列出 22 项待决差异和 10 项互补用途。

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

依据[职责与合流约定](parallel-ownership.md)，H 线提供宿主装配、发现和调用证据，P 线提供旧实现与新内核的实测，集成负责人核对共享契约、生成投影和两份迁移文档。`owner` 指向原实现模块，不代填批准人、复核人或延期负责人。8.4 的坐标修正属于[迁移记录](operator-migration.md)中的一个专题。

## 版本与基线

| 项 | 值 |
| --- | --- |
| 台账版本 | `version = 1`，`task = 8.1` |
| 1.7 清单 | [legacy-operator-inventory.json](../../tests/fixtures/modeling/legacy-operator-inventory.json)，基线 `2f08157b4f4e4748cd9fee3e6b01df456bf559a2`，239 个目录槽（160 纳入、79 排除），共 218 条记录 |
| 黄金夹具 | [legacy-geometry-golden.json](../../tests/fixtures/modeling/legacy-geometry-golden.json) 与 [legacy_geometry_semantics.py](../../tests/integration/blender/modeling/legacy_geometry_semantics.py)，覆盖 `bevel`、`boolean`、`mirror`、`array`、`join`、`shade_auto` 六组旧语义 |
| 冻结接口 | [interface-freeze-v1.md](interface-freeze-v1.md) 记录最初 17 个候选名，`baseline.frozen_status` 为 `declaration-only`。现行 [modeling.json](../../contracts/source/modeling.json) 的 62 个声明与公开接线分开核对 |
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

1.7 未承诺新名称、波次、批准或等价结论。以下是 `operators` 的历史口径，查当前候选时须按完整 `id` 连接 `migration_audit.entries`。

- 仅当旧条目与冻结 v1 的 17 个候选动作有直接语义对应时，`target_new_name` 填冻结名，`target_name_status = frozen_v1`。当前共 3 条：`geometry.geo.bevel`、`geometry.blockout._add_bevel` 对应 `modeling_bevel_add`（保留 live 与显式 bake 两种持久性）；`geometry.geo.boolean` 对应 `modeling_boolean_add`（默认保留切割体，显式固化才可能消费）。这 3 条均属互补保留，冻结名只说明当时的关联方向。
- 互补保留且没有直接冻结名的条目为 `target_new_name = null`、`target_name_status = retained`，共 7 条。
- 其余未命名条目为 `target_new_name = null`、`target_name_status = unassigned`，共 208 条，并保留 `candidate_direction`、`candidate_task` 与 `candidate_note`，来源是 1.7 的候选方向映射（8.2–8.9、第 6 组、第 4/7 组或未定）。
- 若后续版本引入任何不在 `baseline.frozen_actions` 的新名，必须标 `target_name_status = candidate`；测试会把伪装成 `frozen_v1` 的未冻结新名判为失败。

以 `1f7cf6f454126f5d744b20766610220dd3ac33da` 为复核基点，1.7、`operators` 和 `migration_audit.entries` 的 218 个 `id`、顺序和实现归属逐项一致。64 条关联给出 106 个旧项与新动作的组合，涉及 36 个不同新动作，全部能在现行契约 `actions[].op` 中定位。其余声明不据名称相似补配。按两类相互独立的口径交叉核对后得到下表。

| 8.1 历史目标状态 | 公开候选 | 部分覆盖或组合 | 暂无对应 | 处理 |
| --- | ---: | ---: | ---: | --- |
| `frozen_v1` 或 `retained` | 7 | 3 | 0 | 10 项均保留互补用途，3 个历史目标名都在对应候选集合内 |
| `unassigned` | 22 | 32 | 154 | 22 项有具体差异待裁决，32 项只覆盖部分步骤，154 项不填替代名 |

例如 `plan.shape_revolve` 可以在原计划名下接入受保护配方，仍无单独对应的新动作。`opt.join` 按组优化，不能与显式消费目标的 `geometry.geo.join` 合并计数。

## 语义证据与证据等级

每条 `semantic_evidence` 至少包含 `inventory_source`（仓库相对路径与行号）、`effects`（1.7 原记录）、`inventory_evidence`、`evidence_kind` 与 `acceptance`。`acceptance` 当前全部为 `unverified`，`retirement_evidence` 全部为 `null`。

| 证据等级 | 数量 | 含义 |
| --- | ---: | --- |
| `source_static` | 194 | 仅来自 1.7 对源码与 `effects` 的静态记录；不等于运行时语义验收 |
| `blender_golden_fixture` | 6 | 引用 1.2 真实 Blender 黄金夹具与旧语义测试；证明旧行为，不代表新实现已等价 |
| `blender_review` | 18 | 引用 1.7 对 `needs_review` 分支的两次真实 Blender 复验；结果包含失败、部分写入、陈旧缓存与未确认分支，不代表替代通过 |

只有补齐六项验收检查（`semantic_comparison`、`result_equivalence`、`error_contract`、`side_effects`、`output_structure`、`caller_migration`）并写入完整 `retirement_evidence`，才可能进入 `verified_pending_approval`；再取得真实开发者批准与第二人复核后，才可能转 `retired`。测试用合成副本验证：缺任一检查、缺用户批准、批准人为模型/Agent、缺第二人或复核人与作者相同、延期冒充批准，均被拒绝。

## 8.1 逐项运行记录（2026-12-30）

复核基点为 `82c661841efa67c792d890653ed68a475ad9fb60`。在[逐项台账](../../tests/fixtures/modeling/operator-retirement.json)中，按完整 `id` 连接 `operators`、`migration_audit.entries` 和 `runtime_observations.entries`。三表与 1.7 原清单顺序一致，各有 218 条。历史 `legacy`、`semantic_evidence`、`callers` 及审批字段原样保留。此前的 194 条静态、18 条专项复核和 6 条黄金记录描述的是原始证据来源。本节单独记录本次能观测到的行为。

| 检查内容 | 如何核对 |
| --- | --- |
| 目标名称 | `target_names` 保存本次审计列出的实际候选动作，`relationship` 区分公开候选、部分组合与无对应。64 项有 106 个关联，涉及 36 个不同新动作。另 154 项没有可声明的目标，保留空数组、`none` 和同 ID 审计行中的具体缺口，禁止据旧名拼出新接口 |
| 样本与范围 | 每行给出实际调用层 `route`、所测输入 `sample`、读数 `observed`、副作用 `effect`、结果 `outcome` 与未覆盖条件 `limit`。由 `group` 追到 `probes` 中的执行环境、脚本 SHA-256 及该组结果摘要 |
| 可复算摘要 | 保持台账顺序按组取 `id`、`route`、`sample`、`observed`、`effect`、`outcome`、`limit`。按键名排序，将记录数组编码为无多余空白、不转义中文的 UTF-8 JSON，计算 SHA-256。单测另行核对目标名与映射类别 |
| 调用者与批准 | 历史引用按 `operators[].callers` 回查，结合下文的定位复核。样本不写 `retirement_evidence`。延期还要检查 `operator_id`、`usage_scope`、`deadline` 和 `owner`，缺少范围或责任人不能当作有效例外 |

12 组记录中，209 条来自隔离 Blender 4.2.23 LTS（`d0cbe84903e8`）工厂 API 或模块测试，另有 7 条真实内部路由和 2 条受控 Host 测试。每个入口取一条主记录。**204 条完成了所列调用，10 条被拒或返回失败，4 条明确不支持或缺少运行环境。** `success` 只表示所列动作执行并核对了返回值，不保证自检、子门、导出、修复结果或视觉质量合格。`route.*` 的七个旧拼写在公开 SDK 均被拒绝，独立 Host 调用得到 `invalid_params`。通过内部计划处理函数和实际 Python 分派到工厂场景时七个目标均执行，其中六个另有公开正名对照。没有验证 GUI 和网关中间件。

- 五项 `shape_*` 委托在解析 `vehicle` 时失败。`vehicle_sections` 和 `human_spec` 都在解析 `img` 时失败。`face_selftest` 的零误差正例被错误判退。`generator_selftest` 在新工厂子进程中出现导入失败，退出码为 0 仍未形成有效回执。另一次焊接请求由 `destructive_guard` 按预期阻断。
- `surface_blend`、`surface_offset`、`surface_fit` 明确返回未实现。后台 `evidence` 缺少 OpenGL 上下文，未获得截图。不能用该任务的数值观察替代图片。
- 遗留副作用需要单独审查。`asm_repair` 的计划距离 2.5 mm，物体实际移动 2 mm。`model_preflight` 对立方体给出 6，实际三角化为 12。`generator_run` 仅改预期时仍命中旧缓存，禁用缓存后才得到反例。`sculpt_filter` 在没有撤销点的隔离后台进程发生原生访问冲突，先建撤销点后才测得 42 个顶点移动。`workflow.contract.selftest` 会误删同名对照物。

以上差异保留在相应条目。测试只针对自造小样本，未把负面对照折算为迁移成功，不据此更改现行用户入口或退役波次。

## 8.1 现行候选的样本对照

以下是上述基点的补充观察。历史 `semantic_evidence` 和生成审计的 `missing_checks` 均原样保留。每行只证明所列输入和观察量，不能据此签署六项验收。

### 16 项 Blender 场景候选

在 Blender 4.2.23 LTS（`d0cbe84903e8`）后台工厂进程禁用自动执行并离线运行。[迁移回放](../../scripts/modeling-probes/migration-roundtrip.mjs) 经 [migrated_dispatch.py](../../tests/integration/blender/modeling/migrated_dispatch.py) 执行新动作，构建后的 TypeScript 调用器复核 26 个成功、43 个拒绝回执。该命令只核对新路径。下表另用一次性工厂对照，分别重置场景，复用该夹具的 `case_*`、`make_box` 和网格构造函数，再用相同几何输入调用 [geo](../../blender/python/dsh_blender_runtime/geometry/geo.py)、[mesh_fix](../../blender/python/dsh_blender_runtime/geometry/mesh_fix.py) 或 [sculpt](../../blender/python/dsh_blender_runtime/geometry/sculpt.py) 的旧函数。旧几何坐标用场景单位，1 单位按 1000 mm 换算。两侧更新视图层后比较基础网格世界顶点，逐坐标四舍五入至 6 位小数再排序。除整栈固化外，15 对样本的坐标序列相同。表中三元组为顶点、边、面数，体积为带符号的场景单位立方。坐标相同不能推出面连接、材质或回执相同。

| 旧记录 | 契约候选 | 输入与观察 | 当前调用或线索（相对 `geometry/`，自测单列） |
| --- | --- | --- | --- |
| `plan.sculpt_apply` | `modeling_sculpt_displace` | 单位立方体原点单笔，半径 0.5、强度 0.8。两侧均为 `8/12/6`，体积 1.038490 | `sculpt.py:690` 自测，`shapegen.py:342` 方法提示 |
| `plan.sculpt_remesh` | `modeling_sculpt_remesh` | 单位立方体自动体素预算 8000，两侧均为 `1016/2028/1014`。旧路径把目标设为活动对象，新路径结束时目标未激活 | `sculpt.py:695` 自测 |
| `plan.fix_repair` | `modeling_mesh_repair` | `make_broken` 按 `REPAIR_TRACE` 合点、溶解、删松散和重算法线。两侧均为 `8/12/5`、10 个三角面，仍为开放壳 | `mesh_fix.py:235` 自测，[装配门](../../blender/python/dsh_blender_runtime/assembly/assembly/gate.py#L400) 生成修复建议 |
| `plan.fix_decimate` | `modeling_mesh_decimate` | `make_ico` 以 0.25 减面，均由 320 变为 80 个三角面。仅旧路径结束时目标为活动对象 | `mesh_fix.py:10` 示例、`:310` 注册，均不能证明有业务调用 |
| `geometry.geo.box` | `modeling_box_create` | 三轴 `[0,1]` 对应边长 1000 mm、中心各 500 mm。均为 `8/12/6`，体积 1 | `geo.py:502` 槽切具 |
| `geometry.geo.cyl` | `modeling_cylinder_create` | Z 轴长 2、半径 0.25 和 0.125、16 段。均为 `32/48/18`，旧默认平滑 18 面、32 锐边，新为 0 面、0 锐边。端点重合时旧抛 `ValueError`，新返回 `invalid_params`，均未创建对象 | `geo.py:300`、`:302` 管体与内切具，`:496` 孔切具 |
| `geometry.geo.prism` | `modeling_prism_create` | 单位正方形沿 Z 从 0 拉伸到 2，均为 `8/12/6`，体积 2 | `geo.py:317` 为异常文本，`:896` 为注册 |
| `geometry.geo.loft` | `modeling_loft_create` | Z 为 0、1、2 的三层居中方环，边长 1、1、0.5，均为 `12/20/10`，体积 1.583333 | `geo.py:381` 由 `stack` 调用，`:770` 自测 |
| `geometry.geo.stack` | `modeling_stack_create` | X 为 0、2 的两个单位正方形截面，均为 `8/12/6`，体积 2 | `geo.py:369` 为异常文本，`:896` 为注册 |
| `geometry.geo.hole_cut` | `modeling_hole_cut` | 边长 2 的立方体中心单个 Z 孔，半径 0.25、长度 4。均剩一个对象，`56/88/32`，体积 7.611771 | `geo.py:784` 自测 |
| `geometry.geo.slots_cut` | `modeling_slots_cut` | 同一立方体，X、Y 各 `[0.5,1.5]`，Z 为 `[0,2]`。均剩一个对象，`16/28/12`，体积 6 | 历史未命中，`geo.py:897` 仅注册 |
| `geometry.geo.shade_auto` | `modeling_shade_auto` | 单位立方体 35°，均有 6 个平滑面、12 条锐边 | `geo.py:255`、`:308` 实体和管体，`:838` 自测 |
| `geometry.geo.shade_flat` | `modeling_shade_flat` | 独占立方体均有 0 个平滑面。另取两个对象共用已平滑网格，旧调用使两者各剩 0 个平滑面，新拒绝 `scope_conflict`，两者各保留 6 个 | 历史未命中，`geo.py:892` 仅注册 |
| `geometry.geo.recalc_normals` | `modeling_normals_recalc` | `make_inverted` 反向立方体，两侧带符号体积从 −1 变为 1，均为 `8/12/6` | 历史未命中，`geo.py:893` 仅注册 |
| `geometry.geo.join` | `modeling_join_world_space` | 第二个单位立方体沿 X 平移 2，两侧均剩一个对象，`16/24/12`，体积 2。新动作显式消费来源 | `geo.py:812` 自测，另见 [世界坐标回归](../../tests/integration/blender/modeling/join_world_space.py) |
| `geometry.geo.apply_mods` | `modeling_modifier_bake`、`modeling_effect_bake` | 单位立方体依次加 `BEVEL_PARAMS` 和 10 mm Solidify。三者求值均为 `112/216/108`。旧调用清栈，基础网格同求值。两个新动作都只固化指定 Bevel，基础网格 `56/108/54`，保留 Solidify | `geo.py:126` 倒角、`:146` 锐边回退、`:422` 布尔 |

### 6 项纯计算候选

[纯计算适配器对照](../../tests/unit/python/test_modeling_pure_adapters.py) 的 11 个测试通过。它们将旧函数注入适配器，并对照业务字段与独立的回执约束。形状成功样本的 `_assert_payload` 排除 `ok`、`op`、`error`。新回执含 `artifacts`，不提交场景写入。[实际计算入口](../../blender/python/dsh_blender_runtime/pure_modeling.py#L112) 仍加载 `geometry.shapegen` 和 `geometry.surface`，由[形状适配器](../../blender/python/dsh_blender_runtime/modeling/adapters/shape.py#L259)和[曲面适配器](../../blender/python/dsh_blender_runtime/modeling/adapters/surface.py#L191)调用旧函数。切换公开名称前须区分外部入口和内部依赖。

| 旧记录 | 契约候选 | 对照样本与证据行 | 仍需核对的调用（相对 `geometry/`） |
| --- | --- | --- | --- |
| `plan.shape_draft` | `modeling_shape_draft` | `:517` 家具、未指定、未知类别的草稿字段与聚焦信息 | `shapegen.py:615` 自测及形状适配器 `:269` |
| `plan.shape_draft_check` | `modeling_shape_draft_check` | `:551` 简单、复杂记录的统计及违规记录的错误、警告和统计 | `shapegen.py:621–622` 自测及形状适配器 `:284` |
| `plan.shape_plan` | `modeling_shape_plan` | `:491` 六类计划的业务字段，含旋转体和飞机路径 | `shapegen.py:610` 自测及形状适配器 `:259` |
| `plan.shape_help` | `modeling_shape_help` | `:587` 帮助正文、类别及 11 个操作名 | `shapegen.py:652` 旧名列表及形状适配器 `:296` |
| `geometry.surface.surface_spec_normalize` | `modeling_surface_spec_normalize` | `:343` 放样、扫掠和曲面片的规范与哈希，`:379` 无效规格的错误列表 | `surface/api.py:252`、`surface/objects.py:107,130,151,203`、`surface/validate.py:15` 及曲面适配器 `:191` |
| `geometry.surface.surface_mesh_data` | `modeling_surface_mesh_data` | `:358` 同三类曲面的毫米顶点、面索引、三角面数和元数据 | `surface/objects.py:81`、`surface/validate.py:18` 及曲面适配器 `:227` |

## 调用者清单

历史 `callers` 记录静态引用位置（`path`、`line`、`kind`），`caller_status` 为 `found` 或 `none_found`。198 条有引用，20 条未命中。1778 处引用分布在 150 个文件中，其中代码、宿主和配置合计 1241 处，测试、技能和文档合计 537 处。

本次逐条检查 `path` 与 `line`。以 ASCII 字母、数字、下划线为标识符字符，区分大小写查找 `legacy.op`，`opt` 项也接受 `legacy.key`。原行命中 1380 处，另 398 处只在同文件其他行命中。22 项待决候选的 141 处引用中，原行命中 93 处，另 48 处仅在同文件其他行命中。不能据此把同名文本视为原调用已迁移。比如 `geometry.geo.join` 历史 `geo.py:769` 在本基点是截面构造，实际自测调用在 `:812`。`fix_decimate` 的两处代码命中是用例说明和注册，生成审计按文件类型计数，仍需逐处核验表达式和运行路径。

历史扫描范围与规则如下。

- 扫描 `blender/python/dsh_blender_runtime/`、`src/`、`runtime/`、`scripts/`、`tests/`、`skills/`、`docs/`（排除 `docs/archive/`）以及 `cordis.patch.yml`、`AGENTS.md`、`README.md`。
- 原扫描旨在排除定义、导入、注册表、派发表、生成物、`contracts/`、`shared/protocol/`、`runtime/catalog/`、`openspec/`、`tests/fixtures/`、历史清单文档与清单单测本身。复核仍发现注册和提示文本混入。
- 具名 plan op 用词边界匹配；通用短名（如 `status`、`help`、`evidence`、`report`、`verify`、`ledger`）只接受显式 `blender_op(op=...)` / `blender_rt_plan(op=...)`、Host plan 分支或策略测试等上下文，并补充 5 个经人工核对的具体调用点（例如 `src/tools/op/plan.ts` 的默认 `status` 与 `report` 分支、`runtime/core/dispatcher/plan-call.ts` 的 `evidence` 预处理、`src/tools/op/opt.ts` 的 `opt` 帮助分支）。
- Python 侧按模块别名、`geometry.geo.<key>` 或同模块直接调用匹配；`opt` 按 `opt_analyze` / `opt_join` 与 Host 分支匹配。

调用者清单是迁移验收输入而非运行时遥测；退役前必须逐项迁移并更新证据，不得以“没有在文档里看到”推断无调用者。

### 逐行定位与调用性质复核

以 `82c66184` 为测量基点，再从首版台账 `b33c7bef` 逐处对齐原行。1,778 个引用按原顺序回查，1,375 处仍在原行，401 处移到同文件其他行，1 处移到另一文件，1 处未找到明确对应。原行仍有同一词的 1,381 处中，6 处属于同名错位。`plan.status` 的首版位置已有偏移，只把 `src/tools/op/plan.ts:69` 列为候选。`plan.gate_run` 的一条旧错误文案没有明确对应，不能随意挑同文件里的另一个调用替代。

沿 Python 语法树、导入、已核对的回调和宿主分支复查，找到 72 处非自测 Python 直接调用、1 处宿主直接调用及 3 处间接调用。另有 136 处自测调用、185 处登记。`migration_audit` 的历史文件类型计数仍按原脚本复算，不能当作现行生产调用次数。

下表列出 22 项待决入口。141 条历史引用中，115 条位于代码、宿主或配置文件，其中有 18 处非自测 Python 直接调用、21 处自测、11 处登记、58 处文案、7 处数据。表中直接调用行号以 `blender/python/dsh_blender_runtime/` 为根。最后一列另查当前 Python 模块按条件选择的实现，和历史引用的直接调用可以重叠。

| 旧项 | 历史引用 | 直接调用位置 | 自测调用 | 条件性算法依赖 |
| --- | ---: | --- | ---: | --- |
| `plan.sculpt_apply` | 14 | 未见 | 1 | 有 |
| `plan.sculpt_remesh` | 7 | 未见 | 1 | 有 |
| `plan.fix_repair` | 15 | 未见 | 1 | 有 |
| `plan.fix_decimate` | 2 | 未见 | 0 | 有 |
| `plan.shape_draft` | 16 | 未见 | 1 | 有 |
| `plan.shape_draft_check` | 15 | 未见 | 2 | 有 |
| `plan.shape_plan` | 23 | 未见 | 1 | 有 |
| `plan.shape_help` | 5 | 未见 | 0 | 有 |
| `geometry.geo.apply_mods` | 3 | `geometry/geo.py:126`、`geometry/geo.py:146`、`geometry/geo.py:422` | 0 | 未见 |
| `geometry.geo.shade_auto` | 4 | `geometry/geo.py:255`、`geometry/geo.py:308` | 1 | 未见 |
| `geometry.geo.shade_flat` | 0 | 未见 | 0 | 未见 |
| `geometry.geo.recalc_normals` | 0 | 未见 | 0 | 未见 |
| `geometry.geo.box` | 13 | `geometry/geo.py:502` | 9 | 未见 |
| `geometry.geo.cyl` | 5 | `geometry/geo.py:300`、`geometry/geo.py:302`、`geometry/geo.py:496` | 1 | 未见 |
| `geometry.geo.prism` | 1 | 未见 | 0 | 未见 |
| `geometry.geo.loft` | 5 | `geometry/geo.py:381` | 1 | 未见 |
| `geometry.geo.stack` | 1 | 未见 | 0 | 未见 |
| `geometry.geo.hole_cut` | 2 | 未见 | 1 | 未见 |
| `geometry.geo.slots_cut` | 0 | 未见 | 0 | 未见 |
| `geometry.geo.join` | 2 | 未见 | 1 | 未见 |
| `geometry.surface.surface_spec_normalize` | 6 | `geometry/surface/api.py:252`、`geometry/surface/objects.py:107`、`geometry/surface/objects.py:130`、`geometry/surface/objects.py:151`、`geometry/surface/objects.py:203`、`geometry/surface/validate.py:15` | 0 | 有 |
| `geometry.surface.surface_mesh_data` | 2 | `geometry/surface/objects.py:81`、`geometry/surface/validate.py:18` | 0 | 有 |

补查扫描 584 个 Python 文件，另找到 33 处测试调用、7 处测试分派。受保护适配器的四项默认算法，以及形状和曲面六项纯计算提供方还需保留可运行的实现。移除某个公开名字与删除算法要分开判断。没有静态命中时，仍须核查反射、动态拼接、外部脚本和实际宿主调用。以上位置绑定所列基点，不改写历史引用或批准状态。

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

1. 保留 1.7 清单、8.1 `operators` 和审批原记录。当前候选由独立审计脚本复算，本页的样本观察不回填历史字段。`migration_audit` 与[生成审计](operator-retirement-audit.md)只能由集成负责人经生成器更新。
2. 分项补齐六项证据后再提交审查。真实开发者批准并完成双人复核后，才可由集成负责人在对应波次更新目录与路由。DNN `vision_*` 不进入本台账待退役集合。
3. 按仓库测试分层执行 `npm run test:python -- tests/unit/python/test_modeling_migration_ledger.py`；该单测只读取 `tests/fixtures`，不读取产品源码、配置或文档。文档链接与路径检查按仓库门禁执行。

## 8.11 本次核对与剩余工作

- [静态审计](operator-retirement-audit.md)核对从注册、回执校验到 Python 上下文的九段接线。它覆盖原五个计划、十一个新增的公开计划和后端转接名 `fix_clash`，共 17 个名称，对应 18 条历史记录。[生产入口](../../blender/python/dsh_blender_runtime/modeling/recipes/entry.py#L592) 在 `bound_recipe_call` 内调用固定 API。已绑定后撤销开关或缺件会拒绝执行。启动时未启用 8.8 的原路径仍保留。实测边界见[算子迁移记录](operator-migration.md)。
- 8.9 的[目录契约](../../tests/contract/modeling/catalog-usability.test.ts)及[真实 Blender 帮助冒烟](../../tests/integration/blender/modeling/catalog_help_smoke.py)均已实跑。公开动作仍取决于开关、实现就绪和授权。工厂示例没有覆盖双端真实宿主下的全部动作。开发者已在 `ask_9f5cd778a29732797f845f94` 认可阅读地图和新增两条分册链接。
- `migration_audit` 记录的是自动复算结果。它不执行 Blender，`runtime_executed` 等执行标记只说明生成脚本自身的范围。本页另记人工抽取的样本、差异和引用复核。原 194 条静态、18 条复验和 6 条黄金记录的证据等级不变。
- 22 项候选均缺整套验收和调用者迁移签认。另有 32 项非互补记录只覆盖部分步骤，154 项没有直接候选，不能当作已迁移。历史 20 项未命中引用，外部脚本及动态调用仍须核查。10 项互补记录继续按各自用途保留。
- 当前没有已认定替代后获准继续运行的旧名例外。今后若申请延期，须单独记录用户原话及来源、所涉完整旧项与调用范围、期限、负责人和双人复核。空集合只说明未记录例外，不能据此关闭 8.10 或 8.11。
