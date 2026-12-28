""" Selection and collection payload commands. """

import bpy
import time
import requests
import os
from typing import Any

from ..selection.caps import SELECTION_COLLECTION_ROWS, SELECTION_PAYLOAD_NAMES, SELECTION_PAYLOAD_OBJECTS
from ..selection.payload import read_sub_selection
from ..config import gateway_http_url
from ..recorders.activity import get_activity_tracker

def _scene_meta():
    """(scene_name, blend_basename) — shared by both payload builders."""
    scene_name = file_name = None
    try:
        scene_name = bpy.context.scene.name if bpy.context.scene else None  # pyright: ignore[reportAttributeAccessIssue]
    except Exception:
        pass
    try:
        filepath = bpy.data.filepath
        file_name = os.path.basename(filepath) if filepath else None
    except Exception:
        pass
    return {"name": scene_name, "file": file_name}


_ASSET_SELECTION_MAX, _ASSET_TAGS_MAX, _ASSET_TAG_CHARS = 20, 20, 100


def _current_assets_root():
    try:
        from dsh_blender_runtime.kernel import facts  # pyright: ignore[reportMissingImports]
        return str(getattr(facts.current(), "assets_root", "") or "")
    except Exception:
        return ""


def _essentials_root():
    try:
        root = bpy.utils.system_resource("DATAFILES", path="assets")  # pyright: ignore[reportAttributeAccessIssue]
    except Exception:
        return ""
    return os.path.realpath(str(root)) if root else ""


def _is_within_root(root, path):
    if not root or not path:
        return False
    try:
        root_norm = os.path.normcase(os.path.realpath(str(root))).rstrip(os.sep)
        path_norm = os.path.normcase(os.path.realpath(str(path))).rstrip(os.sep)
        return path_norm == root_norm or path_norm.startswith(root_norm + os.sep)
    except Exception:
        return False


def _safe_flag(rep: Any, attr: str, default: Any = False) -> Any:
    try:
        return getattr(rep, attr, default)
    except Exception:
        return default


def _rep_path(rep):
    """Return the real local library file path for an AssetRepresentation.

    Blender 4.2 file-library representations expose the actual .blend file in
    full_library_path while full_path is an asset URI such as
    ``<library.blend>\\Object\\Cube``. Prefer the real library file so
    local checks and source classification never test the URI with isfile.
    current_file representations have local_id set and an empty
    full_library_path; fall back to full_path only for display/legacy cases.
    """
    value = _safe_flag(rep, "full_library_path", "")
    if isinstance(value, str) and value.strip():
        return os.path.normpath(os.path.abspath(value.strip()))
    library = _safe_flag(rep, "library", None)
    if isinstance(library, str) and library.strip():
        return os.path.normpath(os.path.abspath(library.strip()))
    if library is not None:
        value = _safe_flag(library, "path", "")
        if isinstance(value, str) and value.strip():
            return os.path.normpath(os.path.abspath(value.strip()))
    value = _safe_flag(rep, "full_path", "")
    if isinstance(value, str) and value.strip():
        return value
    return ""


def _is_essentials_rep(rep, path):
    for attr in ("is_essentials", "is_essential", "is_builtin_essentials"):
        if _safe_flag(rep, attr, False) is True:
            return True
    for attr in ("library_type", "asset_library_type"):
        value = str(_safe_flag(rep, attr, "") or "").upper()
        if value in ("ESSENTIALS", "ESSENTIAL"):
            return True
    library = _safe_flag(rep, "library", None)
    if library is not None:
        if str(_safe_flag(library, "type", "") or "").upper() == "ESSENTIALS":
            return True
        if _safe_flag(library, "is_essentials", False) is True:
            return True
    essentials = _essentials_root()
    return bool(path and essentials and _is_within_root(essentials, path))


