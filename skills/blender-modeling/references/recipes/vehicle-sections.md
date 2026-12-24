---
id: vehicle-sections
kind: recipe
title: "车身特征线、胎肩与轮口"
applies_to: "按指定车型修改车壳、车轮和灯槽"
not_for: "直接照搬示例参数或把静态采样视为运动净空证明"
stability: draft
tags: ["vehicle","surface"]
source: "R54 · 参考图通用还原SOP.md · 549–629"
---

# 车身特征线、胎肩与轮口

<a id="vehicle-sections"></a>
## 10. 指定车型的前后造型与气动件

### 10.1 用可核对的局部形状决定是否重建

先读同套件侧面、前后斜视及可用俯视，把前后造型分别放大。为每个关键区域记下几何轮廓、开口负形、与相邻件谁在前谁在后。锁参考机位、左右与状态，侧图用两轮心等比配准。用未参与配准的外角、凹口、上下沿和转折验证。不同车型的辅助照只能补结构，不能替换主车的形状。没有相机解的透视图只记趋势，未见尺寸保留推定范围。

| 位置 | 实际分件和控制线 | 同机位观察，再从另一角度找反证 |
|---|---|---|
| 机盖、鼻端、翼子板 | 纵向分别定中脊、两侧沟底、肩峰和灯口。横向从车中线到翼子板分别定鼻尖、进气上缘、前唇的前伸量。每条线用前后邻站控制切向 | 侧面核鼻尖与前唇谁更靠前。俯斜看肩峰到机盖的负形，正面核前脸两角回包。出现横梁堵住前口就退回分片 |
| 回折灯与包围 | 依原车分别追上支、外竖折、下支、内尖四段。若有车漆舌面伸入，上下支之间保留实心舌面及暗缝。灯座、反射器、透镜沿同一空间边框生成，灯珠取载体局部参数，避免世界高度重复叠加 | 侧面必须见下折深度，正面需见上下支之间的车漆。关发光仍要保留凹腔。检查每排首、中、末与最远灯珠到本侧安装面的距离，不能用另一排最近点替代 |
| 门后风道与侧裙 | 门尾内收、后肩前缘、裙边抬升围成真实入口。按入口、喉部、内壁分别建截面，保留遮挡所需背板。开口处同时修外板、内衬、底壳、饰条 | 沿实物能看到内部的方向查首个不透明面，在对应高度看剖面。区分真实有色内壁和挡住入口的整张皮。局部开口不能用整片删掉内衬代替 |
| 后肩、尾灯、尾板 | 以横向截面包住左右角。分开上沿外挑、弧形灯槽、下方收进的牌照窝、两侧回卷与底部边缘。尾部至少对照中线、窝口、灯角、后轮后缘的相对纵深 | 锁后斜及低后角度确认侧面能看到回卷灯角。用无漆白模检查灯槽、内凹和后肩，平直竖墙加一条灯不算形成尾面 |
| 前铲与尾部扩散器 | 先做连续有厚度的曲唇和由车底上扬的底盘流道，再做两侧折回、喉部、出口、沿曲面渐变的导流鳍与中线附件。鳍根跟随底板，鳍尖的截面与后缘按实车变化 | 低角度看前铲离地与中部抬升、后口的轮廓和分流空隙。用入口、喉部、出口剖面查上下贯通与连续支承。平板外悬一排等高矩形片应返工 |
| 尾翼、端板、支架、百叶 | 沿展向控制弦长、拱弯、前缘半径、后缘厚度与端部收束。根据实车确定翼架的落脚、包覆和上穿位置，端板及百叶另作薄壁 | 侧面查端板的长高与姿态，正后查翼展和中间透空，俯视看弦线及后盖层次。分段量底座至车体、支架至底座、支架至翼面的连接。外观模型不宣称气动性能 |

### 10.2 逐站绝对截面，保留每条特征线

