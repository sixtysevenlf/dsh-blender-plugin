"""Unit checks for add-on configuration, env fallbacks and auto-start control."""

from __future__ import annotations

import importlib
from types import SimpleNamespace

import bpy_stub

bpy = bpy_stub.install()

config = importlib.import_module("blender.addon.dsh_blender_bridge.config")
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")


def test_read_env_var_prefers_new_name_then_legacy(monkeypatch):
    monkeypatch.setenv("DSHBB_HYPER3D_API_KEY", "new-value")
    monkeypatch.setenv("BLENDERMCP_HYPER3D_API_KEY", "old-value")
    assert config.read_env_var("DSHBB_HYPER3D_API_KEY") == "new-value"

    monkeypatch.delenv("DSHBB_HYPER3D_API_KEY")
    assert config.read_env_var("DSHBB_HYPER3D_API_KEY") == "old-value"

    monkeypatch.setenv("DSHBB_HYPER3D_API_KEY", "")
    assert config.read_env_var("DSHBB_HYPER3D_API_KEY") == "old-value"

    monkeypatch.delenv("BLENDERMCP_HYPER3D_API_KEY")
    assert config.read_env_var("DSHBB_HYPER3D_API_KEY") is None
    assert config.read_env_var("DSHBB_NOT_MAPPED") is None
    assert set(config._LEGACY_ENV_VARS) == {
        "DSHBB_HYPER3D_API_KEY", "DSHBB_SKETCHFAB_API_KEY", "DSHBB_POLYPIZZA_API_KEY",
        "DSHBB_HUNYUAN3D_SECRET_ID", "DSHBB_HUNYUAN3D_SECRET_KEY", "DSHBB_HUNYUAN3D_API_URL",  # gitleaks:allow
    }


def test_backend_override_is_structural_removed_and_http_shares_gateway_port(monkeypatch):
    assert not hasattr(config, "DEFAULT_DSH_BACKEND")
    assert not hasattr(config, "dshbb_backend_url")
    assert not hasattr(bpy.context.scene, "dshbb_backend_url")

    monkeypatch.delenv("DSHBB_GATEWAY_PORT", raising=False)
    preferences = SimpleNamespace(gateway_port=0)
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: preferences)
    assert config.GATEWAY_DEFAULT_PORT == 29877
    assert config.get_gateway_port() == 29877
    assert callable(getattr(config, "gateway_http_url", None))
    assert config.gateway_http_url() == "http://127.0.0.1:%d" % config.get_gateway_port()

    preferences.gateway_port = 40123
    assert config.gateway_url() == "ws://127.0.0.1:40123/addon"
    assert config.gateway_http_url() == "http://127.0.0.1:40123"

    monkeypatch.setenv("DSHBB_GATEWAY_PORT", "41234")
    assert config.gateway_url() == "ws://127.0.0.1:41234/addon"
    assert config.gateway_http_url() == "http://127.0.0.1:41234"

    assert config.gateway_http_url(40456) == "http://127.0.0.1:40456"


def test_addon_preferences_are_read_from_the_module_entry():
    preferences = SimpleNamespace(gateway_port=39877)
    context = SimpleNamespace(
        preferences=SimpleNamespace(
            addons={config.ADDON_MODULE: SimpleNamespace(preferences=preferences)},
        ),
    )
    assert config.get_dshbb_addon_preferences(context) is preferences
    empty = SimpleNamespace(preferences=SimpleNamespace(addons={}))
    assert config.get_dshbb_addon_preferences(empty) is None
    assert config.get_dshbb_addon_preferences() is None


def test_gateway_port_prefers_env_then_preference_then_default(monkeypatch):
    monkeypatch.delenv("DSHBB_GATEWAY_PORT", raising=False)
    preferences = SimpleNamespace(gateway_port=40001)
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: preferences)
    assert config.get_gateway_port() == 40001

    monkeypatch.setenv("DSHBB_GATEWAY_PORT", "40100")
    assert config.get_gateway_port() == 40100

    monkeypatch.setenv("DSHBB_GATEWAY_PORT", "not-a-port")
    assert config.get_gateway_port() == 40001

    preferences.gateway_port = 0
    monkeypatch.setenv("DSHBB_GATEWAY_PORT", "70000")
    assert config.get_gateway_port() == config.GATEWAY_DEFAULT_PORT == 29877


def test_gateway_url_uses_the_resolved_port():
    assert config.get_gateway_host() == "127.0.0.1"
    assert config.gateway_url() == "ws://127.0.0.1:%d/addon" % config.get_gateway_port()
    assert config.gateway_url(41234) == "ws://127.0.0.1:41234/addon"


