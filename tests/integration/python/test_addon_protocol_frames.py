"""Integration checks for the add-on's outbound Gateway channel (3.1).

The real server thread dials a fake Gateway that speaks RFC 6455 and the
handshake contract; the real transport and the real command queue are used.
No Blender process is involved.
"""

from __future__ import annotations

import contextlib
import importlib
import json
import os
import re
import shutil
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

import bpy_stub
import pytest

bpy = bpy_stub.install()

server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
transport = importlib.import_module("blender.addon.dsh_blender_bridge.connection")
command_registry = importlib.import_module("blender.addon.dsh_blender_bridge.generated.commands")
settings_manifest = importlib.import_module("blender.addon.dsh_blender_bridge.settings_manifest")

ROOT = Path(__file__).resolve().parents[3]
ADDON_FIXTURE = ROOT / "tests" / "fixtures" / "alpha-2d" / "addon-surface.json"
CAPTURE_ENV = "ALPHA2D_CAPTURE"
CAPTURE_COMMAND = (
    "ALPHA2D_CAPTURE=1 python -m pytest "
    "tests/integration/python/test_addon_protocol_frames.py -q"
)


class _FakeGateway:
    """Accepts one WebSocket upgrade, then speaks the handshake + framing."""

    def __init__(self, handshake_reply="ok", settings=None):
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(1)
        self.listener.settimeout(5.0)
        self.port = self.listener.getsockname()[1]
        self.client = None
        self.buffer = b""
        self.handshake = None
        self.handshake_reply = handshake_reply
        self.settings = settings
        self.ready = threading.Event()
        self.error = None

    def serve(self):
        try:
            self._upgrade()
            self.handshake = self.read_json()
            if self.handshake_reply == "error":
                self.send_text(json.dumps({
                    "type": "handshake_error",
                    "code": "unsupported_protocol",
                    "message": "protocol 13 is required",
                    "fix": "update the add-on",
                }))
            else:
                body = {"type": "handshake_ok"}
                if self.settings is not None:
                    body["settings"] = self.settings
                self.send_text(json.dumps(body, ensure_ascii=False))
            self.ready.set()
        except BaseException as exc:  # surfaced through .error by the tests
            self.error = exc
            self.ready.set()

    def _upgrade(self):
        client, _address = self.listener.accept()
        client.settimeout(5.0)
        self.client = client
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
        self.buffer = rest

    def read_frame(self):
        while True:
            try:
                frame, consumed = transport.decode_frame(self.buffer)
            except transport.IncompleteFrame:
                chunk = self.client.recv(65536)
                if not chunk:
                    raise ConnectionError("add-on closed the connection")
                self.buffer += chunk
                continue
            self.buffer = self.buffer[consumed:]
            return frame

    def read_json(self):
        return json.loads(self.read_frame().payload.decode("utf-8"))

    def send_text(self, text):
        frame = transport.encode_frame(transport.OP_TEXT, text.encode("utf-8"), mask=False)
        self.client.sendall(frame)

    def close(self):
        if self.client is not None:
            try:
                self.client.close()
            except OSError:
                pass
            self.client = None
        try:
            self.listener.close()
        except OSError:
            pass


@contextlib.contextmanager
def _running(handshake_reply="ok", settings=None):
    previous_background = bpy.app.background
    bpy.app.background = False
    gateway = _FakeGateway(handshake_reply, settings=settings)
    gateway_thread = threading.Thread(target=gateway.serve, daemon=True)
    gateway_thread.start()
    server = server_module.DSHBlenderBridgeServer(gateway_port=gateway.port)
    try:
        server.start()
        assert gateway.ready.wait(5.0), "the add-on never sent its handshake"
        deadline = time.time() + 3.0
        while not server.connected and not server.handshake_error and time.time() < deadline:
            time.sleep(0.01)
        yield gateway, server
    finally:
        server.stop()
        gateway.close()
        gateway_thread.join(timeout=2.0)
        bpy.app.background = previous_background


def _wait_for_command(server, timeout=3.0):
    deadline = time.time() + timeout
    while server.command_queue.qsize() == 0 and time.time() < deadline:
        time.sleep(0.01)
    assert server.command_queue.qsize() > 0, "the Gateway frame did not reach the command queue"


