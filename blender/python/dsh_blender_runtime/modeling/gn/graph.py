# -*- coding: utf-8 -*-
"""Geometry Nodes graph ownership and bindings on real Blender data.

Private graphs get their own GeometryNodeTree; explicit sharing attaches separate
NODES modifiers to one tree. Node handles live in node custom properties plus a tree
namespace registry (persistent across rename and save/reopen); socket handles are
derived from persistent socket identifiers. Interface controls are stored per modifier
instance in the owner object namespace and mirrored to modifier ID properties so
existing instances are seeded with explicit initial values. Importing this module
does not import bpy.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Any, Mapping

from .. import observe as observe_module
from .. import resources, revisions
from .model import INPUT, OUTPUT, socket_handle
from .validation import (
    SOCKET_TYPES,
    ValidationError,
    require_text,
    spec_for_socket_type,
    validate_scalar,
    validate_value,
)

GN_NAMESPACE = "dsh_modeling_gn"
NODE_HANDLE_PROP = "dsh_gn_handle"
CONTROLS_NAMESPACE = "dsh_modeling_gn_controls"
GROUP_INPUT_HANDLE = "group_input"
GROUP_OUTPUT_HANDLE = "group_output"
SYSTEM_NODE_TYPES = {"NodeGroupInput": GROUP_INPUT_HANDLE, "NodeGroupOutput": GROUP_OUTPUT_HANDLE}
REGISTRY_VERSION = 1

_BASE_NODE_PROPS = frozenset(
    {
        "name", "label", "location", "location_absolute", "width", "height", "select", "hide", "mute",
        "show_options", "show_preview", "hide_input", "parent", "use_custom_color", "color", "bl_idname",
        "bl_label", "bl_description", "bl_icon", "bl_static_type", "bl_width_default", "bl_width_min",
        "bl_width_max", "bl_height_default", "bl_height_min", "bl_height_max", "type", "inputs", "outputs",
        "internal_links", "dimensions", "warning_propagation", "color_tag", "show_texture", "width_hidden",
        "height_hidden",
    }
)


@dataclass(frozen=True)
class GraphHandle:
    tree_ref: dict
    owner_id: str | None = None
    modifier_ref: dict | None = None


def _bpy():
    import bpy

    return bpy


def _scene(scene=None):
    return resources._scene(scene)


def validation_error(err: ValidationError) -> resources.ModelingError:
    """Convert a pure ValidationError into a field-structured modeling error."""
    data = err.to_dict()
    message = data.pop("message", err.message)
    return resources.ModelingError(err.code, message, data)


def _fail(code: str, message: str, **details: Any) -> resources.ModelingError:
    return resources.ModelingError(code, message, details)


def _jsonable(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return value
    if isinstance(value, (tuple, list)):
        return [_jsonable(item) for item in value]
    if isinstance(value, Mapping):
        return {key: _jsonable(item) for key, item in value.items()}
    try:
        return [float(item) for item in value]
    except (TypeError, ValueError):
        try:
            return float(value)
        except (TypeError, ValueError):
            return None


def _bpy_value(socket_type: str, value: Any) -> Any:
    if value is None:
        return None
    if socket_type == "NodeSocketVector":
        return list(value)
    if socket_type == "NodeSocketInt":
        return int(value)
    if socket_type == "NodeSocketFloat":
        return float(value)
    if socket_type == "NodeSocketBool":
        return bool(value)
    return value


def _default_registry() -> dict:
    return {
        "version": REGISTRY_VERSION,
        "next_handle": 1,
        "handles": {},
        "retired_handles": [],
        "interfaces": {},
        "retired_interfaces": [],
        "next_interface_suffix": 1,
        "fingerprint": None,
    }


def read_registry(tree) -> dict:
    raw = tree.get(GN_NAMESPACE)
    reg = _default_registry()
    if isinstance(raw, str) and raw:
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            data = None
        if isinstance(data, dict):
            for key, value in data.items():
                reg[key] = value
    for key in ("handles", "interfaces"):
        if not isinstance(reg.get(key), dict):
            reg[key] = {}
    for key in ("retired_handles", "retired_interfaces"):
        if not isinstance(reg.get(key), list):
            reg[key] = []
    if not isinstance(reg.get("next_handle"), int):
        reg["next_handle"] = 1
    if not isinstance(reg.get("next_interface_suffix"), int):
        reg["next_interface_suffix"] = 1
    return reg


def write_registry(tree, reg: dict) -> None:
    tree[GN_NAMESPACE] = json.dumps(reg, sort_keys=True, separators=(",", ":"), default=str)


def _node_handle(node) -> str | None:
    try:
        value = node.get(NODE_HANDLE_PROP)
    except (AttributeError, TypeError):
        value = None
    return value if isinstance(value, str) and value else None


def _set_node_handle(node, handle: str) -> None:
    node[NODE_HANDLE_PROP] = handle


def _socket_kind(sock) -> str:
    kind = getattr(sock, "type", None)
    if isinstance(kind, str) and kind:
        return kind
    name = getattr(sock, "bl_idname", "")
    for prefix, mapped in (
        ("NodeSocketFloat", "VALUE"),
        ("NodeSocketInt", "INT"),
        ("NodeSocketVector", "VECTOR"),
        ("NodeSocketBool", "BOOLEAN"),
        ("NodeSocketBool", "BOOLEAN"),
        ("NodeSocketString", "STRING"),
        ("NodeSocketGeometry", "GEOMETRY"),
        ("NodeSocketObject", "OBJECT"),
        ("NodeSocketCollection", "COLLECTION"),
        ("NodeSocketCollection", "COLLECTION"),
        ("NodeSocketMaterial", "MATERIAL"),
        ("NodeSocketImage", "IMAGE"),
        ("NodeSocketTexture", "TEXTURE"),
    ):
        if name.startswith(prefix):
            return mapped
    return name


def _socket_kinds_compatible(source, target) -> bool:
    source_kind = _socket_kind(source)
    target_kind = _socket_kind(target)
    if source_kind == target_kind:
        return True
    return source_kind in ("VALUE", "INT") and target_kind in ("VALUE", "INT")


def socket_value_spec(sock):
    """Return the pure FieldSpec for a bpy socket's generic kind."""
    from .validation import FieldSpec

    kind = _socket_kind(sock)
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


