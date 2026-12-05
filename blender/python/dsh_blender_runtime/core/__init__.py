# -*- coding: utf-8 -*-
"""dsh_blender_runtime.core — 2.4 删除前的临时底层：契约 / 门 / 事务 / 规划 / 管线 / 性能 / 运动 / 扫描 / 审计

模块列表见 __all__。**本包自身 import 安全**：不 eager import 子模块（子模块需要
bpy/numpy 与共享内核 K.dsh_kit，只在 Blender 注入路径或显式访问时才加载）。
访问子模块：import dsh_blender_runtime.core.audit  或  dsh_blender_runtime.core.audit（惰性属性）。
"""
__all__ = ['audit', 'contract', 'evalharness', 'gate', 'motion', 'perf', 'pipeline', 'planner', 'presets', 'sweep', 'txn']


def __getattr__(name):
    # 惰性：from dsh_blender_runtime.core import audit / dsh_blender_runtime.core.audit 均可；
    # 不会在 import 包时拉起 bpy。
    if name in __all__:
        import importlib
        mod = importlib.import_module(__name__ + "." + name)
        globals()[name] = mod
        return mod
    raise AttributeError("module %r has no attribute %r" % (__name__, name))
