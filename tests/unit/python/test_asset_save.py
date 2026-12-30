"""Task 2.3 unit tests for workflow.asset save core, atomic placement and provider seam."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

import importlib  # noqa: E402

_asset = importlib.import_module("dsh_blender_runtime.workflow.asset")
API = _asset.API
ref = importlib.import_module("dsh_blender_runtime.workflow.asset.ref")
save = importlib.import_module("dsh_blender_runtime.workflow.asset.save")


class FakeTags(list):
    def new(self, name):
        tag = SimpleNamespace(name=name)
        self.append(tag)
        return tag

    def remove(self, tag):
        list.remove(self, tag)


class FakeAssetData:
    def __init__(self):
        self.description = ""
        self.tags = FakeTags()


class FakeID:
    def __init__(self, id_type, name):
        self.id_type = id_type
        self.name = name
        self.asset_data = None
        self.asset_mark_calls = 0
        self.preview_calls = 0
        self.preview = None
        self.fail_mark = False
        self.fail_preview = False

    def asset_mark(self):
        self.asset_mark_calls += 1
        if self.fail_mark:
            raise RuntimeError("cannot mark asset")
        if self.asset_data is None:
            self.asset_data = FakeAssetData()
        return None

    def asset_generate_preview(self):
        self.preview_calls += 1
        if self.fail_preview:
            raise RuntimeError("preview failed")
        self.preview = object()


class FakeIDCollection:
    def __init__(self):
        self._items = {}

    def add(self, item):
        self._items[item.name] = item
        return item

    def __getitem__(self, name):
        return self._items[name]

    def get(self, name, default=None):
        return self._items.get(name, default)

    def __contains__(self, name):
        return name in self._items

    def __iter__(self):
        return iter(self._items.values())

    def __len__(self):
        return len(self._items)

    def keys(self):
        return self._items.keys()


class FakeLibraries:
    def __init__(self):
        self.calls = []
        self.write_fail = False

    def write(self, filepath, datablocks, **kwargs):
        self.calls.append(
            {
                "filepath": str(filepath),
                "datablocks": list(datablocks),
                "kwargs": dict(kwargs),
            }
        )
        if self.write_fail:
            raise RuntimeError("write failed")
        Path(filepath).write_bytes(b"BLENDER-v402" + b"payload")


class FakeBpy:
    def __init__(self):
        self.data = SimpleNamespace(filepath="")
        for attr in sorted(set(ref.ID_TYPE_COLLECTIONS.values())):
            setattr(self.data, attr, FakeIDCollection())
        self.libraries = FakeLibraries()
        self.data.libraries = self.libraries
        self.app = SimpleNamespace(version_string="4.2.23 LTS")


def _add(fake, id_type, name):
    collection = getattr(fake.data, ref.ID_TYPE_COLLECTIONS[id_type])
    item = FakeID(id_type, name)
    if id_type == "COLLECTION":
        item.objects = [object()]
    return collection.add(item)


@pytest.fixture
def env(monkeypatch, tmp_path):
    fake = FakeBpy()
    monkeypatch.setitem(sys.modules, "bpy", fake)
    monkeypatch.setattr(save, "_PROVIDER", None, raising=False)
    root = tmp_path / "assets"
    root.mkdir()
    target = save.SaveTarget(
        libraryName="DSH Assets",
        libraryRoot=str(root),
        subfolder="",
        libraryDir=str(root),
        source="dsh",
    )
    return SimpleNamespace(fake=fake, root=root, target=target, tmp_path=tmp_path)


def _call(args, target):
    return save.save_core(args, target)


def test_save_core_object_material_collection_and_explicit_id_roundtrip(env):
    obj = _add(env.fake, "OBJECT", "Chair")
    mat = _add(env.fake, "MATERIAL", "MatRed")
    coll = _add(env.fake, "COLLECTION", "CrateSet")
    ng = _add(env.fake, "NODETREE", "NodeGroup")
    args_list = [
        ({"object": "Chair", "description": "chair note", "tags": ["a", "b"]}, "OBJECT", "Chair", obj),
        ({"material": "MatRed"}, "MATERIAL", "MatRed", mat),
        ({"collection": "CrateSet"}, "COLLECTION", "CrateSet", coll),
        ({"id_type": "NODETREE", "name": "NodeGroup"}, "NODETREE", "NodeGroup", ng),
    ]
    paths = set()
    for args, id_type, name, item in args_list:
        result = _call(args, env.target)
        assert result["ok"] is True, result
        assert result["id_type"] == id_type
        assert result["name"] == name
        assert result["ref"] == {
            "source": "dsh",
            "library": result["path"],
            "id_type": id_type,
            "name": name,
        }
        assert result["sourceVersion"] == "4.2"
        assert isinstance(result["thumbnail"], dict)
        assert set(result["thumbnail"]) <= {"available", "ms", "reason"}
        assert result["thumbnail"]["available"] is True
        assert isinstance(result["elapsedMs"], (int, float)) and result["elapsedMs"] >= 0
        path = Path(result["path"])
        assert path.exists() and path.read_bytes().startswith(b"BLENDER-v402")
        assert result["path"] not in paths
        paths.add(result["path"])
        assert item.asset_mark_calls == 1
        assert item.asset_data is not None
        assert env.fake.libraries.calls[-1]["datablocks"] == [item]
        assert "warnings" not in result
    assert obj.asset_data.description == "chair note"
    assert [t.name for t in obj.asset_data.tags] == ["a", "b"]
    assert not list(env.root.glob(".tmp-*"))


def test_save_core_rejects_bad_inputs_without_writing(env):
    _add(env.fake, "OBJECT", "Chair")
    _add(env.fake, "MATERIAL", "MatRed")
    bad = _add(env.fake, "OBJECT", "Unassetable")
    bad.fail_mark = True
    cases = [
        ({}, "invalid_params"),
        ({"object": ""}, "invalid_params"),
        ({"object": []}, "invalid_params"),
        ({"object": ["Chair", "Chair"]}, "invalid_params"),
        ({"object": "Chair", "material": "MatRed"}, "invalid_params"),
        ({"object": "Missing"}, "asset_not_found"),
        ({"material": "Missing"}, "asset_not_found"),
        ({"collection": "Missing"}, "asset_not_found"),
        ({"id_type": "BOGUS", "name": "X"}, "unsupported_asset_type"),
        ({"id_type": "OBJECT", "name": "Missing"}, "asset_not_found"),
        ({"object": "Unassetable"}, "unsupported_asset_type"),
        ({"object": ["Chair", "Chair"]}, "invalid_params"),
    ]
    calls_before = len(env.fake.libraries.calls)
    for args, code in cases:
        result = _call(args, env.target)
        assert result["ok"] is False, (args, result)
        assert result["error"] == code, (args, result)
        assert result.get("stage") == "save"
        assert isinstance(result.get("hint"), str) and result["hint"]
    assert len(env.fake.libraries.calls) == calls_before
    assert list(env.root.iterdir()) == []


def test_save_core_writes_only_target_and_protects_current_file(env, monkeypatch):
    obj = _add(env.fake, "OBJECT", "Chair")
    called = []
    monkeypatch.setattr(save, "register_target_provider", lambda *a, **k: called.append(1))

    result = _call({"object": "Chair"}, env.target)
    assert result["ok"] is True
    assert result["path"].startswith(env.target.libraryDir)
    assert called == []

    other_dir = env.tmp_path / "other"
    other_dir.mkdir()
    other = save.SaveTarget(
        libraryName="Other",
        libraryRoot=str(other_dir),
        subfolder="",
        libraryDir=str(other_dir),
        source="user",
    )
    result_user = _call({"object": "Chair"}, other)
    assert result_user["ok"] is True
    assert result_user["ref"]["source"] == "user"
    assert result_user["ref"]["library"] == result_user["path"]
    assert Path(result_user["path"]).parent == other_dir

    _add(env.fake, "OBJECT", "Protected")
    protected = env.root / "Protected.blend"
    protected.write_bytes(b"ORIGINAL-CONTENT")
    env.fake.data.filepath = str(protected)
    before = len(env.fake.libraries.calls)
    blocked = _call({"object": "Protected"}, env.target)
    assert blocked["ok"] is False
    assert blocked["error"] == "asset_path_invalid"
    assert blocked["stage"] == "save"
    assert len(env.fake.libraries.calls) == before
    assert protected.read_bytes() == b"ORIGINAL-CONTENT"
    assert not list(env.root.glob(".tmp-*"))
    assert obj.name == "Chair"


def test_save_core_no_overwrite_hardlink_unlink_and_fallback(env, monkeypatch):
    _add(env.fake, "OBJECT", "Chair")
    first = _call({"object": "Chair"}, env.target)
    assert first["ok"] is True
    first_bytes = Path(first["path"]).read_bytes()
    second = _call({"object": "Chair"}, env.target)
    assert second["ok"] is True
    assert Path(second["path"]).name == "Chair-2.blend"
    assert Path(first["path"]).read_bytes() == first_bytes
    assert not list(env.root.glob(".tmp-*"))

    _add(env.fake, "OBJECT", "Fallback")
    real_link = os.link
    real_replace = os.replace
    replacements = []

    def no_link(*args, **kwargs):
        raise OSError("hardlinks unsupported")

    def recording_replace(src, dst, *args, **kwargs):
        replacements.append((Path(src), Path(dst), Path(dst).stat().st_size))
        return real_replace(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "link", no_link)
    monkeypatch.setattr(os, "replace", recording_replace)
    result = _call({"object": "Fallback"}, env.target)
    assert result["ok"] is True
    assert Path(result["path"]).name == "Fallback.blend"
    assert replacements and replacements[0][2] == 0
    assert replacements[0][0].name.startswith(".tmp-")
    assert Path(result["path"]).exists()
    assert not list(env.root.glob(".tmp-*"))
    monkeypatch.setattr(os, "link", real_link)

    _add(env.fake, "OBJECT", "FailWrite")
    env.fake.libraries.write_fail = True
    failed = _call({"object": "FailWrite"}, env.target)
    assert failed["ok"] is False
    assert failed["stage"] == "save"
    assert not (env.root / "FailWrite.blend").exists()
    assert not list(env.root.glob(".tmp-*"))
    env.fake.libraries.write_fail = False

    _add(env.fake, "OBJECT", "ReserveFail")
    monkeypatch.setattr(os, "link", no_link)

    def fail_replace(src, dst, *args, **kwargs):
        raise PermissionError("replace denied")

    monkeypatch.setattr(os, "replace", fail_replace)
    failed_reserve = _call({"object": "ReserveFail"}, env.target)
    assert failed_reserve["ok"] is False
    assert not (env.root / "ReserveFail.blend").exists()
    assert not list(env.root.glob(".tmp-*"))
    monkeypatch.setattr(os, "replace", real_replace)
    monkeypatch.setattr(os, "link", real_link)

    _add(env.fake, "OBJECT", "WarnObj")
    real_unlink = os.unlink

    def fail_unlink(path, *args, **kwargs):
        if str(path).endswith(".tmp-") or ".tmp-" in Path(path).name:
            raise OSError("unlink denied")
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(os, "unlink", fail_unlink)
    warned = _call({"object": "WarnObj"}, env.target)
    assert warned["ok"] is True
    assert Path(warned["path"]).exists()
    assert "warnings" in warned and isinstance(warned["warnings"], list)
    assert warned["warnings"][0]["code"] == "temp_cleanup_failed"
    assert isinstance(warned["warnings"][0]["message"], str) and warned["warnings"][0]["message"]
    assert "details" not in warned or "warnings" not in (warned.get("details") or {})


def test_save_core_suffix_exhaustion_returns_asset_exists_race(env):
    _add(env.fake, "OBJECT", "Busy")
    for name in ["Busy.blend"] + [f"Busy-{i}.blend" for i in range(2, 101)]:
        (env.root / name).write_bytes(b"existing")
    before = len(env.fake.libraries.calls)
    result = _call({"object": "Busy"}, env.target)
    assert result["ok"] is False
    assert result["error"] == "asset_exists_race"
    assert result["stage"] == "save"
    assert len(env.fake.libraries.calls) == before
    assert not list(env.root.glob(".tmp-*"))


def test_api_save_provider_registration_idempotent_and_returns_errors(env):
    _add(env.fake, "OBJECT", "Chair")
    save.register_target_provider(None)
    assert save.get_registered_provider() is None
    missing = API["save"]({"object": "Chair"})
    assert missing["ok"] is False
    assert missing["error"] == "asset_library_unavailable"
    assert missing["stage"] == "save"
    assert env.fake.libraries.calls == []

    calls = []
    dirs = []

    def provider():
        calls.append(1)
        target_dir = env.tmp_path / ("lib%d" % len(calls))
        target_dir.mkdir(exist_ok=True)
        return save.SaveTarget(
            libraryName="DSH Assets",
            libraryRoot=str(target_dir),
            subfolder="",
            libraryDir=str(target_dir),
            source="dsh",
        )

    save.register_target_provider(provider)
    save.register_target_provider(provider)
    assert save.get_registered_provider() is provider
    one = API["save"]({"object": "Chair"})
    assert one["ok"] is True
    assert len(calls) == 1
    assert one["path"].startswith(str(env.tmp_path / "lib1"))
    two = API["save"]({"object": "Chair"})
    assert two["ok"] is True
    assert len(calls) == 2
    assert two["path"].startswith(str(env.tmp_path / "lib2"))

    def failing_provider():
        return {
            "ok": False,
            "error": "asset_library_readonly",
            "stage": "save",
            "hint": "register a writable library",
        }

    save.register_target_provider(failing_provider)
    denied = API["save"]({"object": "Chair"})
    assert denied["ok"] is False
    assert denied["error"] == "asset_library_readonly"
    assert denied["hint"] == "register a writable library"

    calls.clear()
    save.register_target_provider(provider)
    API["dispatch"]("save", json.dumps({"object": "Chair"}))
    assert len(calls) == 1


def test_save_core_thumbnail_false_empty_collection_and_preview_failure(env):
    obj = _add(env.fake, "OBJECT", "NoPreview")
    result = _call({"object": "NoPreview", "thumbnail": False}, env.target)
    assert result["ok"] is True
    assert Path(result["path"]).exists()
    assert obj.preview_calls == 0
    assert result["thumbnail"]["available"] is False
    assert result["thumbnail"]["reason"] == "disabled"

    empty_set = _add(env.fake, "COLLECTION", "EmptySet")
    empty_set.objects = []
    empty = _call({"collection": "EmptySet"}, env.target)
    assert empty["ok"] is True
    assert Path(empty["path"]).exists()
    assert empty["thumbnail"]["available"] is False
    assert empty["thumbnail"]["reason"] == "empty_collection"

    bad = _add(env.fake, "OBJECT", "PreviewFail")
    bad.fail_preview = True
    failed = _call({"object": "PreviewFail"}, env.target)
    assert failed["ok"] is True
    assert Path(failed["path"]).exists()
    assert bad.preview_calls == 1
    assert failed["thumbnail"]["available"] is False
    assert isinstance(failed["thumbnail"]["reason"], str) and failed["thumbnail"]["reason"]
