"""Task 2.7 unit tests for asset_get metadata/thumbnail objects and temporary PNG output."""
from __future__ import annotations

import importlib
import json
import os
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

scan = importlib.import_module("dsh_blender_runtime.workflow.asset.scan")
ref_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.ref")
facts = importlib.import_module("dsh_blender_runtime.kernel.facts")


class FakeTags(list):
    def new(self, name):
        tag = SimpleNamespace(name=name)
        self.append(tag)
        return tag


class FakePreview:
    def __init__(self, pixels=None, image_size=(128, 128), fail=False):
        self.image_size = image_size
        self._pixels = pixels if pixels is not None else [0.5] * (128 * 128 * 4)
        self._fail = fail

    @property
    def image_pixels_float(self):
        if self._fail:
            raise RuntimeError("preview pixels unreadable")
        return self._pixels


class FakeLoadedID:
    def __init__(self, id_type, name, *, tags=(), description="", preview="embedded"):
        self.id_type = id_type
        self.name = name
        self.asset_data = SimpleNamespace(
            description=description,
            tags=FakeTags(SimpleNamespace(name=t) for t in tags),
        )
        if preview == "missing":
            self.preview = None
        elif preview == "unreadable":
            self.preview = FakePreview(fail=True)
        elif isinstance(preview, FakePreview):
            self.preview = preview
        else:
            self.preview = FakePreview()

    def asset_clear(self):
        raise AssertionError("must not clear live asset")


class FakeDataFrom:
    def __init__(self, assets):
        for attr, id_type in _ATTR_ID_TYPES.items():
            setattr(self, attr, [a["name"] for a in assets if a["id_type"] == id_type])


class FakeDataTo:
    def __init__(self, assets):
        object.__setattr__(self, "_assets", assets)
        object.__setattr__(self, "_asked", {})

    def __setattr__(self, name, value):
        if name.startswith("_"):
            object.__setattr__(self, name, value)
        else:
            object.__setattr__(self, name, value)
            self._asked[name] = list(value)

    def materialize(self):
        for attr, names in self._asked.items():
            id_type = _ATTR_ID_TYPES.get(attr, attr)
            items = []
            for name in names:
                spec = next(a for a in self._assets if a["name"] == name and a["id_type"] == id_type)
                items.append(
                    FakeLoadedID(
                        id_type,
                        name,
                        tags=spec.get("tags", ()),
                        description=spec.get("description", ""),
                        preview=spec.get("preview", "embedded"),
                    )
                )
            setattr(self, attr, items)


class FakeLoadContext:
    def __init__(self, path, assets, errors):
        self.path = str(path)
        self._assets = assets
        self._errors = errors

    def __enter__(self):
        if self.path in self._errors:
            raise self._errors[self.path]
        self.data_from = FakeDataFrom(self._assets)
        self.data_to = FakeDataTo(self._assets)
        return self.data_from, self.data_to

    def __exit__(self, exc_type, exc, tb):
        if exc_type is None:
            self.data_to.materialize()
        return False


class FakeLibraries:
    def __init__(self, registry, errors):
        self.registry = registry
        self.errors = errors
        self.loads = []
        self.removed = []

    def load(self, path, link=True, assets_only=True):
        key = str(Path(path))
        self.loads.append({"path": key, "link": link, "assets_only": assets_only})
        return FakeLoadContext(key, self.registry.get(key, []), self.errors)

    def remove(self, library):
        self.removed.append(library)


class FakeLiveID:
    def __init__(self, id_type, name, *, tags=(), description="", preview="embedded"):
        self.id_type = id_type
        self.name = name
        self.asset_data = SimpleNamespace(
            description=description,
            tags=FakeTags(SimpleNamespace(name=t) for t in tags),
        )
        if preview == "missing":
            self.preview = None
        elif preview == "unreadable":
            self.preview = FakePreview(fail=True)
        else:
            self.preview = FakePreview()
        self.asset_clear_calls = 0

    def asset_clear(self):
        self.asset_clear_calls += 1


