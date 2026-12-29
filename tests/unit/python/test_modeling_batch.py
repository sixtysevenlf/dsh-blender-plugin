# -*- coding: utf-8 -*-
"""Pure unit tests for the controlled headless modeling batch contract (no bpy)."""

import copy
import json
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import batch  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as kernel_dispatch  # noqa: E402

CALLER = "agent-main-real"
ALL_OPS = [
    "modeling_box_create",
    "modeling_cylinder_create",
    "modeling_stack_create",
    "modeling_prism_create",
    "modeling_observe",
    "modeling_bevel_add",
    "modeling_bevel_set",
    "modeling_modifier_list",
    "modeling_modifier_bake",
]
BOX_INPUT = {
    "length_mm": 100.0,
    "width_mm": 60.0,
    "height_mm": 40.0,
    "persistence": "bake",
}
DIGEST_A = "a" * 64
DIGEST_B = "b" * 64
DIGEST_C = "c" * 64
DIGEST_D = "d" * 64


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(str(uuid.uuid4()), kind, revision, generation)


def job_id():
    return str(uuid.uuid4())


def observation(target, *, view="evaluated", digest=DIGEST_A, counts=None, bounds=None):
    return {
        "target": dict(target),
        "view": view,
        "revisions": {target["id"]: target["revision"]},
        "digest": digest,
        "coverage": "complete",
        "data": {
            "space": "world",
            "counts": dict(
                counts
                or {
                    "vertices": 8,
                    "edges": 12,
                    "faces": 6,
                    "triangles": 12,
                    "boundary_edges": 0,
                    "loose_edges": 0,
                    "objects": 1,
                    "instances": 0,
                }
            ),
            "bounds": dict(
                bounds
                or {
                    "min": [0.0, 0.0, 0.0],
                    "max": [1.0, 1.0, 1.0],
                    "size": [1.0, 1.0, 1.0],
                }
            ),
            "empty": False,
        },
    }


def artifact(target, digest=DIGEST_A):
    return [{"id": "obs-" + target["id"], "kind": "observation", "reference": digest}]


def box_receipt(obj=None, mesh=None, digest=DIGEST_A):
    obj = obj or ref("object")
    mesh = mesh or ref("mesh")
    return {
        "ok": True,
        "committed": True,
        "complete": True,
        "targets": [],
        "affected": [dict(obj), dict(mesh)],
        "persistence": "bake",
        "observations": [observation(obj, digest=digest)],
        "artifacts": artifact(obj, digest),
        "failure": None,
        "created": {
            "kind": "box",
            "object": dict(obj),
            "mesh": dict(mesh),
            "name": "Body",
            "owner": None,
            "parameters": {"length": 0.1},
        },
        "plan": {"private": "raw-only"},
        "intent": {"private": "raw-only"},
    }


def forbid_environment(monkeypatch):
    def fail():
        raise AssertionError("environment must not be inspected after input/plan rejection")

    monkeypatch.setattr(batch, "_environment_error", fail)


def enable_headless(monkeypatch):
    calls = []

    def env():
        calls.append(1)
        return None

    monkeypatch.setattr(batch, "_environment_error", env)
    return calls


def plan_reject(monkeypatch, tmp_path, plan, code, *, allowed=None, stage="plan"):
    forbid_environment(monkeypatch)
    out = tmp_path / ("reject-" + uuid.uuid4().hex)
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS if allowed is None else allowed,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False, receipt
    assert receipt["output"] is None and receipt["failure"] is not None, receipt
    assert "steps" in receipt and "completed" in receipt and "last_observation" in receipt
    assert receipt["failure"]["stage"] == stage, (stage, receipt["failure"])
    assert receipt["failure"]["code"] == code, (code, receipt["failure"])
    assert not out.exists(), "rejected batch must not create output_dir"
    return receipt


