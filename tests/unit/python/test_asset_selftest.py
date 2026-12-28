"""Task 2.11 unit tests for asset_selftest isolation, cleanup and failures."""
from __future__ import annotations

import importlib
import json
import os
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

_asset = importlib.import_module("dsh_blender_runtime.workflow.asset")
scan = importlib.import_module("dsh_blender_runtime.workflow.asset.scan")
save_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.save")
importer = importlib.import_module("dsh_blender_runtime.workflow.asset.importer")
selftest_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.selftest")
facts = importlib.import_module("dsh_blender_runtime.kernel.facts")


class FakeTags(list):
    def new(self, name):
        tag = SimpleNamespace(name=name)
        self.append(tag)
        return tag

    def clear(self):
        del self[:]


class FakePreview:
    def __init__(self):
        self.image_size = (128, 128)
        self.image_pixels_float = [0.5] * (128 * 128 * 4)


class FakeID:
    def __init__(self, id_type, name, *, preview=None, has_asset=False):
        self.id_type = id_type
        self.name = name
        self._asset_data = (
            SimpleNamespace(description="", tags=FakeTags()) if has_asset else None
        )
        self.preview = preview
        if id_type == "OBJECT":
            self.asset_generate_preview_calls = 0
            self.asset_mark_calls = 0
            self.asset_clear_calls = 0

    @property
    def asset_data(self):
        return self._asset_data

    @asset_data.setter
    def asset_data(self, value):
        self._asset_data = value

    def asset_mark(self):
        if getattr(self, "asset_mark_calls", None) is not None:
            self.asset_mark_calls += 1
        if self._asset_data is None:
            self._asset_data = SimpleNamespace(description="", tags=FakeTags())

    def asset_clear(self):
        if getattr(self, "asset_clear_calls", None) is not None:
            self.asset_clear_calls += 1
        self._asset_data = None

    def asset_generate_preview(self):
        if getattr(self, "asset_generate_preview_calls", None) is not None:
            self.asset_generate_preview_calls += 1
        self.preview = FakePreview()


class FakeCollection:
    def __init__(self, data, attr, id_type):
        self.data = data
        self.attr = attr
        self.id_type = id_type
        self.items = []

    def _unique_name(self, name):
        existing = {item.name for item in self.items}
        if name not in existing:
            return name
        index = 1
        while "%s.%03d" % (name, index) in existing:
            index += 1
        return "%s.%03d" % (name, index)

    def add(self, item):
        item.name = self._unique_name(item.name)
        self.items.append(item)
        return item

    def new(self, name, *args, **kwargs):
        item = FakeID(self.id_type, name, preview=None)
        if self.id_type == "MESH":
            item.asset_mark = lambda: None
        return self.add(item)

    def remove(self, item):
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


class FakeSpec:
    def __init__(self, created, tags, description, preview):
        self.created = list(created)
        self.tags = list(tags)
        self.description = description
        self.preview = preview


class FakeDataFrom:
    def __init__(self, specs):
        for attr, id_type in _ATTR_ID_TYPES.items():
            names = [spec_name for (spec_type, spec_name) in specs if spec_type == id_type]
            setattr(self, attr, names)


class FakeDataTo:
    def __init__(self, fake, specs, link):
        object.__setattr__(self, "_fake", fake)
        object.__setattr__(self, "_specs", specs)
        object.__setattr__(self, "_link", link)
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
            targets = []
            for name in names:
                spec = self._specs.get((id_type, name))
                if spec is None:
                    continue
                target = None
                for order, (created_type, created_name) in enumerate(spec.created):
                    collection_attr = _asset.ref.ID_TYPE_COLLECTIONS[created_type]
                    if self._link:
                        item = FakeID(
                            created_type,
                            created_name,
                            preview=FakePreview() if spec.preview else None,
                            has_asset=True,
                        )
                        item.asset_data = SimpleNamespace(
                            description=spec.description,
                            tags=FakeTags(SimpleNamespace(name=t) for t in spec.tags),
                        )
                    else:
                        collection = getattr(self._fake.data, collection_attr)
                        item = collection.add(
                            FakeID(
                                created_type,
                                created_name,
                                preview=FakePreview() if spec.preview else None,
                                has_asset=True,
                            )
                        )
                        item.asset_data = SimpleNamespace(
                            description=spec.description,
                            tags=FakeTags(SimpleNamespace(name=t) for t in spec.tags),
                        )
                    if order == 0:
                        target = item
                if target is not None:
                    targets.append(target)
            setattr(self, attr, targets)


