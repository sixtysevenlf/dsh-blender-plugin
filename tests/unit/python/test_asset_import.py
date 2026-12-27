"""Task 2.9 unit tests for asset_import (append/link, collections, rollback, essentials)."""
from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

importer = importlib.import_module("dsh_blender_runtime.workflow.asset.importer")
ref_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.ref")
facts = importlib.import_module("dsh_blender_runtime.kernel.facts")


class FakeTags(list):
    def new(self, name):
        tag = SimpleNamespace(name=name)
        self.append(tag)
        return tag


class FakeID:
    def __init__(self, id_type, name, *, asset=True):
        self.id_type = id_type
        self.name = name
        self.asset_data = (
            SimpleNamespace(description="", tags=FakeTags()) if asset else None
        )


class FakeCollection:
    def __init__(self, data, attr):
        self._data = data
        self.attr = attr
        self.items = []

    def _unique_name(self, name: str) -> str:
        existing = {item.name for item in self.items}
        if name not in existing:
            return name
        stem = name
        index = 1
        while "%s.%03d" % (stem, index) in existing:
            index += 1
        return "%s.%03d" % (stem, index)

    def add(self, item: FakeID) -> FakeID:
        item.name = self._unique_name(item.name)
        self.items.append(item)
        return item

    def remove(self, item) -> None:
        for index, existing in enumerate(self.items):
            if existing is item:
                del self.items[index]
                return

    def values(self):
        return list(self.items)

    def __iter__(self):
        return iter(self.items)

    def get(self, name, default=None):
        for item in self.items:
            if item.name == name:
                return item
        return default

    def __len__(self):
        return len(self.items)


class FakeAssetSpec:
    def __init__(self, created):
        # created: list[(id_type, name)] with the target asset first.
        self.created = list(created)


class FakeDataFrom:
    def __init__(self, registry, path):
        specs = registry.get(str(Path(path)), {})
        for attr, id_type in _ATTR_ID_TYPES.items():
            names = []
            for (spec_type, spec_name) in specs:
                if spec_type == id_type:
                    names.append(spec_name)
            setattr(self, attr, names)


class FakeDataTo:
    def __init__(self, fake, registry, path):
        object.__setattr__(self, "_fake", fake)
        object.__setattr__(self, "_registry", registry)
        object.__setattr__(self, "_path", str(Path(path)))
        object.__setattr__(self, "_asked", {})

    def __setattr__(self, name, value):
        if name.startswith("_"):
            object.__setattr__(self, name, value)
        else:
            object.__setattr__(self, name, value)
            self._asked[name] = list(value)

    def materialize(self):
        specs = self._registry.get(self._path, {})
        for attr, names in self._asked.items():
            id_type = _ATTR_ID_TYPES.get(attr, attr)
            targets = []
            for name in names:
                spec = specs.get((id_type, name))
                if spec is None:
                    continue
                target = None
                for order, (created_type, created_name) in enumerate(spec.created):
                    collection_attr = ref_mod.ID_TYPE_COLLECTIONS[created_type]
                    collection = getattr(self._fake.data, collection_attr)
                    item = collection.add(FakeID(created_type, created_name))
                    if order == 0:
                        target = item
                if target is not None:
                    targets.append(target)
            setattr(self, attr, targets)


class FakeImportContext:
    def __init__(self, fake, registry, errors, path):
        self.fake = fake
        self.registry = registry
        self.errors = errors
        self.path = str(Path(path))

    def __enter__(self):
        error = self.errors.get(self.path)
        if isinstance(error, Exception):
            raise error
        self.data_from = FakeDataFrom(self.registry, self.path)
        self.data_to = FakeDataTo(self.fake, self.registry, self.path)
        return self.data_from, self.data_to

    def __exit__(self, exc_type, exc, tb):
        if exc_type is not None:
            return False
        self.data_to.materialize()
        error = self.errors.get(self.path)
        if error == "explode_after":
            raise RuntimeError("injected import failure after creating data")
        return False


