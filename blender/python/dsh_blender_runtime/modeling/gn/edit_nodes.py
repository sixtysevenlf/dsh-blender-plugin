# -*- coding: utf-8 -*-
"""Incremental GN node editing on real bpy nodes with stable handles and pure socket rules.

No bpy import at module load: pure socket addressing and value normalization helpers
run in unit tests, while bpy-backed operations resolve the tree lazily. Existing nodes
are edited in place; validation happens before any bpy write so rejections leave the
graph, revision and evaluation unchanged.
"""

from __future__ import annotations

from typing import Any, Mapping, Sequence

from . import graph
from .model import INPUT, OUTPUT, socket_handle
from .validation import FieldSpec, ValidationError, require_text, validate_value


# ── pure socket addressing and value rules ───────────────────────────────────


def socket_address(node_handle: str, direction: str, socket_id: str) -> str:
    """Canonical stable address <node_handle>:<direction>:<socket_id>."""
    return socket_handle(node_handle, direction, socket_id)


def parse_socket_address(address: Any) -> tuple[str, str, str]:
    if not isinstance(address, str) or address.count(":") < 2:
        raise ValidationError("invalid_type", "socket", "socket address must look like <node>:<direction>:<id>", value=address, expected="socket address")
    node_handle, direction, socket_id = address.split(":", 2)
    if direction not in (INPUT, OUTPUT):
        raise ValidationError("invalid_enum", "direction", f"direction={direction!r} is not allowed; expected one of {[INPUT, OUTPUT]!r}", value=direction, expected="input or output", domain=[INPUT, OUTPUT])
    if not node_handle or not socket_id:
        raise ValidationError("invalid_type", "socket", "socket address requires non-empty node and socket ids", value=address, expected="socket address")
    return node_handle, direction, socket_id


def spec_for_kind(kind: str) -> FieldSpec | None:
    """Pure value rule for a generic Blender socket kind."""
    if kind == "VALUE":
        return FieldSpec.float()
    if kind == "INT":
        return FieldSpec.integer()
    if kind == "VECTOR":
        return FieldSpec.vector(length=3)
    if kind == "BOOLEAN":
        return FieldSpec.boolean()
    if kind == "STRING":
        return FieldSpec.string()
    return None


def normalize_socket_value(kind: str, value: Any, *, name: str = "value", minimum: Any = None, maximum: Any = None) -> Any:
    base = spec_for_kind(kind)
    if base is None:
        raise ValidationError("invalid_type", name, f"socket kind {kind!r} does not accept a literal value", value=value, expected="value socket kind")
    if kind == "VALUE":
        return validate_value(name, value, FieldSpec.float(minimum=minimum, maximum=maximum))
    if kind == "INT":
        return validate_value(name, value, FieldSpec.integer(minimum=minimum, maximum=maximum))
    return validate_value(name, value, base)