def _drain_and_read(gateway, server):
    _wait_for_command(server)
    while True:
        server._drain_command_queue()
        message = gateway.read_json()
        # The first tick after a (re)connect also publishes the pause snapshot
        # Gateway needs; tests read the command response, so skip events.
        if message.get("type") != "event":
            return message


def test_handshake_is_sent_before_serving_and_carries_the_31_contract():
    with _running() as (gateway, server):
        assert gateway.error is None, gateway.error
        handshake = gateway.handshake
        assert handshake["type"] == "handshake"
        assert handshake["kind"] == "user-gui"
        assert handshake["version"] == "2.1.1"
        assert handshake["protocol"] == 13
        assert handshake["instanceId"] == server_module._INSTANCE_ID
        assert handshake["instanceId"]
        assert handshake["project"] == ""
        assert handshake["capabilities"] == sorted(set(command_registry.COMMAND_NAMES) | {"presence_update"})
        assert server.connected is True


def test_a_frame_split_across_two_chunks_is_assembled():
    with _running() as (gateway, server):
        frame = transport.encode_frame(
            transport.OP_TEXT,
            json.dumps({"type": "get_scene_info", "params": {"tag": "split"}}).encode("utf-8"),
            mask=False,
        )
        gateway.client.sendall(frame[:7])
        time.sleep(0.05)
        assert server.command_queue.qsize() == 0, "half a frame must not dispatch"
        gateway.client.sendall(frame[7:])
        _wait_for_command(server)
        command, _send, _request_id = server.command_queue.get_nowait()
        assert command == {"type": "get_scene_info", "params": {"tag": "split"}}


def test_a_multibyte_utf8_character_split_across_chunks_does_not_crash():
    with _running() as (gateway, server):
        payload = {"type": "execute_code", "params": {"code": "print('\u4e2d\u6587')"}}
        frame = transport.encode_frame(
            transport.OP_TEXT, json.dumps(payload, ensure_ascii=False).encode("utf-8"), mask=False)
        marker = "\u4e2d".encode("utf-8")
        split_at = frame.index(marker) + 1
        gateway.client.sendall(frame[:split_at])
        time.sleep(0.05)
        assert server.command_queue.qsize() == 0
        gateway.client.sendall(frame[split_at:])
        _wait_for_command(server)
        command, _send, _request_id = server.command_queue.get_nowait()
        assert command["params"]["code"] == "print('\u4e2d\u6587')"


def test_two_sequential_commands_are_framed_and_request_ids_are_echoed():
    with _running() as (gateway, server):
        gateway.send_text(json.dumps({"type": "ping", "requestId": "req-1"}))
        first = _drain_and_read(gateway, server)
        assert first == {"status": "success", "result": {"pong": True}, "requestId": "req-1"}

        gateway.send_text(json.dumps({"type": "ping", "requestId": "req-2"}))
        second = _drain_and_read(gateway, server)
        assert second == {"status": "success", "result": {"pong": True}, "requestId": "req-2"}


def test_response_is_one_json_document_per_command():
    with _running() as (gateway, server):
        gateway.send_text(json.dumps({"type": "get_addon_info", "params": {}}))
        decoded = _drain_and_read(gateway, server)
        assert decoded["status"] == "success"
        assert decoded["result"]["protocol_version"] == 13
        assert set(decoded) == {"status", "result"}


def test_invalid_json_does_not_dispatch_or_crash_the_server():
    with _running() as (gateway, server):
        gateway.send_text("{not json")
        time.sleep(0.1)
        assert server.command_queue.qsize() == 0
        gateway.send_text(json.dumps({"type": "ping"}))
        assert _drain_and_read(gateway, server)["status"] == "success"


def test_a_handshake_error_is_recorded_and_keeps_the_connection_closed():
    with _running(handshake_reply="error") as (gateway, server):
        deadline = time.time() + 2.0
        while not server.handshake_error and time.time() < deadline:
            time.sleep(0.01)
        assert server.handshake_error == "protocol 13 is required"
        assert server.connected is False
        assert server.running is True


def test_gateway_disconnect_keeps_the_server_running_and_reconnects():
    with _running() as (gateway, server):
        gateway.client.close()
        deadline = time.time() + 3.0
        while server.connected and time.time() < deadline:
            time.sleep(0.01)
        assert server.connected is False
        assert server.running is True


