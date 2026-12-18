"""Unit checks for add-on shared-registry discovery, preferences and reconnect (addon discovery/shared registry)."""

from __future__ import annotations

import dataclasses
import importlib
import json
import os
from pathlib import Path
from types import SimpleNamespace

import bpy_stub

bpy = bpy_stub.install()

config = importlib.import_module("blender.addon.dsh_blender_bridge.config")
reconnect = importlib.import_module("blender.addon.dsh_blender_bridge.connection.reconnect")
gateway_connection = importlib.import_module("blender.addon.dsh_blender_bridge.connection.gateway")
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
operators = importlib.import_module("blender.addon.dsh_blender_bridge.ui.operators")
panel_module = importlib.import_module("blender.addon.dsh_blender_bridge.ui.panels.index")
preferences_module = importlib.import_module("blender.addon.dsh_blender_bridge.ui.preferences")

NOW = 1_800_000_000_000


def _write_record(
    shared_root: Path,
    host_id: str = "host-a",
    port: int = 31001,
    profile: str = "work",
    heartbeat_at: int = NOW,
    *,
    filename: str | None = None,
    **overrides,
):
    runtime = shared_root / "runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    record = {
        "schemaVersion": 1,
        "hostId": host_id,
        "profile": {"label": profile},
        "pid": 1234,
        "port": port,
        "address": "127.0.0.1",
        "startedAt": NOW - 5000,
        "heartbeatAt": heartbeat_at,
        "gatewayId": "gw-" + host_id,
    }
    record.update(overrides)
    name = filename or reconnect.endpoint_file_name(host_id)
    path = runtime / name
    path.write_text(json.dumps(record), encoding="utf-8")
    return path


