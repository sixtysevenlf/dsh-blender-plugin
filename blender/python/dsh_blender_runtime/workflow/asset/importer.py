"""asset_import: local append/link, Essentials resolution, snapshot rollback."""
from __future__ import annotations

import json
import os
from typing import Any

from . import naming, ref, scan

_ALLOWED_ARGS = frozenset({"ref", "refs", "link"})
_MAX_REFS = 20


def _failure(code: str, hint: str, **extra: Any) -> dict[str, Any]:
    result: dict[str, Any] = {
        "ok": False,
        "error": code,
        "stage": "import",
        "hint": hint,
    }
    result.update(extra)
    return result


def _parse_args(args: Any) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except Exception:
            return None, _failure("invalid_params", "asset_import args must be a JSON object")
    if not isinstance(args, dict):
        return None, _failure("invalid_params", "asset_import args must be an object")
    unknown = sorted(set(args) - _ALLOWED_ARGS)
    if unknown:
        return None, _failure(
            "invalid_params",
            "asset_import does not accept field(s): %s" % ", ".join(unknown),
        )
    link = args.get("link", False)
    if not isinstance(link, bool):
        return None, _failure("invalid_params", "asset_import link must be boolean")
    has_ref = "ref" in args
    has_refs = "refs" in args
    if has_ref == has_refs:
        return None, _failure("invalid_params", "pass exactly one of ref or refs")
    single = has_ref
    raw_refs = [args.get("ref")] if single else args.get("refs")
    if not single:
        if not isinstance(raw_refs, list) or not raw_refs:
            return None, _failure("invalid_params", "asset_import refs must be a non-empty list")
        if len(raw_refs) > _MAX_REFS:
            return None, _failure(
                "asset_too_many",
                "asset_import accepts at most %d refs (got %d)" % (_MAX_REFS, len(raw_refs)),
            )
    normalized: list[dict[str, Any]] = []
    for raw in raw_refs:
        try:
            normalized.append(ref.validate_ref(raw))
        except ref.AssetRefError as exc:
            return None, _failure("invalid_params", str(exc))
    return {"refs": normalized, "link": link, "single": single}, None


def _collection_items(coll: Any) -> list[Any]:
    if coll is None:
        return []
    values = getattr(coll, "values", None)
    try:
        if callable(values):
            return list(values())
        return list(coll)
    except Exception:
        return []


def _item_key(item: Any) -> Any:
    pointer = getattr(item, "as_pointer", None)
    if callable(pointer):
        try:
            return ("ptr", int(pointer()))
        except Exception:
            pass
    return ("id", id(item))


def _attribute_names() -> list[str]:
    return sorted(set(ref.ID_TYPE_COLLECTIONS.values()) | {"libraries"})


def _snapshot_data(bpy: Any) -> dict[str, dict[Any, Any]]:
    data = getattr(bpy, "data", None)
    snapshot: dict[str, dict[Any, Any]] = {}
    if data is None:
        return snapshot
    for attr in _attribute_names():
        items = _collection_items(getattr(data, attr, None))
        snapshot[attr] = {_item_key(item): item for item in items}
    return snapshot


def _new_items(snapshot: dict[str, dict[Any, Any]], bpy: Any) -> dict[str, list[Any]]:
    data = getattr(bpy, "data", None)
    new: dict[str, list[Any]] = {}
    if data is None:
        return new
    for attr in _attribute_names():
        before = snapshot.get(attr, {})
        for item in _collection_items(getattr(data, attr, None)):
            if _item_key(item) not in before:
                new.setdefault(attr, []).append(item)
    return new


def _rollback(bpy: Any, snapshot: dict[str, dict[Any, Any]]) -> None:
    data = getattr(bpy, "data", None)
    if data is None:
        return
    new = _new_items(snapshot, bpy)
    libraries = new.pop("libraries", [])
    items: list[Any] = []
    for attr in sorted(new):
        items.extend(new[attr])
    if items:
        batch_remove = getattr(data, "batch_remove", None)
        if callable(batch_remove):
            try:
                batch_remove(items)
            except Exception:
                pass
        for attr in sorted(new):
            collection = getattr(data, attr, None)
            remove = getattr(collection, "remove", None)
            if not callable(remove):
                continue
            for item in reversed(new[attr]):
                try:
                    if _item_key(item) in {_item_key(existing) for existing in _collection_items(collection)}:
                        remove(item)
                except Exception:
                    pass
    for library in libraries:
        remove = getattr(getattr(data, "libraries", None), "remove", None)
        if callable(remove):
            try:
                remove(library)
            except Exception:
                pass


