# -*- coding: utf-8 -*-
"""Real Blender 4.2 roundtrip fixture for the 26 migrated P actions.

Every action is executed through dispatch.bound_call + dispatch.execute with
real kernel resources. Inputs and receipts are written under the isolated
temp/test-artifacts directory for Node to re-verify with the built TS parser.
"""

import json
import math
import os
import re
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.actions import create_primitive, dispatch  # noqa: E402

SESSION = "wf28-migration-roundtrip-session"
AGENT = "wf28-migration-roundtrip-agent"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
CUBE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4),
    (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
]
REPAIR_TRACE = ["merge_doubles", "dissolve_degenerate", "delete_loose", "recalc_normals"]


def clone(value):
    return json.loads(json.dumps(value))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()
    revisions._FENCE_STATES.clear()


def write_context(role="main", authorized=True, active=True, scope=None):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }


def read_context(role="main"):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": True, "authorized": True},
    }


def run_dispatch(op, input_value, context):
    with dispatch.bound_call(context):
        return dispatch.execute(op, input_value)


def dispatch_write(op, input_value, context=None):
    result = run_dispatch(op, input_value, write_context() if context is None else context)
    assert result["ok"] is True and result["committed"] is True, (op, result)
    return result


def make_box(name, length_mm, width_mm, height_mm, center_mm=(0.0, 0.0, 0.0)):
    result = create_primitive.execute_write(
        "modeling_box_create",
        {
            "length_mm": length_mm, "width_mm": width_mm, "height_mm": height_mm,
            "x_mm": center_mm[0], "y_mm": center_mm[1], "z_mm": center_mm[2],
            "name": name, "persistence": "bake",
        },
        write_context(),
        scene=bpy.context.scene,
    )
    assert result["ok"] is True, result
    object_ref, mesh_ref = result["affected"]
    return object_ref, mesh_ref


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def adopt(ob, mesh, scene):
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    object_ref = resources.adopt(ob, "object", scene=scene)
    return object_ref, mesh_ref


def make_cube(prefix, scene, faces=None, location=None):
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES if faces is None else faces)
    mesh.update()
    ob = link_object(prefix, mesh)
    if location is not None:
        ob.location = location
    object_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, object_ref, mesh_ref


def make_inverted(prefix, scene):
    faces = [tuple(reversed(face)) for face in CUBE_FACES]
    return make_cube(prefix, scene, faces=faces)


