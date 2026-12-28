# -*- coding: utf-8 -*-
"""Geometry nodes checkpoint snapshots, restores and created-resource cleanup.

Graph state (node tree interfaces, registry custom properties, node handles, socket
defaults, per-instance GN controls and modifier custom properties) is captured and
restored by these helpers. They are invoked by modeling.checkpoint and resolve it
lazily so importing checkpoint never creates an import cycle or imports bpy.
"""
import json

from .. import resources

_CONTROLS_KEY = "dsh_modeling_gn_controls"


def _checkpoint():
    from .. import checkpoint
    return checkpoint


def restore_custom_props_exact(block, props):
    """Restore custom properties exactly, removing keys created after the checkpoint."""
    checkpoint = _checkpoint()
    wanted = props if isinstance(props, dict) else {}
    try:
        existing = [str(key) for key in block.keys()]
    except (AttributeError, TypeError):
        existing = []
    for key in existing:
        if key in checkpoint._INTERNAL_PROPS or key in wanted:
            continue
        try:
            del block[key]
        except (KeyError, TypeError, AttributeError):
            continue
    checkpoint._restore_custom_props(block, wanted)


def remap_uid_custom_prop(block, key, uid_map):
    """Remap modifier-persistent-uid keyed JSON controls after modifier restoration."""
    if not isinstance(uid_map, dict) or not uid_map:
        return
    raw = block.get(key)
    if not isinstance(raw, str) or not raw:
        return
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return
    if not isinstance(data, dict):
        return
    remapped = {}
    changed = False
    for item_key, value in data.items():
        new_key = uid_map.get(str(item_key), item_key)
        if new_key != item_key:
            changed = True
        remapped[new_key] = value
    if changed:
        block[key] = json.dumps(remapped, sort_keys=True, separators=(",", ":"), default=str)


def interface_value(value, scene):
    checkpoint = _checkpoint()
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return checkpoint._finite(value)
    if hasattr(value, "id_type"):
        return checkpoint._pointer_ref(value, scene)
    try:
        return [checkpoint._finite(item) if isinstance(item, float) else item for item in value]
    except (TypeError, resources.ModelingError):
        return None


def interface_snapshot(tree, scene):
    interface = getattr(tree, "interface", None)
    if interface is None:
        return []
    items = []
    for item in list(getattr(interface, "items_tree", []) or []):
        item_type = getattr(item, "item_type", "SOCKET")
        entry = {
            "item_type": item_type,
            "name": getattr(item, "name", ""),
            "description": getattr(item, "description", ""),
        }
        if item_type == "SOCKET":
            entry["identifier"] = getattr(item, "identifier", "")
            entry["in_out"] = getattr(item, "in_out", "INPUT")
            entry["socket_type"] = getattr(item, "socket_type", "")
            for key in ("default_value", "min_value", "max_value"):
                entry[key] = interface_value(getattr(item, key, None), scene)
        else:
            entry["default_closed"] = bool(getattr(item, "default_closed", False))
        items.append(entry)
    return items


def node_tree_snapshot(tree, scene):
    checkpoint = _checkpoint()
    skip = ("name", "label", "location", "width", "height", "select", "dimensions", "type", "show_options", "show_preview", "hide", "mute", "parent", "color", "use_custom_color")

    def socket_serial(socket):
        value = getattr(socket, "default_value", None)
        if isinstance(value, float):
            serial = checkpoint._finite(value)
        elif isinstance(value, (bool, int, str)) or value is None:
            serial = value
        elif hasattr(value, "id_type"):
            serial = checkpoint._pointer_ref(value, scene)
        else:
            try:
                serial = [checkpoint._finite(item) for item in value]
            except (TypeError, resources.ModelingError):
                serial = None
        return {"identifier": getattr(socket, "identifier", getattr(socket, "name", "")), "name": getattr(socket, "name", ""), "value": serial}

    nodes = []
    for node in getattr(tree, "nodes", []):
        inputs = [socket_serial(socket) for socket in getattr(node, "inputs", [])]
        outputs = [socket_serial(socket) for socket in getattr(node, "outputs", [])]
        nodes.append({"name": node.name, "bl_idname": node.bl_idname, "label": getattr(node, "label", ""), "location": list(getattr(node, "location", (0.0, 0.0))), "width": float(getattr(node, "width", 140.0)), "hide": bool(getattr(node, "hide", False)), "mute": bool(getattr(node, "mute", False)), "props": checkpoint._simple_props(node, skip=skip), "inputs": inputs, "outputs": outputs, "custom": checkpoint._custom_props(node)})
    links = [{"from_node": link.from_node.name, "from_socket": getattr(link.from_socket, "identifier", link.from_socket.name), "to_node": link.to_node.name, "to_socket": getattr(link.to_socket, "identifier", link.to_socket.name)} for link in getattr(tree, "links", [])]
    return {"name": tree.name, "props": checkpoint._simple_props(tree, skip=("name",)), "nodes": nodes, "links": links, "interface": interface_snapshot(tree, scene), "custom": checkpoint._custom_props(tree)}


