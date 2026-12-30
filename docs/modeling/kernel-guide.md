# 内核调用说明与已知边界（4.11 / 8.9）

本说明记录当前经公开 `blender_op` 可调用的建模动作、发现方式、真实参数单位、副作用、迁移区别、可执行示例、失败边界与范围限制。本文不新增程序行为，也不把内部 Python 类名或实验入口写成模型 API。

权威来源：[contracts/source/modeling.json](../../contracts/source/modeling.json)（62 个声明动作：8 个 Host 账本动作 + 48 个 Blender 会话动作 + 6 个纯计算动作）· [接口冻结草案](interface-freeze-v1.md) · [启用与回退](rollout-and-rollback.md) · [算子迁移记录](operator-migration.md) · [公开帮助冒烟夹具](../../tests/integration/blender/modeling/catalog_help_smoke.py)。

**证据口径。** 4.10 最小内核的两条双端链（DSH Web / DSH Desktop `0.4.0-alpha.2` + 真实 Blender `4.2.23`）仍是真实历史实测，记录在 §3.3 与 §6.3；8.2–8.7 新增能力与公开帮助示例由真实 Blender 4.2.23 背景夹具 `catalog_help_smoke.py` 验证（`node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/catalog_help_smoke.py` 退出 0）。后者是单机真实 bpy 证据，**不等于**真实双端 PTC 全路径已通过；本文不宣称双端全路径已覆盖 8.2–8.7。

## 1. 版本、默认关闭与工具面

### 1.1 前置版本与切片

| 项 | 实测值 |
| --- | --- |
| DSH 宿主 | DSH Web `0.4.0-alpha.2`；DSH Desktop `0.4.0-alpha.2`（Electron `44.11.5`，Node `24.22.3`） |
| 插件包 | 当前试用包 `3.1.0-alpha.3`，下文历史联测用 `3.1.0-alpha.2` |
| Blender / 运行方式 | `4.2.23`，非后台 GUI 会话；addon protocol 13；`doctor` 为 `ok` |
| 目标 profile | `web` 与 `desktop` 分别独立判定 |

宿主内部的 `kernelActions` 选择器（[src/modeling/rollout.ts](../../src/modeling/rollout.ts)）要求累计启用 `4.1`、`4.2`、`4.9`、`4.10`，并且 `version` **精确等于** `0.4.0-alpha.2`。`0.4.0-alpha.1` 计划不会打开这些新动作；`0.4.0-alpha.3`、非法 JSON、缺少任一前置切片或把另一目标的计划写进本端都会保持旧路径或按失败关闭处理。各能力按累计前置开启：

| 能力 | 所需切片（该端 `enable` 同时包含） |
| --- | --- |
| 最小内核（4.10）与 GN（5.10） | `4.1`、`4.2`、`4.9`、`4.10`；GN 再加 `5.10` |
| 可调效果（8.2，`modeling_effect_*`） | `4.1`、`4.2`、`4.9`、`4.10`、`8.2` |
| 立即几何（8.3，含 `modeling_box_create` 等原语） | `4.1`、`4.2`、`4.9`、`4.10`、`8.3` |
| world-space join（8.4） | `4.1`、`4.2`、`4.9`、`4.10`、`8.4` |
| 网格修复／减面（8.5） | `4.1`、`4.2`、`4.9`、`4.10`、`8.5` |
| 雕刻／重拓扑（8.6） | `4.1`、`4.2`、`4.9`、`4.10`、`8.6` |
| 纯计算曲面／形状（8.7） | `4.1`、`4.2`、`8.7` |

4.10 实测两端在各自目标计划中启用的切片相同：`2.1, 2.2, 2.3, 2.8, 2.9, 3.6, 3.7, 4.1, 4.2, 4.9, 4.10`；这是实测者的显式选择，不是默认值，当时未包含 `8.2`–`8.7`。

### 1.2 默认关闭

矩阵中的所有切片均为 `defaultEnabled:false`；没有任何 P 动作默认打开，也没有可被模型读取或改写的硬编码布尔旗标。启用只能由操作者通过**本次进程**的环境变量 `DSH_BLENDER_MODELING_ROLLOUT` 显式选择，模型没有开启动作的入口。缺少前置（例如只有 `4.1`、`4.2`、`4.10` 而缺 `4.9`，或未启用 `8.2`）时，对应动作不暴露；此时调用被拒绝且不会触达场景。启用、关闭与回退步骤见[启用与回退](rollout-and-rollback.md)。

### 1.3 工具面与计数

