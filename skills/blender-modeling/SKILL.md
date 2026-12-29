---
name: blender-modeling
description: 用 Blender 从文字、尺寸或参考图构建可编辑模型，诊断硬表面夹点、软硬交界、曲面接缝、装配干涉与程序化阵列，复核已有工程和交付物。适合在设计、改形或检查时按当前问题选读。
license: MIT
---

# Blender 建模流程

先确定用途、交付格式和不可改变的条件。已有工程先确认目标实例、未保存的改动、可写范围和回退点。只读委托保持只读。已有任务树时先核对当前成果和验收版本。

<!-- guidance:start -->
收到需求先自建建模任务树。把成果、限制和验收证据写进节点，小修一张卡即可。用当前端的原生 Skill 主动读取下方相关分册。改动可编辑模型后，倾向在同一个 `run_code` 里用 `blender_see` 对照关键结果。孔宽、间距等问题也可以直接用数值回读。按任务选择证据，无需逐步截图或逐卡审批。

同时要求可编辑工程和固化交付件时，保留可编辑母版，只在副本上固化。分别复核母版的可调性和交付件的几何、尺寸与格式。
<!-- guidance:end -->

## 眼前要解决什么

在 Web 或 Desktop 中，用宿主原生 Skill 提供的资源根目录主动读取相对文件。基础知识解释现象，判断方法区分原因，配方给出一次完整试验。可同时选几篇，已读内容按需复用。预载不可用时继续主动读。缺少资源时说明影响，不假定已读。

| 问题 | 建议阅读顺序 |
| --- | --- |
| 放大后轮廓有折线 | [轮廓采样](references/foundation/hard-surface-and-shading.md) → [单变量比较](references/methods/hard-surface-judgement.md) |
| 改形后复查旧例外 | [例外依据](references/methods/topology-intent-and-exceptions.md) → [五类高风险](references/rules/high-risk-v1.md) → [依赖和证据](references/methods/modeling-task-hygiene.md) → [重开示例](references/recipes/task-init-and-review.md) |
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

外观问题可用 `blender_see` 比较关键角度，尺寸问题可直接复测。交接时给出当前成果和文件位置，对照验收要求逐项列出观察事实、覆盖与遗漏、结论和下一步。检查不足保留 `degraded`，不以一张图或一次调用成功代替验收。
