---
id: audit-coverage
kind: method
title: "检查回执、跳过项与测量边界"
applies_to: "选择与任务匹配的数值检查、复核覆盖和结果状态"
not_for: "把闭壳要求套给开放展示面，或把默认阈值作为项目公差"
stability: draft
tags: ["evaluation","audit"]
source: "R54 · 验收清单.md · 18–54"
---

# 检查回执、跳过项与测量边界

以下为 R54 已有工具的读数示例。调用前以当前 `catalog` 和对应帮助确认可用字段，按交付用途选择适用项。覆盖不足写明缺口，使用[例外判断](topology-intent-and-exceptions.md)处理特殊用途。

## 数值门（脚本跑，别交给模型）

| 验什么 | 调用（都走 `blender_op`） | 通过判据 |
|---|---|---|
| 单件网格健康 | `op="audit_mesh", args={objects:[…], summary_only:true}` | `state=pass`（= `verdict`）且 boundary / nonmanifold / degenerate / loose_verts / loose_edges 全 0；法线看 `normals_state=pass`（**逐壳**判，别只看总 `signed_volume`） |
| 全场景最脏 | `op="audit_scene", args={summary_only:true, top_k:5, self_intersect:true}` | `state=pass`；★ **不传 `self_intersect:true` 时默认跳过自交检查 ⇒ 只能给 `degraded`**，那不是通过；否则只看 worst 的 score |
| 装配连通（浮块） | `op="audit_connectivity", args={scope:"COL_Geo"}` | ★ 顶层**没有** `state` —— 读 `gate.state=pass`（或 `gate.verdict`）且 `floaters=[]`；`degraded` **不等于**通过；**别拿"分量数=1"当判据**（贴而未焊天然是多分量） |
| 干涉 / 重叠（三角级） | `op="audit_interference"` / `op="audit_overlap"` | `audit_interference.volume_mm3 ≈ 0` 且 `verdict="refuted"`；`unresolved` **不等于**通过（采样不够就判不了）；`analyzed=false` ≠ 无重叠；⚠ **贴合会给出 `pair_count ≥ 1` 与 `unresolved`** —— 设计接触要白名单化，别拿 `pair_count` 当穿模开关；**没给两侧来源时门记 `skipped` —— 跳过不是通过（见下面第 4 条）** |
| **展示拼接交叠** | `op="audit_measure", args={objects:[…], neighbors:true}` | 按项目接口表 `overlap_mm` 复核；`axis_overlap_mm` 仅在接口法线与世界轴一致且几何适用时作粗筛。旋转接口沿真实接口局部坐标量测表面，并复查浮空/异常互穿；不据此判结构连接强度 |
| 形状漂移 | `op="audit_drift"` | chamfer ≤ 约定阈值（默认口径 ≈ 最长边 2.5%） |
| 打印初筛 | `op="print_report", args={min_mm:…, max_angle_deg:45}` | `thin_samples_total=0` 且 `walls_ok=true`，并检查 `detail.walls.objects[]` 的分辨率/警告；阈值低于测量分辨率时结论不可信。`gate_run(preset="print")` 默认只查活动对象并会因此降级，多对象需逐件指定；这不构成完整制造认证 |
| 交付完整性 | `op="deliver_verify"` | md5 清单齐全、单位盒归一化、贴图随包 |
| UV / 材质 | `op="uv_stats"` / `op="material_scan"` | 有 UV 层且零面积 UV 面=0；材质非空、procedural 项已 bake |
| 形体 | `op="qc_render_views"`（**每视分开**）+ `audit_measure` + `clear_check` | 尺寸/间隙数字达标；IoU 见下 |

回执太大时先瘦身：`summary_only:true`、`top_k:N`（实测 40 对象场景 9,176 → 1,148 字符，判定不变）。

**四条口径陷阱（否则会把结论读反）**：

- ★ **三态，不是二态**：`audit_mesh` / `audit_scene` 顶层 `state`（= `verdict`）∈ `pass` / `fail` / `degraded`。
  **`clean=false` 有两种成因**：`fail`（确有缺陷，看 `totals` 里非 0 的字段）或 `degraded`（**没查完/判不出来**：
  自交检查被跳过（`self_intersect=false`）或抛异常、`normals_state=unknown`、逐壳分析超面数上限）。
  ⇒ 见到 `clean=false` **先读 `state` 与 `reason`**：`degraded` 要**补查**（`self_intersect=true` 重跑 / 看 `normals_reason`），
  **不许**当"没过"也不许当"过了"；`ok=false`、`analyzed=false` 同理都不是通过。
  法线也别只看聚合 `signed_volume`：它把**所有壳相加**，大正向壳 + 分离的小反向壳仍可能为正 ⇒ 看 `normals_state` 与 `normals_shells[]`（逐壳 `state`/`nested`），**`unknown` 一律不给 pass**（无其它缺陷时 `degraded`，有缺陷时 `fail`）。
- `audit_measure` 的 `axis_overlap_mm` 是**逐轴 AABB 重叠**（回执自带 `note: "bbox 级（不是三角级）"`）。
  仅在接口法线与世界轴一致且几何适用时可作粗筛；旋转接口必须在真实接口局部坐标中量测表面。
  全内含浮块也可能给出三轴正重叠，须结合连通与干涉检查；`volume_mm3` 是交集体积，不能代替接口深度或结构强度。
- `audit_mesh` 读**未求值**的 `ob.data`：未 apply 的修改器不算数；装配级 `audit_*` 走**求值网格**。两者别混。
- ★ **门包（`gate_run`/`gate_plan`）的顶层只看 `verdict` 三态**：`ok` 只在**每一门都真跑过且都过**时为 `true`。
  **任一门 `skipped` 或 `degraded` ⇒ 顶层 `degraded`（fail 优先）** —— `skipped` = 未配置来源 / 该门不适用
  （如 assembly preset 的 `no_clash` 没给两侧 objects），**跳过 ≠ 通过**：默认 `gate_run(preset="assembly")`
  判 `degraded` 是**正确行为**，要 pass 必须补 `overrides={门id:{args…}}` 或自己写 spec；
  回执 `coverage.all_gates_ran=false` 与 `skipped[]` 就是"哪些门没跑"的自证。
  同理 **判据为真 ≠ 证据可信**：`degrade_if` 命中（如 `print_report` 的 `min_mm` 低于测量分辨率
  `resolution_mm`）把该门判 `degraded`，回执 `echo` 里的真实字段就是降级证据。

---

延伸阅读 · [独立复核与交付回执](../recipes/independent-review.md) · [等比画布、照片叠图与分件证据](../methods/registration.md) · [阅读地图](../foundation/README.md)