def make_broken(prefix, scene):
    bm = bmesh.new()
    raw = [
        (-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (0.5, 0.5, -0.5), (-0.5, 0.5, -0.5),
        (-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (0.5, 0.5, 0.5), (-0.5, 0.5, 0.5),
    ]
    verts = [bm.verts.new(co) for co in raw]
    for face in [(0, 1, 2, 3), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
        bm.faces.new([verts[index] for index in face])
    bm.verts.new((-0.5, -0.5, -0.5))
    bm.verts.new((5.0, 5.0, 5.0))
    a = bm.verts.new((2.0, 0.0, 0.0))
    b = bm.verts.new((2.0, 0.0, 0.0))
    c = bm.verts.new((3.0, 0.5, 0.0))
    bm.faces.new((a, b, c))
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    ob = link_object(prefix, mesh)
    object_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, object_ref, mesh_ref


def make_ico(prefix, scene, subdivisions=3):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=1.0)
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    ob = link_object(prefix, mesh)
    object_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, object_ref, mesh_ref


def mesh_topology(mesh):
    return [len(mesh.vertices), len(mesh.edges), len(mesh.polygons)]


def triangles(mesh):
    return sum(max(0, len(polygon.vertices) - 2) for polygon in mesh.polygons)


def signed_volume(ob):
    bm = bmesh.new()
    try:
        bm.from_mesh(ob.data)
        bm.transform(ob.matrix_world)
        assert all(edge.is_manifold for edge in bm.edges), "expected closed mesh"
        return round(bm.calc_volume(signed=True), 6)
    finally:
        bm.free()


def mesh_health(ob):
    bm = bmesh.new()
    try:
        bm.from_mesh(ob.data)
        return {
            "nonmanifold": sum(1 for edge in bm.edges if len(edge.link_faces) != 2),
            "degenerate": sum(1 for face in bm.faces if face.calc_area() < 1e-12),
            "faces": len(bm.faces),
        }
    finally:
        bm.free()


def scene_fingerprint():
    scene = bpy.context.scene
    return {
        "objects": sorted(ob.as_pointer() for ob in bpy.data.objects),
        "scene_objects": sorted(ob.as_pointer() for ob in scene.objects),
        "meshes": sorted(mesh.as_pointer() for mesh in bpy.data.meshes),
        "index": scene.get(resources.INDEX_NAMESPACE),
        "vertices": sorted((mesh.as_pointer(), len(mesh.vertices)) for mesh in bpy.data.meshes),
    }


def expect_resolve_error(ref, code):
    try:
        resources.resolve(ref, scene=bpy.context.scene)
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code)
        return
    raise AssertionError("expected " + code)


def ref_shape(ref):
    assert set(ref) == {"id", "kind", "revision", "generation"}, ref
    assert isinstance(ref["id"], str) and UUID_RE.match(ref["id"]), ref
    assert ref["kind"] in ("object", "mesh", "material", "modifier", "node_tree", "scene_setting"), ref
    assert isinstance(ref["revision"], int) and not isinstance(ref["revision"], bool) and ref["revision"] >= 1, ref
    assert isinstance(ref["generation"], int) and not isinstance(ref["generation"], bool) and ref["generation"] >= 0, ref


def expect_success(result, op, *, persistence=None, read=False):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True, (op, result)
    assert result["complete"] is True, (op, result)
    assert result["failure"] is None, (op, result.get("failure"))
    assert result["committed"] is (not read), (op, result.get("committed"))
    for ref in result["targets"] + result["affected"]:
        ref_shape(ref)
    if read:
        assert result["persistence"] is None, (op, result.get("persistence"))
        assert result["affected"] == [] and result["observations"] == [] and result["artifacts"] == []
        assert result["targets"], (op, result)
        return result
    assert result["affected"], (op, result)
    assert result["persistence"] == persistence, (op, persistence, result.get("persistence"))
    observations = result["observations"]
    assert observations, (op, result)
    for obs in observations:
        assert obs["view"] == "evaluated" and obs["coverage"] == "complete", (op, obs)
        assert obs["target"] in result["affected"], (op, obs["target"], result["affected"])
        assert obs["revisions"][obs["target"]["id"]] == obs["target"]["revision"], (op, obs["revisions"])
        assert isinstance(obs["digest"], str) and len(obs["digest"]) == 64, (op, obs["digest"])
        assert "counts" in obs["data"], (op, obs["data"])
    assert len(result["artifacts"]) == len(observations), (op, result["artifacts"])
    for artifact, obs in zip(result["artifacts"], observations):
        expected = {"id": "obs-" + obs["target"]["id"], "kind": "observation", "reference": obs["digest"]}
        assert artifact == expected, (op, artifact, expected)
    return result


def record_success(category, op, input_value, context, result, checks):
    return {
        "kind": "success",
        "category": category,
        "op": op,
        "input": clone(input_value),
        "context": clone(context),
        "result": result,
        "checks": checks,
    }

BEVEL_PARAMS = {"width_mm": 50.0, "segments": 2, "angle_deg": 30.0}


def add_effect(obj_ref, effect, parameters, persistence="keep_live"):
    result = dispatch_write(
        "modeling_effect_add",
        {"target": obj_ref, "effect": effect, "parameters": parameters, "persistence": persistence},
    )
    return result["affected"][0], result["modifier"]


def case_effect_add():
    reset()
    scene = bpy.context.scene
    box_ref, _ = make_box("EffectAdd", 1000, 1000, 1000, (500, 500, 500))
    base_digest = observe.observe(box_ref, "base", scene=scene)["digest"]
    ctx = write_context()
    value = {"target": box_ref, "effect": "bevel", "parameters": dict(BEVEL_PARAMS), "persistence": "keep_live"}
    result = run_dispatch("modeling_effect_add", value, ctx)
    expect_success(result, "modeling_effect_add", persistence="keep_live")
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert [mod.type for mod in ob.modifiers] == ["BEVEL"], [mod.type for mod in ob.modifiers]
    assert result["modifier"]["kind"] == "modifier" and result["modifier"]["revision"] == 1
    assert result["observations"][0]["digest"] != base_digest
    checks = {"modifiers": ["BEVEL"], "affected_revision": result["affected"][0]["revision"]}
    return record_success("effect", "modeling_effect_add", value, ctx, result, checks)


def case_effect_list():
    reset()
    scene = bpy.context.scene
    box_ref, _ = make_box("EffectList", 1000, 1000, 1000, (500, 500, 500))
    obj_ref, mod_ref = add_effect(box_ref, "bevel", dict(BEVEL_PARAMS))
    ctx = read_context()
    value = {"target": obj_ref}
    before = scene_fingerprint()
    result = run_dispatch("modeling_effect_list", value, ctx)
    after = scene_fingerprint()
    expect_success(result, "modeling_effect_list", read=True)
    assert before == after, "read action changed the scene"
    assert result["targets"] == [obj_ref]
    assert result["count"] == 1 and len(result["stack"]) == 1
    entry = result["stack"][0]
    assert entry["modifier"] == mod_ref and entry["effect"] == "bevel" and entry["enabled"] is True
    return record_success("effect", "modeling_effect_list", value, ctx, result, {"stack": 1, "read_only": True})


def case_effect_set():
    reset()
    scene = bpy.context.scene
    box_ref, _ = make_box("EffectSet", 1000, 1000, 1000, (500, 500, 500))
    obj_ref, mod_ref = add_effect(box_ref, "bevel", dict(BEVEL_PARAMS))
    ctx = write_context()
    value = {
        "target": obj_ref, "modifier": mod_ref,
        "parameters": {"width_mm": 80.0, "segments": 2, "angle_deg": 30.0},
    }
    result = run_dispatch("modeling_effect_set", value, ctx)
    expect_success(result, "modeling_effect_set", persistence=None)
    assert len(result["affected"]) == 2
    assert result["affected"][0]["revision"] == obj_ref["revision"] + 1
    assert result["affected"][1]["revision"] == mod_ref["revision"] + 1
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert abs(float(ob.modifiers[0].width) - 0.08) < 1e-6
    assert result["effect"] == "bevel"
    return record_success("effect", "modeling_effect_set", value, ctx, result, {"width_m": 0.08})


def case_effect_move():
    reset()
    scene = bpy.context.scene
    box_ref, _ = make_box("EffectMove", 1000, 1000, 1000, (500, 500, 500))
    obj_ref, _ = add_effect(box_ref, "bevel", dict(BEVEL_PARAMS))
    obj_ref, solid_ref = add_effect(obj_ref, "solidify", {"thickness_mm": 100.0})
    ctx = write_context()
    value = {"target": obj_ref, "modifier": solid_ref, "index": 0}
    result = run_dispatch("modeling_effect_move", value, ctx)
    expect_success(result, "modeling_effect_move", persistence=None)
    assert len(result["affected"]) == 2
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert [mod.type for mod in ob.modifiers] == ["SOLIDIFY", "BEVEL"], [mod.type for mod in ob.modifiers]
    assert result["order"] == ["Solidify", "Bevel"], result["order"]
    return record_success("effect", "modeling_effect_move", value, ctx, result, {"order": result["order"]})


def case_effect_enable():
    reset()
    scene = bpy.context.scene
    box_ref, _ = make_box("EffectEnable", 1000, 1000, 1000, (500, 500, 500))
    obj_ref, mod_ref = add_effect(box_ref, "bevel", dict(BEVEL_PARAMS))
    ctx = write_context()
    value = {"target": obj_ref, "modifier": mod_ref, "enabled": False}
    result = run_dispatch("modeling_effect_enable", value, ctx)
    expect_success(result, "modeling_effect_enable", persistence=None)
    assert len(result["affected"]) == 2
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert ob.modifiers[0].show_viewport is False
    assert result["observations"][0]["data"]["counts"]["vertices"] == 8
    return record_success("effect", "modeling_effect_enable", value, ctx, result, {"enabled": False})


def case_effect_remove():
    reset()
    scene = bpy.context.scene
    box_ref, _ = make_box("EffectRemove", 1000, 1000, 1000, (500, 500, 500))
    obj_ref, mod_ref = add_effect(box_ref, "bevel", dict(BEVEL_PARAMS))
    ctx = write_context()
    value = {"target": obj_ref, "modifier": mod_ref}
    result = run_dispatch("modeling_effect_remove", value, ctx)
    expect_success(result, "modeling_effect_remove", persistence=None)
    assert len(result["affected"]) == 2
    assert result["removed_modifier"] == mod_ref and result["modifier"] is None
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert len(ob.modifiers) == 0
    expect_resolve_error(mod_ref, "modeling_resource_missing")
    return record_success("effect", "modeling_effect_remove", value, ctx, result, {"removed": True})


def case_effect_bake():
    reset()
    scene = bpy.context.scene
    box_ref, _ = make_box("EffectBake", 1000, 1000, 1000, (500, 500, 500))
    obj_ref, mod_ref = add_effect(box_ref, "bevel", dict(BEVEL_PARAMS))
    ctx = write_context()
    value = {"target": obj_ref, "modifier": mod_ref, "persistence": "bake"}
    result = run_dispatch("modeling_effect_bake", value, ctx)
    expect_success(result, "modeling_effect_bake", persistence="bake")
    assert len(result["affected"]) == 2 and result["affected"][1] == mod_ref
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert len(ob.modifiers) == 0 and triangles(ob.data) > 12
    assert result["baked_modifier"] == mod_ref
    return record_success("effect", "modeling_effect_bake", value, ctx, result, {"triangles": triangles(ob.data)})


def case_cylinder_create():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    value = {
        "p0_mm": [0, 0, 0], "p1_mm": [0, 0, 2000], "radius_mm": 250,
        "radius2_mm": 125, "segments": 16, "name": "Cone", "persistence": "bake",
    }
    result = run_dispatch("modeling_cylinder_create", value, ctx)
    expect_success(result, "modeling_cylinder_create", persistence="bake")
    assert result["targets"] == [] and [r["kind"] for r in result["affected"]] == ["object", "mesh"]
    assert result["created"]["kind"] == "cylinder" and result["created"]["object"] == result["affected"][0]
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert mesh_topology(ob.data) == [32, 48, 18], mesh_topology(ob.data)
    volume = signed_volume(ob)
    assert volume > 0.2, volume
    return record_success("immediate", "modeling_cylinder_create", value, ctx, result, {"topology": [32, 48, 18], "volume": volume})


def case_prism_create():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    value = {
        "profile_mm": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]],
        "axis": "Z", "a0_mm": 0, "a1_mm": 2000, "name": "Prism", "persistence": "bake",
    }
    result = run_dispatch("modeling_prism_create", value, ctx)
    expect_success(result, "modeling_prism_create", persistence="bake")
    assert result["created"]["kind"] == "prism" and result["targets"] == []
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert mesh_topology(ob.data) == [8, 12, 6], mesh_topology(ob.data)
    volume = signed_volume(ob)
    assert volume == 2.0, volume
    return record_success("immediate", "modeling_prism_create", value, ctx, result, {"topology": [8, 12, 6], "volume": volume})


