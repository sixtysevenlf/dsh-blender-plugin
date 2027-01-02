# 真实回放持久证据包 v1

> 决策门与六份脱敏输入均已冻结。用户已授权按现有额度执行两端正式回放。此前一对试验均达到步数上限，不计入正式样本。以下目录中的封存清单决定实际进度，未封存的结果不得计为通过。

本目录按[任务 9.3](../../../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md) 的 Scope 预留为版本化持久证据包根目录，后续 9.4、9.5、9.6 分别在此持久化基线、候选与报告。原始私有会话只可留在受控本地；进入版本化证据的只能是脱敏逐任务表、评分记录、SHA-256 清单与生成版本，不得含凭据、用户私密原文或未授权模型项目内容。

## 当前文件

| 文件 | 作用 | 状态 |
| --- | --- | --- |
| [回放协议](../../replay-protocol.md) | 9.3 门槛、独立盲评与来源核验 | 已批准 |
| [决策门](../../../../tests/fixtures/modeling/replay-decision-gate.json) | 版本化门与内容哈希 | `approved`，`frozen: true` |
| [回放集](../../../../tests/fixtures/modeling/replay-tasks.json) | 保存 1.0.1 原件与初始征集快照。按[协议第 2.7 节](../../replay-protocol.md)派生 1.0.2 | 当前只用 MiniMax DeepSeek-Flash，两端各 6 题，执行前核对派生摘要和宿主 |
| [聚合脚本](../../../../scripts/modeling-replay-summary.mjs) | 只读封存输入、逐端三态聚合 | 仅工具，不生成正式证据 |

## 后续持久化约定（尚未创建）

- `baseline/**`：9.4 的脱敏逐任务表、原始评分、SHA-256 清单、模型／宿主／插件版本与脚本版本，须与受控原始记录哈希一致。
- `candidate/**`：9.5 按同一冻结任务集、环境合同与已批准决策门封存的候选结果，不得改样本或门。
- `report/**`：9.6 的逐端结论、真实合格评者盲评记录、分歧裁决、覆盖率、统计口径与全部负面发现。
- `release-manifest.json`：9.12 汇总证据链与版本清单，须引用已批准决策门版本／内容哈希及报告哈希。

在上述文件由真实运行产生并通过封存清单校验前，不得创建占位评分、虚构任务、伪造批准／评者，或把 OS 临时目录中的合成单测记录复制进本目录。聚合脚本的合成测试输出固定标记 `formal_evidence: false`，仅用于隔离单测。

## 复核入口

- 协议与阈值见 [replay-protocol.md](../../replay-protocol.md)
- 已批准的门见 [replay-decision-gate.json](../../../../tests/fixtures/modeling/replay-decision-gate.json)
- 已冻结任务见 [replay-tasks.json](../../../../tests/fixtures/modeling/replay-tasks.json)
- 本地源索引（gitignored，不提交、不外发）：`local-workspace/replay-candidates/source-index.json`
- 封存聚合工具：[modeling-replay-summary.mjs](../../../../scripts/modeling-replay-summary.mjs)
- 9.3 任务与验证：[tasks.md](../../../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)
