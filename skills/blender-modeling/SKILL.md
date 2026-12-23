---
name: blender-modeling
description: DSH Blender 插件自带的建模与验收技能（3.1.0-alpha.2.1）。用于从文字或参考图构建可编辑的 Blender 场景、迭代造型、装配与材质、制作白模、检查动画、渲染和导出。按需使用 OpenCV 图像量测与配准、时序跟踪、骨骼和碰撞分析及多通道渲染。用于对照原生 Blender 与不同插件版本的建模效果，按同一提示词独立创作并用统一视角评审。
license: MIT（融合自 RobLe3/cc-blender-skill 与 arjun988/blender-skills，见 NOTICE.md）
---

# Blender 建模流程

> **v3.1.0-alpha.2.1 · 2026-12-24**：配套插件 dsh-blender-plugin v3.1.0-alpha.2.1，6 个模型工具，plan 通道 36 个 family / 239 个 op，addon v2.1.1 / protocol 13。**默认 GUI 优先**：先开 GUI Blender + Connect；无头用于批处理/长活/全新场景，通过 blender_run 后台作业提交、按 id 收图与产物。
> **Alpha 2.1 · 结构复核版 R54**。先看本节，长文被省略时也按此执行。已有 GUI 场景先核实连接、归属与未保存改动，保留原件。批处理走 `blender_run`。不要擅自关闭、重置用户场景。

## 还原任务入口