def _socket_default(sock) -> Any:
    try:
        value = sock.default_value
    except (AttributeError, ReferenceError, TypeError):
        return None
    if sock.bl_idname in ("NodeSocketGeometry", "NodeSocketObject", "NodeSocketCollection", "NodeSocketMaterial", "NodeSocketImage", "NodeSocketTexture"):
        return None
    return _jsonable(value)


def _socket_state(sock) -> dict:
    return {
        "id": sock.identifier,
        "name": sock.name,
        "type": sock.bl_idname,
        "kind": _socket_kind(sock),
        "enabled": bool(sock.enabled),
        "multi_input": bool(getattr(sock, "is_multi_input", False)),
        "linked": bool(sock.is_linked),
        "default": _socket_default(sock),
    }


def _node_props(node) -> dict:
    props = {}
    try:
        rna_props = node.bl_rna.properties
    except (AttributeError, TypeError):
        return props
    for prop in rna_props:
        identifier = getattr(prop, "identifier", "")
        if not identifier or identifier in _BASE_NODE_PROPS or prop.type in ("POINTER", "COLLECTION"):
            continue
        if prop.type not in ("ENUM", "INT", "FLOAT", "BOOLEAN", "STRING"):
            continue
        try:
            value = getattr(node, identifier)
        except (AttributeError, ReferenceError, TypeError):
            continue
        converted = _jsonable(value)
        if isinstance(converted, (bool, int, float, str)):
            props[identifier] = converted
    return props


def _node_state(node) -> dict:
    handle = _node_handle(node)
    state = {
        "handle": handle,
        "type": node.bl_idname,
        "name": node.name,
        "label": node.label,
        "props": _node_props(node),
        "inputs": [_socket_state(sock) for sock in node.inputs],
        "outputs": [_socket_state(sock) for sock in node.outputs],
    }
    if handle is None:
        state["external_name"] = node.name
    return state


def _interface_state(tree) -> list[dict]:
    items = []
    try:
        raw_items = list(tree.interface.items_tree)
    except (AttributeError, TypeError):
        raw_items = []
    for item in raw_items:
        if getattr(item, "item_type", "SOCKET") != "SOCKET":
            continue
        items.append(
            {
                "identifier": item.identifier,
                "name": item.name,
                "in_out": item.in_out,
                "socket_type": item.socket_type,
                "default": _jsonable(getattr(item, "default_value", None)),
                "min": _jsonable(getattr(item, "min_value", None)),
                "max": _jsonable(getattr(item, "max_value", None)),
                "description": getattr(item, "description", ""),
            }
        )
    items.sort(key=lambda entry: entry["identifier"])
    return items


def tree_state(tree) -> dict:
    """Canonical graph summary covering nodes, links, interface and node properties."""
    nodes = [_node_state(node) for node in tree.nodes]
    nodes.sort(key=lambda entry: (entry["handle"] or "~", entry.get("external_name") or entry["name"]))
    links = []
    for link in tree.links:
        from_handle = _node_handle(link.from_node) or link.from_node.name
        to_handle = _node_handle(link.to_node) or link.to_node.name
        links.append({"from": [from_handle, link.from_socket.identifier], "to": [to_handle, link.to_socket.identifier]})
    links.sort(key=lambda entry: (entry["from"], entry["to"]))
    return {"nodes": nodes, "links": links, "interface": _interface_state(tree)}


