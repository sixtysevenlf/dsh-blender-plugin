"""Add-on -> Gateway event delivery across disconnects (task-9).

Pause and human-edit mirrors must not be reported while there is no socket,
and must not be marked delivered until the frame was actually written.
"""

from __future__ import annotations

import importlib
import json

import bpy_stub

bpy_stub.install()

server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")


class _Connection:
    def __init__(self, fail=False):
        self.messages = []
        self.fail = fail

    def send_text(self, text):
        if self.fail:
            raise OSError("socket gone")
        self.messages.append(json.loads(text))


def _server(paused, connected=True, fail=False):
    server = server_module.DSHBlenderBridgeServer()
    server.connection.connected = connected
    connection = _Connection(fail=fail)
    server.connection._connection = connection
    return server, connection


def test_pause_is_rereported_after_a_new_connection():
    server, connection = _server(True)
    server.dispatcher.reported_pause = True  # last connection already saw this state
    server.dispatcher._report_pause_change(lambda: True)
    assert connection.messages == []

    # A reconnect may belong to a restarted Gateway whose session mirror is
    # empty, so the handshake forces one snapshot on the next tick.
    server._on_connected()
    server.dispatcher._report_pause_change(lambda: True)
    assert connection.messages == [{
        "type": "event",
        "name": "pause",
        "paused": True,
        "instanceId": server_module._INSTANCE_ID,
    }]


def test_human_edits_are_not_drained_while_disconnected():
    server, connection = _server(False, connected=False)
    drained = []

    def drain():
        drained.append(True)
        return [{"kind": "object", "name": "Cube", "revision": 1}]

    server.dispatcher._report_human_edits(drain, lambda _items: None)
    assert drained == []
    assert connection.messages == []

    server.connection.connected = True
    server.dispatcher._report_human_edits(drain, lambda _items: None)
    assert len(drained) == 1
    assert connection.messages[0]["name"] == "human_edit"
    assert [item["name"] for item in connection.messages[0]["objects"]] == ["Cube"]


def test_human_edits_are_restored_when_the_send_fails():
    server, _connection = _server(False, fail=True)
    edits = [{"kind": "object", "name": "Cube", "revision": 1}]
    restored = []
    server.dispatcher._report_human_edits(
        lambda: list(edits), lambda items: restored.append(items))
    assert restored == [edits]


def test_restored_edits_are_reported_on_the_next_tick():
    server, connection = _server(False, fail=True)
    edits = [{"kind": "collection", "name": "Props", "revision": 7}]
    server.dispatcher._report_human_edits(
        lambda: list(edits), lambda _items: None)

    connection.fail = False
    server.dispatcher._report_human_edits(
        lambda: list(edits), lambda _items: None)
    assert connection.messages[0]["collections"] == edits
