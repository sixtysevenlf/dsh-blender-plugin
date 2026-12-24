---
id: headless-context
kind: method
title: "后台上下文和数据 API"
applies_to: "无头作业中遇到模式、选区、活动对象和视口依赖问题"
not_for: "替代可用的建模算子或假定上下文相关代码可跨版本直接运行"
stability: draft
tags: ["headless","api"]
source: "R54 · HANDBOOK 341–371"
---

# 后台上下文和数据 API

在单独作业副本中确认对象、模式和反馈范围。下面是典型经验，具体能否调用以目标 Blender 构建的上下文和实际回执为准。

### 坑四：headless 下慎用 bpy.ops

`bpy.ops` 的很多算子是**context 依赖**的：要求"当前是编辑模式 + 活动对象是它 + 有选择集 + 有合适的区域（VIEW_3D）"。
在 `blender -b`（无窗口、无区域）里，这些前置条件经常不成立，于是你拿到的是
`RuntimeError: Operator bpy.ops.mesh.xxx.poll() failed, context is incorrect` 这种**看不出原因**的失败。

| 类别 | headless 下的表现 | 建议 |
|---|---|---|
| `primitive_*_add`（加基本体） | ✅ 稳 | 直接用 |
| `object.modifier_apply` / `modifier_add` | ✅ 基本稳（给 `view_layer.objects.active` 就好） | 直接用，注意 apply 前把对象设为 active |
| `object.mode_set` + `mesh.*`（挤出 / 内插 / 环切 / remove_doubles…） | ⚠ 常见 poll 失败 | **改 bmesh**（见网格 API 备查） |
| `mesh.loopcut_slide`、`transform.*`、`uv.*` | ⚠ 依赖区域 / 模态输入 | 不要用；用 bmesh 或直接改 data |
| `object.shade_smooth` / `object.select_all` | ⚠ 依赖 view_layer | 用 data API（见下） |

替代写法（**推荐**）：

```python
# 平坦/平滑着色：直接改面属性，不碰 ops
for p in obj.data.polygons:
    p.use_smooth = False        # 或 True

# 法线一致化：bmesh 版（等价 normals_make_consistent）
import bmesh
bm = bmesh.new(); bm.from_mesh(obj.data)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(obj.data); bm.free(); obj.data.update()
```

必须用 ops 时：用 `bpy.context.temp_override(...)` 补齐 context，或者**改走 GUI 通道**（`blender_py`，那里有真的窗口与区域）。
判据：**同一段脚本在 headless 里报 poll/context 错、在 GUI 里正常 → 就是这个坑**，不要去怀疑几何数据。

---

[会话与工具](session-and-tools.md) · [网格 API](mesh-api.md) · [阅读地图](../foundation/README.md)
