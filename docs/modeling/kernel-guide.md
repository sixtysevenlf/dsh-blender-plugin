# 内核调用说明与已知边界（4.11 / 8.9）

本说明记录当前经公开 `blender_op` 可调用的建模动作、发现方式、真实参数单位、副作用、迁移区别、可执行示例、失败边界与范围限制。本文不新增程序行为，也不把内部 Python 类名或实验入口写成模型 API。

权威来源：[contracts/source/modeling.json](../../contracts/source/modeling.json)（62 个声明动作：8 个 Host 账本动作 + 48 个 Blender 会话动作 + 6 个纯计算动作）· [接口冻结草案](interface-freeze-v1.md) · [启用与回退](rollout-and-rollback.md) · [算子迁移记录](operator-migration.md) · [公开帮助冒烟夹具](../../tests/integration/blender/modeling/catalog_help_smoke.py)。

**证据范围。** §3.2 记录公开 SDK 的 `blender_op` 示例与真实 Blender 后台验证。§3.3 和 §6.3 保留 4.10 的 DSH Web／Desktop 历史联测记录。另有 `catalog_help_smoke.py` 在真实 Blender 中直接测试 Python 分派、保留第二个栈项和写前拒绝。三者的入口与覆盖范围不同，详见 §9。

## 1. 版本、默认关闭与工具面

### 1.1 前置版本与切片

| 项 | 版本与历史联测条件 |
| --- | --- |
| DSH 宿主 | DSH Web `0.4.0-alpha.2`；DSH Desktop `0.4.0-alpha.2`（Electron `44.11.5`，Node `24.22.3`） |
| 插件包 | 当前试用包 `3.1.0-alpha.3`，下文历史联测用 `3.1.0-alpha.2` |
| Blender / 运行方式 | `4.2.23`，非后台 GUI 会话；addon protocol 13；`doctor` 为 `ok` |
| 目标 profile | `web` 与 `desktop` 分别独立判定 |

宿主内部的 `kernelActions` 选择器（[src/modeling/rollout.ts](../../src/modeling/rollout.ts)）要求累计启用 `4.1`、`4.2`、`4.9`、`4.10`，并且 `version` **精确等于** `0.4.0-alpha.2`。`0.4.0-alpha.1` 计划不会打开这些新动作；`0.4.0-alpha.3`、非法 JSON、缺少任一前置切片或把另一目标的计划写进本端都会保持旧路径或按失败关闭处理。各能力按累计前置开启：

| 能力 | 所需切片（该端 `enable` 同时包含） |
| --- | --- |
| 最小内核（4.10）与 GN（5.10） | `4.1`、`4.2`、`4.9`、`4.10`，GN 再加 `5.10` |
| 评估（`modeling_evaluate`） | `4.1`、`4.2`、`3.6`、`3.7`、`4.9`、`4.10`、`6.9` |
| 可调效果（8.2，`modeling_effect_*`） | `4.1`、`4.2`、`4.9`、`4.10`、`8.2` |
| 立即几何（8.3，含 `modeling_box_create` 等原语） | `4.1`、`4.2`、`4.9`、`4.10`、`8.3` |
| world-space join（8.4） | `4.1`、`4.2`、`4.9`、`4.10`、`8.4` |
| 网格修复／减面（8.5） | `4.1`、`4.2`、`4.9`、`4.10`、`8.5` |
| 雕刻／重拓扑（8.6） | `4.1`、`4.2`、`4.9`、`4.10`、`8.6` |
| 纯计算曲面／形状（8.7） | `4.1`、`4.2`、`8.7` |

4.10 实测两端在各自目标计划中启用的切片相同：`2.1, 2.2, 2.3, 2.8, 2.9, 3.6, 3.7, 4.1, 4.2, 4.9, 4.10`；这是实测者的显式选择，不是默认值，当时未包含 `8.2`–`8.7`。

### 1.2 默认关闭

所有切片默认关闭。操作者核实本端 DSH 版本后，可在插件设置中将 `modelingTrialVersion` 设为 `0.4.0-alpha.2`，重启并新建会话。隔离测试可用进程环境变量 `DSH_BLENDER_MODELING_ROLLOUT` 逐项选择。只要该变量存在就优先使用，即使为空或无效也不回退到插件设置。计划中的版本是声明值，不能证明实际宿主版本。缺少前置切片时，对应动作不可用。详见[启用与回退](rollout-and-rollback.md)。

