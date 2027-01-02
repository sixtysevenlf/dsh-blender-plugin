# 建模工作流用户指南（实验性，默认关闭）

本指南对应[主变更任务 9.9](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md) 与 8.9/1.32 的发现整理，说明怎样在 **DSH Web** 与 **DSH Desktop** 上试用新建模工作流：`blender-modeling` 预设与原生知识目录、任务账本与只读进度视图、最小内核与几何节点动作、8.2–8.7 的建模能力、评估证据与恢复。完整试用**默认关闭**。操作者分别核实 `web` 和 `desktop` 宿主版本后，可在各自插件设置中启用，也可以用环境变量选择部分能力。完整试用要求 DSH **精确等于** `0.4.0-alpha.2`，9.11 的推荐入口切换尚未执行。

细节与边界以已有指南为准，本文只给用户路径和可执行参数形状：[启用与回退](rollout-and-rollback.md) · [内核调用说明](kernel-guide.md) · [评估与交付门说明](evaluation-guide.md) · [只读视图双端安装与打开](tasks-guide.md) · [早期宿主探针](early-host-probes.md) · [操作教程](../操作教程.md)。

## 1. 当前状态与证据边界

- **默认关、分 profile、精确版本。** 策略矩阵（[rollout.ts](../../src/modeling/rollout.ts)）中所有切片 `defaultEnabled:false`；`web` 与 `desktop` 各自判定，另一端的计划不会生效；`version` 必须精确为 `0.4.0-alpha.2`，写成 `0.4.0-alpha.1`、`0.4.0-alpha.3`、非法 JSON、未知切片或把一端计划写给另一端都会失败关闭并回到旧路径。模型和任务只读页均不能自行启用。
- **双端成功凭据（受控联测，无模型推理）。** 同一打包插件在 DSH Web 与 DSH Desktop `0.4.0-alpha.2` 上的真实会话中，两端各完成 **45 次**几何节点 `blender_op` 动作与 **1 次**初始化 `blender_py`（只做基体登记）；评估与任务联测各产生 **19 条**账本事件。Desktop 侧为不可见窗口（`visibleWindow=false`）与隔离凭据下运行。
- **质量裁定不等于通过。** 上述评估证据的质量裁定为 `degraded`、交付门为 `blocked`；它只证明评估与任务联测链路可走通，**不代表** `pass`、`released` 或成片交付。
- **两端可见的只读面板已实测。** DSH Web 与 Desktop 分别核对父子任务、在线进度、断连快照和重连后的最新进度。每端共 13 次 `blender_op` 账本动作和 4 次界面观察。只读面板与下方场景示例分别核验。真实几何过期与重开仍需在同一可见会话继续核对。
- **8.2–8.7 已接线，默认关闭。** 可调效果（8.2 `modeling_effect_*`）、立即几何（8.3，含 `modeling_box_create` 等原语与 `modeling_bevel_bake`、切割、着色、法线、独立镜像／阵列）、world-space join（8.4）、网格修复／减面（8.5）、雕刻／重拓扑（8.6）与纯计算曲面／形状（8.7）均已在声明与内核中接线，只有对应分片开启且实现就绪时才会出现在目录与帮助中。公开帮助示例与失败边界已由真实 Blender 4.2.23 后台夹具 `catalog_help_smoke.py` 验证；**没有**在双端 PTC 真机链上逐项实测，不写成双端全路径已通过。
- **DNN 不在本范围。** 视觉通用模型（DNN）由各自 change 负责，本文不把实验原型命令写成用户路径。

## 2. 启用、切片前置与回退

**完整试用。** 确认实际运行的是 DSH `0.4.0-alpha.2`，在对应端的插件配置中填写 `modelingTrialVersion` 为 `0.4.0-alpha.2`，重启这一端并新建「Blender 建模」会话。插件版本 `3.1.0-alpha.3` 和 DSH 版本要分别核对。其他版本请留空，不能用填入旧版本的方式证明兼容。

**先查实际状态。** 调用 `blender_session(action="help")`，无需连接 Blender。先读 `WORKFLOW` 的 `profile`、`plan`、`source` 和 `target`。再看 `preset=registered`、`current=blender-modeling` 和 `skill=routed`。`current=ptc` 表示仍在原预设，`compat` 表示插件注册了兼容入口，`unknown` 表示无法确认。`target` 来自配置，`skill` 来自插件注册，仍须独立核对宿主版本与当前同名技能正文。完整依赖可用时，`actions=62/62` 由 8 个账本动作、48 个场景动作和 6 个纯计算动作组成。此计数不证明已连接 GUI。

**只试一部分。** 需要精确选择时，在本次宿主进程启动前设置 `DSH_BLENDER_MODELING_ROLLOUT`。设置后它优先于插件配置，空值、格式错误或仅含另一端时均不会自动启用本端。以下每个示例只设置一端。

