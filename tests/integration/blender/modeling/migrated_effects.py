# -*- coding: utf-8 -*-
"""Real Blender 4.2.23 protected modeling effect interface: guarded plans, checkpoints and recovery."""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
SCRIPT_DIR = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import modifier_family_live as family  # noqa: E402
from dsh_blender_runtime.modeling import effects, observe, recovery, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.actions import guarded_write, protected_effects  # noqa: E402

SESSION_ID = "protected-session-1"
CALLER_ID = "protected-agent-main"
LARGE_KEYS = ("vertices", "edges", "faces", "material_indices", "normals")


def read_trusted(role="main"):
    return {
        "caller": {"id": CALLER_ID, "role": role},
        "session": {"id": SESSION_ID, "active": True, "authorized": True},
        "scope": None,
        "checkpoint": None,
    }


def write_trusted(role="main", scope="exclusive", active=True, authorized=True, checkpoint=None):
    scope_value = {"id": SESSION_ID, "kind": "exclusive"} if scope == "exclusive" else scope
    return {
        "caller": {"id": CALLER_ID, "role": role},
        "session": {"id": SESSION_ID, "active": active, "authorized": authorized},
        "scope": scope_value,
        "checkpoint": checkpoint,
    }


def call(op, value, *, trusted=None, scene=None):
    return protected_effects.execute(op, value, trusted, scene=scene)


def backup_blocks():
    return [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]


def assert_clean(scene):
    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    state = recovery.list_recovery_states(scene=scene)
    assert state["status"] == "clean", state
    assert state["checkpoints"] == [] and state["tainted"] == [], state


def assert_failure(result, op, code, *, recovery_state="rejected_before_write", scene_changed=False):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False, (op, result)
    assert result["failure"] == {
        "code": code,
        "scene_changed": scene_changed,
        "recovery": recovery_state,
    }, (op, result["failure"])
    assert result["affected"] == [] and result["observations"] == [] and result["artifacts"] == [], (op, result)
    assert code in effects.EFFECT_DECLARED_ERRORS.get(op, set()), (op, code)
    return result


def assert_write_success(result, op, persistence, old_target_ref):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, (op, result)
    assert result["failure"] is None
    assert result["persistence"] == persistence, (op, persistence, result["persistence"])
    assert result["targets"] and result["targets"][0] == old_target_ref, (op, result["targets"])
    assert result["affected"], (op, result)
    primary = result["affected"][0]
    assert primary["id"] == old_target_ref["id"] and primary["kind"] == "object", (op, primary)
    assert primary["revision"] > old_target_ref["revision"], (op, old_target_ref, primary)
    assert result["observations"], (op, result)
    observation = result["observations"][0]
    assert observation["target"] == primary
    assert observation["view"] == "evaluated" and observation["coverage"] == "complete"
    assert observation["revisions"][primary["id"]] == primary["revision"]
    assert len(observation["digest"]) == 64 and observation["digest"] == observation["digest"].lower()
    assert "counts" in observation["data"], observation["data"]
    for key in LARGE_KEYS:
        assert key not in observation["data"], key
    assert result["artifacts"] == [
        {"id": "obs-" + primary["id"], "kind": "observation", "reference": observation["digest"]}
    ], result["artifacts"]
    return result


def assert_read_success(result, op, target_ref):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True and result["committed"] is False and result["complete"] is True, (op, result)
    assert result["failure"] is None
    assert result["targets"] == [target_ref] and result["affected"] == []
    assert result["persistence"] is None and result["observations"] == [] and result["artifacts"] == []
    return result


def snapshot(ob, mesh):
    return {
        "name": ob.name,
        "location": [round(value, 6) for value in ob.location],
        "custom": {key: ob[key] for key in ob.keys()},
        "modifiers": [(item.name, item.type, bool(item.show_viewport)) for item in ob.modifiers],
        "vertices": [tuple(round(coord, 6) for coord in vertex.co) for vertex in mesh.vertices],
        "polygons": [tuple(polygon.vertices) for polygon in mesh.polygons],
        "mesh_custom": {key: mesh[key] for key in mesh.keys()},
    }