def tree_fingerprint(tree) -> str:
    canonical = json.dumps(tree_state(tree), sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _unique_tree_name(name: str | None) -> str:
    bpy = _bpy()
    base = name if isinstance(name, str) and name else "GN_Graph"
    candidate = base
    index = 1
    while candidate in bpy.data.node_groups:
        index += 1
        candidate = f"{base}.{index:03d}"
    return candidate


def resolve_graph(graph_or_tree, scene=None):
    """Resolve a GraphHandle, node_tree ResourceRef or bpy NodeTree to (tree, current_ref, scene)."""
    scene = _scene(scene)
    if isinstance(graph_or_tree, GraphHandle):
        ref = graph_or_tree.tree_ref
    elif isinstance(graph_or_tree, Mapping) and graph_or_tree.get("kind") == "node_tree":
        ref = dict(graph_or_tree)
    else:
        ref = resources.current_ref(graph_or_tree, "node_tree", scene=scene)
    resolved = resources.resolve(ref, scene=scene, check_revision=False)
    return resolved.block, resolved.ref, scene


def ensure_group_nodes(tree, reg: dict) -> dict:
    """Ensure Group Input/Output nodes exist with reserved persistent handles."""
    for bl_idname, handle in SYSTEM_NODE_TYPES.items():
        node = next((candidate for candidate in tree.nodes if candidate.bl_idname == bl_idname), None)
        if node is None:
            node = tree.nodes.new(bl_idname)
        if _node_handle(node) != handle:
            _set_node_handle(node, handle)
        reg["handles"][handle] = node.name
    return reg


def _find_node(tree, handle: Any):
    if not isinstance(handle, str) or not handle:
        raise _fail("invalid_params", "node handle must be a non-empty string", reason="invalid_handle", handle=handle)
    reg = read_registry(tree)
    if handle in reg["retired_handles"]:
        raise _fail("modeling_resource_missing", f"node handle {handle!r} is retired", reason="stale_handle", handle=handle)
    for node in tree.nodes:
        if _node_handle(node) == handle:
            return node
    name = reg["handles"].get(handle)
    if isinstance(name, str):
        node = tree.nodes.get(name)
        if node is not None:
            return node
    raise _fail("modeling_resource_missing", f"node handle {handle!r} not found", reason="unknown_handle", handle=handle)


def _find_socket(node, direction: str, socket_id: str):
    sockets = node.outputs if direction == OUTPUT else node.inputs
    for sock in sockets:
        if sock.identifier == socket_id:
            return sock
    raise _fail("invalid_params", f"socket {socket_id!r} not found on {direction}", reason="unknown_socket", handle=socket_handle(_node_handle(node) or node.name, direction, socket_id))


def _split_socket_handle(handle: Any) -> tuple[str, str, str]:
    if not isinstance(handle, str) or handle.count(":") < 2:
        raise _fail("invalid_params", "socket handle must look like <node>:<direction>:<id>", reason="invalid_handle", handle=handle)
    node_handle, direction, socket_id = handle.split(":", 2)
    if direction not in (INPUT, OUTPUT):
        raise _fail("invalid_params", "socket direction must be input or output", reason="invalid_direction", handle=handle)
    return node_handle, direction, socket_id


def read_owner_controls(ob) -> dict:
    raw = ob.get(CONTROLS_NAMESPACE)
    if not isinstance(raw, str) or not raw:
        return {}
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def write_owner_controls(ob, data: dict) -> None:
    if data:
        ob[CONTROLS_NAMESPACE] = json.dumps(data, sort_keys=True, separators=(",", ":"), default=str)
    else:
        try:
            del ob[CONTROLS_NAMESPACE]
        except (KeyError, TypeError):
            pass


def _instance_record(ob, modifier, scene) -> dict:
    uid = str(getattr(modifier, "persistent_uid", ""))
    try:
        obj_ref = resources.current_ref(ob, "object", scene=scene)
    except resources.ModelingError:
        obj_ref = None
    try:
        mod_ref = resources.current_ref(modifier, "modifier", scene=scene, owner=ob)
    except resources.ModelingError:
        mod_ref = None
    controls = read_owner_controls(ob).get(uid, {})
    return {
        "object": ob,
        "object_id": obj_ref["id"] if obj_ref else None,
        "object_name": ob.name,
        "object_ref": obj_ref,
        "modifier": modifier,
        "modifier_ref": mod_ref,
        "modifier_name": modifier.name,
        "modifier_uid": uid,
        "controls": dict(controls) if isinstance(controls, dict) else {},
    }


def users_of_tree(tree, scene=None) -> list[dict]:
    scene = _scene(scene)
    users = []
    for ob in scene.objects:
        for modifier in ob.modifiers:
            if modifier.type == "NODES" and modifier.node_group == tree:
                users.append(_instance_record(ob, modifier, scene))
    return users


def _public_user(user: dict) -> dict:
    return {
        "object_id": user["object_id"],
        "object_name": user["object_name"],
        "object_ref": dict(user["object_ref"]) if user["object_ref"] else None,
        "modifier_ref": dict(user["modifier_ref"]) if user["modifier_ref"] else None,
        "modifier_name": user["modifier_name"],
        "modifier_uid": user["modifier_uid"],
        "controls": dict(user["controls"]),
    }


def _set_owner_control(ob, uid: str, identifier: str, value: Any) -> None:
    data = read_owner_controls(ob)
    entry = data.get(uid)
    if not isinstance(entry, dict):
        entry = {}
    entry[identifier] = _jsonable(value)
    data[uid] = entry
    write_owner_controls(ob, data)


def _delete_owner_control(ob, uid: str, identifier: str) -> None:
    data = read_owner_controls(ob)
    entry = data.get(uid)
    if isinstance(entry, dict) and identifier in entry:
        del entry[identifier]
        if entry:
            data[uid] = entry
        else:
            data.pop(uid, None)
        write_owner_controls(ob, data)


def _tag_instance(ob, tree) -> None:
    for target in (ob, tree):
        try:
            target.update_tag()
        except (AttributeError, ReferenceError, TypeError):
            pass


def _attach_modifier(ob, tree, scene, reg: dict) -> tuple[dict, dict]:
    modifier = ob.modifiers.new("GeometryNodes", "NODES")
    modifier.node_group = tree
    mod_ref = resources.adopt_modifier(ob, modifier, scene=scene)
    uid = str(modifier.persistent_uid)
    for key, entry in reg["interfaces"].items():
        if entry.get("in_out") != "INPUT" or entry.get("default") is None:
            continue
        item = _find_bpy_interface_item(tree, entry["bpy_id"])
        if item is None:
            continue
        value = _bpy_value(entry["socket_type"], entry["default"])
        modifier[entry["bpy_id"]] = value
        _set_owner_control(ob, uid, key, entry["default"])
    _tag_instance(ob, tree)
    obj_ref = resources.current_ref(ob, "object", scene=scene)
    receipt = revisions.commit_change(obj_ref, ["modifiers"], scene=scene)
    return mod_ref, receipt


def _adopt_object_assets(ob, scene) -> dict:
    data = getattr(ob, "data", None)
    if data is not None and getattr(data, "id_type", None) == "MESH":
        resources.adopt(data, "mesh", scene=scene)
    return resources.adopt(ob, "object", scene=scene)


def create_private_graph(ob, *, scene=None, name=None) -> GraphHandle:
    """Create a private GeometryNodeTree and NODES modifier for one object."""
    bpy = _bpy()
    scene = _scene(scene)
    obj_ref = _adopt_object_assets(ob, scene)
    tree = bpy.data.node_groups.new(_unique_tree_name(name or f"{ob.name}_GN"), "GeometryNodeTree")
    reg = read_registry(tree)
    ensure_group_nodes(tree, reg)
    write_registry(tree, reg)
    tree_ref = resources.adopt(tree, "node_tree", scene=scene)
    reg["fingerprint"] = tree_fingerprint(tree)
    write_registry(tree, reg)
    mod_ref, _receipt = _attach_modifier(ob, tree, scene, reg)
    return GraphHandle(tree_ref=tree_ref, owner_id=obj_ref["id"], modifier_ref=mod_ref)


def create_shared_graph(objects, *, scene=None, name=None) -> GraphHandle:
    """Explicitly share one new GeometryNodeTree across separate modifier instances."""
    bpy = _bpy()
    scene = _scene(scene)
    if isinstance(objects, (str, bytes)) or not objects:
        raise _fail("invalid_params", "objects must be a non-empty sequence of mesh objects", reason="invalid_objects")
    tree = bpy.data.node_groups.new(_unique_tree_name(name or "GN_Shared"), "GeometryNodeTree")
    reg = read_registry(tree)
    ensure_group_nodes(tree, reg)
    write_registry(tree, reg)
    tree_ref = resources.adopt(tree, "node_tree", scene=scene)
    reg["fingerprint"] = tree_fingerprint(tree)
    write_registry(tree, reg)
    for ob in objects:
        _adopt_object_assets(ob, scene)
        _attach_modifier(ob, tree, scene, reg)
    return GraphHandle(tree_ref=tree_ref)


def attach_object(graph_or_tree, ob, *, scene=None) -> dict:
    """Explicitly attach an existing tree to another object as a new instance."""
    tree, tree_ref, scene = resolve_graph(graph_or_tree, scene=scene)
    for user in users_of_tree(tree, scene):
        if user["object"] is ob:
            raise _fail("invalid_params", "object already has an instance of this graph", reason="already_attached", object_name=ob.name)
    obj_ref = _adopt_object_assets(ob, scene)
    reg = read_registry(tree)
    mod_ref, receipt = _attach_modifier(ob, tree, scene, reg)
    return {"tree_ref": tree_ref, "object_id": obj_ref["id"], "modifier_ref": mod_ref, "receipt": receipt}


def control_bindings(tree) -> dict[str, str]:
    """Map persistent instance storage keys to the current public binding identifiers."""
    return {key: entry.get("binding", key) for key, entry in read_registry(tree)["interfaces"].items()}


def commit_tree_write(tree, changed_fields, *, scene, detached=(), connected=()) -> dict:
    from .interface import advance_bindings

    reg = read_registry(tree)
    advance_bindings(reg, detached, connected)
    reg["fingerprint"] = tree_fingerprint(tree)
    write_registry(tree, reg)
    tree_ref = resources.current_ref(tree, "node_tree", scene=scene)
    return revisions.commit_change(tree_ref, changed_fields, scene=scene)


def add_node(graph_or_tree, bl_idname, *, props=None, scene=None, scope=None) -> dict:
    """Create a real bpy node incrementally and assign a persistent handle."""
    from . import intents

    if not isinstance(bl_idname, str) or not bl_idname:
        raise _fail("invalid_params", "node type must be a non-empty string", reason="invalid_node_type")
    if bl_idname in SYSTEM_NODE_TYPES:
        raise _fail("invalid_params", "group input/output nodes are managed by the graph", reason="system_node", type=bl_idname)
    tree, _ref, scene = resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "add_node", allow_shared=True, scene=scene)
    normalized_props = {}
    if props is not None:
        if not isinstance(props, Mapping):
            raise _fail("invalid_params", "props must be a mapping", reason="invalid_props")
        for key, value in props.items():
            try:
                normalized_props[require_text(key, "prop")] = validate_scalar(key, value)
            except ValidationError as err:
                raise validation_error(err) from None
    try:
        node = tree.nodes.new(bl_idname)
    except Exception as exc:
        raise _fail("invalid_params", f"node type {bl_idname!r} is not creatable", reason="node_not_creatable", type=bl_idname, error=str(exc)) from None
    try:
        for key, value in normalized_props.items():
            if not hasattr(node, key):
                raise _fail("invalid_params", f"node property {key!r} is not declared", reason="unknown_node_property", prop=key)
            setattr(node, key, value)
    except Exception as exc:
        tree.nodes.remove(node)
        if isinstance(exc, resources.ModelingError):
            raise
        raise _fail("invalid_params", f"node property rejected: {exc}", reason="invalid_node_property") from None
    reg = read_registry(tree)
    while True:
        handle = f"n{reg['next_handle']}"
        reg["next_handle"] += 1
        if handle not in reg["handles"] and handle not in reg["retired_handles"]:
            break
    _set_node_handle(node, handle)
    reg["handles"][handle] = node.name
    write_registry(tree, reg)
    receipt = commit_tree_write(tree, ["nodes"], scene=scene)
    return {"handle": handle, "type": node.bl_idname, "name": node.name, "tree_ref": receipt["target"], "receipt": receipt}


