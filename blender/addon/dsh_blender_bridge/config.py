""" Configuration, environment variables, preferences and auto-start. """

import bpy
import requests
import os
from bpy.app.handlers import persistent

from .compat import ADDON_MODULE
from .gateway_schema import ADDON_WS_PATH, GATEWAY_DEFAULT_PORT
from .connection.reconnect import (
    AddonPreferencesSnapshot,
    GatewayEndpoint,
    list_registered_hosts as _list_registered_hosts_pure,
    plan_auto_follow,
    plan_follow_decision,
    plan_manual_port,
    plan_select_host,
    plan_shared_home,
    resolve_gateway_endpoint as _resolve_gateway_endpoint_pure,
    resolve_shared_home as _resolve_shared_home_pure,
)
from .connection.remote import (
    GATEWAY_CA_ENV,
    GATEWAY_CERT_ENV,
    GATEWAY_KEY_ENV,
    GATEWAY_URL_ENV,
    parse_remote_gateway_url,
)

# 兼容回退（旧环境变量名）：先读新名，取不到再读改名前的旧名。
# 旧名只出现在下面这张表里，用户已经设置的环境变量不会失效。
_LEGACY_ENV_VARS = {
    # These are environment variable names, not credentials.
    "DSHBB_HYPER3D_API_KEY": "BLENDERMCP_HYPER3D_API_KEY",  # gitleaks:allow
    "DSHBB_SKETCHFAB_API_KEY": "BLENDERMCP_SKETCHFAB_API_KEY",  # gitleaks:allow
    "DSHBB_POLYPIZZA_API_KEY": "BLENDERMCP_POLYPIZZA_API_KEY",  # gitleaks:allow
    "DSHBB_HUNYUAN3D_SECRET_ID": "BLENDERMCP_HUNYUAN3D_SECRET_ID",  # gitleaks:allow
    "DSHBB_HUNYUAN3D_SECRET_KEY": "BLENDERMCP_HUNYUAN3D_SECRET_KEY",  # gitleaks:allow
    "DSHBB_HUNYUAN3D_API_URL": "BLENDERMCP_HUNYUAN3D_API_URL",  # gitleaks:allow
}


def read_env_var(name):
    """读环境变量：新名优先，兼容回退到旧名（改名前的版本）。"""
    value = os.getenv(name)
    if value:
        return value
    legacy = _LEGACY_ENV_VARS.get(name)
    return os.getenv(legacy) if legacy else None


# ---------------------------------------------------------------- credentials
# 凭据单一所有者（4.5）：add-on preferences 是唯一的持久化位置，环境变量仍是
# 后备（DSHBB_* 新名优先，旧名 BLENDERMCP_* 兼容，见 read_env_var）。历史上每个
# 凭据还在 Scene 上镜像了一份（随 .blend 保存），server 与面板都要写"有 prefs 用
# prefs、否则用 scene"的分支，导致同一把 key 用哪个取决于当前打开的文件。现在
# Scene 副本已删除；免费试用按钮用进程内 override（reload 后失效），不覆盖用户
# 已保存的私钥。
_session_credentials = {}


def set_session_credential(name, value):
    """Set a session-only credential override (empty value clears it)."""
    if value:
        _session_credentials[name] = value
    else:
        _session_credentials.pop(name, None)


def clear_session_credentials():
    """Drop every session-only credential override (add-on reload / reset)."""
    _session_credentials.clear()


def get_credential(pref_attr, env_var):
    """Read one credential: session override -> add-on preferences -> env var."""
    override = _session_credentials.get(pref_attr)
    if override:
        return override
    prefs = get_dshbb_addon_preferences()
    if prefs:
        value = getattr(prefs, pref_attr, "")
        if value:
            return value
    return read_env_var(env_var) or ""


RODIN_FREE_TRIAL_KEY = "vibecoding"
# Public site link shown by the N-panel; kept here so UI code does not import
# the integration clients.
POLYHAVEN_SITE = "https://polyhaven.com"

# Add User-Agent as required by Poly Haven API
REQ_HEADERS = requests.utils.default_headers()
REQ_HEADERS.update({"User-Agent": "dsh-blender-bridge"})

# 3.1 network policy: asset integrations call external APIs. Blender exposes a
# global online-access switch; keep local scene/bridge commands usable when it
# is off, but refuse network commands with a structured policy error.
def online_access_enabled():
    try:
        return bool(bpy.app.online_access)
    except Exception:
        return True


def online_access_error():
    return {
        "status": "error",
        "code": "network_policy",
        "message": "Blender online access is disabled; this command needs network access.",
        "fix": "Enable Edit > Preferences > System > Network > Allow Online Access, then retry. "
               "Local scene and bridge commands keep working while it is off.",
    }


# Set when the user disconnects so opening another blend file does not restart
# the server behind their back. A manual connect or add-on reload clears it.
_user_stopped_server = False


