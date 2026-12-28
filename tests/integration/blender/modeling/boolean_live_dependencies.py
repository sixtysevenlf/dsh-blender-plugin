"""Real Blender 4.2 semantics for live Boolean cutter dependencies, bake detachment and explicit consumption."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, intents, modifier_stack, observe, resources, revisions  # noqa: E402

CONTRACT = json.loads((ROOT / "contracts/source/modeling.json").read_text(encoding="utf-8"))
DECLARED = {action["op"]: set(action["errors"]) for action in CONTRACT["actions"]}

FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def box_mesh(name, low, high):
    x0, y0, z0 = low
    x1, y1, z1 = high
    vertices = [
        (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
        (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1),
    ]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], FACES)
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
    assert result["targets"][0] == old_target_ref, (op, result["targets"])
    primary = result["affected"][0]
    assert primary["id"] == old_target_ref["id"] and primary["kind"] == "object"
    assert primary["revision"] > old_target_ref["revision"], (op, old_target_ref, primary)
    observation = result["observations"][0]
    assert observation["target"] == primary
    assert observation["view"] == "evaluated"
    assert observation["revisions"][primary["id"]] == primary["revision"]
    assert len(observation["digest"]) == 64
    assert observation["coverage"] == "complete"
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


def assert_bounds(observation, minimum, maximum):
    bounds = observation["data"]["bounds"]
    for key, expected in (("min", minimum), ("max", maximum)):
        for a, e in zip(bounds[key], expected):
            assert abs(a - e) <= 1e-6, (key, bounds[key], expected)


def make_scene(prefix):
    target_mesh = box_mesh(prefix + "TargetMesh", (0.0, 0.0, 0.0), (1.0, 1.0, 1.0))
    target = link_object(prefix + "A", target_mesh)
    cutter_mesh = box_mesh(prefix + "CutterMesh", (0.5, -0.5, -0.5), (1.5, 1.5, 1.5))
    cutter = link_object(prefix + "B", cutter_mesh)
    target_mesh_ref = resources.adopt(target_mesh, "mesh")
    target_ref = resources.adopt(target, "object")
    cutter_mesh_ref = resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    return {
        "target": target,
        "cutter": cutter,
        "target_ref": target_ref,
        "cutter_ref": cutter_ref,
        "target_mesh_ref": target_mesh_ref,
        "cutter_mesh_ref": cutter_mesh_ref,
    }


def live_boolean_preserves_cutter_and_tracks_transform():
    reset()
    scene = make_scene("Live")
    target, cutter = scene["target"], scene["cutter"]
    target_ref, cutter_ref = scene["target_ref"], scene["cutter_ref"]
    base_before = observe.observe(target_ref, "base")
    base_digest = base_before["digest"]
    assert base_before["data"]["counts"]["vertices"] == 8 and base_before["data"]["counts"]["faces"] == 6

    added = expect_success(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD,
            {"target": target_ref, "cutter": cutter_ref, "operation": "difference", "persistence": "keep_live"},
            resource_scope(target_ref["id"]),
        ),
        intents.BOOLEAN_ADD,
        "keep_live",
        target_ref,
    )
    new_target_ref = added["affected"][0]
    modifier_ref = added["modifier"]
    assert added["targets"] == [target_ref, cutter_ref]
    assert len(added["affected"]) == 1, "non-consuming boolean must not mark cutter affected"
    assert added["cutter"] == cutter_ref and added["consumed_cutter"] is None
    assert added["consume_cutter"] is False and added["operation"] == "difference"
    assert modifier_ref["kind"] == "modifier" and modifier_ref["revision"] == 1
    assert len(added["stack"]) == 1
    entry = added["stack"][0]
    assert entry["type"] == "BOOLEAN" and entry["supported"] is True and entry["enabled"] is True
    assert entry["modifier"] == modifier_ref
    assert entry["parameters"]["operation"] == "difference"
    assert entry["parameters"]["cutter"] == cutter_ref
    assert entry["parameters"]["solver"] == "EXACT"

    truth = evaluated_truth(target)
    assert added["observations"][0]["data"]["counts"]["vertices"] == truth["counts"]["vertices"] == 8
    assert added["observations"][0]["data"]["counts"]["faces"] == truth["counts"]["faces"] == 6
    assert_matches_truth(added["observations"][0], truth)
    assert_bounds(added["observations"][0], (0.0, 0.0, 0.0), (0.5, 1.0, 1.0))
    assert added["observations"][0]["digest"] != base_digest
    assert cutter_ref["id"] in added["observations"][0]["revisions"]
    assert scene["cutter_mesh_ref"]["id"] in added["observations"][0]["revisions"]
    assert "LiveB" in bpy.data.objects
    assert resources.resolve(cutter_ref).block.as_pointer() == cutter.as_pointer()
    base_after = observe.observe(new_target_ref, "base")
    assert base_after["digest"] == base_digest
    assert base_after["data"]["counts"]["vertices"] == 8 and base_after["data"]["counts"]["faces"] == 6

    vector_before_move = dependencies.dependency_vector(new_target_ref)
    observation_before_move = observe.observe(new_target_ref, "evaluated")
    old_cutter_ref = cutter_ref
    cutter.location.x += 0.25
    cutter_ref = revisions.commit_change(cutter_ref, ["location"])["target"]
    assert cutter_ref["revision"] == old_cutter_ref["revision"] + 1
    vector_after_move = dependencies.dependency_vector(new_target_ref)
    stale = dependencies.staleness(vector_before_move, vector_after_move)
    assert stale["stale"] is True and cutter_ref["id"] in stale["changed"]
    observation_after_move = observe.observe(new_target_ref, "evaluated")
    assert observation_after_move["digest"] != observation_before_move["digest"]
    assert observation_after_move["revisions"][cutter_ref["id"]] == cutter_ref["revision"]
    assert_matches_truth(observation_after_move, evaluated_truth(target))
    assert_bounds(observation_after_move, (0.0, 0.0, 0.0), (0.75, 1.0, 1.0))
    assert observe.observe(new_target_ref, "base")["digest"] == base_digest

    expect_failure(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD,
            {"target": new_target_ref, "cutter": old_cutter_ref, "operation": "union", "persistence": "keep_live"},
            resource_scope(new_target_ref["id"]),
        ),
        intents.BOOLEAN_ADD,
        "modeling_revision_conflict",
    )
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": new_target_ref}, trusted())
    assert len(listed["stack"]) == 1 and listed["stack"][0]["modifier"] == modifier_ref
    assert listed["stack"][0]["parameters"]["cutter"] == cutter_ref

    removed = expect_success(
        modifier_stack.dispatch(
            intents.MODIFIER_REMOVE,
            {"target": new_target_ref, "modifier": modifier_ref},
            trusted(),
        ),
        intents.MODIFIER_REMOVE,
        None,
        new_target_ref,
    )
    after_remove_ref = removed["affected"][0]
    assert removed["stack"] == []
    assert resources.resolve(cutter_ref).block.as_pointer() == cutter.as_pointer()
    assert_matches_truth(removed["observations"][0], evaluated_truth(target))
    assert_bounds(removed["observations"][0], (0.0, 0.0, 0.0), (1.0, 1.0, 1.0))
    assert observe.observe(after_remove_ref, "base")["digest"] == base_digest
    return {"cutter_preserved": True, "transform_invalidated": True, "remove_keeps_cutter": True}


def baked_boolean_detaches_cutter():
    reset()
    scene = make_scene("Bake")
    target, cutter = scene["target"], scene["cutter"]
    target_ref, cutter_ref = scene["target_ref"], scene["cutter_ref"]
    added = expect_success(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD,
            {"target": target_ref, "cutter": cutter_ref, "operation": "difference", "persistence": "bake"},
            resource_scope(target_ref["id"]),
        ),
        intents.BOOLEAN_ADD,
        "bake",
        target_ref,
    )
    new_target_ref = added["affected"][0]
    assert len(added["affected"]) == 1
    assert added["stack"] == [] and added["modifier"] is None
    assert added["baked_modifier"] is not None
    assert added["consumed_cutter"] is None and added["consume_cutter"] is False
    assert "BakeB" in bpy.data.objects and resources.resolve(cutter_ref).block.as_pointer() == cutter.as_pointer()
    base = observe.observe(new_target_ref, "base")
    evaluated = observe.observe(new_target_ref, "evaluated")
    assert base["data"]["counts"]["vertices"] == 8 and base["data"]["counts"]["faces"] == 6
    assert_bounds(base, (0.0, 0.0, 0.0), (0.5, 1.0, 1.0))
    assert evaluated["digest"] == base["digest"]
    assert_matches_truth(added["observations"][0], evaluated_truth(target))
    assert cutter_ref["id"] not in added["observations"][0]["revisions"]
    assert scene["cutter_mesh_ref"]["id"] not in added["observations"][0]["revisions"]
    base_digest = base["digest"]
    vector_before = dependencies.dependency_vector(new_target_ref)
    assert cutter_ref["id"] not in vector_before

    cutter.location.x += 0.5
    cutter_ref = revisions.commit_change(cutter_ref, ["location"])["target"]
    assert cutter_ref["revision"] == 2
    base_after = observe.observe(new_target_ref, "base")
    evaluated_after = observe.observe(new_target_ref, "evaluated")
    assert base_after["digest"] == base_digest and evaluated_after["digest"] == base_digest
    assert dependencies.staleness(vector_before, dependencies.dependency_vector(new_target_ref))["stale"] is False
    assert "BakeB" in bpy.data.objects
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": new_target_ref}, trusted())
    assert listed["stack"] == []

    bevel_added = expect_success(
        modifier_stack.dispatch(
            intents.BEVEL_ADD,
            {"target": new_target_ref, "width_mm": 50.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
            trusted(),
        ),
        intents.BEVEL_ADD,
        "keep_live",
        new_target_ref,
    )
    with_stack_ref = bevel_added["affected"][0]
    base_before_invalid = observe.observe(with_stack_ref, "base")
    expect_failure(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD,
            {"target": with_stack_ref, "cutter": cutter_ref, "operation": "difference", "persistence": "bake"},
            resource_scope(with_stack_ref["id"]),
        ),
        intents.BOOLEAN_ADD,
        "modeling_invalid_order",
    )
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": with_stack_ref}, trusted())
    assert len(listed["stack"]) == 1 and listed["stack"][0]["type"] == "BEVEL"
    assert observe.observe(with_stack_ref, "base")["digest"] == base_before_invalid["digest"]
    assert resources.current_ref(target) == with_stack_ref
    assert "BakeB" in bpy.data.objects
    return {"detached_after_bake": True, "non_empty_stack_bake_rejected": True}


def consume_cutter_requires_explicit_trusted_authorization():
    reset()
    scene = make_scene("Consume")
    target, cutter = scene["target"], scene["cutter"]
    target_ref, cutter_ref = scene["target_ref"], scene["cutter_ref"]
    cutter_mesh_ref = scene["cutter_mesh_ref"]
    checkpoint = {"id": "cp-cutter-1", "verified": True, "identity": "cutter-identity-fp", "digest": "cutter-digest-fp"}
    both_scope = resource_scope(target_ref["id"], cutter_ref["id"])
    target_scope = resource_scope(target_ref["id"])

    keep_live = {"target": target_ref, "cutter": cutter_ref, "operation": "difference",
                 "persistence": "keep_live", "consume_cutter": True}
    expect_failure(
        modifier_stack.dispatch(intents.BOOLEAN_ADD, keep_live, trusted(both_scope["resources"], exclusive=False, checkpoint=checkpoint)),
        intents.BOOLEAN_ADD,
        "invalid_params",
    )
    consuming = {"target": target_ref, "cutter": cutter_ref, "operation": "difference",
                 "persistence": "bake", "consume_cutter": True}
    expect_failure(
        modifier_stack.dispatch(intents.BOOLEAN_ADD, consuming, trusted(target_scope["resources"], exclusive=False, checkpoint=checkpoint)),
        intents.BOOLEAN_ADD,
        "scope_forbidden",
    )
    for bad_checkpoint in (None, {}, {"id": "cp", "verified": False, "identity": "i", "digest": "d"},
                           {"id": "cp", "verified": True, "identity": "", "digest": "d"},
                           {"id": "cp", "verified": True, "identity": "i", "digest": ""}):
        expect_failure(
            modifier_stack.dispatch(
                intents.BOOLEAN_ADD, consuming,
                trusted(both_scope["resources"], exclusive=False, checkpoint=bad_checkpoint),
            ),
            intents.BOOLEAN_ADD,
            "unsupported",
        )
    missing_caller = trusted(both_scope["resources"], exclusive=False, checkpoint=checkpoint)
    del missing_caller["caller"]
    expect_failure(modifier_stack.dispatch(intents.BOOLEAN_ADD, consuming, missing_caller),
                   intents.BOOLEAN_ADD, "caller_identity_required")
    expect_failure(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD, consuming,
            trusted(both_scope["resources"], exclusive=False, checkpoint=checkpoint,
                    session_fact={"id": "session-1", "active": False, "authorized": True}),
        ),
        intents.BOOLEAN_ADD,
        "session_not_ready",
    )
    expect_failure(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD, consuming,
            trusted(both_scope["resources"], exclusive=False, checkpoint=checkpoint,
                    session_fact={"id": "session-1", "active": True, "authorized": False}),
        ),
        intents.BOOLEAN_ADD,
        "scope_forbidden",
    )
    assert "ConsumeB" in bpy.data.objects and resources.current_ref(target) == target_ref
    assert modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": target_ref}, trusted())["stack"] == []

    other_mesh = box_mesh("OtherMesh", (0.0, 0.0, 0.0), (0.2, 0.2, 0.2))
    other = link_object("ConsumeC", other_mesh)
    other_modifier = other.modifiers.new("Bool", "BOOLEAN")
    other_modifier.object = cutter
    expect_failure(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD, consuming,
            trusted(both_scope["resources"], exclusive=False, checkpoint=checkpoint),
        ),
        intents.BOOLEAN_ADD,
        "scope_conflict",
    )
    assert "ConsumeB" in bpy.data.objects
    assert modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": target_ref}, trusted())["stack"] == []
    assert resources.current_ref(target) == target_ref
    other.modifiers.remove(other_modifier)

    consumed = expect_success(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD, consuming,
            trusted(both_scope["resources"], exclusive=False, checkpoint=checkpoint),
        ),
        intents.BOOLEAN_ADD,
        "bake",
        target_ref,
    )
    new_target_ref = consumed["affected"][0]
    assert len(consumed["affected"]) == 2
    assert consumed["affected"][1]["id"] == cutter_ref["id"]
    assert consumed["affected"][1]["kind"] == "object"
    assert consumed["consumed_cutter"] is not None and consumed["consumed_cutter"]["id"] == cutter_ref["id"]
    assert consumed["consume_cutter"] is True
    assert "ConsumeB" not in bpy.data.objects
    try:
        resources.resolve(cutter_ref)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing"
    else:
        raise AssertionError("consumed cutter ref still resolves")
    assert resources.resolve(cutter_mesh_ref).block is not None
    assert consumed["stack"] == [] and consumed["modifier"] is None
    base = observe.observe(new_target_ref, "base")
    evaluated = observe.observe(new_target_ref, "evaluated")
    assert base["data"]["counts"]["vertices"] == 8 and base["data"]["counts"]["faces"] == 6
    assert_bounds(base, (0.0, 0.0, 0.0), (0.5, 1.0, 1.0))
    assert evaluated["digest"] == base["digest"]
    assert_matches_truth(consumed["observations"][0], evaluated_truth(target))
    assert cutter_ref["id"] not in consumed["observations"][0]["revisions"]
    assert cutter_ref["id"] not in dependencies.dependency_vector(new_target_ref)

    expect_failure(
        modifier_stack.dispatch(
            intents.BOOLEAN_ADD,
            {"target": new_target_ref, "cutter": cutter_ref, "operation": "difference", "persistence": "keep_live"},
            resource_scope(new_target_ref["id"]),
        ),
        intents.BOOLEAN_ADD,
        "modeling_resource_missing",
    )
    assert resources.current_ref(target) == new_target_ref
    assert modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": new_target_ref}, trusted())["stack"] == []
    return {"consumed_once": True, "unauthorized_consumption_rejected": True, "reconsume_rejected": True}


def boolean_operations_evaluated():
    reset()
    results = {}
    for operation, expected_bounds in (
        ("difference", ((0.0, 0.0, 0.0), (0.5, 1.0, 1.0))),
        ("intersect", ((0.5, 0.0, 0.0), (1.0, 1.0, 1.0))),
        ("union", ((0.0, -0.5, -0.5), (1.5, 1.5, 1.5))),
    ):
        reset()
        scene = make_scene("Op")
        target_ref, cutter_ref = scene["target_ref"], scene["cutter_ref"]
        added = expect_success(
            modifier_stack.dispatch(
                intents.BOOLEAN_ADD,
                {"target": target_ref, "cutter": cutter_ref, "operation": operation, "persistence": "keep_live"},
                trusted(exclusive=True),
            ),
            intents.BOOLEAN_ADD,
            "keep_live",
            target_ref,
        )
        truth = evaluated_truth(scene["target"])
        assert_matches_truth(added["observations"][0], truth)
        assert_bounds(added["observations"][0], expected_bounds[0], expected_bounds[1])
        results[operation] = {
            "digest": added["observations"][0]["digest"],
            "counts": added["observations"][0]["data"]["counts"],
        }
    assert len({entry["digest"] for entry in results.values()}) == 3
    return {"operations": sorted(results), "distinct_digests": 3}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "live_boolean_preserves_cutter_and_tracks_transform": live_boolean_preserves_cutter_and_tracks_transform,
        "baked_boolean_detaches_cutter": baked_boolean_detaches_cutter,
        "consume_cutter_requires_explicit_trusted_authorization": consume_cutter_requires_explicit_trusted_authorization,
        "boolean_operations_evaluated": boolean_operations_evaluated,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("BOOLEAN_LIVE_DEPENDENCIES_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("BOOLEAN_LIVE_DEPENDENCIES " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
