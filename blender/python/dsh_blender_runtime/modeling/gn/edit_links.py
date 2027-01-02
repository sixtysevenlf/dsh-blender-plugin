# -*- coding: utf-8 -*-
"""Incremental GN link editing with topology validation and output constraints.

Links are created and removed on the real bpy node tree without rebuilding nodes.
Every rejection (incompatible socket kinds, unknown sockets, occupied inputs including
multi-inputs, cycles, missing links, removing the required group output node) happens
before any bpy mutation, so the graph summary and revision stay unchanged. Importing
this module does not import bpy.
"""

from __future__ import annotations

from .. import resources
from . import edit_nodes, graph
from .model import INPUT, OUTPUT
from .validation import ValidationError


def _endpoint(address, expected_direction: str, field_name: str) -> tuple[str, str, str]:
    try:
        node_handle, direction, socket_id = edit_nodes.parse_socket_address(address)
    except ValidationError as err:
        raise graph.validation_error(err) from None
    if direction != expected_direction:
        raise graph._fail(
            "invalid_params",
            f"{field_name} must be a {expected_direction} socket address",
            reason="invalid_direction",
            field=field_name,
            expected=expected_direction,
            actual=direction,
        )
    return node_handle, direction, socket_id


def _require_node(tree, handle, field_name: str):
    try:
        return graph._find_node(tree, handle)
    except resources.ModelingError as err:
        details = dict(err.details)
        details["field"] = field_name
        raise graph._fail(err.code, err.message, **details) from None


def _require_socket(node, direction: str, socket_id: str, field_name: str):
    try:
        return graph._find_socket(node, direction, socket_id)
    except resources.ModelingError as err:
        details = dict(err.details)
        details["field"] = field_name
        raise graph._fail(err.code, err.message, **details) from None


def _node_id(node) -> str:
    return graph._node_handle(node) or node.name


def _cycle_path(tree, from_node, to_node) -> list[str] | None:
    from_id = _node_id(from_node)
    to_id = _node_id(to_node)
    if from_id == to_id:
        return [from_id, from_id]
    adjacency: dict[str, set[str]] = {}
    for link in tree.links:
        source_id = _node_id(link.from_node)
        target_id = _node_id(link.to_node)
        adjacency.setdefault(source_id, set()).add(target_id)
    stack = [(to_id, [to_id])]
    seen = {to_id}
    while stack:
        current, path = stack.pop()
        if current == from_id:
            return [from_id, *path]
        for nxt in sorted(adjacency.get(current, ())):
            if nxt not in seen:
                seen.add(nxt)
                stack.append((nxt, [*path, nxt]))
    return None


def list_links(graph_or_tree, *, scene=None) -> list[dict]:
    tree, _ref, _scene_value = graph.resolve_graph(graph_or_tree, scene=scene)
    links = []
    for link in tree.links:
        from_node = _node_id(link.from_node)
        to_node = _node_id(link.to_node)
        links.append(
            {
                "from": edit_nodes.socket_address(from_node, OUTPUT, link.from_socket.identifier),
                "to": edit_nodes.socket_address(to_node, INPUT, link.to_socket.identifier),
                "from_node": from_node,
                "to_node": to_node,
            }
        )
    links.sort(key=lambda entry: (entry["from"], entry["to"]))
    return links


def validate_link_source(tree, source_node, from_socket_id, target_node, target, scene):
    if source_node.bl_idname == "NodeGroupInput":
        from . import edit_controls

        edit_controls.validate_control_link(tree, from_socket_id, target_node, target, scene)


def input_sources(tree) -> dict[str, list[str]]:
    """Index all incoming links before choosing a unique source, even on multi-input sockets."""
    result = {}
    for link in tree.links:
        destination = edit_nodes.socket_address(_node_id(link.to_node), INPUT, link.to_socket.identifier)
        source = edit_nodes.socket_address(_node_id(link.from_node), OUTPUT, link.from_socket.identifier)
        result.setdefault(destination, []).append(source)
    return result


def _tag_users(tree, scene) -> None:
    for user in graph.users_of_tree(tree, scene):
        graph._tag_instance(user["object"], tree)


