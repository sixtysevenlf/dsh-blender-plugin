"""AssetRef validation, Blender ID type mapping and realpath containment (pure logic)."""
from __future__ import annotations

import ntpath
import os
import posixpath
from typing import Any

SOURCES = ("dsh", "user", "essentials", "current_file")

ID_TYPE_COLLECTIONS: dict[str, str] = {
    "ACTION": "actions",
    "ARMATURE": "armatures",
    "BRUSH": "brushes",
    "CACHEFILE": "cache_files",
    "CAMERA": "cameras",
    "COLLECTION": "collections",
    "CURVE": "curves",
    "CURVES": "hair_curves",
    "FONT": "fonts",
    "GREASEPENCIL": "grease_pencils",
    "GREASEPENCIL_V3": "grease_pencils",
    "IMAGE": "images",
    "KEY": "shape_keys",
    "LATTICE": "lattices",
    "LIBRARY": "libraries",
    "LIGHT": "lights",
    "LIGHT_PROBE": "lightprobes",
    "LINESTYLE": "linestyles",
    "MASK": "masks",
    "MATERIAL": "materials",
    "MESH": "meshes",
    "META": "metaballs",
    "MOVIECLIP": "movieclips",
    "NODETREE": "node_groups",
    "OBJECT": "objects",
    "PAINTCURVE": "paint_curves",
    "PALETTE": "palettes",
    "PARTICLE": "particles",
    "POINTCLOUD": "pointclouds",
    "SCENE": "scenes",
    "SCREEN": "screens",
    "SOUND": "sounds",
    "SPEAKER": "speakers",
    "TEXT": "texts",
    "TEXTURE": "textures",
    "VOLUME": "volumes",
    "WINDOWMANAGER": "window_managers",
    "WORKSPACE": "workspaces",
    "WORLD": "worlds",
}

_ALLOWED_REF_KEYS = frozenset({"source", "library", "id_type", "name", "tags"})


class AssetRefError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(message)


def collection_for(id_type: str) -> str:
    try:
        return ID_TYPE_COLLECTIONS[id_type]
    except (KeyError, TypeError):
        raise AssetRefError(
            "unsupported_asset_type",
            "unsupported Blender asset id_type: %r" % (id_type,),
        ) from None


def _is_absolute_library(value: str) -> bool:
    if not value or "\x00" in value:
        return False
    return bool(posixpath.isabs(value) or ntpath.isabs(value))


def validate_ref(ref: Any) -> dict[str, Any]:
    if not isinstance(ref, dict):
        raise AssetRefError("invalid_params", "AssetRef must be an object")
    if not {"source", "library", "id_type", "name"}.issubset(ref):
        raise AssetRefError("invalid_params", "AssetRef requires source/library/id_type/name")
    unknown = set(ref) - _ALLOWED_REF_KEYS
    if unknown:
        raise AssetRefError("invalid_params", "AssetRef has unknown field(s): %s" % sorted(unknown))
    source = ref.get("source")
    if not isinstance(source, str) or source not in SOURCES:
        raise AssetRefError("invalid_params", "AssetRef source must be one of %s" % (SOURCES,))
    id_type = ref.get("id_type")
    if not isinstance(id_type, str) or id_type not in ID_TYPE_COLLECTIONS:
        raise AssetRefError("unsupported_asset_type", "unsupported Blender asset id_type: %r" % (id_type,))
    name = ref.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 200:
        raise AssetRefError("invalid_params", "AssetRef name must be a non-empty string up to 200 chars")
    library = ref.get("library")
    if library is not None:
        if not isinstance(library, str) or not library or len(library) > 500:
            raise AssetRefError("invalid_params", "AssetRef library must be null or a non-empty path string up to 500 chars")
        if not _is_absolute_library(library):
            raise AssetRefError("invalid_params", "AssetRef library must be an absolute path")
    if source in ("dsh", "user") and library is None:
        raise AssetRefError("invalid_params", "AssetRef %s requires an absolute library path" % source)
    return {"source": source, "library": library, "id_type": id_type, "name": name}


def ref_key(ref: Any) -> tuple[str, str | None, str, str]:
    normalized = validate_ref(ref)
    return (
        normalized["source"],
        normalized["library"],
        normalized["id_type"],
        normalized["name"],
    )


def is_within_root(root: str, target: str) -> bool:
    if not isinstance(root, str) or not root or not isinstance(target, str) or not target:
        return False
    try:
        root_real = os.path.realpath(root)
        target_real = os.path.realpath(target)
        common = os.path.commonpath([root_real, target_real])
    except (OSError, ValueError, TypeError):
        return False
    return os.path.normcase(common) == os.path.normcase(root_real)


def assert_within_root(root: str, target: str) -> str:
    if not is_within_root(root, target):
        raise AssetRefError(
            "asset_path_invalid",
            "asset path escapes asset library root: %s" % (target,),
        )
    return os.path.realpath(target)
