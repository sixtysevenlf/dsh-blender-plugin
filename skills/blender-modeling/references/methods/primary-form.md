---
id: primary-form
kind: method
title: "主形首检与独立复查"
applies_to: "白模、返工与旧工程的跨件轮廓、主要空隙和接口复查"
not_for: "局部美化替代主形修正，或用未测量区域推断通过"
stability: draft
tags: ["graybox","reference","evaluation"]
source: "R54 · multiview-calibration.md · 631–710"
---

# 主形首检与独立复查

先比较原片与同机位成图，再用灰模和第二角度定位差异。工具的参数和证据格式见[等比画布](registration.md)。

<a id="primary-form"></a>
### 10.11 白模首检与复测

**在 S1 从参考独立建立检查表。** 先看全图，按真实对象划分连续面、硬折、开口、接头和遮挡。用户标注的区域排在首位，标记只用于定位，测量回到同版本未标注的原图。没有圈图也主动查跨件处。每条记录写下起止、内部检查站、方向、真实可见层、禁交的两件、标尺和不确定性。不要从成品挑选最有利的几段，或把对齐点、建模节点再次当作独立证据。

**白模停在 S2，先看最差区间。** 同一物件至少分开检查外轮廓和内部物体分界。外形的两端和总高相符仍可能在中间多一处峰谷。关掉装饰和强反射，保留全部装配件，按原位正投影或已匹配相机扫轮廓。另核斜视、分件色或剖面。先确认异常来自形体、遮挡还是拍摄条件。测得异常且有独立证据时，修主形后按原始检查表重测。只要关键段缺测或被挡，原记录保持待核。不要用全图平均、网格无自交或另一个部件的通过替代。

| 先辨别 | 取证 | 改动范围 |
|---|---|---|
| 连续线还是设计折角 | 沿交界前、中、后连续取站，标出每次斜率反转。用第二视角区分反光、附件轮廓和主体轮廓 | 连续线共享控制曲线及接缝截面。真实台阶、悬空翼片、窗洞、货斗或分离驾驶室按边界分段，禁止一律抹平 |
| 有无形体与层次 | 分别描外缘、开口内缘和遮挡边，用首命中对象、斜视与局部剖面对照。亮面相邻或颜色相同不能证明连体 | 缺少实体先补结构。独立面已存在且可见、分缝仍不可读时，检查实际缝宽、边缘回折、面法线和反射。勿重复叠片或仅画黑线 |
| 内外件穿插 | 对受影响壳件与相邻支架、内骨架、玻璃或盖板逐对测量。分开看实体内埋、严格交线、贴合和间隙 | 禁交件进入另一件内部应返工。设计接合需剖面和支承证据。开放面、临界面、预算不足不能作净空证明 |

车辆从车顶经后柱到后围，分别看中脊、左右外缘、窗带和肩线。立柱、饰板、玻璃和进气腔依照片判别，不能仅凭深色区域认定玻璃或通孔。比较移除玻璃的副本时另保留完整装配视图。检查侧盖板的投影范围、缝线、盖下开口和左右差异。对家电可用外壳转角、门缝和内胆，对家具可用靠背上边、扶手及连接杆执行同一方法。检查点和容差均取自当前资料，不移植其他案例的像素或造型。

#### 车辆接口

先读取本轮 `vehicle_help`。以下为可选的参数分支。仅装 Skill 或旧插件时按后面的独立路径复算，不能声称运行了缺失的算子。批处理按既有通道在独立作业中使用已预载的 `assembly.vehicle`。

