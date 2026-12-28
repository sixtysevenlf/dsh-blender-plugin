# -*- coding: utf-8 -*-
"""Actor/task scoped checkpoints, exact compensation and explicit identity rebind.
Checkpoints cover only declared resources and their owned modifier stacks; they never
snapshot the whole scene. Mesh backups use the 4.4 internal checkpoint API and strip the
managed identity namespace so backup data-blocks cannot collide with live UIDs. The
module imports bpy/bmesh lazily so pure scope, identity and digest rules stay testable.
"""
import hashlib
import json
import math
from dataclasses import dataclass
from . import resources
RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
ACTIVE = "active"
NEEDS_RECOVERY = "needs_recovery"
_SCOPED_CHECKPOINTS = {}
_TRANSACTION_INDEX = {}
@dataclass(frozen=True)
class RecoveryScope:
    """Trusted actor/task scope carrying the exact resource ids the kernel may touch."""
    actor_id: str
    task_id: str
    resource_ids: tuple
def normalize_scope(scope):
    """Validate an explicit trusted scope; missing or malformed scope fails closed."""
    if isinstance(scope, RecoveryScope):
        actor_id, task_id, raw_ids = scope.actor_id, scope.task_id, scope.resource_ids
    elif isinstance(scope, dict):
        if not isinstance(scope.get("actor_id"), str) or not isinstance(scope.get("task_id"), str):
            raise resources.ModelingError("scope_forbidden", "trusted actor and task are required")
        if "resources" in scope:
            key = "resources"
        elif "resource_ids" in scope:
            key = "resource_ids"
        else:
            raise resources.ModelingError("scope_forbidden", "trusted scope must declare resources")
        allowed = {"actor_id", "task_id", key}
        if set(scope) - allowed:
            raise resources.ModelingError("scope_forbidden", "unexpected scope fields", {"fields": sorted(set(scope) - allowed)})
        actor_id, task_id, raw_ids = scope["actor_id"], scope["task_id"], scope[key]
    else:
        raise resources.ModelingError("scope_forbidden", "trusted actor/task scope is required")
    actor_id = actor_id.strip() if isinstance(actor_id, str) else ""
    task_id = task_id.strip() if isinstance(task_id, str) else ""
    if not actor_id or not task_id:
        raise resources.ModelingError("scope_forbidden", "trusted actor and task must be non-empty")
    if not isinstance(raw_ids, (list, tuple, set, frozenset)) or not raw_ids:
        raise resources.ModelingError("scope_forbidden", "trusted scope must list at least one resource")
    ids = []
    for resource_id in raw_ids:
        if not resources.is_uuid4_lowercase(resource_id):
            raise resources.ModelingError("scope_forbidden", "invalid scoped resource id", {"id": resource_id})
        if resource_id not in ids:
            ids.append(resource_id)
    return RecoveryScope(actor_id, task_id, tuple(sorted(ids)))
def require_scope(scope, refs):
    """Validate refs and require every ref id to be inside the trusted scope."""
    normalized = normalize_scope(scope)
    if isinstance(refs, dict):
        refs = [refs]
    if not isinstance(refs, (list, tuple, set, frozenset)):
        raise resources.ModelingError("invalid_params", "resource refs must be an iterable")
    allowed = set(normalized.resource_ids)
    for ref in refs:
        validated = resources.validate_ref(ref)
        if validated["id"] not in allowed:
            raise resources.ModelingError(
                "scope_forbidden",
                "resource is outside trusted scope",
                {"id": validated["id"], "actor_id": normalized.actor_id, "task_id": normalized.task_id},
            )
    return normalized
def plan_restore_identity(pre_ref, *, rebind=False):
    """Plan exact restoration or an explicit generation/revision identity rebind."""
    ref = resources.validate_ref(pre_ref)
    if not isinstance(rebind, bool):
        raise resources.ModelingError("invalid_params", "rebind must be boolean")
    if not rebind:
        return {"ref": dict(ref), "old_ref_valid": True, "rebound": False}
    rebound = resources.make_ref(ref["id"], ref["kind"], ref["revision"] + 1, ref["generation"] + 1)
    return {"ref": rebound, "old_ref_valid": False, "rebound": True}
def failure_result(code, recovery_state, *, scene_changed=None, details=None, conflicts=None):
    """Map failures to the frozen receipt failure triple."""
    if not isinstance(code, str) or not code.strip():
        raise resources.ModelingError("invalid_params", "failure code must be non-empty")
    if recovery_state not in RECOVERY_STATES:
        raise resources.ModelingError("invalid_params", "unknown recovery state", {"recovery": recovery_state})
    if scene_changed is None:
        scene_changed = recovery_state == "needs_recovery"
    if scene_changed not in (False, True, "unknown"):
        raise resources.ModelingError("invalid_params", "invalid scene_changed value")
    result = {
        "ok": False,
        "committed": False,
        "failure": {"code": code, "scene_changed": scene_changed, "recovery": recovery_state},
        "recovery": recovery_state,
    }
    if details is not None:
        result["details"] = details
    if conflicts is not None:
        result["conflicts"] = conflicts
    return result