def test_input_validation_rejects_before_environment(tmp_path, monkeypatch):
    forbid_environment(monkeypatch)
    base_plan = {
        "steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]
    }
    existing = tmp_path / "existing"
    existing.mkdir()
    sentinel = existing / "keep.txt"
    sentinel.write_text("keep", encoding="utf-8")
    cases = [
        (
            dict(caller_id="", job_id=job_id(), output_dir=str(tmp_path / "o1"), allowed_ops=ALL_OPS),
            "caller_identity_required",
        ),
        (
            dict(caller_id="   ", job_id=job_id(), output_dir=str(tmp_path / "o2"), allowed_ops=ALL_OPS),
            "caller_identity_required",
        ),
        (
            dict(caller_id=123, job_id=job_id(), output_dir=str(tmp_path / "o3"), allowed_ops=ALL_OPS),
            "caller_identity_required",
        ),
        (
            dict(caller_id=CALLER, job_id="not-a-uuid", output_dir=str(tmp_path / "o4"), allowed_ops=ALL_OPS),
            "invalid_params",
        ),
        (
            dict(
                caller_id=CALLER,
                job_id=uuid.uuid4().hex,
                output_dir=str(tmp_path / "o5"),
                allowed_ops=ALL_OPS,
            ),
            "invalid_params",
        ),
        (
            dict(caller_id=CALLER, job_id=job_id(), output_dir="relative/out", allowed_ops=ALL_OPS),
            "invalid_params",
        ),
        (
            dict(
                caller_id=CALLER,
                job_id=job_id(),
                output_dir=str(tmp_path / "missing" / "out"),
                allowed_ops=ALL_OPS,
            ),
            "invalid_params",
        ),
        (
            dict(caller_id=CALLER, job_id=job_id(), output_dir=str(existing), allowed_ops=ALL_OPS),
            "invalid_params",
        ),
        (
            dict(
                caller_id=CALLER,
                job_id=job_id(),
                output_dir=str(tmp_path / "o6"),
                allowed_ops="modeling_box_create",
            ),
            "invalid_params",
        ),
        (
            dict(
                caller_id=CALLER,
                job_id=job_id(),
                output_dir=str(tmp_path / "o7"),
                allowed_ops=["modeling_box_create", ""],
            ),
            "invalid_params",
        ),
        (
            dict(
                caller_id=CALLER,
                job_id=job_id(),
                output_dir=str(tmp_path / "o8"),
                allowed_ops=[1],
            ),
            "invalid_params",
        ),
    ]
    for index, (kwargs, code) in enumerate(cases):
        receipt = batch.run_batch(base_plan, **kwargs)
        json.dumps(receipt, allow_nan=False)
        assert receipt["ok"] is False and receipt["output"] is None, (index, receipt)
        assert receipt["failure"]["stage"] == "input", (index, receipt["failure"])
        assert receipt["failure"]["code"] == code, (index, code, receipt["failure"])
        assert receipt["last_observation"] is None
        target = kwargs["output_dir"]
        if isinstance(target, str) and target.startswith(str(tmp_path)):
            assert not Path(target).exists() or Path(target) == existing
    assert sentinel.read_text(encoding="utf-8") == "keep"
    assert not (existing / "model.blend").exists()


def test_plan_validation_rejects_shape_ids_and_limits(tmp_path, monkeypatch):
    def box_step(step_id="box"):
        return {"id": step_id, "op": "modeling_box_create", "input": dict(BOX_INPUT)}

    cases = [
        (None, "invalid_params"),
        ([], "invalid_params"),
        ({}, "invalid_params"),
        ({"steps": [], "extra": 1}, "invalid_params"),
        ({"steps": [], "caller": "x"}, "scope_forbidden"),
        ({"steps": "nope"}, "invalid_params"),
        ({"steps": []}, "invalid_params"),
        ({"steps": [box_step("a" * 33)]}, "invalid_params"),
        ({"steps": [box_step("1bad")]}, "invalid_params"),
        ({"steps": [box_step("bad-id")]}, "invalid_params"),
        ({"steps": [{**box_step(), "caller": "x"}]}, "invalid_params"),
        ({"steps": [{"id": "box", "op": "modeling_box_create"}]}, "invalid_params"),
        ({"steps": [{"id": "box", "op": "modeling_box_create", "input": []}]}, "invalid_params"),
        ({"steps": [box_step(), box_step()]}, "invalid_params"),
    ]
    for plan, code in cases:
        receipt = plan_reject(monkeypatch, tmp_path, plan, code)
        assert receipt["output"] is None


def test_step_count_boundary_is_32(tmp_path, monkeypatch):
    plan32 = {
        "steps": [
            {"id": "box%d" % index, "op": "modeling_box_create", "input": dict(BOX_INPUT)}
            for index in range(32)
        ]
    }
    calls = []

    def stop_environment():
        calls.append(1)
        return ("scope_forbidden", "stop before dispatch")

    monkeypatch.setattr(batch, "_environment_error", stop_environment)
    receipt = batch.run_batch(
        plan32,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(tmp_path / "out32"),
        allowed_ops=ALL_OPS,
    )
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["failure"]["stage"] == "environment"
    assert receipt["failure"]["code"] == "scope_forbidden"
    assert calls == [1] and not (tmp_path / "out32").exists()

    plan33 = {
        "steps": [
            {"id": "box%d" % index, "op": "modeling_box_create", "input": dict(BOX_INPUT)}
            for index in range(33)
        ]
    }
    calls.clear()
    receipt = batch.run_batch(
        plan33,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(tmp_path / "out33"),
        allowed_ops=ALL_OPS,
    )
    assert receipt["failure"]["stage"] == "plan"
    assert receipt["failure"]["code"] == "invalid_params"
    assert calls == [] and not (tmp_path / "out33").exists()


