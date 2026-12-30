"""Asset file-library scanning and asset_list (dsh/user/essentials/all)."""
from __future__ import annotations

import importlib
import json
import os
import re
import time
from typing import Any, Iterable

from . import naming, ref, thumbs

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


def _current_facts() -> Any:
    return importlib.import_module("dsh_blender_runtime.kernel.facts").current()


def _dsh_root() -> str:
    root = getattr(_current_facts(), "assets_root", "") or ""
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


def _scan_error_text(exc: BaseException) -> str:
    message = str(exc)
    filename = getattr(exc, "filename", None)
    if filename and str(filename) not in message:
        message = "%s (%s)" % (message, filename)
    return "%s: %s" % (type(exc).__name__, message[:200])


def _iter_blend_files(
    scan_root: str, errors: list[dict[str, Any]] | None = None
) -> Iterable[str]:
    if not scan_root:
        return
    try:
        if not os.path.isdir(scan_root):
            return
    except OSError as exc:
        if errors is not None:
            errors.append({"path": scan_root, "error": _scan_error_text(exc)})
        return
    scan_real = os.path.realpath(scan_root)

    def _walk_error(exc: OSError) -> None:
        if errors is not None:
            errors.append(
                {
                    "path": str(getattr(exc, "filename", None) or scan_root),
                    "error": _scan_error_text(exc),
                }
            )

    try:
        walker = os.walk(scan_root, followlinks=False, onerror=_walk_error)
        for dirpath, dirnames, filenames in walker:
            kept = []
            for dirname in dirnames:
                full = os.path.join(dirpath, dirname)
                if os.path.islink(full):
                    continue
                try:
                    if not ref.is_within_root(scan_real, os.path.realpath(full)):
                        continue
                except OSError as exc:
                    if errors is not None:
                        errors.append({"path": full, "error": _scan_error_text(exc)})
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
                except OSError as exc:
                    if errors is not None:
                        errors.append({"path": full, "error": _scan_error_text(exc)})
                    continue
                yield full
    except OSError as exc:
        if errors is not None:
            errors.append({"path": scan_root, "error": _scan_error_text(exc)})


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


_VERSION_LABEL = re.compile(r"^\s*(\d+)\.(\d+)")


def _version_key(label: Any) -> tuple[int, int] | None:
    if not isinstance(label, str):
        return None
    match = _VERSION_LABEL.match(label)
    if match is None:
        return None
    return (int(match.group(1)), int(match.group(2)))


def _source_version_is_newer(source_version: Any, current_version: Any) -> bool:
    source = _version_key(source_version)
    current = _version_key(current_version)
    if source is None or current is None:
        return False
    return source > current


def _is_version_load_failure(
    exc: Exception, source_version: Any, current_version: Any
) -> bool:
    """Classify a real libraries.load failure after the load was attempted.

    Numeric major/minor comparison is the primary rule; explicit version
    diagnostics remain as a fallback for same-version patch failures.
    """
    if _source_version_is_newer(source_version, current_version):
        return True
    return _looks_like_version_error(exc)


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


def _live_collection_items(coll: Any) -> list[Any]:
    if coll is None:
        return []
    values = getattr(coll, "values", None)
    if callable(values):
        return list(values())
    return list(coll)


