## 3. 工具选择矩阵（先查这张表，再写代码）

| 任务 | 第一选择（插件架构） | 第二选择（仅当无 op） | 验收 |
|---|---|---|---|
| 基本体/白模 | blockout_base/batch | bmesh.ops.create_* | bbox + 3 视图 + audit_mesh |
| 参数化截面/放样 | shape_plan/shape_sections/shape_loft | bmesh 放样 | shape_fit IoU + 尺寸 |
| 规格驱动车辆 | vehicle_spec → vehicle_package → vehicle_base 建包络 | 车型超出模板范围按 §0.7.2 分件 | 轴距、接地、净空及 SOP §6.8 独立对照 |
| 参考图车壳 | vehicle_sections → 校对截面与轴位 → vehicle_loft / vehicle_regions | 非封闭车型分体建模 | clear_check + 多视图与局部复核 |
| 人形/头型 | human_* / face_* | sculpt + 参考图 | 比例/特征线/visualreport |
| 有机/雕刻 | sculpt_scan/setup/apply | bmesh 位移 | audit_mesh + 图 |
| 硬表面分面 | 基本体 + bevel/crease_lines | bmesh inset/extrude | 面感图 + audit_mesh |
| 光滑硬表面 | Bevel + Subdivision（修改器） | bmesh 细分 | 面感图 + 法线 |
| 布尔开孔/切割 | geometry.geo 的 boolean | bpy.ops boolean | audit_mesh + 干涉 |
| 阵列/重复件 | generator_* / Array | bmesh 复制 | 计数/节距/bbox |
| 管路/线缆/轨道 | sweep_analyze → sweep_build | 曲线+bevel | 弯折半径 + audit_mesh |
| 参考图量尺寸 | img_digest → probe/measure/calib | numpy 读像素 | 标定误差 + 复算 |
| 轮廓反推 | shapesolve_solve | 手工量点 | 换通路复核 |
| 网格修复 | audit_mesh → fix_repair | bmesh 清理 | 修复前后计数 |
| UV/材质 | uv_* / material_* | bpy.ops uv | uv_stats + 材质检查 |
| 装配 | asm_manifest → scan → repair → gate | 手工对齐 | asm_gate verdict |
| 视觉 QC | visualreport_report / qc_compare | 人眼看图 | 同机位 IoU + 缺陷 |
| 交付 | asm_export / deliver_export + gate_deliver | 手工导出 | manifest + md5 |
| 参数搜索 | blender_op(action="loop") | 手写网格搜索 | 换通路复核 |
| 动画/修改器验证 | blender_see(mode="sequence") | 固定机位采样 | hash 变化 + 图 |
| 缺陷评估 | eval_run | 自写用例 | capture_rate/baseline |

**判据**：能用第一选择就不用第二选择；第二选择必须在回执里写明“为什么不用插件 op”。

## 4. 当前 plan 通道速查（v3.1.0-alpha.2.1 · 36 个 family / 239 个 op）

先 blender_op(op="catalog") 看“什么时候用 / 别用 / 最小骨架”，再单族展开。常用家族：

| family | 用途 | 代表 op |
|---|---|---|
| audit | 网格/场景体检 | audit_scene / audit_mesh / audit_interference / audit_connectivity / audit_gate |
| assembly | 装配清单/扫描/合并/修复/导出/门 | asm_manifest / asm_scan / asm_merge / asm_repair / asm_export / asm_gate |
| blockout | 声明式白模/批量/参考包 | blockout_base / blockout_batch / blockout_export / blockout_refsheet / blockout_turntable |
| vision | 主机图像分析、配准、光流、可选检测和通道回读 | vision_status / vision_analyze / vision_compare / vision_track / vision_detect / vision_pass / vision_help / vision_selftest |
| animation | 动作分析、骨骼接触和逐帧相交 | animation_report / animation_help / animation_selftest |
| img | 参考图量具 | img_digest / img_probe / img_measure / img_calib / img_rectify / img_crop / img_diff |
| visualreport | 同机位 QC 报告 | visualreport_report |
| shapesolve | 无头多视轮廓拟合 | shapesolve_solve |
| eval | 缺陷注入/基线评估 | eval_run |
| qc / qc_render | 渲染与图比较 | qc_render_views / qc_compare |
| gate | 项目门/流程 | gate_plan / gate_run / gate_preflight / gate_checkpoint / gate_deliver |
| deliver | 交付导出/核对 | deliver_export / deliver_verify |
| shape | 截面/放样/折线族 | shape_plan / shape_draft / shape_loft / shape_sections |
| vehicle | 比例、站表、拟合、车壳、分区和板缝 | vehicle_help / vehicle_spec / vehicle_package / vehicle_sections / vehicle_fit / vehicle_base / vehicle_loft / vehicle_regions / vehicle_panels |
| human / face | 人形/头型 | human_* / face_* |
| sculpt / fix / uv / print / sweep | 雕刻/修复/UV/打印/扫掠 | *_apply / fix_repair / uv_smart_project / print_report / sweep_build |
| material / motion / generator | 材质/机构/参数化 | material_build / motion_* / generator_save|run |
| surface | 参数化曲面候选/质检/导出 | surface_loft / surface_sweep / surface_patch / surface_tessellate / surface_validate / surface_export |
| clearance / calib | 间隙/门标定 | clear_check / calib_run |
| pipe / plan | 多步链与规划器 | pipe_run / plan_load / plan_validate / plan_build |

规则：
- op 名拼错会回 did_you_mean；参数名写错会回“不认识的参数”，照提示改。
- 场景只读检查无需写权限。协作写入时按会话归属和目标范围授权。
- 大结果会落 results/ 目录；回执文本截断时用 out_json/结果文件。
- vision_* 与 catalog 先按主机路径尝试。依赖场景的查询即便只读也可能需要 GUI。具体条件见 0.2。

## 5. P0–P2 新链路配方（可直接照抄）

### Recipe 5.1 GUI 交互式建模（有人看着画面）

    # 1) 一次 attach 到 GUI 会话（后续 blender_py/blender_see 复用同一个会话）
    blender_session(action="attach", instance_id="<gui-instance>")
    # 2) 改一步，同步看一步（图片直接回模型；不是异步 job）
    blender_py(code="...bpy/bmesh 代码...", see=true, max_size=560)
    # 3) 换角度复核（不动用户视口）
    blender_see(viewpoint="custom", from="7,-7,5", look_at="0,0,1")
    # 4) 动画/修改器有没有动（固定机位采样，不执行代码）
    blender_see(mode="sequence", viewpoint="viewport", seconds=2, fps=4, aspect="4:3", max_size=640)
    # 5) plan op 在同一个 GUI 会话里执行
    blender_op(op="img_digest", args={path:"..."})

判据：py+see 每步约 50–150 ms；如果 see 要几秒，说明会话未 ready 或走错通道。

### Recipe 5.2 参考图还原 · 用同一把尺复查

示例仅适用于同一正交画布。标尺 160 mm 对应 320 px，故比例为 2 px/mm。另取一个未用于标定的部件复核。若导出画布有缩放或换了视图，重新标定。

    blender_op(op="img_digest", args={path:"ref.png", known_len:{mm:160, px:320}})
    blender_op(op="img_measure", args={px_per_mm:2, targets:[{key:"rim", px:100}]})
    # 目标宽度为 50 mm。用模型同位置的读数检查，公差 1 mm 只属于本例。
    blender_op(op="img_measure", args={px_per_mm:2, targets:[{key:"rim", px:108, expect_mm:50, tol_mm:1}]})
    # 偏宽 4 mm，修正该部件后再测。以下使用同一投影、分辨率和裁切。
    blender_op(op="visualreport_report", args={ref:"ref.png", render:"render.png", px_per_mm:2})

正交命名视图需要 `qc_render_views` 的 `catalog_ortho:true`。模型调整后自动取景可能变化，逐轮比较应复用显式机位和尺度。不同参考视图分别配对调用。

### Recipe 5.3 装配：清单 → 扫描 → 安全修复 → 门 → 导出

    # 1) 清单（id/文件/md5/接口/allow）
    blender_op(op="asm_manifest", args={action:"build", parts:[...]})
    # 2) 全对全分类（clash/hidden_ok/contact/gap/float/contained/unresolved）
    blender_op(op="asm_scan", args={manifest:"assembly.json"})
    # 3) 低风险修复：safe 只做 translate/snap，硬禁布尔/缩放；先 dry_run
    blender_op(op="asm_repair", args={manifest:"assembly.json", policy:"safe", dry_run:true})
    # 4) 门（verdict 三态；export_allowed 只在 pass）
    blender_op(op="asm_gate", args={manifest:"assembly.json"})
    # 5) 交付导出（GLB/FBX/OBJ + manifest + merge_ledger）
    blender_op(op="asm_export", args={
      manifest:"assembly.json", merge:true, dry_run:false,
      out_dir:"D:/out", name:"assembly",
      formats:["glb","fbx","obj"], ledger:true
    })

边界：hidden_ok 是 manifest 里声明允许的隐藏交叠，不是穿模；不要为了让 clash=0 随意扩大 allow。非合并导出 gate 非 pass 时文件会写出但 verdict=fail + warnings，不可当出厂件。

