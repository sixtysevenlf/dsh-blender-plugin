# ruff: noqa: F821
# -*- coding: utf-8 -*-
"""motion dispatch/reset + kernel API registration (entry surface preserved)."""
import traceback
from .. import common as _common_mod
globals().update({_k: _v for _k, _v in vars(_common_mod).items() if not _k.startswith('__')})
from ..infer import motion_infer_axis, motion_joint, motion_joints
from ..measure import motion_measure
from ..urdf import motion_export_urdf
from ..usda import motion_export_usda
from .joints import motion_help, motion_status
from .selftest import motion_selftest


# ============================================================ 派发

def motion_reset():
    K = _kernel()
    if K is None:
        return _dump({"ok": False, "error": "需要持久内核 K"})
    st = _KIT.state(K, "motion", lambda: {"joints": {}, "exports": [], "log": [], "seq": 0})
    st.clear()
    st.update({"joints": {}, "exports": [], "log": [], "seq": 0})
    return _dump({"ok": True, "op": "reset", "note": "只清 motion 会话状态（不动场景、不删文件）"})


def motion_dispatch(op, args=None):
    """统一入口：工具侧发 {op, args}；args 里再包一层 {"args": {...}} 也解包（与契约层同口径）。"""
    if isinstance(args, str):
        try:
            args = json.loads(args) if args.strip() else {}
        except Exception:
            args = {}
    kw = {}
    for k, v in (args or {}).items():
        if k == "args" and isinstance(v, dict):
            kw.update(v)
        else:
            kw[k] = v
    fn = motion_ops().get(str(op))
    if fn is None:
        return _dump({"ok": False, "error": "unknown motion op", "op": op, "ops": sorted(motion_ops())})
    try:
        return fn(**kw)
    except TypeError as e:
        return _dump({"ok": False, "error": "参数不匹配: %s" % str(e)[:200], "op": op,
                   "given": sorted(kw), "sig_hint": motion_help()})
    except Exception as e:
        return _dump({"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:200]), "op": op,
                   "traceback": traceback.format_exc()[-800:]})


def motion_ops():
    return {"joint": motion_joint, "joints": motion_joints, "infer_axis": motion_infer_axis,
            "measure": motion_measure, "export_urdf": motion_export_urdf,
            "export_usda": motion_export_usda, "status": motion_status, "help": motion_help,
            "selftest": motion_selftest, "reset": motion_reset}


import sys as _sys
_K = _sys.modules.get("dsh_rt_kernel")
api = _KIT.api  # 2.6 declaration factory
API = api({"version": MOTION_VERSION, "dispatch": motion_dispatch,
                "joint": motion_joint, "joints": motion_joints,
                "infer_axis": motion_infer_axis, "measure": motion_measure,
                "export_urdf": motion_export_urdf, "export_usda": motion_export_usda,
                "status": motion_status, "help": motion_help,
                "selftest": motion_selftest, "reset": motion_reset,
                "ops": motion_ops})

from dsh_blender_runtime.kernel.result import dumps as _dump  # 3.4: one serializer
