---
id: surface-openings
kind: method
title: "凹腔、贯穿口和通路"
applies_to: "沿真实剖面和多条有限射线确认遮挡深度与通路"
not_for: "用单条射线判全开口、光学透射或真实气动性能"
stability: draft
tags: ["surface","assembly","visibility"]
source: "R54 · 曲面算法.md · 138–238"
---

# 凹腔、贯穿口和通路

<a id="recess"></a>
## 9. 如何区分凹腔、开口和贴面

**先看要复现的边界。** 贴花只改变颜色。孔洞有内轮廓，盲腔有口沿、侧壁和后壁，通孔能看到后方。灯组的装饰线、外罩与发光体可以沿原表面铺设，但灯腔本身应由前脸和翼子板共同让出空间。壳体切开时保留原件，先局部建回边和凹面，再检查反面有没有被误切。

**检查三件事。** 在临时检查副本内移除或隐藏贴面和遮挡物。观察两侧轮廓与截面。对照已知深度方向量口沿和后壁差。再从斜角看遮挡次序。盲腔不能以一块稍向外浮起的黑色面片交差，真实封闭的装饰槽也不应被强行做成通风孔。检查时隐藏的对象在完成后恢复。

### 9.1 对求值网格量射线深度

以下补充检查适用于指定的一组网格。传世界坐标下的起点和朝物体内部的方向，读最近命中距离，单位为场景长度单位。每侧各选靠近入口的口沿点，另取内部的多个点。曲面上要先建立同一局部切平面，从该面等距发射平行射线，扣除背景曲率或按相邻截面复核。用最终求值后的对象，不把参考代理、原版备份、切割体和装饰贴面算入。物体有实例时须显式取得实例及其变换，当前片段仅验证非实例网格。

```python
import bpy
from mathutils import Vector

def nearest_shell(objects, start, direction, reach):
    start = Vector(start)
    axis = Vector(direction)
    if not objects or axis.length < 1e-10 or not (reach > 0):
        raise ValueError("缺少对象、射程或有效方向")
    axis.normalize()
    graph = bpy.context.evaluated_depsgraph_get()
    hits = []
    for name in objects:
        ob = bpy.data.objects.get(name)
        if ob is None or ob.type != "MESH":
            raise ValueError("需要真实网格对象 " + name)
        ev = ob.evaluated_get(graph)
        world = ev.matrix_world.copy()
        inv = world.inverted()
        origin = inv @ start
        segment = inv.to_3x3() @ (axis * reach)
        ok, hit, normal, face = ev.ray_cast(origin, segment.normalized(), distance=segment.length)
        if ok:
            depth = ((world @ hit) - start).dot(axis)
            hits.append((depth, name, face))
    return min(hits) if hits else None
```

例如同一局部平面上，左右两侧口沿命中距离均为 40 mm，中心区命中 65 mm，沿指定方向的凹入为 25 mm。若三处均约 40 mm，先查有没有残留的同形底壳或未经切除的封口面。未命中可能源于通孔、射程不足、未选中后壁或射线偏离。用背面和多条剖线交叉核实，不能把 `None` 当作通孔通过。局部量测只能说明所选点附近的深度，不能确认整件形状。

### 9.2 变宽导流条、翼片与密封条的首次试建

先在主装配外验证一条最短、最长和端部转向最大的导流条。将路径、宽度样本、厚度样本分别记录自变量。若宽度和路径使用不同采样数，各自按真实位置构建参数列。已有明确位置的控制点不得改成等距分布。插值前查自变量严格递增、长度一一对应、范围覆盖有效区间。不要靠截短列表或复制最后一个值补齐。