### 1.3 工具面与计数

- 模型可见顶层 Blender 工具仍为**六个**：`blender_inspect`、`blender_op`、`blender_py`、`blender_run`、`blender_see`、`blender_session`；不新增第七个工具，也不新增 `blender_gn` 之类工具。所有建模动作都是 `blender_op` 的 `op` 值，并各自带闭合的 `modeling` 参数对象；旧动作与旧工具 envelope 保持兼容。
- 当前声明共 **62** 项：8 个 Host-local 账本动作（`modeling_task_*`）、48 个 Blender 会话 P 动作、6 个纯计算只读动作（`modeling_surface_*`、`modeling_shape_*`）。运行时只暴露**实际启用且实现就绪**的动作。
- PTC 仍由 `run_code` 编排；同一程序内顺序调用多次 `tools.blender_op`，不需要退出会话或手写 bpy 对象。
- 未启用、版本不符或运行时注册未就绪时，`blender_op` 不暴露对应建模动作；调用被拒且不会执行场景修改。

## 2. 发现、参数单位与动作族

### 2.1 公开发现入口（本地，不启动 Blender）

在已启用 §3.2 所需切片的会话中，用一次 `run_code` 查询帮助、动作列表和单个动作的参数。

```js
const help = await tools.blender_op({ action: 'help', args: { family: 'modeling' } })
const list = await tools.blender_op({ action: 'plan', op: 'catalog', args: { family: 'modeling' } })
const detail = await tools.blender_op({
  action: 'plan', op: 'catalog', args: { family: 'modeling', op: 'modeling_effect_add' },
})
return { help: help.text, ops: JSON.parse(list.text).actions.map(a => a.op), detail: JSON.parse(detail.text).actions }
```

- 帮助和目录按当前已启用、实现就绪的动作生成。`help.text` 列出分组和动作名。建模目录启用时，`catalog` 的 `text` 是 JSON 字符串，解析后从 `actions` 读取条目。指定 `args.op` 可取该动作的 `input`、`errors` 与 `roles`。先确认所需动作均已列出，缺失时按 §1 核对配置和运行时。
- 目录说明参数结构。执行时还要满足具体效果的约束。例如添加 `bevel` 要在 `parameters` 中同时给出正数 `width_mm`、整数 `segments` 和 `angle_deg`，调参时只传要改的非空子集。

### 2.2 场景调用与 Host v1 回执

- 场景动作使用 `tools.blender_op({ action: 'plan', op, modeling, session_id: SESSION })`。`action` 默认是 `plan`。`op` 与闭合的 `modeling` 对象同级，不能把动作参数塞进目录查询的 `args`。`SESSION` 取自已连接、已授权且就绪的会话。创建盒体须显式提供 `session_id`，写入需要独占范围。
- 纯计算（8.7）与 Host 账本（`modeling_task_*`）不传 `session_id`，不占 Blender 会话租约。
- 在 SDK 的 `run_code` 中，建模动作直接返回[结构化回执](../../src/modeling/operators/types.ts)。先核对顶层 `version`、`op`、`ok` 与 `failure`。`targets` 是请求目标，`affected` 列出实际影响的引用，可能包括已消费的资源。`persistence`、`observations`、`artifacts` 也在顶层，`summary` 中的同名数组项仅给出数量。
- 动作专有数据在 `domain` 中，例如 `domain.created`、`domain.modifier`、`domain.stack`、`domain.changed`、`domain.baked_modifier` 和 `domain.baked_mesh`。`domain.committed` 与 `domain.complete` 属于域执行状态。Python 夹具直接读到的域结果与 Host 顶层字段有区别，界面渲染的摘要也会省略细节。

### 2.3 参数单位与类型

