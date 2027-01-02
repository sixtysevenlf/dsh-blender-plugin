# 几何节点的增量编辑与重开验证

> 5.11 操作指南。先用小网格核实动作与权限，再用两项黄金任务检查结构改动、参数改动和存盘后的可编辑性。其他组合可按[几何节点方法](../../skills/blender-modeling/references/methods/procedural-geometry-nodes.md)和[试验配方](../../skills/blender-modeling/references/recipes/procedural-gn-iteration.md)选择。

## 在已授权的会话中查动作

按[启用与回退](rollout-and-rollback.md)核对本端 `4.1`、`4.2`、`4.9`、`4.10` 和 `5.10`。先用第一条调用查看本地动作定义。第二条开始需要已连接、就绪且获授权的 Blender 会话，`SESSION` 取自本次会话。写操作还须拥有实际作用范围的写权限。

```js
await tools.blender_op({ action: 'plan', op: 'catalog', args: { family: 'modeling', op: 'modeling_gn_expose' } })
await tools.blender_op({ action: 'plan', op: 'modeling_gn_catalog', session_id: SESSION, modeling: { query: 'grid' } })
```

第一条调用返回本地目录。用 `JSON.parse(result.text).actions` 查看动作定义，核对 `op` 和 `input`。从第二条的 `domain.gn.search.hits` 确认当前可创建的类型。`truncated` 表示当前页没有列完，`degraded` 表示查询覆盖受限，两者分别检查。未命中时可缩小到明确的类型或属性关键词，如 `multiply`。只使用本次环境确认的节点、枚举和端口。动作参数见[声明源](../../contracts/source/modeling.json)和[内核调用说明](kernel-guide.md)。

## 一张网格验证两个对象的独立输入

下面按[动作夹具](../../tests/integration/blender/modeling/gn_actions.py)的顺序列出 `op` 和对应的 `modeling` 对象。沿用上面的 `action`、`session_id`，每次只调用一行中的一个动作。A、B 是两个已登记、可写且没有其他修改器的空网格对象，T 是创建返回的 `domain.gn.tree_ref`。三者均使用本次回执中的完整 `{id, kind, revision, generation}` 引用。每次成功写入后按 ID 从 `affected` 更新相应引用，再构造下一次调用。不要把旧 `targets` 或对象名当成新引用。

| 步骤 | `op` | `modeling` 与应核对的结果 |
| --- | --- | --- |
| 建私有图 | `modeling_gn_create` | `{target: A, name: 'GnSharedTree'}`。保存 T 和修改器引用，更新 A。名字不产生共享关系 |
| 添加网格 | `modeling_gn_add` | `{target: T, node_type: 'GeometryNodeMeshGrid'}`。记下 `domain.gn.node.handle` 为 G |
| 查端口 | `modeling_gn_inspect` | `{target: T, node: G}`。取 `Mesh` 输出的完整句柄 M 和 `Vertices X` 输入的完整句柄 X。核对 `Vertices Y` 当前为 3 |
| 建几何输出 | `modeling_gn_expose` | `{target: T, name: 'Geometry', socket_type: 'NodeSocketGeometry', direction: 'OUTPUT'}`。记下返回的 `domain.gn.interface.bpy_identifier` |
| 找组输出 | `modeling_gn_inspect` | `{target: T, node: 'group_output'}`。在 `inputs` 中按上一步标识匹配 `id`，取完整 `handle` 为 O |
| 接几何 | `modeling_gn_connect` | `{target: T, source: M, destination: O}`。确认连接方向从输出到输入 |
| 暴露列数 | `modeling_gn_expose` | `{target: T, name: 'Columns', socket_type: 'NodeSocketInt', direction: 'INPUT', default_value: 4, minimum: 1, maximum: 16}`。保存 `domain.gn.interface.identifier` 为 C，同时核对 `domain.gn.seeded` 中 A 的初值为 4 |
| 找组输入 | `modeling_gn_inspect` | `{target: T, node: 'group_input'}`。按列数接口的 `bpy_identifier` 匹配 `outputs` 中的 `id`，取完整 `handle` 为 I |
| 接列数 | `modeling_gn_connect` | `{target: T, source: I, destination: X}`。此后列数由上游控制 |
| 先测 A | `modeling_gn_sample` | `{target: A, tree: T}`。观察 4 列、3 行，共 12 顶点、6 面 |
| 显式共享 | `modeling_gn_attach` | `{target: B, tree: T}`。仅在允许共享时执行。更新 B，改用 B 采样，初值也应为 4 列 |
| 逐件改值 | `modeling_gn_value` | 先发 `{target: A, tree: T, identifier: C, value: 6}`，分别采样 A、B，应为 18 和 12 顶点。再发 `{target: B, tree: T, identifier: C, value: 2}`，分别复测应为 18 和 6 顶点 |