def select_socket(
    sockets: Sequence[Mapping[str, Any]],
    *,
    handle: str | None = None,
    socket_id: str | None = None,
    direction: str | None = None,
    display_name: str | None = None,
) -> Mapping[str, Any]:
    """Resolve a socket fact by stable handle or persistent id; never guess duplicate names."""
    if isinstance(sockets, (str, bytes, Mapping)) or sockets is None:
        raise ValidationError("invalid_type", "sockets", "sockets must be a sequence of socket facts", value=sockets, expected="sequence of socket facts")
    facts = list(sockets)
    if direction is not None and direction not in (INPUT, OUTPUT):
        raise ValidationError("invalid_enum", "direction", f"direction={direction!r} is not allowed; expected one of {[INPUT, OUTPUT]!r}", value=direction, expected="input or output", domain=[INPUT, OUTPUT])
    if handle is not None:
        if not isinstance(handle, str) or not handle:
            raise ValidationError("invalid_type", "socket", "socket handle must be a non-empty string", value=handle, expected="socket handle")
        matches = [fact for fact in facts if fact.get("handle") == handle]
        if not matches:
            raise ValidationError("unknown_socket", "socket", f"socket handle {handle!r} not found", value=handle, expected="existing socket handle", domain=[fact.get("handle") for fact in facts])
        if len(matches) > 1:
            raise ValidationError("ambiguous_socket", "socket", f"socket handle {handle!r} matched {len(matches)} sockets", value=handle, expected="unique socket handle", domain=[fact.get("handle") for fact in matches])
        chosen = matches[0]
        if direction is not None and chosen.get("direction") != direction:
            raise ValidationError(
                "unknown_socket",
                "socket",
                f"socket handle {handle!r} is a {chosen.get('direction')} socket; expected {direction}",
                value=handle,
                expected=f"{direction} socket handle",
                domain=[fact.get("handle") for fact in facts if fact.get("direction") == direction],
            )
        return chosen
    if socket_id is None and display_name is None:
        raise ValidationError("invalid_type", "socket", "a socket handle, socket id or display name is required", expected="socket selector")
    candidates = facts if direction is None else [fact for fact in facts if fact.get("direction") == direction]
    if socket_id is not None:
        if not isinstance(socket_id, str) or not socket_id:
            raise ValidationError("invalid_type", "socket_id", "socket_id must be a non-empty string", value=socket_id, expected="non-empty socket id")
        matches = [fact for fact in candidates if fact.get("id") == socket_id]
        field_name, wanted = "socket_id", socket_id
    else:
        if not isinstance(display_name, str) or not display_name:
            raise ValidationError("invalid_type", "display_name", "display_name must be a non-empty string", value=display_name, expected="non-empty display name")
        matches = [fact for fact in candidates if fact.get("name") == display_name]
        field_name, wanted = "display_name", display_name
    if not matches:
        raise ValidationError("unknown_socket", field_name, f"no socket matches {wanted!r}", value=wanted, expected="existing socket", domain=[fact.get("handle") for fact in candidates])
    if len(matches) > 1:
        raise ValidationError(
            "ambiguous_socket",
            field_name,
            f"{len(matches)} sockets match {wanted!r}; address by handle or persistent id",
            value=wanted,
            expected="unique socket",
            domain=[fact.get("handle") for fact in matches],
        )
    return matches[0]


# ── bpy-backed incremental node editing ──────────────────────────────────────


def resolve_node(graph_or_tree, handle, *, scene=None):
    """Return the live bpy node addressed by a persistent handle."""
    tree, _ref, _scene_value = graph.resolve_graph(graph_or_tree, scene=scene)
    return graph._find_node(tree, handle)


def query_sockets(graph_or_tree, handle, *, direction=None, scene=None) -> list[dict]:
    if direction is not None and direction not in (INPUT, OUTPUT):
        raise graph.validation_error(
            ValidationError("invalid_enum", "direction", f"direction={direction!r} is not allowed; expected one of {[INPUT, OUTPUT]!r}", value=direction, expected="input or output", domain=[INPUT, OUTPUT])
        )
    sockets = graph.node_sockets(graph_or_tree, handle, scene=scene)
    result = [{**sock, "direction": INPUT} for sock in sockets["inputs"]] + [{**sock, "direction": OUTPUT} for sock in sockets["outputs"]]
    if direction is None:
        return result
    return [sock for sock in result if sock["direction"] == direction]


def query_node(graph_or_tree, handle, *, scene=None) -> dict:
    tree, _ref, _scene_value = graph.resolve_graph(graph_or_tree, scene=scene)
    node = graph._find_node(tree, handle)
    sockets = graph.node_sockets(graph_or_tree, handle, scene=scene)
    return {
        "handle": handle,
        "type": node.bl_idname,
        "name": node.name,
        "label": node.label,
        "props": graph._node_props(node),
        "inputs": [{**sock, "direction": INPUT} for sock in sockets["inputs"]],
        "outputs": [{**sock, "direction": OUTPUT} for sock in sockets["outputs"]],
    }


def _validate_prop_value(name: str, value: Any, spec: FieldSpec) -> Any:
    if spec.kind == "enum" and spec.choices:
        expected_type = type(spec.choices[0])
        if isinstance(value, bool) != (expected_type is bool) or not isinstance(value, expected_type):
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be of type {expected_type.__name__}, got {type(value).__name__}",
                value=value,
                expected=expected_type.__name__,
                domain=list(spec.choices),
            )
    return validate_value(name, value, spec)