# ---------------------------------------------------------------------------
# 1.2 pre-change add-on surface (migration-only fixture, updated by 6.2/6.4/6.6/7.x)
# ---------------------------------------------------------------------------
VOLATILE_KEYS = {
    "ms",
    "manifest_ms",
    "import_ms",
    "elapsed_ms",
    "wall_ms",
    "ts",
    "timestamp",
    "mtime",
    "agent_idle_ms",
    "human_idle_ms",
    "traceback",
}
SPECIAL_VALUES = {
    "instanceId": "<INSTANCE_ID>",
    "form": "<FORM>",
    "os": "<OS>",
    "distro": "<DISTRO>",
    "home": "<HOME>",
    "loaded_versions": "<LOADED_VERSIONS>",
}


def _temp_parent() -> Path:
    parent = ROOT / "local-workspace" / "alpha-2d-tmp"
    parent.mkdir(parents=True, exist_ok=True)
    return parent


def _mkdtemp(prefix: str = "addon-surface-") -> str:
    return tempfile.mkdtemp(prefix=prefix, dir=str(_temp_parent()))


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _make_package(root: Path) -> str:
    base = root / "dsh_blender_runtime"
    _write(base / "__init__.py", '"""synthetic dsh_blender_runtime."""\n__version__ = "0.0.0"\n')
    _write(
        base / "modules.json",
        json.dumps(
            {
                "version": 1,
                "domains": ["core"],
                "modules": {"one": "core", "pkg": "core"},
            }
        ),
    )
    _write(base / "core" / "one.py", '"""one."""\n__version__ = "1.0.0"\n')
    _write(base / "core" / "pkg" / "__init__.py", '"""pkg."""\n__version__ = "2.0.0"\n')
    return str(root)


def _settings_payload(root: str) -> dict:
    local, versions, manifest_ms = settings_manifest.build_manifest(root)
    return {
        "runtime": {
            "root": root,
            "form": settings_manifest.form_of(root),
            "manifest": local,
            "versions": versions,
            "manifest_ms": manifest_ms,
        },
        "env": {"os": "windows" if os.name == "nt" else "linux", "distro": "s0", "home": str(Path.home())},
        "diagnostics": {"readback_probe": "once", "timings": False},
        "features": ["settings.runtime", "settings.engine", "settings.capture", "future.unknown"],
        "engine": {"default": "eevee"},
        "capture": {
            "overlays": False,
            "background": True,
            "color_management": True,
            "shading": "SOLID",
        },
    }


def _norm(value, tmp: str, root: str = str(ROOT)):
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if key in VOLATILE_KEYS:
                continue
            if key in SPECIAL_VALUES:
                out[key] = SPECIAL_VALUES[key]
            else:
                out[key] = _norm(item, tmp, root)
        return out
    if isinstance(value, list):
        return [_norm(item, tmp, root) for item in value]
    if isinstance(value, str):
        scratch = str(ROOT / "local-workspace" / "alpha-2d-tmp")
        needles = (
            (scratch, "<TMP>"),
            (scratch.replace("\\", "\\\\"), "<TMP>"),
            (scratch.replace("\\", "/"), "<TMP>"),
            (tmp, "<TMP>"),
            (tmp.replace("\\", "\\\\"), "<TMP>"),
            (tmp.replace("\\", "/"), "<TMP>"),
            (root, "<ROOT>"),
        )
        for needle, token in needles:
            if needle:
                value = value.replace(needle, token)
        value = re.sub(r"addon-surface-[A-Za-z0-9_-]+", "<TMP>", value)
        for doubled in ("<TMP>\\<TMP>", "<TMP>/<TMP>", "<TMP>\\\\<TMP>"):
            value = value.replace(doubled, "<TMP>")
        return value
    return value


