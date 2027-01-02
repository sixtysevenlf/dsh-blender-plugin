# -*- coding: utf-8 -*-
"""Real Blender 4.2 regression for 1.28 protected immediate geometry (13 guarded actions)."""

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

from dsh_blender_runtime.modeling import checkpoint, observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.actions import create_primitive, protected_immediate  # noqa: E402
from dsh_blender_runtime.modeling.immediate import cut, finish, primitives  # noqa: E402

UNIT = (0.0, 1.0)
CUBE = (8, 12, 6)
SESSION = "wf28-migrated-session"
AGENT = "wf28-migrated-agent"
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


def world_points(ob):
    return [ob.matrix_world @ vertex.co for vertex in ob.data.vertices]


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


def evaluated_topology(ob):
    bpy.context.view_layer.update()
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = ev.to_mesh()
    try:
        return [len(mesh.vertices), len(mesh.edges), len(mesh.polygons)]
    finally:
        ev.to_mesh_clear()


def expect_success(result, op):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True, result
    assert result["committed"] is True, result
    assert result["complete"] is True, result
    assert result["op"] == op, (op, result.get("op"))
    assert result["failure"] is None, result["failure"]
    assert result["persistence"] == "bake", result["persistence"]
    assert isinstance(result["targets"], list), result
    assert isinstance(result["affected"], list), result
    assert isinstance(result["observations"], list) and len(result["observations"]) <= len(result["affected"]), result
    assert isinstance(result["artifacts"], list) and len(result["artifacts"]) == len(result["observations"]), result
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
    return result["observations"]


def expect_failure(result, op, code, *, recovery="rejected_before_write", scene_changed=False):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["op"] == op, (op, result.get("op"))
    assert result["affected"] == [] and result["observations"] == [], result
    assert result["artifacts"] == [] and result["persistence"] is None, result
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


def make_box(name, length_mm, width_mm, height_mm, center_mm=(0.0, 0.0, 0.0), ctx=None):
    ctx = write_context() if ctx is None else ctx
    result = create_primitive.execute_write(
        "modeling_box_create",
        {
            "length_mm": length_mm,
            "width_mm": width_mm,
            "height_mm": height_mm,
            "x_mm": center_mm[0],
            "y_mm": center_mm[1],
            "z_mm": center_mm[2],
            "name": name,
            "persistence": "bake",
        },
        ctx,
        scene=bpy.context.scene,
    )
    assert result["ok"] is True, result
    object_ref, mesh_ref = result["affected"]
    return object_ref, mesh_ref


