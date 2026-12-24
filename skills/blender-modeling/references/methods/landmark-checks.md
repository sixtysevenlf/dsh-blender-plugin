---
id: landmark-checks
kind: method
title: "关键点复投影和局部修形"
applies_to: "从 Blender 取对应点，区分焦距、姿态和模型误差"
not_for: "把拟合时使用的全部点当作独立留出集"
stability: draft
tags: ["reference","calibration"]
source: "R54 · multiview-calibration.md · 426–513"
---

# 关键点复投影和局部修形

<a id="landmarks"></a>
## 9. 同一视图的关键点复核

当轮廓重合但把手、孔、灯角、窗框、五官或旋钮仍可能偏移时，记录对应的关键点。**先在原参考上定点，再看候选**。标志点应能通过形状唯一指认，例如铰链圆心、缝线交点、口沿与中心线的交点。不要把反光点当作固定的几何点。轮廓切点会随视角变化，必须重新在各自投影中取点。

每视一份 `view_key=(视图编号, 原图宽, 原图高, 投影与裁切记录编号)`。最后一项关联保存的投影类型、相机内外参、根变换基准、像素宽高比、渲染比例和裁切记录。先检验实际视图相符，再传相同编号。代码只比较记录，无法自行识别照片的镜头。原点为图像左上边界，右下边界为 (W,H)，第一个像素中心是 (0.5,0.5)。

以下为独立的标准库复算片段。输入已核对的对应点、各点容差及本视图的参考跨度。用图纸公差投影值或**事先记录**的像素定位误差设容差。设为 `None` 表示只量不判。不可见点保留在目标清单里并标空，不删除难点。每张参考各算一次，不把相机拟合点和留出点混在一起。

```python
from math import hypot, isfinite

def landmark_errors(view_key, candidate_key, reference, candidate, span_px, tolerance_px):
    if view_key != candidate_key or len(view_key) != 4:
        raise ValueError("视图、投影或裁切记录不一致")
    view, w, h, setup = view_key
    if not (view and setup and w > 0 and h > 0 and reference and
            isfinite(span_px) and span_px > 0):
        raise ValueError("缺画布、关键点或有效的参考跨度")
    def point(p):
        if p is None:
            return None
        x, y = map(float, p)
        if not (isfinite(x) and isfinite(y) and 0 <= x <= w and 0 <= y <= h):
            raise ValueError("坐标越界或非有限值，请先检查画布")
        return x, y
    rows, unknown, outside = [], [], []
    for name, p in reference.items():
        p, q = point(p), point(candidate.get(name))
        if p is None or q is None:
            unknown.append(name)
            continue
        dx, dy = q[0] - p[0], q[1] - p[1]
        distance = hypot(dx, dy)
        tol = tolerance_px.get(name)
        if tol is not None:
            if not isfinite(tol) or tol < 0:
                raise ValueError("无效容差")
            if distance > tol:
                outside.append(name)
        else:
            unknown.append(name)
        rows.append(dict(name=name, dx_px=dx, dy_px=dy, error_px=distance,
                         span_pct=100 * distance / span_px, tolerance_px=tol))
    rows.sort(key=lambda row: row["error_px"], reverse=True)
    return dict(view=view, measured=len(rows), required=len(reference), rows=rows,
                worst=rows[0] if rows else None, outside=outside, unresolved=unknown,
                state="outside" if outside else "unresolved" if unknown else "within")

## 同一相机的音箱正面，外壳和指示灯都未移动，偏差发生在旋钮。
key = ("speaker_front", 1000, 800, "ortho_01_full")
ref = {"knob": (720, 450), "led": (800, 300)}
obs = {"knob": (732, 445), "led": (800, 300)}
result = landmark_errors(key, key, ref, obs, 800, {"knob": 3, "led": 2})
assert result["outside"] == ["knob"] and result["worst"]["error_px"] == 13
```

例中旋钮右偏 12 px、上偏 5 px，误差长度为 13 px，占参考跨度的 1.625%。先核对模型里的旋钮轴线与前板安装孔，再把该组特征往图中左下修。只有已知同平面尺度时才换算毫米。`within` 仅表示列出的点在各自公差内。缺失的可见部件另判缺件，不能用 `None` 隐去。把 `outside`、`unresolved`、`measured/required` 与最差点同时报告。

### 9.1 从 Blender 获取候选点

适用于完整画布、方形像素、未经过镜头畸变或合成变换的透视与正交相机。下例读取世界坐标。局部点先用求值后的 `matrix_world` 变换。使用同一帧求值，点应来自实际成品网格、轴心或已绑定的特征标记。先用深度图、可见性检查或原位叠图剔除被挡点，投影函数本身不检测遮挡。

```python
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

def project_point(scene, camera, xyz, canvas):
    r = scene.render
    if (camera.data.type not in {"ORTHO", "PERSP"} or r.use_border or
            r.pixel_aspect_x != r.pixel_aspect_y or r.resolution_percentage != 100 or
            tuple(canvas) != (r.resolution_x, r.resolution_y)):
        raise ValueError("需同尺寸完整画布、方形像素和 100% 输出")
    q = world_to_camera_view(scene, camera, Vector(xyz))
    if not (camera.data.clip_start <= q.z <= camera.data.clip_end and
            0 <= q.x <= 1 and 0 <= q.y <= 1):
        return None
    return q.x * canvas[0], (1 - q.y) * canvas[1]
```

当几何位置正确而投影点在图外，记录越界与画布信息，先检查机位和裁切。使用留出点时避免再用这些点调相机。若已据此改形，须标记它已参与调整。

### 9.2 把偏差变成一次可核实的修改

沿用音箱例。假设前板位于 XY 平面，相机从 +Z 正交看向原点，画面向右对应 +X，向上对应 +Y，1000 像素宽正好覆盖 1000 mm。旋钮中心在 (232, −45) mm，测得 Δx=12 px、Δy=−5 px。保持机位和指示灯不动，旋钮组件在板面平移 (−12, −5) mm，中心变为 (220, −50) mm。复投影应落到 (720, 450) px。真实作品同时检查安装孔、背后轴线和面板余量。若轴线属于锁定尺寸，先恢复该约束再查视图。

上面的一步换算仅用于已标定、同向的正交平面。斜视或透视时把对应像素的视线与已知安装面求交，或联合不同机位求解。没有深度依据时保留不确定性，不能用图上的像素差直接平移三维物件。

---

延伸阅读 · [三视图标定与独立复算](../methods/multiview-calibration.md) · [主形首检与独立复查](../methods/primary-form.md) · [阅读地图](../foundation/README.md)
