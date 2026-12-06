""" Gateway connection, command queue and command dispatch.

3.1 reversed the control channel: the add-on dials the DSH Gateway over
WebSocket (endpoint, protocol and handshake fields come from the generated
gateway schema) and owns no inbound listener. Requests arrive as JSON text
frames from the Gateway; they run through
the same main-thread command queue and execute_command path as the old socket
server, so pause gating, agent-record marking and the response envelopes are
unchanged.
"""

import bpy
import json
import os
import threading
import time
import traceback
import uuid

from .session.queue import CommandQueue, failure
from .connection import WebSocketClient, WebSocketError
from .connection.reconnect import RETRY_MIN_SECONDS, next_backoff
from .generated.commands import COMMAND_NAMES, WIRE_SPECS, command_requires_network, gate_property
from .protocol.commands import (
    drain_human_edits,
    restore_human_edits,
    start_runtime_handlers,
    stop_runtime_handlers,
    tick_activity,
)
from .config import (
    get_credential,
    get_gateway_host,
    get_gateway_port,
    gateway_url,
    online_access_enabled,
    online_access_error,
)
from .gateway_schema import ADDON_WS_PATH, ADDON_VERSION as ADDON_VERSION_TEXT
from .protocol import ADDON_PROTOCOL_VERSION, ai_paused, is_pause_safe_command  # noqa: F401

GATEWAY_PATH = ADDON_WS_PATH
HANDSHAKE_TIMEOUT_SECONDS = 5.0
RECV_POLL_SECONDS = 1.0
HANDSHAKE_MESSAGE_TYPES = frozenset({"handshake_ok", "handshake_error"})

def _instance_id():
    """Stable for the whole Blender process.

    The Gateway routes a reconnected add-on back to the same instance, and an
    add-on reload must not mint a new identity. A virtual-gui launch sets
    DSHBB_INSTANCE_ID so the Gateway can wait for the exact handshake it spawned;
    in every other launch the identity stays derived from the Blender pid.
    """
    override = (os.getenv("DSHBB_INSTANCE_ID") or "").strip()
    if override and len(override) <= 128 and all(ch.isalnum() or ch in "-_." for ch in override):
        return override
    return uuid.uuid5(uuid.NAMESPACE_URL, "dshbb-addon-%d" % os.getpid()).hex


_INSTANCE_ID = _instance_id()


def _session_kind():
    """How this Blender process was started, as the Gateway handshake reports it."""
    kind = (os.getenv("DSHBB_SESSION_KIND") or "").strip().lower()
    return kind if kind in ("user-gui", "virtual-gui") else "user-gui"


