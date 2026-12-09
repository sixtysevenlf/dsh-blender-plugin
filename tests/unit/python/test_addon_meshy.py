"""Meshy generation (API v2): request routing, submit -> poll -> GLB import, failure surfacing.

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
TASKS_URL = "https://api.meshy.ai/openapi/v2/tasks"


class _Response:
    def __init__(self, status=200, payload=None, content=b"", headers=None):
        self.status_code = status
        self.ok = 200 <= status < 300
        self.reason = "OK" if self.ok else "Error"
        self.headers = headers or {}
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


def _api_error(code, message, kind="invalid_input"):
    return {"type": kind, "code": code, "message": message, "doc_url": None}


class _FakeRequests:
    """Routes GET/POST by URL and records every call.

    `tasks` maps a task id to a task object, or to a ready _Response for errors.
    """

    def __init__(self, tasks):
        self.calls = []
        self.tasks = tasks
        self.submit_response = None

    def post(self, url, headers=None, json=None, timeout=None):
        self.calls.append(("POST", url, headers or {}, json))
        if headers.get("Authorization") != "Bearer " + KEY:
            return _Response(401, _api_error("api_key_invalid", "Invalid API key",
                                             "authentication_error"))
        if self.submit_response is not None:
            return self.submit_response
        return _Response(202, {"id": "t1", "status": "PENDING", "progress": 0, "output": None},
                         headers={"Retry-After": "3"})

    def get(self, url, headers=None, stream=False, timeout=None):
        self.calls.append(("GET", url, headers or {}, None))
        if url.startswith("https://assets.meshy.ai/"):
            return _Response(200, content=GLB_BYTES)
        task = self.tasks[url.rsplit("/", 1)[-1]]
        return task if isinstance(task, _Response) else _Response(200, task)


@pytest.fixture
def server(monkeypatch):
    scene = bpy.context.scene
    monkeypatch.setattr(scene, "dshbb_use_meshy", True)
    monkeypatch.setattr(scene, "dshbb_meshy_ai_model", "latest")
    monkeypatch.setattr(bpy.app, "online_access", True)
    monkeypatch.setenv("DSHBB_MESHY_API_KEY", KEY)
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: None)
    return server_module.DSHBlenderBridgeServer().dispatcher.context


def _fake(monkeypatch, tasks):
    fake = _FakeRequests(tasks)
    monkeypatch.setattr(meshy_client, "requests", fake)
    return fake


def test_build_request_makes_one_textured_task_per_input(tmp_path):
    kind, body = meshy_client.build_meshy_request(text_prompt="a crate", ai_model="meshy-6")
    assert kind == "text-to-3d"
    assert body == {"prompt": "a crate", "ai_model": "meshy-6", "should_texture": True,
                    "texture_model": "meshy-7", "enable_pbr": True}
    assert "mode" not in body  # preview / refine is retired on March 15, 2027

    # Meshy 6 Lite geometry pairs with the Meshy 6 Lite texture; an explicit choice wins.
    _, body = meshy_client.build_meshy_request(text_prompt="a crate", ai_model="meshy-6-lite")
    assert body["texture_model"] == "meshy-6-lite"
    _, body = meshy_client.build_meshy_request(text_prompt="a crate", ai_model="meshy-6-lite",
                                               texture_model="meshy-7",
                                               options={"enable_pbr": False})
    assert (body["texture_model"], body["enable_pbr"]) == ("meshy-7", False)

    image = tmp_path / "ref.png"
    image.write_bytes(b"\x89PNG")
    kind, body = meshy_client.build_meshy_request(images=[str(image)], ai_model="latest")
    assert kind == "image-to-3d"
    assert body["image_url"] == "data:image/png;base64," + base64.b64encode(b"\x89PNG").decode()
    assert body["texture_model"] == "meshy-7" and body["should_texture"] is True

    urls = ["https://example.com/%d.png" % i for i in range(3)]
    kind, body = meshy_client.build_meshy_request(images=urls)
    assert kind == "multi-image-to-3d"
    assert body["image_urls"] == urls and body["texture_model"] == "meshy-7"

    with pytest.raises(meshy_client.MeshyError, match="at most 4"):
        meshy_client.build_meshy_request(images=urls * 2)
    with pytest.raises(meshy_client.MeshyError, match="Give text_prompt"):
        meshy_client.build_meshy_request()


def test_submit_poll_import_round_trip(server, monkeypatch):
    fake = _fake(monkeypatch, {"t1": {"id": "t1", "type": "text-to-3d", "status": "IN_PROGRESS",
                                      "progress": 40, "output": None}})
    job = meshy_commands.create_meshy_job(server, text_prompt="a wooden crate")
    assert job == {"task_id": "t1", "kind": "text-to-3d", "retry_after": 3.0}
    method, url, headers, body = fake.calls[0]
    assert (method, url) == ("POST", "https://api.meshy.ai/openapi/v2/text-to-3d")
    assert headers == {"Authorization": "Bearer " + KEY}
    assert body == {"prompt": "a wooden crate", "ai_model": "latest", "should_texture": True,
                    "texture_model": "meshy-7", "enable_pbr": True}

    status = meshy_commands.poll_meshy_job_status(server, "t1")
    assert status["status"] == "IN_PROGRESS" and status["done"] is False
    assert status["retry_after"] == 5  # Meshy's default when no Retry-After is sent
    assert fake.calls[-1][1] == TASKS_URL + "/t1"

    fake.tasks["t1"] = {"id": "t1", "type": "text-to-3d", "status": "SUCCEEDED", "progress": 100,
                        "consumed_credits": 30,
                        "output": {"model_urls": {"glb": GLB_URL,
                                                  "fbx": "https://assets.meshy.ai/x.fbx"},
                                   "thumbnail_url": "https://assets.meshy.ai/p.png"}}
    status = meshy_commands.poll_meshy_job_status(server, "t1")
    assert status["glb_url"] == GLB_URL and status["consumed_credits"] == 30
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
    result = meshy_commands.import_generated_asset_meshy(server, "t1", "Crate")
    assert result["succeed"] is True and result["name"] == "Crate"
    assert imported["bytes"] == GLB_BYTES
    assert not os.path.exists(imported["path"])  # temp GLB cleaned up

    download = [c for c in fake.calls if c[1] == GLB_URL]
    assert len(download) == 1
    assert "Authorization" not in download[0][2]  # key never sent to the asset host


def test_failed_task_surfaces_task_error_and_whether_to_retry(server, monkeypatch):
    fake = _fake(monkeypatch, {"t1": {"id": "t1", "type": "image-to-3d", "status": "FAILED",
                                      "task_error": {"type": "invalid_input", "code": None,
                                                     "message": "Image has no object"}}})
    status = meshy_commands.poll_meshy_job_status(server, "t1")
    assert status["done"] is True
    assert status["error"] == "Image has no object"
    assert status["retryable"] is False

    result = meshy_commands.import_generated_asset_meshy(server, "t1", "X")
    assert result["succeed"] is False
    assert "FAILED" in result["error"] and "Image has no object" in result["error"]

    fake.tasks["t1"] = {"id": "t1", "status": "FAILED",
                        "task_error": {"type": "service_unavailable", "message": "busy"}}
    assert meshy_commands.poll_meshy_job_status(server, "t1")["retryable"] is True


def test_request_errors_branch_on_the_v2_code(server, monkeypatch):
    fake = _fake(monkeypatch, {})

    monkeypatch.setenv("DSHBB_MESHY_API_KEY", "wrong")
    error = meshy_commands.create_meshy_job(server, text_prompt="x")
    assert "HTTP 401 api_key_invalid: Invalid API key" in error["error"]
    assert error["code"] == "api_key_invalid" and error["retryable"] is False
    monkeypatch.setenv("DSHBB_MESHY_API_KEY", KEY)

    def submit(status, code, message, kind="invalid_input", headers=None):
        fake.submit_response = _Response(status, _api_error(code, message, kind), headers=headers)
        return meshy_commands.create_meshy_job(server, text_prompt="x")

    queued = submit(429, "pending_task_limit_reached", "Too many pending tasks", "rate_limited")
    assert "wait for one to finish" in queued["error"]
    assert "retry_after" not in queued and queued["retryable"] is True
    fast = submit(429, "rate_limit_exceeded", "Slow down", "rate_limited", {"Retry-After": "2"})
    assert "wait 2s and retry" in fast["error"] and fast["retry_after"] == 2.0

    # 403 is moderation only when the code says so.
    assert "content moderation" in submit(403, "moderation_blocked_nsfw", "blocked")["error"]
    ip = submit(403, "ip_not_authorized", "1.2.3.4 is not allowed", "permission_denied")
    assert "IP allowlist" in ip["error"] and "1.2.3.4" in ip["error"]
    assert "moderation" not in ip["error"]
    credits = submit(402, "insufficient_credits", "Not enough credits", "insufficient_credits")
    assert "not have enough credits" in credits["error"]

    monkeypatch.delenv("DSHBB_MESHY_API_KEY")
    assert meshy_commands.create_meshy_job(server, text_prompt="x") == {"error": "Meshy API key is not given"}
    assert meshy_commands.get_meshy_status(server)["enabled"] is False


def test_poll_errors_say_whether_to_read_again(server, monkeypatch):
    fake = _fake(monkeypatch, {
        "gone": _Response(404, _api_error("task_not_found", "Task not found", "not_found")),
        "busy": _Response(503, _api_error("service_unavailable", "Maintenance",
                                          "service_unavailable")),
        "slow": _Response(429, _api_error("rate_limit_exceeded", "Slow down", "rate_limited"),
                          headers={"Retry-After": "4"}),
    })
    gone = meshy_commands.poll_meshy_job_status(server, "gone")
    assert gone["retryable"] is False and "task_not_found" in gone["error"]
    assert meshy_commands.poll_meshy_job_status(server, "busy")["retryable"] is True
    slow = meshy_commands.poll_meshy_job_status(server, "slow")
    assert slow["retryable"] is True and slow["retry_after"] == 4.0
    assert [c[1] for c in fake.calls] == [TASKS_URL + "/gone", TASKS_URL + "/busy",
                                          TASKS_URL + "/slow"]

    class _Offline(_FakeRequests):
        def get(self, url, headers=None, stream=False, timeout=None):
            raise ConnectionError("connection reset")

    monkeypatch.setattr(meshy_client, "requests", _Offline({}))
    offline = meshy_commands.poll_meshy_job_status(server, "t1")
    assert offline["retryable"] is True and "connection reset" in offline["error"]


def test_disabled_toggle_and_online_access_block_network_calls(server, monkeypatch):
    fake = _fake(monkeypatch, {})
    assert meshy_commands.get_meshy_status(server)["enabled"] is True

    monkeypatch.setattr(bpy.app, "online_access", False)
    assert meshy_commands.create_meshy_job(server, text_prompt="x")["code"] == "network_policy"

    monkeypatch.setattr(bpy.context.scene, "dshbb_use_meshy", False)
    assert "disabled" in meshy_commands.poll_meshy_job_status(server, "t1")["error"]
    assert meshy_commands.get_meshy_status(server)["enabled"] is False
    assert fake.calls == []