def normalized_object_custom(snapshot):
    custom = snapshot.get("custom")
    custom = dict(custom) if isinstance(custom, dict) else {}
    raw = custom.get(_CONTROLS_KEY)
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            data = None
        if isinstance(data, dict):
            mapping = {}
            for item in snapshot.get("modifiers", []):
                reference = item.get("resource_ref") if isinstance(item, dict) else None
                if isinstance(reference, dict) and isinstance(reference.get("id"), str):
                    mapping[str(item.get("uid_key"))] = reference["id"]
            normalized = {mapping.get(str(key), key): value for key, value in data.items()}
            custom[_CONTROLS_KEY] = json.dumps(normalized, sort_keys=True, separators=(",", ":"), default=str)
    return custom


def restore_object_custom(block, state, uid_map):
    """Restore exact object custom properties and remap GN control keys."""
    restore_custom_props_exact(block, state.get("custom"))
    remap_uid_custom_prop(block, _CONTROLS_KEY, uid_map)


def restore_interface_item(item, entry, scene):
    checkpoint = _checkpoint()
    item_type = entry.get("item_type", "SOCKET")
    if item_type == "SOCKET":
        name = entry.get("name")
        if isinstance(name, str) and getattr(item, "name", None) != name:
            try:
                item.name = name
            except (AttributeError, TypeError, ValueError):
                pass
        if hasattr(item, "description"):
            try:
                item.description = entry.get("description", "")
            except (AttributeError, TypeError, ValueError):
                pass
        for key in ("default_value", "min_value", "max_value"):
            if key not in entry or entry[key] is None:
                continue
            if not hasattr(item, key):
                continue
            value = entry[key]
            if isinstance(value, dict) and value.get("managed"):
                value = checkpoint._resolve_pointer(value, scene)
                if value is None:
                    continue
            try:
                setattr(item, key, value)
            except (AttributeError, TypeError, ValueError):
                pass
        return
    for key in ("name", "description", "default_closed"):
        if key not in entry:
            continue
        try:
            setattr(item, key, entry[key])
        except (AttributeError, TypeError, ValueError):
            pass


def restore_interface_items(tree, snapshot, scene):
    interface = getattr(tree, "interface", None)
    wanted = list(snapshot or [])
    if interface is None:
        if wanted:
            raise resources.ModelingError("modeling_recovery_required", "node tree interface is unavailable")
        return
    wanted_sockets = {
        entry.get("identifier") for entry in wanted if entry.get("item_type", "SOCKET") == "SOCKET" and entry.get("identifier")
    }
    wanted_panels = {entry.get("name") for entry in wanted if entry.get("item_type") == "PANEL"}
    for item in reversed(list(interface.items_tree)):
        item_type = getattr(item, "item_type", "SOCKET")
        if item_type == "SOCKET":
            if getattr(item, "identifier", "") not in wanted_sockets:
                interface.remove(item)
        elif getattr(item, "name", "") not in wanted_panels:
            interface.remove(item)
    for entry in wanted:
        item_type = entry.get("item_type", "SOCKET")
        current = list(interface.items_tree)
        if item_type == "SOCKET":
            match = next(
                (item for item in current if getattr(item, "item_type", "SOCKET") == "SOCKET" and getattr(item, "identifier", "") == entry.get("identifier")),
                None,
            )
            if match is None:
                try:
                    match = interface.new_socket(
                        name=entry.get("name", ""),
                        in_out=entry.get("in_out", "INPUT"),
                        socket_type=entry.get("socket_type", "NodeSocketFloat"),
                    )
                except (AttributeError, TypeError, ValueError) as error:
                    raise resources.ModelingError(
                        "modeling_recovery_required",
                        "node tree interface item cannot be restored",
                        {"name": entry.get("name"), "cause": type(error).__name__},
                    ) from error
        else:
            match = next(
                (item for item in current if getattr(item, "item_type", "SOCKET") == "PANEL" and getattr(item, "name", "") == entry.get("name", "")),
                None,
            )
            if match is None:
                try:
                    match = interface.new_panel(entry.get("name", ""))
                except (AttributeError, TypeError, ValueError) as error:
                    raise resources.ModelingError(
                        "modeling_recovery_required",
                        "node tree interface panel cannot be restored",
                        {"name": entry.get("name"), "cause": type(error).__name__},
                    ) from error
        restore_interface_item(match, entry, scene)