```powershell
# DSH Web 进程：只让 web 选择（4.10 实测使用的计划，不含 8.2–8.7）
$env:DSH_BLENDER_MODELING_ROLLOUT = '{"web":{"version":"0.4.0-alpha.2","enable":["2.1","2.2","2.3","2.8","2.9","4.1","4.2","3.6","3.7","3.8","3.9","3.10","4.9","4.10","5.10","6.9"]}}'
```

```powershell
# 显式启用 8.2–8.7 时的示例（仍只写 web；desktop 同理，不是默认值）
$env:DSH_BLENDER_MODELING_ROLLOUT = '{"web":{"version":"0.4.0-alpha.2","enable":["2.1","2.2","2.3","2.8","2.9","4.1","4.2","3.6","3.7","4.9","4.10","8.2","8.3","8.4","8.5","8.6","8.7"]}}'
```

```powershell
# DSH Desktop 进程：只让 desktop 选择
$env:DSH_BLENDER_MODELING_ROLLOUT = '{"desktop":{"version":"0.4.0-alpha.2","enable":["2.1","2.2","2.3","2.8","2.9","4.1","4.2","3.6","3.7","3.8","3.9","3.10","4.9","4.10","5.10","6.9"]}}'
```

前两段 Web 示例分别展示基础联测配置和迁移能力配置。要在对应端同时启用 62 个建模动作及受保护配方，可使用下面的配置。这里以 Web 为例，Desktop 需单独设置 `desktop`。实际可用动作还取决于安装内容和本机依赖。

```powershell
$env:DSH_BLENDER_MODELING_ROLLOUT = '{"web":{"version":"0.4.0-alpha.2","enable":["4.1","4.2","3.6","3.7","3.8","3.9","3.10","4.9","4.10","5.10","6.9","8.2","8.3","8.4","8.5","8.6","8.7","8.8"]}}'
```

各能力按下表中的累计前置开启，缺少前置不会隐式打开上游。

| 能力 | 需要在该端 `enable` 中同时包含 |
| --- | --- |
| `blender-modeling` 预设（2.1） | `2.1` |
| 原生知识目录（2.2）／短入口（2.3）／可选预载（2.8）／软指引（2.9） | 分别 `2.2`、`2.3`、`2.8`、`2.9`；知识正文由目录与入口整体控制，无独立开关 |
| 建模算子面（4.1、4.2） | `4.1`、`4.2` |
| 任务账本动作（3.6） | `4.1`、`4.2`、`3.6` |
| 受信任务调用（3.7） | `4.1`、`4.2`、`3.6`、`3.7` |
| 只读投影（3.8）／只读传输（3.9）／面板（3.10） | 依次再加 `3.8`、`3.9`、`3.10` |
| `blender_py` 外部变更栅栏（4.9） | `4.1`、`4.2`、`4.9` |
| 最小内核动作（4.10） | `4.1`、`4.2`、`4.9`、`4.10` |
| 几何节点图动作（5.10） | `4.1`、`4.2`、`4.9`、`4.10`、`5.10` |
| 只读评估证据（6.9） | `4.1`、`4.2`、`3.6`、`3.7`、`4.9`、`4.10`、`6.9` |
| 视图证据关联（6.7） | `4.1`、`4.2`、`6.7` |
| 可调效果（8.2，`modeling_effect_*`） | `4.1`、`4.2`、`4.9`、`4.10`、`8.2` |
| 立即几何（8.3，含 `modeling_box_create` 等原语） | `4.1`、`4.2`、`4.9`、`4.10`、`8.3` |
| world-space join（8.4） | `4.1`、`4.2`、`4.9`、`4.10`、`8.4` |
| 网格修复／减面（8.5） | `4.1`、`4.2`、`4.9`、`4.10`、`8.5` |
| 雕刻／重拓扑（8.6） | `4.1`、`4.2`、`4.9`、`4.10`、`8.6` |
| 纯计算曲面／形状（8.7） | `4.1`、`4.2`、`8.7` |
| 受保护的第一方配方（8.8） | `4.1`、`4.2`、`4.9`、`4.10`、`8.2`、`8.3`、`8.8` |

**回退。** 清空 `modelingTrialVersion` 并移除该端进程的 `DSH_BLENDER_MODELING_ROLLOUT`，重启后查看 `WORKFLOW`。只想停用部分功能时，保留环境计划并删去相应切片。保留账本、工程、证据和未知字段。写入失败后先检查现场，避免用旧入口重复写入。详见[启用与回退](rollout-and-rollback.md)。

## 3. 两端安装与新建会话

安装入口两端不同，按你的宿主执行（完整隔离安装见[操作教程](../操作教程.md) §1.2／§1.3 与[只读视图指南](tasks-guide.md) §4／§5）：