class FakeLibraries:
    def __init__(self, fake, registry, errors):
        self.fake = fake
        self.registry = registry
        self.errors = errors
        self.loads = []
        self.removed = []

    def load(self, path, link=False, assets_only=True):
        self.loads.append(
            {"path": str(Path(path)), "link": bool(link), "assets_only": assets_only}
        )
        return FakeImportContext(self.fake, self.registry, self.errors, path)

    def remove(self, library):
        self.removed.append(library)

    def __iter__(self):
        return iter(())

    def values(self):
        return []


class FakeBpy:
    def __init__(self, registry=None, errors=None):
        self.registry = registry if registry is not None else {}
        self.errors = errors if errors is not None else {}
        self.data = SimpleNamespace(filepath="")
        for attr in set(ref_mod.ID_TYPE_COLLECTIONS.values()):
            if attr == "libraries":
                continue
            setattr(self.data, attr, FakeCollection(self.data, attr))
        self.data.libraries = FakeLibraries(self, self.registry, self.errors)
        self.data.batch_remove = self._batch_remove
        self.app = SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23))
        self.essentials_root = ""
        self.utils = SimpleNamespace(
            system_resource=lambda kind, path=None: self.essentials_root
            if kind == "DATAFILES" and path == "assets"
            else ""
        )
        self.context = SimpleNamespace(
            preferences=SimpleNamespace(filepaths=SimpleNamespace(asset_libraries=[]))
        )

    def _batch_remove(self, items):
        for item in list(items):
            for attr in set(ref_mod.ID_TYPE_COLLECTIONS.values()):
                if attr == "libraries":
                    continue
                collection = getattr(self.data, attr)
                collection.remove(item)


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
    monkeypatch.setattr(
        facts,
        "current",
        lambda: SimpleNamespace(assets_root=str(tmp_path / "assets")),
    )
    return fake


def _spec(*created):
    return FakeAssetSpec(created)


def _add_file(registry, path: Path, assets: dict):
    registry[str(path)] = assets
    return path


def _snapshot(fake):
    result = {}
    for attr in set(ref_mod.ID_TYPE_COLLECTIONS.values()):
        if attr == "libraries":
            continue
        result[attr] = sorted(item.name for item in getattr(fake.data, attr))
    return result


def _ref(path: Path, id_type="OBJECT", name="Chair", source="dsh"):
    return {
        "source": source,
        "library": str(path),
        "id_type": id_type,
        "name": name,
    }


def test_import_rejects_bad_request_shape_and_refs(monkeypatch, tmp_path):
    registry = {}
    fake = _setup(monkeypatch, tmp_path, registry)
    chair = _write_blend(tmp_path / "assets" / "chair.blend")
    _add_file(
        registry,
        chair,
        {("OBJECT", "Chair"): _spec(("OBJECT", "Chair"))},
    )
    valid = _ref(chair, name="Chair")
    bad = [
        None,
        [],
        {"extra": 1},
        {},
        {"ref": valid, "refs": [valid]},
        {"refs": []},
        {"refs": "not-a-list"},
        {"refs": [valid] * 21},
        {"ref": valid, "link": "yes"},
        {"ref": {"source": "dsh", "library": str(chair), "id_type": "OBJECT"}},
        {"ref": {"source": "bad", "library": str(chair), "id_type": "OBJECT", "name": "Chair"}},
        {"ref": {"source": "dsh", "library": str(chair), "id_type": "BOGUS", "name": "Chair"}},
        {"ref": "not-an-object"},
    ]
    for args in bad:
        result = importer.import_assets(args)
        assert result["ok"] is False, (args, result)
        expected = "asset_too_many" if isinstance(args, dict) and len(args.get("refs") or []) == 21 else "invalid_params"
        assert result["error"] == expected, (args, result)
        assert result["stage"] == "import"
        assert isinstance(result.get("hint"), str) and result["hint"]
    assert fake.data.libraries.loads == []
    assert _snapshot(fake)["objects"] == []


