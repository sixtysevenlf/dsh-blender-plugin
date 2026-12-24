---
id: assembly-inspection
kind: recipe
title: "从底座到末件的接合与圆管鞍口"
applies_to: "检查支件连通、直接接口和真实管件接头"
not_for: "将接近或抽测当作焊接强度、密封性和完整接触证明"
stability: draft
tags: ["assembly","contact"]
source: "R54 · 实物建模实战.md · 109–132, 182–204"
---

# 从底座到末件的接合与圆管鞍口

以实际安装关系和部件名称为准。文中的 `skill_root` 取自当前 Skill 的资源根目录。

<a id="joint-gaps"></a>
## 从底座到末件，逐段查实物接合

分开量两个问题。哪些面实际靠近，哪些接头按设计应该传力。把配合分成落座、固定连接、滑动或转动间隙、非接触装饰。为每个需直接接触的接口列一对实件名称。固定胶层或垫圈若承担连接，应能指出它的厚度和两侧接头。整组沿一根轴放置时，共用原点并不能把它们连接起来。

先做灰模并保留初始姿态。选真实底座或固定件作为起点。把背景、摄影棚等辅助物明确列入排除项，让脚本枚举其余实件。先找没有路径通往起点的整组，再在需要直接接合的两个物体上单独复测。若有多种允许间隙，按连接方式分次检查，分别注明依据。照片无尺寸标定时标出推定值，适当改变阈值再看哪些结论依赖假设。

以下仍用上文两件方块。两块底面尺寸不同，角点可能伸到台面外面，中间仍有重叠区域。示例只演示调用。请在已加载插件几何库的 Blender 后台作业中运行，按实物替换对象名、起点、距离和排除项。

```python
from pathlib import Path
import runpy
joint_gaps = runpy.run_path(str(Path(skill_root) / 'references' / 'joint_gaps.py'))['joint_gaps']
connections = joint_gaps(roots=['Lower'], required=[('Upper', 'Lower')],
                         exclude=['Backdrop'], max_gap_mm=0.02, search_mm=0.5)
print(connections['disconnectedFromRoots'], connections['requiredSurfaceGaps'])
print(connections['unresolved'][:5], connections['renderStackReview'])
```

- 每件按最终姿态取求值网格，世界毫米。先用包围盒距离排除远件，余下部分按三角面分组。用投影区间的分离量给出距离下界，用两面上的真实点给出上界。`search_mm` 控制精算范围，须大于 `max_gap_mm`。没找到上界时只报告已证实的下界，不将查找半径写成实际间隙。
- `requiredSurfaceGaps` 只列出已证明表面距离超过所给阈值的指定接口。查 `details` 的 `lowerMM`、`upperMM` 和 `witness`。最近处可能在侧壁、装饰或另一端，用剖面和有限支承测线确认真正接触区。相交时表面也可能很近，完全内含时两层表面还可能相离。仍用 `object_fit.py` 检查交线和内部，再用 `plane_seat.py` 查倾斜、足点和实际台面。最低点太多时按预算提高极点上限或分接触区域复核，保留未查范围。
- `groups` 按仍可能接近的对象分组。预算不足、接近阈值和交叉均保留为可能相连。`disconnectedFromRoots` 列出在这些宽松条件下仍不能连到起点的组。没有指定起点、实例未展开、求值不完整或渲染状态不同则此字段留空值。每个对象只代表一个节点，合并的多个不连通零件和同件多个支脚需要拆分复测。即使存在路径，也要核对每个规定接口。隔着另一件相连不能代替两件直接贴合。
- **怎样修。** 沿受力方向画一条剖线，找出从固定端到活动端断开的第一处。按真实加工方式重建共同基准、肩部、孔腔或连接件，保留设计间隙。对准后同时检查另一端、孔口、相邻件和原机位轮廓。修前修后用相同测线，另取一条未参与拟合的旁线。不要把所有表面统一移开一点来消除交线，也不要直接沿最近点连线吸附。

<a id="saddle"></a>
## 做一处真实的圆管鞍口

两根圆管从侧面相接时，平端向前推会先在中部碰上主管，继续推就可能穿入管壁，缩回又会留缝。如果实物以外壁贴合焊接，先在支管端部做与主管外形相配的凹口。若实物使用穿孔、套接、卡箍或独立托片，按真实构造建模。先分清受力方式，再选几何方法。

以下是**两条相交直轴的小样**，会在当前场景中新建两个独立网格。仅在新工程或测试副本中运行。尺寸用毫米，方向向量无需归一化。`origin_mm` 是两根轴线的交点，`post_half_mm` 是主管从交点向两端各延伸的长度。`branch_end_mm` 从交点量到支管自由端，支管方向指向该端。实际切口会比这个长度短。

```python
from pathlib import Path
import runpy
joint = runpy.run_path(str(Path(skill_root) / 'references' / 'saddle_joint.py'))
pieces = joint['saddle_joint'](
    origin_mm=(0, 0, 0), post_axis=(0, 0, 1), branch_axis=(1, 0, 0.35),
    post_radius_mm=18, post_wall_mm=2, branch_radius_mm=10, branch_wall_mm=1.5,
    post_half_mm=80, branch_end_mm=100, segments=64)
post = joint['add_piece'](pieces['post'], 'Saddle_Post')
branch = joint['add_piece'](pieces['branch'], 'Saddle_Arm')
print(pieces['cutFaceCount'], pieces['cutAreaMM2'])
```

**从轮廓到端面。** 主管的实际横截面是分段多边形。先把支管的内外圆投到两轴的公垂方向，在主管每条棱对应的位置加一道分割。沿支管轴向，分别把小截面的内、外轮廓落到主管同一片外壁上。逐段封闭环形端面，再接内外管壁。这样能避免跨过主管转角的弦切入主管内部。`cutAreaMM2` 是切口自身的表面积。`axial_gap_mm` 沿支管方向移开端面，斜接时各处法向间隙不同。保留制造间隙时不要把切口面积写成实际接触面积。

**检查和限制。** 逐处量端口、背向边和中段的间隙，检查直管两端内孔是否可见。这里的主管保留整壁，支管是盲接。流体连通的三通需要另外开孔和连接内壁。示例要求支管比主管细，主管长度覆盖整个切口，轴线相交，不能直接处理异径弯管的偏心交汇。重复支管共用同一主管时要统一角向分段，不能堆叠多根主管。对闭合踏圈、框架和多支点底座，按每个安装角分别复查。整件最小距离只能说明最靠近的那一处。真实焊趾、内外倒角及软包压缩要另建并复测，不用穿插量代替焊缝。

---

延伸阅读 · [分区测线、倾斜落座与有限支承](../methods/contact-and-support.md) · [检查回执、跳过项与测量边界](../methods/audit-coverage.md) · [独立复核与交付回执](../recipes/independent-review.md) · [阅读地图](../foundation/README.md)
