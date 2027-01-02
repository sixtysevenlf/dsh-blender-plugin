# 建模接口冻结草案 v1

[声明源](../../contracts/source/modeling.json) · [测试向量](../../tests/fixtures/modeling/human-decision-contract.json) · [契约测试](../../tests/contract/modeling/contract-freeze.test.ts) · [协作边界](parallel-ownership.md)

本版本冻结个人分支的初始形状，供跨线评审。`declaration-only` 表示当前未注册。既有六工具、预设、目录及网关路由不变。4.0 负责接入生成链，之后各域只按版本化声明移交。不能将下表作为当前可用调用示例。

| 对象 | SHA-256，按仓库 UTF-8 与 LF 原字节计算 |
| --- | --- |
| `contracts/source/modeling.json` | `0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe` |
| `tests/fixtures/modeling/human-decision-contract.json` | `62931862f703a315e8475a2cc5232712574ef0ceecec835a69e2b16760f0396d` |

## 2026-12-26 · 两侧独立复核

对 `4f68221` 的同一声明分别从 Host 与 Blender Python 消费端检查。17 个动作共 54 个参数，Host 8 个动作、Python 9 个动作。Node 对照测试公钥，Blender 4.2.23 随附的 CPython 3.11.7 和项目 CPython 3.13.12 独立复算 18 组公开样例，两个解释器各得到 1 个接受和 17 个拒绝。`valid` 是唯一接受项。两侧均未运行生产签发器。

原校验器允许移除完成操作的验收版本和证据集，也遗漏了部分嵌套字段和角色。新增负例先复现失败，随后逐动作比对字段名称、类型、必填性、读写效果与角色，逐结构核对资源、预算、任务要求和证据。此处未改变声明和样例摘要。声明中的可选 `mandatory` 尚未规定省略语义。后续接线须明确必需子项的默认规则与显式任务标签来源，不能从正文推测标签，不能据缺省值认定父任务完成。这是独立技术复核结果，未代替协作者的人工评审。

在 `53bff48` 基础上再次独立复审，删除 `budgets` 定义、知识归属、资源或未被动作引用的领域错误码仍可漏检，修改文档归属也可漏检。追加的十个负例在原校验器下均失败。现单独核对 16 个资源、3 种类别、入口、数组定义、7 个共享错误、11 个领域错误的归属和重试规则，逐动作比对适用错误集合，并对照文档中的错误表。仍使用上表原始声明与样例。

## 2026-12-28 · 增量图动作并集

当前 `contracts/source/modeling.json` 的 SHA-256 为 `6822cebdbaa20648effed4920871b1c6f47455ed2f4c038b861f2cad00dcaa1b`。上表初始 17 项声明、`0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe` 摘要与 2026-12-26 历史复核文字保留原样；本节记录在其后纯增量加入的 11 个 `modeling_gn_*` 动作与 2 个非前缀领域错误，并集共 28 个动作（Host 8、Blender 会话 20），原有 54 个参数之外新增 38 个参数。全部新增动作归属 P、层级 `blender-session`、角色 `[main, sub]`，按声明顺序前三个 `modeling_gn_catalog`、`modeling_gn_inspect`、`modeling_gn_sample` 为只读，其余为写。`gn_number` 为 `finite number`，`gn_socket` 为 `NodeSocketInt`、`NodeSocketFloat`、`NodeSocketGeometry`，`gn_direction` 为 `INPUT`、`OUTPUT`。只读动作沿用旧 `modeling_modifier_list` 错误集合，`modeling_gn_sample` 另含 `modeling_coverage_incomplete`；写动作沿用旧 `modeling_bevel_add` 错误集合，`modeling_gn_default` 另含 `input_is_linked` 与 `out_of_range`，`modeling_gn_expose` 与 `modeling_gn_value` 另含 `out_of_range`。`input_is_linked` 与 `out_of_range` 是仅有的两个非 `modeling_` 前缀领域码，均归 P 且 `retryable` 为 false。声明仍为 `declaration-only`，不表示新增动作已启用或 Python 处理器已实现。

## 2026-12-29 · 单一只读评估动作

