"""6.6: presence arrives only through presence_update and reaches the drawing layer."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path

import bpy_stub

bpy_stub.install()
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
registry = importlib.import_module("blender.addon.dsh_blender_bridge.generated.commands")
presence_draw = importlib.import_module("blender.addon.dsh_blender_bridge.presence_draw")


def test_presence_update_is_pause_safe_and_queued():
    server = server_module.DSHBlenderBridgeServer(gateway_port=1)
    payload = {"agents": [{"id": "a", "displayName": "agent"}], "paused": False, "instanceId": "i"}
    frame = json.dumps({"type": "presence_update", "params": {"presence": payload}})
    server.dispatcher.accept(frame, lambda _text: None)
    assert server.dispatcher.qsize() == 1
    command, _send, request_id = server.dispatcher.get_nowait()
    assert command == {"type": "presence_update", "presence": payload}
    assert request_id is None
    server.dispatcher.put((command, None, None))
    server.dispatcher.tick()
    assert server.presence_state.snapshot() == payload
    assert presence_draw.get_presence()["agents"] == payload["agents"]


def test_presence_capability_is_not_a_registered_command():
    assert "presence_update" not in registry.COMMAND_NAMES
    assert "presence_update" not in registry.WIRE_SPECS


def test_legacy_presence_only_screenshot_keeps_the_old_success_receipt():
    presence_draw.clear_presence()
    server = server_module.DSHBlenderBridgeServer(gateway_port=1)
    response = server.execute_command({
        "type": "get_viewport_screenshot",
        "params": {"presence": json.dumps({"agents": [{"id": "old"}]})},
    })
    assert response == {"status": "success", "result": {"success": True, "presence": True}}
    assert server.presence_state.snapshot() is None
    assert presence_draw.get_presence()["agents"] == []