**实物建模先读 [看图建模的实操笔记](references/实物建模实战.md) 全文。** 从原片找负空间和截面，做出可比较的第一版灰模。回转件和叠层物件先[分开量侧壁与口沿](references/实物建模实战.md#side-profile)，防止外框对上但壁高失真。若亮部成片消失或轮廓贴近背景，先按[灰模用光与边界复核](references/实物建模实战.md#clay-readability)分清照明和几何问题。支承、薄壁、遮挡或左右件在项目副本用 `references/object_fit.py` 检查实际位置，先复测最差局部再加材质。需要实件相连时，用 [整机接合检查](references/实物建模实战.md#joint-gaps) 从固定端找断开的部件组，再逐对复核必须直接接触的接口。倾斜零件接触平面时，另用 `references/plane_seat.py` 验证最低边缘和有限支承。直管侧接可参考[中空管鞍口建模示例](references/实物建模实战.md#saddle)。同一对零件有多个接点或接触面很薄时，先在灰模上用[分区测线](references/实物建模实战.md#contact-lines)逐处核对间隙与内部重叠，换测线复查后再收尾。物品按其真实构造选方法，不套用车身和轮组流程。

建筑、室外环境和宣传静帧，读 [静态场景的建模与摄影](references/静态场景与摄影.md) 全文。用大轮廓与留空决定构图，再补真实分件、材质和光照。检查工具只用于复查，展示任务先保证成图与可编辑模型。

**验收先看是否足够还原。** 先将未标注原片与同角度成图等比对照，再看灰模和第二角度。逐段检查主轮廓、内部边界、开口和遮挡。用户所指区域优先，明显不像就保留阶段稿返工。工具使用和网格检查只帮助定位原因。读还原 SOP §1.0、多视图 §10.11–10.13。旧工程自行建立独立 S7。

1. **读取配套方法。** 从回执的 `Base directory for this skill` 取根目录。`read` 用 `file_path`，去掉锚点，按标题分段读。将适用检查写入部件表，缺文档时注明范围并继续能做的检查。

   | 任务 | 相对技能根目录的文件 | offset / limit |
   |---|---|---|
   | 指定型号、精确还原 | `references/参考图通用还原SOP.md` 的首检与品类表 | 16 / 30 和 142 / 27 |
   | 指定车型、壳体返工 | 同一文件 §6.7–6.8 和 §10，造型、轮内接头、全件、漏面与轮廓 | 373 / 49、545 / 54、599 / 90 |
   | 开口、曲面、拼片 | `references/曲面算法.md` §8–9、§12 | 70 / 15、139 / 72、426 / 43 |
   | 画布、缩放、对应点 | `references/multiview-calibration.md` §10 | 515 / 40 |
   | 独立验收 | `references/验收清单.md`、还原 SOP §1.0、多视图 §10.11–10.13 | 1 / 14、63 / 54，另读 630 / 95 |
   | 整机通路、屏幕边界 | `references/曲面算法.md` §9.3 | 211 / 42 |
   | 主形首检、比图 | `references/multiview-calibration.md` §10.11、§10.3–10.10 | 630 / 65、553 / 77 |
   | 装配可见性、有机轮廓、取景 | `references/参考图通用还原SOP.md` §8 | 495 / 32 |
   | 后台检查、遮挡、相机边界、回转剖面 | `references/曲面算法.md` §10 | 239 / 120 |
   | 网罩、异形泵头、支撑接触、包边曲线 | `references/参考图通用还原SOP.md` §9 和 `references/曲面算法.md` §11 | 521 / 38 和 361 / 88 |
   | 拓扑、接触与连通数量记录 | `references/multiview-calibration.md` §10.6 | 583 / 20 |

   先执行 [主形首检](references/multiview-calibration.md#primary-form)。[独立验收旧工程](references/multiview-calibration.md#existing-inspection) 直接用 `vehicle_package.inspection` 建档和复查，免旧记录。不可仅对比外包框。
2. **先列依据。** 每项写原图位置、轮廓走向、两侧部件、应见的面或空隙、核对角度。区分版本、姿态、左右和推定。无图按规格核验。
3. **白模先查跨件轮廓。** 等比对齐并留独立测点。沿交界前后比较中段、峰谷、转折和遮挡。车辆先查 `vehicle_help`，按需用 `profiles_mm.rail_guides` 共用母线、`landmarks.contours` 量走势、`assembled.interface_checks` 查穿插。
4. **分开核验。** 实件存在、首命中、分缝可读性和装配净空分列。每次布尔或重建后看左右两侧，复查全部轮面、内衬、玻璃和骨架。开口复测背后遮挡，阵列测载体间距，薄片查中段。
5. **主形优先。** 新增凹口、缺层、内部件穿出先回 S2。未标定视角只看趋势。保留旧稿，按原机位复测同一区间和相邻接口。不靠暗色、遮片、换镜头掩盖缺陷。还原与装配均通过才换题。

阵列先验转角再复制。薄壁查多剖面。求值后查曲线尺寸、闭壳自交和接触法向间隙。按实际画幅核实四边及前后裁切。后台核实 `workflow.audit` 状态及未执行项。

白模、终稿及独立检查分别用 `node references/shape-check.mjs --primary evidence.json` 核验实测记录。`--primary-example` 看首检格式，`--example` 看通用格式，`--canvas` 查等比尺寸。输出局部最差区段与实物证据。按 [验收清单](references/验收清单.md#fidelity-check) 独立看图。

[通用流程](references/参考图通用还原SOP.md#workflow) · [品类选路](references/参考图通用还原SOP.md#categories) · [车壳专项](references/参考图通用还原SOP.md#shell-review) · [对照与复核](references/multiview-calibration.md#registration)。分册安装包的 §3–7 和附录在本目录 `HANDBOOK.md`。源码版接在 §2 之后。

## 0. 本机工具与通道语义（先读，这决定你怎么写代码）

### 0.1 当前工具面（6 个模型工具）

| 工具 | 什么时候用 | 关键点 |
|---|---|---|
| blender_session | 会话、归属与事务 | status / doctor 查状态，attach 连接目标实例，grant / revoke 管授权，action=txn 做快照和回滚。pause / resume 仅由人操作 |
| blender_op | 造型、检查、导出和参数搜索 | op=catalog 查 36 个功能族 / 239 条记录。vision_* 按主机能力执行，animation_report 读取 GUI 场景。另有 action=loop / opt / preset |
| blender_py | 改一步看一眼 | 在已 attach 的 GUI 会话里跑 Python，持久内核 K；see=true 回一帧；仅 GUI，重活转 blender_run |
| blender_see | 看一眼画面 | 仅 GUI 取帧：viewpoint=viewport/camera/custom、mode=frame/sequence，固定分档；不动用户视口 |
| blender_run | 批处理/长活 | 唯一作业入口：submit kind=render|headless 立即回 job id；status/wait/collect/cancel/list；action=tune 管渲染性能；超时不等于失败 |
| blender_inspect | addon 命令目录 | 默认 help 列出可执行只读命令；command=X args=Y 执行；写命令已删除，会回 wrong_tool |

**硬规则**：
1. **先查目录，不要猜 op**：blender_op(op="catalog")；单族 args={family:"audit"}；算子细节 <family>_help。写错 op 会回 did_you_mean，参数名错会回“不认识的参数”。
2. **区分会话与授权**。先确认目标实例与会话归属。共享场景时由所有者给协作者分配匹配的写作用域，读取无需写授权。遇到暂停、归属冲突或人工改动，先停止写入并检查状态。
3. **分开检查执行、质量和文件**。先查作业终态、退出码和错误日志，再读 ok、verdict、覆盖范围与 warnings。fail、degraded、unresolved 各自记录。成功写出文件仍要复核内容与交付门。
4. **数字必须可复算**：尺寸、px_per_mm、bbox、md5、IoU 要带来源；没有标定就不许把像素当毫米。
5. **后台算子。** 先看 [多片共边](references/曲面算法.md#patch-network) 和 [工具路径核对](references/multiview-calibration.md#vehicle-route)。车辆专用调用在 headless 预载 `assembly.vehicle`，用 `from dsh_blender_runtime.kernel import kit`、`v=kit.api("assembly.vehicle")`、`v("help", {})`。专用功能确实不适用时再用 `bpy.data/bmesh` 补足，说明原因。避免依赖 GUI 的 `bpy.ops`。

### 0.2 GUI 优先（默认）：交互回路 + 后台作业

- **GUI 回路**（人在 Blender 前）：blender_py / blender_see 走 addon，~50–100 ms/步；blender_see(mode="sequence") 看动画有没有动。
- **后台作业**（没有人看画面）：blender_run(action="submit", kind="headless", script=...) 立即拿 job id，再 wait/collect 收产物；渲染用 kind="render" 的声明式参数。**这是异步作业，不是同步交互。**
- **执行条件**。catalog 与 vision_* 按设计在主机执行，先用实际回执验证。依赖场景的操作需要 ready 会话，animation_help / animation_report 即使 dry_run 也需要。若网关返回 session_unavailable，记录该版本限制，不把未执行的检查算通过。
- **选择通道**。编辑已有场景先定位并附着目标 GUI。新建场景或批处理可直接提交后台作业。每次 headless 都是新进程，需要延续时显式传 file 或重新加载已保存的工程。GUI 中可复用场景，跨次 Python 调用按名称重新取得对象。

### 0.2.1 Alpha 2 的反馈与修正

先写清主体轮廓、主要比例、可见的结构关系和动作目标。白模阶段保存正面与斜侧面，核对最大的偏差。细化后用相同机位复查，记录观察、改动和复查结果。一次只改变需要验证的因素。

- **静帧**。先查 `vision_status`，`vision_analyze` 看曝光和边缘。`vision_compare` 的 `ref` 和 `candidate` 要像素宽高完全一致，检查早于 ROI 与 `align`。不同尺寸先做等比检查副本，保留原始画布。核对业务 `ok` 和实际掩膜。白底白模或透明件分割失效时用分件图和独立测点，勿用高 IoU 证明还原。
- **连续帧**。`vision_track` 的 frames 传有序图片路径。GUI 播放时用 `blender_see(mode="sequence", viewpoint="viewport", aspect="4:3", max_size=640, seconds=1, fps=4)` 观察画面变化。采样本身不推进时间线。要逐帧测量，用 `animation_report` 指定 objects、frame_start、frame_end 和 frame_step，单次不超过 240 个采样。按需给 bone_chains、contact_bones、intersection_objects。检查走过的距离、接触滑移、相交帧和采样后帧位恢复。无骨架时标明只评估了对象运动。
- **渲染与回读**。`blender_run(action="submit", kind="render", file="…", frames=[1,2], engine="CYCLES", passes=["beauty","depth","normal","object_index","alpha"])` 返回 id。用 wait 和 collect 取回结果，核对每帧清单后将 manifests 传给 `vision_pass`。检查深度、法线、遮挡与部件编号。缓存命中只描述重复渲染的耗时。
- **可选检测**。`vision_detect` 默认关闭。仅在用户同意、模型已配置且类别适用于题材时使用。检测框、网格面数、耗时和工具调用次数都不能代替对造型、细节与结构的判断。

### 0.3 单位与尺度（先定，后建模）

- 场景单位默认 1 BU = 1 m = 1000 mm（unit_settings.scale_length=1）；写代码前先读 scene.unit_settings。
- 所有尺寸用毫米写进 spec，再统一换算；不要一会儿米一会儿毫米。
- 装配 manifest / blockout / asm_scan 都用 mm 口径；导出前确认 units 字段。
- 参考图没有标尺时只能给像素比例；px_per_mm 必须由已知边长、标尺两端点或 img_calib 标定得到。

### 0.4 证据链与回执

每次关键步骤至少留一种证据：
- 画面：blender_see / blender_see(mode="sequence") / blockout 3 视图 / refsheet 4 视图；
- 数字：audit_mesh / asm_scan / gate_run / visualreport_report / eval_run；
- 文件：manifest/md5/GLB/FBX/OBJ/MP4。

回执里优先看：verdict、top_defects、failures、counts、gate、coverage、warnings、honest_limits。不要把 warnings 当通过。

## 0.5 多 Agent 并行建模的分工范式（★ 做大件必读）

先区分同题评测与协作装配。以下 0.5.1–0.5.4 只用于多人合做同一件作品。

### 0.5.0 同提示词下比较建模效果

若设无插件基线，由单独的创作者在隔离用户目录中用 Blender 工厂设置和原生 bpy 建模，不加载插件或这份 Skill。给它相同的创作原文、看图条件和改稿次数。对每组都按实际输出锁定前两次成图（首稿加一次改稿时），只有没生成可评画面的执行错误才允许重试。额外修改单列，不替换计分稿。

1. 各版本收到逐字相同的创作提示词和同一组参考素材。锁定模型与思考档位、Blender 版本、可用资源、修改轮次和验收规则，记录插件提交、随包技能版本与本地补丁。
2. 每个版本、每道题、每次重复都从独立上下文与空工程开始。自由选择造型方法、工具和修正方案。禁止互看或复用另一组的代码、几何、构图、生成种子和中间产物。不发统一建模脚本或预制构件。
3. 保存首轮与最终成品、脚本、工具调用和失败记录。成品冻结后，才可使用共用的只读检查与复渲脚本。保留作者原图，另用统一机位、光照、尺度规则和灰模多视图检查真实造型。
4. 隐藏版本并打乱顺序，按提示满足度、轮廓比例、结构可信度、细节与材质、构图和可编辑性评分。单列缺陷、未交付与样本量。对照结果只适用于本批工作流。相同脚本的跨版本重放只报告兼容性和性能。

### 0.5.1 先冻结确认过的接口

- 主作者维护同一份规格。先锁单位、项目与局部坐标、实测轴位、安装面和部件归属。未证实的壳体、顶线与开口留可调范围。避免把初猜曲面当成永久接口。
- 记录分件名、父级、允许交叠与修订号。主件变化时只重查受影响的轮组、玻璃、内饰及支座。已通过的独立模块不因主壳返工而重做。
- 在已获授权的协作中，主作者先对照主形。其他成员可并行做独立件，依赖壳线的部分先做安装代理。各自的 `pass` 仅对所测对象有效。

### 0.5.2 写作用域协议（谁写哪个文件）

每个 builder 只写自己的 .py 和对象前缀。共享 GUI 时由所有者调用 blender_session(action="grant", session_id="…", target_agent_id="…", scopes="prefix:Part_")。装配前用 K.route_collections 归位。不要让两个 agent 同时写同一份 .blend 或同一批对象。

### 0.5.3 并行期无法互测 = 固有代价

并行期间各件只能做“单件自证”（audit_mesh + 尺寸/bbox + 单件渲染）；接口对不上是正常的，靠装配后复检消化：
1) asm_manifest 校验清单（id/文件/md5/接口帧/allow 列表）；
2) asm_scan 全对全分类（clash / hidden_ok / contact / gap / float / contained / unresolved）；
3) asm_repair(policy="safe") 只做低风险平移/吸附；布尔/缩放等高风险动作交人工确认；
4) asm_gate 用 manifest 连接图判浮空/接口偏差；export_allowed 只在 pass 时为 true；
5) asm_export 导出 GLB/FBX/OBJ + manifest + merge_ledger。

