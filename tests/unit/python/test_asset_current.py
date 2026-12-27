"""Task 2.7 unit tests for current_file live read-only asset_list."""
from __future__ import annotations

import importlib
import json
import os
import sys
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
    def __init__(self, image_size=(128, 128)):
        self.image_size = image_size


class FakeID:
    def __init__(self, id_type, name, *, asset=True, tags=(), description="", preview="embedded"):
        self.id_type = id_type
        self.name = name
        self.asset_data = (
            SimpleNamespace(description=description, tags=FakeTags(SimpleNamespace(name=t) for t in tags))
            if asset
            else None
        )
        if preview == "missing":
            self.preview = None
        elif preview == "unreadable":
            self.preview = FakePreview((0, 0))
        else:
            self.preview = FakePreview()
        self.asset_clear_calls = 0
        self.asset_mark_calls = 0

    def asset_clear(self):
        self.asset_clear_calls += 1

    def asset_mark(self):
        self.asset_mark_calls += 1


class FakeCollection:
    def __init__(self, items=()):
        self.items = list(items)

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


def _setup(monkeypatch, tmp_path, filepath=""):
    data = SimpleNamespace(filepath=filepath)
    for attr in set(ref_mod.ID_TYPE_COLLECTIONS.values()):
        setattr(data, attr, FakeCollection())
    data.objects.items = [
        FakeID("OBJECT", "LiveObj", tags=("live", "object"), description="live object", preview="embedded"),
        FakeID("OBJECT", "PlainObj", asset=False),
    ]
    data.materials.items = [
        FakeID("MATERIAL", "LiveMat", tags=("live",), description="live material", preview="missing")
    ]
    data.node_groups.items = [
        FakeID("NODETREE", "LiveNode", tags=("node",), description="live node", preview="unreadable")
    ]
    selected = ["sentinel-selection"]
    fake = SimpleNamespace(
        data=data,
        app=SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23)),
        context=SimpleNamespace(
            selected_objects=selected,
            selected_assets=["sentinel-asset"],
            preferences=SimpleNamespace(filepaths=SimpleNamespace(asset_libraries=[])),
        ),
    )
    monkeypatch.setitem(sys.modules, "bpy", fake)
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=str(tmp_path / "assets")))
    return fake, selected


def test_current_file_list_only_returns_asset_marked_ids_readonly(monkeypatch, tmp_path):
    fake, selected = _setup(monkeypatch, tmp_path)
    before = {
        attr: [item.name for item in getattr(fake.data, attr)]
        for attr in set(ref_mod.ID_TYPE_COLLECTIONS.values())
    }
    ids = list(fake.data.objects) + list(fake.data.materials) + list(fake.data.node_groups)
    result = scan.list_assets({"source": "current_file", "limit": 200})
    assert result["ok"] is True
    assert result["total"] == 3
    items = result["items"]
    assert [row["ref"]["name"] for row in items] == ["LiveMat", "LiveNode", "LiveObj"]
    by_name = {row["ref"]["name"]: row for row in items}
    for name in ("LiveObj", "LiveMat", "LiveNode"):
        row = by_name[name]
        assert row["ref"]["source"] == "current_file"
        assert row["ref"]["library"] is None
        assert row["readable"] is True
        assert row["sourceVersion"] == "4.2"
        assert isinstance(row["tags"], list)
        assert "pixels" not in row
    assert by_name["LiveObj"]["ref"]["id_type"] == "OBJECT"
    assert by_name["LiveObj"]["tags"] == ["live", "object"]
    assert by_name["LiveObj"]["description"] == "live object"
    assert by_name["LiveObj"]["thumbnail"] == "embedded"
    assert by_name["LiveMat"]["thumbnail"] == "missing"
    assert by_name["LiveNode"]["thumbnail"] == "unreadable"
    assert "PlainObj" not in by_name
    after = {
        attr: [item.name for item in getattr(fake.data, attr)]
        for attr in set(ref_mod.ID_TYPE_COLLECTIONS.values())
    }
    assert after == before
    assert fake.data.filepath == ""
    assert selected == ["sentinel-selection"]
    assert fake.context.selected_assets == ["sentinel-asset"]
    assert all(item.asset_clear_calls == 0 and item.asset_mark_calls == 0 for item in ids)


def test_current_file_uses_open_filepath_filter_and_pagination(monkeypatch, tmp_path):
    scene = tmp_path / "scene.blend"
    fake, _ = _setup(monkeypatch, tmp_path, filepath=str(scene))
    listed = scan.list_assets({"source": "current_file"})
    assert listed["ok"] is True
    assert all(row["ref"]["library"] == str(scene) for row in listed["items"])
    # id_type / tags / query filters
    nodes = scan.list_assets({"source": "current_file", "id_type": "NODETREE"})
    assert [row["ref"]["name"] for row in nodes["items"]] == ["LiveNode"]
    tagged = scan.list_assets({"source": "current_file", "tags": ["live", "object"]})
    assert [row["ref"]["name"] for row in tagged["items"]] == ["LiveObj"]
    query = scan.list_assets({"source": "current_file", "query": "material"})
    assert [row["ref"]["name"] for row in query["items"]] == ["LiveMat"]
    page = scan.list_assets({"source": "current_file", "limit": 1, "offset": 1})
    assert page["ok"] is True and page["total"] == 3
    assert [row["ref"]["name"] for row in page["items"]] == ["LiveNode"]
    json.dumps(listed)
