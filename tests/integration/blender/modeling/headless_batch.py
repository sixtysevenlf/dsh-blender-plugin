# -*- coding: utf-8 -*-
"""Real Blender 4.2 semantics for controlled headless modeling batches on an empty factory scene."""

import json
import sys
import uuid
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import batch  # noqa: E402

CALLER_ID = "agent-main-real-batch"
ALLOWED_OPS = [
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


def reset_empty_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()
    assert bpy.app.background is True and bpy.app.factory_startup is True
    assert not bpy.data.filepath and len(bpy.context.scene.objects) == 0


def clear_default_factory_objects():
    assert len(bpy.context.scene.objects) == 3, list(bpy.context.scene.objects)
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    resources.reset_session_cache()
    assert len(bpy.context.scene.objects) == 0


def new_output(base, name):
    base.mkdir(parents=True, exist_ok=True)
    target = base / name
    assert not target.exists()
    return target


def box_step(step_id="box"):
    return {
        "id": step_id,
        "op": "modeling_box_create",
        "input": {
            "length_mm": 100.0,
            "width_mm": 60.0,
            "height_mm": 40.0,
            "persistence": "bake",
        },
    }


def simple_box_plan():
    return {"steps": [box_step()]}


def success_plan():
    return {
        "steps": [
            {
                "id": "box",
                "op": "modeling_box_create",
                "input": {
                    "length_mm": 100.0,
                    "width_mm": 60.0,
                    "height_mm": 40.0,
                    "x_mm": 0.0,
                    "y_mm": 0.0,
                    "z_mm": 0.0,
                    "name": "Body",
                    "persistence": "bake",
                },
            },
            {
                "id": "cyl",
                "op": "modeling_cylinder_create",
                "input": {
                    "p0_mm": [200.0, 0.0, 0.0],
                    "p1_mm": [200.0, 0.0, 80.0],
                    "radius_mm": 20.0,
                    "segments": 12,
                    "name": "Post",
                    "persistence": "bake",
                },
            },
            {
                "id": "prism",
                "op": "modeling_prism_create",
                "input": {
                    "profile_mm": [[0.0, 0.0], [40.0, 0.0], [20.0, 30.0]],
                    "axis": "Y",
                    "a0_mm": 0.0,
                    "a1_mm": 20.0,
                    "name": "Wedge",
                    "persistence": "bake",
                },
            },
            {
                "id": "stack",
                "op": "modeling_stack_create",
                "input": {
                    "sections_mm": [
                        {
                            "at": 0.0,
                            "points": [[0.0, 0.0], [30.0, 0.0], [30.0, 20.0], [0.0, 20.0]],
                        },
                        {
                            "at": 40.0,
                            "points": [[5.0, 5.0], [25.0, 5.0], [25.0, 15.0], [5.0, 15.0]],
                        },
                    ],
                    "axis": "Z",
                    "cap": True,
                    "name": "Taper",
                    "persistence": "bake",
                },
            },
            {
                "id": "observe_base",
                "op": "modeling_observe",
                "input": {"targets": [{"$ref": "box.affected.0"}], "view": "base"},
            },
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
                "id": "observe_live",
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
                "id": "stack_list",
                "op": "modeling_modifier_list",
                "input": {"target": {"$ref": "tune.affected.0"}},
            },
            {
                "id": "bake",
                "op": "modeling_modifier_bake",
                "input": {
                    "target": {"$ref": "tune.affected.0"},
                    "modifier": {"$ref": "stack_list.stack.0.modifier"},
                    "persistence": "bake",
                },
            },
            {
                "id": "final_list",
                "op": "modeling_modifier_list",
                "input": {"target": {"$ref": "bake.affected.0"}},
            },
            {
                "id": "final_observe",
                "op": "modeling_observe",
                "input": {"targets": [{"$ref": "bake.affected.0"}], "view": "evaluated"},
            },
        ]
    }


def assert_failure(receipt, stage, code, *, step=None, completed=None):
    text = json.dumps(receipt, ensure_ascii=False, allow_nan=False)
    assert len(text) < 8192, len(text)
    assert receipt["ok"] is False, receipt
    assert receipt["output"] is None, receipt
    assert isinstance(receipt["steps"], int) and isinstance(receipt["completed"], int)
    assert "last_observation" in receipt
    assert receipt["failure"]["stage"] == stage, (stage, receipt["failure"])
    assert receipt["failure"]["code"] == code, (code, receipt["failure"])
    if step is not None:
        assert receipt["failure"].get("step") == step, receipt["failure"]
    if completed is not None:
        assert receipt["completed"] == completed, receipt
    return receipt


