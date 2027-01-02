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


@pytest.mark.parametrize("name", [
    "vehicle_panels", "shape_panels", "vehicle_loft", "shape_loft", "vehicle_regions", "shape_regions",
    "vehicle_base", "human_base", "human_head", "asm_repair", "fix_clash", "surface_loft",
])
def test_modeling_recipe_inputs_cannot_supply_trust_or_run_without_scope(name):
    from dsh_blender_runtime.modeling.recipes import entry

    missing = entry.execute(name, {}, None)
    assert missing["failure"]["code"] == "caller_identity_required", missing
    denied = entry.execute(name, {"args": {"caller": "forged"}}, write_context())
    assert denied["failure"] == {"code": "invalid_params", "scene_changed": False,
                                 "recovery": "rejected_before_write"}


def test_pipeline_blocks_legacy_geo_auto_apply_only_inside_recipe_scope():
    from dsh_blender_runtime.workflow import pipeline

    for op in ("apply_mods", "bevel", "boolean", "tube", "hole_cut", "slots_cut"):
        assert pipeline.legacy_geo_step_blocked("geometry.geo", op) is True
        assert pipeline.legacy_geo_step_blocked("geo", op) is True
    assert pipeline.legacy_geo_step_blocked("geometry.geo", "bbox_all") is False
    assert pipeline.legacy_geo_step_blocked("workflow.plan", "p_build") is False


REF = {
    "id": "11111111-2222-4333-8444-555555555555",
    "kind": "object",
    "revision": 2,
    "generation": 0,
}
MESH_ID = "33333333-2222-4333-8444-555555555555"
OBS = {
    "target": REF,
    "view": "evaluated",
    "revisions": {REF["id"]: 2, MESH_ID: 1},
    "digest": "a" * 64,
    "coverage": "complete",
    "data": {"space": "world", "counts": {"vertices": 8, "faces": 6}, "bounds": None, "empty": False},
}
ART = {"id": "obs-" + REF["id"], "kind": "observation", "reference": "a" * 64}


def _success(op, persistence):
    return {
        "ok": True,
        "committed": True,
        "complete": True,
        "op": op,
        "targets": [],
        "affected": [dict(REF)],
        "persistence": persistence,
        "observations": [dict(OBS)],
        "artifacts": [dict(ART)],
        "failure": None,
        "domain": {"op": op},
    }


def _entry_raw(monkeypatch, raw):
    from dsh_blender_runtime.modeling.recipes import entry

    monkeypatch.setattr(entry, "_call_actual_api", lambda address, op, payload: raw)
    return entry


def _expect_conservative(receipt, recipe):
    assert receipt["ok"] is False, receipt
    assert receipt["op"] == recipe, receipt
    assert receipt["committed"] is False, receipt
    assert receipt["complete"] is False, receipt
    assert receipt["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": "unknown",
        "recovery": "needs_recovery",
    }, receipt


def test_entry_rejects_missing_ok_error_only_and_unproven_success(monkeypatch):
    cases = [
        ("blockout_base", {"name": "x"}, {}),
        ("blockout_base", {"name": "x"}, {"error": "boom"}),
        ("blockout_base", {"name": "x"}, {"ok": True}),
        ("shape_revolve", {"name": "x"}, {"ok": "true"}),
        ("shape_revolve", {"name": "x"}, {"ok": True, "error": "partial"}),
    ]
    for recipe, payload, raw in cases:
        entry = _entry_raw(monkeypatch, raw)
        receipt = entry.execute(recipe, payload, write_context())
        _expect_conservative(receipt, recipe)