def _rep_not_local(rep, path):
    for attr in ("is_missing", "is_online", "online", "is_remote", "is_cloud"):
        if _safe_flag(rep, attr, False) is True:
            return True
    for attr in ("is_downloaded", "is_local"):
        if hasattr(rep, attr):
            try:
                if getattr(rep, attr) is False:
                    return True
            except Exception:
                pass
    state = _safe_flag(rep, "download_state", None)
    if isinstance(state, str) and state.upper() in (
        "ONLINE",
        "REMOTE",
        "NOT_DOWNLOADED",
        "DOWNLOADING",
        "MISSING",
    ):
        return True
    if _safe_flag(rep, "local_id", None) is not None:
        return False
    if path and os.path.isfile(path):
        return False
    return True


def _rep_tags(rep):
    meta = _safe_flag(rep, "metadata", None)
    raw = None
    if isinstance(meta, dict):
        raw = meta.get("tags")
    else:
        if meta is not None:
            raw = _safe_flag(meta, "tags", None)
        if raw is None:
            raw = _safe_flag(rep, "tags", None)
    if raw is None:
        return None
    try:
        items = list(raw)
    except Exception:
        return None
    tags, seen = [], set()
    for item in items:
        if not isinstance(item, str) or len(item) > _ASSET_TAG_CHARS:
            continue
        if item in seen:
            continue
        seen.add(item)
        tags.append(item)
        if len(tags) >= _ASSET_TAGS_MAX:
            break
    return tags or None


def _active_asset(selected):
    try:
        for attr in ("asset", "active_asset"):
            active = getattr(bpy.context, attr, None)
            if active is None:
                continue
            for rep in selected:
                if rep is active:
                    return rep
                try:
                    if (
                        getattr(rep, "name", None) == getattr(active, "name", None)
                        and getattr(rep, "full_path", None) == getattr(active, "full_path", None)
                        and getattr(rep, "id_type", None) == getattr(active, "id_type", None)
                    ):
                        return rep
                except Exception:
                    pass
    except Exception:
        pass
    for rep in selected:
        if _safe_flag(rep, "is_active", False) is True or _safe_flag(rep, "active", False) is True:
            return rep
    return None


def _asset_selection_failure(error, hint):
    return {"ok": False, "error": error, "stage": "selection", "hint": hint}


def _asset_ref_from_rep(rep, assets_root):
    path = _rep_path(rep)
    if _rep_not_local(rep, path):
        return None, "asset_not_local"
    local_id = _safe_flag(rep, "local_id", None)
    if local_id is not None or _safe_flag(rep, "is_current_file", False) is True:
        source = "current_file"
        library = None
    elif assets_root and path and _is_within_root(assets_root, path):
        source = "dsh"
        library = path
    elif _is_essentials_rep(rep, path):
        source = "essentials"
        library = path
    else:
        source = "user"
        library = path
    name = str(_safe_flag(rep, "name", "") or "")
    id_type = str(_safe_flag(rep, "id_type", "") or "")
    if not name or not id_type:
        return None, "invalid_asset_selection"
    ref = {
        "source": source,
        "library": library,
        "id_type": id_type,
        "name": name,
    }
    tags = _rep_tags(rep)
    if tags:
        ref["tags"] = tags
    return ref, None


def best_collection_for_selection():
    """当前选中对象里"最代表"的集合（出现在最多选中对象上的那个）；没有就 None。"""
    try:
        selected = list(bpy.context.selected_objects or [])
    except Exception:
        selected = []
    counts = {}
    for obj in selected:
        try:
            collections = list(obj.users_collection or [])
        except Exception:
            collections = []
        for coll in collections:
            try:
                counts[coll.name] = counts.get(coll.name, 0) + 1
            except Exception:
                continue
    if not counts:
        return None
    name = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
    try:
        return bpy.data.collections.get(name)
    except Exception:
        return None


def on_selection_mode_update(self, context):
    """切到「集合」模式时：若还没选集合，自动用当前选中对象最常出现的集合。"""
    try:
        if getattr(self, "dshbb_selection_mode", "MULTI") == "COLLECTION" and getattr(self, "dshbb_collection_target", None) is None:
            best = best_collection_for_selection()
            if best is not None:
                self.dshbb_collection_target = best
    except Exception:
        pass