def case_loft_create():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    rings = [
        [[-500, -500, 0], [500, -500, 0], [500, 500, 0], [-500, 500, 0]],
        [[-500, -500, 1000], [500, -500, 1000], [500, 500, 1000], [-500, 500, 1000]],
        [[-250, -250, 2000], [250, -250, 2000], [250, 250, 2000], [-250, 250, 2000]],
    ]
    value = {"rings_mm": rings, "name": "Loft", "persistence": "bake"}
    result = run_dispatch("modeling_loft_create", value, ctx)
    expect_success(result, "modeling_loft_create", persistence="bake")
    assert result["created"]["kind"] == "loft"
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert mesh_topology(ob.data) == [12, 20, 10], mesh_topology(ob.data)
    assert triangles(ob.data) == 20 and mesh_health(ob)["nonmanifold"] == 0
    volume = signed_volume(ob)
    assert volume > 0.5, volume
    return record_success("immediate", "modeling_loft_create", value, ctx, result, {"topology": [12, 20, 10], "volume": volume})


def case_stack_create():
    reset()
    scene = bpy.context.scene
    ctx = write_context()
    sections = [
        {"at": 0, "points": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]},
        {"at": 2000, "points": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]},
    ]
    value = {"sections_mm": sections, "axis": "X", "name": "Stack", "persistence": "bake"}
    result = run_dispatch("modeling_stack_create", value, ctx)
    expect_success(result, "modeling_stack_create", persistence="bake")
    assert result["created"]["kind"] == "stack"
    ob = resources.resolve(result["affected"][0], scene=scene).block
    assert mesh_topology(ob.data) == [8, 12, 6], mesh_topology(ob.data)
    volume = signed_volume(ob)
    assert volume == 2.0, volume
    return record_success("immediate", "modeling_stack_create", value, ctx, result, {"topology": [8, 12, 6], "volume": volume})