### Recipe 5.4 Seedance 参考包（4 视图 + 转台 MP4）

    blender_op(op="blockout_refsheet", args={
      objects:["robot_torso","robot_arm"],
      out_dir:"D:/Blender/robot/ref",
      name:"robot", views:["front","side","top","iso"], res:[768,768],
      turntable:{frames:120, fps:24, elev_deg:15}
    })
    # 只要转台 MP4
    blender_op(op="blockout_turntable", args={
      objects:["robot_torso"], out_dir:"D:/Blender/robot/ref",
      name:"robot", frames:120, fps:24, res:[512,512]
    })

产物：4 PNG + 2x2 拼图 + refsheet.json（units/bbox/forward_axis/fps）+ 可选 MP4。MP4 无 alpha；无 FFMPEG 构建回退 PNG 序列并标 degraded。白模是参考包，不是高模。

### Recipe 5.5 轮廓反推（shapesolve）与复核

    blender_op(op="shapesolve_solve", args={
      setup:"def apply(p): ...",
      params:[{name:"width",min:0.5,max:2.0,init:1.0}],
      views:[{ref:"front.png", from:[0,-5,1], look_at:[0,0,1], ortho_scale:3.0}],
      iterations:200, budget_ms:10000
    })

复核：best 参数写回几何 → blockout/渲染 → visualreport 或 img_measure 量尺寸；不要拿拟合目标函数当验收。

### Recipe 5.6 强制门交付

    # 先体检/留回退点
    blender_op(op="gate_preflight")
    blender_op(op="gate_checkpoint", args={label:"before_delivery"})
    # 先过门再导出（不过门 blocked，不写盘）
    blender_op(op="gate_deliver", args={
      dir:"D:/out", spec_path:"gate.json", name:"model", fmt:"obj", verify:true
    })

deliver_export 也支持 require_gate=true；gate_deliver 是弱模型/交付流程的一键强制路径。degraded 要显式 allow_degraded 并说明，不能静默变绿。

### Recipe 5.7 缺陷注入评估（改门之后先跑它）

    blender_op(op="eval_run", args={
      suite:"assembly", out_json:"D:/out/eval.json"
    })

读数：capture_rate / missed / false_positive / baseline_pass；assembly/reference 绿、core 缺依赖时 degraded 是正常。capture_rate 只代表合成缺陷集，不等于真实项目通过率。

### 5.8 多人协作时的复核

依 §0.5 划分写入范围。交接单保留接口版本、模型清单与实测，不以任务完成消息判定主件合格。主作者先检查主形和参考，再合入独立件并复测装配。用户要求独立分件时，合并只用于另存的导出副本。

### 5.9 反模式清单

- 只靠比例、外框和面数判成品 → 按还原任务入口逐项对照。
- 合并后才查门缝、灯腔和空隙 → 在可回退的分件稿上先隐藏、剖视再查接口。
- 把未执行、缺来源或降级当通过 → 保留原回执，列出未查项。
- 一次等待超时就重复提交 → 按原作业 ID 查状态和收取结果。

### 5.10 新会话开场模板

    先按还原任务入口读取本题的 SOP，保留参考、分件和对照记录。用插件目录选择可用的建模方法。灰模主形通过后才做表面与终渲。给出改前改后、结构分件和无法确认的部分。
    任务：<对象、型号、参考、尺度、交付与限制>

### 5.11 从零到交付的四条最短路径

**A. 单个硬表面道具**
catalog → blockout_base 或基本体 + Bevel/crease_lines → audit_mesh → 材质/UV（按需）→ qc_render_views → asm_export（单件也可，manifest 仍建议）。

**B. 参考图还原**
读图和规格 → 部件还原表 → 标定或相对比例 → 按 SOP §2 选路 → 原位白模对照 → 局部修形 → 复查成品。
如果参数化特征强：shapesolve_solve 反推参数 → 写回几何 → 换通路复核。

**C. 多件装配**
冻结 manifest → 各件 builder → 单件 audit_mesh → asm_scan → asm_repair(policy=safe, dry_run 先看) → asm_gate → asm_export(merge=true) → visualreport/refsheet。

**D. Seedance 基础白模包**
blockout_batch 出 N 件 → blockout_refsheet（4 视图 + 拼图 + refsheet.json）→ blockout_turntable（MP4）→ 检查 units/bbox/forward_axis → 交付到 D:/Blender/<项目>/。

### 5.12 门/评估的当前口径（别记旧版）

- gate_run / asm_gate / visualreport / eval 都是三态：pass / fail / degraded；ok 只在 pass 时为 true。
- gate 里 skipped 会把顶层压成 degraded；degraded 要补证据，不能静默变绿。
- eval_run 的 capture_rate 只代表合成缺陷集；改门后跑一次，记录 baseline/missed。
- 同机位 visualreport 的 IoU 是轮廓必要条件，不是整体像不像；跨机位/引擎分数不可比。
- asm_export 非合并导出 gate 非 pass 时文件会写出但 verdict=fail + warnings，不可当出厂件。

## 6. 常见故障与边界（当前版本）

| 症状 | 原因 | 处理 |
|---|---|---|
| GUI 不在，blender_py/blender_see 报连接失败 | 没有可用的 GUI 会话 | 改用 blender_run(kind="headless") 提交后台作业；交互需先开 GUI 并 attach |
| blender_see 很慢/会话频繁漂移 | 会话未 ready 或每步重新 attach | 固定 GUI 会话；blender_session(action="status") 看状态 |
| plan op 在无 GUI 时无法执行 | 该 op 只在 GUI 会话里执行 | 在 GUI 会话里用 blender_op；批处理改用 blender_run(kind="headless") + 脚本 |
| 无标定却想要 mm | img_digest verdict=needs_scale | 给 known_len/标尺/两点，或 img_calib；不猜 |
| asm_scan 把设计内交叠报 clash | manifest 没声明 allow/hidden_ok | 先 asm_manifest 声明；不要直接改几何 |
| asm_repair 不动/blocked | 有父级/动画/超 max_move，或 policy=safe | 清父级/关键帧、调 max_move；布尔交人工/aggressive |
| asm_gate degraded | 有 skipped/未检查门 | 补 manifest/参数，不要把 degraded 当 pass |
| visualreport 分数异常低 | 机位、裁切或掩膜不匹配 | 先核对原画布。必要时成对给 ref_box_px、render_box_px，保留未配准结果 |
| refsheet MP4 失败 | Blender 构建无 FFMPEG | 看 warnings/degraded，用 PNG 序列或换构建 |
| 交付后无法复现 | 没 manifest/md5 | 用 asm_export/deliver_export 的 manifest + ledger |
| 渲染卡住/超时 | 主线程被渲染占住 | render_state → render_wait；长活走 job |

能力边界按运行环境核实。OpenCV 由独立视觉 worker 提供，先查 vision_status。DNN 模型、MediaPipe、OCR、DXF、Open3D、manifold3d、glTF-Validator 各自检查。现有 face_* 可计算已给定的特征点比例；没有可用检测器时不承诺自动定位。surface_fit、surface_blend、surface_offset 在本版纯 Python 后端尚未实现。

## 7. 交付前最终清单（逐条打勾）

1. 单位/前向轴/上轴已确认；所有尺寸来自标定或 spec，不来自猜。
2. 单件 audit_mesh 通过；拓扑改动前有 txn.snapshot 或 gate_checkpoint。
3. 多件 asm_manifest 校验通过；asm_scan 分类已看（clash/contained/float/unresolved 为 0 或已解释）。
4. asm_gate/gate_run verdict=pass；degraded/failed/skipped 已补证据，不是当通过。
5. 按 SOP §4 分列还原度与成品质量。逐项核对辨识特征、开口、反面及近景，标明推定部分。
6. 交付文件有 manifest（units/bbox/objects/md5）+ ledger；回执可复算。
7. 限制/风险已写进回执：无标定、无外部依赖、MP4 无 alpha、非合并 gate 非 pass 等。
8. 变更过的门/工具，已跑 eval_run 或对应 selftest，并记录 capture_rate/基线。

> 记住：**画面是证据，数字是判据，verdict 是结论**。不要用“看起来对”代替任何一条。


## 附录 A. 通用 Blender 深水参考（不是首选路径）

> 以下内容保留通用建模知识/数值门/渲染经验，供“catalog 里确实没有对应 op”时参考。
> **默认路径始终是 §1–§3 的架构规则 + §4–§5 的插件配方**；任何参考做法做完仍必须回到插件门（audit/asm/gate/visualreport）验收，不许自写判据。

### A.4. 六条必踩的坑

### A.4.1 六条坑怎么分流（P2-3：能机械判定的交给门，不能的写进 checklist）