当前 `contracts/source/modeling.json` 的 SHA-256 为 `43b1f1e60e008a9ddd985de875b30b7e9999caa96c7b5d45414464e7960bbe3f`。此前初始 17 项、`0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe` 摘要、2026-12-26 复核记录以及 `6822cebdbaa20648effed4920871b1c6f47455ed2f4c038b861f2cad00dcaa1b` 的 28 项并集说明均保留原样；本节记录在其后末尾唯一追加的只读动作 `modeling_evaluate`，完整并集为 29 个动作（Host 8、Blender 会话 21），P 动作共 21 个。该动作归属 P、层级 `blender-session`、效果 `read`、角色 `[main, sub]`，参数按声明顺序精确为 `target:resource`、`task_id:id`、`acceptance_version:revision`，均必填；适用错误集合与原 `modeling_observe` 完全相同，不新增错误码。模型不能提交结论、规则、授权、角色或修订来源；仅签发旧 9 项或旧 20 项 P 证据都不能激活该动作，未签发证据须被拒绝。声明仍为 `declaration-only`。

## 2026-12-29 · 单一基体创建动作

当前 `contracts/source/modeling.json` 的 SHA-256 为 `dbf95f60598ca950cb54f0bf47ea677b65ade2db86e5549f3916ace029bae401`。此前初始 17 项、`0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe` 摘要、2026-12-26 复核记录、`6822cebdbaa20648effed4920871b1c6f47455ed2f4c038b861f2cad00dcaa1b` 的 28 项并集说明以及 `43b1f1e60e008a9ddd985de875b30b7e9999caa96c7b5d45414464e7960bbe3f` 的 29 项并集说明均保留原样；本节记录在其后末尾唯一追加的写动作 `modeling_box_create`，完整并集为 30 个动作（Host 8、Blender 会话 22），P 动作共 22 个。该动作归属 P、层级 `blender-session`、效果 `write`、角色 `[main, sub]`，参数按声明顺序精确为 `length_mm:length_mm`、`width_mm:length_mm`、`height_mm:length_mm`、`x_mm?:gn_number`、`y_mm?:gn_number`、`z_mm?:gn_number`、`name?:text`、`persistence:persistence`；`x_mm`、`y_mm`、`z_mm` 为可选数值且默认 `0`，`name` 为可选文本，`persistence` 必填并固定为 `bake`。适用错误集合及顺序与原 `modeling_bevel_add` 完全相同，不新增错误码。尺寸与位置统一按毫米声明，进入既有几何函数时换算为米；该动作只声明新建基体，旧 29 项证据或旧开关都不能激活它。声明仍为 `declaration-only`，本节仅记录生成声明，不表示产品已启用、实际产品验收或真实 Blender 证据。

## 2026-12-29 · 增量迁移动作与纯计算通道

当前 `contracts/source/modeling.json` 的 SHA-256 为 `0a13ce72842131a525dd46e017a8fd9c702fd4bb316546aa0d843de3095acdca`。此前初始 17 项、`0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe` 摘要、2026-12-26 复核记录、`6822cebdbaa20648effed4920871b1c6f47455ed2f4c038b861f2cad00dcaa1b` 的 28 项并集说明、`43b1f1e60e008a9ddd985de875b30b7e9999caa96c7b5d45414464e7960bbe3f` 的 29 项并集说明以及 `dbf95f60598ca950cb54f0bf47ea677b65ade2db86e5549f3916ace029bae401` 的 30 项并集说明均保留原样；本节记录在其后纯增量追加的 26 个 P 场景动作与 6 个 C 纯计算只读动作，完整并集为 62 个动作（H 8、P 48、C 6）。新增 P 26 个：7 个 `modeling_effect_*`（`modeling_effect_list` 只读，其余写）、13 个立即几何动作、`modeling_join_world_space`、2 个 `modeling_mesh_*` 与 3 个 `modeling_sculpt_*`，均归属 P、层级 `blender-session`、角色 `[main, sub]`，写入沿用既有写错误集合（`modeling_effect_add`、`modeling_effect_move`、`modeling_effect_bake` 另含 `modeling_invalid_order`），不新增错误码。新增 C 6 个：`modeling_surface_spec_normalize`、`modeling_surface_mesh_data`、`modeling_shape_plan`、`modeling_shape_draft`、`modeling_shape_draft_check` 与 `modeling_shape_help`，均归属 C、层级 `pure-compute`、效果 `read`、角色 `[main, sub]`，适用错误仅 `invalid_params`、`caller_identity_required`、`scope_forbidden` 与 `unsupported`；纯计算只读，不能走 P 的 Blender 会话路由、不申请或获得修改租约。新增类型描述符支持有界数组 `$array`（`minItems`、可选 `maxItems` 与 `uniqueItems: true`）、可选字段记录 `$fields`（字段类型映射与 `required` 列表）以及仅用于真实算法 spec/record 的 `bounded data object`（`formula_input` 仅用于 `modeling_surface_spec_normalize.spec`、`modeling_surface_mesh_data.spec` 与 `modeling_shape_draft_check.record`）。声明仍为 `declaration-only`，不表示新增动作已启用或 Python 处理器已实现，不声明正式验收。