def case_boolean_cut():
    reset()
    scene = bpy.context.scene
    target_ref, target_mesh = make_box("Target", 2000, 2000, 2000, (1000, 1000, 1000))
    cutter_ref, _ = make_box("Cutter", 2000, 4000, 4000, (2000, 1000, 1000))
    ctx = write_context()
    value = {"target": target_ref, "cutter": cutter_ref, "operation": "difference", "solver": "exact", "persistence": "bake"}
    result = run_dispatch("modeling_boolean_cut", value, ctx)
    expect_success(result, "modeling_boolean_cut", persistence="bake")
    assert result["targets"] == [target_ref, cutter_ref] and len(result["affected"]) == 1
    assert result["boolean"]["cutter_consumed"] is False
    new_ob = resources.resolve(result["affected"][0], scene=scene).block
    volume = signed_volume(new_ob)
    assert volume == 4.0, volume
    assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    expect_resolve_error(target_mesh, "modeling_resource_missing")
    expect_resolve_error(target_ref, "modeling_revision_conflict")
    return record_success("immediate", "modeling_boolean_cut", value, ctx, result, {"volume": volume})


def case_hole_cut():
    reset()
    scene = bpy.context.scene
    target_ref, target_mesh = make_box("Plate", 2000, 2000, 2000, (1000, 1000, 1000))
    ctx = write_context()
    value = {
        "target": target_ref,
        "holes_mm": [{"center": [1000, 1000, 1000], "axis": "Z", "r": 250, "length": 4000}],
        "persistence": "bake",
    }
    result = run_dispatch("modeling_hole_cut", value, ctx)
    expect_success(result, "modeling_hole_cut", persistence="bake")
    assert result["targets"] == [target_ref] and result["affected"][0]["revision"] == target_ref["revision"] + 1
    assert result["hole_cut"]["holes"] == 1 and result["hole_cut"]["cutter_consumed"] is True
    new_ob = resources.resolve(result["affected"][0], scene=scene).block
    health = mesh_health(new_ob)
    assert health["nonmanifold"] == 0 and health["degenerate"] == 0 and health["faces"] > 6, health
    volume = signed_volume(new_ob)
    hole = 2.0 * 12.0 * (0.25 ** 2) * math.sin(2.0 * math.pi / 24.0)
    assert abs(volume - (8.0 - hole)) < 0.005, (volume, 8.0 - hole)
    expect_resolve_error(target_mesh, "modeling_resource_missing")
    expect_resolve_error(target_ref, "modeling_revision_conflict")
    return record_success("immediate", "modeling_hole_cut", value, ctx, result, {"volume": volume, "faces": health["faces"]})


def case_slots_cut():
    reset()
    scene = bpy.context.scene
    target_ref, _ = make_box("Slotted", 2000, 2000, 2000, (1000, 1000, 1000))
    ctx = write_context()
    value = {"target": target_ref, "slots_mm": [[[500, 1500], [500, 1500], [0, 2000]]], "persistence": "bake"}
    result = run_dispatch("modeling_slots_cut", value, ctx)
    expect_success(result, "modeling_slots_cut", persistence="bake")
    assert result["targets"] == [target_ref] and result["slots_cut"]["slots"] == 1
    new_ob = resources.resolve(result["affected"][0], scene=scene).block
    assert mesh_health(new_ob)["nonmanifold"] == 0
    volume = signed_volume(new_ob)
    assert abs(volume - 6.0) < 1e-5, volume
    return record_success("immediate", "modeling_slots_cut", value, ctx, result, {"volume": volume})