class FakeLoadContext:
    def __init__(self, fake, specs, link):
        self.fake = fake
        self.specs = specs
        self.link = link

    def __enter__(self):
        self.data_from = FakeDataFrom(self.specs)
        self.data_to = FakeDataTo(self.fake, self.specs, self.link)
        return self.data_from, self.data_to

    def __exit__(self, exc_type, exc, tb):
        if exc_type is None:
            self.data_to.materialize()
        return False


class FakeLibraries:
    def __init__(self, fake):
        self.fake = fake
        self.specs_by_path = {}
        self.last_specs = {}
        self.loads = []
        self.removed = []

    def write(self, path, datablocks, fake_user=False):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"BLENDER-v402" + b"payload")
        specs = {}
        for datablock in datablocks:
            id_type = getattr(datablock, "id_type", "OBJECT")
            name = datablock.name
            asset = getattr(datablock, "asset_data", None)
            tags = []
            description = ""
            if asset is not None:
                tags = [tag.name for tag in list(getattr(asset, "tags", []) or [])]
                description = str(getattr(asset, "description", "") or "")
            preview = getattr(datablock, "preview", None)
            specs[(id_type, name)] = FakeSpec(
                [(id_type, name)], tags, description, preview is not None
            )
        self.specs_by_path[str(path)] = specs
        self.last_specs = specs

    def load(self, path, link=False, assets_only=True):
        self.loads.append(
            {"path": str(Path(path)), "link": bool(link), "assets_only": assets_only}
        )
        specs = self.specs_by_path.get(str(Path(path)), self.last_specs)
        return FakeLoadContext(self.fake, specs, bool(link))

    def remove(self, library):
        self.removed.append(library)

    def __iter__(self):
        return iter(())

    def values(self):
        return []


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


class FakeBpy:
    def __init__(self):
        self.data = SimpleNamespace(filepath="C:/work/user-scene.blend")
        for attr in set(_asset.ref.ID_TYPE_COLLECTIONS.values()):
            if attr == "libraries":
                continue
            id_type = _ATTR_ID_TYPES.get(attr, attr)
            setattr(self.data, attr, FakeCollection(self.data, attr, id_type))
        self.data.libraries = FakeLibraries(self)
        self.data.batch_remove = self._batch_remove
        self.app = SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23))
        self.essentials_root = ""
        self.utils = SimpleNamespace(
            system_resource=lambda kind, path=None: self.essentials_root
            if kind == "DATAFILES" and path == "assets"
            else ""
        )
        self.selected = ["sentinel-object"]
        self.context = SimpleNamespace(
            selected_objects=self.selected,
            selected_assets=["sentinel-asset"],
            preferences=SimpleNamespace(filepaths=SimpleNamespace(asset_libraries=[])),
        )

    def _batch_remove(self, items):
        item_ids = {id(item) for item in items}
        for attr in set(_asset.ref.ID_TYPE_COLLECTIONS.values()):
            if attr == "libraries":
                continue
            collection = getattr(self.data, attr)
            collection.items = [
                item for item in collection.items if id(item) not in item_ids
            ]


def _setup(monkeypatch, tmp_path):
    fake = FakeBpy()
    fake.data.objects.add(FakeID("OBJECT", "ExistingSceneObject"))
    fake.data.materials.add(FakeID("MATERIAL", "ExistingMaterial"))
    monkeypatch.setitem(sys.modules, "bpy", fake)
    real_root = tmp_path / "real-assets"
    real_root.mkdir()
    sentinel = real_root / "sentinel.blend"
    sentinel.write_bytes(b"sentinel")
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=str(real_root)))
    os_temp = tmp_path / "os-temp"
    os_temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(os_temp))
    return fake, real_root, sentinel, os_temp


def _snapshot(fake):
    result = {}
    for attr in set(_asset.ref.ID_TYPE_COLLECTIONS.values()):
        if attr == "libraries":
            continue
        result[attr] = sorted(item.name for item in getattr(fake.data, attr))
    return result