## 入口与知识

H 负责 `blender-modeling` 预设和同名原生 Skill，保留现有 `blender-all`。入口为 [SKILL.md](../../skills/blender-modeling/SKILL.md)，目录按 `foundation`、`method`、`recipe` 解析。下面只登记本次冻结的资源 id，正文和标签仍归各文件所有，不预先认定内容验收。

`contact-and-support`、`hard-surface-and-shading`、`hard-surface-judgement`、`hard-surface-live-iteration`、`independent-review`、`mixed-assembly`、`modeling-task-hygiene`、`organic-soft-procedural`、`procedural-geometry-nodes`、`procedural-gn-iteration`、`projection-and-scale`、`reference-reconstruction`、`registration`、`surface-sections`、`task-init-and-review`、`topology-intent-and-exceptions`

## 候选动作

I 维护权威声明和版本。新名以 `modeling_` 开头，统一由 `blender_op` 承载，参数取显式类型表，`?` 为可选。拒绝额外字段及模型自报的身份、授权或公钥。H 的账本读写仅在 Host 执行，不占用 Blender 租约。P 的观察和修改经已授权会话，写入要覆盖真实作用范围，包括共享数据及消费的资源。以下角色字母指模块归属，调用者身份由宿主提供。

| 动作 | 归属 | 读写 | 参数与类型 | 行为 |
| --- | --- | --- | --- | --- |
| `modeling_task_read` | H | read | `task_id:id` | 读取授权范围内的节点及当前验收 |
| `modeling_task_create` | H | write | `requirements:task_requirements, parent_id?:id, mandatory?:bool` | 创建成果节点或独立根任务 |
| `modeling_task_assign` | H | write | `task_id:id, acceptance_version:revision, assignee:id` | 分配可执行的子任务，受让人不决定调用者身份 |
| `modeling_task_progress` | H | write | `task_id:id, acceptance_version:revision, state:progress, note:text` | 在可写节点追加进度或阻塞原因 |
| `modeling_task_evidence` | H | write | `task_id:id, acceptance_version:revision, evidence:evidence` | 登记与本次资源和规则版本绑定的候选证据 |
| `modeling_task_complete` | H | write | `task_id:id, acceptance_version:revision, evidence_ids:evidence_ids` | 按当前验收和必需子任务判定完成 |
| `modeling_task_reopen` | H | write | `task_id:id, acceptance_version:revision, reason:text` | 保留历史并重开受影响节点 |
| `modeling_task_revise` | H | write | `task_id:id, acceptance_version:revision, requirements:task_requirements, reason:text, source:text` | 以新版本追加验收与变更来源 |
| `modeling_observe` | P | read | `targets:targets, view:view` | 观察基础数据或完整求值产物与覆盖 |
| `modeling_modifier_list` | P | read | `target:resource` | 查询稳定引用对应的有序修改器栈 |
| `modeling_bevel_add` | P | write | `target:resource, width_mm:length_mm, segments:segments, angle_deg:angle_deg, persistence:persistence` | 给目标添加可调倒角 |
| `modeling_bevel_set` | P | write | `target:resource, modifier:resource, width_mm?:length_mm, segments?:segments, angle_deg?:angle_deg` | 设置倒角参数，至少显式改变一项 |
| `modeling_modifier_move` | P | write | `target:resource, modifier:resource, index:index` | 移动到零起点的目标栈位置 |
| `modeling_modifier_enable` | P | write | `target:resource, modifier:resource, enabled:bool` | 停用或启用指定修改器 |
| `modeling_modifier_remove` | P | write | `target:resource, modifier:resource` | 显式移除单条效果，不消费引用数据 |
| `modeling_modifier_bake` | P | write | `target:resource, modifier:resource, persistence:persistence` | 仅固化指定效果，保留无关栈项 |
| `modeling_boolean_add` | P | write | `target:resource, cutter:resource, operation:boolean_operation, persistence:persistence, consume_cutter?:bool` | 声明引用切割体的布尔效果，默认保留输入 |
| `modeling_gn_catalog` | P | read | `query?:text` | 按关键词查当前 Blender 可用节点类型 |
| `modeling_gn_inspect` | P | read | `target:resource, node?:text` | 查询节点树或指定节点的端口句柄 |
| `modeling_gn_sample` | P | read | `target:resource, tree:resource` | 读取对象在指定节点树下的求值结果 |
| `modeling_gn_create` | P | write | `target:resource, name?:text` | 为已登记对象创建私有几何节点树 |
| `modeling_gn_add` | P | write | `target:resource, node_type:text, shared?:bool` | 按目录类型向节点树添加一个节点 |
| `modeling_gn_property` | P | write | `target:resource, node:text, property:text, choice:text, shared?:bool` | 选择节点已支持的枚举属性值 |
| `modeling_gn_default` | P | write | `target:resource, node:text, socket:text, value:gn_number, shared?:bool` | 设置未连线输入端口的数值 |
| `modeling_gn_connect` | P | write | `target:resource, source:text, destination:text, shared?:bool` | 用输出与输入端口的句柄建立连接 |
| `modeling_gn_expose` | P | write | `target:resource, name:text, socket_type:gn_socket, direction:gn_direction, default_value?:gn_number, minimum?:gn_number, maximum?:gn_number, shared?:bool` | 创建几何接口或带范围的数值控制 |
| `modeling_gn_attach` | P | write | `target:resource, tree:resource` | 将已有节点树挂接到另一对象 |
| `modeling_gn_value` | P | write | `target:resource, tree:resource, identifier:text, value:gn_number` | 为指定对象单独设置节点组实例控制值 |
| `modeling_evaluate` | P | read | `target:resource, task_id:id, acceptance_version:revision` | 为指定任务与验收版本记录当前对象的几何观察及独立质量判定 |
| `modeling_box_create` | P | write | `length_mm:length_mm, width_mm:length_mm, height_mm:length_mm, x_mm?:gn_number, y_mm?:gn_number, z_mm?:gn_number, name?:text, persistence:persistence` | 按毫米尺寸与中心位置新建长方体，返回独立的对象和网格引用 |
| `modeling_effect_list` | P | read | `target:resource` | 查看对象的可调效果、栈顺序与修改器引用 |
| `modeling_effect_add` | P | write | `target:resource, effect:effect_kind, parameters:effect_options, persistence:persistence` | 添加倒角、布尔、细分、实体化、镜像或阵列，显式选择保留或固化。布尔保留切割体 |
| `modeling_effect_set` | P | write | `target:resource, modifier:resource, parameters:effect_options` | 按修改器引用修改非空参数子集，保持其他栈项 |
| `modeling_effect_move` | P | write | `target:resource, modifier:resource, index:index` | 把效果移到指定的从零开始的栈位置 |
| `modeling_effect_enable` | P | write | `target:resource, modifier:resource, enabled:bool` | 启用或停用指定修改器的求值 |
| `modeling_effect_remove` | P | write | `target:resource, modifier:resource` | 移除指定效果，保留对象和其他修改器 |
| `modeling_effect_bake` | P | write | `target:resource, modifier:resource, persistence:persistence` | 只固化指定效果并取得新基础几何 |
| `modeling_cylinder_create` | P | write | `p0_mm:point_data, p1_mm:point_data, radius_mm:length_mm, radius2_mm?:gn_number, segments?:segments, name?:text, persistence:persistence` | 按两个端点和半径创建圆柱或圆台，长度为毫米 |
| `modeling_prism_create` | P | write | `profile_mm:profile_data, axis:upper_axis, a0_mm:gn_number, a1_mm:gn_number, name?:text, persistence:persistence` | 沿轴在两个位置之间拉伸二维轮廓，坐标为毫米 |
| `modeling_loft_create` | P | write | `rings_mm:rings_data, cap?:bool, name?:text, persistence:persistence` | 在等点数的三维截面之间放样，坐标为毫米 |
| `modeling_stack_create` | P | write | `sections_mm:sections_data, axis?:upper_axis, cap?:bool, name?:text, persistence:persistence` | 沿轴叠放多个位置和等点数轮廓，坐标为毫米 |
| `modeling_boolean_cut` | P | write | `target:resource, cutter:resource, operation?:boolean_operation, solver?:solver_mode, persistence:persistence` | 立即执行布尔并保留切割对象 |
| `modeling_hole_cut` | P | write | `target:resource, holes_mm:holes_data, persistence:persistence` | 按中心、轴、半径和长度切孔，长度为毫米 |
| `modeling_slots_cut` | P | write | `target:resource, slots_mm:slots_data, persistence:persistence` | 按每个槽的 XYZ 三对毫米范围切槽 |
| `modeling_bevel_bake` | P | write | `target:resource, width_mm:length_mm, segments?:segments, angle_deg?:angle_deg, persistence:persistence` | 直接对基础几何倒角，宽度为毫米，不添加可调栈项 |
| `modeling_shade_auto` | P | write | `target:resource, angle_deg?:angle_deg, persistence:persistence` | 按角度标锐边并设置平滑着色 |
| `modeling_shade_flat` | P | write | `target:resource, persistence:persistence` | 设置平面着色并复查求值结果 |
| `modeling_normals_recalc` | P | write | `target:resource, persistence:persistence` | 统一基础网格法线方向 |
| `modeling_mirror_create` | P | write | `target:resource, axis?:upper_axis, name?:text, persistence:persistence` | 沿指定轴生成独立镜像对象，保留原对象 |
| `modeling_array_create` | P | write | `target:resource, count:segments, offset_mm:point_data, name?:text, persistence:persistence` | 按毫米偏移生成独立阵列对象，保留原对象 |
| `modeling_join_world_space` | P | write | `targets:join_targets, name?:text, consume_sources:bool, persistence:persistence` | 保留世界变换，把后续对象合入首项；须明确消耗来源对象 |
| `modeling_mesh_repair` | P | write | `target:resource, actions?:repair_list, merge_threshold?:gn_number, eps_area?:gn_number, max_hole_edges?:index, persistence:persistence` | 在检查点保护下修复网格，合并距离和面积按场景单位 |
| `modeling_mesh_decimate` | P | write | `target:resource, ratio?:gn_number, target_tris?:segments, mode?:decimate_mode, persistence:persistence` | 按比例或目标三角面数减面并复核拓扑 |
| `modeling_sculpt_remesh` | P | write | `target:resource, mode?:remesh_mode, voxel_size?:gn_number, max_cells?:segments, octree_depth?:index, persistence:persistence` | 重建拓扑，体素边长为场景单位，省略时自动选择 |
| `modeling_sculpt_multires` | P | write | `target:resource, levels:segments, persistence:persistence` | 添加多级细分并保留可调修改器 |
| `modeling_sculpt_displace` | P | write | `target:resource, strokes:sculpt_strokes, use_mask?:bool, persistence:persistence` | 按有限笔划变形基础网格，位置与半径按场景单位 |
| `modeling_surface_spec_normalize` | C | read | `spec:formula_input` | 无场景计算，规范化曲面规格并返回摘要 |
| `modeling_surface_mesh_data` | C | read | `spec:formula_input` | 无场景计算，从规格生成顶点和面数据 |
| `modeling_shape_plan` | C | read | `object_class?:text, family?:text` | 按类别与族查询形状分析方法，无场景依赖 |
| `modeling_shape_draft` | C | read | `object_class?:text, hint?:text` | 生成可修订的形状分析草稿，无场景依赖 |
| `modeling_shape_draft_check` | C | read | `record:formula_input` | 检查形状草稿的证据和结构，不写场景 |
| `modeling_shape_help` | C | read | `` | 查询形状分析方法和适用边界 |