def selection_collection_summary(selected, cap=SELECTION_COLLECTION_ROWS):
    """Selected objects grouped by their direct collections: [{name, count}] (count desc)."""
    counts = {}
    for obj in selected:
        seen = set()
        try:
            collections = list(obj.users_collection or [])
        except Exception:
            collections = []
        for coll in collections:
            try:
                coll_name = coll.name
            except Exception:
                continue
            if coll_name in seen:
                continue
            seen.add(coll_name)
            counts[coll_name] = counts.get(coll_name, 0) + 1
    rows = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:cap]
    return [{"name": name, "count": count} for name, count in rows]


def _scene_objects_within(selected, cap=SELECTION_PAYLOAD_OBJECTS):
    """Type + mm dimensions for up to `cap` selected objects."""
    objects = []
    for obj in selected[:cap]:
        entry = {"name": obj.name, "type": getattr(obj, "type", "UNKNOWN")}
        try:
            dims = obj.dimensions
            entry["dimensions_mm"] = [round(float(dims.x) * 1000.0, 1),
                                      round(float(dims.y) * 1000.0, 1),
                                      round(float(dims.z) * 1000.0, 1)]
        except Exception:
            pass
        objects.append(entry)
    return objects


def build_selection_payload(include_current_command=True):
    """Build the v1 selection payload pushed to `POST /host/selection` (no network)."""
    tracker = get_activity_tracker()
    selection = tracker.tick(force=True) or {"count": 0, "names": [], "active": None,
                                             "mode": "UNKNOWN", "truncated": False}
    try:
        selected = list(bpy.context.selected_objects or [])
    except Exception:
        selected = []
    selection_payload = {
        "kind": "objects",
        "count": selection.get("count", 0),
        "names": list(selection.get("names") or []),
        "truncated": bool(selection.get("truncated")),
        "active": selection.get("active"),
        "mode": selection.get("mode"),
        "objects": _scene_objects_within(selected),
        # v2.3：选中对象分布在哪些集合（多件装配体时让 DSH/模型先看到"集合"这一层）
        "collections": selection_collection_summary(selected),
    }
    # v2.4：编辑/姿态模式的子元素（顶点/边/面、骨骼、曲线/晶格点）
    sub = read_sub_selection()
    if sub is not None:
        selection_payload["sub"] = sub
    return {
        "v": 1,
        "source": "blender-addon",
        "sent_at": int(round(time.time() * 1000)),
        "selection": selection_payload,
        "scene": _scene_meta(),
        "activity": tracker.snapshot(include_current_command=include_current_command),
    }


def build_collection_payload(collection_name, include_current_command=True):
    """Build a payload that sends one *collection* (instead of individual objects).

    返回 None 表示集合不存在。大装配体场景下，发"集合 + 成员数"比发几百个对象名更有用；
    成员名单仍带前 200 个，客户端文本只展示前若干个。
    """
    name = str(collection_name or "").strip()
    if not name:
        return None
    try:
        collection = bpy.data.collections.get(name)
    except Exception:
        collection = None
    if collection is None:
        return None
    try:
        members = list(collection.objects)
    except Exception:
        members = []
    names = [obj.name for obj in members[:SELECTION_PAYLOAD_NAMES]]
    try:
        mode = str(bpy.context.mode)
    except Exception:
        mode = "UNKNOWN"
    return {
        "v": 1,
        "source": "blender-addon",
        "sent_at": int(round(time.time() * 1000)),
        "selection": {
            "kind": "collection",
            "collection": name,
            "count": len(members),
            "names": names,
            "truncated": len(members) > len(names),
            "active": None,
            "mode": mode,
            "objects": _scene_objects_within(members),
            "collections": [{"name": name, "count": len(members)}],
        },
        "scene": _scene_meta(),
        "activity": get_activity_tracker().snapshot(include_current_command=include_current_command),
    }


