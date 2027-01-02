# -*- coding: utf-8 -*-
"""8.6 sculpt/retopology adapters: closed schema, trusted plans, coordination and recovery (no bpy)."""

import ast
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as kernel_dispatch  # noqa: E402
from dsh_blender_runtime.modeling.actions import guarded_write  # noqa: E402
from dsh_blender_runtime.modeling.adapters import sculpt  # noqa: E402

TX_ID = "11111111-2222-4333-8444-555555555555"
DIGEST = "a" * 64
DIGEST_B = "b" * 64
ACTIONS = ("modeling_sculpt_remesh", "modeling_sculpt_multires", "modeling_sculpt_displace")


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def trusted_context(role="main", caller_id="actor-main", session_id="session-1", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": active, "authorized": authorized},
        "scope": {"id": session_id, "kind": "exclusive"} if scope is None else scope,
    }


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def expect_failure(code, result):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == "rejected_before_write", result["failure"]
    assert result["failure"]["scene_changed"] is False, result["failure"]
    return result


class FakeMesh:
    def __init__(self, *, verts=8, faces=6, users=1):
        self.vertices = [object()] * verts
        self.polygons = [object()] * faces
        self.users = users


class FakeModifier:
    def __init__(self, kind="MULTIRES", name="Multires", levels=2, persistent_uid=7):
        self.type = kind
        self.name = name
        self.levels = levels
        self.persistent_uid = persistent_uid


class FakeObject:
    def __init__(self, mesh=None, *, modifiers=None, kind="MESH", mode="OBJECT"):
        self.type = kind
        self.mode = mode
        self.data = mesh if mesh is not None else FakeMesh()
        self.modifiers = list(modifiers or [])


class FakeResolved:
    def __init__(self, ref_value, block, owner=None):
        self.ref = dict(ref_value)
        self.block = block
        self.owner = owner


class FakeAlgorithm:
    def __init__(self, json_result=None, error=None):
        self.calls = []
        self.error = error
        self.json_result = {"ok": True, "objects": [{"name": "Fake"}], "results": [{"object": "Fake", "strokes": []}]}
        if json_result is not None:
            self.json_result = json_result

    def _run(self, name, kwargs):
        self.calls.append((name, kwargs))
        if self.error is not None:
            raise self.error
        return json.dumps(self.json_result)

    def sculpt_remesh(self, **kwargs):
        return self._run("sculpt_remesh", kwargs)

    def sculpt_setup(self, **kwargs):
        return self._run("sculpt_setup", kwargs)

    def sculpt_apply(self, **kwargs):
        return self._run("sculpt_apply", kwargs)


class FakeTransaction:
    def __init__(self, post_resources, *, verify_result=None, compensate_result=None):
        self.post_resources = post_resources
        self.verify_result = verify_result or {
            "ok": True,
            "verified": True,
            "committed": True,
            "recovery": None,
            "conflicts": [],
            "refs": [],
            "released": True,
            "checkpoint_removed": True,
        }
        self.compensate_result = compensate_result or {
            "ok": False,
            "committed": False,
            "failure": {"code": "modeling_recovery_required", "scene_changed": False, "recovery": "compensated"},
            "recovery": "compensated",
            "compensated": True,
        }
        self.calls = []

    def record_post_write(self):
        self.calls.append("record_post_write")
        return {"resources": [dict(item) for item in (self.post_resources or [])]}

    def verify_commit(self, committed_refs, *, expected_digests=None, dependencies_by_id=None):
        self.calls.append(("verify_commit", committed_refs, expected_digests, dependencies_by_id))
        return self.verify_result

    def compensate(self, failure_code="modeling_recovery_required", *, details=None):
        self.calls.append(("compensate", failure_code, details))
        return self.compensate_result

    def release(self):
        self.calls.append("release")
        return {"ok": True, "released": True}


def post_entry(ref_value, *, post_ref=None, digest=DIGEST, post_digest=DIGEST, post_status="live"):
    return {
        "ref": dict(ref_value),
        "digest": digest,
        "post_status": post_status,
        "post_ref": dict(post_ref) if post_ref is not None else dict(ref_value),
        "post_digest": post_digest,
    }


def install_target(monkeypatch, *, obj=None, mesh=None, object_ref=None, mesh_ref=None, vector=None):
    object_ref = object_ref or ref("object")
    mesh_ref = mesh_ref or ref("mesh")
    mesh = mesh if mesh is not None else FakeMesh()
    obj = obj if obj is not None else FakeObject(mesh)
    blocks = {
        object_ref["id"]: FakeResolved(object_ref, obj),
        mesh_ref["id"]: FakeResolved(mesh_ref, mesh),
    }

    def resolve(value, *, scene=None, check_revision=True):
        validated = resources.validate_ref(value)
        found = blocks.get(validated["id"])
        if found is None:
            raise resources.ModelingError("modeling_resource_missing", "resource is missing")
        if check_revision and validated != found.ref:
            raise resources.ModelingError("modeling_revision_conflict", "resource revision differs")
        return found

    def current_ref(block, kind=None, *, scene=None, owner=None):
        if block is mesh:
            return dict(mesh_ref)
        raise resources.ModelingError("modeling_resource_missing", "data-block is not managed")

    deps = dict(vector) if vector is not None else {
        object_ref["id"]: {"kind": "object", "generation": 0, "revision": object_ref["revision"], "status": "live"},
        mesh_ref["id"]: {"kind": "mesh", "generation": 0, "revision": mesh_ref["revision"], "status": "live"},
    }
    monkeypatch.setattr(sculpt.resources, "resolve", resolve)
    monkeypatch.setattr(sculpt.resources, "current_ref", current_ref)
    monkeypatch.setattr(sculpt.dependencies, "dependency_vector", lambda value, *, scene=None: dict(deps))
    return object_ref, mesh_ref, obj, mesh


