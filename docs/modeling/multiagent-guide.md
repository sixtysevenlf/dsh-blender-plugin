# 多 Agent 真实联合验收指南

关联[主变更任务 7.3](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)、[早期宿主探针](early-host-probes.md)与[原生直属 Agent 联合授权实测](native-delegation.md)。验收核验器见[multi-agent-product.mjs](../../scripts/modeling-probes/multi-agent-product.mjs)，拒绝逻辑的合成回归见[real-multiagent-product.test.ts](../../tests/integration/js/modeling/real-multiagent-product.test.ts)。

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