- 模型可见顶层 Blender 工具仍为**六个**：`blender_inspect`、`blender_op`、`blender_py`、`blender_run`、`blender_see`、`blender_session`；不新增第七个工具，也不新增 `blender_gn` 之类工具。所有建模动作都是 `blender_op` 的 `op` 值，并各自带闭合的 `modeling` 参数对象；旧动作与旧工具 envelope 保持兼容。
- 当前声明共 **62** 项：8 个 Host-local 账本动作（`modeling_task_*`）、48 个 Blender 会话 P 动作、6 个纯计算只读动作（`modeling_surface_*`、`modeling_shape_*`）。运行时只暴露**实际启用且实现就绪**的动作。
- PTC 仍由 `run_code` 编排；同一程序内顺序调用多次 `tools.blender_op`，不需要退出会话或手写 bpy 对象。
- 未启用、版本不符或运行时注册未就绪时，`blender_op` 不暴露对应建模动作；调用被拒且不会执行场景修改。

## 2. 发现、参数单位与动作族

### 2.1 公开发现入口（本地，不启动 Blender）

```js
await tools.blender_op({ action: 'help', args: { family: 'modeling' } })
await tools.blender_op({ action: 'plan', op: 'catalog', args: { family: 'modeling' } })
await tools.blender_op({ action: 'plan', op: 'catalog', args: { family: 'modeling', op: 'modeling_effect_add' } })
```

- `action=help, args.family=modeling` 与 `family:'modeling'` 目录按**当前进程实际已启用的能力**（分片已开启且真实实现就绪）本地生成，不需要 ready 的 Blender 会话，也不启动 Blender；默认全关时不列出建模动作。关闭某个分片后，其动作不会从替代路径继续出现。
- 带 `op` 的 catalog 返回该动作的闭合参数 schema（字段、类型、必填与错误目录），与 [modeling.json](../../contracts/source/modeling.json) 及生成注册表一致；以回执为准。不要背记旧表或猜测未列出的动作。

### 2.2 调用形状

```js
const r = await tools.blender_op({
  action: 'plan',
  op: 'modeling_effect_add',
  modeling: { target: baseRef, effect: 'bevel', parameters: { width_mm: 10, segments: 2, angle_deg: 30 }, persistence: 'keep_live' },
  session_id: SESSION,
})
```

- `action: 'plan'` 是实测使用的形式；省略 `action` 默认即 `plan`。`op` 为建模动作名，`modeling` 是该动作的闭合参数对象（多余字段、未知字段与错误类型被拒绝），`session_id` 为已 attach 的 `user-gui:<instance>` 会话。
- 纯计算动作（8.7）不传 `session_id`、不申请写租约、不伪造场景引用；其余 P 动作需要 ready 的已授权 GUI 会话，写动作需要独占写范围。Host 账本动作 `modeling_task_*` 为 Host-local，不占 Blender 会话租约。

### 2.3 参数单位与类型

| 类别 | 字段与单位 |
| --- | --- |
| 长度（毫米） | 所有 `*_mm` 字段（`length_mm`、`width_mm`、`height_mm`、`x_mm`/`y_mm`/`z_mm`、`p0_mm`/`p1_mm`、`radius_mm`、`a0_mm`/`a1_mm`、`profile_mm`/`rings_mm`/`sections_mm`、`holes_mm`/`slots_mm`、`width_mm`、`thickness_mm`、`offset_mm`、`constant_offset_mm`、`merge_threshold_mm`）为**毫米**，内核按场景 unit scale 换算为 Blender 场景单位。 |
| 角度 | `angle_deg` 为度，有限数且在 `[0,180]`。 |
| 索引与计数 | `index` 为从 0 开始的栈位置；`segments`／`count` 为正整数，并受运行时声明上限约束（如 bevel `segments` 1–64、array `count` 1–100、subdivision `levels` 0–6）。 |
| 数值 | `gn_number` 为有限数；`offset` 等归一化参数按声明范围（如 solidify `offset` 在 `[-1,1]`）。 |
| 场景单位（**不是**毫米） | `modeling_mesh_repair` 的 `merge_threshold`、`eps_area`；`modeling_sculpt_remesh` 的 `voxel_size`；`modeling_sculpt_displace` 的 `strokes[].points` 与 `radius`。它们直接使用 Blender 场景单位。 |
| 资源引用 | `ResourceRef` 为 `{id, kind, revision, generation}`；`revision` 是乐观并发前置，必须使用回执返回的最新引用。 |
| 持久性 | `persistence` 为 `keep_live` 或 `bake`，由调用显式选择；立即几何、join、网格修复／减面、remesh／displace 的声明持久性为 `bake`（不产生 live 修改器），`modeling_sculpt_multires` 为 `keep_live`。 |