| 类别 | 字段与单位 |
| --- | --- |
| 长度（毫米） | `*_mm` 表示毫米，如 `length_mm`、`width_mm`、`height_mm`、`x_mm`/`y_mm`/`z_mm`、`p0_mm`/`p1_mm`、`radius_mm`/`radius2_mm`、`a0_mm`/`a1_mm`、`profile_mm`/`rings_mm`/`sections_mm`、`holes_mm`/`slots_mm`、`thickness_mm`、`offset_mm`、`constant_offset_mm`、`merge_threshold_mm`。场景动作按单位比例换算。 |
| 角度 | `angle_deg` 为度，有限数且在 `[0,180]`。 |
| 索引与计数 | `index` 为从 0 开始的栈位置；`segments`／`count` 为正整数，并受运行时声明上限约束（如 bevel `segments` 1–64、array `count` 1–100、subdivision `levels` 0–6）。 |
| 数值 | `gn_number` 为有限数；`offset` 等归一化参数按声明范围（如 solidify `offset` 在 `[-1,1]`）。 |
| 场景单位 | `modeling_mesh_repair` 的 `merge_threshold`、`modeling_sculpt_remesh` 的 `voxel_size`、`modeling_sculpt_displace` 的 `strokes[].points` 与 `strokes[].radius` 使用场景单位。`eps_area` 是面积阈值，单位为场景长度单位的平方。 |
| 资源引用 | `ResourceRef` 为 `{id, kind, revision, generation}`；`revision` 是乐观并发前置，必须使用回执返回的最新引用。 |
| 持久性 | 只在声明了 `persistence` 的动作上传入该字段。添加效果可选 `keep_live` 或 `bake`。立即几何、join、网格修复／减面、remesh／displace 要求 `bake`，`modeling_sculpt_multires` 要求 `keep_live`。 |

### 2.4 动作族与真实副作用

| 族（分片） | 动作 | 读写 | 真实副作用 |
| --- | --- | --- | --- |
| 观察与评估 | `modeling_observe`、`modeling_modifier_list`、`modeling_evaluate` | 只读 | 观察和列栈不推进修订。`modeling_evaluate` 另需评估切片及任务上下文，返回 `domain.evaluation`，不自动登记到任务账本。 |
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
- 修改后使用新引用，继续用旧修订会得到 `modeling_revision_conflict`。`modeling_observe` 在 `observations[i].revisions` 中列出该观察对应的资源及依赖修订。只读回执的 `affected` 为空。真实测试见 [resource_identity.py](../../tests/integration/blender/modeling/resource_identity.py) 与 [revision_dependencies.py](../../tests/integration/blender/modeling/revision_dependencies.py)。

### 3.2 可执行示例　建盒、保留倒角、调参、求值与固化

在临时场景运行，确认本端启用了 `4.1`、`4.2`、`4.9`、`4.10`、`8.2`（效果）和 `8.3`（建盒），并在 §2.1 目录中查到以下五个动作。将 `<user-gui:instance>` 替换为实际会话 ID，整段放入同一次 `run_code`。示例会创建并保留一个对象，最后把倒角固化到新网格。各次写入分别提交，中途失败不会自动撤销前面的成功步骤。

```js
const SESSION = '<user-gui:instance>'
const call = async (op, modeling) => {
  const r = await tools.blender_op({ action: 'plan', op, modeling, session_id: SESSION })
  if (r?.version !== 1 || r.op !== op || r.ok !== true || r.failure !== null) {
    throw new Error('OP_REJECTED ' + op + ' ' + JSON.stringify(r?.failure ?? r))
  }
  return r
}
const observe = async (target, view) => {
  const r = await call('modeling_observe', { targets: [target], view })
  const o = r.observations[0]
  if (o?.view !== view || o.coverage !== 'complete') throw new Error('INCOMPLETE ' + view)
  return o
}

// 1. 在原点创建边长 100 mm 的立方体。
const box = await call('modeling_box_create', {
  length_mm: 100, width_mm: 100, height_mm: 100, x_mm: 0, y_mm: 0, z_mm: 0,
  name: 'HelpSmokeBox', persistence: 'bake',
})

// 2. 保留可调倒角。从域结果读取修改器引用。
const added = await call('modeling_effect_add', {
  target: box.domain.created.object, effect: 'bevel',
  parameters: { width_mm: 10, segments: 2, angle_deg: 30 }, persistence: 'keep_live',
})

// 3. 只改宽度。对象与修改器的修订都将前进。
const set = await call('modeling_effect_set', {
  target: added.affected[0], modifier: added.domain.modifier, parameters: { width_mm: 20 },
})
const target = set.affected[0]
const bevel = set.domain.modifier

// 4. 在同一修订下核对基础网格和完整求值。只改宽度时面数可能相同。
const liveBase = await observe(target, 'base')
const evaluated = await observe(target, 'evaluated')
if (added.persistence !== 'keep_live' || set.domain.stack[0]?.type !== 'BEVEL' ||
    liveBase.data.counts.faces !== 6 || evaluated.data.counts.faces !== 54 ||
    evaluated.digest === added.observations[0].digest || evaluated.digest !== set.observations[0].digest) {
  throw new Error('LIVE_CHECK_FAILED')
}

// 5. 显式固化唯一栈项，用最新对象引用读回基础网格。
const baked = await call('modeling_effect_bake', { target, modifier: bevel, persistence: 'bake' })
const base = await observe(baked.affected[0], 'base')
const retired = baked.domain.baked_modifier
if (baked.persistence !== 'bake' || retired.id !== bevel.id || retired.revision !== bevel.revision ||
    baked.domain.modifier !== null || baked.domain.stack.length !== 0 || base.digest !== evaluated.digest) {
  throw new Error('BAKE_CHECK_FAILED')
}
return {
  target: baked.affected[0], mesh: baked.domain.baked_mesh, changed: set.domain.changed,
  faces: [liveBase.data.counts.faces, evaluated.data.counts.faces, base.data.counts.faces],
  persistence: [added.persistence, baked.persistence], remaining: baked.domain.stack.length,
}
```

