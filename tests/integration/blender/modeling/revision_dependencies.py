"""Real Blender 4.2 semantics for committed revisions, dependency vectors and invalidation."""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, resources, revisions  # noqa: E402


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


def cube_mesh(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def live_bevel_revision():
    reset()
    mesh = cube_mesh("BevelMesh")
    ob = link_object("BevelObj", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    other_mesh = cube_mesh("OtherMesh")
    other = link_object("OtherObj", other_mesh)
    other_mesh_ref = resources.adopt(other_mesh, "mesh")
    other_ref = resources.adopt(other, "object")
    vector0 = dependencies.dependency_vector(obj_ref)
    assert vector0[obj_ref["id"]]["revision"] == 1
    assert vector0[mesh_ref["id"]]["revision"] == 1
    other_vector0 = dependencies.dependency_vector(other_ref)

    modifier = ob.modifiers.new("Bevel", "BEVEL")
    modifier.width = 0.01
    modifier.segments = 2
    modifier.limit_method = "ANGLE"
    modifier_ref = resources.adopt_modifier(ob, modifier)
    receipt_add = revisions.commit_change(obj_ref, ["modifiers"])
    assert receipt_add["advanced"] is True and receipt_add["target"]["revision"] == 2
    assert modifier_ref["id"] in receipt_add["dependencies"]
    assert receipt_add["dependencies"][obj_ref["id"]]["revision"] == 2
    obj_ref = receipt_add["target"]
    stale_add = dependencies.staleness(vector0, dependencies.dependency_vector(obj_ref))
    assert stale_add["stale"] is True
    assert obj_ref["id"] in stale_add["changed"] and modifier_ref["id"] in stale_add["added"]

    vector1 = dependencies.dependency_vector(obj_ref)
    modifier.width = 0.02
    receipt_tune = revisions.commit_change(modifier_ref, ["width"])
    assert receipt_tune["advanced"] is True and receipt_tune["target"]["revision"] == 2
    modifier_ref = receipt_tune["target"]
    assert receipt_tune["dependencies"][modifier_ref["id"]]["revision"] == 2
    stale_tune = dependencies.staleness(vector1, dependencies.dependency_vector(obj_ref))
    assert stale_tune["stale"] is True and modifier_ref["id"] in stale_tune["changed"]

    vector2 = dependencies.dependency_vector(obj_ref)
    modifier.name = "BevelRenamed"
    receipt_meta_mod = revisions.commit_change(modifier_ref, ["name"])
    assert receipt_meta_mod["advanced"] is False and receipt_meta_mod["ignored"] is True
    assert receipt_meta_mod["target"] == modifier_ref
    assert dependencies.staleness(vector2, dependencies.dependency_vector(obj_ref))["stale"] is False

    ob.name = "BevelObjRenamed"
    ob["display_note"] = "metadata only"
    receipt_meta_obj = revisions.commit_change(obj_ref, ["name", "custom_properties"])
    assert receipt_meta_obj["advanced"] is False and receipt_meta_obj["ignored"] is True
    assert receipt_meta_obj["target"] == obj_ref
    assert dependencies.staleness(vector2, dependencies.dependency_vector(obj_ref))["stale"] is False

    mesh_vector = dependencies.dependency_vector(mesh_ref)
    mesh.name = "BevelMeshRenamed"
    receipt_meta_mesh = revisions.commit_change(mesh_ref, ["name"])
    assert receipt_meta_mesh["advanced"] is False and receipt_meta_mesh["target"] == mesh_ref
    assert dependencies.staleness(mesh_vector, dependencies.dependency_vector(mesh_ref))["stale"] is False

    ob.location.x = 1.0
    receipt_move = revisions.commit_change(obj_ref, ["location"])
    assert receipt_move["advanced"] is True and receipt_move["target"]["revision"] == 3
    obj_ref = receipt_move["target"]
    stale_move = dependencies.staleness(vector2, dependencies.dependency_vector(obj_ref))
    assert stale_move["stale"] is True and obj_ref["id"] in stale_move["changed"]

    assert dependencies.staleness(other_vector0, dependencies.dependency_vector(other_ref))["stale"] is False
    assert resources.current_ref(other) == other_ref
    assert resources.current_ref(other_mesh) == other_mesh_ref
    return {
        "object_revision": obj_ref["revision"],
        "modifier_revision": modifier_ref["revision"],
        "metadata_ignored": True,
        "stale_after_bevel": True,
        "unrelated_unchanged": True,
    }


def shared_mesh():
    reset()
    mesh = cube_mesh("SharedMesh")
    obj_a = link_object("A", mesh)
    obj_b = link_object("B", mesh)
    other_mesh = cube_mesh("UnrelatedMesh")
    other = link_object("C", other_mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    a_ref = resources.adopt(obj_a, "object")
    b_ref = resources.adopt(obj_b, "object")
    other_ref = resources.adopt(other, "object")
    other_mesh_ref = resources.adopt(other_mesh, "mesh")
    vector_a = dependencies.dependency_vector(a_ref)
    vector_b = dependencies.dependency_vector(b_ref)
    other_vector = dependencies.dependency_vector(other_ref)
    assert vector_a[mesh_ref["id"]]["revision"] == 1
    assert vector_b[mesh_ref["id"]]["revision"] == 1
    dependents = {entry["id"] for entry in dependencies.dependents_of(mesh_ref)}
    assert {a_ref["id"], b_ref["id"]} <= dependents
    assert other_ref["id"] not in dependents

    mesh.vertices[0].co.x = 0.25
    receipt = revisions.commit_change(mesh_ref, ["vertices"])
    assert receipt["advanced"] is True and receipt["target"]["revision"] == 2
    assert receipt["dependencies"][mesh_ref["id"]]["revision"] == 2
    stale_a = dependencies.staleness(vector_a, dependencies.dependency_vector(a_ref))
    stale_b = dependencies.staleness(vector_b, dependencies.dependency_vector(b_ref))
    assert stale_a["stale"] is True and mesh_ref["id"] in stale_a["changed"]
    assert stale_b["stale"] is True and mesh_ref["id"] in stale_b["changed"]
    assert dependencies.staleness(other_vector, dependencies.dependency_vector(other_ref))["stale"] is False
    assert resources.current_ref(other) == other_ref
    assert resources.current_ref(other_mesh) == other_mesh_ref
    return {"shared_invalidated": 2, "unrelated_unchanged": True, "mesh_revision": 2}


def cutter_transform():
    reset()
    target_mesh = cube_mesh("TargetMesh")
    target = link_object("Target", target_mesh)
    cutter_mesh = cube_mesh("CutterMesh")
    cutter = link_object("Cutter", cutter_mesh)
    cutter.location = (0.5, 0.5, 0.5)
    other_mesh = cube_mesh("OtherMesh")
    other = link_object("Other", other_mesh)
    target_mesh_ref = resources.adopt(target_mesh, "mesh")
    target_ref = resources.adopt(target, "object")
    cutter_mesh_ref = resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    other_ref = resources.adopt(other, "object")
    other_mesh_ref = resources.adopt(other_mesh, "mesh")
    modifier = target.modifiers.new("Boolean", "BOOLEAN")
    modifier.operation = "DIFFERENCE"
    modifier.solver = "EXACT"
    modifier.object = cutter
    modifier_ref = resources.adopt_modifier(target, modifier)

    vector_t = dependencies.dependency_vector(target_ref)
    assert cutter_ref["id"] in vector_t and cutter_mesh_ref["id"] in vector_t
    assert modifier_ref["id"] in vector_t and target_mesh_ref["id"] in vector_t
    snapshot = dependencies.dependency_snapshot(target_ref)
    object_edges = [
        edge
        for edge in snapshot["edges"]
        if edge["relation"] == "modifier_reference" and edge["via"].get("property") == "object"
    ]
    assert any(edge["to"]["id"] == cutter_ref["id"] for edge in object_edges), snapshot["edges"]
    dependents = {entry["id"] for entry in dependencies.dependents_of(cutter_ref)}
    assert target_ref["id"] in dependents and modifier_ref["id"] in dependents
    other_vector = dependencies.dependency_vector(other_ref)

    cutter.location.x += 1.0
    receipt = revisions.commit_change(cutter_ref, ["location"])
    assert receipt["advanced"] is True and receipt["target"]["revision"] == 2
    stale = dependencies.staleness(vector_t, dependencies.dependency_vector(target_ref))
    assert stale["stale"] is True and cutter_ref["id"] in stale["changed"]
    assert dependencies.staleness(other_vector, dependencies.dependency_vector(other_ref))["stale"] is False

    vector_before_delete = dependencies.dependency_vector(target_ref)
    resources.delete(cutter_ref)
    vector_after_delete = dependencies.dependency_vector(target_ref)
    stale_delete = dependencies.staleness(vector_before_delete, vector_after_delete)
    assert stale_delete["stale"] is True
    assert cutter_ref["id"] in stale_delete["removed"] or cutter_ref["id"] in stale_delete["missing"]
    assert dependencies.staleness(other_vector, dependencies.dependency_vector(other_ref))["stale"] is False
    assert resources.current_ref(other) == other_ref
    assert resources.current_ref(other_mesh) == other_mesh_ref
    return {"cutter_edge": True, "cutter_revision": 2, "delete_queryable": True}


def node_group():
    reset()
    tree = bpy.data.node_groups.new("GNTree", "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    group_out = tree.nodes.new("NodeGroupOutput")
    cube = tree.nodes.new("GeometryNodeMeshCube")
    set_material = tree.nodes.new("GeometryNodeSetMaterial")
    object_info = tree.nodes.new("GeometryNodeObjectInfo")
    material = bpy.data.materials.new("GNMaterial")
    material.diffuse_color = (0.5, 0.5, 0.5, 1.0)
    reference_mesh = cube_mesh("RefMesh")
    reference_object = link_object("RefObj", reference_mesh)
    target_mesh = cube_mesh("GNMesh")
    target = link_object("GNObject", target_mesh)
    other_mesh = cube_mesh("OtherMesh")
    other = link_object("OtherObj", other_mesh)
    material_ref = resources.adopt(material, "material")
    reference_ref = resources.adopt(reference_object, "object")
    resources.adopt(reference_mesh, "mesh")
    tree_ref = resources.adopt(tree, "node_tree")
    target_mesh_ref = resources.adopt(target_mesh, "mesh")
    target_ref = resources.adopt(target, "object")
    other_ref = resources.adopt(other, "object")
    other_mesh_ref = resources.adopt(other_mesh, "mesh")
    set_material.inputs["Material"].default_value = material
    object_info.inputs["Object"].default_value = reference_object
    tree.links.new(cube.outputs["Mesh"], set_material.inputs["Geometry"])
    tree.links.new(set_material.outputs["Geometry"], group_out.inputs["Geometry"])
    modifier = target.modifiers.new("GeometryNodes", "NODES")
    modifier.node_group = tree
    modifier_ref = resources.adopt_modifier(target, modifier)

    vector_t = dependencies.dependency_vector(target_ref)
    for expected in (tree_ref, material_ref, reference_ref, modifier_ref, target_mesh_ref):
        assert expected["id"] in vector_t, (expected, sorted(vector_t))
    other_vector = dependencies.dependency_vector(other_ref)

    tree.nodes.new("NodeGroupInput")
    receipt_tree = revisions.commit_change(tree_ref, ["nodes"])
    assert receipt_tree["advanced"] is True and receipt_tree["target"]["revision"] == 2
    tree_ref = receipt_tree["target"]
    stale_tree = dependencies.staleness(vector_t, dependencies.dependency_vector(target_ref))
    assert stale_tree["stale"] is True and tree_ref["id"] in stale_tree["changed"]

    vector_after_tree = dependencies.dependency_vector(target_ref)
    material.diffuse_color = (1.0, 0.0, 0.0, 1.0)
    receipt_material = revisions.commit_change(material_ref, ["diffuse_color"])
    assert receipt_material["advanced"] is True and receipt_material["target"]["revision"] == 2
    material_ref = receipt_material["target"]
    stale_material = dependencies.staleness(vector_after_tree, dependencies.dependency_vector(target_ref))
    assert stale_material["stale"] is True and material_ref["id"] in stale_material["changed"]

    vector_after_material = dependencies.dependency_vector(target_ref)
    reference_object.location.x = 2.0
    receipt_ref = revisions.commit_change(reference_ref, ["location"])
    assert receipt_ref["advanced"] is True and receipt_ref["target"]["revision"] == 2
    reference_ref = receipt_ref["target"]
    stale_ref = dependencies.staleness(vector_after_material, dependencies.dependency_vector(target_ref))
    assert stale_ref["stale"] is True and reference_ref["id"] in stale_ref["changed"]

    vector_after_ref = dependencies.dependency_vector(target_ref)
    tree.name = "GNTreeRenamed"
    receipt_meta = revisions.commit_change(tree_ref, ["name"])
    assert receipt_meta["advanced"] is False and receipt_meta["target"] == tree_ref
    assert dependencies.staleness(vector_after_ref, dependencies.dependency_vector(target_ref))["stale"] is False

    assert dependencies.staleness(other_vector, dependencies.dependency_vector(other_ref))["stale"] is False
    assert resources.current_ref(other) == other_ref
    assert resources.current_ref(other_mesh) == other_mesh_ref
    return {
        "tree_revision": tree_ref["revision"],
        "material_revision": material_ref["revision"],
        "referenced_object_revision": reference_ref["revision"],
        "unrelated_unchanged": True,
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "live_bevel_revision": live_bevel_revision,
        "shared_mesh": shared_mesh,
        "cutter_transform": cutter_transform,
        "node_group": node_group,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("REVISION_DEPENDENCIES_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("REVISION_DEPENDENCIES " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