def restore_node_tree_block(tree, state, scene):
    checkpoint = _checkpoint()
    tree.name = state["name"]
    checkpoint._set_props(tree, state.get("props", {}))
    tree.nodes.clear()
    for node_state in state.get("nodes", []):
        node = tree.nodes.new(node_state["bl_idname"])
        node.name = node_state["name"]
        node.label = node_state.get("label", "")
        node.location = node_state.get("location", (0.0, 0.0))
        node.width = node_state.get("width", 140.0)
        node.hide = node_state.get("hide", False)
        node.mute = node_state.get("mute", False)
        checkpoint._set_props(node, node_state.get("props", {}))
        for field_name, sockets in (("inputs", node.inputs), ("outputs", node.outputs)):
            for socket_state in node_state.get(field_name, []):
                socket = next(
                    (item for item in sockets if getattr(item, "identifier", None) == socket_state["identifier"] or item.name == socket_state["name"]),
                    None,
                )
                value = socket_state.get("value")
                if isinstance(value, dict) and value.get("managed"):
                    value = checkpoint._resolve_pointer(value, scene)
                if socket is not None and value is not None:
                    checkpoint._set_props(socket, {"default_value": value})
        restore_custom_props_exact(node, node_state.get("custom"))
    for link_state in state.get("links", []):
        from_node = tree.nodes.get(link_state["from_node"])
        to_node = tree.nodes.get(link_state["to_node"])
        if from_node is None or to_node is None:
            continue
        from_socket = next((item for item in from_node.outputs if getattr(item, "identifier", None) == link_state["from_socket"]), None)
        to_socket = next((item for item in to_node.inputs if getattr(item, "identifier", None) == link_state["to_socket"]), None)
        if from_socket is not None and to_socket is not None:
            tree.links.new(from_socket, to_socket)
    restore_interface_items(tree, state.get("interface"), scene)
    restore_custom_props_exact(tree, state.get("custom"))


def cleanup_created_resources(record, scene):
    """Remove live resources created during a failed transaction after pre-state restore."""
    pre_live = set(record.get("pre_live_ids") or [])
    if not pre_live:
        return []
    index = resources._load_index(scene)
    entry_ids = set(record.get("order") or [])
    removed = []
    bpy = _checkpoint()._bpy()
    for resource_id in sorted(index.live_ids()):
        if resource_id in pre_live or resource_id in entry_ids:
            continue
        entry = index.entry(resource_id)
        if not isinstance(entry, dict):
            continue
        kind = entry.get("kind")
        try:
            if kind == "modifier":
                owner = resources._find_block_by_id(scene, "object", entry.get("owner_id", ""))
                if owner is not None:
                    mapping = resources._read_modifier_map(owner)
                    key = next((item_key for item_key, item in mapping.items() if item.get("id") == resource_id), None)
                    if key is not None:
                        modifier = next((m for m in owner.modifiers if str(getattr(m, "persistent_uid", None)) == key), None)
                        if modifier is not None:
                            owner.modifiers.remove(modifier)
                        mapping.pop(key, None)
                        resources._write_modifier_map(owner, mapping)
            elif kind in resources._COLLECTIONS:
                block = resources._find_block_by_id(scene, kind, resource_id)
                if block is not None:
                    getattr(bpy.data, resources._COLLECTIONS[kind]).remove(block)
            elif kind == "object":
                block = resources._find_block_by_id(scene, "object", resource_id)
                if block is not None:
                    bpy.data.objects.remove(block, do_unlink=True)
            index.tombstone(resource_id, reason="compensation_cleanup")
            resources._session_forget(scene, resource_id)
            removed.append(resource_id)
        except Exception:
            continue
    if removed:
        resources._save_index(scene, index)
    return removed