def build_collections_payload(limit=200):
    """List scene collections with object counts for the N panel / model query."""
    try:
        selected_names = {obj.name for obj in (bpy.context.selected_objects or [])}
    except Exception:
        selected_names = set()
    rows = []
    try:
        all_collections = list(bpy.data.collections)
    except Exception:
        all_collections = []
    for collection in all_collections:
        try:
            members = list(collection.objects)
        except Exception:
            members = []
        parent = getattr(collection, "parent", None)
        rows.append({
            "name": collection.name,
            "count": len(members),
            "selected_count": sum(1 for obj in members if obj.name in selected_names),
            "parent": getattr(parent, "name", None) if parent else None,
        })
    rows.sort(key=lambda row: (-row["count"], row["name"]))
    try:
        limit = max(1, int(limit))
    except Exception:
        limit = 200
    return {"count": len(rows), "returned": min(len(rows), limit),
            "collections": rows[:limit], "scene": _scene_meta()}


def build_asset_payload(selected_assets, include_current_command=True):
    """Build a kind=asset selection payload from Blender AssetRepresentations (no POST)."""
    try:
        selected = list(selected_assets or [])
    except Exception:
        selected = []
    if len(selected) == 0:
        return _asset_selection_failure(
            "invalid_asset_selection",
            "请先在 Asset Browser 选中 1–20 个本地资产再发送到 DSH",
        )
    if len(selected) > _ASSET_SELECTION_MAX:
        return _asset_selection_failure(
            "asset_too_many",
            "最多发送 20 个资产（当前选中 %d 个）；请分批选择，不会截断或部分发送"
            % len(selected),
        )
    active = _active_asset(selected)
    if active is not None:
        try:
            index = next(i for i, rep in enumerate(selected) if rep is active)
        except StopIteration:
            index = 0
        if index > 0:
            selected = [active] + selected[:index] + selected[index + 1:]
    assets_root = _current_assets_root()
    assets = []
    seen = set()
    for rep in selected:
        ref, error = _asset_ref_from_rep(rep, assets_root)
        if error is not None:
            if error == "asset_not_local":
                return _asset_selection_failure(
                    "asset_not_local",
                    "选中包含在线、未下载或确无本地副本的资产；请先下载到本地库，"
                    "不会发送部分载荷",
                )
            return _asset_selection_failure(
                "invalid_asset_selection",
                "选中资产缺少有效的 name/id_type，无法发送到 DSH",
            )
        assert ref is not None
        library_key = os.path.normcase(os.path.abspath(ref["library"])) if ref["library"] else ""
        key = (ref["source"], library_key, ref["id_type"], ref["name"])
        if key in seen:
            continue
        seen.add(key)
        assets.append(ref)
    if not assets:
        return _asset_selection_failure(
            "invalid_asset_selection", "没有可发送的本地资产"
        )
    try:
        mode = str(bpy.context.mode)
    except Exception:
        mode = None
    tracker = get_activity_tracker()
    return {
        "v": 1,
        "source": "blender-addon",
        "sent_at": int(round(time.time() * 1000)),
        "selection": {
            "kind": "asset",
            "collection": None,
            "count": len(assets),
            "names": [asset["name"] for asset in assets],
            "truncated": False,
            "active": assets[0]["name"] if active is not None else None,
            "mode": mode,
            "objects": [],
            "collections": [],
            "assets": assets,
        },
        "scene": _scene_meta(),
        "activity": tracker.snapshot(include_current_command=include_current_command),
    }


def send_asset_to_dsh(selected_assets, timeout=3.0):
    """POST selected AssetRepresentations to /host/selection without partial sends."""
    payload = build_asset_payload(selected_assets, include_current_command=True)
    if payload.get("ok") is False:
        return payload
    return record_selection_send(_post_selection_payload(payload, timeout=timeout))