def node_sockets(graph_or_tree, handle, *, scene=None) -> dict:
    tree, _ref, _scene_value = resolve_graph(graph_or_tree, scene=scene)
    node = _find_node(tree, handle)
    return {
        "handle": handle,
        "type": node.bl_idname,
        "name": node.name,
        "label": node.label,
        "inputs": [_socket_info(handle, INPUT, index, sock) for index, sock in enumerate(node.inputs)],
        "outputs": [_socket_info(handle, OUTPUT, index, sock) for index, sock in enumerate(node.outputs)],
    }


def _socket_info(node_handle: str, direction: str, index: int, sock) -> dict:
    return {
        "handle": socket_handle(node_handle, direction, sock.identifier),
        "id": sock.identifier,
        "name": sock.name,
        "type": sock.bl_idname,
        "kind": _socket_kind(sock),
        "index": index,
        "enabled": bool(sock.enabled),
        "multi_input": bool(getattr(sock, "is_multi_input", False)),
        "linked": bool(sock.is_linked),
        "default": _socket_default(sock),
    }


def _find_bpy_interface_item(tree, bpy_identifier: str):
    try:
        items = list(tree.interface.items_tree)
    except (AttributeError, TypeError):
        return None
    for item in items:
        if getattr(item, "item_type", "SOCKET") == "SOCKET" and item.identifier == bpy_identifier:
            return item
    return None


