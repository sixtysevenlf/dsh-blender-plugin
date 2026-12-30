"""6.5: main-thread session dispatcher (queue, tick hooks and command execution).

The connection thread only parses frames and enqueues work; every bpy access,
the pause snapshot, human-edit drain, settings flush and command execution run
here, on Blender's main thread.  Every swallowed error from the old version is
now a structured log event, and repeated main-thread tick failures are
throttled with a fixed window while recovery is reported once.
"""

from __future__ import annotations

import json
import time

from .queue import CommandQueue
from .. import log_setup
from ..failure import failure
from ..state.presence import PresenceState

# Echoed back after a post-handshake reply; the Gateway owns the request timeout.
HANDSHAKE_MESSAGE_TYPES = frozenset({"handshake_ok", "handshake_error"})
TICK_ERROR_WINDOW_MS = 5000


class _ErrorThrottle:
    """Fixed-window suppression counter for repeated error events."""

    def __init__(self, window_ms=TICK_ERROR_WINDOW_MS, clock=None):
        self.window_ms = window_ms
        self._clock = clock
        self.window_start = None
        self.suppressed = 0
        self.last_suppressed = 0

    def _now(self):
        return self._clock() if self._clock is not None else time.monotonic()

    def failure(self):
        now = self._now()
        if self.window_start is None:
            self.window_start = now
            self.suppressed = 0
            self.last_suppressed = 0
            return 0
        if (now - self.window_start) * 1000.0 >= self.window_ms:
            emitted = self.suppressed
            self.last_suppressed = emitted
            self.window_start = now
            self.suppressed = 0
            return emitted
        self.suppressed += 1
        return None

    def success(self):
        if self.window_start is None:
            return None
        emitted = self.suppressed
        self.last_suppressed = emitted
        self.window_start = None
        self.suppressed = 0
        return emitted

    @property
    def pending(self):
        return self.suppressed


