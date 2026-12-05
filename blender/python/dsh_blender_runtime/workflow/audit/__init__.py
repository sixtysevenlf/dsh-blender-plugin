# -*- coding: utf-8 -*-
"""网格体检 public package—— 实现已拆到 blender/python/dsh_blender_runtime/core/audit_impl/。

公开契约不变：headless preload="audit"、blender_op(op="audit_*")、K.api('workflow.audit') 仍从本文件进入。原文件 3.2k 行，
按网格/连通性/漂移/测量/重叠与干涉/API 拆开，避免单文件继续膨胀。"""

__version__ = "3.0.0"

from ..audit_impl import common, mesh, conn_helpers, connectivity, drift, measure, overlap, api  # noqa: F401  （按原实现顺序导入子模块）
from ..audit_impl.api import API  # noqa: F401  （模块级 API 的定义文件，`K.api("<addr>")` 的入口）

__all__ = []
for _module in (common, mesh, conn_helpers, connectivity, drift, measure, overlap, api,):
    for _name, _value in vars(_module).items():
        if _name.startswith("__"):
            continue
        globals()[_name] = _value
        if _name not in __all__:
            __all__.append(_name)
del _module, _name, _value