def _allocate_interface_key(reg: dict, bpy_id: str) -> str:
    used = set(reg["interfaces"]) | set(reg["retired_interfaces"])
    if bpy_id not in used:
        return bpy_id
    suffix = reg["next_interface_suffix"]
    while True:
        candidate = f"{bpy_id}#{suffix}"
        suffix += 1
        if candidate not in used:
            reg["next_interface_suffix"] = suffix
            return candidate


def _default_interface_value(socket_type: str, default_value: Any, min_value: Any, max_value: Any) -> tuple[Any, Any, Any]:
    spec = spec_for_socket_type(socket_type)
    if spec is None:
        if default_value is not None or min_value is not None or max_value is not None:
            raise _fail("invalid_params", f"socket type {socket_type} does not accept default or range values", reason="invalid_default")
        return None, None, None
    low = high = None
    base = spec_for_socket_type(socket_type)
    if min_value is not None:
        try:
            low = validate_value("min_value", min_value, base)
        except ValidationError as err:
            raise validation_error(err) from None
    if max_value is not None:
        try:
            high = validate_value("max_value", max_value, base)
        except ValidationError as err:
            raise validation_error(err) from None
    if low is not None and high is not None and low > high:
        raise _fail("invalid_range", "max_value must be >= min_value", reason="invalid_range", input="max_value", value=max_value, domain={"minimum": low})
    ranged = spec_for_socket_type(socket_type, minimum=low, maximum=high)
    if default_value is None:
        defaults = {"float": 0.0, "int": 0, "vector": (0.0, 0.0, 0.0), "bool": False, "string": ""}
        default_value = defaults.get(spec.kind, None)
    try:
        normalized = validate_value("default_value", default_value, ranged)
    except ValidationError as err:
        raise validation_error(err) from None
    return _jsonable(normalized), low, high


