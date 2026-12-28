# -*- coding: utf-8 -*-
"""Modeling dependency graph and observation staleness over committed revisions.

Edges come from real evaluation inputs: object data and materials, modifier entries,
modifier RNA references (boolean cutters, geometry-node trees), and node-graph
references (node properties and ID-valued input sockets). Observations record the
root plus every reachable dependency revision; any revision/generation change,
addition, removal or missing dependency makes the old vector stale. Importing this
module does not import bpy.
"""

import json

from . import resources

ID_KIND_MAP = {
    "OBJECT": "object",
    "MESH": "mesh",
    "MATERIAL": "material",
    "NODETREE": "node_tree",
}
POINTER_KIND_MAP = {
    "Object": "object",
    "Mesh": "mesh",
    "Material": "material",
    "NodeTree": "node_tree",
}
MAX_DEPTH = 16


def staleness(recorded, current):
    """Compare two dependency revision vectors and report every stale condition."""
    recorded = recorded if isinstance(recorded, dict) else {}
    current = current if isinstance(current, dict) else {}
    changed = []
    added = []
    removed = []
    missing = []
    for resource_id in sorted(set(recorded) | set(current)):
        old = recorded.get(resource_id)
        new = current.get(resource_id)
        if old is None:
            added.append(resource_id)
            continue
        if new is None:
            removed.append(resource_id)
            continue
        old_status = old.get("status", "live") if isinstance(old, dict) else "live"
        new_status = new.get("status", "live") if isinstance(new, dict) else "live"
        if new_status != "live":
            missing.append(resource_id)
            continue
        if old_status != "live":
            changed.append(resource_id)
            continue
        if (
            old.get("kind") != new.get("kind")
            or old.get("generation") != new.get("generation")
            or old.get("revision") != new.get("revision")
        ):
            changed.append(resource_id)
    return {
        "stale": bool(changed or added or removed or missing),
        "changed": changed,
        "added": added,
        "removed": removed,
        "missing": missing,
    }


def _get_pointer(struct, identifier):
    try:
        return getattr(struct, identifier, None)
    except (AttributeError, ReferenceError, TypeError):
        return None


def _socket_default(socket):
    try:
        return socket.default_value
    except (AttributeError, ReferenceError, TypeError):
        return None


def _dep_info(scene, block, expected_kind, index):
    if block is None:
        return None
    record = resources._read_namespace(block)
    if record is None or record["kind"] != expected_kind:
        return None
    entry = index.entry(record["id"])
    if entry is None:
        return None
    ref = resources.make_ref(record["id"], record["kind"], record["revision"], record["generation"])
    name = getattr(block, "name", "")
    if entry["status"] != "live":
        return {"ref": ref, "status": "deleted", "revision": None, "block": block, "name": name, "owner": None}
    if entry["kind"] != expected_kind or entry["generation"] != record["generation"]:
        return {"ref": ref, "status": "missing", "revision": None, "block": block, "name": name, "owner": None}
    if expected_kind == "object":
        live_block = resources._find_block_by_id(scene, "object", record["id"])
        if live_block is None or live_block.as_pointer() != block.as_pointer():
            return {"ref": ref, "status": "missing", "revision": None, "block": block, "name": name, "owner": None}
    return {"ref": ref, "status": "live", "revision": record["revision"], "block": block, "name": name, "owner": None}


def _modifier_info(scene, owner, modifier, index):
    if owner is None or modifier is None:
        return None
    if resources._read_namespace(owner) is None:
        return None
    mapping = resources._read_modifier_map(owner)
    key = str(getattr(modifier, "persistent_uid", None))
    record = mapping.get(key)
    if record is None:
        return None
    entry = index.entry(record["id"])
    if entry is None:
        return None
    ref = resources.make_ref(record["id"], "modifier", record["revision"], record["generation"])
    name = getattr(modifier, "name", "")
    if entry["status"] != "live":
        return {"ref": ref, "status": "deleted", "revision": None, "block": modifier, "name": name, "owner": owner}
    if entry["generation"] != record["generation"]:
        return {"ref": ref, "status": "missing", "revision": None, "block": modifier, "name": name, "owner": owner}
    return {"ref": ref, "status": "live", "revision": record["revision"], "block": modifier, "name": name, "owner": owner}


def _iter_collection(value):
    if value is None:
        return []
    try:
        return list(value)
    except TypeError:
        return []