def test_import_object_append_conflict_and_explicit_link(monkeypatch, tmp_path):
    registry = {}
    fake = _setup(monkeypatch, tmp_path, registry)
    chair_file = _write_blend(tmp_path / "assets" / "chair.blend")
    lamp_file = _write_blend(tmp_path / "assets" / "lamp.blend")
    _add_file(
        registry,
        chair_file,
        {
            ("OBJECT", "Chair"): _spec(
                ("OBJECT", "Chair"), ("MESH", "ChairMesh")
            )
        },
    )
    _add_file(
        registry,
        lamp_file,
        {("OBJECT", "Lamp"): _spec(("OBJECT", "Lamp"))},
    )
    # Force a real Blender-style name collision.
    fake.data.objects.add(FakeID("OBJECT", "Chair", asset=False))

    first = importer.import_assets({"ref": _ref(chair_file, name="Chair")})
    assert first["ok"] is True, first
    assert len(first["imported"]) == 1
    entry = first["imported"][0]
    assert entry["requestedName"] == "Chair"
    assert entry["linked"] is False
    assert entry["renamed"] is True
    assert "Chair.001" in entry["actualNames"]
    assert "Chair.001" in [obj.name for obj in fake.data.objects]
    assert "Chair" in [obj.name for obj in fake.data.objects]
    assert fake.data.libraries.loads[-1]["link"] is False
    assert fake.data.libraries.loads[-1]["assets_only"] is True

    linked = importer.import_assets({"ref": _ref(lamp_file, name="Lamp"), "link": True})
    assert linked["ok"] is True, linked
    linked_entry = linked["imported"][0]
    assert linked_entry["requestedName"] == "Lamp"
    assert linked_entry["linked"] is True
    assert linked_entry["renamed"] is False
    assert linked_entry["actualNames"] == ["Lamp"]
    assert fake.data.libraries.loads[-1]["link"] is True
    assert "Lamp" in [obj.name for obj in fake.data.objects]


def test_import_collection_with_children_and_name_conflicts(monkeypatch, tmp_path):
    registry = {}
    fake = _setup(monkeypatch, tmp_path, registry)
    set_file = _write_blend(tmp_path / "assets" / "set.blend")
    _add_file(
        registry,
        set_file,
        {
            ("COLLECTION", "Set"): _spec(
                ("COLLECTION", "Set"),
                ("OBJECT", "SetChild"),
                ("MESH", "SetChildMesh"),
            )
        },
    )
    fake.data.collections.add(FakeID("COLLECTION", "Set", asset=False))
    fake.data.objects.add(FakeID("OBJECT", "SetChild", asset=False))

    result = importer.import_assets(
        {"ref": _ref(set_file, id_type="COLLECTION", name="Set")}
    )
    assert result["ok"] is True, result
    entry = result["imported"][0]
    assert entry["requestedName"] == "Set"
    assert entry["linked"] is False
    assert entry["renamed"] is True
    assert "Set.001" in entry["actualNames"]
    assert "SetChild.001" in entry["actualNames"]
    assert {c.name for c in fake.data.collections} == {"Set", "Set.001"}
    assert {"SetChild", "SetChild.001"} <= {o.name for o in fake.data.objects}