def test_entry_rejects_cross_op_and_missing_write_evidence(monkeypatch):
    payload = {"name": "x"}
    cross = _success("modeling_recipe_blockout", "keep_live")
    _expect_conservative(
        _entry_raw(monkeypatch, cross).execute("shape_revolve", payload, write_context()),
        "shape_revolve",
    )
    no_evidence = _success("modeling_recipe_blockout", "keep_live")
    no_evidence.update({"affected": [], "observations": [], "artifacts": []})
    _expect_conservative(
        _entry_raw(monkeypatch, no_evidence).execute("blockout_base", payload, write_context()),
        "blockout_base",
    )
    for missing in ("committed", "complete", "persistence", "failure"):
        raw = _success("modeling_recipe_blockout", "keep_live")
        raw.pop(missing)
        _expect_conservative(
            _entry_raw(monkeypatch, raw).execute("blockout_base", payload, write_context()),
            "blockout_base",
        )
    not_committed = _success("modeling_recipe_blockout", "keep_live")
    not_committed["committed"] = False
    _expect_conservative(
        _entry_raw(monkeypatch, not_committed).execute("blockout_base", payload, write_context()),
        "blockout_base",
    )
    bad_failure = _success("modeling_recipe_blockout", "keep_live")
    bad_failure["failure"] = {"code": "unsupported", "scene_changed": False, "recovery": "rejected_before_write"}
    _expect_conservative(
        _entry_raw(monkeypatch, bad_failure).execute("blockout_base", payload, write_context()),
        "blockout_base",
    )


def test_entry_preserves_real_evidence_for_valid_write_preview_and_readonly(monkeypatch):
    base_raw = _success("modeling_recipe_blockout", "keep_live")
    base = _entry_raw(monkeypatch, base_raw).execute("blockout_base", {"name": "x"}, write_context())
    assert base["ok"] is True and base["op"] == "blockout_base"
    assert base["committed"] is True and base["complete"] is True
    assert base["persistence"] == "keep_live"
    assert base["affected"] == base_raw["affected"]
    assert base["observations"] == base_raw["observations"]
    assert base["artifacts"] == base_raw["artifacts"]

    revolve_raw = _success("modeling_recipe_revolve", "bake")
    revolve = _entry_raw(monkeypatch, revolve_raw).execute("shape_revolve", {"name": "x"}, write_context())
    assert revolve["ok"] is True and revolve["persistence"] == "bake"
    assert revolve["affected"] == revolve_raw["affected"]
    assert revolve["observations"] == revolve_raw["observations"]

    plan_raw = _success("modeling_recipe_plan_build", "bake")
    plan = _entry_raw(monkeypatch, plan_raw).execute("plan_build", {"dry_run": False}, write_context())
    assert plan["ok"] is True and plan["committed"] is True and plan["persistence"] == "bake"
    assert plan["affected"] == plan_raw["affected"]
    assert plan["observations"] == plan_raw["observations"]

    preview_raw = {"ok": True, "dry_run": True, "would_create": [], "skipped": [], "diagnostics": []}
    preview = _entry_raw(monkeypatch, preview_raw).execute("plan_build", {"dry_run": True}, write_context())
    assert preview["ok"] is True and preview["committed"] is False and preview["complete"] is True
    assert preview["persistence"] is None
    assert preview["affected"] == [] and preview["observations"] == [] and preview["artifacts"] == []

    batch_raw = {
        "ok": True, "op": "batch", "count": 1, "built": 1, "failed": [], "cleanup": False,
        "items": [_success("modeling_recipe_blockout", "keep_live")],
    }
    batch = _entry_raw(monkeypatch, batch_raw).execute(
        "blockout_batch", {"models": [], "cleanup": False}, write_context()
    )
    assert batch["ok"] is True and batch["committed"] is True and batch["persistence"] == "keep_live"
    assert batch["affected"] == batch_raw["items"][0]["affected"]
    assert batch["observations"] == batch_raw["items"][0]["observations"]
    assert batch["artifacts"] == batch_raw["items"][0]["artifacts"]

    pipe_preview_raw = {
        "ok": True, "verdict": "pass", "step_count": 1, "failed_steps": [], "artifacts": [],
        "steps": [{"i": 0, "api": "geometry.geo", "op": "bevel", "out": None, "ok": True, "dry_run": True}],
    }
    pipe_preview = _entry_raw(monkeypatch, pipe_preview_raw).execute(
        "pipe_run", {"steps": [{"api": "geometry.geo", "op": "bevel", "args": {}}], "dry_run": True}, write_context()
    )
    assert pipe_preview["ok"] is True and pipe_preview["committed"] is False and pipe_preview["complete"] is True
    assert pipe_preview["persistence"] is None
    assert pipe_preview["affected"] == [] and pipe_preview["observations"] == [] and pipe_preview["artifacts"] == []

    pipe_read_raw = {
        "ok": True, "verdict": "pass", "step_count": 1, "failed_steps": [], "artifacts": [],
        "steps": [{"i": 0, "api": "workflow.plan", "op": "status", "out": None, "ok": True, "ms": 0}],
    }
    pipe_read = _entry_raw(monkeypatch, pipe_read_raw).execute(
        "pipe_run", {"steps": [{"api": "workflow.plan", "op": "status", "args": {}}]}, write_context()
    )
    assert pipe_read["ok"] is True and pipe_read["committed"] is False and pipe_read["complete"] is True
    assert pipe_read["persistence"] is None
    assert pipe_read["affected"] == [] and pipe_read["observations"] == [] and pipe_read["artifacts"] == []


