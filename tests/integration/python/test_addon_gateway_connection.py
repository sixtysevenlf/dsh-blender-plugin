# -*- coding: utf-8 -*-
"""6.5: the add-on Gateway connection owns the wire, not the server object.

A fake Gateway speaks the real RFC 6455 upgrade + handshake. These checks pin
the connection module's responsibilities: handshake success/failure, settings
acks, reconnect after a dropped link, and queue stop ordering.
"""

from __future__ import annotations

import contextlib
import importlib
import inspect
import json
import socket
import threading
import time
from pathlib import Path

import bpy_stub

bpy = bpy_stub.install()

ROOT = Path(__file__).resolve().parents[3]
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
transport = importlib.import_module("blender.addon.dsh_blender_bridge.connection")
gateway_module = importlib.import_module("blender.addon.dsh_blender_bridge.connection.gateway")
settings_manifest = importlib.import_module("blender.addon.dsh_blender_bridge.settings_manifest")


class _FakeGateway:
    """Accept ``replies`` connections in order and speak handshake frames."""

    def __init__(self, replies, settings=None, close_after_first=False):
        self.replies = list(replies)
        self.settings = settings
        self.close_after_first = close_after_first
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(5)
        self.listener.settimeout(8.0)
        self.port = self.listener.getsockname()[1]
        self.handshakes = []
        self.inbox = []
        self.ready = threading.Event()
        self.error = None
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._client = None

    # -- main test threads -------------------------------------------------
    def send(self, payload):
        with self._lock:
            client = self._client
        if client is None:
            raise AssertionError("no live connection")
        self._send_text(client, json.dumps(payload, ensure_ascii=False))

    def stop(self):
        self._stop.set()
        with self._lock:
            client, self._client = self._client, None
        if client is not None:
            try:
                client.close()
            except OSError:
                pass
        try:
            self.listener.close()
        except OSError:
            pass

    # -- gateway thread ----------------------------------------------------
    def serve(self):
        try:
            for index, reply in enumerate(self.replies):
                client, _address = self.listener.accept()
                client.settimeout(10.0)
                with self._lock:
                    self._client = client
                self._upgrade(client)
                with self._lock:
                    self.handshakes.append(self._read_json(client))
                if reply == "error":
                    self._send_text(client, json.dumps({
                        "type": "handshake_error",
                        "code": "unsupported_protocol",
                        "message": "protocol 13 is required",
                        "fix": "update the add-on",
                    }))
                else:
                    body = {"type": "handshake_ok"}
                    if self.settings is not None:
                        body["settings"] = self.settings
                    self._send_text(client, json.dumps(body, ensure_ascii=False))
                self.ready.set()
                if self.close_after_first and index == 0:
                    # Drop the link on purpose: the server must redial and
                    # never terminate just because one connection ended.
                    time.sleep(0.05)
                    client.close()
                    with self._lock:
                        self._client = None
                    continue
                self._read_loop(client)
        except OSError:
            pass
        except BaseException as exc:  # surfaced through .error by the tests
            self.error = exc
        finally:
            self.ready.set()

    def _read_loop(self, client):
        while not self._stop.is_set():
            try:
                frame = self._read_frame(client)
            except (OSError, TimeoutError):
                return
            if frame.opcode == transport.OP_CLOSE:
                return
            if frame.opcode == transport.OP_TEXT:
                with self._lock:
                    self.inbox.append(json.loads(frame.payload.decode("utf-8")))

    # -- framing -----------------------------------------------------------
    def _upgrade(self, client):
        request = b""
        while b"\r\n\r\n" not in request:
            chunk = client.recv(4096)
            if not chunk:
                raise ConnectionError("add-on closed during the upgrade")
            request += chunk
        head, _separator, rest = request.partition(b"\r\n\r\n")
        headers = {}
        for line in head.decode("latin-1").split("\r\n")[1:]:
            name, separator, value = line.partition(":")
            if separator:
                headers[name.strip().lower()] = value.strip()
        accept = transport.expected_accept(headers["sec-websocket-key"])
        response = (
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
            "Connection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n" % accept
        )
        client.sendall(response.encode("latin-1"))
        self._buffers = {client: rest}
        self._lock_buffers = threading.Lock()

    def _read_frame(self, client):
        with self._lock_buffers:
            buffer = self._buffers[client]
        while True:
            try:
                frame, consumed = transport.decode_frame(buffer)
            except transport.IncompleteFrame:
                chunk = client.recv(65536)
                if not chunk:
                    raise ConnectionError("add-on closed the connection")
                buffer += chunk
                with self._lock_buffers:
                    self._buffers[client] = buffer
                continue
            buffer = buffer[consumed:]
            with self._lock_buffers:
                self._buffers[client] = buffer
            return frame

    def _read_json(self, client):
        return json.loads(self._read_frame(client).payload.decode("utf-8"))

    def _send_text(self, client, text):
        client.sendall(transport.encode_frame(
            transport.OP_TEXT, text.encode("utf-8"), mask=False))


