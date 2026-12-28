# -*- coding: utf-8 -*-
"""dsh_blender_runtime.modeling.immediate — immediate geometry kernel adapters.

This package stays lazy and bpy-free at import time: concrete adapters import
Blender modules only when their handlers run. The world-space join kernel lives
in ``join.py`` (task 8.4); its public action declaration and generated wiring are
owned by the integration owner and are not registered yet.
"""
__all__ = ["join"]


def __getattr__(name):
    if name in __all__:
        import importlib

        module = importlib.import_module(__name__ + "." + name)
        globals()[name] = module
        return module
    raise AttributeError("module %r has no attribute %r" % (__name__, name))