def test_entry_rejects_preview_write_and_readonly_commit_claims(monkeypatch):
    write_claim = _success("modeling_recipe_plan_build", "bake")
    _expect_conservative(
        _entry_raw(monkeypatch, write_claim).execute("plan_build", {"dry_run": True}, write_context()),
        "plan_build",
    )
    preview = {"ok": True, "dry_run": True, "would_create": [], "skipped": [], "diagnostics": []}
    _expect_conservative(
        _entry_raw(monkeypatch, preview).execute("plan_build", {"dry_run": False}, write_context()),
        "plan_build",
    )
    missing_dry = {"ok": True, "would_create": [], "skipped": [], "diagnostics": []}
    _expect_conservative(
        _entry_raw(monkeypatch, missing_dry).execute("plan_build", {"dry_run": True}, write_context()),
        "plan_build",
    )
    pipe_commit = {
        "ok": True, "committed": True, "verdict": "pass", "step_count": 1, "failed_steps": [],
        "affected": [dict(REF)], "observations": [dict(OBS)], "artifacts": [dict(ART)],
        "steps": [{"i": 0, "api": "geometry.geo", "op": "bevel", "ok": True, "dry_run": True}],
    }
    _expect_conservative(
        _entry_raw(monkeypatch, pipe_commit).execute("pipe_run", {"steps": [], "dry_run": True}, write_context()),
        "pipe_run",
    )
    pipe_write_step = {
        "ok": True, "verdict": "pass", "step_count": 1, "failed_steps": [], "artifacts": [],
        "steps": [{"i": 0, "api": "geometry.geo", "op": "bevel", "ok": True, "ms": 0}],
    }
    _expect_conservative(
        _entry_raw(monkeypatch, pipe_write_step).execute(
            "pipe_run",
            {"steps": [{"api": "workflow.plan", "op": "status", "args": {}}]},
            write_context(),
        ),
        "pipe_run",
    )
    batch_missing = {
        "ok": True, "op": "batch", "count": 1, "built": 1, "failed": [], "cleanup": False,
        "items": [{"ok": True, "op": "modeling_recipe_blockout", "committed": True, "complete": True,
                   "persistence": "keep_live", "affected": [], "observations": [], "artifacts": [], "failure": None}],
    }
    _expect_conservative(
        _entry_raw(monkeypatch, batch_missing).execute(
            "blockout_batch", {"models": [], "cleanup": False}, write_context()
        ),
        "blockout_batch",
    )


