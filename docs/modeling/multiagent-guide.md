# 多 Agent 真实联合验收指南

关联[主变更任务 7.3](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)、[早期宿主探针](early-host-probes.md)与[原生直属 Agent 联合授权实测](native-delegation.md)。验收核验器见[multi-agent-product.mjs](../../scripts/modeling-probes/multi-agent-product.mjs)，拒绝逻辑的合成回归见[real-multiagent-product.test.ts](../../tests/integration/js/modeling/real-multiagent-product.test.ts)。

## 协作时先核对什么（7.8 操作补充）

main 先确认当前主会话、有效的直属 sub 和同一已附着的 Blender 实例，分别记录各自的职责、可写资源、只读依赖与最后可用存盘。任务卡指派和场景写权限分别检查。准备方案可以并行，同一 Blender 的实际写入在调用边界串行提交。不要在讨论方案时长期占用写权限。

下面只查状态、授权和已提交的求值结果。`SESSION` 取本次 Blender 会话 ID，`TARGET` 是当前目标的完整资源引用，含 `id`、`kind`、`revision`、`generation`。若实例或身份不符，停在对应步骤。

```js
await tools.blender_session({ action: 'status' })
await tools.blender_session({ action: 'grants', session_id: SESSION })
await tools.blender_op({ action: 'plan', op: 'modeling_observe', session_id: SESSION,
  modeling: { targets: [TARGET], view: 'evaluated' } })
```

**分清场景授权和依赖范围。** 当前[受监督传输](../../src/modeling/operators/kernel-transport.ts)对 Blender 内核写动作使用 `exclusive`，只读动作不取写租约。下表说明内核如何判断作用范围。即使某项在内核中只读，也要遵守该次调用的 Gateway 授权。不要向 `modeling` 中塞入 `scope`、角色或自报授权。

| 打算做什么 | 如何划定影响范围 |
| --- | --- |
| 查看基体或完整栈 | `base` 用于核对原始数据，`evaluated` 用于核对实际输出。只读观察不会授予写权 |
| 给目标做可调布尔差集 | `persistence: 'keep_live'` 且 `consume_cutter: false` 时，目标和修改器被写，切割体只作求值依赖。移动切割体需要另有写权。消费还涉及删除、授权和可恢复检查点，只有目标权限时保留切割体 |
| 修改共享网格、材质或节点树 | 先列出共享数据与所有受影响的引用者。改共享图的连线或常量会使多个对象的观察过期。只改一个对象的修改器实例输入时复测另一件应保持原值，参见[几何节点双对象试验](gn-guide.md) |
| 改活动对象、选择或全局渲染设置 | 这些全局写入需要 `exclusive`。影响范围不明时停写，先界定副作用并协调独占。即使有独占权限，也不得扩大约定任务或删除他人的资源 |

### 用切割体判断旧证据何时过期

1. main 在工作副本中保留切割体，记录目标的求值边界、几何摘要和依赖修订。需要 sub 写入时，main 核对已附着的目标 Agent、其 DSH 会话和授权期限。用 `blender_session` 的 `grant` 指定 `session_id`、`target_agent_id`、`target_dsh_session_id`、`scopes` 与 `ttl_ms`。下文 7.3 的 30 秒 `exclusive` 仅对应该次测试，不能沿用历史授权。
2. sub 只做约定改动并交还回执。7.3 中切割体 X 从 1.5 移至 0.5，修订 1 → 2。目标自身仍为修订 2，但体积从 6 变为 2，右界从 0.5 变为 −0.5。main 必须重取 `evaluated` 观察，重新核对依赖向量，不能仅凭目标修订未变沿用旧证据。
3. main 用 `revoke`、本次 `session_id` 和 `grant_id` 撤回授权，再查 `grants`。7.3 中，未授权的移动、撤权后的移动和删除目标都返回 `scope_required`。实际协作只需核对授权和场景，不要用删除尝试探测权限。
4. 只有约定交付需要固化时才对副本执行。7.3 中 main 固化后目标修订变为 3，修改器移除，结果摘要与固化前一致，修订向量已不含切割体。随后 main 把切割体移回 X=1.5，目标体积仍为 2。若保留 live 关系，移回后目标会重新求值，见[另一组未固化的对照](native-delegation.md)。两组证据分别解读。

### 写入失败后怎么处理

