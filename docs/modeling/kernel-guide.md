# 内核调用说明与已知边界（4.11）

本说明对应[任务 4.11](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)，只记录当前经公开 `blender_op` 可调用的最小建模内核动作、真实参数、稳定引用、观察、保留与固化、权限、失败诊断、py 栅栏、截图证据与范围限制。本文不新增程序行为，也不把内部 Python 类名或实验入口写成模型 API；文中示例与 4.1–4.10 的统一回执样例一致。

权威来源：[contracts/source/modeling.json](../../contracts/source/modeling.json)（17 个声明动作：8 个 Host 账本动作 + 9 个 Blender 会话内核动作）· [接口冻结草案](interface-freeze-v1.md) · [启用与回退](rollout-and-rollback.md) · [生成面契约测试](../../tests/contract/modeling/first-ops-surface.test.ts) · [PTC 集成夹具](../../tests/integration/js/modeling/kernel-ptc-smoke.test.ts)。

本文的实测依据：同一打包插件（`3.1.0-alpha.2`）在 DSH Web 与 DSH Desktop `0.4.0-alpha.2`、真实 Blender `4.2.23` 上完成的两条链——(1) 单个 `run_code` 内建基体 → 保留 live Bevel → 调参 → 完整求值观察 → 显式固化 → 读基础数据；(2) 布尔 live 依赖、子 Agent 授权/撤销、`blender_py` 直改失效、显式固化与切割体归还。下面只写脱敏后的真实参数、版本、计数与行为；原始路径、人员名、身份标识、凭据与试验私有内容仅留本机只读证据，不进入仓库。

## 1. 版本、默认关闭与工具面

### 1.1 前置版本（两端精确匹配）

| 项 | 实测值 |
| --- | --- |
| DSH 宿主 | DSH Web `0.4.0-alpha.2`；DSH Desktop `0.4.0-alpha.2`（Electron `44.11.5`，Node `24.22.3`） |
| 插件包 | `3.1.0-alpha.2` |
| Blender / 运行方式 | `4.2.23`，非后台 GUI 会话；addon protocol 13；`doctor` 为 `ok` |
| 目标 profile | `web` 与 `desktop` 分别独立判定 |

宿主内部的 `kernelActions` 选择器（[src/modeling/rollout.ts](../../src/modeling/rollout.ts)）要求累计启用 `4.1`、`4.2`、`4.9`、`4.10`，并且 `version` **精确等于** `0.4.0-alpha.2`。`0.4.0-alpha.1` 计划不会打开这些新动作；`0.4.0-alpha.3`、非法 JSON、缺少任一前置切片或把另一目标的计划写进本端都会保持旧路径或按失败关闭处理。实测两端在各自目标计划中启用的切片相同：`2.1, 2.2, 2.3, 2.8, 2.9, 3.6, 3.7, 4.1, 4.2, 4.9, 4.10`；这是实测者的显式选择，不是默认值。

### 1.2 默认关闭

矩阵中的所有切片均为 `defaultEnabled:false`；没有任何 P 动作默认打开，也没有可被模型读取或改写的硬编码布尔旗标。启用只能由操作者通过**本次进程**的环境变量 `DSH_BLENDER_MODELING_ROLLOUT` 显式选择，模型没有开启动作的入口。缺少前置（例如只有 `4.1`、`4.2`、`4.10` 而缺 `4.9`）时 `kernelActions` 保持旧路径，`blender_op` 不暴露建模动作；此时调用被拒绝且不会触达场景。启用、关闭与回退步骤见[启用与回退](rollout-and-rollback.md)。

### 1.3 工具面与计数

- 模型可见顶层 Blender 工具仍为**六个**：`blender_inspect`、`blender_op`、`blender_py`、`blender_run`、`blender_see`、`blender_session`；不新增第七个工具，也不新增 `blender_gn` 之类工具。9 个内核动作都是 `blender_op` 的 `op` 值，并各自带闭合的 `modeling` 参数对象；旧动作与旧工具 envelope 保持兼容。
- PTC 仍由 `run_code` 编排；同一程序内顺序调用多次 `tools.blender_op`，不需要退出会话或手写 bpy 对象。
- 真机实测在两端的会话可见性采样中 `run_code`、`blender_op`、`blender_py`、`blender_session`、`blender_inspect` 为真，`subagent` 为假（探针没有单独采样 `blender_see` 与 `blender_run`）；契约测试与集成夹具断言工具全集恰为上述六个。
- 未启用、版本不符或运行时注册未就绪时，`blender_op` 不暴露 `modeling` 参数与建模动作；调用被拒且不会执行场景修改。

