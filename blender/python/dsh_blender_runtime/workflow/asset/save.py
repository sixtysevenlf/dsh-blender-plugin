"""Asset save core, atomic no-overwrite placement and provider seam."""
from __future__ import annotations

import json
import os
import time
import uuid
from dataclasses import dataclass
from typing import Any, Callable, Optional

from . import naming, ref, thumbs


@dataclass(frozen=True)
class SaveTarget:
    libraryName: str
    libraryRoot: str
    subfolder: str
    libraryDir: str
    source: str


_PROVIDER: Optional[Callable[[], Any]] = None
_ALLOWED_SAVE_ARGS = frozenset(
    {
        "object",
        "material",
        "collection",
        "id_type",
        "name",
        "description",
        "tags",
        "thumbnail",
    }
)
_CONVENIENCE_TYPES = {
    "object": "OBJECT",
    "material": "MATERIAL",
    "collection": "COLLECTION",
}


class _SaveFailure(Exception):
    def __init__(self, code: str, hint: str, stage: str = "save", **details: Any):
        self.code = code
        self.hint = hint
        self.stage = stage
        self.details = details
        super().__init__(hint)


def _failure(code: str, hint: str, stage: str = "save", **details: Any) -> dict[str, Any]:
    out: dict[str, Any] = {
        "ok": False,
        "error": code,
        "stage": stage,
        "hint": hint,
    }
    if details:
        out["details"] = details
    return out


def _error_from_failure(exc: _SaveFailure) -> dict[str, Any]:
    return _failure(exc.code, exc.hint, exc.stage, **exc.details)


def _field(target: Any, name: str, default: Any = None) -> Any:
    if isinstance(target, dict):
        return target.get(name, default)
    return getattr(target, name, default)


def _absolute_path(value: Any) -> bool:
    if not isinstance(value, str) or not value or "\x00" in value:
        return False
    return os.path.isabs(value)


def _normalize_target(target: Any) -> dict[str, str]:
    if target is None:
        raise _SaveFailure(
            "asset_library_unavailable",
            "AssetSaveTargetProvider returned no target; choose a writable asset library",
        )
    library_name = _field(target, "libraryName")
    library_root = _field(target, "libraryRoot")
    subfolder = _field(target, "subfolder", "")
    library_dir = _field(target, "libraryDir")
    source = _field(target, "source")
    if not isinstance(library_name, str) or not library_name:
        raise _SaveFailure("asset_library_unavailable", "save target has no libraryName")
    if not _absolute_path(library_root) or not _absolute_path(library_dir):
        raise _SaveFailure(
            "asset_library_unavailable",
            "save target libraryRoot/libraryDir must be absolute paths",
        )
    if not isinstance(subfolder, str):
        raise _SaveFailure("asset_library_unavailable", "save target subfolder must be a string")
    if source not in ("dsh", "user"):
        raise _SaveFailure(
            "asset_library_readonly",
            "asset save target must be a writable dsh or user library",
        )
    if not ref.is_within_root(library_root, library_dir):
        raise _SaveFailure(
            "asset_library_unavailable",
            "save target libraryDir escapes libraryRoot",
        )
    return {
        "libraryName": library_name,
        "libraryRoot": library_root,
        "subfolder": subfolder,
        "libraryDir": library_dir,
        "source": source,
    }


def register_target_provider(provider: Optional[Callable[[], Any]]):
    """Register (replace) the single asset save target resolver. Idempotent."""
    if provider is not None and not callable(provider):
        raise TypeError("asset save target provider must be callable or None")
    global _PROVIDER
    _PROVIDER = provider
    return provider


def get_registered_provider() -> Optional[Callable[[], Any]]:
    return _PROVIDER


def _provider_result(result: Any) -> dict[str, str] | dict[str, Any]:
    if isinstance(result, dict):
        if result.get("ok") is False:
            out = dict(result)
            out["ok"] = False
            out["error"] = str(out.get("error") or "asset_library_unavailable")
            out["stage"] = str(out.get("stage") or "save")
            out["hint"] = str(out.get("hint") or "asset save target is not writable")
            return out
        if "target" in result:
            result = result.get("target")
    return _normalize_target(result)


