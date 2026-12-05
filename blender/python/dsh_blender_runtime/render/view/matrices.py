"""自建 view/projection 矩阵与相机参数解析（与真相机对拍，误差 ~1e-7）。"""

import bpy, json, os, tempfile

def _dump(obj):
    """与本模块其余部分一致的 JSON 序列化（不依赖共享内核）。"""
    return json.dumps(obj, ensure_ascii=False, default=str)


CAMERA_MAX_SIZES = (544, 768, 1024, 1280)


WIN_DEFAULT = os.path.join(tempfile.gettempdir(), "dsh_view_capture.png")


VIEW_VERSION = 3


def make_view_matrix(frm, look_at, up=(0.0, 0.0, 1.0)):
    """相机空间 → 与 cam.matrix_world.inverted() 一致（-Z 朝视线，Y 朝上）。"""
    from mathutils import Vector, Matrix
    frm = Vector(frm[:3])
    look = Vector(look_at[:3])
    d = look - frm
    if d.length < 1e-9:
        d = Vector((0.0, -1.0, 0.0))
    d.normalize()
    q = d.to_track_quat("-Z", "Y")
    return (Matrix.Translation(frm) @ q.to_matrix().to_4x4()).inverted()


def make_proj_matrix(w, h, lens=50.0, sensor=36.0, clip_start=0.1, clip_end=1000.0,
                     sensor_fit="AUTO", ortho=False, ortho_scale=1.0, shift_x=0.0, shift_y=0.0):
    """与 Object.calc_matrix_camera() 逐元素一致（landscape/portrait/ortho 均已对拍）。"""
    from mathutils import Matrix
    w = float(max(1, w)); h = float(max(1, h))
    fit = ("H" if w >= h else "V") if str(sensor_fit).upper().startswith("AUTO") else str(sensor_fit)[0].upper()
    if fit == "H":
        hx = sensor / 2.0
        hy = hx * (h / w)
    else:
        hy = sensor / 2.0
        hx = hy * (w / h)
    cs = float(clip_start); ce = float(clip_end)
    if ortho:
        sx = float(ortho_scale)
        x_extent = sx if fit == "H" else sx * (w / h)
        y_extent = sx * (h / w) if fit == "H" else sx
        p00 = 2.0 / x_extent; p11 = 2.0 / y_extent
        return Matrix(((p00, 0.0, 2.0 * float(shift_x), 0.0),
                       (0.0, p11, 2.0 * float(shift_y), 0.0),
                       (0.0, 0.0, -2.0 / (ce - cs), -(ce + cs) / (ce - cs)),
                       (0.0, 0.0, 0.0, 1.0)))
    p00 = lens / hx; p11 = lens / hy
    return Matrix(((p00, 0.0, 2.0 * float(shift_x), 0.0),
                   (0.0, p11, 2.0 * float(shift_y), 0.0),
                   (0.0, 0.0, -(ce + cs) / (ce - cs), -(2.0 * ce * cs) / (ce - cs)),
                   (0.0, 0.0, -1.0, 0.0)))


def _vec3(value, fallback=None):
    """Accept [x, y, z] or "x,y,z"; raise ValueError on anything else."""
    if value is None or value == "":
        if fallback is None:
            raise ValueError("缺少坐标")
        return [float(component) for component in fallback]
    if isinstance(value, str):
        parts = value.replace(" ", "").split(",")
    else:
        try:
            parts = list(value)
        except TypeError:
            raise ValueError('坐标必须是三个数或 "x,y,z" 字符串：%r' % (value,))
    if len(parts) != 3:
        raise ValueError("坐标需要 3 个分量：%r" % (value,))
    try:
        return [float(part) for part in parts]
    except (TypeError, ValueError):
        raise ValueError("坐标需要三个数：%r" % (value,))


def _capture_default(name):
    """会话默认值（``settings.capture``）；没有 add-on 时返回 None。"""
    from dsh_blender_runtime.kernel import session as _session

    return _session.value("capture", name)


def _engine_ident():
    """``settings.engine.default`` → 渲染标识；空偏好保留场景引擎语义（None）。"""
    from dsh_blender_runtime.kernel import session as _session
    from dsh_blender_runtime.kernel import engine as _engine_mod

    pref = _engine_mod.normalize(_session.value("engine", "default", ""))
    if pref == "eevee":
        import bpy

        return _engine_mod.eevee_order(bpy.app.version)[0]
    if pref == "cycles":
        return "CYCLES"
    if pref == "workbench":
        return "BLENDER_WORKBENCH"
    return None