def _finite(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise resources.ModelingError("invalid_params", "expected finite number")
    number = float(value)
    if not math.isfinite(number):
        raise resources.ModelingError("invalid_params", "non-finite number is not allowed")
    return number
def _int_list(values, minimum=0, exact=None):
    if not isinstance(values, (list, tuple)):
        raise resources.ModelingError("invalid_params", "expected integer sequence")
    if exact is not None and len(values) != exact:
        raise resources.ModelingError("invalid_params", "expected %d integers" % exact)
    out = []
    for value in values:
        if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
            raise resources.ModelingError("invalid_params", "invalid integer entry", {"value": value})
        out.append(int(value))
    return out
def canonical_digest(payload):
    """Return a canonical JSON SHA-256 digest for JSON-like state."""
    try:
        text = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise resources.ModelingError("invalid_params", "state is not canonical JSON") from error
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
def mesh_digest_from_arrays(vertices, edges, polygons, material_indices=None):
    """Canonical geometry digest over positions, topology and face material indices."""
    if not isinstance(vertices, (list, tuple)):
        raise resources.ModelingError("invalid_params", "vertices must be a sequence")
    normalized_vertices = []
    for vertex in vertices:
        if not isinstance(vertex, (list, tuple)) or len(vertex) != 3:
            raise resources.ModelingError("invalid_params", "each vertex must have three coordinates")
        normalized_vertices.append([_finite(coord) for coord in vertex])
    if not isinstance(edges, (list, tuple)):
        raise resources.ModelingError("invalid_params", "edges must be a sequence")
    normalized_edges = []
    for edge in edges:
        if not isinstance(edge, (list, tuple)) or len(edge) != 2:
            raise resources.ModelingError("invalid_params", "each edge must have two vertex indices")
        normalized_edges.append(_int_list(edge, exact=2))
    if not isinstance(polygons, (list, tuple)):
        raise resources.ModelingError("invalid_params", "polygons must be a sequence")
    normalized_polygons = []
    for polygon in polygons:
        if not isinstance(polygon, (list, tuple)) or len(polygon) == 0:
            raise resources.ModelingError("invalid_params", "each polygon needs vertex indices")
        normalized_polygons.append(_int_list(polygon))
    vertex_count = len(normalized_vertices)
    if any(index >= vertex_count for edge in normalized_edges for index in edge) or any(
        index >= vertex_count for polygon in normalized_polygons for index in polygon
    ):
        raise resources.ModelingError("invalid_params", "topology references a missing vertex")
    mats = [] if material_indices is None else _int_list(material_indices)
    return canonical_digest(
        {
            "vertices": normalized_vertices,
            "edges": normalized_edges,
            "polygons": normalized_polygons,
            "material_indices": mats,
        }
    )
def _bpy():
    import bpy
    return bpy
def _bmesh():
    import bmesh
    return bmesh
def _mesh_digest(mesh):
    vertices = [tuple(float(coord) for coord in vertex.co) for vertex in mesh.vertices]
    edges = [tuple(int(index) for index in edge.vertices) for edge in mesh.edges]
    polygons = [tuple(int(index) for index in polygon.vertices) for polygon in mesh.polygons]
    materials = [int(polygon.material_index) for polygon in mesh.polygons]
    return mesh_digest_from_arrays(vertices, edges, polygons, materials)
def _rna_to_json(value, prop):
    if prop.type == "BOOLEAN":
        if getattr(prop, "array_length", 0):
            return [bool(item) for item in value]
        return bool(value)
    if prop.type == "INT":
        if getattr(prop, "array_length", 0):
            return [int(item) for item in value]
        return int(value)
    if prop.type == "FLOAT":
        if getattr(prop, "array_length", 0):
            return [_finite(item) for item in value]
        return _finite(value)
    if prop.type in ("STRING", "ENUM"):
        return str(value)
    return None
def _set_props(target, props):
    for key, value in props.items():
        try:
            setattr(target, key, value)
        except (AttributeError, TypeError, ValueError):
            continue
def _simple_props(block, skip=()):
    props = {}
    skipped = set(skip) | {"rna_type"}
    try:
        rna_props = block.bl_rna.properties
    except AttributeError:
        return props
    for prop in rna_props:
        if prop.identifier in skipped or prop.is_readonly:
            continue
        if prop.type not in ("BOOLEAN", "INT", "FLOAT", "STRING", "ENUM"):
            continue
        try:
            value = getattr(block, prop.identifier)
            props[prop.identifier] = _rna_to_json(value, prop)
        except (AttributeError, TypeError, ValueError, ReferenceError):
            continue
    return props
def _pointer_ref(value, scene):
    if value is None:
        return None
    record = resources._read_namespace(value)
    if record is not None:
        return {"managed": True, "id": record["id"], "kind": record["kind"], "name": getattr(value, "name", "")}
    return {
        "managed": False,
        "name": getattr(value, "name", ""),
        "id_type": getattr(value, "id_type", ""),
    }
def _pointer_props(block, scene, skip=()):
    out = {}
    skipped = set(skip) | {"rna_type"}
    try:
        rna_props = block.bl_rna.properties
    except AttributeError:
        return out
    for prop in rna_props:
        if prop.identifier in skipped or prop.is_readonly or prop.type != "POINTER":
            continue
        try:
            value = getattr(block, prop.identifier)
        except (AttributeError, TypeError, ReferenceError):
            continue
        if value is None:
            out[prop.identifier] = None
        else:
            out[prop.identifier] = _pointer_ref(value, scene)
    return out
def _modifier_snapshot(modifier, owner, mapping, scene):
    uid_key = str(getattr(modifier, "persistent_uid", None))
    record = mapping.get(uid_key)
    return {
        "name": modifier.name,
        "type": modifier.type,
        "uid_key": uid_key,
        "resource_ref": dict(record) if record is not None else None,
        "props": _simple_props(modifier, skip=("name", "type", "is_active", "persistent_uid")),
        "pointers": _pointer_props(modifier, scene, skip=("rna_type",)),
        "custom": _custom_props(modifier),
    }
def _modifier_digest_state(snapshot):
    return {
        "name": snapshot["name"],
        "type": snapshot["type"],
        "props": snapshot["props"],
        "pointers": snapshot["pointers"],
        "custom": snapshot.get("custom", {}),
    }
def _material_ref(value, scene):
    if value is None:
        return None
    record = resources._read_namespace(value)
    if record is not None:
        return {"managed_id": record["id"], "name": getattr(value, "name", "")}
    return {"managed_id": None, "name": getattr(value, "name", "")}
def _object_snapshot(block, scene):
    data = getattr(block, "data", None)
    data_record = resources._read_namespace(data) if data is not None else None
    mapping = resources._read_modifier_map(block)
    slots = [{"material": _material_ref(getattr(slot, "material", None), scene), "link": slot.link} for slot in getattr(block, "material_slots", [])]
    return {
        "name": block.name, "location": list(block.location), "rotation_mode": block.rotation_mode,
        "rotation_euler": list(block.rotation_euler), "rotation_quaternion": list(block.rotation_quaternion),
        "scale": list(block.scale), "hide_viewport": bool(block.hide_viewport), "hide_render": bool(block.hide_render),
        "hide_select": bool(block.hide_select), "display_type": block.display_type,
        "data": {"managed_id": data_record["id"] if data_record else None, "kind": data_record["kind"] if data_record else None, "name": getattr(data, "name", "") if data is not None else None},
        "material_slots": slots, "modifiers": [_modifier_snapshot(item, block, mapping, scene) for item in block.modifiers],
        "managed": {"namespace": block.get(resources.NAMESPACE), "modifier_map": block.get(resources.MODIFIER_NAMESPACE), "checkpoint": block.get(resources.CHECKPOINT_NAMESPACE)},
        "custom": _custom_props(block),
    }
def _normalized_object_custom(snapshot):
    custom = snapshot.get("custom")
    custom = dict(custom) if isinstance(custom, dict) else {}
    raw = custom.get("dsh_modeling_gn_controls")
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
            custom["dsh_modeling_gn_controls"] = json.dumps(normalized, sort_keys=True, separators=(",", ":"), default=str)
    return custom
def _object_digest_state(snapshot):
    state = {key: value for key, value in snapshot.items() if key != "managed" and key != "custom"}
    state["modifiers"] = [_modifier_digest_state(item) for item in snapshot["modifiers"]]
    state["custom"] = _normalized_object_custom(snapshot)
    return state
_INTERNAL_PROPS = (resources.NAMESPACE, resources.MODIFIER_NAMESPACE, resources.CHECKPOINT_NAMESPACE, resources.NAMESPACE_QUARANTINE)
def _custom_value(value):
    if isinstance(value, bool) or isinstance(value, (int, str)):
        return value
    if isinstance(value, float):
        return _finite(value)
    to_dict = getattr(value, "to_dict", None)
    if callable(to_dict):
        try:
            return {str(key): _custom_value(item) for key, item in to_dict().items()}
        except (AttributeError, TypeError, ValueError):
            return None
    try:
        return [_custom_value(item) for item in value]
    except TypeError:
        return None
def _custom_props(block):
    try:
        items = block.items()
    except (AttributeError, TypeError):
        return {}
    out = {}
    for key, value in items:
        if key in _INTERNAL_PROPS:
            continue
        try:
            out[str(key)] = _custom_value(value)
        except (TypeError, ValueError, resources.ModelingError):
            continue
    return out
def _restore_custom_props(block, props):
    if not isinstance(props, dict):
        return
    for key, value in props.items():
        if key in _INTERNAL_PROPS:
            continue
        try:
            block[key] = value
        except (AttributeError, TypeError, ValueError):
            continue
def _mesh_snapshot(mesh, scene):
    return {
        "name": getattr(mesh, "name", ""),
        "materials": [_material_ref(material, scene) for material in getattr(mesh, "materials", [])],
        "custom": _custom_props(mesh),
    }
def _restore_custom_props_exact(block, props):
    """Restore custom properties exactly, removing keys created after the checkpoint."""
    wanted = props if isinstance(props, dict) else {}
    try:
        existing = [str(key) for key in block.keys()]
    except (AttributeError, TypeError):
        existing = []
    for key in existing:
        if key in _INTERNAL_PROPS or key in wanted:
            continue
        try:
            del block[key]
        except (KeyError, TypeError, AttributeError):
            continue
    _restore_custom_props(block, wanted)


def _remap_uid_custom_prop(block, key, uid_map):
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


def _interface_value(value, scene):
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return _finite(value)
    if hasattr(value, "id_type"):
        return _pointer_ref(value, scene)
    try:
        return [_finite(item) if isinstance(item, float) else item for item in value]
    except (TypeError, resources.ModelingError):
        return None


def _interface_snapshot(tree, scene):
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
                entry[key] = _interface_value(getattr(item, key, None), scene)
        else:
            entry["default_closed"] = bool(getattr(item, "default_closed", False))
        items.append(entry)
    return items


def _node_tree_snapshot(tree, scene):
    skip = ("name", "label", "location", "width", "height", "select", "dimensions", "type", "show_options", "show_preview", "hide", "mute", "parent", "color", "use_custom_color")
    def socket_serial(socket):
        value = getattr(socket, "default_value", None)
        if isinstance(value, float):
            serial = _finite(value)
        elif isinstance(value, (bool, int, str)) or value is None:
            serial = value
        elif hasattr(value, "id_type"):
            serial = _pointer_ref(value, scene)
        else:
            try:
                serial = [_finite(item) for item in value]
            except (TypeError, resources.ModelingError):
                serial = None
        return {"identifier": getattr(socket, "identifier", getattr(socket, "name", "")), "name": getattr(socket, "name", ""), "value": serial}
    nodes = []
    for node in getattr(tree, "nodes", []):
        inputs = [socket_serial(socket) for socket in getattr(node, "inputs", [])]
        outputs = [socket_serial(socket) for socket in getattr(node, "outputs", [])]
        nodes.append({"name": node.name, "bl_idname": node.bl_idname, "label": getattr(node, "label", ""), "location": list(getattr(node, "location", (0.0, 0.0))), "width": float(getattr(node, "width", 140.0)), "hide": bool(getattr(node, "hide", False)), "mute": bool(getattr(node, "mute", False)), "props": _simple_props(node, skip=skip), "inputs": inputs, "outputs": outputs, "custom": _custom_props(node)})
    links = [{"from_node": link.from_node.name, "from_socket": getattr(link.from_socket, "identifier", link.from_socket.name), "to_node": link.to_node.name, "to_socket": getattr(link.to_socket, "identifier", link.to_socket.name)} for link in getattr(tree, "links", [])]
    return {"name": tree.name, "props": _simple_props(tree, skip=("name",)), "nodes": nodes, "links": links, "interface": _interface_snapshot(tree, scene), "custom": _custom_props(tree)}
def _material_snapshot(material, scene):
    tree = getattr(material, "node_tree", None)
    return {
        "name": material.name,
        "props": _simple_props(material, skip=("name",)),
        "node_tree": _node_tree_snapshot(tree, scene) if tree is not None else None,
    }
def _scene_setting_snapshot(scene):
    return {
        "name": scene.name,
        "unit_system": scene.unit_settings.system,
        "scale_length": float(scene.unit_settings.scale_length),
        "length_unit": scene.unit_settings.length_unit,
        "render_engine": scene.render.engine,
        "resolution_x": int(scene.render.resolution_x),
        "resolution_y": int(scene.render.resolution_y),
        "resolution_percentage": int(scene.render.resolution_percentage),
        "film_transparent": bool(scene.render.film_transparent),
        "frame_start": int(scene.frame_start),
        "frame_end": int(scene.frame_end),
        "frame_current": int(scene.frame_current),
    }
def resource_digest(ref, *, scene=None):
    """Return the canonical digest for a live resource's modeled state."""
    scene = resources._scene(scene)
    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    kind = resolved.ref["kind"]
    if kind == "mesh":
        return _mesh_digest(resolved.block)
    if kind == "object":
        return canonical_digest(_object_digest_state(_object_snapshot(resolved.block, scene)))
    if kind == "modifier":
        mapping = resources._read_modifier_map(resolved.owner)
        return canonical_digest(_modifier_digest_state(_modifier_snapshot(resolved.block, resolved.owner, mapping, scene)))
    if kind == "material":
        return canonical_digest(_material_snapshot(resolved.block, scene))
    if kind == "node_tree":
        return canonical_digest(_node_tree_snapshot(resolved.block, scene))
    return canonical_digest(_scene_setting_snapshot(resolved.block))
def _capture_state(ref, resolved, scene):
    kind = ref["kind"]
    if kind == "mesh":
        return _mesh_snapshot(resolved.block, scene)
    if kind == "object":
        return _object_snapshot(resolved.block, scene)
    if kind == "modifier":
        mapping = resources._read_modifier_map(resolved.owner)
        return _modifier_snapshot(resolved.block, resolved.owner, mapping, scene)
    if kind == "material":
        return _material_snapshot(resolved.block, scene)
    if kind == "node_tree":
        return _node_tree_snapshot(resolved.block, scene)
    return _scene_setting_snapshot(resolved.block)
def _normalize_refs(refs):
    if isinstance(refs, dict):
        refs = [refs]
    if not isinstance(refs, (list, tuple, set, frozenset)) or not refs:
        raise resources.ModelingError("invalid_params", "checkpoint requires at least one resource ref")
    if isinstance(refs, (set, frozenset)):
        refs = sorted(refs, key=lambda item: str(item.get("id", "")) if isinstance(item, dict) else str(item))
    ordered = []
    seen = {}
    for item in refs:
        ref = resources.validate_ref(item)
        existing = seen.get(ref["id"])
        if existing is not None:
            if existing != ref:
                raise resources.ModelingError("invalid_params", "duplicate resource id with different refs", {"id": ref["id"]})
            continue
        seen[ref["id"]] = ref
        ordered.append(ref)
    return ordered
def _expand_scope_refs(ordered, scope, scene):
    seen = {ref["id"]: ref for ref in ordered}
    allowed = set(scope.resource_ids)
    index = 0
    while index < len(ordered):
        ref = ordered[index]
        index += 1
        resolved = resources.resolve(ref, scene=scene, check_revision=True)
        if ref["kind"] == "modifier":
            owner_ref = resources.current_ref(resolved.owner, "object", scene=scene)
            if owner_ref["id"] not in allowed:
                raise resources.ModelingError("scope_forbidden", "modifier owner is outside trusted scope", {"id": owner_ref["id"]})
            if owner_ref["id"] not in seen:
                seen[owner_ref["id"]] = owner_ref
                ordered.append(owner_ref)
        elif ref["kind"] == "object":
            mapping = resources._read_modifier_map(resolved.block)
            for record in mapping.values():
                modifier_ref = resources.validate_ref(record)
                if modifier_ref["id"] not in allowed:
                    raise resources.ModelingError(
                        "scope_forbidden", "owned modifier is outside trusted scope", {"id": modifier_ref["id"]}
                    )
                if modifier_ref["id"] in seen:
                    continue
                try:
                    resources.resolve(modifier_ref, scene=scene, check_revision=True)
                except resources.ModelingError:
                    continue
                seen[modifier_ref["id"]] = modifier_ref
                ordered.append(modifier_ref)
    return ordered
def _scene_pointer(scene):
    try:
        return scene.as_pointer()
    except AttributeError:
        return None
def _public_checkpoint(record):
    resources_meta = []
    for resource_id in record["order"]:
        entry = record["entries"][resource_id]
        resources_meta.append(
            {
                "ref": dict(entry["ref"]),
                "digest": entry["pre_digest"],
                "post_status": entry["post_status"],
                "post_ref": dict(entry["post_ref"]) if entry["post_ref"] is not None else None,
                "post_digest": entry["post_digest"],
            }
        )
    return {
        "checkpoint_id": record["checkpoint_id"],
        "transaction_id": record["transaction_id"],
        "actor_id": record["actor_id"],
        "task_id": record["task_id"],
        "resource_ids": list(record["resource_ids"]),
        "status": record["status"],
        "post_recorded": record["post_recorded"],
        "resources": resources_meta,
    }
def _drop_backups_in_scene(entries, scene):
    dropped = []
    for entry in entries:
        backup_id = entry.get("backup_checkpoint_id")
        if backup_id:
            result = resources.drop_checkpoint(backup_id, scene=scene)
            if result.get("dropped"):
                dropped.append(backup_id)
    return dropped
def capture_scoped_checkpoint(scope, refs, *, scene=None, transaction_id=None):
    """Capture only declared resources and their owned modifier stacks under trusted scope."""
    normalized_scope = normalize_scope(scope)
    ordered = _normalize_refs(refs)
    require_scope(normalized_scope, ordered)
    scene = resources._scene(scene)
    ordered = _expand_scope_refs(ordered, normalized_scope, scene)
    require_scope(normalized_scope, ordered)
    if transaction_id is not None and (not isinstance(transaction_id, str) or not transaction_id.strip()):
        raise resources.ModelingError("invalid_params", "transaction_id must be a non-empty string")
    tx_id = transaction_id.strip() if isinstance(transaction_id, str) else resources.new_resource_id()
    tx_key = (_scene_pointer(scene), tx_id)
    if tx_key in _TRANSACTION_INDEX and _TRANSACTION_INDEX[tx_key] in _SCOPED_CHECKPOINTS:
        raise resources.ModelingError("scope_conflict", "active transaction id already exists", {"transaction_id": tx_id})
    checkpoint_id = resources.new_resource_id()
    while checkpoint_id in _SCOPED_CHECKPOINTS:
        checkpoint_id = resources.new_resource_id()
    entries = {}
    order = []
    try:
        for ref in ordered:
            resolved = resources.resolve(ref, scene=scene, check_revision=True)
            pre_ref = dict(resolved.ref)
            digest = resource_digest(pre_ref, scene=scene)
            backup_id = None
            backup_name = None
            if pre_ref["kind"] == "mesh":
                backup = resources.create_checkpoint(pre_ref, scene=scene)
                backup_id = backup["checkpoint_id"]
                backup_name = backup["name"]
            entry = {
                "ref": pre_ref,
                "kind": pre_ref["kind"],
                "identity_key": resources.identity_key(pre_ref),
                "pre_digest": digest,
                "state": _capture_state(pre_ref, resolved, scene),
                "backup_checkpoint_id": backup_id,
                "backup_block_name": backup_name,
                "post_status": "live",
                "post_ref": dict(pre_ref),
                "post_digest": digest,
            }
            entries[pre_ref["id"]] = entry
            order.append(pre_ref["id"])
        record = {
            "checkpoint_id": checkpoint_id,
            "transaction_id": tx_id,
            "actor_id": normalized_scope.actor_id,
            "task_id": normalized_scope.task_id,
            "resource_ids": list(normalized_scope.resource_ids),
            "scene_pointer": _scene_pointer(scene),
            "status": ACTIVE,
            "post_recorded": False,
            "pre_live_ids": sorted(resources._load_index(scene).live_ids()),
            "entries": entries,
            "order": order,
        }
        _SCOPED_CHECKPOINTS[checkpoint_id] = record
        _TRANSACTION_INDEX[tx_key] = checkpoint_id
        return _public_checkpoint(record)
    except Exception:
        for entry in entries.values():
            backup_id = entry.get("backup_checkpoint_id")
            if backup_id:
                try:
                    resources.drop_checkpoint(backup_id, scene=scene)
                except resources.ModelingError:
                    pass
        raise
def _visible_record(checkpoint_id, scope, scene):
    if not resources.is_uuid4_lowercase(checkpoint_id):
        raise resources.ModelingError("invalid_params", "invalid checkpoint id", {"checkpoint_id": checkpoint_id})
    normalized_scope = normalize_scope(scope)
    record = _SCOPED_CHECKPOINTS.get(checkpoint_id)
    if record is None:
        raise resources.ModelingError("modeling_resource_missing", "scoped checkpoint is missing", {"checkpoint_id": checkpoint_id})
    if record["actor_id"] != normalized_scope.actor_id or record["task_id"] != normalized_scope.task_id:
        raise resources.ModelingError("scope_forbidden", "checkpoint belongs to another actor or task")
    if not set(record["resource_ids"]).issubset(set(normalized_scope.resource_ids)):
        raise resources.ModelingError("scope_forbidden", "trusted scope does not cover checkpoint resources")
    scene = resources._scene(scene)
    if record["scene_pointer"] != _scene_pointer(scene):
        raise resources.ModelingError("modeling_resource_missing", "checkpoint belongs to another scene", {"checkpoint_id": checkpoint_id})
    return normalized_scope, scene, record
def get_scoped_checkpoint(checkpoint_id, scope, *, scene=None):
    _, _, record = _visible_record(checkpoint_id, scope, scene)
    return _public_checkpoint(record)
def list_scoped_checkpoints(scope, *, scene=None):
    normalized_scope = normalize_scope(scope)
    scene = resources._scene(scene)
    pointer = _scene_pointer(scene)
    allowed = set(normalized_scope.resource_ids)
    visible = []
    for record in _SCOPED_CHECKPOINTS.values():
        if (
            record["actor_id"] == normalized_scope.actor_id
            and record["task_id"] == normalized_scope.task_id
            and record["scene_pointer"] == pointer
            and set(record["resource_ids"]).issubset(allowed)
        ):
            visible.append(_public_checkpoint(record))
    return sorted(visible, key=lambda item: item["checkpoint_id"])
def mark_scoped_checkpoint(checkpoint_id, scope, status, *, scene=None):
    if status not in (ACTIVE, NEEDS_RECOVERY):
        raise resources.ModelingError("invalid_params", "unsupported checkpoint status", {"status": status})
    _, _, record = _visible_record(checkpoint_id, scope, scene)
    record["status"] = status
    return _public_checkpoint(record)
def _inspect_entry(entry, scene):
    ref = entry["ref"]
    try:
        resolved = resources.resolve(ref, scene=scene, check_revision=False)
        current = dict(resolved.ref)
        return {"status": "live", "ref": current, "digest": resource_digest(current, scene=scene)}
    except resources.ModelingError as error:
        if error.code == "modeling_resource_missing":
            return {"status": "missing", "ref": None, "digest": None}
        return {"status": "live", "ref": None, "digest": None, "error": error.code}
def record_post_write(checkpoint_id, scope, *, scene=None):
    """Record the expected post-write state before a later failure triggers compensation."""
    _, scene, record = _visible_record(checkpoint_id, scope, scene)
    if record["status"] != ACTIVE:
        raise resources.ModelingError("invalid_params", "checkpoint is not active", {"status": record["status"]})
    if record["post_recorded"]:
        raise resources.ModelingError("invalid_params", "post-write state was already recorded")
    for resource_id in record["order"]:
        entry = record["entries"][resource_id]
        current = _inspect_entry(entry, scene)
        entry["post_status"] = current["status"]
        entry["post_ref"] = current["ref"]
        entry["post_digest"] = current["digest"]
    record["post_recorded"] = True
    return _public_checkpoint(record)
def _conflict(resource_id, reason, expected, actual):
    return {"resource_id": resource_id, "reason": reason, "expected": expected, "actual": actual}
def evaluate_compensation_policy(record, current_states, scope):
    """Pure policy: only restore when every checkpointed resource still matches its post state."""
    normalized_scope = normalize_scope(scope)
    if record.get("actor_id") != normalized_scope.actor_id or record.get("task_id") != normalized_scope.task_id:
        raise resources.ModelingError("scope_forbidden", "checkpoint belongs to another actor or task")
    record_ids = set(record.get("resource_ids") or [])
    if not record_ids.issubset(set(normalized_scope.resource_ids)):
        raise resources.ModelingError("scope_forbidden", "trusted scope does not cover checkpoint resources")
    conflicts = []
    post_recorded = bool(record.get("post_recorded"))
    order = record.get("order") or sorted(record.get("entries", {}))
    for resource_id in order:
        entry = record["entries"][resource_id]
        state = current_states.get(resource_id) if isinstance(current_states, dict) else None
        expected_status = entry.get("post_status", "live")
        expected_ref = entry.get("post_ref") or entry["ref"]
        if expected_status == "missing":
            if state is not None and state.get("status") == "live":
                conflicts.append(_conflict(resource_id, "resource_recreated", "missing", state.get("ref")))
            continue
        actual_ref = state.get("ref") if isinstance(state, dict) else None
        if state is None or state.get("status") != "live" or actual_ref is None:
            conflicts.append(_conflict(resource_id, "resource_missing", expected_ref, actual_ref))
            continue
        if (
            actual_ref.get("id") != expected_ref.get("id")
            or actual_ref.get("kind") != expected_ref.get("kind")
            or actual_ref.get("generation") != expected_ref.get("generation")
        ):
            conflicts.append(_conflict(resource_id, "identity_changed", expected_ref, actual_ref))
            continue
        if actual_ref.get("revision") != expected_ref.get("revision"):
            reason = "revision_advanced" if actual_ref.get("revision", 0) > expected_ref.get("revision", 0) else "revision_changed"
            conflicts.append(_conflict(resource_id, reason, expected_ref, actual_ref))
            continue
        if post_recorded and state.get("digest") != entry.get("post_digest"):
            conflicts.append(_conflict(resource_id, "digest_changed", entry.get("post_digest"), state.get("digest")))
    return {
        "ok": not conflicts,
        "conflicts": conflicts,
        "recovery": "compensated" if not conflicts else "needs_recovery",
    }
def _resolve_restore_block(entry, scene):
    return resources.resolve(entry["ref"], scene=scene, check_revision=False)
def _restore_block_materials(block, materials, scene):
    if not hasattr(block, "materials"):
        return
    block.materials.clear()
    for item in materials:
        material = None
        if item.get("managed_id"):
            material = resources._find_block_by_id(scene, "material", item["managed_id"])
        if material is None and item.get("name"):
            material = _bpy().data.materials.get(item["name"])
        if material is None and (item.get("managed_id") or item.get("name")):
            raise resources.ModelingError("modeling_resource_missing", "checkpoint material is missing", item)
        if material is not None:
            block.materials.append(material)
def _restore_mesh(entry, scene):
    backup_id = entry.get("backup_checkpoint_id")
    backup = resources._checkpoint_block(scene, backup_id) if backup_id else None
    if backup is None:
        raise resources.ModelingError("modeling_resource_missing", "mesh checkpoint backup is missing", {"checkpoint_id": backup_id})
    try:
        resolved = _resolve_restore_block(entry, scene)
        block = resolved.block
    except resources.ModelingError as error:
        if error.code != "modeling_resource_missing":
            raise
        state_name = entry.get("state", {}).get("name") or entry["ref"]["id"]
        block = _bpy().data.meshes.new(state_name)
    bmesh = _bmesh()
    bm = bmesh.new()
    try:
        bm.from_mesh(backup)
        bm.to_mesh(block)
    finally:
        bm.free()
    state = entry.get("state", {})
    if isinstance(state.get("name"), str) and state["name"]:
        block.name = state["name"]
    _restore_block_materials(block, state.get("materials", []), scene)
    _restore_custom_props(block, state.get("custom"))
    block.update()
    resources._write_namespace(block, entry["ref"])
    index = resources._load_index(scene)
    index.register(entry["ref"]["id"], "mesh", entry["ref"]["generation"], name=block.name)
    resources._save_index(scene, index)
    resources._session_remember(scene, entry["ref"]["id"], block)
def _resolve_pointer(pointer, scene, kind_hint=None):
    if pointer is None:
        return None
    if pointer.get("managed") and pointer.get("id"):
        return resources._find_block_by_id(scene, pointer["kind"], pointer["id"])
    name = pointer.get("name")
    id_type = pointer.get("id_type") or kind_hint
    collection = None
    if id_type == "MESH":
        collection = _bpy().data.meshes
    elif id_type == "OBJECT":
        collection = _bpy().data.objects
    elif id_type == "MATERIAL":
        collection = _bpy().data.materials
    elif id_type == "NODETREE":
        collection = _bpy().data.node_groups
    if collection is None or not name:
        return None
    return collection.get(name)
def _restore_object(entry, scene):
    resolved = _resolve_restore_block(entry, scene)
    block = resolved.block
    state = entry["state"]
    block.rotation_mode = state["rotation_mode"]
    block.location = state["location"]
    block.rotation_euler = state["rotation_euler"]
    block.rotation_quaternion = state["rotation_quaternion"]
    block.scale = state["scale"]
    block.hide_viewport = state["hide_viewport"]
    block.hide_render = state["hide_render"]
    block.hide_select = state["hide_select"]
    block.display_type = state["display_type"]
    block.name = state["name"]
    data_state = state.get("data") or {}
    if data_state.get("managed_id"):
        data_block = resources._find_block_by_id(scene, data_state["kind"], data_state["managed_id"])
        if data_block is not None:
            block.data = data_block
    elif data_state.get("name"):
        data_block = _bpy().data.meshes.get(data_state["name"])
        if data_block is not None:
            block.data = data_block
    while block.modifiers:
        block.modifiers.remove(block.modifiers[-1])
    mapping = {}
    uid_map = {}
    for snap in state.get("modifiers", []):
        modifier = block.modifiers.new(snap["name"], snap["type"])
        _set_props(modifier, snap.get("props", {}))
        _set_props(modifier, {key: _resolve_pointer(pointer, scene) for key, pointer in snap.get("pointers", {}).items()})
        modifier.name = snap["name"]
        _restore_custom_props_exact(modifier, snap.get("custom"))
        old_key = snap.get("uid_key")
        new_key = str(modifier.persistent_uid)
        if old_key is not None and str(old_key) != new_key:
            uid_map[str(old_key)] = new_key
        resource_ref = snap.get("resource_ref")
        if resource_ref is not None:
            mapping[new_key] = resources.validate_ref(resource_ref)
    resources._write_modifier_map(block, mapping)
    resources._write_namespace(block, entry["ref"])
    checkpoint_raw = (state.get("managed") or {}).get("checkpoint")
    if checkpoint_raw is None:
        resources._remove_prop(block, resources.CHECKPOINT_NAMESPACE)
    else:
        block[resources.CHECKPOINT_NAMESPACE] = checkpoint_raw
    _restore_custom_props_exact(block, state.get("custom"))
    _remap_uid_custom_prop(block, "dsh_modeling_gn_controls", uid_map)
    for slot_state in state.get("material_slots", []):
        mat_state = slot_state.get("material") or {}
        material = _resolve_pointer({"managed": bool(mat_state.get("managed_id")), "id": mat_state.get("managed_id"), "kind": "material", "name": mat_state.get("name"), "id_type": "MATERIAL"}, scene)
        if material is None:
            continue
        for slot in block.material_slots:
            if slot.link == slot_state.get("link"):
                slot.material = material
                break
    index = resources._load_index(scene)
    index.register(entry["ref"]["id"], "object", entry["ref"]["generation"], name=block.name)
    for modifier in block.modifiers:
        record = mapping.get(str(modifier.persistent_uid))
        if record is not None:
            index.register(
                record["id"],
                "modifier",
                record["generation"],
                name=modifier.name,
                owner_id=entry["ref"]["id"],
            )
    resources._save_index(scene, index)
    resources._session_remember(scene, entry["ref"]["id"], block)
def _restore_interface_item(item, entry, scene):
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
                value = _resolve_pointer(value, scene)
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


def _restore_interface_items(tree, snapshot, scene):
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
        _restore_interface_item(match, entry, scene)


def _restore_node_tree_block(tree, state, scene):
    tree.name = state["name"]
    _set_props(tree, state.get("props", {}))
    tree.nodes.clear()
    for node_state in state.get("nodes", []):
        node = tree.nodes.new(node_state["bl_idname"])
        node.name = node_state["name"]
        node.label = node_state.get("label", "")
        node.location = node_state.get("location", (0.0, 0.0))
        node.width = node_state.get("width", 140.0)
        node.hide = node_state.get("hide", False)
        node.mute = node_state.get("mute", False)
        _set_props(node, node_state.get("props", {}))
        for field_name, sockets in (("inputs", node.inputs), ("outputs", node.outputs)):
            for socket_state in node_state.get(field_name, []):
                socket = next(
                    (item for item in sockets if getattr(item, "identifier", None) == socket_state["identifier"] or item.name == socket_state["name"]),
                    None,
                )
                value = socket_state.get("value")
                if isinstance(value, dict) and value.get("managed"):
                    value = _resolve_pointer(value, scene)
                if socket is not None and value is not None:
                    _set_props(socket, {"default_value": value})
        _restore_custom_props_exact(node, node_state.get("custom"))
    for link_state in state.get("links", []):
        from_node = tree.nodes.get(link_state["from_node"])
        to_node = tree.nodes.get(link_state["to_node"])
        if from_node is None or to_node is None:
            continue
        from_socket = next((item for item in from_node.outputs if getattr(item, "identifier", None) == link_state["from_socket"]), None)
        to_socket = next((item for item in to_node.inputs if getattr(item, "identifier", None) == link_state["to_socket"]), None)
        if from_socket is not None and to_socket is not None:
            tree.links.new(from_socket, to_socket)
    _restore_interface_items(tree, state.get("interface"), scene)
    _restore_custom_props_exact(tree, state.get("custom"))
def _restore_material(entry, scene):
    resolved = _resolve_restore_block(entry, scene)
    block = resolved.block
    state = entry["state"]
    block.name = state["name"]
    _set_props(block, state.get("props", {}))
    if state.get("node_tree") is not None and getattr(block, "node_tree", None) is not None:
        _restore_node_tree_block(block.node_tree, state["node_tree"], scene)
    resources._write_namespace(block, entry["ref"])
    index = resources._load_index(scene)
    index.register(entry["ref"]["id"], "material", entry["ref"]["generation"], name=block.name)
    resources._save_index(scene, index)
    resources._session_remember(scene, entry["ref"]["id"], block)
def _restore_node_tree(entry, scene):
    resolved = _resolve_restore_block(entry, scene)
    block = resolved.block
    _restore_node_tree_block(block, entry["state"], scene)
    resources._write_namespace(block, entry["ref"])
    index = resources._load_index(scene)
    index.register(entry["ref"]["id"], "node_tree", entry["ref"]["generation"], name=block.name)
    resources._save_index(scene, index)
    resources._session_remember(scene, entry["ref"]["id"], block)
def _restore_scene_setting(entry, scene):
    resolved = _resolve_restore_block(entry, scene)
    block = resolved.block
    state = entry["state"]
    block.unit_settings.system = state["unit_system"]
    block.unit_settings.scale_length = state["scale_length"]
    block.unit_settings.length_unit = state["length_unit"]
    block.render.engine = state["render_engine"]
    block.render.resolution_x = state["resolution_x"]
    block.render.resolution_y = state["resolution_y"]
    block.render.resolution_percentage = state["resolution_percentage"]
    block.render.film_transparent = state["film_transparent"]
    block.frame_start = state["frame_start"]
    block.frame_end = state["frame_end"]
    block.frame_current = state["frame_current"]
    resources._write_namespace(block, entry["ref"])
    index = resources._load_index(scene)
    index.register(entry["ref"]["id"], "scene_setting", entry["ref"]["generation"], name=block.name)
    resources._save_index(scene, index)
    resources._session_remember(scene, entry["ref"]["id"], block)
def _restore_entry(entry, scene):
    kind = entry["kind"]
    if kind == "mesh":
        _restore_mesh(entry, scene)
    elif kind == "object":
        _restore_object(entry, scene)
    elif kind == "material":
        _restore_material(entry, scene)
    elif kind == "node_tree":
        _restore_node_tree(entry, scene)
    elif kind == "scene_setting":
        _restore_scene_setting(entry, scene)
    elif kind == "modifier":
        return
    else:
        raise resources.ModelingError("unsupported", "unsupported checkpoint kind", {"kind": kind})
def _verify_restored(record, scene):
    for resource_id in record["order"]:
        entry = record["entries"][resource_id]
        try:
            resolved = resources.resolve(entry["ref"], scene=scene, check_revision=True)
            digest = resource_digest(entry["ref"], scene=scene)
        except resources.ModelingError as error:
            raise resources.ModelingError(
                "modeling_recovery_required", "restored resource cannot be verified", {"id": resource_id, "cause": error.code}
            ) from error
        if resolved.ref != entry["ref"] or digest != entry["pre_digest"]:
            raise resources.ModelingError(
                "modeling_recovery_required", "restored resource identity or digest mismatch", {"id": resource_id}
            )
def _cleanup_record(record, scene):
    dropped = _drop_backups_in_scene(list(record["entries"].values()), scene)
    tx_key = (record["scene_pointer"], record["transaction_id"])
    if _TRANSACTION_INDEX.get(tx_key) == record["checkpoint_id"]:
        _TRANSACTION_INDEX.pop(tx_key, None)
    _SCOPED_CHECKPOINTS.pop(record["checkpoint_id"], None)
    return dropped
def _cleanup_created_resources(record, scene):
    """Remove live resources created during a failed transaction after pre-state restore."""
    pre_live = set(record.get("pre_live_ids") or [])
    if not pre_live:
        return []
    index = resources._load_index(scene)
    entry_ids = set(record.get("order") or [])
    removed = []
    bpy = _bpy()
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


def compensate_scoped_checkpoint(checkpoint_id, scope, *, failure_code="modeling_recovery_required", scene=None, details=None):
    """Compensate a failed scoped write or refuse blind overwrite with needs_recovery."""
    if not isinstance(failure_code, str) or not failure_code.strip():
        raise resources.ModelingError("invalid_params", "failure_code must be a non-empty string")
    _, scene, record = _visible_record(checkpoint_id, scope, scene)
    if record["status"] not in (ACTIVE, NEEDS_RECOVERY):
        raise resources.ModelingError("invalid_params", "checkpoint cannot be compensated", {"status": record["status"]})
    current_states = {resource_id: _inspect_entry(record["entries"][resource_id], scene) for resource_id in record["order"]}
    decision = evaluate_compensation_policy(record, current_states, scope)
    if not decision["ok"]:
        record["status"] = NEEDS_RECOVERY
        return failure_result(
            "modeling_recovery_required",
            "needs_recovery",
            scene_changed=True,
            details=details,
            conflicts=decision["conflicts"],
        )
    entries = [record["entries"][resource_id] for resource_id in record["order"]]
    restore_order = {"mesh": 0, "material": 1, "node_tree": 2, "object": 3, "scene_setting": 4, "modifier": 5}
    try:
        for entry in sorted(entries, key=lambda item: restore_order.get(item["kind"], 9)):
            _restore_entry(entry, scene)
        _verify_restored(record, scene)
    except resources.ModelingError as error:
        record["status"] = NEEDS_RECOVERY
        return failure_result(
            "modeling_recovery_required",
            "needs_recovery",
            scene_changed=True,
            details={"cause": error.code, "message": error.message, "restore": dict(error.details)},
        )
    removed_created = _cleanup_created_resources(record, scene)
    dropped = _cleanup_record(record, scene)
    return {
        "ok": False,
        "committed": False,
        "failure": {"code": failure_code, "scene_changed": False, "recovery": "compensated"},
        "recovery": "compensated",
        "compensated": True,
        "checkpoint_removed": True,
        "dropped_backups": dropped,
        "removed_created": removed_created,
        "restored": [{"ref": dict(entry["ref"]), "digest": entry["pre_digest"]} for entry in entries],
    }
def release_scoped_checkpoint(checkpoint_id, scope, *, scene=None):
    """Explicitly drop a checkpoint and its internal backups without changing live resources."""
    _, scene, record = _visible_record(checkpoint_id, scope, scene)
    dropped = _cleanup_record(record, scene)
    return {
        "ok": True,
        "released": True,
        "checkpoint_id": checkpoint_id,
        "dropped_backups": dropped,
    }
def rebind_identity(ref, *, scene=None):
    """Explicitly rebind a live resource identity to a new generation and revision."""
    scene = resources._scene(scene)
    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    plan = plan_restore_identity(ref, rebind=True)
    new_ref = plan["ref"]
    if resolved.ref["kind"] == "modifier":
        mapping = resources._read_modifier_map(resolved.owner)
        key = str(getattr(resolved.block, "persistent_uid", None))
        record = mapping.get(key)
        if record is None or record["id"] != ref["id"]:
            raise resources.ModelingError("modeling_resource_missing", "modifier mapping is missing", {"id": ref["id"]})
        mapping[key] = new_ref
        resources._write_modifier_map(resolved.owner, mapping)
    else:
        resources._write_namespace(resolved.block, new_ref)
    index = resources._load_index(scene)
    index.rebind(ref["id"], new_ref["generation"])
    resources._save_index(scene, index)
    resources._session_remember(scene, ref["id"], resolved.block)
    return {"old_ref": dict(ref), "ref": new_ref, "old_ref_valid": False, "rebound": True}