## 2. 调用形式与动作面

P 动作在 PTC 中的调用形状（与真实实测一致）：

```js
const r = await tools.blender_op({
  action: 'plan',
  op: 'modeling_bevel_add',
  modeling: { target: baseRef, width_mm: 100, segments: 2, angle_deg: 30, persistence: 'keep_live' },
  session_id: SESSION,
})
```

- `action: 'plan'` 是实测使用的形式；`op` 为建模动作名，`modeling` 是该动作的闭合参数对象（多余字段、未知字段与错误类型被拒绝），`session_id` 为已 attach 的 `user-gui:<instance>` 会话。集成夹具也验证省略 `action`（默认即 `plan`）的同一调用。
- 建模动作名前缀为 `modeling_`。参数类型以冻结声明为准：`width_mm` 单位为毫米（正有限数），`angle_deg` 为 `[0,180]` 度，`segments` 为正整数，`ResourceRef` 为 `{id, kind, revision, generation}`。

| 动作 | 读写 | 参数（`?` 为可选） | 本次实测 |
| --- | --- | --- | --- |
| `modeling_observe` | 只读 | `targets: ResourceRef[]`, `view: 'base' \| 'evaluated'` | 双端实测 |
| `modeling_modifier_list` | 只读 | `target: ResourceRef` | 未在本次双端 PTC 链直接调用；真实 Blender 域测试覆盖 |
| `modeling_bevel_add` | 写 | `target`, `width_mm`, `segments`, `angle_deg`, `persistence: 'keep_live' \| 'bake'` | 双端实测，用 `keep_live` |
| `modeling_bevel_set` | 写 | `target`, `modifier`, `width_mm?`, `segments?`, `angle_deg?`（至少显式改变一项） | 双端实测 |
| `modeling_modifier_move` | 写 | `target`, `modifier`, `index`（0 起） | 未在本次双端 PTC 链直接调用 |
| `modeling_modifier_enable` | 写 | `target`, `modifier`, `enabled` | 未在本次双端 PTC 链直接调用 |
| `modeling_modifier_remove` | 写 | `target`, `modifier` | 未在本次双端 PTC 链直接调用 |
| `modeling_modifier_bake` | 写 | `target`, `modifier`, `persistence: 'bake'`（常量） | 双端实测 |
| `modeling_boolean_add` | 写 | `target`, `cutter`, `operation: 'difference' \| 'union' \| 'intersect'`, `persistence`, `consume_cutter?`（默认 `false`） | 双端实测，用 `difference` + `keep_live` + `consume_cutter:false` |

同一 `blender_op` 还承载 8 个 Host-local 账本控制动作（`modeling_task_*`，需 `3.6`/`3.7` 等切片）；它们不是 Blender 场景算子、不占 Blender 写租约，也不在本文的最小内核调用与实测范围内。全部动作声明的角色均为 `main` 与 `sub`，实际调用者身份由宿主提供，模型不能自报。

## 3. 稳定资源引用与最小真实示例

### 3.1 资源引用、身份与修订

- `ResourceRef` 结构为 `{id, kind, revision, generation}`：`id` 是稳定 UUID，不依赖对象名或内存指针；`revision` 是正整数，传入时作为乐观并发前置条件；`generation` 从 0 开始。下面示例用测试式占位 UUID。
- 身份跨对象改名、保存重开保持；仅改名或修改与几何无关的元数据不推进几何修订；删除后旧引用失效，不会误绑后来出现的同名对象；数据副本获得新身份或需显式重绑；共享网格、被引用节点或切割体的变化会使依赖观察失效。真实 Blender 测试见 [resource_identity.py](../../tests/integration/blender/modeling/resource_identity.py) 与 [revision_dependencies.py](../../tests/integration/blender/modeling/revision_dependencies.py)。
- **始终使用回执返回的新引用**：修改后目标修订增加，继续用旧修订会得到 `modeling_revision_conflict`；不能手填或复用过期修订。实测 `modeling_observe` 的 `revisions` 同时列出目标及其依赖（网格、修改器、切割体及其网格）的修订。

### 3.2 基体创建：当前由公开 `blender_py` + `resources.adopt` 辅助