def _prefs(**overrides):
    values = {
        "gateway_port": 0,
        "bound_host_id": "",
        "bound_port": 0,
        "auto_follow": False,
        "shared_home": "",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def _context_for(prefs):
    return SimpleNamespace(
        preferences=SimpleNamespace(
            addons={config.ADDON_MODULE: SimpleNamespace(preferences=prefs)},
        ),
        area=SimpleNamespace(tag_redraw=lambda: None),
    )


def test_shared_home_resolution_precedence(monkeypatch, tmp_path):
    default = reconnect.resolve_shared_home(env={}, homedir=str(tmp_path / "home"))
    assert default == (os.path.join(str(tmp_path / "home"), ".dsh", "dsh-blender"), "default")

    dsh_home = reconnect.resolve_shared_home(
        env={"DSH_HOME": str(tmp_path / "dsh")}, homedir=str(tmp_path / "home")
    )
    assert dsh_home == (os.path.join(str(tmp_path / "dsh"), "dsh-blender"), "dsh_home")

    preferred = reconnect.resolve_shared_home(
        env={},
        homedir=str(tmp_path / "home"),
        preference_shared_home=str(tmp_path / "pref-shared"),
    )
    assert preferred == (str(tmp_path / "pref-shared"), "preference")

    env_shared = reconnect.resolve_shared_home(
        env={"DSH_BLENDER_SHARED_HOME": str(tmp_path / "env-shared")},
        homedir=str(tmp_path / "home"),
        preference_shared_home=str(tmp_path / "pref-shared"),
    )
    assert env_shared == (str(tmp_path / "env-shared"), "env")


def test_valid_records_are_listed_and_damaged_records_ignored(tmp_path):
    shared = tmp_path / "shared"
    _write_record(shared, "host-b", 31002, "play")
    _write_record(shared, "host-a", 31001, "work")

    # Bad filename for a valid record.
    _write_record(shared, "host-c", 31003, filename="host-0000000000000000.json")
    # Extra unknown field.
    _write_record(shared, "host-d", 31004, extra=True)
    # Non-loopback address.
    _write_record(shared, "host-e", 31005, address="192.168.1.2")
    # Invalid port.
    _write_record(shared, "host-f", 0)
    # Expired TTL (20s + 1ms).
    _write_record(shared, "host-g", 31007, heartbeat_at=NOW - 20_001)
    # Corrupt JSON.
    runtime = shared / "runtime"
    runtime.mkdir(exist_ok=True)
    (runtime / reconnect.endpoint_file_name("host-h")).write_text("{bad", encoding="utf-8")
    # Non-ordinary file (directory) and oversized file.
    (runtime / reconnect.endpoint_file_name("host-i")).mkdir()
    (runtime / reconnect.endpoint_file_name("host-j")).write_bytes(b"x" * 4097)

    hosts = config.discover_hosts(shared_home=str(shared), now_ms=NOW)
    assert [item["hostId"] for item in hosts] == ["host-a", "host-b"]
    assert hosts[0]["port"] == 31001
    assert hosts[0]["profile"] == {"label": "work"}
    assert hosts[1]["port"] == 31002
    assert config.list_registered_hosts(shared_home=str(shared), now_ms=NOW) == hosts

    # The exact TTL boundary is still accepted.
    _write_record(shared, "host-exact", 31008, heartbeat_at=NOW - 20_000)
    assert "host-exact" in [
        item["hostId"] for item in config.discover_hosts(shared_home=str(shared), now_ms=NOW)
    ]


def test_env_shared_home_overrides_preference_and_pref_is_used_without_env(monkeypatch, tmp_path):
    pref_shared = tmp_path / "pref"
    env_shared = tmp_path / "env"
    _write_record(pref_shared, "host-pref", 31011)
    _write_record(env_shared, "host-env", 31012)
    prefs = _prefs(shared_home=str(pref_shared))
    monkeypatch.delenv("DSH_BLENDER_SHARED_HOME", raising=False)
    monkeypatch.delenv("DSH_HOME", raising=False)
    found = config.list_registered_hosts(prefs, now_ms=NOW)
    assert [item["hostId"] for item in found] == ["host-pref"]

    monkeypatch.setenv("DSH_BLENDER_SHARED_HOME", str(env_shared))
    found = config.list_registered_hosts(prefs, now_ms=NOW)
    assert [item["hostId"] for item in found] == ["host-env"]


def test_preference_snapshot_is_immutable_and_defaults_are_zero(monkeypatch, tmp_path):
    snapshot = config.preference_snapshot(SimpleNamespace())
    assert snapshot == reconnect.AddonPreferencesSnapshot(
        gateway_port=0, bound_host_id="", bound_port=0, auto_follow=False, shared_home=""
    )
    try:
        snapshot.gateway_port = 1
    except dataclasses.FrozenInstanceError:
        pass
    else:
        raise AssertionError("snapshot must be immutable")


def test_resolution_order_and_locking(monkeypatch):
    prefs = _prefs()
    monkeypatch.delenv("DSHBB_GATEWAY_PORT", raising=False)
    assert config.get_gateway_endpoint(prefs, env={}).source == "default"
    assert config.get_gateway_endpoint(prefs, env={}).port == config.GATEWAY_DEFAULT_PORT == 29877

    bound = _prefs(bound_host_id="host-a", bound_port=31001)
    endpoint = config.get_gateway_endpoint(bound, env={})
    assert (endpoint.port, endpoint.source, endpoint.locked) == (31001, "bound", False)
    assert endpoint.bound_host_id == "host-a"

    # Old non-zero gateway_port remains an explicit manual port.
    legacy = _prefs(gateway_port=39877)
    endpoint = config.get_gateway_endpoint(legacy, env={})
    assert (endpoint.port, endpoint.source, endpoint.locked) == (39877, "manual", True)

    manual = _prefs(gateway_port=40123, bound_host_id="host-a", bound_port=31001)
    assert config.get_gateway_endpoint(manual, env={}).port == 40123

    env = {"DSHBB_GATEWAY_PORT": "41234"}
    assert config.get_gateway_endpoint(manual, env=env).port == 41234
    assert config.get_gateway_endpoint(manual, env=env).locked is True
    # Invalid env is ignored and does not lock.
    invalid_env = config.get_gateway_endpoint(bound, env={"DSHBB_GATEWAY_PORT": "70000"})
    assert (invalid_env.port, invalid_env.source) == (31001, "bound")


def test_preference_updates_mutual_exclusion_and_dataclass_immutability():
    prefs = _prefs()
    snapshot = config.preference_snapshot(prefs)
    try:
        snapshot.gateway_port = 1234
    except dataclasses.FrozenInstanceError:
        pass
    else:
        raise AssertionError("snapshot must be immutable")

    host = {"hostId": "host-a", "port": 31001}
    assert config.set_manual_gateway_port(prefs, 40111) is not None
    assert prefs.gateway_port == 40111
    assert config.select_gateway_host(prefs, _valid_host("host-a", 31001)) is not None
    assert prefs.gateway_port == 0
    assert prefs.bound_host_id == "host-a" and prefs.bound_port == 31001

    assert config.set_manual_gateway_port(prefs, 40222) is not None
    assert prefs.gateway_port == 40222
    assert prefs.bound_host_id == "" and prefs.bound_port == 0

    assert config.set_manual_gateway_port(prefs, 0) is not None
    assert prefs.gateway_port == 0
    assert config.set_manual_gateway_port(prefs, -1) is None
    assert config.set_manual_gateway_port(prefs, 70000) is None
    assert config.select_gateway_host(prefs, {"hostId": "bad", "port": 1}) is None

    # Direct UI-style callback keeps the two fields mutually exclusive.
    prefs.bound_host_id = "host-a"
    prefs.bound_port = 31001
    prefs.gateway_port = 40111
    config.on_gateway_port_property_update(prefs)
    assert prefs.bound_host_id == "" and prefs.bound_port == 0
    prefs.bound_host_id = "host-a"
    config.on_bound_host_property_update(prefs)
    assert prefs.gateway_port == 0

    assert config.set_gateway_auto_follow(prefs, True).auto_follow is True
    assert config.set_shared_home(prefs, "/tmp/shared").shared_home == "/tmp/shared"


def _valid_host(host_id, port, **overrides):
    record = {
        "schemaVersion": 1,
        "hostId": host_id,
        "profile": {"label": "work"},
        "pid": 1234,
        "port": port,
        "address": "127.0.0.1",
        "startedAt": NOW - 5000,
        "heartbeatAt": NOW,
    }
    record.update(overrides)
    return record


def test_detect_port_change_and_follow_decisions():
    old = reconnect.AddonPreferencesSnapshot(bound_host_id="host-a", bound_port=31001)
    hosts = [_valid_host("host-a", 31002)]
    pending = reconnect.detect_port_change(old, hosts, env={})
    assert pending == {
        "hostId": "host-a",
        "oldPort": 31001,
        "newPort": 31002,
        "profileLabel": "work",
        "autoFollow": False,
    }
    assert reconnect.detect_port_change(
        dataclasses.replace(old, auto_follow=True), hosts, env={}
    )["autoFollow"] is True
    # Explicit env and manual port lock the endpoint.
    assert reconnect.detect_port_change(old, hosts, env={"DSHBB_GATEWAY_PORT": "40100"}) is None
    assert reconnect.detect_port_change(
        dataclasses.replace(old, gateway_port=40100), hosts, env={}
    ) is None
    # Unbound connections never prompt, and unchanged / missing hosts do nothing.
    assert reconnect.detect_port_change(_prefs(), hosts, env={}) is None
    assert reconnect.detect_port_change(old, [_valid_host("host-a", 31001)], env={}) is None
    assert reconnect.detect_port_change(old, [], env={}) is None

    updated, outcome = reconnect.plan_follow_decision(old, "host-a", 31002, True)
    assert updated.bound_port == 31002
    assert outcome == {
        "accepted": True, "changed": True, "reconnect": True,
        "hostId": "host-a", "port": 31002,
    }
    same, rejected = reconnect.plan_follow_decision(updated, "host-a", 31003, False)
    assert same == updated
    assert rejected["accepted"] is False and rejected["reconnect"] is False
    locked, refused = reconnect.plan_follow_decision(
        dataclasses.replace(old, gateway_port=40100), "host-a", 31002, True
    )
    assert locked.gateway_port == 40100 and refused["changed"] is False
    assert reconnect.plan_follow_decision(old, "host-other", 31002, True)[1]["changed"] is False

    prefs = _prefs(bound_host_id="host-a", bound_port=31001)
    applied = config.apply_follow_decision(prefs, "host-a", 31002, True)
    assert applied["accepted"] is True and applied["changed"] is True
    assert prefs.bound_port == 31002
    ignored = config.apply_follow_decision(prefs, "host-a", 31003, False)
    assert ignored["accepted"] is False
    assert prefs.bound_port == 31002


def test_connection_reads_only_snapshot_and_reports_bound_port_change(monkeypatch, tmp_path):
    shared = tmp_path / "shared"
    _write_record(shared, "host-a", 31002)
    monkeypatch.setenv("DSH_BLENDER_SHARED_HOME", str(shared))
    snapshot = reconnect.AddonPreferencesSnapshot(
        bound_host_id="host-a", bound_port=31001, auto_follow=False
    )
    seen = []
    connection = gateway_connection.GatewayConnection(
        host="127.0.0.1",
        port=31001,
        instance_id="i",
        session_kind="user-gui",
        version="2.1.1",
        protocol=13,
        capabilities=(),
        settings=SimpleNamespace(),
        on_message=lambda *_a: None,
        preferences=snapshot,
        on_port_change=seen.append,
    )
    connection._check_bound_port_change()
    assert len(seen) == 1
    assert seen[0]["oldPort"] == 31001 and seen[0]["newPort"] == 31002
    connection._check_bound_port_change()
    assert len(seen) == 1  # same pending change is not reported repeatedly
    new_snapshot = dataclasses.replace(snapshot, bound_port=31002)
    connection.update_preferences(new_snapshot)
    assert connection.preferences is new_snapshot

    connection.reconnect(31003)
    assert connection.port == 31003
    assert connection._reconnect_event.is_set()


def test_server_snapshot_auto_follow_and_explicit_lock(monkeypatch):
    prefs = _prefs(bound_host_id="host-a", bound_port=31001)
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: prefs)
    server = server_module.DSHBlenderBridgeServer()
    assert server.preferences_snapshot.bound_host_id == "host-a"
    assert server.connection.preferences is server.preferences_snapshot

    calls = []
    server.connection.reconnect = lambda port=None: calls.append(port)
    server._on_port_change({
        "hostId": "host-a", "oldPort": 31001, "newPort": 31002,
        "profileLabel": "work", "autoFollow": False,
    })
    assert server.pending_port_change["newPort"] == 31002
    server.process_endpoint_events()
    assert server.pending_port_change is not None
    assert "等待确认" in server.reconnect_status
    assert calls == []

    # Confirm on the main thread through the operator.
    context = _context_for(prefs)
    previous_server = getattr(bpy.types, "dshbb_server", None)
    bpy.types.dshbb_server = server
    try:
        result = operators.DSHBB_OT_ConfirmGatewayPortFollow().execute(context)
        assert result == {'FINISHED'}
    finally:
        if previous_server is None:
            del bpy.types.dshbb_server
        else:
            bpy.types.dshbb_server = previous_server
    assert prefs.bound_port == 31002
    assert calls[-1] == 31002
    assert server.pending_port_change is None
    assert "已确认跟随" in server.reconnect_status

    # Reject keeps the old preference port and clears the pending prompt.
    prefs.bound_port = 31001
    calls.clear()
    server._on_port_change({
        "hostId": "host-a", "oldPort": 31001, "newPort": 31002,
        "profileLabel": "work", "autoFollow": False,
    })
    rejected = server.resolve_port_change(False, context=context)
    assert rejected["ok"] is True
    assert prefs.bound_port == 31001
    assert server.pending_port_change is None
    assert "已拒绝跟随" in server.reconnect_status
    assert calls[-1] == 31001

    # auto_follow applies on the main-thread event processing.
    prefs.auto_follow = True
    calls.clear()
    server.refresh_preferences_snapshot(context)
    server._on_port_change({
        "hostId": "host-a", "oldPort": 31001, "newPort": 31002,
        "profileLabel": "work", "autoFollow": True,
    })
    server.process_endpoint_events(context)
    assert prefs.bound_port == 31002
    assert calls[-1] == 31002
    assert server.pending_port_change is None
    assert "已自动跟随" in server.reconnect_status

    # Explicit manual port overrides discovery; pending change is dropped.
    prefs.gateway_port = 40111
    prefs.auto_follow = True
    server.refresh_preferences_snapshot(context)
    server._on_port_change({
        "hostId": "host-a", "oldPort": 31002, "newPort": 31003,
        "profileLabel": "work", "autoFollow": True,
    })
    server.process_endpoint_events(context)
    assert "显式覆盖" in server.reconnect_status
    assert server.pending_port_change is None
    assert prefs.bound_port == 31002

    # Operator-driven sync updates connection snapshot/port and reconnects.
    prefs.gateway_port = 40111
    server.running = True
    calls.clear()
    endpoint = server.sync_preferences(context, reconnect=True)
    assert endpoint.port == 40111
    assert server.preferences_snapshot.gateway_port == 40111
    assert server.connection.preferences is server.preferences_snapshot
    assert calls[-1] == 40111