# ------------------------------------------------------------- gateway
# 3.1: the add-on dials the DSH Gateway; it no longer listens on a port.
# Resolution order: env DSHBB_GATEWAY_PORT -> add-on preference -> default.
GATEWAY_HOST = "127.0.0.1"
GATEWAY_PATH = ADDON_WS_PATH


def remote_gateway_endpoint(env=None):
    """Return the explicit remote Gateway endpoint, if configured.

    In a container/orchestrated deployment the add-on cannot discover a local
    endpoint file. ``DSHBB_GATEWAY_URL`` supplies the complete WebSocket URL
    and takes precedence over local port/binding preferences.
    """
    env = os.environ if env is None else env
    raw = (env.get(GATEWAY_URL_ENV) or "").strip()
    if not raw:
        return None
    return parse_remote_gateway_url(raw, default_path=GATEWAY_PATH)


def get_gateway_cafile(env=None):
    """Optional CA bundle for a wss:// Gateway endpoint."""
    env = os.environ if env is None else env
    return str(env.get(GATEWAY_CA_ENV) or "").strip()


def get_gateway_client_identity(env=None):
    """Optional client certificate/key pair for mutual TLS."""
    env = os.environ if env is None else env
    certfile = str(env.get(GATEWAY_CERT_ENV) or "").strip()
    keyfile = str(env.get(GATEWAY_KEY_ENV) or "").strip()
    if bool(certfile) != bool(keyfile):
        raise ValueError("DSHBB_GATEWAY_CERT and DSHBB_GATEWAY_KEY must be set together")
    return certfile, keyfile


def get_gateway_host():
    """Gateway host, or the remote endpoint host when one is configured."""
    remote = remote_gateway_endpoint()
    return remote.host if remote is not None else GATEWAY_HOST


def get_gateway_port(preferences=None, context=None, env=None):
    """Resolve the Gateway port using the addon discovery single resolution table.

    DSHBB_GATEWAY_URL -> env DSHBB_GATEWAY_PORT -> manual gateway_port (>0) ->
    bound host port -> generated default. Explicit sources are locked.
    """
    remote = remote_gateway_endpoint(env)
    if remote is not None:
        return remote.port
    return get_gateway_endpoint(preferences, context=context, env=env).port


def gateway_url(port=None, env=None):
    """WebSocket URL the add-on dials (for logs and the N-panel)."""
    remote = remote_gateway_endpoint(env)
    if remote is not None:
        return remote.websocket_url
    return "ws://%s:%d%s" % (GATEWAY_HOST, int(port or get_gateway_port(env=env)), GATEWAY_PATH)


def gateway_http_url(port=None, env=None):
    """HTTP base URL for host HTTP endpoints; shares the Gateway resolver."""
    remote = remote_gateway_endpoint(env)
    if remote is not None:
        return remote.http_base_url
    return "http://%s:%d" % (GATEWAY_HOST, int(port or get_gateway_port(env=env)))


# ------------------------------------------------- addon discovery preferences / discovery
_pref_write_guard = False


def preference_snapshot(preferences=None, context=None):
    """Return an immutable snapshot of the add-on connection preferences."""
    if preferences is None:
        preferences = get_dshbb_addon_preferences(context)

    def _int(name):
        try:
            value = int(getattr(preferences, name, 0) or 0)
        except (TypeError, ValueError):
            value = 0
        return value if 0 <= value <= 65535 else 0

    def _str(name):
        value = getattr(preferences, name, "")
        return value if isinstance(value, str) else ""

    return AddonPreferencesSnapshot(
        gateway_port=_int("gateway_port"),
        bound_host_id=_str("bound_host_id"),
        bound_port=_int("bound_port"),
        auto_follow=bool(getattr(preferences, "auto_follow", False)),
        shared_home=_str("shared_home"),
    )


def apply_preference_update(preferences, snapshot):
    """Write one immutable snapshot back to Blender preferences (main thread only)."""
    global _pref_write_guard
    if preferences is None:
        return snapshot
    _pref_write_guard = True
    try:
        preferences.gateway_port = int(snapshot.gateway_port)
        preferences.bound_host_id = str(snapshot.bound_host_id)
        preferences.bound_port = int(snapshot.bound_port)
        preferences.auto_follow = bool(snapshot.auto_follow)
        preferences.shared_home = str(snapshot.shared_home)
    finally:
        _pref_write_guard = False
    return snapshot


def get_gateway_endpoint(preferences=None, context=None, env=None):
    remote = remote_gateway_endpoint(env)
    if remote is not None:
        return GatewayEndpoint(port=remote.port, source="remote", locked=True)
    snapshot = preference_snapshot(preferences, context=context)
    return _resolve_gateway_endpoint_pure(
        snapshot, env=os.environ if env is None else env, default_port=GATEWAY_DEFAULT_PORT)


def select_gateway_host(preferences, host):
    """Select a discovered host: store binding and clear the manual port."""
    snapshot = preference_snapshot(preferences)
    updated = plan_select_host(snapshot, host)
    if updated is None:
        return None
    apply_preference_update(preferences, updated)
    return updated