_ATTR_ID_TYPES = {
    "actions": "ACTION",
    "armatures": "ARMATURE",
    "brushes": "BRUSH",
    "cache_files": "CACHEFILE",
    "cameras": "CAMERA",
    "collections": "COLLECTION",
    "curves": "CURVE",
    "hair_curves": "CURVES",
    "fonts": "FONT",
    "grease_pencils": "GREASEPENCIL_V3",
    "images": "IMAGE",
    "shape_keys": "KEY",
    "lattices": "LATTICE",
    "libraries": "LIBRARY",
    "lights": "LIGHT",
    "lightprobes": "LIGHT_PROBE",
    "linestyles": "LINESTYLE",
    "masks": "MASK",
    "materials": "MATERIAL",
    "meshes": "MESH",
    "metaballs": "META",
    "movieclips": "MOVIECLIP",
    "node_groups": "NODETREE",
    "objects": "OBJECT",
    "paint_curves": "PAINTCURVE",
    "palettes": "PALETTE",
    "particles": "PARTICLE",
    "pointclouds": "POINTCLOUD",
    "scenes": "SCENE",
    "screens": "SCREEN",
    "sounds": "SOUND",
    "speakers": "SPEAKER",
    "texts": "TEXT",
    "textures": "TEXTURE",
    "volumes": "VOLUME",
    "window_managers": "WINDOWMANAGER",
    "workspaces": "WORKSPACE",
    "worlds": "WORLD",
}


def _write_blend(path: Path, header: bytes = b"BLENDER-v402") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(header + b"payload")
    return path


def _setup(monkeypatch, tmp_path, registry=None):
    errors = {}
    fake = SimpleNamespace(
        data=SimpleNamespace(
            filepath="",
            libraries=FakeLibraries(registry or {}, errors),
            batch_remove=lambda items: None,
        ),
        app=SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23)),
        context=SimpleNamespace(
            preferences=SimpleNamespace(filepaths=SimpleNamespace(asset_libraries=[]))
        ),
    )
    for attr in set(ref_mod.ID_TYPE_COLLECTIONS.values()):
        if attr == "libraries":
            continue
        setattr(fake.data, attr, SimpleNamespace(values=lambda: [], get=lambda name, default=None: default))
    monkeypatch.setitem(sys.modules, "bpy", fake)
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=str(tmp_path / "assets")))
    return fake, errors


def _add_file_asset(fake, errors, tmp_path, name, specs, header=b"BLENDER-v402"):
    file_path = _write_blend(tmp_path / "assets" / f"{name}.blend", header)
    fake.data.libraries.registry[str(file_path)] = specs
    return file_path


def _future_specs(name="FutureAsset"):
    return [{
        "id_type": "OBJECT",
        "name": name,
        "tags": ["future"],
        "description": "future asset",
        "preview": "embedded",
    }]


def _generic_load_error(path):
    return OSError("Error: Failed to read blend file '%s', not a blend file" % path)


def _assert_get_version_context(result, path, current_version="4.2"):
    assert result["ok"] is False, result
    assert result["error"] == "asset_version_unsupported", result
    assert result["stage"] == "get", result
    assert result["path"] == str(path)
    assert result["sourceVersion"] == "5.2"
    assert result["currentVersion"] == current_version
    hint = result.get("hint")
    assert isinstance(hint, str) and hint.strip()
    lowered = hint.lower()
    assert "not a blend" not in lowered
    assert "failed to read blend file" not in lowered
    assert "ref" not in result and "images" not in result and "thumbnail" not in result


def _png_parts(path: Path):
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos = 8
    chunks = []
    while pos < len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        kind = data[pos + 4 : pos + 8]
        body = data[pos + 8 : pos + 8 + length]
        crc = struct.unpack(">I", data[pos + 8 + length : pos + 12 + length])[0]
        assert zlib.crc32(kind + body) & 0xFFFFFFFF == crc
        chunks.append((kind, body))
        pos += 12 + length
    assert chunks[-1][0] == b"IEND"
    ihdr = next(body for kind, body in chunks if kind == b"IHDR")
    width, height, bit_depth, color_type = struct.unpack(">IIBB", ihdr[:10])
    idat = b"".join(body for kind, body in chunks if kind == b"IDAT")
    raw = zlib.decompress(idat)
    return width, height, bit_depth, color_type, raw


def _snapshot(directory: Path):
    return sorted(p.name for p in directory.iterdir()) if directory.exists() else []


