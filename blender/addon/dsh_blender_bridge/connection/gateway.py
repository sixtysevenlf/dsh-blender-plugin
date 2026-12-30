"""Add-on -> Gateway connection lifecycle (6.5).

Owns the WebSocket thread, handshake exchange, reconnect/backoff and the send
path. It receives explicit ports (settings channel + message callback), never
the bridge server: the main thread keeps the queue and dispatch, this module
keeps the wire.
"""

from __future__ import annotations

import json
import os
import threading
import traceback

from . import WebSocketClient, WebSocketError
from .reconnect import (
    RETRY_MIN_SECONDS,
    detect_port_change,
    list_registered_hosts,
    next_backoff,
    resolve_shared_home,
)
from .. import log_setup
from ..gateway_schema import ADDON_WS_PATH

HANDSHAKE_TIMEOUT_SECONDS = 5.0
RECV_POLL_SECONDS = 1.0
HANDSHAKE_MESSAGE_TYPES = frozenset({"handshake_ok", "handshake_error"})


class GatewayConnection:
    """The background half of the add-on; no bpy import is needed here."""

    def __init__(
        self,
        *,
        host,
        port,
        instance_id,
        session_kind,
        version,
        protocol,
        capabilities,
        settings,
        on_message,
        on_connected=None,
        on_handshake_error=None,
        project_getter=None,
        path=ADDON_WS_PATH,
        handshake_timeout=HANDSHAKE_TIMEOUT_SECONDS,
        receive_timeout=RECV_POLL_SECONDS,
        retry_min=RETRY_MIN_SECONDS,
        client_factory=WebSocketClient,
        preferences=None,
        on_port_change=None,
    ):
        self.host = host
        self.port = int(port)
        self.instance_id = instance_id
        self.session_kind = session_kind
        self.version = version
        self.protocol = protocol
        self.capabilities = tuple(capabilities)
        self.settings = settings
        self.on_message = on_message
        self.on_connected = on_connected
        self.on_handshake_error = on_handshake_error
        self.project_getter = project_getter or (lambda: "")
        self.path = path
        self.handshake_timeout = handshake_timeout
        self.receive_timeout = receive_timeout
        self.retry_min = retry_min
        self.client_factory = client_factory
        # Immutable preference snapshot; the main thread replaces this ref.
        self.preferences = preferences
        self.on_port_change = on_port_change
        self._pending_change = None
        self._reconnect_event = threading.Event()

        self.running = False
        self.connected = False
        self.handshake_error = ""
        self._thread = None
        self._connection = None
        self._lock = threading.Lock()
        self._settings_thread = None
        self._log_state_remove = None

    # -- lifecycle (main thread) -------------------------------------------
    def start(self):
        if self.running:
            return
        try:
            if not log_setup.get_log_state().get("logDir"):
                log_setup.configure_addon_logging(self.instance_id)
        except Exception:
            traceback.print_exc()
        if self._log_state_remove is None:
            self._log_state_remove = log_setup.add_log_state_listener(self._handle_log_state_change)
        self.running = True
        self.handshake_error = ""
        self._thread = threading.Thread(
            target=self._gateway_loop, name="DSHBB-Gateway", daemon=True)
        self._thread.start()

    def stop(self):
        was_connected = self.connected
        self.running = False
        self.connected = False
        if was_connected:
            self._log_disconnected("stopped")
        remover, self._log_state_remove = self._log_state_remove, None
        if remover is not None:
            try:
                remover()
            except Exception:
                pass
        with self._lock:
            connection, self._connection = self._connection, None
        if connection is not None:
            # Unblock recv_text() so the join below cannot wait for a timeout.
            try:
                connection.close()
            except Exception:
                pass
        thread, self._thread = self._thread, None
        if thread is not None:
            try:
                if thread.is_alive():
                    thread.join(timeout=2.0)
            except Exception:
                pass

    def update_preferences(self, snapshot):
        """Replace the immutable preference snapshot read by this thread."""
        self.preferences = snapshot
        self._pending_change = None

    def reconnect(self, port=None):
        """Switch target port (optional) and wake the loop to retry now."""
        if port is not None:
            try:
                value = int(port)
                if 1 <= value <= 65535:
                    self.port = value
            except (TypeError, ValueError):
                pass
        self._pending_change = None
        with self._lock:
            connection, self._connection = self._connection, None
        self.connected = False
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass
        self._reconnect_event.set()

    def _handle_log_state_change(self, state):
        if not self.connected:
            return
        self._send_log_state(state=state)

    def _send_log_state(self, connection=None, state=None):
        target = connection
        if target is None:
            with self._lock:
                target = self._connection
            if target is None or not self.connected:
                return False
        payload = state if state is not None else log_setup.get_log_state()
        frame = {"type": "event", "name": "log_state", "payload": dict(payload)}
        try:
            target.send_text(json.dumps(frame, ensure_ascii=False))
            return True
        except Exception as exc:
            print("DSH Blender Bridge: failed to send log_state: %s" % str(exc))
            return False

    def _log_connect_failed(self, exc, attempt):
        log_setup.log_event(
            "error", "gateway_connect_failed",
            instanceId=self.instance_id, host=self.host, port=self.port,
            attempt=attempt, errorType=type(exc).__name__, message=str(exc),
            traceback=log_setup.format_traceback(exc))

    def _log_disconnected(self, reason, exc=None):
        fields = dict(instanceId=self.instance_id, reason=str(reason), message=str(reason))
        if exc is not None:
            fields["errorType"] = type(exc).__name__
            fields["traceback"] = log_setup.format_traceback(exc)
        level = "info" if str(reason) == "stopped" and exc is None else "error"
        log_setup.log_event(level, "gateway_disconnected", **fields)

    def _wait_backoff(self, backoff):
        if self._reconnect_event.wait(backoff):
            self._reconnect_event.clear()
            return True
        return False

    def _check_bound_port_change(self):
        snapshot = self.preferences
        if snapshot is None:
            return
        if getattr(snapshot, "gateway_port", 0) or not getattr(snapshot, "bound_host_id", ""):
            return
        shared_root, _source = resolve_shared_home(
            env=os.environ,
            preference_shared_home=getattr(snapshot, "shared_home", ""),
        )
        pending = detect_port_change(
            snapshot,
            list_registered_hosts(shared_root),
            env=os.environ,
        )
        if pending is None:
            self._pending_change = None
            return
        signature = (pending.get("hostId"), pending.get("newPort"))
        if signature == self._pending_change:
            return
        self._pending_change = signature
        callback = self.on_port_change
        if callback is not None:
            try:
                callback(pending)
            except Exception as exc:
                log_setup.log_event(
                    "error", "port_change_callback_failed",
                    instanceId=self.instance_id, message=str(exc),
                    errorType=type(exc).__name__,
                    traceback=log_setup.format_traceback(exc))

    # -- send path ---------------------------------------------------------
    def send_text(self, text):
        """Write one frame; False when the Gateway is not connected."""
        with self._lock:
            connection = self._connection
        if connection is None or not self.connected:
            return False
        connection.send_text(text)
        return True

    def send_json(self, payload):
        return self.send_text(json.dumps(payload, ensure_ascii=False))

    def current_sender(self):
        """The live send callable, or None (for SettingsChannel.flush_pending)."""
        with self._lock:
            connection = self._connection
        if connection is None or not self.connected:
            return None
        return connection.send_text

    # -- connection thread -------------------------------------------------
    def _gateway_loop(self):
        backoff = self.retry_min
        attempt = 0
        while self.running:
            self._check_bound_port_change()
            connection = None
            attempt += 1
            try:
                connection = self.client_factory(self.host, self.port, path=self.path)
                connection.connect(timeout=self.handshake_timeout)
                with self._lock:
                    self._connection = connection
                self._send_handshake(connection)
                settings_payload = self._await_handshake(connection)
                self._mark_connected(connection, attempt)
                backoff = self.retry_min
                self._start_handshake_settings(settings_payload, connection)
                self._serve(connection)
                if self.connected:
                    self._log_disconnected("gateway_closed")
            except WebSocketError as exc:
                if not self.running:
                    break
                if not self._reconnect_event.is_set():
                    if self.connected:
                        self._log_disconnected(str(exc), exc)
                    else:
                        self._log_connect_failed(exc, attempt)
                    print("DSH Blender Bridge: Gateway connection problem: %s" % str(exc))
            except OSError as exc:
                if not self.running:
                    break
                if not self._reconnect_event.is_set():
                    if self.connected:
                        self._log_disconnected(str(exc), exc)
                    else:
                        self._log_connect_failed(exc, attempt)
                    print("DSH Blender Bridge: Gateway connection failed: %s" % str(exc))
            except Exception as exc:
                if not self.running:
                    break
                if not self._reconnect_event.is_set():
                    if self.connected:
                        self._log_disconnected(str(exc), exc)
                    else:
                        self._log_connect_failed(exc, attempt)
                    traceback.print_exc()
                    print("DSH Blender Bridge: unexpected Gateway connection error: %s" % str(exc))
            finally:
                self.connected = False
                with self._lock:
                    if self._connection is connection:
                        self._connection = None
                if connection is not None:
                    try:
                        connection.close()
                    except Exception:
                        pass
            if not self.running:
                break
            if self._wait_backoff(backoff):
                backoff = self.retry_min
            else:
                backoff = next_backoff(backoff)

    def _mark_connected(self, connection, attempt):
        self.connected = True
        self.handshake_error = ""
        if self.on_connected is not None:
            self.on_connected()
        log_setup.log_event(
            "info", "gateway_connected", instanceId=self.instance_id,
            host=self.host, port=self.port, attempt=attempt)
        print("DSH Blender Bridge connected to the DSH Gateway (instance %s)"
              % self.instance_id)
        self._send_log_state(connection)

    def _start_handshake_settings(self, settings_payload, connection):
        # Applying the settings (hashing the tree) must not block the read loop:
        # the Gateway pings every 15 s and drops an add-on silent for 45 s, and
        # a cold \\wsl$ tree can take far longer than that. The worker answers
        # with `settings_ack`; until it lands the host does not register the
        # instance, so no command can arrive meanwhile.
        if not isinstance(settings_payload, dict):
            return
        self._settings_thread = threading.Thread(
            target=self._apply_handshake_settings_async,
            args=(settings_payload, connection),
            name="dsh-settings-apply",
            daemon=True,
        )
        self._settings_thread.start()

    def _send_handshake(self, connection):
        handshake = {
            "type": "handshake",
            "instanceId": self.instance_id,
            "kind": self.session_kind,
            "version": self.version,
            "protocol": self.protocol,
            "project": self.project_getter(),
            "capabilities": sorted(set(self.capabilities) | {"presence_update"}),
        }
        connection.send_text(json.dumps(handshake, ensure_ascii=False))

    def _apply_handshake_settings_async(self, payload, connection):
        """Apply the payload off the read loop, then answer `settings_ack`."""
        failed = False
        try:
            sent = self.settings.apply_handshake(payload, connection.send_text)
        except Exception as exc:  # never kill the process from a worker thread
            traceback.print_exc()
            print("DSH Blender Bridge: applying handshake settings failed: %s" % str(exc))
            log_setup.log_event(
                "error", "gateway_settings_update_failed",
                instanceId=self.instance_id, message=str(exc),
                errorType=type(exc).__name__, traceback=log_setup.format_traceback(exc))
            sent = False
            failed = True
        if not sent:
            if not failed:
                log_setup.log_event(
                    "warn", "gateway_settings_update_failed",
                    instanceId=self.instance_id, message="settings ack was not sent")
            # The host waits for the ack; without it the instance can never be
            # registered, so drop the link and let the loop redial.
            try:
                connection.close()
            except Exception:
                pass

    def _await_handshake(self, connection):
        """Read the Gateway's first frame; return the settings payload, if any."""
        raw = connection.recv_text(timeout=self.handshake_timeout)
        if raw is None:
            raise WebSocketError("Gateway closed the connection before the handshake reply")
        try:
            message = json.loads(raw)
        except ValueError as exc:
            raise WebSocketError(
                "Gateway sent an unreadable handshake reply: %s" % raw[:200]) from exc
        if not isinstance(message, dict):
            raise WebSocketError("Gateway handshake reply must be a JSON object")
        message_type = message.get("type")
        if message_type == "handshake_ok":
            settings_payload = message.get("settings")
            if not isinstance(settings_payload, dict):
                print("DSH Blender Bridge: handshake_ok carried no settings payload")
                return None
            return settings_payload
        if message_type == "handshake_error":
            detail = message.get("message") or message.get("code") or "unknown handshake error"
            fix = message.get("fix") or ""
            self.handshake_error = str(detail)
            log_setup.log_event(
                "error", "handshake_rejected", instanceId=self.instance_id,
                code=message.get("code"), message=str(detail), fix=str(fix))
            if self.on_handshake_error is not None:
                self.on_handshake_error(self.handshake_error, str(fix))
            print("DSH Blender Bridge: Gateway rejected the handshake: %s" % str(detail))
            if fix:
                print("DSH Blender Bridge: fix: %s" % str(fix))
            raise WebSocketError("Gateway rejected the handshake: %s" % str(detail))
        raise WebSocketError(
            "Gateway sent an unexpected handshake reply type: %r" % message_type)

    def _serve(self, connection):
        while self.running:
            try:
                text = connection.recv_text(timeout=self.receive_timeout)
            except TimeoutError:
                continue
            if text is None:
                print("DSH Blender Bridge: Gateway closed the connection")
                return
            self.on_message(text, connection.send_text)