def set_manual_gateway_port(preferences, port):
    """Set a manual port (>0 clears host binding); validate 0..65535."""
    snapshot = preference_snapshot(preferences)
    updated = plan_manual_port(snapshot, port)
    if updated is None:
        return None
    apply_preference_update(preferences, updated)
    return updated


def set_gateway_auto_follow(preferences, enabled):
    snapshot = preference_snapshot(preferences)
    updated = plan_auto_follow(snapshot, enabled)
    apply_preference_update(preferences, updated)
    return updated


def set_shared_home(preferences, value):
    snapshot = preference_snapshot(preferences)
    updated = plan_shared_home(snapshot, value)
    apply_preference_update(preferences, updated)
    return updated


def apply_follow_decision(preferences, host_id, new_port, accept):
    """Apply or reject a bound-host port change on the Blender main thread."""
    snapshot = preference_snapshot(preferences)
    updated, outcome = plan_follow_decision(snapshot, host_id, new_port, accept)
    if outcome.get("changed"):
        apply_preference_update(preferences, updated)
    outcome = dict(outcome)
    outcome["snapshot"] = updated
    return outcome


def on_gateway_port_property_update(preferences):
    """Blender property callback: a positive manual port clears host binding."""
    global _pref_write_guard
    if _pref_write_guard or preferences is None:
        return
    try:
        port = int(getattr(preferences, "gateway_port", 0) or 0)
    except (TypeError, ValueError):
        port = 0
    if port > 0:
        _pref_write_guard = True
        try:
            preferences.bound_host_id = ""
            preferences.bound_port = 0
        finally:
            _pref_write_guard = False


def on_bound_host_property_update(preferences):
    """Blender property callback: selecting a host clears the manual port."""
    global _pref_write_guard
    if _pref_write_guard or preferences is None:
        return
    bound_id = getattr(preferences, "bound_host_id", "")
    if isinstance(bound_id, str) and bound_id.strip():
        _pref_write_guard = True
        try:
            preferences.gateway_port = 0
        finally:
            _pref_write_guard = False


def shared_home_root(preferences=None, context=None, env=None):
    snapshot = preference_snapshot(preferences, context=context)
    root, _source = _resolve_shared_home_pure(
        env=os.environ if env is None else env,
        preference_shared_home=snapshot.shared_home,
    )
    return root


def list_registered_hosts(
    preferences=None,
    context=None,
    env=None,
    now_ms=None,
    shared_home=None,
):
    """Read active shared registry host records (addon read-only discovery)."""
    if shared_home is None:
        shared_home = shared_home_root(preferences, context=context, env=env)
    return _list_registered_hosts_pure(shared_home, now_ms=now_ms)


discover_hosts = list_registered_hosts
resolve_shared_home = _resolve_shared_home_pure
resolve_gateway_endpoint = _resolve_gateway_endpoint_pure


def _dshbb_ensure_server_running():
    """Start the Gateway connection after Blender's UI and scene context exist.

    Returning a delay asks Blender's timer system to retry when a launch-time
    context race prevented the first attempt.
    """
    if bpy.app.background:
        return None

    scene = getattr(bpy.context, "scene", None)
    if scene is None:
        return 0.5

    server = getattr(bpy.types, "dshbb_server", None)
    if not scene.dshbb_auto_start_server or _user_stopped_server:
        scene.dshbb_server_running = bool(server is not None and server.running)
        return None

    if server is None:
        from .server import DSHBlenderBridgeServer

        server = DSHBlenderBridgeServer()
        bpy.types.dshbb_server = server  # pyright: ignore[reportAttributeAccessIssue]

    if not server.running:
        server.start()

    scene.dshbb_server_running = server.running

    return None if server.running else 1.0


def _dshbb_schedule_auto_start(delay=0.5):
    """Schedule one persistent startup callback if none is already pending."""
    if not bpy.app.timers.is_registered(_dshbb_ensure_server_running):
        bpy.app.timers.register(
            _dshbb_ensure_server_running,
            first_interval=delay,
            persistent=True,
        )


@persistent
def _dshbb_load_post(_unused):
    """Retry auto-start after Blender loads a startup file or another blend."""
    _dshbb_schedule_auto_start()


def register_auto_start():
    """Install the load handler and defer the initial startup attempt."""
    global _user_stopped_server
    _user_stopped_server = False
    if _dshbb_load_post not in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.append(_dshbb_load_post)
    _dshbb_schedule_auto_start()


def unregister_auto_start():
    """Remove callbacks owned by the add-on before it is disabled."""
    if _dshbb_load_post in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.remove(_dshbb_load_post)
    if bpy.app.timers.is_registered(_dshbb_ensure_server_running):
        bpy.app.timers.unregister(_dshbb_ensure_server_running)


def get_dshbb_addon_preferences(context=None):
    """Get add-on preferences object if available."""
    if context is None:
        context = bpy.context
    addon = context.preferences.addons.get(ADDON_MODULE)  # pyright: ignore[reportAttributeAccessIssue]
    return addon.preferences if addon else None


