# -*- coding: utf-8 -*-
"""动画评估 public facade（animation_report/selftest/help）。

公开契约：headless preload 按文件名 animation 加载本文件，K.api('animation.animation')
从本文件进入；实现在 blender/python/dsh_blender_runtime/animation/animation_impl/。"""

__version__ = "3.0.0"

from ..animation_impl import common, plan, metrics, report, selftest, help as help_impl, api  # noqa: F401  （按原实现顺序导入子模块）
from ..animation_impl.api import API  # noqa: F401  （模块级 API 的定义文件，`K.api("<addr>")` 的入口）

__all__ = []
for _module in (common, plan, metrics, report, selftest, help_impl, api,):
    for _name, _value in vars(_module).items():
        if _name.startswith("__"):
            continue
        globals()[_name] = _value
        if _name not in __all__:
            __all__.append(_name)
del _module, _name, _value
