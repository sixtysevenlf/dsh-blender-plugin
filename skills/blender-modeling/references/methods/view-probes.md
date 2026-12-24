---
id: view-probes
kind: method
title: "求值网格、首命中和相机边界"
applies_to: "用独立视角、深度和回转剖面核实画幅与可见性"
not_for: "用几何首命中直接证明透明件外观或最终渲染质量"
stability: draft
tags: ["camera","visibility","evaluated"]
source: "R54 · 曲面算法.md · 239–361"
---

# 求值网格、首命中和相机边界

<a id="visibility"></a>
## 10. 终稿求值几何与可见性

### 10.1 后台也能检查

没有已连接的 GUI 时，依赖 GUI 的 `blender_op` 不会执行。对隔离的 `blender_run(action="submit",kind="headless",file=…,preload="workflow.audit")` 作业，优先试随插件预载的 Python 模块。下面是可放进作业脚本的函数。传当前工程真实对象名，保存返回对象、`missing`、`state` 与逐件异常。不要把后台模块记成已执行 GUI 算子。脚本不导入作者构建代码，也不保存场景。

```python
def inspect_base_mesh(names):
    from dsh_blender_runtime.kernel import kit
    if not names or isinstance(names, str):
        raise ValueError("需要非空网格名称列表")
    result = kit.api("workflow.audit")("mesh", {
        "objects": list(names), "self_intersect": True, "summary_only": False,
        "island_split": True, "min_island_verts": 0})
    if not result.get("ok") or result.get("missing") or not result.get("objects"):
        raise RuntimeError((result.get("error"), result.get("missing")))
    return result
```

`ok=true` 只说明程序执行了。`state=fail` 时逐件看开边、法线、自交和退化。故意开放的单面板须记录设计意图，再检查加厚后的求值形体。轮胎等应闭合实体若有法线或自交告警，要回查径向剖面是否逆行、自穿或闭合顺序错误。不能把开放片的例外扩大到整组。模块不能加载时记录实际异常，并用等价的只读量测补证据。

### 10.2 比较两个范围的首命中

