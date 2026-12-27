"""Addon asset selection payload/sender unit tests (Red/Green)."""

from __future__ import annotations

import importlib
import json
import sys
import types
from types import SimpleNamespace

import bpy_stub
import pytest

bpy = bpy_stub.install()
selection = importlib.import_module("blender.addon.dsh_blender_bridge.commands.selection")
config = importlib.import_module("blender.addon.dsh_blender_bridge.config")


class _Response:
    def __init__(self, status_code=200, body=None, json_error=False):
        self.status_code = status_code
        self._body = body
        self._json_error = json_error

    def json(self):
        if self._json_error:
            raise ValueError("not json")
        return self._body


class FakeAssetRep:
    """AssetRepresentation-shaped fake with Blender-like fields."""

    def __init__(
        self,
        name,
        id_type="OBJECT",
        full_path="",
        full_library_path="",
        local_id=None,
        metadata=None,
        **attrs,
    ):
        self.name = name
        self.id_type = id_type
        self.full_path = full_path
        self.full_library_path = full_library_path
        self.local_id = local_id
        self.metadata = metadata if metadata is not None else {"description": "", "tags": []}
        for key, value in attrs.items():
            setattr(self, key, value)


_ID_URI_SEGMENTS = {
    "OBJECT": "Object",
    "MATERIAL": "Material",
    "COLLECTION": "Collection",
    "NODETREE": "NodeTree",
    "WORLD": "World",
    "MESH": "Mesh",
    "IMAGE": "Image",
    "BRUSH": "Brush",
}


def _asset_uri(library_path, id_type, name):
    r"""Blender 4.2 file-library asset URI: <lib.blend>\<IdSegment>\<Name>.

    Real AssetRepresentations expose this URI in full_path while
    full_library_path carries the actual .blend file. current_file reps have
    only the relative <Segment>\<Name> URI and a non-None local_id.
    """
    segment = _ID_URI_SEGMENTS.get(id_type, id_type.title())
    tail = segment + "\\" + name
    base = str(library_path).rstrip("/\\") if library_path else ""
    return base + "\\" + tail if base else tail


def _build(selected, include_current_command=True):
    fn = getattr(selection, "build_asset_payload", None)
    assert callable(fn), "build_asset_payload is not implemented"
    return fn(selected, include_current_command=include_current_command)


def _send(selected, timeout=3.0):
    fn = getattr(selection, "send_asset_to_dsh", None)
    assert callable(fn), "send_asset_to_dsh is not implemented"
    return fn(selected, timeout=timeout)


@pytest.fixture
def asset_env(monkeypatch, tmp_path):
    assets_root = tmp_path / "assets"
    dsh_dir = assets_root / "dsh"
    dsh_dir.mkdir(parents=True)
    dsh_path = dsh_dir / "Chair.blend"
    dsh_path.write_bytes(b"BLENDER-v402")
    user_dir = tmp_path / "user"
    user_dir.mkdir()
    user_path = user_dir / "Lamp.blend"
    user_path.write_bytes(b"BLENDER-v402")
    essentials_root = tmp_path / "datafiles" / "assets"
    essentials_dir = essentials_root / "geometry_nodes"
    essentials_dir.mkdir(parents=True)
    essentials_path = essentials_dir / "smooth_by_angle.blend"
    essentials_path.write_bytes(b"BLENDER-v402")

    facts_mod = types.ModuleType("dsh_blender_runtime.kernel.facts")
    state = SimpleNamespace(assets_root=str(assets_root))
    facts_mod.current = lambda: state
    kernel_mod = types.ModuleType("dsh_blender_runtime.kernel")
    kernel_mod.__path__ = []
    kernel_mod.facts = facts_mod
    root_mod = types.ModuleType("dsh_blender_runtime")
    root_mod.__path__ = []
    root_mod.kernel = kernel_mod
    for name, module in (
        ("dsh_blender_runtime", root_mod),
        ("dsh_blender_runtime.kernel", kernel_mod),
        ("dsh_blender_runtime.kernel.facts", facts_mod),
    ):
        monkeypatch.setitem(sys.modules, name, module)

    monkeypatch.setattr(
        bpy.utils,
        "system_resource",
        lambda resource, path="": str(essentials_root) if resource == "DATAFILES" and path == "assets" else "",
        raising=False,
    )
    bpy.context.mode = "OBJECT"
    bpy.context.scene.name = "Scene"
    bpy.data.filepath = str(tmp_path / "current.blend")
    monkeypatch.setattr(bpy.context, "asset", None, raising=False)
    monkeypatch.setattr(bpy.context, "active_asset", None, raising=False)
    return SimpleNamespace(
        assets_root=assets_root,
        dsh_path=dsh_path,
        user_path=user_path,
        essentials_root=essentials_root,
        essentials_path=essentials_path,
        facts=state,
        current=SimpleNamespace(name="Current_Chair"),
    )


