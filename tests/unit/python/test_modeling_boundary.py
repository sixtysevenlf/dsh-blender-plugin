# -*- coding: utf-8 -*-
"""Private modeling domain boundary: lazy package, generated capabilities, no bpy side effects."""
import ast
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
    source = MODELING_INIT.read_text(encoding="utf-8")
    tree = ast.parse(source)
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            raise AssertionError("modeling package must not import at module scope: %s" % ast.unparse(node))
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            continue
        used = {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}
        assert not (used & {"bpy", "bmesh", "numpy", "np"}), (node.lineno, used)
        for call in (n for n in ast.walk(node) if isinstance(n, ast.Call)):
            assert not isinstance(call.func, ast.Name) or call.func.id not in {"__import__", "import_module"}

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
    assert len(payload["names"]) == 9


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
    assert len(registry.MODULES) == 43
    assert all(entry["domain"] in PUBLIC_DOMAINS for entry in registry.MODULES.values())
    assert all(entry["domain"] != "modeling" for entry in registry.MODULES.values())
    assert all(not address.startswith("modeling.") for address in registry.MODULES)
    assert sorted(registry.MODELING_ACTIONS) == [
        "modeling_bevel_add",
        "modeling_bevel_set",
        "modeling_boolean_add",
        "modeling_modifier_bake",
        "modeling_modifier_enable",
        "modeling_modifier_list",
        "modeling_modifier_move",
        "modeling_modifier_remove",
        "modeling_observe",
    ]
