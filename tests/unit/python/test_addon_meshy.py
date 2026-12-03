"""Meshy generation: request routing, submit -> poll -> GLB import, failure surfacing.

HTTP is faked at the integration client's `requests` reference; the GLB import is
faked at the command module's `clean_imported_glb` reference (real import is E2E).
"""

from __future__ import annotations

import base64
import importlib
import os
from types import SimpleNamespace

import pytest

import bpy_stub

bpy = bpy_stub.install()

config = importlib.import_module("blender.addon.dsh_blender_bridge.config")
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
meshy_client = importlib.import_module("blender.addon.dsh_blender_bridge.integrations.meshy_client")
meshy_commands = importlib.import_module("blender.addon.dsh_blender_bridge.commands.meshy")

KEY = "msy-test-key"
GLB_URL = "https://assets.meshy.ai/tasks/t1/model.glb?Expires=1&Signature=abc"
GLB_BYTES = b"glTF\x02\x00\x00\x00fake"


class _Response:
    def __init__(self, status=200, payload=None, content=b""):
        self.status_code = status
        self.ok = 200 <= status < 300
        self.reason = "OK" if self.ok else "Error"
        self._payload = payload
        self._content = content

    def json(self):
        if self._payload is None:
            raise ValueError("no json")
        return self._payload

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError("HTTP %d" % self.status_code)

    def iter_content(self, chunk_size=8192):
        yield self._content


class _FakeRequests:
    """Routes GET/POST by URL and records every call."""

    def __init__(self, tasks):
        self.calls = []
        self.tasks = tasks  # task_id -> task object

    def post(self, url, headers=None, json=None, timeout=None):
        self.calls.append(("POST", url, headers or {}, json))
        if headers.get("Authorization") != "Bearer " + KEY:
            return _Response(401, {"message": "Invalid API key"})
        return _Response(202, {"result": "t1"})

    def get(self, url, headers=None, stream=False, timeout=None):
        self.calls.append(("GET", url, headers or {}, None))
        if url.startswith("https://assets.meshy.ai/"):
            return _Response(200, content=GLB_BYTES)
        return _Response(200, self.tasks[url.rsplit("/", 1)[-1]])


@pytest.fixture
def server(monkeypatch):
    scene = bpy.context.scene
    monkeypatch.setattr(scene, "dshbb_use_meshy", True)
    monkeypatch.setattr(scene, "dshbb_meshy_ai_model", "meshy-6-lite")
    monkeypatch.setattr(bpy.app, "online_access", True)
    monkeypatch.setenv("DSHBB_MESHY_API_KEY", KEY)
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: None)
    return server_module.DSHBlenderBridgeServer()


def _fake(monkeypatch, tasks):
    fake = _FakeRequests(tasks)
    monkeypatch.setattr(meshy_client, "requests", fake)
    return fake


def test_build_request_routes_inputs_to_the_right_task(tmp_path):
    kind, body = meshy_client.build_meshy_request(text_prompt="a crate", ai_model="meshy-6")
    assert kind == "text-to-3d"
    assert body == {"mode": "preview", "prompt": "a crate", "ai_model": "meshy-6"}

    kind, body = meshy_client.build_meshy_request(preview_task_id="p1",
                                                  options={"enable_pbr": True})
    assert (kind, body) == ("text-to-3d", {"mode": "refine", "preview_task_id": "p1",
                                           "enable_pbr": True})

    image = tmp_path / "ref.png"
    image.write_bytes(b"\x89PNG")
    kind, body = meshy_client.build_meshy_request(images=[str(image)])
    assert kind == "image-to-3d"
    assert body["image_url"] == "data:image/png;base64," + base64.b64encode(b"\x89PNG").decode()

    urls = ["https://example.com/%d.png" % i for i in range(3)]
    kind, body = meshy_client.build_meshy_request(images=urls)
    assert (kind, body) == ("multi-image-to-3d", {"image_urls": urls})

    with pytest.raises(meshy_client.MeshyError, match="at most 4"):
        meshy_client.build_meshy_request(images=urls * 2)
    with pytest.raises(meshy_client.MeshyError, match="Give text_prompt"):
        meshy_client.build_meshy_request()


