---
id: evaluated-parts
kind: method
title: "求值尺寸、截面和拓扑分岛"
applies_to: "曲线包边、管件、空腔和修改器后实际几何的复测"
not_for: "从基础控制点直接推断最终壁厚或完全覆盖未展开实例"
stability: draft
tags: ["evaluated","surface","topology"]
source: "R54 · 曲面算法.md · 362–426"
---

# 求值尺寸、截面和拓扑分岛

<a id="evaluated-parts"></a>
## 11. 求值尺寸与局部拓扑

### 11.1 管件、曲线包边和脚踏的真实尺寸

在最终帧更新依赖图，逐件取得求值网格。对可转网格的曲线、文字、曲面使用 `to_mesh()`，按真实世界矩阵变换顶点后取范围。空物体只作轴心或分组。渲染与视口的细分或显示开关不同需分别核实。顶点投影不能由原始控制点框或对象面板的局部尺寸代替。未实例化的集合或节点实例需分别带入实例矩阵，不能用下例直接判断。

```python
def evaluated_points_mm(scene, name):
    import bpy, numpy as np
    obj = scene.objects.get(name)
    if obj is None or obj.type not in {'MESH','CURVE','SURFACE','FONT','META'}:
        raise ValueError("请选择真实可求值几何，不传定位空物体")
    bpy.context.view_layer.update()
    ev = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    try:
        if me is None or not len(me.vertices) or not len(me.polygons):
            raise ValueError("没有有效求值表面")
        xyz = np.empty(len(me.vertices)*3, np.float32)
        me.vertices.foreach_get('co', xyz)
        mat = np.array(ev.matrix_world, dtype=float)
        p = xyz.reshape(-1,3) @ mat[:3,:3].T + mat[:3,3]
        if not np.isfinite(p).all():
            raise ValueError("存在非有限坐标")
        return p * (scene.unit_settings.scale_length * 1000)
    finally:
        ev.to_mesh_clear()

def support_range_mm(points_mm, origin_mm, normal):
    import numpy as np
    p = np.asarray(points_mm, dtype=float)
    o = np.asarray(origin_mm, dtype=float)
    n = np.asarray(normal, dtype=float)
    if (p.ndim != 2 or p.shape[1] != 3 or len(p)==0 or o.shape!=(3,) or n.shape!=(3,)
            or not all(np.isfinite(v).all() for v in (p,o,n)) or np.linalg.norm(n)<1e-12):
        raise ValueError("平面、法线或采样点无效")
    d = (p-o) @ (n/np.linalg.norm(n))
    return float(d.min()), float(d.max())
```

用 `np.ptp(points_mm, axis=0)` 求世界三轴跨度。按支撑面朝向零件一侧的单位法向量测有符号距离，正值为离面，负值为进入平面。只选设计接触带，先查投影是否落在有限的支承面内，别把延长面或边缘悬挑当支点。弧面、镂空与有限斜面需补近邻或射线复测。单一最近点不代表整条接缝成立。网格相交计数也不等于穿透体积。 回转件沿两条轴向截面取真实交点，区分侧壁与前后沿纵深，参见[投影测量示例](../methods/clay-and-profile.md#side-profile)。相交直管的外接端面可沿主管分面切成多个接触片，参见[可执行鞍口构造](../recipes/assembly-inspection.md#saddle)。

### 11.2 空腔的多截面与分岛检查

对每站有相同角向采样、可用单值极径表示的零件，把各环向同一方向的点按母线顺序列为 `[(半径, 轴向位置), …]`。用[回转剖面](view-probes.md)的 `profile_crossings` 分别检验各方向，返回交叉边号。环上起点与方向必须一致。不要按半径重排，不要将开口强制闭合。此方法只找严格的二维交叉，不代替最终三维检查。

```python
def radial_crossings(chains, closed=False):
    if not chains:
        raise ValueError("缺候选剖面")
    bad = {}
    for at, points in chains.items():
        if any(r < 0 for r,z in points):
            raise ValueError("负半径，请检查截面轴向")
        pairs = profile_crossings(points, closed=closed)
        if pairs:
            bad[at] = pairs
    return bad
```

按[后台检查](view-probes.md#visibility)调用 `kit.api("workflow.audit")("mesh", {"objects": names, "summary_only": False, "self_intersect": True, "island_split": True, "min_island_verts": 0})`。基础网格与求值副本标明各自范围。按每个对象读 `self_intersections_analyzed`、`self_intersections_state`、`self_intersections_same_island`、`self_intersections_cross_island`、`self_intersections_filtered_small_island` 和 `islands.count`。缺少分栏、执行异常和过滤小岛的结果都不能写成全检无问题。只对同一对象内的独立岛分栏，跨对象还需 `asm_scan` 或 `audit_interference`。

**同岛交叉**优先查内壁绕回、狭颈、重复环和倒角挤压。**跨岛交叉**优先核对重复件、V 形顶点、网罩编织与支座。按实际结构重做一体节点、错层或独立装配。保留原生失败和人工解释各自结论，禁止通过隐藏、过滤或只分对象来掩盖相交。

---

延伸阅读 · [放样、扫掠、补片与求值](../methods/surface-tools.md) · [求值网格、首命中和相机边界](../methods/view-probes.md) · [检查回执、跳过项与测量边界](../methods/audit-coverage.md) · [阅读地图](../foundation/README.md)
