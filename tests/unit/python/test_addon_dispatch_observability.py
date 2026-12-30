"""Task 7.1: addon dispatch traceback evidence, lifecycle logs and log_state."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import bpy_stub
import pytest

bpy = bpy_stub.install()

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

log_setup = importlib.import_module("blender.addon.dsh_blender_bridge.log_setup")
dispatch_module = importlib.import_module("blender.addon.dsh_blender_bridge.dispatch")
context_module = importlib.import_module("blender.addon.dsh_blender_bridge.commands.context")
dispatcher_module = importlib.import_module("blender.addon.dsh_blender_bridge.session.dispatcher")
gateway_module = importlib.import_module("blender.addon.dsh_blender_bridge.connection.gateway")
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
protocol_commands = importlib.import_module("blender.addon.dsh_blender_bridge.protocol.commands")


@pytest.fixture(autouse=True)
def _clean_logging(monkeypatch):
    for key in (
        "DSH_BLENDER_ADDON_LOG_DIR",
        "DSH_BLENDER_SHARED_HOME",
        "DSH_HOME",
        "DSH_BLENDER_LOG_LEVEL",
        "DSH_BLENDER_LOG_MAX_BYTES",
        "DSH_BLENDER_LOG_KEEP",
    ):
        monkeypatch.delenv(key, raising=False)
    log_setup.close_logs()
    yield
    log_setup.close_logs()


@pytest.fixture
def configured(tmp_path, monkeypatch):
    base = tmp_path / "logs"
    monkeypatch.setenv("DSH_BLENDER_ADDON_LOG_DIR", str(base))
    state = log_setup.configure_addon_logging("inst-d")
    return state


def _events(state):
    log_setup.flush_logs()
    path = Path(state["logPath"])
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def _by_name(events, name):
    return [event for event in events if event["event"] == name]


class _Clock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now


def test_handler_exception_returns_traceback_evidence_and_command_failed_log(configured, monkeypatch):
    def boom(_ctx, **_kwargs):
        raise KeyError("password=hunter2 missing")

    monkeypatch.setattr(dispatch_module, "resolve_handler", lambda _ctx, _name: boom)
    out = dispatch_module.execute(
        context_module.CommandContext(),
        {"type": "get_object_info", "params": {"name": "Cube"}, "requestId": "req-cmd-1"},
    )
    assert out["status"] == "error"
    assert out["ok"] is False
    assert out["code"] == "internal_error"
    assert out["stage"] == "bpy"
    assert out["retryable"] is False
    assert out["fix"]
    traceback_text = out["evidence"]["traceback"]
    assert len(traceback_text) <= 4000
    assert "Traceback (most recent call last)" in traceback_text
    assert 'File "' in traceback_text
    assert "KeyError" in traceback_text
    assert "hunter2" not in traceback_text
    events = _events(configured)
    failed = _by_name(events, "command_failed")
    assert len(failed) == 1
    event = failed[0]
    assert event["level"] == "error"
    assert event["requestId"] == "req-cmd-1"
    assert event["command"] == "get_object_info"
    assert event["instanceId"] == "inst-d"
    assert event["stage"] == "bpy"
    assert isinstance(event["durationMs"], (int, float)) and event["durationMs"] >= 0
    assert event["errorCode"] == "internal_error"
    assert "Traceback" in event["traceback"]
    raw = Path(configured["logPath"]).read_text(encoding="utf-8")
    assert "hunter2" not in raw
    assert "[REDACTED]" in raw


def test_validation_failure_keeps_old_envelope_without_evidence():
    out = dispatch_module.execute(
        context_module.CommandContext(),
        {"type": "ping", "params": {"bogus": 1}},
    )
    assert out["status"] == "error"
    assert out["code"] == "invalid_params"
    assert set(out) == {"status", "ok", "code", "stage", "fix", "retryable", "message"}


def test_execute_code_failure_keeps_legacy_shape_and_logs(configured):
    out = dispatch_module.execute(
        context_module.CommandContext(),
        {
            "type": "execute_code",
            "params": {"code": "raise RuntimeError('boom Bearer secret-token-123')"},
            "requestId": "req-code-1",
        },
    )
    assert out["code"] == "internal_error"
    payload = json.loads(out["message"])
    assert set(payload) == {"exception_type", "message", "traceback"}
    assert payload["exception_type"] == "RuntimeError"
    assert "boom" in payload["message"]
    assert "Traceback (most recent call last)" in payload["traceback"]
    assert "Traceback (most recent call last)" in out["evidence"]["traceback"]
    assert "RuntimeError" in out["evidence"]["traceback"]
    assert "secret-token-123" not in out["evidence"]["traceback"]

    events = _events(configured)
    failed = _by_name(events, "command_failed")
    assert len(failed) == 1
    assert failed[0]["requestId"] == "req-code-1"
    assert failed[0]["command"] == "execute_code"
    assert failed[0]["instanceId"] == "inst-d"
    raw = Path(configured["logPath"]).read_text(encoding="utf-8")
    assert "secret-token-123" not in raw


def test_dispatcher_tick_throttles_errors_and_logs_recovery(configured, monkeypatch):
    clock = _Clock(1000.0)
    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: None,
        instance_id="inst-d",
        clock=clock,
    )

    def boom():
        raise RuntimeError("tick boom")

    monkeypatch.setattr(protocol_commands, "tick_activity", boom)
    assert dispatcher.tick() == 0.05  # t=1000 -> emit suppressed=0
    clock.now = 1001.0
    dispatcher.tick()  # suppressed=1
    clock.now = 1002.0
    dispatcher.tick()  # suppressed=2
    clock.now = 1004.0
    dispatcher.tick()  # suppressed=3
    clock.now = 1006.0
    dispatcher.tick()  # window expired -> emit suppressed=3, reset
    clock.now = 1006.5
    dispatcher.tick()  # suppressed=1
    assert dispatcher.pending_tick_suppressed == 1

    monkeypatch.setattr(protocol_commands, "tick_activity", lambda: None)
    clock.now = 1006.6
    dispatcher.tick()  # recovery with suppressed=1
    clock.now = 1006.7
    dispatcher.tick()  # no second recovery

    events = _events(configured)
    failed = _by_name(events, "dispatch_tick_failed")
    assert [event["suppressed"] for event in failed] == [0, 3]
    assert all(event["level"] == "error" for event in failed)
    assert all(event["instanceId"] == "inst-d" for event in failed)
    assert "Traceback" in failed[0]["traceback"]
    recovered = _by_name(events, "dispatch_tick_recovered")
    assert len(recovered) == 1
    assert recovered[0]["level"] == "info"
    assert recovered[0]["suppressed"] == 1
    assert dispatcher.pending_tick_suppressed == 0


def test_dispatcher_tick_100_failures_emit_once_per_window(configured, monkeypatch):
    clock = _Clock(0.0)
    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: None,
        instance_id="inst-d",
        clock=clock,
    )

    def boom():
        raise RuntimeError("tick boom")

    monkeypatch.setattr(protocol_commands, "tick_activity", boom)
    for index in range(100):
        clock.now = float(index)
        dispatcher.tick()
    failed = _by_name(_events(configured), "dispatch_tick_failed")
    assert len(failed) == 20
    assert failed[0]["suppressed"] == 0
    assert [event["suppressed"] for event in failed[1:]] == [4] * 19


def test_dispatcher_tick_keeps_draining_queue_during_failures(configured, monkeypatch):
    monkeypatch.setattr(protocol_commands, "tick_activity", lambda: (_ for _ in ()).throw(RuntimeError("x")))
    sent = []
    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: None,
        instance_id="inst-d",
    )
    dispatcher.put(({"type": "ping"}, sent.append, "req-q"))
    dispatcher.tick()
    assert len(sent) == 1
    assert json.loads(sent[0])["requestId"] == "req-q"


def test_handler_replacement_preserves_suppressed_and_stop_keeps_state(configured, tmp_path, monkeypatch):
    clock = _Clock(1000.0)
    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: None,
        instance_id="inst-d",
        clock=clock,
    )
    monkeypatch.setattr(protocol_commands, "tick_activity", lambda: (_ for _ in ()).throw(RuntimeError("boom")))
    dispatcher.tick()
    clock.now = 1001.0
    dispatcher.tick()
    assert dispatcher.pending_tick_suppressed == 1

    log_setup.close_logs()
    new_base = tmp_path / "logs-2"
    monkeypatch.setenv("DSH_BLENDER_ADDON_LOG_DIR", str(new_base))
    new_state = log_setup.configure_addon_logging("inst-d")
    assert dispatcher.pending_tick_suppressed == 1
    monkeypatch.setattr(protocol_commands, "tick_activity", lambda: None)
    clock.now = 1002.0
    dispatcher.tick()
    recovered = _by_name(_events(new_state), "dispatch_tick_recovered")
    assert len(recovered) == 1
    assert recovered[0]["suppressed"] == 1

    monkeypatch.setattr(protocol_commands, "tick_activity", lambda: (_ for _ in ()).throw(RuntimeError("again")))
    clock.now = 2000.0
    dispatcher.tick()
    clock.now = 2001.0
    dispatcher.tick()
    pending = dispatcher.pending_tick_suppressed
    assert pending == 1
    dispatcher.stop()
    assert dispatcher.pending_tick_suppressed == pending


def test_dispatcher_human_edit_failure_is_logged_and_restored(configured, monkeypatch):
    clock = _Clock(1000.0)

    def failing_send(_raw):
        raise OSError("socket gone")

    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: failing_send,
        instance_id="inst-d",
        clock=clock,
    )
    edits = [{"kind": "object", "name": "Cube", "revision": 1}]
    restored = []
    dispatcher._report_human_edits(lambda: list(edits), lambda items: restored.append(items))
    assert restored == [edits]
    events = _by_name(_events(configured), "human_edit_sync_failed")
    assert len(events) == 1
    assert events[0]["level"] == "error"
    assert events[0]["instanceId"] == "inst-d"
    assert events[0]["suppressed"] == 0
    assert "socket gone" in events[0]["message"]

    clock.now = 7000.0

    def broken_drain():
        raise RuntimeError("drain boom")

    dispatcher._report_human_edits(broken_drain, lambda _items: None)
    failed = _by_name(_events(configured), "human_edit_sync_failed")
    assert len(failed) == 2
    assert "drain boom" in failed[1]["message"]


def test_dispatcher_queue_reject_and_response_send_failures_are_logged(configured):
    def failing_send(_raw):
        raise OSError("send gone")

    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: None,
        instance_id="inst-d",
        capacity=1,
    )
    dispatcher.put(({"type": "ping"}, lambda _raw: None, "req-held"))
    dispatcher.accept(json.dumps({"type": "ping", "requestId": "req-reject"}), failing_send)
    rejected = _by_name(_events(configured), "queue_reject_send_failed")
    assert len(rejected) == 1
    assert rejected[0]["level"] == "error"
    assert rejected[0]["requestId"] == "req-reject"
    assert "send gone" in rejected[0]["message"]

    dispatcher2 = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: failing_send,
        instance_id="inst-d",
    )
    dispatcher2.accept(json.dumps({"type": "ping", "requestId": "req-send"}), failing_send)
    dispatcher2.tick()
    response_failed = _by_name(_events(configured), "response_send_failed")
    assert len(response_failed) == 1
    assert response_failed[0]["requestId"] == "req-send"
    assert "send gone" in response_failed[0]["message"]


def test_dispatcher_malformed_and_post_handshake_messages_are_logged(configured):
    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: None,
        instance_id="inst-d",
    )
    dispatcher.accept("not json", lambda _raw: None)
    dispatcher.accept("[]", lambda _raw: None)
    dispatcher.accept(
        json.dumps({"type": "handshake_error", "code": "protocol", "message": "bad settings"}),
        lambda _raw: None,
    )
    events = _events(configured)
    invalid = _by_name(events, "gateway_message_invalid")
    assert len(invalid) == 2
    rejected = _by_name(events, "handshake_rejected")
    assert len(rejected) == 1
    assert rejected[0]["instanceId"] == "inst-d"
    assert "bad settings" in rejected[0]["message"]


def test_dispatcher_tick_wraps_unexpected_execute_error_with_evidence(configured, monkeypatch):
    dispatcher = dispatcher_module.SessionDispatcher(
        context=context_module.CommandContext(),
        send_provider=lambda: None,
        instance_id="inst-d",
    )
    monkeypatch.setattr(
        dispatcher,
        "execute",
        lambda _command: (_ for _ in ()).throw(RuntimeError("drain boom")),
    )
    sent = []
    dispatcher.put(({"type": "ping"}, sent.append, "req-drain"))
    dispatcher.tick()
    payload = json.loads(sent[0])
    assert payload["code"] == "internal_error"
    assert "Traceback" in payload["evidence"]["traceback"]
    failed = _by_name(_events(configured), "command_failed")
    assert len(failed) == 1
    assert failed[0]["requestId"] == "req-drain"
    assert "drain boom" in failed[0]["message"]


class _FakeClient:
    def __init__(self, replies, on_after=None):
        self.replies = list(replies)
        self.on_after = on_after
        self.sent = []
        self.closed = False

    def connect(self, timeout=5.0):
        return self

    def send_text(self, text):
        self.sent.append(json.loads(text))

    def recv_text(self, timeout=None):
        if self.replies:
            reply = self.replies.pop(0)
            if isinstance(reply, BaseException):
                raise reply
            return reply
        if self.on_after is not None:
            self.on_after()
        return None

    def close(self):
        self.closed = True


def test_connection_handshake_logs_state_and_lifecycle_events(configured):
    holder = {}
    client = _FakeClient(
        [json.dumps({"type": "handshake_ok"})],
        on_after=lambda: setattr(holder["conn"], "running", False),
    )
    settings = SimpleNamespace(apply_handshake=lambda *_args: True)
    holder["conn"] = gateway_module.GatewayConnection(
        host="127.0.0.1",
        port=1234,
        instance_id="inst-d",
        session_kind="user-gui",
        version="2.2.0",
        protocol=13,
        capabilities=(),
        settings=settings,
        on_message=lambda _text, _send: None,
        client_factory=lambda _h, _p, path=None: client,
    )
    holder["conn"].running = True
    holder["conn"]._gateway_loop()

    frames = client.sent
    assert frames[0]["type"] == "handshake"
    log_frames = [frame for frame in frames if frame.get("type") == "event"]
    assert len(log_frames) == 1
    frame = log_frames[0]
    assert frame["name"] == "log_state"
    assert set(frame["payload"]) == {
        "logDir", "logPath", "pid", "level", "maxBytes", "keep",
        "degraded", "lastError", "instanceId",
    }
    assert frame["payload"]["instanceId"] == "inst-d"
    assert frame["payload"]["logPath"] == configured["logPath"]
    assert frame["payload"]["degraded"] is False
    assert all(item.get("name") != "log_degraded" for item in frames)
    events = _events(configured)
    assert len(_by_name(events, "gateway_connected")) == 1
    assert len(_by_name(events, "gateway_disconnected")) >= 1


def test_connection_handshake_rejection_is_logged(configured):
    holder = {}
    client = _FakeClient([
        json.dumps({
            "type": "handshake_error",
            "code": "unsupported_protocol",
            "message": "protocol 13 is required",
            "fix": "update the add-on",
        })
    ])
    settings = SimpleNamespace(apply_handshake=lambda *_args: True)
    conn = gateway_module.GatewayConnection(
        host="127.0.0.1",
        port=1234,
        instance_id="inst-d",
        session_kind="user-gui",
        version="2.2.0",
        protocol=13,
        capabilities=(),
        settings=settings,
        on_message=lambda _text, _send: None,
        on_handshake_error=lambda _detail, _fix: setattr(conn, "running", False),
        client_factory=lambda _h, _p, path=None: client,
    )
    holder["conn"] = conn
    conn.running = True
    conn._gateway_loop()
    rejected = _by_name(_events(configured), "handshake_rejected")
    assert len(rejected) == 1
    assert rejected[0]["instanceId"] == "inst-d"
    assert rejected[0]["code"] == "unsupported_protocol"
    assert "protocol 13 is required" in rejected[0]["message"]
    assert "update the add-on" in rejected[0].get("fix", "")


def test_connection_handshake_error_logs_gateway_connect_failed(configured):
    conn = gateway_module.GatewayConnection(
        host="127.0.0.1",
        port=1234,
        instance_id="inst-d",
        session_kind="user-gui",
        version="2.2.0",
        protocol=13,
        capabilities=(),
        settings=SimpleNamespace(apply_handshake=lambda *_args: True),
        on_message=lambda _text, _send: None,
        client_factory=lambda _h, _p, path=None: (_ for _ in ()).throw(OSError("connection refused")),
    )
    conn.running = True
    conn._wait_backoff = lambda _backoff: (setattr(conn, "running", False), False)[1]
    conn._gateway_loop()
    failed = _by_name(_events(configured), "gateway_connect_failed")
    assert len(failed) == 1
    assert failed[0]["instanceId"] == "inst-d"
    assert "connection refused" in failed[0]["message"]


def test_connection_settings_failure_and_degraded_log_state(configured, tmp_path, monkeypatch):
    class _BrokenSettings:
        def apply_handshake(self, _payload, _send):
            raise RuntimeError("settings boom")

    conn = gateway_module.GatewayConnection(
        host="127.0.0.1",
        port=1234,
        instance_id="inst-d",
        session_kind="user-gui",
        version="2.2.0",
        protocol=13,
        capabilities=(),
        settings=_BrokenSettings(),
        on_message=lambda _text, _send: None,
    )

    class _Conn:
        def __init__(self):
            self.closed = False

        def send_text(self, _text):
            raise OSError("no link")

        def close(self):
            self.closed = True

    fake_conn = _Conn()
    conn._apply_handshake_settings_async({}, fake_conn)
    assert fake_conn.closed is True
    failed = _by_name(_events(configured), "gateway_settings_update_failed")
    assert len(failed) == 1
    assert "settings boom" in failed[0]["message"]
    assert "Traceback" in failed[0]["traceback"]

    listener_calls = []
    remove = log_setup.add_log_state_listener(lambda state: listener_calls.append(dict(state)))
    try:
        log_setup.close_logs()
        blocked = tmp_path / "blocked"
        blocked.write_text("not a dir", encoding="utf-8")
        monkeypatch.setenv("DSH_BLENDER_ADDON_LOG_DIR", str(blocked))
        degraded_state = log_setup.configure_addon_logging("inst-d")
        assert degraded_state["degraded"] is True
        assert listener_calls and listener_calls[-1]["degraded"] is True
        assert listener_calls[-1]["lastError"]
        sender = _FakeClient([])
        conn._send_log_state(sender)
        frame = sender.sent[-1]
        assert frame["name"] == "log_state"
        assert set(frame["payload"]) == {
            "logDir", "logPath", "pid", "level", "maxBytes", "keep",
            "degraded", "lastError", "instanceId",
        }
        assert frame["payload"]["degraded"] is True
        assert frame["payload"]["lastError"]
        assert all(item.get("name") != "log_degraded" for item in sender.sent)
    finally:
        remove()


def test_connection_stop_is_not_reported_as_connect_failure(configured):
    holder = {}

    class _StopOnRecv:
        def __init__(self):
            self.calls = 0

        def connect(self, timeout=5.0):
            return self

        def send_text(self, _text):
            pass

        def recv_text(self, timeout=None):
            self.calls += 1
            if self.calls == 1:
                return json.dumps({"type": "handshake_ok"})
            holder["conn"].stop()
            raise OSError("[WinError 10038] socket closed during intentional stop")

        def close(self):
            pass

    client = _StopOnRecv()
    conn = gateway_module.GatewayConnection(
        host="127.0.0.1",
        port=1234,
        instance_id="inst-d",
        session_kind="user-gui",
        version="2.2.0",
        protocol=13,
        capabilities=(),
        settings=SimpleNamespace(apply_handshake=lambda *_args: True),
        on_message=lambda _text, _send: None,
        client_factory=lambda _h, _p, path=None: client,
    )
    holder["conn"] = conn
    conn.running = True
    conn._gateway_loop()
    events = _events(configured)
    disconnected = _by_name(events, "gateway_disconnected")
    assert len(disconnected) == 1
    assert disconnected[0]["reason"] == "stopped"
    assert disconnected[0]["level"] == "info"
    assert "traceback" not in disconnected[0]
    assert _by_name(events, "gateway_connect_failed") == []

def test_connection_port_change_callback_failure_is_logged(configured, monkeypatch):
    conn = gateway_module.GatewayConnection(
        host="127.0.0.1",
        port=1234,
        instance_id="inst-d",
        session_kind="user-gui",
        version="2.2.0",
        protocol=13,
        capabilities=(),
        settings=SimpleNamespace(apply_handshake=lambda *_args: True),
        on_message=lambda _text, _send: None,
        on_port_change=lambda _pending: (_ for _ in ()).throw(RuntimeError("callback boom")),
        preferences=SimpleNamespace(gateway_port=0, bound_host_id="host-1", shared_home=""),
    )
    conn._pending_change = None
    fake_candidates = [{"hostId": "host-1", "port": 3333}]
    monkeypatch.setattr(gateway_module, "list_registered_hosts", lambda _root: fake_candidates)
    monkeypatch.setattr(
        gateway_module,
        "detect_port_change",
        lambda *_args, **_kwargs: {"hostId": "host-1", "newPort": 3333},
    )
    conn._check_bound_port_change()
    events = _events(configured)
    assert any(event["event"] == "port_change_callback_failed" for event in events)


def test_server_tick_prelude_failure_is_throttled_and_queue_still_runs(configured, monkeypatch):
    server = server_module.DSHBlenderBridgeServer()
    server.running = True
    sent = []
    server.dispatcher.put(({"type": "ping"}, sent.append, "req-srv"))
    monkeypatch.setattr(
        server,
        "process_endpoint_events",
        lambda **_kwargs: (_ for _ in ()).throw(RuntimeError("endpoint boom")),
    )
    try:
        assert server._tick() == 0.05
        server._tick()
    finally:
        server.running = False
    assert len(sent) == 1
    failed = _by_name(_events(configured), "dispatch_tick_failed")
    assert len(failed) == 1
    assert failed[0]["suppressed"] == 0
    assert "endpoint boom" in failed[0]["message"]


def test_server_start_failure_is_logged(configured, monkeypatch):
    previous_background = bpy.app.background
    bpy.app.background = False
    server = server_module.DSHBlenderBridgeServer()
    monkeypatch.setattr(server, "refresh_preferences_snapshot", lambda context=None: None)
    monkeypatch.setattr(server.connection, "start", lambda: (_ for _ in ()).throw(RuntimeError("start boom")))
    try:
        server.start()
        events = _events(configured)
        failed = [event for event in events if "start boom" in str(event.get("message", ""))]
        assert failed, events
        assert failed[0]["level"] == "error"
        assert "Traceback" in failed[0]["traceback"]
    finally:
        server.stop()
        bpy.app.background = previous_background
