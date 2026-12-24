---
id: clay-and-profile
kind: method
title: "灰模可读性、侧壁与口沿"
applies_to: "区分轮廓误差、亮部丢失、侧壁高度和口沿投影"
not_for: "未经配准的像素对比或从亮度反推绝对几何尺寸"
stability: draft
tags: ["graybox","reference","shading"]
source: "R54 · 实物建模实战.md · 91–108, 133–181"
---

# 灰模可读性、侧壁与口沿

这里的 `skill_root` 指向已加载的 Skill 根目录。示例使用 R54 随附脚本，先确认版本和输入单位。

## 轮廓与空隙一起量

对角度和尺度相同的成对视图，沿选定的直线或环线比较投影。把可见材料、已确认的背景和不确定区分别标为 1、0、−1。零件色图可以区分同色前后件。单一颜色阈值在高光、透射、深影或背景同色时不可靠，至少换一组判据并回看原图。不确定区域留空，禁止把看不清当背景。未校正相机时只定位差异，不据此声明尺寸准确。

用技能内的 `references/shape_bands.py` 测空隙。输入为同画幅的二维数组，坐标原点在左上像素中心，角度从图像正右方向顺时针。`segments` 适合手柄、台阶与镂空边界，`radii` 适合放射状结构。采样圈按物品尺度设置，选几条与拟合无关的区间。跨 0 度的缺口只算一次。比较记录保留开始坐标、结束坐标与连续长度。

```python
import runpy
from pathlib import Path
compare = runpy.run_path(str(Path(skill_root) / 'references' / 'shape_bands.py'))['compare']
## ref_mask 与 output_mask 是已区分不确定区域的等大数组，p0、p1 为选定线段两端。
result = compare(ref_mask, output_mask, segments=[(p0,p1)], alignment='unknown')
for row in result['profiles']:
    print(row['missing'][:2], row['extra'][:2], row['unknown'])
```

若外端贴合，中段却出现原图没有的连续背景，先以反向斜视分清宽度不足、转角错位、层次遮挡和表面缺失。保持可靠端点，在中段调整截面的展开角、厚度与弯曲。复查同一条测线和另一条留出测线，再用真实三维剖面确认没有靠两层互穿填缝。若是跨件空洞被封，检查遮挡者、开口回边与内层，不要用黑色块充当空腔。

<a id="clay-readability"></a>
## 灰模看不清时先分开查光和形

透明件、镜面和发光件换成不透明灰材质后，原布光可能把主体拍成一片白。先锁相机、几何、取景与色彩管理，关闭辉光和镜头变形。单独留一份检查用灯光。保存未调光的小图，区分画面空白、主体轮廓和零件内部的接缝。用结构色或几何首命中确定每处本应看见哪两个物件。外轮廓清楚时，内部接缝仍可能融在一起。

1. 主体接近白色且不同朝向的面都没有明暗变化时，先关掉强环境填光和材质自发光，只留一块斜上方的宽柔光。逐档降低曝光或灯光功率，直到亮侧仍能读出圆角。背景单独检查。灰白背景占了大半幅时，全图直方图容易误导。
2. 轮廓能看清、接缝却消失时，先在固定曝光下转动主灯，让相邻面的明暗拉开。暗面需要补光时用较弱的侧后方反光。若光转过去仍无变化，对应位置回看实际剖面、倒角、共面重叠和角法线。不要通过加黑线或放大零件缝隙让灰模显形。
3. 用同一组测点复看原灰模和调光灰模，保留一处薄边、一处大平面和一处内部接头。复核另一角度。再切回原来的真实材质与灯光，单独验证透明厚度、透光、金属反射和表面粗糙度。不要把灰模的曝光直接套给成品。

下面在一次性的 Blender 后台作业里运行。`plate` 是本次打开工程同一相机和姿态渲染的 8 位不透明灰模 PNG 路径，`background_names` 只列实际摄影棚背景。先看原图与 ID 是否对齐。相机有景深、非线性镜头、运动模糊、局部裁切、实例、渲染细分不同或镜头经过合成变形时，改用相同作业输出的物件编号通道。此时将可确定的背景设为 0，已核实的物件使用正整数，不确定处设为 −1，直接调用 `measure_edges`。