def test_get_file_asset_returns_metadata_and_one_valid_temp_png(monkeypatch, tmp_path):
    os_temp = tmp_path / "os-temp"
    os_temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(os_temp))
    fake, errors = _setup(monkeypatch, tmp_path)
    pixels = [0.25, 0.5, 0.75, 1.0] * (128 * 128)
    preview = FakePreview(pixels=pixels)
    file_path = _add_file_asset(
        fake,
        errors,
        tmp_path,
        "chair",
        [
            {
                "id_type": "OBJECT",
                "name": "Chair",
                "tags": ["furniture", "wood"],
                "description": "comfortable chair",
                "preview": preview,
            }
        ],
    )
    ref = {"source": "dsh", "library": str(file_path), "id_type": "OBJECT", "name": "Chair"}
    result = scan.get_asset({"ref": ref})
    assert result["ok"] is True, result
    assert result["ref"] == ref
    assert result["tags"] == ["furniture", "wood"]
    assert result["description"] == "comfortable chair"
    assert result["sourceVersion"] == "4.2"
    assert result["readable"] is True
    thumb = result["thumbnail"]
    assert thumb["available"] is True
    assert isinstance(thumb.get("ms"), (int, float))
    images = result["images"]
    assert len(images) == 1
    image_path = Path(images[0])
    assert image_path.is_absolute()
    assert image_path.parent == os_temp
    assert image_path.name.startswith("dsh-asset-") and image_path.suffix == ".png"
    width, height, bit_depth, color_type, raw = _png_parts(image_path)
    assert (width, height, bit_depth, color_type) == (128, 128, 8, 6)
    assert len(raw) == 128 * (1 + 128 * 4)
    assert set(raw[:: 1 + 128 * 4]) == {0}
    dumped = json.dumps(result)
    assert "pixels" not in dumped and "image_pixels" not in dumped
    assert _snapshot(os_temp) == [image_path.name]

    second = scan.get_asset({"ref": ref})
    assert second["ok"] is True
    assert len(second["images"]) == 1 and second["images"][0] != images[0]
    assert Path(second["images"][0]).exists()
    assert len(set(_snapshot(os_temp))) == 2


def test_get_preview_missing_and_unreadable_leave_no_png(monkeypatch, tmp_path):
    os_temp = tmp_path / "os-temp"
    os_temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(os_temp))
    fake, errors = _setup(monkeypatch, tmp_path)
    file_path = _add_file_asset(
        fake,
        errors,
        tmp_path,
        "noimg",
        [
            {
                "id_type": "OBJECT",
                "name": "MissingPreview",
                "tags": [],
                "description": "missing",
                "preview": "missing",
            },
            {
                "id_type": "OBJECT",
                "name": "BrokenPreview",
                "tags": [],
                "description": "broken",
                "preview": "unreadable",
            },
        ],
    )
    ref_missing = {
        "source": "dsh",
        "library": str(file_path),
        "id_type": "OBJECT",
        "name": "MissingPreview",
    }
    missing = scan.get_asset({"ref": ref_missing})
    assert missing["ok"] is True, missing
    assert missing["thumbnail"]["available"] is False
    assert missing["thumbnail"]["reason"] == "missing"
    assert not missing.get("images")
    assert _snapshot(os_temp) == []

    ref_broken = {
        "source": "dsh",
        "library": str(file_path),
        "id_type": "OBJECT",
        "name": "BrokenPreview",
    }
    broken = scan.get_asset({"ref": ref_broken})
    assert broken["ok"] is True, broken
    assert broken["thumbnail"]["available"] is False
    assert broken["thumbnail"]["reason"] == "unreadable"
    assert not broken.get("images")
    assert _snapshot(os_temp) == []


def test_get_current_file_asset_reads_live_preview_without_mutation(monkeypatch, tmp_path):
    os_temp = tmp_path / "os-temp"
    os_temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(os_temp))
    fake, _ = _setup(monkeypatch, tmp_path)
    live = FakeLiveID(
        "OBJECT",
        "LiveThing",
        tags=("live",),
        description="live asset",
        preview=FakePreview(pixels=[0.5] * (128 * 128 * 4)),
    )
    fake.data.objects = SimpleNamespace(
        values=lambda: [live],
        get=lambda name, default=None: live if name == "LiveThing" else default,
    )
    fake.data.filepath = ""
    ref = {"source": "current_file", "library": None, "id_type": "OBJECT", "name": "LiveThing"}
    result = scan.get_asset({"ref": ref})
    assert result["ok"] is True, result
    assert result["thumbnail"]["available"] is True
    assert result["tags"] == ["live"]
    assert result["sourceVersion"] == "4.2"
    assert len(result["images"]) == 1
    assert Path(result["images"][0]).parent == os_temp
    assert _png_parts(Path(result["images"][0]))[:2] == (128, 128)
    assert live.asset_clear_calls == 0