读 `domain.gn.sample.controls` 和 `domain.gn.sample.report`。连线用 `bpy_identifier` 匹配端口，逐件改值传当前 `identifier`。改线或删节点后重新读取受影响控制的标识。对比 `observations` 中的求值计数、边界、覆盖、修订及摘要。A 调参后 B 的摘要应保持，反向也一样。若要改变所有引用者，先用 `modeling_gn_inspect` 的 `{target: T}` 查用户和截断标志。确认作用范围及授权后，才对共享树编辑显式传 `shared: true`。例如 `modeling_gn_default` 的 `{target: T, node: G, socket: 'Vertices Y', value: 2, shared: true}` 会把两件改为 2 行，此时 A、B 应分别为 12 和 4 顶点。`shared` 不能代替授权。

遇到 `input_is_linked` 时沿连接查上游。列数已连接，改实例值要用控制标识 C。把列数设为 0 应得到 `out_of_range`。`modeling_revision_conflict` 需要重新取得当前引用，核对别人已做的修改。共享写被 `scope_forbidden` 拒绝时先停写。检查 `failure.scene_changed` 与 `failure.recovery`。上述写前拒绝的回执中，`targets`、`observations` 和 `artifacts` 可能为空。只在仍有读取权限时用有效引用重新采样，和上次合法结果核对。遇到 `needs_recovery` 时按[协作恢复指南](multiagent-guide.md)隔离影响范围。

## 用工厂场景复验

在仓库根目录使用仓库支持的 Node 和 Blender 4.2 正式版，按[测试说明](../../tests/README.md)设置 `DSH_BLENDER_EXE` 或使用已准备的工作区版本。分别运行以下命令。

```powershell
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_actions.py
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_golden_tasks.py
```

[运行器](../../scripts/modeling-bpy-fixture.mjs)使用独立目录、后台工厂启动、离线模式并禁用自动执行。它核对 Blender 进程及完成回执，结束后清理临时工程。第一条检查上面的动作层语义，第二条运行[黄金任务](../../tests/integration/blender/modeling/gn_golden_tasks.py)。两条均应退出 0，分别打印 `PASS gn_actions.py` 和 `PASS gn_golden_tasks.py`。缺少真实 Blender 时记未验证。

**注意接口层次。** 黄金任务通过 Python 增量接口从只有组输入、组输出且无线的私有图起步。这两条命令验证同一后台进程的存盘、重开及再次编辑。跨进程重启、真实双端 PTC 和独立模型成功率需要各自的实测记录。

**在工具中改线和移除节点。** 先查 `modeling_gn_catalog` 的 `domain.gn.edits`，再用 `modeling_gn_inspect` 检查实际节点。只选用当前返回的 `edits.properties` 条目，连同最新的 `target` 交给 `modeling_gn_property`。断线时 `property` 是该节点的完整输入句柄，`choice` 为 `DISCONNECTED`。仅允许断开唯一的入线。重接用 `modeling_gn_connect`。要删除普通节点及其连线，使用 `property: 'node_state'` 和 `choice: 'REMOVED'`。组输入和组输出受保护。共享写仍需相应授权和 `shared: true`。每次结构改动后重新读取 `interfaces`、当前控制标识及各对象的求值结果。旧标识被拒绝时，先查清接口绑定再改值。

### 点阵实例

`Grid → Mesh to Points → Instance on Points → 组输出`，实例源为半径 0.25、细分 2 的 Ico Sphere。`Columns=4`、`Rows=3`，`Spacing=2` 同时控制 X、Y 的全跨度，长度按场景单位。用 `GN_GOLDEN_TASKS_SUMMARY` 核对关键数值，重接过程和摘要相等性由夹具逐步断言。

- 初始 12 个实例，单个 42 顶点、80 面。实体网格为零顶点时仍有实例贡献，不要把两者重复相加。
- 在输出前断开原线并插入 `Realize Instances`，未展开实例归零，实体为 504 顶点。此处仍保留节点图与修改器。再把列数调到 6，得到 756 顶点、1,440 面，摘要改变，整体边界保持。4.2.23 下尺寸约为 `(2.475529, 2.5, 0.5)`，按实际离散球面测量。
- 重开后仍为 756 顶点。列数回到 4 时恢复 504 顶点，再调回 6 时摘要应与保存时一致。

### 场驱动位移

5×5 网格 X、Y 跨度均为 2。从局部位置拆出 X、Y，各自平方相加，乘 `Frequency=2` 后取正弦，再乘 `Amplitude=0.5`，经组合向量的 Z 分量接入 `Set Position` 的 `Offset`。同名数学输入按 `Value` 与 `Value_001` 区分。

1. 初始高度为 `0.5 × sin(2 × (x² + y²))`，应为 25 顶点、40 边、16 面。
2. 将加法的第二路从 `y²` 改接 `x²`，得到 `0.5 × sin(4 × x²)`。仅改 `Amplitude` 为 0.25 后 Z 跨度减半，约为 0.399568。两次修改均改变几何摘要，顶点数仍为 25。
3. 重开后核对改线、控制值、逐点高度、计数、边界和摘要。最大绝对误差应不超过 `1e-5`。把幅度调回 0.5 再恢复 0.25，确认结果可复现。单看拓扑计数无法验证位移。

以上数值只用于给定网格和采样布局。更换节点、单位或下游栈后，重新建立预期。覆盖不足时保留 `degraded` 和未测项，外观与交付质量按[评估指南](evaluation-guide.md)另行核对。
