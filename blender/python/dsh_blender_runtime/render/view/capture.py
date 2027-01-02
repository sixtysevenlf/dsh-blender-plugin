"""四种模式的捕获入口（viewport / current / camera / render）与自检。"""

import bpy, json, time, os
import hashlib


from .diagnostics import (
    EMPTY_PNG_BYTES,
    _coverage,
    _empty_frame_note,
    _objects_in_frame,
    _receipt_extras,
    _scene_bbox,
)
from .gui import _find_view3d
from .matrices import (
    VIEW_VERSION,
    _camera_matrices,
    _current_matrices,
    WIN_DEFAULT,
    _pose_from_view_matrix,
    _spec,
    make_proj_matrix,
    make_view_matrix,
)
from .probe import (
    _PROBE_COLOR,
    _fallback_note,
    _gpu_init,
    _judge_rgba,
    _merge_warning,
    _probe_texture_readback,
    _readback_probe,
)
from .png import _texture_rgba, write_png

def _draw_state(scene, layer, space, view, projection):
    try:
        from ...modeling.view_evidence import draw_state
    except ImportError:
        return None  # Evidence support is optional. Never change the draw path on its behalf.
    return draw_state(scene, layer, space, view, projection)


def _capture_viewport(s, vm=None, pm=None, width=None, height=None):
    """GPUOffScreen 离屏绘制；vm/pm 省略时按 s 的相机参数自建（current/camera 模式传入现成矩阵）。"""
    import gpu
    win, area, reg, space = _find_view3d(s.get("area"))
    _gpu_init(gpu)
    w = int(width or s["width"]); h = int(height or s["height"])
    if vm is None:
        vm = make_view_matrix(s["from"], s["look_at"])
    if pm is None:
        pm = make_proj_matrix(s["width"], s["height"], s["lens"], s["sensor"], s["clip_start"], s["clip_end"],
                              s["sensor_fit"], s["ortho"], s["ortho_scale"], s["shift_x"], s["shift_y"])
    evidence = {}
    before = None
    old_shading = None
    old_overlays = None
    try:
        if s["shading"]:
            old_shading = space.shading.type
            space.shading.type = str(s["shading"]).upper()
        if s["overlays"] is not None:
            old_overlays = space.overlay.show_overlays
            space.overlay.show_overlays = bool(s["overlays"])
        off = gpu.types.GPUOffScreen(w, h)
        try:
            with off.bind():
                fb = gpu.state.active_framebuffer_get()
                c = s["clear"]
                fb.clear(color=(float(c[0]), float(c[1]), float(c[2]), float(c[3]) if len(c) > 3 else 1.0), depth=1.0)
                scene = getattr(win, "scene", None) or bpy.context.scene
                vl = getattr(win, "view_layer", None) or bpy.context.view_layer
                if s.get("capture_id"):
                    evidence["frame"] = int(scene.frame_current)
                    before = _draw_state(scene, vl, space, vm, pm)
                off.draw_view3d(scene, vl, space, reg, vm, pm,
                                do_color_management=bool(s["color_management"]),
                                draw_background=bool(s["background"]))
                rgba = _texture_rgba(off.texture_color.read(), w, h)
                if before is not None and before == _draw_state(scene, vl, space, vm, pm):
                    evidence["target"] = before[0]
        finally:
            try:
                off.free()
            except Exception:
                pass
    finally:
        if old_shading is not None:
            try:
                space.shading.type = old_shading
            except Exception:
                pass
        if old_overlays is not None:
            try:
                space.overlay.show_overlays = old_overlays
            except Exception:
                pass
    return rgba, {"region": [reg.x, reg.y, reg.width, reg.height], "area": [area.x, area.y, area.width, area.height],
                  "shading_used": space.shading.type, **evidence}


