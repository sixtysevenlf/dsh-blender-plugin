# 独立宿主探针

关联[基线](baseline.md)与[任务 1.3、1.4](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)。仅在新的测试 profile 和空白工程运行。探针不读取日常会话或私有场景，不发起付费推理，不复用已有 Gateway，不启动或修改日常 Desktop。

## 先行验收条件

目标端分别为 `web` 与 `desktop`。没有证据时执行 `node scripts/modeling-probes/host-surface-probe.mjs --verify web absent` 及 `node scripts/modeling-probes/multi-agent-probe.mjs --verify web absent`，再对 Desktop 重复。预期退出 3 并注明证据不足。起点未实现，首条命令退出 1，缺少入口。

1. 真实安装包中的预设、工具注册、Skill 目录列出和会话中的实际模型读回分别取证。仅注册、文件存在或手工读取均不得作为模型调用。Web 只读面板须得到真实授权查询结果。Desktop 须实测原生面板、宿主支持的受控本地页或有证据的不可用结论；尚无入口证据时保持未决。
2. 多 Agent 证据必须来自同一端同一真实实验，包含主、子身份及授权、前后资源求值变化、被拒动作和场景未被越权修改的证据。只用模拟传输或独立后台几何测试不能通过。
3. 两端不得互相代替。只有明确取得开发者的真实内容确认，才能更新相关内容任务的验收状态。探针不自动勾选 OpenSpec。