def _validate_interface_request(name, in_out, socket_type, description) -> tuple[str, str]:
    try:
        item_name = require_text(name, "name")
        item_description = require_text(description, "description", allow_empty=True)
    except ValidationError as err:
        raise validation_error(err) from None
    if in_out not in ("INPUT", "OUTPUT"):
        raise _fail("invalid_params", "in_out must be INPUT or OUTPUT", reason="invalid_direction", value=in_out, domain=["INPUT", "OUTPUT"])
    if socket_type not in SOCKET_TYPES:
        raise _fail("invalid_params", f"socket type {socket_type!r} is not supported", reason="invalid_socket_type", value=socket_type, domain=list(SOCKET_TYPES))
    return item_name, item_description


def _apply_interface_attributes(item, socket_type, normalized_default, low, high, description) -> None:
    if normalized_default is not None:
        try:
            item.default_value = _bpy_value(socket_type, normalized_default)
        except (AttributeError, TypeError, ValueError):
            pass
    for attribute, value in (("min_value", low), ("max_value", high)):
        if value is not None and hasattr(item, attribute):
            try:
                setattr(item, attribute, value)
            except (AttributeError, TypeError, ValueError):
                pass
    if hasattr(item, "description"):
        try:
            item.description = description
        except (AttributeError, TypeError):
            pass


def _seed_interface_controls(tree, scene, bpy_id, key, socket_type, normalized_default) -> list[dict]:
    seeded = []
    if normalized_default is None:
        return seeded
    for user in users_of_tree(tree, scene):
        user["modifier"][bpy_id] = _bpy_value(socket_type, normalized_default)
        _set_owner_control(user["object"], user["modifier_uid"], key, normalized_default)
        _tag_instance(user["object"], tree)
        if user["modifier_ref"] is not None:
            receipt = revisions.commit_change(user["modifier_ref"], ["gn_input:" + key], scene=scene)
            seeded.append({"object_id": user["object_id"], "modifier_ref": receipt["target"], "value": normalized_default})
    return seeded


def add_interface_item(
    graph_or_tree,
    *,
    name,
    in_out="INPUT",
    socket_type="NodeSocketFloat",
    default_value=None,
    min_value=None,
    max_value=None,
    description="",
    scene=None,
    scope=None,
) -> dict:
    """Expose an interface item and seed explicit initial values on existing instances."""
    from . import intents

    item_name, item_description = _validate_interface_request(name, in_out, socket_type, description)
    normalized_default, low, high = _default_interface_value(socket_type, default_value, min_value, max_value)
    tree, _ref, scene = resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "add_interface_item", allow_shared=True, scene=scene)
    reg = read_registry(tree)
    ensure_group_nodes(tree, reg)
    item = tree.interface.new_socket(name=item_name, in_out=in_out, socket_type=socket_type)
    bpy_id = item.identifier
    key = _allocate_interface_key(reg, bpy_id)
    _apply_interface_attributes(item, socket_type, normalized_default, low, high, item_description)
    reg["interfaces"][key] = {
        "key": key,
        "bpy_id": bpy_id,
        "name": item_name,
        "socket_type": socket_type,
        "in_out": in_out,
        "default": normalized_default,
        "min": _jsonable(low),
        "max": _jsonable(high),
        "description": item_description,
    }
    ensure_group_nodes(tree, reg)
    write_registry(tree, reg)
    seeded = _seed_interface_controls(tree, scene, bpy_id, key, socket_type, normalized_default) if in_out == "INPUT" else []
    receipt = commit_tree_write(tree, ["interface"], scene=scene)
    return {
        "identifier": key,
        "bpy_identifier": bpy_id,
        "name": item_name,
        "socket_type": socket_type,
        "in_out": in_out,
        "default_value": normalized_default,
        "min_value": _jsonable(low),
        "max_value": _jsonable(high),
        "description": item_description,
        "tree_ref": receipt["target"],
        "receipt": receipt,
        "seeded": seeded,
    }


