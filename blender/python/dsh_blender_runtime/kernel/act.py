# -*- coding: utf-8 -*-
"""Act wrapper: execute model code against one persistent kernel.

The host sends ``{"code": str, "boot": {...}}``.  ``main`` boots the kernel via
:mod:`dsh_blender_runtime.kernel.boot`, captures stdout/stderr, and prints
exactly one ``DSH_ACT_OK`` or ``DSH_ACT_ERR`` JSON line.  The wrapper lives here
so the host carries no Python source. Only the supervised dispatcher sets
``resultMode``. Its entire result must fit or fail as one unit.
"""

from __future__ import annotations

import contextlib as _ctx
import io as _io
import json as _json
import traceback as _tb

_MODELING_MAX_BYTES = 1024 * 1024


def _epoch():
    import bpy as _b

    try:
        h = 0
        for _o in _b.data.objects:
            for _c in _o.name:
                h = (h * 131 + ord(_c)) & 4294967295
            if _o.type == "MESH" and getattr(_o, "data", None) is not None:
                h = (h * 131 + len(_o.data.vertices)) & 4294967295
        return {
            "objects": len(_b.data.objects),
            "meshes": len(_b.data.meshes),
            "materials": len(_b.data.materials),
            "nameHash": h,
        }
    except Exception as _e:
        return dict(error=str(_e)[:60])


def main(payload):
    from dsh_blender_runtime.kernel import boot as _boot

    ns = {}
    out = _io.StringIO()
    err = _io.StringIO()
    supervised = payload.get("resultMode") == "modeling"
    try:
        _boot.invoke(payload.get("boot") or {}, ns)
        with _ctx.redirect_stdout(out), _ctx.redirect_stderr(err):
            exec(compile(str(payload["code"]), "<blender_py>", "exec"), ns)
        stdout = out.getvalue()
        if supervised:
            # Trimming could hide a second marker or turn an incomplete write into apparent success.
            if len(stdout) > _MODELING_MAX_BYTES or len(stdout.encode("utf-8")) > _MODELING_MAX_BYTES:
                raise OverflowError("modeling output exceeds the 1 MiB limit")
        else:
            stdout = stdout[-16000:]
    except BaseException as exc:
        print(
            "DSH_ACT_ERR "
            + _json.dumps(
                dict(
                    error="%s: %s" % (type(exc).__name__, exc),
                    traceback=_tb.format_exc()[-6000:],
                    stdout="" if supervised else out.getvalue()[-16000:],
                    stderr=err.getvalue()[-8000:],
                    epoch=_epoch(),
                ),
                ensure_ascii=False,
            )
        )
    else:
        print(
            "DSH_ACT_OK "
            + _json.dumps(
                {
                    "stdout": stdout,
                    "stderr": err.getvalue()[-8000:],
                    "epoch": _epoch(),
                },
                ensure_ascii=False,
            )
        )
