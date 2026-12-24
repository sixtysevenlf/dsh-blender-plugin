---
id: surface-sections
kind: method
title: "变化截面与多片共边"
applies_to: "有明确走向、拱度或共边要求的面板和车壳"
not_for: "用单一断面近似全长或承诺解析连续性"
stability: draft
tags: ["surface","vehicle"]
source: "R54 · 曲面算法.md · 70–137, 427–453"
---

# 变化截面与多片共边

<a id="variable-section"></a>
## 8. 变化截面与局部曲面

### 8.1 单截面何时会失真

传统 `vehicle_loft` 和委托它的 `shape_loft` 在一次调用中复用同一份 `section_shape` 或 `section_outline`。各站可以改变整体宽高，但相同高度比例处的收束形状也容易被一起复制。正面图还是各纵深处的投影并集，无法直接当成任意位置的实测断面。车身、吸尘器外壳、头盔、沙发扶手、船艏和翼根遇到这类问题时，分别控制各站形状。

1. 在顶视、侧视和局部斜视上标出过渡起点、最宽处、拐点和终点。把截面站放在形状真正改变的位置。平缓段先少放，发现误差后再补。只有投影的地方标明哪个点靠假设补出。
2. 对每条边界选择一致的起点和绕行方向。逐站保持相同的特征顺序。长度方向的脊线、窗台或折角必须精确贯穿时，在该线处分片，让它成为两片共享的首末边界。修订后的 `vehicle_loft(profiles_mm=…)` 直接沿同名特征线插值，见 [车辆分件](../recipes/vehicle-sections.md#vehicle-sections)。`surface_loft` 按各断面弦长重采样，即便每站点数相同，中间的第 k 个点也未必纵向对齐。
3. `surface_loft` 的纵向是局部 Z，截面是局部 XY。车身纵向为 X 时，把每站写为 `z_mm=车身X`、`points_mm=[[车身Y,车身Z],…]`。得到对象后用正交旋转将局部 (x,y,z) 映射为车身 (z,x,y)。原有的车身根变换再左乘。其他产品可按主轴重新选择基底，确保右手系、单位和绕序一致。
4. `closed=True` 只闭合截面的周向。纵向两端仍是边界，实心件需另做端盖与连接。开口面板须按用途加回边、厚度或与相邻面拼接。独立补片有同位置顶点也不代表已焊合。真实板缝保留设计间隙，同一连续壳再检查共享边、法线和接缝两侧切线。

### 8.2 可运行的半幅机盖示例

下面是四条**示意截面**组成的一片开放外板。用独立后台作业，预载 `geometry.surface`，不传已有工程。数字不代表任何实车型号。用它验证测量表能否正确转到三维空间。起点是外沿，终点是中心线，中心附近的支撑点控制冠面趋平。实际任务请替换为自己的站位和截面。

```python
import bpy
from mathutils import Matrix
from dsh_blender_runtime.kernel import kit

def variable_section(name, stations):
    if bpy.data.objects.get(name) is not None:
        raise ValueError("请使用新的部件名")
    surface = kit.api("geometry.surface")
    result = surface("loft", {
        "name": name, "closed": False, "degree": 2, "continuity": "G1",
        "tessellation": {"u": 33, "v": 31},
        "sections": [{"z_mm": x, "points_mm": yz} for x, yz in stations]})
    if not result.get("ok") or not result.get("object"):
        raise RuntimeError(result)
    obj = bpy.data.objects[result["object"]]
    obj.matrix_world = Matrix(((0,0,1,0), (1,0,0,0), (0,1,0,0), (0,0,0,1)))
    bpy.context.view_layer.update()
    check = surface("validate", {"spec_or_object": obj.name})
    if check.get("verdict") != "pass":
        raise RuntimeError((check.get("verdict"), check.get("defects"), check.get("error")))
    return obj

stations = [
    (0,    [[650,650], [510,672], [290,686], [90,690], [0,690]]),
    (300,  [[755,715], [605,754], [330,764], [95,769], [0,769]]),
    (700,  [[795,810], [655,855], [365,853], [98,855], [0,855]]),
    (1000, [[760,880], [615,893], [350,899], [92,901], [0,901]])]
obj = variable_section("Example_HoodHalf", stations)
points = [(obj.matrix_world @ v.co) * kit.units() for v in obj.data.vertices]
for x, yz in stations:
    for y, z in (yz[0], yz[-1]):
        err = min(((p.x-x)**2 + (p.y-y)**2 + (p.z-z)**2)**0.5 for p in points)
        if err > 0.1:
            raise ValueError((x, y, z, err))
print("HOOD_EDGES_MM", obj.name, len(points))
```

本例的 31 排顶点覆盖 30 等份，恰好包含 0、300、700 和 1000 mm 的站位。0.1 mm 是坐标换算的数值检查，不是还原公差。任意站位应以截平面与求值网格的交线量测，不能随手拿最近顶点代替实测截面。对照额外的中间站能发现样条过冲。代码只检查边界和单片网格，不能证明已达到整车质量。

### 8.3 怎样修不顺的面

| 现象 | 区分原因 | 修法与复核 |
|---|---|---|
| 中心形成凹沟 | 看中心点和相邻支撑点在镜像面法向的斜率，核实是否有双层面 | 对称处对齐中心点，调整横向切线，检查焊缝。若有设计脊线则保留 |
| 肩线从前向后漂移 | 用同一纵向截平面量对应特征。弦长重采样可能让索引错配 | 以肩线为边界拆片，共用同一条边，沿界线检查间隙和法线夹角 |
| 中段鼓包或反弯 | 原始站和中间站分别测宽高，先排除断面起点翻转与离群值 | 减少冗余约束、降低插值次数或增加有依据的中间站。不能只提高 tessellation |
| 某片显示正常，转动反射带却跳变 | 看连接边是否重合，再查两侧切平面与法向变化 | 连续边对齐相邻控制行的方向和间距。补片先做位置连续，再看切向。需要真实板缝时分别处理收边 |
| 杯口、头盔或机壳正面像，斜看像实心块 | 对照外形、真实开口和内壁的断面 | 把外壁、口沿和内壁拆开检查。开口边界、厚度及遮挡物单列，不用黑色表面伪装空腔 |

`surface_validate` 对对象可检查几何，但不会自动证明不同对象之间满足指定连续性。按设计另验接缝。需要高等级工业曲面时如实标注当前网格近似能力。

<a id="patch-network"></a>
## 12. 多片共边、开口与视觉复查

先核实参考中是一整块连续外皮、带硬折的一块板，还是两块分立件。只有前两类适合共用顶点。真实分缝、压条、窗框、玻璃、可动件和异材质嵌件各有独立边界时，保留部件和间隙。不要只因两块面接近就焊为一体。

**按形体选方法。** 形状可以沿主轴单值取站时，先看 `vehicle_loft` 的 `profiles_mm.rail_guides` 和 `span_mm`，保留连续走势和独立件。要绕开曲面内孔、构成三角窗口或多方向回折时，先画真实外缘、内缘与角点，用几块四边网格围成需要的边界。真实尖角附近逐渐收窄并另做端片，不把整排顶点压到同一点。没有对应开口的设计不能套用窗口模板。

**同一件多片拼接。** 查 `vehicle_help` 的 `patch_mm.tiles`。后台作业预载 `assembly.vehicle`。以下变量指当前模型设计，不能照搬其他作品的坐标。每片使用 `rows` 或 `edges`，点按三维毫米给出，保留独立的 `id`。接缝端点及沿线的每个站都要相同。沿用一份已采样的共享边界时，按实际需要设置 `steps=1`，避免重采样引入错位。

```python
from dsh_blender_runtime.kernel import kit
v = kit.api('assembly.vehicle')
info = v('help', {})
if 'tiles' not in info.get('patch_mm', {}):
    raise RuntimeError('No tile network in this installation')
patch = dict(tiles=tile_list, seams=seam_list, boundary_loops=expected_loops)
result = v('panels', dict(object_name=part_name, patch_mm=patch))
if not result.get('ok'):
    raise RuntimeError(result.get('error', 'Invalid patch network'))
```

- 接口的 `a` 和 `b` 分别是 `[片名,边名]`。边名为 `row0,row1,col0,col1`。顺序相反时按实际给 `reverse=true`。与面绕序的 `flip` 分开处理。每条边只接一次。采样错位要重用公共轨迹，不靠放宽公差或全局吸附。
- 连续面的接缝给依据明确的 `max_angle_deg`，工具测量实际相邻四边面的夹角。只有真实设计锐边可用 `crease=true`，不能用它掩盖折谷。离散面角随网格密度改变，不足以证明曲率连续。需复查交界剖面、整段轮廓和掠射反光。
- `boundary_loops` 为预期开放边界圈数，含外环。一个外框加一个真实孔口为两圈。检查 `loop_sizes`、共用点数和实际首命中。出错时报告片名、边名或段号。一处接缝的数量匹配不能证明孔口位置正确。
- **成品判据。** 把同版本参考照和模型整图等比例并排看。再检查灰模、斜视与孔边局部。真实的缺口必须读得出深度，连续曲线不应在分片处产生新拐点。几何上存在但在成图不可辨认的盖板或边缘，还原度仍需返工。合格的零件数量和调用数量不能替代图像判断。

**对称半截面。** 仅在资料支持左右对称时，`profiles_mm` 可给 `closed=true` 与 `half_section={component,center_mm,side,bends}`。每个半截面首尾位于选定的 `u` 或 `v` 中面，内部点严格留在指定的 +1 或 −1 一侧。首尾顶点只存一份。对实际需要柔化的内侧轨迹，在 bends 中指定 `{rail,setback_mm,segments}`。按相邻两边退距得到二次曲线，退距不是圆半径。导线锚点、硬边和中面端点不能同时作圆滑轨迹。实际偏置特征、侧盖和开口仍按原物分别处理。布尔操作后重新量外皮两侧，特别查负形是否被实心切割块替代、车壳边界是否异常扩大和四个轮面是否仍可见。

---

延伸阅读 · [放样、扫掠、补片与求值](../methods/surface-tools.md) · [凹腔、贯穿口和通路](../methods/surface-openings.md) · [车身特征线、胎肩与轮口](../recipes/vehicle-sections.md) · [阅读地图](../foundation/README.md)