def _capture_render(s):
    """临时相机 + viewport OpenGL 渲染（Workbench/EEVEE 快渲），结束后逐项还原。"""
    # render.opengl needs a temporary scene camera. A camera observation cannot use it.
    if s["mode"].lower() == "camera":
        return None, {"error": "camera capture requires a trustworthy GPU readback"}
    from mathutils import Vector
    scene = bpy.context.scene
    vl = bpy.context.view_layer
    cam_data = bpy.data.cameras.new("dsh_view_tmp_cam")
    cam = bpy.data.objects.new("dsh_view_tmp_cam", cam_data)
    saved = {}
    try:
        cam_data.lens = s["lens"]
        cam_data.sensor_width = s["sensor"]
        cam_data.sensor_fit = "AUTO" if s["sensor_fit"].upper().startswith("AUTO") else s["sensor_fit"].upper()
        cam_data.type = "ORTHO" if s["ortho"] else "PERSP"
        if s["ortho"]:
            cam_data.ortho_scale = s["ortho_scale"]
        cam_data.clip_start = s["clip_start"]
        cam_data.clip_end = s["clip_end"]
        cam_data.shift_x = s["shift_x"]
        cam_data.shift_y = s["shift_y"]
        cam.location = Vector(s["from"])
        cam.rotation_euler = (Vector(s["look_at"]) - Vector(s["from"])).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(cam)
        vl.update()
        r = scene.render
        saved = {"camera": scene.camera, "engine": r.engine, "rx": r.resolution_x, "ry": r.resolution_y,
                 "pct": r.resolution_percentage, "fp": r.filepath, "fmt": r.image_settings.file_format,
                 "color_mode": r.image_settings.color_mode,
                 "display_shading": scene.display.shading.type}
        scene.camera = cam
        r.engine = s["engine"]
        r.resolution_x = s["width"]; r.resolution_y = s["height"]; r.resolution_percentage = 100
        r.filepath = s["path"]; r.image_settings.file_format = "PNG"; r.image_settings.color_mode = "RGBA"
        if s["shading"]:
            try:
                scene.display.shading.type = str(s["shading"]).upper()
            except Exception:
                pass
        bpy.ops.render.opengl(write_still=True, view_context=False)
    finally:
        try:
            if saved.get("camera") is None and scene.camera is not None:
                scene.camera = None
            elif saved.get("camera") is not None:
                scene.camera = saved["camera"]
            if saved:
                scene.render.engine = saved["engine"]
                scene.render.resolution_x = saved["rx"]; scene.render.resolution_y = saved["ry"]
                scene.render.resolution_percentage = saved["pct"]
                scene.render.filepath = saved["fp"]
                scene.render.image_settings.file_format = saved["fmt"]
                scene.render.image_settings.color_mode = saved["color_mode"]
                scene.display.shading.type = saved["display_shading"]
        except Exception:
            pass
        try:
            bpy.data.objects.remove(cam, do_unlink=True)
            bpy.data.cameras.remove(cam_data)
        except Exception:
            pass
    return None, {"method": "render.opengl", "engine": s["engine"], "output": s["path"]}


def _render_receipt(s, mode, meta, err, readback, t0):
    """处理直接写文件的渲染路径，保留回退原因、空帧诊断和错误回执。"""
    path = s["path"]
    _, meta2 = _capture_render(s)
    if meta2 and meta2.get("error"):
        return _dump({"ok": False, "mode": s["mode"], "error": err or meta2["error"]})
    meta.update(meta2 or {})
    if not os.path.isfile(path):
        return _dump({"ok": False, "error": err or "出图失败（viewport 与 render 两条路都没产出）", "mode": mode})
    size = os.path.getsize(path)
    # 近空帧/显式 diagnostics 才补跑诊断（原实现这里连调两次 _scene_bbox，403 物体 ~18 ms×2）。
    need_diag_r = bool(s.get("diagnostics")) or int(size) < EMPTY_PNG_BYTES
    bbox_r = _scene_bbox() if need_diag_r else None
    early = {"ok": True, "mode": mode, "path": path, "bytes": size,
               "width": s["width"], "height": s["height"], "fallback_from": err,
               "diagnostics": need_diag_r,
               "coverage_estimate": None, "scene_bbox": bbox_r,
               "warning": _merge_warning(_fallback_note(s, readback) if err else None,
                                         None if bbox_r else (_empty_frame_note(0.0, None, s) if need_diag_r else None)),
               "matrix": {"view": [[round(v, 6) for v in r] for r in make_view_matrix(s["from"], s["look_at"])],
                          "proj": [[round(v, 6) for v in r] for r in make_proj_matrix(
                              s["width"], s["height"], s["lens"], s["sensor"], s["clip_start"], s["clip_end"],
                              s["sensor_fit"], s["ortho"], s["ortho_scale"], s["shift_x"], s["shift_y"])]},
             "meta": meta, "ms": int((time.perf_counter() - t0) * 1000), "spec": s}
    early.update(_receipt_extras(s, readback, t0))
    return _dump(early)


