---
id: contact-and-support
kind: method
title: "分区测线、倾斜落座与有限支承"
applies_to: "薄壁、多接点、斜放底座和局部重叠复查"
not_for: "受力安全认证或以有限样点宣称全接触面通过"
stability: draft
tags: ["assembly","contact"]
source: "R54 · 实物建模实战.md · 28–86"
---

# 分区测线、倾斜落座与有限支承

示例中 `skill_root` 是当前 Skill 的根目录。`references/` 之下的脚本从根目录解析。涉及 Blender 的检查使用场景副本。

<a id="contact-lines"></a>
## 一端贴合时怎样核对其余接点

同一对零件可能在一端相切，另一端悬空，中段还穿在一起。最短距离和接合图只能帮你定位到零件。按实物的受力方向，在每处预计相贴的区域各自放测线。至少留一条旁线不参与调形。滑动间隙、软压缩、插入和刚性贴合应分别定范围。没有依据时只报告读数。

在后台用 `runpy.run_path(str(skill_root/'references/contact_lines.py'))['contact_lines']` 取得函数。例如上件 A 向下落到 B，假设接面在世界坐标 z=0 mm，令 `rows=[('left',(-16,1,0),(0,0,-1)),('right',(16,1,0),(0,0,-1)),('side',(14,-2,0),(0,0,-1))]`，调用 `contact_lines('A','B',rows,half_mm=2,band_mm=(-0.02,0.02))`。这些数值仅演示接口。坐标用世界毫米，方向从 A 指向 B。调整范围使每个部件在窗口内各有一个相向面。脚本先求整条直线穿过每个闭壳的区间，再在局部窗口找相向面。薄壁的背面不算接触面。

逐行看 gapMM 和 overlapMM。前者为 B 入面减 A 出面的有符号轴向距离。后者为该测线在窗口内两件共同占据的长度。负间距但无共同区间时，不可据此认定穿模。边缘、切线、开口、叠层、未命中、数值不稳或超预算的测线留作未决，换线或分件后再量。接近阈值也需复核。保留这些行，别只报平均。先改共同基准或真实接口，再对照相同测线、旁线、实拍和灰模。离散测线不能证明完整接触面积、真实焊接或稳定性。

## 可运行的检查

在插件后台作业预载 `assembly.vehicle` 以取得共享的网格几何函数。这些计算接受普通物件，不要求车型或车辆构件。下面代码在 Blender 内运行，只读取求值结果。以技能根目录对应的绝对路径加载脚本，不需要安装第三方包。报告可另存到本项目。先不带参数扫描，再按模型和原图写出真正能推翻错误装配的测线。

```python
from pathlib import Path
import runpy, json
## skill_root 为本次已加载的 blender-modeling 目录，project 为当前工程目录。
measure = runpy.run_path(str(Path(skill_root) / 'references' / 'object_fit.py'))['measure']
report = measure()
(Path(project) / 'fit_scan.json').write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding='utf-8')
print(report['counts'], report['risks'][:6], report['manualPairs'][:6], report['unresolved'][:6])
```

**局部测线示例**。假设两个刚性件在 Z=0 毫米处上下接合，测试带半宽为 2 毫米，两件厚度均大于这段测试带。另有一条预期贯通的通道，一对左右分件。名称、位置、范围和容差都只是示例，必须按当前实物重新定义。

```python
report = measure(
    exclude=['Backdrop'],
    opposites=[('Positive', 'Negative', (0,0,0), (1,0,0))],
    paths=[('open', (35,0,10), (35,0,-10), None),
           ('cover', (0,0,10), (0,0,-10), 'Upper')],
    seats=[('joint', 'Upper', 'Lower', (0,0,0), (0,0,-1), 2, (-0.01,0.03))],
    clear=[('Positive','Negative')])
```