在后台预载 `assembly.vehicle,assembly.clearance,workflow.audit`。先查 `vehicle("help", {})` 的 `profiles_mm.version`。仅修订插件具有 1 版。旧版分片用 [变化截面](../methods/surface-sections.md#variable-section)。不能把普通 `loft` 或查询帮助记为已用变截面。用下列函数传入自己从参考建立的每个分件，保留回执和对应对象。所有位置均为同一局部坐标系中的绝对毫米，1 BU = 1 m，不强制移动到车头原点。轴 X 的点为 [Y,Z]，轴 Y 为 [X,Z]，轴 Z 为 [X,Y]。

```python
from dsh_blender_runtime.kernel import kit
vehicle = kit.api("assembly.vehicle")

def make_section_part(name, axis, rails, rows, *, closed=False, caps=False, sharp=(), steps=4, flip=False):
    assert (vehicle("help", {}).get("profiles_mm") or {}).get("version") == 1
    data = dict(axis=axis, rails=list(rails), stations=rows, closed=closed,
                caps=caps, steps=steps, sharp=list(sharp), flip=flip)
    info = vehicle("loft", {"name": name, "profiles_mm": data})
    if not info.get("ok") or info.get("section_source") != "profiles_mm":
        raise RuntimeError(str(info.get("error", "missing profile receipt")))
    assert info["stations_input"] == len(rows) and info["rail_count"] == len(rails)
    return info
```

每行形如 `[站位, [[u0,v0],[u1,v1],…]]`，站位递增。每站相同起点、绕序、点数和语义，闭环不重复首点。前脸回包与尾翼用 Y 轴从一侧到另一侧，纵向曲面用 X，立式端板可用 Z。原始站保留，站间 `steps=1…32` 按各坐标做保形三次插值。显式标记 `sharp` 中的纵向硬边名。插值不能恢复缺失的控制线。截面拓扑变了就沿实际分界拆件，禁止挤成零面积尖端。

- 开片用两个开关均假，按需要回边或加厚后检查。闭周、两端开口的风道用 `closed=True, caps=False`。独立实心翼型用两者均真，自动外法线。只在无端盖时用 `flip` 反向。每件用唯一名称。开口件还要修邻接壳体，检查周向、边界数与装后通视。
- 按车轮实际外径、胎宽、轮心和设计间隙分别切每层。保留有厚度的轮舱内衬与拱口回边。逐轮逐件查外胎、轮辋、轮辐和制动件对外皮、轮眉、内衬、下裙等的三角面相交，分清面内严格穿插、贴合和采样间隙。再查内衬遮挡，做法见 [§8](../methods/assembled-visibility.md#final-assembly)。单查可见性不能证明不穿插，采样最近距也可能高估净空。
- 保留初稿，先返工同一车。每次从修后工程重新输出前后斜视灰模、同侧完整图和最差局部。逐项按原照片核对上表，再查最终装配。附上本轮工程版本、回执、最差偏差、仍不确定项。四轮全过也不替代前后造型。确认存在的差异继续修，不能以测试通过、对象齐全或生成图片代替成品验收。

### 10.3 让模型自己报告错在哪里

正侧轮廓相近时，整车 IoU 仍可能遗漏灯的下折、端板或扩散器。若 `vehicle("help", {}).get("landmarks", {}).get("version") == 1`，在成车场景调用 `vehicle("fit", {"landmarks": cfg})`。该分支只读。旧版用[车壳返工](vehicle-body.md#shell-review)的独立点和 [同框量测](../methods/registration.md#registration)。不要同时传站表拟合参数。

- `cfg` 含 `camera` 对象名、`model_size` 和 `reference_size` 原始 [宽,高]。用完整透视或正交画布、方形像素。锁定同机位和画布用 `anchors=[]`。否则给两个 `{"object":实际轮心对象名,"ref_px":[横坐标,纵坐标]}`，使用求值后原点做等比旋转与平移。不要将轮胎网格的原点错当轮心。透视照片未解相机写 `projection_matched=false`。车型、状态、可见侧或姿态有差异写 `state_matched=false`，未确认的因素不可默认已匹配。
- `checks` 每项含唯一 `key`、实际 `objects` 名称列表和 `bounds_px=[左,上,右,下]`。只知灯罩下缘就只填下边，其余用 null。侧翼、灯组、前铲与尾板分开。仅填已确认的 `tol_px`。开口另给 `sight_px=[[x,y],…]`，取原图上应看到内部的点，查 `sight_hits/sight_count` 及 `sight_first`。没有指定点就不能声称验证了通路。
- `delta_px` 是投影几何减参考，向右、向下为正。灯下沿大幅负差先重做下折。投影取整件几何边界，包含被挡部分。`first_hits/sampled` 取整件三角面中心，并非像素面积。首命中含玻璃。按本体检查材质与透明性。视口与渲染可见性或细分不同先对照实际终图。未标定、未给公差或有遮挡疑点读作 `degraded`。每次重建后沿用同一套独立标记，再看前后斜图和灰模。单项边界通过不能代替实际装配检查与成车验收。

### 10.4 分轮回转与胎肩检查

若帮助中有 `wheel_mm.version=1`，轴向为 Y 的成品外胎可逐轮调用 `vehicle("loft", {"name": 唯一名称, "wheel_mm": spec})`。先按前后轴分别确认胎外径、轮辋座半径、实际胎宽和轮心。传本车局部 `center=[x,y,z]` 毫米、`outboard=1` 或 `-1` 指向该侧外部。可用 `radius,seat_radius,width` 生成无载圆肩基础胎，或传自定 `profile=[[半径,朝外轴向位移],…]`。二者选一，后者需按同一方向绕截面一圈，末端不重复首点。四的倍数 `segments` 让顶、底和左右端都有采样点。轮心是对象原点，禁止再叠加一次平移。

肩部避免用轮辋的固定外加值混接外胎的固定内减值，两条斜线很容易交叉。看到 `wheel profile: section edges i/j cross` 就回到标出的两段，用实际胎壁高和半宽重新布点。纵槽先给两端留过渡段，查闭口边、重复点、局部折返和左右法线。不能靠整体翻法线修交叉。读 `actual_radius_mm, actual_width_mm, ground_z_mm`。另做胎纹、轮辋、辐条和制动。检查装配后两侧的真实外皮、轮衬和圈内露出范围。只看平地接触或单件合法性仍不够。轴向与模板不符可统一变换装配根或自行回转，按同一剖面规则验形。

### 10.5 轮口、风挡与灯槽共边

只保留单元中心在轮圆外的四边面会形成台阶。用同一条空间边界同时定义面板缺口、回边和相邻件的起点，在轮拱、灯角、格栅、窗柱拐角处加控制点，沿原边切开或直接按边放样。检查镜像两边的法线、玻璃横跨中心线的实际宽度与窗框的缝隙。用镜像前的绝对值生成左右两排坐标再写进同一侧会叠面，近处一半只剩空洞。

帮助有 `patch_mm.version=1` 时，用 `vehicle("panels", {"object_name": 新部件名, "patch_mm": 配置})` 生成按实车边界搭出的面。旧版按相同点序自行分片。配置的 `rows` 是多排 `[[x,y,z],…]`，绝对毫米，排与排同点数、同次序。每排从中线 Y=0 到正 Y 侧窗框，设 `mirror_y=true` 可生成共用中缝的整片风挡，不对已完整的曲面二次镜像。封闭轮廓的入口与回边用 `closed=true`，每排一圈不重复首点，不和镜像一起用。沿入口周向自行加密，`steps` 仅在环与环之间插值。开片时两方向都插值。相邻面需同一母线、分段、点数与参数，不能只对齐两个端点。

检查 `boundary_edges` 和无端盖的开口，必要时用 `flip` 改绕序。这个模式输出新面，不会自动挖掉挡在前面的旧钣金或内衬。厚度沿面法向检查，先复测无修改器时的退化面，避免把反折、重复行列和极短边交给等厚偏移。若出现长刺，找出偏移前后跨度突变的对象，修正截面方向、重复点和折面后再求值。不能靠挪相机或忽略超长件过关。

### 10.6 准备终稿前在同一工程实测

若 `vehicle("help", {}).get("assembled", {}).get("version") == 1`，用下列检查复测世界 Y 轴横向的车辆。每个轮组一行，`id` 唯一，`hub` 是轮心对象名，`tire` 和 `spokes` 各指实际几何对象，`parts` 列出该轮全部实件的名字，含前述轮胎、轮辋、辐条、轮芯和制动系统。轮胎与轮辐分件。左右 `outboard` 分别按外侧 Y 符号填 1 或 -1。四轮车默认检查 4 个轮组。车轮轴向不符时在副本统一变换或独立量测。仅在 `exclude` 填明确的布景名，保留支承、内衬、饰件和导流件。余下几何逐一与车轮检查，不按名称猜测是否车壳。

```python
def review_car(vehicle, wheel_rows, probe_radii, body_change_limit, studio_names):
    options = dict(wheels=wheel_rows, radii_mm=probe_radii, rays=360,
                   bounds_change_mm=body_change_limit, exclude=studio_names)
    result = vehicle("package", {"assembled": options})
    if result.get("mode") != "assembled" or len(result.get("wheels", [])) != len(wheel_rows):
        raise RuntimeError("缺少真实装配回执，普通比例检查不能代替")
    return result
```

按车轮尺寸选多条经过轮辐的采样半径。按允许的加厚、倒角和变形量预先说明 `bounds_change_mm`，量的是原网格与求值网格各边界坐标的最大变化。查 `outliers`、逐轮 `crossed_parts`、`overlaps`、`tire_self_candidates` 和 `spokes.blockers`。严格交叉先返工，相切候选单列复验。首命中含透明物，需查真实材质。静态表面检查不证明最小净空、完全包含、转向或压缩行程。另查 `clear_check`、胎肩剖面、曲面衔接、灯罩与后盖的实际形态。读 `verdict` 及错误，缺结果或 `degraded` 不可判过。

后轮与扩散器前端相交时，仅在进入轮胎包络的侧段后移入口或收窄肩部，保留中央连续上扬的通道，沿轮内壁复核。侧条、后肩导流面绕开轮口。尾部横片用有向车轴判断入口和出口，避免向车后延长出界。尾灯、牌照窝和两边卷入的包围按实车复核纵深，一块墙贴牌照或底部外悬两层平板应返工。

---

延伸阅读 · [整车接口、遮挡与轮内虚接](../recipes/vehicle-interfaces.md) · [指定车型独立复核](../recipes/vehicle-review.md) · [变化截面与多片共边](../methods/surface-sections.md) · [阅读地图](../foundation/README.md)