> **Alpha 3 试用包。** 本地测试请使用独立配置和本次打包的 `dsh-blender-plugin-3.1.0-alpha.3.tgz`。下方按包名安装的命令仅适用于该版本已发布到 npm 的情形。

- **DSH Web：** `dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.3`，装完重启 DSH。若同一会话还要做 Blender 场景动作，另装随包 addon 并 Connect（[操作教程](../操作教程.md) §1.1）。
- **DSH Desktop：** 在 Plugins 页面安装 bundle `dsh-blender-plugin@3.1.0-alpha.3`，不需要重启 DSH；要跑 Blender 场景动作同样先装随包 addon。

Web 首次打开本机地址时，由本人使用该次启动的官方入口连接对应 Host。不要把完整连接地址发到聊天或写进日志。Desktop 欢迎页可以选择“添加 API Key”再选“稍后配置”，直接进入工作区。使用本地模型提供方时可以不登录 DeepSeek 账号。实际推理还需要所选提供方可用的模型和额度。

启用 `2.1` 并重新加载插件（Desktop 重启应用、Web 刷新页面）后，**新建会话**的预设列表会出现 `blender-modeling`（显示名“Blender 建模”，order 50）；已有会话保持原预设，不会强行换装。账本动作与只读视图是 Host-local，不要求 Blender 连接；内核、效果、立即几何与 GN 动作需要 `doctor` 为 `ok` 的 ready GUI 会话（Blender `4.2.23`），纯计算（8.7）不需要会话。

**发现可用动作：** 在会话里先调用本地帮助，不要背记动作表：

```js
// 本地帮助与建模族目录：按当前进程实际已启用的分片和实现就绪情况过滤，不启动 Blender
await tools.blender_op({ action: 'help', args: { family: 'modeling' } })
await tools.blender_op({ action: 'plan', op: 'catalog', args: { family: 'modeling' } })
// 单个动作的闭合参数 schema（字段、类型、必填、错误目录）
await tools.blender_op({ action: 'plan', op: 'catalog', args: { family: 'modeling', op: 'modeling_effect_add' } })
```

**读取知识（2.2／2.3／2.8／2.9）：** 在会话里让模型经宿主原生 Skill 主动读取入口 `blender-modeling`，再按问题读取相关分册（入口见 [SKILL.md](../../skills/blender-modeling/SKILL.md)）。短入口（2.3）按现象给阅读顺序；可选预载（2.8）在真实宿主上可能返回 `unavailable`（按端降级），此时继续主动读取即可，不要假定知识已预载；软指引（2.9）只把“先自建任务树、主动读分册、关键改形后用 `blender_see` 复核”写进角色与入口，不增加审批、截图或任务树拦截条件。

### 3.1 没有 GUI 时先查帮助，再新建后台工程

`blender_op(op="catalog")` 可查目录。没有 Gateway 或没有就绪会话时，单独查询 `audit_help`、`blockout_help`、`material_help`、`deliver_help`、`asm_help`、`qc_render_help`、`gate_help`、`uv_help` 或 `img_help` 会返回标注来源的本地说明。查询时省略 `args`、`session_id` 和写入选项。`img_digest` 等实际操作仍需要原执行条件。未知名称先查目录。

`blender_run(action="help")` 列出本端允许的后台动作。仅主 Agent 可以提交。以下是 `blender_run` 的一次调用参数，请把 `outdir` 改为本机允许写入的绝对目录。

```json
{
  "action": "submit",
  "kind": "headless",
  "op": "modeling_batch",
  "outdir": "D:/Blender/trial",
  "args": {
    "steps": [
      {"id":"body","op":"modeling_box_create","input":{"length_mm":80,"width_mm":40,"height_mm":25,"persistence":"bake"}},
      {"id":"edge","op":"modeling_bevel_add","input":{"target":{"$ref":"body.affected.0"},"width_mm":2,"segments":3,"angle_deg":30,"persistence":"keep_live"}},
      {"id":"inspect","op":"modeling_observe","input":{"targets":[{"$ref":"edge.affected.0"}],"view":"evaluated"}}
    ]
  }
}
```

每批 1 至 32 步，计划最多 16 KiB。可用子集包括长方体、圆柱、棱柱、叠层基体、添加与调整倒角、列出和固化修改器、观察。引用必须来自前面的步骤，改形后要使用新回执中的引用。批次在工厂空场景内顺序执行，不载入现有工程，也不接受脚本、环境或调用者身份。普通 `headless` 脚本仍可独立使用。

保存提交返回的作业 ID，调用 `blender_run(action="wait",id=作业ID)`。等待超时后沿用原 ID，避免重复提交。终态摘要够用时无需再查询，缺少日志或路径时调用 `collect`。成功后在本次新建的 `modeling-<UUID>/result/` 下核对 `model.blend` 和 `receipts.json`，重开工程检查求值几何。步骤失败时独立进程中的中间改动会随进程丢弃。不能把提交成功、退出码或旧目录中的文件当成本次完整产物。

