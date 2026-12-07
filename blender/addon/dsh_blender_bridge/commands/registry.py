"""6.5: command table of handler(ctx, **params) functions (no shared mixins)."""

from __future__ import annotations


def command_table():
    from .activity import ActivityCommands
    from .assets_polyhaven import PolyHavenCommands
    from .core import CoreCommands
    from .hunyuan import HunyuanCommands
    from .hyper3d import Hyper3DCommands
    from .material import MaterialCommands
    from .polypizza import PolypizzaCommands
    from .scene import SceneCommands
    from .selection import SelectionCommands
    from .sketchfab import SketchfabCommands

    table = {}
    for cls in (
        CoreCommands,
        SceneCommands,
        SelectionCommands,
        ActivityCommands,
        MaterialCommands,
        PolyHavenCommands,
        SketchfabCommands,
        Hyper3DCommands,
        PolypizzaCommands,
        HunyuanCommands,
    ):
        for klass in cls.__mro__:
            for name, value in vars(klass).items():
                if name.startswith("_") or not callable(value):
                    continue
                table.setdefault(name, value)
    return table


def resolve_handler(ctx, cmd_type):
    """Resolve a wire command against the generated declaration and gate."""
    import bpy
    from ..generated.commands import WIRE_SPECS, gate_property

    spec = WIRE_SPECS.get(cmd_type)
    if spec is None:
        return None
    gate = gate_property(spec)
    if gate and not getattr(bpy.context.scene, gate, False):
        return None
    if spec.handler == "ping_response":
        return lambda _ctx, **params: ctx.ping_response(**params)
    handler = command_table().get(spec.handler)
    if handler is None:
        return None
    return lambda _ctx, **params: handler(ctx, **params)
