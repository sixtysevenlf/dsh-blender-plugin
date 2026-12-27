"""Asset file-library scanning and asset_list (dsh/user/essentials/all)."""
from __future__ import annotations

import json
import os
from typing import Any, Iterable

from ...kernel import facts
from . import naming, ref

_ALLOWED_LIST_ARGS = frozenset(
    {"source", "library", "id_type", "query", "tags", "limit", "offset", "refresh"}
)
_SOURCES = frozenset({"dsh", "user", "essentials", "current_file", "all"})
_ATTR_TO_ID_TYPE: dict[str, str] = {}
for _id_type, _attr in ref.ID_TYPE_COLLECTIONS.items():
    if _attr not in _ATTR_TO_ID_TYPE or _id_type.endswith("_V3"):
        _ATTR_TO_ID_TYPE[_attr] = _id_type


class _ListError(Exception):
    def __init__(self, code: str, hint: str, stage: str = "list"):
        self.code = code
        self.hint = hint
        self.stage = stage
        super().__init__(hint)


def _failure(code: str, hint: str, stage: str = "list") -> dict[str, Any]:
    return {"ok": False, "error": code, "stage": stage, "hint": hint}


def _invalid(hint: str) -> dict[str, Any]:
    return _failure("invalid_params", hint, "list")


def _parse_args(args: Any) -> dict[str, Any]:
    if args is None:
        args = {}
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except Exception:
            raise _ListError("invalid_params", "asset_list args must be a JSON object") from None
    if not isinstance(args, dict):
        raise _ListError("invalid_params", "asset_list args must be an object")
    unknown = sorted(set(args) - _ALLOWED_LIST_ARGS)
    if unknown:
        raise _ListError(
            "invalid_params",
            "asset_list does not accept field(s): %s" % ", ".join(unknown),
        )
    source = args.get("source", "dsh")
    if not isinstance(source, str) or source not in _SOURCES:
        raise _ListError(
            "invalid_params",
            "asset_list source must be one of dsh, user, essentials, current_file, all",
        )
    library = args.get("library")
    if library is not None and (not isinstance(library, str) or not library):
        raise _ListError("invalid_params", "asset_list library must be a non-empty string")
    limit = args.get("limit", 50)
    if isinstance(limit, bool) or not isinstance(limit, int) or not (1 <= limit <= 200):
        raise _ListError("invalid_params", "asset_list limit must be an integer in 1..200")
    offset = args.get("offset", 0)
    if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
        raise _ListError("invalid_params", "asset_list offset must be an integer >= 0")
    refresh = args.get("refresh", False)
    if not isinstance(refresh, bool):
        raise _ListError("invalid_params", "asset_list refresh must be boolean")
    tags = args.get("tags")
    if tags is not None:
        if not isinstance(tags, list) or any(not isinstance(tag, str) for tag in tags):
            raise _ListError("invalid_params", "asset_list tags must be a list of strings")
        tags = list(dict.fromkeys(tags))
    query = args.get("query")
    if query is not None and not isinstance(query, str):
        raise _ListError("invalid_params", "asset_list query must be a string")
    id_type = args.get("id_type")
    if id_type is not None:
        if not isinstance(id_type, str) or id_type not in ref.ID_TYPE_COLLECTIONS:
            raise _ListError("invalid_params", "asset_list id_type is not a supported Blender ID type")
    return {
        "source": source,
        "library": library,
        "limit": limit,
        "offset": offset,
        "refresh": refresh,
        "tags": tags,
        "query": query,
        "id_type": id_type,
    }


def _current_version_label(bpy: Any) -> str:
    app = getattr(bpy, "app", None)
    version = getattr(app, "version", None)
    if isinstance(version, (tuple, list)) and len(version) >= 2:
        return "%s.%s" % (version[0], version[1])
    version_string = str(getattr(app, "version_string", "") or "")
    token = version_string.split()[0] if version_string else ""
    parts = token.split(".")
    if len(parts) >= 2:
        return "%s.%s" % (parts[0], parts[1])
    return ""


def _registered_user_libraries(bpy: Any) -> list[dict[str, str]]:
    context = getattr(bpy, "context", None)
    preferences = getattr(context, "preferences", None)
    filepaths = getattr(preferences, "filepaths", None)
    raw = getattr(filepaths, "asset_libraries", None)
    if raw is None:
        return []
    out: list[dict[str, str]] = []
    try:
        entries = list(raw)
    except TypeError:
        entries = [raw]
    for entry in entries:
        if isinstance(entry, dict):
            name = entry.get("name", "")
            path = entry.get("path", "")
        else:
            name = getattr(entry, "name", "")
            path = getattr(entry, "path", "")
        if not path:
            continue
        out.append({"name": str(name or ""), "path": os.path.abspath(str(path))})
    return out


def _dsh_root() -> str:
    root = getattr(facts.current(), "assets_root", "") or ""
    return os.path.abspath(str(root)) if root else ""


