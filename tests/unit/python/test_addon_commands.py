"""6.5: command contexts are isolated; the server has no command table of its own."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import bpy_stub

bpy = bpy_stub.install()
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")


def test_two_server_contexts_do_not_share_state():
    first = server_module.DSHBlenderBridgeServer(gateway_port=1)
    second = server_module.DSHBlenderBridgeServer(gateway_port=2)
    assert first.dispatcher.queue is not second.dispatcher.queue
    assert first.settings is not second.settings
    first.dispatcher.put(("x", None, None))
    assert first.dispatcher.qsize() == 1
    assert second.dispatcher.qsize() == 0


def test_command_table_is_external_to_the_server():
    from blender.addon.dsh_blender_bridge.commands.registry import command_table
    assert command_table()
    server = server_module.DSHBlenderBridgeServer(gateway_port=3)
    for name in ("COMMANDS", "command_queue", "_drain_command_queue",
                 "_resolve_handler", "_execute_command_internal"):
        assert not hasattr(server_module.DSHBlenderBridgeServer, name), name
        assert not hasattr(server, name), name


def test_command_context_exposes_the_main_thread_snapshots():
    server = server_module.DSHBlenderBridgeServer(gateway_port=4)
    server.running = True
    bpy.context.scene.objects = [object(), object()]
    bpy.context.scene.frame_current = 7
    server._tick()
    ctx = server.dispatcher.context
    assert ctx.pause is server.pause_state
    assert ctx.scene is server.scene_state
    assert ctx.presence is server.presence_state
    assert ctx.scene_snapshot() == {
        "name": "Scene", "object_count": 2, "frame_current": 7,
    }
    server.pause_state.update(True)
    server.presence_state.update({"paused": True})
    assert ctx.pause_snapshot() is True
    assert ctx.presence_snapshot() == {"paused": True}
    assert ctx.settings_snapshot() is None


def test_main_thread_tick_publishes_the_scene_snapshot():
    server = server_module.DSHBlenderBridgeServer(gateway_port=5)
    server.running = True
    bpy.context.scene.objects = [object()]
    bpy.context.scene.frame_current = 12
    server._tick()
    snapshot = server.dispatcher.context.scene_snapshot()
    assert snapshot is not None
    assert snapshot["name"] == "Scene"
    assert snapshot["object_count"] == 1
    assert snapshot["frame_current"] == 12