最小动作面**没有实现纯 ops 创建基体**。真实 PTC 实测用公开 `blender_py` 创建 1×1×1 的立方体网格与对象，并调用公开辅助 `resources.adopt(mesh, 'mesh')` / `resources.adopt(ob, 'object')` 把它们纳入内核管理，返回稳定引用；之后所有修改、观察与固化都只经 `blender_op`。这一段完整列在下面示例里，使用者不需要阅读内核内部 Python；`resources.adopt` 只是把既有 bpy 数据交给内核的过渡辅助，不是要求模型学习的内部类 API。

### 3.3 在同一个 `run_code` 中：取引用 → live → 调参 → 观察 → 固化 → 读基础

```js
// SESSION 来自已 attach 的会话：user-gui:<instance>；以下全程在同一个 run_code 内执行。
const SESSION = '<user-gui:instance>'

const basePy = `
import bpy, json
from dsh_blender_runtime.modeling import resources
scene = bpy.context.scene
mesh = bpy.data.meshes.new('PtcBevelBaseMesh')
verts = [(0,0,0),(1,0,0),(1,1,0),(0,1,0),(0,0,1),(1,0,1),(1,1,1),(0,1,1)]
faces = [(0,3,2,1),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]
mesh.from_pydata(verts, [], faces)
mesh.update()
ob = bpy.data.objects.new('PtcBevelBase', mesh)
scene.collection.objects.link(ob)
mesh_ref = resources.adopt(mesh, 'mesh')
obj_ref = resources.adopt(ob, 'object')
print('KERNEL_BASE ' + json.dumps({'object': obj_ref, 'mesh': mesh_ref}))
`
const py = await tools.blender_py({ session_id: SESSION, code: basePy, see: false })
const base = JSON.parse(String(py?.text ?? '').match(/KERNEL_BASE (\{[^\n]+\})/)[1])

const callOp = async (op, modeling) => {
  const r = await tools.blender_op({ action: 'plan', op, modeling, session_id: SESSION })
  if (!r || r.version !== 1 || r.op !== op || r.ok !== true) {
    throw new Error('OP_REJECTED ' + op + ' ' + JSON.stringify(r?.failure ?? r))
  }
  return r
}
const faces = (r) => r.observations[0].data.counts.faces

const initial = await callOp('modeling_observe', { targets: [base.object], view: 'base' })
const added = await callOp('modeling_bevel_add', {
  target: base.object, width_mm: 100, segments: 2, angle_deg: 30, persistence: 'keep_live',
})
const target2 = added.affected[0]          // 实测 affected 仅含目标对象；修改器在 added.domain.modifier
const mod1 = added.domain.modifier
const set = await callOp('modeling_bevel_set', {
  target: target2, modifier: mod1, width_mm: 200, segments: 3,
})
const target3 = set.affected[0]
const mod2 = set.affected[1]               // 实测 set.affected 顺序为 [目标对象, 修改器]
const observed = await callOp('modeling_observe', { targets: [target3], view: 'evaluated' })
const baked = await callOp('modeling_modifier_bake', {
  target: target3, modifier: mod2, persistence: 'bake',
})
const target4 = baked.affected[0]          // 实测 baked.affected 为 [目标对象, 修改器]
const baseAfter = await callOp('modeling_observe', { targets: [target4], view: 'base' })

return {
  faces: [faces(initial), faces(added), faces(set), faces(observed), faces(baked), faces(baseAfter)],
  // 实测 [6, 54, 98, 98, 98, 98]
  persistence: [added.persistence, baked.persistence], // ['keep_live', 'bake']
  stackAfterBake: baked.domain.stack,                  // []
  bakedMesh: baked.domain.baked_mesh,                  // 新 mesh 引用，revision 1
}
```

在已连接的真实 Blender 4.2 GUI 会话与准备好的临时场景中运行上述程序；`blender_py` 调用本身需要相应写授权（主 Agent 在已 attach 的会话内直接调用；子 Agent 须先取得授权）。脚本只创建独立对象并通过 `resources.adopt` 登记，不依赖既有场景对象名；如果基体已由其他途径创建并持有稳定引用，可跳过脚本，从 `callOp` 起执行。

实测回执逐步对照（两端一致；ID 与摘要以占位表示）：

