"""Task 2.5 unit tests for workflow.asset file-library scanning and asset_list."""
from __future__ import annotations

import importlib
import os
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

_asset = importlib.import_module("dsh_blender_runtime.workflow.asset")
scan = importlib.import_module("dsh_blender_runtime.workflow.asset.scan")
facts = importlib.import_module("dsh_blender_runtime.kernel.facts")


class FakeTags(list):
    def new(self, name):
        tag = SimpleNamespace(name=name)
        self.append(tag)
        return tag


class FakeLoadedID:
    def __init__(self, id_type, name, *, tags=(), description="", preview="embedded", library=None):
        self.id_type = id_type
        self.name = name
        self.asset_data = SimpleNamespace(
            description=description,
            tags=FakeTags(SimpleNamespace(name=t) for t in tags),
        )
        if preview == "missing":
            self.preview = None
        elif preview == "unreadable":
            self.preview = SimpleNamespace(image_size=(0, 0))
        else:
            self.preview = SimpleNamespace(image_size=(128, 128))
        self.library = library


class FakeDataFrom:
    def __init__(self, assets):
        self._assets = assets
        for attr, id_type in _ATTR_ID_TYPES.items():
            setattr(self, attr, [a["name"] for a in assets if a["id_type"] == id_type])


class FakeDataTo:
    def __init__(self, assets):
        self._assets = assets
        self._asked = {}

    def __setattr__(self, name, value):
        if name.startswith("_"):
            object.__setattr__(self, name, value)
        else:
            object.__setattr__(self, name, value)
            self._asked[name] = list(value)

    def materialize(self):
        loaded = {}
        for attr, names in self._asked.items():
            id_type = _ATTR_ID_TYPES.get(attr, attr)
            items = []
            for name in names:
                spec = next(
                    a for a in self._assets if a["name"] == name and a["id_type"] == id_type
                )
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
            loaded[attr] = items
        return loaded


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


class FakeBpy:
    def __init__(self, registry=None, errors=None):
        self.registry = registry or {}
        self.errors = errors or {}
        self.data = SimpleNamespace(
            filepath="",
            libraries=FakeLibraries(self.registry, self.errors),
            batch_remove=lambda items: None,
        )
        self.app = SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23))
        self.context = SimpleNamespace(
            preferences=SimpleNamespace(
                filepaths=SimpleNamespace(asset_libraries=[])
            )
        )
        self.essentials_root = ""
        self.utils = SimpleNamespace(
            system_resource=lambda kind, path=None: self.essentials_root
            if kind == "DATAFILES" and path == "assets"
            else ""
        )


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


def _setup(monkeypatch, tmp_path, registry=None, errors=None):
    fake = FakeBpy(registry=registry, errors=errors)
    monkeypatch.setitem(sys.modules, "bpy", fake)
    assets_root = tmp_path / "assets"
    monkeypatch.setattr(
        facts, "current", lambda: SimpleNamespace(assets_root=str(assets_root))
    )
    return fake, assets_root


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


def _assets(fake, path, specs):
    fake.registry[str(path)] = [
        {
            "id_type": id_type,
            "name": name,
            "tags": list(tags),
            "description": description,
            "preview": preview,
        }
        for id_type, name, tags, description, preview in specs
    ]