def _spec(spec):
    s = dict(spec or {})
    frm = s.get("from") or s.get("loc") or s.get("location")
    look = s.get("look_at") or s.get("target") or s.get("to")
    w = int(s.get("width") or (s.get("resolution") or [960, 540])[0])
    h = int(s.get("height") or (s.get("resolution") or [960, 540])[1])
    return {
        "from": _vec3(frm, (7.0, -7.0, 5.0)),
        "look_at": _vec3(look, (0.0, 0.0, 1.0)),
        "lens": float(s.get("lens", 50.0)),
        "sensor": float(s.get("sensor_width", s.get("sensor", 36.0))),
        "sensor_fit": str(s.get("sensor_fit", "AUTO")),
        "clip_start": float(s.get("clip_start", 0.1)),
        "clip_end": float(s.get("clip_end", 1000.0)),
        "ortho": bool(s.get("ortho", False)),
        "ortho_scale": float(s.get("ortho_scale", 10.0)),
        "shift_x": float(s.get("shift_x", 0.0)),
        "shift_y": float(s.get("shift_y", 0.0)),
        "width": max(16, min(4096, w)),
        "height": max(16, min(4096, h)),
        "mode": str(s.get("mode", "viewport")),
        "camera": s.get("camera"),
        "max_size": int(s.get("max_size") or 0),
        # 会话默认值只在调用方没写时才生效：暂停态路径没有 per-call 参数，
        # dispatcher 的显式参数仍然优先（两条路径因此记录同一组生效值）。
        "engine": str(s.get("engine") or _engine_ident() or "BLENDER_WORKBENCH"),
        "shading": s.get("shading") or _capture_default("shading"),
        "overlays": s["overlays"] if "overlays" in s else _capture_default("overlays"),
        "color_management": bool(
            s["color_management"] if "color_management" in s else _capture_default("color_management")
        ),
        "background": bool(s["background"] if "background" in s else _capture_default("background")),
        "path": str(s.get("path") or WIN_DEFAULT),
        "area": None if s.get("area") is None else int(s.get("area")),
        "clear": s.get("clear", [0.05, 0.05, 0.05, 1.0]),
        # v0.9.4：默认**不跑**诊断三项（省 45–490 ms/次）；true = 强制每次跑
        "diagnostics": bool(s.get("diagnostics", False)),
    }


def matrices_json(spec_json):
    """只算矩阵，不出图（无 GUI 也能跑，便于对拍/调试）。"""
    s = _spec(json.loads(spec_json) if isinstance(spec_json, str) else spec_json)
    vm = make_view_matrix(s["from"], s["look_at"])
    pm = make_proj_matrix(s["width"], s["height"], s["lens"], s["sensor"], s["clip_start"], s["clip_end"],
                          s["sensor_fit"], s["ortho"], s["ortho_scale"], s["shift_x"], s["shift_y"])
    return _dump({
        "ok": True, "width": s["width"], "height": s["height"], "mode": "matrices",
        "view_matrix": [[round(v, 6) for v in row] for row in vm],
        "proj_matrix": [[round(v, 6) for v in row] for row in pm],
        "spec": s,
    })


def targets():
    """列出所有 3D 视口（area 索引 → 是否可获得 region/着色模式），供选视角用。"""
    out = []
    wm = bpy.context.window_manager
    i = 0
    for win in wm.windows:
        scr = win.screen
        if scr is None:
            continue
        for a in scr.areas:
            if a.type == "VIEW_3D":
                reg = next((r for r in a.regions if r.type == "WINDOW"), None)
                sp = a.spaces.active
                out.append({"index": i, "window": [win.width, win.height],
                            "area": [a.x, a.y, a.width, a.height],
                            "region": None if reg is None else [reg.x, reg.y, reg.width, reg.height],
                            "shading": getattr(sp.shading, "type", None),
                            "overlays": bool(getattr(sp.overlay, "show_overlays", False)),
                            "is_active": bool(getattr(sp, "region_3d", None) and sp.region_3d.is_perspective is not None)})
                i += 1
    return _dump({"ok": True, "count": len(out), "targets": out})


def _pose_from_view_matrix(view_matrix):
    """Return (from, look_at) for a world->view matrix.

    The viewport/camera metadata must describe the frozen pose even after the
    user moves the viewport.  Inverting the view matrix gives the eye; the
    camera looks down its local -Z axis, which is the negated third column of
    the camera->world matrix.  No mathutils type is required here, so the
    helper stays unit-testable without Blender.
    """
    world = view_matrix.inverted()
    loc = world.translation
    fwd = (-float(world[0][2]), -float(world[1][2]), -float(world[2][2]))
    return (
        [float(loc.x), float(loc.y), float(loc.z)],
        [float(loc.x + fwd[0]), float(loc.y + fwd[1]), float(loc.z + fwd[2])],
    )


