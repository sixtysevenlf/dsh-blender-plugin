# -*- coding: utf-8 -*-
"""Real Blender 4.2 regression for 8.3 immediate geometry family (standalone pending wiring).

Covers primitive creation from an empty scene with controllable length/width/height and
position, stable object/mesh registration, unified intent/write plan/observation/receipt,
failure-local cleanup, and bounded slices for stacking/lofting, immediate bevel, boolean
cutting/holes/slots, mirror/array, shading and normals against the frozen 1.2 golden values.
"""

import json
import math
import sys
from contextlib import contextmanager
from itertools import product
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
GOLDEN = json.loads(
    (ROOT / "tests/fixtures/modeling/legacy-geometry-golden.json").read_text(encoding="utf-8")
)
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.geometry import geo as legacy_geo  # noqa: E402
from dsh_blender_runtime.modeling import checkpoint, observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.actions import create_primitive  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as actions_dispatch  # noqa: E402
from dsh_blender_runtime.modeling.actions import protected_immediate  # noqa: E402
from dsh_blender_runtime.modeling.immediate import cut, dispatch as immediate, finish, primitives  # noqa: E402

UNIT = (0.0, 1.0)
CUBE = (8, 12, 6)
SESSION = "wf28-immediate-session"
AGENT = "wf28-immediate-agent"
CUBE_VERTS = [
    (0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 1.0),
    (1.0, 1.0, 1.0),
    (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1),
    (4, 5, 6, 7),
    (0, 1, 5, 4),
    (1, 2, 6, 5),
    (2, 3, 7, 6),
    (3, 0, 4, 7),
]
LEGACY_NAMES = (
    "bevel",
    "boolean",
    "box",
    "cyl",
    "hole_cut",
    "join",
    "linear_array",
    "loft",
    "mirror",
    "prism",
    "recalc_normals",
    "shade_auto",
    "shade_flat",
    "slots_cut",
    "stack",
)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()
    revisions._FENCE_STATES.clear()


def write_context(role="main", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }


def scene_fingerprint():
    scene = bpy.context.scene
    return {
        "objects": sorted(ob.as_pointer() for ob in bpy.data.objects),
        "scene_objects": sorted(ob.as_pointer() for ob in scene.objects),
        "meshes": sorted(mesh.as_pointer() for mesh in bpy.data.meshes),
        "index": scene.get(resources.INDEX_NAMESPACE),
    }


def r6(value):
    return round(float(value), 6)


def approx(actual, expected, tol=1e-6):
    assert len(actual) == len(expected), (actual, expected)
    for left, right in zip(actual, expected):
        assert abs(float(left) - float(right)) <= tol, (actual, expected)


def world_points(ob, matrix=None):
    transform = ob.matrix_world if matrix is None else matrix
    return [transform @ vertex.co for vertex in ob.data.vertices]


def rounded_points(points):
    return sorted(tuple(r6(c) for c in point) for point in points)


def topology(ob):
    mesh = ob.data
    return [len(mesh.vertices), len(mesh.edges), len(mesh.polygons)]


def triangles(ob):
    return sum(max(0, len(polygon.vertices) - 2) for polygon in ob.data.polygons)


def signed_volume(ob):
    bm = bmesh.new()
    try:
        bm.from_mesh(ob.data)
        bm.transform(ob.matrix_world)
        assert all(edge.is_manifold for edge in bm.edges), "expected a closed mesh"
        return r6(bm.calc_volume(signed=True))
    finally:
        bm.free()


def mesh_health(ob):
    bm = bmesh.new()
    try:
        bm.from_mesh(ob.data)
        return {
            "nonmanifold_edges": sum(1 for edge in bm.edges if len(edge.link_faces) != 2),
            "degenerate_faces": sum(1 for face in bm.faces if face.calc_area() < 1e-12),
            "verts": len(bm.verts),
            "faces": len(bm.faces),
        }
    finally:
        bm.free()


def evaluated(ob):
    bpy.context.view_layer.update()
    return ob.evaluated_get(bpy.context.evaluated_depsgraph_get())


def evaluated_topology(ob):
    ev = evaluated(ob)
    mesh = ev.to_mesh()
    try:
        return [len(mesh.vertices), len(mesh.edges), len(mesh.polygons)]
    finally:
        ev.to_mesh_clear()


def box_snapshot(objects, spans, *, live=None):
    bpy.context.view_layer.update()
    assert len({ob.data for ob in objects}) == len(objects), "copies must be independent"
    modifiers = [mod.type for ob in objects for mod in ob.modifiers]
    assert modifiers == ([live] if live else []), modifiers
    if live:
        assert len(objects) == 1 and topology(objects[0]) == CUBE
        assert rounded_points(world_points(objects[0])) == sorted(product(spans[0], UNIT, UNIT))
        results = [evaluated(objects[0])]
    else:
        results = objects
    corners = sorted(p for ob in results for p in rounded_points(world_points(ob)))
    expected = sorted(p for span in spans for p in product(span, UNIT, UNIT))
    assert corners == expected, (corners, expected)
    if len(objects) > 1:
        for ob, span in zip(objects, spans, strict=True):
            assert rounded_points(world_points(ob)) == sorted(product(span, UNIT, UNIT))
    counts = [sum(values) for values in zip(*(topology(ob) for ob in results), strict=True)]
    assert counts == [n * len(spans) for n in CUBE], counts
    volume = sum(signed_volume(ob) for ob in results)
    assert volume == sum(hi - lo for lo, hi in spans), volume
    return {
        "objects": len(objects),
        "meshes": len({ob.data for ob in objects}),
        "modifiers": modifiers,
        "base_vertices": sum(len(ob.data.vertices) for ob in objects),
        "evaluated_topology": counts,
        "world_x": sorted({point[0] for point in corners}),
        "signed_volume": volume,
    }


def expect_success(result, op):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True, result
    assert result["committed"] is True, result
    assert result["complete"] is True, result
    assert result["op"] == op, (op, result.get("op"))
    assert result["failure"] is None, result["failure"]
    assert result["persistence"] == "bake", result["persistence"]
    assert isinstance(result["targets"], list), result
    assert isinstance(result["affected"], list) and result["affected"], result
    assert isinstance(result["observations"], list) and result["observations"], result
    assert len(result["observations"]) <= len(result["affected"]), result
    for index, observation in enumerate(result["observations"]):
        target = result["affected"][index]
        assert observation["target"] == target, (observation["target"], target)
        assert observation["view"] == "evaluated"
        assert observation["coverage"] == "complete"
        assert observation["revisions"][target["id"]] == target["revision"]
        digest = observation["digest"]
        assert isinstance(digest, str) and len(digest) == 64 and digest == digest.lower()
        data = observation["data"]
        assert data["space"] == "world" and data["empty"] is False
        assert "counts" in data and "bounds" in data
        for raw_key in ("vertices", "edges", "faces", "material_indices", "normals"):
            assert raw_key not in data, raw_key
        assert result["artifacts"][index]["reference"] == digest
    assert result["intent"]["verb"] == op
    assert result["intent"]["persistence"] == "bake"
    assert result["plan"]["validated"] is True
    assert result["plan"]["verb"] == op
    assert result["plan"]["exclusive_scope"] is True
    return result["observations"][0]


def expect_failure(result, op, code, *, recovery="rejected_before_write", scene_changed=False):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["op"] == op, (op, result.get("op"))
    assert result["affected"] == [], result
    assert result["observations"] == [], result
    assert result["persistence"] is None, result["persistence"]
    failure = result["failure"]
    assert failure["code"] == code, (code, failure)
    assert failure["scene_changed"] is scene_changed, failure
    assert failure["recovery"] == recovery, failure
    return result


def expect_missing(ref, scene):
    try:
        resources.resolve(ref, scene=scene)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing", error.code
        return
    raise AssertionError("old reference unexpectedly resolved")


def expect_revision_conflict(ref, scene):
    try:
        resources.resolve(ref, scene=scene)
    except resources.ModelingError as error:
        assert error.code == "modeling_revision_conflict", error.code
        return
    raise AssertionError("stale reference unexpectedly resolved")


@contextmanager
def failing_observe(error):
    original = observe.observe

    def fail(*_args, **_kwargs):
        raise error

    observe.observe = fail
    try:
        yield
    finally:
        observe.observe = original


def forbid_legacy_helpers():
    originals = {}
    for name in LEGACY_NAMES:
        originals[name] = getattr(legacy_geo, name)

        def make_forbidden(helper_name):
            def forbidden(*_args, **_kwargs):
                raise AssertionError("immediate kernel must not call legacy geometry.geo." + helper_name)

            return forbidden

        setattr(legacy_geo, name, make_forbidden(name))
    return originals