def case_bevel_bake():
    reset()
    scene = bpy.context.scene
    target_ref, target_mesh = make_box("BevelBase", 1000, 1000, 1000, (500, 500, 500))
    ctx = write_context()
    value = {"target": target_ref, "width_mm": 125, "segments": 2, "angle_deg": 40, "persistence": "bake"}
    result = run_dispatch("modeling_bevel_bake", value, ctx)
    expect_success(result, "modeling_bevel_bake", persistence="bake")
    assert result["targets"] == [target_ref] and result["affected"][0]["revision"] == target_ref["revision"] + 1
    new_ob = resources.resolve(result["affected"][0], scene=scene).block
    assert mesh_topology(new_ob.data) == [56, 108, 54], mesh_topology(new_ob.data)
    assert [mod.type for mod in new_ob.modifiers] == []
    assert result["bevel"]["width_mm"] == 125.0 and result["bevel"]["segments"] == 2
    expect_resolve_error(target_mesh, "modeling_resource_missing")
    expect_resolve_error(target_ref, "modeling_revision_conflict")
    return record_success("immediate", "modeling_bevel_bake", value, ctx, result, {"topology": [56, 108, 54]})


def case_shade_auto():
    reset()
    scene = bpy.context.scene
    target_ref, target_mesh = make_box("ShadeBase", 1000, 1000, 1000, (500, 500, 500))
    ctx = write_context()
    value = {"target": target_ref, "angle_deg": 35, "persistence": "bake"}
    result = run_dispatch("modeling_shade_auto", value, ctx)
    expect_success(result, "modeling_shade_auto", persistence="bake")
    assert result["affected"][0]["revision"] == target_ref["revision"] + 1
    new_ob = resources.resolve(result["affected"][0], scene=scene).block
    smooth = sum(1 for polygon in new_ob.data.polygons if polygon.use_smooth)
    sharp = sum(1 for edge in new_ob.data.edges if edge.use_edge_sharp)
    assert smooth == 6 and sharp == 12, (smooth, sharp)
    assert result["shading"]["mode"] == "auto" and result["shading"]["angle_deg"] == 35.0
    expect_resolve_error(target_mesh, "modeling_resource_missing")
    expect_resolve_error(target_ref, "modeling_revision_conflict")
    return record_success("immediate", "modeling_shade_auto", value, ctx, result, {"smooth": smooth, "sharp": sharp})


def case_shade_flat():
    reset()
    scene = bpy.context.scene
    target_ref, _ = make_box("ShadeFlatBase", 1000, 1000, 1000, (500, 500, 500))
    ctx = write_context()
    value = {"target": target_ref, "persistence": "bake"}
    result = run_dispatch("modeling_shade_flat", value, ctx)
    expect_success(result, "modeling_shade_flat", persistence="bake")
    new_ob = resources.resolve(result["affected"][0], scene=scene).block
    assert sum(1 for polygon in new_ob.data.polygons if polygon.use_smooth) == 0
    assert result["shading"]["mode"] == "flat" and result["shading"]["angle_deg"] is None
    assert mesh_topology(new_ob.data) == [8, 12, 6] and signed_volume(new_ob) == 1.0
    return record_success("immediate", "modeling_shade_flat", value, ctx, result, {"mode": "flat"})


def case_normals_recalc():
    reset()
    scene = bpy.context.scene
    inverted_ob, _, target_ref, target_mesh = make_inverted("InvertedBase", scene)
    assert signed_volume(inverted_ob) == -1.0
    ctx = write_context()
    value = {"target": target_ref, "persistence": "bake"}
    result = run_dispatch("modeling_normals_recalc", value, ctx)
    expect_success(result, "modeling_normals_recalc", persistence="bake")
    new_ob = resources.resolve(result["affected"][0], scene=scene).block
    volume = signed_volume(new_ob)
    assert volume == 1.0 and mesh_topology(new_ob.data) == [8, 12, 6]
    assert result["normals"]["recalculated"] is True
    expect_resolve_error(target_mesh, "modeling_resource_missing")
    expect_resolve_error(target_ref, "modeling_revision_conflict")
    return record_success("immediate", "modeling_normals_recalc", value, ctx, result, {"volume": volume})


def case_mirror_create():
    reset()
    scene = bpy.context.scene
    source_ref, source_mesh = make_box("Source", 1000, 1000, 1000, (1500, 500, 500))
    ctx = write_context()
    value = {"target": source_ref, "axis": "X", "name": "MirrorCopy", "persistence": "bake"}
    result = run_dispatch("modeling_mirror_create", value, ctx)
    expect_success(result, "modeling_mirror_create", persistence="bake")
    assert result["targets"] == [source_ref] and len(result["affected"]) == 1
    copy_ref = result["affected"][0]
    assert copy_ref["id"] != source_ref["id"] and (copy_ref["revision"], copy_ref["generation"]) == (1, 0)
    mirror = result["mirror"]
    assert mirror["axis"] == "X" and mirror["source"] == source_ref and mirror["object"] == copy_ref
    assert mirror["mesh"]["kind"] == "mesh" and mirror["name"] == "MirrorCopy"
    copy_ob = resources.resolve(copy_ref, scene=scene).block
    assert min(vertex.co.x for vertex in copy_ob.data.vertices) < 0
    assert resources.resolve(source_ref, scene=scene).ref == source_ref
    assert resources.resolve(source_mesh, scene=scene).ref == source_mesh
    assert len(scene.objects) == 2
    return record_success("immediate", "modeling_mirror_create", value, ctx, result, {"copies": 1, "world_mirrored": True})