## 4. 建任务树、登记证据与完成

账本动作使用 `blender_op` 的顶层 `modeling` 对象，由宿主执行，不占 Blender 写租约。任务详情在 `domain.task`。下面第 4、5、6 节各取第一个代码块，按顺序放在同一次 `run_code` 里运行。请先使用空测试场景，确认本端已启用账本、效果、基体、几何节点和评估动作，并替换第 5 节的会话占位符。示例只完成一张几何观察子卡，根任务保留供下一步复核。

```js
const checked = async (op, modeling, session) => {
  const r = await tools.blender_op({
    action: 'plan', op, modeling, ...(session ? { session_id: session } : {}),
  })
  if (r?.version !== 1 || r.op !== op || r.ok !== true || r.failure !== null) {
    throw new Error(op + ' ' + JSON.stringify(r?.failure ?? r))
  }
  return r
}
const requirements = {
  goal: '记录倒角和程序网格的实测结果', constraints: '保留可调参数',
  delivery: '当前几何观察记录', acceptance: '取得本修订的求值记录',
  parameters: '尺寸用毫米', budgets: [],
}
const root = await checked('modeling_task_create', { requirements })
const child = await checked('modeling_task_create', {
  parent_id: root.domain.task.id,
  requirements: { ...requirements, goal: '记录倒角方块的求值结果' },
})
const childId = child.domain.task.id
await checked('modeling_task_progress', {
  task_id: childId, acceptance_version: 1, state: 'in_progress', note: '准备测量倒角方块',
})
```

| 动作 | 必填／可选参数（`?` 可选） | 说明 |
| --- | --- | --- |
| `modeling_task_create` | `requirements`, `parent_id?`, `mandatory?`（默认 `true`） | 根任务或子任务；`requirements` 为 `{goal, constraints, delivery, acceptance, parameters, budgets}`，`budgets` 可为空数组 |
| `modeling_task_assign` | `task_id`, `acceptance_version`, `assignee` | 主 Agent 分配子任务；受让人不决定调用者身份 |
| `modeling_task_progress` | `task_id`, `acceptance_version`, `state`, `note` | `state` 仅 `in_progress`／`blocked`／`needs_recovery` |
| `modeling_task_evidence` | `task_id`, `acceptance_version`, `evidence` | 登记与当前资源和规则版本绑定的候选证据；`evidence` 形状见下 |
| `modeling_task_complete` | `task_id`, `acceptance_version`, `evidence_ids` | 主 Agent 按当前验收与必需子任务判定完成；`evidence_ids` 为非空集合 |
| `modeling_task_reopen` | `task_id`, `acceptance_version`, `reason` | 保留历史并重开受影响节点 |
| `modeling_task_revise` | `task_id`, `acceptance_version`, `requirements`, `reason`, `source` | 以新验收版本追加要求与变更来源 |
| `modeling_task_read` | `task_id` | 只读节点当前状态、证据新鲜度与验收版本 |

- `evidence` 结构：`{id, kind, reference, content_sha256, revision_vector, rule_version, coverage}`；`kind` 为 `observation`／`artifact`／`receipt`／`image`，`content_sha256` 为小写 64 位十六进制，`revision_vector` 为非空资源引用数组，`coverage` 为 `complete`／`partial`／`unavailable`。正常路径直接使用 `modeling_evaluate` 回执里的 `domain.evaluation.evidence` 与 `verdict_evidence`（见第 6 节），不要手填摘要或规则版本。
- 角色：`main` 可创建、分配、完成、重开与改验收；被分配且当前有效的 `sub` 可推进和提交证据；身份由宿主上下文提供，不能自报。每次写都要带**当前** `acceptance_version`，用旧版本会得到 `modeling_task_stale`。子任务未新鲜完成时完成父任务会被拒 `modeling_task_blocked`。

## 5. 混合 live、效果与 GN：可执行参数形状

先确认 `blender_session` 已附着且 `doctor` 返回 `ok`，操作在已授权的空场景执行。方块的基础网格保持 6 面，倒角后求值为 54 面。第二个对象生成 4 行网格，列数从 3 改到 5，顶点应从 12 变为 20。结构编辑传节点树引用，实例调参传对象和节点树两个引用。每次写入都以最新回执为准。

