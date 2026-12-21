# -*- coding: utf-8 -*-
"""dsh_blender_runtime.geometry — 领域包（Phase E）：几何生成 / 修复 / 雕刻 / 白模 / 轮廓拟合 / 面评估 / 曲面算法

模块列表见 __all__。**本包自身 import 安全**：不 eager import 子模块（子模块需要
bpy/numpy 与共享内核 kernel.kit，只在 Blender 注入路径或显式访问时才加载）。
访问子模块：import dsh_blender_runtime.geometry.kit  或  dsh_blender_runtime.geometry.kit（惰性属性）。
"""
__all__ = ['geo', 'mesh_fix', 'sculpt', 'shapegen', 'shapesolve', 'faceeval', 'blockout', 'surface',
           'generator', 'uv_tools']


def __getattr__(name):
    # 惰性：from dsh_blender_runtime.geometry import kit / dsh_blender_runtime.geometry.kit 均可；
    # 不会在 import 包时拉起 bpy。
    if name in __all__:
        import importlib
        mod = importlib.import_module(__name__ + "." + name)
        globals()[name] = mod
        return mod
    raise AttributeError("module %r has no attribute %r" % (__name__, name))