### 2.4 动作族与真实副作用

| 族（分片） | 动作 | 读写 | 真实副作用 |
| --- | --- | --- | --- |
| 观察与评估 | `modeling_observe`、`modeling_modifier_list`、`modeling_evaluate` | 只读 | 不推进修订、不写场景；`modeling_evaluate` 只返回观察与三态判定，不写任务账本。 |
| 最小内核（4.10） | `modeling_bevel_add/set`、`modeling_modifier_move/enable/remove/bake`、`modeling_boolean_add` | 写 | `keep_live` 保留可调修改器、基础网格不变、`evaluated` 变化；显式 `bake` 固化指定修改器并移除它；布尔默认保留切割体，`consume_cutter:true` 需显式且具备检查点。 |
| 可调效果（8.2） | `modeling_effect_list`（只读）；`modeling_effect_add/set/move/enable/remove/bake`（写） | 读写 | 六类效果：`bevel`、`boolean`、`subdivision_surface`、`solidify`、`mirror`、`array`。`add` 的 `keep_live` 添加 live 修改器（基础网格不变）；`add` 的 `bake` 仅在栈为空时允许并直接固化；`set` 只改给定非空子集且至少一项变化，其他栈项不动；`move`/`enable`/`remove` 只影响指定修改器；`bake` 仅允许栈首效果，固化后基础网格变为求值结果、其余栈项保留。 |
| 立即几何（8.3） | `modeling_box_create`、`modeling_cylinder_create`、`modeling_prism_create`、`modeling_loft_create`、`modeling_stack_create`、`modeling_boolean_cut`、`modeling_hole_cut`、`modeling_slots_cut`、`modeling_bevel_bake`、`modeling_shade_auto`、`modeling_shade_flat`、`modeling_normals_recalc`、`modeling_mirror_create`、`modeling_array_create` | 写 | 全部为 `bake` 语义，不添加 live 修改器。原语创建新的对象与网格（初始 revision 1）；cut／bevel／shade／normals 直接改目标基础几何并推进修订；`mirror_create`／`array_create` 生成**独立对象**并保留原对象。 |
| world-space join（8.4） | `modeling_join_world_space` | 写 | 必须 `persistence:'bake'`、`consume_sources:true`，`targets` 为有序互异对象引用且至少 2 项。把后续源对象的完整 `matrix_world` 烘焙进首项；首项保留身份与 owner、revision 前进 1，其余源对象及其独占网格被消费（旧引用解析为 `modeling_resource_missing`）。带 modifier／子对象／父对象或共享网格的目标在写入前拒绝。 |
| 网格修复／减面（8.5） | `modeling_mesh_repair`、`modeling_mesh_decimate` | 写 | 仅 `bake`：在检查点保护下直接改基础拓扑并推进修订，旧拓扑观察与证据过期；失败补偿或标 `needs_recovery`。要求目标没有 modifier 等前置条件，不适用输入写入前拒绝。 |
| 雕刻／重拓扑（8.6） | `modeling_sculpt_remesh`、`modeling_sculpt_displace`（`bake`）；`modeling_sculpt_multires`（`keep_live`） | 写 | `remesh`／`displace` 重建或变形基础网格；`multires` 添加可调多级细分修改器并保留 live。高影响操作需独占范围与检查点，失败可补偿或标 `needs_recovery`。 |
| 纯计算（8.7） | `modeling_surface_spec_normalize`、`modeling_surface_mesh_data`、`modeling_shape_plan`、`modeling_shape_draft`、`modeling_shape_draft_check`、`modeling_shape_help` | 只读 | 无场景、无 Blender 会话、无写租约；不产生 bpy 修改、不标假修订，只返回计算数据、摘要与适用边界。 |
| 几何节点（5.10）／账本（3.6、3.7） | `modeling_gn_*`；`modeling_task_*` | 读写 | GN 按受保护写路径修改私有／共享节点树；任务动作由 Host 账本执行。细节见[用户指南](user-guide.md)与[评估说明](evaluation-guide.md)。 |

## 3. 稳定资源引用与可执行示例

### 3.1 资源引用、身份与修订