```js
const SESSION = '<已 attach 的 user-gui:<instance>>'
const call = (op, modeling) => checked(op, modeling, SESSION)
const makeBox = async (name, x_mm) => {
  const r = await call('modeling_box_create', {
    name, length_mm: 100, width_mm: 100, height_mm: 100, x_mm, persistence: 'bake',
  })
  return r.domain.created.object
}
const body = await makeBox('Body', 0)
const added = await call('modeling_effect_add', {
  target: body, effect: 'bevel', persistence: 'keep_live',
  parameters: { width_mm: 10, segments: 2, angle_deg: 30 },
})
const tuned = await call('modeling_effect_set', {
  target: added.affected[0], modifier: added.domain.modifier, parameters: { width_mm: 20 },
})
const bodyRef = tuned.affected[0]
const base = await call('modeling_observe', { targets: [bodyRef], view: 'base' })
const live = await call('modeling_observe', { targets: [bodyRef], view: 'evaluated' })
if (base.observations[0].data.counts.faces !== 6 || live.observations[0].data.counts.faces !== 54) {
  throw new Error('倒角结果与示例不符，停止后续写入')
}

// 用第二个对象承载程序网格，保留第一个对象的倒角结果。
await call('modeling_gn_catalog', { query: 'grid' })
const made = await call('modeling_gn_create', { target: await makeBox('Grid', 1500), name: 'GridDemo' })
const gridObject = made.affected[0]
let tree = made.domain.gn.tree_ref
const editTree = async (op, fields) => {
  const r = await call(op, { target: tree, ...fields })
  tree = r.affected[0]
  return r.domain.gn
}
const grid = (await editTree('modeling_gn_add', { node_type: 'GeometryNodeMeshGrid' })).node.handle
await editTree('modeling_gn_default', { node: grid, socket: 'Vertices Y', value: 4 })
const output = await editTree('modeling_gn_expose', {
  name: 'Geometry', socket_type: 'NodeSocketGeometry', direction: 'OUTPUT',
})
const ports = await call('modeling_gn_inspect', { target: tree, node: 'group_output' })
const destination = ports.domain.gn.node.inputs.find(p => p.id === output.interface.bpy_identifier)
if (!destination) throw new Error('找不到几何输出插口')
await editTree('modeling_gn_connect', { source: grid + ':output:Mesh', destination: destination.handle })
const exposed = await editTree('modeling_gn_expose', {
  name: 'Columns', socket_type: 'NodeSocketInt', direction: 'INPUT',
  default_value: 3, minimum: 1, maximum: 12,
})
// 端口使用当前 Blender 插口标识，调参使用持久控制标识。两者可能不同。
const columnId = exposed.interface.identifier
await editTree('modeling_gn_connect', {
  source: 'group_input:output:' + exposed.interface.bpy_identifier, destination: grid + ':input:Vertices X',
})
const before = await call('modeling_gn_sample', { target: gridObject, tree })
const changed = await call('modeling_gn_value', { target: gridObject, tree, identifier: columnId, value: 5 })
const after = await call('modeling_gn_sample', { target: changed.affected[0], tree })
if (before.observations[0].data.counts.vertices !== 12 || after.observations[0].data.counts.vertices !== 20) {
  throw new Error('网格调参后求值未符合预期')
}
```

