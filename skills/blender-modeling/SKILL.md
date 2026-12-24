---
name: blender-modeling
description: 用 Blender 按文字、尺寸或参考图构建可编辑模型，处理硬表面、有机造型、可调修改器与几何节点，复核主形、装配、材质、镜头和导出。需要比对旧工程、查穿插或独立验收时也使用。
license: MIT（上游与许可见 NOTICE.md）
---

# Blender 建模流程

**Alpha 3 知识路由 · R54 移植版**。分支插件基线为 v3.1.0-alpha.2。实际工具与参数以本次运行的目录为准。

## 开始一项工作

先自建一棵以成果为节点的任务树，记录目标、已知约束、未知量和验收办法。小修可以只有一张卡。改已有工程先核实实例、归属、未保存改动和写入范围，保留原件。任务账本未接通时在当前工作记录里维护，别假定能跨会话恢复。见[建卡与重开](references/recipes/task-init-and-review.md)。

从宿主原生 Skill 返回的资源根目录显式读取下表所需文件。基础知识解释现象，判断方法帮助选路，任务配方给出做法和复核点。一次可以组合多篇。自动预载不可用就主动读，缺文档时说明影响。不要一次加载全库。

| 当前要解决的问题 | 按需读取 |
| --- | --- |
| 硬壳、开孔、倒角反光 | [硬表面基础](references/foundation/hard-surface-and-shading.md) → [布尔与高光诊断](references/methods/hard-surface-judgement.md) → [可调外壳实例](references/recipes/hard-surface-live-iteration.md) |
| 软包、有机体、参数阵列 | [有机与程序化基础](references/foundation/organic-soft-procedural.md) → [几何节点](references/methods/procedural-geometry-nodes.md) |
| 拓扑异常、预算、例外 | [按用途判断](references/methods/topology-intent-and-exceptions.md) |
| 参考图还原、指定实物或车辆 | [先做主形](references/recipes/reference-reconstruction.md) → [同机位首检](references/methods/primary-form.md) → [按品类选路](references/methods/part-selection.md) |
| 支承、薄壁、装配间隙 | [接触与落座](references/methods/contact-and-support.md) → [整机复核](references/recipes/assembly-inspection.md) |
| 复查已有模型、交付 | [独立检查](references/recipes/independent-review.md) · [证据与交付](references/methods/modeling-task-hygiene.md) |
| 其它任务、脚本和分册定位 | [完整阅读地图](references/foundation/README.md) |

## 动手与交接

先用 `blender_op(op="catalog")` 确认能力和执行条件。优先使用能表达目标的算子。确需局部 Python 再用 `blender_py`，长作业走 `blender_run`。拓扑改动前保留可恢复检查点，暂停或冲突时停止写入。详见[通道选择](references/methods/session-and-tools.md)。

改完关键造型，倾向在同一个 `run_code` 中用 `blender_see` 看结果。数值已能回答问题时不要求逐步截图。区分基础数据与完整求值结果，按“观察了什么、覆盖到哪里、结论与缺口、下一步”反馈。`degraded` 保留缺口，不能记为通过。只交付实际生成并复核过的成果。
