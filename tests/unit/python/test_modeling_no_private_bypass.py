# -*- coding: utf-8 -*-
"""8.8 first-party recipe cleanup: formal kernel dispatch, real trusted scope, no private auto-apply."""

import ast
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
RECIPE_DIR = RUNTIME / "modeling" / "recipes"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

LEGACY_AUTO_APPLY = {"apply_mods", "bevel", "boolean", "tube", "hole_cut", "slots_cut"}
SCOPE_SOURCES = (
    RECIPE_DIR,
    RUNTIME / "geometry" / "blockout",
    RUNTIME / "geometry" / "shapegen.py",
    RUNTIME / "workflow" / "plan.py",
    RUNTIME / "workflow" / "pipeline.py",
)
SESSION = "wf28-recipes-unit-session"
AGENT = "wf28-recipes-unit-agent"


def write_context(role="main", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }


def _sources():
    for entry in SCOPE_SOURCES:
        if entry.is_dir():
            for path in sorted(entry.rglob("*.py")):
                yield path, ast.parse(path.read_text(encoding="utf-8"))
        elif entry.is_file():
            yield entry, ast.parse(entry.read_text(encoding="utf-8"))


def _calls(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            yield node


def _attr_name(node):
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    return None


def test_recipes_import_without_bpy_and_declare_explicit_write_scope():
    assert RECIPE_DIR.is_dir(), "missing modeling/recipes package"
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import recipes",
            "print(json.dumps({'bpy': 'bpy' in sys.modules, 'recipes': sorted(recipes.RECIPES)}, ensure_ascii=False))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload["bpy"] is False, "recipes package must stay importable without Blender"
    assert set(payload["recipes"]) == {
        "modeling_recipe_blockout",
        "modeling_recipe_plan_build",
        "modeling_recipe_revolve",
    }


def test_recipe_descriptors_have_explicit_scope_persistence_and_legacy_evidence():
    from dsh_blender_runtime.modeling import recipes

    assert recipes.RECIPES
    for op, row in recipes.RECIPES.items():
        assert row["op"] == op
        assert row["legacy"], op
        assert row["summary"].strip(), op
        assert row["write_scope"], op
        assert all(isinstance(item, str) and item for item in row["write_scope"]), op
        assert row["persistence"], op
        assert isinstance(row["unsupported"], list), op
    assert "keep_live" in recipes.RECIPES["modeling_recipe_blockout"]["persistence"]
    assert "bake" in recipes.RECIPES["modeling_recipe_blockout"]["persistence"]
    assert recipes.RECIPES["modeling_recipe_revolve"]["persistence"] == ("bake",)
    assert recipes.RECIPES["modeling_recipe_plan_build"]["persistence"] == ("bake",)
    assert "sphere" in " ".join(recipes.RECIPES["modeling_recipe_plan_build"]["unsupported"])
    evidence = recipes.LEGACY_AUTO_APPLY_EVIDENCE
    for name in ("geometry.geo.bevel", "geometry.geo.boolean", "geometry.geo.tube",
                 "geometry.geo.hole_cut", "geometry.geo.slots_cut"):
        assert name in evidence, name
        assert evidence[name]["reason"].strip() and evidence[name]["callers"], name


def test_bound_recipe_call_validates_real_context_and_rejects_nesting():
    from dsh_blender_runtime.modeling import recipes, resources

    assert recipes.active_context() is None
    with recipes.bound_recipe_call(write_context()) as bound:
        assert bound["caller"] == {"id": AGENT, "role": "main"}
        assert recipes.active_context()["scope"] == {"id": SESSION, "kind": "exclusive"}
        with pytest.raises(resources.ModelingError) as nested:
            with recipes.bound_recipe_call(write_context()):
                pass
        assert nested.value.code == "scope_forbidden"
    assert recipes.active_context() is None

    bad_cases = [
        (None, "caller_identity_required"),
        ({"caller": {"id": AGENT, "role": "main"}}, "session_required"),
        (write_context(active=False), "session_not_ready"),
        (write_context(authorized=False), "scope_forbidden"),
        (write_context(scope={"id": "other", "kind": "exclusive"}), "scope_forbidden"),
        (write_context(scope={"id": SESSION, "kind": "resources"}), "scope_forbidden"),
        (dict(write_context(), extra=True), "scope_forbidden"),
        (dict(write_context(), checkpoint={"id": "cp"}), "scope_forbidden"),
    ]
    for context, code in bad_cases:
        with pytest.raises(resources.ModelingError) as error:
            with recipes.bound_recipe_call(context):
                pass
        assert error.value.code == code, (context, error.value.code)
    assert recipes.active_context() is None


def test_dispatch_fails_closed_without_trusted_scope_and_rejects_unknown_ops():
    from dsh_blender_runtime.modeling import recipes

    missing = recipes.dispatch("modeling_recipe_revolve", {"profile": [[0, 0], [10, 0], [10, 10]], "name": "x"}, None)
    assert missing["ok"] is False and missing["committed"] is False
    assert missing["failure"]["code"] == "caller_identity_required"
    assert missing["failure"]["scene_changed"] is False

    unknown = recipes.dispatch("modeling_recipe_missing", {}, write_context())
    assert unknown["ok"] is False and unknown["failure"]["code"] == "unsupported"
    assert unknown["failure"]["recovery"] == "rejected_before_write"

    untrusted = recipes.dispatch(
        "modeling_recipe_revolve",
        {"profile": [[0, 0], [10, 0], [10, 10]], "name": "x", "context": write_context()},
        write_context(),
    )
    assert untrusted["ok"] is False and untrusted["failure"]["code"] == "invalid_params"


def test_scope_sources_do_not_call_legacy_geo_auto_apply_or_private_helpers():
    forbidden_in_recipes = {"_add_bevel", "_mirror_object", "apply_mods"}
    for path, tree in _sources():
        if RECIPE_DIR in path.parents:
            for node in ast.walk(tree):
                name = _attr_name(node) if isinstance(node, (ast.Name, ast.Attribute)) else None
                assert name not in forbidden_in_recipes, (str(path), name, getattr(node, "lineno", 0))
                if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
                    assert not (node.value.id == "geo" and node.attr in LEGACY_AUTO_APPLY), (str(path), node.attr)
        for call in _calls(tree):
            name = _attr_name(call.func)
            if isinstance(call.func, ast.Attribute) and call.func.attr in LEGACY_AUTO_APPLY:
                owner = call.func.value
                if isinstance(owner, ast.Name) and owner.id in {"geo", "legacy_geo"}:
                    raise AssertionError("legacy geo auto-apply call in %s: %s" % (path, name))
            if isinstance(call.func, ast.Attribute) and call.func.attr == "modifier_apply":
                raise AssertionError("direct modifier_apply in %s" % path)
    # New recipe path must reuse the formal kernel dispatcher under trusted context.
    recipes_text = "\n".join(p.read_text(encoding="utf-8") for p in sorted(RECIPE_DIR.rglob("*.py")))
    assert "bound_call" in recipes_text and "actions" in recipes_text
    assert "validate_trusted_context" in recipes_text
    assert "modeling_effect_add" in recipes_text


def test_existing_recipe_entrypoints_delegate_to_formal_recipes_when_scope_is_bound():
    blockout = (RUNTIME / "geometry" / "blockout" / "ops.py").read_text(encoding="utf-8")
    shapegen = (RUNTIME / "geometry" / "shapegen.py").read_text(encoding="utf-8")
    plan = (RUNTIME / "workflow" / "plan.py").read_text(encoding="utf-8")
    assert "active_context" in blockout and "OP_BLOCKOUT" in blockout
    assert "active_context" in shapegen and "OP_REVOLVE" in shapegen
    assert "active_context" in plan and "OP_PLAN_BUILD" in plan


def test_pipeline_blocks_legacy_geo_auto_apply_only_inside_recipe_scope():
    from dsh_blender_runtime.workflow import pipeline

    for op in ("apply_mods", "bevel", "boolean", "tube", "hole_cut", "slots_cut"):
        assert pipeline.legacy_geo_step_blocked("geometry.geo", op) is True
        assert pipeline.legacy_geo_step_blocked("geo", op) is True
    assert pipeline.legacy_geo_step_blocked("geometry.geo", "bbox_all") is False
    assert pipeline.legacy_geo_step_blocked("workflow.plan", "p_build") is False
    source = (RUNTIME / "workflow" / "pipeline.py").read_text(encoding="utf-8")
    assert "legacy_geo_step_blocked" in source and "active_context" in source