def interface_items(graph_or_tree, *, scene=None) -> list[dict]:
    tree, _ref, _scene_value = resolve_graph(graph_or_tree, scene=scene)
    reg = read_registry(tree)
    return [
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
        for entry in reg["interfaces"].values()
    ]


def _require_interface_entry(reg: dict, identifier: Any) -> dict:
    if not isinstance(identifier, str) or not identifier:
        raise _fail("invalid_params", "interface identifier must be a non-empty string", reason="invalid_identifier", identifier=identifier)
    if identifier in reg["retired_interfaces"]:
        raise _fail("modeling_resource_missing", f"interface identifier {identifier!r} is retired", reason="stale_identifier", identifier=identifier)
    entry = reg["interfaces"].get(identifier)
    if entry is None:
        raise _fail("modeling_resource_missing", f"interface identifier {identifier!r} not found", reason="unknown_identifier", identifier=identifier)
    return entry


def rename_interface_item(graph_or_tree, identifier, new_name, *, scene=None, scope=None) -> dict:
    from . import intents

    try:
        item_name = require_text(new_name, "name")
    except ValidationError as err:
        raise validation_error(err) from None
    tree, _ref, scene = resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "rename_interface_item", allow_shared=True, scene=scene)
    reg = read_registry(tree)
    entry = _require_interface_entry(reg, identifier)
    item = _find_bpy_interface_item(tree, entry["bpy_id"])
    if item is None:
        raise _fail("modeling_resource_missing", "interface item is missing in the tree", reason="missing_interface_item", identifier=identifier)
    item.name = item_name
    entry["name"] = item_name
    write_registry(tree, reg)
    receipt = commit_tree_write(tree, ["interface"], scene=scene)
    return {"identifier": identifier, "name": item_name, "tree_ref": receipt["target"], "receipt": receipt}


def remove_interface_item(graph_or_tree, identifier, *, scene=None, scope=None) -> dict:
    from . import intents

    tree, _ref, scene = resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "remove_interface_item", allow_shared=True, scene=scene)
    reg = read_registry(tree)
    entry = _require_interface_entry(reg, identifier)
    item = _find_bpy_interface_item(tree, entry["bpy_id"])
    if item is not None:
        tree.interface.remove(item)
    del reg["interfaces"][identifier]
    if identifier not in reg["retired_interfaces"]:
        reg["retired_interfaces"].append(identifier)
    write_registry(tree, reg)
    affected = []
    for user in users_of_tree(tree, scene):
        modifier = user["modifier"]
        try:
            del modifier[entry["bpy_id"]]
        except (KeyError, TypeError):
            pass
        _delete_owner_control(user["object"], user["modifier_uid"], identifier)
        if user["modifier_ref"] is not None:
            receipt = revisions.commit_change(user["modifier_ref"], ["gn_input:" + identifier], scene=scene)
            affected.append({"object_id": user["object_id"], "modifier_ref": receipt["target"]})
    receipt = commit_tree_write(tree, ["interface"], scene=scene)
    return {"removed": identifier, "bpy_identifier": entry["bpy_id"], "affected": affected, "tree_ref": receipt["target"], "receipt": receipt}


def connect(graph_or_tree, from_handle, to_handle, *, scene=None, scope=None) -> dict:
    from . import edit_links, intents

    from_node_handle, from_direction, from_socket_id = _split_socket_handle(from_handle)
    to_node_handle, to_direction, to_socket_id = _split_socket_handle(to_handle)
    if from_direction != OUTPUT or to_direction != INPUT:
        raise _fail("invalid_params", "links must go from an output socket to an input socket", reason="invalid_direction", source=from_handle, target=to_handle)
    tree, _ref, scene = resolve_graph(graph_or_tree, scene=scene)
    source_node = _find_node(tree, from_node_handle)
    target_node = _find_node(tree, to_node_handle)
    source = _find_socket(source_node, OUTPUT, from_socket_id)
    target = _find_socket(target_node, INPUT, to_socket_id)
    if not _socket_kinds_compatible(source, target):
        raise _fail("invalid_params", f"socket types are incompatible: {_socket_kind(source)} -> {_socket_kind(target)}", reason="incompatible_socket_type", source_type=_socket_kind(source), target_type=_socket_kind(target))
    if target.is_linked:
        raise _fail("invalid_params", "target input socket is already linked", reason="input_occupied", target=to_handle)
    edit_links.validate_link_source(tree, source_node, from_socket_id, target_node, target, scene)
    intents.check_write_intent(graph_or_tree, "connect", allow_shared=True, scene=scene)
    link = tree.links.new(source, target)
    connected = [from_socket_id] if source_node.bl_idname == "NodeGroupInput" else []
    receipt = commit_tree_write(tree, ["links"], scene=scene, connected=connected)
    return {"from": from_handle, "to": to_handle, "link": [link.from_socket.identifier, link.to_socket.identifier], "tree_ref": receipt["target"], "receipt": receipt}


