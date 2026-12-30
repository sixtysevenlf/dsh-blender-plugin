# 旧建模算子清单

[实施基线](baseline.md) · [写入职责](parallel-ownership.md) · [逐项清单](../../tests/fixtures/modeling/legacy-operator-inventory.json) · [离线校验](../../tests/unit/python/test_modeling_inventory.py) · [迁移与退役台账（8.1）](operator-retirement-ledger.md) · [算子迁移记录（9.8）](operator-migration.md)

本页对应[任务 1.7](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)，记录 `2f08157` 的旧入口。**239 个目录槽全部有归属，160 个纳入，79 个排除。** 加上目录外入口和对照用的模块函数，清单共有 218 条记录。多个入口可能调用同一实现，记录数不能当作独立能力数。没有任何一项通过替代验收或获准下线。

合流 dev `06ae144` 后，目录在原快照外新增 1 个外部视觉域条目 `('vision', 'vision_infer')`，当前共 **240 个目录槽**：160 个纳入、79 个历史排除、1 个合流增量（`vision` 族由 8 增至 9）。历史清单 JSON 仍保留 `2f08157` 的 239 槽快照；增量以 [contract-generation.json](../../tests/fixtures/modeling/contract-generation.json) 的 `baseline.catalogAdditions` 为准，由 [contract-generation.test.ts](../../tests/contract/modeling/contract-generation.test.ts) 与 [test_modeling_inventory.py](../../tests/unit/python/test_modeling_inventory.py) 校验，并据此与 [capability.lock.json](../../tests/fixtures/capability.lock.json) 的 `ops_count` 和按族计数对拍。

## 如何查一个名字

先按 `id` 查 JSON 的 `operators`。只有 `plan` 和 `opt` 两类对应下表所列的工具调用。以合并为例，`opt.join` 和 `geometry.geo.join` 的选件、实现及结果不同，不能只按末尾的 `join` 关联。