在 Blender 4.2.23 LTS 工厂场景（`scale_length = 1`）中，七次调用均返回 `ok:true`、`failure:null`。返回的 `faces` 依次为 `[6, 54, 54]`，`persistence` 为 `['keep_live', 'bake']`，`remaining` 为 `0`。

| 调用 | 核对内容 |
| --- | --- |
| 1 · `modeling_box_create` | `targets` 为空，`affected` 依次是对象与网格，均为修订 1，与 `box.domain.created.object`、`box.domain.created.mesh` 对应。8 个顶点、12 条边、6 个面、12 个三角面，各轴边界约为 ±0.05 m。 |
| 2 · `modeling_effect_add` | `added.affected` 只有修订 2 的对象。`added.domain.modifier` 是修订 1 的修改器，`added.domain.stack` 仅含一个 `type: 'BEVEL'` 的条目。求值为 54 面。 |
| 3 · `modeling_effect_set` | 对象修订 3，`set.domain.modifier` 与 `set.affected[1]` 指向同一修改器的修订 2。`set.domain.changed` 为 `['width_mm']`，`set.persistence` 为 `null`。面数仍为 54，求值摘要已改变。 |
| 4–5 · `modeling_observe` | `base` 为 6 面，`evaluated` 为 54 面且摘要与第 3 次相同。`evaluated.revisions` 包含对象 3、网格 1、修改器 2。两次均为 `domain.committed:false`、`domain.complete:true`。 |
| 6–7 · `modeling_effect_bake`、`modeling_observe` | 对象修订 4，`baked.domain.baked_mesh` 是新网格，修订 1。`baked.domain.baked_modifier` 记录已固化的修改器，不能再用它调参。栈为空，读回的 `base` 摘要等于固化前的 `evaluated` 摘要。 |

[Python 帮助冒烟夹具](../../tests/integration/blender/modeling/catalog_help_smoke.py) 还单独验证了双栈情形。它在固化前追加 10 mm 的 `solidify`，用更新后的对象引用固化栈首倒角。对象修订从 4 变为 5，栈中保留 `SOLIDIFY`，基础网格 54 面，固化前后完整求值均为 108 面。这条分支不在上面的七次调用中。

### 3.3 4.10 双端实测链（历史证据）

4.10 的历史联测用 `blender_py` 创建并登记基体，然后经 `blender_op` 执行 `modeling_bevel_add`（`keep_live`）→ `modeling_bevel_set` → `modeling_observe` → `modeling_modifier_bake` → 基础网格观察。两端记录的面数为 `[6, 54, 98, 98, 98, 98]`，目标修订为 `1→2→3→3→4→4`，修改器修订为 `1→2`。该链同时改变了分段数和宽度，`modeling_bevel_set` 的 `domain.changed` 为 `['segments', 'width']`。固化后 `domain.stack` 为空，`domain.baked_mesh` 是修订 1 的新网格，基础网格摘要与固化前的求值摘要一致。