def _current_matrices(space, reg, w, h):
    """mode=current：用户当前视口朝向 + 同一镜头参数，按目标宽高重算投影（不拉伸、不动视口）。"""
    r3d = space.region_3d
    if r3d is None:
        raise RuntimeError("当前 3D 视口没有 region_3d")
    vm = r3d.view_matrix.copy()
    cam = bpy.context.scene.camera
    if r3d.view_perspective == "CAMERA" and cam is not None:
        cd = cam.data
        return vm, make_proj_matrix(w, h, cd.lens, cd.sensor_width, 0.1, 1000.0, cd.sensor_fit,
                                    cd.type == "ORTHO", cd.ortho_scale, cd.shift_x, cd.shift_y), {
            "lens": float(cd.lens),
            "ortho": bool(cd.type == "ORTHO"),
            "ortho_scale": float(cd.ortho_scale),
        }
    sensor = 36.0
    if getattr(space, "camera", None) is not None and getattr(space.camera, "data", None) is not None:
        sensor = float(space.camera.data.sensor_width)
    lens = float(getattr(space, "lens", 50.0))
    return vm, make_proj_matrix(w, h, lens, sensor, 0.1, 1000.0, "AUTO",
                                r3d.is_perspective is False, float(r3d.view_distance), 0.0, 0.0), {
        "lens": lens,
        "ortho": bool(r3d.is_perspective is False),
        "ortho_scale": float(r3d.view_distance),
    }


def _camera_max_size(s):
    """camera max_size: default 1024, only the 544/768/1024/1280 tiers."""
    raw = s.get("max_size")
    if raw in (None, 0, "0", ""):
        return 1024
    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise RuntimeError("invalid_params: camera max_size 只接受 544 / 768 / 1024 / 1280")
    if value not in CAMERA_MAX_SIZES:
        raise RuntimeError(
            "invalid_params: camera max_size 只接受 544 / 768 / 1024 / 1280（收到 %r）" % (raw,))
    return value


def _camera_matrices(s, scene, cam):
    """mode=camera：当前帧 evaluated 相机（约束/驱动器已算好）→ 矩阵 + 渲染比例尺寸。"""
    from mathutils import Vector
    ctype = str(getattr(cam.data, "type", "") or "").upper()
    if ctype == "PANO":
        raise RuntimeError("unsupported: 全景相机（PANO）不支持 camera 捕获，请用 blender_run(kind=render)")
    dg = bpy.context.evaluated_depsgraph_get()
    ce = cam.evaluated_get(dg)
    r = scene.render
    ax = (float(r.resolution_x) * float(getattr(r, "pixel_aspect_x", 1.0))) / max(
        1.0, float(r.resolution_y) * float(getattr(r, "pixel_aspect_y", 1.0)))
    m = _camera_max_size(s)
    w = m if ax >= 1.0 else max(16, int(round(m * ax)))
    h = max(16, int(round(m / ax))) if ax >= 1.0 else m
    loc = ce.matrix_world.translation
    fwd = ce.matrix_world.to_quaternion() @ Vector((0.0, 0.0, -1.0))
    data = ce.data
    etype = str(getattr(data, "type", ctype) or "").upper()
    if etype == "PANO":
        raise RuntimeError("unsupported: 全景相机（PANO）不支持 camera 捕获，请用 blender_run(kind=render)")
    # Publish the evaluated optics so the /view header and the presence frustum
    # use the projection that was actually captured (ortho must not draw a cone).
    s["from"] = [float(loc.x), float(loc.y), float(loc.z)]
    s["look_at"] = [float(loc.x + fwd.x), float(loc.y + fwd.y), float(loc.z + fwd.z)]
    s["lens"] = float(data.lens)
    s["sensor"] = float(data.sensor_width)
    s["sensor_fit"] = str(data.sensor_fit)
    s["clip_start"] = float(data.clip_start)
    s["clip_end"] = float(data.clip_end)
    s["ortho"] = etype == "ORTHO"
    s["ortho_scale"] = float(data.ortho_scale)
    s["shift_x"] = float(getattr(data, "shift_x", 0.0))
    s["shift_y"] = float(getattr(data, "shift_y", 0.0))
    return ce.matrix_world.inverted(), ce.calc_matrix_camera(dg, x=w, y=h), w, h, {
        "camera": str(cam.name), "frame": int(scene.frame_current), "pixel_aspect": round(float(ax), 6),
        "preview_only": True, "dof_ignored": bool(getattr(cam.data.dof, "use_dof", False)),
        "motion_blur_ignored": bool(getattr(r, "use_motion_blur", False))}

from dsh_blender_runtime.kernel.result import dumps as _dump  # 3.3: one serializer
_j = _dump  # compatibility for modules importing the old serializer name