def test_unknown_and_unauthorized_actions_rejected_before_environment(tmp_path, monkeypatch):
    for op in ("modeling_loft_create", "bpy.ops.wm.save_as_mainfile", "python_exec"):
        plan = {"steps": [{"id": "x", "op": op, "input": {}}]}
        receipt = plan_reject(monkeypatch, tmp_path, plan, "unsupported")
        assert receipt["failure"]["step"] == "x" and receipt["failure"]["op"] == op
        assert receipt["completed"] == 0
    box_plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    receipt = plan_reject(monkeypatch, tmp_path, box_plan, "scope_forbidden", allowed=[])
    assert receipt["failure"]["op"] == "modeling_box_create"
    receipt = plan_reject(
        monkeypatch,
        tmp_path,
        box_plan,
        "scope_forbidden",
        allowed=["modeling_observe", "modeling_loft_create"],
    )
    assert receipt["failure"]["step"] == "box"


def test_caller_authority_script_expression_and_literal_refs_are_rejected(tmp_path, monkeypatch):
    def box_plan(input_value):
        return {"steps": [{"id": "box", "op": "modeling_box_create", "input": input_value}]}

    forbidden_inputs = [
        {**BOX_INPUT, "caller": "agent-x"},
        {**BOX_INPUT, "authorized": True},
        {**BOX_INPUT, "script": "import bpy"},
        {**BOX_INPUT, "expression": "1+1"},
        {**BOX_INPUT, "checkpoint": {"id": "x"}},
        {**BOX_INPUT, "recovery": "compensated"},
        {**BOX_INPUT, "metadata": {"nested": {"trusted": True}}},
        {**BOX_INPUT, "owner": "someone"},
    ]
    for value in forbidden_inputs:
        receipt = plan_reject(monkeypatch, tmp_path, box_plan(value), "scope_forbidden")
        assert receipt["completed"] == 0

    literal_ref = {"id": str(uuid.uuid4()), "kind": "object", "revision": 1, "generation": 0}
    bevel_plan = {
        "steps": [
            {"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)},
            {
                "id": "bevel",
                "op": "modeling_bevel_add",
                "input": {
                    "target": literal_ref,
                    "width_mm": 5,
                    "segments": 2,
                    "angle_deg": 30,
                    "persistence": "keep_live",
                },
            },
        ]
    }
    receipt = plan_reject(monkeypatch, tmp_path, bevel_plan, "invalid_params")
    assert "literal resource reference" in receipt["failure"]["detail"]

    for token in (
        {"$ref": "box.affected.0", "extra": 1},
        {"$ref": 4},
        {"$get": "box.affected.0"},
    ):
        plan = {
            "steps": [
                {"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)},
                {
                    "id": "bevel",
                    "op": "modeling_bevel_add",
                    "input": {
                        "target": token,
                        "width_mm": 5,
                        "segments": 2,
                        "angle_deg": 30,
                        "persistence": "keep_live",
                    },
                },
            ]
        }
        plan_reject(monkeypatch, tmp_path, plan, "invalid_params")

    plan_reject(
        monkeypatch,
        tmp_path,
        box_plan({**BOX_INPUT, "name": ("tuple",)}),
        "invalid_params",
    )
    plan_reject(
        monkeypatch,
        tmp_path,
        box_plan({**BOX_INPUT, "length_mm": float("nan")}),
        "invalid_params",
    )


def test_reference_paths_reject_private_forward_self_and_expressions(tmp_path, monkeypatch):
    box_step = {"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}

    def bevel_with_ref(path):
        return {
            "steps": [
                dict(box_step),
                {
                    "id": "bevel",
                    "op": "modeling_bevel_add",
                    "input": {
                        "target": {"$ref": path},
                        "width_mm": 5,
                        "segments": 2,
                        "angle_deg": 30,
                        "persistence": "keep_live",
                    },
                },
            ]
        }

    path_cases = [
        ("box._private", "scope_forbidden"),
        ("box.__class__", "scope_forbidden"),
        ("box.plan.x", "scope_forbidden"),
        ("box.intent.x", "scope_forbidden"),
        ("box.failure.code", "scope_forbidden"),
        ("box.owner", "scope_forbidden"),
        ("box.magic", "invalid_params"),
        ("box.affected[0]", "invalid_params"),
        ("box.affected.0 + 1", "invalid_params"),
        ("box.affected..0", "invalid_params"),
        ("box.affected.-1", "invalid_params"),
        ("box.affected.01", "invalid_params"),
        ("box.affected.1000", "invalid_params"),
        ("box.affected.0.extra.more.x.y.z.q", "invalid_params"),
        ("box", "invalid_params"),
    ]
    for path, code in path_cases:
        receipt = plan_reject(monkeypatch, tmp_path, bevel_with_ref(path), code)
        assert receipt["failure"]["step"] == "bevel"

    self_plan = {
        "steps": [
            {
                "id": "bevel",
                "op": "modeling_bevel_add",
                "input": {
                    "target": {"$ref": "bevel.affected.0"},
                    "width_mm": 5,
                    "segments": 2,
                    "angle_deg": 30,
                    "persistence": "keep_live",
                },
            }
        ]
    }
    plan_reject(monkeypatch, tmp_path, self_plan, "invalid_params")

    future_plan = {
        "steps": [
            {
                "id": "observe",
                "op": "modeling_observe",
                "input": {"targets": [{"$ref": "box.targets.0"}], "view": "base"},
            },
            dict(box_step),
        ]
    }
    plan_reject(monkeypatch, tmp_path, future_plan, "invalid_params")
    plan_reject(monkeypatch, tmp_path, bevel_with_ref("ghost.affected.0"), "invalid_params")

    observe_plan = {
        "steps": [
            dict(box_step),
            {
                "id": "observe",
                "op": "modeling_observe",
                "input": {"targets": [], "view": "base"},
            },
        ]
    }
    plan_reject(monkeypatch, tmp_path, observe_plan, "invalid_params")


class FakeApp:
    def __init__(self, background=True, factory_startup=True):
        self.background = background
        self.factory_startup = factory_startup


class FakeData:
    def __init__(self, filepath=""):
        self.filepath = filepath


class FakeScene:
    def __init__(self, objects=None):
        self.objects = [] if objects is None else objects


def test_environment_problem_requires_background_factory_empty_scene():
    good_app = FakeApp()
    good_data = FakeData()
    good_scene = FakeScene()
    assert batch._environment_problem(good_app, good_data, good_scene) is None
    cases = [
        (FakeApp(background=False), good_data, good_scene, "scope_forbidden"),
        (FakeApp(factory_startup=False), good_data, good_scene, "scope_forbidden"),
        (good_app, FakeData("C:/old/project.blend"), good_scene, "scope_forbidden"),
        (good_app, good_data, FakeScene(objects=[object()]), "scope_forbidden"),
        (good_app, good_data, None, "unsupported"),
        (None, good_data, good_scene, "scope_forbidden"),
    ]
    for app, data, scene, expected in cases:
        problem = batch._environment_problem(app, data, scene)
        assert problem is not None and problem[0] == expected, (expected, problem)
        assert isinstance(problem[1], str) and problem[1]


def test_run_batch_rejects_environment_before_any_dispatch(tmp_path, monkeypatch):
    def execute(*args, **kwargs):
        raise AssertionError("dispatch must not run when environment is rejected")

    monkeypatch.setattr(kernel_dispatch, "execute", execute)
    monkeypatch.setattr(
        batch,
        "_environment_error",
        lambda: ("scope_forbidden", "batch requires an empty factory scene"),
    )
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    out = tmp_path / "out"
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["failure"]["stage"] == "environment"
    assert receipt["failure"]["code"] == "scope_forbidden"
    assert receipt["steps"] == 1 and receipt["completed"] == 0
    assert receipt["last_observation"] is None
    assert not out.exists()


def test_success_batch_uses_bound_dispatch_host_identity_and_saves_outputs(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    monkeypatch.setattr(batch, "_save_mainfile", lambda path: Path(path).write_bytes(b"FAKE_BLEND"))
    captured = []
    box_obj = ref("object")
    box_mesh = ref("mesh")
    live_obj = ref("object", revision=2)
    live_mod = ref("modifier", revision=1)
    tuned_obj = ref("object", revision=3)
    tuned_mod = ref("modifier", revision=2)
    baked_obj = ref("object", revision=4)
    baked_mesh = ref("mesh", revision=2)
    final_counts = {
        "vertices": 56,
        "edges": 84,
        "faces": 54,
        "triangles": 104,
        "boundary_edges": 0,
        "loose_edges": 0,
        "objects": 1,
        "instances": 0,
    }
    final_bounds = {
        "min": [0.0, 0.0, 0.0],
        "max": [0.1, 0.06, 0.04],
        "size": [0.1, 0.06, 0.04],
    }

    def execute(op, args):
        bound = kernel_dispatch._CURRENT.get()
        assert bound is not None and bound._active, "dispatch must run inside a bound call"
        captured.append((op, copy.deepcopy(args), copy.deepcopy(bound.binding_context())))
        if op == "modeling_box_create":
            return box_receipt(box_obj, box_mesh, DIGEST_A)
        if op == "modeling_bevel_add":
            assert args["target"] == box_obj
            return {
                "ok": True,
                "committed": True,
                "complete": True,
                "targets": [dict(box_obj)],
                "affected": [dict(live_obj)],
                "persistence": "keep_live",
                "observations": [observation(live_obj, digest=DIGEST_B)],
                "artifacts": artifact(live_obj, DIGEST_B),
                "failure": None,
                "modifier": dict(live_mod),
                "baked_modifier": None,
                "stack": [
                    {
                        "index": 0,
                        "id": live_mod["id"],
                        "modifier": dict(live_mod),
                        "name": "Bevel",
                        "type": "BEVEL",
                        "enabled": True,
                        "supported": True,
                        "parameters": {"width_mm": 5.0, "segments": 2, "angle_deg": 30.0},
                    }
                ],
                "intent": {"private": "raw-only"},
                "plan": {"private": "raw-only"},
            }
        if op == "modeling_observe":
            target = args["targets"][0]
            digest = DIGEST_D if target == baked_obj else DIGEST_C
            return {
                "ok": True,
                "committed": False,
                "complete": True,
                "targets": [dict(target)],
                "affected": [],
                "persistence": None,
                "observations": [
                    observation(
                        target,
                        view=args["view"],
                        digest=digest,
                        counts=final_counts if target == baked_obj else None,
                        bounds=final_bounds if target == baked_obj else None,
                    )
                ],
                "artifacts": artifact(target, digest),
                "failure": None,
            }
        if op == "modeling_bevel_set":
            assert args["target"] == live_obj and args["modifier"] == live_mod
            return {
                "ok": True,
                "committed": True,
                "complete": True,
                "targets": [dict(live_obj), dict(live_mod)],
                "affected": [dict(tuned_obj), dict(tuned_mod)],
                "persistence": None,
                "observations": [observation(tuned_obj, digest=DIGEST_B)],
                "artifacts": artifact(tuned_obj, DIGEST_B),
                "failure": None,
                "modifier": dict(tuned_mod),
                "changed": ["segments", "width"],
                "stack": [
                    {
                        "index": 0,
                        "id": tuned_mod["id"],
                        "modifier": dict(tuned_mod),
                        "name": "Bevel",
                        "type": "BEVEL",
                        "enabled": True,
                        "supported": True,
                        "parameters": {"width_mm": 8.0, "segments": 3, "angle_deg": 30.0},
                    }
                ],
                "intent": {"private": "raw-only"},
                "plan": {"private": "raw-only"},
            }
        if op == "modeling_modifier_list":
            assert args["target"] == tuned_obj
            return {
                "ok": True,
                "committed": False,
                "complete": True,
                "targets": [dict(tuned_obj)],
                "affected": [],
                "persistence": None,
                "observations": [],
                "artifacts": [],
                "failure": None,
                "stack": [
                    {
                        "index": 0,
                        "id": tuned_mod["id"],
                        "modifier": dict(tuned_mod),
                        "name": "Bevel",
                        "type": "BEVEL",
                        "enabled": True,
                        "supported": True,
                        "parameters": {"width_mm": 8.0, "segments": 3, "angle_deg": 30.0},
                    }
                ],
                "count": 1,
            }
        if op == "modeling_modifier_bake":
            assert args["target"] == tuned_obj and args["modifier"] == tuned_mod
            return {
                "ok": True,
                "committed": True,
                "complete": True,
                "targets": [dict(tuned_obj), dict(tuned_mod)],
                "affected": [dict(baked_obj), dict(tuned_mod)],
                "persistence": "bake",
                "observations": [
                    observation(
                        baked_obj, digest=DIGEST_B, counts=final_counts, bounds=final_bounds
                    )
                ],
                "artifacts": artifact(baked_obj, DIGEST_B),
                "failure": None,
                "modifier": None,
                "baked_modifier": dict(tuned_mod),
                "baked_mesh": dict(baked_mesh),
                "stack": [],
                "intent": {"private": "raw-only"},
                "plan": {"private": "raw-only"},
            }
        raise AssertionError("unexpected op: " + op)

    monkeypatch.setattr(kernel_dispatch, "execute", execute)
    plan = {
        "steps": [
            {"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)},
            {
                "id": "bevel",
                "op": "modeling_bevel_add",
                "input": {
                    "target": {"$ref": "box.affected.0"},
                    "width_mm": 5.0,
                    "segments": 2,
                    "angle_deg": 30.0,
                    "persistence": "keep_live",
                },
            },
            {
                "id": "observe",
                "op": "modeling_observe",
                "input": {"targets": [{"$ref": "bevel.affected.0"}], "view": "evaluated"},
            },
            {
                "id": "tune",
                "op": "modeling_bevel_set",
                "input": {
                    "target": {"$ref": "bevel.affected.0"},
                    "modifier": {"$ref": "bevel.modifier"},
                    "width_mm": 8.0,
                    "segments": 3,
                },
            },
            {
                "id": "list",
                "op": "modeling_modifier_list",
                "input": {"target": {"$ref": "tune.affected.0"}},
            },
            {
                "id": "bake",
                "op": "modeling_modifier_bake",
                "input": {
                    "target": {"$ref": "tune.affected.0"},
                    "modifier": {"$ref": "list.stack.0.modifier"},
                    "persistence": "bake",
                },
            },
            {
                "id": "final_observe",
                "op": "modeling_observe",
                "input": {"targets": [{"$ref": "bake.affected.0"}], "view": "evaluated"},
            },
        ]
    }
    out = tmp_path / "batch-out"
    jid = job_id()
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=jid,
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    text = json.dumps(receipt, ensure_ascii=False, allow_nan=False)
    assert len(text) < 8192, len(text)
    assert receipt["ok"] is True, receipt
    assert receipt["steps"] == 7 and receipt["completed"] == 7
    assert receipt["output"] == "model.blend" and receipt["receipts"] == "receipts.json"
    assert receipt["failure"] is None
    assert CALLER not in text and jid not in text
    assert "raw-only" not in text and "plan" not in text
    assert receipt["bindings"] == {
        "box": {"object": "box.affected.0", "mesh": "box.created.mesh"},
        "bevel": {"object": "bevel.affected.0", "modifier": "bevel.modifier"},
        "observe": {"object": "observe.targets.0"},
        "tune": {"object": "tune.affected.0", "modifier": "tune.modifier"},
        "list": {"object": "list.targets.0", "modifier": "list.stack.0.modifier"},
        "bake": {"object": "bake.affected.0"},
        "final_observe": {"object": "final_observe.targets.0"},
    }
    last = receipt["last_observation"]
    assert last["step"] == "final_observe" and last["target"] == baked_obj
    assert last["view"] == "evaluated" and last["digest"] == DIGEST_D
    assert last["counts"] == final_counts and last["bounds"] == final_bounds
    assert last["empty"] is False and last["space"] == "world"
    assert [item[0] for item in captured] == [
        "modeling_box_create",
        "modeling_bevel_add",
        "modeling_observe",
        "modeling_bevel_set",
        "modeling_modifier_list",
        "modeling_modifier_bake",
        "modeling_observe",
    ]
    for op, _args, context in captured:
        assert context["caller"] == {"id": CALLER, "role": "main"}
        assert context["session"] == {"id": jid, "active": True, "authorized": True}
        if op in ("modeling_observe", "modeling_modifier_list"):
            assert set(context) == {"caller", "session"}
        else:
            assert context["scope"] == {"id": jid, "kind": "exclusive"}
            assert set(context) == {"caller", "session", "scope"}
    assert captured[-1][1]["targets"] == [baked_obj]
    assert captured[1][1]["target"] == box_obj
    assert captured[2][1]["targets"] == [live_obj]
    assert captured[3][1]["modifier"] == live_mod
    assert captured[5][1]["modifier"] == tuned_mod
    assert (out / "model.blend").read_bytes() == b"FAKE_BLEND"
    payload = json.loads((out / "receipts.json").read_text(encoding="utf-8"))
    assert payload["version"] == 1
    assert [item["id"] for item in payload["steps"]] == [step["id"] for step in plan["steps"]]
    raw_box = payload["steps"][0]["receipt"]
    assert raw_box["plan"] == {"private": "raw-only"}
    assert raw_box["created"]["owner"] is None
    assert payload["steps"][1]["bindings"] == {
        "object": "bevel.affected.0",
        "modifier": "bevel.modifier",
    }


def test_action_failure_mid_batch_returns_failure_and_no_outputs(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    saved = []
    monkeypatch.setattr(batch, "_save_mainfile", lambda path: saved.append(path))
    box_obj = ref("object")
    box_mesh = ref("mesh")
    calls = []

    def execute(op, args):
        calls.append(op)
        if op == "modeling_box_create":
            return box_receipt(box_obj, box_mesh)
        return {
            "ok": False,
            "committed": False,
            "complete": False,
            "targets": [],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": {
                "code": "modeling_revision_conflict",
                "scene_changed": False,
                "recovery": "rejected_before_write",
            },
            "detail": "stale target revision",
        }

    monkeypatch.setattr(kernel_dispatch, "execute", execute)
    plan = {
        "steps": [
            {"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)},
            {
                "id": "bevel",
                "op": "modeling_bevel_add",
                "input": {
                    "target": {"$ref": "box.affected.0"},
                    "width_mm": 5.0,
                    "segments": 2,
                    "angle_deg": 30.0,
                    "persistence": "keep_live",
                },
            },
        ]
    }
    out = tmp_path / "out"
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None and receipt["failure"] is not None
    assert receipt["steps"] == 2 and receipt["completed"] == 1
    assert receipt["failure"]["stage"] == "execute"
    assert receipt["failure"]["code"] == "modeling_revision_conflict"
    assert receipt["failure"]["step"] == "bevel" and receipt["failure"]["step_index"] == 1
    assert receipt["failure"]["op"] == "modeling_bevel_add"
    assert receipt["failure"]["detail"] == "stale target revision"
    assert receipt["failure"]["scene_changed"] is False
    assert receipt["failure"]["recovery"] == "rejected_before_write"
    assert receipt["last_observation"]["step"] == "box"
    assert calls == ["modeling_box_create", "modeling_bevel_add"]
    assert saved == [] and not out.exists()


def test_missing_reference_field_is_rejected_before_that_action_dispatches(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    saved = []
    monkeypatch.setattr(batch, "_save_mainfile", lambda path: saved.append(path))
    box_obj = ref("object")
    box_mesh = ref("mesh")
    calls = []

    def execute(op, args):
        calls.append(op)
        return box_receipt(box_obj, box_mesh)

    monkeypatch.setattr(kernel_dispatch, "execute", execute)
    plan = {
        "steps": [
            {"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)},
            {
                "id": "observe",
                "op": "modeling_observe",
                "input": {"targets": [{"$ref": "box.created.missing"}], "view": "base"},
            },
        ]
    }
    out = tmp_path / "out"
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["steps"] == 2 and receipt["completed"] == 1
    assert receipt["failure"]["stage"] == "resolve"
    assert receipt["failure"]["code"] == "invalid_params"
    assert receipt["failure"]["step"] == "observe" and receipt["failure"]["step_index"] == 1
    assert receipt["failure"]["op"] == "modeling_observe"
    assert "box.created.missing" in receipt["failure"]["detail"]
    assert receipt["last_observation"]["step"] == "box"
    assert calls == ["modeling_box_create"]
    assert saved == [] and not out.exists()


def test_unexpected_dispatch_exception_is_reported_as_failure(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    saved = []
    monkeypatch.setattr(batch, "_save_mainfile", lambda path: saved.append(path))

    def explode(op, args):
        raise RuntimeError("driver exploded")

    monkeypatch.setattr(kernel_dispatch, "execute", explode)
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    out = tmp_path / "out"
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["steps"] == 1 and receipt["completed"] == 0
    assert receipt["failure"]["stage"] == "execute"
    assert receipt["failure"]["code"] == "modeling_recovery_required"
    assert "driver exploded" in receipt["failure"]["detail"]
    assert receipt["failure"]["step"] == "box"
    assert saved == [] and not out.exists()


def test_malformed_success_receipt_is_not_treated_as_success(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    saved = []
    monkeypatch.setattr(batch, "_save_mainfile", lambda path: saved.append(path))
    obj = ref("object")
    mesh = ref("mesh")

    def malformed(op, args):
        return {
            "ok": True,
            "committed": False,
            "complete": True,
            "targets": [],
            "affected": [obj, mesh],
            "persistence": "bake",
            "observations": [],
            "artifacts": [],
            "failure": None,
        }

    monkeypatch.setattr(kernel_dispatch, "execute", malformed)
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    out = tmp_path / "out"
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["failure"]["stage"] == "execute"
    assert receipt["failure"]["code"] == "unsupported"
    assert "receipt" in receipt["failure"]["detail"]
    assert receipt["completed"] == 0
    assert saved == [] and not out.exists()


def test_save_failure_cleans_directory_and_does_not_leave_model(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    box_obj = ref("object")
    box_mesh = ref("mesh")
    monkeypatch.setattr(
        kernel_dispatch, "execute", lambda op, args: box_receipt(box_obj, box_mesh)
    )

    def fail_save(path):
        Path(path).write_bytes(b"PARTIAL")
        raise RuntimeError("disk full")

    monkeypatch.setattr(batch, "_save_mainfile", fail_save)
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    out = tmp_path / "out"
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["failure"]["stage"] == "save"
    assert receipt["failure"]["code"] == "batch_save_failed"
    assert "disk full" in receipt["failure"]["detail"]
    assert receipt["steps"] == 1 and receipt["completed"] == 1
    assert receipt["last_observation"]["step"] == "box"
    assert not out.exists()


def test_existing_output_directory_is_never_overwritten(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    box_obj = ref("object")
    box_mesh = ref("mesh")
    out = tmp_path / "out"

    def execute(op, args):
        out.mkdir()
        (out / "sentinel.txt").write_text("keep", encoding="utf-8")
        return box_receipt(box_obj, box_mesh)

    monkeypatch.setattr(kernel_dispatch, "execute", execute)
    save_calls = []
    monkeypatch.setattr(batch, "_save_mainfile", lambda path: save_calls.append(path))
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["failure"]["stage"] == "save"
    assert receipt["failure"]["code"] == "invalid_params"
    assert save_calls == []
    assert (out / "sentinel.txt").read_text(encoding="utf-8") == "keep"
    assert not (out / "model.blend").exists()
    assert not (out / "receipts.json").exists()


def test_compact_receipt_excludes_raw_geometry_and_stays_small(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    monkeypatch.setattr(batch, "_save_mainfile", lambda path: Path(path).write_bytes(b"FAKE"))
    obj = ref("object")
    mesh = ref("mesh")
    receipt_value = box_receipt(obj, mesh)
    huge = receipt_value["observations"][0]
    huge["data"]["vertices"] = [[1.0, 2.0, 3.0] for _ in range(1500)]
    huge["data"]["faces"] = [[0, 1, 2] for _ in range(1500)]
    receipt_value["observations"] = [huge]
    monkeypatch.setattr(kernel_dispatch, "execute", lambda op, args: receipt_value)
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    out = tmp_path / "out"
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    text = json.dumps(receipt, ensure_ascii=False, allow_nan=False)
    assert receipt["ok"] is True
    assert len(text) < 3000, len(text)
    assert "1.0,2.0,3.0" not in text
    assert receipt["last_observation"]["counts"]["vertices"] == 8
    assert receipt["last_observation"]["bounds"]["size"] == [1.0, 1.0, 1.0]
    raw = json.loads((out / "receipts.json").read_text(encoding="utf-8"))
    assert len(raw["steps"][0]["receipt"]["observations"][0]["data"]["vertices"]) == 1500


def test_save_race_preserves_foreign_receipts_file(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    box_obj = ref("object")
    box_mesh = ref("mesh")
    monkeypatch.setattr(
        kernel_dispatch, "execute", lambda op, args: box_receipt(box_obj, box_mesh)
    )
    out = tmp_path / "out"

    def save_with_foreign_receipts(path):
        Path(path).write_bytes(b"OUR_PARTIAL")
        (Path(path).parent / "receipts.json").write_text("FOREIGN", encoding="utf-8")

    monkeypatch.setattr(batch, "_save_mainfile", save_with_foreign_receipts)
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["failure"]["stage"] == "save"
    foreign = out / "receipts.json"
    assert foreign.is_file() and foreign.read_text(encoding="utf-8") == "FOREIGN"
    assert not (out / "model.blend").exists()


def test_save_race_preserves_foreign_model_file(tmp_path, monkeypatch):
    enable_headless(monkeypatch)
    box_obj = ref("object")
    box_mesh = ref("mesh")
    monkeypatch.setattr(
        kernel_dispatch, "execute", lambda op, args: box_receipt(box_obj, box_mesh)
    )
    out = tmp_path / "out"

    def save_with_foreign_model(path):
        Path(path).write_bytes(b"OUR_PARTIAL")
        (Path(path).parent / "model.blend").write_bytes(b"FOREIGN_MODEL")

    monkeypatch.setattr(batch, "_save_mainfile", save_with_foreign_model)
    plan = {"steps": [{"id": "box", "op": "modeling_box_create", "input": dict(BOX_INPUT)}]}
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER,
        job_id=job_id(),
        output_dir=str(out),
        allowed_ops=ALL_OPS,
    )
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False and receipt["output"] is None
    assert receipt["failure"]["stage"] == "save"
    foreign = out / "model.blend"
    assert foreign.is_file() and foreign.read_bytes() == b"FOREIGN_MODEL"
    assert not (out / "receipts.json").exists()
