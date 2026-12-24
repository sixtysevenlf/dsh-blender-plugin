---
id: white-model-and-fit
kind: recipe
title: "白模、多视图参考包与轮廓反推"
applies_to: "需要同画布标定、白模、正交对照或转台参考的任务"
not_for: "从剪影推断唯一实体、用训练视角给自己打分或默认用户要求视频"
stability: draft
tags: ["graybox","reference","camera"]
source: "R54 · SKILL 156–162, HANDBOOK 79–91, HANDBOOK 111–137"
---

# 白模、多视图参考包与轮廓反推

下列调用是 R54 参数示意。先从运行目录取真实参数，按任务选择白模、转台或轮廓搜索。输出仅限用户所需格式，批处理用独立工程。

### 0.6.3 白模与参考包：blockout

- blockout_base：声明式 parts（prim/size_mm/at_mm/rot）→ 低模 + 3 视图 + GLB；默认 Workbench、单白材质、mm/锚点。
- blockout_batch：批量 N 件，适合给视频模型做基础白模。
- blockout_refsheet：前/侧/顶正交 + iso 透视 4 视图 + 2x2 拼图 + refsheet.json（units/bbox/forward_axis/camera/fps）+ 可选内嵌转台；给 Seedance 这类视频模型做参考包。
- blockout_turntable：绕 Z 轴 orbit，Blender 内置 FFMPEG 出 MP4/H264；MP4 无 alpha；没有 FFMPEG 构建时回退 PNG 序列并标 degraded。
- 白模不是高模：细节仍走 shape/vehicle/human/sculpt 等现有通路；白模只负责形体比例与镜头参考。

## 参考图还原 · 用同一把尺复查

示例仅适用于同一正交画布。标尺 160 mm 对应 320 px，故比例为 2 px/mm。另取一个未用于标定的部件复核。若导出画布有缩放或换了视图，重新标定。

    blender_op(op="img_digest", args={path:"ref.png", known_len:{mm:160, px:320}})
    blender_op(op="img_measure", args={px_per_mm:2, targets:[{key:"rim", px:100}]})
    # 目标宽度为 50 mm。用模型同位置的读数检查，公差 1 mm 只属于本例。
    blender_op(op="img_measure", args={px_per_mm:2, targets:[{key:"rim", px:108, expect_mm:50, tol_mm:1}]})
    # 偏宽 4 mm，修正该部件后再测。以下使用同一投影、分辨率和裁切。
    blender_op(op="visualreport_report", args={ref:"ref.png", render:"render.png", px_per_mm:2})

正交命名视图需要 `qc_render_views` 的 `catalog_ortho:true`。模型调整后自动取景可能变化，逐轮比较应复用显式机位和尺度。不同参考视图分别配对调用。

## 四视图与转台参考包

    blender_op(op="blockout_refsheet", args={
      objects:["robot_torso","robot_arm"],
      out_dir:"<项目参考包目录>",
      name:"robot", views:["front","side","top","iso"], res:[768,768],
      turntable:{frames:120, fps:24, elev_deg:15}
    })
    # 只要转台 MP4
    blender_op(op="blockout_turntable", args={
      objects:["robot_torso"], out_dir:"<项目参考包目录>",
      name:"robot", frames:120, fps:24, res:[512,512]
    })

产物：4 PNG + 2x2 拼图 + refsheet.json（units/bbox/forward_axis/fps）+ 可选 MP4。MP4 无 alpha；无 FFMPEG 构建回退 PNG 序列并标 degraded。白模是参考包，不是高模。

## 轮廓反推与复核

    blender_op(op="shapesolve_solve", args={
      setup:"def apply(p): ...",
      params:[{name:"width",min:0.5,max:2.0,init:1.0}],
      views:[{ref:"front.png", from:[0,-5,1], look_at:[0,0,1], ortho_scale:3.0}],
      iterations:200, budget_ms:10000
    })

复核：best 参数写回几何 → blockout/渲染 → visualreport 或 img_measure 量尺寸；不要拿拟合目标函数当验收。

---

[三视图标定](../methods/multiview-calibration.md) · [主形首检](../methods/primary-form.md) · [阅读地图](../foundation/README.md)