def _four_reps(env):
    current = FakeAssetRep(
        "Current_Chair",
        "OBJECT",
        full_path=_asset_uri("", "OBJECT", "Current_Chair"),
        full_library_path="",
        local_id=env.current,
    )
    return [
        FakeAssetRep(
            "Chair",
            "OBJECT",
            full_path=_asset_uri(env.dsh_path, "OBJECT", "Chair"),
            full_library_path=str(env.dsh_path),
        ),
        FakeAssetRep(
            "UserLamp",
            "OBJECT",
            full_path=_asset_uri(env.user_path, "OBJECT", "UserLamp"),
            full_library_path=str(env.user_path),
        ),
        FakeAssetRep(
            "Smooth by Angle",
            "NODETREE",
            full_path=_asset_uri(env.essentials_path, "NODETREE", "Smooth by Angle"),
            full_library_path=str(env.essentials_path),
        ),
        current,
    ]


def test_build_extracts_four_sources_and_emits_asset_envelope(asset_env):
    reps = _four_reps(asset_env)
    payload = _build(reps, include_current_command=False)
    assert payload.get("ok") is not False
    assert payload["v"] == 1
    assert payload["source"] == "blender-addon"
    assert isinstance(payload["sent_at"], int)
    assert payload["scene"] == {"name": "Scene", "file": "current.blend"}
    body = payload["selection"]
    assert body["kind"] == "asset"
    assert body["count"] == 4
    assert body["names"] == ["Chair", "UserLamp", "Smooth by Angle", "Current_Chair"]
    assert body["objects"] == []
    assert body["collections"] == []
    assert body["truncated"] is False
    assets = body["assets"]
    assert [asset["source"] for asset in assets] == [
        "dsh",
        "user",
        "essentials",
        "current_file",
    ]
    assert assets[0] == {
        "source": "dsh",
        "library": str(asset_env.dsh_path),
        "id_type": "OBJECT",
        "name": "Chair",
    }
    assert assets[1] == {
        "source": "user",
        "library": str(asset_env.user_path),
        "id_type": "OBJECT",
        "name": "UserLamp",
    }
    assert assets[2]["source"] == "essentials"
    assert assets[2]["id_type"] == "NODETREE"
    assert assets[2]["name"] == "Smooth by Angle"
    assert assets[2]["library"] in (None, str(asset_env.essentials_path))
    assert assets[3] == {
        "source": "current_file",
        "library": None,
        "id_type": "OBJECT",
        "name": "Current_Chair",
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    for forbidden in ("thumbnail", "pixels", "sourceVersion", "description"):
        assert forbidden not in encoded


def test_build_dedupes_selection_order_and_puts_active_first(asset_env, monkeypatch):
    first = FakeAssetRep(
        "Chair",
        "OBJECT",
        full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Chair"),
        full_library_path=str(asset_env.dsh_path),
    )
    second = FakeAssetRep(
        "UserLamp",
        "OBJECT",
        full_path=_asset_uri(asset_env.user_path, "OBJECT", "UserLamp"),
        full_library_path=str(asset_env.user_path),
    )
    duplicate = FakeAssetRep(
        "Chair",
        "OBJECT",
        full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Chair"),
        full_library_path=str(asset_env.dsh_path),
    )
    monkeypatch.setattr(bpy.context, "asset", second, raising=False)
    payload = _build([first, second, duplicate], include_current_command=False)
    body = payload["selection"]
    assert body["count"] == 2
    assert body["names"] == ["UserLamp", "Chair"]
    assert [a["name"] for a in body["assets"]] == ["UserLamp", "Chair"]

    third = FakeAssetRep(
        "Smooth by Angle",
        "NODETREE",
        full_path=_asset_uri(asset_env.essentials_path, "NODETREE", "Smooth by Angle"),
        full_library_path=str(asset_env.essentials_path),
        is_active=True,
    )
    monkeypatch.setattr(bpy.context, "asset", None, raising=False)
    active_payload = _build([first, third], include_current_command=False)
    assert active_payload["selection"]["names"] == ["Smooth by Angle", "Chair"]


def test_build_extracts_optional_tags_and_ignores_forbidden_attrs(asset_env):
    rep = FakeAssetRep(
        "Chair",
        "OBJECT",
        full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Chair"),
        full_library_path=str(asset_env.dsh_path),
        metadata={"description": "not sent", "tags": ["wood", "chair", "wood", 42, "x" * 101]},
        sourceVersion="9.9.9",
        thumbnail={"available": True},
        pixels=[1, 2, 3],
    )
    payload = _build([rep], include_current_command=False)
    asset = payload["selection"]["assets"][0]
    assert asset == {
        "source": "dsh",
        "library": str(asset_env.dsh_path),
        "id_type": "OBJECT",
        "name": "Chair",
        "tags": ["wood", "chair"],
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    for forbidden in ("sourceVersion", "thumbnail", "pixels", "not sent"):
        assert forbidden not in encoded


def test_online_missing_or_no_local_copy_rejects_whole_batch_without_post(asset_env, monkeypatch):
    local = FakeAssetRep(
        "Chair",
        "OBJECT",
        full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Chair"),
        full_library_path=str(asset_env.dsh_path),
    )
    bad_reps = [
        FakeAssetRep(
            "Online",
            "OBJECT",
            full_path=_asset_uri(asset_env.user_path, "OBJECT", "Online"),
            full_library_path=str(asset_env.user_path),
            is_online=True,
        ),
        FakeAssetRep(
            "NotDownloaded",
            "OBJECT",
            full_path=_asset_uri(asset_env.user_path, "OBJECT", "NotDownloaded"),
            full_library_path=str(asset_env.user_path),
            is_downloaded=False,
        ),
        FakeAssetRep(
            "Missing",
            "OBJECT",
            full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Missing"),
            full_library_path=str(asset_env.dsh_path),
            is_missing=True,
        ),
        FakeAssetRep("NoCopy", "OBJECT", full_path="", full_library_path="", local_id=None),
        FakeAssetRep(
            "GhostPath",
            "OBJECT",
            full_path=_asset_uri(asset_env.assets_root / "gone.blend", "OBJECT", "GhostPath"),
            full_library_path=str(asset_env.assets_root / "gone.blend"),
        ),
    ]
    posted = []
    monkeypatch.setattr(
        selection.requests,
        "post",
        lambda *args, **kwargs: posted.append((args, kwargs)) or _Response(200, {"ok": True}),
    )
    for bad in bad_reps:
        for batch in ([bad], [local, bad]):
            result = _build(batch, include_current_command=False)
            assert result == {
                "ok": False,
                "error": "asset_not_local",
                "stage": "selection",
                "hint": result["hint"],
            }
            assert result["hint"]
            sent = _send(batch, timeout=1.0)
            assert sent["ok"] is False
            assert sent["error"] == "asset_not_local"
            assert sent["stage"] == "selection"
            assert "payload" not in sent
    assert posted == []


def test_zero_or_more_than_twenty_assets_are_structured_rejections(asset_env, monkeypatch):
    local = FakeAssetRep(
        "Chair",
        "OBJECT",
        full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Chair"),
        full_library_path=str(asset_env.dsh_path),
    )
    twenty_one = [
        FakeAssetRep(
            "Chair%02d" % i,
            "OBJECT",
            full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Chair%02d" % i),
            full_library_path=str(asset_env.dsh_path),
        )
        for i in range(21)
    ]
    posted = []
    monkeypatch.setattr(
        selection.requests,
        "post",
        lambda *args, **kwargs: posted.append((args, kwargs)) or _Response(200, {"ok": True}),
    )
    zero = _build([], include_current_command=False)
    assert zero["ok"] is False
    assert zero["error"] in ("invalid_asset_selection", "asset_too_many")
    assert zero["stage"] == "selection"
    assert zero["hint"]
    many = _build(twenty_one, include_current_command=False)
    assert many["ok"] is False
    assert many["error"] in ("asset_too_many", "invalid_asset_selection")
    assert many["stage"] == "selection"
    assert many["hint"]
    for selected in ([], twenty_one):
        sent = _send(selected)
        assert sent["ok"] is False
        assert sent["stage"] == "selection"
        assert "payload" not in sent
    assert posted == []
    assert _build([local], include_current_command=False)["selection"]["count"] == 1


def test_send_reuses_post_selection_payload_and_maps_success_and_failure(asset_env, monkeypatch):
    monkeypatch.delenv("DSHBB_GATEWAY_PORT", raising=False)
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: None)
    rep = FakeAssetRep(
        "Chair",
        "OBJECT",
        full_path=_asset_uri(asset_env.dsh_path, "OBJECT", "Chair"),
        full_library_path=str(asset_env.dsh_path),
    )
    calls = []
    seen_timeouts = []
    original_post_selection = selection._post_selection_payload

    def spy_post_selection(payload, timeout=3.0):
        seen_timeouts.append(timeout)
        return original_post_selection(payload, timeout=timeout)

    def fake_post(url, json=None, timeout=None):
        calls.append({"url": url, "json": json, "timeout": timeout})
        return _Response(200, {"ok": True, "seq": 5, "received_at": "now"})

    monkeypatch.setattr(selection, "_post_selection_payload", spy_post_selection)
    monkeypatch.setattr(selection.requests, "post", fake_post)
    result = _send([rep], timeout=2.5)
    assert result["ok"] is True
    assert result["seq"] == 5
    assert result["received_at"] == "now"
    assert result["payload"]["selection"]["kind"] == "asset"
    assert result["payload"]["selection"]["count"] == 1
    assert len(calls) == 1
    assert calls[0]["url"] == config.gateway_http_url() + "/host/selection"
    assert calls[0]["json"]["selection"]["assets"][0]["name"] == "Chair"
    assert calls[0]["timeout"] == 2.5
    assert seen_timeouts == [2.5]
    assert selection._selection_send_state["kind"] == "asset"
    assert selection._selection_send_state["count"] == 1

    monkeypatch.setattr(
        selection.requests,
        "post",
        lambda *a, **k: _Response(200, {"ok": False, "error": "invalid_asset_selection"}),
    )
    rejected = _send([rep], timeout=1.0)
    assert rejected["ok"] is False
    assert rejected["error"] == "invalid_asset_selection"
    assert rejected["payload"]["selection"]["kind"] == "asset"

    monkeypatch.setattr(
        selection.requests,
        "post",
        lambda *a, **k: _Response(500, {"ok": False}, json_error=False),
    )
    failed = _send([rep])
    assert failed["ok"] is False
    assert failed["error"] == "HTTP 500"


def test_build_uses_real_library_paths_for_faithful_library_backed_reps(asset_env):
    """Faithful Blender 4.2 representation: URI full_path + real full_library_path."""
    reps = _four_reps(asset_env)
    payload = _build(reps, include_current_command=False)
    assert payload.get("ok") is not False, payload
    assets = payload["selection"]["assets"]
    assert [a["source"] for a in assets] == ["dsh", "user", "essentials", "current_file"]
    assert assets[0]["library"] == str(asset_env.dsh_path)
    assert assets[1]["library"] == str(asset_env.user_path)
    assert assets[2]["library"] in (None, str(asset_env.essentials_path))
    assert assets[3]["library"] is None
    for asset, rep in zip(assets, reps):
        assert asset["library"] != rep.full_path
        assert asset["library"] is None or asset["library"] != rep.full_path
    assert assets[3]["source"] == "current_file"
    assert assets[3]["name"] == "Current_Chair"


def test_faithful_uri_with_online_or_nonlocal_library_is_rejected(asset_env, monkeypatch):
    good = _four_reps(asset_env)[0]
    online = FakeAssetRep(
        "Online",
        "OBJECT",
        full_path=_asset_uri(asset_env.user_path, "OBJECT", "Online"),
        full_library_path=str(asset_env.user_path),
        is_online=True,
    )
    ghost = FakeAssetRep(
        "Ghost",
        "OBJECT",
        full_path=_asset_uri(asset_env.assets_root / "gone.blend", "OBJECT", "Ghost"),
        full_library_path=str(asset_env.assets_root / "gone.blend"),
    )
    posted = []
    monkeypatch.setattr(
        selection.requests,
        "post",
        lambda *a, **k: posted.append((a, k)) or _Response(200, {"ok": True}),
    )
    for bad in (online, ghost):
        for batch in ([bad], [good, bad]):
            built = _build(batch, include_current_command=False)
            assert built["ok"] is False
            assert built["error"] == "asset_not_local"
            assert "selection" not in built
            sent = _send(batch)
            assert sent["ok"] is False
            assert sent["error"] == "asset_not_local"
            assert "payload" not in sent
    assert posted == []
