---
id: product-examples
kind: recipe
title: "回转灯罩与三扇柜门"
applies_to: "用可复测的剖面和阵列边界制作实物"
not_for: "将示例尺寸、间隙或生成器设定直接套到其它物件"
stability: draft
tags: ["product","procedural"]
source: "R54 · 参考图通用还原SOP.md · 427–498"
---

# 回转灯罩与三扇柜门

<a id="product-example"></a>
## 7. 非车辆实作 · 从外形复测到成品

以下两段用于不同的独立作业，均使用空白场景。通过 `blender_run` 提交 `kind="headless"` 和相应 `preload`，用 `wait` 与 `collect` 收回结果。示例不保存工程。正式作品须用自己的参考值，保留参数和检查回执，再按需求另存工程。检查用的工厂默认物体不要混入成品。

### 7.1 回转灯罩 · 收放方向和中空结构

预载 `geometry.shapegen`。目标为下口直径 280、上口直径 180、高 220 mm，壁厚按**水平径向** 3 mm 示范。换成法向等厚要求时要另算偏置。截面经过外壁、上口、内壁、下口后回到起点。验证上下口的实际半径和中心透空。

```python
import bpy, math
from dsh_blender_runtime.kernel import kit

name = "Study_Shade"
if abs(kit.units()-1000) > 1e-6 or bpy.data.objects.get(name) is not None:
    raise RuntimeError("需要 1 BU = 1 m 和可用的新名称")
shape = kit.api("geometry.shapegen")
profile = [[140,0], [90,220], [87,220], [137,0], [140,0]]
out = shape("revolve", {"name": name, "profile": profile, "segments": 96})
if not out.get("ok"):
    raise RuntimeError(out)
obj = bpy.data.objects[out["object"]]
bpy.context.view_layer.update()
pts = [(obj.matrix_world @ v.co) * kit.units() for v in obj.data.vertices]
rings = {z: sorted({round(math.hypot(p.x,p.y), 2) for p in pts if abs(p.z-z)<0.01})
         for z in (0,220)}
if rings != {0:[137,140], 220:[87,90]}:
    raise ValueError(rings)
## 中心轴向上发射射线。此例物体保持原点和单位变换。
hit = obj.ray_cast((0,0,-0.01), (0,0,1), distance=0.25)[0]
if hit:
    raise ValueError("中心线被封口面挡住")
print("SHADE_RINGS_MM", rings)
```

**继续精修。** 先检查支撑圈、内衬与灯座的真实安装关系，再做翻边、接缝、内外材料。沿侧视量另一高度检查中间是否鼓包，斜下视检查内壁。中心射线只验证该线畅通，偏心遮挡仍需检查开口轮廓。若目标是半透明织物，先用不透明灰模确认开口，再处理织物尺度和透光。换到瓶罐或碗时按实物决定封底，不复用灯罩的贯通结构。

### 7.2 三扇柜门 · 按边界反算与复查阵列

预载 `geometry.blockout`。沿用[分件示例](../methods/part-selection.md)的净宽，参照面为前方可见的三块门板。关闭自动贴地与倒角，先查每扇门的真实边界与端部余量。

```python
import bpy
from dsh_blender_runtime.kernel import kit

name = "Study_Cabinet"
if any(o.name.startswith("BO-" + name + "-") for o in bpy.data.objects):
    raise RuntimeError("请给这次作业更换名称")
width, gap, count = 918, 3, 3
panel = (width - (count+1)*gap)/count
parts = [{"id": "Door%d" % (i+1), "prim": "box", "size_mm": [panel,18,708],
          "at_mm": [gap+panel/2+i*(panel+gap),0,354]} for i in range(count)]
block = kit.api("geometry.blockout")
out = block("base", {"name": name, "units": "mm", "anchor": "origin", "parts": parts,
                     "bevel_mm": 0, "render": False, "export": False, "reset": False})
if not out.get("ok") or len(set(out.get("objects", []))) != count:
    raise RuntimeError(out)
bpy.context.view_layer.update()
spans = []
for key in out["objects"]:
    ob = bpy.data.objects[key]
    x = [(ob.matrix_world @ v.co).x * kit.units() for v in ob.data.vertices]
    spans.append((min(x),max(x)))
spans.sort()
gaps = [spans[0][0]] + [b[0]-a[1] for a,b in zip(spans,spans[1:])] + [width-spans[-1][1]]
if len(gaps) != 4 or any(abs(g-3)>0.01 for g in gaps):
    raise ValueError(gaps)
print("CABINET_GAPS_MM", [round(g,3) for g in gaps])
```

**继续精修。** 将门板放入同一基准的侧板与横梁之间，安装铰链和把手，按实物方向分配木纹。做倒角后在门板的平面段复量，不能把倒角最开处的宽度当整条缝。若要求门可开，独立设置转轴并查邻门、拉手和柜体的活动冲突。完整柜体另核柜深、背板与落地点。

---

延伸阅读 · [实物起形、负空间和厚度](../methods/physical-form.md) · [求值尺寸、截面和拓扑分岛](../methods/evaluated-parts.md) · [阅读地图](../foundation/README.md)