def test_sculpt_module_imports_without_bpy_or_reverse_app_domain_imports():
    source_path = ROOT / "blender" / "python" / "dsh_blender_runtime" / "modeling" / "adapters" / "sculpt.py"
    source = source_path.read_text(encoding="utf-8")
    tree = ast.parse(source)
    domains = {"geometry", "assembly", "render", "export", "animation"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                parts = alias.name.split(".")
                assert parts[0] != "geometry", alias.name
                if parts[0] == "dsh_blender_runtime":
                    assert parts[1] not in domains, alias.name
        elif isinstance(node, ast.ImportFrom):
            assert not node.level or node.level < 3, "modeling adapter must not import outside the modeling domain"
            module = node.module or ""
            assert module.split(".")[0] not in domains, module
    for node in tree.body:
        if isinstance(node, ast.Import):
            assert all(alias.name != "bpy" for alias in node.names), "module scope must not import bpy"
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "import dsh_blender_runtime.modeling.adapters.sculpt as sculpt",
            "banned = [name for name in ('bpy', 'bmesh', 'numpy', 'dsh_blender_runtime.geometry') if name in sys.modules]",
            "print(json.dumps({'banned': banned, 'actions': list(sculpt.SCULPT_ACTIONS), 'errors': list(sculpt.SCULPT_ERRORS)}))",
        ]
    )
    result = subprocess.run([sys.executable, "-c", code], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8")
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout.strip().splitlines()[-1])
    assert payload["banned"] == []
    assert payload["actions"] == list(ACTIONS)
    assert sculpt.SCULPT_READ_ACTIONS == ()
    assert sculpt.SCULPT_WRITE_ACTIONS == ACTIONS
    assert set(sculpt.SCULPT_ERRORS) >= {
        "invalid_params",
        "caller_identity_required",
        "session_required",
        "session_not_ready",
        "scope_forbidden",
        "modeling_resource_missing",
        "modeling_revision_conflict",
        "scope_conflict",
        "modeling_recovery_required",
        "unsupported",
    }
    from dsh_blender_runtime.generated import registry

    assert set(ACTIONS) <= set(registry.MODELING_ACTIONS)
    for op in ACTIONS:
        row = registry.MODELING_ACTIONS[op]
        assert row["effect"] == "write" and row["tier"] == "blender-session", row


def _check_valid_sculpt_args(obj):
    valid = [
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "mode": "voxel", "voxel_size": 0.2, "max_cells": 8000}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "mode": "voXel", "voxel_size": "auto"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "mode": "sharp", "octree_depth": 5}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "mode": "BLOCKS"}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "persistence": "keep_live", "levels": 2}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}]}),
        (
            sculpt.SCULPT_DISPLACE,
            {
                "target": obj, "persistence": "bake", "use_mask": False,
                "strokes": [
                    {
                        "brush": "crease", "points": [[0, 0, 0], [0.1, 0, 0.1]],
                        "radius": 0.2,
                        "strength": 0.8,
                        "falloff": "sharp",
                        "symmetry": ["x", "z"],
                        "invert": True,
                    }
                ],
            },
        ),
    ]
    for op, args in valid:
        params = sculpt.validate_sculpt_args(op, args)
        json.dumps(params, allow_nan=False)
        assert params["target"] == obj
    defaults = sculpt.validate_sculpt_args(sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake"})
    assert defaults["persistence"] == "bake"
    assert defaults["mode"] == "voxel" and defaults["voxel_size"] == "auto" and defaults["max_cells"] is None
    assert sculpt.validate_sculpt_args(
        sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "mode": "VoXeL"}
    )["mode"] == "voxel"
    assert sculpt.validate_sculpt_args(
        sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "mode": "SMOOTH"}
    )["mode"] == "smooth"
    stroke = sculpt.validate_sculpt_args(sculpt.SCULPT_DISPLACE, valid[-1][1])["strokes"][0]
    assert stroke["brush"] == "crease" and stroke["symmetry"] == ["x", "z"] and stroke["invert"] is True