- `ResourceRef` 为 `{id, kind, revision, generation}`：`id` 是稳定 UUID，不依赖对象名或内存指针；`revision` 是正整数，传入时作为乐观并发前置条件；`generation` 从 0 开始。
- 身份跨对象改名、保存重开保持；仅改名或修改与几何无关的元数据不推进几何修订；删除后旧引用失效，不会误绑后来出现的同名对象；共享网格、被引用切割体或节点图的变化会使依赖观察失效。
- **始终使用回执返回的新引用**：修改后目标修订增加，继续用旧修订会得到 `modeling_revision_conflict`。`modeling_observe` 的 `revisions` 同时列出目标及其依赖（网格、修改器、切割体等）的修订。真实测试见 [resource_identity.py](../../tests/integration/blender/modeling/resource_identity.py) 与 [revision_dependencies.py](../../tests/integration/blender/modeling/revision_dependencies.py)。

### 3.2 公开帮助示例链：box → effect_add → effect_set → observe → effect_bake

以下参数与 `action=help, args.family=modeling`／`catalog family=modeling` 展示的公开帮助示例一致，并在真实 Blender 4.2.23 夹具 [catalog_help_smoke.py](../../tests/integration/blender/modeling/catalog_help_smoke.py) 中经 `dispatch.bound_call` + `dispatch.execute` 黑盒执行。默认场景单位 1 m：100 mm 立方体中心在原点时 bounds 为 ±0.05 m、size 0.1 m。

```js
const SESSION = '<user-gui:instance>'
const call = async (op, modeling) => {
  const r = await tools.blender_op({ action: 'plan', op, modeling, session_id: SESSION })
  if (!r || r.version !== 1 || r.op !== op || r.ok !== true) {
    throw new Error('OP_REJECTED ' + op + ' ' + JSON.stringify(r?.failure ?? r))
  }
  return r
}

// 1) 切形状基体：不再需要 blender_py + resources.adopt
const box = await call('modeling_box_create', {
  length_mm: 100, width_mm: 100, height_mm: 100, x_mm: 0, y_mm: 0, z_mm: 0,
  name: 'HelpSmokeBox', persistence: 'bake',
})
let target = box.affected[0]      // 新对象引用 revision 1；box.created.mesh 为新网格引用

// 2) 加 live 倒角（keep_live）：基础网格不变，evaluated 变化
const added = await call('modeling_effect_add', {
  target, effect: 'bevel',
  parameters: { width_mm: 10, segments: 2, angle_deg: 30 }, persistence: 'keep_live',
})
target = added.affected[0]        // revision 2
const bevel = added.modifier      // 修改器引用 revision 1；added.stack 仅 [BEVEL]

// 3) 调参：只改声明参数子集，其他栈项不动
const set = await call('modeling_effect_set', {
  target, modifier: bevel, parameters: { width_mm: 20 },
})
target = set.affected[0]          // revision 3
const bevel2 = set.affected[1]    // 修改器引用 revision 2；set.changed === ['width_mm']

// 4) 完整求值观察（只读，不推进修订）
const observed = await call('modeling_observe', { targets: [target], view: 'evaluated' })
// observed.observations[0].data.counts.faces === 54；digest 与 set 一致

// 5) 显式固化栈首效果：基础网格变为求值结果，其余栈项保留
const baked = await call('modeling_effect_bake', {
  target, modifier: bevel2, persistence: 'bake',
})
// baked.persistence === 'bake'；baked.baked_modifier === bevel2；baked.modifier === null
// 若栈中还有第二效果（如 solidify），baked.stack 保留它，且 evaluated 结果不变
```

真实夹具在 Blender 4.2.23 实测的数值与修订（全部 `ok:true`、`failure:null`）：

| 步骤 | 真实调用 | 实测事实 |
| --- | --- | --- |
| 1 | `modeling_box_create {length_mm:100, width_mm:100, height_mm:100, x_mm:0, y_mm:0, z_mm:0, name:'HelpSmokeBox', persistence:'bake'}` | `affected` 为 [对象 rev1, 网格 rev1]；`targets` 为空；evaluated 8 顶点／12 边／6 面／12 三角面；bounds min `[-0.05,-0.05,-0.05]`、max `[0.05,0.05,0.05]`、size `[0.1,0.1,0.1]`；coverage `complete`。 |
| 2 | `modeling_effect_add {target, effect:'bevel', parameters:{width_mm:10, segments:2, angle_deg:30}, persistence:'keep_live'}` | 目标 rev1→2；`modifier` 为 rev1 修改器；`stack` 仅 `BEVEL`；evaluated 54 面；同一目标 base 仍 6 面。 |
| 3 | `modeling_effect_set {target, modifier:bevel, parameters:{width_mm:20}}` | 目标 rev2→3、修改器 rev1→2；`changed:['width_mm']`；`stack` 仍仅 `BEVEL`；evaluated digest 相对第 2 步改变。 |
| 4 | `modeling_observe {targets:[target], view:'evaluated'}` | 54 面；digest 与第 3 步一致；`revisions` 含目标 3、网格 1、修改器 2；`committed:false`、`persistence:null`。 |
| 5 | 可选保留栈验证：先 `modeling_effect_add {effect:'solidify', parameters:{thickness_mm:10}, persistence:'keep_live'}`，再 `modeling_effect_bake {modifier:bevel2, persistence:'bake'}` | 加 solidify 后 `stack` 为 `[BEVEL, SOLIDIFY]`、evaluated 108 面；固化 bevel 后目标 rev4→5、`baked_mesh` 为新网格 rev1、旧修改器引用解析为 `modeling_resource_missing`、`stack` 保留 `[SOLIDIFY]`、evaluated 仍 108 面；之后 base 为 54 面且 digest 等于第 4 步 bevel-only digest；solidify 修改器引用仍可解析。 |