def test_list_rejects_invalid_params_without_creating_dsh_root(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    bad = [
        [],
        {"unknown": 1},
        {"source": "bad"},
        {"limit": 0},
        {"limit": 201},
        {"limit": "10"},
        {"limit": True},
        {"offset": -1},
        {"offset": "0"},
        {"offset": False},
        {"refresh": "yes"},
        {"tags": "furniture"},
        {"tags": ["ok", 3]},
        {"query": 7},
        {"id_type": "NOT_A_TYPE"},
        {"library": 42},
        {"source": "user", "library": "not-registered"},
        {"source": "user", "library": "relative/path"},
    ]
    for args in bad:
        result = scan.list_assets(args)
        assert result["ok"] is False, args
        assert result["error"] == "invalid_params", (args, result)
        assert result["stage"] == "list"
        assert isinstance(result.get("hint"), str) and result["hint"]
    assert not assets_root.exists()
    assert fake.data.libraries.loads == []


def test_list_dsh_metadata_filters_sorting_and_pagination(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    chair_file = _write_blend(assets_root / "chair.blend")
    set_file = _write_blend(assets_root / "set.blend")
    _assets(
        fake,
        chair_file,
        [
            ("OBJECT", "Chair", ["furniture", "wood"], "comfortable chair", "embedded"),
            ("MATERIAL", "Wood", ["furniture"], "oak material", "embedded"),
            ("OBJECT", "Lamp", ["light"], "desk lamp", "missing"),
            ("OBJECT", "BrokenPreview", ["misc"], "bad preview", "unreadable"),
        ],
    )
    _assets(
        fake,
        set_file,
        [
            ("OBJECT", "Table", ["furniture", "wood"], "dining table", "missing"),
            ("COLLECTION", "CrateSet", ["furniture"], "collection of crates", "embedded"),
        ],
    )
    result = scan.list_assets({})
    assert result["ok"] is True
    assert result["total"] == 6
    assert result["limit"] == 50 and result["offset"] == 0
    items = result["items"]
    assert len(items) == 6
    keys = [
        (row["ref"]["source"], row["ref"]["library"], row["ref"]["id_type"], row["ref"]["name"])
        for row in items
    ]
    assert keys == sorted(keys)
    by_name = {row["ref"]["name"]: row for row in items}
    chair = by_name["Chair"]
    assert chair["ref"] == {
        "source": "dsh",
        "library": str(chair_file),
        "id_type": "OBJECT",
        "name": "Chair",
    }
    assert chair["readable"] is True
    assert chair["tags"] == ["furniture", "wood"]
    assert chair["description"] == "comfortable chair"
    assert chair["sourceVersion"] == "4.2"
    assert chair["thumbnail"] == "embedded"
    assert by_name["Wood"]["thumbnail"] == "embedded"
    assert by_name["Lamp"]["thumbnail"] == "missing"
    assert by_name["BrokenPreview"]["thumbnail"] == "unreadable"
    assert by_name["Table"]["thumbnail"] == "missing"

    and_tags = scan.list_assets({"tags": ["furniture", "wood"]})
    assert and_tags["ok"] is True
    assert {row["ref"]["name"] for row in and_tags["items"]} == {"Chair", "Table"}
    assert and_tags["total"] == 2
    furniture = scan.list_assets({"tags": ["furniture"]})
    assert {row["ref"]["name"] for row in furniture["items"]} == {
        "Chair",
        "Wood",
        "Table",
        "CrateSet",
    }
    query = scan.list_assets({"query": "CHAIR"})
    assert [row["ref"]["name"] for row in query["items"]] == ["Chair"]
    desc = scan.list_assets({"query": "oak"})
    assert [row["ref"]["name"] for row in desc["items"]] == ["Wood"]
    only_material = scan.list_assets({"id_type": "MATERIAL"})
    assert [row["ref"]["name"] for row in only_material["items"]] == ["Wood"]
    combined = scan.list_assets({"tags": ["furniture"], "id_type": "OBJECT", "query": "dining"})
    assert [row["ref"]["name"] for row in combined["items"]] == ["Table"]
    page = scan.list_assets({"limit": 2, "offset": 1})
    assert page["ok"] is True
    assert page["total"] == 6
    assert len(page["items"]) == 2
    assert page["items"] == items[1:3]
    beyond = scan.list_assets({"offset": 99})
    assert beyond["ok"] is True
    assert beyond["items"] == [] and beyond["total"] == 6


def test_list_skips_internal_nonblend_symlink_and_current_file(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    assets_root.mkdir()
    good = _write_blend(assets_root / "good.blend")
    _write_blend(assets_root / ".tmp-ignored.blend")
    _assets(
        fake,
        good,
        [("OBJECT", "Good", ["ok"], "good asset", "embedded")],
    )
    _assets(
        fake,
        assets_root / ".tmp-ignored.blend",
        [("OBJECT", "Ignored", ["bad"], "temp asset", "embedded")],
    )
    (assets_root / "notes.txt").write_text("not a blend")
    (assets_root / "notblend.blend1").write_bytes(b"BLENDER-v402")
    zero = assets_root / "zero.blend"
    zero.write_bytes(b"")
    garbage = assets_root / "garbage.blend"
    garbage.write_bytes(b"not a blend")
    newer = _write_blend(assets_root / "newer.blend", b"BLENDER-v502")
    _assets(fake, newer, [("OBJECT", "NewerAsset", [], "", "embedded")])
    fake.errors[str(newer)] = RuntimeError("file was written by a newer version of Blender")
    current = _write_blend(assets_root / "current.blend")
    _assets(fake, current, [("OBJECT", "Current", [], "", "embedded")])
    fake.data.filepath = str(current)
    false_header_load = _write_blend(assets_root / "corrupt_payload.blend")
    _assets(fake, false_header_load, [])
    fake.errors[str(false_header_load)] = RuntimeError("invalid blend file structure")

    outside = tmp_path / "outside"
    outside.mkdir()
    outside_file = _write_blend(outside / "Outside.blend")
    _assets(fake, outside_file, [("OBJECT", "Outside", [], "", "embedded")])
    _link_dir(assets_root / "escape", outside)

    result = scan.list_assets({"source": "dsh", "limit": 200})
    assert result["ok"] is True
    rows_by_path = {}
    for row in result["items"]:
        rows_by_path.setdefault(row["path"], []).append(row)
    assert [row["ref"]["name"] for row in result["items"] if row["readable"]] == ["Good"]
    assert str(assets_root / ".tmp-ignored.blend") not in {row["path"] for row in result["items"]}
    assert str(assets_root / "notes.txt") not in {row["path"] for row in result["items"]}
    assert str(assets_root / "notblend.blend1") not in {row["path"] for row in result["items"]}
    assert str(current) not in {row["path"] for row in result["items"]}
    assert str(assets_root / "escape" / "Outside.blend") not in {
        row["path"] for row in result["items"]
    }
    assert str(outside_file) not in {row["path"] for row in result["items"]}
    assert str(zero) in rows_by_path
    zero_row = rows_by_path[str(zero)][0]
    assert zero_row["readable"] is False and zero_row["reason"] == "asset_invalid_file"
    assert zero_row["ref"] is None and zero_row["path"] == str(zero)
    garbage_row = rows_by_path[str(garbage)][0]
    assert garbage_row["readable"] is False and garbage_row["reason"] == "asset_invalid_file"
    corrupt_row = rows_by_path[str(false_header_load)][0]
    assert corrupt_row["readable"] is False and corrupt_row["reason"] == "asset_invalid_file"
    newer_row = rows_by_path[str(newer)][0]
    assert newer_row["readable"] is False
    assert newer_row["reason"] == "asset_version_unsupported"
    assert newer_row["sourceVersion"] == "5.2"
    assert newer_row["currentVersion"] == "4.2"
    assert isinstance(newer_row.get("hint"), str) and newer_row["hint"]
    assert all(not row.get("readable") for row in result["items"] if row["path"] != str(good))


def test_list_dsh_missing_root_returns_empty_without_mkdir(monkeypatch, tmp_path):
    fake = FakeBpy()
    monkeypatch.setitem(sys.modules, "bpy", fake)
    missing = tmp_path / "no-such-assets"
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=str(missing)))
    result = scan.list_assets({})
    assert result["ok"] is True
    assert result["items"] == []
    assert result["total"] == 0
    assert not missing.exists()
    assert fake.data.libraries.loads == []


def test_list_user_libraries_name_absolute_path_and_validation(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    user1 = tmp_path / "user-lib-a"
    user2 = tmp_path / "user-lib-b"
    sub = user1 / "sub"
    f1 = _write_blend(user1 / "a.blend")
    f2 = _write_blend(user2 / "b.blend")
    f3 = _write_blend(sub / "c.blend")
    _assets(fake, f1, [("OBJECT", "UserA", ["u"], "user a", "embedded")])
    _assets(fake, f2, [("OBJECT", "UserB", ["u"], "user b", "missing")])
    _assets(fake, f3, [("OBJECT", "UserSub", ["u"], "user sub", "embedded")])
    fake.context.preferences.filepaths.asset_libraries = [
        SimpleNamespace(name="LibA", path=str(user1)),
        SimpleNamespace(name="LibB", path=str(user2)),
    ]
    all_user = scan.list_assets({"source": "user"})
    assert all_user["ok"] is True
    assert {row["ref"]["name"] for row in all_user["items"]} == {
        "UserA",
        "UserSub",
        "UserB",
    }
    assert all(row["ref"]["source"] == "user" for row in all_user["items"])
    by_name = {row["ref"]["name"]: row for row in all_user["items"]}
    assert by_name["UserA"]["ref"]["library"] == str(f1)
    named = scan.list_assets({"source": "user", "library": "LibA"})
    assert named["ok"] is True
    assert {row["ref"]["name"] for row in named["items"]} == {"UserA", "UserSub"}
    absolute = scan.list_assets({"source": "user", "library": str(sub)})
    assert absolute["ok"] is True
    assert [row["ref"]["name"] for row in absolute["items"]] == ["UserSub"]
    root_abs = scan.list_assets({"source": "user", "library": str(user2)})
    assert root_abs["ok"] is True
    assert [row["ref"]["name"] for row in root_abs["items"]] == ["UserB"]
    for bad in [
        {"source": "user", "library": "NoSuch"},
        {"source": "user", "library": str(tmp_path / "outside")},
        {"source": "user", "library": str(user1 / ".." / "outside")},
    ]:
        result = scan.list_assets(bad)
        assert result["ok"] is False
        assert result["error"] == "invalid_params"
        assert result["stage"] == "list"


def test_list_essentials_and_all_excludes_current_file(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    dsh_file = _write_blend(assets_root / "dsh.blend")
    _assets(fake, dsh_file, [("OBJECT", "DshObj", [], "dsh", "embedded")])
    user_root = tmp_path / "user"
    user_file = _write_blend(user_root / "u.blend")
    _assets(fake, user_file, [("OBJECT", "UserObj", [], "user", "missing")])
    fake.context.preferences.filepaths.asset_libraries = [
        SimpleNamespace(name="User", path=str(user_root))
    ]
    ess_root = tmp_path / "blender-datafiles-assets"
    ess_file1 = _write_blend(ess_root / "smooth_by_angle.blend")
    ess_file2 = _write_blend(ess_root / "procedural_hair_node_assets.blend")
    _assets(
        fake,
        ess_file1,
        [("NODETREE", "Smooth by Angle", ["essentials"], "smooth", "embedded")],
    )
    _assets(
        fake,
        ess_file2,
        [("NODETREE", "Hair Asset", ["essentials"], "hair", "missing")],
    )
    fake.essentials_root = str(ess_root)
    essentials = scan.list_assets({"source": "essentials"})
    assert essentials["ok"] is True
    assert {row["ref"]["name"] for row in essentials["items"]} == {
        "Smooth by Angle",
        "Hair Asset",
    }
    for row in essentials["items"]:
        assert row["ref"]["source"] == "essentials"
        assert row["ref"]["library"] == row["path"]
        assert Path(row["ref"]["library"]).is_file()
        assert row["sourceVersion"] == "4.2"

    # A live current-file asset must not leak into source=all.
    class Live:
        id_type = "OBJECT"
        name = "LiveCurrent"
        asset_data = SimpleNamespace(description="live", tags=FakeTags())
        preview = SimpleNamespace(image_size=(64, 64))

    fake.data.objects = SimpleNamespace(values=lambda: [Live()])
    fake.data.filepath = str(tmp_path / "open.blend")
    all_rows = scan.list_assets({"source": "all", "limit": 200})
    assert all_rows["ok"] is True
    assert {row["ref"]["source"] for row in all_rows["items"]} == {
        "dsh",
        "user",
        "essentials",
    }
    assert "LiveCurrent" not in {row["ref"]["name"] for row in all_rows["items"]}
    keys = [
        (row["ref"]["source"], row["ref"]["library"], row["ref"]["id_type"], row["ref"]["name"])
        for row in all_rows["items"]
    ]
    assert keys == sorted(keys)


def test_list_default_limit_50_and_pagination_bounds(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    file = _write_blend(assets_root / "many.blend")
    _assets(
        fake,
        file,
        [("OBJECT", f"Item{i:02d}", [], "", "missing") for i in range(60)],
    )
    default = scan.list_assets({})
    assert default["ok"] is True
    assert default["limit"] == 50 and default["offset"] == 0
    assert default["total"] == 60
    assert len(default["items"]) == 50
    assert default["items"][0]["ref"]["name"] == "Item00"
    assert default["items"][-1]["ref"]["name"] == "Item49"
    page = scan.list_assets({"limit": 50, "offset": 50})
    assert page["ok"] is True
    assert page["total"] == 60
    assert [row["ref"]["name"] for row in page["items"]] == [f"Item{i:02d}" for i in range(50, 60)]
    maxed = scan.list_assets({"limit": 200})
    assert maxed["ok"] is True
    assert len(maxed["items"]) == 60

def _rows_by_path(result):
    return {row["path"]: row for row in result["items"]}


def test_list_real_generic_version_failure_with_new_and_old_headers(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    good = _write_blend(assets_root / "good.blend")
    _assets(fake, good, [("OBJECT", "Good", [], "good", "embedded")])
    new_fail = _write_blend(assets_root / "from-5.2.blend", b"BLENDER17-01v0502")
    new_raw = "Error: Failed to read blend file '%s', not a blend file" % new_fail
    fake.errors[str(new_fail)] = OSError(new_raw)
    old_fail = _write_blend(assets_root / "old-header-5.2.blend", b"BLENDER-v502")
    old_raw = "Error: Failed to read blend file '%s', not a blend file" % old_fail
    fake.errors[str(old_fail)] = OSError(old_raw)

    result = scan.list_assets({"source": "dsh", "limit": 200})
    assert result["ok"] is True
    rows = _rows_by_path(result)
    assert rows[str(good)]["readable"] is True
    for path, raw in ((new_fail, new_raw), (old_fail, old_raw)):
        row = rows[str(path)]
        assert row["readable"] is False
        assert row["reason"] == "asset_version_unsupported", row
        assert row["path"] == str(path)
        assert row["sourceVersion"] == "5.2"
        assert row["currentVersion"] == "4.2"
        hint = row.get("hint")
        assert isinstance(hint, str) and hint.strip()
        lowered = hint.lower()
        assert "not a blend" not in lowered
        assert "failed to read blend file" not in lowered
        assert raw not in hint
        assert row.get("ref") is None


def test_list_higher_source_still_loads_and_returns_readable_row(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    future = _write_blend(assets_root / "future.blend", b"BLENDER17-01v0502")
    _assets(fake, future, [("OBJECT", "FutureAsset", ["future"], "future asset", "embedded")])
    result = scan.list_assets({"source": "dsh", "limit": 200})
    assert result["ok"] is True
    row = _rows_by_path(result)[str(future)]
    assert row["readable"] is True
    assert row["sourceVersion"] == "5.2"
    assert row["ref"]["name"] == "FutureAsset"
    assert row["ref"]["library"] == str(future)
    assert row["description"] == "future asset"


def test_list_generic_failure_stays_invalid_when_source_not_higher(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    same = _write_blend(assets_root / "same-4.2.blend", b"BLENDER-v402")
    same_raw = "Error: Failed to read blend file '%s', not a blend file" % same
    fake.errors[str(same)] = OSError(same_raw)

    fake.app = SimpleNamespace(version_string="5.10.0 LTS", version=(5, 10, 0))
    boundary = _write_blend(assets_root / "boundary-5.2.blend", b"BLENDER17-01v0502")
    boundary_raw = "Error: Failed to read blend file '%s', not a blend file" % boundary
    fake.errors[str(boundary)] = OSError(boundary_raw)

    diagnostic = _write_blend(assets_root / "diagnostic.blend", b"BLENDER17-01v0502")
    fake.errors[str(diagnostic)] = RuntimeError("file was written by a newer version of Blender")

    result = scan.list_assets({"source": "dsh", "limit": 200})
    assert result["ok"] is True
    rows = _rows_by_path(result)
    for path in (same, boundary):
        row = rows[str(path)]
        assert row["readable"] is False
        assert row["reason"] == "asset_invalid_file", row
        assert not row.get("currentVersion")
        assert not row.get("hint")
    diag = rows[str(diagnostic)]
    assert diag["readable"] is False
    assert diag["reason"] == "asset_version_unsupported"
    assert diag["sourceVersion"] == "5.2"
    assert diag["currentVersion"] == "5.10"
    assert isinstance(diag.get("hint"), str) and diag["hint"]


ZSTD_FIXTURE = ROOT / "tests" / "fixtures" / "asset" / "zstd-v52.blend"


def _copy_zstd_fixture(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ZSTD_FIXTURE, path)
    return path


def test_list_real_zstd_candidate_loads_and_returns_readable_row(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    target = _copy_zstd_fixture(assets_root / "brush.blend")
    _assets(fake, target, [("BRUSH", "Smooth", ["essentials"], "smooth brush", "embedded")])
    result = scan.list_assets({"source": "dsh", "id_type": "BRUSH"})
    assert result["ok"] is True
    assert result["total"] == 1
    row = result["items"][0]
    assert row["readable"] is True
    assert row["ref"] == {
        "source": "dsh",
        "library": str(target),
        "id_type": "BRUSH",
        "name": "Smooth",
    }
    assert row["sourceVersion"] == ""
    assert row["description"] == "smooth brush"
    assert any(
        entry["path"] == str(target) and entry["link"] is True and entry["assets_only"] is True
        for entry in fake.data.libraries.loads
    )


def test_list_real_zstd_corrupt_stream_returns_invalid_file(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    target = _copy_zstd_fixture(assets_root / "broken-zstd.blend")
    fake.errors[str(target)] = OSError("zstd decompression failed: invalid compressed stream")
    result = scan.list_assets({"source": "dsh"})
    assert result["ok"] is True
    row = _rows_by_path(result)[str(target)]
    assert row["readable"] is False
    assert row["reason"] == "asset_invalid_file"
    assert row["sourceVersion"] == ""
    assert row["ref"] is None
    assert any(entry["path"] == str(target) for entry in fake.data.libraries.loads)


def test_get_real_zstd_candidate_reads_metadata(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    target = _copy_zstd_fixture(assets_root / "brush.blend")
    _assets(fake, target, [("BRUSH", "Smooth", [], "smooth brush", "embedded")])
    result = scan.get_asset(
        {
            "ref": {
                "source": "dsh",
                "library": str(target),
                "id_type": "BRUSH",
                "name": "Smooth",
            }
        }
    )
    assert result["ok"] is True
    assert result["readable"] is True
    assert result["path"] == str(target)
    assert result["sourceVersion"] == ""
    assert result["description"] == "smooth brush"
    assert any(entry["path"] == str(target) for entry in fake.data.libraries.loads)


def test_get_real_zstd_corrupt_stream_fails_invalid_without_images(monkeypatch, tmp_path):
    fake, assets_root = _setup(monkeypatch, tmp_path)
    target = _copy_zstd_fixture(assets_root / "broken-zstd.blend")
    fake.errors[str(target)] = RuntimeError("corrupt zstd frame")
    result = scan.get_asset(
        {
            "ref": {
                "source": "dsh",
                "library": str(target),
                "id_type": "BRUSH",
                "name": "Smooth",
            }
        }
    )
    assert result["ok"] is False
    assert result["error"] == "asset_invalid_file"
    assert result.get("stage") == "get"
    assert "images" not in result
    assert any(entry["path"] == str(target) for entry in fake.data.libraries.loads)


def test_essentials_zstd_library_null_list_and_get_discovery(monkeypatch, tmp_path):
    fake, _assets_root = _setup(monkeypatch, tmp_path)
    ess_root = tmp_path / "essentials"
    target = _copy_zstd_fixture(ess_root / "brushes.blend")
    _assets(fake, target, [("BRUSH", "Smooth", [], "smooth", "embedded")])
    fake.essentials_root = str(ess_root)
    listed = scan.list_assets({"source": "essentials", "id_type": "BRUSH"})
    assert listed["ok"] is True
    assert listed["total"] == 1
    row = listed["items"][0]
    assert row["readable"] is True
    assert row["ref"]["name"] == "Smooth"
    assert row["ref"]["library"] == str(target)
    assert row["sourceVersion"] == ""
    got = scan.get_asset(
        {
            "ref": {
                "source": "essentials",
                "library": None,
                "id_type": "BRUSH",
                "name": "Smooth",
            }
        }
    )
    assert got["ok"] is True
    assert got["readable"] is True
    assert got["path"] == str(target)
    assert got["sourceVersion"] == ""
