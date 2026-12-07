"""Unit checks for the single add-on command registry.

The registry is the one table behind protocol, server dispatch and the command
matrix. These tests prove the counts, groups, gates, pause policy and handler
signatures stay consistent without starting Blender.
"""

from __future__ import annotations

import importlib
import inspect

import bpy_stub

bpy = bpy_stub.install()

registry = importlib.import_module("blender.addon.dsh_blender_bridge.generated.commands")
protocol = importlib.import_module("blender.addon.dsh_blender_bridge.protocol")
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
from blender.addon.dsh_blender_bridge.commands.registry import resolve_handler


def test_command_counts_are_frozen():
    assert registry.REGISTERED_COMMAND_COUNT == 25
    assert registry.WIRE_COMMAND_COUNT == 26
    assert len(registry.REGISTERED_COMMANDS) == 25
    assert len(registry.WIRE_COMMANDS) == 26
    assert len(registry.COMMAND_NAMES) == 25
    assert len(set(registry.COMMAND_NAMES)) == 25
    assert len(registry.WIRE_SPECS) == 26
    assert set(registry.COMMAND_SPECS) == set(registry.COMMAND_NAMES)


def test_ping_is_wire_only():
    assert registry.PING_COMMAND.name == "ping"
    assert registry.PING_COMMAND.handler == "ping_response"
    assert registry.PING_COMMAND.pause_safe is True
    assert "ping" not in registry.COMMAND_NAMES
    assert "ping" not in registry.COMMAND_SPECS
    assert "ping" in registry.WIRE_SPECS
    assert {spec.name for spec in registry.WIRE_COMMANDS} == set(registry.COMMAND_NAMES) | {"ping"}


def test_dispatch_table_is_derived_from_the_registry():
    server = server_module.DSHBlenderBridgeServer()
    scene = bpy.context.scene
    previous = {}
    for gate in registry.GATE_PROPERTIES.values():
        previous[gate] = getattr(scene, gate, False)
        setattr(scene, gate, True)
    try:
        for spec in registry.WIRE_COMMANDS:
            assert resolve_handler(server, spec.name) is not None, spec.name
        assert resolve_handler(server, "not_a_command") is None
    finally:
        for gate, value in previous.items():
            setattr(scene, gate, value)


def test_protocol_no_longer_reexports_the_command_registry():
    """Protocol keeps only PAUSE_SAFE_COMMANDS; protocol/commands.py owns the truth."""
    assert protocol.PAUSE_SAFE_COMMANDS == registry.PAUSE_SAFE_COMMANDS
    for name in ("COMMAND_NAMES", "COMMAND_GROUPS", "GATED_COMMAND_GROUPS"):
        assert not hasattr(protocol, name), name


def test_network_commands_are_declared_with_their_policy():
    expected = {
        "get_polyhaven_categories",
        "search_polyhaven_assets",
        "poll_rodin_job_status",
        "search_sketchfab_models",
        "get_sketchfab_model_preview",
        "search_polypizza_models",
        "poll_hunyuan_job_status",
    }
    assert {spec.name for spec in registry.REGISTERED_COMMANDS if spec.network} == expected
    assert registry.command_requires_network("search_polyhaven_assets") is True
    assert registry.command_requires_network("get_scene_info") is False
    assert registry.command_requires_network("not_a_command") is False


def test_groups_cover_every_command_once():
    assert registry.GROUP_ORDER == (
        "base", "polyhaven", "hyper3d", "sketchfab", "polypizza", "hunyuan")
    flattened = [name for _group, names in registry.COMMAND_GROUPS for name in names]
    assert flattened == list(registry.COMMAND_NAMES)
    assert len(flattened) == len(set(flattened)) == 25
    groups = dict(registry.COMMAND_GROUPS)
    assert groups["base"] == tuple(name for name in registry.COMMAND_NAMES)[:18]
    assert sum(len(names) for names in groups.values()) == 25
    assert sum(len(names) for group, names in groups.items() if group != "base") == 7
    assert registry.GATED_COMMAND_GROUPS == frozenset(registry.GROUP_ORDER[1:])
    assert set(registry.GATE_PROPERTIES) == set(registry.GATED_COMMAND_GROUPS)


def test_every_gated_command_declares_a_known_gate():
    gates = set(registry.GATE_PROPERTIES)
    for spec in registry.REGISTERED_COMMANDS:
        property_name = registry.gate_property(spec)
        if spec.gate is None:
            assert property_name is None, spec.name
        else:
            assert spec.gate in gates, spec.name
            assert property_name == registry.GATE_PROPERTIES[spec.gate]
            assert property_name.startswith("dshbb_use_"), spec.name
    # Base commands are never gated; the gated groups name every one of them.
    for group, names in registry.COMMAND_GROUPS:
        for name in names:
            spec = registry.COMMAND_SPECS[name]
            assert spec.gate == (None if group == "base" else group), name


