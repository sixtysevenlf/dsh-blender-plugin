"""6.4: dispatch validation, pause gate and stable failure codes."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import bpy_stub

bpy_stub.install()
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
dispatch = importlib.import_module("blender.addon.dsh_blender_bridge.dispatch")


class _Server:
    def _resolve_handler(self, command_type):
        if command_type == "ping":
            return lambda _server, **kwargs: {"pong": True}
        if command_type == "get_object_info":
            return lambda name="", **kwargs: {"name": name}
        if command_type == "execute_code":
            return lambda code="", **kwargs: {"code": code}
        return None

    def online_access_enabled(self):
        return True


def test_unknown_parameter_is_rejected():
    out = dispatch.execute(_Server(), {"type": "ping", "params": {"bogus": 1}})
    assert out["status"] == "error"
    assert out["code"] == "invalid_params"
    assert out["stage"] == "bpy"


def test_wrong_type_is_rejected():
    out = dispatch.execute(_Server(), {"type": "get_object_info", "params": {"name": 3}})
    assert out["code"] == "invalid_params"
    assert "name" in out["message"]


def test_paused_write_is_rejected_but_read_is_allowed(monkeypatch):
    monkeypatch.setattr(dispatch, "ai_paused", lambda: True)
    write = dispatch.execute(_Server(), {"type": "execute_code", "params": {"code": "x"}})
    assert write["code"] == "human_paused"
    assert write["stage"] == "session"
    assert write["retryable"] is True
    read = dispatch.execute(_Server(), {"type": "ping"})
    assert read["status"] == "success"


def test_success_and_internal_error_codes():
    ok = dispatch.execute(_Server(), {"type": "ping"})
    assert ok == {"status": "success", "result": {"pong": True}}
    class Boom(_Server):
        def _resolve_handler(self, command_type):
            return lambda _server, **kwargs: (_ for _ in ()).throw(RuntimeError("boom"))
    out = dispatch.execute(Boom(), {"type": "ping"})
    assert out["status"] == "error"
    assert out["code"] == "internal_error"
    assert out["retryable"] is False