def _temp_entries(directory: Path):
    return sorted(p.name for p in directory.iterdir()) if directory.exists() else []


def test_selftest_success_isolated_summary_and_cleanup(monkeypatch, tmp_path):
    fake, real_root, sentinel, os_temp = _setup(monkeypatch, tmp_path)
    before_objects = _snapshot(fake)
    before_filepath = fake.data.filepath
    before_selection = list(fake.selected)
    before_provider = save_mod.get_registered_provider()
    monkeypatch.setattr(
        save_mod,
        "save_via_provider",
        lambda *_a, **_k: (_ for _ in ()).throw(AssertionError("provider must not be used")),
    )
    original_dsh_root = scan._dsh_root
    result = selftest_mod.selftest({})
    assert result["ok"] is True, result
    assert isinstance(result.get("steps"), list) and len(result["steps"]) >= 4
    steps = {step["step"]: step for step in result["steps"]}
    assert set(steps) >= {"save", "list", "get", "import"}
    assert all(step["ok"] is True for step in steps.values())
    assert steps["save"]["ref"]["source"] == "dsh"
    assert Path(steps["save"]["path"]).name.endswith(".blend")
    assert steps["list"]["found"] is True
    assert steps["get"]["thumbnail"]["available"] is True
    assert steps["import"]["imported"][0]["requestedName"].startswith("DSH_ASSET_SELFTEST")
    # Nothing in the real library, scene, selection, file path or temp dir survives.
    assert sorted(p.name for p in real_root.iterdir()) == ["sentinel.blend"]
    assert sentinel.read_bytes() == b"sentinel"
    assert _snapshot(fake) == before_objects
    assert fake.data.filepath == before_filepath
    assert list(fake.selected) == before_selection
    assert save_mod.get_registered_provider() == before_provider
    assert scan._dsh_root is original_dsh_root
    assert _temp_entries(os_temp) == []
    # The isolated directory created during the run is gone.
    assert not any(p.name.startswith("dsh-asset-selftest") for p in tmp_path.iterdir())


def test_selftest_import_failure_is_structured_and_cleans_up(monkeypatch, tmp_path):
    fake, real_root, sentinel, os_temp = _setup(monkeypatch, tmp_path)
    before = _snapshot(fake)
    original_dsh_root = scan._dsh_root
    monkeypatch.setattr(
        importer,
        "import_assets",
        lambda *_a, **_k: {
            "ok": False,
            "error": "asset_import_failed",
            "stage": "import",
            "hint": "injected import error",
        },
    )
    result = selftest_mod.selftest({})
    assert result["ok"] is False, result
    assert result["error"] == "asset_import_failed"
    assert result["stage"] == "import"
    assert result["hint"] == "injected import error"
    assert _snapshot(fake) == before
    assert fake.data.filepath == "C:/work/user-scene.blend"
    assert sorted(p.name for p in real_root.iterdir()) == ["sentinel.blend"]
    assert _temp_entries(os_temp) == []
    assert scan._dsh_root is original_dsh_root


def test_selftest_save_failure_is_structured_and_cleans_up(monkeypatch, tmp_path):
    fake, real_root, _sentinel, os_temp = _setup(monkeypatch, tmp_path)
    before = _snapshot(fake)
    original_dsh_root = scan._dsh_root
    monkeypatch.setattr(
        save_mod,
        "save_core",
        lambda *_a, **_k: {
            "ok": False,
            "error": "asset_library_unavailable",
            "stage": "save",
            "hint": "injected save failure",
        },
    )
    result = selftest_mod.selftest({})
    assert result["ok"] is False, result
    assert result["error"] == "asset_library_unavailable"
    assert result["stage"] == "save"
    assert result["hint"] == "injected save failure"
    assert _snapshot(fake) == before
    assert sorted(p.name for p in real_root.iterdir()) == ["sentinel.blend"]
    assert _temp_entries(os_temp) == []
    assert scan._dsh_root is original_dsh_root


