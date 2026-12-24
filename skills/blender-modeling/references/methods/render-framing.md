---
id: render-framing
kind: method
title: "取景范围、动画与分解视图复查"
applies_to: "多个机位、运动物件、宽幅取景和分解图"
not_for: "用抽样帧证明全部帧都没有裁切，或把历史样例的边距当成固定要求"
stability: draft
tags: ["camera","animation"]
source: "R54 · HANDBOOK 585–669, HANDBOOK 928–937"
---

# 取景范围、动画与分解视图复查

按实际画幅、像素纵横比、相机位移、前后裁面和求值几何验收。以下保留一组 R54 的事故分析与投影示例。若只检查了关键帧，明确哪些中间帧未覆盖。

**实测事故（分解图，返工 2 轮）**：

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

### A.6.5.7 渲染 / 动画的验收回执

```text
【渲染回执】<镜头名 / agent>   <ISO 时间>
  取景    worst NDC = 0.804（<=1.0）   抽样=每 14 顶点   相机关键点 = 21
  分辨率  1920x1080   采样 320   实测 2.02 s/帧   帧数 301   总耗时 605 s
  连续性  全件已编排 UNMATCHED=[]   基准件 = upper_receiver（不动）
  续跑    存在即跳过：本轮补渲 1 帧 / 6 s
  ⚠ 不确定项：<如实列>
```

---

[可见性与边界](view-probes.md) · [长作业和排期](../recipes/render-jobs.md) · [阅读地图](../foundation/README.md)