def disconnect(graph_or_tree, from_handle, to_handle, *, scene=None, scope=None) -> dict:
    from . import intents

    from_node_handle, from_direction, from_socket_id = _split_socket_handle(from_handle)
    to_node_handle, to_direction, to_socket_id = _split_socket_handle(to_handle)
    if from_direction != OUTPUT or to_direction != INPUT:
        raise _fail("invalid_params", "links connect an output socket to an input socket", reason="invalid_direction", source=from_handle, target=to_handle)
    tree, _ref, scene = resolve_graph(graph_or_tree, scene=scene)
    intents.check_write_intent(graph_or_tree, "disconnect", allow_shared=True, scene=scene)
    source_node = _find_node(tree, from_node_handle)
    target_node = _find_node(tree, to_node_handle)
    match = None
    for link in tree.links:
        if link.from_node == source_node and link.to_node == target_node and link.from_socket.identifier == from_socket_id and link.to_socket.identifier == to_socket_id:
            match = link
            break
    if match is None:
        raise _fail("invalid_params", "link does not exist", reason="link_not_found", source=from_handle, target=to_handle)
    tree.links.remove(match)
    detached = [from_socket_id] if source_node.bl_idname == "NodeGroupInput" else []
    receipt = commit_tree_write(tree, ["links"], scene=scene, detached=detached)
    return {"from": from_handle, "to": to_handle, "tree_ref": receipt["target"], "receipt": receipt}


def set_instance_control(graph_or_tree, ob, identifier, value, *, scene=None, scope=None) -> dict:
    tree, tree_ref, scene = resolve_graph(graph_or_tree, scene=scene)
    reg = read_registry(tree)
    entry = _require_interface_entry(reg, identifier)
    spec = spec_for_socket_type(entry["socket_type"], minimum=entry.get("min"), maximum=entry.get("max"))
    if spec is None:
        raise _fail("invalid_params", f"socket type {entry['socket_type']} does not accept a control value", reason="invalid_control_type", identifier=identifier)
    try:
        normalized = validate_value(entry["name"], value, spec)
    except ValidationError as err:
        raise validation_error(err) from None
    stored = _jsonable(normalized)
    user = next((item for item in users_of_tree(tree, scene) if item["object"] is ob), None)
    if user is None:
        raise _fail("modeling_resource_missing", "object has no modifier instance of this graph", reason="missing_instance", object_name=getattr(ob, "name", ""), tree_id=tree_ref["id"])
    modifier = user["modifier"]
    modifier[entry["bpy_id"]] = _bpy_value(entry["socket_type"], normalized)
    _set_owner_control(ob, user["modifier_uid"], identifier, stored)
    _tag_instance(ob, tree)
    receipt = revisions.commit_change(user["modifier_ref"], ["gn_input:" + identifier], scene=scene)
    return {"identifier": identifier, "value": stored, "object_id": user["object_id"], "modifier_ref": receipt["target"], "tree_ref": tree_ref, "receipt": receipt}


def instance_controls(graph_or_tree, ob, *, scene=None) -> dict:
    tree, _ref, scene = resolve_graph(graph_or_tree, scene=scene)
    reg = read_registry(tree)
    user = next((item for item in users_of_tree(tree, scene) if item["object"] is ob), None)
    if user is None:
        return {}
    return {key: value for key, value in user["controls"].items() if key in reg["interfaces"]}


def observe_object(ob, view="evaluated", *, scene=None) -> dict:
    scene = _scene(scene)
    ref = _adopt_object_assets(ob, scene)
    return observe_module.observe(ref, view, scene=scene)


def inspect_graph(graph_or_tree, *, scene=None) -> dict:
    tree, tree_ref, scene = resolve_graph(graph_or_tree, scene=scene)
    reg = read_registry(tree)
    users = users_of_tree(tree, scene)
    return {
        "tree_ref": tree_ref,
        "tree_id": tree_ref["id"],
        "tree_name": tree.name,
        "revision": tree_ref["revision"],
        "fingerprint": reg.get("fingerprint"),
        "state": tree_state(tree),
        "users": [_public_user(user) for user in users],
        "interfaces": interface_items(graph_or_tree, scene=scene),
        "controls": {user["object_id"]: dict(user["controls"]) for user in users if user["object_id"] is not None},
    }
