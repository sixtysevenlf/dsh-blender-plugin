# 建模知识目录

从[建模入口](../../SKILL.md)按问题选读，或在下面按知识类型定位。每篇头部的 `applies_to` 写明适用情况，`not_for` 列出使用边界。无需从头读到尾。

## 基础知识 · 先解释看见的现象

- [硬表面与着色](hard-surface-and-shading.md) · 用同一圆弧的三组采样区分轮廓折线、几何转折与反射异常。
- [有机、软表面与程序化结构](organic-soft-procedural.md) · 从形态、受力和可变参数选择表达方式。
- [投影与尺度](projection-and-scale.md) · 确定一张图可以约束什么，以及误差如何随深度改变。

## 判断方法 · 找能区分两种解释的检查

- [硬表面诊断](../methods/hard-surface-judgement.md) · 找到布尔、倒角、细分或着色中最早出现问题的环节。
- [截面、共边与厚度](../methods/surface-sections.md) · 选择放样、扫掠或补片，处理收尖、扭转、反折与曲面接缝。
- [参考图配准](../methods/registration.md) · 分开拟合点和检查点，决定何时调相机、何时改模型。
- [接触与支承](../methods/contact-and-support.md) · 测量有限支承、多个接头、贯通口和运动间隙。
- [拓扑、预算与例外](../methods/topology-intent-and-exceptions.md) · 依据实际用途解释开放边、局部加密与交付风险。
- [几何节点](../methods/procedural-geometry-nodes.md) · 确认场的求值域、实例所有权、接口和失效范围。
- [任务与证据](../methods/modeling-task-hygiene.md) · 确认谁能提交、何时重查、怎样从部分失败中恢复。
- [高风险缺陷分类](../rules/high-risk-v1.md) · 按明确用途与可观察求值证据识别五类高风险缺陷、反例与降级边界。

## 任务配方 · 组合可用能力

- [建卡与重开](../recipes/task-init-and-review.md) · 规格变化、依赖变化和重新交接。
- [可调硬壳](../recipes/hard-surface-live-iteration.md) · 从基体到开孔、复核与按需固化。
- [单图还原](../recipes/reference-reconstruction.md) · 用一个口沿定位侧壁偏差。
- [参数阵列](../recipes/procedural-gn-iteration.md) · 在两个对象上验证合法、越界和回退状态。
- [混合装配](../recipes/mixed-assembly.md) · 把承重体、曲面件、软包和转动件组合起来。
- [独立复核](../recipes/independent-review.md) · 区分展示与实体交付，记录覆盖和阻塞。