| 步骤 | 真实调用与参数 | 关键回执事实 |
| --- | --- | --- |
| 1 | `modeling_observe {targets:[base.object], view:'base'}` | 8 顶点 / 12 边 / 6 面 / 12 三角面；边界 0、松散边 0、objects 1、instances 0；bounds min `[0,0,0]`、max `[1,1,1]`、size `[1,1,1]`；space `world`；coverage `complete`；目标 revision 1、网格 revision 1 |
| 2 | `modeling_bevel_add {target: base.object, width_mm: 100.0, segments: 2, angle_deg: 30.0, persistence: 'keep_live'}` | `persistence:'keep_live'`；目标 revision 1→2，`domain.modifier` 为 revision 1 的 modifier 引用；evaluated 56 顶点 / 108 边 / 54 面 / 108 三角面，bounds 仍为 1×1×1；观察 revisions 含目标 2、网格 1、修改器 1；`domain.stack` 仅 1 条 `BEVEL`（enabled、supported，回执中 width_mm≈100.0000015、segments 2、angle_deg≈30.0000008 为浮点往返显示）；`domain.plan` 的 effects 为 `["create_modifier:bevel"]`、exclusive_scope true、consumes/deletes 为空 |
| 3 | `modeling_bevel_set {target: target2, modifier: mod1, width_mm: 200.0, segments: 3}` | `persistence:null`；affected 为 [目标 revision 3, 修改器 revision 2]；`domain.changed=["segments","width"]`；evaluated 96 顶点 / 192 边 / 98 面 / 188 三角面；观察 revisions 含目标 3、网格 1、修改器 2；digest 相对上一步改变；stack 参数 width_mm≈200.000003、segments 3、angle_deg≈30.0000008 |
| 4 | `modeling_observe {targets:[target3], view:'evaluated'}` | 98 面，digest 与第 3 步一致；`artifacts[0]` 为 `{kind:'observation', reference:<digest>}`；revisions 为目标 3、网格 1、修改器 2；纯读不推进修订 |
| 5 | `modeling_modifier_bake {target: target3, modifier: mod2, persistence: 'bake'}` | `persistence:'bake'`；目标 revision 3→4；affected 为 [目标 revision 4, 修改器 revision 2]；`domain.modifier:null`；`domain.baked_modifier` 仍为同一修改器 ID 与 revision 2；`domain.baked_mesh` 为新 mesh 引用 revision 1；`domain.stack:[]`；evaluated 98 面且 digest 与固化前一致；观察 revisions 为目标 4、baked_mesh 1 |
| 6 | `modeling_observe {targets:[target4], view:'base'}` | `view:'base'`；98 面，digest 与第 5 步 evaluated digest 相同；revisions 为目标 4、baked_mesh 1 |

### 3.4 模型可见回执样例与大小基线

下面是实测 `modeling_bevel_add` 的模型可见渲染文本（字段顺序、结构、数值与回执一致；原始资源 ID 与 digest 换成测试式占位，结构化返回另含 `domain`）：

```json
{"version":1,"ok":true,"op":"modeling_bevel_add","persistence":"keep_live","failure":null,"summary":{"ok":true,"op":"modeling_bevel_add","persistence":"keep_live","targets":1,"affected":1,"observations":1,"artifacts":1,"failure":null},"targets":[{"id":"11111111-2222-4333-8444-555555555555","kind":"object","revision":1,"generation":0}],"affected":[{"id":"11111111-2222-4333-8444-555555555555","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"11111111-2222-4333-8444-555555555555","kind":"object","revision":2,"generation":0},"view":"evaluated","digest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","coverage":"complete","revisions":{"11111111-2222-4333-8444-555555555555":2,"22222222-3333-4444-8555-666666666666":1,"33333333-4444-4555-8666-777777777777":1}}],"artifacts":[{"id":"obs-11111111-2222-4333-8444-555555555555","kind":"observation","reference":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]}
```

模型经 PTC 拿到的**结构化**回执还包含 `summary`、`domain` 与 `observations[].data`（上面的单行渲染文本省略 `domain` 与 `data` 以控制上下文）。真实 PTC 回执大小基线（字节，Web 与 Desktop 逐项相同）：