def _settings_payload(root):
    local, versions, manifest_ms = settings_manifest.build_manifest(str(root))
    return {
        "runtime": {
            "root": str(root),
            "form": settings_manifest.form_of(str(root)),
            "manifest": local,
            "versions": versions,
            "manifest_ms": manifest_ms,
        },
        "env": {"os": "linux", "distro": "Ubuntu", "home": "/home/user"},
    }


@contextlib.contextmanager
def _running(replies=("ok",), settings=None, close_after_first=False):
    previous_background = bpy.app.background
    bpy.app.background = False
    gateway = _FakeGateway(replies, settings=settings, close_after_first=close_after_first)
    thread = threading.Thread(target=gateway.serve, daemon=True)
    thread.start()
    server = server_module.DSHBlenderBridgeServer(gateway_port=gateway.port)
    try:
        server.start()
        assert gateway.ready.wait(8.0), "the add-on never completed the handshake"
        assert gateway.error is None, gateway.error
        yield gateway, server
    finally:
        server.stop()
        gateway.stop()
        thread.join(timeout=2.0)
        bpy.app.background = previous_background


def _wait_until(predicate, timeout=8.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


def _messages(gateway, message_type):
    with gateway._lock:
        return [item for item in gateway.inbox if item.get("type") == message_type]


def test_handshake_success_records_the_session_identity():
    with _running() as (gateway, server):
        assert _wait_until(lambda: server.connected)
        handshake = gateway.handshakes[0]
        assert handshake["type"] == "handshake"
        assert handshake["protocol"] == 13
        assert handshake["instanceId"] == server_module._INSTANCE_ID
        assert handshake["kind"] == server_module._session_kind()
        assert "presence_update" in handshake["capabilities"]


def test_handshake_error_is_recorded_and_keeps_the_server_alive():
    with _running(replies=("error",)) as (gateway, server):
        assert _wait_until(lambda: server.handshake_error)
        assert server.handshake_error == "protocol 13 is required"
        assert server.connected is False
        assert server.running is True


def test_settings_ack_and_settings_update_ack_use_the_settings_channel():
    root = ROOT / "blender" / "python"
    with _running(settings=_settings_payload(root)) as (gateway, server):
        assert _wait_until(lambda: _messages(gateway, "settings_ack"))
        ack = _messages(gateway, "settings_ack")[0]["settings"]
        assert "runtime" in ack["applied"]
        assert "env" in ack["applied"]
        assert ack["runtime"]["root"] == str(root)

        gateway.send({
            "type": "settings_update",
            "epoch": 1,
            "settings_rev": 2,
            "settings": {"engine": {"default": "eevee"}},
        })
        assert _wait_until(lambda: server.settings.revision == 2)
        server.dispatcher.tick()
        assert _wait_until(lambda: _messages(gateway, "settings_update_ack"))
        update = _messages(gateway, "settings_update_ack")[0]
        assert update["applied"] == ["engine"]
        assert server.settings.engine == {"default": "eevee"}


def test_dropped_connection_reconnects_without_stopping_the_server():
    with _running(replies=("ok", "ok"), close_after_first=True) as (gateway, server):
        assert _wait_until(lambda: len(gateway.handshakes) == 2, timeout=10.0)
        assert server.running is True
        assert gateway.handshakes[1]["instanceId"] == gateway.handshakes[0]["instanceId"]
        assert gateway.error is None, gateway.error


def test_stop_sends_queue_stopped_before_closing_the_connection():
    server = server_module.DSHBlenderBridgeServer()
    events = []

    class _Connection:
        def close(self):
            events.append("close")

    server.connection._connection = _Connection()
    server.connection.connected = True
    server.dispatcher.put((
        {"type": "ping"},
        lambda raw: events.append(("send", json.loads(raw))),
        "req-stop",
    ))
    server.stop()
    assert events[0][0] == "send"
    failure = events[0][1]
    assert failure["code"] == "queue_stopped"
    assert failure["stage"] == "queue"
    assert failure["requestId"] == "req-stop"
    assert events[-1] == "close"


def test_connection_layer_never_receives_the_server_object():
    signature = inspect.signature(gateway_module.GatewayConnection.__init__)
    assert "server" not in signature.parameters
    connection_dir = Path(gateway_module.__file__).parent
    for path in connection_dir.glob("*.py"):
        source = path.read_text(encoding="utf-8")
        assert "server." not in source, path
        assert "from ..server" not in source, path
        assert "import server" not in source, path
