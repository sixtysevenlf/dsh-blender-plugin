# 建模工作流重构验收记录

2026-12-30 · [主变更](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md) · 任务 9.12 · **未达到正式交付条件**

本记录区分插件自动检查、受控 SDK、官方宿主进程、可见客户端及独立真人评审。当前维持显式试用，未切换默认推荐入口，未退役旧名，未发布。产品源码及其证据索引见[本次本地测量快照](../../tests/fixtures/modeling/refactor-release-evidence.json)。该快照仅记录已运行的检查及缺口，不能用于签发发布批准。

## 版本和测试条件

| 对象 | 本轮核对结果 |
| --- | --- |
| 合流起点 | `82c661841efa67c792d890653ed68a475ad9fb60` |
| 双端安装用包 | `dsh-blender-plugin` 3.1.0-alpha.3，基于 `aead25c6c4f541e1ccf2e19a0c02b28735e431f0`，SHA-256 `74aa2c3ffdb3ef0ec7a328825f2a0abb338b8101ca81b0fe765d25403fa8a934` |
| 门禁受测版本 | `aead25c6c4f541e1ccf2e19a0c02b28735e431f0`。完整离线安装包与实际 `npm pack --dry-run` 所列 1,946 项逐文件相符，SHA-512 与 npm 预检一致 |
| Bridge | 由 `npm run build:extension` 重建，`npm run check:extension` 校验。2.2.0，协议 13，96 个归档项，SHA-256 `6f928874c24e18ba487b524edfa2cd6b29a63b2811f50d124363d49cd9a7009f`，重建后与跟踪文件相同 |
| 环境 | Windows x64，Node 24.22.3，Python 3.13.12，Blender 4.2.23 LTS `d0cbe84903e8`，两个 DSH 目标均为 `0.4.0-alpha.2` |

## 各目标实际执行范围

| 项目 | DSH Web | DSH Desktop |
| --- | --- | --- |
| 官方宿主 | 签名发行包内的 Web CLI，独立 profile，回环服务 | 同一签名发行包，官方源码 `22f5e5ba` 的 `DesktopHostProcess`，无可见窗口 |
| 安装与预设 | 以 bundle 加载同一离线包，新建主会话，成功选择 `blender-modeling` | 以 bundle 加载同一离线包，新建主会话，成功选择 `blender-modeling` |
| 原生知识 | 经 `run_code` 调用 `skill` 取入口，三次 `read` 取分册，正文及安装根一致 | 同样核对四次调用，分册摘要与本端安装包逐份一致 |
| 主从任务 | 7 次 `blender_op`，主会话建卡与指派，子会话写进度，越权申请和缺证完成均拒绝 | 本端独立核对同一序列及两类拒绝。子实例释放，委派关系关闭 |
| 默认配置对照 | 新配置移除试用计划，`blender-all` 可选，六个工具，建模动作 0/62 | 新配置同样显示 `plan=off` 和 `skill=compat`，六工具保留，建模动作 0/62 |
| 可见界面 | 本轮未确认可见侧栏、断开和恢复。旧版有单独的 Web 页面观察 | 未完成隔离登录后的可见侧栏全程操作。后台结果不提供客户端截图 |
| 独立回放与盲评 | 未有成套封存与合格人评 | 未有成套封存与合格人评 |

本轮原生主从会话均为本地测试程序通过宿主调用工具。模型步骤均为 0。原生读取覆盖[投影与尺度](../../skills/blender-modeling/references/foundation/projection-and-scale.md)、[任务证据](../../skills/blender-modeling/references/methods/modeling-task-hygiene.md)和[几何节点配方](../../skills/blender-modeling/references/recipes/procedural-gn-iteration.md)。入口按本端策略投影后，内容 SHA-256 为 `f84c568714a2bce3f11c386a308f7714e9fa467a13c3a4d8e3d4bd2072b21180`。软件读取通过不能替代开发者对正文的内容验收。

首次 Web 临时补丁装配未生成回执。此次采用官方 profile 的 bundle 安装方式重新验证。关闭试用的对照使用新的独立配置，未改动日常安装、未测试日常项目原地回滚。以往主从直连同一真实 Blender 的记录见[联合探针](multiagent-guide.md)，与本轮同包后台宿主测试分开计算。正式压缩实验仍沿用[原封存状态](tasks-guide.md)。

## 受控 SDK 与原生几何

以下项目使用已安装包、每端独立的 SDK 配置、回环 Gateway、受控会话与真实 Blender 工厂进程。只读投影使用内存 RPC。这里不合并官方宿主的原生身份记录，不能据此宣称一次完整的客户端到 Blender 联合验收。