def _essentials_root(bpy: Any) -> str:
    utils = getattr(bpy, "utils", None)
    resolver = getattr(utils, "system_resource", None)
    if not callable(resolver):
        return ""
    try:
        root = resolver("DATAFILES", path="assets")
    except Exception:
        return ""
    return os.path.abspath(str(root)) if root else ""


def _user_scan_roots(bpy: Any, library: str | None) -> list[str]:
    libraries = _registered_user_libraries(bpy)
    if library is None:
        return [entry["path"] for entry in libraries]
    absolute = os.path.isabs(library)
    if absolute:
        for entry in libraries:
            if ref.is_within_root(entry["path"], library):
                return [os.path.abspath(library)]
        raise _ListError(
            "invalid_params",
            "asset_list user library path must be inside a registered Blender asset library",
        )
    for entry in libraries:
        if entry["name"] == library:
            return [entry["path"]]
    raise _ListError(
        "invalid_params",
        "asset_list user library must be a registered Blender asset library name or a path inside one",
    )


def _same_path(left: str, right: str) -> bool:
    if not left or not right:
        return False
    try:
        return os.path.normcase(os.path.realpath(left)) == os.path.normcase(os.path.realpath(right))
    except OSError:
        return os.path.normcase(os.path.abspath(left)) == os.path.normcase(os.path.abspath(right))


def _iter_blend_files(scan_root: str) -> Iterable[str]:
    if not scan_root or not os.path.isdir(scan_root):
        return
    scan_real = os.path.realpath(scan_root)
    for dirpath, dirnames, filenames in os.walk(scan_root, followlinks=False):
        kept = []
        for dirname in dirnames:
            full = os.path.join(dirpath, dirname)
            if os.path.islink(full):
                continue
            try:
                if not ref.is_within_root(scan_real, os.path.realpath(full)):
                    continue
            except OSError:
                continue
            kept.append(dirname)
        dirnames[:] = sorted(kept)
        for filename in sorted(filenames):
            if filename.startswith(".tmp-"):
                continue
            if not filename.lower().endswith(".blend"):
                continue
            full = os.path.join(dirpath, filename)
            if os.path.islink(full):
                continue
            try:
                if not ref.is_within_root(scan_real, os.path.realpath(full)):
                    continue
            except OSError:
                continue
            yield full


def _thumbnail_state(item: Any) -> str:
    try:
        preview = getattr(item, "preview", None)
    except Exception:
        return "unreadable"
    if preview is None:
        return "missing"
    try:
        size = getattr(preview, "image_size", None)
        if size is None:
            size = getattr(preview, "size", None)
        if size is not None and len(size) >= 2:
            if int(size[0]) <= 0 or int(size[1]) <= 0:
                return "unreadable"
    except Exception:
        return "unreadable"
    return "embedded"


def _row_from_item(
    source: str,
    file_path: str,
    id_type: str,
    item: Any,
    source_version: str,
) -> dict[str, Any]:
    asset_data = getattr(item, "asset_data", None)
    tags: list[str] = []
    description = ""
    if asset_data is not None:
        try:
            tags = [str(tag.name) for tag in list(getattr(asset_data, "tags", []) or [])]
        except Exception:
            tags = []
        try:
            description = str(getattr(asset_data, "description", "") or "")
        except Exception:
            description = ""
    path = os.path.abspath(file_path)
    name = str(getattr(item, "name", ""))
    return {
        "ref": {"source": source, "library": path, "id_type": id_type, "name": name},
        "path": path,
        "id_type": id_type,
        "name": name,
        "tags": tags,
        "description": description,
        "sourceVersion": source_version,
        "thumbnail": _thumbnail_state(item),
        "readable": True,
    }


def _unreadable_row(
    source: str,
    file_path: str,
    reason: str,
    source_version: str = "",
    **extra: Any,
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "source": source,
        "ref": None,
        "path": os.path.abspath(file_path),
        "tags": [],
        "description": "",
        "sourceVersion": source_version,
        "thumbnail": "missing",
        "readable": False,
        "reason": reason,
    }
    row.update(extra)
    return row


def _looks_like_version_error(exc: Exception) -> bool:
    text = str(exc).lower()
    return any(
        token in text
        for token in (
            "newer version",
            "version mismatch",
            "unsupported version",
            "version of blender",
            "file version",
        )
    )


def _cleanup_loaded(bpy: Any, items: list[Any]) -> None:
    if not items:
        return
    libraries: list[Any] = []
    for item in items:
        library = getattr(item, "library", None)
        if library is not None and not any(library is seen for seen in libraries):
            libraries.append(library)
    batch_remove = getattr(getattr(bpy, "data", None), "batch_remove", None)
    if callable(batch_remove):
        try:
            batch_remove(items)
        except Exception:
            pass
    for library in libraries:
        try:
            bpy.data.libraries.remove(library)
        except Exception:
            pass


