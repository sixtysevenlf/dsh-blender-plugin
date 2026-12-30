# -*- coding: utf-8 -*-
"""Standalone dispatcher for the 8.3 immediate geometry family kernel.

This dispatcher is intentionally not registered in public capability
declarations or the generated modeling action table. Unknown ops fail closed
with the unsupported failure receipt. Importing this module does not import bpy.
"""

from .. import resources
from . import common, cut, finish, primitives

ACTION_NAMES = tuple(primitives.ACTION_NAMES) + tuple(cut.ACTION_NAMES) + tuple(finish.ACTION_NAMES)
_MODULES = {}
for _module in (primitives, cut, finish):
    for _op in _module.ACTION_NAMES:
        _MODULES[_op] = _module


def _module_for(op):
    if not isinstance(op, str):
        return None
    return _MODULES.get(op)


def validate_args(op, args):
    module = _module_for(op)
    if module is None:
        raise resources.ModelingError(
            "unsupported", "unsupported immediate geometry action", {"op": op}
        )
    return module.validate_args(op, args)


def build_edit_intent(op, args):
    module = _module_for(op)
    if module is None:
        raise resources.ModelingError(
            "unsupported", "unsupported immediate geometry action", {"op": op}
        )
    return module.build_edit_intent(op, args)


def build_write_plan(op, args, context=None, *, scene=None):
    module = _module_for(op)
    if module is None:
        raise resources.ModelingError(
            "unsupported", "unsupported immediate geometry action", {"op": op}
        )
    return module.build_write_plan(op, args, context, scene=scene)


def dispatch(op, args, context=None, *, scene=None):
    module = _module_for(op)
    if module is None:
        return common.failure(
            op if isinstance(op, str) else "",
            "unsupported",
            detail="unknown immediate geometry action",
        )
    return module.dispatch(op, args, context, scene=scene)