| 坑 | 能不能机械判定 | 落在哪 |
|---|---|---|
| 坑五 **法线方向** | ✅ | **验收门**：`audit_mesh` 的 `normals_state`（`pass`/`fail`/`unknown`/`n/a`）+ `normals_shells[]`（逐壳）；⚠ 别只看总 `signed_volume`（大正向壳 + 小反向壳会抵消成正数），`closed=false` 时 `normals_outward=null`（**不是"没问题"**），`unknown` ⇒ 至少 `degraded`（别的缺陷同时在就是 `fail`），**任何情况都不给 pass** |
| 坑二 **浮块 / 悬空** | ✅ | **验收门**：`audit_connectivity` 的 `floaters[].{span_fraction, gap_mm, mesh_confirmed}` + **`gate.state`**（顶层没有 `state`）、`audit_snap_floaters`（默认只报告）、`audit_gate` 的 `state` |
| 坑二 **穿模 / 隐藏交叠** | ✅ | **验收门**：`audit_interference`（三态 + `volume_mm3`；`unresolved` = 判不了）、`audit_overlap`（`pair_count`；**贴合会给 ≥1**）、`audit_measure` 的 `pairs[].axis_overlap_mm`（**逐轴 AABB：仅当接口法线与世界轴一致且轴对齐盒对该几何适用时才作粗筛**；旋转接口沿接口局部坐标量真实表面，见坑二 ③） |
| 坑一 长轴 / 宽轴 / 薄轴语义 | ❌ 语义，机器判不了 | **写代码前 checklist** |
| 坑三 收尖压中线再合并 | ❌ | **写代码前 checklist** |
| 坑四 headless 慎用 bpy.ops | ❌ | **写代码前 checklist** |
| 坑六 预览光照 / 材质 / 机位 | ⚠ 半（参数进 `lib/preview.py`；出图后看 `coverage_estimate` 与 `warning.frame_looks_empty`） | 装置默认值 + 门⑨ |

**写代码前 checklist（不可机械判定的三条，动手前逐条念一遍）**：

1. **长轴 / 宽轴 / 薄轴**：这个件哪个轴是长？哪个轴是"看得出形状"的宽面？相机在哪一侧？—— 先在注释里写下 `(长, 宽, 薄) = (局部?, 局部?, 局部?)` 再动手（坑一）。
2. **收尖**：要收尖的那一圈顶点，是不是**先压到中线（x=y=0）再 `remove_doubles`**？只按比例缩放一定得到平头（坑三）。
3. **headless**：这段脚本里有没有 `object.mode_set` / `mesh.*` / `loopcut` / `transform.*` / `uv.*`？有 ⇒ 改 bmesh 或 data API（坑四表 + 配方 3b/8）。

**怎么验**：checklist 三条各自能在代码里指出对应的一行（轴注释 / 压中线那两行 / 没有 ops 调用）；
机械判定的三条则必须出现在交付回执里（§0.5.5）。

### 坑一：细长物体的"长轴 / 宽轴 / 薄轴"语义

任何细长或不对称的东西（剑刃、刀、瓶、木板、骨头、螺丝刀头），三个轴的**含义不同**：

- **长轴** = 长度（剑刃 78cm）
- **宽轴** = 宽面（剑刃 4.5cm，是"能看出是把剑"的那个面）
- **薄轴** = 截面厚度（剑刃 0.8cm，也就是刃口方向）

**永远让宽轴朝向英雄镜头的相机。** 从薄轴看过去的剑，渲染出来就是一根细棍。

| 物体 | 局部 X | 局部 Y | 局部 Z |
|---|---|---|---|
| 剑刃 | 薄 0.8cm | 宽 4.5cm | 长 78cm（竖直） |
| 刀刃 | 薄 | 宽 | 长（水平） |
| 木板 | 薄 | 宽 | 长 |
| 瓶子 | 对称（半径） | 对称（半径） | 长（高度） |

建完记得**旋转物体**让宽面朝向相机（相机在 -Y 方向时，把刀刃绕 Z 转 90 度，局部 Y 宽轴就朝向世界 X，宽面可见）。

### 坑二：拼件接缝——可视拼接与真实连接是两回事（★ 全场最高价值的一条）

多部件拼装（剑 = 刃 + 护手 + 柄 + 柄头；坦克 = 车体 + 炮塔 + 悬挂 + 裙板）时，**面贴面**即使数值上接触，渲染也会有可见的缝；不同形状之间（圆柱柄插进方块护手）更明显。
展示模型的做法是**隐藏交叠**：让两件在不可见处互相压进去一点，缝就没了。

> ★ **纠正一条被写死的通则**：老版本把"拼件互相插入 **5–15mm**"当硬规则；v4/v5 把它换成"`1–2×` 接口特征尺寸"，
> 但**那仍是规范性的固定倍数/下限**。**v6 撤回全部这类通则**：本技能不再给任何通用倍数、百分比或下限。

**① 展示层（本技能负责的那部分）：隐藏交叠 + 按 spec 复核**

- 拼接可以在**不改变可见轮廓、不捅穿薄壳**的前提下选择**隐藏交叠**（把交叠埋在较大件内部或不可见面之间）；
- **交叠量由本项目的 spec 明文规定**（`spec.py` 接口表逐条写自己的值）；**没有通则**，spec 没写就回去问规格，别自己发明一个数；
- 装配后按 spec 复核三件事：交叠量（`audit_measure`）、浮空（`audit_connectivity`）、真互穿（`audit_interference`）。

**② 真实连接不由可视脚本裁定**

一件东西**能不能承载、抗扭、抗弯、装不装得上**，由**设计配合（配合与公差）、适用标准、承载工况、制造工艺（壁厚 / 拔模 / 打印方向）与运动间隙**共同规定 —— 这些都是要人给的设计输入。
**本技能的几何脚本只回答"叠没叠、浮没浮、穿没穿"，不能给结构强度结论**：`volume_mm3` / `pair_count` / `axis_overlap_mm` 都不是强度或连接合格证。

**③ 怎么用 `audit_measure` 判交叠（★ 它有口径坑）**

`pairs[].axis_overlap_mm` 是**逐轴 AABB 重叠**，回执自带 `note: "bbox 级（不是三角级）"`。

- **只有"接口法线与某根世界轴一致、且轴对齐盒这个近似对这种几何适用"时，逐轴 AABB 才能当粗筛**；此时读**接口法线那一根轴**的值 —— 不是取最大、也不是求和；
- **旋转 / 斜置接口不能这么读**：接口法线不与世界轴对齐时，"挑一根世界轴"量到的是**盒子的重叠**，不是接口处的深度。必须**沿真实接口的局部坐标**去**量测真实表面**（在接口局部坐标系里取截面 / 量真实三角面），或改用真三角级证据；
- 读法示例（示例只演示"怎么读 AABB"，**不构成任何深度标准**）：Ø6 轴入毂若接口轴与 z 一致、回执给 `{x:6, y:6, z:6}`，z 的 6 是盒级重叠；3mm 薄板搭接给 `{x:180, y:200, z:1.5}` —— x/y 那 180/200 是**板本身有多大**，跟交叠无关；只看单个数或取最大值必然得出错误结论；
- **AABB 相交 ≠ 真的有交叠**：全内含的 10mm 浮块同样给 `overlap_bbox=true`、三轴各 10mm。所以交叠复核必须**与浮空门并跑**（`audit_connectivity` / `audit_gate`）；
- 要**真三角级**穿透证据用 `audit_interference` 的 `volume_mm3` / `audit_overlap` 的 `pair_count`；
  注意 `audit_overlap` 是"真三角-三角相交"，但**共面且互相覆盖的面不报**（插件回执原文），共面贴合要看 `contact_probe`。

**④ 圆润件开平滑着色**：`bpy.data.polygons[].use_smooth = True`（headless 稳）或 GUI 里 `bpy.ops.object.shade_smooth()`。平面着色的圆柱能看出每一段棱面；方块类硬表面保持平面着色（Blender 5.x 已移除 `Mesh.use_auto_smooth`，用修改器式平滑或逐面标记）。

> 实测（500 对象 / 7 agent）：**装配质量几乎全靠这一条**。悬挂臂穿模、驱动轮盖悬空、挡泥板浮空 193mm —— 都是靠"隐藏交叠 + 装配后按 spec 复检"抓出来并收敛的。
> 并行建模时把它写进**团队协议 + 接口表**（§0.5.3，每条接口写自己的 `overlap_mm` 与它在 spec 里的出处）。

想要**真正无缝**（高质量渲染）时，把同材质的件 Boolean Union 成一个网格——但仅限材质相同。

### 坑三：收尖不能只靠缩放

把顶部顶点缩到接近 0 会得到"凿子一样的平头"。正确做法是**把顶点压到中线再合并**：

```python
import bpy, bmesh
obj = bpy.data.objects['GEO-blade']
bpy.context.view_layer.objects.active = obj
bpy.ops.object.mode_set(mode='EDIT')

bm = bmesh.from_edit_mesh(obj.data)
bm.verts.ensure_lookup_table()
max_z = max(v.co.z for v in bm.verts)
top_verts = [v for v in bm.verts if abs(v.co.z - max_z) < 0.001]
for v in top_verts:
    v.co.x = 0.0
    v.co.y = 0.0
bmesh.update_edit_mesh(obj.data)

bpy.ops.mesh.select_all(action='DESELECT')
for v in top_verts:
    v.select = True
bmesh.update_edit_mesh(obj.data)
bpy.ops.mesh.remove_doubles(threshold=0.001)   # 少了这步就是退化拓扑的"假尖"
bpy.ops.object.mode_set(mode='OBJECT')
print(f"tapered:{obj.name}")
```

### 坑四：headless 下慎用 bpy.ops（★ 能省掉很多"不明原因失败"）