复用[凹腔量测](surface-openings.md#recess)的 `nearest_shell`，保持目标与装配使用同一射线。`expected` 是该点按参考应当看见的表面名集。评估透镜时显式区分玻璃表面和透过玻璃可见的部件，几何射线不能判断折射或透明度。只对确认应该暴露的点判阻挡。

```python
def sight_probe(targets, assembly, start, axis, reach, expected):
    if not expected or not set(targets).issubset(assembly) or not set(expected).issubset(assembly):
        raise ValueError("检查对象须在装配范围内")
    local = nearest_shell(targets, start, axis, reach)
    full = nearest_shell(assembly, start, axis, reach)
    state = "unresolved" if local is None or full is None else (
        "visible" if full[1] in expected else "blocked")
    return {"state":state, "target":local, "first":full}
```

### 10.3 各机位单独测边界

下段适用于无边界裁切的透视、正交相机及可转网格的显式几何。把需要完整出现的主体件逐个传入。排除棚景、地板和纯辅助件，保留外凸配件。`width,height` 用该视图实际输出像素数。函数返回左、右、上、下四边最小余量，负数表示越过画面。未实体化实例、毛发曲线、变形运动模糊和合成器另核。对透视后方或近远裁切面外的点报告 `clippedDepth`。

```python
def frame_check(scene, camera, names, width, height):
    import bpy, numpy as np
    r = scene.render
    if (r.use_border or camera.data.type not in {"PERSP","ORTHO"} or not names
            or isinstance(names, str) or width < 1 or height < 1):
        raise ValueError("需要完整画布、实际像素、相机和明确的网格清单")
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    cam = camera.evaluated_get(dg)
    matrix = np.array(cam.calc_matrix_camera(dg, x=width, y=height,
        scale_x=r.pixel_aspect_x, scale_y=r.pixel_aspect_y) @ cam.matrix_world.normalized().inverted())
    low = np.full(4, np.inf)
    clipped, outside = False, []
    for name in names:
        ob = scene.objects.get(name)
        if ob is None or ob.type not in {'MESH','CURVE','SURFACE','FONT','META'} or ob.hide_render:
            raise ValueError("请核实可见网格 " + name)
        ev = ob.evaluated_get(dg)
        mesh = ev.to_mesh()
        try:
            if mesh is None or not len(mesh.vertices):
                raise ValueError("无求值顶点 " + name)
            xyz = np.empty(3*len(mesh.vertices), np.float32)
            mesh.vertices.foreach_get("co", xyz)
            mat = matrix @ np.array(ev.matrix_world)
            v = xyz.reshape(-1,3) @ mat[:,:3].T + mat[:,3]
            if not np.isfinite(v).all():
                raise ValueError("投影坐标无效")
            front = v[:,3] > 1e-9
            if not front.all() or np.any(np.abs(v[:,2]) > v[:,3]+1e-7):
                clipped = True
            if not front.any():
                outside.append(name)
                continue
            q = v[front,:2] / v[front,3:4]
            x, y = q[:,0], q[:,1]
            margins = np.array([(1+x.min())*width/2, (1-x.max())*width/2,
                                (1-y.max())*height/2, (1+y.min())*height/2])
            low = np.minimum(low, margins)
            if float(margins.min()) < 0:
                outside.append(name)
        finally:
            ev.to_mesh_clear()
    if not np.isfinite(low).all():
        raise ValueError("无可用投影")
    return {"marginsPx":low.tolist(), "clippedDepth":clipped, "outside":outside}
```

相机投影通过只能说明检查范围的顶点落在画布内。还需结合实际图检查遮挡、细节可读性和背景。若组件由阵列构成，对每个实例的安装端点按其真实世界矩阵量到指定壳体或支座的距离，记录最大值及位置。对发光带、格栅、紧固件和徽标要同时检查偏离表面和嵌入过深两个方向。

### 10.4 回转母线与镜像件

轮胎、灯罩、瓶肩和密封圈在生成整圈前，先在二维剖面按实际连线次序检查。用一列轴向位置、一列半径。外壁沿同一方向到达端部，再经回边返回内壁。胎肩或瓶肩处若半径先增大、突然减小、又反向增大，先画出相邻段并复核相交，不能按半径全局排序，也不能仅以无开边为依据。以下是检查非相邻线段严格交叉的最小程序。

```python
from math import isfinite

def profile_crossings(points, closed=True):
    points = [tuple(map(float, pair)) for pair in points]
    if closed and len(points)>1 and points[0] == points[-1]:
        points.pop()
    if len(points)<(3 if closed else 2) or any(len(p)!=2 or not all(map(isfinite,p)) for p in points):
        raise ValueError("剖面点数不足或坐标无效")
    edges = list(zip(points, points[1:]+(points[:1] if closed else [])))
    if any(a==b for a,b in edges):
        raise ValueError("存在重复站点")
    def side(a,b,c):
        return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
    bad = []
    for i,(a,b) in enumerate(edges):
        for j in range(i+2,len(edges)):
            if closed and i==0 and j==len(edges)-1:
                continue
            c,d = edges[j]
            if side(a,b,c)*side(a,b,d)<0 and side(c,d,a)*side(c,d,b)<0:
                bad.append((i,j))
    return bad
```

发现交叉先调整相应站点的前后和内外次序，再扫掠或回转。此函数只筛查严格交叉，不判断共线重叠、相切与最终三维网格。复测时仍需查求值网格和原始网格。成对件先在真实中面核实最终有符号位置。若轮廓已镜像，让投影器保留横坐标，别再翻转一次。对左右成对的零件，反射变换可能反转绕序。分别核对左右件各连通壳的外法线、自交和接地。只有镜像一侧报错时先比世界变换行列式和面绕序，不要同时翻转两侧。

---

延伸阅读 · [凹腔、贯穿口和通路](../methods/surface-openings.md) · [求值尺寸、截面和拓扑分岛](../methods/evaluated-parts.md) · [静态场景与摄影](../recipes/scene-photography.md) · [阅读地图](../foundation/README.md)
