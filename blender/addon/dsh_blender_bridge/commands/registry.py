"""6.5: command table of handler(ctx, **params) functions (no shared mixins).

Every entry is a plain function; the table is keyed by the declaration's
``handler`` name so dispatch never guesses from a class or a ``self``.
"""

from __future__ import annotations


def command_table():
    from .activity import get_activity_state
    from .assets_polyhaven import (
        get_polyhaven_categories,
        get_polyhaven_status,
        search_polyhaven_assets,
    )
    from .core import (
        execute_code,
        get_addon_info,
        get_object_info,
        get_scene_info,
        ping_response,
    )
    from .core.bpy_lookup import bpy_api_lookup
    from .core.describe import describe_node_type
    from .core.screenshot import get_viewport_screenshot
    from .hunyuan import get_hunyuan3d_status, poll_hunyuan_job_status
    from .hyper3d import get_hyper3d_status, poll_rodin_job_status
    from .polypizza import get_polypizza_status, search_polypizza_models
    from .selection import (
        get_collections,
        get_selection,
        send_collection_to_dsh,
        send_selection_to_dsh,
    )
    from .scene.world import get_world_state_snapshot
    from .sketchfab import (
        get_sketchfab_model_preview,
        get_sketchfab_status,
        search_sketchfab_models,
    )

    handlers = (
        ping_response,
        get_addon_info,
        get_scene_info,
        get_world_state_snapshot,
        get_object_info,
        get_viewport_screenshot,
        execute_code,
        describe_node_type,
        bpy_api_lookup,
        get_activity_state,
        get_selection,
        send_selection_to_dsh,
        get_collections,
        send_collection_to_dsh,
        get_polyhaven_status,
        get_hyper3d_status,
        get_sketchfab_status,
        get_polypizza_status,
        get_hunyuan3d_status,
        get_polyhaven_categories,
        search_polyhaven_assets,
        poll_rodin_job_status,
        search_sketchfab_models,
        get_sketchfab_model_preview,
        search_polypizza_models,
        poll_hunyuan_job_status,
    )
    table = {handler.__name__: handler for handler in handlers}
    from ..generated.commands import WIRE_SPECS

    declared = {spec.handler for spec in WIRE_SPECS.values()}
    if set(table) != declared:
        missing = sorted(declared - set(table))
        extra = sorted(set(table) - declared)
        raise RuntimeError(
            "command handler table disagrees with protocol/commands.py: "
            "missing=%r extra=%r" % (missing, extra)
        )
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
    return command_table().get(spec.handler)