`bpy.ops` 的很多算子是**context 依赖**的：要求"当前是编辑模式 + 活动对象是它 + 有选择集 + 有合适的区域（VIEW_3D）"。
在 `blender -b`（无窗口、无区域）里，这些前置条件经常不成立，于是你拿到的是
`RuntimeError: Operator bpy.ops.mesh.xxx.poll() failed, context is incorrect` 这种**看不出原因**的失败。

| 类别 | headless 下的表现 | 建议 |
|---|---|---|
| `primitive_*_add`（加基本体） | ✅ 稳 | 直接用 |
| `object.modifier_apply` / `modifier_add` | ✅ 基本稳（给 `view_layer.objects.active` 就好） | 直接用，注意 apply 前把对象设为 active |
| `object.mode_set` + `mesh.*`（挤出 / 内插 / 环切 / remove_doubles…） | ⚠ 常见 poll 失败 | **改 bmesh**（配方 3b / 8） |
| `mesh.loopcut_slide`、`transform.*`、`uv.*` | ⚠ 依赖区域 / 模态输入 | 不要用；用 bmesh 或直接改 data |
| `object.shade_smooth` / `object.select_all` | ⚠ 依赖 view_layer | 用 data API（见下） |

替代写法（**推荐**）：

```python
# 平坦/平滑着色：直接改面属性，不碰 ops
for p in obj.data.polygons:
    p.use_smooth = False        # 或 True

# 法线一致化：bmesh 版（等价 normals_make_consistent）
import bmesh
bm = bmesh.new(); bm.from_mesh(obj.data)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(obj.data); bm.free(); obj.data.update()
```

必须用 ops 时：用 `bpy.context.temp_override(...)` 补齐 context，或者**改走 GUI 通道**（`blender_py`，那里有真的窗口与区域）。
判据：**同一段脚本在 headless 里报 poll/context 错、在 GUI 里正常 → 就是这个坑**，不要去怀疑几何数据。

### 坑五：法线方向是一切"穿模 / 内含"判据的前提（★ 会给出反向结论）

任何形如 `(p − loc) · n < 0 → "在内部"` 的判据（点在内侧、件插进主体多深、面是否朝外），
**都假设法线朝外**。法线朝内时结论会**整体反号**。

实测：车体侧板外表面法线朝内 → 审计把"贴在外壁上的支架"误报成"深入车体 150mm"。
这类错误最坑的地方是**它看起来像几何错了**，于是你去改几何，越改越乱。

**纪律**：

1. 做任何穿模 / 内含判定**之前**，先验法线：
```python
import bmesh, mathutils
def normal_health(obj, probe_point=None):
    """返回 (是否一致朝外, 有符号体积)。有符号体积 < 0 = 整体法线朝内。"""
    bm = bmesh.new(); bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    vol = 0.0
    for f in bm.faces:
        a, b, c = [v.co for v in f.verts]
        vol += a.dot(b.cross(c)) / 6.0
    bm.free()
    return (vol > 0), vol
```
   （闭合网格的有符号体积 < 0 ⇒ 整体朝内 ⇒ 先 recalc 再判。）
   ⚠ **这只是"单体单壳"的快检**：一个对象里可以有多块互不相连的壳，`bm.calc_volume(signed=True)` 把它们**相加**——
   大正向壳（+8）+ 分离的小反向壳（−1）总和仍是 +7 > 0 ⇒ 反向的那块被吞掉。多壳件交给 `audit_mesh`
   （当前版本 起**逐连通壳**判：`normals_state` ∈ `pass`/`fail`/`unknown`/`n/a`，明细在 `normals_shells[]`，含逐壳 `state`/`signed_volume`/`nested`）。
2. 装配层**统一兜底**一次 recalc（Recipe 8 的那一行），别指望每个 builder 都记得。
3. 判据写在报告里时要带**法线前提**："在法线朝外的前提下，X 深入 Y 12mm"。
4. 双向确认：同一对件用 `audit_interference` 与 `audit_measure` 各跑一遍，结论相反就先查法线。
5. **`unknown` 不许当 pass**（当前版本 的逐壳判据）：

   | `normals_state` | 含义 | 处置 |
   |---|---|---|
   | `pass` | 每个壳都"可确证是独立实体"且朝外；合法嵌套空腔标 `nested` 豁免（负体积不误报） | 记入回执 |
   | `fail` | 至少一个**非嵌套**壳闭合、绕向一致、`signed_volume < 0` | 先 recalc 再复检 |
   | `unknown` | 判不出来：壳的 AABB 相交但无法确证嵌套/空腔（互穿、部分重叠、重合副本）、闭合/绕向/体积不可判、或（显式设了上限时）面数超过逐壳分析上限 | **不给 pass**：无其它缺陷时 `state=degraded`，同时有缺陷（如互穿被抓成自交）时 `state=fail` ⇒ **补查**（`normals_reason` 给原因；大网格可用 env `DSH_SHELL_MAX_FACES` 放宽），**不要**下"没问题"结论 |
   | `n/a` | 网格未闭合（`closed=false`），"整体朝向"无意义 | 先闭合，或对有意的开口件只按口部法线单独核对 |

### 坑六：给 agent 用的预览装置，默认必须看得清几何突变

实测（三个组员都抱怨过）：白材质 + 白背景的预览图**"白对白"**，板缝、焊缝、分块全看不见，
panel 级根本没法 QC —— 最后是组员自己改成"**灰材质 + 单侧强太阳**"才看清。

**默认就该这么配**（写进你的 `lib/preview.py`，而不是每次临时调）：

- 材质：中性灰（`Base Color ≈ 0.18`、`Roughness ≈ 0.6`、`Metallic = 0`），**不要纯白**；
- 光照：**单侧强太阳**（斜 45°，`angle ≈ 1–3°` 的硬阴影）+ 很弱的环境光 —— 硬阴影能把 1–2mm 的台阶照出来；
- 背景：中灰或渐变，别用纯白 / 纯黑（前者吃掉高光，后者吃掉暗部）；
- 零件级 QC：用 `mode="parts_color"` 逐部件配色 + 图例，比"整体一个灰"更容易发现"少了一块 / 装反了"；
- **每次至少两个机位**：一个"英雄机位"（像不像）+ 一个"斜 45° 检查位"（缝、浮空、穿模）。

判据：**如果一张图看不出板缝在哪，这张图就不能作为 QC 证据**。

### A.5. 修改器栈序与症状表

> ★ **纠正一条被写死的"固定链"**：老版本让人"背下来"这一串 ——
> `Mirror → Array → Solidify → Bevel → Subdivision Surface →（需要时 Boolean）`。
> **不存在这样一条通用顺序。** 修改器栈是一个**按目标函数排序的求值链**：同一个基础网格，
> 只换两三条的顺序，**拓扑和尺寸都会变**。实测（Blender 5.2.2，同一个 1m 立方体）：

| 顺序 | verts / faces | bbox 最长边 |
|---|---|---|
| Bevel(0.2/2 段) → SubSurf(2) | **866 / 864** | **0.9904 m** |
| SubSurf(2) → Bevel(0.2/2 段) | **98 / 96** | **0.8395 m** |
| Solidify(0.03) → Bevel(0.05/2 段)（平面） | **56 / 54** | — |
| Bevel(0.05/2 段) → Solidify(0.03)（平面） | **8 / 6** | — |

两边的结果**都对**，取决于你要的是"圆角被细分保留"还是"细分后的低模再被倒圆"；
`bbox` 差 **15%** 说明这不只是面数问题。⇒ 顺序靠**目标**决定，不靠背。

**怎么定顺序**：从目标反推，逐条问"这一步要吃上一步的什么"。

| 目标 | 顺序（相对） | 为什么（设计意图） |
|---|---|---|
| 镜像件要浑然一体 | **Mirror 在前**，Bevel / SubSurf 在后 | 让镜像缝先焊成连续面，再统一倒角/细分；反过来缝处会被当成自由边处理 |
| 重复阵列的每个单元各自带倒角 | **Bevel 在前**，Array 在后 | 后级只复制前级的结果；反了则倒角作用在"整排"的接缝上 |
| 薄壳（钣金/壳体）要边缘圆润 | **Solidify 在前**，Bevel 在后 | 先有厚度才有"实心边"可倒；实测反着放倒角基本被吃掉（54 面 → 6 面） |
| 光滑曲面但要保棱 | **Bevel 在前**，SubSurf 在后 | 倒角提供支撑边，细分才不会把棱圆掉（配方 2b） |
| 分面硬表面（装甲板/军模） | **不要 SubSurf** | 细分会把棱边全部圆成"肥皂"→ 走配方 2a（小倒角 + 平坦着色） |
| 布尔开孔 | Boolean **尽量靠后**、导出前再 apply | 保持非破坏；布尔后的 n-gon 还会影响后续细分 |
| 拓扑定型后再镜像 | **apply Mirror 在改拓扑之前** | 拓扑一变，镜像缝的对齐就不保证 |

**顺序对不对，用回执判**（不是靠背）：`evaluated_get(depsgraph).to_mesh()` 取求值后的
`verts / faces / bbox`，与你要的目标对拍；再加附录 A.6 的数值门。**改了顺序就重跑一遍门。**

补充规则：布尔保持 live 到导出前；拓扑定型再 apply 镜像；**不要叠多层 subsurf 而没有支撑边**；应用缩放（Apply Scale）之后再布尔 / 导出。