主 Agent 控制建卡、分配、改验收、重开和完成。子 Agent 只在其分配范围读取、汇报进度和提交证据。`assignee` 只描述分配目标。父项完成要求版本、依赖和所有必需子项有效。进度中的阻塞和待恢复都不能当作完成。

资源引用使用稳定 UUID、类别、修订和代次。传入的修订是乐观并发前置条件。`base` 观察基础数据，`evaluated` 覆盖完整修改器栈及适用实例，未覆盖项显式降级。改变依赖也应使已缓存观察过期。宽度为毫米，角度为度，段数为正整数，栈位置从 0 计。`bevel_set` 至少改变一个声明属性。配置的硬预算源于用户，计划预算要记录口径与原因，未冻结任何通用面数或耗时阈值。

`keep_live` 保留可调效果，`bake` 是显式固化意图。添加操作先验证是否支持所求持久性；明确固化只能选 `bake`。布尔切割默认保留输入，`consume_cutter` 默认为 false，只有显式固化、明确要求消费、权限充足且可恢复时才可能删除。引用仍在使用时拒绝。禁止顺带固化未指定的栈项。

## 2026-12-31 · 逐对象修复和方向笔触

本次 `contracts/source/modeling.json` 的 SHA-256 为 `5e7cc1a8d54c465e79fb1dbc7609326b2fd529d3ff67c935a760fc7d673bff7b`。保留以上历史摘要。仅在 `sculpt_stroke` 中增加可选的 `direction:point_data`，坐标为三个有限数，向量不能全为零。省略时保留原笔刷方向。动作仍为 62 个，未新增工具或错误码。