def test_import_multi_refs_success_and_all_or_nothing_rollback(monkeypatch, tmp_path):
    registry = {}
    errors = {}
    fake = _setup(monkeypatch, tmp_path, registry, errors)
    a_file = _write_blend(tmp_path / "assets" / "a.blend")
    b_file = _write_blend(tmp_path / "assets" / "b.blend")
    c_file = _write_blend(tmp_path / "assets" / "c.blend")
    missing_file = _write_blend(tmp_path / "assets" / "missing.blend")
    version_file = _write_blend(tmp_path / "assets" / "version.blend")
    explode_file = _write_blend(tmp_path / "assets" / "explode.blend")
    _add_file(registry, a_file, {("OBJECT", "A"): _spec(("OBJECT", "A"))})
    _add_file(registry, b_file, {("OBJECT", "B"): _spec(("OBJECT", "B"))})
    _add_file(registry, c_file, {("OBJECT", "C"): _spec(("OBJECT", "C"))})
    _add_file(registry, missing_file, {("OBJECT", "Other"): _spec(("OBJECT", "Other"))})
    _add_file(registry, version_file, {("OBJECT", "V"): _spec(("OBJECT", "V"))})
    _add_file(registry, explode_file, {("OBJECT", "Z"): _spec(("OBJECT", "Z"))})
    errors[str(version_file)] = RuntimeError("file was written by a newer version")
    errors[str(explode_file)] = "explode_after"

    both = importer.import_assets(
        {"refs": [_ref(a_file, name="A"), _ref(b_file, name="B")]}
    )
    assert both["ok"] is True, both
    assert [entry["requestedName"] for entry in both["imported"]] == ["A", "B"]
    assert {o.name for o in fake.data.objects} == {"A", "B"}

    # Start each rollback case from a clean baseline.
    before = _snapshot(fake)
    missing = importer.import_assets(
        {"refs": [_ref(c_file, name="C"), _ref(missing_file, name="Missing")]}
    )
    assert missing["ok"] is False
    assert missing["error"] == "asset_not_found"
    assert _snapshot(fake) == before

    version = importer.import_assets(
        {"refs": [_ref(c_file, name="C"), _ref(version_file, name="V")]}
    )
    assert version["ok"] is False
    assert version["error"] == "asset_version_unsupported"
    assert version["path"] == str(version_file)
    assert version["sourceVersion"] == "4.2"
    assert version["currentVersion"] == "4.2"
    assert isinstance(version.get("hint"), str) and version["hint"]
    assert _snapshot(fake) == before

    exploded = importer.import_assets(
        {"refs": [_ref(c_file, name="C"), _ref(explode_file, name="Z")]}
    )
    assert exploded["ok"] is False
    assert exploded["error"] == "asset_import_failed"
    assert exploded["stage"] == "import"
    assert isinstance(exploded.get("hint"), str) and exploded["hint"]
    assert _snapshot(fake) == before


def test_import_current_file_returns_already_in_scene_without_copy(monkeypatch, tmp_path):
    fake = _setup(monkeypatch, tmp_path)
    live = FakeID("OBJECT", "LiveThing")
    fake.data.objects.add(live)
    before = _snapshot(fake)
    ref = {
        "source": "current_file",
        "library": None,
        "id_type": "OBJECT",
        "name": "LiveThing",
    }
    result = importer.import_assets({"ref": ref})
    assert result["ok"] is True, result
    assert result["status"] == "asset_already_in_scene"
    assert result["name"] == "LiveThing"
    assert result["id_type"] == "OBJECT"
    assert _snapshot(fake) == before
    assert fake.data.objects.get("LiveThing.001") is None
    assert fake.data.libraries.loads == []

    missing = importer.import_assets(
        {
            "ref": {
                "source": "current_file",
                "library": None,
                "id_type": "OBJECT",
                "name": "NoSuchLive",
            }
        }
    )
    assert missing["ok"] is False
    assert missing["error"] == "asset_not_found"