def _live_item_row(
    bpy: Any,
    id_type: str,
    item: Any,
    library: str | None,
    path: str,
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
    name = str(getattr(item, "name", ""))
    return {
        "ref": {
            "source": "current_file",
            "library": library,
            "id_type": id_type,
            "name": name,
        },
        "path": path,
        "id_type": id_type,
        "name": name,
        "tags": tags,
        "description": description,
        "sourceVersion": source_version,
        "thumbnail": _thumbnail_state(item),
        "readable": True,
    }


def _list_current_file_rows(bpy: Any) -> list[dict[str, Any]]:
    data = getattr(bpy, "data", None)
    if data is None:
        return []
    filepath = str(getattr(data, "filepath", "") or "")
    library = os.path.abspath(filepath) if filepath else None
    path = library or ""
    source_version = _current_version_label(bpy)
    rows: list[dict[str, Any]] = []
    for attr, id_type in _ATTR_TO_ID_TYPE.items():
        for item in _live_collection_items(getattr(data, attr, None)):
            if getattr(item, "asset_data", None) is None:
                continue
            item_type = getattr(item, "id_type", None)
            row_type = (
                item_type
                if isinstance(item_type, str) and item_type in ref.ID_TYPE_COLLECTIONS
                else id_type
            )
            rows.append(
                _live_item_row(bpy, row_type, item, library, path, source_version)
            )
    return rows


def _get_failure(code: str, hint: str, **extra: Any) -> dict[str, Any]:
    result: dict[str, Any] = {
        "ok": False,
        "error": code,
        "stage": "get",
        "hint": hint,
    }
    result.update(extra)
    return result


def _parse_get_args(args: Any) -> dict[str, Any]:
    if args is None:
        raise _ListError("invalid_params", "asset_get requires a ref", "get")
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except Exception:
            raise _ListError("invalid_params", "asset_get args must be a JSON object", "get") from None
    if not isinstance(args, dict):
        raise _ListError("invalid_params", "asset_get args must be an object", "get")
    unknown = sorted(set(args) - {"ref"})
    if unknown:
        raise _ListError(
            "invalid_params",
            "asset_get accepts only ref; unexpected field(s): %s" % ", ".join(unknown),
            "get",
        )
    if "ref" not in args:
        raise _ListError("invalid_params", "asset_get requires ref", "get")
    try:
        normalized = ref.validate_ref(args.get("ref"))
    except ref.AssetRefError as exc:
        raise _ListError(exc.code, str(exc), "get") from None
    return {"ref": normalized}


def _get_thumbnail_for_item(item: Any) -> tuple[dict[str, Any], list[str]]:
    start = time.perf_counter()
    try:
        preview = getattr(item, "preview", None)
    except Exception:
        return (
            {
                "available": False,
                "ms": round((time.perf_counter() - start) * 1000.0, 3),
                "reason": "unreadable",
            },
            [],
        )
    if preview is None:
        return (
            {
                "available": False,
                "ms": round((time.perf_counter() - start) * 1000.0, 3),
                "reason": "missing",
            },
            [],
        )
    exported = thumbs.export_preview_png(preview)
    elapsed = round((time.perf_counter() - start) * 1000.0, 3)
    if exported.get("available") and isinstance(exported.get("path"), str):
        return (
            {"available": True, "ms": elapsed},
            [exported["path"]],
        )
    reason = exported.get("reason")
    if reason not in ("missing", "unreadable"):
        reason = "unreadable"
    return (
        {"available": False, "ms": elapsed, "reason": reason},
        [],
    )


def _live_id_for_ref(bpy: Any, normalized: dict[str, Any]) -> Any | None:
    try:
        attr = ref.collection_for(normalized["id_type"])
    except ref.AssetRefError:
        return None
    data = getattr(bpy, "data", None)
    if data is None:
        return None
    try:
        items = _live_collection_items(getattr(data, attr, None))
    except Exception:
        return None
    for item in items:
        if getattr(item, "name", None) != normalized["name"]:
            continue
        if getattr(item, "asset_data", None) is None:
            continue
        return item
    return None


def _resolve_file_path(bpy: Any, normalized: dict[str, Any]) -> tuple[str | None, dict[str, Any] | None]:
    source = normalized["source"]
    library = normalized["library"]
    if source == "essentials" and library is None:
        root = _essentials_root(bpy)
        if not root:
            return None, _get_failure("asset_not_found", "Essentials asset root is unavailable")
        candidates: list[str] = []
        for file_path in _iter_blend_files(root):
            try:
                try:
                    source_version = naming.blend_source_version(file_path)
                except naming.AssetNamingError as exc:
                    if exc.code != "asset_version_unknown":
                        continue
                    source_version = ""
                file_rows = _read_file_rows(bpy, file_path, source, source_version)
            except Exception:
                continue
            for row in file_rows:
                ref_row = row.get("ref") or {}
                if ref_row.get("id_type") == normalized["id_type"] and ref_row.get("name") == normalized["name"]:
                    candidates.append(file_path)
                    break
        unique = sorted(set(candidates))
        if not unique:
            return None, _get_failure("asset_not_found", "Essentials asset was not found")
        if len(unique) > 1:
            return None, _get_failure(
                "invalid_params",
                "Essentials asset name is ambiguous across bundled files: %s" % ", ".join(unique),
            )
        return unique[0], None
    if library is None:
        return None, _get_failure("asset_not_found", "AssetRef library is missing")
    file_path = os.path.abspath(str(library))
    if source == "dsh":
        root = _dsh_root()
        if not root:
            return None, _get_failure(
                "asset_path_invalid",
                "DSH asset root is unavailable; reconnect DSH or set assets.root before asset_get",
            )
        if not ref.is_within_root(root, file_path):
            return None, _get_failure("asset_path_invalid", "asset path escapes the DSH asset root")
    elif source == "user":
        libraries = _registered_user_libraries(bpy)
        if not libraries:
            return None, _get_failure(
                "asset_path_invalid",
                "no registered Blender user asset libraries; register a library before asset_get",
            )
        if not any(ref.is_within_root(entry["path"], file_path) for entry in libraries):
            return None, _get_failure(
                "asset_path_invalid",
                "asset path is not inside a registered Blender user asset library",
            )
    elif source == "essentials":
        root = _essentials_root(bpy)
        if not root:
            return None, _get_failure(
                "asset_path_invalid",
                "Essentials root is unavailable; cannot resolve an explicit Essentials file path",
            )
        if not ref.is_within_root(root, file_path):
            return None, _get_failure("asset_path_invalid", "asset path is outside the Essentials root")
    if not os.path.isfile(file_path):
        return None, _get_failure("asset_not_found", "asset file does not exist: %s" % file_path)
    return file_path, None


def _load_target_item(
    bpy: Any,
    file_path: str,
    normalized: dict[str, Any],
    source_version: str,
) -> tuple[Any | None, list[Any], dict[str, Any] | None]:
    attr = ref.ID_TYPE_COLLECTIONS[normalized["id_type"]]
    loaded: list[Any] = []
    try:
        with bpy.data.libraries.load(file_path, link=True, assets_only=True) as (data_from, data_to):
            names = list(getattr(data_from, attr, None) or [])
            if normalized["name"] not in names:
                return None, loaded, None
            setattr(data_to, attr, [normalized["name"]])
        items = list(getattr(data_to, attr, None) or [])
        loaded.extend(items)
        for item in items:
            if getattr(item, "name", None) != normalized["name"]:
                continue
            if getattr(item, "asset_data", None) is None:
                continue
            return item, loaded, None
        return None, loaded, None
    except Exception as exc:
        current_version = _current_version_label(bpy)
        if _is_version_load_failure(exc, source_version, current_version):
            return (
                None,
                loaded,
                _get_failure(
                    "asset_version_unsupported",
                    "open the asset with a newer Blender version or re-export it from Blender %s"
                    % (current_version or "current"),
                    path=os.path.abspath(file_path),
                    sourceVersion=source_version,
                    currentVersion=current_version,
                ),
            )
        return None, loaded, _get_failure(
            "asset_invalid_file", "asset file could not be read as a blend library"
        )


def _list_scan_failure(code: str, hint: str, errors: list[dict[str, Any]]) -> dict[str, Any]:
    result = _failure(code, hint, "list")
    result["errors"] = errors
    return result


def _row_warning(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "path": row.get("path"),
        "source": row.get("source"),
        "reason": row.get("reason"),
    }


def _load_error_row(
    row_source: str,
    file_path: str,
    source_version: str,
    current_version: str,
    exc: Exception,
) -> dict[str, Any]:
    if _is_version_load_failure(exc, source_version, current_version):
        return _unreadable_row(
            row_source,
            file_path,
            "asset_version_unsupported",
            source_version,
            currentVersion=current_version,
            hint="open the asset with a newer Blender version or re-export it from Blender %s"
            % (current_version or "current"),
        )
    return _unreadable_row(row_source, file_path, "asset_invalid_file", source_version)


def list_assets(args: Any = None) -> dict[str, Any]:
    try:
        parsed = _parse_args(args)
    except _ListError as exc:
        return _failure(exc.code, exc.hint, exc.stage)
    source = parsed["source"]
    import bpy

    rows: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    if source == "current_file":
        try:
            rows = _list_current_file_rows(bpy)
        except Exception as exc:
            return _list_scan_failure(
                "asset_collection_read_failed",
                "无法读取 current_file 资产集合: %s" % _scan_error_text(exc),
                [{"path": "", "error": _scan_error_text(exc)}],
            )
    else:
        try:
            targets = _scan_targets(bpy, parsed)
        except _ListError as exc:
            return _failure(exc.code, exc.hint, exc.stage)
        except Exception as exc:
            return _list_scan_failure(
                "asset_library_read_failed",
                "无法读取资产库配置: %s" % _scan_error_text(exc),
                [{"path": "", "error": _scan_error_text(exc)}],
            )
        if not targets:
            return _empty_result(parsed, source)
        current_file = str(getattr(getattr(bpy, "data", None), "filepath", "") or "")
        current_version = _current_version_label(bpy)
        scan_errors: list[dict[str, Any]] = []
        for row_source, scan_root in targets:
            for file_path in _iter_blend_files(scan_root, scan_errors):
                if current_file and _same_path(file_path, current_file):
                    continue
                try:
                    if os.path.getsize(file_path) == 0:
                        row = _unreadable_row(row_source, file_path, "asset_invalid_file")
                        rows.append(row)
                        warnings.append(_row_warning(row))
                        continue
                except OSError:
                    row = _unreadable_row(row_source, file_path, "asset_invalid_file")
                    rows.append(row)
                    warnings.append(_row_warning(row))
                    continue
                try:
                    source_version = naming.blend_source_version(file_path)
                except naming.AssetNamingError as exc:
                    if exc.code != "asset_version_unknown":
                        row = _unreadable_row(row_source, file_path, "asset_invalid_file")
                        rows.append(row)
                        warnings.append(_row_warning(row))
                        continue
                    source_version = ""
                try:
                    file_rows = _read_file_rows(bpy, file_path, row_source, source_version)
                except Exception as exc:
                    row = _load_error_row(row_source, file_path, source_version, current_version, exc)
                    rows.append(row)
                    warnings.append(_row_warning(row))
                    continue
                rows.extend(file_rows)
        if scan_errors:
            return _list_scan_failure(
                "asset_scan_failed",
                "资产目录读取失败: %s" % scan_errors[0]["error"],
                scan_errors,
            )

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
    result: dict[str, Any] = {
        "ok": True,
        "source": source,
        "items": rows[offset : offset + limit],
        "total": total,
        "limit": limit,
        "offset": offset,
    }
    if warnings:
        result["warnings"] = warnings
    return result

def get_asset(args: Any = None) -> dict[str, Any]:
    try:
        parsed = _parse_get_args(args)
    except _ListError as exc:
        return _failure(exc.code, exc.hint, exc.stage)
    normalized = parsed["ref"]
    import bpy

    if normalized["source"] == "current_file":
        filepath = str(getattr(getattr(bpy, "data", None), "filepath", "") or "")
        if normalized["library"] is not None and filepath:
            if not _same_path(str(normalized["library"]), filepath):
                return _get_failure(
                    "asset_not_found",
                    "current_file AssetRef library does not match the open file",
                )
        item = _live_id_for_ref(bpy, normalized)
        if item is None:
            return _get_failure("asset_not_found", "current-file asset was not found")
        thumbnail, images = _get_thumbnail_for_item(item)
        row = _live_item_row(
            bpy,
            normalized["id_type"],
            item,
            os.path.abspath(filepath) if filepath else None,
            os.path.abspath(filepath) if filepath else "",
            _current_version_label(bpy),
        )
        result: dict[str, Any] = {
            "ok": True,
            "ref": normalized,
            "path": row["path"],
            "id_type": normalized["id_type"],
            "name": normalized["name"],
            "tags": row["tags"],
            "description": row["description"],
            "sourceVersion": row["sourceVersion"],
            "readable": True,
            "thumbnail": thumbnail,
        }
        if images:
            result["images"] = images
        return result

    file_path, path_error = _resolve_file_path(bpy, normalized)
    if path_error is not None:
        return path_error
    assert file_path is not None
    try:
        if os.path.getsize(file_path) == 0:
            return _get_failure("asset_invalid_file", "asset file is empty")
        try:
            source_version = naming.blend_source_version(file_path)
        except naming.AssetNamingError as exc:
            if exc.code != "asset_version_unknown":
                return _get_failure("asset_invalid_file", "asset file has an invalid blend header")
            source_version = ""
    except OSError:
        return _get_failure("asset_invalid_file", "asset file has an invalid blend header")
    target, loaded, load_error = _load_target_item(
        bpy, file_path, normalized, source_version
    )
    try:
        if load_error is not None:
            return load_error
        if target is None:
            return _get_failure("asset_not_found", "asset was not found in the blend file")
        thumbnail, images = _get_thumbnail_for_item(target)
        row = _row_from_item(
            normalized["source"],
            file_path,
            normalized["id_type"],
            target,
            source_version,
        )
        result = {
            "ok": True,
            "ref": normalized,
            "path": row["path"],
            "id_type": normalized["id_type"],
            "name": normalized["name"],
            "tags": row["tags"],
            "description": row["description"],
            "sourceVersion": row["sourceVersion"],
            "readable": True,
            "thumbnail": thumbnail,
        }
        if images:
            result["images"] = images
        return result
    finally:
        _cleanup_loaded(bpy, loaded)