| 顺序 | 动作 | renderedBytes（渲染文本） | valueBytes（结构化值） |
| --- | --- | ---: | ---: |
| 1 | `modeling_observe`（base） | 823 | 1946 |
| 2 | `modeling_bevel_add` | 976 | 3484 |
| 3 | `modeling_bevel_set` | 1146 | 4017 |
| 4 | `modeling_observe`（evaluated） | 869 | 2046 |
| 5 | `modeling_modifier_bake` | 1117 | 3742 |
| 6 | `modeling_observe`（base，固化后） | 823 | 1954 |
| — | 合计 | 5754 | 17189 |

- `renderedBytes` 为工具渲染文本的 UTF-8 字节数，`valueBytes` 为 PTC 结构化返回值的 JSON UTF-8 字节数。
- 布尔联合链的实测回执大小（两端相同）：`modeling_boolean_add` 1152 / 4354；`modeling_observe` 951 / 2216（前）、951 / 2218（后）、951 / 2218（再核对）、828 / 1972（固化后目标）、823 / 1958（切割体 base）；`modeling_modifier_bake` 1117 / 3750。
- 集成夹具另有模拟分支的回归上界：观察回执 `JSON.stringify(...).length` ≤ 1728、五步模拟流（add/list/tune/observe/bake）合计 ≤ 5290。它是模拟夹具的护栏，不是真实 PTC 数据；真实数据以上表为准。

## 4. 基础与完整求值观察（base / evaluated）

- `modeling_observe` 的 `targets` 是非空且不重复的 `ResourceRef` 列表，`view` 只能是 `base` 或 `evaluated`。
- `base` 读目标的基础数据（不含修改器求值）；`evaluated` 读完整修改器/节点栈求值后的实际产物。真实 4.10 链中：初始 base 为 6 面；加 live Bevel 后 evaluated 为 54 面，调参后 98 面；在显式固化前基础数据保持原始低面（4.7 真实 Blender 测试断言 live 阶段 base 的 8 顶点/6 面与 digest 不变，见 [live_bevel_stack.py](../../tests/integration/blender/modeling/live_bevel_stack.py)）；固化后 base 读回 98 面，且与固化后的 evaluated digest 相同。
- 实测观察回执字段：`target`（稳定引用与修订）、`view`、`revisions`（目标与全部相关依赖的修订映射）、`digest`（64 位小写 SHA-256）、`coverage`（实测为 `complete`）、`data`（`space:"world"`、`counts`: vertices/edges/faces/triangles/boundary_edges/loose_edges/objects/instances、`bounds`: min/max/size、`empty`）。只读调用不推进任何修订；重复读同一未变状态得到相同 digest。
- 不能拿 base 面数判断最终交付或预算；有 live 修改器时必须读 `evaluated`。本动作返回的是观察事实，不是评估 `pass`/`fail`/`degraded` 判定，也不写任务账本；评估规则与交付门不在本最小动作面内。
- 带布尔 live 修改器的目标，其 evaluated 观察的 `revisions` 同时包含目标对象、目标网格、修改器、切割体及其网格；移动切割体后目标引用 revision 不变，但 evaluated digest 与依赖修订改变（见第 7 节实测）。
- `modeling_modifier_list` 只读查询有序修改器栈（index、id、name、type、enabled、supported、parameters 与稳定修改器引用）；本次双端 PTC 链没有直接调用它，真实 Blender 域测试覆盖其栈读取与参数核对。

## 5. 保留与固化（keep_live / bake）

