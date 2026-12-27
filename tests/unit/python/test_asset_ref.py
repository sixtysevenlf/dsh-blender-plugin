"""Task 2.1 pure tests for workflow.asset ref helpers."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.workflow.asset import ref  # noqa: E402

EXPECTED_ID_TYPES = {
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
    "LATTICE": "lattices",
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
    "WORKSPACE": "workspaces",
    "WORLD": "worlds",
}


def test_id_type_collections_exact_36_assetable_blender_types():
    assert len(ref.ID_TYPE_COLLECTIONS) == 36
    assert ref.ID_TYPE_COLLECTIONS == EXPECTED_ID_TYPES
    assert set(ref.ID_TYPE_COLLECTIONS) == set(EXPECTED_ID_TYPES)
    for id_type, collection in ref.ID_TYPE_COLLECTIONS.items():
        assert isinstance(collection, str) and collection
        assert ref.collection_for(id_type) == collection


def test_collection_for_unknown_type_raises_unsupported_asset_type():
    with pytest.raises(ref.AssetRefError) as exc:
        ref.collection_for("NOT_A_BLENDER_TYPE")
    assert exc.value.code == "unsupported_asset_type"


def test_collection_for_non_assetable_blender_types_is_rejected():
    # Blender 4.2.23 BKE_id_can_be_asset() rejects non-linkable IDs: asset_mark() is a no-op.
    for id_type in ("KEY", "LIBRARY", "WINDOWMANAGER"):
        assert id_type not in ref.ID_TYPE_COLLECTIONS
        with pytest.raises(ref.AssetRefError) as exc:
            ref.collection_for(id_type)
        assert exc.value.code == "unsupported_asset_type"


def test_source_whitelist_is_exact_and_frozen():
    assert tuple(ref.SOURCES) == ("dsh", "user", "essentials", "current_file")
    assert ref.SOURCES == ("dsh", "user", "essentials", "current_file")
    with pytest.raises(ref.AssetRefError) as exc:
        ref.validate_ref(
            {"source": "other", "library": None, "id_type": "OBJECT", "name": "Chair"}
        )
    assert exc.value.code == "invalid_params"


def test_validate_ref_accepts_all_four_sources_and_returns_canonical_keys():
    cases = [
        ("dsh", "/tmp/assets", "OBJECT", "Chair"),
        ("user", "C:/Users/me/assets", "MATERIAL", "Red"),
        ("essentials", "/opt/blender/datafiles/assets/smooth_by_angle.blend", "NODETREE", "Smooth by Angle"),
        ("current_file", None, "COLLECTION", "Set"),
    ]
    for source, library, id_type, name in cases:
        raw = {
            "source": source,
            "library": library,
            "id_type": id_type,
            "name": name,
            "tags": ["ignored", 1],
        }
        out = ref.validate_ref(raw)
        assert out == {"source": source, "library": library, "id_type": id_type, "name": name}
        assert set(out) == {"source", "library", "id_type", "name"}


def test_validate_ref_rejects_invalid_shapes_and_values():
    bad = [
        "not-a-dict",
        {"source": "dsh", "library": "/tmp/a", "id_type": "OBJECT"},
        {"source": "dsh", "library": "/tmp/a", "id_type": "OBJECT", "name": "Chair", "extra": 1},
        {"source": "dsh", "library": "/tmp/a", "id_type": "BAD", "name": "Chair"},
        {"source": "other", "library": "/tmp/a", "id_type": "OBJECT", "name": "Chair"},
        {"source": "dsh", "library": None, "id_type": "OBJECT", "name": "Chair"},
        {"source": "dsh", "library": "relative/path", "id_type": "OBJECT", "name": "Chair"},
        {"source": "user", "library": None, "id_type": "OBJECT", "name": "Chair"},
        {"source": "user", "library": 42, "id_type": "OBJECT", "name": "Chair"},
        {"source": "essentials", "library": "", "id_type": "OBJECT", "name": "Chair"},
        {"source": "current_file", "library": 123, "id_type": "OBJECT", "name": "Chair"},
        {"source": "current_file", "library": None, "id_type": "OBJECT", "name": ""},
        {"source": "current_file", "library": None, "id_type": "OBJECT", "name": "   "},
        {"source": "current_file", "library": None, "id_type": "OBJECT", "name": 7},
        {"source": "current_file", "library": None, "id_type": "OBJECT", "name": "x" * 201},
        {"source": "current_file", "library": "relative.blend", "id_type": "OBJECT", "name": "Chair"},
        {"source": "current_file", "library": "x" * 501, "id_type": "OBJECT", "name": "Chair"},
    ]
    for raw in bad:
        with pytest.raises(ref.AssetRefError) as exc:
            ref.validate_ref(raw)
        assert exc.value.code in {"invalid_params", "unsupported_asset_type"}, raw


def test_ref_key_is_stable_and_uses_normalized_identity():
    a = ref.validate_ref(
        {"source": "dsh", "library": "/tmp/assets", "id_type": "OBJECT", "name": "Chair"}
    )
    b = ref.validate_ref(
        {"source": "dsh", "library": "/tmp/assets", "id_type": "OBJECT", "name": "Chair"}
    )
    c = ref.validate_ref(
        {"source": "dsh", "library": "/tmp/other", "id_type": "OBJECT", "name": "Chair"}
    )
    d = ref.validate_ref(
        {"source": "current_file", "library": None, "id_type": "OBJECT", "name": "Chair"}
    )
    assert ref.ref_key(a) == ref.ref_key(b)
    assert ref.ref_key(a) != ref.ref_key(c)
    assert ref.ref_key(a) != ref.ref_key(d)
    assert isinstance(ref.ref_key(a), tuple)


def _dir_link(link: Path, target: Path) -> None:
    try:
        os.symlink(target, link, target_is_directory=True)
        return
    except OSError:
        pass
    if os.name == "nt":
        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(target)],
            capture_output=True,
        )
        assert result.returncode == 0, "could not create junction"
        return
    raise AssertionError("directory symlink creation failed")


def test_realpath_containment_and_traversal_symlink_escape(tmp_path: Path):
    root = tmp_path / "assets"
    inside = root / "sub" / "Chair.blend"
    inside.parent.mkdir(parents=True)
    inside.write_bytes(b"x")
    outside = tmp_path / "outside" / "Evil.blend"
    outside.parent.mkdir(parents=True)
    outside.write_bytes(b"x")

    assert ref.is_within_root(str(root), str(root)) is True
    assert ref.is_within_root(str(root), str(inside)) is True
    assert ref.is_within_root(str(root), str(root / "missing.blend")) is True
    assert ref.assert_within_root(str(root), str(inside)) == os.path.realpath(inside)
    assert ref.is_within_root(str(root), str(outside)) is False
    assert ref.is_within_root(str(root), str(root / ".." / "outside" / "Evil.blend")) is False
    sibling = tmp_path / "assets2" / "x.blend"
    assert ref.is_within_root(str(root), str(sibling)) is False

    link = root / "escape"
    _dir_link(link, outside.parent)
    assert ref.is_within_root(str(root), str(link / "Evil.blend")) is False
    with pytest.raises(ref.AssetRefError) as exc:
        ref.assert_within_root(str(root), str(link / "Evil.blend"))
    assert exc.value.code == "asset_path_invalid"
    with pytest.raises(ref.AssetRefError) as exc2:
        ref.assert_within_root(str(root), str(root / ".." / "outside" / "Evil.blend"))
    assert exc2.value.code == "asset_path_invalid"