def save_via_provider(args: Any) -> dict[str, Any]:
    provider = get_registered_provider()
    if provider is None:
        return _failure(
            "asset_library_unavailable",
            "no AssetSaveTargetProvider registered; save in Blender GUI or use a writable library resolver",
        )
    try:
        result = provider()
    except _SaveFailure as exc:
        return _error_from_failure(exc)
    except Exception as exc:
        return _failure(
            "asset_library_unavailable",
            "asset save target resolver failed: %s" % (str(exc).strip() or exc.__class__.__name__),
        )
    try:
        normalized = _provider_result(result)
    except _SaveFailure as exc:
        return _error_from_failure(exc)
    if normalized.get("ok") is False:
        return normalized  # type: ignore[return-value]
    return save_core(args, normalized)


def _parse_save_args(args: Any) -> dict[str, Any]:
    if args is None:
        args = {}
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except Exception:
            raise _SaveFailure("invalid_params", "asset_save args must be a JSON object") from None
    if not isinstance(args, dict):
        raise _SaveFailure("invalid_params", "asset_save args must be an object")
    unknown = sorted(set(args) - _ALLOWED_SAVE_ARGS)
    if unknown:
        raise _SaveFailure(
            "invalid_params",
            "asset_save does not accept field(s): %s" % ", ".join(unknown),
        )
    return args


def _resolve_asset(args: dict[str, Any]) -> dict[str, Any]:
    convenience = [key for key in _CONVENIENCE_TYPES if key in args]
    explicit = "id_type" in args or "name" in args
    if len(convenience) > 1:
        raise _SaveFailure("invalid_params", "asset_save accepts only one of object/material/collection")
    if convenience and explicit:
        raise _SaveFailure(
            "invalid_params",
            "asset_save accepts either a convenience ID or id_type+name, not both",
        )
    if convenience:
        key = convenience[0]
        value = args.get(key)
        if isinstance(value, (list, tuple)):
            if len(value) != 1:
                raise _SaveFailure(
                    "invalid_params",
                    "asset_save requires exactly one selected %s" % key,
                )
            value = value[0]
        if not isinstance(value, str) or not value.strip():
            raise _SaveFailure("invalid_params", "asset_save %s must be a non-empty name" % key)
        id_type = _CONVENIENCE_TYPES[key]
        name = value
    elif explicit:
        id_type = args.get("id_type")
        name = args.get("name")
        if not isinstance(id_type, str) or not id_type:
            raise _SaveFailure("invalid_params", "asset_save id_type must be a non-empty string")
        if not isinstance(name, str) or not name.strip():
            raise _SaveFailure("invalid_params", "asset_save name must be a non-empty string")
    else:
        raise _SaveFailure(
            "invalid_params",
            "asset_save requires object/material/collection or id_type+name",
        )
    try:
        collection_name = ref.collection_for(id_type)
    except ref.AssetRefError as exc:
        raise _SaveFailure(exc.code, str(exc)) from None
    description = args.get("description")
    if description is not None and not isinstance(description, str):
        raise _SaveFailure("invalid_params", "asset_save description must be a string")
    tags = args.get("tags")
    if tags is not None:
        if not isinstance(tags, (list, tuple)) or any(not isinstance(tag, str) for tag in tags):
            raise _SaveFailure("invalid_params", "asset_save tags must be a list of strings")
        tags = list(dict.fromkeys(tags))
    thumbnail = args.get("thumbnail", True)
    if not isinstance(thumbnail, bool):
        raise _SaveFailure("invalid_params", "asset_save thumbnail must be boolean")
    return {
        "id_type": id_type,
        "name": name,
        "collection": collection_name,
        "description": description,
        "tags": tags,
        "thumbnail": thumbnail,
    }