def success_batch(base):
    clear_default_factory_objects()
    out = new_output(base, "success")
    plan = success_plan()
    jid = str(uuid.uuid4())
    receipt = batch.run_batch(
        plan,
        caller_id=CALLER_ID,
        job_id=jid,
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS,
    )
    text = json.dumps(receipt, ensure_ascii=False, allow_nan=False)
    assert len(text) < 8192, len(text)
    assert receipt["ok"] is True, receipt
    assert receipt["failure"] is None
    assert receipt["steps"] == 12 and receipt["completed"] == 12
    assert receipt["output"] == "model.blend" and receipt["receipts"] == "receipts.json"
    assert CALLER_ID not in text and jid not in text
    bindings = receipt["bindings"]
    assert bindings["box"] == {"object": "box.affected.0", "mesh": "box.created.mesh"}
    assert bindings["bevel"] == {"object": "bevel.affected.0", "modifier": "bevel.modifier"}
    assert bindings["tune"] == {"object": "tune.affected.0", "modifier": "tune.modifier"}
    assert bindings["stack_list"] == {
        "object": "stack_list.targets.0",
        "modifier": "stack_list.stack.0.modifier",
    }
    assert bindings["bake"] == {"object": "bake.affected.0"}
    assert "modifier" not in bindings["bake"]
    last = receipt["last_observation"]
    assert last["step"] == "final_observe"
    assert last["view"] == "evaluated" and last["coverage"] == "complete"
    assert last["space"] == "world" and last["empty"] is False
    assert len(last["digest"]) == 64 and last["digest"] == last["digest"].lower()
    assert last["target"]["kind"] == "object"
    assert isinstance(last["counts"]["vertices"], int) and last["counts"]["vertices"] > 8
    assert last["bounds"]["size"][0] > 0

    model = out / "model.blend"
    receipts_path = out / "receipts.json"
    assert model.is_file() and model.stat().st_size > 0
    assert receipts_path.is_file() and receipts_path.stat().st_size > 0

    before_model = model.read_bytes()
    before_receipts = receipts_path.read_bytes()
    retry = batch.run_batch(
        success_plan(),
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS,
    )
    assert_failure(retry, "input", "invalid_params", completed=0)
    assert model.read_bytes() == before_model
    assert receipts_path.read_bytes() == before_receipts
    assert sorted(child.name for child in out.iterdir()) == ["model.blend", "receipts.json"]

    raw = json.loads(receipts_path.read_text(encoding="utf-8"))
    assert raw["version"] == 1
    entries = raw["steps"]
    assert [entry["id"] for entry in entries] == [step["id"] for step in plan["steps"]]
    by_id = {entry["id"]: entry["receipt"] for entry in entries}
    expected_counts = {
        "box": {"vertices": 8, "edges": 12, "faces": 6, "triangles": 12},
        "cyl": {"vertices": 24, "edges": 36, "faces": 14, "triangles": 44},
        "prism": {"vertices": 6, "edges": 9, "faces": 5, "triangles": 8},
        "stack": {"vertices": 8, "edges": 12, "faces": 6, "triangles": 12},
    }
    for step_id, counts in expected_counts.items():
        step_receipt = by_id[step_id]
        assert (
            step_receipt["ok"] is True
            and step_receipt["committed"] is True
            and step_receipt["complete"] is True
        )
        observed = step_receipt["observations"][0]["data"]["counts"]
        for key, value in counts.items():
            assert observed.get(key) == value, (step_id, key, observed, counts)
        created = step_receipt["created"]
        assert created["object"] == step_receipt["affected"][0]
        assert created["mesh"] == step_receipt["affected"][1]
        assert set(created) >= {"kind", "object", "mesh", "name", "parameters"}

    base_counts = by_id["observe_base"]["observations"][0]["data"]["counts"]
    assert base_counts["vertices"] == 8 and base_counts["faces"] == 6
    base_digest = by_id["observe_base"]["observations"][0]["digest"]
    bevel_raw = by_id["bevel"]
    live_obs = by_id["observe_live"]["observations"][0]
    assert live_obs["digest"] != base_digest
    assert live_obs["data"]["counts"]["faces"] > base_counts["faces"]
    bevel_mod = bevel_raw["modifier"]
    assert bevel_mod["kind"] == "modifier"
    bevel_obj = bevel_raw["affected"][0]
    assert bevel_obj["revision"] > by_id["box"]["affected"][0]["revision"]
    tune_raw = by_id["tune"]
    tune_mod = tune_raw["modifier"]
    assert tune_mod["id"] == bevel_mod["id"] and tune_mod["revision"] > bevel_mod["revision"]
    assert set(tune_raw["changed"]) == {"segments", "width"}
    tune_obs = tune_raw["observations"][0]
    assert tune_obs["digest"] != live_obs["digest"]
    assert tune_obs["data"]["counts"]["faces"] > live_obs["data"]["counts"]["faces"]
    stack_list = by_id["stack_list"]
    assert stack_list["count"] == 1 and stack_list["committed"] is False
    stack_entry = stack_list["stack"][0]
    assert stack_entry["type"] == "BEVEL" and stack_entry["modifier"] == tune_mod
    assert abs(stack_entry["parameters"]["width_mm"] - 8.0) < 1e-3
    assert stack_entry["parameters"]["segments"] == 3
    bake_raw = by_id["bake"]
    assert bake_raw["persistence"] == "bake" and bake_raw["modifier"] is None
    assert bake_raw["baked_modifier"] == tune_mod and bake_raw["stack"] == []
    assert bake_raw["baked_mesh"]["kind"] == "mesh"
    baked_obj = bake_raw["affected"][0]
    assert baked_obj["revision"] > tune_raw["affected"][0]["revision"]
    bake_obs = bake_raw["observations"][0]
    assert bake_obs["data"]["counts"] == tune_obs["data"]["counts"]
    final_list = by_id["final_list"]
    assert final_list["count"] == 0 and final_list["stack"] == []
    final_obs = by_id["final_observe"]["observations"][0]
    assert final_obs["digest"] == bake_obs["digest"]
    assert final_obs["data"]["counts"] == bake_obs["data"]["counts"]
    assert final_obs["target"] == baked_obj
    assert last["digest"] == final_obs["digest"]
    assert last["target"] == final_obs["target"]
    assert raw["steps"][5]["bindings"] == {
        "object": "bevel.affected.0",
        "modifier": "bevel.modifier",
    }
    return {
        "model_path": str(model),
        "final_counts": final_obs["data"]["counts"],
        "box_ref": by_id["box"]["affected"][0],
    }