def case_array_create():
    reset()
    scene = bpy.context.scene
    source_ref, source_mesh = make_box("Source", 1000, 1000, 1000, (1500, 500, 500))
    ctx = write_context()
    value = {"target": source_ref, "count": 3, "offset_mm": [3000, 0, 0], "name": "Row", "persistence": "bake"}
    result = run_dispatch("modeling_array_create", value, ctx)
    expect_success(result, "modeling_array_create", persistence="bake")
    assert result["targets"] == [source_ref] and len(result["affected"]) == 2
    array = result["array"]
    assert array["count"] == 3 and array["offset"] == [3.0, 0.0, 0.0] and array["source"] == source_ref
    created = array["created"]
    assert len(created) == 2 and [item["name"] for item in created] == ["Row_01", "Row_02"]
    assert [item["object"] for item in created] == result["affected"]
    assert all(item["mesh"]["kind"] == "mesh" and item["mesh"]["revision"] == 1 for item in created)
    assert resources.resolve(source_ref, scene=scene).ref == source_ref
    assert resources.resolve(source_mesh, scene=scene).ref == source_mesh
    assert len(scene.objects) == 3
    return record_success("immediate", "modeling_array_create", value, ctx, result, {"copies": 2, "objects": 3})


def case_join_world_space():
    reset()
    scene = bpy.context.scene
    _, _, base_ref, _ = make_cube("JoinBase", scene)
    _, _, other_ref, _ = make_cube("JoinOther", scene, location=(2.0, 0.0, 0.0))
    ctx = write_context()
    value = {"targets": [base_ref, other_ref], "persistence": "bake", "consume_sources": True}
    result = run_dispatch("modeling_join_world_space", value, ctx)
    expect_success(result, "modeling_join_world_space", persistence="bake")
    assert result["targets"] == [base_ref, other_ref]
    base, consumed = result["affected"]
    assert base["id"] == base_ref["id"] and base["revision"] == base_ref["revision"] + 1
    assert consumed == other_ref
    joined = result["joined"]
    assert joined["world_space"] is True and joined["base"] == base and joined["consumed"] == [other_ref]
    assert joined["mesh"]["kind"] == "mesh" and joined["mesh"]["revision"] == 1
    assert len(scene.objects) == 1
    ob = resources.resolve(base, scene=scene).block
    assert len(ob.data.vertices) == 16 and len(ob.data.polygons) == 12
    expect_resolve_error(other_ref, "modeling_resource_missing")
    return record_success("join", "modeling_join_world_space", value, ctx, result, {"objects": 1, "vertices": 16})


def case_mesh_repair():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_broken("Broken", scene)
    ctx = write_context()
    value = {"target": obj_ref, "actions": list(REPAIR_TRACE), "persistence": "bake"}
    result = run_dispatch("modeling_mesh_repair", value, ctx)
    expect_success(result, "modeling_mesh_repair", persistence="bake")
    assert result["mesh"]["ref"]["id"] == mesh_ref["id"] and result["mesh"]["ref"]["revision"] == 2
    assert result["result"]["improved"] is True and result["result"]["residual"] is False
    assert triangles(mesh) == 10 and len(ob.modifiers) == 0
    expect_resolve_error(mesh_ref, "modeling_revision_conflict")
    checks = {"triangles": triangles(mesh), "object_revision": result["affected"][1]["revision"]}
    return record_success("mesh", "modeling_mesh_repair", value, ctx, result, checks)


def case_mesh_decimate():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("Dense", scene)
    assert triangles(mesh) == 320
    ctx = write_context()
    value = {"target": obj_ref, "ratio": 0.25, "persistence": "bake"}
    result = run_dispatch("modeling_mesh_decimate", value, ctx)
    expect_success(result, "modeling_mesh_decimate", persistence="bake")
    assert result["mesh"]["ref"]["id"] == mesh_ref["id"] and result["mesh"]["ref"]["revision"] == 2
    assert 0 < triangles(mesh) <= 100 and len(ob.modifiers) == 0
    assert result["observations"][0]["data"]["counts"]["triangles"] == triangles(mesh)
    expect_resolve_error(mesh_ref, "modeling_revision_conflict")
    checks = {"triangles_before": 320, "triangles": triangles(mesh), "object_revision": result["affected"][1]["revision"]}
    return record_success("mesh", "modeling_mesh_decimate", value, ctx, result, checks)