def _lookup_id(id_type: str, name: str, collection_name: str) -> Any:
    import bpy

    collection = getattr(getattr(bpy, "data", None), collection_name, None)
    if collection is None:
        raise _SaveFailure(
            "unsupported_asset_type",
            "Blender data has no collection %s for %s" % (collection_name, id_type),
        )
    item = None
    try:
        item = collection.get(name)
    except Exception:
        item = None
    if item is None:
        try:
            item = collection[name]
        except Exception:
            item = None
    if item is None:
        raise _SaveFailure(
            "asset_not_found",
            "no %s named %r in bpy.data.%s" % (id_type, name, collection_name),
        )
    mark = getattr(item, "asset_mark", None)
    if getattr(item, "asset_data", None) is None:
        if not callable(mark):
            raise _SaveFailure(
                "unsupported_asset_type",
                "%s %r cannot be marked as an asset in this Blender version" % (id_type, name),
            )
        try:
            mark()
        except Exception as exc:
            raise _SaveFailure(
                "unsupported_asset_type",
                "%s %r cannot be marked as an asset: %s"
                % (id_type, name, str(exc).strip() or exc.__class__.__name__),
            ) from None
    if getattr(item, "asset_data", None) is None:
        raise _SaveFailure(
            "unsupported_asset_type",
            "%s %r has no asset metadata after asset_mark" % (id_type, name),
        )
    return item


def _apply_metadata(item: Any, description: Optional[str], tags: Optional[list[str]]) -> None:
    asset_data = getattr(item, "asset_data", None)
    if asset_data is None:
        return
    try:
        if description is not None:
            asset_data.description = description
        if tags is not None:
            tag_collection = getattr(asset_data, "tags", None)
            if tag_collection is not None:
                try:
                    for existing in list(tag_collection):
                        try:
                            tag_collection.remove(existing)
                        except Exception:
                            pass
                except TypeError:
                    pass
                for tag in tags:
                    try:
                        tag_collection.new(tag)
                    except Exception:
                        pass
    except Exception:
        pass


def _same_path(a: str, b: str) -> bool:
    if not a or not b:
        return False
    try:
        return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))
    except OSError:
        return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def _target_exists(library_dir: str) -> Callable[[str], bool]:
    return lambda filename: os.path.exists(os.path.join(library_dir, filename))


def _ensure_library_dir(library_dir: str) -> None:
    try:
        os.makedirs(library_dir, exist_ok=True)
    except OSError as exc:
        raise _SaveFailure(
            "asset_library_unavailable",
            "cannot create asset library directory %s: %s" % (library_dir, exc),
        ) from None
    if not os.path.isdir(library_dir):
        raise _SaveFailure(
            "asset_library_unavailable",
            "asset library path is not a directory: %s" % (library_dir,),
        )


def _source_version_for_saved(bpy: Any, target_path: str) -> str:
    try:
        return naming.blend_source_version(target_path)
    except naming.AssetNamingError:
        version_string = str(getattr(getattr(bpy, "app", None), "version_string", "") or "")
        source_version = version_string.split()[0] if version_string else ""
        parts = source_version.split(".")
        if len(parts) >= 2:
            source_version = "%s.%s" % (parts[0], parts[1])
        return source_version


def _save_success(
    normalized_target: dict[str, str],
    resolved: dict[str, Any],
    target_path: str,
    source_version: str,
    thumb: dict[str, Any],
    warnings: list[dict[str, str]],
    started: float,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "ok": True,
        "ref": {
            "source": normalized_target["source"],
            "library": target_path,
            "id_type": resolved["id_type"],
            "name": resolved["name"],
        },
        "path": target_path,
        "id_type": resolved["id_type"],
        "name": resolved["name"],
        "sourceVersion": source_version,
        "thumbnail": thumb,
        "elapsedMs": round(max(0.0, (time.perf_counter() - started) * 1000.0), 3),
    }
    if warnings:
        result["warnings"] = warnings
    return result


