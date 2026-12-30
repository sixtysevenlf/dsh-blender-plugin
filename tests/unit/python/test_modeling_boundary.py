# -*- coding: utf-8 -*-
"""Private modeling domain boundary: lazy package, generated capabilities, no bpy side effects."""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
MODELING_INIT = RUNTIME / "modeling" / "__init__.py"
REGISTRY_FILE = RUNTIME / "generated" / "registry.py"
PUBLIC_DOMAINS = ["kernel", "workflow", "geometry", "assembly", "render", "export", "animation"]


def _registry():
    spec = importlib.util.spec_from_file_location("modeling_boundary_registry", REGISTRY_FILE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_python(code):
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    assert lines, result.stdout
    return json.loads(lines[-1])


def test_modeling_package_init_is_lazy_and_has_no_bpy_side_effects():
    assert MODELING_INIT.is_file(), "missing private modeling package"
    # Source and AST checks live in tests/integration/python/test_python_layers.py.
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "import dsh_blender_runtime.modeling as modeling",
            "for banned in ('bpy', 'bmesh', 'numpy', 'dsh_rt_kernel'):",
            "    if banned in sys.modules:",
            "        raise SystemExit('unexpected import: ' + banned)",
            "print(json.dumps({'domain': modeling.PRIVATE_DOMAIN, 'names': list(modeling.declared_capability_names())}, ensure_ascii=False))",
        ]
    )
    payload = _run_python(code)
    registry = _registry()
    assert payload["domain"] == "modeling"
    assert payload["names"] == sorted(registry.MODELING_ACTIONS)
    assert len(payload["names"]) == 48
    additions = {
        "modeling_array_create",
        "modeling_bevel_bake",
        "modeling_boolean_cut",
        "modeling_cylinder_create",
        "modeling_effect_add",
        "modeling_effect_bake",
        "modeling_effect_enable",
        "modeling_effect_list",
        "modeling_effect_move",
        "modeling_effect_remove",
        "modeling_effect_set",
        "modeling_hole_cut",
        "modeling_join_world_space",
        "modeling_loft_create",
        "modeling_mesh_decimate",
        "modeling_mesh_repair",
        "modeling_mirror_create",
        "modeling_normals_recalc",
        "modeling_prism_create",
        "modeling_sculpt_displace",
        "modeling_sculpt_multires",
        "modeling_sculpt_remesh",
        "modeling_shade_auto",
        "modeling_shade_flat",
        "modeling_slots_cut",
        "modeling_stack_create",
    }
    assert additions.issubset(payload["names"])
    original = [op for op in payload["names"] if op not in additions and not op.startswith("modeling_gn_") and op != "modeling_evaluate"]
    assert len(original) == 10
    assert "modeling_box_create" in original


def test_declared_capabilities_read_generated_modeling_actions_at_call_time():
    assert MODELING_INIT.is_file(), "missing private modeling package"
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "import dsh_blender_runtime.modeling as modeling",
            "from dsh_blender_runtime.generated import registry",
            "expected = sorted(registry.MODELING_ACTIONS)",
            "before = modeling.declared_capabilities()",
            "before_names = list(modeling.declared_capability_names())",
            "before_owners = sorted({row['owner'] for row in before.values()})",
            "before_tiers = sorted({row['tier'] for row in before.values()})",
            "before_effects = {name: row['effect'] for name, row in before.items()}",
            "sentinel = {'modeling_sentinel': {'op': 'modeling_sentinel', 'owner': 'P', 'tier': 'blender-session', 'effect': 'read', 'roles': ['main'], 'summary': 'probe', 'errors': [], 'status': 'declaration-only'}}",
            "registry.MODELING_ACTIONS = sentinel",
            "after_names = list(modeling.declared_capability_names())",
            "after = modeling.declared_capabilities()",
            "print(json.dumps({'expected': expected, 'before_names': before_names, 'owners': before_owners, 'tiers': before_tiers, 'effects': before_effects, 'after_names': after_names, 'after_keys': sorted(after)}, ensure_ascii=False))",
        ]
    )
    payload = _run_python(code)
    registry = _registry()
    assert payload["expected"] == sorted(registry.MODELING_ACTIONS)
    assert payload["before_names"] == payload["expected"]
    assert payload["owners"] == ["P"]
    assert payload["tiers"] == ["blender-session"]
    assert payload["effects"] == {
        op: row["effect"] for op, row in registry.MODELING_ACTIONS.items()
    }
    assert payload["after_names"] == ["modeling_sentinel"]
    assert payload["after_keys"] == ["modeling_sentinel"]


def test_registry_keeps_public_domains_and_private_internal_domain():
    registry = _registry()
    assert registry.DOMAINS == PUBLIC_DOMAINS
    assert registry.INTERNAL_DOMAINS == ["modeling"]
    assert "modeling" not in registry.DOMAINS
    assert len(registry.MODULES) == 44
    assert len(set(registry.MODULES) - {"workflow.asset"}) == 43
    assert registry.MODULES["workflow.asset"] == {
        "domain": "workflow",
        "module": "asset",
        "file": "workflow/asset/__init__.py",
    }
    assert all(entry["domain"] in PUBLIC_DOMAINS for entry in registry.MODULES.values())
    assert all(entry["domain"] != "modeling" for entry in registry.MODULES.values())
    assert all(not address.startswith("modeling.") for address in registry.MODULES)
    assert sorted(registry.MODELING_ACTIONS) == [
        "modeling_array_create",
        "modeling_bevel_add",
        "modeling_bevel_bake",
        "modeling_bevel_set",
        "modeling_boolean_add",
        "modeling_boolean_cut",
        "modeling_box_create",
        "modeling_cylinder_create",
        "modeling_effect_add",
        "modeling_effect_bake",
        "modeling_effect_enable",
        "modeling_effect_list",
        "modeling_effect_move",
        "modeling_effect_remove",
        "modeling_effect_set",
        "modeling_evaluate",
        "modeling_gn_add",
        "modeling_gn_attach",
        "modeling_gn_catalog",
        "modeling_gn_connect",
        "modeling_gn_create",
        "modeling_gn_default",
        "modeling_gn_expose",
        "modeling_gn_inspect",
        "modeling_gn_property",
        "modeling_gn_sample",
        "modeling_gn_value",
        "modeling_hole_cut",
        "modeling_join_world_space",
        "modeling_loft_create",
        "modeling_mesh_decimate",
        "modeling_mesh_repair",
        "modeling_mirror_create",
        "modeling_modifier_bake",
        "modeling_modifier_enable",
        "modeling_modifier_list",
        "modeling_modifier_move",
        "modeling_modifier_remove",
        "modeling_normals_recalc",
        "modeling_observe",
        "modeling_prism_create",
        "modeling_sculpt_displace",
        "modeling_sculpt_multires",
        "modeling_sculpt_remesh",
        "modeling_shade_auto",
        "modeling_shade_flat",
        "modeling_slots_cut",
        "modeling_stack_create",
    ]
