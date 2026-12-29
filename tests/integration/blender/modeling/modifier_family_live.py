"""Real Blender 4.2 semantics for the six typed modifier effect families and mixed stacks."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import effects, modifier_stack, observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.effects import spec as effect_spec  # noqa: E402
from dsh_blender_runtime.generated import registry  # noqa: E402

CUBE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4),
    (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
]
BASE_COUNTS = {"vertices": 8, "edges": 12, "faces": 6, "triangles": 12, "boundary_edges": 0}
CHECKPOINT = {"id": "cp-1", "verified": True, "identity": "cutter-identity", "digest": "cutter-digest"}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def box_mesh(name, origin=(0.0, 0.0, 0.0), size=(1.0, 1.0, 1.0)):
    ox, oy, oz = origin
    sx, sy, sz = size
    verts = [(ox + x * sx, oy + y * sy, oz + z * sz) for (x, y, z) in CUBE_VERTS]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], CUBE_FACES)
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


def resource_scope(*ids, checkpoint=None):
    return trusted(ids, exclusive=False, checkpoint=checkpoint)


def expect_failure(result, op, code):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False, (op, result)
    assert result["failure"]["code"] == code, (op, code, result["failure"])
    if op in effects.EFFECT_DECLARED_ERRORS:
        assert result["failure"]["code"] in effects.EFFECT_DECLARED_ERRORS[op], (op, result["failure"]["code"])
    assert result["failure"]["scene_changed"] is False, (op, result["failure"])
    assert result["failure"]["recovery"] == "rejected_before_write", (op, result["failure"])
    assert result["affected"] == [], (op, result)
    return result


def expect_success(result, op, persistence, old_target_ref):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, (op, result)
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
    assert "counts" in observation["data"] and "vertices" in observation["data"]["counts"]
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
        for actual, expected in zip(actual_bounds[key], expected_bounds[key]):
            assert abs(actual - expected) <= 1e-6, (key, actual_bounds[key], expected_bounds[key])


def assert_close(actual, expected, label):
    if isinstance(expected, list):
        assert isinstance(actual, list) and len(actual) == len(expected), (label, actual, expected)
        for a, e in zip(actual, expected):
            assert_close(a, e, label)
        return
    if isinstance(expected, float):
        assert abs(float(actual) - expected) <= 1e-3, (label, actual, expected)
        return
    assert actual == expected, (label, actual, expected)


def assert_parameters_match(actual, expected):
    for key, value in expected.items():
        if isinstance(value, dict) and "id" in value:
            assert actual[key] is not None and actual[key]["id"] == value["id"], (key, actual[key], value)
        else:
            assert_close(actual[key], value, key)


def assert_base_unchanged(ob, obj_ref, base_digest):
    base = observe.observe(obj_ref, "base")
    assert base["digest"] == base_digest, "base geometry must stay unchanged"
    counts = base["data"]["counts"]
    for key, expected in BASE_COUNTS.items():
        assert counts[key] == expected, (key, counts, BASE_COUNTS)
    assert ob.data is not None


def assert_resolves(ref):
    assert resources.resolve(ref).ref == ref


def assert_missing(ref):
    try:
        resources.resolve(ref)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing", error.code
    else:
        raise AssertionError("resource ref still resolves: " + ref["id"])


def add_effect(obj_ref, effect, parameters, persistence="keep_live", *, context=None):
    args = {
        "target": obj_ref,
        "effect": effect,
        "parameters": parameters,
        "persistence": persistence,
    }
    result = effects.dispatch(effects.EFFECT_ADD, args, context if context is not None else trusted())
    return expect_success(result, effects.EFFECT_ADD, persistence, obj_ref)


def set_effect(obj_ref, modifier_ref, parameters, *, context=None):
    args = {"target": obj_ref, "modifier": modifier_ref, "parameters": parameters}
    context = context if context is not None else resource_scope(obj_ref["id"], modifier_ref["id"])
    result = effects.dispatch(effects.EFFECT_SET, args, context)
    return expect_success(result, effects.EFFECT_SET, None, obj_ref)


def check_bevel_geometry(changed, added):
    assert changed["data"]["counts"]["faces"] > added["data"]["counts"]["faces"]


def check_subdivision_geometry(changed, added):
    assert changed["data"]["counts"]["vertices"] > added["data"]["counts"]["vertices"]
    assert changed["data"]["counts"]["faces"] > added["data"]["counts"]["faces"]


def check_solidify_geometry(changed, added):
    assert changed["data"]["counts"]["vertices"] == added["data"]["counts"]["vertices"]
    assert changed["digest"] != added["digest"]


def check_mirror_geometry(changed, added):
    assert changed["data"]["counts"]["vertices"] > added["data"]["counts"]["vertices"]
    assert changed["data"]["bounds"]["size"][1] > added["data"]["bounds"]["size"][1]


def check_array_geometry(changed, added):
    assert changed["data"]["counts"]["vertices"] > added["data"]["counts"]["vertices"]
    assert changed["data"]["bounds"]["size"][0] > added["data"]["bounds"]["size"][0]


def check_boolean_geometry(changed, added):
    assert added["data"]["bounds"]["size"][0] < 1.0
    assert changed["data"]["bounds"]["size"][0] > 1.0


FAMILIES = {
    "bevel": (
        lambda cutter_ref: {"width_mm": 100.0, "segments": 2, "angle_deg": 30.0},
        {"segments": 3},
        check_bevel_geometry,
    ),
    "subdivision_surface": (
        lambda cutter_ref: {"levels": 1, "render_levels": 1, "subdivision_type": "catmull_clark"},
        {"levels": 2},
        check_subdivision_geometry,
    ),
    "solidify": (
        lambda cutter_ref: {"thickness_mm": 100.0},
        {"thickness_mm": 200.0},
        check_solidify_geometry,
    ),
    "mirror": (
        lambda cutter_ref: {"axes": ["x"]},
        {"axes": ["x", "y"]},
        check_mirror_geometry,
    ),
    "array": (
        lambda cutter_ref: {"count": 2},
        {"count": 3},
        check_array_geometry,
    ),
    "boolean": (
        lambda cutter_ref: {"operation": "difference", "cutter": cutter_ref},
        {"operation": "union"},
        check_boolean_geometry,
    ),
}


def run_family(effect, make_params, set_params, geometry_check):
    reset()
    mesh = box_mesh(effect + "Mesh")
    ob = link_object(effect + "Object", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    cutter_ref = None
    if effect == "boolean":
        cutter_mesh = box_mesh("CutterMesh", (0.5, 0.0, 0.0))
        cutter = link_object("Cutter", cutter_mesh)
        resources.adopt(cutter_mesh, "mesh")
        cutter_ref = resources.adopt(cutter, "object")
    base = observe.observe(obj_ref, "base")
    base_digest = base["digest"]
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    assert listed["ok"] is True and listed["complete"] is True and listed["stack"] == [] and listed["count"] == 0
    add_params = make_params(cutter_ref)
    added = add_effect(obj_ref, effect, add_params)
    obj_ref = added["affected"][0]
    mod_ref = added["modifier"]
    assert mod_ref["kind"] == "modifier" and mod_ref["revision"] == 1
    assert added["effect"] == effect
    added_digest = added["observations"][0]["digest"]
    assert added_digest != base_digest
    assert_matches_truth(added["observations"][0], evaluated_truth(ob))
    assert_base_unchanged(ob, obj_ref, base_digest)
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    entry = listed["stack"][0]
    expected_type = effect_spec.effect_spec(effect).blender_type
    assert entry["type"] == expected_type and entry["effect"] == effect
    assert entry["supported"] is True and entry["enabled"] is True and entry["modifier"] == mod_ref
    normalized = effect_spec.validate_parameters(effect, add_params, mode="add")
    assert_parameters_match(entry["parameters"], normalized)
    changed = set_effect(obj_ref, mod_ref, set_params)
    obj_ref = changed["affected"][0]
    mod_ref = changed["affected"][1]
    assert mod_ref["revision"] == 2 and changed["effect"] == effect
    changed_digest = changed["observations"][0]["digest"]
    assert changed_digest != added_digest
    assert_matches_truth(changed["observations"][0], evaluated_truth(ob))
    geometry_check(changed["observations"][0], added["observations"][0])
    assert_base_unchanged(ob, obj_ref, base_digest)
    return _toggle_remove_family(
        ob, obj_ref, mod_ref, base_digest, changed_digest, cutter_ref, added, changed
    )


def _toggle_remove_family(ob, obj_ref, mod_ref, base_digest, changed_digest, cutter_ref, added, changed):
    disabled = expect_success(
        effects.dispatch(
            effects.EFFECT_ENABLE,
            {"target": obj_ref, "modifier": mod_ref, "enabled": False},
            trusted(),
        ),
        effects.EFFECT_ENABLE,
        None,
        obj_ref,
    )
    obj_ref = disabled["affected"][0]
    mod_ref = disabled["affected"][1]
    assert disabled["observations"][0]["data"]["counts"]["vertices"] == BASE_COUNTS["vertices"]
    assert disabled["observations"][0]["data"]["counts"]["faces"] == BASE_COUNTS["faces"]
    assert_matches_truth(disabled["observations"][0], evaluated_truth(ob))
    enabled = expect_success(
        effects.dispatch(
            effects.EFFECT_ENABLE,
            {"target": obj_ref, "modifier": mod_ref, "enabled": True},
            trusted(),
        ),
        effects.EFFECT_ENABLE,
        None,
        obj_ref,
    )
    obj_ref = enabled["affected"][0]
    mod_ref = enabled["affected"][1]
    assert enabled["observations"][0]["digest"] == changed_digest
    assert_matches_truth(enabled["observations"][0], evaluated_truth(ob))
    removed = expect_success(
        effects.dispatch(
            effects.EFFECT_REMOVE,
            {"target": obj_ref, "modifier": mod_ref},
            trusted(),
        ),
        effects.EFFECT_REMOVE,
        None,
        obj_ref,
    )
    obj_ref = removed["affected"][0]
    assert removed["stack"] == [] and removed["modifier"] is None
    assert removed["removed_modifier"] == mod_ref
    assert_missing(mod_ref)
    assert_base_unchanged(ob, obj_ref, base_digest)
    assert_matches_truth(removed["observations"][0], evaluated_truth(ob))
    if cutter_ref is not None:
        assert "Cutter" in bpy.data.objects
        assert_resolves(cutter_ref)
    return {
        "added_faces": added["observations"][0]["data"]["counts"]["faces"],
        "changed_faces": changed["observations"][0]["data"]["counts"]["faces"],
        "removed": True,
    }


def effect_families_lifecycle():
    summary = {}
    for effect, (make_params, set_params, geometry_check) in FAMILIES.items():
        summary[effect] = run_family(effect, make_params, set_params, geometry_check)
    return summary


def make_gn_tree():
    tree = bpy.data.node_groups.new("DownstreamGN", "GeometryNodeTree")
    tree.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    tree.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    nodes = tree.nodes
    links = tree.links
    group_input = nodes.new("NodeGroupInput")
    group_output = nodes.new("NodeGroupOutput")
    transform = nodes.new("GeometryNodeTransform")
    transform.inputs["Translation"].default_value = (0.25, 0.0, 0.0)
    links.new(group_input.outputs["Geometry"], transform.inputs["Geometry"])
    links.new(transform.outputs["Geometry"], group_output.inputs["Geometry"])
    return tree


def stack_setup():
    reset()
    mesh = box_mesh("StackMesh")
    ob = link_object("StackObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    base_digest = observe.observe(obj_ref, "base")["digest"]
    added = {}
    added["bevel"] = add_effect(obj_ref, "bevel", {"width_mm": 50.0, "segments": 1, "angle_deg": 30.0})
    obj_ref = added["bevel"]["affected"][0]
    first_only = added["bevel"]["observations"][0]
    for effect, parameters in (
        ("solidify", {"thickness_mm": 100.0}),
        ("array", {"count": 2}),
        ("subdivision_surface", {"levels": 1}),
        ("mirror", {"axes": ["x"]}),
    ):
        result = add_effect(obj_ref, effect, parameters)
        obj_ref = result["affected"][0]
        added[effect] = result
    gn_modifier = ob.modifiers.new("DownstreamGN", "NODES")
    gn_modifier.node_group = make_gn_tree()
    gn_ref = resources.adopt_modifier(ob, gn_modifier)
    refs = {effect: result["modifier"] for effect, result in added.items()}
    refs["gn"] = gn_ref
    return {
        "ob": ob,
        "obj_ref": obj_ref,
        "base_digest": base_digest,
        "first_only": first_only,
        "refs": refs,
        "added": added,
    }


def verify_stack_setup(state):
    ob = state["ob"]
    obj_ref = state["obj_ref"]
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    assert listed["ok"] is True
    expected = ["BEVEL", "SOLIDIFY", "ARRAY", "SUBSURF", "MIRROR", "NODES"]
    assert [entry["type"] for entry in listed["stack"]] == expected
    order = ["bevel", "solidify", "array", "subdivision_surface", "mirror", "gn"]
    assert [entry["modifier"] for entry in listed["stack"]] == [state["refs"][key] for key in order]
    for entry in listed["stack"][:5]:
        assert entry["supported"] is True and entry["parameters"] is not None
    assert listed["stack"][5]["supported"] is False and listed["stack"][5]["parameters"] is None
    assert_resolves(state["refs"]["gn"])
    observation = observe.observe(obj_ref, "evaluated")
    assert_matches_truth(observation, evaluated_truth(ob))
    gn_modifier = ob.modifiers[-1]
    gn_modifier.show_viewport = False
    without_gn = evaluated_truth(ob)
    gn_modifier.show_viewport = True
    assert observation["data"]["bounds"]["min"][0] - without_gn["bounds"]["min"][0] >= 0.25 - 1e-4, (
        "downstream GN transform must shift evaluated bounds"
    )
    for key, expected in without_gn["counts"].items():
        assert observation["data"]["counts"][key] == expected, (key, observation["data"]["counts"], without_gn["counts"])
    assert_base_unchanged(ob, obj_ref, state["base_digest"])
    state["digest_after_setup"] = observation["digest"]
    state["listed"] = listed
    return state


def verify_param_isolation(state):
    ob = state["ob"]
    obj_ref = state["obj_ref"]
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    array_ref = listed["stack"][2]["modifier"]
    before = observe.observe(obj_ref, "evaluated")
    before_refs = {key: listed["stack"][index]["modifier"] for index, key in enumerate(
        ("bevel", "solidify", "array", "subdivision_surface", "mirror")
    )}
    changed = set_effect(obj_ref, array_ref, {"count": 3})
    obj_ref = changed["affected"][0]
    new_array_ref = changed["affected"][1]
    assert new_array_ref["revision"] == array_ref["revision"] + 1
    for key in ("bevel", "solidify", "subdivision_surface", "mirror"):
        assert_resolves(before_refs[key])
        assert resources.resolve(before_refs[key]).ref == before_refs[key]
    after_listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    assert [entry["type"] for entry in after_listed["stack"]] == [entry["type"] for entry in listed["stack"]]
    assert after_listed["stack"][2]["modifier"] == new_array_ref
    assert_matches_truth(changed["observations"][0], evaluated_truth(ob))
    assert changed["observations"][0]["digest"] != before["digest"]
    assert changed["observations"][0]["data"]["counts"]["vertices"] > before["data"]["counts"]["vertices"]
    assert_base_unchanged(ob, obj_ref, state["base_digest"])
    state["obj_ref"] = obj_ref
    state["refs"]["array"] = new_array_ref
    state["digest_after_set"] = changed["observations"][0]["digest"]
    return state


def verify_toggle_and_move(state):
    ob = state["ob"]
    obj_ref = state["obj_ref"]
    subdiv_ref = state["refs"]["subdivision_surface"]
    disabled = expect_success(
        effects.dispatch(
            effects.EFFECT_ENABLE, {"target": obj_ref, "modifier": subdiv_ref, "enabled": False}, trusted()
        ),
        effects.EFFECT_ENABLE, None, obj_ref,
    )
    obj_ref = disabled["affected"][0]
    subdiv_ref = disabled["affected"][1]
    assert disabled["observations"][0]["data"]["counts"]["vertices"] < state["added"]["subdivision_surface"]["observations"][0]["data"]["counts"]["vertices"]
    assert_matches_truth(disabled["observations"][0], evaluated_truth(ob))
    enabled = expect_success(
        effects.dispatch(
            effects.EFFECT_ENABLE, {"target": obj_ref, "modifier": subdiv_ref, "enabled": True}, trusted()
        ),
        effects.EFFECT_ENABLE, None, obj_ref,
    )
    obj_ref = enabled["affected"][0]
    subdiv_ref = enabled["affected"][1]
    assert enabled["observations"][0]["digest"] == state["digest_after_set"]
    mirror_ref = state["refs"]["mirror"]
    moved = expect_success(
        effects.dispatch(
            effects.EFFECT_MOVE, {"target": obj_ref, "modifier": mirror_ref, "index": 1}, trusted()
        ),
        effects.EFFECT_MOVE, None, obj_ref,
    )
    obj_ref = moved["affected"][0]
    mirror_ref = moved["affected"][1]
    assert mirror_ref["revision"] == state["refs"]["mirror"]["revision"] + 1
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    assert [entry["type"] for entry in listed["stack"]] == ["BEVEL", "MIRROR", "SOLIDIFY", "ARRAY", "SUBSURF", "NODES"]
    assert_matches_truth(moved["observations"][0], evaluated_truth(ob))
    restored = expect_success(
        effects.dispatch(
            effects.EFFECT_MOVE, {"target": obj_ref, "modifier": mirror_ref, "index": 4}, trusted()
        ),
        effects.EFFECT_MOVE, None, obj_ref,
    )
    obj_ref = restored["affected"][0]
    mirror_ref = restored["affected"][1]
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    assert [entry["type"] for entry in listed["stack"]] == ["BEVEL", "SOLIDIFY", "ARRAY", "SUBSURF", "MIRROR", "NODES"]
    assert restored["observations"][0]["digest"] == state["digest_after_set"]
    assert_matches_truth(restored["observations"][0], evaluated_truth(ob))
    state["obj_ref"] = obj_ref
    state["refs"]["subdivision_surface"] = subdiv_ref
    state["refs"]["mirror"] = mirror_ref
    return state


def verify_bake_and_removal(state):
    ob = state["ob"]
    obj_ref = state["obj_ref"]
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    bevel_ref = listed["stack"][0]["modifier"]
    baked = expect_success(
        effects.dispatch(
            effects.EFFECT_BAKE,
            {"target": obj_ref, "modifier": bevel_ref, "persistence": "bake"},
            resource_scope(obj_ref["id"], bevel_ref["id"]),
        ),
        effects.EFFECT_BAKE, "bake", obj_ref,
    )
    obj_ref = baked["affected"][0]
    assert baked["baked_modifier"] == bevel_ref and baked["modifier"] is None
    assert [entry["type"] for entry in baked["stack"]] == ["SOLIDIFY", "ARRAY", "SUBSURF", "MIRROR", "NODES"]
    assert_missing(bevel_ref)
    for key in ("solidify", "array", "subdivision_surface", "mirror", "gn"):
        assert_resolves(state["refs"][key])
    base = observe.observe(obj_ref, "base")
    assert base["digest"] == state["first_only"]["digest"], "baked base must equal the baked modifier result"
    assert base["data"]["counts"] == state["first_only"]["data"]["counts"]
    assert_matches_truth(baked["observations"][0], evaluated_truth(ob))
    assert_base_unchanged_after_bake(ob, obj_ref, base["digest"], base["data"]["counts"])
    solidify_ref = baked["stack"][0]["modifier"]
    changed = set_effect(obj_ref, solidify_ref, {"thickness_mm": 200.0})
    obj_ref = changed["affected"][0]
    new_solidify_ref = changed["affected"][1]
    assert new_solidify_ref["revision"] == solidify_ref["revision"] + 1
    for key in ("array", "subdivision_surface", "mirror", "gn"):
        assert_resolves(state["refs"][key])
    assert observe.observe(obj_ref, "base")["digest"] == base["digest"]
    assert_matches_truth(changed["observations"][0], evaluated_truth(ob))
    subdiv_ref = changed["stack"][2]["modifier"]
    removed = expect_success(
        effects.dispatch(effects.EFFECT_REMOVE, {"target": obj_ref, "modifier": subdiv_ref}, trusted()),
        effects.EFFECT_REMOVE, None, obj_ref,
    )
    obj_ref = removed["affected"][0]
    assert [entry["type"] for entry in removed["stack"]] == ["SOLIDIFY", "ARRAY", "MIRROR", "NODES"]
    assert_missing(subdiv_ref)
    assert observe.observe(obj_ref, "base")["digest"] == base["digest"]
    assert_matches_truth(removed["observations"][0], evaluated_truth(ob))
    return {"baked_digest": base["digest"], "remaining": len(removed["stack"])}


def assert_base_unchanged_after_bake(ob, obj_ref, base_digest, expected_counts):
    base = observe.observe(obj_ref, "base")
    assert base["digest"] == base_digest
    assert base["data"]["counts"] == expected_counts
    assert ob.data is not None


def stack_order_and_mixed_gn_downstream():
    state = stack_setup()
    state = verify_stack_setup(state)
    state = verify_param_isolation(state)
    state = verify_toggle_and_move(state)
    summary = verify_bake_and_removal(state)
    summary["mixed_stack"] = True
    summary["gn_downstream"] = True
    return summary


def consuming_boolean_live():
    reset()
    target_mesh = box_mesh("ConsumeMesh")
    target = link_object("ConsumeTarget", target_mesh)
    resources.adopt(target_mesh, "mesh")
    target_ref = resources.adopt(target, "object")
    cutter_mesh = box_mesh("ConsumeCutterMesh", (0.5, 0.0, 0.0))
    cutter = link_object("ConsumeCutter", cutter_mesh)
    resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    args = {
        "target": target_ref,
        "effect": "boolean",
        "parameters": {"operation": "difference", "cutter": cutter_ref},
        "persistence": "bake",
        "consume_cutter": True,
    }
    context = resource_scope(target_ref["id"], cutter_ref["id"], checkpoint=CHECKPOINT)
    consumed = expect_success(effects.dispatch(effects.EFFECT_ADD, args, context), effects.EFFECT_ADD, "bake", target_ref)
    new_ref = consumed["affected"][0]
    assert consumed["consume_cutter"] is True
    assert len(consumed["affected"]) == 2 and consumed["affected"][1]["id"] == cutter_ref["id"]
    assert consumed["consumed_cutter"] is not None and consumed["consumed_cutter"]["id"] == cutter_ref["id"]
    assert "ConsumeCutter" not in bpy.data.objects
    assert_missing(cutter_ref)
    assert consumed["stack"] == [] and consumed["modifier"] is None
    assert_missing(consumed["baked_modifier"])
    base = observe.observe(new_ref, "base")
    assert base["data"]["counts"]["vertices"] == 8 and base["data"]["counts"]["faces"] == 6
    assert abs(base["data"]["bounds"]["size"][0] - 0.5) <= 1e-6
    assert observe.observe(new_ref, "evaluated")["digest"] == base["digest"]
    assert_matches_truth(consumed["observations"][0], evaluated_truth(target))

    reset()
    target_mesh = box_mesh("ConflictMesh")
    target = link_object("ConflictTarget", target_mesh)
    resources.adopt(target_mesh, "mesh")
    target_ref = resources.adopt(target, "object")
    cutter_mesh = box_mesh("ConflictCutterMesh", (0.5, 0.0, 0.0))
    cutter = link_object("ConflictCutter", cutter_mesh)
    resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    other_mesh = box_mesh("OtherMesh")
    other = link_object("OtherObject", other_mesh)
    resources.adopt(other_mesh, "mesh")
    resources.adopt(other, "object")
    other_modifier = other.modifiers.new("Reference", "BOOLEAN")
    other_modifier.object = cutter
    args = {
        "target": target_ref,
        "effect": "boolean",
        "parameters": {"operation": "union", "cutter": cutter_ref},
        "persistence": "bake",
        "consume_cutter": True,
    }
    context = resource_scope(target_ref["id"], cutter_ref["id"], checkpoint=CHECKPOINT)
    expect_failure(effects.dispatch(effects.EFFECT_ADD, args, context), effects.EFFECT_ADD, "scope_conflict")
    assert "ConflictCutter" in bpy.data.objects
    assert effects.dispatch(effects.EFFECT_LIST, {"target": target_ref}, trusted())["stack"] == []
    assert_resolves(target_ref)
    assert_resolves(cutter_ref)
    return {"consumed_once": True, "conflict_rejected": True}


def state_snapshot(ob):
    obj_ref = resources.current_ref(ob, "object")
    modifiers = [resources.current_ref(modifier, "modifier", owner=ob) for modifier in ob.modifiers]
    base = observe.observe(obj_ref, "base")
    return obj_ref, modifiers, base["digest"]


def assert_snapshot_unchanged(ob, snapshot):
    current = state_snapshot(ob)
    assert current == snapshot, (current, snapshot)


def contract_consistency():
    schema = effects.action_schema()
    json.dumps(schema, allow_nan=False)
    assert modifier_stack.dispatch_effect is effects.dispatch
    legacy = modifier_stack.dispatch(effects.EFFECT_ADD, {}, trusted())
    expect_failure(legacy, "legacy_modifier_dispatch", "unsupported")
    declared = getattr(registry, "MODELING_ACTIONS", {}) or {}
    matched = []
    for op in effects.ACTION_NAMES:
        if op in declared:
            row = declared[op]
            assert row.get("effect") == schema["actions"][op]["effect"], (op, row)
            assert set(row.get("errors") or []) == set(effects.EFFECT_DECLARED_ERRORS[op]), (op, row.get("errors"))
            matched.append(op)
    return {"schema_actions": len(schema["actions"]), "declared_effect_actions": matched}


def displace_rejections(ob, obj_ref, displace_ref):
    snapshot = state_snapshot(ob)
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    assert listed["stack"][0]["supported"] is False and listed["stack"][0]["effect"] is None
    assert listed["stack"][0]["parameters"] is None
    cases = [
        (effects.EFFECT_SET, {"target": obj_ref, "modifier": displace_ref, "parameters": {"levels": 1}}),
        (effects.EFFECT_ENABLE, {"target": obj_ref, "modifier": displace_ref, "enabled": False}),
        (effects.EFFECT_REMOVE, {"target": obj_ref, "modifier": displace_ref}),
        (effects.EFFECT_BAKE, {"target": obj_ref, "modifier": displace_ref, "persistence": "bake"}),
    ]
    for op, args in cases:
        expect_failure(effects.dispatch(op, args, trusted()), op, "unsupported")
        assert_snapshot_unchanged(ob, snapshot)
    return snapshot


def boolean_and_trusted_rejections(obj_ref, cutter_ref):
    same_cutter = {
        "target": obj_ref,
        "effect": "boolean",
        "parameters": {"operation": "difference", "cutter": obj_ref},
        "persistence": "keep_live",
    }
    expect_failure(effects.dispatch(effects.EFFECT_ADD, same_cutter, trusted()), effects.EFFECT_ADD, "invalid_params")
    keep_live = {
        "target": obj_ref,
        "effect": "boolean",
        "parameters": {"operation": "difference", "cutter": cutter_ref},
        "persistence": "keep_live",
        "consume_cutter": True,
    }
    both = resource_scope(obj_ref["id"], cutter_ref["id"], checkpoint=CHECKPOINT)
    expect_failure(effects.dispatch(effects.EFFECT_ADD, keep_live, both), effects.EFFECT_ADD, "invalid_params")
    consuming = dict(keep_live, persistence="bake")
    expect_failure(
        effects.dispatch(effects.EFFECT_ADD, consuming, resource_scope(obj_ref["id"], cutter_ref["id"])),
        effects.EFFECT_ADD, "unsupported",
    )
    expect_failure(
        effects.dispatch(
            effects.EFFECT_ADD, consuming, resource_scope(obj_ref["id"], checkpoint=CHECKPOINT)
        ),
        effects.EFFECT_ADD, "scope_forbidden",
    )
    expect_failure(effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, None), effects.EFFECT_LIST, "caller_identity_required")
    inactive = trusted(session_fact={"id": "session-1", "active": False, "authorized": True})
    expect_failure(effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, inactive), effects.EFFECT_LIST, "session_not_ready")
    unauthorized = trusted(session_fact={"id": "session-1", "active": True, "authorized": False})
    expect_failure(effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, unauthorized), effects.EFFECT_LIST, "scope_forbidden")


def unsupported_and_rejections():
    reset()
    mesh = box_mesh("RejectMesh")
    ob = link_object("RejectObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    cutter_mesh = box_mesh("RejectCutterMesh", (0.5, 0.0, 0.0))
    cutter = link_object("RejectCutter", cutter_mesh)
    resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    displace = ob.modifiers.new("Displace", "DISPLACE")
    displace_ref = resources.adopt_modifier(ob, displace)
    displace_rejections(ob, obj_ref, displace_ref)
    added = add_effect(obj_ref, "mirror", {"axes": ["x"]})
    obj_ref = added["affected"][0]
    mirror_ref = added["modifier"]
    added = add_effect(obj_ref, "array", {"count": 2})
    obj_ref = added["affected"][0]
    array_ref = added["modifier"]
    snapshot = state_snapshot(ob)
    mismatch = effects.dispatch(
        effects.EFFECT_SET, {"target": obj_ref, "modifier": mirror_ref, "parameters": {"levels": 1}}, trusted()
    )
    expect_failure(mismatch, effects.EFFECT_SET, "unsupported")
    noop = effects.dispatch(
        effects.EFFECT_SET, {"target": obj_ref, "modifier": mirror_ref, "parameters": {"axes": ["x"]}}, trusted()
    )
    expect_failure(noop, effects.EFFECT_SET, "invalid_params")
    enabled = effects.dispatch(
        effects.EFFECT_ENABLE, {"target": obj_ref, "modifier": mirror_ref, "enabled": True}, trusted()
    )
    expect_failure(enabled, effects.EFFECT_ENABLE, "invalid_params")
    out_of_range = effects.dispatch(
        effects.EFFECT_MOVE, {"target": obj_ref, "modifier": mirror_ref, "index": 5}, trusted()
    )
    expect_failure(out_of_range, effects.EFFECT_MOVE, "modeling_invalid_order")
    same_index = effects.dispatch(
        effects.EFFECT_MOVE, {"target": obj_ref, "modifier": mirror_ref, "index": 1}, trusted()
    )
    expect_failure(same_index, effects.EFFECT_MOVE, "modeling_invalid_order")
    bake_second = effects.dispatch(
        effects.EFFECT_BAKE,
        {"target": obj_ref, "modifier": array_ref, "persistence": "bake"},
        resource_scope(obj_ref["id"], array_ref["id"]),
    )
    expect_failure(bake_second, effects.EFFECT_BAKE, "modeling_invalid_order")
    bake_add = effects.dispatch(
        effects.EFFECT_ADD,
        {"target": obj_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "bake"},
        trusted(),
    )
    expect_failure(bake_add, effects.EFFECT_ADD, "modeling_invalid_order")
    bad_args = [
        {"target": obj_ref, "effect": "displace", "parameters": {}, "persistence": "keep_live"},
        {"target": obj_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "live"},
        {"target": obj_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "keep_live", "consume_cutter": True},
    ]
    for args in bad_args:
        expect_failure(effects.dispatch(effects.EFFECT_ADD, args, trusted()), effects.EFFECT_ADD, "invalid_params")
    for op, args in (
        (effects.EFFECT_SET, {"target": obj_ref, "modifier": mirror_ref, "parameters": {"bogus": 1}}),
        (effects.EFFECT_MOVE, {"target": obj_ref, "modifier": mirror_ref}),
        (effects.EFFECT_ENABLE, {"target": obj_ref, "modifier": mirror_ref, "enabled": 1}),
    ):
        expect_failure(effects.dispatch(op, args, trusted()), op, "invalid_params")
    boolean_and_trusted_rejections(obj_ref, cutter_ref)
    assert_snapshot_unchanged(ob, snapshot)
    assert [modifier.name for modifier in ob.modifiers] == ["Displace", "Mirror", "Array"]
    ob.location.x = 1.5
    new_obj_ref = revisions.commit_change(obj_ref, ["location"])["target"]
    stale = effects.dispatch(effects.EFFECT_LIST, {"target": obj_ref}, trusted())
    expect_failure(stale, effects.EFFECT_LIST, "modeling_revision_conflict")
    listed = effects.dispatch(effects.EFFECT_LIST, {"target": new_obj_ref}, trusted())
    assert [entry["name"] for entry in listed["stack"]] == ["Displace", "Mirror", "Array"]
    assert_resolves(mirror_ref) and assert_resolves(array_ref) and assert_resolves(displace_ref)
    return {"unsupported_rejected": True, "dirty_state_free": True, "stale_rejected": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "contract_consistency": contract_consistency,
        "effect_families_lifecycle": effect_families_lifecycle,
        "stack_order_and_mixed_gn_downstream": stack_order_and_mixed_gn_downstream,
        "consuming_boolean_live": consuming_boolean_live,
        "unsupported_and_rejections": unsupported_and_rejections,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("MODIFIER_FAMILY_LIVE_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("MODIFIER_FAMILY_LIVE " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