- **保留 live（`keep_live`）**：`modeling_bevel_add` 保留可调 Bevel 修改器，基础数据保持原低面笼，`evaluated` 反映倒角结果；`modeling_bevel_set` 只改声明参数（至少一项），同时推进目标与修改器修订，回执 `persistence` 为 `null`（不表示 bake，也不取消 live）。实测加 Bevel 后 54 面、调参后 98 面，目标 1→2→3、修改器 1→2，digest 随参数变化；未发生自动 apply。
- **显式固化（`bake`）**：通过 `modeling_modifier_bake` 指定 `target`、`modifier` 与 `persistence:'bake'`。实测：目标 revision 3→4；基础网格变为求值结果（base 98 面与 evaluated digest 相同）；该修改器从栈中移除（`domain.stack:[]`、`domain.modifier:null`），其 ID 保留在 `domain.baked_modifier`（revision 2），并产生新的 `domain.baked_mesh` 引用（revision 1）；固化前后 evaluated digest 相同。固化只作用于指定修改器，不隐藏删除其它无关修饰项（4.7 真实测试覆盖多修改器栈保留其余项的语义；本次双端单修改器链的栈为空）。
- **布尔与输入保留**：`modeling_boolean_add` 实测参数为 `{target, cutter, operation:'difference', persistence:'keep_live', consume_cutter:false}`。结果：目标 revision 1→2；切割体 revision 保持 1 且在场景中保留；`domain.cutter` 为切割体引用，`domain.consume_cutter:false`，`domain.consumed_cutter:null`；栈中 1 条 `BOOLEAN`（enabled、supported，operation difference，solver EXACT）；evaluated 6 面、bounds `[-1,-1,-1]`→`[0.5,1,1]`、size `[1.5,2,2]`；观察 revisions 含目标 2、目标网格 1、修改器 1、切割体 1、切割体网格 1。
- **固化使目标脱离切割体依赖**：布尔链中先 `keep_live`，经授权把切割体从 x=1.5 移到 x=0.5 后目标求值改变（体积 6→2、xMax 0.5→-0.5、bounds size `[0.5,2,2]`）；随后 `modeling_modifier_bake` 固化目标（revision 2→3、新 baked mesh revision 1、修改器删除、栈为空、evaluated digest 不变），再把切割体移回 x=1.5（切割体 revision 2→3）时，已固化目标的 digest 与修订保持不变，证明固化后不再受切割体移动影响。
- **消费切割体是显式且受限的路径**：默认 `consume_cutter:false` 永不暗删输入。声明要求消费时必须为 `bake`、写范围覆盖且具备检查点（`requiresWhenConsuming`）；只有显式、有权限且可恢复时才可能删除切割体。本次双端实测没有执行消费路径，只验证了保留输入与固化分离。

## 6. 只读、写权限与失败诊断

### 6.1 只读与写权限

- **只读动作**：`modeling_observe`、`modeling_modifier_list` 为 `effect:read` 的会话内读取；需要已就绪的 GUI 会话，但不申请独占写范围（集成测试中读调用的可信上下文不含写 scope，写调用包含 exclusive scope）。它们对 `main` 与 `sub` 均可用，不改变目标与修订。
- **写动作**：其余 7 个 P 动作需要已授权会话与覆盖实际写入的写范围，并在单一 Blender 主线程上串行提交；不支持可抢占的并发 bpy。子 Agent 调用前须由主 Agent 通过既有 `blender_session` 授权范围；身份来自宿主上下文，不接受模型参数自报。
- **真实权限实测（双端一致）**：主 Agent attach 后，子 Agent 未获授权时用 `blender_py` 改切割体会被 `scope_required` 拒绝且几何不变；主 Agent 授予 `exclusive` 后子 Agent 的 `blender_py` 写入成功（切割体 x:1.5→0.5，revision 1→2）；撤销授权后同一子 Agent 的写入与删除目标都被 `scope_required` 拒绝且几何未变。两次运行中 Web 的宿主权限模式为 `danger-full-access`、Desktop 为 `read-only`，两端都走同一 Blender 会话授权校验，未出现无授权写入。
- `blender_py` 仍是独占写路径（通过同一授权/租约校验），不因建模动作存在而被禁用；它没有自动事务，注意事项见第 7 节。

### 6.2 失败诊断

- **统一失败形状**：建模动作失败时 `ok:false`、`persistence:null`，必带 `failure:{code, scene_changed, recovery}`。`scene_changed` 为 `false`/`true`/`"unknown"`；`recovery` 为 `rejected_before_write`、`compensated` 或 `needs_recovery`。只有核对恢复后的身份与摘要后才可用 `compensated`；变化不明、部分修改或恢复失败必须 `needs_recovery`，且不得继续沿用受影响资源的旧证据。成功回执要求 `ok:true`、`failure:null` 且有已提交/完成结果；未执行、部分执行或状态未知不得伪装成功。执行成功与评估 verdict 相互独立。
- **常见错误码与处理**：

