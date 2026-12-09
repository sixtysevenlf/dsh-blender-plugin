"""6.5: main-thread session dispatcher (queue, tick hooks and command execution).

The connection thread only parses frames and enqueues work; every bpy access,
the pause snapshot, human-edit drain, settings flush and command execution run
here, on Blender's main thread.
"""

from __future__ import annotations

import json
import traceback

from .queue import CommandQueue
from ..failure import failure
from ..state.presence import PresenceState

# Echoed back after a post-handshake reply; the Gateway owns the request timeout.
HANDSHAKE_MESSAGE_TYPES = frozenset({"handshake_ok", "handshake_error"})


class SessionDispatcher:
    """Per-server command queue and main-thread execution."""

    def __init__(self, *, context, send_provider=None, presence=None, settings=None,
                 instance_id="", capacity=None):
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
            if self.on_handshake_error is not None:
                self.on_handshake_error(detail, fix)
            print("DSH Blender Bridge: Gateway rejected the handshake settings: %s" % detail)
            if fix:
                print("DSH Blender Bridge: fix: %s" % fix)
            return
        if message_type == "presence_update":
            # Fire-and-forget: the wire shape is params.presence, no requestId
            # and no screenshot. The main thread applies it (drain below).
            params = message.get("params")
            payload = params.get("presence") if isinstance(params, dict) else None
            self.put(({"type": "presence_update", "presence": payload}, None, None))
            return
        if message_type == "settings_update":
            if self.settings is None:
                return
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
        rejected = self.put((message, send, request_id))
        if rejected is not None:
            try:
                send(json.dumps(rejected, ensure_ascii=False))
            except Exception as exc:
                print("DSH Blender Bridge: failed to send a queue rejection: %s" % str(exc))

    # -- main thread -------------------------------------------------------
    def tick(self, *, current_project=None):
        """Run one main-thread tick; returns the next poll interval (0.05 s)."""
        from ..protocol.commands import drain_human_edits, restore_human_edits, tick_activity
        from ..protocol import ai_paused

        try:
            if current_project is not None:
                current_project()
            tick_activity()
        except Exception:
            pass
        if self.pause_state is not None:
            self.pause_state.update(bool(ai_paused()))
        self._report_pause_change(ai_paused)
        self._report_human_edits(drain_human_edits, restore_human_edits)
        if self.settings is not None:
            self.settings.flush_pending(None)

        while True:
            item = self.queue.get_nowait()
            if item is None:
                break
            command, send, request_id = item
            if command.get("type") == "presence_update":
                self._apply_presence(command.get("presence"))
                continue

            try:
                response = self.execute(command)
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

    def _apply_presence(self, payload):
        """Apply the pushed rows on the main thread and refresh the drawing layer."""
        self.presence.update(payload)
        try:
            from .. import presence_draw
            presence_draw.set_presence(self.presence.snapshot() or {})
        except Exception:
            pass

    def execute(self, command):
        """Execute one command through the single dispatch path."""
        from ..dispatch import execute as dispatch_execute
        return dispatch_execute(self.context, command)

    def _report_pause_change(self, ai_paused):
        """Tell the Gateway when the human toggles the N-panel pause."""
        try:
            paused = bool(ai_paused())
        except Exception:
            return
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
            print("DSH Blender Bridge: failed to report the pause state: %s" % str(exc))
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
        except Exception:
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
            print("DSH Blender Bridge: failed to report human edits: %s" % str(exc))
