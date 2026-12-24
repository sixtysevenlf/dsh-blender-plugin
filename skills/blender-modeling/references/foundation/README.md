# 按当前问题选读

从[建模入口](../../SKILL.md)进入。这里是目录，只读相关条目。基础解释形体现象，方法支持判断，配方串起一次可复核的工作。下列链接相对本页。若工具只接受文件路径，从 Skill 资源根目录定位 `references/`，锚点只用于文内查找。

## 理解形体 · 基础

- [硬表面的轮廓、转折和着色](../foundation/hard-surface-and-shading.md)
- [有机形、软表面和程序化结构](../foundation/organic-soft-procedural.md)

## 开工与交接 · 方法

- [会话、算子和后台作业的选择](../methods/session-and-tools.md)
- [任务证据、协作与恢复](../methods/modeling-task-hygiene.md)
- [协作装配与同题对照](../methods/team-and-comparison.md)
- [后台上下文和数据 API](../methods/headless-context.md)

## 造型、修改器和求值 · 方法

- [沿高光找出布尔和细分的根因](../methods/hard-surface-judgement.md)
- [按用途审查拓扑与待确认例外](../methods/topology-intent-and-exceptions.md)
- [从一个可测单元构建 Geometry Nodes](../methods/procedural-geometry-nodes.md)
- [按构造与品类拆件](../methods/part-selection.md)
- [实物起形、负空间和厚度](../methods/physical-form.md)
- [轴向、拼缝、收尖和逐壳法线](../methods/mesh-diagnostics.md)
- [Blender 网格 API 备查](../methods/mesh-api.md)

## 从图像到检查证据 · 方法

- [透视、取点平面和尺寸误差](../methods/photo-scale.md)
- [三视图标定与独立复算](../methods/multiview-calibration.md)
- [关键点复投影和局部修形](../methods/landmark-checks.md)
- [等比画布、照片叠图与分件证据](../methods/registration.md)
- [主形首检与独立复查](../methods/primary-form.md)
- [灰模可读性、侧壁与口沿](../methods/clay-and-profile.md)
- [用图像、帧序列与渲染通道定位偏差](../methods/vision-feedback.md)

## 曲面、装配和验收 · 方法

- [放样、扫掠、补片与求值](../methods/surface-tools.md)
- [变化截面与多片共边](../methods/surface-sections.md)
- [凹腔、贯穿口和通路](../methods/surface-openings.md)
- [求值尺寸、截面和拓扑分岛](../methods/evaluated-parts.md)
- [分区测线、倾斜落座与有限支承](../methods/contact-and-support.md)
- [整机可见性、重复单元与异形薄壳](../methods/assembled-visibility.md)
- [求值网格、首命中和相机边界](../methods/view-probes.md)
- [检查回执、跳过项与测量边界](../methods/audit-coverage.md)

## 镜头与动画 · 方法

- [取景范围、动画与分解视图复查](../methods/render-framing.md)
- [动画数据的版本差异与回读](../methods/animation-api.md)

## 建模与参考图还原 · 配方

- [建卡、拆分和复查一项建模工作](../recipes/task-init-and-review.md)
- [工作示例 · 带开口的可调外壳](../recipes/hard-surface-live-iteration.md)
- [从原片到可编辑灰模](../recipes/reference-reconstruction.md)
- [白模、多视图参考包与轮廓反推](../recipes/white-model-and-fit.md)
- [回转灯罩与三扇柜门](../recipes/product-examples.md)
- [还原度、成品质量与返工顺序](../recipes/fidelity-review.md)

## 车辆专用 · 配方

- [从轴位到车壳和窗洞](../recipes/vehicle-body.md)
- [车身特征线、胎肩与轮口](../recipes/vehicle-sections.md)
- [整车接口、遮挡与轮内虚接](../recipes/vehicle-interfaces.md)
- [指定车型独立复核](../recipes/vehicle-review.md)

## 检查、出图与交付 · 配方

- [从底座到末件的接合与圆管鞍口](../recipes/assembly-inspection.md)
- [独立复核与交付回执](../recipes/independent-review.md)
- [装配清单、交付和缺陷复测](../recipes/assembly-delivery.md)
- [静态场景与摄影](../recipes/scene-photography.md)
- [长作业、渲染排期和序列检查](../recipes/render-jobs.md)

## 有实测输入时再用脚本

| 现象 | 入口 | 能力边界 |
| --- | --- | --- |
| 比例、标尺或标定冲突 | [三视图校准](../multiview_calib.py) · [证据检查](../shape-check.mjs) | 分别用 Python 标准库、Node.js 运行。只复算提供的数据 |
| 开口、灰模和投影走势 | [局部轮廓](../shape_bands.py) · [灰模边界](../clay_edges.py) · [侧壁剖面](../side_profile.py) | 分清机位、遮挡和输入坐标，保留缺测 |
| 局部穿出或接头松脱 | [整件](../object_fit.py) · [连通](../joint_gaps.py) · [有限平面](../plane_seat.py) | 使用含 R54 依赖的 Blender 运行时，先在副本检查 |
| 多点接合、管件侧接 | [测线](../contact_lines.py) · [鞍口](../saddle_joint.py) | 抽测有覆盖边界，几何构造例子只在独立场景运行 |
