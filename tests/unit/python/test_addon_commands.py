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
    assert first.command_queue is not second.command_queue
    assert first.settings is not second.settings
    first.command_queue.put(("x", None, None))
    assert first.command_queue.qsize() == 1
    assert second.command_queue.qsize() == 0


def test_command_table_is_external_to_the_server():
    from blender.addon.dsh_blender_bridge.commands.registry import command_table
    assert command_table()
    assert not hasattr(server_module.DSHBlenderBridgeServer, "COMMANDS")