def add_node(graph_or_tree, bl_idname, *, props=None, prop_specs=None, scene=None, scope=None) -> dict:
    """Create one real bpy node in place, validating properties before any mutation."""
    if not isinstance(bl_idname, str) or not bl_idname:
        raise graph._fail("invalid_params", "node type must be a non-empty string", reason="invalid_node_type")
    normalized = None
    if props is not None:
        if not isinstance(props, Mapping):
            raise graph._fail("invalid_params", "props must be a mapping", reason="invalid_props")
        specs = prop_specs if isinstance(prop_specs, Mapping) else {}
        normalized = {}
        for key, value in props.items():
            try:
                prop_name = require_text(key, "prop")
                spec = specs.get(prop_name)
                normalized[prop_name] = _validate_prop_value(prop_name, value, spec) if spec is not None else graph.validate_scalar(prop_name, value)
            except ValidationError as err:
                raise graph.validation_error(err) from None
    result = graph.add_node(graph_or_tree, bl_idname, props=normalized, scene=scene, scope=scope)
    result["sockets"] = query_node(graph_or_tree, result["handle"], scene=scene)
    return result


def _rna_prop_spec(node, prop: str) -> FieldSpec | None:
    rna_prop = None
    try:
        rna_prop = node.bl_rna.properties.get(prop)
    except (AttributeError, TypeError):
        rna_prop = None
    if rna_prop is None:
        raise graph._fail("invalid_params", f"node property {prop!r} is not declared", reason="unknown_node_property", prop=prop)
    if rna_prop.type == "ENUM":
        choices = tuple(item.identifier for item in rna_prop.enum_items if getattr(item, "identifier", ""))
        if choices:
            return FieldSpec.enum(*choices)
    if rna_prop.type == "INT":
        return FieldSpec.integer()
    if rna_prop.type == "FLOAT":
        return FieldSpec.float()
    if rna_prop.type == "BOOLEAN":
        return FieldSpec.boolean()
    if rna_prop.type == "STRING":
        return FieldSpec.string()
    return None


def set_node_prop(graph_or_tree, handle, prop, value, *, spec=None, scene=None, scope=None) -> dict:
    """Set a node's built-in RNA property in place with pre-write validation."""
    from . import intents

    try:
        prop_name = require_text(prop, "prop")
    except ValidationError as err:
        raise graph.validation_error(err) from None
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "set_node_prop", allow_shared=True, scene=scene)
    node = graph._find_node(tree, handle)
    effective = spec if spec is not None else _rna_prop_spec(node, prop_name)
    try:
        normalized = _validate_prop_value(prop_name, value, effective) if effective is not None else graph.validate_scalar(prop_name, value)
    except ValidationError as err:
        raise graph.validation_error(err) from None
    try:
        setattr(node, prop_name, normalized)
    except Exception as exc:
        raise graph._fail("invalid_params", f"node property {prop_name!r} rejected: {exc}", reason="invalid_node_property", prop=prop_name) from None
    for user in graph.users_of_tree(tree, scene):
        graph._tag_instance(user["object"], tree)
    receipt = graph.commit_tree_write(tree, ["node_props", prop_name], scene=scene)
    return {"handle": handle, "prop": prop_name, "value": graph._jsonable(normalized), "tree_ref": receipt["target"], "receipt": receipt}


def _socket_error_name(node, sock) -> str:
    peers = list(node.inputs)
    if not any(other.identifier == sock.identifier for other in peers):
        peers = list(node.outputs)
    matches = sum(1 for other in peers if other.name == sock.name)
    return sock.name if sock.name and matches == 1 else sock.identifier


def _assign_default(kind: str, normalized: Any) -> Any:
    if kind == "VALUE":
        return float(normalized)
    if kind == "INT":
        return int(normalized)
    if kind == "VECTOR":
        return list(normalized)
    if kind == "BOOLEAN":
        return bool(normalized)
    if kind == "STRING":
        return str(normalized)
    return normalized


