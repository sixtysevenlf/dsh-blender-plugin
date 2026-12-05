"""DSH Blender 自定义视角捕获 —— 不动物体、不动场景相机，按给定相机参数出图。

通过 `blender_see {from, look_at, ...}` 调用；宿主入口是 `K.api("render.view")`。
本包原来是单文件 `render/view.py`，3.1 起按职责拆成矩阵 / PNG / 探针 / 诊断 /
GUI / 捕获 / 宿主七个子模块；对外名字与 API 表保持原样。

四种模式：viewport（默认，指定机位零场景改动）/ current（用户视口朝向，按目标宽高重算投影）/
camera（当前帧 evaluated 相机；不改 scene.camera/帧/选择；输出渲染比例）/ render（临时相机 + render.opengl）。
数学（已与真相机对拍验证，误差 ~1e-7，见 selftest）：view 由 Translation @ track_quat 求逆，
proj 在 AUTO 时 sensor 贴长边，与 `Object.calc_matrix_camera()` 逐元素一致。
"""

#: 模块版本（改代码必须 bump；config/py-versions.json 由 scripts/gen-py-versions.mjs 维护）
__version__ = "2.2.3"

import sys as _sys_kit

_KIT = getattr(_sys_kit.modules.get("dsh_rt_kernel"), "dsh_kit", None)
if _KIT is None:
    from dsh_blender_runtime import _kit
    _KIT = _kit.or_placeholder(None, "render.view")

from .capture import capture, help, selftest
from .diagnostics import (
    EMPTY_PNG_BYTES,
    _coverage,
    _empty_frame_note,
    _objects_in_frame,
    _scene_bbox,
)
from .gui import gui_frame, gui_help, gui_open, gui_shading
from .host import HOST_PICK_RADIUS_PX, host_capture, host_pick, host_scene_items
from .matrices import (  # noqa: F401
    VIEW_VERSION,
    WIN_DEFAULT,
    _camera_matrices,
    _camera_max_size,
    _current_matrices,
    _j,
    _pose_from_view_matrix,
    _spec,
    _vec3,
    make_proj_matrix,
    make_view_matrix,
    matrices_json,
    targets,
)
from .capture import _capture_render, _capture_viewport  # noqa: F401
from .gui import _find_view3d  # noqa: F401
from .matrices import CAMERA_MAX_SIZES  # noqa: F401
from .png import (  # noqa: F401
    _flatten_ints,
    _kernel,
    _texture_rgba,
    _win_path,
    write_png,
)
from .probe import (  # noqa: F401
    _PROBE_CACHE,
    _PROBE_COLOR,
    _PROBE_SIZE,
    _PROBE_TOLERANCE,
    _fallback_note,
    _gpu_init,
    _judge_rgba,
    _merge_warning,
    _probe_texture_readback,
    _readback_probe,
)

__all__ = [
    "API",
    "EMPTY_PNG_BYTES",
    "HOST_PICK_RADIUS_PX",
    "VIEW_VERSION",
    "WIN_DEFAULT",
    "capture",
    "gui_frame",
    "gui_help",
    "gui_open",
    "gui_shading",
    "help",
    "host_capture",
    "host_pick",
    "host_scene_items",
    "make_proj_matrix",
    "make_view_matrix",
    "matrices_json",
    "selftest",
    "targets",
    "write_png",
]


# 模块级 API：宿主 K.api("render.view") 直接取。冷路径（kit 还没注入）退回普通 dict，
# 这样 add-on 在暂停 / 未连接时也能 import 本包拿 capture。
_VIEW_OPS = {
    "capture": capture, "matrices": matrices_json,
    "targets": targets, "selftest": selftest, "help": help,
    "gui_frame": gui_frame, "gui_shading": gui_shading, "gui_open": gui_open, "gui_help": gui_help,
    # 宿主集成（/host/*，用户侧能力；契约 §1）：抓当前 GUI 视口帧 / 点击反投影 / @ 提及数据源
    "host_capture": host_capture, "host_pick": host_pick, "host_scene_items": host_scene_items,
}


def _view_dispatch(op, args=None):
    """Explicit dispatch: the API table keeps its historical keys and answers help/selftest."""
    import json
    fn = _VIEW_OPS.get(str(op))
    if fn is None:
        return json.dumps({"ok": False, "error": "unknown render.view op: %s" % op}, ensure_ascii=False)
    if isinstance(args, str):
        try:
            payload = json.loads(args) if args.strip() else {}
        except Exception:
            payload = {}
    elif isinstance(args, dict):
        payload = args
    else:
        payload = {}
    try:
        return fn(**(payload or {}))
    except TypeError:
        return fn()
    except Exception as error:
        return json.dumps({"ok": False, "error": "%s: %s" % (type(error).__name__, str(error)[:200])},
                          ensure_ascii=False)


api = _KIT.api  # 2.6 declaration factory
API = api({
    "version": VIEW_VERSION, "capture": capture, "matrices": matrices_json,
    "targets": targets, "selftest": selftest, "help": help,
    "gui_frame": gui_frame, "gui_shading": gui_shading, "gui_open": gui_open, "gui_help": gui_help,
    # 宿主集成（/host/*，用户侧能力；契约 §1）：抓当前 GUI 视口帧 / 点击反投影 / @ 提及数据源
    "host_capture": host_capture, "host_pick": host_pick, "host_scene_items": host_scene_items,
    # v0.9.1 diagnostics / v0.9.4 阈值：私有名在 preload 隔离下不外泄，可复用项必须挂到 API 上
    "diagnostics": {"scene_bbox": _scene_bbox, "coverage": _coverage,
                    "objects_in_frame": _objects_in_frame,
                    "empty_frame_note": _empty_frame_note,
                    "empty_png_bytes": EMPTY_PNG_BYTES},
    "dispatch": _view_dispatch,
})
