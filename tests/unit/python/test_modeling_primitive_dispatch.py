# -*- coding: utf-8 -*-
"""1.26 guarded box creation dispatch, closed millimetre args, receipts and cleanup (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import create_primitive  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as kernel_dispatch  # noqa: E402
from dsh_blender_runtime.modeling.actions import guarded_write  # noqa: E402
from dsh_blender_runtime.modeling.immediate import dispatch as immediate_dispatch  # noqa: E402
from dsh_blender_runtime.modeling.immediate import primitives  # noqa: E402

BOX = "modeling_box_create"
SESSION_ID = "session-secret-1"
CALLER_ID = "agent-secret-1"
EXCLUSIVE = {"id": SESSION_ID, "kind": "exclusive"}
DIGEST = "a" * 64
DIGEST_B = "b" * 64
PLAN_CONTEXT = {
    "caller": {"id": "plan-caller", "role": "main"},
    "session": {"id": "plan-session", "active": True, "authorized": True},
    "scope": {"id": "plan-session", "kind": "exclusive"},
}


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def context(role="main", caller_id=CALLER_ID, session_fact=None, scope="default"):
    session = (
        {"id": SESSION_ID, "active": True, "authorized": True}
        if session_fact is None
        else session_fact
    )
    value = {
        "caller": {"id": caller_id, "role": role},
        "session": dict(session) if isinstance(session, dict) else session,
    }
    if scope == "default":
        value["scope"] = dict(EXCLUSIVE)
    elif scope is not None:
        value["scope"] = dict(scope) if isinstance(scope, dict) else scope
    return value


def box_args(**overrides):
    value = {
        "length_mm": 2300.0,
        "width_mm": 1050.0,
        "height_mm": 360.0,
        "x_mm": -250.0,
        "y_mm": 10.0,
        "z_mm": 0.0,
        "name": "Body",
        "persistence": "bake",
    }
    value.update(overrides)
    return value


def expect_failure(code, result, *, recovery="rejected_before_write", scene_changed=False):
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == recovery, result["failure"]
    assert result["failure"]["scene_changed"] is scene_changed, result["failure"]
    assert result["targets"] == [] and result["affected"] == [], result
    assert result["observations"] == [] and result["artifacts"] == [], result
    assert result["persistence"] is None, result
    json.dumps(result, allow_nan=False)
    return result


class FakeUnitSettings:
    def __init__(self, scale_length=1.0):
        self.scale_length = scale_length


class FakeScene:
    def __init__(self, scale_length=1.0):
        self.unit_settings = FakeUnitSettings(scale_length)
        self.objects = {}


class FakeBlock:
    def __init__(self, name, pointer, *, data=None, block_type="MESH"):
        self.name = name
        self.pointer = pointer
        self.data = data
        self.type = block_type
        self.modifiers = []
        self.props = {}

    def as_pointer(self):
        return self.pointer

    def get(self, key):
        return self.props.get(key)


class FakeResolved:
    def __init__(self, ref_value, block):
        self.ref = dict(ref_value)
        self.block = block
        self.owner = None


class Harness:
    """Isolated fake scene/handler harness for create_primitive without importing bpy."""

    def __init__(self, monkeypatch, *, scale_length=1.0, handle_box=None):
        self.scene = FakeScene(scale_length)
        self.fp = {"objects": [], "scene_objects": [], "meshes": [], "index": None}
        self.baseline = json.loads(json.dumps(self.fp))
        self.blocks = {}
        self._pointer = 100
        self.calls = {"handle": [], "cleanup": [], "submit": []}
        self.cleanup_restores = True
        self._handle_box = handle_box
        monkeypatch.setattr(create_primitive.resources, "_scene", lambda value=None: self.scene)
        monkeypatch.setattr(create_primitive.common, "scene_fingerprint", lambda scene=None: json.loads(json.dumps(self.fp)))
        monkeypatch.setattr(create_primitive.common, "cleanup_blocks", self._cleanup)
        monkeypatch.setattr(create_primitive.resources, "resolve", self._resolve)
        monkeypatch.setattr(create_primitive.primitives, "handle_box", self._handle)

    def _resolve(self, ref_value, *, scene=None, check_revision=True):
        entry = self.blocks.get(ref_value["id"])
        if entry is None:
            raise resources.ModelingError("modeling_resource_missing", "resource is missing")
        return entry

    def _cleanup(self, scene, index_before, *, refs=(), object_names=(), mesh_names=()):
        self.calls["cleanup"].append(
            {
                "scene": scene,
                "index": index_before,
                "refs": [dict(item) for item in refs],
                "object_names": list(object_names),
                "mesh_names": list(mesh_names),
            }
        )
        if not self.cleanup_restores:
            return False
        for item in refs:
            self.blocks.pop(item["id"], None)
        for name in object_names:
            self.scene.objects.pop(name, None)
        self.fp = json.loads(json.dumps(self.baseline))
        return True

    def _handle(self, args, ctx, *, scene=None):
        self.calls["handle"].append((dict(args), ctx, scene))
        if self._handle_box is not None:
            return self._handle_box(args, ctx, scene)
        return self.success_result(args)

    def success_result(
        self,
        args,
        *,
        object_ref=None,
        mesh_ref=None,
        digest=DIGEST,
        counts=None,
        mutate=None,
        create_scene=True,
    ):
        object_ref = dict(object_ref) if object_ref is not None else ref("object", 1, 0)
        mesh_ref = dict(mesh_ref) if mesh_ref is not None else ref("mesh", 1, 0)
        name = args.get("name") or "ImmediateBox"
        if create_scene:
            self._pointer += 2
            mesh = FakeBlock(name, self._pointer)
            ob = FakeBlock(name, self._pointer - 1, data=mesh)
            self.scene.objects[ob.name] = ob
            self.blocks[object_ref["id"]] = FakeResolved(object_ref, ob)
            self.blocks[mesh_ref["id"]] = FakeResolved(mesh_ref, mesh)
            self.fp["objects"] = sorted(set(self.fp["objects"] + [ob.pointer]))
            self.fp["scene_objects"] = sorted(set(self.fp["scene_objects"] + [ob.pointer]))
            self.fp["meshes"] = sorted(set(self.fp["meshes"] + [mesh.pointer]))
            self.fp["index"] = "post"
        else:
            ob = FakeBlock(name, 101)
        length, width, height = args["length"], args["width"], args["height"]
        center = list(args["location"])
        size = [length, width, height]
        actual_counts = {
            "vertices": 8,
            "edges": 12,
            "faces": 6,
            "triangles": 12,
            "boundary_edges": 0,
            "loose_edges": 0,
            "objects": 1,
            "instances": 0,
        }
        if counts is not None:
            actual_counts.update(counts)
        observation = {
            "target": dict(object_ref),
            "view": "evaluated",
            "revisions": {object_ref["id"]: 1, mesh_ref["id"]: 1},
            "digest": digest,
            "coverage": "complete",
            "data": {
                "space": "world",
                "counts": actual_counts,
                "bounds": {
                    "min": [center[index] - size[index] * 0.5 for index in range(3)],
                    "max": [center[index] + size[index] * 0.5 for index in range(3)],
                    "size": size,
                },
                "empty": False,
            },
        }
        intent = primitives.build_edit_intent(BOX, args)
        plan = primitives.build_write_plan(BOX, args, PLAN_CONTEXT)
        result = {
            "ok": True,
            "committed": True,
            "complete": True,
            "op": BOX,
            "targets": [],
            "affected": [dict(object_ref)],
            "persistence": "bake",
            "observations": [observation],
            "artifacts": [
                {"id": "obs-" + object_ref["id"], "kind": "observation", "reference": digest}
            ],
            "failure": None,
            "created": {
                "kind": "box",
                "object": dict(object_ref),
                "mesh": dict(mesh_ref),
                "name": ob.name,
                "owner": None,
                "parameters": dict(intent["parameters"]),
            },
            "intent": intent,
            "plan": plan,
        }
        if mutate is not None:
            mutate(result)
        return result


def test_dispatch_declares_all_immediate_actions_and_rejects_empty_parameters():
    assert BOX in kernel_dispatch.IMPLEMENTED_ACTIONS
    assert kernel_dispatch.EXPECTED_EFFECTS[BOX] == "write"
    assert BOX in kernel_dispatch.SUPPORTED_ACTIONS
    assert kernel_dispatch.DECLARED_ACTIONS[BOX]["effect"] == "write"
    remaining = set(immediate_dispatch.ACTION_NAMES) - {BOX}
    assert len(immediate_dispatch.ACTION_NAMES) == 14 and len(remaining) == 13
    for op in remaining:
        assert op in kernel_dispatch.IMPLEMENTED_ACTIONS
        assert kernel_dispatch.EXPECTED_EFFECTS[op] == "write"
        assert op in kernel_dispatch.SUPPORTED_ACTIONS
        assert kernel_dispatch.DECLARED_ACTIONS[op]["effect"] == "write"
        with kernel_dispatch.bound_call(context()):
            rejected = kernel_dispatch.execute(op, {})
        expect_failure("invalid_params", rejected)
    with kernel_dispatch.bound_call(context()):
        expect_failure("unsupported", kernel_dispatch.execute("modeling_undefined_create", {}))


def test_dispatch_imports_lazily_without_bpy_or_primitive_implementation():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling.actions import dispatch",
            "for banned in ('bpy', 'bmesh', 'numpy', 'dsh_rt_kernel'):",
            "    if banned in sys.modules:",
            "        raise SystemExit('unexpected import: ' + banned)",
            "for lazy in ('dsh_blender_runtime.modeling.actions.create_primitive', 'dsh_blender_runtime.modeling.immediate'):",
            "    if lazy in sys.modules:",
            "        raise SystemExit('eagerly imported: ' + lazy)",
            "print(json.dumps({'actions': list(dispatch.IMPLEMENTED_ACTIONS), 'supported': list(dispatch.SUPPORTED_ACTIONS)}))",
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
    assert payload["actions"] == payload["supported"]
    assert BOX in payload["actions"] and len(payload["actions"]) == 48
    assert payload["actions"].index(BOX) == 21


def test_dispatch_routes_box_create_through_bound_trusted_context_and_normalizes_receipt(monkeypatch):
    calls = []
    object_ref = ref("object", 1, 0)
    mesh_ref = ref("mesh", 1, 0)

    def fake_execute(op, value, trusted):
        calls.append((op, dict(value), trusted))
        return {
            "ok": True,
            "committed": True,
            "complete": True,
            "op": op,
            "targets": [],
            "affected": [dict(object_ref), dict(mesh_ref)],
            "persistence": "bake",
            "observations": [
                {
                    "target": dict(object_ref),
                    "view": "evaluated",
                    "revisions": {object_ref["id"]: 1, mesh_ref["id"]: 1},
                    "digest": DIGEST_B,
                    "coverage": {"complete": True, "unknown": []},
                    "data": {
                        "space": "world",
                        "counts": {
                            "vertices": 8,
                            "edges": 12,
                            "faces": 6,
                            "triangles": 12,
                            "boundary_edges": 0,
                            "loose_edges": 0,
                            "objects": 1,
                            "instances": 0,
                        },
                        "bounds": {"min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0], "size": [1.0, 1.0, 1.0]},
                        "empty": False,
                        "vertices": [[0.0, 0.0, 0.0]] * 50,
                    },
                }
            ],
            "artifacts": [
                {"id": "obs-" + object_ref["id"], "kind": "observation", "reference": DIGEST_B}
            ],
            "failure": None,
            "created": {"kind": "box", "object": dict(object_ref), "mesh": dict(mesh_ref), "owner": None},
        }

    monkeypatch.setattr(create_primitive, "execute_write", fake_execute)
    args = box_args()
    missing = kernel_dispatch.execute(BOX, args)
    expect_failure("caller_identity_required", missing)
    with kernel_dispatch.bound_call(context(scope=None)):
        no_scope = kernel_dispatch.execute(BOX, args)
    expect_failure("scope_forbidden", no_scope)
    assert calls == []
    with kernel_dispatch.bound_call(context(role="sub")):
        result = kernel_dispatch.execute(BOX, args)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True
    assert result["targets"] == [] and result["affected"] == [object_ref, mesh_ref]
    assert result["persistence"] == "bake" and result["failure"] is None
    assert result["created"]["object"] == object_ref and result["created"]["mesh"] == mesh_ref
    observation = result["observations"][0]
    assert observation["target"] == object_ref
    assert observation["revisions"] == {object_ref["id"]: 1, mesh_ref["id"]: 1}
    assert observation["coverage"] == "complete" and observation["digest"] == DIGEST_B
    assert "vertices" not in observation["data"] and observation["data"]["counts"]["vertices"] == 8
    assert calls and calls[0][0] == BOX and calls[0][1] == args
    assert calls[0][2]["caller"] == {"id": CALLER_ID, "role": "sub"}
    assert calls[0][2]["session"] == {"id": SESSION_ID, "active": True, "authorized": True}
    assert calls[0][2]["scope"] == EXCLUSIVE and calls[0][2]["checkpoint"] is None


def test_closed_millimetre_arguments_convert_to_metres_and_never_accept_owner_or_self_trust(monkeypatch):
    harness = Harness(monkeypatch)
    result = create_primitive.execute_write(BOX, box_args(), context(), scene=harness.scene)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True
    assert result["targets"] == []
    assert len(result["affected"]) == 2
    object_ref, mesh_ref = result["affected"]
    assert object_ref["kind"] == "object" and mesh_ref["kind"] == "mesh"
    assert object_ref["revision"] == 1 and object_ref["generation"] == 0
    assert mesh_ref["revision"] == 1 and mesh_ref["generation"] == 0
    assert result["created"]["object"] == object_ref and result["created"]["mesh"] == mesh_ref
    assert result["created"]["owner"] is None
    observation = result["observations"][0]
    assert observation["target"] == object_ref
    assert observation["revisions"] == {object_ref["id"]: 1, mesh_ref["id"]: 1}
    assert result["artifacts"] == [
        {"id": "obs-" + object_ref["id"], "kind": "observation", "reference": DIGEST}
    ]
    assert len(harness.calls["handle"]) == 1
    converted, ctx, scene = harness.calls["handle"][0]
    assert scene is harness.scene and ctx == context()
    assert converted["length"] == 2.3 and converted["width"] == 1.05 and converted["height"] == 0.36
    assert converted["location"] == [-0.25, 0.01, 0.0]
    assert converted["name"] == "Body" and "owner" not in converted
    text = json.dumps(result, allow_nan=False)
    assert CALLER_ID not in text and SESSION_ID not in text

    defaults = create_primitive.execute_write(
        BOX,
        {"length_mm": 100, "width_mm": 200, "height_mm": 300, "persistence": "bake"},
        context(role="sub"),
        scene=harness.scene,
    )
    assert defaults["ok"] is True
    default_args = harness.calls["handle"][-1][0]
    assert default_args == {
        "length": 0.1,
        "width": 0.2,
        "height": 0.3,
        "location": [0.0, 0.0, 0.0],
    }
    assert defaults["created"]["owner"] is None

    bad_values = [
        {},
        {"length_mm": 1.0, "width_mm": 1.0, "height_mm": 1.0},
        box_args(persistence="keep_live"),
        box_args(persistence=None),
        box_args(length_mm=0), box_args(width_mm=-1), box_args(height_mm=float("nan")),
        box_args(length_mm=float("inf")), box_args(width_mm=True), box_args(height_mm="1"),
        box_args(x_mm=float("nan")), box_args(y_mm=float("-inf")), box_args(z_mm="0"),
        box_args(x_mm=None), box_args(y_mm=True), box_args(name=""), box_args(name="   "),
        box_args(name=5), box_args(name=None),
        box_args(owner="model"), box_args(target={"id": "x"}), box_args(scope="exclusive"),
        box_args(caller={"id": "x", "role": "main"}), box_args(authorized=True),
        box_args(checkpoint={"id": "cp"}), {"length": 1.0, "width": 1.0, "height": 1.0},
    ]
    before = len(harness.calls["handle"])
    for bad in bad_values:
        rejected = create_primitive.execute_write(BOX, bad, context(), scene=harness.scene)
        expect_failure("invalid_params", rejected)
    assert len(harness.calls["handle"]) == before
    wrong_op = create_primitive.execute_write("modeling_cylinder_create", box_args(), context(), scene=harness.scene)
    expect_failure("invalid_params", wrong_op)


def test_trusted_context_authorization_and_scope_are_enforced_before_write(monkeypatch):
    harness = Harness(monkeypatch)
    cases = [
        ("caller_identity_required", context(caller_id=" ")),
        ("caller_identity_required", context(role="admin")),
        ("caller_identity_required", {"caller": None, "session": context()["session"], "scope": dict(EXCLUSIVE)}),
        ("session_required", context(session_fact={})),
        ("session_required", context(session_fact={"id": " ", "active": True, "authorized": True})),
        ("session_not_ready", context(session_fact={"id": SESSION_ID, "active": False, "authorized": True})),
        ("scope_forbidden", context(session_fact={"id": SESSION_ID, "active": True, "authorized": False})),
        ("scope_forbidden", context(scope={"id": SESSION_ID, "kind": "resources", "resources": []})),
        ("scope_forbidden", context(scope={"id": "other", "kind": "exclusive"})),
        ("scope_forbidden", context(scope=None)),
        ("scope_forbidden", {**context(), "checkpoint": {"id": "cp", "verified": True}}),
        ("scope_forbidden", {**context(), "authorization": "granted"}),
    ]
    for code, trusted in cases:
        rejected = create_primitive.execute_write(BOX, box_args(), trusted, scene=harness.scene)
        expect_failure(code, rejected)
    assert harness.calls["handle"] == []
    assert harness.calls["cleanup"] == []

    plan = primitives.build_write_plan(
        BOX,
        {"length": 2.3, "width": 1.05, "height": 0.36, "location": [-0.25, 0.01, 0.0], "name": "Body"},
        PLAN_CONTEXT,
    )
    held = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, plan)
    assert held["ok"] is True
    try:
        conflict = create_primitive.execute_write(BOX, box_args(), context(), scene=harness.scene)
        expect_failure("scope_conflict", conflict)
        assert harness.calls["handle"] == []
    finally:
        guarded_write._COORDINATOR.release(held["token"])


def test_scene_unavailable_and_invalid_plan_are_rejected_without_write(monkeypatch):
    harness = Harness(monkeypatch)
    monkeypatch.setattr(create_primitive.resources, "_scene", lambda value=None: (_ for _ in ()).throw(ModuleNotFoundError("no bpy")))
    missing_scene = create_primitive.execute_write(BOX, box_args(), context())
    expect_failure("unsupported", missing_scene)
    assert harness.calls["handle"] == []

    harness2 = Harness(monkeypatch)
    monkeypatch.setattr(
        create_primitive.primitives,
        "build_write_plan",
        lambda *args, **kwargs: {"verb": BOX, "validated": True, "exclusive_scope": False, "writes": []},
    )
    bad_plan = create_primitive.execute_write(BOX, box_args(), context(), scene=harness2.scene)
    expect_failure("invalid_params", bad_plan)
    assert harness2.calls["handle"] == []


def test_handler_failure_and_unknown_post_state_are_never_reported_as_success(monkeypatch):
    harness = Harness(
        monkeypatch,
        handle_box=lambda args, ctx, scene: {
            "ok": False,
            "committed": False,
            "complete": False,
            "targets": [],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": {"code": "invalid_params", "scene_changed": False, "recovery": "rejected_before_write"},
            "detail": "rejected",
        },
    )
    rejected = create_primitive.execute_write(BOX, box_args(), context(), scene=harness.scene)
    expect_failure("invalid_params", rejected)

    def compensated_failure(args, ctx, scene):
        return {
            "ok": False,
            "committed": False,
            "complete": False,
            "targets": [],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": {"code": "unsupported", "scene_changed": False, "recovery": "compensated"},
            "detail": "observation failed",
        }

    harness2 = Harness(monkeypatch, handle_box=compensated_failure)
    compensated = create_primitive.execute_write(BOX, box_args(), context(), scene=harness2.scene)
    expect_failure("unsupported", compensated, recovery="compensated")

    def changed_but_claimed_unchanged(args, ctx, scene):
        harness3.fp["objects"] = [999]
        return {
            "ok": False,
            "failure": {"code": "invalid_params", "scene_changed": False, "recovery": "rejected_before_write"},
        }

    harness3 = Harness(monkeypatch, handle_box=changed_but_claimed_unchanged)
    unknown = create_primitive.execute_write(BOX, box_args(), context(), scene=harness3.scene)
    expect_failure(
        "modeling_recovery_required",
        unknown,
        recovery="needs_recovery",
        scene_changed="unknown",
    )

    def raising_handler(args, ctx, scene):
        raise RuntimeError("handler crashed before write")

    harness4 = Harness(monkeypatch, handle_box=raising_handler)
    before = create_primitive.execute_write(BOX, box_args(), context(), scene=harness4.scene)
    expect_failure("modeling_recovery_required", before)

    def raising_after_change(args, ctx, scene):
        harness5.fp["objects"] = [101]
        raise RuntimeError("handler crashed after write")

    harness5 = Harness(monkeypatch, handle_box=raising_after_change)
    after = create_primitive.execute_write(BOX, box_args(), context(), scene=harness5.scene)
    expect_failure(
        "modeling_recovery_required",
        after,
        recovery="needs_recovery",
        scene_changed="unknown",
    )

    def lost_reply_submit(actor, plan, trusted, execute):
        execute()
        raise RuntimeError("reply lost")

    harness6 = Harness(monkeypatch)
    monkeypatch.setattr(create_primitive.guarded_write, "submit_coordinated", lost_reply_submit)
    lost = create_primitive.execute_write(BOX, box_args(), context(), scene=harness6.scene)
    expect_failure(
        "modeling_recovery_required",
        lost,
        recovery="needs_recovery",
        scene_changed="unknown",
    )


def test_forged_success_receipts_fail_closed_and_only_clean_this_call_resources(monkeypatch):
    pre_object = ref("object", 1, 0)
    pre_mesh = ref("mesh", 1, 0)
    pre_ob = FakeBlock("Existing", 50)
    pre_mesh_block = FakeBlock("ExistingMesh", 60)
    pre_ob.data = pre_mesh_block
    harness = Harness(monkeypatch)
    harness.scene.objects[pre_ob.name] = pre_ob
    harness.blocks[pre_object["id"]] = FakeResolved(pre_object, pre_ob)
    harness.blocks[pre_mesh["id"]] = FakeResolved(pre_mesh, pre_mesh_block)
    harness.fp = {"objects": [50], "scene_objects": [50], "meshes": [60], "index": "pre"}
    harness.baseline = json.loads(json.dumps(harness.fp))

    def forged_existing(args, ctx, scene):
        return harness.success_result(
            args,
            object_ref=pre_object,
            mesh_ref=pre_mesh,
            create_scene=False,
        )

    harness._handle_box = forged_existing
    rejected = create_primitive.execute_write(BOX, box_args(name="Forged"), context(), scene=harness.scene)
    expect_failure("modeling_recovery_required", rejected)
    assert harness.calls["cleanup"] == []
    assert harness.scene.objects.get("Existing") is pre_ob
    assert harness.blocks[pre_object["id"]].block is pre_ob
    assert harness.blocks[pre_mesh["id"]].block is pre_mesh_block

    mutations = [
        lambda result: result["observations"][0].update(target=dict(pre_object)),
        lambda result: result["observations"][0].update(revisions={}),
        lambda result: result["observations"][0]["data"]["counts"].update(vertices=7),
        lambda result: result["observations"][0]["data"]["bounds"]["size"].__setitem__(0, 9.0),
        lambda result: result["artifacts"][0].update(reference=DIGEST_B),
        lambda result: result["affected"].append(dict(pre_object)),
        lambda result: result.update(persistence="keep_live"),
    ]
    for mutate in mutations:
        harness = Harness(monkeypatch)
        harness._handle_box = lambda args, ctx, scene, mutate=mutate, current=harness: current.success_result(args, mutate=mutate)
        failed = create_primitive.execute_write(BOX, box_args(name="BadBox"), context(), scene=harness.scene)
        expect_failure("modeling_recovery_required", failed, recovery="compensated")
        assert len(harness.calls["cleanup"]) == 1, failed
        call = harness.calls["cleanup"][0]
        assert call["index"] is None
        assert [item["kind"] for item in call["refs"]] == ["mesh", "object"]
        assert call["object_names"] == ["BadBox"]
        assert call["mesh_names"] == ["BadBox"]
        assert harness.scene.objects == {}
        assert harness.blocks == {}

    def cleanup_fails(args, ctx, scene):
        return harness2.success_result(args, counts={"vertices": 7})

    harness2 = Harness(monkeypatch, handle_box=cleanup_fails)
    harness2.cleanup_restores = False
    unrestored = create_primitive.execute_write(BOX, box_args(name="StuckBox"), context(), scene=harness2.scene)
    expect_failure(
        "modeling_recovery_required",
        unrestored,
        recovery="needs_recovery",
        scene_changed="unknown",
    )
    assert len(harness2.calls["cleanup"]) == 1