先保留原回执，核对业务 `ok`、`failure.code`、`failure.scene_changed`、`failure.recovery`，并记录调用前引用和已知影响范围。工具投递成功不能证明写入成功。没有可靠回执时不要重复提交可能已经生效的动作。

| `failure.recovery` | 处理方式 |
| --- | --- |
| `rejected_before_write` | 核对 `scene_changed=false`。按拒绝原因修正参数、授权或旧引用，重新读取当前状态再决定是否发起新调用 |
| `compensated` | 原操作仍失败。只在检查点覆盖的资源上核对身份、修订、基础网格、修改器栈和摘要已恢复，另查其他执行者的新提交仍在。只有验收条件与相关依赖也未变时，才可继续核对原证据 |
| `needs_recovery` | 可能已修改或状态不明。立即停写相关资源及其依赖链，暂停使用旧观察和相关验收结论，保留检查点、失败记录及最近可靠存盘。若范围不明，暂停该场景的写入并协调处理 |

**向用户说明具体缺口。** 例如“本次固化未通过提交校验。目标网格已有更新，无法安全覆盖，引用该网格的两个部件暂缓验收。已停止相关写入，保留了故障前的工程副本。下一步先比对新旧网格和修改器，再决定恢复哪一版。”只报告已查明的影响、确实存在的副本和已执行的保护措施。数量、版本或改动不明时直接注明未知。

**恢复时先保护其他提交。** 由原任务及相应授权主体核对检查点之后的合法变更。若已有新修订、摘要不符或备份缺失，保留现状，先在隔离副本比对。只有整场回退才能修复时，先说明会丢失哪些后续工作，协调独占并取得明确决定。不要执行全场撤销来修复单个部件。

[范围补偿夹具](../../tests/integration/blender/modeling/scoped_compensation.py)验证 A 恢复时保留 B 的合法提交，也验证资源已推进时拒绝盲目覆盖。[待恢复夹具](../../tests/integration/blender/modeling/failure_taint.py)验证待恢复标记可随工程保存重开，普通观察和写入可能被 `modeling_recovery_required` 拒绝。由受信恢复流程验证补偿，或核对重建后的身份代次、当前资源的独立摘要。这里描述的是内核能力，当前 [动作声明](../../contracts/source/modeling.json)没有通用的清除恢复标记动作。缺少授权恢复路径时保持阻断，交由维护者处理。

**场景与任务分别复核。** 用当前任务查询检查已记录的故障及其影响。受监督评估会把与已登记证据匹配的内核故障写入账本。若尚无记录且确需报告未知状态，可用 `modeling_task_progress` 报 `state: 'needs_recovery'` 并写明 `note`。手工报告不会生成恢复凭据。main 重开前，[恢复提供方](../../src/modeling/tasks/recovery-provider.ts)通过 `verifiedRecovery` 按任务和事件核对受信回执。任一相关内核故障未解决，或最近的待恢复事件无匹配回执时，保持阻断。保留失败事件、工程副本和复测结果，交由维护者处理。只有在受信流程确认状态解除后，才用最新引用查完整栈、复核共享依赖和他人提交，再按[账本操作指南](tasks-guide.md)补证并逐级核对父项。重启、重开卡片、清除人工编辑提示都不能证明工程已恢复。

### 常见拒绝与脚本边界

- **被占用或授权过期。** `scope_conflict` 或 `py_busy` 时等当前调用结束，再核对会话、持有者与修订。出现 `scope_required` 或 `scope_forbidden` 时检查归属、附着、授权期限及撤销记录。授权失效后排队的旧调用不得重放。重新取得授权也要重读状态、重新发起操作。
- **人工接管。** `human_paused` 时等待人类恢复。`human_modified` 时先读回并保护人的改动，仅由被阻挡的 Agent 对已核对范围执行 `mark_read`。建模动作可能把这些拒绝统一呈现为 `scope_forbidden`，结合会话状态核实，见[权限回归用例](../../tests/integration/js/modeling/session-authority-regression.test.ts)。
- **资源不符。** `modeling_revision_conflict` 时核对同一身份的最新引用，`modeling_resource_missing` 时查是否已被消费、替换或未保存。不要拿同名对象顶替旧引用。重新评估受影响的卡片。
- **必须用 `blender_py` 时。** 先确认现有动作缺口、独占授权与可恢复副本。脚本可能在异常前已改场景。启用的外部变更栅栏可使相关观察失效，无法自动回滚任意脚本。无论脚本如何退出，都要核对实际变化和共享依赖。参见[内核说明](kernel-guide.md)与[外部脚本夹具](../../tests/integration/blender/modeling/external_py_fence.py)。

