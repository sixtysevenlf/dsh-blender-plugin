# -*- coding: utf-8 -*-
"""交付导出/校验 public facade。

公开契约不变：headless preload 仍按文件名加载本文件，平铺 runtime/deliver/__init__.py shim、
K.api('export.deliver') 仍从本文件进入。实现已拆到 blender/python/dsh_blender_runtime/export/deliver_impl/，避免单文件继续膨胀。"""

__version__ = "3.0.0"

from ..deliver_impl import common, materials, export, verify, api  # noqa: F401  （按原实现顺序导入子模块）
from ..deliver_impl.api import API  # noqa: F401  （模块级 API 的定义文件，`K.api("<addr>")` 的入口）

__all__ = []
for _module in (common, materials, export, verify, api,):
    for _name, _value in vars(_module).items():
        if _name.startswith("__"):
            continue
        globals()[_name] = _value
        if _name not in __all__:
            __all__.append(_name)
del _module, _name, _value
