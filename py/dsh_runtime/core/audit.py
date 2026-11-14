# -*- coding: utf-8 -*-
"""网格体检 public facade—— 实现已拆到 py/dsh_runtime/core/audit_impl/。

公开契约不变：headless preload="audit"、blender_op(op="audit_*")、K.api('core.audit') 仍从本文件进入。原文件 3.2k 行，
按网格/连通性/漂移/测量/重叠与干涉/API 拆开，避免单文件继续膨胀。
"""

#: 模块版本（改代码必须 bump；config/py-versions.json 由 scripts/gen-py-versions.mjs 维护）
__version__ = "2.1.0"

import importlib
import os
import sys

_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

_impl = importlib.import_module("dsh_runtime._facade").load_impl("core", "audit")
for _name in getattr(_impl, "__all__", ()):
    globals()[_name] = getattr(_impl, _name)

#: 宿主入口：K.api("<domain>.<module>") 返回本对象（实现包在 <module>_impl/ 里定义）。
API = getattr(_impl, "API", None)