### 只复核本地 Blender 语义

按[测试说明](../../tests/README.md)指定 Blender 4.2 正式版，从仓库根目录逐条运行。预期每条退出 0，并输出对应夹具名和 Blender 版本的 `PASS`。这些夹具验证串行协调、共享范围、补偿、持久恢复与脚本影响。协调测试使用可控授权替身，双端联合结论仍以原始 7.3 证据为准。

```powershell
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/coordination_serialized.py
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/shared_write_adversarial.py
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/scoped_compensation.py
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/failure_taint.py
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/external_py_fence.py
```

## 结论与适用范围

2026-12-28 用同一打包插件（由源码 `c93e3ba` 打包，tarball SHA-256 `85fd3734b03d478e827ae6e25010baeb8e668cf3fc6a1acd71482a8223c629a8`，随包扩展 ZIP SHA-256 `3a617abf491b57d0bb041a1e25613964b18c86282c124fcc79ef808e2ce6611c`）分别在 **DSH Web** 与 **DSH Desktop**（均为 `0.4.0-alpha.2`）运行正式实现，两条路径均通过真实 `main/sub Agent → Gateway → 同一真实 Blender 4.2.23`：

- 联合路径（mode 73）：Web 运行 `c73w`、Desktop 运行 `c73d`，由正式宿主受信 `main/sub` 身份上下文驱动同一 live 场景，无模型推理。
- 同包同端的 4.10 PTC 调用面伴随核验（mode 410）：Web 运行 `b410w`、Desktop 运行 `b410d`，均有单次 `doctor.kind=ok` 与 6 份成功回执。

四份保留的脱敏摘要已由只读核验器逐端重算通过，Web 与 Desktop 命令分别退出 0。**没有将一端结果当作另一端，没有把多次运行拼成一个会话，也没有使用 fake ws addon 或纯 bpy 模拟冒充联合通过。**

本证据**不包含可见 UI 验收，也不包含独立模型回放或模型自主委派**：所有摘要 `uiVerified=false`、`modelSteps=0`；Desktop 摘要还记录 `visibleWindow=false`、`modelRequest=false`，未打开桌面聊天窗口。这里的“真实”指正式打包实现、真实宿主 main/sub 身份与工具回调、真实 Gateway、真实 Blender 4.2.23 和真实场景求值，不是模型推理样本，也不覆盖其他版本、其他任务或 7.8 知识正文验收。

## 原始证据与逐份源哈希

证据根目录及其中四个文件保持只读；本次在工作区以相对路径 `../wf28-view/local-workspace/kernel-proof/evidence` 保留，命令与记录不写绝对路径。下表文件均相对证据根目录，SHA-256 为核验器从原始字节重算的值；未复制原始用户历史或密钥，也未读取它们。

| 端 | 模式 | 运行标识 | 摘要文件 | 字节数 | SHA-256 |
| --- | --- | --- | --- | ---: | --- |
| Web | 73 | `c73w` | `evidence/c73w/web-summary.json` | 127412 | `f4459295495927974752242ed8cf4d74c95a93c407e15baf36d40dc2ef6c0fba` |
| Desktop | 73 | `c73d` | `evidence/c73d/desktop-summary.json` | 261218 | `cb5853943606d14a7870894a1a4b695e291c9d53dd0abbcacb748d497f02e67b` |
| Web | 410 | `b410w` | `evidence/b410w/web-summary.json` | 80833 | `4caa566c5b6f29a9ec20d534455a7487c262cd207555a22aa8f78f3ee543ebe8` |
| Desktop | 410 | `b410d` | `evidence/b410d/desktop-summary.json` | 165207 | `dc66b0939e1ed524531be7af491c3d6bac8d4950957beec5d9058eb0a334011a` |

四份摘要的完成时间（UTC）分别为 `2026-12-28T12:02:54.322Z`、`2026-12-28T12:03:21.871Z`、`2026-12-28T11:59:17.188Z`、`2026-12-28T11:59:45.890Z`，`phase=finished`，`errors=[]`。所有运行共享同一包与扩展摘要，但各自使用独立场景副本、独立会话与不同回环端口；核验器会拒绝相同运行标识、相同端口或相同场景摘要。

## 可重跑核验命令

从仓库根目录运行，只读、不联网、不启动 Blender/GUI/宿主/模型：