### 0.5.4 并行反模式（实测踩过）

- 各 agent 自造常量、自写验收判据 → 合并时件对不上，且没人能复现；
- 用“看起来接上了”代替数字 → 穿模/悬空被眼睛放过；
- 在未判连接关系时直接 Boolean/Weld → destructive_guard 会拦；先注册连接/接口；
- 把 hidden_ok（设计内隐藏交叠）当穿模修 → 先读 manifest 的 allow 列表。

## 0.6 参考图驱动的形体还原（“像不像”的关键）

### 0.6.1 先量，再建

1. 看原图并用 `img_digest` 记分辨率、轮廓和图像摘要。用 `img_probe` 查行列剖面，`img_crop` 看细部。反光、阴影、透明件与遮挡边界要对照原图。
2. 用 `img_calib` 分视图标定，再用 `img_measure` 量已知尺度下的点距。正交图也可能各有缩放。单应只校正取点平面。无可靠标尺时保留比值和像素，设计暂定值与实测值分列。
3. 记录投影、机位、分辨率和裁切。关键点复投影见 [多视图标定 §9](references/multiview-calibration.md#landmarks)。

### 0.6.2 轮廓反推：shapesolve

参数化形体（盒体/支架/车壳基础体）可按参考图轮廓反推尺寸：
- 输入：setup 代码（定义 apply(p)）、参数区间、views（ref/from/look_at/ortho_scale）；
- 原理：正交解析投影 + numpy 三角形光栅化，不渲染、不依赖 GUI/timers；
- 输出：best/逐视 IoU/敏感性（strong/weak/unidentifiable）/可复现脚本；
- 边界：只比轮廓并集；ortho_scale 是绝对对齐，写错会整体判错；参考图必须同相机参数生成。
- 拟合结果必须用**另一条通路**复核（blockout 渲染 + visualreport 或直接量尺寸），不能拿训练目标当验收。

### 0.6.3 白模与参考包：blockout

- blockout_base：声明式 parts（prim/size_mm/at_mm/rot）→ 低模 + 3 视图 + GLB；默认 Workbench、单白材质、mm/锚点。
- blockout_batch：批量 N 件，适合给视频模型做基础白模。
- blockout_refsheet：前/侧/顶正交 + iso 透视 4 视图 + 2x2 拼图 + refsheet.json（units/bbox/forward_axis/camera/fps）+ 可选内嵌转台；给 Seedance 这类视频模型做参考包。
- blockout_turntable：绕 Z 轴 orbit，Blender 内置 FFMPEG 出 MP4/H264；MP4 无 alpha；没有 FFMPEG 构建时回退 PNG 序列并标 degraded。
- 白模不是高模：细节仍走 shape/vehicle/human/sculpt 等现有通路；白模只负责形体比例与镜头参考。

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

## 0.7 建模类型 → 工具指路（★ 动手前先查这张表）

| 我要做什么 | 首选 | 备注 |
|---|---|---|
| 不知道该用什么 | blender_op(op="catalog") | 36 个 family / 239 个 op；单族 family=... |
| 基本体/分面硬表面 | bmesh / geo primitives + bevel | 分面件不要 SubSurf |
| 光滑硬表面 | 先定主面，再按边界选择支撑线、局部倒角或细分 | 用反射与剖面检查曲率，勿给所有物品套同一半径 |
| 布尔开孔/切割 | 后台用 `kit.api("geometry.geo")` 的 `boolean` | 这是模块函数。先备份并指定 `delete_cutter=False` 保留切割体 |
| 重复阵列 | Array / 参数化 generator_* | 节距/弦长写进 spec |
| 曲线/管路/线缆 | sweep_build / shape_* | 先算弯折半径 |
| 有机/雕刻 | sculpt_*（numpy 位移笔刷） | 不用 bpy.ops.sculpt.brush_stroke |
| 人形/头型 | human_* / face_* / shape_* | 先量头身与五官位置，再检查轮廓和解剖连接 |
| 车辆/车壳/赛车 | §0.7.2 → vehicle_spec 或 vehicle_sections | 先定轮轴与车舱，按车型选车壳、分区或分件放样 |
| 参考图量比例 | img_digest → probe/measure → calib | 无标定不写 mm |
| 轮廓反推尺寸 | shapesolve_solve | 拟合后换通路复核 |
| 白模/视频参考包 | blockout_base/batch/refsheet/turntable | 4 视图 + MP4 |
| 多件装配 | asm_manifest → scan → repair → gate → export | 先冻结 manifest |
| 穿模/悬空 | asm_scan / asm_repair / asm_gate | hidden_ok 不是穿模 |
| 同机位像不像 | visualreport_report / qc_render_views | 同机位才可比 |
| 网格毛病 | audit_mesh → fix_repair → audit_mesh | 没修动会回 ok=false |
| 打印检查 | print_report | 低于分辨率会警告 |
| 交付 | asm_export / deliver_export + gate_deliver | 门不过不交付 |
| 参数搜索 | blender_op(action="loop") | 收敛后换通路复核 |
| 判断动画动没动 | blender_see(mode="sequence") | 逐帧 hash + 图 |
| 项目级验收 | gate_run / eval_run | verdict 三态 |
| 参数化曲面（放样/扫掠/补片） | surface_loft/sweep/patch → tessellate → validate → export | 纯 bpy+numpy；细节见 references/曲面算法.md；M3 fit、M5 blend/offset 未实现 |

### 0.7.1 曲面算法（surface_*）—— 有曲率、要可复现的形体

适合：截面放样（瓶身/罩壳/机身段）、沿路径扫掠（管/梁/裙边）、四边补片（过渡面）。
不适合：基本体/分面硬表面（用 bmesh/geo+Bevel）、有机雕刻（sculpt_*）、需要 G2/CAD 偏置（需 OCCT）。

`surface_loft / surface_sweep / surface_patch` 成功会直接建网格，取回 `object` 交给 `surface_validate`。仅在重采样规格或另建求值副本时调用 `surface_tessellate`，避免双层重合。按交付需求导出。

硬规则：
- fail 不静默成 pass；degraded 是「没测成」，不等于通过；
- 开放曲面（patch）厚度 n/a，不是 fail；
- 先量参考图（img_*）再写 sections，不要凭感觉写 mm；
- 曲率/厚度是离散近似；交付前仍要过 gate_*（三态）；
- M3 fit、M5 blend/offset 未实现（明确 ok:false），别假装能用。

变化截面的车身、外壳和翼面见 [曲面算法 §8](references/曲面算法.md#variable-section)。

### 0.7.2 车辆建模 · 从轮心到成车

**先定范围。** 只要车壳就用轮心和轮胎包络定位，不额外交付整车。近景壳体按 SOP §6.7 区分机盖、翼子板、座舱和尾部截面，侧窗、灯腔、进气口都要有深度。活动件先定枢轴与行程。多主体分开框取灰模，再检查同场尺度。

1. **确定轴向与来源。** 查 `catalog` 的 `vehicle`、`clearance` 族和 `vehicle_help`。车辆生成器局部坐标为车头 x=0、朝 -X，+X 指向车尾，Y 横向，+Z 向上。按 1 BU = 1 m 在独立工作空间生成，参数用 mm。按车长定位的横向切缝完成后，再整车转入项目轴系。保留现有工程的单位和坐标。
2. **先摆轮，后定舱。** 明确车长宽高、前悬、轴距、轮距、胎外径与胎宽。用轮心和地面约束前后轴。平地刚性圆胎在 z=0 接地时显式设 `wheel_sink_frac=0`，默认 0.15 会下沉。侧视看轴距与车顶弧线，前视看轮距及座舱内收，俯视看翼子板、肩宽和前后收束。三者协调后再细化。
3. **按输入选路。** 规格驱动的封闭四轮车用 `vehicle_spec → vehicle_package → vehicle_base` 起白模。标定三视图用 `vehicle_sections` 查站表与宽度来源。相似断面用 `vehicle_loft`。变化断面查 `vehicle_help.profiles_mm`，按 SOP §10 分片；无该能力用 `surface_loft` 或 `surface_patch`。皮卡分驾驶室与货箱。开轮赛车分单体壳、鼻锥、侧箱、翼面、外露悬架和轮组，按真实分件选算子。单张透视图只锁可见比例，未测尺寸标为假设。
4. **检查形体再分件。** 在低掠角反射下沿肩线、轮眉、门槛检查凹陷和折痕。先修截面，再做窗洞、柱、玻璃、门缝和灯组。车窗内有实体壳挡住视线时先处理开口。保留车壳修改前的副本，给新对象唯一名称，同名重建会替换原件。
5. **复查最终几何。** 核实真实轮胎清单，逐轮查接地、同轴、`clear_check` 净空和上下半圈的首个可见面。壳体、轮衬、轮胎或悬架变动后重查。按任务覆盖极限与中间姿态。按 §10.3–10.13 查胎肩、轮辐分叉落座、轮内穿插、内埋与虚接、车壳覆盖。重开核原面与求值面、左右件、窗肩与实拍轮廓。按多视图 §10.7–10.8 查漏面、贴合面和交叉分区。侧视核座舱，前后用斜视灰模核灯口、鼻翼、尾面回卷、前唇、翼面、扩散器流道和各自安装点。

车型分支、可复算的 SUV 规格、后台脚本和故障处理见 [参考图通用还原 SOP 第 6 节](references/参考图通用还原SOP.md#vehicle)。只做检查时读 [验收清单](references/验收清单.md#vehicle-check)。

## 0.8 交付与验收（先读这一节，再写最后一步）

交付前按顺序：
1. 先查 audit_mesh，多件再核 asm_scan 和接口。按约定跑 asm_gate / gate_run。
2. 有同机位参考时做 visualreport_report，有文字或尺寸时核对相应约束。统一复查灰模和成品材质。
3. 按用户需要保存工程或用 asm_export 导出，需要参考包时再做 blockout_refsheet。
- 门不过（verdict≠pass）不交付；degraded 要补证据，不许当通过。
- 交付物必须有 manifest（units/bbox/objects/md5）+ 回执 + 限制说明；没有 md5 的“交付”不可复现。
- 非合并的 asm_export 若 gate 非 pass：文件会写出但 verdict=fail + warnings，不可直接当出厂件；合并导出门不过不写盘。
- 拓扑改动前先 txn.snapshot / gate_checkpoint；对象级 mark/revert 不含拓扑。

## 1. 架构优先：这个插件就是建模流程本身（强制）

> 这一节不是建议，是**返工判据**。AI 建模必须跟着插件架构走：先查能力目录，再用 plan 通道的 op 做，每一步拿回执，最后用同一条链验收。不要绕开插件自写一套几何/验收。

### 1.1 唯一正确的调用顺序

任何建模任务，从第一分钟到交付，默认按这个顺序：

1. **看现状**。确认新建还是修改已有场景。已有 GUI 场景从 blender_inspect 的只读目录确认可用查询，后台新建任务先核对输入和单位。参考图草稿阶段按 SOP 只做定性拆分，进入几何检查后再跑 audit_scene。
2. **查目录**：blender_op(op="catalog")；不确定就单族展开 args={family:"..."}；算子细节 <family>_help。
3. **定流程**：按 §2 状态机选阶段；把阶段、输入、验收门写进任务卡。
4. **选通道**：GUI 在就用 blender_py / blender_see 跑交互；GUI 不在就 blender_run 提交 headless 作业；plan op 在 GUI 会话里用 blender_op 执行。
5. **执行一个可验证的小步**：优先 plan op；没有对应 op 才写 bpy/bmesh；每步尽量带回图片或数字。
6. **读回执**：先读 verdict，再读 top_defects / failures / warnings / next；不要只读 ok。
7. **复核**。检查单件和装配，按 §0.8 选参考图或尺寸复测，核实约定的检查结果。
8. **交付**：asm_export/deliver_export + manifest/md5 + gate_deliver；产物与回执一起留档。

**生成器的适用范围见 §1.6。** 按实际构件选算子。目录中的名称相近时，先核对它能否表达该结构。车壳生成器只负责主体体量，窗框开口、弧形门缝和独立悬架等未覆盖细节按 §1.6 精修，并返回插件检查。

### 1.2 三条铁律

**铁律 A：op-first。**
- 有 plan op 就不许手写等价几何/检查。比如装配干涉先 asm_scan，不要自己写 BVH 采样；参考图量尺寸先 img_digest/probe/measure，不要自己读像素猜。
- 用支持目标拓扑的 blockout / shape / vehicle / human / sculpt 生成器建立基线。先核对部件和连接，再补局部。模板无法容纳真实轴组或开口时，按结构拆件，记录模板限制。
- 写 op 前先查 <family>_help 的参数表；参数名写错会回“不认识的参数”，照提示改，不要猜第二遍。

**铁律 B：evidence-first。**
- 每一步至少一种证据：图（blender_see / blockout views / refsheet）、数字（audit/asm/gate/visualreport/eval）、文件（manifest/md5/GLB/FBX/OBJ/MP4）。
- “看起来对”不是证据；没有数字的“完成了”一律视为未完成。
- 数字必须带来源：px_per_mm 来自哪次标定、bbox 来自哪个 op、md5 来自哪个文件。

**铁律 C：verdict-first。**
- audit/gate/asm/visualreport/eval 都是 pass | fail | degraded 三态；degraded 是“没查完/证据不足”，不是通过。
- 只看 ok 会误判：ok=true 只表示程序跑完；结论在 verdict/state 里。
- gate 里 skipped 也会把顶层压成 degraded；跳过不是通过，必须补参数或显式记录为未检查。

### 1.3 回执怎么读（弱模型最容易错的地方）

优先级固定：
1. **verdict / state**：pass/fail/degraded；
2. **top_defects / offenders / failures**：最该改的 1–5 项；
3. **next / hint / fix_hint**：下一步命令或修法；
4. **counts / coverage / warnings**：查没查全、有没有降级；
5. **detail / 全量 JSON**：需要复算时再下钻，不要一上来读几万字。

plan 通道返回 receipt.v2 信封（contract/op/verdict/summary/top_defects/next/images/provenance）。大结果会被截断，完整结果用 out_json 落盘或看 results/；不要因为文本截断就认为 op 没结果。

### 1.4 GUI 优先；无头用后台作业

- 编辑已有工程先确认 GUI 会话。全新场景、批处理和长渲染可直接提交 blender_run。
- GUI 交互用固定会话：一次 attach，后面 blender_py / blender_see 都在同一会话里做；不要反复重连。
- 后台作业小步提交：submit → wait/collect 拿日志与产物；长渲染/批量用 kind="render" 的声明式参数。
- 每步 see 50–100 ms 是正常；几秒说明走错通道或会话未 ready。
- 长活（>1 min/长渲染/批量）只走 blender_run；GUI 回路只做小步验证。

### 1.5 spec / manifest 是架构的合同

- 建模前先有 spec（尺寸、单位、接口、验收门）；并行前先冻结，所有人只读。
- 多件装配必须有 manifest（id/文件/md5/接口帧/allow 列表）；asm_scan/asm_gate/asm_export 都以它为准。
- 装配前不知道接口关系就写 manifest；不要用“看起来接上了”代替接口表。
- manifest 里的 hidden_ok/allow 是设计内隐藏交叠；不是穿模的免罪符，扩大 allow 必须有理由。

### 1.6 什么时候可以写 bpy/bmesh

- catalog 无对应 op（先用 catalog + help 证明）；
- 需要 op 没暴露的局部编辑（例如某个面的微调），且对象/选择状态明确；
- 生成器/plan op 已经给出基线，只做局部精修。

写 bpy 的约束：
- headless 里优先 bpy.data/bmesh，慎用依赖 screen/context 的 bpy.ops；
- 每段代码要可重跑、少依赖选择状态；对象按名字取，不要靠“当前选中”；
- 写完立刻回 audit_mesh 或对应门，不许跳过；
- 拓扑改动前 snapshot/checkpoint；不要在没有回退点的情况下 Boolean/合并。

## 2. 标准建模状态机（每一步都有输入/输出/门）

### 2.1 阶段总览

| 阶段 | 目标 | 主要工具 | 出门条件 |
|---|---|---|---|
| S0 规格/草稿 | 定范围、单位、接口、验收门 | 任务卡 + spec.py / manifest.json | 字段完整、无 mm 级臆造 |
| S1 参考量测 | 锁定可验证约束 | 读规格或 img_digest → img_calib → img_measure | 标尺有依据，缺图按文字与比例核对 |
| S2 白模/基线 | 核主形和空间关系 | blockout_base、shape_*、vehicle_*、human_* | 跨件中段、负形、遮挡与截面独立核准，主形未决不进精修 |
| S3 形体精修 | 按部件控制截面、开口和连接 | shape_loft、surface_loft、sculpt_* | 脱离贴花可辨认，分件独立隐藏和新角度复查成立 |
| S4 细部与材质 | 分件、软硬过渡、边缘、表面尺度 | geo、sculpt、uv、sweep、material | 局部连接可信，材质分界贴合几何 |
| S5 单件体检 | 基础与求值网格分开 | audit_mesh、uv_stats、print_report | 记录同岛和跨岛自交，按实际覆盖判定 |
| S6 装配 | 清单/扫描/修复/门 | asm_manifest → asm_scan → asm_repair → asm_gate | gate verdict=pass；clash/contained/float 已解释 |
| S7 对照与质量复核 | 对应参考、独立视图和局部 | visualreport_report / qc_render_views | 两项分列，未核实处标 unresolved |
| S8 交付 | 导出/参考包/账本 | asm_export / deliver_export / blockout_refsheet/turntable | manifest+md5+gate 回执齐全 |

不要跳阶段。S2 没白模就做 S4 细节，返工率最高；S5 没体检就进 S6，装配门会把问题放大。

### 2.2 任务卡（开工先填，不超过 10 行）

    目标：一句话（做什么、给谁用）
    单位/坐标：项目单位、局部前向和上轴、交付时的根变换
    交付：GLB / FBX / OBJ / blend / MP4 / 图
    参考：图路径 + 是否已标定 px_per_mm
    主要件：部件、辨识特征、遮挡和空隙、材质边界
    接口：谁和谁相接、公称间隙、允许交叠
    验收门：audit_mesh / asm_gate / gate_run / visualreport / eval
    禁用：不要做的事（如不要布尔、不要改材质）
    预算：时间/面数/分辨率

没有任务卡就开始建模，等于没有合同；后面所有“像不像/合不合格”都无法判定。

### 2.3 每阶段的证据产物

- S1：参考图与标定依据，或文字与给定尺寸表。
- S2 保留无涂装样、独立测点、跨件最差区间和留出视图。
- S3：最差局部复测、部件到对象的映射与隐藏检查。
- S4：修改器栈说明 + 布尔/阵列参数 + audit_mesh；
- S5：audit_mesh 回执（state/各计数/法线逐壳）；
- S6：manifest + asm_scan + asm_repair 计划 + asm_gate；
- S7：同机位对照或规格复测、最差局部改前改后、独立检查视图和未核实项。
- S8：按交付要求保留清单、文件摘要与适用的门回执。参考来源、未核项和主形复核分列。

证据不齐的“完成”只是半成品；不要交给下游。
