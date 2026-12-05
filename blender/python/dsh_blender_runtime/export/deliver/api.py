# ruff: noqa: F821
# -*- coding: utf-8 -*-
"""Split from deliver.py; behavior preserved by the facade."""
from . import common as _common_mod
globals().update({_k: _v for _k, _v in vars(_common_mod).items() if not _k.startswith('__')})
from .export import deliver_export
from .verify import d_dispatch, deliver_help, deliver_verify

import sys as _sys
_dv_K = _sys.modules.get("dsh_rt_kernel")
def d_selftest():
    # 交付自检：临时立方体 -> 导出 OBJ -> 落盘校验 -> verify 对 md5
    import json

    def _d(x):
        return json.loads(x) if isinstance(x, str) else x

    import bpy
    import bmesh as _bm
    import os
    import tempfile
    ev = {}
    nm = "__dsh_dv_cube"
    d = None
    try:
        me = bpy.data.meshes.new(nm)
        ob = bpy.data.objects.new(nm, me)
        bpy.context.scene.collection.objects.link(ob)
        bm = _bm.new()
        _bm.ops.create_cube(bm, size=1.0)
        bm.to_mesh(me)
        bm.free()
        d = tempfile.mkdtemp(prefix="dsh_deliver_")
        r = _d(deliver_export(dir=d, objects=[nm], name="selftest", fmt="obj"))
        ev["export_ok"] = isinstance(r, dict) and r.get("ok") is not False
        files = sorted(os.listdir(d)) if os.path.isdir(d) else []
        ev["obj_written"] = any(f.endswith(".obj") for f in files)
        v = _d(deliver_verify(path_or_dir=d, manifest="auto"))
        ev["verify_ok"] = isinstance(v, dict) and v.get("ok") is not False
        return _KIT.j({"ok": all(x is True for x in ev.values()), "evidence": ev, "files": files[:8], "dir": d})
    except Exception as e:
        return _KIT.j({"ok": False, "evidence": ev, "error": "%s: %s" % (type(e).__name__, str(e)[:200]), "dir": d})
    finally:
        o = bpy.data.objects.get(nm)
        if o is not None:
            me2 = o.data
            bpy.data.objects.remove(o, do_unlink=True)
            if me2 is not None and me2.users == 0:
                bpy.data.meshes.remove(me2, do_unlink=True)



api = _KIT.api  # 2.6 declaration factory
API = api({"version": DELIVER_VERSION, "dispatch": _KIT.wrap_dispatch(d_dispatch, {"selftest": d_selftest}),
                "export": deliver_export, "verify": deliver_verify, "help": deliver_help,
                "selftest": d_selftest})
