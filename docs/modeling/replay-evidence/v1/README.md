# 真实回放持久证据包 v1（占位）

> **状态：尚无正式证据。** 当前目录只有本说明。[9.3 决策门与协议](../../replay-protocol.md)已由用户于 2026-12-28 批准并冻结；正式回放集仍保持空集并标记 `pending_privacy_authorization`；6 项脱敏候选仍为 `pending_candidate_review`，未冻结、不可运行。用户授权先运行一对试验（pilot），其记录不属于 9.4／9.5 正式封存；尚未产生已冻结样本、评分、报告或版本胜出。

本目录按[任务 9.3](../../../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md) 的 Scope 预留为版本化持久证据包根目录，后续 9.4、9.5、9.6 分别在此持久化基线、候选与报告。原始私有会话只可留在受控本地；进入版本化证据的只能是脱敏逐任务表、评分记录、SHA-256 清单与生成版本，不得含凭据、用户私密原文或未授权模型项目内容。

## 当前文件

| 文件 | 作用 | 状态 |
| --- | --- | --- |
| [回放协议与待批准门](../../replay-protocol.md) | 9.3 协议、拟定门槛、盲评流程与批准要求 | 未批准提案 |
| [待批准决策门](../../../../tests/fixtures/modeling/replay-decision-gate.json) | 版本化决策门提案与内容哈希 | `proposed_unapproved`，无真实批准 |
| [回放集与 pending 候选](../../../../tests/fixtures/modeling/replay-tasks.json) | 正式回放集夹具与本地脱敏候选 | `pending_privacy_authorization`，`tasks: []`；候选 `pending_candidate_review`、`frozen: false`、`runnable: false` |
| [聚合脚本](../../../../scripts/modeling-replay-summary.mjs) | 只读封存输入、逐端三态聚合 | 仅工具，不生成正式证据 |

## 后续持久化约定（尚未创建）

- `baseline/**`：9.4 的脱敏逐任务表、原始评分、SHA-256 清单、模型／宿主／插件版本与脚本版本，须与受控原始记录哈希一致。
- `candidate/**`：9.5 按同一冻结任务集、环境合同与已批准决策门封存的候选结果，不得改样本或门。
- `report/**`：9.6 的逐端结论、真实合格评者盲评记录、分歧裁决、覆盖率、统计口径与全部负面发现。
- `release-manifest.json`：9.12 汇总证据链与版本清单，须引用已批准决策门版本／内容哈希及报告哈希。

在上述文件由真实运行产生并通过封存清单校验前，不得创建占位评分、虚构任务、伪造批准／评者，或把 OS 临时目录中的合成单测记录复制进本目录。聚合脚本的合成测试输出固定标记 `formal_evidence: false`，仅用于隔离单测。

## 复核入口

- 协议、拟定阈值与待批准事项：[replay-protocol.md](../../replay-protocol.md)
- 待批准决策门：[replay-decision-gate.json](../../../../tests/fixtures/modeling/replay-decision-gate.json)
- 回放集与 pending 候选：[replay-tasks.json](../../../../tests/fixtures/modeling/replay-tasks.json)
- 本地源索引（gitignored，不提交、不外发）：`local-workspace/replay-candidates/source-index.json`
- 封存聚合工具：[modeling-replay-summary.mjs](../../../../scripts/modeling-replay-summary.mjs)
- 9.3 任务与验证：[tasks.md](../../../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)
