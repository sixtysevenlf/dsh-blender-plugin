"""6.6: the addon applies presence only from presence_update and advertises it."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import bpy_stub

bpy_stub.install()
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
registry = importlib.import_module("blender.addon.dsh_blender_bridge.generated.commands")


def test_presence_update_is_pause_safe_and_queued():
    server = server_module.DSHBlenderBridgeServer(gateway_port=1)
    payload = {"agents": [], "paused": False, "instanceId": "i"}
    server._handle_gateway_message(
        '{"type":"presence_update","presence":%s}' % __import__("json").dumps(payload),
        lambda _text: None,
    )
    assert server.dispatcher.queue.qsize() == 1
    command, _send, request_id = server.dispatcher.queue.get_nowait()
    assert command["type"] == "presence_update"
    assert request_id is None
    server.dispatcher.put((command, None, None))
    server.running = True
    server._drain_command_queue()
    assert server.presence_state.snapshot() == payload


def test_presence_capability_is_not_a_registered_command():
    assert "presence_update" not in registry.COMMAND_NAMES
    assert "presence_update" not in registry.WIRE_SPECS