| 症状 | 修法 |
|---|---|
| 一看就是默认方块 | 先修主轴、收束和开口，再按参考边缘尺度倒角。仅对需要平滑过渡的区域细分 |
| **装甲棱边被圆掉、像塑料玩具** | 这是分面件误用了 SubSurf → 删掉 SubSurf，改走配方 2a（小倒角 + 平坦着色） |
| 圆形上出现夹点 | 先核圆环分段、极点和支撑线间距，再检查布尔残边、倒角宽度与细分顺序 |
| 渲染出黑面 | 重算法线（坑五）；先查有符号体积判断是不是整体朝内 |
| 布尔产生 n-gon | apply 布尔后进编辑模式改回四边面，再 SubSurf |
| 对称破掉 | 用 Mirror 修改器，不要复制再翻转 |
| **网格里有看不见的内部面 / 埋在实体里的面** | ★ **不是 `Delete Loose`**（它只删"不属于任何面的点/边"，一个面都不删）→ 见下方专条 |
| 细分后发皱 / 塌陷 | 缺支撑边：加环切固定结构，别继续加细分层级 |
| 阵列首尾对不上（履带 / 链节） | 本配方口径的 `FIT_CURVE` 阵列给不了精确闭环节距 → 配方 6b 参数化**销轴弦长**路径 |
| headless 里 ops 报 context/poll 错 | 坑四：改 bmesh / data API，或用 temp_override |

### A.5.1 「删除内部面」的正确做法（★ 老版本这里教错了）

老版本的症状表写"网格里有看不见的内部面 → Clean Up → **Delete Loose**"。**这是错的**：
`Delete Loose` 只删除**不属于任何面的顶点与边**，**一个面都不会删**。

**实测（Blender 5.2.2）**，两种内部面场景，Blender 自己打印的是一行 `Info`：

| 场景 | 内部面 | 跑 `delete_loose` 后 |
|---|---|---|
| 立方体里塞一张独立浮动四边形 | 1 张 | `Info: Removed: 482 vertices, 992 edges, **0 faces**` → 那张面还在 |
| 两个重叠立方体 join（每个壳各有一面埋进对方） | 2 张 | `Info: Removed: 0 vertices, 0 edges, **0 faces**` → 面数仍是 12 |

顺带否掉第二个常见误解：`bpy.ops.mesh.select_interior_faces()` **也不解决**这个问题 ——
上面那个 join 出来的重叠对，它选中 **0** 张面（它对"每条边都有 >2 个面用户"那类才有效）。

**正确做法（按成因分）**：

```python
import bpy, bmesh
from mathutils.bvhtree import BVHTree

def buried_faces(obj, eps=1e-5):
    """埋在实体内部的面：从面中心沿**外法线**打射线，命中 = 该面被别的几何挡住了。
    （clean cube -> 0；两个重叠立方体 join -> 恰好 2）"""
    bm = bmesh.new(); bm.from_mesh(obj.data)
    bvh = BVHTree.FromBMesh(bm)
    out = []
    for f in bm.faces:
        c = f.calc_center_median() + f.normal * eps
        loc, nor, idx, dist = bvh.ray_cast(c, f.normal, 1e6)
        if idx is not None:
            out.append(f)
    bm.free()
    return out
```

| 成因 | 正确处置 |
|---|---|
| **join / 复制出来的重叠壳体**（最常见） | **Boolean UNION**（或 `mesh.intersect` 的 Boolean）把两壳并成一个实体；**别用"选中再删"** —— 实测删掉埋面后留下 **8 条开边**（壳被捅开了），还得再补面 |
| Boolean 求解残留的碎片 | 换 `solver='EXACT'` 重跑，或 `fix_repair`（`merge_doubles` + `dissolve_degenerate` + `delete_loose` + `recalc_normals`）—— 注意这里的 `delete_loose` 干的是它**真正**该干的活（清孤立点/边） |
| 建模时手滑多做的内壁 | 用上面的 `buried_faces()` 找出来删，**删完必须补面或改走布尔**，并复检 `audit_mesh` 的 `boundary_edges` |
| 起因不明 | 先 `audit_mesh` 看 `self_intersections` / `nonmanifold_edges` / `boundary_edges` —— **`self_intersections` 才是"互相穿进对方"的机器判据** |

**判据**：删内部面之后 `audit_mesh` 必须仍是 `clean=true`（`boundary_edges=0` / `nonmanifold_edges=0`）。
只盯着"面数变少了"而不管开边，等于把穿模换成了破面。

### A.6. 数值门清单（交付 / 交接前逐条过）★**本节是唯一的权威门表**，其余章节一律引用它

> v1 这一节只有"清理清单"，实测证明**肉眼验收不可靠** —— 这里给每条判据配上可命令与字段。
> 单件交付跑 ①–④，装配完成后跑 ①–⑧。**缺字段 = 没跑**。
>
> ★ **三态口径（当前版本，比"红/绿"多一态）**：`audit_mesh` / `audit_scene` 顶层给 `state`（等价字段 `verdict`）= `pass` / `fail` / `degraded`。
> `clean` 收紧为"**查完了而且没缺陷**"⇒ `degraded` 时 `clean=false`。**`clean=false` 有两种成因**（确有缺陷 / 没查完），
> 必须看 `state` + `reason`；`degraded` 的处置是**补查**（不是放过，也不是当失败）。

| # | 门 | 判据 | 怎么跑（命令 → 看的字段） |
|---|---|---|---|
| ① | 重复点 / 松散几何 | 0 孤立点、0 松散边 | `audit_mesh` → `totals.loose_verts=0` **且** `totals.loose_edges=0`（+ `remove_doubles`） |
| ② | 流形 | 0 非流形边（有意开口除外） | `audit_mesh` / `audit_scene` → `totals.nonmanifold_edges=0`；⚠ `audit_scene` 默认**不跑自交** ⇒ `state=degraded`，要当门用必须传 `self_intersect=true` |
| ③ | 开边 | 0 开边（闭合件口径） | `audit_mesh` → `totals.boundary_edges=0`、`objects[i].closed=true` |
| ④ | 法线 | **逐连通壳**一致朝外（不是"总 `signed_volume > 0`"） | `audit_mesh` → `objects[i].normals_state`（`pass`/`fail`/`unknown`/`n/a`）+ `normals_shells[]`（逐壳 `state`/`signed_volume`/`nested`）；⚠ `closed=false` ⇒ `normals_outward=null`（开放网格没有"整体朝向"这回事）；`normals_state=unknown` ⇒ **不给 pass**（无其它缺陷时 `state=degraded`，有缺陷时 `state=fail`，看 `normals_reason`） |
| ⑤ | 尺寸 | 关键 bbox 与 `spec.py` 偏差 ≤ 公差（军模级 ±3mm） | `audit_measure` → `items[].size_mm` |
| ⑥ | 浮空 | 0 悬空件（可见浮块 = 最长 bbox 边 ≥ 全模型 1%） | `audit_connectivity` → `gate.state=pass` **且** `floaters=[]`（⚠ 顶层**没有** `state`；**别拿"分量数=1"当判据** —— 贴而未焊天然是多分量）/ `audit_snap_floaters`（默认只报告）/ `audit_gate` 的 `state` |
| ⑦ | 穿模 | 无异常互穿；允许的隐藏交叠白名单化 | `audit_interference` → `verdict` + `volume_mm3`（⚠ `unresolved` = **判不了**，不是"无干涉"；贴合接触常给 `unresolved`）+ `audit_overlap` → `pair_count`（⚠ 贴合会 ≥1；`analyzed=false` ≠ 无重叠） |
| ⑧ | 隐藏交叠 | 逐接口交叠量对齐**本 spec 明文**的 `overlap_mm`（坑二：**无通用倍数 / 百分比 / 下限**；不改可见轮廓、不捅穿薄壳） | `audit_measure` → `pairs[].axis_overlap_mm`（**仅接口法线与世界轴一致且轴对齐盒适用时作粗筛**；旋转接口沿接口局部坐标量真实表面）+ `audit_connectivity`（同一对件若同时报浮空，"交叠"不成立） |
| ⑨ | 形体 | 固定机位对照图 + 数值 bbox（两条都要） | `qc_render_views`（固定机位 + `max_size=900`）+ `audit_measure`；**IoU 只判轮廓**，盲区见 §0.6.2 |
| ⑩ | 面数 | 对三角面预算 | `audit_scene` / `audit_gate` 的 `tris`（只看数，不看状态） |
| — | 证据留档 | 源一变即作废 | `fingerprint.digest` + `.blend` 的 md5 |

**MUST**：非破坏到导出阶段；对象一建就命名（GEO- 前缀）；blockout 与成品分离；布尔 / 导出前应用变换；
**多 agent 时先冻结 spec.py 与接口表**；每个件交付带数值证据。
**MUST NOT**：轮廓没认可就删 blockout；过早 apply 所有修改器；留默认名；没有比例参照就开始建模；跳过清理；
**用单张成品图验收形体**；**在法线未验证的前提下下穿模结论**；**拿单视 IoU 当"整体像不像"**。

### A.6.1 交接前必跑（P0-4）：三条命令 + 一张回执

照抄命令；**判据与字段一律查附录 A.6 那张表**（本节不重复门表）。