def test_get_rejects_invalid_args_and_missing_file(monkeypatch, tmp_path):
    fake, _ = _setup(monkeypatch, tmp_path)
    for args in [None, {}, {"ref": None}, {"ref": {"source": "bad"}}, {"extra": 1}]:
        result = scan.get_asset(args)
        assert result["ok"] is False, args
        assert result["error"] == "invalid_params", (args, result)
        assert result["stage"] == "get"
    missing = scan.get_asset(
        {
            "ref": {
                "source": "dsh",
                "library": str(tmp_path / "assets" / "missing.blend"),
                "id_type": "OBJECT",
                "name": "Chair",
            }
        }
    )
    assert missing["ok"] is False
    assert missing["error"] == "asset_not_found"
    assert missing["stage"] == "get"

def test_get_version_failure_context_new_old_headers_and_invalid_same_source(monkeypatch, tmp_path):
    os_temp = tmp_path / "os-temp"
    os_temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(os_temp))
    fake, errors = _setup(monkeypatch, tmp_path)
    new_fail = _add_file_asset(
        fake, errors, tmp_path, "future-new", _future_specs(), header=b"BLENDER17-01v0502"
    )
    errors[str(new_fail)] = _generic_load_error(new_fail)
    old_fail = _add_file_asset(
        fake, errors, tmp_path, "future-old", _future_specs(), header=b"BLENDER-v502"
    )
    errors[str(old_fail)] = _generic_load_error(old_fail)
    same_fail = _add_file_asset(
        fake, errors, tmp_path, "same-42", _future_specs(), header=b"BLENDER-v402"
    )
    errors[str(same_fail)] = _generic_load_error(same_fail)

    for path in (new_fail, old_fail):
        ref = {"source": "dsh", "library": str(path), "id_type": "OBJECT", "name": "FutureAsset"}
        result = scan.get_asset({"ref": ref})
        _assert_get_version_context(result, path)
        assert _snapshot(os_temp) == []

    ref_same = {"source": "dsh", "library": str(same_fail), "id_type": "OBJECT", "name": "FutureAsset"}
    invalid = scan.get_asset({"ref": ref_same})
    assert invalid["ok"] is False
    assert invalid["error"] == "asset_invalid_file", invalid
    assert invalid["stage"] == "get"
    assert not invalid.get("currentVersion")
    assert not invalid.get("sourceVersion")
    assert "ref" not in invalid and "images" not in invalid and "thumbnail" not in invalid
    assert _snapshot(os_temp) == []


def test_get_higher_source_success_and_numeric_boundary_failure(monkeypatch, tmp_path):
    os_temp = tmp_path / "os-temp"
    os_temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(os_temp))
    fake, errors = _setup(monkeypatch, tmp_path)
    future = _add_file_asset(
        fake, errors, tmp_path, "future-ok", _future_specs(), header=b"BLENDER17-01v0502"
    )
    ref = {"source": "dsh", "library": str(future), "id_type": "OBJECT", "name": "FutureAsset"}
    success = scan.get_asset({"ref": ref})
    assert success["ok"] is True, success
    assert success["sourceVersion"] == "5.2"
    assert success["readable"] is True
    assert success["ref"] == ref
    assert success["thumbnail"]["available"] is True
    assert len(success["images"]) == 1
    assert _png_parts(Path(success["images"][0]))[:2] == (128, 128)

    fake.app = SimpleNamespace(version_string="5.10.0 LTS", version=(5, 10, 0))
    boundary = _add_file_asset(
        fake, errors, tmp_path, "boundary-52", _future_specs(), header=b"BLENDER17-01v0502"
    )
    errors[str(boundary)] = _generic_load_error(boundary)
    ref_boundary = {
        "source": "dsh",
        "library": str(boundary),
        "id_type": "OBJECT",
        "name": "FutureAsset",
    }
    before_images = _snapshot(os_temp)
    invalid = scan.get_asset({"ref": ref_boundary})
    assert invalid["ok"] is False
    assert invalid["error"] == "asset_invalid_file", invalid
    assert invalid["stage"] == "get"
    assert not invalid.get("currentVersion")
    assert not invalid.get("sourceVersion")
    assert "images" not in invalid
    assert _snapshot(os_temp) == before_images