def test_protected_primitive_creations():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    cylinder = protected_immediate.execute(
        primitives.CYLINDER_CREATE,
        {
            "p0_mm": [0, 0, 0],
            "p1_mm": [0, 0, 2000],
            "radius_mm": 250,
            "radius2_mm": 125,
            "segments": 16,
            "name": "Cone",
            "persistence": "bake",
        },
        ctx,
        scene=scene,
    )
    obs = expect_success(cylinder, primitives.CYLINDER_CREATE)[0]
    assert cylinder["targets"] == [] and len(cylinder["affected"]) == 2
    object_ref, mesh_ref = cylinder["affected"]
    assert object_ref["kind"] == "object" and mesh_ref["kind"] == "mesh"
    assert (object_ref["revision"], object_ref["generation"]) == (1, 0)
    assert (mesh_ref["revision"], mesh_ref["generation"]) == (1, 0)
    created = cylinder["created"]
    assert created["kind"] == "cylinder" and created["object"] == object_ref and created["mesh"] == mesh_ref
    assert created["owner"] is None and created["name"] == "Cone"
    assert created["parameters"]["radius"] == 0.25 and created["parameters"]["radius2"] == 0.125
    assert created["parameters"]["segments"] == 16 and created["parameters"]["name"] == "Cone"
    approx(obs["data"]["bounds"]["min"], [-0.25, -0.25, 0.0])
    approx(obs["data"]["bounds"]["max"], [0.25, 0.25, 2.0])
    assert obs["data"]["counts"]["vertices"] == 32 and obs["data"]["counts"]["faces"] == 18
    cone_ob = resources.resolve(object_ref, scene=scene).block
    assert mesh_health(cone_ob)["nonmanifold_edges"] == 0 and signed_volume(cone_ob) > 0.2
    assert [mod.type for mod in cone_ob.modifiers] == [] and cone_ob.get("dsh.owner") is None

    prism = protected_immediate.execute(
        primitives.PRISM_CREATE,
        {
            "profile_mm": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]],
            "axis": "Z",
            "a0_mm": 0,
            "a1_mm": 2000,
            "name": "Prism",
            "persistence": "bake",
        },
        ctx,
        scene=scene,
    )
    prism_obs = expect_success(prism, primitives.PRISM_CREATE)[0]
    prism_ob = resources.resolve(prism["affected"][0], scene=scene).block
    assert prism["created"]["kind"] == "prism" and prism["targets"] == []
    assert topology(prism_ob) == [8, 12, 6] and signed_volume(prism_ob) == 2.0
    approx(prism_obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(prism_obs["data"]["bounds"]["max"], [1.0, 1.0, 2.0])

    rings = [
        [[-500, -500, 0], [500, -500, 0], [500, 500, 0], [-500, 500, 0]],
        [[-500, -500, 1000], [500, -500, 1000], [500, 500, 1000], [-500, 500, 1000]],
        [[-250, -250, 2000], [250, -250, 2000], [250, 250, 2000], [-250, 250, 2000]],
    ]
    loft = protected_immediate.execute(
        primitives.LOFT_CREATE,
        {"rings_mm": rings, "name": "Loft", "persistence": "bake"},
        ctx,
        scene=scene,
    )
    loft_obs = expect_success(loft, primitives.LOFT_CREATE)[0]
    loft_ob = resources.resolve(loft["affected"][0], scene=scene).block
    assert loft["created"]["kind"] == "loft" and topology(loft_ob) == [12, 20, 10] and triangles(loft_ob) == 20
    assert mesh_health(loft_ob)["nonmanifold_edges"] == 0 and signed_volume(loft_ob) > 0.5
    approx(loft_obs["data"]["bounds"]["min"], [-0.5, -0.5, 0.0])
    approx(loft_obs["data"]["bounds"]["max"], [0.5, 0.5, 2.0])

    sections = [
        {"at": 0, "points": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]},
        {"at": 2000, "points": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]},
    ]
    stack = protected_immediate.execute(
        primitives.STACK_CREATE,
        {"sections_mm": sections, "axis": "X", "name": "Stack", "persistence": "bake"},
        ctx,
        scene=scene,
    )
    stack_obs = expect_success(stack, primitives.STACK_CREATE)[0]
    stack_ob = resources.resolve(stack["affected"][0], scene=scene).block
    assert stack["created"]["kind"] == "stack" and topology(stack_ob) == [8, 12, 6]
    assert signed_volume(stack_ob) == 2.0
    approx(stack_obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(stack_obs["data"]["bounds"]["max"], [2.0, 1.0, 1.0])
    refs = [item["affected"][0] for item in (cylinder, prism, loft, stack)]
    assert len({item["id"] for item in refs}) == 4
    assert len(scene.objects) == 4 and len(bpy.data.meshes) == 4
    return {"shapes": ["cylinder", "prism", "loft", "stack"]}


def test_separate_finish_preserves_completed_primitives():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    box = make_box("BoxStep", 1000, 1000, 1000, ctx=ctx)
    prism = protected_immediate.execute(
        primitives.PRISM_CREATE,
        {
            "profile_mm": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]],
            "axis": "Y",
            "a0_mm": 1000,
            "a1_mm": 0,
            "persistence": "bake",
        },
        ctx,
        scene=scene,
    )
    expect_success(prism, primitives.PRISM_CREATE)
    refs = [*box, *prism["affected"]]
    digests = [checkpoint.resource_digest(ref, scene=scene) for ref in refs]
    steps = ((box[0], finish.BEVEL_BAKE, {"width_mm": 20}), (prism["affected"][0], finish.SHADE_AUTO, {"angle_deg": 32}))
    for target, op, options in steps:
        args = {"target": target, "persistence": "bake", **options}
        with failing_observe(resources.ModelingError("unsupported", "finish observation failed")):
            failed = protected_immediate.execute(op, args, ctx, scene=scene)
        expect_failure(failed, op, "unsupported", recovery="compensated")
        assert "finish observation failed" in failed["detail"]
        assert len(scene.objects) == len(bpy.data.meshes) == 2
        assert [resources.resolve(ref, scene=scene).ref for ref in refs] == refs
        assert [checkpoint.resource_digest(ref, scene=scene) for ref in refs] == digests
    return {"preserved": ["box", "prism"]}


def test_cylinder_and_frustum_shading():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    for extra in ({}, {"radius2_mm": 125}):
        args = {
            "p0_mm": [0, 0, 0], "p1_mm": [0, 0, 2000], "radius_mm": 250, "segments": 16,
            "persistence": "bake", **extra,
        }
        created = protected_immediate.execute(primitives.CYLINDER_CREATE, args, ctx, scene=scene)
        expect_success(created, primitives.CYLINDER_CREATE)
        target = created["affected"][0]
        ob = resources.resolve(target, scene=scene).block
        assert topology(ob) == [32, 48, 18]
        points = [tuple(v.co) for v in ob.data.vertices]
        assert not any(p.use_smooth for p in ob.data.polygons)
        assert not any(e.use_edge_sharp for e in ob.data.edges)
        shaded = protected_immediate.execute(
            finish.SHADE_AUTO, {"target": target, "angle_deg": 32, "persistence": "bake"}, ctx, scene=scene
        )
        expect_success(shaded, finish.SHADE_AUTO)
        ob = resources.resolve(shaded["affected"][0], scene=scene).block
        assert topology(ob) == [32, 48, 18] and [tuple(v.co) for v in ob.data.vertices] == points
        assert shaded["shading"]["angle_deg"] == 32 and shaded["shading"]["mode"] == "auto"
        assert sum(p.use_smooth for p in ob.data.polygons) == shaded["shading"]["smooth_faces"] == 18
        assert sum(e.use_edge_sharp for e in ob.data.edges) == shaded["shading"]["sharp_edges"] == 32
        for edge in ob.data.edges:
            a, b = edge.vertices
            assert edge.use_edge_sharp == (points[a][2] == points[b][2])
    return {"flat_by_default": True, "explicit_angle_deg": 32}