### 3.3 4.10 双端实测链（历史证据，仍可执行）

4.10 的两条真实双端链用公开 `blender_py` 创建 1×1×1 基体并调用 `resources.adopt(mesh,'mesh')`／`resources.adopt(ob,'object')` 登记，然后经 `blender_op` 执行 `modeling_bevel_add`（`keep_live`）→ `modeling_bevel_set` → `modeling_observe` → `modeling_modifier_bake` → base 观察。实测（两端一致）：面数 `[6, 54, 98, 98, 98, 98]`；目标 revision `1→2→3→3→4→4`，修改器 revision `1→2`；`persistence` 为 `['keep_live','bake']`；固化后 `domain.stack` 为空、`baked_mesh` 为新 mesh rev1、base digest 等于固化前 evaluated digest。`modeling_bevel_set` 回执 `domain.changed=['segments','width']`。布尔链实测：`modeling_boolean_add {target, cutter, operation:'difference', persistence:'keep_live', consume_cutter:false}` 保留切割体（revision 保持 1），evaluated 6 面、bounds `[-1,-1,-1]`→`[0.5,1,1]`；先 `keep_live` 再固化后目标脱离切割体依赖；`consume_cutter:true` 消费路径未在双端链执行。这两条链的原始证据仅保存在本机只读证据目录，不随仓库分发。

## 4. 基础与完整求值观察（base / evaluated）

- `modeling_observe` 的 `targets` 是非空且不重复的 `ResourceRef` 列表，`view` 只能是 `base` 或 `evaluated`。
- `base` 读目标的基础数据（不含修改器求值）；`evaluated` 读完整修改器／节点栈求值后的实际产物。4.10 链中加 live Bevel 后 evaluated 为 54 面、调参后 98 面，固化前 base 保持 8 顶点／6 面；固化后 base 读回 98 面且与固化后 evaluated digest 相同。
- 观察回执字段：`target`（稳定引用与修订）、`view`、`revisions`（目标与全部相关依赖的修订映射）、`digest`（64 位小写 SHA-256）、`coverage`、`data`（`space:'world'`、`counts`: vertices/edges/faces/triangles/boundary_edges/loose_edges/objects/instances、`bounds`: min/max/size、`empty`）。只读调用不推进任何修订；重复读同一未变状态得到相同 digest。
- 不能拿 base 面数判断最终交付或预算；有 live 修改器时必须读 `evaluated`。本动作返回的是观察事实，不是评估 `pass`/`fail`/`degraded` 判定，也不写任务账本。
- 带布尔 live 修改器的目标，其 evaluated 观察的 `revisions` 同时包含目标对象、目标网格、修改器、切割体及其网格；移动切割体后目标引用 revision 不变，但 evaluated digest 与依赖修订改变。
- `modeling_modifier_list` 与 `modeling_effect_list` 只读查询有序栈（index、id、name、type、enabled、supported、parameters 与稳定修改器引用）。

## 5. 保留与固化（keep_live / bake）

