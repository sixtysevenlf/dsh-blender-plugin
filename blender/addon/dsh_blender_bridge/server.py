""" Assembly entry for the Blender add-on.

6.5 reduced this module to dependency construction, start/stop and the bpy
timer registration. The Gateway connection lifecycle lives in
``connection/gateway.py``; the queue, main-thread tick and dispatch live in
``session/dispatcher.py``; handlers are ``handler(ctx, **params)`` functions in
``commands/**``.
"""

import bpy
import os
import threading
import traceback
import uuid

from . import config as config_module
from .commands.context import CommandContext
from .connection.gateway import GatewayConnection
from .generated.commands import COMMAND_NAMES
from .session.dispatcher import SessionDispatcher
from .session.settings import SettingsChannel
from .state.pause import PauseState
from .state.presence import PresenceState
from .state.scene import SceneState
from .config import get_gateway_host, gateway_url
from .connection.reconnect import (
    list_registered_hosts,
    parse_env_gateway_port,
    resolve_shared_home,
)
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


def _target_id():
    """Orchestrator-supplied identity for correlating one desktop target."""
    value = (os.getenv("DSHBB_TARGET_ID") or "").strip()
    if not value or len(value) > 128:
        return ""
    if not value[0].isalnum():
        return ""
    if not all(character.isalnum() or character in "._:-" for character in value):
        return ""
    return value