def save_core(args: Any, target: Any) -> dict[str, Any]:
    """Write one asset into the explicit SaveTarget without reading addon prefs."""
    started = time.perf_counter()
    temp_path: Optional[str] = None
    reserved_target: Optional[str] = None
    try:
        data = _parse_save_args(args)
        normalized_target = _normalize_target(target)
        resolved = _resolve_asset(data)
        import bpy

        library_dir = os.path.abspath(normalized_target["libraryDir"])
        _ensure_library_dir(library_dir)
        base_path = os.path.join(library_dir, naming.asset_filename(resolved["name"]))
        current_file = getattr(getattr(bpy, "data", None), "filepath", "") or ""
        if current_file and _same_path(base_path, str(current_file)):
            raise _SaveFailure(
                "asset_path_invalid",
                "refusing to overwrite the currently open .blend file: %s" % (base_path,),
            )
        item = _lookup_id(resolved["id_type"], resolved["name"], resolved["collection"])
        _apply_metadata(item, resolved["description"], resolved["tags"])
        try:
            filename = naming.choose_filename(
                resolved["name"],
                _target_exists(library_dir),
            )
        except naming.AssetNamingError as exc:
            raise _SaveFailure(exc.code, str(exc)) from None
        target_path = os.path.join(library_dir, filename)
        if current_file and _same_path(target_path, str(current_file)):
            raise _SaveFailure(
                "asset_path_invalid",
                "refusing to overwrite the currently open .blend file: %s" % (target_path,),
            )
        thumb = thumbs.generate_thumbnail(item, enabled=bool(resolved["thumbnail"]))
        temp_path = os.path.join(
            library_dir,
            ".tmp-%s.blend" % uuid.uuid4().hex,
        )
        try:
            bpy.data.libraries.write(temp_path, {item}, fake_user=True)
        except Exception as exc:
            raise _SaveFailure(
                "asset_save_failed",
                "Blender failed to write asset data: %s" % (str(exc).strip() or exc.__class__.__name__),
            ) from None
        warnings: list[dict[str, str]] = []
        placed = False
        try:
            os.link(temp_path, target_path)
            placed = True
        except FileExistsError:
            raise _SaveFailure(
                "asset_exists_race",
                "target appeared while saving: %s" % (target_path,),
            ) from None
        except OSError as link_error:
            try:
                fd = os.open(target_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
            except FileExistsError:
                raise _SaveFailure(
                    "asset_exists_race",
                    "target appeared while saving: %s" % (target_path,),
                ) from None
            except OSError as open_error:
                raise _SaveFailure(
                    "asset_save_failed",
                    "cannot reserve asset target %s: %s" % (target_path, open_error),
                ) from None
            try:
                os.close(fd)
            except OSError:
                pass
            reserved_target = target_path
            try:
                os.replace(temp_path, target_path)
                temp_path = None
                placed = True
                reserved_target = None
            except Exception as exc:
                raise _SaveFailure(
                    "asset_save_failed",
                    "cannot move asset temp into place (link failed: %s): %s" % (link_error, exc),
                ) from None
        if placed and temp_path is not None:
            try:
                os.unlink(temp_path)
                temp_path = None
            except OSError as exc:
                warnings.append({"code": "temp_cleanup_failed", "message": str(exc)})
        source_version = _source_version_for_saved(bpy, target_path)
        return _save_success(normalized_target, resolved, target_path, source_version, thumb, warnings, started)
    except _SaveFailure as exc:
        _cleanup_paths(temp_path, reserved_target)
        return _error_from_failure(exc)
    except Exception as exc:
        _cleanup_paths(temp_path, reserved_target)
        return _failure(
            "asset_save_failed",
            "asset_save failed: %s" % (str(exc).strip() or exc.__class__.__name__),
        )


def _cleanup_paths(temp_path: Optional[str], reserved_target: Optional[str]) -> None:
    if temp_path:
        try:
            os.unlink(temp_path)
        except OSError:
            pass
    if reserved_target:
        try:
            os.unlink(reserved_target)
        except OSError:
            pass
