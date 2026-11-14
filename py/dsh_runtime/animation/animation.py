# -*- coding: utf-8 -*-
"""动画评估 public facade（animation_report/selftest/help）。

公开契约：headless preload 按文件名 animation 加载本文件，K.api('animation.animation')
从本文件进入；实现在 py/dsh_runtime/animation/animation_impl/。
"""

#: 模块版本（改代码必须 bump；config/py-versions.json 由 scripts/gen-py-versions.mjs 维护）
__version__ = "2.1.0"

import importlib
import os
import sys

_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

_impl = importlib.import_module("dsh_runtime._facade").load_impl("animation", "animation")
for _name in getattr(_impl, "__all__", ()):
    globals()[_name] = getattr(_impl, _name)

#: 宿主入口：K.api("<domain>.<module>") 返回本对象（实现包在 <module>_impl/ 里定义）。
API = getattr(_impl, "API", None)
