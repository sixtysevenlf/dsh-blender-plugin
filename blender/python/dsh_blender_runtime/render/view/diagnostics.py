"""近空帧诊断：场景包围盒、覆盖率、入画物体。"""

import bpy

from .matrices import make_proj_matrix, make_view_matrix

EMPTY_PNG_BYTES = 8000


def _receipt_extras(s, readback=None, started=None):
    """回执里的会话事实：生效的 capture 设置、诊断开关、请求时附分段耗时。

    暂停态路径没有 per-call 参数，回执必须记录“这次到底用了什么”，否则
    dispatcher 与 add-on 两条路径无法对账。
    """
    from dsh_blender_runtime.kernel import facts as _facts

    current = _facts.current()
    out = {
        "capture_settings": {
            "shading": s.get("shading"),
            "overlays": s.get("overlays"),
            "background": bool(s.get("background")),
            "color_management": bool(s.get("color_management")),
            "engine": s.get("engine"),
        },
        "readback_probe": current.diagnostics.get("readback_probe", "once"),
    }
    if readback is not None:
        out["readback"] = readback
    if current.diagnostics.get("timings", False) and started is not None:
        import time as _time

        out["timings_ms"] = int((_time.perf_counter() - started) * 1000)
    return out


def _scene_bbox():
    """当前场景可见 mesh 的世界 bbox + 最长边（给"瞄空"自诊断建议用）。"""
    from mathutils import Vector
    import numpy as np
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH" and not (o.hide_render or o.hide_viewport)]
    if not meshes:
        return None
    pts = []
    for o in meshes:
        for c in o.bound_box:
            p = o.matrix_world @ Vector(c)
            pts.append((p.x, p.y, p.z))
    A = np.asarray(pts, dtype=float)
    mn, mx = A.min(axis=0), A.max(axis=0)
    size = mx - mn
    return {"min": [round(float(x), 4) for x in mn], "max": [round(float(x), 4) for x in mx],
            "center": [round(float(x), 4) for x in (mn + mx) / 2.0],
            "span": round(float(size.max()), 4), "objects": len(meshes)}


def _coverage(rgba, w, h, clear=None, stride=4):
    """画面里"非底色像素"占比（0..1）——判"自定义视角是不是瞄空了"。子采样（约 1/16 像素）。"""
    try:
        import numpy as np
        A = np.frombuffer(rgba, dtype="uint8").reshape(h, w, 4)[::stride, ::stride, :3].astype("int16")
        if clear and len(clear) >= 3:
            ref = np.asarray([int(round(float(c) * 255.0)) for c in clear[:3]], dtype="int16")
            return float((np.abs(A - ref).max(axis=2) > 8).mean())
        flat = A.reshape(-1, 3)
        if len(flat) == 0:
            return 0.0
        uniq, cnt = np.unique(flat, axis=0, return_counts=True)
        ref = uniq[int(np.argmax(cnt))]
        return float((np.abs(flat - ref).max(axis=1) > 8).mean())
    except Exception:
        try:
            n = len(rgba) // 4
            if n == 0:
                return 0.0
            base = tuple(int(round(float(c) * 255.0)) for c in (clear or [0, 0, 0])[:3])
            step = int(max(1, stride))
            diff = total = 0
            for i in range(0, n, step):
                j = i * 4
                total += 1
                if ((rgba[j] - base[0]) ** 2 + (rgba[j + 1] - base[1]) ** 2 + (rgba[j + 2] - base[2]) ** 2) > 64:
                    diff += 1
            return diff / max(1, total)
        except Exception:
            return 0.0


def _objects_in_frame(s, vm=None, pm=None):
    """按相机矩阵把每个可见对象的 bbox 投到画面里：返回 (in_frame_names, min_margin_px)。
    比"数非底色像素"可靠 —— background=true 时世界底色也算像素，纯覆盖率判不出"瞄空"。
    注意：mathutils.Matrix 只能跟 mathutils.Vector 乘（跟 numpy 数组会 TypeError，自检抓到过）。"""
    from mathutils import Vector
    if vm is None:
        vm = make_view_matrix(s["from"], s["look_at"])
    if pm is None:
        pm = make_proj_matrix(s["width"], s["height"], s["lens"], s["sensor"], s["clip_start"], s["clip_end"],
                              s["sensor_fit"], s["ortho"], s["ortho_scale"], s["shift_x"], s["shift_y"])
    vpm = pm @ vm
    w, h = float(s["width"]), float(s["height"])
    names, best = [], None
    for o in bpy.context.scene.objects:
        if o.type != "MESH" or o.hide_render or o.hide_viewport:
            continue
        inside = False
        for c in o.bound_box:
            p = o.matrix_world @ Vector((c[0], c[1], c[2]))
            clip = vpm @ Vector((p.x, p.y, p.z, 1.0))
            if clip[3] <= 1e-9:
                continue                      # 在相机背后
            ndc = clip.xyz / clip[3]          # mathutils：切片 [:3] 会退化成 tuple，用 .xyz 才拿到 Vector
            x = (ndc[0] + 1.0) * 0.5 * w
            y = (ndc[1] + 1.0) * 0.5 * h
            if -0.1 * w <= x <= 1.1 * w and -0.1 * h <= y <= 1.1 * h:
                inside = True
                mx = min(x, w - x, y, h - y)
                best = mx if best is None else min(best, mx)
        if inside:
            names.append(o.name)
    return names, (None if best is None else round(float(best), 4))


def _empty_frame_note(cov, bbox, s, in_frame=None):
    """画面几乎为空时的可执行告警（而不是让用户自己去按 Home）。"""
    empty = (in_frame is not None and len(in_frame) == 0)
    if not empty and (cov is None or cov > 0.004):
        return None
    sug = None
    if bbox:
        import math as _m
        c = bbox["center"]
        span = max(float(bbox["span"]), 1e-6)
        v = [float(s["from"][i]) - c[i] for i in range(3)]
        n = _m.sqrt(sum(x * x for x in v)) or 1.0
        d = 2.2 * span
        sug = {"look_at": c, "from": [round(c[i] + v[i] / n * d, 4) for i in range(3)], "lens": s["lens"]}
    return {"code": "frame_looks_empty", "coverage": round(float(cov or 0.0), 6), "scene_bbox": bbox, "suggest": sug,
            "objects_in_frame": list(in_frame or []),
            "why": "画面里没有可见几何 —— 自定义视角瞄空（from/look_at 与场景不在同一处）"
                   if in_frame is not None else "画面里几乎只剩底色 —— 自定义视角多半瞄空",
            "hint": ("用返回的 scene_bbox.center 当 look_at；或直接用 suggest 里那组 from/look_at 再出一次"
                     if sug else "当前场景没有可见 mesh —— 自定义视角当然只有底色")}