class SessionDispatcher:
    """Per-server command queue and main-thread execution."""

    def __init__(self, *, context, send_provider=None, presence=None, settings=None,
                 instance_id="", capacity=None, clock=None, monotonic_clock=None):
        self.context = context
        self.queue = CommandQueue(**({"capacity": capacity} if capacity else {}))
        self.presence = presence if presence is not None else PresenceState()
        self.pause_state = getattr(context, "pause", None)
        self.settings = settings
        self.instance_id = instance_id
        self._send_provider = send_provider or (lambda: None)
        self.reported_pause = False
        self.handshake_error = ""
        self.on_handshake_error = None
        injected_clock = clock if clock is not None else monotonic_clock
        self._clock = injected_clock
        self._tick_throttle = _ErrorThrottle(clock=injected_clock)
        self._human_edit_throttle = _ErrorThrottle(clock=injected_clock)
        self._queue_reject_throttle = _ErrorThrottle(clock=injected_clock)
        self._pause_throttle = _ErrorThrottle(clock=injected_clock)
        self._presence_throttle = _ErrorThrottle(clock=injected_clock)
        self._response_send_throttle = _ErrorThrottle(clock=injected_clock)
        self._last_tick_error = None

    @property
    def pending_tick_suppressed(self):
        return self._tick_throttle.pending

    @property
    def last_tick_suppressed(self):
        return self._tick_throttle.last_suppressed

    def _event_fields(self, **fields):
        if self.instance_id:
            fields.setdefault("instanceId", self.instance_id)
        return fields

    def _log_throttled(self, throttle, level, event_name, **fields):
        suppressed = throttle.failure()
        if suppressed is None:
            return False
        payload = self._event_fields(**fields)
        payload["suppressed"] = suppressed
        log_setup.log_event(level, event_name, **payload)
        return True

    # -- queue facade ------------------------------------------------------
    def put(self, item):
        return self.queue.put(item)

    def get_nowait(self):
        return self.queue.get_nowait()

    def stop(self):
        return self.queue.stop()

    def qsize(self):
        return self.queue.qsize()

    # -- connection thread -------------------------------------------------
    def accept(self, text, send):
        """Parse one Gateway frame and queue it for the main-thread tick."""
        try:
            message = json.loads(text)
        except (ValueError, UnicodeDecodeError) as exc:
            log_setup.log_event(
                "warn", "gateway_message_invalid", **self._event_fields(
                    message=str(exc), traceback=log_setup.format_traceback(exc)))
            return
        if not isinstance(message, dict):
            log_setup.log_event(
                "warn", "gateway_message_invalid",
                **self._event_fields(message="Gateway message must be a JSON object"))
            return
        message_type = message.get("type")
        if message_type == "handshake_error":
            self._accept_handshake_error(message)
            return
        if message_type == "presence_update":
            params = message.get("params")
            payload = params.get("presence") if isinstance(params, dict) else None
            self.put(({"type": "presence_update", "presence": payload}, None, None))
            return
        if message_type == "settings_update":
            self._accept_settings_update(message)
            return
        if message_type in HANDSHAKE_MESSAGE_TYPES:
            log_setup.log_event(
                "warn", "gateway_message_invalid",
                **self._event_fields(message="ignoring a post-handshake %r message" % message_type))
            return
        request_id = message.get("requestId")
        rejected = self.put((message, send, request_id))
        if rejected is not None:
            self._send_queue_rejection(rejected, send, message, request_id)

    def _accept_handshake_error(self, message):
        detail = str(message.get("message") or message.get("code") or "unknown handshake error")
        fix = str(message.get("fix") or "")
        self.handshake_error = detail
        if self.on_handshake_error is not None:
            self.on_handshake_error(detail, fix)
        log_setup.log_event(
            "error", "handshake_rejected",
            **self._event_fields(code=message.get("code"), message=detail, fix=fix))
        print("DSH Blender Bridge: Gateway rejected the handshake settings: %s" % detail)
        if fix:
            print("DSH Blender Bridge: fix: %s" % fix)

    def _accept_settings_update(self, message):
        if self.settings is None:
            return
        try:
            accepted, changed = self.settings.note_update(
                message.get("epoch"), message.get("settings_rev"), message.get("settings"))
        except Exception as exc:
            log_setup.log_event(
                "error", "gateway_settings_update_failed",
                **self._event_fields(message=str(exc), traceback=log_setup.format_traceback(exc)))
            return
        if not accepted:
            log_setup.log_event(
                "warn", "gateway_settings_update_ignored",
                **self._event_fields(reason="duplicate_or_stale_revision"))
            return
        print("DSH Blender Bridge: settings_update queued for %s" % changed)

    def _send_queue_rejection(self, rejected, send, message, request_id):
        try:
            send(json.dumps(rejected, ensure_ascii=False))
        except Exception as exc:
            self._log_throttled(
                self._queue_reject_throttle, "error", "queue_reject_send_failed",
                requestId=request_id, command=message.get("type"),
                message=str(exc), errorType=type(exc).__name__,
                traceback=log_setup.format_traceback(exc))

    # -- main thread -------------------------------------------------------
    def tick(self, *, current_project=None, _pre_failed=False):
        """Run one main-thread tick; returns the next poll interval (0.05 s)."""
        from ..protocol.commands import drain_human_edits, restore_human_edits, tick_activity
        from ..protocol import ai_paused

        failed = bool(_pre_failed)
        try:
            if current_project is not None:
                current_project()
            tick_activity()
            if self.pause_state is not None:
                self.pause_state.update(bool(ai_paused()))
            self._report_pause_change(ai_paused)
            self._report_human_edits(drain_human_edits, restore_human_edits)
            if self.settings is not None:
                self.settings.flush_pending(None)
        except Exception as exc:
            failed = True
            self._report_tick_failure(exc)
        self._drain_queue()
        if not failed:
            self._report_tick_success()
        return 0.05

    def report_tick_failure(self, exc):
        return self._report_tick_failure(exc)

    def _report_tick_failure(self, exc):
        suppressed = self._tick_throttle.failure()
        self._last_tick_error = exc
        if suppressed is None:
            return False
        log_setup.log_event(
            "error", "dispatch_tick_failed",
            **self._event_fields(
                suppressed=suppressed, errorType=type(exc).__name__, message=str(exc),
                traceback=log_setup.format_traceback(exc)))
        return True

    def _report_tick_success(self):
        suppressed = self._tick_throttle.success()
        if suppressed is None:
            return False
        log_setup.log_event(
            "info", "dispatch_tick_recovered",
            **self._event_fields(suppressed=suppressed))
        return True

    def _drain_queue(self):
        while True:
            item = self.queue.get_nowait()
            if item is None:
                break
            command, send, request_id = item
            if command.get("type") == "presence_update":
                self._apply_presence(command.get("presence"))
                continue
            response = self._execute_command_item(command, request_id)
            if request_id is not None:
                response["requestId"] = request_id
            try:
                send(json.dumps(response, ensure_ascii=False))
            except Exception as exc:
                self._log_throttled(
                    self._response_send_throttle, "error", "response_send_failed",
                    requestId=request_id, command=command.get("type"),
                    message=str(exc), errorType=type(exc).__name__,
                    traceback=log_setup.format_traceback(exc))

    def _execute_command_item(self, command, request_id):
        try:
            return self.execute(command)
        except Exception as exc:
            traceback_text = log_setup.format_traceback(exc)
            log_setup.log_event(
                "error", "command_failed",
                **self._event_fields(
                    requestId=request_id, command=command.get("type"), stage="bpy",
                    errorCode="internal_error", errorType=type(exc).__name__,
                    message=str(exc), traceback=traceback_text))
            return failure(
                "internal_error", str(exc),
                stage="bpy",
                fix="retry the command; if it persists, check the Blender console",
                retryable=False,
                evidence={"traceback": traceback_text},
            )

    def _apply_presence(self, payload):
        """Apply the pushed rows on the main thread and refresh the drawing layer."""
        try:
            self.presence.update(payload)
            from .. import presence_draw
            presence_draw.set_presence(self.presence.snapshot() or {})
        except Exception as exc:
            self._log_throttled(
                self._presence_throttle, "error", "presence_sync_failed",
                message=str(exc), errorType=type(exc).__name__,
                traceback=log_setup.format_traceback(exc))

    def execute(self, command):
        """Execute one command through the single dispatch path."""
        from ..dispatch import execute as dispatch_execute
        return dispatch_execute(self.context, command)

    def _report_pause_change(self, ai_paused):
        """Tell the Gateway when the human toggles the N-panel pause."""
        paused = bool(ai_paused())
        if paused == self.reported_pause:
            return
        send = self._send_provider()
        if send is None:
            return
        try:
            send(json.dumps({
                "type": "event",
                "name": "pause",
                "paused": paused,
                "instanceId": self.instance_id,
            }, ensure_ascii=False))
        except Exception as exc:
            self._log_throttled(
                self._pause_throttle, "error", "pause_report_failed",
                message=str(exc), errorType=type(exc).__name__,
                traceback=log_setup.format_traceback(exc))
            return
        self.reported_pause = paused

    def _report_human_edits(self, drain_human_edits, restore_human_edits):
        """Tell the Gateway which objects/collections the human changed."""
        send = self._send_provider()
        if send is None:
            # Do not drain while disconnected: the write gate must not lose a
            # human edit just because there was no socket to carry it.
            return
        try:
            edits = drain_human_edits()
        except Exception as exc:
            self._log_throttled(
                self._human_edit_throttle, "error", "human_edit_sync_failed",
                message=str(exc), errorType=type(exc).__name__,
                traceback=log_setup.format_traceback(exc))
            return
        if not edits:
            return
        try:
            send(json.dumps({
                "type": "event",
                "name": "human_edit",
                "instanceId": self.instance_id,
                "objects": [e for e in edits if e.get("kind") == "object"],
                "collections": [e for e in edits if e.get("kind") == "collection"],
            }, ensure_ascii=False))
        except Exception as exc:
            restore_human_edits(edits)
            self._log_throttled(
                self._human_edit_throttle, "error", "human_edit_sync_failed",
                message=str(exc), errorType=type(exc).__name__,
                traceback=log_setup.format_traceback(exc), editCount=len(edits))