def test_ordered_and_distinct_sections():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    profile = [(0, 0), (1000, 0), (1000, 1000), (0, 1000)]
    rings = [[(x, y, z) for x, y in profile] for z in (0, 0.001)]
    loft = protected_immediate.execute(
        primitives.LOFT_CREATE, {"rings_mm": rings, "cap": False, "persistence": "bake"}, ctx, scene=scene
    )
    expect_success(loft, primitives.LOFT_CREATE)
    ob = resources.resolve(loft["affected"][0], scene=scene).block
    assert topology(ob) == [8, 12, 4] and mesh_health(ob)["degenerate_faces"] == 0
    sections = [{"at": at, "points": profile} for at in range(511, -1, -1)]
    stack = protected_immediate.execute(
        primitives.STACK_CREATE, {"sections_mm": sections, "axis": "Y", "persistence": "bake"}, ctx, scene=scene
    )
    expect_success(stack, primitives.STACK_CREATE)
    ob = resources.resolve(stack["affected"][0], scene=scene).block
    assert topology(ob) == [2048, 4092, 2046] and signed_volume(ob) == 0.511
    assert [r6(ob.data.vertices[i * 4].co.y) for i in range(512)] == [at / 1000 for at in range(511, -1, -1)]
    return {"descending_sections": 512, "open_loft_faces": 4}


def test_section_rejections_before_write():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    keep = make_box("KeepSection", 10, 10, 10, ctx=ctx)
    digests = [checkpoint.resource_digest(ref, scene=scene) for ref in keep]
    points = ((0, 0), (2, 0), (2, 3), (0, 3))
    lower, upper = [[(x, y, z) for x, y in points] for z in (0, 1)]
    cases = []
    shifted = upper[1:] + upper[:1]
    for repeat in (upper, shifted, upper[::-1], shifted[::-1]):
        rings = [lower, upper, repeat]
        cases.append((primitives.LOFT_CREATE, {"rings_mm": rings}, {"rings": rings}))
    for positions in ((0, 1, 1), (0, 2, 1), (2, 0, 1), range(513)):
        sections = [{"at": at, "points": points} for at in positions]
        direct = tuple((at, points) for at in positions)
        cases.append((primitives.STACK_CREATE, {"sections_mm": sections}, {"sections": direct}))
    attempts = []
    for op, model, direct in cases:
        for execute, args in ((protected_immediate.execute, dict(model, persistence="bake")), (primitives.dispatch, direct)):
            before = scene_fingerprint()
            result = execute(op, args, ctx, scene=scene)
            attempts.append((op, result, before == scene_fingerprint()))
    assert all(unchanged for _, _, unchanged in attempts), [
        (op, result["ok"], result["failure"]) for op, result, unchanged in attempts if not unchanged
    ]
    for op, result, _ in attempts:
        expect_failure(result, op, "invalid_params")
        if op == primitives.LOFT_CREATE:
            assert "[1]" in result["detail"] and "[2]" in result["detail"]
    assert [checkpoint.resource_digest(ref, scene=scene) for ref in keep] == digests
    return {"rejected_before_write": len(attempts)}