历史布尔链用 `modeling_boolean_add`，参数为 `{ target, cutter, operation: 'difference', persistence: 'keep_live', consume_cutter: false }`。切割体修订保持 1，求值得到 6 面，边界从 `[-1,-1,-1]` 到 `[0.5,1,1]`。显式固化后目标脱离切割体依赖。两端均未执行 `consume_cutter:true`。

## 4. 基础与完整求值观察（base / evaluated）

- `modeling_observe` 要求 `targets` 为非空列表，资源 ID 互不重复，`view` 为 `base` 或 `evaluated`。按输入顺序读 `observations[i]`。
- 要核对修改器效果，请传网格**对象**引用。`base` 读取基础数据，`evaluated` 读取完整栈求值后的几何，两者都使用世界坐标。单独传 `mesh` 数据块引用时读取局部空间网格，无法反映所属对象的修改器。非网格对象及没有可观察几何的资源会遇到 `modeling_coverage_incomplete`。
- 每项观察含 `target`、`view`、`revisions`、`digest`（64 个小写十六进制字符的 SHA-256 摘要）、`coverage` 和 `data`。从 `data.space`、`data.counts`、`data.bounds` 与 `data.empty` 读取空间、统计、边界与空几何标记。§3.2 中每次调用各有一条 `observations` 和一条 `artifacts`，后者的 `reference` 等于前者的 `digest`。
- 只读调用不推进修订。布尔目标的求值依赖包括对象、网格、修改器、切割体及其网格。移动切割体时目标自身修订可保持不变，但依赖修订会改变，须重新求值。
- 有 live 修改器时，用当前修订下 `coverage: 'complete'` 的 `evaluated` 观察核对最终几何和预算。观察不提供 `pass` / `fail` / `degraded` 判定，也不写入任务账本。
- `modeling_modifier_list` 和 `modeling_effect_list` 返回 `domain.stack`。条目含 `index`、`id`、`name`、`type`、`enabled`、`supported`、`parameters` 和 `modifier`。先确认支持该类型且有有效引用，再对它调参。

## 5. 保留与固化（keep_live / bake）

- **保留 live（`keep_live`）**：`modeling_effect_add`／`modeling_bevel_add` 保留可调修改器，基础数据保持原低面笼，`evaluated` 反映结果；`modeling_effect_set`／`modeling_bevel_set` 只改声明参数（至少一项），推进目标与修改器修订，回执 `persistence:null`（不表示 bake，也不取消 live）；不自动 apply。
- **显式固化（`bake`）**　`modeling_effect_bake` 和 `modeling_modifier_bake` 都只接受栈首修改器。新基础网格只包含该项效果，其引用在 `domain.baked_mesh`。原修改器退出栈，其他栈项保留并参与后续求值。`modeling_effect_add` 直接选 `bake` 时要求空栈。立即几何的 `bake` 不创建可调栈项。
- **输入保留**　`modeling_effect_add` 的布尔效果把 `operation` 和 `cutter` 放在 `parameters` 内。该动作与 `modeling_boolean_cut` 都保留切割体，公开参数不含 `consume_cutter`。`modeling_boolean_add` 将 `operation`、`cutter` 放在 `modeling` 内，默认 `consume_cutter:false`。显式消费还要求 `bake`、写权限及受信检查点。`modeling_join_world_space` 要求 `consume_sources:true`。`modeling_mirror_create` 和 `modeling_array_create` 保留原对象并生成独立新对象。

## 6. 只读、写权限、失败诊断与实测记录

### 6.1 权限与失败形状