def connect(graph_or_tree, from_address, to_address, *, scene=None, scope=None) -> dict:
    """Connect an output socket to an input socket after full topology validation."""
    from . import intents

    from_node_handle, _from_direction, from_socket_id = _endpoint(from_address, OUTPUT, "from")
    to_node_handle, _to_direction, to_socket_id = _endpoint(to_address, INPUT, "to")
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    source_node = _require_node(tree, from_node_handle, "from")
    target_node = _require_node(tree, to_node_handle, "to")
    source = _require_socket(source_node, OUTPUT, from_socket_id, "from")
    target = _require_socket(target_node, INPUT, to_socket_id, "to")
    if not graph._socket_kinds_compatible(source, target):
        raise graph._fail(
            "invalid_params",
            f"socket kinds are incompatible: {graph._socket_kind(source)} -> {graph._socket_kind(target)}",
            reason="incompatible_socket_type",
            source_type=graph._socket_kind(source),
            target_type=graph._socket_kind(target),
            source=from_address,
            target=to_address,
        )
    if target.is_linked:
        existing = None
        for link in tree.links:
            if link.to_node == target_node and link.to_socket == target:
                existing = edit_nodes.socket_address(_node_id(link.from_node), OUTPUT, link.from_socket.identifier)
                break
        raise graph._fail(
            "invalid_params",
            f"input socket {target.name!r} ({target.identifier}) is already linked",
            reason="input_occupied",
            target=to_address,
            existing=existing,
            multi_input=bool(getattr(target, "is_multi_input", False)),
        )
    cycle = _cycle_path(tree, source_node, target_node)
    if cycle is not None:
        raise graph._fail("invalid_params", "link would create a cycle in the node graph", reason="cycle_detected", path=cycle, source=from_address, target=to_address)
    validate_link_source(tree, source_node, from_socket_id, target_node, target, scene)
    intents.check_write_intent(graph_or_tree, "connect", allow_shared=True, scene=scene)
    link = tree.links.new(source, target)
    connected = [from_socket_id] if source_node.bl_idname == "NodeGroupInput" else []
    _tag_users(tree, scene)
    receipt = graph.commit_tree_write(tree, ["links"], scene=scene, connected=connected)
    return {
        "from": from_address,
        "to": to_address,
        "link": [link.from_socket.identifier, link.to_socket.identifier],
        "tree_ref": receipt["target"],
        "receipt": receipt,
    }


def disconnect(graph_or_tree, from_address, to_address, *, scene=None, scope=None) -> dict:
    """Remove one existing link by its exact output and input addresses."""
    from . import intents

    from_node_handle, _from_direction, from_socket_id = _endpoint(from_address, OUTPUT, "from")
    to_node_handle, _to_direction, to_socket_id = _endpoint(to_address, INPUT, "to")
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "disconnect", allow_shared=True, scene=scene)
    source_node = _require_node(tree, from_node_handle, "from")
    target_node = _require_node(tree, to_node_handle, "to")
    match = None
    for link in tree.links:
        if link.from_node == source_node and link.to_node == target_node and link.from_socket.identifier == from_socket_id and link.to_socket.identifier == to_socket_id:
            match = link
            break
    if match is None:
        raise graph._fail("invalid_params", "link does not exist", reason="link_not_found", source=from_address, target=to_address)
    tree.links.remove(match)
    _tag_users(tree, scene)
    detached = [from_socket_id] if source_node.bl_idname == "NodeGroupInput" else []
    receipt = graph.commit_tree_write(tree, ["links"], scene=scene, detached=detached)
    return {"from": from_address, "to": to_address, "removed": True, "tree_ref": receipt["target"], "receipt": receipt}


def remove_node(graph_or_tree, handle, *, scene=None, scope=None) -> dict:
    """Remove a user node while refusing to remove the required group output node."""
    tree, _ref, _scene_value = graph.resolve_graph(graph_or_tree, scene=scene)
    node = graph._find_node(tree, handle)
    if handle == graph.GROUP_OUTPUT_HANDLE or node.bl_idname == "NodeGroupOutput":
        raise graph._fail("invalid_params", "group output node is required and cannot be removed or replaced", reason="output_node_required", handle=handle)
    return edit_nodes.remove_node(graph_or_tree, handle, scene=scene, scope=scope)
