"""6.4/7.1: dispatch validation, pause gate and stable failure codes."""

import importlib
import sys
from pathlib import Path

import bpy_stub

bpy_stub.install()
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
dispatch = importlib.import_module("blender.addon.dsh_blender_bridge.dispatch")
context_module = importlib.import_module("blender.addon.dsh_blender_bridge.commands.context")


def _ctx():
    return context_module.CommandContext()


def _assert_failure(out, code):
    assert out["status"] == "error"
    assert out["ok"] is False
    assert out["code"] == code
    assert out["stage"]
    assert out["fix"]
    assert isinstance(out["retryable"], bool)
    assert out["message"]
    expected = {"status", "ok", "code", "stage", "fix", "retryable", "message"}
    if code == "internal_error":
        expected.add("evidence")
        assert "Traceback" in out["evidence"]["traceback"]
    assert set(out) == expected


def test_unknown_parameter_is_rejected_before_the_handler():
    out = dispatch.execute(_ctx(), {"type": "ping", "params": {"bogus": 1}})
    _assert_failure(out, "invalid_params")


def test_missing_required_parameter_is_rejected_before_the_handler():
    out = dispatch.execute(_ctx(), {"type": "get_object_info", "params": {}})
    _assert_failure(out, "invalid_params")
    assert "name" in out["message"]


def test_wrong_type_is_rejected_before_the_handler():
    out = dispatch.execute(_ctx(), {"type": "get_object_info", "params": {"name": 3}})
    _assert_failure(out, "invalid_params")
    assert "name" in out["message"]


def test_unknown_command_uses_unknown_command():
    out = dispatch.execute(_ctx(), {"type": "definitely_not_a_command", "params": {}})
    _assert_failure(out, "unknown_command")


def test_paused_write_is_rejected_but_read_is_allowed(monkeypatch):
    monkeypatch.setattr(dispatch, "ai_paused", lambda: True)
    write = dispatch.execute(_ctx(), {"type": "execute_code", "params": {"code": "x"}})
    _assert_failure(write, "human_paused")
    assert write["stage"] == "session"
    assert write["retryable"] is True
    read = dispatch.execute(_ctx(), {"type": "ping"})
    assert read["status"] == "success"
    assert dispatch.execute(_ctx(), {"type": "get_scene_info"})["status"] == "success"


def test_success_shape_is_unchanged_and_internal_errors_are_enveloped():
    ok = dispatch.execute(_ctx(), {"type": "ping"})
    assert ok == {"status": "success", "result": {"pong": True}}
    out = dispatch.execute(_ctx(), {
        "type": "execute_code",
        "params": {"code": "raise RuntimeError('boom')"},
    })
    _assert_failure(out, "internal_error")
    assert out["retryable"] is False


def test_presence_parameter_is_accepted_by_dispatch():
    out = dispatch.execute(_ctx(), {
        "type": "get_viewport_screenshot",
        "params": {"presence": True, "max_size": 320},
    })
    assert out["status"] == "success"
    assert out["result"] == {"success": True, "presence": True}


def test_schema_bounds_and_enum_are_rejected_before_the_handler():
    low = dispatch.execute(_ctx(), {
        "type": "get_viewport_screenshot",
        "params": {"max_size": 0},
    })
    _assert_failure(low, "invalid_params")
    assert "max_size" in low["message"]
    enum = dispatch.execute(_ctx(), {
        "type": "get_viewport_screenshot",
        "params": {"format": "gif"},
    })
    _assert_failure(enum, "invalid_params")
    assert "format" in enum["message"]
    enum_asset = dispatch.execute(_ctx(), {
        "type": "get_polyhaven_categories",
        "params": {"asset_type": "nope"},
    })
    _assert_failure(enum_asset, "unknown_command")


def test_enum_is_rejected_before_the_handler_when_the_gate_is_on(monkeypatch):
    import bpy
    bpy.context.scene.dshbb_use_polyhaven = True
    out = dispatch.execute(_ctx(), {
        "type": "get_polyhaven_categories",
        "params": {"asset_type": "nope"},
    })
    _assert_failure(out, "invalid_params")
    assert "asset_type" in out["message"]


def test_schema_is_the_only_type_source(monkeypatch):
    """A handler signature must not override the declared schema."""
    seen = []

    def handler(_ctx, **params):
        seen.append(params)
        return {"ok": True}

    monkeypatch.setattr(dispatch, "resolve_handler", lambda _ctx, _name: handler)
    out = dispatch.execute(_ctx(), {"type": "get_object_info", "params": {"name": 3}})
    _assert_failure(out, "invalid_params")
    assert seen == []
