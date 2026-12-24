---
id: vision-feedback
kind: method
title: "用图像、帧序列与渲染通道定位偏差"
applies_to: "同机位静帧、动画抽查、轮廓反推与多通道复核"
not_for: "未匹配机位的精度打分，或把未配置的视觉能力当成已启用"
stability: draft
tags: ["vision","camera","animation"]
source: "R54 · SKILL 77–82, SKILL 141–154, SKILL 164–177"
---

# 用图像、帧序列与渲染通道定位偏差

先确认要观察哪一个差异。能由几何读数直接回答的问题可直接复测。图像分割失败时保留失败原因，切换分件色、剖面或独立测点。

先写清主体轮廓、主要比例、可见的结构关系和动作目标。白模阶段保存正面与斜侧面，核对最大的偏差。细化后用相同机位复查，记录观察、改动和复查结果。一次只改变需要验证的因素。

- **静帧**。先查 `vision_status`，`vision_analyze` 看曝光和边缘。`vision_compare` 的 `ref` 和 `candidate` 要像素宽高完全一致，检查早于 ROI 与 `align`。不同尺寸先做等比检查副本，保留原始画布。核对业务 `ok` 和实际掩膜。白底白模或透明件分割失效时用分件图和独立测点，勿用高 IoU 证明还原。
- **连续帧**。`vision_track` 的 frames 传有序图片路径。GUI 播放时用 `blender_see(mode="sequence", viewpoint="viewport", aspect="4:3", max_size=640, seconds=1, fps=4)` 观察画面变化。采样本身不推进时间线。要逐帧测量，用 `animation_report` 指定 objects、frame_start、frame_end 和 frame_step，单次不超过 240 个采样。按需给 bone_chains、contact_bones、intersection_objects。检查走过的距离、接触滑移、相交帧和采样后帧位恢复。无骨架时标明只评估了对象运动。
- **渲染与回读**。`blender_run(action="submit", kind="render", file="…", frames=[1,2], engine="CYCLES", passes=["beauty","depth","normal","object_index","alpha"])` 返回 id。用 wait 和 collect 取回结果，核对每帧清单后将 manifests 传给 `vision_pass`。检查深度、法线、遮挡与部件编号。缓存命中只描述重复渲染的耗时。
- **可选检测**。`vision_detect` 默认关闭。仅在用户同意、模型已配置且类别适用于题材时使用。检测框、网格面数、耗时和工具调用次数都不能代替对造型、细节与结构的判断。

### 0.6.1 先量，再建

1. 看原图并用 `img_digest` 记分辨率、轮廓和图像摘要。用 `img_probe` 查行列剖面，`img_crop` 看细部。反光、阴影、透明件与遮挡边界要对照原图。
2. 用 `img_calib` 分视图标定，再用 `img_measure` 量已知尺度下的点距。正交图也可能各有缩放。单应只校正取点平面。无可靠标尺时保留比值和像素，设计暂定值与实测值分列。
3. 记录投影、机位、分辨率和裁切。关键点复投影见 [多视图标定 §9](landmark-checks.md#landmarks)。

### 0.6.2 轮廓反推：shapesolve

参数化形体（盒体/支架/车壳基础体）可按参考图轮廓反推尺寸：
- 输入：setup 代码（定义 apply(p)）、参数区间、views（ref/from/look_at/ortho_scale）；
- 原理：正交解析投影 + numpy 三角形光栅化，不渲染、不依赖 GUI/timers；
- 输出：best/逐视 IoU/敏感性（strong/weak/unidentifiable）/可复现脚本；
- 边界：只比轮廓并集；ortho_scale 是绝对对齐，写错会整体判错；参考图必须同相机参数生成。
- 拟合结果必须用**另一条通路**复核（blockout 渲染 + visualreport 或直接量尺寸），不能拿训练目标当验收。

### 0.6.4 同机位验收：visualreport_report

- 输入：ref + render（或 views）、可选 px_per_mm、targets、ref_box_px/render_box_px；
- 输出：verdict（pass/fail/degraded）、IoU/Dice/missing/extra/boundary、top_defects（bbox/面积/位置 mm）、缺陷 crop、fix_hint；
- 前提：同机位、同分辨率、同裁切；不同机位/引擎的分数不可直接比；
- 照片参考需先抠背景（掩膜是前景启发式）；px_per_mm 缺失时 mm 字段为 null。
- **IoU 只是单视轮廓的必要条件，不是“整体像不像”**；必须配合尺寸/接口/装配门。

### 0.6.5 读图纪律（决定 token 与效果）

- 整体预览先用 blender_see 的有效档位，例如 aspect="4:3", max_size=640。有疑点再提高分辨率检查细节。
- 同一画面 hash 相同 = 没变，不要重复看。
- 看图前先想“我要验证哪个数字/哪个缺陷”，否则看了等于没看。
- 发现缺陷先定位（bbox/center/方向），再改；改完同机位复看 + 数字门复跑。

---

[等比画布](registration.md) · [取景](render-framing.md) · [白模与轮廓拟合](../recipes/white-model-and-fit.md) · [阅读地图](../foundation/README.md)
