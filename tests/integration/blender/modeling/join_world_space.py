# -*- coding: utf-8 -*-
"""Real Blender 4.2 regression for 8.4 world-space join and explicit rejections."""

import json
import math
import sys
from itertools import product
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.geometry import geo  # noqa: E402
from dsh_blender_runtime.modeling import recovery, resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as actions_dispatch  # noqa: E402
from dsh_blender_runtime.modeling.actions import protected_join  # noqa: E402
from dsh_blender_runtime.modeling.immediate import join as join_kernel  # noqa: E402

UNIT = (0.0, 1.0)
SESSION = "wf28-join-session"
AGENT = "wf28-join-agent"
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


def write_context(role="main", scope=None, authorized=True, active=True):
    context = {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }
    return context


def join_args(refs, **extra):
    args = {
        "targets": [dict(ref) for ref in refs],
        "persistence": "bake",
        "consume_sources": True,
    }
    args.update(extra)
    return args


def call_join(args, context=None):
    return protected_join.execute(join_kernel.JOIN_WORLD_SPACE, args, context)


def make_cube_data(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    return mesh


def managed_cube(prefix, material=None, owner=None):
    mesh = make_cube_data(prefix + "Mesh")
    if material is not None:
        mesh.materials.append(material)
    ob = bpy.data.objects.new(prefix, mesh)
    bpy.context.scene.collection.objects.link(ob)
    if owner is not None:
        ob["dsh.owner"] = owner
    mesh_ref = resources.adopt(mesh, "mesh")
    object_ref = resources.adopt(ob, "object")
    return ob, object_ref, mesh_ref


def r6(value):
    return round(float(value), 6)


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
        assert all(edge.is_manifold for edge in bm.edges), "expected a closed joined mesh"
        return r6(bm.calc_volume(signed=True))
    finally:
        bm.free()


def assert_identity_matrix(ob):
    matrix = ob.matrix_world
    for row in range(4):
        for column in range(4):
            expected = 1.0 if row == column else 0.0
            assert abs(matrix[row][column] - expected) < 1e-9, (row, column, list(matrix[row]))


def assert_success(result, persistence="bake"):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True, result
    assert result["committed"] is True, result
    assert result["complete"] is True, result
    assert result["failure"] is None, result["failure"]
    assert result["persistence"] == persistence, result["persistence"]
    assert result["op"] == join_kernel.JOIN_WORLD_SPACE
    assert result["targets"], result
    assert result["affected"], result
    assert result["observations"], result
    observation = result["observations"][0]
    for key in ("vertices", "edges", "faces", "material_indices", "normals"):
        assert key not in observation["data"], key
    assert "counts" in observation["data"]
    assert observation["view"] == "evaluated"
    assert result["artifacts"], result
    assert result["artifacts"][0]["kind"] == "observation"
    assert result["artifacts"][0]["reference"] == observation["digest"]
    return observation


def expect_failure(result, code):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["scene_changed"] is False, result["failure"]
    assert result["failure"]["recovery"] == "rejected_before_write", result["failure"]


def expect_recovery_failure(result, recovery_state, scene_changed):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["failure"]["recovery"] == recovery_state, result["failure"]
    assert result["failure"]["scene_changed"] == scene_changed, result["failure"]


def expect_missing(ref, scene):
    try:
        resources.resolve(ref, scene=scene)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing", error.code
        return True
    raise AssertionError("old reference unexpectedly resolved")


def expect_revision_conflict(ref, scene):
    try:
        resources.resolve(ref, scene=scene)
    except resources.ModelingError as error:
        assert error.code == "modeling_revision_conflict", error.code
        return True
    raise AssertionError("stale reference unexpectedly resolved")


def target_snapshot(ob):
    mesh = ob.data
    return {
        "name": ob.name,
        "mesh_name": mesh.name,
        "matrix": [list(row) for row in ob.matrix_world],
        "custom": dict(ob.items()),
        "mesh_custom": dict(mesh.items()),
        "vertices": [tuple(r6(c) for c in vertex.co) for vertex in mesh.vertices],
        "polygons": [tuple(polygon.vertices) for polygon in mesh.polygons],
        "materials": [material.name if material else None for material in mesh.materials],
        "modifiers": [(modifier.name, modifier.type) for modifier in ob.modifiers],
    }


def legacy_example_without_old_helper():
    reset()
    scene = bpy.context.scene
    mat_a = bpy.data.materials.new("MatA")
    mat_b = bpy.data.materials.new("MatB")
    ob_a, ref_a, mesh_a_ref = managed_cube("JoinA", mat_a, "owner-a")
    ob_b, ref_b, mesh_b_ref = managed_cube("JoinB", mat_b, "owner-b")
    ob_b.location.x = 3.0
    bpy.context.view_layer.update()
    old_a_mesh_name = ob_a.data.name
    old_b_mesh_name = ob_b.data.name
    assert rounded_points(world_points(ob_a)) == sorted(product(UNIT, UNIT, UNIT))
    assert rounded_points(world_points(ob_b)) == sorted(product((3.0, 4.0), UNIT, UNIT))
    original_join = geo.join

    def forbidden(*_args, **_kwargs):
        raise AssertionError("world-space kernel must not call legacy geometry.geo.join")

    geo.join = forbidden
    try:
        result = call_join(join_args([ref_a, ref_b]), write_context())
    finally:
        geo.join = original_join
    observation = assert_success(result)
    assert result["targets"] == [dict(ref_a), dict(ref_b)], result["targets"]
    base_ref = result["joined"]["base"]
    assert base_ref["id"] == ref_a["id"] and base_ref["revision"] == ref_a["revision"] + 1, base_ref
    assert base_ref["kind"] == "object"
    assert result["joined"]["consumed"] == [dict(ref_b)], result["joined"]["consumed"]
    assert result["joined"]["mesh"]["kind"] == "mesh" and result["joined"]["mesh"]["revision"] == 1
    assert result["joined"]["world_space"] is True
    assert result["affected"] == [dict(base_ref), dict(ref_b)], result["affected"]
    assert resources.resolve(base_ref, scene=scene).ref == base_ref
    expect_revision_conflict(ref_a, scene)
    expect_missing(ref_b, scene)
    expect_missing(mesh_a_ref, scene)
    expect_missing(mesh_b_ref, scene)
    assert list(scene.objects) == [ob_a], list(scene.objects)
    assert bpy.data.objects.get("JoinB") is None
    assert bpy.data.meshes.get(old_a_mesh_name) is None
    assert bpy.data.meshes.get(old_b_mesh_name) is None
    assert ob_a.data.name not in (old_a_mesh_name, old_b_mesh_name)
    assert_identity_matrix(ob_a)
    assert topology(ob_a) == [16, 24, 12], topology(ob_a)
    assert triangles(ob_a) == 24, triangles(ob_a)
    joined_points = rounded_points(world_points(ob_a))
    expected_points = sorted(product(UNIT, UNIT, UNIT)) + sorted(product((3.0, 4.0), UNIT, UNIT))
    assert joined_points == expected_points, (joined_points, expected_points)
    assert [r6(v) for v in sorted({p[0] for p in joined_points})] == [0.0, 1.0, 3.0, 4.0]
    assert ob_a["dsh.owner"] == "owner-a"
    assert result["joined"]["owner"] == "owner-a"
    assert result["joined"]["name"] == "JoinA"
    assert [material.name for material in ob_a.data.materials] == ["MatA", "MatB"]
    counts = [0, 0]
    for polygon in ob_a.data.polygons:
        center = sum((ob_a.matrix_world @ ob_a.data.vertices[i].co for i in polygon.vertices), Vector((0.0, 0.0, 0.0)))
        center = center / len(polygon.vertices)
        expected_index = 0 if center.x < 2.0 else 1
        assert polygon.material_index == expected_index, (polygon.index, list(center), polygon.material_index)
        counts[expected_index] += 1
    assert counts == [6, 6], counts
    assert signed_volume(ob_a) == 2.0
    sources = result["joined"]["sources"]
    assert [source["id"] for source in sources] == [ref_a["id"], ref_b["id"]]
    assert all(source["vertices"] == 8 and source["faces"] == 6 and source["triangles"] == 12 for source in sources)
    assert [source["materials"] for source in sources] == [["MatA"], ["MatB"]]
    plan = result["plan"]
    assert plan["validated"] is True and plan["verb"] == join_kernel.JOIN_WORLD_SPACE
    assert plan["exclusive_scope"] is True
    assert ref_a["id"] in plan["writes"]
    assert ref_b["id"] in plan["consumes"] and ref_b["id"] in plan["deletes"]
    assert mesh_a_ref["id"] in plan["deletes"] and mesh_b_ref["id"] in plan["deletes"]
    assert plan["intent"]["persistence"] == "bake"
    assert plan["intent"]["parameters"].get("consume_sources") is True
    assert result["intent"]["verb"] == join_kernel.JOIN_WORLD_SPACE
    assert result["intent"]["targets"] == [dict(ref_a), dict(ref_b)]
    assert observation["target"] == dict(base_ref)
    data = observation["data"]
    assert observation["coverage"] == "complete"
    assert data["space"] == "world" and data["empty"] is False
    assert data["counts"]["vertices"] == 16 and data["counts"]["triangles"] == 24
    assert data["counts"]["faces"] == 12 and data["counts"]["objects"] == 1
    assert data["bounds"]["min"] == [0.0, 0.0, 0.0] and data["bounds"]["max"] == [4.0, 1.0, 1.0]
    assert data["bounds"]["size"] == [4.0, 1.0, 1.0]
    assert result["artifacts"][0]["reference"] == observation["digest"]
    return {
        "world_x": [0.0, 1.0, 3.0, 4.0],
        "topology": topology(ob_a),
        "triangles": triangles(ob_a),
        "materials": [material.name for material in ob_a.data.materials],
        "material_faces": counts,
        "owner": ob_a["dsh.owner"],
        "signed_volume": signed_volume(ob_a),
        "legacy_helper_untouched": True,
    }


def matrix_regression():
    reset()
    scene = bpy.context.scene
    mat_a = bpy.data.materials.new("MatRotA")
    mat_b = bpy.data.materials.new("MatRotB")
    ob_a, ref_a, mesh_a_ref = managed_cube("RotA", mat_a, "owner-a")
    ob_b, ref_b, mesh_b_ref = managed_cube("RotB", mat_b, "owner-b")
    matrix_a = (
        Matrix.Translation((0.5, -2.0, 1.0))
        @ Matrix.Rotation(math.radians(37.0), 4, "Z")
        @ Matrix.Diagonal((2.0, 0.5, 1.5, 1.0))
    )
    matrix_b = (
        Matrix.Translation((3.0, 1.0, -0.5))
        @ Matrix.Rotation(math.radians(-53.0), 4, "X")
        @ Matrix.Diagonal((1.25, 0.8, 2.0, 1.0))
    )
    ob_a.matrix_world = matrix_a
    ob_b.matrix_world = matrix_b
    bpy.context.view_layer.update()
    expected_a = [matrix_a @ vertex.co for vertex in ob_a.data.vertices]
    expected_b = [matrix_b @ vertex.co for vertex in ob_b.data.vertices]
    expected_points = rounded_points(expected_a + expected_b)
    expected_centers = [
        (tuple(r6(c) for c in (matrix_a @ polygon.center)), 0) for polygon in ob_a.data.polygons
    ] + [
        (tuple(r6(c) for c in (matrix_b @ polygon.center)), 1) for polygon in ob_b.data.polygons
    ]
    result = call_join(
        join_args([ref_a, ref_b], name="MergedRotated"),
        write_context(role="sub"),
    )
    observation = assert_success(result)
    assert result["targets"] == [dict(ref_a), dict(ref_b)]
    base_ref = result["joined"]["base"]
    assert base_ref["id"] == ref_a["id"] and base_ref["revision"] == ref_a["revision"] + 1
    assert result["affected"] == [dict(base_ref), dict(ref_b)]
    expect_missing(ref_b, scene)
    expect_missing(mesh_b_ref, scene)
    expect_missing(mesh_a_ref, scene)
    assert list(scene.objects) == [ob_a], list(scene.objects)
    assert_identity_matrix(ob_a)
    assert ob_a.name == "MergedRotated" and result["joined"]["name"] == "MergedRotated"
    assert ob_a["dsh.owner"] == "owner-a" and result["joined"]["owner"] == "owner-a"
    assert topology(ob_a) == [16, 24, 12], topology(ob_a)
    assert triangles(ob_a) == 24, triangles(ob_a)
    joined_points = rounded_points(world_points(ob_a))
    assert joined_points == expected_points, (joined_points, expected_points)
    assert [material.name for material in ob_a.data.materials] == ["MatRotA", "MatRotB"]
    counts = [0, 0]
    for polygon in ob_a.data.polygons:
        center = tuple(r6(c) for c in (ob_a.matrix_world @ polygon.center))
        matches = [index for expected_center, index in expected_centers if expected_center == center]
        assert len(matches) == 1, (polygon.index, center, matches)
        assert polygon.material_index == matches[0], (polygon.index, polygon.material_index, matches[0])
        counts[matches[0]] += 1
    assert counts == [6, 6], counts
    volume = signed_volume(ob_a)
    assert abs(volume - 3.5) < 1e-5, volume
    bounds = observation["data"]["bounds"]
    for axis in range(3):
        values = [point[axis] for point in expected_a + expected_b]
        assert abs(bounds["min"][axis] - r6(min(values))) < 1e-6, (axis, bounds, min(values))
        assert abs(bounds["max"][axis] - r6(max(values))) < 1e-6, (axis, bounds, max(values))
    return {
        "world_points": len(joined_points),
        "topology": topology(ob_a),
        "triangles": triangles(ob_a),
        "materials": [material.name for material in ob_a.data.materials],
        "material_faces": counts,
        "signed_volume": volume,
        "owner": ob_a["dsh.owner"],
        "name": ob_a.name,
    }


def mirrored_source():
    reset()
    scene = bpy.context.scene
    mat_a = bpy.data.materials.new("MatMirrorA")
    mat_b = bpy.data.materials.new("MatMirrorB")
    ob_a, ref_a, _ = managed_cube("MirrorA", mat_a, "owner-a")
    ob_b, ref_b, _ = managed_cube("MirrorB", mat_b, "owner-b")
    matrix_b = Matrix.Translation((3.0, 0.0, 0.0)) @ Matrix.Diagonal((-1.0, 1.0, 1.0, 1.0))
    ob_b.matrix_world = matrix_b
    bpy.context.view_layer.update()
    expected_b = [matrix_b @ vertex.co for vertex in ob_b.data.vertices]
    expected_points = sorted(product(UNIT, UNIT, UNIT)) + rounded_points(expected_b)
    result = call_join(join_args([ref_a, ref_b]), write_context())
    assert_success(result)
    expect_missing(ref_b, scene)
    assert_identity_matrix(ob_a)
    assert rounded_points(world_points(ob_a)) == expected_points
    assert topology(ob_a) == [16, 24, 12]
    assert [material.name for material in ob_a.data.materials] == ["MatMirrorA", "MatMirrorB"]
    counts = [0, 0]
    for polygon in ob_a.data.polygons:
        center = polygon.center
        expected_index = 0 if center.x < 1.5 else 1
        assert polygon.material_index == expected_index, (polygon.index, list(center), polygon.material_index)
        counts[expected_index] += 1
    assert counts == [6, 6], counts
    volume = signed_volume(ob_a)
    assert volume == 2.0, volume
    return {
        "world_x": [r6(v) for v in sorted({p[0] for p in rounded_points(world_points(ob_a))})],
        "topology": topology(ob_a),
        "material_faces": counts,
        "signed_volume": volume,
    }


def legacy_geo_join_regression():
    reset()
    scene = bpy.context.scene
    mat_a = bpy.data.materials.new("LegacyMatA")
    mat_b = bpy.data.materials.new("LegacyMatB")
    ob_a, _, _ = managed_cube("LegacyA", mat_a, "legacy-owner")
    ob_b, _, mesh_b_ref = managed_cube("LegacyB", mat_b, "legacy-owner-b")
    shared = bpy.data.objects.new("LegacyShared", ob_b.data)
    scene.collection.objects.link(shared)
    matrix_a = (
        Matrix.Translation((0.5, -1.0, 2.0))
        @ Matrix.Rotation(math.radians(31.0), 4, "Z")
        @ Matrix.Diagonal((2.0, 0.5, 1.5, 1.0))
    )
    matrix_b = (
        Matrix.Translation((3.0, 1.0, -0.5))
        @ Matrix.Rotation(math.radians(-47.0), 4, "X")
        @ Matrix.Diagonal((-1.0, 1.25, 0.8, 1.0))
    )
    ob_a.matrix_world = matrix_a
    ob_b.matrix_world = matrix_b
    bpy.context.view_layer.update()
    expected_a = [matrix_a @ vertex.co for vertex in ob_a.data.vertices]
    expected_b = [matrix_b @ vertex.co for vertex in ob_b.data.vertices]
    expected_points = rounded_points(expected_a + expected_b)
    expected_centers = [
        (tuple(r6(c) for c in (matrix_a @ polygon.center)), 0) for polygon in ob_a.data.polygons
    ] + [
        (tuple(r6(c) for c in (matrix_b @ polygon.center)), 1) for polygon in ob_b.data.polygons
    ]
    shared_before = rounded_points(world_points(shared))
    shared_mesh_name = ob_b.data.name
    joined = geo.join([ob_a, ob_b], name="LegacyMerged")
    assert joined is ob_a
    assert ob_a.name == "LegacyMerged"
    assert_identity_matrix(ob_a)
    assert rounded_points(world_points(ob_a)) == expected_points
    assert topology(ob_a) == [16, 24, 12], topology(ob_a)
    assert triangles(ob_a) == 24, triangles(ob_a)
    assert [material.name for material in ob_a.data.materials] == ["LegacyMatA", "LegacyMatB"]
    counts = [0, 0]
    for polygon in ob_a.data.polygons:
        center = tuple(r6(c) for c in polygon.center)
        matches = [index for expected_center, index in expected_centers if expected_center == center]
        assert len(matches) == 1, (polygon.index, center, matches)
        assert polygon.material_index == matches[0], (polygon.index, polygon.material_index, matches[0])
        counts[matches[0]] += 1
    assert counts == [6, 6], counts
    assert bpy.data.objects.get("LegacyB") is None
    assert bpy.data.objects.get("LegacyShared") is shared
    assert bpy.data.meshes.get(shared_mesh_name) is not None, "shared mesh must not be deleted"
    assert rounded_points(world_points(shared)) == shared_before
    volume = signed_volume(ob_a)
    assert abs(volume - 2.5) < 1e-5, volume
    empty = bpy.data.objects.new("LegacyEmpty", None)
    scene.collection.objects.link(empty)
    snapshot = target_snapshot(ob_a)
    try:
        geo.join([ob_a, empty])
    except AssertionError:
        raise
    except Exception:
        pass
    else:
        raise AssertionError("geo.join must reject a non-mesh object")
    assert target_snapshot(ob_a) == snapshot
    assert empty.name in bpy.data.objects
    return {
        "world_x": [r6(v) for v in sorted({p[0] for p in rounded_points(world_points(ob_a))})],
        "topology": topology(ob_a),
        "material_faces": counts,
        "signed_volume": volume,
        "shared_preserved": True,
        "exception_safe": True,
    }


def recovery_compensation_and_marking():
    reset()
    scene = bpy.context.scene
    mat_a = bpy.data.materials.new("RecMatA")
    mat_b = bpy.data.materials.new("RecMatB")
    ob_a, ref_a, mesh_a_ref = managed_cube("RecA", mat_a, "owner-a")
    ob_b, ref_b, mesh_b_ref = managed_cube("RecB", mat_b, "owner-b")
    ob_b.location.x = 3.0
    bpy.context.view_layer.update()
    before = {"a": target_snapshot(ob_a), "b": target_snapshot(ob_b)}
    original_commit = join_kernel.revisions.commit_change

    def fail_commit(*_args, **_kwargs):
        raise RuntimeError("injected pre-destruction failure")

    join_kernel.revisions.commit_change = fail_commit
    try:
        compensated = call_join(join_args([ref_a, ref_b]), write_context())
    finally:
        join_kernel.revisions.commit_change = original_commit
    expect_recovery_failure(compensated, "compensated", False)
    assert compensated["failure"]["code"] == "modeling_recovery_required"
    assert {"a": target_snapshot(ob_a), "b": target_snapshot(ob_b)} == before
    assert resources.resolve(ref_a, scene=scene).ref == ref_a
    assert resources.resolve(ref_b, scene=scene).ref == ref_b
    assert resources.resolve(mesh_a_ref, scene=scene).ref == mesh_a_ref
    assert resources.resolve(mesh_b_ref, scene=scene).ref == mesh_b_ref
    assert resources.list_checkpoints(scene=scene) == []
    assert recovery.tainted_resources(scene=scene) == []
    assert len(bpy.data.meshes) == 2
    assert len(scene.objects) == 2

    original_observe = protected_join.observe.observe

    def fail_observe(*_args, **_kwargs):
        raise RuntimeError("injected post-destruction failure")

    protected_join.observe.observe = fail_observe
    try:
        marked = call_join(join_args([ref_a, ref_b]), write_context())
    finally:
        protected_join.observe.observe = original_observe
    expect_recovery_failure(marked, "needs_recovery", True)
    assert marked["failure"]["code"] == "modeling_recovery_required"
    tainted = set(recovery.tainted_resources(scene=scene))
    assert {ref_a["id"], ref_b["id"], mesh_a_ref["id"], mesh_b_ref["id"]}.issubset(tainted), tainted
    retry = call_join(join_args([ref_a, ref_b]), write_context())
    expect_failure(retry, "modeling_recovery_required")
    return {
        "compensated_restored": True,
        "needs_recovery_marked": True,
        "tainted_count": len(tainted),
    }


def rejections():
    reset()
    scene = bpy.context.scene
    mat_a = bpy.data.materials.new("RejectMatA")
    mat_b = bpy.data.materials.new("RejectMatB")
    ob_a, ref_a, mesh_a_ref = managed_cube("RejectA", mat_a, "owner-a")
    ob_b, ref_b, mesh_b_ref = managed_cube("RejectB", mat_b, "owner-b")
    ob_b.location.x = 3.0
    bpy.context.view_layer.update()
    before = {"a": target_snapshot(ob_a), "b": target_snapshot(ob_b)}
    checks = []

    def check(name, result, code):
        expect_failure(result, code)
        checks.append((name, code))

    ctx = write_context()
    valid = join_args([ref_a, ref_b])
    check("unknown_legacy_alias", protected_join.execute("modeling_join", valid, ctx), "unsupported")
    check("unknown_schema_key", call_join(join_args([ref_a, ref_b], apply_transform=False), ctx), "invalid_params")
    check("owner_forbidden", call_join(join_args([ref_a, ref_b], owner="owner-merged"), ctx), "invalid_params")
    check("no_legacy_transform_drop_option", call_join(join_args([ref_a, ref_b], preserve_world=False), ctx), "invalid_params")
    missing_consume = join_args([ref_a, ref_b])
    del missing_consume["consume_sources"]
    check("missing_consume_sources", call_join(missing_consume, ctx), "invalid_params")
    check("consume_sources_false", call_join(join_args([ref_a, ref_b], consume_sources=False), ctx), "invalid_params")
    check("consume_sources_non_bool", call_join(join_args([ref_a, ref_b], consume_sources="yes"), ctx), "invalid_params")
    missing_persistence = join_args([ref_a, ref_b])
    del missing_persistence["persistence"]
    check("missing_persistence", call_join(missing_persistence, ctx), "invalid_params")
    check("wrong_persistence", call_join(join_args([ref_a, ref_b], persistence="keep_live"), ctx), "invalid_params")
    check("blank_name", call_join(join_args([ref_a, ref_b], name="   "), ctx), "invalid_params")
    check("non_text_name", call_join(join_args([ref_a, ref_b], name=12), ctx), "invalid_params")
    check("duplicate_targets", call_join(join_args([ref_a, ref_a]), ctx), "invalid_params")
    check("empty_targets", call_join(join_args([]), ctx), "invalid_params")
    check("single_target", call_join(join_args([ref_a]), ctx), "invalid_params")
    check("mesh_ref_target", call_join(join_args([ref_a, mesh_b_ref]), ctx), "invalid_params")
    stale_a = dict(ref_a)
    stale_a["revision"] = ref_a["revision"] + 9
    check("stale_revision", call_join(join_args([stale_a, ref_b]), ctx), "modeling_revision_conflict")
    missing_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    check("missing_target", call_join(join_args([ref_a, missing_ref]), ctx), "modeling_resource_missing")
    check("missing_context", call_join(valid, None), "caller_identity_required")
    read_only = {
        "caller": {"id": AGENT, "role": "main"},
        "session": {"id": SESSION, "active": True, "authorized": True},
    }
    check("missing_scope", call_join(valid, read_only), "scope_forbidden")
    check("wrong_scope", call_join(valid, write_context(scope={"id": "other-session", "kind": "exclusive"})), "scope_forbidden")
    check(
        "resource_scope_not_exclusive",
        call_join(valid, write_context(scope={"id": SESSION, "kind": "resources", "resources": [ref_a["id"], ref_b["id"]]})),
        "scope_forbidden",
    )
    check("inactive_session", call_join(valid, write_context(active=False)), "session_not_ready")
    check("unauthorized_session", call_join(valid, write_context(authorized=False)), "scope_forbidden")
    empty_ob = bpy.data.objects.new("RejectEmpty", None)
    scene.collection.objects.link(empty_ob)
    empty_ref = resources.adopt(empty_ob, "object")
    check("non_mesh_target", call_join(join_args([ref_a, empty_ref]), ctx), "unsupported")
    modifier = ob_b.modifiers.new("Bevel", "BEVEL")
    try:
        check("modifier_target", call_join(valid, ctx), "unsupported")
    finally:
        ob_b.modifiers.remove(modifier)
    child = bpy.data.objects.new("RejectChild", None)
    scene.collection.objects.link(child)
    child.parent = ob_b
    try:
        check("child_target", call_join(valid, ctx), "scope_conflict")
    finally:
        bpy.data.objects.remove(child, do_unlink=True)
    shared_mesh = make_cube_data("RejectSharedMesh")
    shared_1 = bpy.data.objects.new("RejectShared1", shared_mesh)
    shared_2 = bpy.data.objects.new("RejectShared2", shared_mesh)
    scene.collection.objects.link(shared_1)
    scene.collection.objects.link(shared_2)
    resources.adopt(shared_mesh, "mesh")
    shared_ref_1 = resources.adopt(shared_1, "object")
    shared_ref_2 = resources.adopt(shared_2, "object")
    check("shared_mesh", call_join(join_args([shared_ref_1, shared_ref_2]), ctx), "scope_conflict")
    with actions_dispatch.bound_call(write_context()):
        old_name = actions_dispatch.execute("modeling_join", valid)
    check("public_old_name_rejected", old_name, "unsupported")
    original_begin = recovery.begin_scoped_transaction

    def fail_begin(*_args, **_kwargs):
        raise resources.ModelingError("scope_conflict", "injected checkpoint failure")

    recovery.begin_scoped_transaction = fail_begin
    try:
        check("checkpoint_unavailable", call_join(valid, ctx), "scope_conflict")
    finally:
        recovery.begin_scoped_transaction = original_begin
    after = {"a": target_snapshot(ob_a), "b": target_snapshot(ob_b)}
    assert after == before, (after, before)
    assert resources.resolve(ref_a, scene=scene).ref == ref_a
    assert resources.resolve(ref_b, scene=scene).ref == ref_b
    assert resources.resolve(mesh_a_ref, scene=scene).ref == mesh_a_ref
    assert resources.resolve(mesh_b_ref, scene=scene).ref == mesh_b_ref
    return {"rejected": len(checks), "codes": sorted({code for _, code in checks}), "scene_untouched": True}


def documentation_contract():
    migration = (ROOT / "docs/modeling/operator-migration.md").read_text(encoding="utf-8")
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    for token in (
        "8.4",
        "world-space join",
        "行为修正",
        "影响调用者",
        "迁移方式",
        "modeling_join_world_space",
        "protected_join.execute",
        "consume_sources",
        "owner",
        "geo.join",
        "legacy_join_discards_world_transform",
    ):
        assert token in migration, ("migration doc missing", token)
    for token in (
        "8.4",
        "world-space join",
        "breaking",
        "行为修正",
        "影响调用者",
        "迁移方式",
        "modeling_join_world_space",
        "protected_join.execute",
        "consume_sources",
    ):
        assert token in changelog, ("changelog missing", token)
    return {"migration_doc": True, "changelog": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    snapshot = {
        "legacy_example": legacy_example_without_old_helper(),
        "matrix_regression": matrix_regression(),
        "mirrored_source": mirrored_source(),
        "legacy_geo_join": legacy_geo_join_regression(),
        "recovery": recovery_compensation_and_marking(),
        "rejections": rejections(),
        "documentation": documentation_contract(),
    }
    print("JOIN_WORLD_SPACE " + json.dumps(snapshot, sort_keys=True, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
