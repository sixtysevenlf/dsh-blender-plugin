"""6.4: dispatch validation, pause gate and stable failure codes."""

import importlib
import sys
from pathlib import Path

import bpy_stub

bpy_stub.install()
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
dispatch = importlib.import_module("blender.addon.dsh_blender_bridge.dispatch")


class _Server:
    def __init__(self):
        self.calls = []

    def _resolve_handler(self, command_type):
        if command_type == "ping":
            return lambda _server, **kwargs: {"pong": True}
        if command_type == "get_object_info":
            def object_info(_server, name: str, **kwargs):
                self.calls.append(("get_object_info", name))
                return {"name": name}
            return object_info
        if command_type == "get_scene_info":
            return lambda _server, **kwargs: {"scene": "ok"}
        if command_type == "execute_code":
            def execute_code(_server, code: str, **kwargs):
                self.calls.append(("execute_code", code))
                return {"code": code}
            return execute_code
        if command_type == "get_viewport_screenshot":
            return lambda _server, **kwargs: {"captured": True}
        return None

    def online_access_enabled(self):
        return True


def _assert_failure(out, code):
    assert out["status"] == "error"
    assert out["ok"] is False
    assert out["code"] == code
    assert out["stage"]
    assert out["fix"]
    assert isinstance(out["retryable"], bool)
    assert out["message"]
    assert set(out) == {"status", "ok", "code", "stage", "fix", "retryable", "message"}


def test_unknown_parameter_is_rejected_before_the_handler():
    server = _Server()
    out = dispatch.execute(server, {"type": "ping", "params": {"bogus": 1}})
    _assert_failure(out, "invalid_params")
    assert server.calls == []


def test_missing_required_parameter_is_rejected_before_the_handler():
    server = _Server()
    out = dispatch.execute(server, {"type": "get_object_info", "params": {}})
    _assert_failure(out, "invalid_params")
    assert server.calls == []


def test_wrong_type_is_rejected_before_the_handler():
    server = _Server()
    out = dispatch.execute(server, {"type": "get_object_info", "params": {"name": 3}})
    _assert_failure(out, "invalid_params")
    assert "name" in out["message"]
    assert server.calls == []


def test_unknown_command_uses_unknown_command():
    out = dispatch.execute(_Server(), {"type": "definitely_not_a_command", "params": {}})
    _assert_failure(out, "unknown_command")


def test_paused_write_is_rejected_but_read_is_allowed(monkeypatch):
    monkeypatch.setattr(dispatch, "ai_paused", lambda: True)
    server = _Server()
    write = dispatch.execute(server, {"type": "execute_code", "params": {"code": "x"}})
    _assert_failure(write, "human_paused")
    assert write["stage"] == "session"
    assert write["retryable"] is True
    assert server.calls == []
    read = dispatch.execute(server, {"type": "ping"})
    assert read["status"] == "success"
    assert dispatch.execute(server, {"type": "get_scene_info"})["status"] == "success"


def test_success_shape_is_unchanged_and_internal_errors_are_enveloped():
    ok = dispatch.execute(_Server(), {"type": "ping"})
    assert ok == {"status": "success", "result": {"pong": True}}
    class Boom(_Server):
        def _resolve_handler(self, command_type):
            return lambda _server, **kwargs: (_ for _ in ()).throw(RuntimeError("boom"))
    out = dispatch.execute(Boom(), {"type": "ping"})
    _assert_failure(out, "internal_error")
    assert out["retryable"] is False


def test_presence_parameter_is_accepted_by_dispatch():
    server = _Server()
    out = dispatch.execute(server, {
        "type": "get_viewport_screenshot",
        "params": {"presence": True, "max_size": 320},
    })
    assert out["status"] == "success"
    assert out["result"] == {"captured": True}


def test_schema_bounds_and_enum_are_rejected_before_the_handler():
    server = _Server()
    low = dispatch.execute(server, {
        "type": "get_viewport_screenshot",
        "params": {"max_size": 0},
    })
    _assert_failure(low, "invalid_params")
    assert "max_size" in low["message"]
    enum = dispatch.execute(server, {
        "type": "get_viewport_screenshot",
        "params": {"format": "gif"},
    })
    _assert_failure(enum, "invalid_params")
    assert "format" in enum["message"]
    assert server.calls == []