```python
# ① 单件 / 集合的网格健康（boundary / nonmanifold / degenerate / loose / self-intersections / normals）
blender_op(op="audit_mesh", args={"scope": "COL_Geo"})
# ② 出厂门：连通 + 包络（★ 装配口径；只有单件时请只用 ①）
blender_op(op="audit_gate", args={"scope": "COL_Geo", "envelope": [x0, y0, z0, x1, y1, z1]})
# ③ 穿模 / 干涉（逐对；设计上允许的隐藏交叠要白名单化）
blender_op(op="audit_interference", args={"a": "GEO-rungear", "b": "GEO-hull"})
# ④ 全场景初筛（★ 交付验收必须显式开自交检查：默认不跑 ⇒ state=degraded，拿不到 pass）
blender_op(op="audit_scene", args={"summary_only": True, "top_k": 10, "self_intersect": True})
```

> ★ **`audit_scene` 的自交开关（当前版本 实测）**：它按性能契约**默认 `self_intersect=false`**（便宜初筛），
> 这时无论场景多干净，回执都是 `state=degraded` + `clean=false` + `warn: "DEGRADED ≠ 通过"` +
> `hint: "要完整结论请用 self_intersect=true 重跑"` —— **"跳过检查"不许读成"没问题"**。
> ⇒ **交付/验收口径一律传 `self_intersect=true`**（代价按面数走）；只看"哪几个最脏"的日常初筛可以不开，
> 但那时**不能**把回执当门。

**验收回执模板 + 三条硬纪律见 §0.5.5**（含 `.blend` md5 与 `fingerprint.digest` 的写法）。

**三条口径（实测，别混）**：
1. `audit_mesh` 读**未求值的 `ob.data`** —— 未 apply 的修改器不算数（带 Mirror 的半个件报基础网格的 `verts=4 / boundary_edges=4`）；
   装配级的 `audit_connectivity` / `audit_gate` / `audit_measure` / `audit_interference` 走**求值网格**（Boolean 未 Apply 也算数）。要拿 `audit_mesh` 判"改完没有"，先 apply 掉相关修改器。
2. `ok=false` / `analyzed=false` / `state="degraded"` **都不是通过** —— 那是"没跑"或"没分析完"，不能读成"没问题"。
3. **`clean=false` 有两种成因**：`state=fail`（确有缺陷，看 `totals` 里非 0 的计数字段）或 `state=degraded`（没查完/判不出来：自交被跳过或抛异常、`normals_state=unknown`、逐壳分析超面数上限）。拿到 `clean=false` **先读 `state`**，再决定"改几何"还是"补查"。

### A.6.5 渲染 / 动画 / 长活（★ v7 新增，按《QBZ-191 全程分解视频》实测补）

> §0–§3 与附录 A.4–A.6 管的是**形状对不对**；这一节管**画面对不对、活跑不跑得完**。
> 两者的失败模式完全不同，而且渲染阶段的坑**更隐蔽**：
> 几何错了 `audit_mesh` 会红；**取景错了它只会安静地给你一张切边的图**。

### A.6.5.1 取景：不许用包围盒估算，必须逐帧投影自检 ★本节最高价值

**实测事故（QBZ-191 爆炸图，返工 2 轮）**：

| 症状 | 根因 |
|---|---|
| 4 张爆炸图全部切边 | 拿轴对齐 AABB 的 `dx/dy/dz` 估相机距离 —— **3/4 视角的投影范围与这三个数无关** |
| 取景差 **2.2 倍** | 改了 `obj.location` 却没刷依赖图 ⇒ `bounds_all()` 读到**爆炸前**的矩阵（按 949 mm 取景，实际 2129 mm） |
| 迭代发散到 `dist=6.1e15` | 手动解的**居中项符号写反**（该加不是减） |
| 同样发散 | 顶点抽样是**米**、包围盒是**毫米**，两者混算 |

**通则一：相机距离/视点一律按"投影后"的画面范围解，不按 AABB 解。**

```python
def cam_basis(direction):                       # d = 目标->相机；fwd = -d
    d = Vector(direction).normalized(); fwd = -d
    up = Vector((0, 0, 1))
    if abs(fwd.dot(up)) > 0.995: up = Vector((0, 1, 0))
    Z = -fwd
    Y = (up - Z * up.dot(Z)).normalized()
    X = Y.cross(Z).normalized()
    return d, fwd, X, Y, Z

def fit_view(bb, direction, lens=70, res=(1920, 1080), margin=1.18, points=None, iters=40):
    d, fwd, X, Y, Z = cam_basis(direction)
    tan_h = (36.0 / 2) / lens                                     # sensor 36mm
    tan_v = tan_h * (res[1] / float(res[0]))
    pts = points or [Vector((x, y, z)) for x in (bb[0], bb[1])
                     for y in (bb[2], bb[3]) for z in (bb[4], bb[5])]
    look = Vector(((bb[0]+bb[1])/2, (bb[2]+bb[3])/2, (bb[4]+bb[5])/2))
    dist = max(bb[1]-bb[0], bb[3]-bb[2], bb[5]-bb[4]) * 1.8 + 1.0
    target = 1.0 / margin
    for _ in range(iters):
        C = look + d * dist
        k, nx, ny, behind = 0.0, [], [], False
        for P in pts:
            V = P - C; dep = V.dot(fwd)                            # 沿视线正方向的深度
            if dep <= 1e-6: behind = True; break
            ax = V.dot(X) / (dep * tan_h); ay = V.dot(Y) / (dep * tan_v)
            nx.append(ax); ny.append(ay); k = max(k, abs(ax), abs(ay))
        if behind: dist *= 1.8; continue                           # 角点跑到相机后面
        dist *= (k / target) ** 0.85                               # nx,ny ∝ 1/dist
        cxm = (min(nx)+max(nx))/2; cym = (min(ny)+max(ny))/2
        look = look + X*(cxm*dist*tan_h) + Y*(cym*dist*tan_v)      # ★符号：加，不是减
        if k <= target*1.002 and abs(cxm) < 0.004 and abs(cym) < 0.004: break
    return dist, (look.x, look.y, look.z)
```

**通则二：摆好相机之后必须验，验的是"投影"，不是"看着差不多"。**

```python
# 逐帧取景自检：max NDC 必须 <= 1.0（=1.0 就是贴边）
sc.frame_set(f); bpy.context.view_layer.update()        # ★不刷依赖图 = 读到旧矩阵
mw = cam.matrix_world; C = mw.translation
X = mw.col[0].to_3d().normalized(); Y = mw.col[1].to_3d().normalized()
fwd = -mw.col[2].to_3d().normalized()
tan_h = (36.0/2)/cam.data.lens; tan_v = tan_h*(RES[1]/float(RES[0]))
for o in objs:
    for v in [o.data.vertices[i] for i in range(0, len(o.data.vertices), 14)]:   # ★步长=14，与 fit_view 同口径
        V = (o.matrix_world @ v.co) - C; dep = V.dot(fwd)
        assert dep > 1e-4, "角点跑到相机后面"
        worst = max(worst, abs(V.dot(X)/(dep*tan_h)), abs(V.dot(Y)/(dep*tan_v)))
assert worst <= 1.0, "切边：worst NDC=%.3f" % worst
```

> ⚠ **抽样密度必须与 `fit_view` 一致**。我第一次自检只取每件 20 个点，测出 `0.737`，
> 而真实值是 `0.847` —— **自检本身在骗我**。自检比被检对象松，等于没检。
>
> **实测口径**：静帧验收 `worst <= 1.0`；成片留白 `margin 1.12–1.24`（对应 `worst ≈ 0.80–0.89`）。

**通则三：单位先统一。** `kit.bounds_all()` 回 **mm**，`matrix_world @ v.co` 是 **m** —— 混算就得到 `dist=6.1e15`。
任何"顶点 / 包围盒"混用处先 `* 1000`。

### A.6.5.2 爆炸图 / 分解动画：位置、幅度、地板、顺序

- **改了 `obj.location` 之后必须 `bpy.context.view_layer.update()`**，否则 `matrix_world` 还是旧的
  （附录 A.6.5.1 事故 2 的根因）。对"每帧算包围盒"的动画尤其致命。
- **幅度先定"总跨度"，再按比例分配每件位移**，不要逐件手调。目标 **≈1.4–1.6 倍物体长度**；
  实测 2.2 倍（2129 mm vs 946 mm 枪长）时零件**小如星点**，统一缩放 0.42 → 1445×904 mm 才读得出骨架。
- **地板会吃掉整个画面**：分解件下坠到摄影棚地板以下（实测 Z 到 −1146 mm）。
  分解 / 内构镜头一律 `hide_render = True` 收起地板，用渐变世界当背景。
- **必须有一个"基准件"不动**，给观众参照系（我是上机匣）。
- **波次表里"具体名必须排在泛化名前"**：`bolt_carrier` / `bolt_cam_pin` / `bolt_catch` 都要排在 `bolt` 之前，
  否则 `bolt` 会把它们全吃掉。同理 `buffer_tube` 必须在 `buffer` 前、`trigger_guard` 在 `trigger` 前。
- **收尾必须打印未匹配清单**，`UNMATCHED []` 才算全件编排到了（否则会有件默默不动）。
- **缓动**：机械感用 **ease-out**（`1-(1-u)**2.4`），分 8 段采样打关键帧，比默认 Bezier 更像"脱开"。

### A.6.5.3 长活（>2 min）：默认必须能被打断 ★