def test_server_clears_pending_port_change_when_registry_returns(monkeypatch, tmp_path):
    prefs = _prefs(bound_host_id="host-a", bound_port=31001)
    shared = tmp_path / "shared"
    _write_record(shared, "host-a", 31002)
    monkeypatch.setenv("DSH_BLENDER_SHARED_HOME", str(shared))
    monkeypatch.setattr(config, "get_dshbb_addon_preferences", lambda context=None: prefs)
    server = server_module.DSHBlenderBridgeServer()

    server.connection._check_bound_port_change()
    server.process_endpoint_events()
    assert server.pending_port_change is not None
    assert "等待确认" in server.reconnect_status

    _write_record(shared, "host-a", 31001)
    server.process_endpoint_events()
    assert server.pending_port_change is None
    assert "等待确认" not in server.reconnect_status
    assert "已清除" in server.reconnect_status
    assert prefs.bound_port == 31001


class _FakeLayout:
    def __init__(self):
        self.items = []
        self.children = []
        self.ops = []
        self.alert = False

    def box(self):
        child = _FakeLayout()
        self.children.append(child)
        return child

    def column(self, align=False):
        return self.box()

    def row(self, align=False):
        return self.box()

    def label(self, text="", icon=None):
        self.items.append(("label", text, icon))

    def prop(self, obj, name, text=None, **kwargs):
        self.items.append(("prop", name, text))

    def operator(self, idname, text="", icon=None):
        op = SimpleNamespace(idname=idname, text=text, host_id="", port=0)
        self.items.append(("operator", idname, text))
        self.ops.append(op)
        return op

    def walk(self):
        for item in self.items:
            yield item
        for op in self.ops:
            yield op
        for child in self.children:
            if isinstance(child, _FakeLayout):
                yield from child.walk()