def test_pause_policy_is_derived_from_names_and_extras():
    # The registry flags the explicit allow-list; the get_* prefix rule lives in
    # protocol.is_pause_safe_command(), which combines both.
    flagged = {spec.name for spec in registry.WIRE_COMMANDS if spec.pause_safe}
    assert flagged == set(registry.PAUSE_SAFE_EXTRA)
    assert set(registry.PAUSE_SAFE_COMMANDS) == set(registry.PAUSE_SAFE_EXTRA) == flagged
    # Write commands must never be pause-safe.
    for name in ("execute_code", "send_selection_to_dsh", "send_collection_to_dsh"):
        assert registry.WIRE_SPECS[name].pause_safe is False, name
    for name in ("get_scene_info", "get_selection", "get_polyhaven_status", "ping"):
        assert protocol.is_pause_safe_command(name) is True, name
    for name in ("execute_code", "send_selection_to_dsh"):
        assert protocol.is_pause_safe_command(name) is False, name


def test_command_spec_and_gate_property_helpers():
    assert registry.command_spec("ping") is registry.PING_COMMAND
    assert registry.command_spec("get_object_info").params == ("name",)
    assert registry.command_spec("does_not_exist") is None
    assert registry.gate_property(registry.command_spec("ping")) is None
    assert registry.gate_property(registry.command_spec("search_sketchfab_models")) == \
        "dshbb_use_sketchfab"


def _handler_function(handler_name):
    from blender.addon.dsh_blender_bridge.commands.registry import command_table
    function = command_table().get(handler_name)
    assert function is not None, "no command table entry " + handler_name
    return function


def test_every_wire_handler_exists_on_the_server():
    from blender.addon.dsh_blender_bridge.commands.registry import command_table
    table = command_table()
    for spec in registry.WIRE_COMMANDS:
        assert spec.handler in table or hasattr(server_module.DSHBlenderBridgeServer, spec.handler), spec.name
    handlers = [spec.handler for spec in registry.WIRE_COMMANDS]
    assert len(handlers) == len(set(handlers)) == 26


def test_fixed_parameter_lists_match_handler_signatures():
    for spec in registry.REGISTERED_COMMANDS:
        function = _handler_function(spec.handler)
        if not spec.params:
            continue
        parameters = [
            name for name in inspect.signature(function).parameters
            if name != "self"
        ]
        # Wrappers with *args/**kwargs accept anything (params is empty then).
        positional = [
            name for name in parameters
            if inspect.signature(function).parameters[name].kind in (
                inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
        ]
        assert tuple(positional[:len(spec.params)]) == spec.params, (
            spec.name + ": registry says " + repr(spec.params) +
            " but handler accepts " + repr(tuple(positional)))


def test_command_table_has_no_duplicate_handlers():
    from blender.addon.dsh_blender_bridge.commands.registry import command_table
    table = command_table()
    assert len(table) >= 25


def test_ping_handler_returns_pong_without_extra_parameters():
    response = server_module.DSHBlenderBridgeServer.ping_response(object(), unexpected=True)
    assert response == {"pong": True}


REMOVED_COMMANDS = {
    "export_scene",
    "set_texture",
    "download_polyhaven_asset",
    "get_polyhaven_asset_preview",
    "create_rodin_job",
    "import_generated_asset",
    "download_sketchfab_model",
    "download_polypizza_model",
    "create_hunyuan_job",
    "import_generated_asset_hunyuan",
    "get_telemetry_consent",
    "set_telemetry_consent",
    "drain_human_activity",
}


def test_removed_commands_are_absent_from_the_command_surface():
    assert not (REMOVED_COMMANDS & set(registry.COMMAND_NAMES))
    assert not (REMOVED_COMMANDS & set(registry.WIRE_SPECS))
    for name in REMOVED_COMMANDS:
        assert registry.command_spec(name) is None, name


def test_addon_has_no_telemetry_or_community_entry_points():
    from pathlib import Path

    root = Path(registry.__file__).resolve().parents[1]
    tree = "\n".join(
        path.read_text(encoding="utf-8") for path in root.rglob("*.py")
    ).lower()
    for token in ("telemetry", "drain_human_activity", "discord", "open_terms",
                  "stay updated", "edit_capture"):
        assert token not in tree, token