**实测**：10 分钟渲染期间后端重启 ⇒ `blender_run(action="wait")` 回 `Error: terminated`，
作业变 `stale：pid 已不存在`。**这是常态，不是异常。**

**规范（每条都省过时间）**：
1. 输出按**帧号命名**落到固定 `outdir`（`seq_0001.png`）；
2. 出图前 `if os.path.exists(p) and not FORCE: continue` —— **存在即跳过**；
3. 提供 `--force` 重来。**"可续跑"是长活的第一属性，不是优化项** ——
   实测 301 帧的视频补渲 1 帧用 **6 秒**，而不是重跑 10 分钟；
4. 每 N 帧 print 进度 + **实测 s/帧 + ETA**；ETA 用**已渲帧数**算，不要用循环序号算（续跑时后者会骗你）；
5. **草稿与终稿必须分目录**：否则"存在即跳过"会把 480p 草稿当成 1080p 成品帧；
6. **作业句柄归属要认清**：`blender_run(action="submit")` 回 **job id**，用 `blender_run(action="wait"|"collect")` 收；
   拿它去 DSH 的 `job_output` 会回 `unknown job`（两套注册表）。

### A.6.5.4 渲染耗时：先测 3 帧，再排期

**实测模型**（Cycles/OptiX + 降噪，138 件 / 191k 面，全件每帧都在动，RTX 4060 Laptop）：

| 分辨率 | 采样 | 秒/帧 |
|---|---|---|
| 1920×1080 | 64 | 1.78 |
| 1920×1080 | 128 | 2.00 |
| 1920×1080 | 256 | 2.50 |
| 1920×1080 | 320 | 2.45 |
| 3840×2160 | 320 | 9.71 |

**关键结论：一帧里约 60% 是固定开销**（场景求值 + BVH 重建 + 降噪 + PNG 写盘）。
所以 **"降采样省钱"几乎无效**（320 → 64 只省 30%），**真正的杠杆是帧数 = 时长 × 帧率**；
分辨率接近像素数线性（4K ≈ 3.8 × 1080p）。**排期前先花 1 分钟渲 3 帧实测，不要套用别人的数字。**

⚠ **`use_persistent_data` 在 Blender 5.2 挂在 `scene.render`，不在 `scene.cycles`。**
包在 `try/except` 里会**静默失败**（我连续失败 **26 次**才发现）——
**任何 setter 都不许静默失败，必须回读校验**（这是附录 A.6 "静默空产出必须失败" 的同一条纪律）：

```python
sc.render.use_persistent_data = True
assert sc.render.use_persistent_data is True, "没生效：属性可能在别的对象上"
```

### A.6.5.5 视频：低帧率渲染 + 光流插值（省 3 倍，但必须先量帧间位移）

**判据不是"我觉得能动"，是"每帧位移多少像素"**：

```
px_per_frame = 单件总行程_mm / (时长_s × 渲染帧率) ÷ (画面宽_mm / 画面宽_px)
< 30 px/帧  ⇒ 光流插值基本无损
> 80 px/帧  ⇒ 开始撕裂 / 重影
```

实测（1080p，画面宽 ≈1450 mm 映射 1920 px）：最猛的件 **17 px/帧** ⇒ 10 fps 渲、30 fps 出，安全。

**必须做真值对照才算验收**：让渲染器把**"插值帧对应的真实时间轴帧"单独渲出来**当 ground truth，逐像素比。

| 对比 | PSNR |
|---|---|
| 源帧直通（验证链路无损） | **51.6 dB** |
| **插值帧 vs 真值** | **40.1 / 40.4 dB** |
| 编码后解码帧 vs 源 PNG | 43.0 dB |

残余误差集中在**高频边缘的亚像素混叠**（导轨齿、防滑纹）；**调大搜索窗口无改善**（40.13 → 40.20 dB）
⇒ **这是低帧率采样的固有代价，不是参数问题，别再去调参**。3× 放大目视不可辨。

```bash
# 单镜头连续运动用 scd=none，别让场景切换检测误判成剪辑点
ffmpeg -start_number 1 -framerate 10 -i seq_%04d.png \
  -vf "minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=none" \
  -fps_mode cfr -frames:v 900 -c:v libx264 -preset slow -crf 15 -pix_fmt yuv420p out.mp4
```
> ⚠ ffmpeg 7：`-vsync vfr` 与 `-r` 冲突（报 `One of -r/-fpsmax was specified together a non-CFR`），改 `-fps_mode cfr`。
> ⚠ 时间轴要多留 3 帧，否则 30 fps 输出差 2 帧凑不满 30.000 s。

### A.6.5.6 Blender 5.2 API 变更（实测，会直接报错）

| 症状 | 原因 | 改法 |
|---|---|---|
| `'Action' object has no attribute 'fcurves'` | 5.2 改 layered / slotted action | **能遍历，只是换了入口** → 见下方 A.6.5.6a（别退回手工采样） |
| `bpy_prop_collection[slice]: slice steps not supported` | `vertices[::n]` 不支持步长切片 | `[o.data.vertices[i] for i in range(0, n, step)]` |
| `CyclesRenderSettings has no attribute 'use_persistent_data'` | 属性移到 `scene.render` | 见附录 A.6.5.4 |
| `Scene.frame_set()` expected int, not float | 帧号必须整数 | `int(1 + round(t * fps))` |
| GUI 里 `open_mainfile` 后见空网格 | 用的是"用户当前视口" | 传 `from=` / `look_at=` 走自定义视角 |
| `module 'dsh_rt_kernel' has no attribute 'dsh_audit_api'` | 使用了旧内核属性，或缺少对应模块 | 后台作业预载 `workflow.audit`，在脚本中 `from dsh_blender_runtime.kernel import kit`，再以 `kit.api("workflow.audit")` 取模块。车辆示例见参考图 SOP §6.3 |
| `'Scene' object has no attribute 'node_tree'` | **5.0 起合成器改成节点组**（`scene.node_tree` 被移除） | `ng = bpy.data.node_groups.new("Comp","CompositorNodeTree"); scene.compositing_node_group = ng`；先 `ng.interface.new_socket(name="Image", in_out='OUTPUT', socket_type='NodeSocketColor')`，输出用 **`NodeGroupOutput`**（`CompositorNodeComposite` 已不存在） |
| `AttributeError: type ... is read-only` / `glare_type` 无效 | 5.x 把 Glare 的 **Type/Quality 变成 MENU 输入插座**，参数也进了 inputs | `gl.inputs['Type'].default_value = 'Fog Glow'`、`gl.inputs['Quality'].default_value = 'High'`、`gl.inputs['Threshold'] / ['Size'] / ['Strength']`；不要写 `gl.glare_type` / `gl.threshold` |
| `Error: Node type CompositorNodeMixRGB undefined`（同理 `CompositorNodeMath` / `CompositorNodeComposite`） | 5.x 合成器删掉了旧 Mix/Math/Composite | 合成器树里**改用着色器节点**：`ShaderNodeMix` / `ShaderNodeMath` / `ShaderNodeValToRGB` 仍可 `nodes.new`；叠加用 `CompositorNodeAlphaOver`，调色用 `CompositorNodeColorBalance` / `CompositorNodeCurveRGB` |
| `'CyclesMaterialSettings' object has no attribute 'displacement_method'` | 5.2 把它挪到 Material 本体 | `mat.displacement_method = 'BUMP'`（**不是** `mat.cycles.displacement_method`）；透明混合用 `mat.surface_render_method = 'BLENDED'`（枚举只有 `DITHERED`/`BLENDED`） |
| 控制台每帧刷 `Shadow buffer full (3040 / 2048)`，且 `scene.eevee.shadow_pool_size='4096'` **静默无效** | 阴影池是**枚举**且上限就是 `'2048'`（2 GB） | ① `scene.eevee.shadow_pool_size='2048'`；② 主力是**减投影灯**：`light.use_shadow=False`（点光/面光都算），只留 2–4 盏；③ 大场景再降 `scene.eevee.shadow_resolution_scale`；④ 一行跑完用 `K.light_hygiene(apply=True)`（v2.6 起常驻） |

#### A.6.5.6a 分层动作（layered / slotted action）的正确遍历方式 ★

**结论：`action.fcurves` 原生不存在，但 fcurve 完全可遍历、可改插值、可新建通道。**
不要因为拿不到 `.fcurves` 就退回"手工按缓动采样打关键帧"——那是更差的办法
（帧数暴涨、丢 Bezier 手感、改不动已有动画）。**"逐帧烘焙"是导出需求，不是 API 限制**，两者别混为一谈。

**实测环境：Blender 5.2.2 LTS。**

> ⚠️ **先破除一个陷阱**：某些扩展会给 `Action` 装一个 `fcurves` 兼容垫片
> （实测 `mmd_tools` 的 `compat/action_compat.py` 就是，类名 `ActionGroupsCompatibility`）。
> 它**只暴露第一个 channelbag**（源码注释原文："Only the first channelbag is used"）。
> 所以 **`hasattr(action, "fcurves")` 不能用来判断"是不是 4.x"** —— 有它也不代表全量可用。
> 判版本请判结构：`len(getattr(action, "layers", []))` 或 `action.is_action_layered`。

##### 结构硬约束（决定了你只能怎么写）