def case_sculpt_remesh():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, _ = make_cube("Remesh", scene)
    ctx = write_context()
    value = {"target": obj_ref, "max_cells": 8000, "persistence": "bake"}
    result = run_dispatch("modeling_sculpt_remesh", value, ctx)
    expect_success(result, "modeling_sculpt_remesh", persistence="bake")
    assert result["sculpt"]["topology_replaced"] is True and result["sculpt"]["topology_preserved"] is False
    assert result["sculpt"]["auto"] is True and result["sculpt"]["voxel_size"] > 0
    assert len(mesh.vertices) > 8 and len(ob.modifiers) == 0
    assert result["affected"][0]["kind"] == "object" and result["affected"][0]["revision"] == obj_ref["revision"] + 1
    checks = {"vertices": len(mesh.vertices), "voxel_size": result["sculpt"]["voxel_size"]}
    return record_success("sculpt", "modeling_sculpt_remesh", value, ctx, result, checks)


def case_sculpt_multires():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_cube("Multires", scene)
    ctx = write_context()
    value = {"target": obj_ref, "levels": 2, "persistence": "keep_live"}
    result = run_dispatch("modeling_sculpt_multires", value, ctx)
    expect_success(result, "modeling_sculpt_multires", persistence="keep_live")
    assert len(ob.modifiers) == 1 and ob.modifiers[0].type == "MULTIRES"
    assert int(ob.modifiers[0].levels) == 2 and int(ob.modifiers[0].sculpt_levels) == 2
    assert result["sculpt"]["live_modifier"] is True and result["sculpt"]["topology_replaced"] is False
    kinds = [ref["kind"] for ref in result["affected"]]
    assert "modifier" in kinds and result["affected"][0]["revision"] == obj_ref["revision"] + 1
    assert resources.resolve(mesh_ref, scene=scene).ref == mesh_ref
    return record_success("sculpt", "modeling_sculpt_multires", value, ctx, result, {"levels": 2, "kinds": kinds})


def case_sculpt_displace():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_cube("Displace", scene)
    ctx = write_context()
    value = {
        "target": obj_ref, "persistence": "bake",
        "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "strength": 0.8}],
    }
    result = run_dispatch("modeling_sculpt_displace", value, ctx)
    expect_success(result, "modeling_sculpt_displace", persistence="bake")
    assert result["sculpt"]["topology_preserved"] is True and result["sculpt"]["topology_replaced"] is False
    assert result["sculpt"]["max_delta"] > 0 and result["sculpt"]["changed_vertices"] >= 1
    assert len(mesh.vertices) == 8 and len(mesh.polygons) == 6
    affected = {ref["id"]: ref for ref in result["affected"]}
    assert affected[obj_ref["id"]]["revision"] == 2 and affected[mesh_ref["id"]]["revision"] == 2
    checks = {"max_delta": result["sculpt"]["max_delta"], "changed_vertices": result["sculpt"]["changed_vertices"]}
    return record_success("sculpt", "modeling_sculpt_displace", value, ctx, result, checks)


CASES = [
    ("effect", "modeling_effect_add", case_effect_add),
    ("effect", "modeling_effect_list", case_effect_list),
    ("effect", "modeling_effect_set", case_effect_set),
    ("effect", "modeling_effect_move", case_effect_move),
    ("effect", "modeling_effect_enable", case_effect_enable),
    ("effect", "modeling_effect_remove", case_effect_remove),
    ("effect", "modeling_effect_bake", case_effect_bake),
    ("immediate", "modeling_cylinder_create", case_cylinder_create),
    ("immediate", "modeling_prism_create", case_prism_create),
    ("immediate", "modeling_loft_create", case_loft_create),
    ("immediate", "modeling_stack_create", case_stack_create),
    ("immediate", "modeling_boolean_cut", case_boolean_cut),
    ("immediate", "modeling_hole_cut", case_hole_cut),
    ("immediate", "modeling_slots_cut", case_slots_cut),
    ("immediate", "modeling_bevel_bake", case_bevel_bake),
    ("immediate", "modeling_shade_auto", case_shade_auto),
    ("immediate", "modeling_shade_flat", case_shade_flat),
    ("immediate", "modeling_normals_recalc", case_normals_recalc),
    ("immediate", "modeling_mirror_create", case_mirror_create),
    ("immediate", "modeling_array_create", case_array_create),
    ("join", "modeling_join_world_space", case_join_world_space),
    ("mesh", "modeling_mesh_repair", case_mesh_repair),
    ("mesh", "modeling_mesh_decimate", case_mesh_decimate),
    ("sculpt", "modeling_sculpt_remesh", case_sculpt_remesh),
    ("sculpt", "modeling_sculpt_multires", case_sculpt_multires),
    ("sculpt", "modeling_sculpt_displace", case_sculpt_displace),
]


def no_binding_record(op, input_value, context):
    before = scene_fingerprint()
    result = dispatch.execute(op, clone(input_value))
    after = scene_fingerprint()
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False and result["failure"]["code"] == "caller_identity_required", (op, result)
    assert before == after, (op, "no-binding rejection changed the scene")
    return {
        "kind": "rejection", "op": op, "input": clone(input_value), "context": None,
        "binding": False, "expected_code": "caller_identity_required", "result": result,
        "scene_unchanged": True,
    }