实际安装并启用的 `modeling_sculpt_displace` 和 `modeling_mesh_repair` 允许用 `targets` 代替 `target`。使用同一显式 `session_id`，按顺序提供 1 至 16 个不同对象的稳定引用，两个字段互斥。SDK 批量输入沿用各单件字段。首笔前检查全部参数，随后逐件核对授权、实例、当前修订和写入范围，分别使用原检查点和单件回执。拒绝、补偿或中断都不能把整批标成成功。`domain.batch.items` 按输入顺序列出 `applied`、`rejected`、`compensated`、`needs_recovery` 或 `not_attempted`，保留已完成对象的修订。部分写入标为 `needs_recovery`，不得自动重做成功项。

## 统一回执与错误

`OperatorReceipt` v1 必有 `version`、`ok`、`op`、`targets`、`affected`、`persistence`、`observations`、`artifacts`、`failure`。目标和影响带实际引用与修订，观察包含 `target`、`view`、`revisions`、`digest`、`coverage`、`data`。不适用集合为空数组。读操作和未提交结果不声称已完成固化。证据引用不含凭据。领域结果不能覆盖信封的状态。

成功要求结果已提交或读取完成，`failure` 为 null。失败必含已登记 `code`、`scene_changed`（false、true 或 unknown）和 `recovery`。`rejected_before_write` 表示未写入，`compensated` 只有在核对恢复后的身份与摘要后使用。变化不明、部分修改或恢复失败进入 `needs_recovery`，不可继续使用受影响的原证据。执行成功不等于评估 `pass`，原始 `fail` 和 `degraded` 留存。