- **发现（8.9）：** 用第 3 节的 `action=help args={family:'modeling'}` 与 `catalog args={family:'modeling'}` 查看当前实际已启用能力；动作的具体字段与错误目录用 `args={family:'modeling', op:'modeling_effect_add'}` 这类查询获取。目录与帮助不需要 Blender 会话。
- **可调效果（8.2，`modeling_effect_*`）：** 六类 `bevel`／`boolean`／`subdivision_surface`／`solidify`／`mirror`／`array`；`list` 只读，`add`／`set`／`move`／`enable`／`remove`／`bake` 写。`add` 的 `keep_live` 保留可调修改器；`add` 的 `bake` 仅在空栈允许；`set` 只改非空参数子集且至少一项变化；`bake` 仅固化栈首并保留其余栈项。参数单位：`*_mm` 为毫米，`angle_deg` 为度，`index` 从 0 开始。
- **立即几何（8.3）：** 原语 `modeling_box_create`／`cylinder_create`／`prism_create`／`loft_create`／`stack_create` 创建新对象与网格；`modeling_boolean_cut`／`hole_cut`／`slots_cut`、`modeling_bevel_bake`、`modeling_shade_auto`／`shade_flat`、`modeling_normals_recalc` 直接改基础几何；`modeling_mirror_create`／`array_create` 生成独立对象并保留原对象。全部为 `bake`，不产生可调修改器；需要可调时用 8.2 的 `modeling_effect_add`。
- **world-space join（8.4）：** `modeling_join_world_space {targets, persistence:'bake', consume_sources:true, name?}`；`targets` 至少 2 个互异对象引用，首项保留身份，后续源对象被消费；旧 `modeling_join` 别名返回 `unsupported`。旧 `geometry.geo.join` 改为保留世界变换，不再丢弃 `matrix_world`（breaking）。
- **网格修复／减面（8.5）与雕刻（8.6）：** `modeling_mesh_repair {target, actions?, merge_threshold?, eps_area?, max_hole_edges?, persistence:'bake'}`、`modeling_mesh_decimate {target, ratio?/target_tris?, mode?, persistence:'bake'}`；`modeling_sculpt_remesh {target, mode?, voxel_size?, max_cells?, octree_depth?, persistence:'bake'}`、`modeling_sculpt_multires {target, levels, persistence:'keep_live'}`、`modeling_sculpt_displace {target, strokes, use_mask?, persistence:'bake'}`。注意 `merge_threshold`、`eps_area`、`voxel_size`、`strokes[].points/radius` 按**场景单位**（不是毫米）；这些动作改基础拓扑并推进修订，旧拓扑证据过期。
- **纯计算（8.7）：** `modeling_surface_spec_normalize`／`modeling_surface_mesh_data`／`modeling_shape_plan`／`modeling_shape_draft`／`modeling_shape_draft_check`／`modeling_shape_help` 不需要 `session_id` 与写租约，不产生场景修改或假修订，返回数据与摘要。
- **最小内核（4.10）：** `modeling_observe {targets, view:'base'|'evaluated'}`（只读）；`modeling_bevel_add {target, width_mm, segments, angle_deg, persistence:'keep_live'|'bake'}`；`modeling_bevel_set {target, modifier, width_mm?, segments?, angle_deg?}`（至少改一项）；`modeling_modifier_list {target}`；`modeling_modifier_move {target, modifier, index}`；`modeling_modifier_enable {target, modifier, enabled}`；`modeling_modifier_remove {target, modifier}`；`modeling_modifier_bake {target, modifier, persistence:'bake'}`；`modeling_boolean_add {target, cutter, operation:'difference'|'union'|'intersect', persistence, consume_cutter?}`（默认 `false`，不暗删输入）。`keep_live` 保留可调修改器，只有显式 `bake` 才固化。
- **GN 动作（5.10）：** 只读 `modeling_gn_catalog {query?}`、`modeling_gn_inspect {target, node?}`、`modeling_gn_sample {target, tree}`；写 `modeling_gn_create {target, name?}`、`modeling_gn_add {target, node_type, shared?}`、`modeling_gn_property {target, node, property, choice, shared?}`、`modeling_gn_default {target, node, socket, value, shared?}`、`modeling_gn_connect {target, source, destination, shared?}`、`modeling_gn_expose {target, name, socket_type, direction, default_value?, minimum?, maximum?, shared?}`、`modeling_gn_attach {target, tree}`、`modeling_gn_value {target, tree, identifier, value}`。`node_type` 取 `modeling_gn_catalog` 的命中；端口与节点句柄取 `modeling_gn_inspect` 或加节点回执，不要猜测。
- **共享节点树写入必须显式 `shared: true`：** 默认每对象私有树；对多个对象共用的树做结构写时省略 `shared` 会被拒 `scope_forbidden`（`rejected_before_write`）；加 `shared: true` 才放行。不同对象各自的实例控制值用 `modeling_gn_value` 单独设置，互不影响。
- **常见拒绝（不产生半写）：** `input_is_linked`（给已连线输入端口设默认值）、`out_of_range`（超出暴露控制声明的范围）、`modeling_revision_conflict`（用了旧修订，详情给 `expected_revision`／`current_revision`）、`modeling_resource_missing`（引用已删除或已被消费）、`scope_forbidden`／`scope_conflict`（写范围或共享范围不满足）、`modeling_invalid_order`（非栈首固化或非空栈直接 bake add）、`modeling_recovery_required`（状态不明，停止后续写入）。失败统一带 `failure:{code, scene_changed, recovery}`；`scene_changed` 为 `false`／`true`／`"unknown"`，`recovery` 为 `rejected_before_write`／`compensated`／`needs_recovery`。

改线前查 `modeling_gn_inspect` 返回的 `domain.gn.edits`。`modeling_gn_property` 能按当前输入句柄断开唯一入线，或移除普通节点。改线后重新取得控制标识并逐件复测，详见[几何节点操作指南](gn-guide.md)。

### 受保护的第一方配方

启用 8.8 后，`blockout_base`、`blockout_batch`、`shape_revolve`、`plan_build`、`pipe_run` 仍用原有计划名和 `args`。另有 11 个公开计划走同一条受保护路径。它们都独立于 62 个 `modeling_*` 动作。每次调用都要明确提供 `session_id`，由宿主核验调用者、会话和独占写授权。已绑定的配方如遇运行时缺件或开关撤销，会明确拒绝，不会改走旧计划写入。启动时从未启用该分片的用户继续使用原有计划。