```sh
node scripts/modeling-probes/multi-agent-product.mjs --verify web ../wf28-view/local-workspace/kernel-proof/evidence c73w b410w
node scripts/modeling-probes/multi-agent-product.mjs --verify desktop ../wf28-view/local-workspace/kernel-proof/evidence c73d b410d
```

预期两端各退出 0，stdout 输出单行 JSON：`ok=true`、`target` 为对应端，`joint` 与 `ptc410` 两份事实中的 `sourceSha256` 与上表逐份哈希一致，`events.hashesRecomputed=16`（仅 mode 73），`doctor.kind=ok` 且 `doctor.calls=1`，`modelSteps=0`，`uiVerified=false`。命令不写证据目录，可重复运行。其他保留位置只需替换证据根目录参数（用相对路径）；若原始摘要缺失、端不符或被改动，核验器必须退出 3 并在 stderr 给出原因，不能以“环境缺失”记为通过。

## 逐端共同事实

| 项目 | Web（`c73w` + `b410w`） | Desktop（`c73d` + `b410d`） |
| --- | --- | --- |
| 宿主版本 | DSH Web `0.4.0-alpha.2` | DSH Desktop `0.4.0-alpha.2`，Electron `44.11.5`，Node `24.22.3`，officialSourceCommit `22f5e5ba5fe4990824a6d5101e75d752763d9ac0` |
| 宿主权限模式 | `danger-full-access` | `read-only` |
| 启用切片 | `2.1, 2.2, 2.3, 2.8, 2.9, 4.1, 4.2, 3.6, 3.7, 4.9, 4.10` | 同左（四次运行一致，均含 `4.10`） |
| Blender | `4.2.23`，非 background，`bridgeBound=true` | 同左 |
| `doctor` | `kind=ok`，仅 1 次调用与 1 条 doctor 工具事件 | 同左 |
| 无模型请求 | `modelSteps=0`，`preStepRejected=1`，`preStepGuard=true`，`correctPreset=true` | 同左；另 `modelRequest=false`、`visibleWindow=false`、`keyringIsolated=true` |
| 释放与关闭 | 两个运行均 `releaseExpected=true`、`released=true`，`gateway.closed=true` | 宿主已停止（`stopped=true`、`loopback=true`、`ready=true`）；联合运行会话已释放（`released=true`），PTC 伴随运行未配置插件 release 钩子（`releaseExpected=false`、`released=null`）但仍由宿主停止并完成清理 |
| 工具事件 | 联合 30 条、PTC 14 条，角色/阶段/字节字段逐条核验 | 同左 |
| 场景摘要 | `c73w` `f1d84c56…e28254`，`b410w` `65fae63c…f96687` | `c73d` `d002fe9d…a8827`，`b410d` `ad66fef2…f378825` |

## 7.3 联合路径（`c73w` / `c73d`）

两端联合运行各有 30 条真实 `toolEvents`（覆盖 gateway、child-list、ready、doctor、attach-owner、attach-child、prepare-pair、boolean-add、observe-before、unauthorized、precheck、grant、write、observe-after、revoke、denied、delete-denied、recheck、bake、cutter-return、after-return、observe-frozen、cutter-observe、cleanup）与 16 份事件证据。核验器按摘要逐条重算每份事件 `sha256`（按原始字段顺序去掉 `sha256/evidence` 后计算），并从 `toolEvents` 的阶段边界重算事件 `callback`，从 `parentId/instanceId/hostTag/gateway.port` 重算主 actor、会话、实例与 Gateway 匿名标签；16/16 均匹配。