```python
from pathlib import Path
import runpy
edge_tools = runpy.run_path(str(Path(skill_root) / 'references' / 'clay_edges.py'))
rgb8 = edge_tools['read_rgb8'](plate)
h, w = rgb8.shape[:2]
ids, info = edge_tools['first_ids'](w, h, exclude=background_names)
review = edge_tools['measure_edges'](rgb8, ids, step=2, weak=8)
print(info['camera'], review['objectLevels'], review['backgroundLevels'])
for key in ['outer', 'between']:
    print(key, review['edges'][key]['contrast'], review['edges'][key]['examples'][:2])
```

`outer` 测物件和背景，`between` 测相邻物件。沿水平与竖直方向分别寻找边界，两侧各需有连续 `step` 个相同编号的像素，取两侧最远的采样点比较显示亮度。输出的坐标从左上开始。亮度是文件中的 8 位 RGB 加权值，不能直接换算灯光能量。`nearWhite` 指三个通道都至少为 254。`weak=8` 只是示例中的复查线索，按输出尺寸和显示条件重新选择。单独报告未测边界。细杆、包边与小孔可再用 `step=1` 复测。空结果表示缺少有效样本。高反差也可能来自噪声、硬阴影或穿出，必须回看例图与几何。

<a id="side-profile"></a>
## 把侧壁高度和口沿的投影分开量

一个浅圆件的画面总高可能和另一个深圆件完全相同。相机抬高以后，前后沿在画面里拉开，正面的直壁即使很短，包围框仍能对齐。建模时先把决定姿态的截面和决定零件高度的两侧母线分开看。

1. 先在原片辨认同一圈边界。沿侧面左右切线附近，各量一次上沿到下缘的距离，同时量同一部件最大横宽。另记这圈边界最靠近和最远处的画面高度差。不要把后沿的最高点和前沿的最低点相减当成壁高。内外口、反光边、液面、软倒角和底脚分开标。看不清的一侧留空。
2. 先用口沿、底面和其他可靠水平截面约束视点。圆环在弱透视且图像没有横滚时，纵向跨度除以横径可粗估视线仰俯角正弦的绝对值。透视较强、离轴、倾斜、非圆和遮挡时，改用实际相机投影，不能套这条近似。位于视平线两侧的多个平行截面，前后沿的高低次序可能反转。保留至少一个不参与拟合的截面核对。
3. 固定相机后，再量上下两个对应截面的左右切点。侧壁偏矮而口沿纵深偏大时，先分别核对机位和母线，避免只调其中之一来凑整体高度。圆角处沿轴向退入两条新截面复测。按侧壁、唇口、内底分别改几何，检查邻件和支承，最后返回灰模与成品看轮廓。

在 Blender 后台用 `side_profile.py` 计算真实三角面与给定截面的交点。`part_name` 是单件回转体名称，`axis` 是世界坐标中从下端指向上端的轴。`fractions` 从整个部件的轴向最低点量到最高点，0 与 1 仅适合平口和平底。带把手、凸耳、支脚或多块独立实体的网格应先隔离要测的壳体。以下是虚构的测试值。原片侧壁需要按相同截面重新测量。

```python
from pathlib import Path
import runpy
profile = runpy.run_path(str(Path(skill_root) / 'references' / 'side_profile.py'))['side_profile']
view = profile(part_name, axis=(0, 0, 1), fractions=(0.1, 0.9),
               reference_width_px=200, reference_sides_px=(80, None), reference_error_px=2)
print(view['widthPx'], view['fullHeightPx'], view['upper']['depthOnScreenPx'])
print(view['lateral'], view['review'])
```

宽度归一化后，`scaledResidualPx` 记录模型侧壁投影减原片侧壁的像素差，正值表示模型在该侧显高。`reference_error_px` 只描述本次侧壁读数误差，不含宽度、相机和对应关系的不确定性。画面有横滚时显式设置 `screen_up`，图像坐标向右、向下为正。默认画幅为场景标称全分辨率，低分辨率检查图可传等宽高比 `canvas=(宽, 高)`。`ambiguous_tangent` 表示同一横向极值上有多个高度，需查看区间与剖面。先看左右投影坐标和遮挡关系，几何投影会包含被挡部分。观察到的像素偏差不能直接当作真实尺寸误差。

---

延伸阅读 · [主形首检与独立复查](../methods/primary-form.md) · [等比画布、照片叠图与分件证据](../methods/registration.md) · [实物起形、负空间和厚度](../methods/physical-form.md) · [阅读地图](../foundation/README.md)