| 错误码 | 含义与处理 |
| --- | --- |
| `invalid_params` | 参数不符合闭合 schema、缺少必填项、未知字段、至少改一项的约束不满足或未知 op；修正参数，不产生场景修改 |
| `caller_identity_required` / `scope_forbidden` / `scope_conflict` | 调用者身份或写范围不被允许/范围冲突；由主 Agent 协调或授权；请求层 `blender_py` 写门实测返回 `scope_required`（要求主 Agent 授权声明范围），不修改几何 |
| `session_required` / `session_not_ready` | 没有就绪的 GUI 会话或会话未连接；先 attach / `doctor`，不要直接改场景 |
| `unsupported` | 暂不支持的修改器类型、组合或持久性请求；不要降级成静默 apply 或以 `blender_py` 冒充受支持路径 |
| `modeling_resource_missing` | 引用不存在或已删除（旧引用不会绑定后来同名对象）；重新取得有效引用 |
| `modeling_revision_conflict` | 资源或依赖修订与传入前置不符；重新观察并改用新引用/新修订后再决定是否重试 |
| `modeling_invalid_order` | 修改器栈顺序或显式固化位置不合法；先读取栈再调整 |
| `modeling_coverage_incomplete` | 请求的求值域未被完整覆盖；不得把部分结果当完整通过 |
| `modeling_recovery_required` | 实际写入状态不明或未成功恢复；停止后续依赖写入，按恢复状态处理，不沿用旧证据 |
| `modeling_decision_unavailable` / `modeling_decision_invalid` | 评估/高风险决定授权范围（第 6 组）错误；不属于内核写入，保持阻断 |
- 本次两条真机链中的全部建模动作回执均为 `ok:true`、`failure:null`；真实观察到的失败是 `blender_py` 在未授权/撤销/删除时返回 `scope_required` 错误信封且几何不变。建模回执的失败映射、未知 op/校验错误/部分失败与恢复状态由 4.1/4.2 的单元与契约测试、以及集成夹具的拒绝路径覆盖，不伪称已在本次真机链触发。

## 7. `blender_py` 外部变更栅栏（py 栅栏）

- 栅栏属于 4.9 候选路径，需要累计启用 `4.1`、`4.2`、`4.9`（在精确 `0.4.0-alpha.2`）；本次两条真机链均启用 `4.9`。它只覆盖经 `blender_py` 的公开脚本路径，不尝试给任意 bpy 代码做自动事务或逐个插桩。
- **行为**：用户脚本仍只执行一次，原始输出、异常与控制流语义不变；候选路径在脚本执行后追加一次固定的独占栅栏探针（不修改、不重写、不二次执行用户脚本；文件模式同样单次执行并追加固定内联探针）。脚本抛异常或只完成部分修改时仍会发布栅栏；若 Gateway 拒绝独占写或调用未授权，则既不执行脚本也不发布探针。
- **无自动补偿**：栅栏只记录“发生过绕路写入”并让相关缓存/观察失效，不回滚脚本的部分修改，也不创建检查点；脚本自身异常后的残余修改保持原样（真实 Blender 测试 [external_py_fence.py](../../tests/integration/blender/modeling/external_py_fence.py) 与宿主集成测试 [py-fence.test.ts](../../tests/integration/js/modeling/py-fence.test.ts)）。
- **失效规则（真实 Blender 测试）**：只读脚本或仅对象/网格改名等元数据变化不推进几何修订、不误报外部变更，既有观察仍当前有效；直接改几何会推进被改资源的修订并列出受影响依赖，使旧观察过期；共享网格被改时两个引用者都受影响；布尔目标的切割体被直接移动时，切割体 revision 增加、目标自身 revision 不变，但目标旧 evaluated 观察失效，新观察返回新 digest 与包含新切割体修订的 revisions。若后续内核观察使用了过期自身修订的引用，则返回 `modeling_revision_conflict`；延迟复核也会以 digest 不一致判 stale。
- **本次布尔链实测（`blender_py` 直改）**：授予子 Agent 后，其 `blender_py` 把切割体从 x=1.5 移到 x=0.5：切割体 revision 1→2，目标 revision 保持 2；随后主 Agent 用原目标引用（revision 2）调用 `modeling_observe {view:'evaluated'}` 得到新 digest、bounds size `[0.5,2,2]`、体积 2，且回执标记旧观察已过期（`beforeDigest` 与 `changedDependencyIds` 仅指向切割体）；之后固化目标再移回切割体，已固化目标 digest 不受影响。
- **调用者纪律**：任何 `blender_py` 调用之后都应把之前的观察视为可能过期，改用当前引用重新 `modeling_observe`；脚本成功不等于旧证据仍有效。`blender_py` 保持独占写，且脚本结果不被内核改写或回滚。

## 8. 截图证据与范围限制

### 8.1 截图证据状态