- **保留 live（`keep_live`）**：`modeling_effect_add`／`modeling_bevel_add` 保留可调修改器，基础数据保持原低面笼，`evaluated` 反映结果；`modeling_effect_set`／`modeling_bevel_set` 只改声明参数（至少一项），推进目标与修改器修订，回执 `persistence:null`（不表示 bake，也不取消 live）；不自动 apply。
- **显式固化（`bake`）**：`modeling_effect_bake` 仅允许栈首效果，固化后基础网格变为求值结果、该修改器从栈中移除并产生新的 `baked_mesh` 引用、其余栈项保留；`modeling_modifier_bake` 仅固化指定效果并保留无关栈项。`modeling_effect_add` 的 `persistence:'bake'` 仅在栈为空时允许；立即几何的 `bake` 直接改基础几何且不创建可调栈项。
- **输入保留**：布尔效果与布尔切割默认保留切割体（`consume_cutter:false`）；只有显式、有权限且可恢复时才可能消费输入。`modeling_join_world_space` 相反，要求显式 `consume_sources:true` 并在回执中列出被消费源对象；`modeling_mirror_create`／`modeling_array_create` 保留原对象并生成独立新对象。

## 6. 只读、写权限、失败诊断与实测记录

### 6.1 权限与失败形状

- **只读动作**：`effect:read` 的会话读取需要已就绪的 GUI 会话，但不申请独占写范围（可信上下文不含写 scope）；对 `main` 与 `sub` 均可用，不改变目标与修订。纯计算动作（8.7）连会话也不需要。
- **写动作**：需要已授权会话与覆盖实际写入的独占写范围，并在单一 Blender 主线程上串行提交；不支持可抢占的并发 bpy。子 Agent 调用前须由主 Agent 通过既有 `blender_session` 授权范围；身份来自宿主上下文，不接受模型参数自报。
- **统一失败形状**：建模动作失败时 `ok:false`、`committed:false`、`complete:false`、`persistence:null`，必带 `failure:{code, scene_changed, recovery}`。`scene_changed` 为 `false`/`true`/`"unknown"`；`recovery` 为 `rejected_before_write`、`compensated` 或 `needs_recovery`。只有核对恢复后的身份与摘要后才可用 `compensated`；变化不明、部分修改或恢复失败必须 `needs_recovery`，且不得继续沿用受影响资源的旧证据。成功回执要求 `ok:true`、`failure:null` 且有已提交／完成结果；未执行、部分执行或状态未知不得伪装成功。执行成功与评估 verdict 相互独立。

### 6.2 失败边界（真实夹具已执行）

`catalog_help_smoke.py` 在真实 Blender 4.2.23 中实际触发并断言以下拒绝；全部返回 `scene_changed:false`、`recovery:'rejected_before_write'`，场景快照与恢复状态保持干净：

| 真实调用情形 | 错误码 | 处理 |
| --- | --- | --- |
| 未绑定受信上下文直接调用 `dispatch.execute` | `caller_identity_required` | 只能经宿主受信调用；模型不能自报身份 |
| 只读动作（`modeling_observe`）传入写 scope | `scope_forbidden` | 只读动作不传写 scope |
| 写动作缺少独占 scope 或 scope id 与会话不匹配 | `scope_forbidden` | 由主 Agent 授权并匹配当前会话 |
| 未知 effect（如 `displace`）或多余参数字段 | `invalid_params` | 按 `catalog family:'modeling', op:<动作>` 的闭合 schema 修正 |
| 使用已过期修订的旧引用（`modeling_effect_list`） | `modeling_revision_conflict` | 重新观察并改用回执返回的新引用与修订 |
| 对非栈首效果调用 `modeling_effect_bake` | `modeling_invalid_order` | 只固化栈首效果；先读取栈再调整 |
| 非空修改器栈上 `modeling_effect_add` 传 `persistence:'bake'` | `modeling_invalid_order` | 空栈才能直接 bake add；先移除或固化现有栈项 |
| `modeling_effect_bake` 传 `persistence:'keep_live'` | `invalid_params` | bake 动作的 `persistence` 必须为 `bake` |
| 调用旧别名 `modeling_join` | `unsupported` | 使用正式 `modeling_join_world_space`（不提供旧别名转发） |
| 未启用分片或实现未就绪时调用 | `unsupported`（或不暴露动作） | 由操作者显式启用对应分片；不降级到替代路径 |

其他已声明错误码：`scope_conflict`（范围／共享写冲突）、`session_required`／`session_not_ready`（无就绪会话或会话未连接）、`modeling_resource_missing`（引用不存在或已被消费／删除）、`modeling_coverage_incomplete`（求值覆盖不完整，不得当完整通过）、`modeling_recovery_required`（写入状态不明或恢复失败，停止后续依赖写入并按恢复状态处理）、`modeling_decision_unavailable`／`modeling_decision_invalid`（评估／高风险决定授权范围，不属于内核写入，保持阻断）。

### 6.3 4.10 双端实测的权限记录