def test_entry_rejects_incomplete_or_inconsistent_failure_and_unstructured_errors(monkeypatch):
    payload = {"name": "x"}
    incomplete = {"ok": False, "failure": {"code": "scope_conflict"}}
    _expect_conservative(
        _entry_raw(monkeypatch, incomplete).execute("blockout_base", payload, write_context()),
        "blockout_base",
    )
    inconsistent = {
        "ok": False,
        "failure": {"code": "scope_conflict", "scene_changed": "unknown", "recovery": "rejected_before_write"},
    }
    _expect_conservative(
        _entry_raw(monkeypatch, inconsistent).execute("blockout_base", payload, write_context()),
        "blockout_base",
    )
    unknown_code = {
        "ok": False,
        "failure": {"code": "not_declared", "scene_changed": False, "recovery": "rejected_before_write"},
    }
    _expect_conservative(
        _entry_raw(monkeypatch, unknown_code).execute("blockout_base", payload, write_context()),
        "blockout_base",
    )
    for error in ("参数不匹配: bad args", "legacy geo auto-apply helper", "pipe_run cannot forward arbitrary module APIs"):
        unstructured = {"ok": False, "error": error}
        _expect_conservative(
            _entry_raw(monkeypatch, unstructured).execute("blockout_base", payload, write_context()),
            "blockout_base",
        )
    structured = {
        "ok": False,
        "committed": False,
        "complete": False,
        "op": "modeling_recipe_blockout",
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {"code": "scope_conflict", "scene_changed": False, "recovery": "rejected_before_write"},
    }
    failed = _entry_raw(monkeypatch, structured).execute("blockout_base", payload, write_context())
    assert failed["ok"] is False and failed["committed"] is False and failed["complete"] is False
    assert failed["op"] == "blockout_base"
    assert failed["failure"] == {
        "code": "scope_conflict",
        "scene_changed": False,
        "recovery": "rejected_before_write",
    }


def test_entry_rejects_unsupported_batch_cleanup_and_trust_fields_before_write(monkeypatch):
    from dsh_blender_runtime.modeling.recipes import entry

    calls = []
    monkeypatch.setattr(
        entry, "_call_actual_api", lambda address, op, payload: calls.append((address, op)) or {}
    )
    cases = [
        ("blockout_batch", {"models": [{"name": "x"}]}),
        ("blockout_batch", {"models": [], "cleanup": True}),
        ("blockout_batch", {"models": [], "cleanup": "false"}),
        ("blockout_base", {"name": "x", "owner": "agent"}),
        ("blockout_base", {"name": "x", "parts": [{"id": "p", "owner": "a"}]}),
        ("blockout_base", {"name": "x", "callback": "run"}),
        ("shape_revolve", {"profile": [[0, 0], [1, 0], [1, 1]], "name": "x", "agent": {"id": "a"}}),
        ("plan_build", {"dry_run": True, "meta": {"callback_url": "x"}}),
        ("pipe_run", {"steps": [{"api": "workflow.plan", "op": "status", "args": {"owner": "a"}}]}),
    ]
    for recipe, payload in cases:
        receipt = entry.execute(recipe, payload, write_context())
        assert receipt["ok"] is False and receipt["committed"] is False, receipt
        assert receipt["op"] == recipe, receipt
        assert receipt["failure"] == {
            "code": "invalid_params",
            "scene_changed": False,
            "recovery": "rejected_before_write",
        }, receipt
    assert calls == [], calls


def test_entry_rejects_batch_receipt_that_cleaned_results_or_omitted_cleanup(monkeypatch):
    valid_item = _success("modeling_recipe_blockout", "keep_live")
    for cleanup in (True, None):
        raw = {
            "ok": True, "op": "batch", "count": 1, "built": 1, "failed": [],
            "items": [valid_item],
        }
        if cleanup is not None:
            raw["cleanup"] = cleanup
        _expect_conservative(
            _entry_raw(monkeypatch, raw).execute(
                "blockout_batch", {"models": [], "cleanup": False}, write_context()
            ),
            "blockout_batch",
        )


def test_entry_defaults_plan_build_to_preview_and_requires_explicit_write(monkeypatch):
    preview_raw = {"ok": True, "dry_run": True, "would_create": [], "skipped": [], "diagnostics": []}
    preview = _entry_raw(monkeypatch, preview_raw).execute("plan_build", {}, write_context())
    assert preview["ok"] is True and preview["committed"] is False, preview
    assert preview["complete"] is True and preview["persistence"] is None, preview
    assert preview["affected"] == [] and preview["observations"] == [] and preview["artifacts"] == []
    write_raw = _success("modeling_recipe_plan_build", "bake")
    _expect_conservative(
        _entry_raw(monkeypatch, write_raw).execute("plan_build", {}, write_context()),
        "plan_build",
    )


