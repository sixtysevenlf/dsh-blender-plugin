# -*- coding: utf-8 -*-
"""Contract: the add-on command registry is pure data and stable at 25/26."""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
ADDON_ROOT = ROOT / "blender" / "addon" / "dsh_blender_bridge"

EXPECTED_COMMANDS = {
    "get_scene_info",
    "get_world_state_snapshot",
    "get_addon_info",
    "get_object_info",
    "get_viewport_screenshot",
    "execute_code",
    "describe_node_type",
    "bpy_api_lookup",
    "get_activity_state",
    "get_selection",
    "send_selection_to_dsh",
    "get_collections",
    "send_collection_to_dsh",
    "get_polyhaven_status",
    "get_hyper3d_status",
    "get_sketchfab_status",
    "get_polypizza_status",
    "get_hunyuan3d_status",
    "get_polyhaven_categories",
    "search_polyhaven_assets",
    "poll_rodin_job_status",
    "search_sketchfab_models",
    "get_sketchfab_model_preview",
    "search_polypizza_models",
    "poll_hunyuan_job_status",
}
EXPECTED_WIRE = EXPECTED_COMMANDS | {"ping"}


def test_command_registry_counts_names_and_handlers():
    sys.path.insert(0, str(ROOT))
    try:
        import bpy_stub
        bpy_stub.install()
        from blender.addon.dsh_blender_bridge.generated import commands as registry

        assert registry.REGISTERED_COMMAND_COUNT == 25
        assert registry.WIRE_COMMAND_COUNT == 26
        assert set(registry.COMMAND_NAMES) == EXPECTED_COMMANDS
        assert {spec.name for spec in registry.WIRE_COMMANDS} == EXPECTED_WIRE

        handlers = [spec.handler for spec in registry.REGISTERED_COMMANDS]
        assert all(isinstance(handler, str) and handler for handler in handlers)
        assert len(handlers) == len(set(handlers))

        gateway = json.loads(
            (ROOT / "contracts" / "source" / "protocol.json").read_text(encoding="utf-8")
        )
        assert gateway["addon"]["protocol"] == 13
    finally:
        sys.path.remove(str(ROOT))