| 能力 | Web 配置 | Desktop 配置 | 观察 |
| --- | ---: | ---: | --- |
| 内核与持久性 | 3 次发现、7 次场景操作 | 3 次发现、7 次场景操作 | 方块基础 6 面，倒角后 54 面，固化后 54 面且栈为空 |
| 几何节点 | 36 次调用 | 36 次调用 | 每端 35 次进入 Blender。两个对象的顶点数依次为 12/12、18/12、18/6、12/4。四类拒绝后均复测双方 |
| 账本和证据 | 34 次公开调用、6 次只读快照 | 34 次公开调用、6 次只读快照 | 每端 13 个连续事件。父子完成、过期、重开补证、重新完成，资源丢失后不可用。四次拒绝无半写 |
| 用户指南 | 25 次调用 | 25 次调用 | 每端 23 次进入 Blender，得到 20 顶点、12 面、24 三角形。质量 `degraded`、交付 `blocked` |

所有 50 个建模工厂夹具都通过退出码、原生构建和完成回执检查。其中 [4.6 混合网格](../../tests/integration/blender/modeling/observe_evaluated.py)将根实体和未展开实例各计一次。[7.5 恢复夹具](../../tests/integration/blender/modeling/failure_taint.py)实跑 11 个场景，包含重开后同名检查点分属不同任务、拒绝未核实的补偿和过期证据。现有宿主仍未提供正式的待恢复事件和恢复凭据全链路。

## 质量门与仍然阻断的项目

- **评估和取图。** [校准记录](calibration-report.md)列出 87 条合成控制读数和计数修正前后的误差。预算规则仍为 `evaluation-rules` v1，五项待校准值保持为空。取图已覆盖跨会话和附件保存失败后的去重，但实际捕获帧与受管资源修订还缺生产绑定。高风险决定来源在两端均不可用，保持阻断。
- **算子与知识。** [迁移台账](operator-retirement-ledger.md)记录 218 条实测。204 条完成所测调用，10 条拒绝或失败，4 条不支持或环境不可用，保留负面证据。22 项待裁决的完整名单和差异见[逐项迁移说明](operator-migration.md)。现有批准、退役和延期均为 0。车辆配方仍存在自动固化路径。正式 GN 操作尚缺断线、删普通节点。知识目录仍为 17 篇，未批准扩充或代签正文。
- **冻结评审。** [决策门](../../tests/fixtures/modeling/replay-decision-gate.json)版本 `1.0.0-proposed`，批准引用 `ask_9d5e2e67381583f2ca762dff`，内容 SHA-256 `c5afd5e7c5a25a0f5456a1a8141ea80caa48364249a16fe14f61eb454cb5735f`。已冻结的[回放集](../../tests/fixtures/modeling/replay-tasks.json)为 1.0.1。回放统计现已拒绝明示身份标签、代填裁决及混用正式与合成输入，效率判断要求三项均不退化且至少一项改善到门槛。自动化只验证汇总逻辑。
- **正式发布。** 两端均无完整的六题配对、原始记录、独立盲评和必要的分歧裁决。未执行历史模型推理，未将合成单测归入[正式证据目录](replay-evidence/v1/README.md)。没有逐题真实评分，无法给出正式分端胜负，也没有可据以生成最终发布清单的完整证据。9.11 和 9.12 保持未完成。

## 本地检查

`npm run gate` 在独立 Windows 工作树完成 28 项，失败和阻断均为 0，含安装冒烟。补充执行 `npm run typecheck`、`npm run build`、`npm run build:extension`、`npm run check:extension`、`npm run format:check`、`npm run check:python-imports`、`npm run check:python-static`、`npm run test:unit`、`npm run test:integration`、`npm run test:contract`、`npm run test:python` 和 `npm pack --dry-run`，逐条退出码均为 0，未改跟踪文件。

| 检查 | 通过 | 跳过及限制 |
| --- | ---: | --- |
| JS 单元 | 2,818 | 2 条仅适用 macOS 的路径测试 |
| JS 集成 | 854 | 无 |
| JS 契约 | 654 | 无 |
| Python 契约 | 5 | 无 |
| Python | 1,857 | 2 条要求独立 ONNX Runtime 1.30 验证解释器的既有用例 |
| 扩展单元 | 312 | 按扩展分层选取，与 Python 层有重合 |

首次门禁在内部计划代号检查停止。台账的四条样本说明与一处合成盲标签包含六个同形词。后续改成描述性文字，重新核对保存的实测输入输出、审计指纹和负面条件。门禁、基线、真实回放条件均未修改。首个精简验证包缺少两个 Windows 构建项。完整包补齐辅助程序和构建信息，原有 1,944 个文件内容相同。未通过时的测量保留，未用退出码替代实际结果。

[主清单](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)的技术标记与正式交付资格分开核对。缺少的外部资料和正式接线见上述各节。