def _link_dir(link: Path, target: Path):
    try:
        os.symlink(target, link, target_is_directory=True)
        return
    except OSError:
        pass
    if os.name == "nt":
        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True
        )
        assert result.returncode == 0
        return
    raise AssertionError("could not create directory link")


def test_get_path_boundary_fail_closed_and_realpath_escape(monkeypatch, tmp_path):
    os_temp = tmp_path / "os-temp"
    os_temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(os_temp))
    fake, errors = _setup(monkeypatch, tmp_path)
    outside = _write_blend(tmp_path / "outside.blend")
    fake.data.libraries.registry[str(outside)] = _future_specs("Outside")
    base = {"id_type": "OBJECT", "name": "Outside"}

    # 1) empty user registry must not grant arbitrary absolute paths
    res_user = scan.get_asset({"ref": {"source": "user", "library": str(outside), **base}})
    assert res_user["ok"] is False, res_user
    assert res_user["error"] == "asset_path_invalid", res_user
    assert res_user["stage"] == "get"
    assert fake.data.libraries.loads == []
    assert _snapshot(os_temp) == []

    # 2) empty dsh root must not grant arbitrary absolute paths
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=""))
    res_dsh = scan.get_asset({"ref": {"source": "dsh", "library": str(outside), **base}})
    assert res_dsh["ok"] is False, res_dsh
    assert res_dsh["error"] == "asset_path_invalid", res_dsh
    assert res_dsh["stage"] == "get"
    assert fake.data.libraries.loads == []
    assert _snapshot(os_temp) == []
    monkeypatch.setattr(
        facts, "current", lambda: SimpleNamespace(assets_root=str(tmp_path / "assets"))
    )

    # 3) explicit essentials path with unavailable bundled root
    fake.essentials_root = ""
    res_ess = scan.get_asset({"ref": {"source": "essentials", "library": str(outside), **base}})
    assert res_ess["ok"] is False, res_ess
    assert res_ess["error"] == "asset_path_invalid", res_ess
    assert res_ess["stage"] == "get"
    assert fake.data.libraries.loads == []
    assert _snapshot(os_temp) == []

    # 4) non-empty registered library with target outside
    lib = tmp_path / "userlib"
    lib.mkdir()
    fake.context.preferences.filepaths.asset_libraries = [
        SimpleNamespace(name="User", path=str(lib))
    ]
    res_outside = scan.get_asset(
        {"ref": {"source": "user", "library": str(outside), **base}}
    )
    assert res_outside["ok"] is False, res_outside
    assert res_outside["error"] == "asset_path_invalid", res_outside
    assert res_outside["stage"] == "get"
    assert fake.data.libraries.loads == []

    # 5) dot-dot escape from the registered root
    dotdot = os.path.join(str(lib), "..", outside.name)
    res_dotdot = scan.get_asset(
        {"ref": {"source": "user", "library": dotdot, **base}}
    )
    assert res_dotdot["ok"] is False, res_dotdot
    assert res_dotdot["error"] == "asset_path_invalid", res_dotdot
    assert res_dotdot["stage"] == "get"
    assert fake.data.libraries.loads == []

    # 6) junction/symlink escape inside the registered root
    outside_dir = tmp_path / "outside-dir"
    outside_dir.mkdir()
    escape_file = _write_blend(outside_dir / "escape.blend")
    fake.data.libraries.registry[str(escape_file)] = _future_specs("Outside")
    escape_link = lib / "escape"
    _link_dir(escape_link, outside_dir)
    res_link = scan.get_asset(
        {
            "ref": {
                "source": "user",
                "library": str(escape_link / escape_file.name),
                **base,
            }
        }
    )
    assert res_link["ok"] is False, res_link
    assert res_link["error"] == "asset_path_invalid", res_link
    assert res_link["stage"] == "get"
    assert fake.data.libraries.loads == []

    # valid registered in-library asset still succeeds
    inside = _write_blend(lib / "inside.blend")
    fake.data.libraries.registry[str(inside)] = _future_specs("Inside")
    res_inside = scan.get_asset(
        {
            "ref": {
                "source": "user",
                "library": str(inside),
                "id_type": "OBJECT",
                "name": "Inside",
            }
        }
    )
    assert res_inside["ok"] is True, res_inside
    assert res_inside["ref"]["source"] == "user"
    assert [call["path"] for call in fake.data.libraries.loads] == [str(inside)]