def _read_file_rows(bpy: Any, file_path: str, source: str, source_version: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    loaded: list[Any] = []
    try:
        with bpy.data.libraries.load(file_path, link=True, assets_only=True) as (data_from, data_to):
            requested: dict[str, str] = {}
            for attr, id_type in _ATTR_TO_ID_TYPE.items():
                try:
                    names = list(getattr(data_from, attr, None) or [])
                except Exception:
                    names = []
                if not names:
                    continue
                try:
                    setattr(data_to, attr, names)
                except Exception:
                    continue
                requested[attr] = id_type
        for attr, id_type in requested.items():
            try:
                items = list(getattr(data_to, attr, None) or [])
            except Exception:
                items = []
            for item in items:
                if getattr(item, "asset_data", None) is None:
                    continue
                loaded.append(item)
                rows.append(_row_from_item(source, file_path, id_type, item, source_version))
        return rows
    finally:
        _cleanup_loaded(bpy, loaded)


def _scan_targets(
    bpy: Any, parsed: dict[str, Any]
) -> list[tuple[str, str]]:
    source = parsed["source"]
    library = parsed["library"]
    targets: list[tuple[str, str]] = []
    if source in ("dsh", "all"):
        root = _dsh_root()
        if root:
            targets.append(("dsh", root))
    if source in ("user", "all"):
        roots = _user_scan_roots(bpy, library if source == "user" else None)
        targets.extend(("user", root) for root in roots)
    if source in ("essentials", "all"):
        root = _essentials_root(bpy)
        if root:
            targets.append(("essentials", root))
    return targets


def _empty_result(parsed: dict[str, Any], source: str) -> dict[str, Any]:
    return {
        "ok": True,
        "source": source,
        "items": [],
        "total": 0,
        "limit": parsed["limit"],
        "offset": parsed["offset"],
    }


def list_assets(args: Any = None) -> dict[str, Any]:
    try:
        parsed = _parse_args(args)
    except _ListError as exc:
        return _failure(exc.code, exc.hint, exc.stage)
    source = parsed["source"]
    if source == "current_file":
        return _failure(
            "not_implemented",
            "asset_list(source=current_file) is implemented by task 2.8",
            "list",
        )
    import bpy

    try:
        targets = _scan_targets(bpy, parsed)
    except _ListError as exc:
        return _failure(exc.code, exc.hint, exc.stage)
    if not targets:
        return _empty_result(parsed, source)
    current_file = str(getattr(getattr(bpy, "data", None), "filepath", "") or "")
    current_version = _current_version_label(bpy)
    rows: list[dict[str, Any]] = []
    for row_source, scan_root in targets:
        for file_path in _iter_blend_files(scan_root):
            if current_file and _same_path(file_path, current_file):
                continue
            try:
                if os.path.getsize(file_path) == 0:
                    rows.append(_unreadable_row(row_source, file_path, "asset_invalid_file"))
                    continue
            except OSError:
                rows.append(_unreadable_row(row_source, file_path, "asset_invalid_file"))
                continue
            try:
                source_version = naming.blend_source_version(file_path)
            except naming.AssetNamingError:
                rows.append(_unreadable_row(row_source, file_path, "asset_invalid_file"))
                continue
            try:
                file_rows = _read_file_rows(bpy, file_path, row_source, source_version)
            except Exception as exc:
                if _looks_like_version_error(exc):
                    rows.append(
                        _unreadable_row(
                            row_source,
                            file_path,
                            "asset_version_unsupported",
                            source_version,
                            currentVersion=current_version,
                            hint="open the asset with a newer Blender version or re-export it from Blender %s"
                            % (current_version or "current"),
                        )
                    )
                else:
                    rows.append(
                        _unreadable_row(
                            row_source,
                            file_path,
                            "asset_invalid_file",
                            source_version,
                        )
                    )
                continue
            rows.extend(file_rows)

    if parsed["id_type"] is not None:
        rows = [row for row in rows if row.get("id_type") == parsed["id_type"]]
    if parsed["query"] is not None and parsed["query"]:
        needle = parsed["query"].casefold()
        rows = [
            row
            for row in rows
            if needle in str(row.get("name", "")).casefold()
            or needle in str(row.get("description", "")).casefold()
        ]
    if parsed["tags"]:
        wanted = set(parsed["tags"])
        rows = [row for row in rows if wanted.issubset(set(row.get("tags") or []))]

    def sort_key(row: dict[str, Any]) -> tuple[str, str, str, str]:
        ref_row = row.get("ref") or {}
        return (
            str(row.get("source") or ref_row.get("source") or ""),
            str(ref_row.get("library") or row.get("path") or ""),
            str(row.get("id_type") or ref_row.get("id_type") or ""),
            str(row.get("name") or ref_row.get("name") or ""),
        )

    rows.sort(key=sort_key)
    total = len(rows)
    offset = parsed["offset"]
    limit = parsed["limit"]
    return {
        "ok": True,
        "source": source,
        "items": rows[offset : offset + limit],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


def get_asset(args: Any = None) -> dict[str, Any]:
    raise NotImplementedError("task 2.8")