共享错误由 [errors.json](../../contracts/source/errors.json) 维护，沿用 `invalid_params`、`caller_identity_required`、`scope_forbidden`、`scope_conflict`、`session_required`、`session_not_ready`、`unsupported`。下表是本领域声明，不扩写传输错误表。

| 名称 | 归属 | 含义 | 重试 |
| --- | --- | --- | --- |
| `modeling_task_missing` | H | 当前会话找不到该节点 | 不可自动重试 |
| `modeling_task_stale` | H | 验收版本或依赖修订已变化，重读再决定 | 可重读后再决定 |
| `modeling_task_blocked` | H | 自身或必需子任务仍阻塞 | 不可自动重试 |
| `modeling_evidence_missing` | H | 缺少当前验收所需的有效证据 | 不可自动重试 |
| `modeling_resource_missing` | P | 资源引用不存在或已删除 | 不可自动重试 |
| `modeling_revision_conflict` | P | 资源或依赖修订与预期不符 | 可重读后再决定 |
| `modeling_coverage_incomplete` | P | 请求的求值域未完整覆盖 | 不可自动重试 |
| `modeling_invalid_order` | P | 栈顺序或显式固化位置不合法 | 不可自动重试 |
| `modeling_recovery_required` | P | 实际写入状态不明或未成功恢复 | 不可自动重试 |
| `modeling_decision_unavailable` | H | 无有效的受信决定，维持风险阻断 | 不可自动重试 |
| `modeling_decision_invalid` | P | 接收的决定或上下文不匹配，维持风险阻断 | 不可自动重试 |
| `input_is_linked` | P | 输入端口已有连线，须先断开连线或调整上游节点 | 不可自动重试 |
| `out_of_range` | P | 数值超出端口或接口声明的有效范围 | 不可自动重试 |