def _post_selection_payload(payload, timeout=3.0):
    """POST one selection payload to the DSH backend (never raises)."""
    url = gateway_http_url() + "/host/selection"
    result = {"ok": False, "backend_url": url, "payload": payload}
    try:
        response = requests.post(url, json=payload, timeout=float(timeout))
        result["status_code"] = int(response.status_code)
        try:
            body = response.json()
        except Exception:
            body = None
        if isinstance(body, dict):
            result["server"] = body
            if body.get("seq") is not None:
                result["seq"] = body.get("seq")
            if body.get("received_at") is not None:
                result["received_at"] = body.get("received_at")
            result["ok"] = bool(response.status_code == 200 and body.get("ok") is True)
            if not result["ok"]:
                result["error"] = str(body.get("error") or ("HTTP %s" % response.status_code))
        else:
            result["error"] = "HTTP %s（响应不是 JSON）" % response.status_code
        return result
    except Exception as exc:
        result["error"] = str(exc)
        result["hint"] = ("Gateway 未运行或端口不同：确认 DSH 插件已加载且 %s 在监听；"
                          "可用 DSHBB_GATEWAY_PORT 或插件偏好 Gateway Port 覆盖"
                          % gateway_http_url())
        return result


def _post_current_selection(timeout=3.0):
    """POST the current native selection to the DSH backend (used by the N-panel button)."""
    return _post_selection_payload(build_selection_payload(), timeout)


def _post_collection(collection_name=None, timeout=3.0):
    """POST one collection (the whole set) to the DSH backend."""
    name = collection_name
    if not name:
        try:
            target = getattr(bpy.context.scene, "dshbb_collection_target", None)
            name = getattr(target, "name", None) if target else None
        except Exception:
            name = None
    payload = build_collection_payload(name)
    if payload is None:
        return {"ok": False, "error": "collection_not_found", "collection": name,
                "hint": "先在 N 面板「集合」下拉里选一个集合，或传 collection 名字"}
    return _post_selection_payload(payload, timeout)


_selection_send_state = {}


def record_selection_send(result):
    global _selection_send_state
    selection = (result.get("payload") or {}).get("selection") or {}
    _selection_send_state = {
        "ok": bool(result.get("ok")),
        "seq": result.get("seq"),
        "error": result.get("error"),
        "backend_url": result.get("backend_url"),
        "at": time.time(),
        "count": int(selection.get("count") or 0),
        "kind": str(selection.get("kind") or "objects"),
        "collection": selection.get("collection"),
    }
    return result


def get_selection(ctx):
    """v1.8：当前 Blender 原生选中（名字/类型/活动对象/模式/场景），供模型或面板查询。"""
    try:
        payload = build_selection_payload(include_current_command=False)
        out = dict(payload.get("selection") or {})
        scene = payload.get("scene") or {}
        out["scene"] = scene.get("name")
        out["file"] = scene.get("file")
        out["activity"] = payload.get("activity")
        return out
    except Exception as e:
        print(f"Error getting selection: {str(e)}")
        return {"error": str(e)}

def send_selection_to_dsh(ctx, timeout: float = 3.0):
    """v1.8：把当前原生选中 POST 给 DSH 后端（N 面板按钮 / 模型调用同一实现）。"""
    try:
        return record_selection_send(_post_current_selection(timeout=timeout))
    except Exception as e:
        print(f"Error sending selection to DSH: {str(e)}")
        return {"ok": False, "error": str(e)}

def get_collections(ctx, limit: int = 200):
    """v1.8：列场景集合（名字 / 对象数 / 其中被选中的数量），大装配体先选集合再发送。"""
    try:
        return build_collections_payload(limit=limit)
    except Exception as e:
        print(f"Error listing collections: {str(e)}")
        return {"error": str(e)}

def send_collection_to_dsh(ctx, collection=None, timeout: float = 3.0):
    """v1.8：把一个集合整体 POST 给 DSH（集合名缺省取 N 面板下拉的 dshbb_collection_target）。"""
    try:
        return record_selection_send(_post_collection(collection_name=collection, timeout=timeout))
    except Exception as e:
        print(f"Error sending collection to DSH: {str(e)}")
        return {"ok": False, "error": str(e)}
