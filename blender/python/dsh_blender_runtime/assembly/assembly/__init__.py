# -*- coding: utf-8 -*-
"""装配层 public package—— 实现已拆到 blender/python/dsh_blender_runtime/assembly/assembly_impl/。

公开契约不变：headless preload="assembly"、blender_op(op="asm_*")、平铺
runtime/assembly/__init__.py shim、K.api('assembly.assembly') 仍从本文件进入。实现包保持原函数顺序与
全局名，避免把 4k 行单文件继续堆在领域包根。"""

__version__ = "3.0.0"

from ..assembly_impl import common, manifest, scan, gate, merge, repair, export, selftest, dispatch  # noqa: F401  （按原实现顺序导入子模块）
from ..assembly_impl.dispatch import API  # noqa: F401  （模块级 API 的定义文件，`K.api("<addr>")` 的入口）

__all__ = []
for _module in (common, manifest, scan, gate, merge, repair, export, selftest, dispatch,):
    for _name, _value in vars(_module).items():
        if _name.startswith("__"):
            continue
        globals()[_name] = _value
        if _name not in __all__:
            __all__.append(_name)
del _module, _name, _value
