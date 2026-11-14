# -*- coding: utf-8 -*-
"""装配层 public facade—— 实现已拆到 py/dsh_runtime/assembly/assembly_impl/。

公开契约不变：headless preload="assembly"、blender_op(op="asm_*")、平铺
runtime/assembly.py shim、K.api('assembly.assembly') 仍从本文件进入。实现包保持原函数顺序与
全局名，避免把 4k 行单文件继续堆在领域包根。
"""

#: 模块版本（改代码必须 bump；config/py-versions.json 由 scripts/gen-py-versions.mjs 维护）
__version__ = "2.1.0"

import importlib
import os
import sys

_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

_impl = importlib.import_module("dsh_runtime._facade").load_impl("assembly", "assembly")
for _name in getattr(_impl, "__all__", ()):
    globals()[_name] = getattr(_impl, _name)

#: 宿主入口：K.api("<domain>.<module>") 返回本对象（实现包在 <module>_impl/ 里定义）。
API = getattr(_impl, "API", None)
