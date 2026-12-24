---
name: blender-modeling
description: 用 Blender 从文字、尺寸或参考图构建可编辑模型，诊断硬表面夹点、软硬交界、曲面接缝、装配干涉与程序化阵列，复核已有工程和交付物。适合在设计、改形或检查时按当前问题选读。
license: MIT
---

# Blender 建模流程

先确定交付用途和不可改变的条件，自建一棵以成果为节点的任务树。小修只需一张卡。已有工程先确认目标实例、未保存的改动、可写范围和回退点。只读委托保持只读。

## 眼前要解决什么

在 Web 或 Desktop 中，用宿主原生 Skill 提供的资源根目录主动读取相对文件。基础知识解释现象，判断方法区分原因，配方给出一次完整试验。可同时选几篇，已读内容按需复用。预载不可用时继续主动读。缺少资源时说明影响，不假定已读。

| 问题 | 建议阅读顺序 |
| --- | --- |
| 建卡或返工 | [任务卡示例](references/recipes/task-init-and-review.md) → [证据与重开](references/methods/modeling-task-hygiene.md) |
| 开孔后高光扭曲 | [刚性形体与着色](references/foundation/hard-surface-and-shading.md) → [布尔与夹点诊断](references/methods/hard-surface-judgement.md) → [可调外壳](references/recipes/hard-surface-live-iteration.md) |
| 照片与灰模对不上 | [投影与尺度](references/foundation/projection-and-scale.md) → [同机位对照](references/methods/registration.md) → [还原示例](references/recipes/reference-reconstruction.md) |
| 曲面接缝或开口 | [截面、共边与厚度](references/methods/surface-sections.md) → [接合与贯通](references/methods/contact-and-support.md) |
| 软硬混合或需要形变 | [有机、软表面与重复结构](references/foundation/organic-soft-procedural.md) → [刚性边缘](references/foundation/hard-surface-and-shading.md) → [分区判断](references/methods/topology-intent-and-exceptions.md) |
| 数量或间距可调 | [几何节点方法](references/methods/procedural-geometry-nodes.md) → [边界值试验](references/recipes/procedural-gn-iteration.md) |
| 接触和运动间隙 | [分区测量](references/methods/contact-and-support.md) → [混合装配实例](references/recipes/mixed-assembly.md) |
| 旧工程或交付复核 | [拓扑、预算与例外](references/methods/topology-intent-and-exceptions.md) → [独立验收](references/recipes/independent-review.md) |

[按知识类型查找](references/foundation/README.md)

## 执行与反馈

以 `blender_op(op="catalog")` 和本次会话的帮助为准，先确认输入、读写权限、执行条件及是否保留可调结构。优先组合已提供的能力。明确缺口且拥有相应授权时，才用 `blender_py` 局部补充。批处理与长作业走 `blender_run`，核对终态和实际产物。遇暂停、冲突或未确认的场景变化先停写。

关键改形后，倾向在同一 `run_code` 里用 `blender_see` 看结果。尺寸问题可直接复测，无需逐步截图。交接时说清当前成果、观察事实、覆盖与遗漏、结论和下一步。检查不足保留 `degraded`，不以一张图或一次调用成功代替验收。