```python
import numpy as np

def ribbon_width(path_u, width_u, widths):
    u, xp, fp = [np.asarray(a) for a in (path_u, width_u, widths)]
    for arr in (u, xp, fp):
        if arr.ndim != 1 or arr.size < 2 or arr.dtype.kind not in 'iuf' or not np.isfinite(arr).all():
            raise ValueError("需要有限的一维实数样本")
    u, xp, fp = (a.astype(float) for a in (u, xp, fp))
    if len(xp) != len(fp) or np.any(np.diff(xp) <= 0) or np.any(np.diff(u) <= 0):
        raise ValueError("每列宽度必须匹配自己的有序位置")
    if u[0] < xp[0] or u[-1] > xp[-1] or np.any(fp < 0):
        raise ValueError("样本越界或宽度为负")
    return np.interp(u, xp, fp)

def positive_lobe(t, power=0.7):
    if not np.isrealobj(t) or not np.isrealobj(power) or np.ndim(power) != 0:
        raise ValueError("需要实数参数和标量指数")
    t = np.asarray(t, dtype=float)
    if (not np.isfinite(t).all() or not np.isfinite(power) or power <= 0
            or np.any(t < -1e-10) or np.any(t > 1+1e-10)):
        raise ValueError("请先核实定义域和端点")
    y = np.maximum(0.0, np.sin(np.pi * np.clip(t, 0, 1))) ** power
    return np.where((t <= 0) | (t >= 1), 0.0, y)
```

`positive_lobe` 只适用于定义在 [0,1] 的非负单瓣。需要负瓣时先明确符号及物理含义，不能把负值全部清零。建网格前检查所有顶点坐标都是有限实数。失败先修最小构件，保留报错参数，成功后再进整件批量构建。

<a id="assembly-path"></a>
### 9.3 装配后通路和窗口的复测

用 §9.1 的 `nearest_shell` 在**完全相同的一组世界坐标射线**上跑两次。先只查目标零件，再查装配内所有可能遮挡的实体，包括内衬、背板、橡胶垫、装饰面和紧固件。排除场景地板、背景、备份与其他无关对象。先用一条落在邻近实体上的对照射线确认方向、坐标、单位和射程。再沿通路中心与内侧多点量。射程需覆盖规定装配区间，不能止于单层壁厚，也不能穿过无关背景。

```python
def passage_report(part, assembly, origins, direction, reach, solid_control):
    part, assembly, origins = list(part), list(assembly), list(origins)
    if not part or not set(part).issubset(assembly) or not origins:
        raise ValueError("零件、装配或采样范围不完整")
    if nearest_shell(part, solid_control, direction, reach) is None:
        raise ValueError("实体对照射线未命中，不能判断是否畅通")
    records = []
    for start in origins:
        body = nearest_shell(part, start, direction, reach)
        full = nearest_shell(assembly, start, direction, reach)
        if body is not None and full is None:
            raise ValueError("两次量测的场景或对象清单不一致")
        records.append({"start": list(start), "part_hit": body, "assembly_hit": full})
    blocked = sum(r["assembly_hit"] is not None for r in records)
    return {"required":len(records), "free":len(records)-blocked,
            "blocked":blocked, "samples":records}
```

每个样本的首个命中包括距离、对象及面号。保留采样记录，并将 `proof` 指向对应证据。结果只覆盖所测路径。对安装用途还要检查实际紧固件直径、孔壁最窄处和工具空间。若参考仅拍到暗孔，不能推定存在一块遮片。查不到背面时分别报告“单件开孔已核”“装配背面未知”。

显示屏、灯箱和铭牌另做边界检查。内容图层需按实际开口裁切或受遮罩限制，尤其是贴着圆角和斜边的细线。用正面及斜视分别检查四角与四条外边。在不应显示内容的边框外发射相机射线，首个可见实体不应为内容层。检查时排除仅作透明盖片的表面，并以实际材质渲染复核。透明叠层、折射及实例不能只用几何首命中判定。

---

延伸阅读 · [求值网格、首命中和相机边界](../methods/view-probes.md) · [求值尺寸、截面和拓扑分岛](../methods/evaluated-parts.md) · [整机可见性、重复单元与异形薄壳](../methods/assembled-visibility.md) · [阅读地图](../foundation/README.md)