def restore_legacy_helpers(originals):
    for name, helper in originals.items():
        setattr(legacy_geo, name, helper)


def test_box_creation_from_empty_scene():
    reset()
    scene = bpy.context.scene
    assert list(scene.objects) == []
    assert scene.get(resources.INDEX_NAMESPACE) is None
    ctx = write_context()
    args = {
        "length": 2.5,
        "width": 1.25,
        "height": 0.75,
        "location": [1.0, -2.0, 3.0],
        "name": "CarShellBase",
        "owner": "wf28",
    }
    intent = immediate.build_edit_intent(primitives.BOX_CREATE, args)
    assert intent["verb"] == primitives.BOX_CREATE and intent["persistence"] == "bake"
    assert intent["targets"] == []
    assert intent["parameters"] == {
        "length": 2.5,
        "width": 1.25,
        "height": 0.75,
        "location": [1.0, -2.0, 3.0],
        "name": "CarShellBase",
        "owner": "wf28",
    }
    assert intent["effects"][:3] == ["create_object", "create_mesh", "register_resources"]
    plan = immediate.build_write_plan(primitives.BOX_CREATE, args, ctx)
    assert plan["validated"] is True and plan["exclusive_scope"] is True
    assert plan["verb"] == primitives.BOX_CREATE
    assert plan["reads"] == [] and plan["writes"] == [] and plan["affected"] == []
    assert plan["consumes"] == [] and plan["deletes"] == []
    assert plan["intent"]["persistence"] == "bake"
    normalized = immediate.validate_args(primitives.BOX_CREATE, args)
    assert normalized["length"] == 2.5 and normalized["owner"] == "wf28"

    result = primitives.create_box(
        2.5, 1.25, 0.75, location=(1.0, -2.0, 3.0), name="CarShellBase", owner="wf28", context=ctx
    )
    observation = expect_success(result, primitives.BOX_CREATE)
    assert result["targets"] == []
    object_ref = result["affected"][0]
    assert object_ref["kind"] == "object" and object_ref["revision"] == 1 and object_ref["generation"] == 0
    created = result["created"]
    assert created["kind"] == "box"
    assert created["object"] == object_ref
    assert created["mesh"]["kind"] == "mesh" and created["mesh"]["revision"] == 1
    assert created["name"] == "CarShellBase" and created["owner"] == "wf28"
    assert created["parameters"] == intent["parameters"]
    assert observation["target"] == object_ref
    counts = observation["data"]["counts"]
    assert counts["vertices"] == 8 and counts["edges"] == 12 and counts["faces"] == 6
    assert counts["triangles"] == 12 and counts["boundary_edges"] == 0 and counts["loose_edges"] == 0
    expected_min = [1.0 - 1.25, -2.0 - 0.625, 3.0 - 0.375]
    expected_max = [1.0 + 1.25, -2.0 + 0.625, 3.0 + 0.375]
    approx(observation["data"]["bounds"]["min"], expected_min)
    approx(observation["data"]["bounds"]["max"], expected_max)
    approx(observation["data"]["bounds"]["size"], [2.5, 1.25, 0.75])

    resolved_object = resources.resolve(object_ref, scene=scene)
    resolved_mesh = resources.resolve(created["mesh"], scene=scene)
    ob = resolved_object.block
    mesh = resolved_mesh.block
    assert list(scene.objects) == [ob]
    assert ob.type == "MESH" and ob.data is mesh and len(ob.modifiers) == 0
    assert ob.name == "CarShellBase" and ob.get("dsh.owner") == "wf28"
    for row in range(4):
        for column in range(4):
            assert abs(ob.matrix_world[row][column] - (1.0 if row == column else 0.0)) < 1e-9
    approx([min(point[i] for point in world_points(ob)) for i in range(3)], expected_min)
    approx([max(point[i] for point in world_points(ob)) for i in range(3)], expected_max)
    assert rounded_points(world_points(ob)) == sorted(
        product(
            (expected_min[0], expected_max[0]),
            (expected_min[1], expected_max[1]),
            (expected_min[2], expected_max[2]),
        )
    )
    # Stable identity survives rename and re-observation.
    ob.name = "RenamedBase"
    mesh.name = "RenamedBaseMesh"
    assert resources.current_ref(ob, "object", scene=scene) == object_ref
    assert resources.current_ref(mesh, "mesh", scene=scene) == created["mesh"]
    again = immediate.dispatch(
        primitives.BOX_CREATE,
        {"length": 1.0, "width": 2.0, "height": 3.0, "location": [-4.0, 5.0, -6.0]},
        ctx,
    )
    second_observation = expect_success(again, primitives.BOX_CREATE)
    second_ref = again["affected"][0]
    assert second_ref["id"] != object_ref["id"]
    assert again["created"]["owner"] is None and again["created"]["name"]
    approx(second_observation["data"]["bounds"]["min"], [-4.5, 4.0, -7.5])
    approx(second_observation["data"]["bounds"]["max"], [-3.5, 6.0, -4.5])
    assert len(scene.objects) == 2 and len(bpy.data.meshes) == 2
    return {"box_counts": counts, "size": observation["data"]["bounds"]["size"]}