| 7.3 验收事实 | Web `c73w` | Desktop `c73d` |
| --- | --- | --- |
| 真实 main/sub actor 标签 | main `0b75f21550dc4c4b`，sub `6cdcb9d65f404967`（不同，且分别对应工具事件角色） | main `2285ff3400c44e25`，sub `905baa2746ef1d77` |
| 场景与授权前准备 | 独立摘要场景 `f1d84c56…`；切割体/目标各 6 面 8 顶点、`cutter_x=1.5`，cutter object rev 1，目标/切割体引用不同 | 独立摘要场景 `d002fe9d…`；同样 6 面 8 顶点与 `cutter_x=1.5` |
| live Boolean 保持可调 | `keep_live`、`difference`、`consume_cutter=false`、`consumed_cutter=null`；栈 1 项 `BOOLEAN/EXACT`；目标 rev 1→2，modifier rev 1，cutter rev 1 | 同左 |
| 越权与撤权拒绝 | 未授权 sub 移动 cutter 至 0.5 → `scope_required`；撤权后 sub 恢复至 1.5 → `scope_required`；sub 删除 `KernelTarget` → `scope_required`；原对象仍在 | 同左 |
| 授权与撤权命中 | main 向已附着 sub 授予 30 秒 `exclusive`（授权标签 `27ed4a35003b9987`）；撤销返回 `revoked` 恰含该授权，写入绑定同一授权 | 同左（授权标签 `bd34cdd75168dea6`） |
| sub 合法移动 cutter 与旧观察失效 | cutter X 1.5→0.5、rev 1→2；目标 evaluated 体积 6→2、右界 0.5→−0.5、几何摘要 `8446a0a7…`→`63b55d9a…`；旧观察内核摘要 `3dd246f7…`→`0f93fbf9…`，`revisionDelta` 仅 cutter 1→2，`changedDependencyIds` 仅 cutter | 同左 |
| 刷新与复测 | main 刷新观察；复测几何与修订不变（内核摘要 `0f93fbf9…`）；`recheckUnchanged=true` | 同左 |
| main 固化后冻结 | `persistence=bake`，目标 rev 2→3，新 baked mesh rev 1，modifier 删除；固化前后内核摘要均为 `0f93fbf9…`，栈空；随后 main 将 cutter 还原至 X 1.5（cutter rev 2→3）不改变目标既有摘要，目标修订为 {目标:3, baked mesh:1} 且不含 cutter 依赖 | 同左 |
| 保留 cutter | cutter 对象存在、base 观察 6 面 8 顶点、rev 3、摘要 `c3125c33…`；目标 evaluated 体积 2、右界 −0.5、几何摘要 `63b55d9a…` | 同左 |
| 版本汇总 | 目标 `1→2→3→3`；modifier `1→deleted`；cutter `1→2→3`；baked mesh `1` | 同左 |
| 收尾 | 子项 detach、主项 release，`ended/removed/closed/disposed/testProcessStopped=true` | 同左（宿主停止且清理完成） |

联合运行记录的四项关键摘要：几何前 `8446a0a7acb6edfa52d0c4b304b1c37224270bb835f1dd66e559b8d765b19229`，移动后与固化还原后 `63b55d9a07f90fa132e8b909c507f622bdb583087e4ba686633c55de99734096`；内核前 `3dd246f7195b0c7f62de1015496e3711d7c1e2a7333973f21ee224e3f0e0ba61`，移动/固化/还原冻结后 `0f93fbf9ddd1e1297189317d6113ce9b36d180e69d2261ef940083b375f206ef`；cutter 还原后 `c3125c339ff87da86e3baff78976c7ac1cb37eb8995f17394f95efe16d983a8b`。

## 4.10 PTC 调用面伴随运行（`b410w` / `b410d`）

两端 mode 410 运行各有 14 条真实 `toolEvents`（gateway、ready×4、doctor、attach-owner、PTC 启动 `blender_py` 与 6 次 `blender_op`），均只由真实 main 身份执行。核验器逐份解析 6 条回执样本并核对：

- 6 份回执依次为 `modeling_observe → modeling_bevel_add → modeling_bevel_set → modeling_observe → modeling_modifier_bake → modeling_observe`，`renderedSamples` 的 UTF-8 字节数与各回执 `renderedBytes` 完全一致，`valueBytes>0`，`receiptOk=true`、`receiptVersion=1`。
- 基础体 `PtcBevelBase` 为 6 面 8 顶点；面数序列 `[6, 54, 98, 98]`、六次全量 `[6, 54, 98, 98, 98, 98]`，最终观测与 base 回读均为 98 面。
- 摘要链：加 Bevel 后 `f7fe62b5…`；设置参数、观测、固化与固化后 base 回读均为 `5dd1c457…`；add 持久化 `keep_live`、bake 持久化 `bake`，固化后栈为空。
- 引用与修订：初始对象 rev 1 → 加 Bevel 后 rev 2 / modifier rev 1 → 调参后目标 rev 3 / modifier rev 2 → 固化后目标 rev 4 / 新 baked mesh rev 1；每份回执的观察引用与修订表均由核验器独立比对。

## 核验器的重算与拒绝口径

