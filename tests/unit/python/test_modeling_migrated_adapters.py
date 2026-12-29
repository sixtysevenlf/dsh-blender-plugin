# -*- coding: utf-8 -*-
"""1.28 protected adapter entry and trusted provider wiring contract (no bpy)."""

import ast
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import protected_adapters  # noqa: E402
from dsh_blender_runtime.modeling.adapters import mesh_fix, sculpt  # noqa: E402

ACTIONS = (
    "modeling_mesh_repair",
    "modeling_mesh_decimate",
    "modeling_sculpt_remesh",
    "modeling_sculpt_multires",
    "modeling_sculpt_displace",
)


def ref(kind="object", revision=1):
    return resources.make_ref(resources.new_resource_id(), kind, revision, 0)


def trusted(role="main", caller_id="actor-main", session_id="session-1", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": active, "authorized": authorized},
        "scope": {"id": session_id, "kind": "exclusive"} if scope is None else scope,
    }


def valid_value(op, target):
    if op == "modeling_mesh_repair":
        return {"target": target, "persistence": "bake"}
    if op == "modeling_mesh_decimate":
        return {"target": target, "ratio": 0.5, "persistence": "bake"}
    if op == "modeling_sculpt_remesh":
        return {"target": target, "persistence": "bake"}
    if op == "modeling_sculpt_multires":
        return {"target": target, "levels": 2, "persistence": "keep_live"}
    return {
        "target": target,
        "persistence": "bake",
        "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}],
    }


def expect_failure(result, op, code, recovery="rejected_before_write", scene_changed=False):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["op"] == op, result
    assert result["persistence"] is None, result
    assert isinstance(result["targets"], list) and isinstance(result["affected"], list), result
    assert result["observations"] == [] and result["artifacts"] == [], result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == recovery, (recovery, result["failure"])
    assert result["failure"]["scene_changed"] == scene_changed, result["failure"]
    return result


class FakeProvider:
    def __init__(self):
        self.calls = []

    def mesh_repair(self, ob, params):
        self.calls.append(("mesh_repair", ob, dict(params)))
        raise AssertionError("provider callback must not run for rejected calls")

    def mesh_decimate(self, ob, params):
        self.calls.append(("mesh_decimate", ob, dict(params)))
        raise AssertionError("provider callback must not run for rejected calls")

    def sculpt_remesh(self, **kwargs):
        self.calls.append(("sculpt_remesh", kwargs))
        raise AssertionError("provider callback must not run for rejected calls")

    def sculpt_setup(self, **kwargs):
        self.calls.append(("sculpt_setup", kwargs))
        raise AssertionError("provider callback must not run for rejected calls")

    def sculpt_apply(self, **kwargs):
        self.calls.append(("sculpt_apply", kwargs))
        raise AssertionError("provider callback must not run for rejected calls")


@pytest.fixture(autouse=True)
def _clear_provider():
    protected_adapters.clear_providers()
    yield
    protected_adapters.clear_providers()


def test_protected_adapters_import_without_bpy_or_reverse_domain_imports():
    runtime = PACKAGE_ROOT / "dsh_blender_runtime"
    source = (runtime / "modeling" / "actions" / "protected_adapters.py").read_text(encoding="utf-8")
    domains = {"geometry", "assembly", "render", "export", "animation"}
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                parts = alias.name.split(".")
                assert parts[0] not in {"bpy", "bmesh", "numpy"}, alias.name
                if parts[0] == "dsh_blender_runtime" and len(parts) > 1:
                    assert parts[1] not in domains, alias.name
        elif isinstance(node, ast.ImportFrom):
            assert not node.level or node.level <= 3
            module = node.module or ""
            assert module.split(".")[0] not in domains, module
            assert "modeling_providers" not in module
            if node.level == 3:
                assert module == "kernel", module
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "import dsh_blender_runtime.modeling.actions.protected_adapters as protected_adapters",
            "banned = [name for name in ('bpy', 'bmesh', 'numpy', 'dsh_blender_runtime.geometry', 'dsh_blender_runtime.modeling_providers') if name in sys.modules]",
            "print(json.dumps({'banned': banned, 'actions': list(protected_adapters.ACTIONS)}))",
        ]
    )
    result = subprocess.run([sys.executable, "-c", code], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8")
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout.strip().splitlines()[-1])
    assert payload["banned"] == []
    assert payload["actions"] == list(ACTIONS)
    assert protected_adapters.ACTIONS == ACTIONS