1. **按整段放样。** `vehicle_loft` 的 `profiles_mm.rail_guides` 是数组，每项为 `{rail,component,knots_mm}`。用整段已解算的三维截面，轴向按毫米增序。每个 `knots_mm` 由至少两个 `[轴站,目标值]` 构成，须覆盖整张截面表。`component` 指定 `u` 或 `v`，X 放样对应 Y 或 Z，Y 对应 X 或 Z，Z 对应 X 或 Y。仅替代所选坐标，其他列沿原始整段插值。保留真实转折。不能把未标定照片像素直接输入毫米表。
2. **保留独立分件。** 沿同一组母线生成多件时，每次使用完整原表、同一单位、相同导线及对应顺序，另给不同的对象名和 `profiles_mm.span_mm=[起站,终站]`。分段时 `caps=false`，禁用自动壁厚和内层。邻件分界取同一位置。记录 `guided.guides` 的曲线摘要、端值和解析斜率。曲线一致只说明选定坐标共享参数。检查求值顶点、边界全长、切向与灰模高光。采样不足时加密共同站。需要缝隙的分件按实物留缝。任意三维回卷仍按[环形开口](registration.md#perimeter-trim)拆片。
3. **量实际轮廓。** `vehicle_fit` 可在 `landmarks` 里单独传 `contours`，或同时保留 `checks`。每项给唯一 `id`、`side`、`guide_px`、`band_px`、`step_px` 和 `objects`。参考原点在左上，按像素索引提供至少三个 `[x,y]` 点。从上或下扫时按列递增，从左或右扫时按行递增。沿扫描方向从外向内在半开带内找首次命中。用整数步距覆盖两端、全部拐点与独立中间站。只将经核实的布景列入 `background`，把不应露出的实件列入 `forbidden`。其他前景按遮挡处理，不能穿过前件假装看见后件。
4. **解释结果。** 正误差代表内凹，负误差代表外鼓。`rows` 逐站记录首命中与有符号偏差。`intervals` 列连续异常，`interior_vs_chord` 对比扣除两端线性偏差后的中段。缺站或遮挡时该值可能为空。导线拐点之间按原图分段线性插值，曲率较大时须回到参考加点。同画布不保证机位相同。`projection_matched` 或 `state_matched` 未确认时只给诊断，不能给尺寸结论。无依据时省略 `tol_px`。核查 `verdict`，返回 `ok` 仅表明量测调用成功。
5. **查装配。** `vehicle_package` 保留既有 `assembled` 轮组与实际清单，另传 `interface_checks=[{id,parts:[A,B],policy}]`。`clear` 表示不允许相穿，严格交叉或闭合体内埋样点判失败。相交时看 `strict_pairs`、`examples` 和 `sample_bounds_mm`，三角片对数不等于穿透深度。包围盒重叠而缺乏确定证据时保留待核。`review` 保留设计搭接待判，查[接合面复核](registration.md)和实际剖面。不得通过改成 review 或排除目标件消除错误。零交线不能证明已贴合。

#### 证据与离线核对

无新接口时，在实际 Blender 只读重开中取求值网格。使用同一相机逆投影逐站发射像素中心射线，保留所有遮挡。将结果按下列格式记录。分别用另一种三角面检测、截面或独立灰模复查。若缺乏可用机位或计算通路，保留缺项。

运行 `node references/shape-check.mjs --primary-example` 查看最小格式，`node references/shape-check.mjs --primary evidence.json` 核验本轮记录。示例仅供格式参考。主形记录也可放在通用报告的 `primary` 字段，按任务设 `primaryRequired=true`。

- `plan` 先于白模从资料建立，含原始参考标识、各段方向与站位范围、最大步距和项目容差、所有待测件对和独立观察项。无相关装配接口时给 `noInterfacesReason`。未设容差只能作诊断。禁止为了过检事后删段或改阈值。
- `stage` 用 S2 或 S7。当前工程的 `revision`、实测的 `sampledRevision` 和各项观察的版本须相同。核对 `plan.reference` 与 `measuredReference`。用实际存盘和原图摘要绑定证据。输入 `contours` 取自 fit 的同名数组，`interfaces` 取自装配返回的 `interface_checks`。保留原生回执，勿按期望重写。
- `observations` 按计划逐项填 `id,revision,state,proof`，至少包括独立角度或剖面、内外分层及边界可读性。明确失败写 fail，证据不足写 unknown。设计接头复核后在报告副本附 `disposition` 和 `designProof`，不能覆盖原始记录。
- 结果为 `rework` 时按失败处回到 S2。结果为 `unresolved` 时补齐对应证据。只有 `reviewable` 才进入人工核对，脚本无法验证图片真伪、遗漏的特征或错误的设计前提。S7 重新打开实际成品复查同一计划及受影响接口，不能沿用旧稿结论。

<a id="existing-inspection"></a>
### 10.12 没有制作方记录的独立验收

已有工程可从当前存盘直接开始独立 S7。制作方没有提供初检时，历史过程保留未知，不补造 S2，也不跳过本次实测。验收者从原图与工程独立建立计划。圈图只定位，量测用同版未标注原片。

1. **固定输入。** 核实静态或动态范围，分开不同状态与辅助视图。记下当前工程和主参考的摘要。只读重开，不移动正式相机，不改对象，不保存场景。
2. **从原片选段。** 先查主体跨件的连续边、接缝、轮廓转折和内部层次。量交界前、中、后，独立留点，记录最差区间、偏差方向和第一命中。区分主体、前景附件与内部骨架。设计折角要保留。不要用包围盒顶点代替中段，也不要把另一姿态的照片当成新增交付要求。
3. **分清透光与穿出。** 透明壳体下能看到骨架不代表正常透光。先查装配后的第一命中，再查内外件交线和内埋样点。首个几何面是内部零件时，按该位置剖切检查。第一面是玻璃时也要检查有无局部穿过内壁。不能用涂黑或降低透光来替代几何复测。把禁止相穿的两组实际对象列为 `clear_groups`，展开全部组合。设计接合另列 `interface_checks`，与 §10.11 使用同一判据。一次最多 128 对，多批按原清单核销。
4. **生成本次原生回执。** 查 `vehicle_help` 的 `inspection`，在同一已重开的存盘上直接用 `vehicle_package` 的独立分支。它与 `spec` 和 `assembled` 分开，不要求轮组或原作者记录。仅检查列出的区间和件对，不能因此跳过完整装配复核。每个视图单独建档。输入 `contour_plan` 按 §10.11 填写，包含相机、画幅、标定状态和 `contours`。先依据真实参考决定哪些层应当可见。无可靠成对图片时仍可单独跑接口检查，轮廓保持待核。

下例变量由验收者在本次工作区取得。`v` 为后台作业已预载的 `assembly.vehicle`。只把证据另存到新文件。需要的原照和工程路径均来自当前委托。

```python
import hashlib, json
from pathlib import Path

def file_digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

spec = dict(reference_sha256=file_digest(reference_path),
            expected_sha256=file_digest(candidate_path),
            landmarks=contour_plan,
            clear_groups=[dict(id='clearance', first=outer_names, second=inner_names)])
check = v('package', {'inspection': spec})
if not check.get('ok') or check.get('mode') != 'inspection':
    raise RuntimeError(check.get('error', 'Missing independent receipt'))
with Path(review_path).open('x', encoding='utf8') as stream:
    json.dump(check, stream, ensure_ascii=False, allow_nan=False)
```

5. **核对结论。** 原始返回直接交给 `node references/shape-check.mjs --primary 本次回执.json`。实际读 `verdict`、`primary.contours` 和 `primary.interfaces`。`ok` 表示调用完成。独立观察项初始均为 unknown。原始返回保留不动，在副本的 `primary.observations` 中补充新测剖面、层次、边界可读性和对应摘要，再复核一次。已确认的禁交穿插判返工，证据空白不能消掉失败。未知镜头不得报告绝对尺寸。无装配关系时写 `no_interfaces_reason`。
6. **旧实现回退。** 没有 `inspection` 时按 §10.11 用当前工程摘要自建 S7。实际运行支持的接口或独立剖切。保留待核项并说明缺失的能力。只获验收授权时到此报告，不改模。

<a id="vehicle-route"></a>
### 10.13 算子与后台脚本的实物核对

只在定位原因时查看工具路径。先用实拍判断外观。不要用算子使用次数、代码行数、可见点比例替代整车或部件的还原度。

1. 先辨别通道。已连接 GUI 可用 `blender_op` 的执行型算子，`blender_py` 用于获准的 GUI 局部操作。全新或长作业走 `blender_run` 的 headless。后者内部可调原生算子。预载、提交、查询、收件和实际建件不能混计。
2. 后台入口为 `from dsh_blender_runtime.kernel import kit` 及 `v = kit.api('assembly.vehicle')`。用 `v('help', {})`、`v('loft', args)`、`v('panels', args)` 等形式。不要把返回对象当成具有 `v.help()` 或 `v.loft()` 方法的模块。调用异常时先核实预载地址、当前版本、分发名称与输入。GUI 不可用不是后台算子的几何缺陷。
3. 同一后台进程中可在准备好场景后执行 `v('package', {'usage': {'action':'begin'}})`。建完并完成该批修改后将 `v('package', {'usage': {'action':'end'}})` 返回值写入本次独立作业回执。中途只读用 snapshot，主动放弃用 discard。此功能默认不启用，不写磁盘，不跨作业、不跨场景。重开时使用先前保存的回执和实际网格交叉核对。
4. `calls` 与 `outcomes` 统计分发后的调用和结果。`creation_calls` 包含尝试失败的建件调用。区分 `matched_new`、`base_mesh_changed`、缺失物体和 `unattributed_new`。最后一类也可能来自导入、复制、其他专用算子或直接建网，必须查实际来源。初始网格摘要只覆盖坐标和拓扑，另查修改器、材质、父级和求值外观。记录异常、数量截断和未覆盖部分。
5. 合适的标准操作先走已验证接口。确实不适用或失败，记录哪项要求无法表示、实际错误和回退后的实物复查结果。补充自定义建网时仅处理缺口。不要为了增加覆盖率而新建不出现在作品里的对象，或对照图不够像时把问题归咎于调用通道。 对称半截面可用 `profiles_mm.half_section`，单块外皮的多片共边可用 `patch_mm.tiles`。取舍依据是原物的分界和形态。

---

延伸阅读 · [等比画布、照片叠图与分件证据](../methods/registration.md) · [还原度、成品质量与返工顺序](../recipes/fidelity-review.md) · [指定车型独立复核](../recipes/vehicle-review.md) · [阅读地图](../foundation/README.md)
