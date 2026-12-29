# -*- coding: utf-8 -*-
"""Geometry Nodes Python domain facade for trusted modeling dispatch.

Importing this package does not import bpy. The eleven declared modeling_gn_*
actions live in gn.actions and are resolved lazily; execute_read/apply_write
return the unified modeling domain shape used by modeling.actions.dispatch and
add bounded action content under the gn field as strict JSON. apply_write is
only intended to be called inside the trusted write guard's protected callback:
this package registers no alternate or unguarded write path.
"""

PRIVATE_DOMAIN = "modeling.gn"
_ACTION_NAMES = (
    "READ_ACTIONS",
    "WRITE_ACTIONS",
    "ACTION_NAMES",
    "SHARED_WRITE_ACTIONS",
)
__all__ = [
    "PRIVATE_DOMAIN",
    "READ_ACTIONS",
    "WRITE_ACTIONS",
    "ACTION_NAMES",
    "SHARED_WRITE_ACTIONS",
    "validate",
    "execute_read",
    "apply_write",
    "is_gn_action",
    "is_read_action",
    "is_write_action",
]


def _actions():
    import importlib

    return importlib.import_module(__name__ + ".actions")


def validate(op, value):
    """Side-effect-free validation of declared GN fields and kinds."""
    return _actions().validate(op, value)


def execute_read(op, value, *, scene=None):
    """Execute one declared GN read action through the unified Python domain."""
    return _actions().execute_read(op, value, scene=scene)


def apply_write(op, value, *, scene=None):
    """Apply one declared GN write; only the trusted write guard's callback calls this."""
    return _actions().apply_write(op, value, scene=scene)


def is_gn_action(op):
    return _actions().is_gn_action(op)


def is_read_action(op):
    return _actions().is_read_action(op)


def is_write_action(op):
    return _actions().is_write_action(op)


def __getattr__(name):
    if name == "actions":
        import importlib

        return importlib.import_module(__name__ + ".actions")
    if name in _ACTION_NAMES:
        return getattr(_actions(), name)
    raise AttributeError("module %r has no attribute %r" % (__name__, name))