def test_operators_select_host_manual_port_and_panel_lists_hosts(monkeypatch, tmp_path):
    shared = tmp_path / "shared"
    _write_record(shared, "host-a", 31001, "work", NOW)
    _write_record(shared, "host-b", 31002, "play", NOW)
    monkeypatch.setenv("DSH_BLENDER_SHARED_HOME", str(shared))
    prefs = _prefs(gateway_port=40100)
    context = _context_for(prefs)

    # Panel lists both hosts and offers bind operators plus manual/follow props.
    layout = _FakeLayout()
    panel = panel_module.DSHBB_PT_Panel()
    panel._draw_connection(layout, SimpleNamespace(dshbb_server_running=False), context)
    texts = [item[1] for item in layout.walk()
             if isinstance(item, tuple) and item[0] == "label"]
    assert any("Discovered hosts (2)" in str(text) for text in texts)
    prop_names = [item[1] for item in layout.walk()
                  if isinstance(item, tuple) and item[0] == "prop"]
    assert "gateway_port" in prop_names
    assert "auto_follow" in prop_names
    assert "shared_home" in prop_names
    select_ops = [item for item in layout.walk() if isinstance(item, SimpleNamespace)
                  and getattr(item, "idname", "") == "dshbb.select_gateway_host"]
    assert {op.host_id for op in select_ops} == {"host-a", "host-b"}
    assert {op.port for op in select_ops} == {31001, 31002}

    # Selecting host clears manual port and writes binding.
    op = operators.DSHBB_OT_SelectGatewayHost()
    op.host_id = "host-b"
    op.port = 31002
    assert op.execute(context) == {'FINISHED'}
    assert prefs.gateway_port == 0
    assert prefs.bound_host_id == "host-b" and prefs.bound_port == 31002

    # Manual port clears binding.
    manual = operators.DSHBB_OT_SetGatewayPort()
    manual.port = 40111
    assert manual.execute(context) == {'FINISHED'}
    assert prefs.gateway_port == 40111
    assert prefs.bound_host_id == "" and prefs.bound_port == 0

    # Unknown host is rejected without changing preferences.
    missing = operators.DSHBB_OT_SelectGatewayHost()
    missing.host_id = "host-missing"
    missing.port = 1
    assert missing.execute(context) == {'CANCELLED'}
    assert prefs.gateway_port == 40111

    # Pending change is shown with confirm/reject operators.
    prefs.bound_host_id = "host-b"
    prefs.bound_port = 31002
    prefs.gateway_port = 0
    fake_server = SimpleNamespace(
        pending_port_change={
            "hostId": "host-b", "oldPort": 31002, "newPort": 31003,
            "profileLabel": "play", "autoFollow": False,
        },
        reconnect_status="",
    )
    pending_layout = _FakeLayout()
    previous_server = getattr(bpy.types, "dshbb_server", None)
    bpy.types.dshbb_server = fake_server
    try:
        panel._draw_connection(pending_layout, SimpleNamespace(dshbb_server_running=True),
                               context)
    finally:
        if previous_server is None:
            try:
                del bpy.types.dshbb_server
            except AttributeError:
                pass
        else:
            bpy.types.dshbb_server = previous_server
    pending_items = list(pending_layout.walk())
    assert any("port changed: 31002 -> 31003" in str(item[1])
               for item in pending_items
               if isinstance(item, tuple) and item[0] == "label")
    op_ids = [item[1] for item in pending_items
              if isinstance(item, tuple) and item[0] == "operator"]
    assert "dshbb.confirm_gateway_port_follow" in op_ids
    assert "dshbb.reject_gateway_port_follow" in op_ids


def test_preferences_model_defaults_and_callbacks():
    annotations = preferences_module.DSHBB_AddonPreferences.__annotations__
    assert annotations["gateway_port"].kind == "IntProperty"
    assert annotations["gateway_port"].kwargs["default"] == 0
    assert annotations["gateway_port"].kwargs["min"] == 0
    assert annotations["gateway_port"].kwargs["max"] == 65535
    assert annotations["bound_host_id"].kwargs["default"] == ""
    assert annotations["bound_port"].kwargs["default"] == 0
    assert annotations["auto_follow"].kwargs["default"] is False
    assert annotations["shared_home"].kwargs["default"] == ""
    prefs = _prefs(gateway_port=40111, bound_host_id="host-a", bound_port=31001)
    annotations["gateway_port"].kwargs["update"](prefs, None)
    assert prefs.gateway_port == 40111
    assert prefs.bound_host_id == "" and prefs.bound_port == 0
    prefs.gateway_port = 0
    prefs.bound_host_id = "host-a"
    annotations["bound_host_id"].kwargs["update"](prefs, None)
    assert prefs.gateway_port == 0