本次可核对的两条双端真机实测**没有采集截图/视觉图像证据**：所有 `blender_py` 调用均为 `see:false`，全程未调用 `blender_see`；两端报告的 `uiVerified` 均为 `false`，Desktop 启动摘要的 `visibleWindow` 为 `false`（不可见窗口、回环地址与隔离 keyring 下运行），只读证据目录中也没有 PNG/JPG 或图像附件。因此本说明不提供视口或桌面截图，也不把数值回执称为截图；以上结论只由结构化回执、真实事件与观察计数支撑。若任务需要视觉反馈，应按软规范在改动后的同一 `run_code` 内另行调用 `blender_see` 并检查实际回传图像；这不是本次实测的一部分，也不自动构成评估 `pass`。

### 8.2 范围限制（未覆盖与勿宣称）

- **仅 4.10 最小切片、默认关闭、精确 alpha.2**：没有切为正式推荐或默认开启（9.11 未执行）；其它宿主版本、未启用切片或缺少前置的目标都不暴露这些动作。不要把本文当作 4.10 之外能力的上线声明。
- **未在本次双端 PTC 真机链直接验证的动作**：`modeling_modifier_list`、`modeling_modifier_move`、`modeling_modifier_enable`、`modeling_modifier_remove`；`modeling_bevel_add` 的 `persistence:'bake'`；`modeling_boolean_add` 的 `persistence:'bake'` 与 `consume_cutter:true` 消费路径。它们由声明与域/集成测试约束，不伪称已在本链实测。
- **没有纯 ops 基体创建**：当前实测用公开 `blender_py` 建基体并配合 `resources.adopt` 登记；真正的创建类算子不在本最小集。`resources.adopt` 是过渡辅助，不要把它扩展解释为任意 bpy 数据都可无成本纳入内核。
- **GN 与评估未上线**：新的 Geometry Nodes 动作（第 5 组）、评估规则/拓扑与着色审计/预算/例外/交付门动作（第 6 组）不在本最小集，也不得宣称已通过本文可用；`modeling_observe` 只返回观察事实，不给出评估 verdict、不写账本。相关说明见[评估与交付门使用说明](evaluation-guide.md)（按其自身边界阅读，勿当作已上线）。
- **完整安全写集与恢复属第 7 组**：当前只验证了单一 exclusive 范围、单个布尔依赖、失败拒绝与固化分离；不是任意写入已安全，也没有通用自动 undo、范围检查点或跨 actor 恢复的完整承诺。`blender_py` 绕路写入不回滚。
- **场景与视觉范围**：只验证了临时场景中的立方体、单修改器栈、一个切割体与基础统计/边界；未覆盖复杂拓扑、材质、UV、法线/着色、渲染、曲线/体积/点云、GN 求值或实例覆盖、保存重开（身份跨保存重开由 4.4 真实测试覆盖，不在本次双端链内重跑）、无头模式、桌面/视口截图、正式回放或用户项目。探针未采样 `blender_see`/`blender_run`，不要由本文推断它们的覆盖范围。

### 8.3 维护者核对入口

- 声明与回执契约：[contracts/source/modeling.json](../../contracts/source/modeling.json)、[接口冻结草案](interface-freeze-v1.md)
- 启用/回退与版本前：[rollout-and-rollback.md](rollout-and-rollback.md)、[rollout.ts](../../src/modeling/rollout.ts)
- 面与回执契约测试：[first-ops-surface.test.ts](../../tests/contract/modeling/first-ops-surface.test.ts)、[kernel-ptc-smoke.test.ts](../../tests/integration/js/modeling/kernel-ptc-smoke.test.ts)
- 真实 Blender 域测试：[live_bevel_stack.py](../../tests/integration/blender/modeling/live_bevel_stack.py)、[boolean_live_dependencies.py](../../tests/integration/blender/modeling/boolean_live_dependencies.py)、[observe_evaluated.py](../../tests/integration/blender/modeling/observe_evaluated.py)、[resource_identity.py](../../tests/integration/blender/modeling/resource_identity.py)、[revision_dependencies.py](../../tests/integration/blender/modeling/revision_dependencies.py)、[external_py_fence.py](../../tests/integration/blender/modeling/external_py_fence.py)
- py 栅栏宿主集成测试：[py-fence.test.ts](../../tests/integration/js/modeling/py-fence.test.ts)

双端真机实测的原始汇总与只读探针仅保存在本机只读证据目录，不随仓库分发；本文已去除路径、人员名、身份标识、凭据与试验私有内容。