class DSHBlenderBridgeServer:
    def __init__(self, gateway_port=None, gateway_host=None):
        # Explicit values are for tests; production reads config (env -> add-on
        # preference -> generated default) every time the connection is (re)started.
        self._configured_gateway_port = gateway_port
        self._configured_gateway_host = gateway_host
        self.gateway_host = gateway_host or get_gateway_host()
        self.gateway_port = int(gateway_port) if gateway_port else get_gateway_port()
        self.running = False
        self.connected = False
        self.handshake_error = ""
        # Commands are pushed here by the Gateway connection thread and drained
        # by a single timer running on Blender's main thread. bpy.app.timers is
        # not thread-safe, so registering a timer per command could silently
        # drop the callback - on Windows especially.
        self.command_queue = CommandQueue()
        self._gateway_thread = None
        self._connection = None
        self._connection_lock = threading.Lock()
        self._project = ""
        self._reported_pause = False
        # Settings channel (protocol 13): the handshake carries the payload, the
        # connection thread applies `runtime` and answers `settings_ack`, and the
        # main-thread timer answers `engine`/`capture` with `settings_update_ack`.
        from .session.settings import SettingsChannel
        self.settings = SettingsChannel(
            lambda: self._connection_send())
        self._settings_thread = None

    # Credentials live in exactly one place: add-on preferences, with the
    # DSHBB_*/BLENDERMCP_* environment variables as fallback
    # (config.get_credential). Session overrides serve the Hyper3D free-trial
    # button. The old Scene-property mirror was removed in 4.5, so a saved
    # .blend can no longer silently override the stored key.
    def _get_hyper3d_api_key(self):
        return get_credential("hyper3d_api_key", "DSHBB_HYPER3D_API_KEY")

    def _get_sketchfab_api_key(self):
        return get_credential("sketchfab_api_key", "DSHBB_SKETCHFAB_API_KEY")

    def _get_polypizza_api_key(self):
        return get_credential("polypizza_api_key", "DSHBB_POLYPIZZA_API_KEY")

    def _get_hunyuan3d_secret_id(self):
        return get_credential("hunyuan3d_secret_id", "DSHBB_HUNYUAN3D_SECRET_ID")

    def _get_hunyuan3d_secret_key(self):
        return get_credential("hunyuan3d_secret_key", "DSHBB_HUNYUAN3D_SECRET_KEY")

    def _get_hunyuan3d_api_url(self):
        return get_credential("hunyuan3d_api_url", "DSHBB_HUNYUAN3D_API_URL") or "http://localhost:8081"

    def start(self):
        if bpy.app.background:
            print("DSH Blender Bridge: cannot start in background mode (blender -b) - commands would never execute\n"
                  "DSH Blender Bridge: run Blender with a GUI, or use a virtual display: xvfb-run -a blender")
            return

        if self.running:
            print("Server is already running")
            return

        if not self._configured_gateway_port:
            self.gateway_host = self._configured_gateway_host or get_gateway_host()
            self.gateway_port = get_gateway_port()
        self.running = True
        self.handshake_error = ""
        self._project = self._current_project()
        self._reported_pause = False

        try:
            start_runtime_handlers()

            # start() is called from the operator, i.e. the main thread, so
            # this is the only safe place to touch bpy.app.timers.
            if not bpy.app.timers.is_registered(self._drain_command_queue):
                bpy.app.timers.register(self._drain_command_queue, persistent=True)

            self._gateway_thread = threading.Thread(
                target=self._gateway_loop, name="DSHBB-Gateway", daemon=True)
            self._gateway_thread.start()

            print("DSH Blender Bridge connecting to the DSH Gateway at " + gateway_url(self.gateway_port)
                  + " (start the DSH plugin to finish the handshake)")
        except Exception as exc:
            print("Failed to start the DSH Gateway connection: %s" % str(exc))
            self.stop()

    def stop(self):
        self.running = False

        # Reject queued work while the connection is still open, so every
        # pending request gets its queue_stopped Failure before the socket
        # closes. Closing first would silently strand those requests.
        self.command_queue.stop()
        self.connected = False

        # Closing the WebSocket first unblocks the connection thread parked in
        # recv_text(), so the join below cannot wait for a network timeout.
        with self._connection_lock:
            connection, self._connection = self._connection, None
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass

        thread, self._gateway_thread = self._gateway_thread, None
        if thread is not None:
            try:
                if thread.is_alive():
                    thread.join(timeout=2.0)
            except Exception:
                pass

        try:
            if bpy.app.timers.is_registered(self._drain_command_queue):
                bpy.app.timers.unregister(self._drain_command_queue)
        except Exception:
            pass

        stop_runtime_handlers()
        self.settings.pending = {}

        print("DSH Blender Bridge Gateway connection stopped")

    @staticmethod
    def _current_project():
        try:
            return bpy.data.filepath or ""
        except Exception:
            return ""

    # -- Gateway connection (background thread) ------------------------------
    def _gateway_loop(self):
        backoff = RETRY_MIN_SECONDS
        while self.running:
            connection = None
            try:
                connection = WebSocketClient(
                    self.gateway_host, self.gateway_port, path=GATEWAY_PATH)
                connection.connect(timeout=HANDSHAKE_TIMEOUT_SECONDS)
                with self._connection_lock:
                    self._connection = connection
                self._send_handshake(connection)
                settings_payload = self._await_handshake(connection)

                self.connected = True
                self.handshake_error = ""
                # A new connection may belong to a restarted Gateway whose session
                # mirror is empty; force one pause snapshot on the next timer tick
                # so a pause toggled while we were offline is not left unreported.
                self._reported_pause = None
                backoff = RETRY_MIN_SECONDS
                print("DSH Blender Bridge connected to the DSH Gateway (instance %s)" % _INSTANCE_ID)
                # Applying the settings (hashing the tree) must not block the read
                # loop: the Gateway pings every 15 s and drops an add-on silent for
                # 45 s, and a cold \wsl$ tree can take far longer than that. The
                # worker answers with `settings_ack`; until it lands the host does
                # not register the instance, so no command can arrive meanwhile.
                if isinstance(settings_payload, dict):
                    self._settings_thread = threading.Thread(
                        target=self._apply_handshake_settings_async,
                        args=(settings_payload, connection),
                        name="dsh-settings-apply",
                        daemon=True,
                    )
                    self._settings_thread.start()
                self._serve(connection)
            except WebSocketError as exc:
                print("DSH Blender Bridge: Gateway connection problem: %s" % str(exc))
            except OSError as exc:
                print("DSH Blender Bridge: Gateway connection failed: %s" % str(exc))
            except Exception as exc:
                traceback.print_exc()
                print("DSH Blender Bridge: unexpected Gateway connection error: %s" % str(exc))
            finally:
                self.connected = False
                with self._connection_lock:
                    if self._connection is connection:
                        self._connection = None
                if connection is not None:
                    try:
                        connection.close()
                    except Exception:
                        pass

            if not self.running:
                break
            time.sleep(backoff)
            backoff = next_backoff(backoff)

    def _send_handshake(self, connection):
        handshake = {
            "type": "handshake",
            "instanceId": _INSTANCE_ID,
            "kind": _session_kind(),
            "version": ADDON_VERSION_TEXT,
            "protocol": ADDON_PROTOCOL_VERSION,
            "project": self._project,
            "capabilities": sorted(set(COMMAND_NAMES) | {"presence_update"}),
        }
        connection.send_text(json.dumps(handshake, ensure_ascii=False))

    def _apply_handshake_settings_async(self, payload, connection):
        """Apply the payload off the read loop, then answer `settings_ack`."""
        try:
            sent = self._apply_handshake_settings(payload, connection.send_text)
        except Exception as exc:  # never kill the process from a worker thread
            traceback.print_exc()
            print("DSH Blender Bridge: applying handshake settings failed: %s" % str(exc))
            sent = False
        if not sent:
            # The host waits for the ack; without it the instance can never be
            # registered, so drop the link and let the loop redial.
            try:
                connection.close()
            except Exception:
                pass

    def _await_handshake(self, connection):
        """Read the Gateway's first frame; return the settings payload, if any."""
        raw = connection.recv_text(timeout=HANDSHAKE_TIMEOUT_SECONDS)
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
            # The host ships its settings payload with the ok. It is applied by a
            # worker thread (see _gateway_loop): hashing here would block the read
            # loop and starve the Gateway's ping/pong.
            settings_payload = message.get("settings")
            if not isinstance(settings_payload, dict):
                print("DSH Blender Bridge: handshake_ok carried no settings payload")
                return None
            return settings_payload
        if message_type == "handshake_error":
            detail = message.get("message") or message.get("code") or "unknown handshake error"
            fix = message.get("fix") or ""
            self.handshake_error = str(detail)
            print("DSH Blender Bridge: Gateway rejected the handshake: %s" % str(detail))
            if fix:
                print("DSH Blender Bridge: fix: %s" % str(fix))
            raise WebSocketError("Gateway rejected the handshake: %s" % str(detail))
        raise WebSocketError(
            "Gateway sent an unexpected handshake reply type: %r" % message_type)

    def _connection_send(self):
        """The live connection's writer, or None when there is nothing to write to."""
        with self._connection_lock:
            connection = self._connection
        if connection is None or not self.connected:
            return None
        return connection.send_text

    def _apply_handshake_settings(self, payload, send):
        """Delegate to the settings channel (returns True when the ack went out)."""
        return self.settings.apply_handshake(payload, send)

    def _flush_pending_settings(self, send=None):
        """Apply deferred settings keys on the main thread."""
        self.settings.flush_pending(send)

    def _serve(self, connection):
        while self.running:
            try:
                text = connection.recv_text(timeout=RECV_POLL_SECONDS)
            except TimeoutError:
                continue
            if text is None:
                print("DSH Blender Bridge: Gateway closed the connection")
                return
            self._handle_gateway_message(text, connection.send_text)

    def _report_pause_change(self):
        """Tell the Gateway when the human toggles the N-panel pause.

        Pause is human-owned: the Gateway mirrors this state onto the session so
        the write gate can answer before an agent command reaches Blender.

        The state is only marked as reported after a frame was actually
        written. A toggle that happens while the Gateway is offline (or while
        the socket is closing) is therefore retried on the next tick instead of
        being lost until the human toggles again.
        """
        try:
            paused = bool(ai_paused())
        except Exception:
            return
        if paused == self._reported_pause:
            return
        with self._connection_lock:
            connection = self._connection
        if connection is None or not self.connected:
            return
        try:
            connection.send_text(json.dumps({
                "type": "event",
                "name": "pause",
                "paused": paused,
                "instanceId": _INSTANCE_ID,
            }, ensure_ascii=False))
        except Exception as exc:
            print("DSH Blender Bridge: failed to report the pause state: %s" % str(exc))
            return
        self._reported_pause = paused

    def _report_human_edits(self):
        """Tell the Gateway which objects/collections the human changed.

        The Gateway turns this into a write-gate conflict so an agent re-reads
        the scene instead of overwriting a human edit. Records are only kept in
        memory and drained on the next main-thread tick.
        """
        with self._connection_lock:
            connection = self._connection
        if connection is None or not self.connected:
            # Do not drain while disconnected: the write gate must not lose a
            # human edit just because there was no socket to carry it.
            return
        try:
            edits = drain_human_edits()
        except Exception:
            return
        if not edits:
            return
        try:
            connection.send_text(json.dumps({
                "type": "event",
                "name": "human_edit",
                "instanceId": _INSTANCE_ID,
                "objects": [e for e in edits if e.get("kind") == "object"],
                "collections": [e for e in edits if e.get("kind") == "collection"],
            }, ensure_ascii=False))
        except Exception as exc:
            restore_human_edits(edits)
            print("DSH Blender Bridge: failed to report human edits: %s" % str(exc))

    def _handle_gateway_message(self, text, send):
        """Parse one Gateway message and queue it for the main-thread timer.

        *send* is a callable that writes one response text frame. Exposed as a
        method so tests can drive framing without a network connection.
        """
        try:
            message = json.loads(text)
        except (ValueError, UnicodeDecodeError) as exc:
            # Without a parsed requestId there is nobody to answer; the Gateway
            # owns the request timeout for a frame it cannot correlate.
            print("DSH Blender Bridge: ignoring a malformed Gateway message: %s" % str(exc))
            return
        if not isinstance(message, dict):
            print("DSH Blender Bridge: ignoring a non-object Gateway message")
            return
        message_type = message.get("type")
        if message_type == "handshake_error":
            # The Gateway can reject the settings ack after `handshake_ok`
            # (manifest mismatch, failed runtime install). Keep the reason so the
            # N panel shows it instead of a bare disconnect.
            detail = str(message.get("message") or message.get("code") or "unknown handshake error")
            fix = str(message.get("fix") or "")
            self.handshake_error = detail
            print("DSH Blender Bridge: Gateway rejected the handshake settings: %s" % detail)
            if fix:
                print("DSH Blender Bridge: fix: %s" % fix)
            return
        if message_type == "presence_update":
            payload = message.get("presence", message.get("params", {}))
            self.command_queue.put((
                {"type": "get_viewport_screenshot", "params": {"presence": payload}},
                lambda _text: None,
                None,
            ))
            return
        if message_type == "settings_update":
            accepted, changed = self.settings.note_update(
                message.get("epoch"), message.get("settings_rev"), message.get("settings")
            )
            if not accepted:
                # 重复 revision（或 epoch 回退）：不重新应用，也不回 ack —— 首个 ack
                # 已经覆盖它；回两个 ack 会让宿主把同一次更新记两遍。
                print("DSH Blender Bridge: ignoring a duplicate settings_update")
                return
            print("DSH Blender Bridge: settings_update queued for %s" % changed)
            return
        if message_type in HANDSHAKE_MESSAGE_TYPES:
            print("DSH Blender Bridge: ignoring a post-handshake %r message" % message_type)
            return
        request_id = message.get("requestId")
        failure = self.command_queue.put((message, send, request_id))
        if failure is not None:
            try:
                send(json.dumps(failure, ensure_ascii=False))
            except Exception as exc:
                print("DSH Blender Bridge: failed to send a queue rejection: %s" % str(exc))

    def _drain_command_queue(self):
        """Run queued commands on Blender's main thread.

        Registered once by start(); returns the poll interval so Blender keeps
        calling it. All bpy access happens here, on the main thread.
        """
        if not self.running:
            return None

        try:
            self._project = self._current_project()
            tick_activity()
        except Exception:
            pass
        self._report_pause_change()
        self._report_human_edits()
        self._flush_pending_settings()

        while True:
            item = self.command_queue.get_nowait()
            if item is None:
                break
            command, send, request_id = item

            try:
                response = self.execute_command(command)
            except Exception as exc:
                print("Error executing command: %s" % str(exc))
                traceback.print_exc()
                response = failure(
                    "internal_error", str(exc),
                    stage="bpy",
                    fix="retry the command; if it persists, check the Blender console",
                    retryable=False,
                )

            if request_id is not None:
                response["requestId"] = request_id
            try:
                send(json.dumps(response, ensure_ascii=False))
            except Exception as exc:
                print("DSH Blender Bridge: failed to send a Gateway response: %s" % str(exc))

        return 0.05

    # -- dispatch ------------------------------------------------------------
    def execute_command(self, command):
        """Execute one command through the single dispatch path."""
        from .dispatch import execute as dispatch_execute
        return dispatch_execute(self, command)

    def ping_response(self, **_ignored):
        """Trivial liveness check; touches no bpy data (params are ignored)."""
        return {"pong": True}

    def _resolve_handler(self, cmd_type):
        """Return the bound handler for a wire command, or None.

        Gated commands exist only while their scene toggle is enabled; an
        unknown or disabled command returns None and is reported as unknown.
        """
        spec = WIRE_SPECS.get(cmd_type)
        if spec is None:
            return None
        gate = gate_property(spec)
        if gate and not getattr(bpy.context.scene, gate, False):
            return None
        from .commands.registry import command_table
        handler = command_table().get(spec.handler)
        if handler is not None:
            return handler
        bound = getattr(self, spec.handler, None)
        if bound is None:
            return None
        return lambda _ctx, **params: bound(**params)

    def _execute_command_internal(self, command):
        """Internal command execution with proper context"""
        cmd_type = command.get("type")
        params = command.get("params", {})

        handler = self._resolve_handler(cmd_type)
        if not handler:
            return {"status": "error", "message": "Unknown command type: %s" % cmd_type}
        if command_requires_network(cmd_type) and not online_access_enabled():
            return online_access_error()

        try:
            print("Executing handler for %s" % cmd_type)
            result = handler(**params)
            print("Handler execution complete")
            return {"status": "success", "result": result}
        except Exception as exc:
            print("Error in handler: %s" % str(exc))
            traceback.print_exc()
            return {"status": "error", "message": str(exc)}
