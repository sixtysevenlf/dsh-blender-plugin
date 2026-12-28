# -*- coding: utf-8 -*-
"""Fixed modeling kernel action dispatch package.

The package is lazy about bpy: importing dispatch exposes bound_call/execute
without importing Blender modules; actual handlers import bpy only when a live
session action needs the scene.
"""
from . import dispatch
from .dispatch import bound_call, execute

__all__ = ["dispatch", "bound_call", "execute"]