- **只读动作**：`effect:read` 的会话读取需要已就绪的 GUI 会话，但不申请独占写范围（可信上下文不含写 scope）；对 `main` 与 `sub` 均可用，不改变目标与修订。纯计算动作（8.7）连会话也不需要。
- **写动作**：需要已授权会话与覆盖实际写入的独占写范围，并在单一 Blender 主线程上串行提交；不支持可抢占的并发 bpy。子 Agent 调用前须由主 Agent 通过既有 `blender_session` 授权范围；身份来自宿主上下文，不接受模型参数自报。
- **SDK 参数错误**　调用可能在收到 v1 回执之前抛错。例如把不存在的顶层字段作为 `modifier` 传入，会把 `undefined` 带进参数，SDK 拒绝无法无损表示为 JSON 的值。此时检查参数和前序写入，避免重放整条链。
- **Host v1 失败回执**　按[回执实现](../../src/modeling/operators/receipt.ts)读取顶层 `ok:false`、`persistence:null` 与 `failure`。顶层 `targets`、`affected`、`observations`、`artifacts` 均为空数组，不能据此推断场景未变。`domain` 可能为 `null`，也可能保留原始域结果。不要假定存在顶层 `committed` 或 `complete`。
- **恢复判断**　查看 `failure.code`、`failure.scene_changed`（`false`、`true` 或 `"unknown"`）与 `failure.recovery`。`rejected_before_write` 表示写入前拒绝。`compensated` 需要受信验证器核对检查点、身份和摘要。遇到 `needs_recovery`，停止依赖写入并暂停使用受影响的旧证据。`ok:true` 与 `failure:null` 只表示动作成功，质量判定和交付仍需各自的证据。

### 6.2 Python 域的拒绝用例

`catalog_help_smoke.py` 在 Blender 4.2.23 工厂场景中通过 Python 分派触发下表 11 次拒绝，覆盖 6 个错误码。各次均断言 `failure.scene_changed:false` 和 `failure.recovery:'rejected_before_write'`，最后核对场景快照与恢复状态。SDK 还可能在进入该域前就拒绝参数。

| 真实调用情形 | 错误码 | 处理 |
| --- | --- | --- |
| 未绑定受信上下文直接调用 `dispatch.execute` | `caller_identity_required` | 只能经宿主受信调用；模型不能自报身份 |
| 只读动作（`modeling_observe`）传入写 scope | `scope_forbidden` | 只读动作不传写 scope |
| 写动作缺少独占 scope 或 scope id 与会话不匹配 | `scope_forbidden` | 由主 Agent 授权并匹配当前会话 |
| 未知 effect（如 `displace`）或多余参数字段 | `invalid_params` | 按 `catalog family:'modeling', op:<动作>` 的闭合 schema 修正 |
| 使用已过期修订的旧引用（`modeling_effect_list`） | `modeling_revision_conflict` | 从最近成功的写入回执取得当前引用，再观察 |
| 对非栈首效果调用 `modeling_effect_bake` | `modeling_invalid_order` | 只固化栈首效果；先读取栈再调整 |
| 非空修改器栈上 `modeling_effect_add` 传 `persistence:'bake'` | `modeling_invalid_order` | 空栈才能直接 bake add；先移除或固化现有栈项 |
| `modeling_effect_bake` 传 `persistence:'keep_live'` | `invalid_params` | bake 动作的 `persistence` 必须为 `bake` |
| 调用未声明的 `modeling_join` | `unsupported` | 使用正式 `modeling_join_world_space` |

其他已声明错误码：`scope_conflict`（范围／共享写冲突）、`session_required`／`session_not_ready`（无就绪会话或会话未连接）、`modeling_resource_missing`（引用不存在或已被消费／删除）、`modeling_coverage_incomplete`（求值覆盖不完整，不得当完整通过）、`modeling_recovery_required`（写入状态不明或恢复失败，停止后续依赖写入并按恢复状态处理）、`modeling_decision_unavailable`／`modeling_decision_invalid`（评估／高风险决定授权范围，不属于内核写入，保持阻断）。

### 6.3 4.10 双端实测的权限记录

主 Agent attach 后，子 Agent 未获授权时用 `blender_py` 改切割体会被 `scope_required` 拒绝且几何不变；主 Agent 授予 `exclusive` 后子 Agent 的 `blender_py` 写入成功（切割体 x:1.5→0.5，revision 1→2）；撤销授权后同一子 Agent 的写入与删除目标都被 `scope_required` 拒绝且几何未变。两次运行中 Web 的宿主权限模式为 `danger-full-access`、Desktop 为 `read-only`，两端都走同一 Blender 会话授权校验，未出现无授权写入。`blender_py` 仍是独占写路径，不因建模动作存在而被禁用。

## 7. `blender_py` 外部变更栅栏（py 栅栏）