def set_socket_default(graph_or_tree, handle, direction, socket_id, value, *, spec=None, scene=None, scope=None) -> dict:
    """Set an unlinked input socket's built-in default; linked inputs are rejected."""
    from . import intents

    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    if direction not in (INPUT, OUTPUT):
        raise graph._fail("invalid_params", "direction must be input or output", reason="invalid_direction", direction=direction)
    if direction != INPUT:
        raise graph._fail("invalid_params", "default values only exist on input sockets", reason="invalid_direction", direction=direction)
    intents.check_write_intent(graph_or_tree, "set_socket_default", allow_shared=True, scene=scene)
    node = graph._find_node(tree, handle)
    sock = graph._find_socket(node, direction, socket_id)
    error_name = _socket_error_name(node, sock)
    sock_handle = socket_handle(handle, direction, sock.identifier)
    if sock.is_linked:
        raise graph._fail("input_is_linked", f"input socket {sock.name!r} ({sock.identifier}) is linked", reason="input_is_linked", input=error_name, handle=sock_handle)
    kind = graph._socket_kind(sock)
    effective = spec if spec is not None else spec_for_kind(kind)
    if effective is None:
        raise graph._fail("invalid_params", f"socket kind {kind!r} does not accept a literal default", reason="invalid_socket_type", input=error_name)
    try:
        normalized = validate_value(error_name, value, effective)
    except ValidationError as err:
        raise graph.validation_error(err) from None
    try:
        sock.default_value = _assign_default(kind, normalized)
    except (AttributeError, TypeError, ValueError) as exc:
        raise graph._fail("invalid_params", f"socket default rejected: {exc}", reason="default_not_writable", input=error_name) from None
    for user in graph.users_of_tree(tree, scene):
        graph._tag_instance(user["object"], tree)
    receipt = graph.commit_tree_write(tree, ["socket_default", sock.identifier], scene=scene)
    return {
        "node": handle,
        "socket": sock_handle,
        "direction": direction,
        "socket_id": sock.identifier,
        "name": sock.name,
        "value": graph._jsonable(normalized),
        "tree_ref": receipt["target"],
        "receipt": receipt,
    }


def rename_node(graph_or_tree, handle, new_name, *, scene=None, scope=None) -> dict:
    from . import intents

    try:
        name = require_text(new_name, "name")
    except ValidationError as err:
        raise graph.validation_error(err) from None
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "rename_node", allow_shared=True, scene=scene)
    node = graph._find_node(tree, handle)
    node.name = name
    reg = graph.read_registry(tree)
    reg["handles"][handle] = node.name
    graph.write_registry(tree, reg)
    receipt = graph.commit_tree_write(tree, ["nodes"], scene=scene)
    return {"handle": handle, "name": node.name, "tree_ref": receipt["target"], "receipt": receipt}


def remove_node(graph_or_tree, handle, *, scene=None, scope=None) -> dict:
    """Remove one node in place, retiring its handle and cleaning incident links."""
    from . import intents

    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "remove_node", allow_shared=True, scene=scene)
    node = graph._find_node(tree, handle)
    if handle == graph.GROUP_OUTPUT_HANDLE or node.bl_idname == "NodeGroupOutput":
        raise graph._fail("invalid_params", "group output node is required and cannot be removed", reason="output_node_required", handle=handle)
    if handle == graph.GROUP_INPUT_HANDLE or node.bl_idname == "NodeGroupInput":
        raise graph._fail("invalid_params", "group input node is managed by the graph and cannot be removed", reason="system_node", handle=handle)
    name = node.name
    detached = {
        link.from_socket.identifier for link in tree.links
        if link.to_node == node and link.from_node.bl_idname == "NodeGroupInput"
    }
    tree.nodes.remove(node)
    reg = graph.read_registry(tree)
    reg["handles"].pop(handle, None)
    if handle not in reg["retired_handles"]:
        reg["retired_handles"].append(handle)
    graph.write_registry(tree, reg)
    for user in graph.users_of_tree(tree, scene):
        graph._tag_instance(user["object"], tree)
    receipt = graph.commit_tree_write(tree, ["nodes", "links"], scene=scene, detached=detached)
    return {"removed": handle, "name": name, "tree_ref": receipt["target"], "receipt": receipt}
