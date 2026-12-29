# -*- coding: utf-8 -*-
"""First-party modeling recipes wired to the formal kernel dispatcher.

Each recipe declares its explicit write scope, persistence options and the
capabilities that stay on the legacy path. Importing this package does not
import bpy or bmesh; concrete handlers are loaded lazily.
"""

from . import common
from .common import active_context, bound_recipe_call

OP_BLOCKOUT = "modeling_recipe_blockout"
OP_REVOLVE = "modeling_recipe_revolve"
OP_PLAN_BUILD = "modeling_recipe_plan_build"

RECIPES = {
    OP_BLOCKOUT: {
        "op": OP_BLOCKOUT,
        "legacy": "geometry.blockout.base",
        "summary": "声明式白模：基体创建、live Bevel（显式 bake 才固化）与独立镜像",
        "write_scope": ("new_object", "new_mesh", "modifier", "collection", "material"),
        "persistence": ("keep_live", "bake"),
        "unsupported": [],
    },
    OP_REVOLVE: {
        "op": OP_REVOLVE,
        "legacy": "geometry.shapegen.shape_revolve",
        "summary": "轴对称母线旋转体，经共享创建批次登记稳定对象/网格引用",
        "write_scope": ("new_object", "new_mesh"),
        "persistence": ("bake",),
        "unsupported": ["non-Z axis", "same-name object replacement"],
    },
    OP_PLAN_BUILD: {
        "op": OP_PLAN_BUILD,
        "legacy": "workflow.plan.plan_build",
        "summary": "对象图编译：box/cylinder 组件与 array/grid/mirror 特征副本",
        "write_scope": ("new_object", "new_mesh", "replace_plan_objects_on_explicit_replace"),
        "persistence": ("bake",),
        "unsupported": ["sphere component", "mesh_copy component"],
    },
}

LEGACY_AUTO_APPLY_EVIDENCE = {
    "geometry.geo.bevel": {
        "reason": "legacy helper applies the whole modifier stack via apply_mods; geo.py is owned by the separate 8.4 join fix and is not modified here",
        "callers": ["geometry.geo.solid", "geometry.geo.cyl", "tests/integration/blender/modeling/legacy_geometry_semantics.py"],
    },
    "geometry.geo.boolean": {
        "reason": "legacy helper applies the target stack before verifying bounds and may consume the cutter",
        "callers": ["geometry.geo.tube", "geometry.geo.hole_cut", "geometry.geo.slots_cut",
                    "assembly/assembly/repair.py"],
    },
    "geometry.geo.tube": {
        "reason": "legacy hollow tube delegates to geometry.geo.boolean which auto-applies the target stack",
        "callers": ["tests/integration/blender/modeling/legacy_geometry_semantics.py"],
    },
    "geometry.geo.hole_cut": {
        "reason": "legacy batch hole helper merges cutters and calls geometry.geo.boolean auto-apply",
        "callers": ["geometry.geo.geo_selftest"],
    },
    "geometry.geo.slots_cut": {
        "reason": "legacy batch slot helper merges cutters and calls geometry.geo.boolean auto-apply",
        "callers": ["geometry.geo.geo_selftest"],
    },
}

_MODULES = {
    OP_BLOCKOUT: "blockout",
    OP_REVOLVE: "revolve",
    OP_PLAN_BUILD: "plan_build",
}


def _handler(op):
    import importlib

    return importlib.import_module("." + _MODULES[op], __name__)


def dispatch(op, args, context=None, scene=None):
    """Dispatch one declared first-party recipe under a real trusted scope."""
    name = op if isinstance(op, str) else ""
    if name not in RECIPES:
        return common.failure(name, "unsupported", detail="unknown modeling recipe")
    if not isinstance(args, dict):
        return common.failure(name, "invalid_params", detail="recipe arguments must be an object")
    chosen = context if context is not None else active_context()
    if chosen is None:
        return common.failure(name, "caller_identity_required", detail="trusted recipe call context is required")
    try:
        normalized = common.normalize_context(chosen)
    except Exception as error:
        code = getattr(error, "code", "caller_identity_required")
        return common.failure(name, code, detail=getattr(error, "message", str(error)))
    return _handler(name).build(args, normalized, scene=scene)


__all__ = [
    "RECIPES",
    "LEGACY_AUTO_APPLY_EVIDENCE",
    "OP_BLOCKOUT",
    "OP_REVOLVE",
    "OP_PLAN_BUILD",
    "active_context",
    "bound_recipe_call",
    "dispatch",
]