- 栅栏属于 4.9 候选路径，需要累计启用 `4.1`、`4.2`、`4.9`（在精确 `0.4.0-alpha.2`）。它只覆盖经 `blender_py` 的公开脚本路径，不尝试给任意 bpy 代码做自动事务或逐个插桩。
- **触发与失败**　Host 原样执行一次用户脚本。脚本可能已执行时，包含抛出异常或仅完成部分修改的情况，Host 经独占路径尝试发送一次固定探针。明确在执行前拒绝时不发探针。探针异常不重试、不改写脚本结果，后续观察仍需按指纹和依赖重新验证。见[脚本执行路径](../../src/tools/py/execute.ts)。
- **无自动补偿**：栅栏只记录“发生过绕路写入”并让相关缓存／观察失效，不回滚脚本的部分修改，也不创建检查点；脚本自身异常后的残余修改保持原样（真实 Blender 测试 [external_py_fence.py](../../tests/integration/blender/modeling/external_py_fence.py) 与宿主集成测试 [py-fence.test.ts](../../tests/integration/js/modeling/py-fence.test.ts)）。
- **失效规则**：只读脚本或仅对象／网格改名等元数据变化不推进几何修订；直接改几何会推进被改资源的修订并列出受影响依赖，使旧观察过期；共享网格被改时两个引用者都受影响；布尔目标的切割体被直接移动时，切割体 revision 增加、目标自身 revision 不变，但目标旧 evaluated 观察失效，新观察返回新 digest 与包含新切割体修订的 revisions。若后续内核观察使用了过期自身修订的引用，则返回 `modeling_revision_conflict`。
- **调用者纪律**：任何 `blender_py` 调用之后都应把之前的观察视为可能过期，改用当前引用重新 `modeling_observe`；脚本成功不等于旧证据仍有效。

## 8. 迁移区别（8.2–8.7 与旧入口）

- **可调效果（8.2）对比旧最小内核**：`modeling_effect_*` 是通用效果接口，覆盖 `bevel`、`boolean`、`subdivision_surface`、`solidify`、`mirror`、`array` 六类，使用闭合类型化参数与统一 `list/add/set/move/enable/remove/bake`；旧 `modeling_bevel_add/set`、`modeling_modifier_*`、`modeling_boolean_add` 仍保留为已声明的兼容入口，新工作优先用 `modeling_effect_*`。旧名尚未退役（8.10 未执行），两者都不提供隐藏 alias。
- **立即几何（8.3）**　`modeling_bevel_bake` 直接对基础几何倒角，不添加可调栈项。`modeling_mirror_create` 和 `modeling_array_create` 保留原对象并生成独立对象。需要可调效果时用 `modeling_effect_add` 并选 `keep_live`。新建基体可以直接用 `modeling_box_create`，不需要自行编写登记脚本。
- **world-space join（8.4，breaking）**：旧 `geometry.geo.join` 直接合并基础网格并丢弃每个对象的 `matrix_world`；现在旧名保留签名但改为保留世界变换（旋转、非均匀缩放、负行列式绕序与材质重映射），结果对象变换重置为单位阵。正式动作 `modeling_join_world_space` 要求显式 `consume_sources:true` 与 `persistence:'bake'`，不提供旧语义兼容开关或旧名 `modeling_join` 转发。详见[算子迁移记录](operator-migration.md)。
- **网格修复／减面（8.5）与雕刻（8.6）**：适配器复用既有成熟算法，但经统一意图、真实写集、检查点与回执暴露；它们是 `bake` 拓扑修改（`modeling_sculpt_multires` 例外，为 `keep_live` 可调修改器），不是 live 修改器，也不泄漏裸 bpy。成功后基础统计改变、修订推进，旧拓扑观察与例外失效。
- **纯计算（8.7）**：`modeling_surface_*` 与 `modeling_shape_*` 通过无 bpy 的纯计算通道输出与旧公式一致的数值／数据，不需要 Blender 会话或写租约，不产生修订，也不把曲面结果宣称为可编辑多边形或可 live 调形。
- 旧建模名退役、迁移台账批准与技能参考正文更新不在本文范围；未获明确批准的旧名保持现状。

## 9. 截图证据、范围限制与维护者入口

### 9.1 截图证据状态

4.10 双端真机实测**没有采集截图／视觉图像证据**：所有 `blender_py` 调用均为 `see:false`，全程未调用 `blender_see`；两端报告的 `uiVerified` 均为 `false`，Desktop 启动摘要的 `visibleWindow` 为 `false`。8.9 公开帮助冒烟夹具是后台 Blender 4.2 进程，同样不产生截图。若任务需要视觉反馈，应按软规范在改动后的同一 `run_code` 内另行调用 `blender_see` 并检查实际回传图像；这不是本次实测的一部分，也不自动构成评估 `pass`。