def _current_live_asset(bpy: Any, normalized: dict[str, Any]) -> Any | None:
    try:
        attr = ref.collection_for(normalized["id_type"])
    except ref.AssetRefError:
        return None
    collection = getattr(getattr(bpy, "data", None), attr, None)
    for item in _collection_items(collection):
        if getattr(item, "name", None) != normalized["name"]:
            continue
        if getattr(item, "asset_data", None) is None:
            continue
        return item
    return None


def _path_invalid(hint: str, file_path: str) -> dict[str, Any]:
    return _failure("asset_path_invalid", hint, path=file_path)


def _check_explicit_authority(bpy: Any, source: str, file_path: str) -> dict[str, Any] | None:
    if source == "dsh":
        root = scan._dsh_root()
        if not root:
            return _path_invalid(
                "DSH asset root is unavailable; reconnect DSH or set assets.root before asset_import",
                file_path,
            )
        if not ref.is_within_root(root, file_path):
            return _path_invalid("asset path escapes the DSH asset root", file_path)
    elif source == "user":
        libraries = scan._registered_user_libraries(bpy)
        if not libraries:
            return _path_invalid(
                "no registered Blender user asset libraries; register a library before asset_import",
                file_path,
            )
        if not any(ref.is_within_root(entry["path"], file_path) for entry in libraries):
            return _path_invalid(
                "asset path is outside registered Blender user asset libraries", file_path
            )
    elif source == "essentials":
        root = scan._essentials_root(bpy)
        if not root:
            return _path_invalid(
                "Essentials root is unavailable; cannot resolve an explicit Essentials file path",
                file_path,
            )
        if not ref.is_within_root(root, file_path):
            return _path_invalid("asset path is outside the Essentials root", file_path)
    return None


def _resolve_file_path(bpy: Any, normalized: dict[str, Any]) -> tuple[str | None, dict[str, Any] | None]:
    source = normalized["source"]
    library = normalized["library"]
    if source == "essentials" and library is None:
        root = scan._essentials_root(bpy)
        if not root:
            return None, _failure("asset_not_found", "Essentials asset root is unavailable")
        attr = ref.ID_TYPE_COLLECTIONS[normalized["id_type"]]
        candidates: list[str] = []
        for file_path in scan._iter_blend_files(root):
            try:
                with bpy.data.libraries.load(
                    file_path, link=True, assets_only=True
                ) as (data_from, _data_to):
                    names = list(getattr(data_from, attr, None) or [])
                    if normalized["name"] in names:
                        candidates.append(file_path)
            except Exception:
                continue
        unique = sorted(set(candidates))
        if not unique:
            return None, _failure(
                "asset_not_found",
                "Essentials asset %s %r was not found in the bundled root"
                % (normalized["id_type"], normalized["name"]),
            )
        if len(unique) > 1:
            return None, _failure(
                "invalid_params",
                "Essentials asset %s %r is ambiguous across bundled files: %s"
                % (normalized["id_type"], normalized["name"], ", ".join(unique)),
            )
        return unique[0], None
    if library is None:
        return None, _failure("asset_not_found", "AssetRef library is missing")
    file_path = os.path.abspath(str(library))
    error = _check_explicit_authority(bpy, source, file_path)
    if error is not None:
        return None, error
    if not os.path.isfile(file_path):
        return None, _failure("asset_not_found", "asset file does not exist: %s" % file_path)
    return file_path, None

def _version_failure(bpy: Any, file_path: str, source_version: str) -> dict[str, Any]:
    current_version = scan._current_version_label(bpy)
    return _failure(
        "asset_version_unsupported",
        "open the asset with a newer Blender version or re-export it from Blender %s"
        % (current_version or "current"),
        path=file_path,
        sourceVersion=source_version,
        currentVersion=current_version,
    )


def _file_version_precheck(
    bpy: Any, normalized: dict[str, Any]
) -> tuple[str | None, str | None, dict[str, Any] | None]:
    file_path, error = _resolve_file_path(bpy, normalized)
    if error is not None:
        return None, None, error
    assert file_path is not None
    try:
        if os.path.getsize(file_path) == 0:
            return None, None, _failure("asset_invalid_file", "asset file is empty", path=file_path)
        try:
            source_version = naming.blend_source_version(file_path)
        except naming.AssetNamingError as exc:
            if exc.code != "asset_version_unknown":
                return None, None, _failure(
                    "asset_invalid_file", "asset file has an invalid blend header", path=file_path
                )
            source_version = ""
    except OSError:
        return None, None, _failure(
            "asset_invalid_file", "asset file has an invalid blend header", path=file_path
        )
    return file_path, source_version, None