| channel | 记录数 | 名称和入口 |
| --- | ---: | --- |
| `plan` | 160 | `plan.<op>` 对应 `blender_op(action="plan", op=<op>)`。151 项有同名 Python API 键，8 项经派发表，`shape_search` 由 Host 编排 Blender 内环。 |
| `opt` | 3 | `blender_op(action="opt", op="analyze" 或 "join" 或 "help")`。前两项映射到 `render.perf` 的 `opt_analyze`、`opt_join`，帮助由 [Host](../../src/tools/op/opt.ts#L10) 返回。 |
| `route` | 7 | `route.<op>` 表示后端有固定路由，模型侧枚举不接受此名。`target` 指向对应清单项，`route_source` 给出路由声明。 |
| `python` | 48 | `<模块地址>.<键>` 为 Python 侧记录。44 个可调用 API 键，另有 4 个仅模块函数。不能把键直接当成 `blender_op` 的名称。 |

`owner` 是可追索的当前实现归属。Python 用生成的模块地址，Host 用 `host.shape_search`、`host.opt` 分别指明编排和帮助。跨模块委托仍记入口所属模块，实际依赖见 `effects`。按[职责表](parallel-ownership.md)，Python 侧归 P 线，Host 侧归 H 线，共享目录和路由由集成线统一更新。这里没有分配人员或批准退役。

### 目录和注册表怎样对齐

1. 逐族展开 [catalog.json](../../contracts/source/catalog.json) 的 `prefix + opOrder`，与[生成目录](../../runtime/catalog/data.generated.ts)核对。36 族共 239 个 `(family, op)` 槽，裸名 `help` 同时出现在 `contract` 和 `montage`，所以只有 238 个不同名称。裸 `help` 落到契约兜底路由。再加 `catalog`、`catalog_help`、`help_all` 三个目录查询名，[工具枚举](../../shared/protocol/tool-surface.generated.ts)有 241 个 plan 值。以上为起点快照。
2. 对照 [Python 声明](../../contracts/source/python.json)、[派生地址](../../contracts/derived/addresses.json)、[派生操作](../../contracts/derived/ops.json)和[注册表](../../blender/python/dsh_blender_runtime/generated/registry.py)。派生操作共 353 条，`catalog=true` 仅 221 条。差额包含 16 个 Host 条目，以及按族和键匹配时缺少独立目录行的 `qc_render_help`、`render_status`。`catalog=false` 也可能是常量、别名或其他工具使用的键。
3. 结合 [Host 分流](../../runtime/core/plan-dispatch.ts#L119)、[派发规则](../../contracts/source/dispatch.json)和[工具入口校验](../../src/tools/op/execute.ts#L56)判断可见性。`audit_clash_all`、`fix_clash`、`fix_interference`、`shape_solve`、`model_preflight`、`model_checkpoint`、`model_deliver` 仅记后端精确路由。公开名称为 `shapesolve_solve`。`audit_clash_all_` 是前缀规则，不展开假想后缀。余下的精确路由 `qc_visual_report` 随视觉报告排除。
4. 按 `binding` 追到函数体。`api` 是直接键，`dispatch` 是仅派发键，`api_extra` 是额外可调用键，`module` 是未注册为 API 的函数。`key` 是对应子键或函数名。普通 plan 请求经[模块 dispatch](../../runtime/core/dispatcher/plan-call.ts#L37)，有直接键并不保证目标函数能正常完成。

## 纳入与排除边界

纳入直接构造和编辑模型、几何量测、影响模型资源的配方与装配、约束和验收工作流。纳入的族保留完整目录，包含帮助、自检、显式拒绝及族内导出。排除原因和具体名称存放在 JSON 的 `excluded`，排除并不表示无副作用。

| 范围 | 族及槽数 | 合计 |
| --- | --- | ---: |
| 几何编辑 | `sculpt` 8、`fix` 4、`uv` 7、`sweep` 4、`surface` 11 | 34 |
| 造型与生成 | `blockout` 7、`shape` 12、`shapesolve` 3、`generator` 7 | 29 |
| 专项造型和装配 | `vehicle` 10、`human` 6、`face` 4、`clearance` 3、`assembly` 8 | 31 |
| 模型质量、制造约束和材质 | `audit` 14、`print` 5、`material` 6、`gate` 7 | 32 |
| 建模计划、约束和工件 | `plan` 8、`contract` 19、`pipe` 7 | 34 |
| 排除图像、视口、渲染与视觉反馈 | `qc` 16、`qc_render` 3、`render` 3、`render_guard` 5、`gui` 4、`montage` 2、`visualreport` 3、`img` 11 | 47 |
| 排除工具校准、外部文件检查和通用交付 | `eval` 3、`calib` 3、`ext` 2、`deliver` 3 | 11 |
| 排除动画和机构 | `animation` 3、`motion` 10 | 13 |
| 排除独立 DNN | `vision` 8 | 8 |

`vision_*` 保持 Host 本地、免会话、只读，全部排除于建模对象锁和 Q19 退役集合。`face_*` 消费给定标记点，不提供检测器。目录外仅补入有明确对象合并语义的 `opt` 子面、相关精确路由和下述 Python 入口。[通用 loop](../../src/tools/op/loop.ts) 执行调用方指定的内环，[preset](../../blender/python/dsh_blender_runtime/workflow/presets.py#L142) 能按点路径写对象、材质或场景属性，[txn](../../blender/python/dsh_blender_runtime/workflow/txn.py#L344) 能恢复变换。它们按基础设施处理，不逐条纳入。任意脚本、未登记的内部子函数及实验原型也不构成公开 op。

### Python 补充范围

- [geometry.geo](../../blender/python/dsh_blender_runtime/geometry/geo.py#L846) 的 `OPS` 有 33 个函数，另有 `get`、`help_text` 两个可调用额外键。全部 35 项按 `K.api("geometry.geo")[键]` 记录。`get` 返回函数或空值，`help_text` 与 `help` 共用实现。这里没有 `geo_*` 目录族，也没有以裸名发布的 `bevel`、`join` 或 `linear_array`。
- 其余 9 个额外 API 键为 `assembly.assembly` 的 `asm_export`、`audit_clash_all`、`merge_gate`、`fix_clash`、`fix_interference`，`assembly.clearance.pairwise_clearance`、`workflow.contract.fingerprint`、`workflow.contract.selftest`、`workflow.plan.selftest`。装配别名见[注册表](../../blender/python/dsh_blender_runtime/assembly/assembly/dispatch.py#L14)。`workflow.plan` 加载时另挂的 `plan_diag` 已按公开目录记一次。白模的 `prims`、`ref_views`、`templates`、`turntable_fmt`、`view_auto3` 为数据，不能调用。
- 4 个仅模块函数用于区分持久性与数值边界。白模的 `_add_bevel`、`_mirror_object` 分别保留修改器和创建独立副本。曲面的 `surface_spec_normalize`、[surface_mesh_data](../../blender/python/dsh_blender_runtime/geometry/surface/build.py#L277) 校验规格并返回内存数据。当前包仍导入 `bpy`。公开 `surface_loft`、`surface_sweep`、`surface_patch` 还会[创建并链接对象](../../blender/python/dsh_blender_runtime/geometry/surface/objects.py#L78)，`surface_tessellate` 的对象路径会把求值结果和世界变换烘进新网格。`surface_blend`、`surface_offset`、`surface_fit` 明确拒绝未实现的能力。

## 怎样读副作用和证据

- `mode` 记录成功路径的主要语义。`immediate` 直接写数据或固化，`live` 保留可调修改器，`mixed` 按参数组合不同路径，关键分支在 `variants`。`pure` 只根据参数或常量计算，`observe` 观察场景或模型，`io` 涉及文件，`workflow` 编排调用或操作状态，`unsupported` 明确拒绝，`unknown` 表示目标语义未能确认。纯数值函数不自动获得免会话调用通道。
- `policy` 对照[旧策略](../../contracts/source/op-policy.json)记录常规请求的读写门，`caller` 表示从所属 Python 调用继承。`access` 记录实现对场景、内核状态或文件的 `read`、`write`、`conditional` 或 `unknown`。`consumes` 枚举可被删除、替换或消耗的资源，临时件、条件和动态脚本的影响见 `effects`。空数组仅表示未识别额外消费，不能当作无写入保证。
- 本次纳入的 160 个 plan 条目中，67 个在旧只读名单里，常规请求均不在免会话表中，详见[门控计算](../../shared/protocol/op-policy.generated.ts#L218)。`shape_revolve` 可[先删除同名件再建旋转体](../../blender/python/dsh_blender_runtime/geometry/shapegen.py#L239)。`audit_snap_floaters` 可[直接平移整件](../../blender/python/dsh_blender_runtime/workflow/audit/measure.py#L199)。`asm_manifest` 可写 JSON，`gate_checkpoint` 调快照写盘。`blockout_selftest` 和 `asm_selftest` 也会创建对象及文件。以上均有只读策略与实际副作用的区别。
- `source` 给出仓库相对路径和行号。`evidence=source` 表示有源码依据，`needs_review` 标出需要进一步核实的分支。`classification` 为 `candidate` 候选、`correction` 语义修正、`complementary` 互补能力或 `pending` 待整理。`candidate` 关联文件顶部的候选方向，不承诺新名称、波次、批准或等价结论。互补指输出或持久性有独自用途，不保证保留现有私有函数名。

### 六组旧语义对照

`golden_fixture` 指向 [1.2 黄金夹具](../../tests/fixtures/modeling/legacy-geometry-golden.json)。`golden_case` 逐项对应其顶层键。以下观察来自已有夹具和[真实 Blender 语义测试](../../tests/integration/blender/modeling/legacy_geometry_semantics.py)，1.7 不复做这六组黄金夹具。下节另测当时缺少实机证据的 18 条记录。

| 用例 | Python 主项 | 必须保留的差别与后续核对点 |
| --- | --- | --- |
| `bevel` | [geometry.geo.bevel](../../blender/python/dsh_blender_runtime/geometry/geo.py#L113) | 正宽度路径通过 `apply_mods` 烘入整栈，可能移除零用户旧网格。对照使用白模私有函数 [_add_bevel](../../blender/python/dsh_blender_runtime/geometry/blockout/common.py#L307)。两者求值拓扑相同，基础顶点数分别为 56 和 8。 |
| `boolean` | [geometry.geo.boolean](../../blender/python/dsh_blender_runtime/geometry/geo.py#L400) | 默认先固化目标栈，再尝试删 cutter，之后才验证包围盒并尝试写 `dsh_boolean_guard`。守卫失败可能已改场景。`delete_cutter=false` 可留切具。[装配修复](../../blender/python/dsh_blender_runtime/assembly/assembly/repair.py#L491)给布尔传的是副本。 |
| `mirror` | [geometry.geo.mirror](../../blender/python/dsh_blender_runtime/geometry/geo.py#L507) | 反射局部网格并翻面，返回独立新对象，未复制原世界矩阵。白模 [_mirror_object](../../blender/python/dsh_blender_runtime/geometry/blockout/common.py#L432) 另按 `S @ matrix_world @ S` 设矩阵。黄金里的原生 live Mirror 保留一个对象。 |
| `array` | [geometry.geo.linear_array](../../blender/python/dsh_blender_runtime/geometry/geo.py#L534) | `count` 含原件，原件和副本各有网格，副本平移左乘原世界矩阵。黄金里的原生 live Array 保留一个对象。[plan_build](../../blender/python/dsh_blender_runtime/workflow/plan.py#L277) 的 array 按新增份数计，mirror 复制对象、反向位置并取负缩放。 |
| `join` | [geometry.geo.join](../../blender/python/dsh_blender_runtime/geometry/geo.py#L553) | 只拼局部网格，保留首对象并尝试删除其余对象。物理范围中的 `[3,4]` 丢失，只剩 `[0,1]`。8.4 单独处理世界坐标修正。[opt.join](../../blender/python/dsh_blender_runtime/render/perf.py#L258) 是分组调用原生 join，不能据此推断两者等价。 |
| `shade_auto` | [geometry.geo.shade_auto](../../blender/python/dsh_blender_runtime/geometry/geo.py#L129) | 正常路径标平滑面和锐边，立方体保持 8 顶点、12 条锐边、6 个平滑面。设置锐边抛错时会用 `EDGE_SPLIT` 并固化整栈，该回退不由此正例覆盖。 |

镜像和阵列的 live 对照由测试直接创建原生修改器，未发布额外算子。另见 [sculpt_setup](../../blender/python/dsh_blender_runtime/geometry/sculpt.py#L418) 的 MULTIRES 保留路径和 VOXEL 重构路径。[fix_decimate](../../blender/python/dsh_blender_runtime/geometry/mesh_fix.py#L190) 及 [sculpt_remesh](../../blender/python/dsh_blender_runtime/geometry/sculpt.py#L642) 的修改器分支会尝试 apply，不能将异常后残留的修改器算作承诺的 live 结果。

## 18 条记录的独立复验

以 `53bff48` 为复验起点，使用 Windows 上的 Blender 4.2.23 LTS `d0cbe84903e8`、内置 Python 3.11.7 和 Node 24.22.3。两次新建工厂进程，每次覆盖 16 个公开目录项和 2 个后端别名，共 51 个观察点。每次均有 20 个 `ok=true`、31 个 `ok=false`、8 个场景网格摘要改变。包含刻意失败的对照，不能据此计算算子通过率。两轮的路由、几何和业务结果相符，目录、耗时等运行信息不作相等要求。

`evidence` 保留基线的 200 条 `source` 和 18 条 `needs_review`。这 18 条均有 `review`，其 `cases`、`observed`、`outcome` 和 `limit` 分别给出每轮观察点数、观察、结果分类和边界。`pending` 仍指替代决策未定。七个短地址失败项的预期成功行为仍未知。没有改动旧实现或确认任何替代、下线。

复测时用 `--background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1`，隔离用户目录、扩展、脚本及所有输出。按 [分派顺序](../../runtime/core/dispatcher/index.ts#L15)从构建产物的 MAIN、MODULE、EXT 三表取第一个命中，核对地址和键。按 Host 形式用 `K.api(addr)["dispatch"](sub, JSON 字符串)` 运行，短地址项另用内核 `dispatch` 传字典。专用分支 `shape_search` 走 Host 生成的规格。没有连接用户场景，未模拟 DSH 身份。网格摘要包含对象名、顶点、面、世界矩阵及修改器类型和名称，属性、工件、文件按分支另查。摘要未变不能证明零写入。

| 入口及每轮观察点 | 输入与可复核结果 |
| --- | --- |
| `shape_sections`、`shape_loft`、`shape_fit`、`shape_regions`、`shape_panels`、`vehicle_sections`、`human_spec` 共 14 | 准备合成侧视图、站表和方块。模块分派前五项报短地址 `vehicle`、后两项报 `img` 的 `AttributeError`，均未改变网格摘要。内核字典调用的 `vehicle_sections` 另报缺 `side`。未据委托目标填写成功效果。 |
| `vehicle_fit` 5、`vehicle_regions` 3 | 11 站 x 从 0 到 4000，间隔 400，顶高依次为 700、810、880、1090、1320、1400、1400、1330、1050、890、760，底高 120，半宽 800，单位 mm。seed 3、80 轮，cargen 由 0.7225 到 0.7301，polyline 用 4、6 控制点得 0.8786，均未达 0.92。两类均重复一次。正常区间 400–1600 和 2000–4000 生成 338、530 顶点两件。首段改为 0–800 时，数值 0 被过滤，首段只剩 2 站，整体失败仍留下 `Edge_rear`。两项的 side 路径均报 `img`。 |
| `pipe_run` 5 | 先 `clearance.help` 存 `helped`，再引用它。dry-run 的第二步缺工件，实际运行故意加错参，失败回执仍存 `second`。未知操作存 `bad` 并止于首步。已有工件可解析，实跑 `workflow.pipeline.put` 成功复制 `@helped.module`。 |
| `shape_search` 2 | 单位方块，`aabb_err` 目标 `[2,1,1]`，sx 取 1、2、3。由真实 Host 的 `dry_run` 生成规格，再由真实 `dsh_loop_sync` 运行。第 2 步误差 0，末次宽 3，导出并回放最佳脚本后宽 2。未测 GUI 轮询或 Host 自动恢复。 |
| `shapesolve_solve`、`route.shape_solve` 共 6 | 复用模块的解析矩形参考，正面和顶面各 128 px，正交范围 100，目标 40×20×30，初值均为 30，范围 5–60，seed 3、90 轮、8000 ms。两视图 IoU 均为 1，实测尺寸约 40.221626×19.864544×30.080236。只让自编 `apply` 在第 99 次即最后重放时抛错，仍返回成功及原最优值，实际 Z 为 29.530235。空参数均被拒绝。 |
| `gate_plan` 2、`gate_run` 3 | 只含 `audit_scene` 且判据为 `clean == True`。内联 plan 只列一门，加载自编 Python 规格时场景属性被写成 17，断言后移除。空场景为 fail，闭合方块未查自交为 degraded，开启自交检查为 pass。三份 `out_json` 与回执的判定一致。 |
| `gate_deliver`、`route.model_deliver` 共 6 | 同三组输入，不强制。前两组被阻断，pass 后 [导出入口](../../blender/python/dsh_blender_runtime/workflow/gate/api.py#L102)报 `name 'K' is not defined`，两条入口的六个输出目录均为空。 |
| `generator_run` 5 | 缺文件正常早退。自编单方块在工厂子进程因缺运行时包而 refuted，进程仍退出 0。脚本显式加入本仓库 Python 包根后得到 1 件、12 三角形。保持源码和参数，`expect.objects` 从 1 改为 2，命中缓存仍为 supported，禁用缓存后为 refuted。 |

按[仓库测试分层](../../tests/README.md)执行 `npm run test:python -- tests/unit/python/test_modeling_inventory.py`。单测只读取测试夹具与导出对象，检查目录分区、归属、可调用键、派发表、策略、消费项和六组黄金引用。生成目录与工具枚举的逐名比对在本次盘点中另行完成。真实替代仍需按[算子面规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-operator-surface/spec.md)与第 8 组任务核对结果、错误、写集、副作用和调用者迁移。
