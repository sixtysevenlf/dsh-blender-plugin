# -*- coding: utf-8 -*-
"""QC 渲染 public package—— 实现已拆到 blender/python/dsh_blender_runtime/render/qc_render_impl/。

公开契约不变：headless preload="qc_render"、blender_op(op="qc_render_*")、
平铺 runtime/qc_render/__init__.py shim、K.api('render.qc_render') 仍从本文件进入。原文件 3.4k 行，
按视角/锁/投影/设备/逐部件/主流程/自检/dispatch 拆开，避免单文件继续膨胀。"""

__version__ = "3.0.0"

from ..qc_render_impl import common, lock, geom, rig, parts, main, help as help_impl, selftest, dispatch  # noqa: F401  （按原实现顺序导入子模块）
from ..qc_render_impl.dispatch import API  # noqa: F401  （模块级 API 的定义文件，`K.api("<addr>")` 的入口）

__all__ = []
for _module in (common, lock, geom, rig, parts, main, help_impl, selftest, dispatch,):
    for _name, _value in vars(_module).items():
        if _name.startswith("__"):
            continue
        globals()[_name] = _value
        if _name not in __all__:
            __all__.append(_name)
del _module, _name, _value