| 操作 | 计划名 | 检查重点 |
| --- | --- | --- |
| 车身与形状 | `vehicle_base`、`vehicle_loft`、`vehicle_panels`、`vehicle_regions`、`shape_loft`、`shape_panels`、`shape_regions` | 切缝针对基础网格。保留原有可调修改器，检查输出与所用输入的身份、修订和求值几何 |
| 人体与曲面 | `human_base`、`human_head`、`surface_loft` | 人体基础模型的身高校正会固化 Skin。放样生成新网格，后续能否调节取决于实际保留的修改器 |
| 装配 | `asm_repair` | 先预览拟修改的目标。平移或布尔操作完成后复核目标、切割体和无关对象，再决定是否接受结果 |

```js
// 在已加载计划的会话中预览，核对回执中的 committed 为 false。
const preview = await tools.blender_op({
  op: 'plan_build', session_id: SESSION, args: { dry_run: true },
})
```

这 16 个计划中，`plan_build`、`pipe_run` 和 `asm_repair` 支持 `dry_run:true`。受保护的 `pipe_run` 只允许明确列入清单的查询步骤，不能转发任意模块或自动固化几何。受保护的 `blockout_batch` 必须显式传入 `cleanup:false`，确保回执引用的对象保留在场景中。省略该字段或传入 `true` 会在创建第一个对象之前被拒绝。出现 `needs_recovery` 时先停写，核对现场和资源修订后再操作。

## 6. 评估证据、任务联测与恢复

`modeling_evaluate` 需要 6.9 的前置能力。这里用最新的 `bodyRef` 评估方块，登记当前几何观察。该子任务只要求取得求值记录。若用户要求质量通过，必须额外核对判定、覆盖和交付状态，不能照搬本例的完成条件。

```js
const ev = await call('modeling_evaluate', {
  target: bodyRef, task_id: childId, acceptance_version: 1,
})
const assessment = ev.domain.evaluation
const evidence = assessment.evidence
if (!evidence) throw new Error('没有可登记的几何观察，保留进行中状态')
await checked('modeling_task_evidence', { task_id: childId, acceptance_version: 1, evidence })
await checked('modeling_task_complete', {
  task_id: childId, acceptance_version: 1, evidence_ids: [evidence.id],
})
const current = await checked('modeling_task_read', { task_id: childId })
console.log({
  task: current.domain.task.id, verdict: assessment.verdict, delivery: assessment.delivery,
  gridVertices: after.observations[0].data.counts.vertices,
})
```

- `verdict` 三态 `pass`／`fail`／`degraded`，`delivery` 三态 `blocked`／`deferred`／`released`；`degraded` 不是通过，只有 `released` 且 `pass`、覆盖完整、无阻断才算干净通过。本次双端联测的真实结果为 `degraded` + `blocked`，只证明链路可用。
- 子任务证据登记并完成后，父任务才能完成；子任务未完成或证据过期时父完成被拒 `modeling_task_blocked`。评估证据绑定任务、验收版本、规则版本与资源修订，不能手改或复用其他版本的证据。
- **过期与恢复：** 经合法 ops 或 `blender_py`（4.9 栅栏）推进 live 资源修订后，旧证据立即过期（`stale`）：旧版本证据再提交完成会被拒（`modeling_evidence_missing`／`modeling_task_blocked`），用旧目标修订再评估会被拒 `modeling_revision_conflict`。恢复路径：`modeling_task_reopen {task_id, acceptance_version, reason}` 保留历史并重开受影响节点（必要时 `modeling_task_revise` 追加新验收版本）→ 重新观察/评估并登记新证据 → 用最新 `acceptance_version` 再次完成。双端联测中重开并重建有效证据后再次完成被接受，历史保留。
- **约束分层：** 任务 `requirements.budgets` 的 `kind` 区分 `hard`（用户硬约束）与 `planned`（可覆盖的数值推荐计划）；规则包与推荐档位只是可覆盖计划，不凌驾用户硬约束。截图／图片属于软规范：缺失只记录 `required:false`、不阻断，也不由图片本身产生 `pass`。
- **怎样核对实例预算。** 一个方块是 6 个四边面，三角化后为 12 个三角面。节点树保留原方块并追加两个实例时，求值应为 3 件、2 个未展开实例、36 个三角面。把实例展开后，三角面总数不变，未展开实例归零。检查 `coverage`，不可读取的实例不能当作零成本。详见[校准测量与适用限制](calibration-report.md)。当前五项推荐值均为空。

## 7. 只读进度视图

右侧栏“建模任务”标签只读显示当前会话的建模任务树、目标／验收、状态、证据归属、过期与重开；页面没有按钮、输入框或完成／重开／改验收入口，写入只来自 `blender_op` 账本动作。它需要该端累计启用 `4.1`、`4.2`、`3.6`、`3.7`、`3.8`、`3.9`、`3.10` 且版本精确 `0.4.0-alpha.2`。双端打开、断开显示“暂不可用／最后成功”、恢复后重新授权并重投影、逐端留证步骤见[只读视图指南](tasks-guide.md)。在两个已实测的客户端中，断连时会保留最后成功的备注，并把交付结论标为“上次记录”。确认重连后，查看“只读 · 实时”与更新后的备注。不要为刷新面板重复提交已成功的写入。

