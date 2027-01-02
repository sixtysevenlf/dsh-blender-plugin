# -*- coding: utf-8 -*-
"""GN interface exposure, default seeding, per-instance controls and type/range metadata.

Built on graph.py primitives: interface identifiers are persistent keys (never display
names), each supported Float/Int/Vector/Boolean/String control seeds every existing
modifier instance with an explicit initial value, and type/range metadata comes from
the pure validation rules. Importing this module does not import bpy.
"""

from __future__ import annotations

from .. import resources
from . import graph

SUPPORTED_CONTROL_TYPES = (
    "NodeSocketFloat",
    "NodeSocketInt",
    "NodeSocketVector",
    "NodeSocketBool",
    "NodeSocketString",
)
SUPPORTED_INTERFACE_TYPES = (*SUPPORTED_CONTROL_TYPES, "NodeSocketGeometry")

TYPE_NAMES = {
    "NodeSocketFloat": "FLOAT",
    "NodeSocketInt": "INT",
    "NodeSocketVector": "VECTOR",
    "NodeSocketBool": "BOOLEAN",
    "NodeSocketString": "STRING",
    "NodeSocketGeometry": "GEOMETRY",
    "NodeSocketObject": "OBJECT",
    "NodeSocketCollection": "COLLECTION",
    "NodeSocketMaterial": "MATERIAL",
    "NodeSocketImage": "IMAGE",
    "NodeSocketTexture": "TEXTURE",
}


def resolve_binding(tree, identifier):
    """Resolve one current public identifier without accepting a replaced storage key."""
    reg = graph.read_registry(tree)
    matches = [entry for key, entry in reg["interfaces"].items() if entry.get("binding", key) == identifier]
    if len(matches) != 1:
        graph._require_interface_entry(reg, identifier)
        raise graph._fail("modeling_resource_missing", "control binding is missing or stale",
                          reason="stale_identifier", identifier=identifier)
    return matches[0]


def advance_bindings(reg, detached, connected):
    # First attachment keeps the exposed identifier. A lost or reconnected destination
    # invalidates the binding, while the modifier's own value and socket ID stay intact.
    changes = []
    for key, entry in reg["interfaces"].items():
        bpy_id = entry["bpy_id"]
        if bpy_id in detached or (bpy_id in connected and "binding" in entry):
            entry["binding"] = resources.new_resource_id()
            changes.append(key)
    if changes:
        reg["binding_changes"] = changes
    else:
        reg.pop("binding_changes", None)


def control_type_name(socket_type: str) -> str:
    return TYPE_NAMES.get(socket_type, "UNSUPPORTED")


def _range_metadata(entry: dict) -> dict | None:
    low, high = entry.get("min"), entry.get("max")
    if low is None and high is None:
        return None
    return {"minimum": low, "maximum": high}


def expose_control(
    graph_or_tree,
    *,
    name,
    socket_type,
    in_out="INPUT",
    default_value=None,
    min_value=None,
    max_value=None,
    description="",
    scene=None,
    scope=None,
) -> dict:
    """Expose an interface item and seed explicit initial values on existing instances."""
    if socket_type not in SUPPORTED_INTERFACE_TYPES:
        raise graph._fail(
            "invalid_params",
            f"socket type {socket_type!r} is not a supported interface type",
            reason="unsupported_control_type",
            socket_type=socket_type,
            domain=list(SUPPORTED_INTERFACE_TYPES),
        )
    if in_out == "INPUT" and socket_type not in SUPPORTED_CONTROL_TYPES:
        raise graph._fail(
            "invalid_params",
            f"socket type {socket_type!r} cannot be exposed as an input control",
            reason="unsupported_control_type",
            socket_type=socket_type,
            domain=list(SUPPORTED_CONTROL_TYPES),
        )
    return graph.add_interface_item(
        graph_or_tree,
        name=name,
        in_out=in_out,
        socket_type=socket_type,
        default_value=default_value,
        min_value=min_value,
        max_value=max_value,
        description=description,
        scene=scene,
        scope=scope,
    )


def _describe_entry(entry: dict) -> dict:
    return {
        "identifier": entry["identifier"],
        "bpy_identifier": entry["bpy_identifier"],
        "name": entry["name"],
        "type": control_type_name(entry["socket_type"]),
        "socket_type": entry["socket_type"],
        "in_out": entry["in_out"],
        "default": entry.get("default"),
        "min": entry.get("min"),
        "max": entry.get("max"),
        "range": _range_metadata(entry),
        "description": entry.get("description", ""),
        "supported": entry["socket_type"] in SUPPORTED_INTERFACE_TYPES,
    }


def describe_controls(graph_or_tree, *, scene=None) -> list[dict]:
    """Return interface controls with persistent identifiers, types and ranges."""
    return [_describe_entry(entry) for entry in graph.interface_items(graph_or_tree, scene=scene)]


def control_descriptor(graph_or_tree, identifier, *, scene=None) -> dict:
    """Describe one interface control by its persistent identifier."""
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    reg = graph.read_registry(tree)
    entry = graph._require_interface_entry(reg, identifier)
    return _describe_entry(
        {
            "identifier": entry["key"],
            "bpy_identifier": entry["bpy_id"],
            "name": entry["name"],
            "socket_type": entry["socket_type"],
            "in_out": entry["in_out"],
            "default": entry.get("default"),
            "min": entry.get("min"),
            "max": entry.get("max"),
            "description": entry.get("description", ""),
        }
    )


def rename_control(graph_or_tree, identifier, new_name, *, scene=None, scope=None) -> dict:
    """Rename the display name only; the persistent identifier stays unchanged."""
    return graph.rename_interface_item(graph_or_tree, identifier, new_name, scene=scene, scope=scope)


def remove_control(graph_or_tree, identifier, *, scene=None, scope=None) -> dict:
    """Remove an interface item, retiring its identifier and clearing stored instance values."""
    return graph.remove_interface_item(graph_or_tree, identifier, scene=scene, scope=scope)


def set_control(graph_or_tree, ob, identifier, value, *, scene=None, scope=None) -> dict:
    """Set one modifier instance's value for a persistent control identifier."""
    return graph.set_instance_control(graph_or_tree, ob, identifier, value, scene=scene, scope=scope)


def get_controls(graph_or_tree, ob, *, scene=None) -> dict:
    """Return the current control values stored for one modifier instance."""
    return graph.instance_controls(graph_or_tree, ob, scene=scene)