def test_primitive_family_creations():
    reset()
    ctx = write_context()
    cylinder = primitives.create_cylinder(
        (0.0, 0.0, 0.0), (0.0, 0.0, 2.0), 0.5, radius2=0.25, segments=16, name="Cone", context=ctx
    )
    obs = expect_success(cylinder, primitives.CYLINDER_CREATE)
    assert cylinder["created"]["kind"] == "cylinder"
    assert cylinder["created"]["parameters"]["radius"] == 0.5
    assert cylinder["created"]["parameters"]["radius2"] == 0.25
    approx(obs["data"]["bounds"]["min"], [-0.5, -0.5, 0.0])
    approx(obs["data"]["bounds"]["max"], [0.5, 0.5, 2.0])
    assert obs["data"]["counts"]["vertices"] == 32 and obs["data"]["counts"]["faces"] == 18
    cone_ob = resources.resolve(cylinder["affected"][0]).block
    health = mesh_health(cone_ob)
    assert health["nonmanifold_edges"] == 0 and health["degenerate_faces"] == 0
    assert signed_volume(cone_ob) > 0.5

    prism = primitives.create_prism(
        [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)], "Z", 0.0, 2.0, name="Prism", context=ctx
    )
    obs = expect_success(prism, primitives.PRISM_CREATE)
    assert prism["created"]["kind"] == "prism"
    prism_ob = resources.resolve(prism["affected"][0]).block
    assert topology(prism_ob) == [8, 12, 6]
    approx(obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(obs["data"]["bounds"]["max"], [1.0, 1.0, 2.0])
    assert signed_volume(prism_ob) == 2.0

    rings = [
        [(-0.5, -0.5, 0.0), (0.5, -0.5, 0.0), (0.5, 0.5, 0.0), (-0.5, 0.5, 0.0)],
        [(-0.5, -0.5, 1.0), (0.5, -0.5, 1.0), (0.5, 0.5, 1.0), (-0.5, 0.5, 1.0)],
        [(-0.25, -0.25, 2.0), (0.25, -0.25, 2.0), (0.25, 0.25, 2.0), (-0.25, 0.25, 2.0)],
    ]
    loft = primitives.create_loft(rings, name="Loft", context=ctx)
    obs = expect_success(loft, primitives.LOFT_CREATE)
    assert loft["created"]["kind"] == "loft"
    loft_ob = resources.resolve(loft["affected"][0]).block
    assert topology(loft_ob) == [12, 20, 10]
    assert triangles(loft_ob) == 20
    approx(obs["data"]["bounds"]["min"], [-0.5, -0.5, 0.0])
    approx(obs["data"]["bounds"]["max"], [0.5, 0.5, 2.0])
    health = mesh_health(loft_ob)
    assert health["nonmanifold_edges"] == 0 and health["degenerate_faces"] == 0
    assert signed_volume(loft_ob) > 0.5

    stack = primitives.create_stack(
        [(0.0, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]), (2.0, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])],
        axis="X",
        name="Stack",
        context=ctx,
    )
    obs = expect_success(stack, primitives.STACK_CREATE)
    assert stack["created"]["kind"] == "stack"
    stack_ob = resources.resolve(stack["affected"][0]).block
    assert topology(stack_ob) == [8, 12, 6]
    approx(obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(obs["data"]["bounds"]["max"], [2.0, 1.0, 1.0])
    assert signed_volume(stack_ob) == 2.0

    refs = [
        cylinder["affected"][0],
        prism["affected"][0],
        loft["affected"][0],
        stack["affected"][0],
    ]
    assert len({ref["id"] for ref in refs}) == 4
    assert len(bpy.context.scene.objects) == 4 and len(bpy.data.meshes) == 4
    return {"shapes": ["cylinder", "prism", "loft", "stack"]}


def test_golden_immediate_bevel_and_live_coexistence():
    reset()
    ctx = write_context()
    base = primitives.create_box(1.0, 1.0, 1.0, location=(0.5, 0.5, 0.5), name="BevelBase", context=ctx)
    base_ref = base["affected"][0]
    base_mesh_ref = base["created"]["mesh"]
    result = finish.bevel(base_ref, width_mm=125, segments=2, angle_deg=40.0, context=ctx)
    observation = expect_success(result, finish.BEVEL_BAKE)
    golden_immediate = GOLDEN["bevel"]["immediate"]
    new_ref = result["affected"][0]
    assert new_ref["id"] == base_ref["id"] and new_ref["revision"] == base_ref["revision"] + 1
    assert result["bevel"]["width_mm"] == 125.0 and result["bevel"]["segments"] == 2
    assert result["bevel"]["angle_deg"] == 40.0
    assert result["bevel"]["mesh"]["kind"] == "mesh" and result["bevel"]["mesh"]["revision"] == 1
    assert observation["data"]["counts"]["vertices"] == golden_immediate["base_topology"][0] == 56
    assert observation["data"]["counts"]["edges"] == golden_immediate["base_topology"][1] == 108
    assert observation["data"]["counts"]["faces"] == golden_immediate["base_topology"][2] == 54
    ob = resources.resolve(new_ref).block
    assert topology(ob) == golden_immediate["base_topology"]
    assert topology(ob) == golden_immediate["evaluated_topology"]
    assert [mod.type for mod in ob.modifiers] == golden_immediate["modifiers"] == []
    assert evaluated_topology(ob) == golden_immediate["evaluated_topology"]
    inset = min(r6(y) for x, y, _z in world_points(ob) if abs(x) < 1e-6)
    assert inset == golden_immediate["inset"] == 0.125
    assert 0.0 < signed_volume(ob) < 1.0
    expect_missing(base_mesh_ref, bpy.context.scene)
    expect_revision_conflict(base_ref, bpy.context.scene)
    assert len(bpy.data.meshes) == 1

    # Live Bevel remains a separate keep_live path and immediate Bevel refuses touching it.
    reset()
    live_base = primitives.create_box(1.0, 1.0, 1.0, location=(0.5, 0.5, 0.5), name="LiveBase", context=ctx)
    live_ref = live_base["affected"][0]
    with actions_dispatch.bound_call(ctx):
        added = actions_dispatch.execute(
            "modeling_bevel_add",
            {"target": live_ref, "width_mm": 125, "segments": 2, "angle_deg": 30, "persistence": "keep_live"},
        )
    assert added["ok"] is True and added["persistence"] == "keep_live", added
    live_target_ref = added["affected"][0]
    live_ob = resources.resolve(live_target_ref).block
    golden_live = GOLDEN["bevel"]["live"]
    assert topology(live_ob) == golden_live["base_topology"] == [8, 12, 6]
    assert [mod.type for mod in live_ob.modifiers] == golden_live["modifiers"] == ["BEVEL"]
    assert evaluated_topology(live_ob) == golden_live["evaluated_topology"] == [56, 108, 54]
    live_inset = min(r6(p[1]) for p in rounded_points(world_points(evaluated(live_ob))) if abs(p[0]) < 1e-6)
    assert live_inset == golden_live["inset"] == 0.125
    fingerprint_before = scene_fingerprint()
    refused = finish.bevel(live_target_ref, width_mm=100, segments=2, angle_deg=40.0, context=ctx)
    expect_failure(refused, finish.BEVEL_BAKE, "unsupported")
    assert scene_fingerprint() == fingerprint_before
    assert [mod.type for mod in live_ob.modifiers] == ["BEVEL"]
    assert topology(live_ob) == [8, 12, 6]
    assert evaluated_topology(live_ob) == [56, 108, 54]
    assert resources.resolve(live_target_ref).ref == live_target_ref
    return {
        "immediate": golden_immediate["base_topology"],
        "live": {"base": golden_live["base_topology"], "evaluated": golden_live["evaluated_topology"]},
    }


def test_golden_boolean_and_input_preservation():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    target = primitives.create_box(2.0, 2.0, 2.0, location=(1.0, 1.0, 1.0), name="Target", context=ctx)
    cutter = primitives.create_box(2.0, 4.0, 4.0, location=(2.0, 1.0, 1.0), name="Cutter", context=ctx)
    target_ref = target["affected"][0]
    cutter_ref = cutter["affected"][0]
    target_mesh_ref = target["created"]["mesh"]
    cutter_mesh_ref = cutter["created"]["mesh"]
    result = cut.boolean_cut(target_ref, cutter_ref, operation="difference", consume_cutter=True, context=ctx)
    observation = expect_success(result, cut.BOOLEAN_CUT)
    golden = GOLDEN["boolean"]
    assert result["targets"] == [target_ref, cutter_ref]
    new_ref = result["affected"][0]
    assert new_ref["id"] == target_ref["id"] and new_ref["revision"] == target_ref["revision"] + 1
    assert result["affected"][1] == cutter_ref
    boolean = result["boolean"]
    assert boolean["operation"] == "difference" and boolean["solver"] == "exact"
    assert boolean["cutter_consumed"] is golden["cutter_consumed"] is True
    assert boolean["consumed_cutter"] == cutter_ref and boolean["cutter"] == cutter_ref
    assert boolean["guard"] == golden["guard"]
    assert boolean["mesh"]["kind"] == "mesh" and boolean["mesh"]["revision"] == 1
    ob = resources.resolve(new_ref, scene=scene).block
    assert json.loads(ob["dsh_boolean_guard"]) == golden["guard"]
    assert [mod.type for mod in ob.modifiers] == golden["modifiers"] == []
    assert rounded_points(world_points(ob)) == sorted(product((0.0, 1.0), (0.0, 2.0), (0.0, 2.0)))
    assert signed_volume(ob) == golden["signed_volume"] == 4.0
    assert observation["data"]["counts"]["vertices"] == 8 and observation["data"]["counts"]["faces"] == 6
    expect_missing(target_mesh_ref, scene)
    expect_missing(cutter_ref, scene)
    expect_missing(cutter_mesh_ref, scene)
    expect_revision_conflict(target_ref, scene)
    assert list(scene.objects) == [ob]
    assert bpy.data.objects.get("Cutter") is None
    assert len(bpy.data.meshes) == 1
    plan = result["plan"]
    assert plan["writes"] == [target_ref["id"]]
    assert set(plan["reads"]) == {
        target_ref["id"],
        target_mesh_ref["id"],
        cutter_ref["id"],
        cutter_mesh_ref["id"],
    }
    assert len(plan["reads"]) == 4
    assert set(plan["consumes"]) == {cutter_ref["id"], cutter_mesh_ref["id"]}
    assert set(plan["deletes"]) == {target_mesh_ref["id"], cutter_ref["id"], cutter_mesh_ref["id"]}
    assert "consume_cutter" in result["intent"]["effects"]

    # Default consume_cutter=false keeps the cutter and its identity intact.
    reset()
    scene = bpy.context.scene
    target = primitives.create_box(2.0, 2.0, 2.0, location=(1.0, 1.0, 1.0), name="Target", context=ctx)
    cutter = primitives.create_box(2.0, 4.0, 4.0, location=(2.0, 1.0, 1.0), name="Cutter", context=ctx)
    target_ref = target["affected"][0]
    cutter_ref = cutter["affected"][0]
    cutter_mesh_ref = cutter["created"]["mesh"]
    kept = cut.boolean_cut(target_ref, cutter_ref, context=ctx)
    kept_observation = expect_success(kept, cut.BOOLEAN_CUT)
    assert kept["targets"] == [target_ref, cutter_ref]
    assert kept["affected"] == [kept["affected"][0]] and kept["affected"][0]["id"] == target_ref["id"]
    assert kept["boolean"]["cutter_consumed"] is False and kept["boolean"]["consumed_cutter"] is None
    assert kept["boolean"]["guard"] == golden["guard"]
    assert "consume_cutter" not in kept["intent"]["effects"]
    assert kept["plan"]["consumes"] == []
    kept_ob = resources.resolve(kept["affected"][0], scene=scene).block
    assert signed_volume(kept_ob) == 4.0
    assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    assert resources.resolve(cutter_mesh_ref, scene=scene).ref == cutter_mesh_ref
    assert kept_observation["data"]["counts"]["vertices"] == 8
    assert sorted(ob.name for ob in scene.objects) == ["Cutter", "Target"]
    return {"consume": golden, "keep": {"objects": sorted(ob.name for ob in scene.objects)}}


def test_hole_and_slot_cutting():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    base = primitives.create_box(2.0, 2.0, 2.0, location=(1.0, 1.0, 1.0), name="Plate", context=ctx)
    base_ref = base["affected"][0]
    base_mesh_ref = base["created"]["mesh"]
    result = cut.hole_cut(base_ref, [{"center": [1.0, 1.0, 1.0], "axis": "Z", "r": 0.25, "length": 4.0}], context=ctx)
    observation = expect_success(result, cut.HOLE_CUT)
    hole = result["hole_cut"]
    assert hole["holes"] == 1 and hole["operation"] == "difference" and hole["cutter_consumed"] is True
    assert hole["guard"]["guard"] == "pass" and hole["guard"]["op"] == "DIFFERENCE"
    assert hole["guard"]["pre_nonmanifold_edges"] == 0 and hole["guard"]["pre_degenerate_faces"] == 0
    assert hole["mesh"]["kind"] == "mesh" and hole["mesh"]["revision"] == 1
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert json.loads(ob["dsh_boolean_guard"]) == hole["guard"]
    health = mesh_health(ob)
    assert health["nonmanifold_edges"] == 0 and health["degenerate_faces"] == 0
    assert health["faces"] > 6
    approx(observation["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(observation["data"]["bounds"]["max"], [2.0, 2.0, 2.0])
    analytic_hole = 2.0 * 12.0 * (0.25 ** 2) * math.sin(2.0 * math.pi / 24.0)
    assert abs(signed_volume(ob) - (8.0 - analytic_hole)) < 0.005
    assert list(scene.objects) == [ob] and len(bpy.data.objects) == 1 and len(bpy.data.meshes) == 1
    expect_missing(base_mesh_ref, scene)
    expect_revision_conflict(base_ref, scene)

    # Arbitrary-axis triple hole form keeps the original hole_cut input shape.
    reset()
    scene = bpy.context.scene
    base = primitives.create_box(2.0, 2.0, 2.0, location=(1.0, 1.0, 1.0), name="PlateX", context=ctx)
    axis_result = cut.hole_cut(base["affected"][0], [[(-1.0, 1.0, 1.0), (3.0, 1.0, 1.0), 0.25]], context=ctx)
    axis_obs = expect_success(axis_result, cut.HOLE_CUT)
    axis_ob = resources.resolve(axis_result["affected"][0], scene=scene).block
    assert axis_result["hole_cut"]["guard"]["guard"] == "pass"
    assert mesh_health(axis_ob)["nonmanifold_edges"] == 0
    approx(axis_obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(axis_obs["data"]["bounds"]["max"], [2.0, 2.0, 2.0])
    assert abs(signed_volume(axis_ob) - (8.0 - analytic_hole)) < 0.005
    hole_volume = signed_volume(axis_ob)

    reset()
    scene = bpy.context.scene
    base = primitives.create_box(2.0, 2.0, 2.0, location=(1.0, 1.0, 1.0), name="Slotted", context=ctx)
    slot_result = cut.slots_cut(
        base["affected"][0], [[(0.5, 1.5), (0.5, 1.5), (0.0, 2.0)]], context=ctx
    )
    slot_obs = expect_success(slot_result, cut.SLOTS_CUT)
    slot = slot_result["slots_cut"]
    assert slot["slots"] == 1 and slot["operation"] == "difference" and slot["cutter_consumed"] is True
    assert slot["guard"]["guard"] == "pass"
    slot_ob = resources.resolve(slot_result["affected"][0], scene=scene).block
    assert json.loads(slot_ob["dsh_boolean_guard"]) == slot["guard"]
    approx(slot_obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(slot_obs["data"]["bounds"]["max"], [2.0, 2.0, 2.0])
    assert abs(signed_volume(slot_ob) - 6.0) < 1e-5
    assert mesh_health(slot_ob)["nonmanifold_edges"] == 0
    assert len(scene.objects) == 1 and len(bpy.data.meshes) == 1
    return {"hole_volume": hole_volume, "slot_volume": signed_volume(slot_ob)}


def test_golden_mirror_and_array():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    source = primitives.create_box(1.0, 1.0, 1.0, location=(1.5, 0.5, 0.5), name="Source", context=ctx)
    source_ref = source["affected"][0]
    source_mesh_ref = source["created"]["mesh"]
    source_ob = resources.resolve(source_ref, scene=scene).block
    source_digest = checkpoint.resource_digest(source_ref, scene=scene)
    mirrored = finish.mirror(source_ref, axis="X", context=ctx)
    expect_success(mirrored, finish.MIRROR_CREATE)
    mirror = mirrored["mirror"]
    assert mirror["axis"] == "X" and mirror["source"] == source_ref
    assert mirror["object"] == mirrored["affected"][0] and mirror["object"]["kind"] == "object"
    assert mirror["mesh"]["kind"] == "mesh" and mirror["mesh"]["revision"] == 1
    assert mirror["name"] == "Source_mir"
    copy_ob = resources.resolve(mirror["object"], scene=scene).block
    assert set(scene.objects) == {source_ob, copy_ob}
    mirror_snapshot = box_snapshot([source_ob, copy_ob], [(1.0, 2.0), (-2.0, -1.0)])
    assert mirror_snapshot == GOLDEN["mirror"]["immediate"], (mirror_snapshot, GOLDEN["mirror"]["immediate"])
    assert resources.resolve(source_ref, scene=scene).ref == source_ref
    assert resources.resolve(source_mesh_ref, scene=scene).ref == source_mesh_ref
    assert checkpoint.resource_digest(source_ref, scene=scene) == source_digest

    reset()
    scene = bpy.context.scene
    source = primitives.create_box(1.0, 1.0, 1.0, location=(0.5, 0.5, 0.5), name="ArrSrc", context=ctx)
    source_ref = source["affected"][0]
    source_mesh_ref = source["created"]["mesh"]
    source_ob = resources.resolve(source_ref, scene=scene).block
    source_digest = checkpoint.resource_digest(source_ref, scene=scene)
    arrayed = finish.linear_array(source_ref, count=3, offset=(3.0, 0.0, 0.0), context=ctx)
    expect_success(arrayed, finish.ARRAY_CREATE)
    array = arrayed["array"]
    assert array["count"] == 3 and array["offset"] == [3.0, 0.0, 0.0] and array["source"] == source_ref
    created = array["created"]
    assert len(created) == 2
    assert [item["name"] for item in created] == ["ArrSrc_arr_01", "ArrSrc_arr_02"]
    assert [item["object"] for item in created] == arrayed["affected"]
    assert all(item["mesh"]["kind"] == "mesh" and item["mesh"]["revision"] == 1 for item in created)
    copies = [resources.resolve(item["object"], scene=scene).block for item in created]
    array_snapshot = box_snapshot([source_ob] + copies, [(0.0, 1.0), (3.0, 4.0), (6.0, 7.0)])
    assert array_snapshot == GOLDEN["array"]["immediate"], (array_snapshot, GOLDEN["array"]["immediate"])
    assert resources.resolve(source_ref, scene=scene).ref == source_ref
    assert resources.resolve(source_mesh_ref, scene=scene).ref == source_mesh_ref
    assert checkpoint.resource_digest(source_ref, scene=scene) == source_digest
    return {"mirror": mirror_snapshot, "array_world_x": array_snapshot["world_x"]}


def test_golden_shading_and_normals():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    base = primitives.create_box(1.0, 1.0, 1.0, location=(0.5, 0.5, 0.5), name="ShadeBase", context=ctx)
    base_ref = base["affected"][0]
    base_mesh_ref = base["created"]["mesh"]
    shaded = finish.shade_auto(base_ref, angle_deg=35.0, context=ctx)
    expect_success(shaded, finish.SHADE_AUTO)
    golden = GOLDEN["shade_auto"]
    ob = resources.resolve(shaded["affected"][0], scene=scene).block
    assert topology(ob) == golden["topology"] == [8, 12, 6]
    smooth = sum(1 for polygon in ob.data.polygons if polygon.use_smooth)
    sharp = sum(1 for edge in ob.data.edges if edge.use_edge_sharp)
    assert smooth == golden["smooth_faces"] == 6 and sharp == golden["sharp_edges"] == 12
    assert [mod.type for mod in ob.modifiers] == []
    assert signed_volume(ob) == 1.0
    shading = shaded["shading"]
    assert shading["mode"] == "auto" and shading["angle_deg"] == 35.0
    assert shading["smooth_faces"] == 6 and shading["sharp_edges"] == 12
    assert shading["mesh"]["kind"] == "mesh" and shading["mesh"]["revision"] == 1
    expect_missing(base_mesh_ref, scene)
    expect_revision_conflict(base_ref, scene)

    flat = finish.shade_flat(shaded["affected"][0], context=ctx)
    expect_success(flat, finish.SHADE_FLAT)
    flat_ob = resources.resolve(flat["affected"][0], scene=scene).block
    assert sum(1 for polygon in flat_ob.data.polygons if polygon.use_smooth) == 0
    assert flat["shading"]["mode"] == "flat" and flat["shading"]["angle_deg"] is None
    assert flat["shading"]["smooth_faces"] == 0
    assert topology(flat_ob) == [8, 12, 6] and signed_volume(flat_ob) == 1.0

    reset()
    scene = bpy.context.scene
    inverted = bpy.data.meshes.new("InvertedBase")
    inverted.from_pydata(CUBE_VERTS, [], [tuple(reversed(face)) for face in CUBE_FACES])
    inverted.update()
    inverted_ob = bpy.data.objects.new("InvertedBase", inverted)
    scene.collection.objects.link(inverted_ob)
    inverted_mesh_ref = resources.adopt(inverted, "mesh", scene=scene)
    inverted_ref = resources.adopt(inverted_ob, "object", scene=scene)
    assert signed_volume(inverted_ob) == -1.0
    fixed = finish.recalc_normals(inverted_ref, context=ctx)
    expect_success(fixed, finish.NORMALS_RECALC)
    fixed_ob = resources.resolve(fixed["affected"][0], scene=scene).block
    assert signed_volume(fixed_ob) == 1.0 and topology(fixed_ob) == [8, 12, 6]
    assert fixed["normals"]["recalculated"] is True
    assert fixed["normals"]["mesh"]["kind"] == "mesh" and fixed["normals"]["mesh"]["revision"] == 1
    expect_missing(inverted_mesh_ref, scene)
    expect_revision_conflict(inverted_ref, scene)
    return {"shade_auto": golden, "recalc": {"before": -1.0, "after": signed_volume(fixed_ob)}}


def test_argument_and_op_rejections():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    fingerprint = scene_fingerprint()
    bad_boxes = [
        {"length": 0.0, "width": 1.0, "height": 1.0},
        {"length": -1.0, "width": 1.0, "height": 1.0},
        {"length": float("nan"), "width": 1.0, "height": 1.0},
        {"length": float("inf"), "width": 1.0, "height": 1.0},
        {"length": True, "width": 1.0, "height": 1.0},
        {"length": "1", "width": 1.0, "height": 1.0},
        {"length": 1.0, "width": 1.0},
        {"length": 1.0, "width": 1.0, "height": 1.0, "extra": 1},
        {"length": 1.0, "width": 1.0, "height": 1.0, "location": [0.0, 0.0]},
        {"length": 1.0, "width": 1.0, "height": 1.0, "location": [0.0, 0.0, float("nan")]},
        {"length": 1.0, "width": 1.0, "height": 1.0, "name": ""},
        {"length": 1.0, "width": 1.0, "height": 1.0, "owner": 5},
        {"length": 1.0, "width": 1.0, "height": 1.0, "persistence": "keep_live"},
    ]
    for args in bad_boxes:
        expect_failure(immediate.dispatch(primitives.BOX_CREATE, args, ctx), primitives.BOX_CREATE, "invalid_params")
    expect_failure(immediate.dispatch("modeling_not_an_op", {}, ctx), "modeling_not_an_op", "unsupported")
    expect_failure(immediate.dispatch(primitives.BOX_CREATE, None, ctx), primitives.BOX_CREATE, "invalid_params")
    assert scene_fingerprint() == fingerprint
    assert list(scene.objects) == [] and len(bpy.data.meshes) == 0
    assert scene.get(resources.INDEX_NAMESPACE) is None

    block_rejections = [
        (primitives.CYLINDER_CREATE, {"p0": [0, 0, 0], "p1": [0, 0, 0], "radius": 1.0}),
        (primitives.CYLINDER_CREATE, {"p0": [0, 0, 0], "p1": [0, 0, 1], "radius": 0.0}),
        (primitives.CYLINDER_CREATE, {"p0": [0, 0, 0], "p1": [0, 0, 1], "radius": 1.0, "segments": 2}),
        (primitives.PRISM_CREATE, {"profile": [[0, 0], [1, 0]], "axis": "Z", "a0": 0, "a1": 1}),
        (primitives.PRISM_CREATE, {"profile": [[0, 0], [1, 0], [1, 1]], "axis": "W", "a0": 0, "a1": 1}),
        (primitives.PRISM_CREATE, {"profile": [[0, 0], [1, 0], [1, 1]], "axis": "Z", "a0": 1, "a1": 1}),
        (primitives.LOFT_CREATE, {"rings": [[[0, 0, 0], [1, 0, 0], [1, 1, 0]]]}),
        (primitives.LOFT_CREATE, {"rings": [[[0, 0, 0], [1, 0, 0], [1, 1, 0]], [[0, 0, 1], [1, 0, 1]]]}),
        (primitives.STACK_CREATE, {"sections": [[0, [[0, 0], [1, 0], [1, 1]]]], "axis": "X"}),
        (primitives.STACK_CREATE, {"sections": [[0, [[0, 0], [1, 0], [1, 1]]], [1, [[0, 0], [1, 0], [1, 1]]]], "axis": "W"}),
    ]
    for op, args in block_rejections:
        expect_failure(immediate.dispatch(op, args, ctx), op, "invalid_params")
    assert scene_fingerprint() == fingerprint


def test_context_and_reference_rejections():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    fingerprint = scene_fingerprint()
    base_session = {"id": SESSION, "active": True, "authorized": True}
    base_scope = {"id": SESSION, "kind": "exclusive"}
    bad_contexts = [
        (None, "caller_identity_required"),
        ({"caller": {"id": "", "role": "main"}, "session": base_session, "scope": base_scope}, "caller_identity_required"),
        ({"caller": {"id": AGENT, "role": "guest"}, "session": base_session, "scope": base_scope}, "caller_identity_required"),
        ({"caller": {"id": AGENT, "role": "main"}, "session": dict(base_session, active=False), "scope": base_scope}, "session_not_ready"),
        ({"caller": {"id": AGENT, "role": "main"}, "session": dict(base_session, authorized=False), "scope": base_scope}, "scope_forbidden"),
        ({"caller": {"id": AGENT, "role": "main"}, "session": base_session, "scope": {"id": "other", "kind": "exclusive"}}, "scope_forbidden"),
        ({"caller": {"id": AGENT, "role": "main"}, "session": base_session, "scope": {"id": SESSION, "kind": "resources", "resources": []}}, "scope_forbidden"),
        ({"caller": {"id": AGENT, "role": "main"}, "session": base_session, "scope": base_scope, "extra": 1}, "scope_forbidden"),
    ]
    for context, code in bad_contexts:
        expect_failure(primitives.create_box(1.0, 1.0, 1.0, context=context), primitives.BOX_CREATE, code)
    assert scene_fingerprint() == fingerprint

    created = primitives.create_box(1.0, 1.0, 1.0, location=(0.5, 0.5, 0.5), name="RefBase", context=ctx)
    base_ref = created["affected"][0]
    base_mesh_ref = created["created"]["mesh"]
    cutter = primitives.create_box(1.0, 1.0, 1.0, location=(1.0, 0.5, 0.5), name="RefCutter", context=ctx)
    cutter_ref = cutter["affected"][0]
    fingerprint = scene_fingerprint()
    target_digest = checkpoint.resource_digest(base_ref, scene=scene)
    unknown_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    stale_ref = resources.make_ref(base_ref["id"], "object", base_ref["revision"] + 5, base_ref["generation"])

    expect_failure(finish.bevel(base_mesh_ref, width_mm=10, context=ctx), finish.BEVEL_BAKE, "invalid_params")
    expect_failure(finish.bevel(unknown_ref, width_mm=10, context=ctx), finish.BEVEL_BAKE, "modeling_resource_missing")
    expect_failure(finish.bevel(stale_ref, width_mm=10, context=ctx), finish.BEVEL_BAKE, "modeling_revision_conflict")
    expect_failure(finish.bevel(base_ref, width_mm=0, context=ctx), finish.BEVEL_BAKE, "invalid_params")
    expect_failure(finish.bevel(base_ref, width_mm=10, segments=0, context=ctx), finish.BEVEL_BAKE, "invalid_params")
    expect_failure(finish.bevel(base_ref, width_mm=10, angle_deg=181, context=ctx), finish.BEVEL_BAKE, "invalid_params")
    expect_failure(finish.bevel(base_ref, width_mm=10, persistence="keep_live", context=ctx), finish.BEVEL_BAKE, "invalid_params")
    expect_failure(cut.boolean_cut(base_ref, base_ref, context=ctx), cut.BOOLEAN_CUT, "invalid_params")
    expect_failure(cut.boolean_cut(base_ref, base_mesh_ref, context=ctx), cut.BOOLEAN_CUT, "invalid_params")
    expect_failure(cut.boolean_cut(base_ref, cutter_ref, operation="xor", context=ctx), cut.BOOLEAN_CUT, "invalid_params")
    expect_failure(cut.boolean_cut(base_ref, cutter_ref, solver="magic", context=ctx), cut.BOOLEAN_CUT, "invalid_params")
    expect_failure(cut.boolean_cut(base_ref, cutter_ref, consume_cutter="yes", context=ctx), cut.BOOLEAN_CUT, "invalid_params")
    expect_failure(cut.hole_cut(base_ref, [{"center": [0.5, 0.5, 0.5], "axis": "Z", "r": 0.0, "length": 2.0}], context=ctx), cut.HOLE_CUT, "invalid_params")
    expect_failure(cut.hole_cut(base_ref, [{"center": [0.5, 0.5, 0.5], "axis": "W", "r": 0.1, "length": 2.0}], context=ctx), cut.HOLE_CUT, "invalid_params")
    expect_failure(cut.hole_cut(base_ref, [[[0, 0, 0], [0, 0, 0], 0.1]], context=ctx), cut.HOLE_CUT, "invalid_params")
    expect_failure(cut.slots_cut(base_ref, [], context=ctx), cut.SLOTS_CUT, "invalid_params")
    expect_failure(cut.slots_cut(base_ref, [[(0, 0), (0, 1), (0, 1)]], context=ctx), cut.SLOTS_CUT, "invalid_params")
    expect_failure(finish.shade_auto(base_ref, angle_deg=200, context=ctx), finish.SHADE_AUTO, "invalid_params")
    expect_failure(finish.mirror(base_ref, axis="W", context=ctx), finish.MIRROR_CREATE, "invalid_params")
    expect_failure(finish.linear_array(base_ref, count=0, offset=(1, 0, 0), context=ctx), finish.ARRAY_CREATE, "invalid_params")
    expect_failure(finish.linear_array(base_ref, count=2, offset=(1, 0), context=ctx), finish.ARRAY_CREATE, "invalid_params")
    expect_failure(finish.linear_array(base_ref, count=2, offset=(float("nan"), 0, 0), context=ctx), finish.ARRAY_CREATE, "invalid_params")
    assert scene_fingerprint() == fingerprint
    assert resources.resolve(base_ref, scene=scene).ref == base_ref
    assert checkpoint.resource_digest(base_ref, scene=scene) == target_digest
    assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    return {"contexts": len(bad_contexts), "rejections": 25}


def test_failure_local_cleanup_on_create():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    keep = primitives.create_box(1.0, 1.0, 1.0, location=(0.5, 0.5, 0.5), name="Keep", context=ctx)
    keep_ref = keep["affected"][0]
    keep_mesh_ref = keep["created"]["mesh"]
    keep_digest = checkpoint.resource_digest(keep_ref, scene=scene)
    fingerprint = scene_fingerprint()
    error = resources.ModelingError("unsupported", "injected observation failure")
    with failing_observe(error):
        failed = primitives.create_box(2.0, 2.0, 2.0, location=(5.0, 0.0, 0.0), name="FailingBox", context=ctx)
    expect_failure(failed, primitives.BOX_CREATE, "unsupported", recovery="compensated", scene_changed=False)
    assert "injected observation failure" in failed["detail"]
    assert "created" not in failed
    assert scene_fingerprint() == fingerprint, (scene_fingerprint(), fingerprint)
    assert list(scene.objects) == [resources.resolve(keep_ref, scene=scene).block]
    assert bpy.data.objects.get("FailingBox") is None and bpy.data.meshes.get("FailingBox") is None
    assert len(bpy.data.meshes) == 1
    assert resources.resolve(keep_ref, scene=scene).ref == keep_ref
    assert resources.resolve(keep_mesh_ref, scene=scene).ref == keep_mesh_ref
    assert checkpoint.resource_digest(keep_ref, scene=scene) == keep_digest
    after = primitives.create_box(1.0, 1.0, 1.0, name="AfterFailure", context=ctx)
    expect_success(after, primitives.BOX_CREATE)
    assert after["affected"][0]["id"] != keep_ref["id"]
    assert len(scene.objects) == 2
    return {"cleaned": True, "objects": sorted(ob.name for ob in scene.objects)}


def test_failure_local_cleanup_on_mutation():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    target = primitives.create_box(2.0, 2.0, 2.0, location=(1.0, 1.0, 1.0), name="BoolTarget", context=ctx)
    cutter = primitives.create_box(2.0, 4.0, 4.0, location=(2.0, 1.0, 1.0), name="BoolCutter", context=ctx)
    target_ref = target["affected"][0]
    cutter_ref = cutter["affected"][0]
    target_mesh_ref = target["created"]["mesh"]
    cutter_mesh_ref = cutter["created"]["mesh"]
    target_ob = resources.resolve(target_ref, scene=scene).block
    old_mesh = target_ob.data
    fingerprint = scene_fingerprint()
    target_digest = checkpoint.resource_digest(target_ref, scene=scene)
    mesh_digest = checkpoint.resource_digest(target_mesh_ref, scene=scene)
    error = resources.ModelingError("unsupported", "injected post-commit observation failure")
    with failing_observe(error):
        failed = cut.boolean_cut(target_ref, cutter_ref, consume_cutter=True, context=ctx)
    expect_failure(failed, cut.BOOLEAN_CUT, "unsupported", recovery="compensated", scene_changed=False)
    assert "injected post-commit observation failure" in failed["detail"]
    assert scene_fingerprint() == fingerprint, (scene_fingerprint(), fingerprint)
    assert target_ob.data is old_mesh
    assert list(scene.objects) == [target_ob, resources.resolve(cutter_ref, scene=scene).block]
    assert len(bpy.data.meshes) == 2
    assert "dsh_boolean_guard" not in target_ob.keys()
    assert resources.resolve(target_ref, scene=scene).ref == target_ref
    assert checkpoint.resource_digest(target_ref, scene=scene) == target_digest
    assert resources.resolve(target_mesh_ref, scene=scene).ref == target_mesh_ref
    assert checkpoint.resource_digest(target_mesh_ref, scene=scene) == mesh_digest
    assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    assert resources.resolve(cutter_mesh_ref, scene=scene).ref == cutter_mesh_ref
    retried = cut.boolean_cut(target_ref, cutter_ref, consume_cutter=True, context=ctx)
    obs = expect_success(retried, cut.BOOLEAN_CUT)
    assert obs["data"]["counts"]["vertices"] == 8 and obs["data"]["counts"]["faces"] == 6
    assert signed_volume(target_ob) == 4.0
    return {"cleaned": True, "retry_volume": 4.0}


def test_standalone_boundary_not_publicly_wired():
    from dsh_blender_runtime.modeling import declared_capability_names

    expected = {
        "modeling_box_create",
        "modeling_cylinder_create",
        "modeling_prism_create",
        "modeling_loft_create",
        "modeling_stack_create",
        "modeling_boolean_cut",
        "modeling_hole_cut",
        "modeling_slots_cut",
        "modeling_bevel_bake",
        "modeling_shade_auto",
        "modeling_shade_flat",
        "modeling_normals_recalc",
        "modeling_mirror_create",
        "modeling_array_create",
    }
    remaining = expected - {"modeling_box_create"}
    assert len(expected) == 14 and len(remaining) == 13
    protected = set(protected_immediate.ACTIONS)
    assert protected == remaining and len(protected_immediate.ACTIONS) == 13
    assert protected_immediate.ACTION_NAMES == protected_immediate.ACTIONS
    assert "modeling_box_create" not in protected and "modeling_join_world_space" not in protected
    assert set(immediate.ACTION_NAMES) == expected, set(immediate.ACTION_NAMES)
    assert len(set(immediate.ACTION_NAMES)) == len(immediate.ACTION_NAMES)
    assert all(op.startswith("modeling_") for op in immediate.ACTION_NAMES)
    declared_names = set(declared_capability_names())
    assert declared_names & expected == expected
    assert remaining.issubset(declared_names)
    contract = json.loads((ROOT / "contracts/source/modeling.json").read_text(encoding="utf-8"))
    declared = {action["op"] for action in contract["actions"]}
    assert declared & expected == expected
    assert remaining.issubset(declared)
    reset()
    ctx = write_context()
    fingerprint = scene_fingerprint()
    with actions_dispatch.bound_call(ctx):
        rejected = actions_dispatch.execute(
            primitives.BOX_CREATE, {"length": 1.0, "width": 1.0, "height": 1.0}
        )
    assert rejected["ok"] is False, rejected
    assert rejected["failure"]["code"] == "invalid_params", rejected["failure"]
    assert rejected["affected"] == [] and rejected["observations"] == []
    assert scene_fingerprint() == fingerprint
    for op in sorted(remaining):
        with actions_dispatch.bound_call(ctx):
            rejected_op = actions_dispatch.execute(op, {})
        assert rejected_op["ok"] is False, (op, rejected_op)
        assert rejected_op["failure"]["code"] in ("invalid_params", "unsupported"), (op, rejected_op)
        assert rejected_op["failure"]["recovery"] == "rejected_before_write", (op, rejected_op)
        assert rejected_op["failure"]["scene_changed"] is False, (op, rejected_op)
        assert rejected_op["affected"] == [] and rejected_op["observations"] == []
        assert scene_fingerprint() == fingerprint
    unknown = immediate.dispatch("modeling_join_world_space", {"targets": []}, ctx)
    expect_failure(unknown, "modeling_join_world_space", "unsupported")
    return {
        "actions": len(expected),
        "declared": len(expected & declared_names),
        "unregistered": len(expected - declared_names),
        "protected": len(protected),
        "wired": ["modeling_box_create"],
    }


def _box_action_args(**overrides):
    args = {
        "length_mm": 2300.0,
        "width_mm": 1050.0,
        "height_mm": 360.0,
        "x_mm": -250.0,
        "y_mm": 10.0,
        "z_mm": 0.0,
        "name": "Body",
        "persistence": "bake",
    }
    args.update(overrides)
    return args


def test_guarded_box_create_action_and_live_bevel():
    reset()
    scene = bpy.context.scene
    assert list(scene.objects) == [] and len(bpy.data.meshes) == 0
    ctx = write_context()
    with actions_dispatch.bound_call(ctx):
        result = actions_dispatch.execute("modeling_box_create", _box_action_args())
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, result
    assert result["op"] == "modeling_box_create"
    assert result["persistence"] == "bake" and result["failure"] is None
    assert result["targets"] == []
    assert len(result["affected"]) == 2
    object_ref, mesh_ref = result["affected"]
    assert object_ref["kind"] == "object" and mesh_ref["kind"] == "mesh"
    assert object_ref["id"] != mesh_ref["id"]
    assert (object_ref["revision"], object_ref["generation"]) == (1, 0)
    assert (mesh_ref["revision"], mesh_ref["generation"]) == (1, 0)
    created = result["created"]
    assert created["kind"] == "box" and created["object"] == object_ref and created["mesh"] == mesh_ref
    assert created["owner"] is None
    assert len(result["observations"]) == 1
    obs = result["observations"][0]
    assert obs["target"] == object_ref and obs["view"] == "evaluated" and obs["coverage"] == "complete"
    assert obs["revisions"] == {object_ref["id"]: 1, mesh_ref["id"]: 1}
    counts = obs["data"]["counts"]
    assert counts == {
        "vertices": 8,
        "edges": 12,
        "faces": 6,
        "triangles": 12,
        "boundary_edges": 0,
        "loose_edges": 0,
        "objects": 1,
        "instances": 0,
    }
    expected_min = [-0.25 - 1.15, 0.01 - 0.525, 0.0 - 0.18]
    expected_max = [-0.25 + 1.15, 0.01 + 0.525, 0.0 + 0.18]
    approx(obs["data"]["bounds"]["min"], expected_min)
    approx(obs["data"]["bounds"]["max"], expected_max)
    approx(obs["data"]["bounds"]["size"], [2.3, 1.05, 0.36])
    assert len(obs["digest"]) == 64 and obs["digest"] == obs["digest"].lower()
    assert result["artifacts"] == [
        {"id": "obs-" + object_ref["id"], "kind": "observation", "reference": obs["digest"]}
    ]
    ob = resources.resolve(object_ref, scene=scene).block
    mesh = resources.resolve(mesh_ref, scene=scene).block
    assert ob.type == "MESH" and ob.data is mesh and len(ob.modifiers) == 0
    assert ob.get("dsh.owner") is None
    assert list(scene.objects) == [ob] and len(bpy.data.meshes) == 1
    assert topology(ob) == [8, 12, 6]
    approx([min(point[i] for point in world_points(ob)) for i in range(3)], expected_min)
    approx([max(point[i] for point in world_points(ob)) for i in range(3)], expected_max)
    assert signed_volume(ob) == r6(2.3 * 1.05 * 0.36)

    with actions_dispatch.bound_call(ctx):
        added = actions_dispatch.execute(
            "modeling_bevel_add",
            {"target": object_ref, "width_mm": 125.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"},
        )
    assert added["ok"] is True and added["persistence"] == "keep_live", added
    live_ref = added["affected"][0]
    assert live_ref["id"] == object_ref["id"] and live_ref["revision"] == 2 and live_ref["generation"] == 0
    assert [mod.type for mod in ob.modifiers] == ["BEVEL"]
    golden_live = GOLDEN["bevel"]["live"]
    assert topology(ob) == golden_live["base_topology"] == [8, 12, 6]
    assert evaluated_topology(ob) == golden_live["evaluated_topology"] == [56, 108, 54]
    expect_revision_conflict(object_ref, scene)
    assert resources.resolve(mesh_ref, scene=scene).ref == mesh_ref

    with actions_dispatch.bound_call(write_context(role="sub")):
        second = actions_dispatch.execute(
            "modeling_box_create",
            {"length_mm": 100.0, "width_mm": 200.0, "height_mm": 300.0, "persistence": "bake"},
        )
    assert second["ok"] is True, second
    second_obj, second_mesh = second["affected"]
    assert second_obj["id"] != object_ref["id"] and second_mesh["id"] != mesh_ref["id"]
    assert second["created"]["owner"] is None
    second_obs = second["observations"][0]
    approx(second_obs["data"]["bounds"]["min"], [-0.05, -0.1, -0.15])
    approx(second_obs["data"]["bounds"]["max"], [0.05, 0.1, 0.15])
    approx(second_obs["data"]["bounds"]["size"], [0.1, 0.2, 0.3])
    assert len(scene.objects) == 2 and len(bpy.data.meshes) == 2
    return {"box_counts": counts, "live_modifiers": [mod.type for mod in ob.modifiers], "objects": 2}


def test_guarded_box_create_rejections_never_modify_scene():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    with actions_dispatch.bound_call(ctx):
        keep = actions_dispatch.execute(
            "modeling_box_create",
            {"length_mm": 100.0, "width_mm": 100.0, "height_mm": 100.0, "name": "Keep", "persistence": "bake"},
        )
    assert keep["ok"] is True, keep
    keep_ref, keep_mesh_ref = keep["affected"]
    keep_ob = resources.resolve(keep_ref, scene=scene).block
    fingerprint = scene_fingerprint()
    keep_digest = checkpoint.resource_digest(keep_ref, scene=scene)
    mesh_digest = checkpoint.resource_digest(keep_mesh_ref, scene=scene)
    bad_values = [
        {},
        {"length_mm": 1.0, "width_mm": 1.0, "height_mm": 1.0},
        {"length_mm": 1.0, "width_mm": 1.0, "height_mm": 1.0, "persistence": "keep_live"},
        _box_action_args(length_mm=0.0),
        _box_action_args(width_mm=-1.0),
        _box_action_args(height_mm=float("nan")),
        _box_action_args(length_mm=float("inf")),
        _box_action_args(width_mm=True),
        _box_action_args(height_mm="1"),
        _box_action_args(x_mm=float("nan")),
        _box_action_args(y_mm=float("-inf")),
        _box_action_args(z_mm="0"),
        _box_action_args(x_mm=None),
        _box_action_args(name=""),
        _box_action_args(name="   "),
        _box_action_args(name=5),
        _box_action_args(owner="model"),
        _box_action_args(target=keep_ref),
        _box_action_args(scope={"id": SESSION, "kind": "exclusive"}),
        _box_action_args(caller={"id": AGENT, "role": "main"}),
        _box_action_args(authorized=True),
        _box_action_args(checkpoint={"id": "cp"}),
        {"length": 1.0, "width": 1.0, "height": 1.0},
    ]
    for bad in bad_values:
        with actions_dispatch.bound_call(ctx):
            rejected = actions_dispatch.execute("modeling_box_create", bad)
        assert rejected["ok"] is False, rejected
        assert rejected["failure"]["code"] == "invalid_params", (bad, rejected["failure"])
        assert rejected["failure"]["scene_changed"] is False
        assert rejected["failure"]["recovery"] == "rejected_before_write"
        assert rejected["affected"] == [] and rejected["observations"] == []
        assert scene_fingerprint() == fingerprint

    missing = actions_dispatch.execute("modeling_box_create", _box_action_args())
    assert missing["ok"] is False and missing["failure"]["code"] == "caller_identity_required"
    assert scene_fingerprint() == fingerprint

    bad_contexts = [
        ("caller_identity_required", {**write_context(), "caller": {"id": " ", "role": "main"}}),
        ("caller_identity_required", {**write_context(), "caller": {"id": AGENT, "role": "admin"}}),
        ("session_required", {**write_context(), "session": {}}),
        ("session_not_ready", write_context(active=False)),
        ("scope_forbidden", write_context(authorized=False)),
        ("scope_forbidden", write_context(scope={"id": SESSION, "kind": "resources", "resources": []})),
        ("scope_forbidden", write_context(scope={"id": "other", "kind": "exclusive"})),
        ("scope_forbidden", {**write_context(), "scope": None}),
        ("scope_forbidden", {**write_context(), "checkpoint": {"id": "cp", "verified": True}}),
        ("scope_forbidden", {**write_context(), "authorization": "granted"}),
    ]
    for code, bad_ctx in bad_contexts:
        with actions_dispatch.bound_call(bad_ctx):
            rejected = actions_dispatch.execute("modeling_box_create", _box_action_args(name="Rejected"))
        assert rejected["ok"] is False and rejected["failure"]["code"] == code, (code, rejected["failure"])
        assert rejected["failure"]["scene_changed"] is False
        assert rejected["failure"]["recovery"] == "rejected_before_write"
        assert scene_fingerprint() == fingerprint
    assert list(scene.objects) == [keep_ob]
    assert resources.resolve(keep_ref, scene=scene).ref == keep_ref
    assert checkpoint.resource_digest(keep_ref, scene=scene) == keep_digest
    assert checkpoint.resource_digest(keep_mesh_ref, scene=scene) == mesh_digest
    assert bpy.data.objects.get("Rejected") is None and bpy.data.meshes.get("Rejected") is None
    return {"rejected": len(bad_values) + len(bad_contexts) + 1}


def test_guarded_box_create_cleanup_and_unknown_state():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    with actions_dispatch.bound_call(ctx):
        keep = actions_dispatch.execute(
            "modeling_box_create",
            {"length_mm": 100.0, "width_mm": 100.0, "height_mm": 100.0, "name": "Keep", "persistence": "bake"},
        )
    assert keep["ok"] is True, keep
    keep_ref, keep_mesh_ref = keep["affected"]
    keep_ob = resources.resolve(keep_ref, scene=scene).block
    keep_digest = checkpoint.resource_digest(keep_ref, scene=scene)
    mesh_digest = checkpoint.resource_digest(keep_mesh_ref, scene=scene)
    fingerprint = scene_fingerprint()
    error = resources.ModelingError("unsupported", "injected observation failure")
    with failing_observe(error):
        with actions_dispatch.bound_call(ctx):
            failed = actions_dispatch.execute("modeling_box_create", _box_action_args(name="FailingBox"))
    assert failed["ok"] is False and failed["failure"]["code"] == "unsupported", failed
    assert failed["failure"]["recovery"] == "compensated" and failed["failure"]["scene_changed"] is False
    assert "injected observation failure" in failed["detail"]
    assert failed["affected"] == [] and failed["observations"] == []
    assert scene_fingerprint() == fingerprint
    assert list(scene.objects) == [keep_ob] and len(bpy.data.meshes) == 1
    assert bpy.data.objects.get("FailingBox") is None and bpy.data.meshes.get("FailingBox") is None
    assert resources.resolve(keep_ref, scene=scene).ref == keep_ref
    assert checkpoint.resource_digest(keep_ref, scene=scene) == keep_digest
    assert checkpoint.resource_digest(keep_mesh_ref, scene=scene) == mesh_digest

    with actions_dispatch.bound_call(ctx):
        retried = actions_dispatch.execute("modeling_box_create", _box_action_args(name="FailingBox"))
    assert retried["ok"] is True, retried
    assert len(scene.objects) == 2 and len(bpy.data.meshes) == 2

    fingerprint2 = scene_fingerprint()
    kept_objects = list(scene.objects)
    original_handle = create_primitive.primitives.handle_box

    def tampered_handle(args, context=None, *, scene=None):
        result = original_handle(args, context, scene=scene)
        if isinstance(result, dict) and result.get("ok") is True and result.get("created", {}).get("name") == "TamperedBox":
            result["observations"][0]["data"]["counts"]["vertices"] = 7
        return result

    create_primitive.primitives.handle_box = tampered_handle
    try:
        with actions_dispatch.bound_call(ctx):
            tampered = actions_dispatch.execute("modeling_box_create", _box_action_args(name="TamperedBox"))
    finally:
        create_primitive.primitives.handle_box = original_handle
    assert tampered["ok"] is False and tampered["failure"]["code"] == "modeling_recovery_required", tampered
    assert tampered["failure"]["recovery"] == "compensated" and tampered["failure"]["scene_changed"] is False
    assert tampered["affected"] == [] and tampered["observations"] == []
    assert scene_fingerprint() == fingerprint2
    assert list(scene.objects) == kept_objects and len(bpy.data.meshes) == 2
    assert bpy.data.objects.get("TamperedBox") is None and bpy.data.meshes.get("TamperedBox") is None

    original_submit = create_primitive.guarded_write.submit_coordinated

    def lose_reply(*args):
        original_submit(*args)
        raise RuntimeError("reply lost after write")

    create_primitive.guarded_write.submit_coordinated = lose_reply
    try:
        with actions_dispatch.bound_call(ctx):
            lost = actions_dispatch.execute("modeling_box_create", _box_action_args(name="LostReplyBox"))
    finally:
        create_primitive.guarded_write.submit_coordinated = original_submit
    assert lost["ok"] is False and lost["failure"]["code"] == "modeling_recovery_required", lost
    assert lost["failure"]["scene_changed"] == "unknown" and lost["failure"]["recovery"] == "needs_recovery"
    assert lost["affected"] == [] and lost["observations"] == []
    assert bpy.data.objects.get("LostReplyBox") is not None
    return {"cleaned": True, "unknown_kept": True}


def check_legacy_helpers_still_work():
    reset()
    ob = legacy_geo.box("LegacyBox", UNIT, UNIT, UNIT)
    assert legacy_geo.shade_auto(ob, angle_deg=35.0) == ob
    assert topology(ob) == GOLDEN["shade_auto"]["topology"]
    smooth = sum(1 for polygon in ob.data.polygons if polygon.use_smooth)
    sharp = sum(1 for edge in ob.data.edges if edge.use_edge_sharp)
    assert smooth == GOLDEN["shade_auto"]["smooth_faces"] and sharp == GOLDEN["shade_auto"]["sharp_edges"]
    reset()
    target = legacy_geo.box("LegacyTarget", (0, 2), (0, 2), (0, 2))
    cutter = legacy_geo.box("LegacyCutter", (1, 3), (-1, 3), (-1, 3))
    assert legacy_geo.boolean(target, cutter) == target
    assert signed_volume(target) == GOLDEN["boolean"]["signed_volume"] == 4.0
    assert bpy.data.objects.get("LegacyCutter") is None


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = [
        ("box_from_empty_scene", test_box_creation_from_empty_scene),
        ("primitive_family", test_primitive_family_creations),
        ("bevel_golden_and_live", test_golden_immediate_bevel_and_live_coexistence),
        ("boolean_golden", test_golden_boolean_and_input_preservation),
        ("hole_and_slot", test_hole_and_slot_cutting),
        ("mirror_and_array_golden", test_golden_mirror_and_array),
        ("shading_and_normals", test_golden_shading_and_normals),
        ("argument_rejections", test_argument_and_op_rejections),
        ("context_and_ref_rejections", test_context_and_reference_rejections),
        ("cleanup_create", test_failure_local_cleanup_on_create),
        ("cleanup_mutation", test_failure_local_cleanup_on_mutation),
        ("standalone_boundary", test_standalone_boundary_not_publicly_wired),
        ("guarded_box_create_live", test_guarded_box_create_action_and_live_bevel),
        ("guarded_box_create_rejections", test_guarded_box_create_rejections_never_modify_scene),
        ("guarded_box_create_cleanup", test_guarded_box_create_cleanup_and_unknown_state),
    ]
    summary = {}
    originals = forbid_legacy_helpers()
    try:
        for name, run in cases:
            summary[name] = run()
            print("IMMEDIATE_CASE " + name + " ok", flush=True)
    finally:
        restore_legacy_helpers(originals)
    check_legacy_helpers_still_work()
    print("IMMEDIATE_GEOMETRY " + json.dumps(summary, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