- **信封与端绑定：** 检查目标端、模式、运行标识、`passed=true`、空错误列表；Desktop 额外核对顶层与 `summary.result` 报告一致、Electron/Node/官方源码提交、独立 keyring、回环、已就绪/已停止、无可见窗口与无模型请求；Web 核对网关端口已关闭且不允许混入 Desktop 摘要壳。
- **共同报告：** 核对预置、六工具可见性、实时耦合、`hostTag`、`gatewayTag`（由 `hostTag|port|instanceId` 重算）、`sessionId=user-gui:<instance>`、Blender 4.2.23、非 background、桥绑定、扩展与场景 64 位十六进制摘要、`doctor.kind=ok` 且 `doctorCalls=1`、所有 checks 为真、释放/清理字段、可归属的工具事件。
- **工具事件与真实身份：** 逐条核对序号、阶段、工具、角色与 `agentMatch`、调用者原始会话标志、`hostTag`、`sourceTag`（main 必须等于 `tag(parentId)`，sub 必须不同且唯一）、字节计数、op 回执的 `renderedText` 字节数与解析结果；阶段序列必须与正式实现一致（mode 73 为 30 条含两个 cleanup，mode 410 为 14 条）；`ready` 事件数量必须等于 `readyStatusChecks`；三类拒绝阶段必须为 `scope_required`。
- **联合状态重算：** 从报告字段重算 `revisionDelta` 与 `changedDependencyIds`（仅 cutter 1→2）、`versions`、`digests`、`recovery`；核对 pair/boolean 栈与参数、固化前后摘要相等、栈清空、目标固化后修订不含 cutter 依赖、cutter 还原后仍存在且 base 面数正确、几何体积/边界/摘要变化符合 6→2 与 0.5→−0.5。
- **事件证据：** 核对 16 类事件顺序、序号、匿名身份、角色、`host/session/instance/gateway` 标签、`callback` 边界、证据文件名唯一性、`sha256` 重算（排除 `sha256/evidence` 后按原始字段顺序序列化）以及去除元数据后的载荷与报告字段逐项一致。
- **明确拒绝：** 缺证据文件（`missing-summary`）、证据根不存在（`evidence-root`）、运行列表重复或不是“一 mode 73 + 一 mode 410”（`run-list`/`run-mode-set`）、串用端（`summary-target`/`report-target`）、改动摘要（`summary-passed`、`checks`、`event-hash`、`event-payload`、`event-actor`、`event-callback`、`revision-delta`、`stale-digest`、`bake-digest`、`frozen-digest`、`frozen-revisions`、`cutter-shape`、`doctor-once`、`doctor-kind`、`no-inference`、`pre-step`、`released`、`scene`、`blender-version`、`ptc410-*` 等）或跨运行包/扩展/宿主/权限/切片/端口不一致（`cross-*`）均以非零退出 3 拒绝。核验器不含任何“无条件通过”或硬编码成功分支。

## 合成回归与联合实测的边界

`tests/integration/js/modeling/real-multiagent-product.test.ts` 在 `temp/test-artifacts` 下构造**明确合成**的摘要夹具，只用于回归核验器的拒绝逻辑：缺证据、错端、包/扩展/模式不一致、伪造或重排事件哈希、actor/角色/授权/撤权改动（含重新封装事件哈希）、依赖过期与修订停滞、固化摘要/栈/冻结破坏、cutter 丢失/版本错误、doctor/推理/释放/场景/版本/身份违规、4.10 回执/面数/摘要/持久化篡改，以及 CLI 退出码。运行 `node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/real-multiagent-product.test.ts` 应退出 0（12 项通过）。**合成夹具通过只说明核验器算术与拒绝路径工作，不能作为 Web 或 Desktop 联合实测，也不得替代上面的原始证据命令。**

## 限制与未验证

- 未做可见 UI 验收（`uiVerified=false`，Desktop `visibleWindow=false`，未打开界面或截图）；未做独立模型回放或模型自主委派（`modelSteps=0`、`modelRequest=false`），只核验正式实现的原生身份上下文驱动路径。
- 只核验保留的四份脱敏摘要及其中可重算字段；原始宿主日志、原始用户历史和密钥不在仓库与本指南中，核验器不能脱离保留字节重新认证外部来源，也不能重新运行真实 Blender。这四个源哈希锁定本次证据；若重新实测，必须使用新运行标识与新目录，并重新执行两条命令、更新本指南中的哈希与事实。
- 未覆盖其他 DSH/Blender 版本、其他任务、后续迁移波次或 7.8 知识正文。