### 9.2 范围限制（未覆盖与勿宣称）

- **默认关闭、分片启用、精确 alpha.2**：没有切为正式推荐或默认开启（9.11 未执行）；其它宿主版本、未启用切片或缺少前置的目标都不暴露对应动作。
- **正文实跑范围**　§2.1 和 §3.2 使用本树构建的插件、公开 SDK `ToolRegistry` 的代码模式与 `plugin.apply` 注册的 `blender_op`。本地代码执行器运行 Markdown 代码块，进程内 Gateway 和子进程 IPC 处理调用。测试会话由夹具提供，`engine.act` 通过标准输入输出把 Gateway 指令送到真实 Blender 4.2.23 LTS 后台工厂进程。该适配器未经过 GUI 插件连接，未启动 DSH Web 或 Desktop 应用，也未验证视觉结果。
- **域夹具范围**　`catalog_help_smoke.py` 在真实 Blender 中直接调用 Python 分派，覆盖建盒、倒角、实体化、观察、固化与 §6.2 拒绝情形。它不验证 Host 回执、启用切片或全部 8.2–8.7 动作。网格修复、雕刻、join 和纯计算等能力须分别查验对应测试。
- **未在 4.10 双端链直接验证的旧动作**：`modeling_modifier_list`、`modeling_modifier_move`、`modeling_modifier_enable`、`modeling_modifier_remove`；`modeling_bevel_add` 的 `persistence:'bake'`；`modeling_boolean_add` 的 `persistence:'bake'` 与 `consume_cutter:true` 消费路径。它们由声明与域／集成测试约束。
- **写入与恢复**　正文示例使用一个独占范围，未验证跨调用者冲突、检查点恢复或通用撤销。`blender_py` 脚本留下的修改不会由栅栏回滚。
- **场景与视觉范围**　正文示例限于临时场景中的盒体、倒角、几何统计和摘要，未覆盖复杂拓扑、材质、UV、渲染、曲线、体积、点云、保存重开、正式回放或用户项目。保存重开的身份校验另见 `resource_identity.py`。
- **GN、评估、只读视图**：按各自指南与分片启用阅读；本文不把它们宣称为 4.10 双端链的一部分。

### 9.3 维护者核对入口

- 声明与回执契约：[contracts/source/modeling.json](../../contracts/source/modeling.json)、[接口冻结草案](interface-freeze-v1.md)
- 版本前置、启用与回退见 [rollout-and-rollback.md](rollout-and-rollback.md) 和 [rollout.ts](../../src/modeling/rollout.ts)。
- Python 域示例与拒绝边界见 [catalog_help_smoke.py](../../tests/integration/blender/modeling/catalog_help_smoke.py)，可用 `node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/catalog_help_smoke.py` 运行。
- 工具面与回执契约见 [first-ops-surface.test.ts](../../tests/contract/modeling/first-ops-surface.test.ts) 和 [kernel-ptc-smoke.test.ts](../../tests/integration/js/modeling/kernel-ptc-smoke.test.ts)。后者使用 SDK 代码模式及预设的引擎响应，不能单独证明真实 Blender 几何结果。
- 真实 Blender 域测试：[live_bevel_stack.py](../../tests/integration/blender/modeling/live_bevel_stack.py)、[boolean_live_dependencies.py](../../tests/integration/blender/modeling/boolean_live_dependencies.py)、[observe_evaluated.py](../../tests/integration/blender/modeling/observe_evaluated.py)、[resource_identity.py](../../tests/integration/blender/modeling/resource_identity.py)、[revision_dependencies.py](../../tests/integration/blender/modeling/revision_dependencies.py)、[external_py_fence.py](../../tests/integration/blender/modeling/external_py_fence.py)
- py 栅栏宿主集成测试：[py-fence.test.ts](../../tests/integration/js/modeling/py-fence.test.ts)

双端真机实测的原始汇总与只读探针仅保存在本机只读证据目录，不随仓库分发；本文已去除路径、人员名、身份标识、凭据与试验私有内容。