def run_family(effect):
    make_params, set_params, geometry_check = family.FAMILIES[effect]
    family.reset()
    scene = bpy.context.scene
    mesh = family.box_mesh(effect + "Mesh")
    ob = family.link_object(effect + "Object", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    cutter_ref = None
    if effect == "boolean":
        cutter_mesh = family.box_mesh("CutterMesh", (0.5, 0.0, 0.0))
        cutter = family.link_object("Cutter", cutter_mesh)
        resources.adopt(cutter_mesh, "mesh")
        cutter_ref = resources.adopt(cutter, "object")
    base_digest = observe.observe(obj_ref, "base")["digest"]
    listed = call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=read_trusted(), scene=scene)
    assert_read_success(listed, effects.EFFECT_LIST, obj_ref)
    assert listed["stack"] == [] and listed["count"] == 0
    add_args = {
        "target": obj_ref,
        "effect": effect,
        "parameters": make_params(cutter_ref),
        "persistence": "keep_live",
    }
    added = call(effects.EFFECT_ADD, add_args, trusted=write_trusted(), scene=scene)
    assert_write_success(added, effects.EFFECT_ADD, "keep_live", obj_ref)
    assert_clean(scene)
    obj_ref = added["affected"][0]
    mod_ref = added["modifier"]
    assert mod_ref["kind"] == "modifier" and mod_ref["revision"] == 1
    added_digest = added["observations"][0]["digest"]
    assert added_digest != base_digest
    family.assert_matches_truth(added["observations"][0], family.evaluated_truth(ob))
    family.assert_base_unchanged(ob, obj_ref, base_digest)
    listed = call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=read_trusted(), scene=scene)
    entry = listed["stack"][0]
    assert entry["modifier"] == mod_ref and entry["effect"] == effect and entry["enabled"] is True
    changed = call(
        effects.EFFECT_SET,
        {"target": obj_ref, "modifier": mod_ref, "parameters": set_params},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(changed, effects.EFFECT_SET, None, obj_ref)
    assert_clean(scene)
    obj_ref = changed["affected"][0]
    mod_ref = changed["affected"][1]
    assert mod_ref["revision"] == 2 and changed["effect"] == effect
    changed_digest = changed["observations"][0]["digest"]
    assert changed_digest != added_digest
    family.assert_matches_truth(changed["observations"][0], family.evaluated_truth(ob))
    geometry_check(changed["observations"][0], added["observations"][0])
    family.assert_base_unchanged(ob, obj_ref, base_digest)
    disabled = call(
        effects.EFFECT_ENABLE,
        {"target": obj_ref, "modifier": mod_ref, "enabled": False},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(disabled, effects.EFFECT_ENABLE, None, obj_ref)
    assert_clean(scene)
    obj_ref, mod_ref = disabled["affected"][0], disabled["affected"][1]
    assert disabled["observations"][0]["data"]["counts"]["vertices"] == family.BASE_COUNTS["vertices"]
    assert disabled["observations"][0]["data"]["counts"]["faces"] == family.BASE_COUNTS["faces"]
    enabled = call(
        effects.EFFECT_ENABLE,
        {"target": obj_ref, "modifier": mod_ref, "enabled": True},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(enabled, effects.EFFECT_ENABLE, None, obj_ref)
    assert_clean(scene)
    obj_ref, mod_ref = enabled["affected"][0], enabled["affected"][1]
    assert enabled["observations"][0]["digest"] == changed_digest
    removed = call(
        effects.EFFECT_REMOVE,
        {"target": obj_ref, "modifier": mod_ref},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(removed, effects.EFFECT_REMOVE, None, obj_ref)
    assert_clean(scene)
    obj_ref = removed["affected"][0]
    assert removed["stack"] == [] and removed["modifier"] is None
    assert removed["removed_modifier"] == mod_ref
    family.assert_missing(mod_ref)
    family.assert_base_unchanged(ob, obj_ref, base_digest)
    if cutter_ref is not None:
        family.assert_resolves(cutter_ref)
    return {
        "added_faces": added["observations"][0]["data"]["counts"]["faces"],
        "changed_faces": changed["observations"][0]["data"]["counts"]["faces"],
        "removed": True,
    }


def six_effect_families_protected():
    summary = {}
    for effect in ("bevel", "boolean", "subdivision_surface", "solidify", "mirror", "array"):
        summary[effect] = run_family(effect)
    return summary


def mixed_stack_bake_and_param_isolation():
    family.reset()
    scene = bpy.context.scene
    mesh = family.box_mesh("StackMesh")
    ob = family.link_object("StackObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    base_digest = observe.observe(obj_ref, "base")["digest"]
    added = {}
    steps = (
        ("bevel", {"width_mm": 50.0, "segments": 1, "angle_deg": 30.0}),
        ("solidify", {"thickness_mm": 100.0}),
        ("array", {"count": 2}),
        ("subdivision_surface", {"levels": 1}),
        ("mirror", {"axes": ["x"]}),
    )
    for effect, parameters in steps:
        result = call(
            effects.EFFECT_ADD,
            {"target": obj_ref, "effect": effect, "parameters": parameters, "persistence": "keep_live"},
            trusted=write_trusted(),
            scene=scene,
        )
        assert_write_success(result, effects.EFFECT_ADD, "keep_live", obj_ref)
        assert_clean(scene)
        obj_ref = result["affected"][0]
        added[effect] = result
    first_only = added["bevel"]["observations"][0]
    gn_modifier = ob.modifiers.new("DownstreamGN", "NODES")
    gn_modifier.node_group = family.make_gn_tree()
    gn_ref = resources.adopt_modifier(ob, gn_modifier)
    refs = {effect: result["modifier"] for effect, result in added.items()}
    refs["gn"] = gn_ref
    listed = call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=read_trusted(), scene=scene)
    assert_read_success(listed, effects.EFFECT_LIST, obj_ref)
    expected_types = ["BEVEL", "SOLIDIFY", "ARRAY", "SUBSURF", "MIRROR", "NODES"]
    assert [entry["type"] for entry in listed["stack"]] == expected_types
    order = ["bevel", "solidify", "array", "subdivision_surface", "mirror", "gn"]
    assert [entry["modifier"] for entry in listed["stack"]] == [refs[key] for key in order]
    assert listed["stack"][5]["supported"] is False and listed["stack"][5]["parameters"] is None
    observation = observe.observe(obj_ref, "evaluated")
    family.assert_matches_truth(observation, family.evaluated_truth(ob))
    gn_modifier.show_viewport = False
    without_gn = family.evaluated_truth(ob)
    gn_modifier.show_viewport = True
    assert observation["data"]["bounds"]["min"][0] - without_gn["bounds"]["min"][0] >= 0.25 - 1e-4
    for key, expected in without_gn["counts"].items():
        assert observation["data"]["counts"][key] == expected, (key, observation["data"]["counts"], without_gn["counts"])
    family.assert_base_unchanged(ob, obj_ref, base_digest)
    digest_after_setup = observation["digest"]
    array_ref = listed["stack"][2]["modifier"]
    before_refs = {
        key: listed["stack"][index]["modifier"]
        for index, key in enumerate(("bevel", "solidify", "array", "subdivision_surface", "mirror"))
    }
    changed = call(
        effects.EFFECT_SET,
        {"target": obj_ref, "modifier": array_ref, "parameters": {"count": 3}},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(changed, effects.EFFECT_SET, None, obj_ref)
    assert_clean(scene)
    obj_ref = changed["affected"][0]
    new_array_ref = changed["affected"][1]
    assert new_array_ref["revision"] == array_ref["revision"] + 1
    for key in ("bevel", "solidify", "subdivision_surface", "mirror"):
        family.assert_resolves(before_refs[key])
        assert resources.resolve(before_refs[key]).ref == before_refs[key]
    family.assert_matches_truth(changed["observations"][0], family.evaluated_truth(ob))
    assert changed["observations"][0]["digest"] != digest_after_setup
    assert changed["observations"][0]["data"]["counts"]["vertices"] > observation["data"]["counts"]["vertices"]
    family.assert_base_unchanged(ob, obj_ref, base_digest)
    refs["array"] = new_array_ref
    digest_after_set = changed["observations"][0]["digest"]
    subdiv_ref = refs["subdivision_surface"]
    disabled = call(
        effects.EFFECT_ENABLE,
        {"target": obj_ref, "modifier": subdiv_ref, "enabled": False},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(disabled, effects.EFFECT_ENABLE, None, obj_ref)
    assert_clean(scene)
    obj_ref, subdiv_ref = disabled["affected"][0], disabled["affected"][1]
    family.assert_matches_truth(disabled["observations"][0], family.evaluated_truth(ob))
    enabled = call(
        effects.EFFECT_ENABLE,
        {"target": obj_ref, "modifier": subdiv_ref, "enabled": True},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(enabled, effects.EFFECT_ENABLE, None, obj_ref)
    assert_clean(scene)
    obj_ref, subdiv_ref = enabled["affected"][0], enabled["affected"][1]
    assert enabled["observations"][0]["digest"] == digest_after_set
    refs["subdivision_surface"] = subdiv_ref
    mirror_ref = refs["mirror"]
    moved = call(
        effects.EFFECT_MOVE,
        {"target": obj_ref, "modifier": mirror_ref, "index": 1},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(moved, effects.EFFECT_MOVE, None, obj_ref)
    assert_clean(scene)
    obj_ref, mirror_ref = moved["affected"][0], moved["affected"][1]
    listed = call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=read_trusted(), scene=scene)
    assert [entry["type"] for entry in listed["stack"]] == ["BEVEL", "MIRROR", "SOLIDIFY", "ARRAY", "SUBSURF", "NODES"]
    family.assert_matches_truth(moved["observations"][0], family.evaluated_truth(ob))
    restored = call(
        effects.EFFECT_MOVE,
        {"target": obj_ref, "modifier": mirror_ref, "index": 4},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(restored, effects.EFFECT_MOVE, None, obj_ref)
    assert_clean(scene)
    obj_ref, mirror_ref = restored["affected"][0], restored["affected"][1]
    assert restored["observations"][0]["digest"] == digest_after_set
    refs["mirror"] = mirror_ref
    bevel_ref = refs["bevel"]
    baked = call(
        effects.EFFECT_BAKE,
        {"target": obj_ref, "modifier": bevel_ref, "persistence": "bake"},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(baked, effects.EFFECT_BAKE, "bake", obj_ref)
    assert_clean(scene)
    obj_ref = baked["affected"][0]
    assert baked["baked_modifier"] == bevel_ref and baked["modifier"] is None
    assert [entry["type"] for entry in baked["stack"]] == ["SOLIDIFY", "ARRAY", "SUBSURF", "MIRROR", "NODES"]
    family.assert_missing(bevel_ref)
    for key in ("solidify", "array", "subdivision_surface", "mirror", "gn"):
        family.assert_resolves(refs[key])
    base = observe.observe(obj_ref, "base")
    assert base["digest"] == first_only["digest"]
    assert base["data"]["counts"] == first_only["data"]["counts"]
    family.assert_matches_truth(baked["observations"][0], family.evaluated_truth(ob))
    solidify_ref = baked["stack"][0]["modifier"]
    thickness = call(
        effects.EFFECT_SET,
        {"target": obj_ref, "modifier": solidify_ref, "parameters": {"thickness_mm": 200.0}},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(thickness, effects.EFFECT_SET, None, obj_ref)
    assert_clean(scene)
    obj_ref = thickness["affected"][0]
    new_solidify_ref = thickness["affected"][1]
    assert new_solidify_ref["revision"] == solidify_ref["revision"] + 1
    for key in ("array", "subdivision_surface", "mirror", "gn"):
        family.assert_resolves(refs[key])
    assert observe.observe(obj_ref, "base")["digest"] == base["digest"]
    family.assert_matches_truth(thickness["observations"][0], family.evaluated_truth(ob))
    remove_subdiv = thickness["stack"][2]["modifier"]
    removed = call(
        effects.EFFECT_REMOVE,
        {"target": obj_ref, "modifier": remove_subdiv},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(removed, effects.EFFECT_REMOVE, None, obj_ref)
    assert_clean(scene)
    obj_ref = removed["affected"][0]
    assert [entry["type"] for entry in removed["stack"]] == ["SOLIDIFY", "ARRAY", "MIRROR", "NODES"]
    family.assert_missing(remove_subdiv)
    assert observe.observe(obj_ref, "base")["digest"] == base["digest"]
    family.assert_matches_truth(removed["observations"][0], family.evaluated_truth(ob))
    return {
        "mixed_stack": True,
        "gn_downstream": True,
        "baked_digest": base["digest"],
        "remaining": len(removed["stack"]),
    }


def shared_coordinated_plan_and_read_no_submit():
    family.reset()
    scene = bpy.context.scene
    mesh = family.box_mesh("SpyMesh")
    ob = family.link_object("SpyObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    submits = []
    begins = []
    original_submit = guarded_write.submit_coordinated
    original_begin = recovery.begin_scoped_transaction

    def submit_spy(actor, plan, trusted, execute):
        submits.append(
            {
                "actor": dict(actor),
                "verb": plan.get("verb"),
                "validated": plan.get("validated"),
                "writes": list(plan.get("writes") or []),
                "deletes": list(plan.get("deletes") or []),
            }
        )
        return original_submit(actor, plan, trusted, execute)

    def begin_spy(scope, refs, *, scene=None, transaction_id=None):
        begins.append(
            {
                "scope": dict(scope),
                "refs": [dict(item) for item in refs],
                "transaction_id": transaction_id,
            }
        )
        return original_begin(scope, refs, scene=scene, transaction_id=transaction_id)

    guarded_write.submit_coordinated = submit_spy
    recovery.begin_scoped_transaction = begin_spy
    try:
        listed = call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=read_trusted(), scene=scene)
        assert_read_success(listed, effects.EFFECT_LIST, obj_ref)
        assert submits == [] and begins == []
        added = call(
            effects.EFFECT_ADD,
            {
                "target": obj_ref,
                "effect": "bevel",
                "parameters": {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
                "persistence": "keep_live",
            },
            trusted=write_trusted(),
            scene=scene,
        )
        assert_write_success(added, effects.EFFECT_ADD, "keep_live", obj_ref)
        assert len(submits) == 1 and len(begins) == 1
        assert submits[0]["actor"] == {"id": CALLER_ID, "role": "main"}
        assert submits[0]["verb"] == effects.EFFECT_ADD and submits[0]["validated"] is True
        assert submits[0]["writes"] == [obj_ref["id"]]
        assert begins[0]["scope"]["actor_id"] == CALLER_ID
        assert begins[0]["scope"]["resources"] == [obj_ref["id"]]
        assert begins[0]["transaction_id"]
        new_obj_ref = added["affected"][0]
        mod_ref = added["modifier"]
        changed = call(
            effects.EFFECT_SET,
            {"target": new_obj_ref, "modifier": mod_ref, "parameters": {"width_mm": 150.0}},
            trusted=write_trusted(),
            scene=scene,
        )
        assert_write_success(changed, effects.EFFECT_SET, None, new_obj_ref)
        assert len(submits) == 2 and len(begins) == 2
        assert submits[1]["verb"] == effects.EFFECT_SET and submits[1]["validated"] is True
        assert submits[1]["writes"] == [new_obj_ref["id"], mod_ref["id"]]
        assert_clean(scene)
    finally:
        guarded_write.submit_coordinated = original_submit
        recovery.begin_scoped_transaction = original_begin
    return {"reads_no_submit": True, "write_submits": 2, "real_plans": True}


def rejections_leave_scene_and_checkpoints_clean():
    family.reset()
    scene = bpy.context.scene
    mesh = family.box_mesh("RejectMesh")
    ob = family.link_object("RejectObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    cutter_mesh = family.box_mesh("RejectCutterMesh", (0.5, 0.0, 0.0))
    cutter = family.link_object("RejectCutter", cutter_mesh)
    resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    before = snapshot(ob, mesh)
    assert_failure(
        call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=None, scene=scene),
        effects.EFFECT_LIST,
        "caller_identity_required",
    )
    inactive_read = read_trusted()
    inactive_read["session"] = {"id": SESSION_ID, "active": False, "authorized": True}
    assert_failure(
        call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=inactive_read, scene=scene),
        effects.EFFECT_LIST,
        "session_not_ready",
    )
    unauthorized_read = read_trusted()
    unauthorized_read["session"] = {"id": SESSION_ID, "active": True, "authorized": False}
    assert_failure(
        call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=unauthorized_read, scene=scene),
        effects.EFFECT_LIST,
        "scope_forbidden",
    )
    add_args = {
        "target": obj_ref,
        "effect": "bevel",
        "parameters": {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
        "persistence": "keep_live",
    }
    bad_trusted = [
        (None, "caller_identity_required"),
        ({**write_trusted(), "caller": None}, "caller_identity_required"),
        (write_trusted(active=False), "session_not_ready"),
        (write_trusted(authorized=False), "scope_forbidden"),
        (write_trusted(scope=None), "scope_forbidden"),
        (write_trusted(scope={"id": SESSION_ID, "kind": "resources", "resources": [obj_ref["id"]]}), "scope_forbidden"),
        (write_trusted(scope={"id": "other", "kind": "exclusive"}), "scope_forbidden"),
        (
            write_trusted(checkpoint={"id": "cp", "verified": True, "identity": "i", "digest": "d"}),
            "scope_forbidden",
        ),
    ]
    for trusted, code in bad_trusted:
        assert_failure(call(effects.EFFECT_ADD, add_args, trusted=trusted, scene=scene), effects.EFFECT_ADD, code)
    same_cutter = {
        "target": obj_ref,
        "effect": "boolean",
        "parameters": {"operation": "difference", "cutter": obj_ref},
        "persistence": "keep_live",
    }
    assert_failure(
        call(effects.EFFECT_ADD, same_cutter, trusted=write_trusted(), scene=scene),
        effects.EFFECT_ADD,
        "invalid_params",
    )
    keep_live_consume = {
        "target": obj_ref,
        "effect": "boolean",
        "parameters": {"operation": "difference", "cutter": cutter_ref},
        "persistence": "keep_live",
        "consume_cutter": True,
    }
    assert_failure(
        call(effects.EFFECT_ADD, keep_live_consume, trusted=write_trusted(), scene=scene),
        effects.EFFECT_ADD,
        "invalid_params",
    )
    bake_consume = dict(keep_live_consume, persistence="bake")
    assert_failure(
        call(effects.EFFECT_ADD, bake_consume, trusted=write_trusted(), scene=scene),
        effects.EFFECT_ADD,
        "unsupported",
    )
    unknown_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    assert_failure(
        call(effects.EFFECT_ADD, dict(add_args, target=unknown_ref), trusted=write_trusted(), scene=scene),
        effects.EFFECT_ADD,
        "modeling_resource_missing",
    )
    assert snapshot(ob, mesh) == before
    assert_clean(scene)
    displace = ob.modifiers.new("Displace", "DISPLACE")
    displace_ref = resources.adopt_modifier(ob, displace)
    snapshot_with_displace = snapshot(ob, mesh)
    for op, args in (
        (effects.EFFECT_SET, {"target": obj_ref, "modifier": displace_ref, "parameters": {"levels": 1}}),
        (effects.EFFECT_ENABLE, {"target": obj_ref, "modifier": displace_ref, "enabled": False}),
        (effects.EFFECT_REMOVE, {"target": obj_ref, "modifier": displace_ref}),
        (effects.EFFECT_BAKE, {"target": obj_ref, "modifier": displace_ref, "persistence": "bake"}),
    ):
        assert_failure(call(op, args, trusted=write_trusted(), scene=scene), op, "unsupported")
        assert snapshot(ob, mesh) == snapshot_with_displace
        assert_clean(scene)
    mirror_add = call(
        effects.EFFECT_ADD,
        {"target": obj_ref, "effect": "mirror", "parameters": {"axes": ["x"]}, "persistence": "keep_live"},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(mirror_add, effects.EFFECT_ADD, "keep_live", obj_ref)
    obj_ref, mirror_ref = mirror_add["affected"][0], mirror_add["modifier"]
    array_add = call(
        effects.EFFECT_ADD,
        {"target": obj_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "keep_live"},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(array_add, effects.EFFECT_ADD, "keep_live", obj_ref)
    obj_ref, array_ref = array_add["affected"][0], array_add["modifier"]
    assert_clean(scene)
    snapshot_stack = snapshot(ob, mesh)
    mismatch = call(
        effects.EFFECT_SET,
        {"target": obj_ref, "modifier": mirror_ref, "parameters": {"levels": 1}},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(mismatch, effects.EFFECT_SET, "unsupported")
    noop = call(
        effects.EFFECT_SET,
        {"target": obj_ref, "modifier": mirror_ref, "parameters": {"axes": ["x"]}},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(noop, effects.EFFECT_SET, "invalid_params")
    already = call(
        effects.EFFECT_ENABLE,
        {"target": obj_ref, "modifier": mirror_ref, "enabled": True},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(already, effects.EFFECT_ENABLE, "invalid_params")
    out_of_range = call(
        effects.EFFECT_MOVE,
        {"target": obj_ref, "modifier": mirror_ref, "index": 9},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(out_of_range, effects.EFFECT_MOVE, "modeling_invalid_order")
    same_index = call(
        effects.EFFECT_MOVE,
        {"target": obj_ref, "modifier": mirror_ref, "index": 1},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(same_index, effects.EFFECT_MOVE, "modeling_invalid_order")
    bake_second = call(
        effects.EFFECT_BAKE,
        {"target": obj_ref, "modifier": array_ref, "persistence": "bake"},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(bake_second, effects.EFFECT_BAKE, "modeling_invalid_order")
    bake_add = call(
        effects.EFFECT_ADD,
        {"target": obj_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "bake"},
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(bake_add, effects.EFFECT_ADD, "modeling_invalid_order")
    bad_args = [
        {"target": obj_ref, "effect": "displace", "parameters": {}, "persistence": "keep_live"},
        {"target": obj_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "live"},
        {"target": obj_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "keep_live", "consume_cutter": True},
    ]
    for args in bad_args:
        assert_failure(call(effects.EFFECT_ADD, args, trusted=write_trusted(), scene=scene), effects.EFFECT_ADD, "invalid_params")
    for op, args in (
        (effects.EFFECT_SET, {"target": obj_ref, "modifier": mirror_ref, "parameters": {"bogus": 1}}),
        (effects.EFFECT_MOVE, {"target": obj_ref, "modifier": mirror_ref}),
        (effects.EFFECT_ENABLE, {"target": obj_ref, "modifier": mirror_ref, "enabled": 1}),
    ):
        assert_failure(call(op, args, trusted=write_trusted(), scene=scene), op, "invalid_params")
    assert snapshot(ob, mesh) == snapshot_stack
    conflict_plan = effects.derive_effect_write_plan(
        effects.EFFECT_ADD,
        {
            "target": obj_ref,
            "effect": "solidify",
            "parameters": {"thickness_mm": 100.0},
            "persistence": "keep_live",
        },
        write_trusted(),
    )
    held = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, conflict_plan)
    assert held["ok"] is True
    try:
        conflict = call(
            effects.EFFECT_ADD,
            {
                "target": obj_ref,
                "effect": "solidify",
                "parameters": {"thickness_mm": 100.0},
                "persistence": "keep_live",
            },
            trusted=write_trusted(),
            scene=scene,
        )
    finally:
        guarded_write._COORDINATOR.release(held["token"])
    assert_failure(conflict, effects.EFFECT_ADD, "scope_conflict")
    assert snapshot(ob, mesh) == snapshot_stack
    assert_clean(scene)
    ob.location.x = 1.5
    new_obj_ref = revisions.commit_change(obj_ref, ["location"], scene=scene)["target"]
    stale = call(effects.EFFECT_LIST, {"target": obj_ref}, trusted=read_trusted(), scene=scene)
    assert_failure(stale, effects.EFFECT_LIST, "modeling_revision_conflict")
    listed = call(effects.EFFECT_LIST, {"target": new_obj_ref}, trusted=read_trusted(), scene=scene)
    assert_read_success(listed, effects.EFFECT_LIST, new_obj_ref)
    assert [entry["name"] for entry in listed["stack"]] == ["Displace", "Mirror", "Array"]
    family.assert_resolves(mirror_ref)
    family.assert_resolves(array_ref)
    family.assert_resolves(displace_ref)
    assert_clean(scene)
    return {"unsupported_rejected": True, "dirty_state_free": True, "stale_rejected": True, "conflict_rejected": True}


def partial_failure_compensates_and_lost_backup_taints():
    family.reset()
    scene = bpy.context.scene
    mesh = family.box_mesh("CompMesh")
    ob = family.link_object("CompObject", mesh)
    ob["user_tag"] = "keep"
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    before = snapshot(ob, mesh)
    real_dispatch = effects.dispatch

    def failing_dispatch(op, args, context=None, *, scene=None):
        real_dispatch(op, args, context, scene=scene)
        raise RuntimeError("injected partial write failure")

    effects.dispatch = failing_dispatch
    try:
        result = call(
            effects.EFFECT_ADD,
            {
                "target": obj_ref,
                "effect": "bevel",
                "parameters": {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
                "persistence": "keep_live",
            },
            trusted=write_trusted(),
            scene=scene,
        )
    finally:
        effects.dispatch = real_dispatch
    assert_failure(
        result,
        effects.EFFECT_ADD,
        "modeling_recovery_required",
        recovery_state="compensated",
        scene_changed=False,
    )
    assert snapshot(ob, mesh) == before
    assert resources.resolve(obj_ref, scene=scene).ref == obj_ref
    assert_clean(scene)
    recovered = call(
        effects.EFFECT_ADD,
        {
            "target": obj_ref,
            "effect": "bevel",
            "parameters": {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
            "persistence": "keep_live",
        },
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(recovered, effects.EFFECT_ADD, "keep_live", obj_ref)
    assert_clean(scene)

    family.reset()
    scene = bpy.context.scene
    mesh = family.box_mesh("TaintMesh")
    ob = family.link_object("TaintObject", mesh)
    resources.adopt(mesh, "mesh")
    taint_ref = resources.adopt(ob, "object")

    def losing_dispatch(op, args, context=None, *, scene=None):
        real_dispatch(op, args, context, scene=scene)
        for block in list(bpy.data.meshes):
            if block.get(resources.CHECKPOINT_NAMESPACE):
                bpy.data.meshes.remove(block)
        raise RuntimeError("injected backup loss")

    effects.dispatch = losing_dispatch
    try:
        tainted = call(
            effects.EFFECT_ADD,
            {
                "target": taint_ref,
                "effect": "bevel",
                "parameters": {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
                "persistence": "bake",
            },
            trusted=write_trusted(),
            scene=scene,
        )
    finally:
        effects.dispatch = real_dispatch
    assert_failure(
        tainted,
        effects.EFFECT_ADD,
        "modeling_recovery_required",
        recovery_state="needs_recovery",
        scene_changed=True,
    )
    assert recovery.is_resource_tainted(taint_ref["id"], scene=scene) is True
    assert recovery.list_recovery_states(scene=scene)["status"] == "needs_recovery"
    try:
        observe.observe(taint_ref, "base", scene=scene)
    except resources.ModelingError as error:
        assert error.code == "modeling_recovery_required"
    else:
        raise AssertionError("tainted resource remained observable")
    blocked = call(
        effects.EFFECT_ADD,
        {
            "target": taint_ref,
            "effect": "bevel",
            "parameters": {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
            "persistence": "keep_live",
        },
        trusted=write_trusted(),
        scene=scene,
    )
    assert_failure(blocked, effects.EFFECT_ADD, "modeling_recovery_required")
    other_mesh = family.box_mesh("CleanOtherMesh")
    other = family.link_object("CleanOtherObject", other_mesh)
    resources.adopt(other_mesh, "mesh")
    other_ref = resources.adopt(other, "object")
    allowed = call(
        effects.EFFECT_ADD,
        {
            "target": other_ref,
            "effect": "bevel",
            "parameters": {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
            "persistence": "keep_live",
        },
        trusted=write_trusted(),
        scene=scene,
    )
    assert_write_success(allowed, effects.EFFECT_ADD, "keep_live", other_ref)
    assert recovery.is_resource_tainted(taint_ref["id"], scene=scene) is True
    assert recovery.is_resource_tainted(other_ref["id"], scene=scene) is False
    family.reset()
    return {"compensated": True, "mesh_restored": True, "post_recovery_edit": True, "tainted": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "six_effect_families_protected": six_effect_families_protected,
        "mixed_stack_bake_and_param_isolation": mixed_stack_bake_and_param_isolation,
        "shared_coordinated_plan_and_read_no_submit": shared_coordinated_plan_and_read_no_submit,
        "rejections_leave_scene_and_checkpoints_clean": rejections_leave_scene_and_checkpoints_clean,
        "partial_failure_compensates_and_lost_backup_taints": partial_failure_compensates_and_lost_backup_taints,
    }
    snapshot_map = {}
    for case_id, run_case in cases.items():
        snapshot_map[case_id] = run_case()
        print(
            "MIGRATED_EFFECTS_CASE " + case_id + " " + json.dumps(snapshot_map[case_id], sort_keys=True),
            flush=True,
        )
    print("MIGRATED_EFFECTS " + json.dumps(snapshot_map, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