def test_sculpt_schema_is_closed_and_rejects_bad_parameters():
    obj = ref("object")
    _check_valid_sculpt_args(obj)
    bad_cases = [
        (sculpt.SCULPT_REMESH, {"target": obj}),
        (sculpt.SCULPT_REMESH, {"target": obj, "algorithm": "model-callback"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "algorithm": "model-callback"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "callback": "model-callback"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "caller": {"id": "x", "role": "main"}}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "scope": {"kind": "exclusive"}}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "bake", "checkpoint": {"id": "cp", "verified": True, "identity": "i", "digest": "d"}}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": "keep_live"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "persistence": None}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "levels": 2}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "levels": 2, "persistence": "bake"}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "keep_live", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}]}),
        (sculpt.SCULPT_REMESH, {"target": {**obj, "kind": "mesh"}}),
        (sculpt.SCULPT_REMESH, {"target": {k: v for k, v in obj.items() if k != "generation"}}),
        (sculpt.SCULPT_REMESH, {"target": {**obj, "revision": 0}}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "quad"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": 3}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "octree_depth": 5}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "sharp", "voxel_size": 0.2}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "sharp", "max_cells": 4000}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "voxel_size": "auto "}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "voxel_size": True}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "voxel_size": "0.2"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "voxel_size": 0.0}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "voxel_size": float("nan")}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "voxel_size": float("inf")}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "voxel", "voxel_size": 100.1}),
        (sculpt.SCULPT_REMESH, {"target": obj, "max_cells": 999}),
        (sculpt.SCULPT_REMESH, {"target": obj, "max_cells": True}),
        (sculpt.SCULPT_REMESH, {"target": obj, "max_cells": "8000"}),
        (sculpt.SCULPT_REMESH, {"target": obj, "max_cells": 2000000001}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "sharp", "octree_depth": 0}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "sharp", "octree_depth": 13}),
        (sculpt.SCULPT_REMESH, {"target": obj, "mode": "sharp", "octree_depth": True}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "persistence": "keep_live", "levels": 0}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "persistence": "keep_live", "levels": 7}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "persistence": "keep_live", "levels": True}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "persistence": "keep_live", "levels": 2.0}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "persistence": "keep_live", "levels": "2"}),
        (sculpt.SCULPT_MULTIRES, {"target": obj, "persistence": "keep_live"}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": []}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": "draw"}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "use_mask": 1, "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [None]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [], "radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0]], "radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, True]], "radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, float("inf")]], "radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]] * 65, "radius": 0.5}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.0}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": float("nan")}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": True}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "brush": "clay"}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "falloff": "bogus"}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "strength": float("nan")}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "strength": 11.0}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "invert": "yes"}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "symmetry": "x"}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "symmetry": ["w"]}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "symmetry": ["x", "x"]}]}),
        (sculpt.SCULPT_DISPLACE, {"target": obj, "persistence": "bake", "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "direction": [0, 0, 1]}]}),
    ]
    for op, args in bad_cases:
        expect_error("invalid_params", lambda op=op, args=args: sculpt.validate_sculpt_args(op, args))
    expect_error("invalid_params", lambda: sculpt.validate_sculpt_args(sculpt.SCULPT_REMESH, None))
    expect_error("unsupported", lambda: sculpt.validate_sculpt_args("modeling_sculpt_bogus", {}))


def test_sculpt_intents_declare_truthful_effects_and_persistence():
    obj = ref("object")
    remesh = sculpt.build_edit_intent(
        sculpt.SCULPT_REMESH, {"target": obj, "voxel_size": 0.25, "persistence": "bake"}
    )
    assert remesh["verb"] == sculpt.SCULPT_REMESH
    assert remesh["targets"] == [obj]
    assert remesh["persistence"] == "bake"
    assert "replace_topology" in remesh["effects"]
    assert "preserve_topology" not in remesh["effects"]
    assert remesh["parameters"]["mode"] == "voxel" and remesh["parameters"]["voxel_size"] == 0.25
    sharp = sculpt.build_edit_intent(
        sculpt.SCULPT_REMESH, {"target": obj, "mode": "sharp", "persistence": "bake"}
    )
    assert sharp["persistence"] == "bake"
    assert "replace_topology" in sharp["effects"] and "bake_remesh_modifier" in sharp["effects"]
    assert "preserve_topology" not in sharp["effects"]
    multires = sculpt.build_edit_intent(
        sculpt.SCULPT_MULTIRES, {"target": obj, "levels": 2, "persistence": "keep_live"}
    )
    assert multires["persistence"] == "keep_live"
    assert set(multires["effects"]) >= {"create_modifier:multires", "subdivide_multires"}
    displace = sculpt.build_edit_intent(
        sculpt.SCULPT_DISPLACE,
        {"target": obj, "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}], "persistence": "bake"},
    )
    assert displace["persistence"] == "bake"
    assert "preserve_topology" in displace["effects"]
    assert "replace_topology" not in displace["effects"]
    assert sculpt.SCULPT_PERSISTENCE == {
        sculpt.SCULPT_REMESH: "bake",
        sculpt.SCULPT_MULTIRES: "keep_live",
        sculpt.SCULPT_DISPLACE: "bake",
    }


def test_sculpt_plans_cover_real_write_sets_and_require_exclusive_scope(monkeypatch):
    obj_ref, mesh_ref, _obj, _mesh = install_target(monkeypatch)
    scene = object()
    context = trusted_context()
    remesh = sculpt.build_write_plan(
        sculpt.SCULPT_REMESH, {"target": obj_ref, "persistence": "bake"}, context, scene=scene
    )
    assert remesh["validated"] is True and remesh["verb"] == sculpt.SCULPT_REMESH
    assert remesh["exclusive_scope"] is True and remesh["scope"] == {"kind": "exclusive"}
    assert set(remesh["writes"]) == {obj_ref["id"], mesh_ref["id"]}
    assert set(remesh["affected"]) == {obj_ref["id"], mesh_ref["id"]}
    assert set(remesh["reads"]) >= {obj_ref["id"], mesh_ref["id"]}
    assert remesh["requires_checkpoint"] is True and remesh["consumes"] == [] and remesh["deletes"] == []
    assert set(remesh["dependencies"]) == {obj_ref["id"], mesh_ref["id"]}
    assert remesh["intent"]["persistence"] == "bake"
    assert guarded_write.coordination.scope_decision(context["scope"], remesh)["ok"] is True
    resource_scope = {
        "id": context["session"]["id"],
        "kind": "resources",
        "resources": [obj_ref["id"], mesh_ref["id"]],
    }
    denied = guarded_write.coordination.scope_decision(resource_scope, remesh)
    assert denied["ok"] is False and denied["code"] == "scope_forbidden"
    expect_error(
        "scope_forbidden",
        lambda: sculpt.build_write_plan(
            sculpt.SCULPT_REMESH,
            {"target": obj_ref, "persistence": "bake"},
            trusted_context(scope=resource_scope),
            scene=scene,
        ),
    )
    multires = sculpt.build_write_plan(
        sculpt.SCULPT_MULTIRES,
        {"target": obj_ref, "levels": 2, "persistence": "keep_live"},
        context,
        scene=scene,
    )
    assert multires["writes"] == [obj_ref["id"]] and multires["affected"] == [obj_ref["id"]]
    assert multires["creates_modifier"] is True and multires["requires_checkpoint"] is True
    assert mesh_ref["id"] in multires["reads"]
    assert multires["intent"]["persistence"] == "keep_live"
    displace = sculpt.build_write_plan(
        sculpt.SCULPT_DISPLACE,
        {"target": obj_ref, "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}], "persistence": "bake"},
        context,
        scene=scene,
    )
    assert set(displace["writes"]) == {obj_ref["id"], mesh_ref["id"]}
    assert displace["intent"]["persistence"] == "bake"
    tampered = json.loads(json.dumps(remesh))
    tampered["validated"] = False
    expect_error("invalid_params", lambda: sculpt.writesets.validate_write_plan(tampered))


def test_sculpt_trusted_context_and_algorithm_fail_closed(monkeypatch):
    obj_ref, _mesh_ref, _obj, _mesh = install_target(monkeypatch)
    monkeypatch.setattr(sculpt.resources, "resolve", lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("plan must not run")))
    monkeypatch.setattr(sculpt.recovery, "begin_scoped_transaction", lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("checkpoint must not begin")))
    algorithm = FakeAlgorithm()
    args = {"target": obj_ref, "persistence": "bake"}
    valid = trusted_context()
    bad_contexts = [
        (None, "caller_identity_required"),
        ({}, "caller_identity_required"),
        ({**valid, "caller": {"id": "", "role": "main"}}, "caller_identity_required"),
        ({**valid, "caller": {"id": "actor-main", "role": "guest"}}, "caller_identity_required"),
        ({**valid, "caller": {"id": "actor-main", "role": "main", "extra": 1}}, "scope_forbidden"),
        ({**valid, "session": {"id": "session-1", "active": False, "authorized": True}}, "session_not_ready"),
        ({**valid, "session": {"id": "session-1", "active": True, "authorized": False}}, "scope_forbidden"),
        ({**valid, "session": {"id": "", "active": True, "authorized": True}}, "session_required"),
        ({**valid, "scope": {"id": "session-1", "kind": "resources", "resources": [obj_ref["id"]]}}, "scope_forbidden"),
        ({**valid, "scope": {"id": "other", "kind": "exclusive"}}, "scope_forbidden"),
        ({**valid, "scope": {"id": "session-1", "kind": "exclusive", "resources": []}}, "scope_forbidden"),
        ({**valid, "checkpoint": {"id": "cp", "verified": True, "identity": "x", "digest": "y"}}, "scope_forbidden"),
        ({**valid, "extra": True}, "scope_forbidden"),
    ]
    for context, code in bad_contexts:
        result = sculpt.execute_write(sculpt.SCULPT_REMESH, args, context, scene=object(), algorithm=algorithm)
        expect_failure(code, result)
    missing = sculpt.execute_write(sculpt.SCULPT_REMESH, args, valid, scene=object(), algorithm=None)
    expect_failure("unsupported", missing)
    incomplete = sculpt.execute_write(
        sculpt.SCULPT_REMESH,
        args,
        valid,
        scene=object(),
        algorithm=type("OnlyRemesh", (), {"sculpt_remesh": lambda self, **kwargs: "{}"})(),
    )
    expect_failure("unsupported", incomplete)
    bad_op = sculpt.execute_write("modeling_sculpt_bogus", args, valid, scene=object(), algorithm=algorithm)
    expect_failure("invalid_params", bad_op)
    unknown = sculpt.dispatch("modeling_sculpt_bogus", args, valid, scene=object(), algorithm=algorithm)
    expect_failure("unsupported", unknown)


def test_sculpt_algorithm_callback_is_trusted_and_uses_mature_kwargs(monkeypatch):
    events = []
    monkeypatch.setattr(sculpt, "_context_snapshot", lambda: {"active": None, "selected": [], "mode": None})
    monkeypatch.setattr(sculpt, "_context_activate", lambda ob: events.append(("activate", ob.name)))
    monkeypatch.setattr(sculpt, "_context_restore", lambda snapshot: events.append(("restore", snapshot)))

    class Block:
        name = "Probe"

    algorithm = FakeAlgorithm(json_result={"ok": True, "objects": [{"name": "Probe"}], "results": []})
    out = sculpt._call_algorithm(
        algorithm,
        sculpt.SCULPT_REMESH,
        {"mode": "voxel", "voxel_size": "auto", "max_cells": 4000, "octree_depth": None},
        Block(),
    )
    assert out["ok"] is True
    assert algorithm.calls == [
        ("sculpt_remesh", {"object": "Probe", "mode": "VOXEL", "voxel_size": "auto", "max_cells": 4000})
    ]
    assert events == [("activate", "Probe"), ("restore", {"active": None, "selected": [], "mode": None})]
    algorithm.calls.clear()
    sculpt._call_algorithm(algorithm, sculpt.SCULPT_REMESH, {"mode": "sharp", "octree_depth": 5}, Block())
    assert algorithm.calls == [("sculpt_remesh", {"object": "Probe", "mode": "SHARP", "octree_depth": 5})]
    algorithm.calls.clear()
    sculpt._call_algorithm(algorithm, sculpt.SCULPT_MULTIRES, {"levels": 2}, Block())
    assert algorithm.calls == [("sculpt_setup", {"object": "Probe", "mode": "MULTIRES", "levels": 2})]
    algorithm.calls.clear()
    strokes = [
        {
            "brush": "draw",
            "points": [[0, 0, 0]],
            "radius": 0.5,
            "strength": 0.5,
            "falloff": "smooth",
            "symmetry": [],
            "invert": False,
        }
    ]
    sculpt._call_algorithm(algorithm, sculpt.SCULPT_DISPLACE, {"strokes": strokes, "use_mask": True}, Block())
    assert algorithm.calls == [("sculpt_apply", {"object": "Probe", "strokes": strokes, "use_mask": True})]
    expect_error(
        "unsupported",
        lambda: sculpt._call_algorithm(FakeAlgorithm(json_result={"ok": False, "error": "no viewport"}), sculpt.SCULPT_MULTIRES, {"levels": 2}, Block()),
    )
    expect_error(
        "invalid_params",
        lambda: sculpt._call_algorithm(FakeAlgorithm(error=ValueError("voxel budget exceeded")), sculpt.SCULPT_REMESH, {"mode": "voxel", "voxel_size": 0.01}, Block()),
    )


def install_guard(
    monkeypatch, *, op, post_resources, object_ref, mesh_ref,
    prestate=None, apply_result=None, apply_error=None, tx=None, observed=None,
):
    object_ref, mesh_ref, obj, mesh = install_target(monkeypatch, object_ref=object_ref, mesh_ref=mesh_ref)
    scene = object()
    tx = tx or FakeTransaction(post_resources)
    calls = {"writable": [], "begin": [], "apply": []}

    def writable(value, *, scene=None):
        calls["writable"].append(dict(value))

    def begin(scope, refs, *, scene=None, transaction_id=None):
        calls["begin"].append((scope, refs, scene, transaction_id, list(tx.calls)))
        return tx

    def apply(op_arg, params, algorithm, scene_arg, prestate_arg, resolved):
        calls["apply"].append((op_arg, params, algorithm, scene_arg, prestate_arg, resolved))
        if apply_error is not None:
            raise apply_error
        return apply_result

    baseline = {
        "object_ref": object_ref,
        "mesh_ref": mesh_ref,
        "base": {"vertices": 8, "edges": 12, "faces": 6, "triangles": 12},
        "mesh_digest": DIGEST,
    }
    baseline.update(prestate or {})
    monkeypatch.setattr(sculpt.resources, "new_resource_id", lambda: TX_ID)
    monkeypatch.setattr(sculpt.recovery, "assert_resource_writable", writable)
    monkeypatch.setattr(sculpt.recovery, "begin_scoped_transaction", begin)
    monkeypatch.setattr(sculpt, "_capture_prestate", lambda *args, **kwargs: dict(baseline))
    monkeypatch.setattr(sculpt, "_apply_sculpt", apply)
    if observed is not None:
        monkeypatch.setattr(sculpt.observe, "observe", observed)
    return {
        "calls": calls,
        "tx": tx,
        "scene": scene,
        "object_ref": object_ref,
        "mesh_ref": mesh_ref,
        "algorithm": FakeAlgorithm(),
    }


def fake_observed(new_obj, revisions):
    def observe(value, view, *, scene=None):
        assert value == new_obj and view == "evaluated"
        return {
            "target": dict(new_obj),
            "view": "evaluated",
            "revisions": {
                resource_id: {
                    "kind": "object" if resource_id == new_obj["id"] else "mesh",
                    "generation": 0,
                    "revision": revision,
                    "status": "live",
                }
                for resource_id, revision in revisions.items()
            },
            "digest": DIGEST_B,
            "coverage": {"view": "evaluated", "complete": True, "unknown": []},
            "data": {
                "space": "world",
                "counts": {"vertices": 128, "edges": 256, "faces": 126, "triangles": 252},
                "bounds": {"min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0], "size": [1.0, 1.0, 1.0]},
                "empty": False,
            },
        }

    return observe


def remesh_post(object_ref, mesh_ref, new_object, new_mesh):
    return [
        post_entry(object_ref, post_ref=new_object, post_digest=DIGEST_B),
        post_entry(mesh_ref, post_ref=new_mesh, digest=DIGEST, post_digest=DIGEST_B),
    ]


def run_guarded(harness, op, args):
    return sculpt.execute_write(op, args, trusted_context(), scene=harness["scene"], algorithm=harness["algorithm"])


def test_guarded_remesh_success_verifies_scope_checkpoint_and_returns_receipt(monkeypatch):
    object_ref = ref("object")
    mesh_ref = ref("mesh")
    new_object = resources.make_ref(object_ref["id"], "object", 2, 0)
    new_mesh = resources.make_ref(mesh_ref["id"], "mesh", 2, 0)
    post = remesh_post(object_ref, mesh_ref, new_object, new_mesh)
    info = {
        "operation": "remesh",
        "mode": "voxel",
        "topology_replaced": True,
        "topology_preserved": False,
        "before": {"vertices": 8, "edges": 12, "faces": 6, "triangles": 12},
        "after": {"vertices": 128, "edges": 256, "faces": 126, "triangles": 252},
        "object_ref": new_object,
        "mesh_ref": new_mesh,
        "created_refs": [],
        "primary": [object_ref["id"], mesh_ref["id"]],
    }
    harness = install_guard(
        monkeypatch, op=sculpt.SCULPT_REMESH, post_resources=post,
        object_ref=object_ref, mesh_ref=mesh_ref,
        apply_result=info,
        observed=fake_observed(new_object, {object_ref["id"]: 2, mesh_ref["id"]: 2}),
    )
    result = run_guarded(
        harness, sculpt.SCULPT_REMESH,
        {"target": object_ref, "voxel_size": 0.25, "persistence": "bake"},
    )
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True
    assert result["failure"] is None and result["persistence"] == "bake"
    assert result["targets"] == [object_ref]
    affected = {item["id"]: item for item in result["affected"]}
    assert affected[object_ref["id"]] == new_object and affected[mesh_ref["id"]] == new_mesh
    observation = result["observations"][0]
    assert observation["target"] == new_object and observation["digest"] == DIGEST_B
    assert set(observation["data"]) == {"space", "counts", "bounds", "empty"}
    assert observation["data"]["counts"]["vertices"] == 128
    assert result["artifacts"] == [{"id": "obs-" + new_object["id"], "kind": "observation", "reference": DIGEST_B}]
    assert result["intent"]["persistence"] == "bake" and "replace_topology" in result["intent"]["effects"]
    assert result["plan"]["exclusive_scope"] is True
    assert result["sculpt"]["operation"] == "remesh" and result["sculpt"]["topology_replaced"] is True
    assert result["sculpt"]["topology_preserved"] is False
    calls = harness["calls"]
    assert len(calls["begin"]) == 1
    scope, refs, scene, tx_id, _ = calls["begin"][0]
    assert scope == {"actor_id": "actor-main", "task_id": TX_ID, "resources": [object_ref["id"], mesh_ref["id"]]}
    assert refs == [object_ref, mesh_ref] and scene is harness["scene"] and tx_id == TX_ID
    assert [item["id"] for item in calls["writable"]] == [object_ref["id"], mesh_ref["id"]]
    assert len(calls["apply"]) == 1
    op_arg, params, algorithm, scene_arg, prestate_arg, resolved = calls["apply"][0]
    assert op_arg == sculpt.SCULPT_REMESH and params["voxel_size"] == 0.25
    assert algorithm is harness["algorithm"] and scene_arg is harness["scene"]
    assert prestate_arg["object_ref"] == object_ref and prestate_arg["mesh_ref"] == mesh_ref
    assert resolved.ref == object_ref
    tx = harness["tx"]
    assert "record_post_write" in tx.calls
    verify = [item for item in tx.calls if isinstance(item, tuple) and item[0] == "verify_commit"]
    assert len(verify) == 1
    assert verify[0][1] == {object_ref["id"]: new_object, mesh_ref["id"]: new_mesh}
    assert verify[0][2] == {object_ref["id"]: DIGEST_B, mesh_ref["id"]: DIGEST_B}
    json.dumps(result, allow_nan=False)


def test_guarded_multires_and_displace_success_receipts(monkeypatch):
    object_ref = ref("object")
    mesh_ref = ref("mesh")
    new_object = resources.make_ref(object_ref["id"], "object", 2, 0)
    modifier_ref = ref("modifier")
    post = [
        post_entry(object_ref, post_ref=new_object, post_digest=DIGEST_B),
        post_entry(mesh_ref, digest=DIGEST, post_digest=DIGEST),
    ]
    info = {
        "operation": "multires",
        "levels": 2,
        "topology_replaced": False,
        "live_modifier": True,
        "object_ref": new_object,
        "mesh_ref": mesh_ref,
        "created_refs": [modifier_ref],
        "primary": [object_ref["id"]],
    }
    harness = install_guard(
        monkeypatch, op=sculpt.SCULPT_MULTIRES, post_resources=post,
        object_ref=object_ref, mesh_ref=mesh_ref,
        apply_result=info,
        observed=fake_observed(new_object, {object_ref["id"]: 2, mesh_ref["id"]: 1}),
    )
    result = run_guarded(
        harness, sculpt.SCULPT_MULTIRES,
        {"target": object_ref, "levels": 2, "persistence": "keep_live"},
    )
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True
    assert result["persistence"] == "keep_live" and result["failure"] is None
    affected = {item["id"]: item for item in result["affected"]}
    assert affected[object_ref["id"]] == new_object and affected[modifier_ref["id"]] == modifier_ref
    assert mesh_ref["id"] not in affected
    assert result["intent"]["persistence"] == "keep_live"
    assert result["sculpt"]["live_modifier"] is True and result["sculpt"]["levels"] == 2
    assert result["sculpt"]["topology_replaced"] is False
    verify = [item for item in harness["tx"].calls if isinstance(item, tuple) and item[0] == "verify_commit"]
    assert verify[0][1] == {object_ref["id"]: new_object, mesh_ref["id"]: mesh_ref}
    assert verify[0][2] == {object_ref["id"]: DIGEST_B, mesh_ref["id"]: DIGEST}

    new_mesh = resources.make_ref(mesh_ref["id"], "mesh", 2, 0)
    post_displace = remesh_post(object_ref, mesh_ref, new_object, new_mesh)
    info_displace = {
        "operation": "displace",
        "topology_replaced": False,
        "topology_preserved": True,
        "max_delta": 0.25,
        "changed_vertices": 1,
        "object_ref": new_object,
        "mesh_ref": new_mesh,
        "created_refs": [],
        "primary": [object_ref["id"], mesh_ref["id"]],
    }
    harness2 = install_guard(
        monkeypatch, op=sculpt.SCULPT_DISPLACE, post_resources=post_displace,
        object_ref=object_ref, mesh_ref=mesh_ref,
        apply_result=info_displace,
        observed=fake_observed(new_object, {object_ref["id"]: 2, mesh_ref["id"]: 2}),
    )
    displaced = run_guarded(
        harness2, sculpt.SCULPT_DISPLACE,
        {"target": object_ref, "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}], "persistence": "bake"},
    )
    assert displaced["ok"] is True and displaced["persistence"] == "bake"
    assert displaced["sculpt"]["topology_preserved"] is True
    assert displaced["sculpt"]["topology_replaced"] is False
    assert displaced["sculpt"]["max_delta"] == 0.25
    assert set(item["id"] for item in displaced["affected"]) == {object_ref["id"], mesh_ref["id"]}


def test_guarded_failures_release_compensate_or_flag_needs_recovery(monkeypatch):
    object_ref = ref("object")
    mesh_ref = ref("mesh")
    unchanged = [post_entry(object_ref), post_entry(mesh_ref)]
    error = resources.ModelingError("invalid_params", "stroke affected no vertices")
    harness = install_guard(
        monkeypatch, op=sculpt.SCULPT_DISPLACE, post_resources=unchanged,
        object_ref=object_ref, mesh_ref=mesh_ref, apply_error=error,
    )
    args = {"target": object_ref, "strokes": [{"points": [[0, 0, 0]], "radius": 0.5}], "persistence": "bake"}
    rejected = sculpt.execute_write(
        sculpt.SCULPT_DISPLACE, args, trusted_context(), scene=harness["scene"], algorithm=harness["algorithm"]
    )
    expect_failure("invalid_params", rejected)
    assert rejected["failure"]["scene_changed"] is False
    assert "release" in harness["tx"].calls
    assert not any(isinstance(item, tuple) and item[0] == "compensate" for item in harness["tx"].calls)

    new_object = resources.make_ref(object_ref["id"], "object", 2, 0)
    new_mesh = resources.make_ref(mesh_ref["id"], "mesh", 2, 0)
    changed = remesh_post(object_ref, mesh_ref, new_object, new_mesh)
    tx = FakeTransaction(changed)
    harness2 = install_guard(
        monkeypatch, op=sculpt.SCULPT_REMESH, post_resources=changed,
        object_ref=object_ref, mesh_ref=mesh_ref, apply_error=RuntimeError("boom after mutation"), tx=tx,
    )
    compensated = run_guarded(
        harness2, sculpt.SCULPT_REMESH,
        {"target": object_ref, "voxel_size": 0.25, "persistence": "bake"},
    )
    assert compensated["ok"] is False and compensated["committed"] is False and compensated["complete"] is False
    assert compensated["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": False,
        "recovery": "compensated",
    }
    assert compensated["targets"] == [object_ref]
    assert any(
        isinstance(item, tuple) and item[0] == "compensate" and item[1] == "modeling_recovery_required"
        for item in tx.calls
    )
    needs_tx = FakeTransaction(
        changed,
        compensate_result={
            "ok": False,
            "committed": False,
            "failure": {"code": "modeling_recovery_required", "scene_changed": True, "recovery": "needs_recovery"},
            "recovery": "needs_recovery",
        },
    )
    harness3 = install_guard(
        monkeypatch, op=sculpt.SCULPT_REMESH, post_resources=changed,
        object_ref=object_ref, mesh_ref=mesh_ref, apply_error=RuntimeError("boom with conflict"), tx=needs_tx,
    )
    needs = run_guarded(
        harness3, sculpt.SCULPT_REMESH,
        {"target": object_ref, "voxel_size": 0.25, "persistence": "bake"},
    )
    assert needs["ok"] is False and needs["committed"] is False and needs["complete"] is False
    assert needs["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": True,
        "recovery": "needs_recovery",
    }


def test_guarded_progress_failure_compensates_before_verify(monkeypatch):
    object_ref = ref("object")
    mesh_ref = ref("mesh")
    new_object = resources.make_ref(object_ref["id"], "object", 2, 0)
    post = [
        post_entry(object_ref, post_ref=new_object, post_digest=DIGEST_B),
        post_entry(mesh_ref, post_ref=mesh_ref, digest=DIGEST, post_digest=DIGEST),
    ]
    info = {
        "operation": "remesh",
        "topology_replaced": True,
        "topology_preserved": False,
        "object_ref": new_object,
        "mesh_ref": mesh_ref,
        "created_refs": [],
        "primary": [object_ref["id"], mesh_ref["id"]],
    }
    tx = FakeTransaction(post)
    harness = install_guard(
        monkeypatch, op=sculpt.SCULPT_REMESH, post_resources=post,
        object_ref=object_ref, mesh_ref=mesh_ref, apply_result=info, tx=tx,
    )
    result = run_guarded(
        harness, sculpt.SCULPT_REMESH,
        {"target": object_ref, "persistence": "bake"},
    )
    assert result["ok"] is False and result["failure"]["code"] == "modeling_recovery_required"
    assert result["failure"]["recovery"] == "compensated"
    assert any(isinstance(item, tuple) and item[0] == "compensate" for item in tx.calls)
    assert not any(isinstance(item, tuple) and item[0] == "verify_commit" for item in tx.calls)


def test_sculpt_target_prechecks_and_stale_refs_reject_before_checkpoint(monkeypatch):
    object_ref = ref("object")
    mesh_ref = ref("mesh")
    never = {"begin": 0}
    monkeypatch.setattr(
        sculpt.recovery,
        "begin_scoped_transaction",
        lambda *args, **kwargs: never.__setitem__("begin", never["begin"] + 1),
    )
    monkeypatch.setattr(
        sculpt,
        "_capture_prestate",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("must not capture prestate")),
    )

    def run_case(op, target_ref, args, expected, *, obj=None, mesh=None):
        install_target(monkeypatch, object_ref=object_ref, mesh_ref=mesh_ref, obj=obj, mesh=mesh)
        value = {"target": target_ref, "persistence": sculpt.SCULPT_PERSISTENCE[op], **args}
        result = sculpt.execute_write(op, value, trusted_context(), scene=object(), algorithm=FakeAlgorithm())
        expect_failure(expected, result)
        json.dumps(result, allow_nan=False)

    run_case(sculpt.SCULPT_REMESH, object_ref, {}, "unsupported", obj=FakeObject(kind="EMPTY"))
    run_case(sculpt.SCULPT_REMESH, object_ref, {}, "unsupported", obj=FakeObject(modifiers=[FakeModifier()]))
    run_case(sculpt.SCULPT_REMESH, object_ref, {}, "scope_conflict", mesh=FakeMesh(users=2))
    run_case(sculpt.SCULPT_REMESH, object_ref, {}, "unsupported", mesh=FakeMesh(verts=0, faces=0))
    run_case(sculpt.SCULPT_MULTIRES, object_ref, {"levels": 2}, "unsupported", obj=FakeObject(kind="EMPTY"))
    install_target(monkeypatch, object_ref=object_ref, mesh_ref=mesh_ref)
    wrong_kind = sculpt.execute_write(
        sculpt.SCULPT_REMESH,
        {"target": mesh_ref, "persistence": "bake"},
        trusted_context(), scene=object(), algorithm=FakeAlgorithm(),
    )
    expect_failure("invalid_params", wrong_kind)
    stale = resources.make_ref(object_ref["id"], "object", 2, 0)
    stale_result = sculpt.execute_write(
        sculpt.SCULPT_REMESH,
        {"target": stale, "persistence": "bake"},
        trusted_context(), scene=object(), algorithm=FakeAlgorithm(),
    )
    expect_failure("modeling_revision_conflict", stale_result)
    missing = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    missing_result = sculpt.execute_write(
        sculpt.SCULPT_REMESH,
        {"target": missing, "persistence": "bake"},
        trusted_context(), scene=object(), algorithm=FakeAlgorithm(),
    )
    expect_failure("modeling_resource_missing", missing_result)
    assert never["begin"] == 0


def test_sculpt_coordination_rejects_when_exclusive_lease_is_held(monkeypatch):
    object_ref = ref("object")
    mesh_ref = ref("mesh")
    post = [post_entry(object_ref), post_entry(mesh_ref)]
    harness = install_guard(
        monkeypatch, op=sculpt.SCULPT_REMESH, post_resources=post,
        object_ref=object_ref, mesh_ref=mesh_ref,
        apply_result={"operation": "remesh", "primary": [object_ref["id"], mesh_ref["id"]]},
    )
    holder_plan = sculpt.build_write_plan(
        sculpt.SCULPT_REMESH,
        {"target": object_ref, "persistence": "bake"},
        trusted_context(),
        scene=harness["scene"],
    )
    lease = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, holder_plan)
    assert lease["ok"] is True
    try:
        result = run_guarded(
            harness, sculpt.SCULPT_REMESH,
            {"target": object_ref, "persistence": "bake"},
        )
    finally:
        guarded_write._COORDINATOR.release(lease["token"])
    expect_failure("scope_conflict", result)
    assert result["targets"] == [object_ref]
    assert harness["calls"]["begin"] == []
    assert harness["calls"]["apply"] == []


def test_protected_direction_matches_intent_plan_and_algorithm_kwargs(monkeypatch):
    from dsh_blender_runtime.modeling.actions import protected_adapters

    obj, mesh, block, _ = install_target(monkeypatch)
    op = sculpt.SCULPT_DISPLACE
    stroke = {"points": [[0, 0, 0]], "radius": 0.5}
    direction = [2**53 - 1, -0.25, 0]
    args = {"target": obj, "persistence": "bake", "strokes": [stroke, {**stroke, "direction": direction}]}
    params = protected_adapters._validate_args(op, args)
    plan = sculpt.build_write_plan(op, args, trusted_context(), scene=object())
    assert plan["intent"] == sculpt.build_edit_intent(op, args)
    assert set(plan["writes"]) == {obj["id"], mesh["id"]} and plan["requires_checkpoint"]
    strokes = plan["intent"]["parameters"]["strokes"]
    assert strokes == params["strokes"] == sculpt._algorithm_kwargs(op, params, block)["strokes"]
    assert "direction" not in strokes[0] and strokes[1]["direction"] == direction
    direction[0] = 0
    assert strokes[1]["direction"][0] == 2**53 - 1


def test_protected_direction_invalid_later_stroke_and_injected_options_fail_closed(monkeypatch):
    from dsh_blender_runtime.modeling.actions import protected_adapters

    calls = []
    monkeypatch.setattr(protected_adapters, "_default_provider", lambda: calls.append("provider"))
    stroke = {"points": [[0, 0, 0]], "radius": 0.5}
    args = {"target": ref(), "persistence": "bake", "strokes": [stroke, {**stroke, "direction": [1, 0, 0]}]}
    invalid = [None, "normal", [], [1, 2], [1, 2, 3, 4], [0, 0, 0], [True, 0, 1], [0, "1", 2], [0, -0.0, 1],
               [float("nan"), 0, 1], [0, 1, float("inf")], [0, 1, 2**53], [-2**53, 0, 1], [1, 0, 10**400]]
    for bad in [{"direction": d} for d in invalid] + [{"radius": 1e-7}, {"provider": "fake"}, {"allow_direction": True}]:
        value = {**args, "strokes": [stroke, {**stroke, **bad}]}
        expect_failure("invalid_params", protected_adapters.execute(sculpt.SCULPT_DISPLACE, value, trusted_context()))
    assert len(protected_adapters._validate_args(sculpt.SCULPT_DISPLACE, {**args, "strokes": [stroke]*64})["strokes"]) == 64
    over = {**args, "strokes": [stroke] * 65}
    expect_failure("invalid_params", protected_adapters.execute(sculpt.SCULPT_DISPLACE, over, trusted_context()))
    for key in ("allow_direction", "provider", "algorithm", "targets"):
        value = {**args, key: [args["target"]] if key == "targets" else True}
        expect_failure("invalid_params", protected_adapters.execute(sculpt.SCULPT_DISPLACE, value, trusted_context()))
    assert calls == []


def test_public_sculpt_dispatch_requires_an_explicit_persistence_policy():
    with kernel_dispatch.bound_call(trusted_context()):
        for op in ACTIONS:
            result = kernel_dispatch.execute(op, {"target": ref("object")})
            assert result["ok"] is False and result["committed"] is False
            assert op in kernel_dispatch.SUPPORTED_ACTIONS
            assert result["failure"]["code"] == "invalid_params"
            assert result["failure"]["recovery"] == "rejected_before_write"
            assert result["failure"]["scene_changed"] is False
