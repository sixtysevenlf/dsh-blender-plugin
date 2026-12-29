# -*- coding: utf-8 -*-
"""Read-only bpy scene inventory helpers for workflow.gate scope checks (task 1.52)."""
from .scope_spec import _scope_sha256


def _scope_object_name(obj):
    try:
        return str(obj.name)
    except Exception:
        return ""


def _scope_is_mesh(obj):
    try:
        return getattr(obj, "type", "") == "MESH"
    except Exception:
        return False


def _scope_scene_meshes(scene_objs):
    scene_meshes = []
    scene_object_names = []
    for obj in scene_objs:
        name = _scope_object_name(obj)
        if not name:
            continue
        scene_object_names.append(name)
        if _scope_is_mesh(obj):
            scene_meshes.append(name)
    return sorted(set(scene_meshes)), sorted(set(scene_object_names))


def _scope_data_meshes(objs):
    data_meshes = []
    all_object_names = []
    identity = {}
    for obj in objs:
        name = _scope_object_name(obj)
        if not name:
            continue
        all_object_names.append(name)
        try:
            otype = str(getattr(obj, "type", ""))
            if otype == "MESH":
                data_meshes.append(name)
            data_block = getattr(obj, "data", None)
            identity[name] = {
                "type": otype,
                "data": str(getattr(data_block, "name", "")) if data_block is not None else "",
            }
        except Exception:
            continue
    return sorted(set(data_meshes)), sorted(set(all_object_names)), _scope_sha256(identity)


def _scope_visible_meshes(view_layer):
    visible = []
    try:
        for obj in list(getattr(view_layer, "objects", []) or []):
            try:
                if not _scope_is_mesh(obj):
                    continue
                try:
                    is_visible = bool(obj.visible_get())
                except Exception:
                    is_visible = True
                if is_visible:
                    name = _scope_object_name(obj)
                    if name:
                        visible.append(name)
            except Exception:
                continue
    except Exception:
        pass
    return sorted(set(visible))


def _scope_selected_meshes(context):
    selected = []
    try:
        for obj in list(getattr(context, "selected_objects", []) or []):
            try:
                if _scope_is_mesh(obj):
                    name = _scope_object_name(obj)
                    if name:
                        selected.append(name)
            except Exception:
                continue
    except Exception:
        pass
    return sorted(set(selected))


def _scope_active_mesh(view_layer):
    try:
        active = getattr(getattr(view_layer, "objects", None), "active", None)
        if active is not None and _scope_is_mesh(active):
            return _scope_object_name(active) or None
    except Exception:
        pass
    return None


def _scope_collections(data):
    collections = {}
    try:
        for collection in list(getattr(data, "collections", []) or []):
            try:
                try:
                    members = list(collection.all_objects)
                except Exception:
                    members = list(getattr(collection, "objects", []) or [])
                names = {_scope_object_name(obj) for obj in members if _scope_is_mesh(obj)}
                names.discard("")
                collections[str(collection.name)] = sorted(names)
            except Exception:
                continue
    except Exception:
        pass
    return collections


def _scope_snapshot():
    """Read-only object inventory snapshot; returns available=False outside Blender."""
    try:
        import bpy
        data = getattr(bpy, "data", None)
        context = getattr(bpy, "context", None)
        if data is None or context is None:
            return {"available": False}
        raw_objs = getattr(data, "objects", None)
        scene = getattr(context, "scene", None)
        view_layer = getattr(context, "view_layer", None)
        if raw_objs is None or scene is None or view_layer is None:
            return {"available": False}
        objs = list(raw_objs)
        scene_objs = list(getattr(scene, "objects", []) or [])
    except Exception:
        return {"available": False}
    scene_meshes, scene_object_names = _scope_scene_meshes(scene_objs)
    data_meshes, all_object_names, identity_digest = _scope_data_meshes(objs)
    return {
        "available": True,
        "scene_meshes": scene_meshes,
        "data_meshes": data_meshes,
        "visible_meshes": _scope_visible_meshes(view_layer),
        "hidden_meshes": sorted(_scope_object_name(obj) for obj in objs if _scope_is_mesh(obj)
                                and (getattr(obj, "hide_render", False) or getattr(obj, "hide_viewport", False))),
        "selected_meshes": _scope_selected_meshes(context),
        "active_mesh": _scope_active_mesh(view_layer),
        "collections": _scope_collections(data),
        "scene_object_names": scene_object_names,
        "all_object_names": all_object_names,
        "identity_digest": identity_digest,
        "object_count": len(scene_meshes),
    }


def _scope_snapshot_lock_view(snapshot):
    if not isinstance(snapshot, dict) or not snapshot.get("available"):
        return {"available": False}
    return {key: snapshot.get(key) for key in (
        "available", "scene_meshes", "data_meshes", "visible_meshes", "selected_meshes",
        "active_mesh", "collections", "identity_digest", "object_count")}