def _portable(value):
    """Fold path separators so the Windows-recorded fixture compares on POSIX."""
    if isinstance(value, dict):
        return {key: _portable(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_portable(item) for item in value]
    if isinstance(value, str):
        return value.replace("\\\\", "/").replace("\\", "/")
    return value


def _read_until(gateway, wanted: str, timeout: float = 8.0):
    deadline = time.time() + timeout
    skipped = []
    while time.time() < deadline:
        try:
            message = gateway.read_json()
        except socket.timeout:
            return None
        if message.get("type") == wanted:
            return message
        skipped.append(message)
    return None


def _wait_for_settings_pending(server, timeout: float = 3.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if server.settings.pending:
            return True
        time.sleep(0.01)
    return False


def _read_command_response(gateway, timeout: float = 5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            message = gateway.read_json()
        except socket.timeout:
            return None
        if message.get("type") != "event":
            return message
    return None


@contextlib.contextmanager
def _clean_synthetic_runtime():
    """Keep the synthetic runtime out of the next observation (and restore the real one)."""
    saved_path = list(sys.path)
    saved = {
        name: module
        for name, module in sys.modules.items()
        if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime.")
    }
    for name in list(saved):
        sys.modules.pop(name, None)
    try:
        yield
    finally:
        for name in [
            name
            for name in sys.modules
            if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime.")
        ]:
            sys.modules.pop(name, None)
        sys.modules.update(saved)
        sys.path[:] = saved_path


def _observe_settings(tmp: str) -> dict:
    root = _make_package(Path(tmp) / "pkg")
    observed = {}
    with _running(settings=_settings_payload(root)) as (gateway, server):
        assert gateway.error is None, gateway.error
        ack = _read_until(gateway, "settings_ack")
        assert ack is not None, "no settings_ack"
        observed["settings_ack"] = _norm(ack, tmp)
        server._drain_command_queue()
        update = _read_until(gateway, "settings_update_ack")
        assert update is not None, "no settings_update_ack"
        observed["settings_update_ack"] = _norm(update, tmp)

        gateway.send_text(json.dumps({
            "type": "settings_update",
            "epoch": 1,
            "settings_rev": 1,
            "settings": {"capture": {"overlays": True}},
        }))
        assert _wait_for_settings_pending(server), "settings_update was not queued"
        server._drain_command_queue()
        revision = _read_until(gateway, "settings_update_ack")
        assert revision is not None, "no settings_update_ack for revision 1"
        observed["settings_update_ack_rev1"] = _norm(revision, tmp)

        gateway.send_text(json.dumps({
            "type": "settings_update",
            "epoch": 1,
            "settings_rev": 1,
            "settings": {"capture": {"overlays": False}},
        }))
        server._drain_command_queue()
        gateway.send_text(json.dumps({"type": "ping", "requestId": "dup-check"}))
        _wait_for_command(server)
        server._drain_command_queue()
        response = _read_command_response(gateway)
        assert response is not None, "no ping response after duplicate revision"
        observed["duplicate_revision_accepted"] = response.get("type") == "settings_update_ack"
        assert observed["duplicate_revision_accepted"] is False

        gateway.send_text(json.dumps({
            "type": "settings_update",
            "epoch": 1,
            "settings_rev": 2,
            "settings": {"engine": {"default": "cycles"}},
        }))
        assert _wait_for_settings_pending(server), "revision 2 was not queued"
        server._drain_command_queue()
        revision2 = _read_until(gateway, "settings_update_ack")
        assert revision2 is not None, "no settings_update_ack for revision 2"
        observed["settings_update_ack_rev2"] = _norm(revision2, tmp)

    empty = str(Path(tmp) / "empty")
    Path(empty).mkdir(parents=True, exist_ok=True)
    failed_payload = {
        "runtime": {
            "root": empty,
            "form": settings_manifest.form_of(empty),
            "manifest": {},
            "versions": {},
            "manifest_ms": 0,
        },
        "env": {"os": "windows" if os.name == "nt" else "linux", "distro": "s0"},
        "features": ["settings.runtime"],
    }
    with _clean_synthetic_runtime():
        with _running(settings=failed_payload) as (gateway, _server):
            assert gateway.error is None, gateway.error
            failed = _read_until(gateway, "settings_ack")
            assert failed is not None, "no failed settings_ack"
            observed["settings_ack_failed"] = _norm(failed, tmp)
    return observed


def _observe_gateway_surface(tmp: str) -> dict:
    observed = {}
    with _running() as (gateway, server):
        assert gateway.error is None, gateway.error
        handshake = _norm(gateway.handshake, tmp)
        capabilities = handshake.get("capabilities") or []
        assert len(capabilities) == 26
        assert "presence_update" in capabilities
        assert not any("presence_update" in str(key).lower() for key in handshake)
        observed["handshake"] = handshake
        observed["counts"] = {
            "registered": len(command_registry.REGISTERED_COMMANDS),
            "wire": len(command_registry.WIRE_COMMANDS),
        }

        # pause gate: the legacy error envelope, decided by code, not by text
        bpy.context.scene.dshbb_ai_paused = True
        try:
            gateway.send_text(json.dumps({
                "type": "execute_code",
                "params": {"code": "print('paused')"},
                "requestId": "pause-1",
            }))
            response = _drain_and_read(gateway, server)
            observed["pause_legacy_envelope"] = _norm(response, tmp)
        finally:
            bpy.context.scene.dshbb_ai_paused = False

        # FIFO: three queued commands drain in arrival order. No overflow
        # assertion: the queue is unbounded before 6.2.
        for request_id, command in (
            ("fifo-1", {"type": "ping"}),
            ("fifo-2", {"type": "get_addon_info"}),
            ("fifo-3", {"type": "get_selection"}),
        ):
            gateway.send_text(json.dumps(dict(command, requestId=request_id)))
        deadline = time.time() + 3.0
        while server.command_queue.qsize() < 3 and time.time() < deadline:
            time.sleep(0.01)
        assert server.command_queue.qsize() == 3
        server._drain_command_queue()
        drained = []
        for _ in range(3):
            message = _read_command_response(gateway)
            assert message is not None
            drained.append(_norm(message, tmp))
        observed["fifo_order"] = {
            "queued": ["fifo-1", "fifo-2", "fifo-3"],
            "drained": [row.get("requestId") for row in drained],
            "frames": drained,
        }

        receipts = {}
        for name, params in (
            ("ping", None),
            ("get_addon_info", None),
            ("get_scene_info", None),
            ("get_activity_state", None),
            ("get_selection", None),
            ("execute_code", {"code": "print('s0')"}),
        ):
            command = {"type": name, "requestId": "receipt-" + name}
            if params is not None:
                command["params"] = params
            gateway.send_text(json.dumps(command, ensure_ascii=False))
            message = _drain_and_read(gateway, server)
            receipts[name] = _norm(message, tmp)
        observed["receipts"] = receipts

        spec = command_registry.command_spec("get_viewport_screenshot")
        assert spec is not None
        observed["presence_parameter"] = {
            "command": "get_viewport_screenshot",
            "params": list(spec.params),
            "has_presence": "presence" in spec.params,
            "has_presence_update_capability": "presence_update" in sorted(set(__import__("blender.addon.dsh_blender_bridge.generated.commands", fromlist=["COMMAND_NAMES"]).COMMAND_NAMES) | {"presence_update"}),
        }
    return observed


def _observe_addon_surface(tmp: str) -> dict:
    with _clean_synthetic_runtime():
        settings = _observe_settings(tmp)
        gateway_surface = _observe_gateway_surface(tmp)
    return {
        "_meta": {
            "capture_command": CAPTURE_COMMAND,
            "capture_entry": "tests/integration/python/test_addon_protocol_frames.py",
            "update_rule": "later updates must list JSON Pointer old->new leaves with old and new values",
            "normalization": {
                "tokens": {"<TMP>": "fixture scratch root", "<ROOT>": "repository root"},
                "dropped_keys": sorted(VOLATILE_KEYS),
                "special_values": SPECIAL_VALUES,
            },
            "counts": gateway_surface["counts"],
        },
        **gateway_surface,
        **settings,
    }


def _capture_addon_surface() -> None:
    tmp = _mkdtemp()
    try:
        surface = _observe_addon_surface(tmp)
        ADDON_FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        ADDON_FIXTURE.write_text(
            json.dumps(surface, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_addon_surface_matches_the_fixture():
    if os.environ.get(CAPTURE_ENV) == "1":
        _capture_addon_surface()
    assert ADDON_FIXTURE.is_file(), "run the capture command first: " + CAPTURE_COMMAND
    recorded = json.loads(ADDON_FIXTURE.read_text(encoding="utf-8"))
    tmp = _mkdtemp()
    try:
        observed = _observe_addon_surface(tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    assert _portable(observed) == _portable(recorded)


def test_addon_surface_mutation_is_detected():
    assert ADDON_FIXTURE.is_file(), "run the capture command first: " + CAPTURE_COMMAND
    recorded = json.loads(ADDON_FIXTURE.read_text(encoding="utf-8"))
    mutated = json.loads(json.dumps(recorded))
    mutated["receipts"]["ping"]["status"] = "mutated"
    with pytest.raises(AssertionError):
        assert mutated == recorded