def capture(spec_json):
    """出图主入口：按 spec 出一帧 PNG，返回 JSON（含路径/尺寸/矩阵/耗时）。"""
    t0 = time.perf_counter()
    raw = json.loads(spec_json) if isinstance(spec_json, str) else spec_json
    s = _spec(raw)
    token = (raw or {}).get("capture_id")
    if isinstance(token, str) and len(token) == 36:
        s["capture_id"] = token
    path = s["path"]
    d = os.path.dirname(path)
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
    meta = {}
    rgba = None
    mode = s["mode"].lower()
    # 读回不可信时任何 GPUOffScreen 出来的帧都是坏的：先问一次（进程内只探一次）
    probe = _readback_probe()
    err = None
    readback = None   # 只有读回判据触发降级时才有值，异常降级不会误报成读回坏了
    vm = pm = None
    extra = {}
    if mode == "camera":
        raw_cam = s.get("camera")
        wanted = str(raw_cam).strip() if raw_cam is not None else ""
        if wanted and wanted.lower() != "true":
            cam = bpy.data.objects.get(wanted)
            if cam is None or getattr(cam, "type", "") != "CAMERA":
                return _dump({"ok": False, "mode": mode,
                           "error": "unsupported: 没有名为 %s 的相机对象" % wanted})
        else:
            cam = bpy.context.scene.camera
        if cam is None:
            return _dump({"ok": False, "mode": mode, "error": "unsupported: 场景没有活动相机（scene.camera 为空）"})
        try:
            vm, pm, w, h, extra = _camera_matrices(s, bpy.context.scene, cam)
            s["width"], s["height"] = w, h
            rgba, meta = _capture_viewport(s, vm, pm, w, h)
        except Exception as e:
            err = "%s: %s" % (type(e).__name__, e)
            # The fallback checks the original mode before touching any camera or render settings.
            mode = "render"
    elif mode == "current":
        try:
            win, area, reg, space = _find_view3d(s.get("area"))
            vm, pm, pose = _current_matrices(space, reg, s["width"], s["height"])
            s["from"], s["look_at"] = _pose_from_view_matrix(vm)
            s.update(pose)
            rgba, meta = _capture_viewport(s, vm, pm)
        except Exception as e:
            err = "%s: %s" % (type(e).__name__, e)
            if vm is not None:
                s["from"], s["look_at"] = _pose_from_view_matrix(vm)
            mode = "render"
    elif mode == "viewport":
        try:
            rgba, meta = _capture_viewport(s)
        except Exception as e:
            err = "%s: %s" % (type(e).__name__, e)
            mode = "render"  # 自动降级（例如没有 3D 视口可用）
    if rgba is not None and not probe.get("ok"):
        # 视口那一步「成功」了，但读回的像素不可信（issue #98 的条纹/灰度帧）
        err = err or str(probe.get("reason") or "GPU 读回不可信")
        readback = probe
        rgba = None
        mode = "render"
    if rgba is None:
        return _render_receipt(s, mode, meta, err, readback, t0)
    if s.get("capture_id"):
        digest = hashlib.sha256()
        n = write_png(path, s["width"], s["height"], rgba, digest=digest)
        frame = meta.pop("frame", None)
        target = meta.pop("target", None)
        if frame != extra.get("frame", frame):
            target = None
        extra["frame"] = frame
        extra["view_evidence"] = {"capture_id": token, "content_sha256": digest.hexdigest(), "target": target}
    else:
        n = write_png(path, s["width"], s["height"], rgba)
    need_diag = bool(s.get("diagnostics")) or int(n) < EMPTY_PNG_BYTES
    if need_diag:
        cov = _coverage(rgba, s["width"], s["height"], None)   # 底色取众数（background=true 时世界底色也算像素）
        bbox = _scene_bbox()
        try:
            in_frame, margin_px = _objects_in_frame(s, vm, pm)
        except Exception:
            in_frame, margin_px = None, None
        warn = _empty_frame_note(cov, bbox, s, in_frame)
        if warn and "view_evidence" in extra:
            extra["view_evidence"]["target"] = None
    else:
        cov = bbox = in_frame = margin_px = warn = None
    out = {"ok": True, "mode": mode, "path": path, "bytes": n,
           "diagnostics": need_diag,
           "width": s["width"], "height": s["height"], "fallback_from": err,
           "coverage_estimate": (None if cov is None else round(float(cov), 6)), "scene_bbox": bbox,
           "objects_in_frame": in_frame, "min_margin_px": margin_px,
           "warning": _merge_warning(_fallback_note(s, readback) if err else None, warn),
           "matrix": {"view": [[round(v, 6) for v in r] for r in
                               (vm if vm is not None else make_view_matrix(s["from"], s["look_at"]))],
                      "proj": [[round(v, 6) for v in r] for r in
                               (pm if pm is not None else make_proj_matrix(
                                   s["width"], s["height"], s["lens"], s["sensor"], s["clip_start"], s["clip_end"],
                                   s["sensor_fit"], s["ortho"], s["ortho_scale"], s["shift_x"], s["shift_y"]))]},
           "meta": meta, "ms": int((time.perf_counter() - t0) * 1000), "spec": s}
    out.update(extra)
    out.update(_receipt_extras(s, readback, t0))
    return _dump(out)


