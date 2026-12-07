"""6.5: command contexts are isolated; the server has no command table of its own."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import bpy_stub

bpy_stub.install()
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
    from blender.addon.dsh_blender_bridge.commands.context import CommandContext
    from blender.addon.dsh_blender_bridge.state.pause import PauseState
    from blender.addon.dsh_blender_bridge.state.presence import PresenceState
    from blender.addon.dsh_blender_bridge.state.scene import SceneState

    pause = PauseState()
    scene = SceneState()
    presence = PresenceState()
    pause.update(True)
    scene.update({"name": "Scene"})
    presence.update({"paused": True})
    ctx = CommandContext(pause=pause, scene=scene, presence=presence)
    assert ctx.pause is pause and ctx.scene is scene and ctx.presence is presence
    assert ctx.pause_snapshot() is True
    assert ctx.scene_snapshot() == {"name": "Scene"}
    assert ctx.presence_snapshot() == {"paused": True}
    assert ctx.settings_snapshot() is None
