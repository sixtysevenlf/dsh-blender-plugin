"""Real Blender 4.2 semantics for the live Bevel modifier stack lifecycle and explicit bake."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import intents, modifier_stack, observe, resources, revisions  # noqa: E402

CONTRACT = json.loads((ROOT / "contracts/source/modeling.json").read_text(encoding="utf-8"))
DECLARED = {action["op"]: set(action["errors"]) for action in CONTRACT["actions"]}

CUBE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4),
    (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
]
BASE_COUNTS = {"vertices": 8, "edges": 12, "faces": 6, "triangles": 12, "boundary_edges": 0}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def cube_mesh(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def trusted(scope_ids=None, *, exclusive=True, checkpoint=None, caller=None, session_fact=None):
    scope = (
        {"id": "scope-1", "kind": "exclusive"}
        if exclusive
        else {"id": "scope-2", "kind": "resources", "resources": list(scope_ids or [])}
    )
    return {
        "caller": caller if caller is not None else {"id": "agent-main", "role": "main"},
        "session": session_fact
        if session_fact is not None
        else {"id": "session-1", "active": True, "authorized": True},
        "scope": scope,
        "checkpoint": checkpoint,
    }


def resource_scope(*ids):
    return trusted(ids, exclusive=False)


def expect_failure(result, op, code):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, (op, result)
    assert result["committed"] is False, (op, result)
    assert result["failure"]["code"] == code, (op, code, result["failure"])
    if op in DECLARED:
        assert result["failure"]["code"] in DECLARED[op], (op, result["failure"]["code"])
    assert result["failure"]["scene_changed"] is False, (op, result["failure"])
    assert result["failure"]["recovery"] == "rejected_before_write", (op, result["failure"])
    assert result["affected"] == [], (op, result)
    return result


def expect_success(result, op, persistence, old_target_ref):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True and result["committed"] is True, (op, result)
    assert result["failure"] is None, (op, result["failure"])
    assert result["persistence"] == persistence, (op, persistence, result["persistence"])
    assert result["targets"] and result["targets"][0] == old_target_ref, (op, result["targets"])
    assert result["affected"], (op, result)
    primary = result["affected"][0]
    assert primary["id"] == old_target_ref["id"] and primary["kind"] == "object"
    assert primary["revision"] > old_target_ref["revision"], (op, old_target_ref, primary)
    assert result["observations"], (op, result)
    observation = result["observations"][0]
    assert observation["target"] == primary, (op, observation["target"], primary)
    assert observation["view"] == "evaluated"
    assert observation["revisions"][primary["id"]] == primary["revision"], (op, observation["revisions"])
    assert len(observation["digest"]) == 64 and observation["digest"] == observation["digest"].lower()
    assert observation["coverage"] == "complete"
    assert "counts" in observation["data"] and "vertices" in observation["data"]
    return result


def evaluated_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = ob.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    assert mesh is not None
    try:
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            bm.transform(ob.matrix_world)
            vertices = len(bm.verts)
            edges = len(bm.edges)
            faces = len(bm.faces)
            boundary = sum(1 for edge in bm.edges if len(edge.link_faces) == 1)
            triangles = sum(max(len(face.verts) - 2, 0) for face in bm.faces)
            bounds = None
            if vertices:
                xs = [v.co.x for v in bm.verts]
                ys = [v.co.y for v in bm.verts]
                zs = [v.co.z for v in bm.verts]
                bounds = {
                    "min": [min(xs), min(ys), min(zs)],
                    "max": [max(xs), max(ys), max(zs)],
                    "size": [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)],
                }
        finally:
            bm.free()
    finally:
        evaluated.to_mesh_clear()
    return {
        "counts": {
            "vertices": vertices,
            "edges": edges,
            "faces": faces,
            "triangles": triangles,
            "boundary_edges": boundary,
        },
        "bounds": bounds,
    }


def assert_matches_truth(observation, truth):
    counts = observation["data"]["counts"]
    for key, expected in truth["counts"].items():
        assert counts[key] == expected, (key, counts, truth["counts"])
    expected_bounds = truth["bounds"]
    actual_bounds = observation["data"]["bounds"]
    if expected_bounds is None:
        assert actual_bounds is None
        return
    for key in ("min", "max", "size"):
        for a, e in zip(actual_bounds[key], expected_bounds[key]):
            assert abs(a - e) <= 1e-6, (key, actual_bounds[key], expected_bounds[key])


def current_object_ref(ob):
    return resources.current_ref(ob, "object")


def current_modifier_ref(ob, modifier):
    return resources.current_ref(modifier, "modifier", owner=ob)


def bevel_live_lifecycle():
    reset()
    mesh = cube_mesh("LifeMesh")
    ob = link_object("LifeObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    base = observe.observe(obj_ref, "base")
    base_digest = base["digest"]
    assert base["data"]["counts"]["vertices"] == 8 and base["data"]["counts"]["faces"] == 6

    listed = modifier_stack.dispatch(
        intents.MODIFIER_LIST, {"target": obj_ref}, trusted(exclusive=True)
    )
    json.dumps(listed, allow_nan=False)
    assert listed["ok"] is True and listed["complete"] is True
    assert listed["targets"] == [obj_ref] and listed["affected"] == []
    assert listed["stack"] == [] and listed["count"] == 0

    added = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": obj_ref, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(exclusive=True),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        obj_ref,
    )
    obj_ref = added["affected"][0]
    modifier_ref = added["modifier"]
    assert modifier_ref["kind"] == "modifier" and modifier_ref["revision"] == 1
    assert obj_ref["revision"] == 2
    truth = evaluated_truth(ob)
    assert added["observations"][0]["data"]["counts"]["vertices"] == truth["counts"]["vertices"] == 56
    assert added["observations"][0]["data"]["counts"]["faces"] == truth["counts"]["faces"] == 54
    assert_matches_truth(added["observations"][0], truth)
    base_after = observe.observe(obj_ref, "base")
    assert base_after["digest"] == base_digest
    assert base_after["data"]["counts"]["vertices"] == 8 and base_after["data"]["counts"]["faces"] == 6
    beveled_digest = added["observations"][0]["digest"]

    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    entry = listed["stack"][0]
    assert entry["type"] == "BEVEL" and entry["supported"] is True and entry["enabled"] is True
    assert entry["modifier"] == modifier_ref
    assert abs(entry["parameters"]["width_mm"] - 100.0) < 1e-3
    assert entry["parameters"]["segments"] == 2
    assert abs(entry["parameters"]["angle_deg"] - 30.0) < 1e-3

    width_set = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_SET,
            {"target": obj_ref, "modifier": modifier_ref, "width_mm": 200.0},
            resource_scope(obj_ref["id"], modifier_ref["id"]),
        ),
        intents.BEVEL_SET,
        None,
        obj_ref,
    )
    obj_ref = width_set["affected"][0]
    modifier_ref = width_set["affected"][1]
    assert modifier_ref["revision"] == 2
    assert width_set["observations"][0]["digest"] != beveled_digest
    assert_matches_truth(width_set["observations"][0], evaluated_truth(ob))
    beveled_digest = width_set["observations"][0]["digest"]

    segments_set = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_SET,
            {"target": obj_ref, "modifier": modifier_ref, "segments": 3},
            trusted(),
        ),
        intents.BEVEL_SET,
        None,
        obj_ref,
    )
    obj_ref = segments_set["affected"][0]
    modifier_ref = segments_set["affected"][1]
    assert segments_set["observations"][0]["digest"] != beveled_digest
    assert segments_set["observations"][0]["data"]["counts"]["faces"] > 54
    assert_matches_truth(segments_set["observations"][0], evaluated_truth(ob))
    beveled_digest = segments_set["observations"][0]["digest"]
    beveled_counts = dict(segments_set["observations"][0]["data"]["counts"])

    angle_excluded = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_SET,
            {"target": obj_ref, "modifier": modifier_ref, "angle_deg": 100.0},
            trusted(),
        ),
        intents.BEVEL_SET,
        None,
        obj_ref,
    )
    obj_ref = angle_excluded["affected"][0]
    modifier_ref = angle_excluded["affected"][1]
    counts = angle_excluded["observations"][0]["data"]["counts"]
    assert counts["vertices"] == 8 and counts["edges"] == 12 and counts["faces"] == 6
    assert_matches_truth(angle_excluded["observations"][0], evaluated_truth(ob))

    angle_restored = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_SET,
            {"target": obj_ref, "modifier": modifier_ref, "angle_deg": 30.0},
            trusted(),
        ),
        intents.BEVEL_SET,
        None,
        obj_ref,
    )
    obj_ref = angle_restored["affected"][0]
    modifier_ref = angle_restored["affected"][1]
    assert angle_restored["observations"][0]["data"]["counts"]["faces"] == beveled_counts["faces"]
    assert angle_restored["observations"][0]["digest"] == beveled_digest
    assert_matches_truth(angle_restored["observations"][0], evaluated_truth(ob))

    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    current_width = listed["stack"][0]["parameters"]["width_mm"]
    before_noop = (obj_ref, modifier_ref)
    expect_failure(
        modifier_stack.dispatch(
            intents.BEVEL_SET,
            {"target": obj_ref, "modifier": modifier_ref, "width_mm": current_width},
            trusted(),
        ),
        intents.BEVEL_SET,
        "invalid_params",
    )
    assert (current_object_ref(ob), current_modifier_ref(ob, ob.modifiers[0])) == before_noop

    disabled = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_ENABLE,
            {"target": obj_ref, "modifier": modifier_ref, "enabled": False},
            trusted(),
        ),
        intents.MODIFIER_ENABLE,
        None,
        obj_ref,
    )
    obj_ref = disabled["affected"][0]
    modifier_ref = disabled["affected"][1]
    disabled_counts = disabled["observations"][0]["data"]["counts"]
    assert disabled_counts["vertices"] == 8 and disabled_counts["faces"] == 6
    assert disabled["observations"][0]["digest"] != beveled_digest
    assert_matches_truth(disabled["observations"][0], evaluated_truth(ob))
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert listed["stack"][0]["enabled"] is False

    enabled = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_ENABLE,
            {"target": obj_ref, "modifier": modifier_ref, "enabled": True},
            trusted(),
        ),
        intents.MODIFIER_ENABLE,
        None,
        obj_ref,
    )
    obj_ref = enabled["affected"][0]
    modifier_ref = enabled["affected"][1]
    assert enabled["observations"][0]["digest"] == beveled_digest
    assert_matches_truth(enabled["observations"][0], evaluated_truth(ob))

    second = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": obj_ref, "width_mm": 50.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        obj_ref,
    )
    obj_ref = second["affected"][0]
    second_ref = second["modifier"]
    before_move_digest = second["observations"][0]["digest"]
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert [item["modifier"] for item in listed["stack"]] == [modifier_ref, second_ref]

    moved = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_MOVE,
            {"target": obj_ref, "modifier": second_ref, "index": 0},
            trusted(),
        ),
        intents.MODIFIER_MOVE,
        None,
        obj_ref,
    )
    obj_ref = moved["affected"][0]
    second_ref = moved["affected"][1]
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert [item["modifier"] for item in listed["stack"]] == [second_ref, modifier_ref]
    assert moved["observations"][0]["digest"] != before_move_digest
    assert_matches_truth(moved["observations"][0], evaluated_truth(ob))

    before_bad_move = (obj_ref, second_ref, modifier_ref)
    expect_failure(
        modifier_stack.dispatch(
            intents.MODIFIER_MOVE,
            {"target": obj_ref, "modifier": second_ref, "index": 5},
            trusted(),
        ),
        intents.MODIFIER_MOVE,
        "modeling_invalid_order",
    )
    expect_failure(
        modifier_stack.dispatch(
            intents.MODIFIER_MOVE,
            {"target": obj_ref, "modifier": second_ref, "index": 0},
            trusted(),
        ),
        intents.MODIFIER_MOVE,
        "modeling_invalid_order",
    )
    assert (current_object_ref(ob), current_modifier_ref(ob, ob.modifiers[0]), current_modifier_ref(ob, ob.modifiers[1])) == before_bad_move

    removed = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_REMOVE,
            {"target": obj_ref, "modifier": modifier_ref},
            trusted(),
        ),
        intents.MODIFIER_REMOVE,
        None,
        obj_ref,
    )
    obj_ref = removed["affected"][0]
    assert len(removed["stack"]) == 1 and removed["stack"][0]["modifier"] == second_ref
    assert removed["modifier"] is None and removed["removed_modifier"] == modifier_ref
    try:
        resources.resolve(modifier_ref)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing"
    else:
        raise AssertionError("removed modifier ref still resolves")
    assert resources.resolve(second_ref).ref == second_ref
    assert_matches_truth(removed["observations"][0], evaluated_truth(ob))
    assert observe.observe(obj_ref, "base")["digest"] == base_digest

    removed_all = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_REMOVE,
            {"target": obj_ref, "modifier": second_ref},
            trusted(),
        ),
        intents.MODIFIER_REMOVE,
        None,
        obj_ref,
    )
    obj_ref = removed_all["affected"][0]
    assert removed_all["stack"] == []
    counts = removed_all["observations"][0]["data"]["counts"]
    assert counts["vertices"] == 8 and counts["edges"] == 12 and counts["faces"] == 6
    assert_matches_truth(removed_all["observations"][0], evaluated_truth(ob))
    return {"beveled_faces": beveled_counts["faces"], "final_stack": 0, "base_unchanged": True}


def explicit_bake_preserves_unrelated_stack():
    reset()
    mesh = cube_mesh("BakeMesh")
    ob = link_object("BakeObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    first = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": obj_ref, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        obj_ref,
    )
    obj_ref = first["affected"][0]
    first_mod_ref = first["modifier"]
    first_only_digest = first["observations"][0]["digest"]
    second = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": obj_ref, "width_mm": 50.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        obj_ref,
    )
    obj_ref = second["affected"][0]
    second_mod_ref = second["modifier"]
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert [item["modifier"] for item in listed["stack"]] == [first_mod_ref, second_mod_ref]

    baked = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_BAKE,
            {"target": obj_ref, "modifier": first_mod_ref, "persistence": "bake"},
            resource_scope(obj_ref["id"], first_mod_ref["id"]),
        ),
        intents.MODIFIER_BAKE,
        "bake",
        obj_ref,
    )
    obj_ref = baked["affected"][0]
    assert baked["baked_modifier"] == first_mod_ref and baked["modifier"] is None
    assert len(baked["stack"]) == 1 and baked["stack"][0]["modifier"] == second_mod_ref
    assert resources.resolve(second_mod_ref).ref == second_mod_ref
    try:
        resources.resolve(first_mod_ref)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing"
    else:
        raise AssertionError("baked modifier ref still resolves")
    base = observe.observe(obj_ref, "base")
    assert base["data"]["counts"]["vertices"] == 56 and base["data"]["counts"]["faces"] == 54
    assert base["digest"] == first_only_digest, "baked base must equal the baked modifier result"
    assert_matches_truth(baked["observations"][0], evaluated_truth(ob))
    assert baked["observations"][0]["data"]["counts"]["faces"] != base["data"]["counts"]["faces"]

    third = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": obj_ref, "width_mm": 20.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        obj_ref,
    )
    obj_ref = third["affected"][0]
    third_mod_ref = third["modifier"]
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert [item["modifier"] for item in listed["stack"]] == [second_mod_ref, third_mod_ref]
    base_before_invalid = observe.observe(obj_ref, "base")
    expect_failure(
        modifier_stack.dispatch(
            intents.MODIFIER_BAKE,
            {"target": obj_ref, "modifier": third_mod_ref, "persistence": "bake"},
            trusted(),
        ),
        intents.MODIFIER_BAKE,
        "modeling_invalid_order",
    )
    assert observe.observe(obj_ref, "base")["digest"] == base_before_invalid["digest"]
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert [item["modifier"] for item in listed["stack"]] == [second_mod_ref, third_mod_ref]
    assert current_object_ref(ob) == obj_ref

    baked_second = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_BAKE,
            {"target": obj_ref, "modifier": second_mod_ref, "persistence": "bake"},
            trusted(),
        ),
        intents.MODIFIER_BAKE,
        "bake",
        obj_ref,
    )
    obj_ref = baked_second["affected"][0]
    assert len(baked_second["stack"]) == 1 and baked_second["stack"][0]["modifier"] == third_mod_ref
    assert resources.resolve(third_mod_ref).ref == third_mod_ref
    assert_matches_truth(baked_second["observations"][0], evaluated_truth(ob))

    reset()
    fresh_mesh = cube_mesh("FreshMesh")
    fresh = link_object("FreshObject", fresh_mesh)
    resources.adopt(fresh_mesh, "mesh")
    fresh_ref = resources.adopt(fresh, "object")
    fresh_baked = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": fresh_ref, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "bake"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "bake",
        fresh_ref,
    )
    fresh_ref = fresh_baked["affected"][0]
    assert fresh_baked["stack"] == [] and fresh_baked["modifier"] is None
    baked_modifier = fresh_baked["baked_modifier"]
    try:
        resources.resolve(baked_modifier)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing"
    else:
        raise AssertionError("baked bevel modifier still resolves")
    fresh_base = observe.observe(fresh_ref, "base")
    fresh_eval = observe.observe(fresh_ref, "evaluated")
    assert fresh_base["data"]["counts"]["vertices"] == 56 and fresh_base["data"]["counts"]["faces"] == 54
    assert fresh_eval["digest"] == fresh_base["digest"]
    assert_matches_truth(fresh_baked["observations"][0], evaluated_truth(fresh))

    live = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": fresh_ref, "width_mm": 50.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        fresh_ref,
    )
    fresh_ref = live["affected"][0]
    expect_failure(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": fresh_ref, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "bake"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "unsupported",
    )
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": fresh_ref}, trusted())
    assert len(listed["stack"]) == 1 and current_object_ref(fresh) == fresh_ref
    return {"baked_first": True, "preserved_second": True, "non_first_rejected": True, "fresh_baked": True}


def rejections_and_declared_codes():
    reset()
    mesh = cube_mesh("RejectMesh")
    ob = link_object("RejectObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    other_mesh = cube_mesh("OtherMesh")
    other = link_object("OtherObject", other_mesh)
    resources.adopt(other_mesh, "mesh")
    other_ref = resources.adopt(other, "object")

    args = {"target": obj_ref, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"}
    expect_failure(modifier_stack.dispatch(intents.BEVEL_ADD, args, None), intents.BEVEL_ADD, "caller_identity_required")
    no_caller = trusted()
    del no_caller["caller"]
    expect_failure(modifier_stack.dispatch(intents.BEVEL_ADD, args, no_caller), intents.BEVEL_ADD, "caller_identity_required")
    expect_failure(
        modifier_stack.dispatch(
            intents.BEVEL_ADD, args,
            trusted(session_fact={"id": "session-1", "active": False, "authorized": True}),
        ),
        intents.BEVEL_ADD,
        "session_not_ready",
    )
    expect_failure(
        modifier_stack.dispatch(
            intents.BEVEL_ADD, args,
            trusted(session_fact={"id": "session-1", "active": True, "authorized": False}),
        ),
        intents.BEVEL_ADD,
        "scope_forbidden",
    )
    expect_failure(
        modifier_stack.dispatch(intents.BEVEL_ADD, args, {**trusted(), "scope": None}),
        intents.BEVEL_ADD,
        "scope_forbidden",
    )
    expect_failure(
        modifier_stack.dispatch(intents.BEVEL_ADD, args, resource_scope(resources.new_resource_id())),
        intents.BEVEL_ADD,
        "scope_forbidden",
    )
    for bad in (
        {**args, "width_mm": 0},
        {**args, "segments": 65},
        {**args, "angle_deg": 181},
        {**args, "persistence": "bogus"},
        {**args, "extra": True},
    ):
        expect_failure(modifier_stack.dispatch(intents.BEVEL_ADD, bad, trusted()), intents.BEVEL_ADD, "invalid_params")
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert listed["stack"] == [] and current_object_ref(ob) == obj_ref

    stale_ref = obj_ref
    ob.location.x = 1.5
    obj_ref = revisions.commit_change(obj_ref, ["location"])["target"]
    expect_failure(
        modifier_stack.dispatch(intents.BEVEL_ADD, {**args, "target": stale_ref}, trusted()),
        intents.BEVEL_ADD,
        "modeling_revision_conflict",
    )
    assert modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())["stack"] == []

    other_added = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": other_ref, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        other_ref,
    )
    other_mod_ref = other_added["modifier"]
    expect_failure(
        modifier_stack.dispatch(
            intents.BEVEL_SET,
            {"target": obj_ref, "modifier": other_mod_ref, "width_mm": 50.0},
            trusted(),
        ),
        intents.BEVEL_SET,
        "modeling_resource_missing",
    )

    mirror = ob.modifiers.new("Mirror", "MIRROR")
    mirror_ref = resources.adopt_modifier(ob, mirror)
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": obj_ref}, trusted())
    assert listed["stack"][0]["supported"] is False and listed["stack"][0]["parameters"] is None
    expect_failure(
        modifier_stack.dispatch(
            intents.BEVEL_SET,
            {"target": obj_ref, "modifier": mirror_ref, "width_mm": 50.0},
            trusted(),
        ),
        intents.BEVEL_SET,
        "unsupported",
    )
    expect_failure(
        modifier_stack.dispatch(
            intents.MODIFIER_REMOVE,
            {"target": obj_ref, "modifier": mirror_ref},
            trusted(),
        ),
        intents.MODIFIER_REMOVE,
        "unsupported",
    )
    unknown = modifier_stack.dispatch("modeling_unknown", {}, trusted())
    expect_failure(unknown, "modeling_unknown", "unsupported")
    assert current_object_ref(ob) == obj_ref
    return {"rejections": True, "mirror_listed_unsupported": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "bevel_live_lifecycle": bevel_live_lifecycle,
        "explicit_bake_preserves_unrelated_stack": explicit_bake_preserves_unrelated_stack,
        "rejections_and_declared_codes": rejections_and_declared_codes,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("LIVE_BEVEL_STACK_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("LIVE_BEVEL_STACK " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