def test_manual_port_bound_host_and_env_precedence(monkeypatch):
    monkeypatch.delenv("DSHBB_GATEWAY_PORT", raising=False)
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: None)
    prefs = SimpleNamespace(
        gateway_port=0,
        bound_host_id="host-a",
        bound_port=31001,
        auto_follow=False,
        shared_home="",
    )
    assert config.get_gateway_port(preferences=prefs) == 31001
    # Old non-zero preference stays a locked manual port.
    prefs.gateway_port = 39877
    endpoint = config.get_gateway_endpoint(preferences=prefs, env={})
    assert (endpoint.port, endpoint.source, endpoint.locked) == (39877, "manual", True)
    # Env always wins, including over manual and bound values.
    monkeypatch.setenv("DSHBB_GATEWAY_PORT", "41234")
    assert config.get_gateway_port(preferences=prefs) == 41234
    assert config.get_gateway_endpoint(preferences=prefs).locked is True
    monkeypatch.delenv("DSHBB_GATEWAY_PORT")
    # Manual input clears binding; selecting a host clears the manual port.
    assert config.set_manual_gateway_port(prefs, 40111) is not None
    assert prefs.gateway_port == 40111
    assert prefs.bound_host_id == "" and prefs.bound_port == 0
    host = {
        "schemaVersion": 1,
        "hostId": "host-b",
        "profile": {"label": "work"},
        "pid": 1234,
        "port": 31002,
        "address": "127.0.0.1",
        "startedAt": 1_800_000_000_000,
        "heartbeatAt": 1_800_000_000_000,
    }
    assert config.select_gateway_host(prefs, host) is not None
    assert prefs.gateway_port == 0
    assert prefs.bound_host_id == "host-b" and prefs.bound_port == 31002


def test_auto_start_registers_one_persistent_timer_and_handler(monkeypatch):
    bpy.app.handlers.load_post[:] = []
    bpy.app.timers._registered.clear()
    try:
        config.register_auto_start()
        assert config._dshbb_load_post in bpy.app.handlers.load_post
        assert bpy.app.timers.is_registered(config._dshbb_ensure_server_running)
        assert len(bpy.app.timers._registered) == 1
        entry = bpy.app.timers._registered[config._dshbb_ensure_server_running]
        assert entry == {"first_interval": 0.5, "persistent": True}
        assert config._user_stopped_server is False

        config._dshbb_schedule_auto_start()
        assert len(bpy.app.timers._registered) == 1

        config.unregister_auto_start()
        assert bpy.app.handlers.load_post == []
        assert not bpy.app.timers.is_registered(config._dshbb_ensure_server_running)
    finally:
        bpy.app.handlers.load_post[:] = []
        bpy.app.timers._registered.clear()


def test_ensure_server_running_does_nothing_in_background(monkeypatch):
    monkeypatch.setattr(bpy.app, "background", True)
    assert config._dshbb_ensure_server_running() is None


def test_ensure_server_running_retries_without_a_scene(monkeypatch):
    monkeypatch.setattr(bpy.app, "background", False)
    previous = bpy.context.scene
    try:
        bpy.context.scene = None
        assert config._dshbb_ensure_server_running() == 0.5
    finally:
        bpy.context.scene = previous


def test_ensure_server_running_respects_the_auto_start_switch(monkeypatch):
    monkeypatch.setattr(bpy.app, "background", False)
    previous_auto = bpy.context.scene.dshbb_auto_start_server
    previous_stopped = config._user_stopped_server
    bpy.types.dshbb_server = SimpleNamespace(running=True)
    try:
        bpy.context.scene.dshbb_auto_start_server = False
        config._user_stopped_server = False
        assert config._dshbb_ensure_server_running() is None
        assert bpy.context.scene.dshbb_server_running is True

        bpy.context.scene.dshbb_server_running = False
        config._user_stopped_server = True
        bpy.context.scene.dshbb_auto_start_server = True
        assert config._dshbb_ensure_server_running() is None
        assert bpy.context.scene.dshbb_server_running is True
    finally:
        bpy.context.scene.dshbb_auto_start_server = previous_auto
        config._user_stopped_server = previous_stopped
        if hasattr(bpy.types, "dshbb_server"):
            del bpy.types.dshbb_server


def test_ensure_server_running_starts_a_gateway_connection(monkeypatch):
    monkeypatch.setattr(bpy.app, "background", False)
    previous_auto = bpy.context.scene.dshbb_auto_start_server
    previous_stopped = config._user_stopped_server
    started = {}

    class FakeServer:
        def __init__(self):
            self.running = False
            started["created"] = True

        def start(self):
            self.running = True
            started["started"] = True

    monkeypatch.setattr(server_module, "DSHBlenderBridgeServer", FakeServer)
    try:
        if hasattr(bpy.types, "dshbb_server"):
            del bpy.types.dshbb_server
        bpy.context.scene.dshbb_auto_start_server = True
        config._user_stopped_server = False
        assert config._dshbb_ensure_server_running() is None
        assert started == {"created": True, "started": True}
        assert isinstance(bpy.types.dshbb_server, FakeServer)
        assert bpy.context.scene.dshbb_server_running is True
    finally:
        bpy.context.scene.dshbb_auto_start_server = previous_auto
        config._user_stopped_server = previous_stopped
        if hasattr(bpy.types, "dshbb_server"):
            del bpy.types.dshbb_server


def test_stop_server_operator_sets_the_shared_auto_start_flag():
    ui_operators = importlib.import_module("blender.addon.dsh_blender_bridge.ui.operators")
    previous = config._user_stopped_server
    previous_flag = bpy.context.scene.dshbb_server_running
    try:
        config._user_stopped_server = False
        bpy.context.scene.dshbb_server_running = True
        ui_operators.DSHBB_OT_StopServer().execute(bpy.context)
        assert config._user_stopped_server is True
        assert bpy.context.scene.dshbb_server_running is False
    finally:
        config._user_stopped_server = previous
        bpy.context.scene.dshbb_server_running = previous_flag