def _outgoing(scene, block, kind, owner, index):
    outgoing = []
    if kind == "object":
        data = _get_pointer(block, "data")
        if data is not None:
            data_kind = ID_KIND_MAP.get(getattr(data, "id_type", ""))
            if data_kind is not None:
                outgoing.append((data, data_kind, None, "data", {}))
            for material in _iter_collection(_get_pointer(data, "materials")):
                if material is not None:
                    outgoing.append((material, "material", None, "material", {"owner": "data"}))
        for slot in _iter_collection(_get_pointer(block, "material_slots")):
            material = _get_pointer(slot, "material")
            if material is not None:
                outgoing.append((material, "material", None, "material", {"owner": "object"}))
        for modifier in _iter_collection(_get_pointer(block, "modifiers")):
            outgoing.append(
                (
                    modifier,
                    "modifier",
                    block,
                    "modifier",
                    {
                        "persistent_uid": _get_pointer(modifier, "persistent_uid"),
                        "name": getattr(modifier, "name", ""),
                        "type": getattr(modifier, "type", ""),
                    },
                )
            )
        return outgoing
    if kind == "modifier":
        if owner is None:
            return outgoing
        for prop in block.bl_rna.properties:
            if prop.type != "POINTER" or prop.fixed_type is None:
                continue
            dep_kind = POINTER_KIND_MAP.get(prop.fixed_type.identifier)
            if dep_kind is None:
                continue
            value = _get_pointer(block, prop.identifier)
            if value is None:
                continue
            outgoing.append(
                (
                    value,
                    dep_kind,
                    None,
                    "modifier_reference",
                    {"modifier_name": getattr(block, "name", ""), "property": prop.identifier},
                )
            )
        return outgoing
    if kind == "mesh":
        for material in _iter_collection(_get_pointer(block, "materials")):
            if material is not None:
                outgoing.append((material, "material", None, "material", {"owner": "mesh"}))
        return outgoing
    if kind == "node_tree":
        for node in _iter_collection(_get_pointer(block, "nodes")):
            for prop in node.bl_rna.properties:
                if prop.type != "POINTER" or prop.fixed_type is None:
                    continue
                dep_kind = POINTER_KIND_MAP.get(prop.fixed_type.identifier)
                if dep_kind is None:
                    continue
                value = _get_pointer(node, prop.identifier)
                if value is None:
                    continue
                outgoing.append(
                    (
                        value,
                        dep_kind,
                        None,
                        "node_tree_reference",
                        {"node": getattr(node, "name", ""), "node_type": node.bl_idname, "property": prop.identifier},
                    )
                )
            for socket in _iter_collection(_get_pointer(node, "inputs")):
                value = _socket_default(socket)
                if value is None:
                    continue
                dep_kind = ID_KIND_MAP.get(getattr(value, "id_type", None))
                if dep_kind is None:
                    continue
                outgoing.append(
                    (
                        value,
                        dep_kind,
                        None,
                        "node_tree_reference",
                        {"node": getattr(node, "name", ""), "node_type": node.bl_idname, "socket": getattr(socket, "name", "")},
                    )
                )
        return outgoing
    return outgoing


def dependency_snapshot(ref, *, scene=None, recursive=True, max_depth=MAX_DEPTH):
    """Return the root ref, dependency revision vector, edges and unmanaged references."""
    scene = resources._scene(scene)
    resolved = resources.resolve(ref, scene=scene, check_revision=False)
    index = resources._load_index(scene)
    root_ref = dict(resolved.ref)
    vector = {
        root_ref["id"]: {
            "kind": root_ref["kind"],
            "generation": root_ref["generation"],
            "revision": root_ref["revision"],
            "status": "live",
            "name": getattr(resolved.block, "name", ""),
        }
    }
    edges = []
    unmanaged = []
    seen_edges = set()
    visited = {root_ref["id"]}
    queue = [(root_ref, resolved.block, root_ref["kind"], resolved.owner, 0)]
    while queue:
        node_ref, block, kind, owner, depth = queue.pop(0)
        if depth >= max_depth:
            continue
        for dep_block, dep_kind, dep_owner, relation, via in _outgoing(scene, block, kind, owner, index):
            if dep_kind == "modifier":
                info = _modifier_info(scene, dep_owner, dep_block, index)
            else:
                info = _dep_info(scene, dep_block, dep_kind, index)
            if info is None:
                unmanaged.append(
                    {
                        "from": dict(node_ref),
                        "kind": dep_kind,
                        "name": getattr(dep_block, "name", ""),
                        "relation": relation,
                        "via": dict(via),
                    }
                )
                continue
            dep_ref = dict(info["ref"])
            edge_key = (node_ref["id"], dep_ref["id"], relation, json.dumps(via, sort_keys=True, default=str))
            if edge_key not in seen_edges:
                seen_edges.add(edge_key)
                edges.append({"from": dict(node_ref), "to": dep_ref, "relation": relation, "via": dict(via)})
            if dep_ref["id"] not in vector:
                vector[dep_ref["id"]] = {
                    "kind": dep_ref["kind"],
                    "generation": dep_ref["generation"],
                    "revision": info["revision"],
                    "status": info["status"],
                    "name": info.get("name", ""),
                }
            elif info["status"] != "live":
                vector[dep_ref["id"]]["status"] = info["status"]
                vector[dep_ref["id"]]["revision"] = None
            if recursive and info["status"] == "live" and dep_ref["id"] not in visited:
                visited.add(dep_ref["id"])
                queue.append((dep_ref, info["block"], dep_ref["kind"], info.get("owner"), depth + 1))
    return {"root": root_ref, "vector": vector, "edges": edges, "unmanaged": unmanaged}


def dependency_vector(ref, *, scene=None, recursive=True, max_depth=MAX_DEPTH):
    """Return the root plus every reachable dependency with its current committed revision."""
    return dependency_snapshot(ref, scene=scene, recursive=recursive, max_depth=max_depth)["vector"]


def dependency_edges(ref, *, scene=None, recursive=True, max_depth=MAX_DEPTH):
    """Return the real dependency edges reachable from a resource reference."""
    return dependency_snapshot(ref, scene=scene, recursive=recursive, max_depth=max_depth)["edges"]


def dependents_of(ref, *, scene=None, recursive=True, max_depth=MAX_DEPTH):
    """Return live resources whose dependency closure currently contains the target resource."""
    scene = resources._scene(scene)
    target = resources.resolve(ref, scene=scene, check_revision=False)
    target_id = target.ref["id"]
    index = resources._load_index(scene)
    dependents = []
    for resource_id in index.live_ids():
        if resource_id == target_id:
            continue
        entry = index.entry(resource_id)
        probe = resources.make_ref(resource_id, entry["kind"], 1, entry["generation"])
        try:
            current = resources.resolve(probe, scene=scene, check_revision=False).ref
        except resources.ModelingError:
            continue
        vector = dependency_vector(current, scene=scene, recursive=recursive, max_depth=max_depth)
        if target_id in vector:
            dependents.append(dict(current))
    return dependents