## 高风险决定的唯一传递方式

`HumanDecisionRef` 只能由 Host 根据真实人工决定建立。字段为 `decision_id`、`origin_event`、`user_id`、`session_id`、`task_id`、`finding_id`、`geometry_sha256`、`rule_version`、`scope`、`expires_at`。授权绑定 `user_id`、`session_id`、`task_id`、`finding_id`、`geometry_sha256`、`rule_version`、`scope`。决定必须有效且与当前请求一致。普通文本、Agent 自述、模型参数、用户拒绝或缺失事件均不授予豁免。

`DecisionGrant` v1 是短期 JWS，只有 H 线的受信服务签发，P 线仅验证并消费。受保护头的键集合固定为 `alg`、`kid`、`typ`，算法仅 RS256，类型为 DecisionGrant。`iss` 为 `dsh.modeling.host`，`aud` 为 `dsh.modeling.evaluation`。载荷字段为 `v`、`iss`、`aud`、`decision_id`、`request_sha256`、`user_id`、`session_id`、`task_id`、`finding_id`、`geometry_sha256`、`rule_version`、`scope`、`iat`、`exp`。`v` 为 1，`iat` 与 `exp` 采用整数 UTC 秒，要求 `iat ≤ now < exp`，且不得晚于决定到期时刻。凭据绑定本次评估请求，任何绑定、版本、授权范围或摘要不符都要拒绝。

请求投影为 `v`、`op`、`decision_id`、`user_id`、`session_id`、`task_id`、`finding_id`、`geometry_sha256`、`rule_version`、`scope`、`input_sha256`。Host 先从已认证的人工事件和未过期的 `HumanDecisionRef` 取得预期 `decision_id`，通过受保护的请求上下文传递。Python 用该上下文重算请求摘要，并核对请求、原始引用和签名载荷的决定编号与绑定字段完全相同。不得从传入令牌反推预期编号或预期摘要。要求 `exp ≤ expires_at`。`input_sha256` 绑定本次受信输入原字节，`request_sha256` 是整个规范请求投影的 SHA-256 小写十六进制。头、请求、载荷均为扁平 JSON 对象，只允许规定键集合，无重复键。ASCII 字段名按字典序排列，无空白、无 BOM，UTF-8 编码。`v`、`iat`、`exp` 为安全整数，其余字段采用不含双引号或反斜线的非空可打印 ASCII 标识，摘要为 64 位小写十六进制。用户可见文字放在引用之外。禁止隐式类型转换。Python 与 Node 复算时都用紧凑排序 JSON 和相同字节。

签名输入为 `base64url(header).base64url(payload)` 的 ASCII 字节，采用 RSASSA-PKCS1-v1_5 与 SHA-256，第三段为原始签名字节的无填充 base64url。三个段均不带填充。只允许从已认证的 Host 上下文按已知 `kid` 获取固定 RSA 公钥，不能信任参数或令牌内附的密钥、网址和算法。调用器先识别调用者并剔除伪造字段，再从受保护的独立上下文注入授权。私钥只留 Host。错误算法、未知键、无受信来源、过期、未生效、签名或任一绑定不符时均维持阻断。

向量使用仅限测试的临时密钥。提交内容只有公钥与测试数据。固定时钟的正例、错误签名、头部错误、时间边界和逐字段错绑分别核对。`signatureValid` 表示只对固定公钥执行数学验签的结果，不能替代 `accept` 的完整语义。测试不实现产品签发、密钥生命周期或 Python 运行时验证。它们分别归后续的 3.14 和 6.4。`node scripts/gen.mjs --check` 只检查既有生成物，独立运行 `node node_modules/vitest/vitest.mjs run tests/contract/modeling/contract-freeze.test.ts` 才会读取本声明。