class DSHBlenderBridgeServer:
    """Assembly object: build the parts, wire them, register the main-thread timer."""

    def __init__(self, gateway_port=None, gateway_host=None):
        # Explicit values are for tests; production reads config (env -> manual
        # preference -> bound host -> generated default) on start/reconnect.
        self._configured_gateway_port = gateway_port
        self._configured_gateway_host = gateway_host
        self._pref_lock = threading.Lock()
        self._pending_port_change = None
        self._reconnect_status = ""
        self.preferences_snapshot = config_module.preference_snapshot()
        remote = None
        if not gateway_port and not gateway_host:
            remote = config_module.remote_gateway_endpoint()
        self.gateway_host = gateway_host or (remote.host if remote else get_gateway_host())
        self.gateway_path = remote.path if remote else ADDON_WS_PATH
        self.gateway_scheme = remote.scheme if remote else "ws"
        self.gateway_cafile = config_module.get_gateway_cafile() if remote else ""
        self.gateway_certfile, self.gateway_keyfile = (
            config_module.get_gateway_client_identity() if remote else ("", "")
        )
        if gateway_port:
            self.gateway_port = int(gateway_port)
        elif remote is not None:
            self.gateway_port = remote.port
        else:
            self.gateway_port = config_module.get_gateway_endpoint(
                preferences=self.preferences_snapshot).port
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
            target_id=_target_id(),
            version=ADDON_VERSION_TEXT,
            protocol=ADDON_PROTOCOL_VERSION,
            capabilities=COMMAND_NAMES,
            settings=self.settings,
            on_message=self._on_message,
            on_connected=self._on_connected,
            on_handshake_error=self._on_handshake_error,
            project_getter=lambda: self._project,
            path=self.gateway_path,
            scheme=self.gateway_scheme,
            cafile=self.gateway_cafile,
            certfile=self.gateway_certfile,
            keyfile=self.gateway_keyfile,
            remote=remote is not None,
            preferences=self.preferences_snapshot,
            on_port_change=self._on_port_change,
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

    # -- addon discovery preference snapshots / bound host reconnect ---------------------
    @property
    def pending_port_change(self):
        with self._pref_lock:
            return dict(self._pending_port_change) if self._pending_port_change else None

    @property
    def reconnect_status(self):
        return self._reconnect_status

    def _on_port_change(self, pending):
        # Called on the connection thread: never touch bpy/preferences here.
        with self._pref_lock:
            if self._pending_port_change:
                old = self._pending_port_change
                if (old.get("hostId") == pending.get("hostId")
                        and old.get("newPort") == pending.get("newPort")):
                    return
            self._pending_port_change = dict(pending)

    def refresh_preferences_snapshot(self, context=None):
        """Read preferences on the main thread and publish a frozen snapshot."""
        preferences = config_module.get_dshbb_addon_preferences(context)
        snapshot = config_module.preference_snapshot(preferences)
        self.preferences_snapshot = snapshot
        if getattr(self, "connection", None) is not None:
            self.connection.update_preferences(snapshot)
        return snapshot

    def _apply_gateway_resolution(self, remote, endpoint):
        """Apply one resolved endpoint to the connection (main thread only)."""
        if remote is not None:
            self.gateway_host = remote.host
            self.gateway_port = int(remote.port)
            self.gateway_path = remote.path
            self.gateway_scheme = remote.scheme
            self.gateway_cafile = config_module.get_gateway_cafile()
            self.gateway_certfile, self.gateway_keyfile = config_module.get_gateway_client_identity()
        else:
            self.gateway_host = self._configured_gateway_host or get_gateway_host()
            self.gateway_port = int(self._configured_gateway_port or endpoint.port)
            self.gateway_path = ADDON_WS_PATH
            self.gateway_scheme = "ws"
            self.gateway_cafile = ""
            self.gateway_certfile = ""
            self.gateway_keyfile = ""
        self.connection.host = self.gateway_host
        self.connection.port = self.gateway_port
        self.connection.path = self.gateway_path
        self.connection.scheme = self.gateway_scheme
        self.connection.cafile = self.gateway_cafile
        self.connection.certfile = self.gateway_certfile
        self.connection.keyfile = self.gateway_keyfile
        self.connection.remote = remote is not None

    def process_endpoint_events(self, context=None):
        """Main-thread reconnect processing: auto-follow or surface a prompt."""
        preferences = config_module.get_dshbb_addon_preferences(context)
        snapshot = config_module.preference_snapshot(preferences)
        self.preferences_snapshot = snapshot
        self.connection.update_preferences(snapshot)
        if self.connection.remote:
            with self._pref_lock:
                self._pending_port_change = None
            return None
        with self._pref_lock:
            pending = dict(self._pending_port_change) if self._pending_port_change else None
        if pending is None:
            return None
        if (parse_env_gateway_port(os.environ) is not None
                or snapshot.gateway_port > 0
                or snapshot.bound_host_id != pending.get("hostId")):
            with self._pref_lock:
                self._pending_port_change = None
            self._reconnect_status = "绑定已变化或端口被显式覆盖，已忽略登记中的端口变化"
            return None
        if snapshot.bound_port == pending.get("newPort"):
            with self._pref_lock:
                self._pending_port_change = None
            return None
        shared_root, _source = resolve_shared_home(
            env=os.environ,
            preference_shared_home=snapshot.shared_home,
        )
        hosts = list_registered_hosts(shared_root)
        observed = next(
            (item for item in hosts if item.get("hostId") == pending.get("hostId")),
            None,
        )
        if observed is not None and observed.get("port") == snapshot.bound_port:
            with self._pref_lock:
                self._pending_port_change = None
            self._reconnect_status = (
                "绑定 host 的端口变化提示已清除：登记端口已回到当前绑定端口"
            )
            return None
        if snapshot.auto_follow:
            outcome = config_module.apply_follow_decision(
                preferences, pending.get("hostId"), pending.get("newPort"), True)
            self._refresh_after_follow(preferences, outcome, pending, auto=True)
            return outcome
        self._reconnect_status = (
            "检测到绑定 host %s 端口变化：%s -> %s，等待确认"
            % (pending.get("hostId"), pending.get("oldPort"), pending.get("newPort"))
        )
        return None

    def _refresh_after_follow(self, preferences, outcome, pending, auto=False):
        snapshot = config_module.preference_snapshot(preferences)
        self.preferences_snapshot = snapshot
        self.connection.update_preferences(snapshot)
        with self._pref_lock:
            current = self._pending_port_change
            if (current and current.get("hostId") == pending.get("hostId")
                    and current.get("newPort") == pending.get("newPort")):
                self._pending_port_change = None
        if outcome.get("accepted") and outcome.get("reconnect"):
            self.gateway_port = int(pending.get("newPort"))
            self.connection.reconnect(self.gateway_port)
            self._reconnect_status = (
                ("已自动跟随绑定 host 端口 %d" if auto else "已确认跟随绑定 host 端口 %d")
                % self.gateway_port
            )

    def resolve_port_change(self, accept, context=None):
        """Apply the user's confirm/reject decision for a bound-host port change."""
        preferences = config_module.get_dshbb_addon_preferences(context)
        self.refresh_preferences_snapshot(context)
        with self._pref_lock:
            pending = dict(self._pending_port_change) if self._pending_port_change else None
        if pending is None:
            return {"ok": False, "reason": "no_pending_port_change"}
        outcome = config_module.apply_follow_decision(
            preferences, pending.get("hostId"), pending.get("newPort"), bool(accept))
        if accept:
            self._refresh_after_follow(preferences, outcome, pending, auto=False)
        else:
            self.refresh_preferences_snapshot(context)
            with self._pref_lock:
                self._pending_port_change = None
            self._reconnect_status = (
                "已拒绝跟随绑定 host %s 的新端口 %s，保留端口 %d"
                % (pending.get("hostId"), pending.get("newPort"),
                   self.preferences_snapshot.bound_port)
            )
            self.gateway_port = config_module.get_gateway_endpoint(
                preferences=self.preferences_snapshot, env=os.environ).port
            self.connection.port = self.gateway_port
            self.connection.reconnect(self.gateway_port)
        result = dict(outcome)
        result["ok"] = True
        return result

    def sync_preferences(self, context=None, reconnect=False):
        """Reload the snapshot after a main-thread preference/operator change."""
        snapshot = config_module.preference_snapshot(
            config_module.get_dshbb_addon_preferences(context))
        self.preferences_snapshot = snapshot
        self.connection.update_preferences(snapshot)
        endpoint = config_module.get_gateway_endpoint(
            preferences=snapshot, env=os.environ)
        if reconnect:
            with self._pref_lock:
                self._pending_port_change = None
            if not self._configured_gateway_port:
                remote = config_module.remote_gateway_endpoint()
                self._apply_gateway_resolution(remote, endpoint)
            if self.running:
                self.connection.reconnect(self.gateway_port)
        return endpoint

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
            self.refresh_preferences_snapshot()
            remote = config_module.remote_gateway_endpoint()
            endpoint = config_module.get_gateway_endpoint(
                preferences=self.preferences_snapshot)
            self._apply_gateway_resolution(remote, endpoint)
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
        try:
            self.process_endpoint_events()
        except Exception:
            traceback.print_exc()
        self._project = self._current_project()
        self.scene_state.update(self._scene_snapshot())
        return self.dispatcher.tick()

    # -- dispatch ----------------------------------------------------------
    def execute_command(self, command):
        """Execute one command through the single dispatch path."""
        return self.dispatcher.execute(command)
