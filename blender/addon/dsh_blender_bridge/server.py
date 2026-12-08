""" Assembly entry for the Blender add-on.

6.5 reduced this module to dependency construction, start/stop and the bpy
timer registration. The Gateway connection lifecycle lives in
``connection/gateway.py``; the queue, main-thread tick and dispatch live in
``session/dispatcher.py``; handlers are ``handler(ctx, **params)`` functions in
``commands/**``.
"""

import bpy
import os
import uuid

from .commands.context import CommandContext
from .connection.gateway import GatewayConnection
from .generated.commands import COMMAND_NAMES
from .session.dispatcher import SessionDispatcher
from .session.settings import SettingsChannel
from .state.pause import PauseState
from .state.presence import PresenceState
from .state.scene import SceneState
from .config import get_gateway_host, get_gateway_port, gateway_url
from .gateway_schema import ADDON_WS_PATH, ADDON_VERSION as ADDON_VERSION_TEXT
from .protocol import ADDON_PROTOCOL_VERSION
from .protocol.commands import start_runtime_handlers, stop_runtime_handlers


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
    """Assembly object: build the parts, wire them, register the main-thread timer."""

    def __init__(self, gateway_port=None, gateway_host=None):
        # Explicit values are for tests; production reads config (env -> add-on
        # preference -> generated default) every time the connection is (re)started.
        self._configured_gateway_port = gateway_port
        self._configured_gateway_host = gateway_host
        self.gateway_host = gateway_host or get_gateway_host()
        self.gateway_port = int(gateway_port) if gateway_port else get_gateway_port()
        self.running = False
        self._project = ""

        # Settings channel (protocol 13): the handshake carries the payload, the
        # connection thread applies `runtime` and answers `settings_ack`, and the
        # main-thread timer answers `engine`/`capture` with `settings_update_ack`.
        self.settings = SettingsChannel(lambda: self.connection.current_sender())
        self.presence_state = PresenceState()
        self.pause_state = PauseState()
        self.scene_state = SceneState()

        self.connection = GatewayConnection(
            host=self.gateway_host,
            port=self.gateway_port,
            instance_id=_INSTANCE_ID,
            session_kind=_session_kind(),
            version=ADDON_VERSION_TEXT,
            protocol=ADDON_PROTOCOL_VERSION,
            capabilities=COMMAND_NAMES,
            settings=self.settings,
            on_message=self._on_message,
            on_connected=self._on_connected,
            on_handshake_error=self._on_handshake_error,
            project_getter=lambda: self._project,
            path=ADDON_WS_PATH,
        )
        self.dispatcher = SessionDispatcher(
            context=CommandContext(
                settings=self.settings,
                pause=self.pause_state,
                scene=self.scene_state,
                presence=self.presence_state,
            ),
            send_provider=lambda: self.connection.current_sender(),
            presence=self.presence_state,
            settings=self.settings,
            instance_id=_INSTANCE_ID,
        )
        self.dispatcher.on_handshake_error = self._on_handshake_error

    # -- state forwarded from the connection -------------------------------
    @property
    def connected(self):
        return self.connection.connected

    @property
    def handshake_error(self):
        return self.connection.handshake_error

    @handshake_error.setter
    def handshake_error(self, value):
        self.connection.handshake_error = value

    def _on_message(self, text, send):
        self.dispatcher.accept(text, send)

    def _on_connected(self):
        # A new connection may belong to a restarted Gateway whose session
        # mirror is empty; force one pause snapshot on the next timer tick so a
        # pause toggled while we were offline is not left unreported.
        self.dispatcher.reported_pause = None

    def _on_handshake_error(self, detail, fix=""):
        self.connection.handshake_error = str(detail)
        print("DSH Blender Bridge: Gateway rejected the handshake: %s" % str(detail))
        if fix:
            print("DSH Blender Bridge: fix: %s" % str(fix))

    # -- lifecycle ---------------------------------------------------------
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
            self.connection.host = self.gateway_host
            self.connection.port = self.gateway_port
        self.running = True
        self.connection.handshake_error = ""
        self._project = self._current_project()
        self.dispatcher.reported_pause = False

        try:
            start_runtime_handlers()

            # start() is called from the operator, i.e. the main thread, so
            # this is the only safe place to touch bpy.app.timers.
            if not bpy.app.timers.is_registered(self._tick):
                bpy.app.timers.register(self._tick, persistent=True)

            self.connection.start()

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
        self.dispatcher.stop()

        # Closing the WebSocket first unblocks the connection thread parked in
        # recv_text(), so the stop join cannot wait for a network timeout.
        self.connection.stop()

        try:
            if bpy.app.timers.is_registered(self._tick):
                bpy.app.timers.unregister(self._tick)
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

    @staticmethod
    def _scene_snapshot():
        """Minimal scene snapshot for command handlers; never raises to the timer."""
        try:
            scene = bpy.context.scene
            return {
                "name": str(getattr(scene, "name", "")),
                "object_count": len(getattr(scene, "objects", []) or []),
                "frame_current": int(getattr(scene, "frame_current", 0)),
            }
        except Exception:
            return None

    def _tick(self):
        """Blender timer: publish the main-thread scene snapshot, then run one tick."""
        if not self.running:
            return None
        self._project = self._current_project()
        self.scene_state.update(self._scene_snapshot())
        return self.dispatcher.tick()

    # -- dispatch ----------------------------------------------------------
    def execute_command(self, command):
        """Execute one command through the single dispatch path."""
        return self.dispatcher.execute(command)