def test_import_file_errors_missing_corrupt_version_and_absent_asset(monkeypatch, tmp_path):
    registry = {}
    errors = {}
    fake = _setup(monkeypatch, tmp_path, registry, errors)
    missing_path = tmp_path / "assets" / "missing.blend"
    corrupt = tmp_path / "assets" / "corrupt.blend"
    corrupt.parent.mkdir(parents=True, exist_ok=True)
    corrupt.write_bytes(b"not a blend file")
    version = _write_blend(tmp_path / "assets" / "version2.blend")
    populated = _write_blend(tmp_path / "assets" / "populated.blend")
    _add_file(registry, version, {("OBJECT", "V"): _spec(("OBJECT", "V"))})
    _add_file(registry, populated, {("OBJECT", "Present"): _spec(("OBJECT", "Present"))})
    errors[str(version)] = RuntimeError("newer version")
    before = _snapshot(fake)
    for path, name, code in [
        (missing_path, "Chair", "asset_not_found"),
        (corrupt, "Chair", "asset_invalid_file"),
        (version, "V", "asset_version_unsupported"),
        (populated, "Absent", "asset_not_found"),
    ]:
        result = importer.import_assets({"ref": _ref(path, name=name)})
        assert result["ok"] is False, (path, result)
        assert result["error"] == code, (path, result)
        assert result["error"] != "asset_not_local"
        assert _snapshot(fake) == before


def test_import_essentials_bundled_null_resolution_missing_and_ambiguous(monkeypatch, tmp_path):
    registry = {}
    fake = _setup(monkeypatch, tmp_path, registry)
    ess_root = tmp_path / "datafiles" / "assets"
    smooth = _write_blend(ess_root / "smooth.blend")
    hair = _write_blend(ess_root / "hair.blend")
    prefix_a = _write_blend(ess_root / "a.blend")
    prefix_b = _write_blend(ess_root / "b.blend")
    _add_file(
        registry,
        smooth,
        {("NODETREE", "Smooth by Angle"): _spec(("NODETREE", "Smooth by Angle"))},
    )
    _add_file(
        registry,
        hair,
        {("NODETREE", "Hair Asset"): _spec(("NODETREE", "Hair Asset"))},
    )
    _add_file(registry, prefix_a, {("NODETREE", "Dup"): _spec(("NODETREE", "Dup"))})
    _add_file(registry, prefix_b, {("NODETREE", "Dup"): _spec(("NODETREE", "Dup"))})
    fake.essentials_root = str(ess_root)

    resolved = importer.import_assets(
        {
            "ref": {
                "source": "essentials",
                "library": None,
                "id_type": "NODETREE",
                "name": "Smooth by Angle",
            }
        }
    )
    assert resolved["ok"] is True, resolved
    entry = resolved["imported"][0]
    assert entry["requestedName"] == "Smooth by Angle"
    assert entry["linked"] is False
    assert "Smooth by Angle" in entry["actualNames"]
    assert any(call["path"] == str(smooth) and call["link"] is False for call in fake.data.libraries.loads)

    explicit = importer.import_assets(
        {
            "ref": {
                "source": "essentials",
                "library": str(hair),
                "id_type": "NODETREE",
                "name": "Hair Asset",
            }
        }
    )
    assert explicit["ok"] is True, explicit
    assert "Hair Asset" in explicit["imported"][0]["actualNames"]
    assert "asset_not_local" not in explicit.get("error", "")

    before = _snapshot(fake)
    missing = importer.import_assets(
        {
            "ref": {
                "source": "essentials",
                "library": None,
                "id_type": "NODETREE",
                "name": "Definitely Missing",
            }
        }
    )
    assert missing["ok"] is False
    assert missing["error"] == "asset_not_found"
    assert missing["error"] != "asset_not_local"
    assert _snapshot(fake) == before

    ambiguous = importer.import_assets(
        {
            "ref": {
                "source": "essentials",
                "library": None,
                "id_type": "NODETREE",
                "name": "Dup",
            }
        }
    )
    assert ambiguous["ok"] is False
    assert ambiguous["error"] == "invalid_params"
    assert ambiguous["error"] != "asset_not_local"
    assert _snapshot(fake) == before

def _generic_load_error(path: Path):
    return OSError("Error: Failed to read blend file '%s', not a blend file" % path)


def _assert_import_version_failure(result, path, current_version="4.2"):
    assert result["ok"] is False, result
    assert result["error"] == "asset_version_unsupported", result
    assert result["stage"] == "import", result
    assert result["path"] == str(path)
    assert result["sourceVersion"] == "5.2"
    assert result["currentVersion"] == current_version
    hint = result.get("hint")
    assert isinstance(hint, str) and hint.strip()
    lowered = hint.lower()
    assert "not a blend" not in lowered
    assert "failed to read blend file" not in lowered