def failure_batches(base, old_ref):
    reset_empty_scene()
    existing = base / "existing"
    existing.mkdir()
    sentinel = existing / "keep.txt"
    sentinel.write_text("keep", encoding="utf-8")
    receipt = batch.run_batch(
        simple_box_plan(),
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(existing),
        allowed_ops=ALLOWED_OPS,
    )
    assert_failure(receipt, "input", "invalid_params", completed=0)
    assert sentinel.read_text(encoding="utf-8") == "keep"
    assert not (existing / "model.blend").exists()
    assert not (existing / "receipts.json").exists()
    assert len(bpy.context.scene.objects) == 0

    reset_empty_scene()
    out = new_output(base, "denied")
    receipt = batch.run_batch(
        simple_box_plan(),
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=[op for op in ALLOWED_OPS if op != "modeling_box_create"],
    )
    assert_failure(receipt, "plan", "scope_forbidden", step="box", completed=0)
    assert not out.exists() and len(bpy.context.scene.objects) == 0

    reset_empty_scene()
    out = new_output(base, "unknown")
    receipt = batch.run_batch(
        {"steps": [{"id": "x", "op": "modeling_loft_create", "input": {}}]},
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS + ["modeling_loft_create"],
    )
    assert_failure(receipt, "plan", "unsupported", step="x", completed=0)
    assert not out.exists() and len(bpy.context.scene.objects) == 0

    reset_empty_scene()
    out = new_output(base, "duplicate")
    duplicate_plan = {
        "steps": [
            box_step(),
            {"id": "box", "op": "modeling_box_create", "input": dict(box_step()["input"])},
        ]
    }
    receipt = batch.run_batch(
        duplicate_plan,
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS,
    )
    assert_failure(receipt, "plan", "invalid_params", completed=0)
    assert not out.exists() and len(bpy.context.scene.objects) == 0

    for index, (path, code) in enumerate(
        (("box.__class__", "scope_forbidden"), ("box.affected[0]", "invalid_params"))
    ):
        reset_empty_scene()
        out = new_output(base, "bad-ref-%d" % index)
        bad_plan = {
            "steps": [
                box_step(),
                {
                    "id": "observe",
                    "op": "modeling_observe",
                    "input": {"targets": [{"$ref": path}], "view": "base"},
                },
            ]
        }
        receipt = batch.run_batch(
            bad_plan,
            caller_id=CALLER_ID,
            job_id=str(uuid.uuid4()),
            output_dir=str(out),
            allowed_ops=ALLOWED_OPS,
        )
        assert_failure(receipt, "plan", code, step="observe", completed=0)
        assert not out.exists() and len(bpy.context.scene.objects) == 0

    reset_empty_scene()
    out = new_output(base, "stale")
    stale_plan = {
        "steps": [
            {
                "id": "bevel",
                "op": "modeling_bevel_add",
                "input": {
                    "target": old_ref,
                    "width_mm": 5.0,
                    "segments": 2,
                    "angle_deg": 30.0,
                    "persistence": "keep_live",
                },
            }
        ]
    }
    receipt = batch.run_batch(
        stale_plan,
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS,
    )
    assert_failure(receipt, "plan", "invalid_params", step="bevel", completed=0)
    assert "literal resource reference" in receipt["failure"]["detail"]
    assert not out.exists() and len(bpy.context.scene.objects) == 0

    reset_empty_scene()
    mesh = bpy.data.meshes.new("ManualMesh")
    mesh.from_pydata([(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)], [], [(0, 1, 2)])
    mesh.update()
    manual = bpy.data.objects.new("ManualObject", mesh)
    bpy.context.scene.collection.objects.link(manual)
    out = new_output(base, "nonempty")
    receipt = batch.run_batch(
        simple_box_plan(),
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS,
    )
    assert_failure(receipt, "environment", "scope_forbidden", completed=0)
    assert not out.exists() and len(bpy.context.scene.objects) == 1
    assert bpy.data.objects.get("ManualObject") is manual
    assert manual.get(resources.NAMESPACE) is None
    reset_empty_scene()

    out = new_output(base, "step-failure")
    fail_plan = {
        "steps": [
            box_step(),
            {
                "id": "bevel",
                "op": "modeling_bevel_add",
                "input": {
                    "target": {"$ref": "box.affected.0"},
                    "width_mm": -3.0,
                    "segments": 2,
                    "angle_deg": 30.0,
                    "persistence": "keep_live",
                },
            },
        ]
    }
    receipt = batch.run_batch(
        fail_plan,
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS,
    )
    assert_failure(receipt, "execute", "invalid_params", step="bevel", completed=1)
    assert receipt["steps"] == 2
    assert receipt["failure"]["op"] == "modeling_bevel_add"
    assert receipt["last_observation"]["step"] == "box"
    assert not out.exists()
    assert len(bpy.context.scene.objects) == 1
    reset_empty_scene()

    out = new_output(base, "resolve-failure")
    missing_plan = {
        "steps": [
            box_step(),
            {
                "id": "observe",
                "op": "modeling_observe",
                "input": {"targets": [{"$ref": "box.created.missing"}], "view": "base"},
            },
        ]
    }
    receipt = batch.run_batch(
        missing_plan,
        caller_id=CALLER_ID,
        job_id=str(uuid.uuid4()),
        output_dir=str(out),
        allowed_ops=ALLOWED_OPS,
    )
    assert_failure(receipt, "resolve", "invalid_params", step="observe", completed=1)
    assert "box.created.missing" in receipt["failure"]["detail"]
    assert not out.exists() and len(bpy.context.scene.objects) == 1
    reset_empty_scene()


def verify_saved_model(verification):
    bpy.ops.wm.open_mainfile(filepath=verification["model_path"])
    objects = {ob.name: ob for ob in bpy.data.objects}
    assert len(objects) == 4 and set(objects) >= {"Body", "Post", "Wedge", "Taper"}, set(objects)
    body = objects["Body"]
    assert len(body.modifiers) == 0
    final_counts = verification["final_counts"]
    assert len(body.data.vertices) == final_counts["vertices"], (
        len(body.data.vertices),
        final_counts,
    )
    assert len(body.data.polygons) == final_counts["faces"], (
        len(body.data.polygons),
        final_counts,
    )
    for name in ("Post", "Wedge", "Taper"):
        ob = objects[name]
        assert ob.type == "MESH"
        assert len(ob.data.vertices) > 0 and len(ob.data.polygons) > 0
        assert len(ob.modifiers) == 0


def main():
    base = Path.cwd() / "batch-output"
    verification = success_batch(base)
    failure_batches(base, verification["box_ref"])
    verify_saved_model(verification)
    return {"success": True, "steps": 12, "reopened": True}


if __name__ == "__main__":
    print("HEADLESS_BATCH_OK", json.dumps(main(), sort_keys=True))
