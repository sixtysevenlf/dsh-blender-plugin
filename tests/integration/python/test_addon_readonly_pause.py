"""Pause-safe read-only see/presence path.

Sessions spec: pause blocks agent writes but not reads, see, or presence. The
add-on keeps execute_code blocked and exposes both read-only payloads on the
already pause-safe internal command get_viewport_screenshot, so no command is
added and the 25 registered / 26 wire counts stay intact.
"""

from __future__ import annotations

import importlib
import json
import os
import subprocess
import sys
import types

import bpy_stub

bpy = bpy_stub.install()

server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
protocol = importlib.import_module("blender.addon.dsh_blender_bridge.protocol")


def _server():
    return server_module.DSHBlenderBridgeServer()


def test_read_only_capture_and_presence_stay_available_while_paused():
    assert protocol.is_pause_safe_command("get_viewport_screenshot") is True
    assert protocol.is_pause_safe_command("execute_code") is False
    server = _server()
    bpy.context.scene.dshbb_ai_paused = True
    try:
        blocked = server.execute_command({"type": "execute_code", "params": {"code": "1+1"}})
        assert blocked["error"] == "AI_PAUSED"

        presence = server.execute_command({
            "type": "get_viewport_screenshot",
            "params": {"presence": json.dumps({"agents": [], "paused": True})},
        })
        assert presence["status"] == "success", presence
        assert presence["result"] == {"success": True, "presence": True}
    finally:
        bpy.context.scene.dshbb_ai_paused = False


def test_full_window_area_capture_stays_available_while_paused(monkeypatch, tmp_path):
    shot = tmp_path / "area.png"
    screen = types.SimpleNamespace(areas=[types.SimpleNamespace(type="VIEW_3D")])
    window = types.SimpleNamespace(screen=screen)

    def screenshot_area(filepath=None):
        with open(filepath, "wb") as handle:
            handle.write(b"\x89PNG\r\n")

    monkeypatch.setattr(bpy.ops.screen, "screenshot_area", screenshot_area, raising=False)
    monkeypatch.setattr(bpy.context, "screen", screen, raising=False)
    monkeypatch.setattr(bpy.context.window_manager, "windows", [window], raising=False)
    monkeypatch.setattr(bpy.data, "images", types.SimpleNamespace(
        load=lambda path: types.SimpleNamespace(size=(40, 20)),
        remove=lambda image: None,
    ), raising=False)

    server = _server()
    bpy.context.scene.dshbb_ai_paused = True
    try:
        response = server.execute_command({
            "type": "get_viewport_screenshot",
            "params": {"area": 0, "filepath": str(shot), "format": "png"},
        })
    finally:
        bpy.context.scene.dshbb_ai_paused = False

    assert response["status"] == "success", response
    result = response["result"]
    assert result["success"] is True
    assert result["method"] == "screenshot_area"
    assert (result["width"], result["height"]) == (40, 20)
    assert shot.is_file()


def test_read_only_capture_delegates_to_the_shared_kernel(monkeypatch):
    spec = {"mode": "camera", "max_size": 544, "path": "C:/tmp/dsh.png"}
    seen = {}

    def capture(spec_json):
        seen.update(json.loads(spec_json))
        return {
            "ok": True,
            "path": "C:/tmp/dsh.png",
            "width": 544,
            "height": 306,
            "matrix": {"view": [], "proj": []},
            "meta": {},
            "ms": 1,
        }

    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.api = lambda addr: {"capture": capture} if addr == "render.view" else None
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", kernel)
    server = _server()
    response = server.execute_command({
        "type": "get_viewport_screenshot",
        "params": {"spec": spec},
    })
    assert response["status"] == "success", response
    assert response["result"]["ok"] is True
    assert seen == spec


def test_read_only_capture_without_a_kernel_is_an_explicit_error(monkeypatch):
    monkeypatch.delitem(sys.modules, "dsh_rt_kernel", raising=False)
    server = _server()
    response = server.execute_command({
        "type": "get_viewport_screenshot",
        "params": {"spec": {"mode": "current"}},
    })
    assert response["status"] == "success"
    assert response["result"]["ok"] is False
    assert response["result"]["code"] == "kernel_not_loaded"
    assert "fix" in response["result"]


def test_invalid_capture_spec_is_rejected():
    server = _server()
    response = server.execute_command({
        "type": "get_viewport_screenshot",
        "params": {"spec": "not json"},
    })
    assert response["result"]["ok"] is False
    assert response["result"]["code"] == "invalid_spec"


def test_view_module_imports_without_a_kernel_in_a_cold_process():
    """view.py must not require K.dsh_kit at import time (paused capture path)."""
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [os.path.join(root, "blender", "python"), os.path.join(root, "tests", "helpers")]
    )
    env.setdefault("PYTHONIOENCODING", "utf-8")
    code = chr(10).join(
        [
            "import bpy_stub; bpy_stub.install()",
            "import sys",
            "assert 'dsh_rt_kernel' not in sys.modules",
            "import dsh_blender_runtime.render.view as view",
            "assert callable(view.capture)",
            "print('cold-import-ok')",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=120
    )
    assert result.returncode == 0, result.stderr
    assert "cold-import-ok" in result.stdout


def test_paused_capture_prefers_the_session_root_over_the_kernel(monkeypatch, tmp_path):
    """The handshake root is authoritative; the kernel table is only a fallback."""
    repo = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    monkeypatch.syspath_prepend(os.path.join(repo, "blender", "python"))
    spec = {"mode": "camera", "max_size": 320, "path": str(tmp_path / "frame.png")}
    seen = {}

    def capture(spec_json):
        seen.update(json.loads(spec_json))
        return {"ok": True, "path": spec["path"], "width": 320, "height": 180, "ms": 1}

    fake = types.ModuleType("dsh_blender_runtime.render.view")
    fake.API = {"capture": capture}
    monkeypatch.setitem(sys.modules, "dsh_blender_runtime.render.view", fake)
    monkeypatch.delitem(sys.modules, "dsh_rt_kernel", raising=False)

    server = _server()
    server.settings.ack = {"runtime": {"root": str(tmp_path)}}
    bpy.context.scene.dshbb_ai_paused = True
    try:
        response = server.execute_command({
            "type": "get_viewport_screenshot",
            "params": {"spec": spec},
        })
    finally:
        bpy.context.scene.dshbb_ai_paused = False

    assert response["status"] == "success", response
    assert response["result"]["ok"] is True
    assert seen == spec
    assert os.path.normcase(os.path.abspath(str(tmp_path))) in {
        os.path.normcase(os.path.abspath(entry)) for entry in sys.path if entry
    }