def test_protected_cut_operations():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    target_ref, target_mesh_ref = make_box("Target", 2000, 2000, 2000, (1000, 1000, 1000), ctx)
    cutter_ref, cutter_mesh_ref = make_box("Cutter", 2000, 4000, 4000, (2000, 1000, 1000), ctx)
    cutter_digest = checkpoint.resource_digest(cutter_ref, scene=scene)
    cutter_mesh_digest = checkpoint.resource_digest(cutter_mesh_ref, scene=scene)
    result = protected_immediate.execute(
        cut.BOOLEAN_CUT,
        {
            "target": target_ref,
            "cutter": cutter_ref,
            "operation": "difference",
            "solver": "exact",
            "persistence": "bake",
        },
        ctx,
        scene=scene,
    )
    observation = expect_success(result, cut.BOOLEAN_CUT)[0]
    assert result["targets"] == [target_ref, cutter_ref]
    new_ref = result["affected"][0]
    assert new_ref["id"] == target_ref["id"] and new_ref["revision"] == target_ref["revision"] + 1
    assert result["boolean"]["cutter_consumed"] is False and result["boolean"]["consumed_cutter"] is None
    assert result["boolean"]["guard"]["guard"] == "pass" and result["boolean"]["cutter"] == cutter_ref
    new_ob = resources.resolve(new_ref, scene=scene).block
    assert signed_volume(new_ob) == GOLDEN["boolean"]["signed_volume"] == 4.0
    assert observation["data"]["counts"]["vertices"] == 8 and observation["data"]["counts"]["faces"] == 6
    assert [mod.type for mod in new_ob.modifiers] == []
    assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    assert checkpoint.resource_digest(cutter_ref, scene=scene) == cutter_digest
    assert checkpoint.resource_digest(cutter_mesh_ref, scene=scene) == cutter_mesh_digest
    expect_missing(target_mesh_ref, scene)
    expect_revision_conflict(target_ref, scene)
    assert sorted(ob.name for ob in scene.objects) == ["Cutter", "Target"]

    reset()
    scene = bpy.context.scene
    base_ref, base_mesh_ref = make_box("Plate", 2000, 2000, 2000, (1000, 1000, 1000), ctx)
    hole = protected_immediate.execute(
        cut.HOLE_CUT,
        {
            "target": base_ref,
            "holes_mm": [{"center": [1000, 1000, 1000], "axis": "Z", "r": 250, "length": 4000}],
            "persistence": "bake",
        },
        ctx,
        scene=scene,
    )
    hole_obs = expect_success(hole, cut.HOLE_CUT)[0]
    assert hole["targets"] == [base_ref] and hole["affected"][0]["revision"] == base_ref["revision"] + 1
    assert hole["hole_cut"]["holes"] == 1 and hole["hole_cut"]["operation"] == "difference"
    assert hole["hole_cut"]["cutter_consumed"] is True and hole["hole_cut"]["guard"]["guard"] == "pass"
    hole_ob = resources.resolve(hole["affected"][0], scene=scene).block
    health = mesh_health(hole_ob)
    assert health["nonmanifold_edges"] == 0 and health["degenerate_faces"] == 0 and health["faces"] > 6
    analytic_hole = 2.0 * 12.0 * (0.25 ** 2) * math.sin(2.0 * math.pi / 24.0)
    assert abs(signed_volume(hole_ob) - (8.0 - analytic_hole)) < 0.005
    hole_volume = signed_volume(hole_ob)
    approx(hole_obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(hole_obs["data"]["bounds"]["max"], [2.0, 2.0, 2.0])
    expect_missing(base_mesh_ref, scene)
    expect_revision_conflict(base_ref, scene)

    reset()
    scene = bpy.context.scene
    slot_base_ref, _slot_mesh_ref = make_box("Slotted", 2000, 2000, 2000, (1000, 1000, 1000), ctx)
    slot = protected_immediate.execute(
        cut.SLOTS_CUT,
        {
            "target": slot_base_ref,
            "slots_mm": [[[500, 1500], [500, 1500], [0, 2000]]],
            "persistence": "bake",
        },
        ctx,
        scene=scene,
    )
    slot_obs = expect_success(slot, cut.SLOTS_CUT)[0]
    assert slot["targets"] == [slot_base_ref] and slot["affected"][0]["revision"] == slot_base_ref["revision"] + 1
    assert slot["slots_cut"]["slots"] == 1 and slot["slots_cut"]["guard"]["guard"] == "pass"
    slot_ob = resources.resolve(slot["affected"][0], scene=scene).block
    assert abs(signed_volume(slot_ob) - 6.0) < 1e-5 and mesh_health(slot_ob)["nonmanifold_edges"] == 0
    approx(slot_obs["data"]["bounds"]["min"], [0.0, 0.0, 0.0])
    approx(slot_obs["data"]["bounds"]["max"], [2.0, 2.0, 2.0])
    return {"boolean": 4.0, "hole_volume": hole_volume, "slot_volume": signed_volume(slot_ob)}


def test_protected_finish_operations():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    base_ref, base_mesh_ref = make_box("BevelBase", 1000, 1000, 1000, (500, 500, 500), ctx)
    beveled = protected_immediate.execute(
        finish.BEVEL_BAKE,
        {"target": base_ref, "width_mm": 125, "segments": 2, "angle_deg": 40, "persistence": "bake"},
        ctx,
        scene=scene,
    )
    expect_success(beveled, finish.BEVEL_BAKE)
    new_ref = beveled["affected"][0]
    assert beveled["targets"] == [base_ref]
    assert new_ref["id"] == base_ref["id"] and new_ref["revision"] == base_ref["revision"] + 1
    assert beveled["bevel"]["width_mm"] == 125.0 and beveled["bevel"]["segments"] == 2
    assert beveled["bevel"]["angle_deg"] == 40.0 and beveled["bevel"]["mesh"]["kind"] == "mesh"
    bevel_ob = resources.resolve(new_ref, scene=scene).block
    golden_immediate = GOLDEN["bevel"]["immediate"]
    assert topology(bevel_ob) == golden_immediate["base_topology"] == [56, 108, 54]
    assert evaluated_topology(bevel_ob) == golden_immediate["evaluated_topology"]
    assert [mod.type for mod in bevel_ob.modifiers] == golden_immediate["modifiers"] == []
    inset = min(r6(y) for x, y, _z in world_points(bevel_ob) if abs(x) < 1e-6)
    assert inset == golden_immediate["inset"] == 0.125
    assert 0.0 < signed_volume(bevel_ob) < 1.0
    expect_missing(base_mesh_ref, scene)
    expect_revision_conflict(base_ref, scene)

    reset()
    scene = bpy.context.scene
    shade_ref, shade_mesh_ref = make_box("ShadeBase", 1000, 1000, 1000, (500, 500, 500), ctx)
    shaded = protected_immediate.execute(
        finish.SHADE_AUTO,
        {"target": shade_ref, "angle_deg": 35, "persistence": "bake"},
        ctx,
        scene=scene,
    )
    expect_success(shaded, finish.SHADE_AUTO)
    golden_shade = GOLDEN["shade_auto"]
    shaded_ref = shaded["affected"][0]
    assert shaded_ref["revision"] == shade_ref["revision"] + 1 and shaded["targets"] == [shade_ref]
    shaded_ob = resources.resolve(shaded_ref, scene=scene).block
    assert topology(shaded_ob) == golden_shade["topology"] == [8, 12, 6]
    smooth = sum(1 for polygon in shaded_ob.data.polygons if polygon.use_smooth)
    sharp = sum(1 for edge in shaded_ob.data.edges if edge.use_edge_sharp)
    assert smooth == golden_shade["smooth_faces"] == 6 and sharp == golden_shade["sharp_edges"] == 12
    assert shaded["shading"]["mode"] == "auto" and shaded["shading"]["angle_deg"] == 35.0
    assert shaded["shading"]["smooth_faces"] == 6 and shaded["shading"]["sharp_edges"] == 12
    expect_missing(shade_mesh_ref, scene)
    expect_revision_conflict(shade_ref, scene)
    flat = protected_immediate.execute(
        finish.SHADE_FLAT,
        {"target": shaded_ref, "persistence": "bake"},
        ctx,
        scene=scene,
    )
    expect_success(flat, finish.SHADE_FLAT)
    flat_ref = flat["affected"][0]
    assert flat_ref["revision"] == shaded_ref["revision"] + 1 and flat["targets"] == [shaded_ref]
    flat_ob = resources.resolve(flat_ref, scene=scene).block
    assert sum(1 for polygon in flat_ob.data.polygons if polygon.use_smooth) == 0
    assert flat["shading"]["mode"] == "flat" and flat["shading"]["angle_deg"] is None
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
    fixed = protected_immediate.execute(
        finish.NORMALS_RECALC,
        {"target": inverted_ref, "persistence": "bake"},
        ctx,
        scene=scene,
    )
    expect_success(fixed, finish.NORMALS_RECALC)
    fixed_ref = fixed["affected"][0]
    assert fixed_ref["revision"] == inverted_ref["revision"] + 1 and fixed["targets"] == [inverted_ref]
    fixed_ob = resources.resolve(fixed_ref, scene=scene).block
    assert signed_volume(fixed_ob) == 1.0 and topology(fixed_ob) == [8, 12, 6]
    assert fixed["normals"]["recalculated"] is True
    expect_missing(inverted_mesh_ref, scene)
    expect_revision_conflict(inverted_ref, scene)
    return {"bevel": golden_immediate["base_topology"], "shade_auto": golden_shade}


def test_protected_independent_copies():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    source_ref, source_mesh_ref = make_box("Source", 1000, 1000, 1000, (1500, 500, 500), ctx)
    source_digest = checkpoint.resource_digest(source_ref, scene=scene)
    source_ob = resources.resolve(source_ref, scene=scene).block
    mirrored = protected_immediate.execute(
        finish.MIRROR_CREATE,
        {"target": source_ref, "axis": "X", "name": "MirrorCopy", "persistence": "bake"},
        ctx,
        scene=scene,
    )
    expect_success(mirrored, finish.MIRROR_CREATE)
    assert mirrored["targets"] == [source_ref]
    assert len(mirrored["affected"]) == 1
    copy_ref = mirrored["affected"][0]
    assert copy_ref["kind"] == "object" and copy_ref["id"] != source_ref["id"]
    assert (copy_ref["revision"], copy_ref["generation"]) == (1, 0)
    assert all(item["kind"] == "object" and item["id"] != source_ref["id"] for item in mirrored["affected"])
    assert mirrored["observations"][0]["target"] == copy_ref
    mirror = mirrored["mirror"]
    assert mirror["axis"] == "X" and mirror["source"] == source_ref
    assert mirror["object"] == copy_ref and mirror["mesh"]["kind"] == "mesh" and mirror["name"] == "MirrorCopy"
    copy_ob = resources.resolve(copy_ref, scene=scene).block
    assert set(scene.objects) == {source_ob, copy_ob}
    assert copy_ob.data is not source_ob.data and [mod.type for mod in copy_ob.modifiers] == []
    assert rounded_points(world_points(source_ob)) == sorted(product((1.0, 2.0), UNIT, UNIT))
    assert rounded_points(world_points(copy_ob)) == sorted(product((-2.0, -1.0), UNIT, UNIT))
    assert resources.resolve(source_ref, scene=scene).ref == source_ref
    assert resources.resolve(source_mesh_ref, scene=scene).ref == source_mesh_ref
    assert checkpoint.resource_digest(source_ref, scene=scene) == source_digest

    arrayed = protected_immediate.execute(
        finish.ARRAY_CREATE,
        {"target": source_ref, "count": 3, "offset_mm": [3000, 0, 0], "name": "Row", "persistence": "bake"},
        ctx,
        scene=scene,
    )
    expect_success(arrayed, finish.ARRAY_CREATE)
    assert arrayed["targets"] == [source_ref]
    assert len(arrayed["affected"]) == 2
    assert all(item["kind"] == "object" and item["id"] != source_ref["id"] for item in arrayed["affected"])
    assert [item["target"] for item in arrayed["observations"]] == arrayed["affected"]
    array = arrayed["array"]
    assert array["count"] == 3 and array["offset"] == [3.0, 0.0, 0.0] and array["source"] == source_ref
    created = array["created"]
    assert len(created) == 2 and [item["name"] for item in created] == ["Row_01", "Row_02"]
    assert [item["object"] for item in created] == arrayed["affected"]
    assert all(item["mesh"]["kind"] == "mesh" and item["mesh"]["revision"] == 1 for item in created)
    copies = [resources.resolve(item["object"], scene=scene).block for item in created]
    assert all(copy_ob.data is not ob.data for ob in copies)
    assert rounded_points(world_points(copies[0])) == sorted(product((4.0, 5.0), UNIT, UNIT))
    assert rounded_points(world_points(copies[1])) == sorted(product((7.0, 8.0), UNIT, UNIT))
    assert resources.resolve(source_ref, scene=scene).ref == source_ref
    assert resources.resolve(source_mesh_ref, scene=scene).ref == source_mesh_ref
    assert checkpoint.resource_digest(source_ref, scene=scene) == source_digest
    assert len(scene.objects) == 4

    single = protected_immediate.execute(
        finish.ARRAY_CREATE,
        {"target": source_ref, "count": 1, "offset_mm": [1000, 0, 0], "persistence": "bake"},
        ctx,
        scene=scene,
    )
    expect_success(single, finish.ARRAY_CREATE)
    assert single["targets"] == [source_ref]
    assert single["affected"] == [] and single["observations"] == [] and single["artifacts"] == []
    assert single["array"]["count"] == 1 and single["array"]["created"] == []
    assert checkpoint.resource_digest(source_ref, scene=scene) == source_digest
    assert len(scene.objects) == 4
    return {"mirror_world_x": [-2.0, -1.0, 1.0, 2.0], "array_copies": 2, "array_single_created": 0}


def _rejection_args(target_ref, cutter_ref):
    return {
        primitives.CYLINDER_CREATE: {
            "p0_mm": [0, 0, 0],
            "p1_mm": [0, 0, 100],
            "radius_mm": 10,
            "persistence": "bake",
        },
        primitives.PRISM_CREATE: {
            "profile_mm": [[0, 0], [100, 0], [0, 100]],
            "axis": "Z",
            "a0_mm": 0,
            "a1_mm": 100,
            "persistence": "bake",
        },
        primitives.LOFT_CREATE: {
            "rings_mm": [
                [[0, 0, 0], [100, 0, 0], [0, 100, 0]],
                [[0, 0, 100], [100, 0, 100], [0, 100, 100]],
            ],
            "persistence": "bake",
        },
        primitives.STACK_CREATE: {
            "sections_mm": [
                {"at": 0, "points": [[0, 0], [100, 0], [0, 100]]},
                {"at": 100, "points": [[0, 0], [100, 0], [0, 100]]},
            ],
            "persistence": "bake",
        },
        cut.BOOLEAN_CUT: {"target": target_ref, "cutter": cutter_ref, "persistence": "bake"},
        cut.HOLE_CUT: {
            "target": target_ref,
            "holes_mm": [{"center": [0, 0, 0], "axis": "Z", "r": 10, "length": 100}],
            "persistence": "bake",
        },
        cut.SLOTS_CUT: {
            "target": target_ref,
            "slots_mm": [[[0, 10], [0, 10], [0, 10]]],
            "persistence": "bake",
        },
        finish.BEVEL_BAKE: {"target": target_ref, "width_mm": 10, "persistence": "bake"},
        finish.SHADE_AUTO: {"target": target_ref, "persistence": "bake"},
        finish.SHADE_FLAT: {"target": target_ref, "persistence": "bake"},
        finish.NORMALS_RECALC: {"target": target_ref, "persistence": "bake"},
        finish.MIRROR_CREATE: {"target": target_ref, "persistence": "bake"},
        finish.ARRAY_CREATE: {"target": target_ref, "count": 2, "offset_mm": [100, 0, 0], "persistence": "bake"},
    }


def test_protected_rejections_and_authorization():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    keep_ref, keep_mesh_ref = make_box("Keep", 1000, 1000, 1000, (500, 500, 500), ctx)
    cutter_ref, _cutter_mesh_ref = make_box("Cutter", 500, 500, 500, (1000, 500, 500), ctx)
    keep_digest = checkpoint.resource_digest(keep_ref, scene=scene)
    keep_mesh_digest = checkpoint.resource_digest(keep_mesh_ref, scene=scene)
    fingerprint = scene_fingerprint()
    args_map = _rejection_args(keep_ref, cutter_ref)
    assert set(args_map) == set(protected_immediate.ACTIONS)
    rejected = 0
    for op, args in args_map.items():
        missing = dict(args)
        missing.pop("persistence")
        bad_values = [
            missing,
            dict(args, persistence="keep_live"),
            dict(args, owner="model"),
            dict(args, extra_field=1),
        ]
        for bad in bad_values:
            failed = protected_immediate.execute(op, bad, ctx, scene=scene)
            expect_failure(failed, op, "invalid_params")
            assert scene_fingerprint() == fingerprint
            rejected += 1
    specific = [
        (cut.BOOLEAN_CUT, dict(args_map[cut.BOOLEAN_CUT], consume_cutter=True)),
        (cut.BOOLEAN_CUT, dict(args_map[cut.BOOLEAN_CUT], target=cutter_ref, cutter=cutter_ref)),
        (cut.HOLE_CUT, dict(args_map[cut.HOLE_CUT], holes_mm=[])),
        (cut.SLOTS_CUT, dict(args_map[cut.SLOTS_CUT], slots_mm=[])),
        (finish.BEVEL_BAKE, dict(args_map[finish.BEVEL_BAKE], width_mm=0)),
        (finish.ARRAY_CREATE, dict(args_map[finish.ARRAY_CREATE], count=0)),
        (primitives.CYLINDER_CREATE, {"p0": [0, 0, 0], "p1": [0, 0, 1], "radius": 1, "persistence": "bake"}),
        (finish.SHADE_FLAT, dict(args_map[finish.SHADE_FLAT], angle_deg=30)),
    ]
    for op, bad in specific:
        failed = protected_immediate.execute(op, bad, ctx, scene=scene)
        expect_failure(failed, op, "invalid_params")
        assert scene_fingerprint() == fingerprint
        rejected += 1

    bad_contexts = [
        ("caller_identity_required", None),
        ("caller_identity_required", {**ctx, "caller": {"id": " ", "role": "main"}}),
        ("caller_identity_required", {**ctx, "caller": {"id": AGENT, "role": "admin"}}),
        ("session_required", {**ctx, "session": {}}),
        ("session_not_ready", write_context(active=False)),
        ("scope_forbidden", write_context(authorized=False)),
        ("scope_forbidden", write_context(scope={"id": SESSION, "kind": "resources", "resources": []})),
        ("scope_forbidden", write_context(scope={"id": "other", "kind": "exclusive"})),
        ("scope_forbidden", {**ctx, "scope": None}),
        ("scope_forbidden", {**ctx, "checkpoint": {"id": "cp", "verified": True}}),
        ("scope_forbidden", {**ctx, "authorization": "granted"}),
    ]
    for code, bad_ctx in bad_contexts:
        failed = protected_immediate.execute(
            finish.BEVEL_BAKE, args_map[finish.BEVEL_BAKE], bad_ctx, scene=scene
        )
        expect_failure(failed, finish.BEVEL_BAKE, code)
        assert scene_fingerprint() == fingerprint
        rejected += 1
    for op in ("modeling_box_create", "modeling_join_world_space", "modeling_not_an_op"):
        failed = protected_immediate.execute(op, {}, ctx, scene=scene)
        expect_failure(failed, op, "unsupported")
        assert scene_fingerprint() == fingerprint
        rejected += 1

    stale_ref = keep_ref
    advanced = protected_immediate.execute(
        finish.SHADE_FLAT, {"target": keep_ref, "persistence": "bake"}, ctx, scene=scene
    )
    expect_success(advanced, finish.SHADE_FLAT)
    stale_failed = protected_immediate.execute(
        finish.BEVEL_BAKE, {"target": stale_ref, "width_mm": 10, "persistence": "bake"}, ctx, scene=scene
    )
    expect_failure(stale_failed, finish.BEVEL_BAKE, "modeling_revision_conflict")
    expect_missing(keep_mesh_ref, scene)
    assert resources.resolve(advanced["shading"]["mesh"], scene=scene).ref == advanced["shading"]["mesh"]
    missing_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    missing_failed = protected_immediate.execute(
        finish.SHADE_FLAT, {"target": missing_ref, "persistence": "bake"}, ctx, scene=scene
    )
    expect_failure(missing_failed, finish.SHADE_FLAT, "modeling_resource_missing")
    assert keep_digest != checkpoint.resource_digest(advanced["affected"][0], scene=scene)
    assert keep_mesh_digest
    return {"rejected": rejected, "stale": True, "missing": True}


def test_protected_compensation_and_unknown_state():
    reset()
    ctx = write_context()
    scene = bpy.context.scene
    keep_ref, keep_mesh_ref = make_box("Keep", 1000, 1000, 1000, (500, 500, 500), ctx)
    keep_digest = checkpoint.resource_digest(keep_ref, scene=scene)
    keep_mesh_digest = checkpoint.resource_digest(keep_mesh_ref, scene=scene)
    fingerprint = scene_fingerprint()
    original_cylinder = protected_immediate.primitives.handle_cylinder

    def tampered_cylinder(args, context=None, *, scene=None):
        result = original_cylinder(args, context, scene=scene)
        if isinstance(result, dict) and result.get("ok") is True:
            result["observations"][0]["data"]["counts"]["vertices"] = 7
        return result

    protected_immediate.primitives.handle_cylinder = tampered_cylinder
    try:
        tampered = protected_immediate.execute(
            primitives.CYLINDER_CREATE,
            {"p0_mm": [0, 0, 0], "p1_mm": [0, 0, 100], "radius_mm": 10, "name": "TamperCyl", "persistence": "bake"},
            ctx,
            scene=scene,
        )
    finally:
        protected_immediate.primitives.handle_cylinder = original_cylinder
    expect_failure(tampered, primitives.CYLINDER_CREATE, "modeling_recovery_required", recovery="compensated")
    assert scene_fingerprint() == fingerprint
    assert bpy.data.objects.get("TamperCyl") is None and bpy.data.meshes.get("TamperCyl") is None
    assert resources.resolve(keep_ref, scene=scene).ref == keep_ref

    with failing_observe(resources.ModelingError("unsupported", "injected observation failure")):
        failed_create = protected_immediate.execute(
            primitives.CYLINDER_CREATE,
            {"p0_mm": [0, 0, 0], "p1_mm": [0, 0, 100], "radius_mm": 10, "name": "FailCyl", "persistence": "bake"},
            ctx,
            scene=scene,
        )
    expect_failure(failed_create, primitives.CYLINDER_CREATE, "unsupported", recovery="compensated")
    assert scene_fingerprint() == fingerprint
    assert bpy.data.objects.get("FailCyl") is None

    bevel_target, bevel_mesh = make_box("BevelTarget", 1000, 1000, 1000, (500, 500, 500), ctx)
    bevel_digest = checkpoint.resource_digest(bevel_target, scene=scene)
    bevel_mesh_digest = checkpoint.resource_digest(bevel_mesh, scene=scene)
    bevel_fingerprint = scene_fingerprint()
    original_bevel = protected_immediate.finish.handle_bevel

    def tampered_bevel(args, context=None, *, scene=None):
        result = original_bevel(args, context, scene=scene)
        if isinstance(result, dict) and result.get("ok") is True:
            result["observations"][0]["data"]["counts"]["vertices"] = 7
        return result

    protected_immediate.finish.handle_bevel = tampered_bevel
    try:
        failed_bevel = protected_immediate.execute(
            finish.BEVEL_BAKE,
            {"target": bevel_target, "width_mm": 125, "segments": 2, "angle_deg": 40, "persistence": "bake"},
            ctx,
            scene=scene,
        )
    finally:
        protected_immediate.finish.handle_bevel = original_bevel
    expect_failure(failed_bevel, finish.BEVEL_BAKE, "modeling_recovery_required", recovery="compensated")
    assert resources.resolve(bevel_target, scene=scene).ref == bevel_target
    assert resources.resolve(bevel_mesh, scene=scene).ref == bevel_mesh
    assert checkpoint.resource_digest(bevel_target, scene=scene) == bevel_digest
    assert checkpoint.resource_digest(bevel_mesh, scene=scene) == bevel_mesh_digest
    assert len(scene.objects) == len(bevel_fingerprint["objects"]) and len(bpy.data.meshes) == len(bevel_fingerprint["meshes"])

    with failing_observe(resources.ModelingError("unsupported", "injected observation failure")):
        failed_bevel_observe = protected_immediate.execute(
            finish.BEVEL_BAKE,
            {"target": bevel_target, "width_mm": 125, "segments": 2, "angle_deg": 40, "persistence": "bake"},
            ctx,
            scene=scene,
        )
    expect_failure(failed_bevel_observe, finish.BEVEL_BAKE, "unsupported", recovery="compensated")
    assert resources.resolve(bevel_target, scene=scene).ref == bevel_target
    assert resources.resolve(bevel_mesh, scene=scene).ref == bevel_mesh
    assert checkpoint.resource_digest(bevel_target, scene=scene) == bevel_digest

    source_ref, source_mesh_ref = make_box("CopySource", 1000, 1000, 1000, (500, 500, 500), ctx)
    source_digest = checkpoint.resource_digest(source_ref, scene=scene)
    copy_fingerprint = scene_fingerprint()
    original_mirror = protected_immediate.finish.handle_mirror

    def tampered_mirror(args, context=None, *, scene=None):
        result = original_mirror(args, context, scene=scene)
        if isinstance(result, dict) and result.get("ok") is True:
            result["affected"] = [dict(args["target"])]
        return result

    protected_immediate.finish.handle_mirror = tampered_mirror
    try:
        failed_copy = protected_immediate.execute(
            finish.MIRROR_CREATE,
            {"target": source_ref, "axis": "X", "name": "BadMirror", "persistence": "bake"},
            ctx,
            scene=scene,
        )
    finally:
        protected_immediate.finish.handle_mirror = original_mirror
    expect_failure(failed_copy, finish.MIRROR_CREATE, "modeling_recovery_required", recovery="compensated")
    assert scene_fingerprint() == copy_fingerprint
    assert bpy.data.objects.get("BadMirror") is None and bpy.data.meshes.get("BadMirror") is None
    assert resources.resolve(source_ref, scene=scene).ref == source_ref
    assert checkpoint.resource_digest(source_ref, scene=scene) == source_digest

    fingerprint_before_unknown = scene_fingerprint()

    def raising_cylinder(args, context=None, *, scene=None):
        original_cylinder(args, context, scene=scene)
        raise RuntimeError("handler crashed after write")

    protected_immediate.primitives.handle_cylinder = raising_cylinder
    try:
        unknown = protected_immediate.execute(
            primitives.CYLINDER_CREATE,
            {"p0_mm": [0, 0, 0], "p1_mm": [0, 0, 100], "radius_mm": 10, "name": "UnknownCyl", "persistence": "bake"},
            ctx,
            scene=scene,
        )
    finally:
        protected_immediate.primitives.handle_cylinder = original_cylinder
    expect_failure(
        unknown,
        primitives.CYLINDER_CREATE,
        "modeling_recovery_required",
        recovery="needs_recovery",
        scene_changed="unknown",
    )
    assert bpy.data.objects.get("UnknownCyl") is not None
    assert scene_fingerprint() != fingerprint_before_unknown

    original_submit = protected_immediate.guarded_write.submit_coordinated

    def lose_reply(*args):
        original_submit(*args)
        raise RuntimeError("reply lost after write")

    protected_immediate.guarded_write.submit_coordinated = lose_reply
    try:
        lost = protected_immediate.execute(
            primitives.CYLINDER_CREATE,
            {"p0_mm": [0, 0, 0], "p1_mm": [0, 0, 100], "radius_mm": 10, "name": "LostCyl", "persistence": "bake"},
            ctx,
            scene=scene,
        )
    finally:
        protected_immediate.guarded_write.submit_coordinated = original_submit
    expect_failure(
        lost,
        primitives.CYLINDER_CREATE,
        "modeling_recovery_required",
        recovery="needs_recovery",
        scene_changed="unknown",
    )
    assert bpy.data.objects.get("LostCyl") is not None
    assert keep_digest and keep_mesh_digest
    return {"compensated": True, "unknown_kept": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = [
        ("protected_primitive_creations", test_protected_primitive_creations),
        ("separate_finish", test_separate_finish_preserves_completed_primitives),
        ("cylinder_shading", test_cylinder_and_frustum_shading),
        ("valid_sections", test_ordered_and_distinct_sections),
        ("invalid_sections", test_section_rejections_before_write),
        ("protected_cut_operations", test_protected_cut_operations),
        ("protected_finish_operations", test_protected_finish_operations),
        ("protected_independent_copies", test_protected_independent_copies),
        ("protected_rejections", test_protected_rejections_and_authorization),
        ("protected_compensation", test_protected_compensation_and_unknown_state),
    ]
    summary = {}
    for name, run in cases:
        summary[name] = run()
        print("MIGRATED_GEOMETRY_CASE " + name + " ok", flush=True)
    print("MIGRATED_GEOMETRY " + json.dumps(summary, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
