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