def selftest():
    """无需 GUI 的自检：GPUOffScreen 清屏 → 读回 → 直写 PNG → 校验字节（后台 -b 也能跑）。"""
    import gpu
    out = {}
    try:
        gpu.init()
        out["gpu_init"] = "ok"
    except Exception as e:
        out["gpu_init"] = "ERR " + str(e)[:120]
    from mathutils import Vector
    cam_data = bpy.data.cameras.new("st")
    cam = bpy.data.objects.new("st", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    try:
        cam_data.lens = 50.0
        cam.location = (6.0, -4.0, 3.5)
        cam.rotation_euler = (Vector((0, 0, 1)) - Vector(cam.location)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        ref = cam.calc_matrix_camera(dg, x=1920, y=1080)
        mine = make_proj_matrix(1920, 1080, 50.0, 36.0, cam_data.clip_start, cam_data.clip_end)
        out["proj_max_delta"] = max(abs(a - b) for ra, rb in zip([list(r) for r in ref], [list(r) for r in mine])
                                    for a, b in zip(ra, rb))
        vref = cam.matrix_world.inverted()
        vmine = make_view_matrix((6.0, -4.0, 3.5), (0.0, 0.0, 1.0))
        out["view_max_delta"] = max(abs(a - b) for ra, rb in zip([list(r) for r in vref], [list(r) for r in vmine])
                                    for a, b in zip(ra, rb))
        cam_data.type = "ORTHO"; cam_data.ortho_scale = 12.0
        bpy.context.view_layer.update(); dg = bpy.context.evaluated_depsgraph_get()
        oref = cam.calc_matrix_camera(dg, x=1920, y=1080)
        omine = make_proj_matrix(1920, 1080, ortho=True, ortho_scale=12.0)
        out["ortho_max_delta"] = max(abs(a - b) for ra, rb in zip([list(r) for r in oref], [list(r) for r in omine])
                                     for a, b in zip(ra, rb))
    finally:
        bpy.data.objects.remove(cam, do_unlink=True)
        bpy.data.cameras.remove(cam_data)
    W, H = 96, 54
    try:
        rgba = _probe_texture_readback((W, H), _PROBE_COLOR)
        judgement = _judge_rgba(rgba, _PROBE_COLOR)
    except Exception as e:
        rgba = b""
        judgement = {"ok": False, "reason": "%s: %s" % (type(e).__name__, e)}
    out["readback_probe"] = judgement
    p = os.path.join(os.path.dirname(WIN_DEFAULT), "dsh_view_selftest.png")
    out["png_bytes"] = write_png(p, W, H, rgba)
    out["png_path"] = p
    out["first_px"] = list(rgba[:4])
    out["ok"] = (out.get("proj_max_delta", 9) < 1e-5 and out.get("view_max_delta", 9) < 1e-5
                 and out.get("ortho_max_delta", 9) < 1e-5 and bool(judgement.get("ok")))
    return _dump(out)


def help():
    return _dump({
        "version": VIEW_VERSION,
        "capture": "capture({from, look_at, lens, ortho, ortho_scale, width, height, shading, overlays, mode, path})",
        "fields": {
            "from / look_at": "世界坐标 [x,y,z]（必给）",
            "lens / sensor_width": "焦距 mm / 传感器宽 mm（默认 50 / 36，AUTO 贴长边）",
            "ortho / ortho_scale": "正交开关与尺度（贴长边）",
            "width / height": "出图分辨率（16..4096）",
            "shading": "WIREFRAME/SOLID/MATERIAL/RENDERED —— 临时切换视口着色，出图后还原",
            "overlays": "true/false 临时开关覆盖物（网格/坐标轴/gizmo），出图后还原",
            "mode": "viewport（默认，指定机位零场景改动）/ current（用户视口朝向，按目标宽高重算投影）/ "
                    "camera（当前帧 evaluated 相机；不改 scene.camera/帧/选择）/ render（临时相机 + render.opengl）",
            "camera": "mode=camera 时的相机：true=scene.camera，或对象名（data 必须是 CAMERA）",
            "max_size": "mode=camera 时最长边像素（默认 1024；按渲染比例算另一条边）",
            "color_management": "默认 true（出图带色彩管理，所见即所得）",
            "background": "默认 true（画世界背景）",
            "path": "输出 PNG 的路径（Blender 侧可见；默认取配置的工作目录，兜底用系统临时目录）",
        },
        "others": {"matrices": "只算矩阵不出图", "targets": "列出可用的 3D 视口", "selftest": "无 GUI 自检",
                   "gui_frame": "GUI 原语：框选对象/全场景（blender_py 里 screen 为 None 做不到）",
                   "gui_shading": "GUI 原语：切视口着色 WIREFRAME/SOLID/MATERIAL/RENDERED",
                   "gui_open": "GUI 原语：打开 .blend（⚠ 替换当前文件）", "gui_help": "GUI 原语速查",
                   "host_capture": "宿主面板：抓当前 GUI 视口帧（region_3d 矩阵 + PNG；零视口改动）",
                   "host_pick": "宿主面板：归一化点击 → ray_cast 命中对象（先校验 file/scene 错配）",
                   "host_scene_items": "宿主面板：@ 提及数据源（objects/materials/collections）"},
        "diagnostics_v3": {
            "coverage_estimate": "画面里非底色像素占比（子采样）—— 用来判'自定义视角是不是瞄空了'",
            "scene_bbox": "当前场景可见 mesh 的世界 bbox（center/span）—— 瞄空时按它重设 look_at",
            "warning": "coverage ≤ 0.004 时给 {code:'frame_looks_empty', suggest:{from,look_at,lens}}，直接照它再出一次",
            "when": "v0.9.4 起默认不跑（diagnostics=false 且三项为 null）；PNG < %d 字节（近空帧）自动补跑；"
                    "spec.diagnostics=true 可强制每次都跑。实测每帧省 45～488 ms" % EMPTY_PNG_BYTES,
        },
        "notes": "viewport 模式完全不改场景（物体/相机/选择都不动）；render 模式临时加相机，结束即删并逐项还原渲染设置",
    })

from dsh_blender_runtime.kernel.result import dumps as _dump  # 3.3: one serializer