def test_provider_install_is_fixed_closed_and_fails_without_provider(monkeypatch):
    target = ref()
    value = valid_value("modeling_mesh_decimate", target)
    monkeypatch.setattr(protected_adapters.kit, "api_optional", lambda address: None)
    missing = protected_adapters.execute("modeling_mesh_decimate", value, trusted())
    expect_failure(missing, "modeling_mesh_decimate", "unsupported")
    assert missing["targets"] == [target]
    with pytest.raises(ValueError):
        protected_adapters.install_providers(object())
    with pytest.raises(ValueError):
        protected_adapters.install_providers(None)
    provider = FakeProvider()
    protected_adapters.install_providers(provider)
    assert protected_adapters.provider_installed() is True
    protected_adapters.clear_providers()
    assert protected_adapters.provider_installed() is False


def test_untrusted_context_unknown_action_and_invalid_schema_reject_before_provider():
    target = ref()
    provider = FakeProvider()
    protected_adapters.install_providers(provider)
    bad_contexts = [
        (None, "caller_identity_required"),
        (trusted(role="guest"), "caller_identity_required"),
        ({"caller": {"id": "a", "role": "main"}, "scope": {"id": "session-1", "kind": "exclusive"}}, "session_required"),
        (trusted(active=False), "session_not_ready"),
        (trusted(authorized=False), "scope_forbidden"),
        (trusted(scope={"id": "session-1", "kind": "resources", "resources": [target["id"]]}), "scope_forbidden"),
        ({**trusted(), "extra": True}, "scope_forbidden"),
    ]
    for context, code in bad_contexts:
        result = protected_adapters.execute("modeling_mesh_decimate", valid_value("modeling_mesh_decimate", target), context)
        expect_failure(result, "modeling_mesh_decimate", code)
    unknown = protected_adapters.execute("modeling_unknown", {"target": target}, trusted())
    expect_failure(unknown, "modeling_unknown", "unsupported")
    injected = [
        {"target": target, "ratio": 0.5, "persistence": "bake", "algorithm": "model"},
        {"target": target, "ratio": 0.5, "persistence": "bake", "apply": "model"},
        {"target": target, "ratio": 0.5, "persistence": "bake", "provider": "model"},
        {"target": target, "ratio": 0.5, "persistence": "bake", "callback": "model"},
    ]
    for value in injected:
        result = protected_adapters.execute("modeling_mesh_decimate", value, trusted())
        expect_failure(result, "modeling_mesh_decimate", "invalid_params")
    assert provider.calls == []