def _import_one_file(
    bpy: Any,
    normalized: dict[str, Any],
    link: bool,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    file_path, source_version, error = _file_version_precheck(bpy, normalized)
    if error is not None:
        return None, error
    assert file_path is not None and source_version is not None
    attr = ref.ID_TYPE_COLLECTIONS[normalized["id_type"]]
    assigned = False
    missing = False
    try:
        with bpy.data.libraries.load(
            file_path, link=link, assets_only=True
        ) as (data_from, data_to):
            names = list(getattr(data_from, attr, None) or [])
            if normalized["name"] not in names:
                missing = True
            else:
                setattr(data_to, attr, [normalized["name"]])
                assigned = True
        if missing:
            return None, _failure(
                "asset_not_found",
                "asset %s %r was not found in %s"
                % (normalized["id_type"], normalized["name"], file_path),
            )
        if assigned:
            target_items = list(getattr(data_to, attr, None) or [])
            return {
                "target_items": target_items,
                "file_path": file_path,
                "normalized": normalized,
                "linked": link,
            }, None
        return None, _failure("asset_import_failed", "asset load produced no data")
    except Exception as exc:
        if not assigned:
            current_version = scan._current_version_label(bpy)
            if scan._is_version_load_failure(exc, source_version, current_version):
                return None, _version_failure(bpy, file_path, source_version)
            return None, _failure(
                "asset_invalid_file",
                "asset file could not be loaded as a blend library",
                path=file_path,
            )
        return None, _failure(
            "asset_import_failed",
            "asset import failed and was rolled back: %s" % exc,
        )


def _actual_names(
    bpy: Any,
    asset_snapshot: dict[str, dict[Any, Any]],
    target_items: list[Any],
) -> tuple[list[str], list[str]]:
    target_names: list[str] = []
    for item in target_items:
        name = getattr(item, "name", None)
        if isinstance(name, str) and name not in target_names:
            target_names.append(name)
    new = _new_items(asset_snapshot, bpy)
    other: list[str] = []
    for attr in sorted(new):
        if attr == "libraries":
            continue
        for item in new[attr]:
            name = getattr(item, "name", None)
            if isinstance(name, str) and name not in target_names and name not in other:
                other.append(name)
    other.sort()
    return target_names + other, target_names


def import_assets(args: Any = None) -> dict[str, Any]:
    parsed, error = _parse_args(args)
    if error is not None:
        return error
    assert parsed is not None
    normalized_refs: list[dict[str, Any]] = parsed["refs"]
    link: bool = parsed["link"]
    single: bool = parsed["single"]
    import bpy

    request_snapshot = _snapshot_data(bpy)
    imported: list[dict[str, Any]] = []

    def finish_failure(failure: dict[str, Any]) -> dict[str, Any]:
        _rollback(bpy, request_snapshot)
        return failure

    for normalized in normalized_refs:
        if normalized["source"] == "current_file":
            if _current_live_asset(bpy, normalized) is None:
                return finish_failure(
                    _failure(
                        "asset_not_found",
                        "current-file asset %s %r was not found"
                        % (normalized["id_type"], normalized["name"]),
                    )
                )
            if single:
                return {
                    "ok": True,
                    "status": "asset_already_in_scene",
                    "name": normalized["name"],
                    "id_type": normalized["id_type"],
                    "ref": normalized,
                }
            imported.append(
                {
                    "requestedName": normalized["name"],
                    "actualNames": [normalized["name"]],
                    "renamed": False,
                    "linked": False,
                    "status": "asset_already_in_scene",
                }
            )
            continue
        asset_snapshot = _snapshot_data(bpy)
        loaded, load_error = _import_one_file(bpy, normalized, link)
        if load_error is not None:
            return finish_failure(load_error)
        assert loaded is not None
        target_items = loaded["target_items"]
        if not target_items:
            return finish_failure(
                _failure(
                    "asset_import_failed",
                    "asset import produced no target data block for %s %r"
                    % (normalized["id_type"], normalized["name"]),
                )
            )
        actual_names, target_names = _actual_names(bpy, asset_snapshot, target_items)
        imported.append(
            {
                "requestedName": normalized["name"],
                "actualNames": actual_names,
                "renamed": bool(
                    target_names and normalized["name"] not in target_names
                ),
                "linked": bool(link),
            }
        )
    return {"ok": True, "imported": imported}