主 Agent attach 后，子 Agent 未获授权时用 `blender_py` 改切割体会被 `scope_required` 拒绝且几何不变；主 Agent 授予 `exclusive` 后子 Agent 的 `blender_py` 写入成功（切割体 x:1.5→0.5，revision 1→2）；撤销授权后同一子 Agent 的写入与删除目标都被 `scope_required` 拒绝且几何未变。两次运行中 Web 的宿主权限模式为 `danger-full-access`、Desktop 为 `read-only`，两端都走同一 Blender 会话授权校验，未出现无授权写入。`blender_py` 仍是独占写路径，不因建模动作存在而被禁用。

## 7. `blender_py` 外部变更栅栏（py 栅栏）

- 栅栏属于 4.9 候选路径，需要累计启用 `4.1`、`4.2`、`4.9`（在精确 `0.4.0-alpha.2`）。它只覆盖经 `blender_py` 的公开脚本路径，不尝试给任意 bpy 代码做自动事务或逐个插桩。
- **行为**：用户脚本仍只执行一次，原始输出、异常与控制流语义不变；候选路径在脚本执行后追加一次固定的独占栅栏探针（不修改、不重写、不二次执行用户脚本）。脚本抛异常或只完成部分修改时仍会发布栅栏；若 Gateway 拒绝独占写或调用未授权，则既不执行脚本也不发布探针。
- **无自动补偿**：栅栏只记录“发生过绕路写入”并让相关缓存／观察失效，不回滚脚本的部分修改，也不创建检查点；脚本自身异常后的残余修改保持原样（真实 Blender 测试 [external_py_fence.py](../../tests/integration/blender/modeling/external_py_fence.py) 与宿主集成测试 [py-fence.test.ts](../../tests/integration/js/modeling/py-fence.test.ts)）。
- **失效规则**：只读脚本或仅对象／网格改名等元数据变化不推进几何修订；直接改几何会推进被改资源的修订并列出受影响依赖，使旧观察过期；共享网格被改时两个引用者都受影响；布尔目标的切割体被直接移动时，切割体 revision 增加、目标自身 revision 不变，但目标旧 evaluated 观察失效，新观察返回新 digest 与包含新切割体修订的 revisions。若后续内核观察使用了过期自身修订的引用，则返回 `modeling_revision_conflict`。
- **调用者纪律**：任何 `blender_py` 调用之后都应把之前的观察视为可能过期，改用当前引用重新 `modeling_observe`；脚本成功不等于旧证据仍有效。

## 8. 迁移区别（8.2–8.7 与旧入口）

- **可调效果（8.2）对比旧最小内核**：`modeling_effect_*` 是通用效果接口，覆盖 `bevel`、`boolean`、`subdivision_surface`、`solidify`、`mirror`、`array` 六类，使用闭合类型化参数与统一 `list/add/set/move/enable/remove/bake`；旧 `modeling_bevel_add/set`、`modeling_modifier_*`、`modeling_boolean_add` 仍保留为已声明的兼容入口，新工作优先用 `modeling_effect_*`。旧名尚未退役（8.10 未执行），两者都不提供隐藏 alias。
- **立即几何（8.3）对比 live 效果**：`modeling_bevel_bake` 直接对基础几何倒角、不添加可调栈项；`modeling_mirror_create`／`modeling_array_create` 生成独立对象并保留原对象；需要可调修改器时用 `modeling_effect_add`（`mirror`／`array`／`bevel`）并选 `keep_live`。`modeling_box_create` 等原语取代“`blender_py` + `resources.adopt` 建基体”的临时做法；`resources.adopt` 仍用于登记已存在的 bpy 数据。
- **world-space join（8.4，breaking）**：旧 `geometry.geo.join` 直接合并基础网格并丢弃每个对象的 `matrix_world`；现在旧名保留签名但改为保留世界变换（旋转、非均匀缩放、负行列式绕序与材质重映射），结果对象变换重置为单位阵。正式动作 `modeling_join_world_space` 要求显式 `consume_sources:true` 与 `persistence:'bake'`，不提供旧语义兼容开关或旧名 `modeling_join` 转发（返回 `unsupported`）。详见[算子迁移记录](operator-migration.md)。
- **网格修复／减面（8.5）与雕刻（8.6）**：适配器复用既有成熟算法，但经统一意图、真实写集、检查点与回执暴露；它们是 `bake` 拓扑修改（`modeling_sculpt_multires` 例外，为 `keep_live` 可调修改器），不是 live 修改器，也不泄漏裸 bpy。成功后基础统计改变、修订推进，旧拓扑观察与例外失效。
- **纯计算（8.7）**：`modeling_surface_*` 与 `modeling_shape_*` 通过无 bpy 的纯计算通道输出与旧公式一致的数值／数据，不需要 Blender 会话或写租约，不产生修订，也不把曲面结果宣称为可编辑多边形或可 live 调形。
- 旧建模名退役、迁移台账批准与技能参考正文更新不在本文范围；未获明确批准的旧名保持现状。