def rejection_record(op, input_value, context, expected_code, *, binding=True):
    before = scene_fingerprint()
    if binding:
        with dispatch.bound_call(context):
            result = dispatch.execute(op, input_value)
    else:
        result = dispatch.execute(op, input_value)
    after = scene_fingerprint()
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False, (op, result)
    assert result["failure"]["code"] == expected_code, (op, expected_code, result["failure"])
    assert before == after, (op, "rejection changed the scene")
    return {
        "kind": "rejection", "op": op, "input": clone(input_value),
        "context": clone(context) if context is not None else None, "binding": binding,
        "expected_code": expected_code, "result": result, "scene_unchanged": True,
    }


def bad_contexts():
    base = write_context()
    return [
        ({**base, "session": {"id": SESSION, "active": False, "authorized": True}}, "session_not_ready"),
        ({**base, "session": {"id": SESSION, "active": True, "authorized": False}}, "scope_forbidden"),
        ({"caller": base["caller"], "scope": base["scope"]}, "session_required"),
        ({**base, "caller": {"id": AGENT, "role": "admin"}}, "caller_identity_required"),
        ({**base, "caller": {"id": " ", "role": "main"}}, "caller_identity_required"),
        ({**base, "scope": {"id": SESSION, "kind": "resources", "resources": []}}, "scope_forbidden"),
        ({**base, "scope": {"id": "other", "kind": "exclusive"}}, "scope_forbidden"),
        ({"caller": base["caller"], "session": base["session"]}, "scope_forbidden"),
    ]


def invalid_inputs(target_ref):
    valid = {"target": target_ref, "width_mm": 10, "persistence": "bake"}
    return [
        ({"target": target_ref, "width_mm": 10}, "invalid_params"),
        ({**valid, "persistence": "keep_live"}, "invalid_params"),
        ({**valid, "caller": "self"}, "invalid_params"),
        ({**valid, "scope": {"id": SESSION, "kind": "exclusive"}}, "invalid_params"),
        ({**valid, "code": "self-granted"}, "invalid_params"),
    ]


def context_rejection_records():
    reset()
    box_ref, _ = make_box("RejectBase", 1000, 1000, 1000, (500, 500, 500))
    records = []
    valid = {"target": box_ref, "width_mm": 10, "persistence": "bake"}
    for context, code in bad_contexts():
        records.append(rejection_record("modeling_bevel_bake", valid, context, code))
    read_ctx = {**read_context(), "scope": {"id": SESSION, "kind": "exclusive"}}
    records.append(rejection_record("modeling_effect_list", {"target": box_ref}, read_ctx, "scope_forbidden"))
    for value, code in invalid_inputs(box_ref):
        records.append(rejection_record("modeling_bevel_bake", value, write_context(), code))
    missing_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    missing = {"target": missing_ref, "width_mm": 10, "persistence": "bake"}
    records.append(rejection_record("modeling_bevel_bake", missing, write_context(), "modeling_resource_missing"))
    return records


def stale_and_unsupported_records():
    reset()
    box_ref, _ = make_box("StaleBase", 1000, 1000, 1000, (500, 500, 500))
    dispatch_write("modeling_shade_flat", {"target": box_ref, "persistence": "bake"})
    records = [
        rejection_record(
            "modeling_bevel_bake",
            {"target": box_ref, "width_mm": 10, "persistence": "bake"},
            write_context(), "modeling_revision_conflict",
        ),
        rejection_record("modeling_unknown_migrated", {}, write_context(), "unsupported"),
    ]
    return records


def artifact_dir():
    raw = os.environ.get("MIGRATION_ROUNDTRIP_DIR")
    base = (ROOT / "temp/test-artifacts/migration-roundtrip").resolve()
    out = Path(raw).resolve() if raw else base / ("blender-" + str(os.getpid()))
    if out != base and base not in out.parents:
        raise RuntimeError("artifact directory must stay under temp/test-artifacts/migration-roundtrip")
    out.mkdir(parents=True, exist_ok=True)
    return out


def write_records(out_dir, records):
    payload = {"version": 1, "records": records}
    (out_dir / "records.json").write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )


def guard_environment():
    if not __debug__ or not bpy.app.background or bpy.data.filepath:
        raise RuntimeError("requires a fresh Blender background process with assertions enabled")
    if bpy.app.version[:2] != (4, 2) or bpy.app.version_cycle != "release":
        raise RuntimeError("requires Blender 4.2 release, got " + bpy.app.version_string)


def main():
    guard_environment()
    out_dir = artifact_dir()
    records = []
    for category, op, run_case in CASES:
        reset()
        record = run_case()
        assert record["op"] == op and record["category"] == category, (op, record)
        records.append(record)
        records.append(no_binding_record(op, record["input"], record["context"]))
        write_records(out_dir, records)
    records.extend(context_rejection_records())
    records.extend(stale_and_unsupported_records())
    write_records(out_dir, records)
    summary = {"successes": len(CASES), "rejections": len(records) - len(CASES), "records": len(records)}
    print("MIGRATED_DISPATCH " + json.dumps(summary, sort_keys=True), flush=True)
    print("MIGRATED_DISPATCH_RECORDS " + str(out_dir / "records.json"), flush=True)


if __name__ == "__main__":
    main()