## 8. 作用域、权限与安全

- **Blender 写范围：** 主 Agent attach 后，经 `blender_session(action="grant", scopes=...)` 授予写范围（`exclusive`、`collection:COL`、`prefix:OBJ_`、`object:Cube`）；子 Agent 未获授权时场景写入（含 `blender_py` 与内核/GN/效果/立即几何写动作）会被拒 `scope_required`／`scope_forbidden` 且几何不变；`revoke` 后立即失效。
- **账本权限：** 建树、分配、完成、重开、改验收仅 `main`；`sub` 须被分配且委派仍有效才能推进或提交证据，否则 `scope_forbidden`／`caller_identity_required`，账本不变。
- **`blender_py` 不是事务：** 4.9 栅栏只记录“发生过绕路写入”并使旧观察与旧证据过期，不回滚脚本修改；任何 `blender_py` 调用后都要重新观察。遇暂停、冲突或状态不明先停写，按 `recovery` 状态处理，不要沿用旧证据。
- **备份：** 先停该 profile 的自启宿主，再整目录复制 `<profile home>/modeling/tasks/` 下的账本文件（连同 SQLite 日志文件，如存在）；不要手改数据库或页面文本。回退只删开关，不删数据。

## 9. 排错速查

| 现象 | 检查与处理 |
| --- | --- |
| 预设列表没有 `blender-modeling` | 确认该端进程的 `DSH_BLENDER_MODELING_ROLLOUT` 含 `2.1` 且 `version` 精确为 `0.4.0-alpha.2`；重新加载插件后**新建**会话 |
| `blender_op` 看不到 `modeling` 动作 | 先用 `action=help, args:{family:'modeling'}` 或 `op=catalog, args:{family:'modeling'}` 看当前实际启用能力；再检查该端计划是否同时含 `4.1`、`4.2`（内核/效果/立即几何/join/网格/雕刻还需 `4.9`、`4.10` 与对应 `8.2`–`8.6`；纯计算需 `8.7`；GN 需 `5.10`；评估需 `3.6`、`3.7`、`6.9`）；版本或格式不符会失败关闭 |
| `modeling_box_create`／`modeling_effect_*` 被拒 `unsupported` | 确认已启用对应分片（`8.3`／`8.2`）及内核前置，且运行时实现就绪；关闭分片后不会从替代路径继续提供 |
| 调用被拒 `modeling_invalid_order` | 只对栈首效果调用 `modeling_effect_bake`；`modeling_effect_add` 的 `persistence:'bake'` 只在空栈允许；先读取栈再调整 |
| 调用被拒 `modeling_task_stale` | 用 `modeling_task_read` 取当前 `acceptance_version` 后再写，不要复用旧版本 |
| 完成父任务被拒 `modeling_task_blocked` | 子任务未完成或证据已过期；先完成/重开子任务并重建新鲜证据 |
| 写动作被拒 `modeling_revision_conflict` | 目标或依赖修订已推进；重新观察并改用回执返回的新引用与修订 |
| 共享节点树写入 `scope_forbidden` | 对共享树的结构写需要显式 `shared: true`；私有树不要带共享语义 |
| 评估是 `degraded`／`blocked` | 这是真实质量裁定，不是通过；不要改写成 `pass` 或成片交付 |
| 右侧栏没有“建模任务”或显示不可用 | 核对 §7 的累计切片与版本；恢复后端后等待重连或重新打开标签；详见[只读视图指南](tasks-guide.md) |

## 10. 未完成事项（保持待办）

- 9.11 正式推荐切换未执行：新路径保持显式 opt-in，`blender-all` 仍保留。
- 8.2–8.7 未在双端 PTC 真机链上逐项实测：当前证据为真实 Blender 4.2 后台夹具 `catalog_help_smoke.py` 与各域夹具；不要写成双端全路径已通过。
- 旧建模算子尚未获准退役。218 条旧记录已完成[逐项建账](operator-retirement-ledger.md)，其中 22 项仍待迁移裁决。旧名与新的效果、立即几何入口保持可用。
- 本轮同包的宿主安装、原生知识读取、回退对照和仍缺的正式证据见[验收记录](refactor-acceptance-report.md)。两端退出试用后仍能选择 `blender-all`。
- 两端同一可见会话中真实 Blender 资源变更、证据过期、重开补证和未保存资源丢失的逐步对照仍待完成。
- DNN 泛用模型由各自 change 负责，不在本指南范围。