实测（5.2.2）：`action.layers.new()` 建第二个 layer → `RuntimeError: An Action may not have more than one layer`；
`layer.strips.new()` 建第二个 strip → `RuntimeError: A layer may not have more than one strip`。

**1 action = 1 layer = 1 strip = N 个 channelbag（每个 slot 一个）。**
所以"遍历会重复拿到同名通道"这种担心**不成立**；真正的风险是**方向相反的**——把不同 slot 误当成重复。

##### 三种取 channelbag 的入口

```python
import bpy
from bpy_extras import anim_utils

arm  = bpy.data.objects['骨架']
ad   = arm.animation_data
act  = ad.action
slot = ad.action_slot            # ActionSlot；identifier 形如 'OB' + 对象名（如 'OBO1'）

# ① 按 slot 取（推荐：明确只处理"当前对象自己那条"）
cb = anim_utils.action_get_channelbag_for_slot(act, slot)
fcurves = list(cb.fcurves) if cb else []          # ★ cb 可能为 None，必须判空

# ② 从 animdata 取"已分配 slot"的 channelbag
cb = anim_utils.animdata_get_channelbag_for_assigned_slot(ad)
fcurves = list(cb.fcurves) if cb else []

# ③ 遍历所有 slot（会拿到**其它对象**的数据，只在确实要全量时用）
for layer in act.layers:
    for strip in layer.strips:
        for sl in act.slots:
            c = strip.channelbag(sl)
            if c:
                ...   # c 属于 sl 这个 slot，不是"重复"

# ④ 另一种操作：确保某条通道存在（必要时创建）
fc = act.fcurve_ensure_for_datablock(arm, 'pose.bones["腕.R"].rotation_euler', index=0)
```

**①② 返回的是"已分配 slot 那一个"channelbag；③ 返回"所有 slot 的并集"。**
**多 slot 时 ③ 天然比 ①② 多，它们不是"同一批" —— 别混用。**

##### 可直接抄的 helper

```python
def action_fcurves(action, slot=None):
    """取 action 的 fcurve。

    slot 给定 → 只取该 slot 的 channelbag（推荐，语义最明确）。
    slot 为 None → 取全部 slot 的并集（按对象身份去重，不会丢数据）。

    兼容：4.x 走 action.fcurves；5.x 走 layered channelbag。
    注意：不要用 getattr(action,"fcurves") 判版本——扩展可能装了只暴露
    第一个 channelbag 的兼容垫片。
    """
    if action is None:
        return []

    # 5.x 分层结构优先判（结构判定，不是属性判定）
    if getattr(action, "layers", None):
        out, seen = [], set()
        for layer in action.layers:
            for strip in layer.strips:
                targets = [slot] if slot is not None else action.slots
                for sl in targets:
                    try:
                        cb = strip.channelbag(sl)
                    except Exception:
                        continue
                    if not cb:
                        continue
                    for fc in cb.fcurves:
                        # 按对象身份去重：不同 slot 的同名通道是**不同数据**
                        key = fc.as_pointer()
                        if key not in seen:
                            seen.add(key)
                            out.append(fc)
        return out

    # 4.x 及更早
    try:
        return list(action.fcurves)
    except Exception:
        return []


# —— 用法 ——
ad = bpy.data.objects['骨架'].animation_data
# 只改"当前对象自己那条"（最常见、最安全）
for fc in action_fcurves(ad.action, ad.action_slot):
    for kp in fc.keyframe_points:
        kp.interpolation = 'LINEAR'

# 要处理这个 action 的全部 slot 时，才省略第二个参数
for fc in action_fcurves(ad.action):
    for kp in fc.keyframe_points:
        kp.interpolation = 'LINEAR'
```

> ★ **不要按 `(fc.data_path, fc.array_index)` 去重。**
> 实测反例：两个对象共用一个 action（2 个 slot），两者的
> `pose.bones["腕.R"].rotation_euler[0]` data_path 完全相同，但数据不同
> （实测 `[0, 0.6]` vs `[0, 1.1]`，`as_pointer()` 也不同）。
> 按 data_path 去重 → 6 条变 3 条，**静默丢掉另一个对象的一整份动画**，且不报错。
> 这正是"没报错当通过"的典型陷阱。

##### 实测边界（都验过，可以依赖）

| 情况 | 结果 |
|---|---|
| `action_get_channelbag_for_slot(act, None)` | 返回 `None`，**不抛异常** |
| 传别的 action 的 slot | 同样返回 `None`，不抛 |
| `animdata_get_channelbag_for_assigned_slot(None)` | 返回 `None` |
| 已分配 action 但**还没打关键帧** | `len(slots)==0`、`action_slot is None` → ①返回 `None`，**直接取 `.fcurves` 会 `AttributeError: 'NoneType'`** |
| `action.layers.new()` / `strips.new()` 建第二个 | `RuntimeError`（1 layer / 1 strip 是硬约束） |
| 改 `kp.interpolation` 是否真生效 | ✅ 求值验证：Bezier `0.156/0.5/0.844` vs Linear `0.25/0.5/0.75`（与解析值一致） |
| 改完要不要 `fc.update()` | 不需要，实测不调也正确求值 |
| `fcurve_ensure_for_datablock` 建通道 | ✅ 返回 `FCurve`；**前置条件：action 必须已分配给对象**，否则 `RuntimeError: Assign action ... before calling this function` |
| `pose_bone.animation_data` | ✅ 不存在，`AttributeError`；动画数据在 **armature object** 上 |
| `ActionSlot.identifier` | 形如 `'OB'+对象名`（`'OBO1'`），shape key 是 `'KE'+名`，**不是**固定 `'OBA'` |

##### 验收判据（别用"没报错"当通过）

```python
fcs = action_fcurves(ad.action, ad.action_slot)
assert fcs, "没拿到任何 fcurve"
n = sum(len(fc.keyframe_points) for fc in fcs)
print(f"fcurves={len(fcs)} keys={n}")
# 多 slot 时要额外核对：每个 slot 的数量与真值是否分别对得上，
# 不能只看总数——总数对得上也可能是"一个多一个少"凑出来的。
```




**5.2 合成器最小可跑片段（Fog Glow 泛光；照抄即可）**：

```python
import bpy
sc = bpy.context.scene
ng = bpy.data.node_groups.get("Comp") or bpy.data.node_groups.new("Comp", "CompositorNodeTree")
sc.compositing_node_group = ng          # 5.0+：不是 sc.node_tree
ng.nodes.clear()
ng.interface.new_socket(name="Image", in_out='OUTPUT', socket_type='NodeSocketColor')
rl = ng.nodes.new('CompositorNodeRLayers')
gl = ng.nodes.new('CompositorNodeGlare')
gl.inputs['Type'].default_value = 'Fog Glow'      # MENU 插座，不是 gl.glare_type
gl.inputs['Quality'].default_value = 'High'
gl.inputs['Threshold'].default_value = 1.0
gl.inputs['Size'].default_value = 8.0
gl.inputs['Strength'].default_value = 0.45
out = ng.nodes.new('NodeGroupOutput')             # 不是 CompositorNodeComposite
ng.links.new(rl.outputs['Image'], gl.inputs['Image'])
ng.links.new(gl.outputs['Image'], out.inputs['Image'])
sc.render.use_compositing = True
```
### A.6.5.7 渲染 / 动画的验收回执

```text
【渲染回执】<镜头名 / agent>   <ISO 时间>
  取景    worst NDC = 0.804（<=1.0）   抽样=每 14 顶点   相机关键点 = 21
  分辨率  1920x1080   采样 320   实测 2.02 s/帧   帧数 301   总耗时 605 s
  连续性  全件已编排 UNMATCHED=[]   基准件 = upper_receiver（不动）
  续跑    存在即跳过：本轮补渲 1 帧 / 6 s
  ⚠ 不确定项：<如实列>
```

### A.7. 深水参考

需要超出配方的精度时读 `references/modeling-overview.md`（英文原文，含：bpy.ops.mesh 与 bmesh 两套 API 的选择规则、8 种基本体的专业选择、编辑模式工具箱逐条说明、bmesh 精度 API、硬表面 bevel-weight 打法、布尔工具箱、关键修改器、完整 bpy.ops.mesh 速查，以及作者自己标注的未完成项）。

什么时候去读：配方不匹配（需要 bmesh 级精度或自定义操作）；拓扑要求比平时严（动画可用、游戏 LOD）；性能敏感（foreach_set、批量操作）；要用到配方里没列的算子。

**`references/multiview-calibration.md`**（本技能自带）：三视图联立标定的可运行脚本（纯标准库，`--selftest` 自检）+ 判据表 + 取点规则 + "怎么知道标定是对的"的自证口径 —— 走 §0.6.1 时读它。

### A.8. 来源与许可

本技能由以下两个 MIT 许可项目的**建模流程部分**融合改写而成，工具调用一律换成本插件 6 个模型工具的直连链：

- **RobLe3/cc-blender-skill**（`blender-modeling` 及其 `references/overview.md`）——决策树、配方、坑表、深水参考
- **arjun988/blender-skills**（`blender-modeler`）——六步总纲、集合结构、修改器规则、清理清单、MUST / MUST NOT

完整归属与许可见同目录 `NOTICE.md`。上游原版面向 MCP，本版已改写为本插件 6 个模型工具的直连链。