def test_persistence_is_required_and_matches_each_action_contract():
    target = ref()
    cases = [
        ("modeling_mesh_repair", {"target": target}, "bake"),
        ("modeling_mesh_decimate", {"target": target, "ratio": 0.5}, "bake"),
        ("modeling_sculpt_remesh", {"target": target}, "bake"),
        ("modeling_sculpt_multires", {"target": target, "levels": 2}, "keep_live"),
        ("modeling_sculpt_displace", {"target": target, "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}]}, "bake"),
    ]
    protected_adapters.install_providers(FakeProvider())
    for op, base, expected in cases:
        missing = protected_adapters.execute(op, dict(base), trusted())
        expect_failure(missing, op, "invalid_params")
        wrong = "keep_live" if expected == "bake" else "bake"
        rejected = protected_adapters.execute(op, {**base, "persistence": wrong}, trusted())
        expect_failure(rejected, op, "invalid_params")
        accepted = valid_value(op, target)
        if op == "modeling_mesh_repair":
            params = mesh_fix.validate_args(op, accepted)
        elif op == "modeling_mesh_decimate":
            params = mesh_fix.validate_args(op, accepted)
        else:
            params = sculpt.validate_sculpt_args(op, accepted)
        assert params["persistence"] == expected, (op, params)
    remesh_default = sculpt.validate_sculpt_args("modeling_sculpt_remesh", {"target": target, "persistence": "bake"})
    assert remesh_default["voxel_size"] == "auto" and remesh_default["mode"] == "voxel"
    explicit = sculpt.validate_sculpt_args(
        "modeling_sculpt_remesh", {"target": target, "persistence": "bake", "voxel_size": 0.25}
    )
    assert explicit["voxel_size"] == 0.25
    for bad in (0.0, -0.1, float("nan"), float("inf"), True, "0.2"):
        with pytest.raises(resources.ModelingError) as caught:
            sculpt.validate_sculpt_args(
                "modeling_sculpt_remesh", {"target": target, "persistence": "bake", "voxel_size": bad}
            )
        assert caught.value.code == "invalid_params"


def test_execute_routes_all_five_actions_to_installed_provider(monkeypatch):
    target = ref()
    provider = FakeProvider()
    protected_adapters.install_providers(provider)
    seen = {}

    def fake_repair(args, context=None, *, apply=None, scene=None):
        seen["mesh_repair"] = (args, context, apply, scene)
        return {"ok": True, "committed": True, "complete": True, "op": "modeling_mesh_repair", "targets": [target],
                "affected": [target], "persistence": "bake", "observations": [], "artifacts": [], "failure": None}

    def fake_decimate(args, context=None, *, apply=None, scene=None):
        seen["mesh_decimate"] = (args, context, apply, scene)
        return {"ok": True, "committed": True, "complete": True, "op": "modeling_mesh_decimate", "targets": [target],
                "affected": [target], "persistence": "bake", "observations": [], "artifacts": [], "failure": None}

    def fake_sculpt(op, value, context, *, scene=None, algorithm=None):
        seen[op] = (value, context, algorithm, scene)
        persistence = sculpt.SCULPT_PERSISTENCE[op]
        return {"ok": True, "committed": True, "complete": True, "targets": [target], "affected": [target],
                "persistence": persistence, "observations": [], "artifacts": [], "failure": None}

    monkeypatch.setattr(protected_adapters.mesh_fix, "handle_repair", fake_repair)
    monkeypatch.setattr(protected_adapters.mesh_fix, "handle_decimate", fake_decimate)
    monkeypatch.setattr(protected_adapters.sculpt, "execute_write", fake_sculpt)
    scene = object()
    for op in ACTIONS:
        value = valid_value(op, target)
        result = protected_adapters.execute(op, value, trusted(), scene=scene)
        assert result["ok"] is True and result["committed"] is True and result["complete"] is True, result
        assert result["op"] == op and result["failure"] is None, result
        assert result["persistence"] == sculpt.SCULPT_PERSISTENCE.get(op, "bake"), result
    assert seen["mesh_repair"][0]["persistence"] == "bake"
    assert seen["mesh_repair"][2].__self__ is provider and seen["mesh_repair"][2].__name__ == "mesh_repair"
    assert seen["mesh_repair"][3] is scene
    assert seen["mesh_decimate"][2].__self__ is provider and seen["mesh_decimate"][2].__name__ == "mesh_decimate"
    assert seen["mesh_decimate"][3] is scene
    for op in ("modeling_sculpt_remesh", "modeling_sculpt_multires", "modeling_sculpt_displace"):
        assert seen[op][2] is provider and seen[op][3] is scene
    assert provider.calls == []


def test_result_normalization_keeps_unified_failure_and_never_claims_unknown_success(monkeypatch):
    target = ref()
    protected_adapters.install_providers(FakeProvider())
    monkeypatch.setattr(
        protected_adapters.mesh_fix,
        "handle_repair",
        lambda *args, **kwargs: {
            "ok": False, "failure": {"code": "bogus", "scene_changed": "nonsense", "recovery": "weird"}
        },
    )
    result = protected_adapters.execute(
        "modeling_mesh_repair", {"target": target, "persistence": "bake"}, trusted()
    )
    expect_failure(result, "modeling_mesh_repair", "unsupported")
    assert result["targets"] == [target]

    monkeypatch.setattr(protected_adapters.mesh_fix, "handle_repair", lambda *args, **kwargs: None)
    broken = protected_adapters.execute(
        "modeling_mesh_repair", {"target": target, "persistence": "bake"}, trusted()
    )
    expect_failure(broken, "modeling_mesh_repair", "modeling_recovery_required", "needs_recovery", "unknown")

    monkeypatch.setattr(
        protected_adapters.mesh_fix,
        "handle_repair",
        lambda *args, **kwargs: {
            "ok": True, "committed": True, "complete": True, "targets": [target], "affected": [target],
            "persistence": "keep_live", "observations": [], "artifacts": [], "failure": None,
        },
    )
    mismatch = protected_adapters.execute(
        "modeling_mesh_repair", {"target": target, "persistence": "bake"}, trusted()
    )
    expect_failure(mismatch, "modeling_mesh_repair", "modeling_recovery_required", "needs_recovery", "unknown")


def test_default_provider_auto_resolves_geometry_through_kernel_kit(monkeypatch):
    calls = []

    def api_optional(address):
        if address == "geometry.mesh_fix":
            return {
                "repair": lambda **kw: calls.append(("repair", kw)) or '{"ok": true, "objects": []}',
                "decimate": lambda **kw: calls.append(("decimate", kw)) or '{"ok": true, "objects": []}',
            }
        if address == "geometry.sculpt":
            return {
                "remesh": lambda **kw: calls.append(("remesh", kw)) or '{"ok": true, "objects": []}',
                "setup": lambda **kw: calls.append(("setup", kw)) or '{"ok": true, "objects": []}',
                "apply": lambda **kw: calls.append(("apply", kw)) or '{"ok": true, "results": []}',
            }
        return None

    monkeypatch.setattr(protected_adapters.kit, "api_optional", api_optional)
    provider = protected_adapters._default_provider()
    assert provider is not None and isinstance(provider, protected_adapters._GeometryProvider)
    assert provider.mesh_repair(type("Ob", (), {"name": "Obj"})(), {"actions": ["delete_loose"]})
    assert provider.mesh_decimate(type("Ob", (), {"name": "Obj"})(), {"mode": "COLLAPSE", "ratio": 0.5})
    assert provider.sculpt_remesh(object="Obj", mode="VOXEL", voxel_size="auto")
    assert provider.sculpt_setup(object="Obj", mode="MULTIRES", levels=2)
    assert provider.sculpt_apply(object="Obj", strokes=[], use_mask=True)
    assert calls == [
        ("repair", {"objects": ["Obj"], "actions": ["delete_loose"]}),
        ("decimate", {"objects": ["Obj"], "mode": "COLLAPSE", "ratio": 0.5}),
        ("remesh", {"object": "Obj", "mode": "VOXEL", "voxel_size": "auto"}),
        ("setup", {"object": "Obj", "mode": "MULTIRES", "levels": 2}),
        ("apply", {"object": "Obj", "strokes": [], "use_mask": True}),
    ]
    seen = {}

    def fake_repair(args, context=None, *, apply=None, scene=None):
        seen["apply"] = apply
        return {"ok": True, "committed": True, "complete": True, "op": "modeling_mesh_repair", "targets": [args["target"]],
                "affected": [args["target"]], "persistence": "bake", "observations": [], "artifacts": [], "failure": None}

    monkeypatch.setattr(protected_adapters.mesh_fix, "handle_repair", fake_repair)
    target = ref()
    result = protected_adapters.execute(
        "modeling_mesh_repair", {"target": target, "persistence": "bake"}, trusted()
    )
    assert result["ok"] is True, result
    assert isinstance(seen["apply"].__self__, protected_adapters._GeometryProvider)
    assert seen["apply"].__name__ == "mesh_repair"

    monkeypatch.setattr(protected_adapters.kit, "api_optional", lambda address: None)
    assert protected_adapters._default_provider() is None
    missing = protected_adapters.execute(
        "modeling_mesh_repair", {"target": target, "persistence": "bake"}, trusted()
    )
    expect_failure(missing, "modeling_mesh_repair", "unsupported")