def test_selftest_temp_dir_unwritable_returns_structured_failure(monkeypatch, tmp_path):
    fake, real_root, _sentinel, os_temp = _setup(monkeypatch, tmp_path)
    before = _snapshot(fake)
    original_dsh_root = scan._dsh_root

    def deny(*_args, **_kwargs):
        raise PermissionError("temp dir is not writable")

    monkeypatch.setattr(tempfile, "mkdtemp", deny)
    result = selftest_mod.selftest({})
    assert result["ok"] is False, result
    assert isinstance(result.get("error"), str) and result["error"]
    assert result["stage"] == "selftest"
    assert "temp dir is not writable" in result["hint"]
    assert _snapshot(fake) == before
    assert sorted(p.name for p in real_root.iterdir()) == ["sentinel.blend"]
    assert _temp_entries(os_temp) == []
    assert scan._dsh_root is original_dsh_root


def test_selftest_rejects_invalid_args(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path)
    for args in ["not-json", [], {"unexpected": 1}]:
        result = selftest_mod.selftest(args)
        assert result["ok"] is False, (args, result)
        assert result["error"] == "invalid_params", (args, result)
        assert result["stage"] == "selftest"


def test_selftest_fresh_interpreter_public_entry_binds_real_save_module(tmp_path):
    """Task 2.11 Red: fresh runtime must bind the real save.py module, not the public save callable."""
    package_root = str(PACKAGE_ROOT)
    script = textwrap.dedent(
        """
        import importlib
        import json
        import tempfile
        import types
        from pathlib import Path
        from types import SimpleNamespace

        import dsh_blender_runtime.workflow.asset as asset

        assert callable(asset.save), type(asset.save)
        assert callable(asset.selftest), type(asset.selftest)
        assert set(asset.API) == {"version", "dispatch", "save", "list", "get", "import", "selftest"}
        assert callable(asset.API["save"]) and callable(asset.API["selftest"])
        assert "dsh_blender_runtime.workflow.asset.save" not in __import__("sys").modules

        selftest_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.selftest")
        save_mod = selftest_mod.save_mod
        temp_dir = tempfile.mkdtemp(prefix="dsh-asset-selftest-fresh-")
        summary = {"save_mod_is_module": isinstance(save_mod, types.ModuleType)}
        if isinstance(save_mod, types.ModuleType):
            summary["save_mod_name"] = save_mod.__name__
            summary["save_target_available"] = callable(getattr(save_mod, "SaveTarget", None))
            save_mod.save_core = lambda args, target: {
                "ok": True,
                "path": str(Path(temp_dir) / "probe.blend"),
                "ref": {
                    "source": "dsh",
                    "library": str(Path(temp_dir) / "probe.blend"),
                    "id_type": "OBJECT",
                    "name": args["object"],
                },
                "thumbnail": {"available": False},
            }
        result, error = selftest_mod._save_step(SimpleNamespace(name="FreshProbe"), temp_dir)
        summary.update(
            {
                "error": error,
                "result_ok": isinstance(result, dict) and result.get("ok") is True,
                "save_target_type": getattr(getattr(save_mod, "SaveTarget", None), "__name__", None),
                "public_save_callable_after": callable(asset.save),
                "public_selftest_callable_after": callable(asset.selftest),
                "api_public_callables_after": all(
                    callable(asset.API[key]) for key in ("save", "list", "get", "import", "selftest")
                ),
            }
        )
        print("FRESH_SELFTEST " + json.dumps(summary, ensure_ascii=False))
        """
    )
    env = dict(os.environ)
    env["PYTHONPATH"] = package_root + os.pathsep + env.get("PYTHONPATH", "")
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    completed = subprocess.run(
        [sys.executable, "-B", "-c", script],
        capture_output=True,
        text=True,
        timeout=60,
        env=env,
        cwd=str(tmp_path),
    )
    output = (completed.stdout or "") + (completed.stderr or "")
    assert completed.returncode == 0, output
    marker = [line for line in completed.stdout.splitlines() if line.startswith("FRESH_SELFTEST ")]
    assert marker, output
    summary = json.loads(marker[-1][len("FRESH_SELFTEST "):])
    assert summary["save_mod_is_module"] is True, output
    assert summary["save_mod_name"] == "dsh_blender_runtime.workflow.asset.save", output
    assert summary["save_target_available"] is True, output
    assert summary["error"] is None and summary["result_ok"] is True, output
    assert summary["save_target_type"] == "SaveTarget", output
    assert summary["public_save_callable_after"] is True, output
    assert summary["public_selftest_callable_after"] is True, output
    assert summary["api_public_callables_after"] is True, output