def test_import_real_generic_version_failure_and_invalid_classification(monkeypatch, tmp_path):
    registry = {}
    errors = {}
    fake = _setup(monkeypatch, tmp_path, registry, errors)
    new_fail = _write_blend(tmp_path / "assets" / "from-5.2.blend", b"BLENDER17-01v0502")
    old_fail = _write_blend(tmp_path / "assets" / "old-header-5.2.blend", b"BLENDER-v502")
    same_fail = _write_blend(tmp_path / "assets" / "same-4.2.blend", b"BLENDER-v402")
    boundary_fail = _write_blend(tmp_path / "assets" / "boundary-5.2.blend", b"BLENDER17-01v0502")
    for path in (new_fail, old_fail, same_fail, boundary_fail):
        _add_file(registry, path, {("OBJECT", "FutureAsset"): _spec(("OBJECT", "FutureAsset"))})
        errors[str(path)] = _generic_load_error(path)
    before = _snapshot(fake)

    for path in (new_fail, old_fail):
        result = importer.import_assets({"ref": _ref(path, name="FutureAsset")})
        _assert_import_version_failure(result, path)
        assert "imported" not in result
        assert _snapshot(fake) == before

    for path in (same_fail, boundary_fail):
        if path is boundary_fail:
            fake.app = SimpleNamespace(version_string="5.10.0 LTS", version=(5, 10, 0))
        result = importer.import_assets({"ref": _ref(path, name="FutureAsset")})
        assert result["ok"] is False, result
        assert result["error"] == "asset_invalid_file", result
        assert result["stage"] == "import"
        assert not result.get("currentVersion")
        assert not result.get("sourceVersion")
        hint = result.get("hint")
        assert isinstance(hint, str) and hint.strip()
        lowered = hint.lower()
        assert "not a blend" not in lowered
        assert "failed to read blend file" not in lowered
        assert _snapshot(fake) == before


def test_import_higher_source_success_and_mixed_rollback(monkeypatch, tmp_path):
    registry = {}
    errors = {}
    fake = _setup(monkeypatch, tmp_path, registry, errors)
    future = _write_blend(tmp_path / "assets" / "future.blend", b"BLENDER17-01v0502")
    _add_file(registry, future, {("OBJECT", "FutureAsset"): _spec(("OBJECT", "FutureAsset"))})
    success = importer.import_assets({"ref": _ref(future, name="FutureAsset")})
    assert success["ok"] is True, success
    assert success["imported"][0]["requestedName"] == "FutureAsset"
    assert "FutureAsset" in [o.name for o in fake.data.objects]
    listed = importer.scan.list_assets({"source": "dsh", "query": "FutureAsset", "limit": 200})
    assert listed["ok"] is True
    rows = [row for row in listed["items"] if row.get("ref", {}).get("name") == "FutureAsset"]
    assert rows and rows[0]["readable"] is True
    assert rows[0]["sourceVersion"] == "5.2"

    good = _write_blend(tmp_path / "assets" / "good.blend", b"BLENDER-v402")
    _add_file(registry, good, {("OBJECT", "Good"): _spec(("OBJECT", "Good"))})
    failing = _write_blend(tmp_path / "assets" / "mixed-5.2.blend", b"BLENDER17-01v0502")
    _add_file(registry, failing, {("OBJECT", "FutureAsset"): _spec(("OBJECT", "FutureAsset"))})
    errors[str(failing)] = _generic_load_error(failing)
    before = _snapshot(fake)
    mixed = importer.import_assets(
        {"refs": [_ref(good, name="Good"), _ref(failing, name="FutureAsset")]}
    )
    _assert_import_version_failure(mixed, failing)
    assert "imported" not in mixed
    assert _snapshot(fake) == before
    assert fake.data.objects.get("Good") is None