def test_submit_poll_import_round_trip(server, monkeypatch):
    fake = _fake(monkeypatch, {"t1": {"id": "t1", "status": "IN_PROGRESS", "progress": 40}})
    job = server.create_meshy_job(text_prompt="a wooden crate")
    assert job == {"task_id": "t1", "kind": "text-to-3d"}
    method, url, headers, body = fake.calls[0]
    assert (method, url) == ("POST", "https://api.meshy.ai/openapi/v2/text-to-3d")
    assert headers == {"Authorization": "Bearer " + KEY}
    assert body == {"mode": "preview", "prompt": "a wooden crate", "ai_model": "meshy-6-lite"}

    status = server.poll_meshy_job_status("t1")
    assert status["status"] == "IN_PROGRESS" and status["done"] is False
    assert fake.calls[-1][1] == "https://api.meshy.ai/openapi/v2/text-to-3d/t1"

    fake.tasks["t1"] = {"id": "t1", "status": "SUCCEEDED", "progress": 100,
                        "model_urls": {"glb": GLB_URL, "fbx": "https://assets.meshy.ai/x.fbx"}}
    imported = {}

    def fake_clean(filepath, mesh_name=None):
        with open(filepath, "rb") as handle:
            imported["bytes"] = handle.read()
        imported["path"] = filepath
        return SimpleNamespace(name=mesh_name, type="EMPTY",
                               location=SimpleNamespace(x=0, y=0, z=0),
                               rotation_euler=SimpleNamespace(x=0, y=0, z=0),
                               scale=SimpleNamespace(x=1, y=1, z=1))

    monkeypatch.setattr(meshy_commands, "clean_imported_glb", fake_clean)
    result = server.import_generated_asset_meshy("t1", "Crate")
    assert result["succeed"] is True and result["name"] == "Crate"
    assert imported["bytes"] == GLB_BYTES
    assert not os.path.exists(imported["path"])  # temp GLB cleaned up

    download = [c for c in fake.calls if c[1] == GLB_URL]
    assert len(download) == 1
    assert "Authorization" not in download[0][2]  # key never sent to the asset host


def test_failed_task_surfaces_task_error(server, monkeypatch):
    _fake(monkeypatch, {"t1": {"id": "t1", "status": "FAILED",
                               "task_error": {"message": "Prompt rejected by moderation"}}})
    status = server.poll_meshy_job_status("t1", kind="image-to-3d")
    assert status["done"] is True
    assert status["error"] == "Prompt rejected by moderation"

    result = server.import_generated_asset_meshy("t1", "X", kind="image-to-3d")
    assert result["succeed"] is False
    assert "FAILED" in result["error"] and "Prompt rejected" in result["error"]


def test_http_errors_and_missing_key_are_reported(server, monkeypatch):
    _fake(monkeypatch, {})
    monkeypatch.setenv("DSHBB_MESHY_API_KEY", "wrong")
    assert "HTTP 401 Invalid API key" in server.create_meshy_job(text_prompt="x")["error"]

    monkeypatch.delenv("DSHBB_MESHY_API_KEY")
    assert server.create_meshy_job(text_prompt="x") == {"error": "Meshy API key is not given"}
    assert server.get_meshy_status()["enabled"] is False


def test_disabled_toggle_and_online_access_block_network_calls(server, monkeypatch):
    fake = _fake(monkeypatch, {})
    assert server.get_meshy_status()["enabled"] is True

    monkeypatch.setattr(bpy.app, "online_access", False)
    assert server.create_meshy_job(text_prompt="x")["code"] == "network_policy"

    monkeypatch.setattr(bpy.context.scene, "dshbb_use_meshy", False)
    assert "disabled" in server.poll_meshy_job_status("t1")["error"]
    assert server.get_meshy_status()["enabled"] is False
    assert fake.calls == []