def test_entry_rejects_blocked_pipe_steps_before_api_call(monkeypatch):
    from dsh_blender_runtime.modeling.recipes import entry

    calls = []
    monkeypatch.setattr(
        entry, "_call_actual_api", lambda address, op, payload: calls.append((address, op)) or {}
    )
    cases = [
        {"steps": [{"api": "geometry.geo", "op": "bevel", "args": {"ob": "x"}}]},
        {"steps": [{"api": "geometry.mesh_fix", "op": "repair", "args": {"object": "x"}}]},
        {
            "steps": [
                {"api": "workflow.plan", "op": "status", "args": {}},
                {"api": "geometry.geo", "op": "bevel", "args": {"ob": "x"}},
            ]
        },
        {
            "steps": [
                {"api": "workflow.plan", "op": "status", "args": {}},
                {"api": "geometry.mesh_fix", "op": "repair", "args": {"object": "x"}},
            ],
            "dry_run": False,
        },
    ]
    for payload in cases:
        receipt = entry.execute("pipe_run", payload, write_context())
        assert receipt["ok"] is False and receipt["committed"] is False, receipt
        assert receipt["op"] == "pipe_run", receipt
        assert receipt["failure"] == {
            "code": "unsupported",
            "scene_changed": False,
            "recovery": "rejected_before_write",
        }, receipt
    assert calls == [], calls
    preview_raw = {
        "ok": True, "verdict": "pass", "step_count": 1, "failed_steps": [], "artifacts": [],
        "steps": [{"i": 0, "api": "geometry.geo", "op": "bevel", "out": None, "ok": True,
                   "dry_run": True, "args_keys": []}],
    }
    preview_calls = []
    monkeypatch.setattr(
        entry,
        "_call_actual_api",
        lambda address, op, payload: preview_calls.append((address, op)) or preview_raw,
    )
    preview = entry.execute(
        "pipe_run",
        {"steps": [{"api": "geometry.geo", "op": "bevel", "args": {}}], "dry_run": True},
        write_context(),
    )
    assert preview["ok"] is True and preview["committed"] is False, preview
    assert preview["domain"]["steps"][0]["dry_run"] is True, preview["domain"]
    assert preview_calls == [("workflow.pipeline", "run")], preview_calls


def test_entry_keeps_allowed_pipe_input_bad_output_conservative(monkeypatch):
    payload = {"steps": [{"api": "workflow.plan", "op": "status", "args": {}}]}
    for error in (
        "pipe_run cannot forward arbitrary module APIs or legacy geo auto-apply helpers",
        "legacy geo auto-apply helper",
    ):
        _expect_conservative(
            _entry_raw(monkeypatch, {"ok": False, "error": error}).execute(
                "pipe_run", payload, write_context()
            ),
            "pipe_run",
        )


def test_entry_rejects_cross_tampered_evidence_and_artifact_digest(monkeypatch):
    payload = {"name": "x"}
    other = dict(REF)
    other["id"] = "22222222-2222-4333-8444-555555555555"
    cases = []
    bad_target = _success("modeling_recipe_blockout", "keep_live")
    bad_target["observations"][0]["target"] = other
    bad_target["observations"][0]["revisions"] = {other["id"]: other["revision"]}
    cases.append(bad_target)
    bad_reference = _success("modeling_recipe_blockout", "keep_live")
    bad_reference["artifacts"][0]["reference"] = "b" * 64
    cases.append(bad_reference)
    bad_artifact_id = _success("modeling_recipe_blockout", "keep_live")
    bad_artifact_id["artifacts"][0]["id"] = "obs-" + other["id"]
    cases.append(bad_artifact_id)
    bad_digest = _success("modeling_recipe_blockout", "keep_live")
    bad_digest["observations"][0]["digest"] = "b" * 64
    cases.append(bad_digest)
    extra_observation = _success("modeling_recipe_blockout", "keep_live")
    extra_observation["observations"].append(dict(extra_observation["observations"][0]))
    cases.append(extra_observation)
    for raw in cases:
        _expect_conservative(
            _entry_raw(monkeypatch, raw).execute("blockout_base", payload, write_context()),
            "blockout_base",
        )
