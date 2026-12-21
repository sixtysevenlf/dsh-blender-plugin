"""Unit checks for the add-on -> Gateway pause event.

Pause is owned by the human in the Blender N-panel. The add-on mirrors the
toggle to the Gateway once per change so the session write gate can answer
before an agent command reaches Blender.
"""

from __future__ import annotations

import importlib
import json

import bpy_stub

bpy = bpy_stub.install()

server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")


class _Connection:
    def __init__(self):
        self.messages = []

    def send_text(self, text):
        self.messages.append(json.loads(text))


def _server(paused):
    server = server_module.DSHBlenderBridgeServer()
    server.connection.connected = True
    connection = _Connection()
    server.connection._connection = connection
    return server, connection


def test_reports_only_pause_changes():
    server, connection = _server(False)
    server.dispatcher._report_pause_change(lambda: False)
    assert connection.messages == []

    server.dispatcher.reported_pause = None
    server.dispatcher._report_pause_change(lambda: True)
    server.dispatcher._report_pause_change(lambda: True)
    assert connection.messages == [
        {
            "type": "event",
            "name": "pause",
            "paused": True,
            "instanceId": server_module._INSTANCE_ID,
        }
    ]

    server.dispatcher._report_pause_change(lambda: False)
    assert connection.messages[-1]["paused"] is False
    assert len(connection.messages) == 2


def test_retries_a_pause_change_that_happened_while_disconnected():
    server, connection = _server(True)
    server.dispatcher.reported_pause = False
    server.connection.connected = False
    server.dispatcher._report_pause_change(lambda: True)
    assert connection.messages == []
    # Nothing was written, so the state must stay unreported and be retried on
    # the next tick / after the reconnect instead of being marked as delivered.
    assert server.dispatcher.reported_pause is False

    server.connection.connected = True
    server.dispatcher._report_pause_change(lambda: True)
    assert [message["paused"] for message in connection.messages] == [True]
    assert server.dispatcher.reported_pause is True
    server.dispatcher._report_pause_change(lambda: True)
    assert len(connection.messages) == 1