- 以毫米传入世界坐标。支承测试带两端应在两件材料内部，一端一个。反向测各自相向的表面，正值为空隙，负值为侵入。靠边和中段分别取样。范围过大、掠射、朝向错、找不到两面都要检查。对单层开放曲面用实际剖面确认。不能拿远端的背面替代接口。另看 `separationLowerMM`。它是两件全部顶点沿支承方向的投影间隔下界。正下界已超容差就能确定两件分离，即使局部法线异常也要返工。下界为零不证明接触或相交。
- 正负侧检查以给定法向和中面点计算有符号范围。正侧件和负侧件的范围中心要分处两侧。只查已确认的对称结构，此项不能证明两边曲面完全相同，也不强求自然不对称件做镜像。
- `clear` 列出不允许相交的实件对。扫描会先枚举全部参与零件组合，包围盒相离的记入单独计数。严格交线、内部取样、含糊接触和未完成分别保留。未声明的交线也必须按接合方式回看截面。内含探针是抽样，不证明全体积相交或分离。实例、修改器预览与渲染不一致、超过预算及隐去部件另行核对。排除项只能是摄影棚或明确的辅助件，不能为消掉警告排除实件。
- `paths` 给定线段及预期首命中，`None` 表示沿该段不应见面。射线应从物体外开始，检查遮挡时让射线穿过应见特征。未做定向探测时结果保留未核。脚本只作几何诊断，不能判定实物相似、材料合理或自动验收。

<a id="plane-seat"></a>
## 倾斜时怎样落到有限平面

斜放的硬件绕底面中心旋转，中心高度不变，低侧边缘却会切入台面。先在目标姿态求值。设支承面上一点为 o，指向物件的单位法向为 n。把参与面片的所有顶点 v 换到世界毫米坐标，取 h = min((v − o) · n)。例如半宽 10 毫米的方块绕底面中线倾斜 5°，低侧下降约 0.872 毫米。只量中心会漏掉这段侵入。曲面、圆角和斜底直接用最终求值网格计算。

再看最低点的垂足。它可能落在孔中、悬臂外或薄壳下面。以垂足为中心，在局部带内向真实支承件发射线。命中面应与所给平面同向且重合。低于平面且位于封闭支承体内部时记录顶点侵入证据。开口、反向面、无法命中、采样超预算或过于接近阈值时保留未核。每个独立支脚和台阶分别检查。

在空白示例中，Upper 和 Lower 是上下两件闭合硬件，分界面为世界 z = 0。若上件底面为 12 × 14 毫米，下件同心但宽深为 14 × 12 毫米，四隅垂足均越界，结果会保留为未核。此时需要在实际重叠区域补测，不能认定整件悬空。以下示例在 Blender 后台加载技能根目录下的 `references/plane_seat.py`。局部带与容差仅适用于这个示例，实际工程用设计间隙和有效厚度重新设定。

```python
from pathlib import Path
import runpy
seat = runpy.run_path(str(Path(skill_root) / 'references' / 'plane_seat.py'))['plane_seat']
probe = seat('Upper', 'Lower', (0, 0, 0), (0, 0, 1), half_mm=2.0, band_mm=(-0.01, 0.03))
print(probe['state'], probe['minimumPlaneGapMM'], probe['unresolved'])
```

当支承面有限且可达时，−h·n 是把该极点平移到几何平面的试算量。先在独立副本上选择正确的刚性组件一起移动，再复查对边接触、重心与承力、侧壁净空、邻件及首命中。单点相切可能失稳。需要整面贴合时改底面角度或连接结构，不要只上下平移。保留原有 object_fit.py 的全件检查，不把局部极点替代整机验收。

---

延伸阅读 · [从底座到末件的接合与圆管鞍口](../recipes/assembly-inspection.md) · [实物起形、负空间和厚度](../methods/physical-form.md) · [检查回执、跳过项与测量边界](../methods/audit-coverage.md) · [阅读地图](../foundation/README.md)