## 9. 截图证据、范围限制与维护者入口

### 9.1 截图证据状态

4.10 双端真机实测**没有采集截图／视觉图像证据**：所有 `blender_py` 调用均为 `see:false`，全程未调用 `blender_see`；两端报告的 `uiVerified` 均为 `false`，Desktop 启动摘要的 `visibleWindow` 为 `false`。8.9 公开帮助冒烟夹具是后台 Blender 4.2 进程，同样不产生截图。若任务需要视觉反馈，应按软规范在改动后的同一 `run_code` 内另行调用 `blender_see` 并检查实际回传图像；这不是本次实测的一部分，也不自动构成评估 `pass`。

### 9.2 范围限制（未覆盖与勿宣称）

- **默认关闭、分片启用、精确 alpha.2**：没有切为正式推荐或默认开启（9.11 未执行）；其它宿主版本、未启用切片或缺少前置的目标都不暴露对应动作。
- **8.2–8.7 的证据边界**：这些能力的公开帮助示例与失败边界由真实 Blender 4.2.23 后台夹具 `catalog_help_smoke.py` 验证；它们**没有**在本次双端 PTC 真机链上逐项实测，不要把本文当作双端全路径已通过的声明。网格修复／减面、雕刻与纯计算的域级真实测试见各任务夹具（如 `mesh_fix_adapters.py`、`sculpt_adapters.py`、`immediate_geometry_family.py`、`join_world_space.py`）。
- **未在 4.10 双端链直接验证的旧动作**：`modeling_modifier_list`、`modeling_modifier_move`、`modeling_modifier_enable`、`modeling_modifier_remove`；`modeling_bevel_add` 的 `persistence:'bake'`；`modeling_boolean_add` 的 `persistence:'bake'` 与 `consume_cutter:true` 消费路径。它们由声明与域／集成测试约束。
- **完整安全写集与恢复属第 7 组**：已验证单一 exclusive 范围、失败拒绝与固化分离；不是任意写入已安全，也没有通用自动 undo、范围检查点或跨 actor 恢复的完整承诺。`blender_py` 绕路写入不回滚。
- **场景与视觉范围**：只验证了临时场景中的基体、修改器栈、切割体与基础统计／边界；未覆盖复杂拓扑、材质、UV、渲染、曲线／体积／点云、保存重开、正式回放或用户项目。
- **GN、评估、只读视图**：按各自指南与分片启用阅读；本文不把它们宣称为 4.10 双端链的一部分。

### 9.3 维护者核对入口

- 声明与回执契约：[contracts/source/modeling.json](../../contracts/source/modeling.json)、[接口冻结草案](interface-freeze-v1.md)
- 启用／回退与版本前：[rollout-and-rollback.md](rollout-and-rollback.md)、[rollout.ts](../../src/modeling/rollout.ts)
- 公开帮助示例与失败边界真实夹具：[catalog_help_smoke.py](../../tests/integration/blender/modeling/catalog_help_smoke.py)
- 面与回执契约测试：[first-ops-surface.test.ts](../../tests/contract/modeling/first-ops-surface.test.ts)、[kernel-ptc-smoke.test.ts](../../tests/integration/js/modeling/kernel-ptc-smoke.test.ts)
- 真实 Blender 域测试：[live_bevel_stack.py](../../tests/integration/blender/modeling/live_bevel_stack.py)、[boolean_live_dependencies.py](../../tests/integration/blender/modeling/boolean_live_dependencies.py)、[observe_evaluated.py](../../tests/integration/blender/modeling/observe_evaluated.py)、[resource_identity.py](../../tests/integration/blender/modeling/resource_identity.py)、[revision_dependencies.py](../../tests/integration/blender/modeling/revision_dependencies.py)、[external_py_fence.py](../../tests/integration/blender/modeling/external_py_fence.py)
- py 栅栏宿主集成测试：[py-fence.test.ts](../../tests/integration/js/modeling/py-fence.test.ts)

双端真机实测的原始汇总与只读探针仅保存在本机只读证据目录，不随仓库分发；本文已去除路径、人员名、身份标识、凭据与试验私有内容。
