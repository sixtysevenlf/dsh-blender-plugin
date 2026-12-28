"""Real Blender 4.2 semantics for stable resource identity, copies, tombstones and checkpoints."""

import json
import os
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import resources  # noqa: E402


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


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


def rename_save_reopen():
    reset()
    mesh = cube_mesh("BodyMesh")
    ob = link_object("Body", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    assert mesh_ref["revision"] == 1 and obj_ref["revision"] == 1
    ob["author"] = "artist"
    ob["note"] = "keep"
    mesh["source"] = "imported"
    ob.name = "BodyRenamed"
    mesh.name = "BodyMeshRenamed"
    ob["extra"] = "renamed"
    assert resources.current_ref(ob) == obj_ref
    assert resources.current_ref(mesh) == mesh_ref
    pointer_before = (ob.as_pointer(), mesh.as_pointer())
    assert resources.resolve(obj_ref).block.as_pointer() == pointer_before[0]
    assert resources.resolve(mesh_ref).block.as_pointer() == pointer_before[1]

    path = os.path.join(os.getcwd(), "resource_identity.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    reopened = bpy.data.objects["BodyRenamed"]
    reopened_mesh = bpy.data.meshes["BodyMeshRenamed"]
    resolved_obj = resources.resolve(obj_ref)
    resolved_mesh = resources.resolve(mesh_ref)
    assert resolved_obj.block.as_pointer() == reopened.as_pointer()
    assert resolved_mesh.block.as_pointer() == reopened_mesh.as_pointer()
    assert resolved_obj.ref == obj_ref and resolved_mesh.ref == mesh_ref
    assert reopened["author"] == "artist" and reopened["note"] == "keep"
    assert reopened_mesh["source"] == "imported"
    pointer_after = (reopened.as_pointer(), reopened_mesh.as_pointer())
    assert pointer_before != pointer_after, "expected reopen to allocate new pointers"
    assert bpy.context.scene.get(resources.INDEX_NAMESPACE), "scene index not persisted"
    reconcile = resources.reconcile()
    assert reconcile["tombstoned"] == 0 and reconcile["reassigned"] == 0
    return {"pointer_changed": True, "revision": obj_ref["revision"], "index_persisted": True}


def copy_fresh_identity():
    reset()
    mesh = cube_mesh("SourceMesh")
    ob = link_object("Source", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")

    raw_copy = mesh.copy()
    assert raw_copy.get(resources.NAMESPACE) == mesh.get(resources.NAMESPACE)
    copy_ref = resources.adopt(raw_copy, "mesh")
    assert copy_ref["id"] != mesh_ref["id"]
    assert copy_ref["revision"] == 1 and copy_ref["generation"] == 0
    assert resources.resolve(mesh_ref).block.as_pointer() == mesh.as_pointer()
    assert resources.resolve(copy_ref).block.as_pointer() == raw_copy.as_pointer()

    raw_copy2 = mesh.copy()
    summary = resources.reconcile()
    assert summary["reassigned"] >= 1, summary
    copy2_ref = resources.current_ref(raw_copy2, "mesh")
    assert copy2_ref["id"] not in {mesh_ref["id"], copy_ref["id"]}
    assert resources.resolve(copy2_ref).block.as_pointer() == raw_copy2.as_pointer()
    assert resources.resolve(mesh_ref).block.as_pointer() == mesh.as_pointer()

    duplicated, dup_ref = resources.duplicate(mesh, "mesh", new_name="DuplicatedMesh")
    assert duplicated.name == "DuplicatedMesh"
    assert dup_ref["id"] not in {mesh_ref["id"], copy_ref["id"], copy2_ref["id"]}
    assert resources.resolve(dup_ref).block.as_pointer() == duplicated.as_pointer()

    copied_ob = ob.copy()
    bpy.context.scene.collection.objects.link(copied_ob)
    copied_ref = resources.adopt(copied_ob, "object")
    assert copied_ref["id"] != obj_ref["id"]
    assert resources.resolve(copied_ref).block.as_pointer() == copied_ob.as_pointer()
    assert resources.resolve(obj_ref).block.as_pointer() == ob.as_pointer()
    return {"mesh_ids": 4, "object_ids": 2}


def delete_no_misbind():
    reset()
    mesh = cube_mesh("VictimMesh")
    ob = link_object("Victim", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    deleted = resources.delete(obj_ref)
    assert deleted["id"] == obj_ref["id"]
    assert "Victim" not in bpy.data.objects
    expect_error("modeling_resource_missing", lambda: resources.resolve(obj_ref))

    mesh2 = cube_mesh("VictimMesh2")
    ob2 = link_object("Victim", mesh2)
    assert ob2.name == "Victim"
    adopt_mesh2 = resources.adopt(mesh2, "mesh")
    obj2_ref = resources.adopt(ob2, "object")
    assert adopt_mesh2["id"] != mesh_ref["id"]
    assert obj2_ref["id"] != obj_ref["id"]
    expect_error("modeling_resource_missing", lambda: resources.resolve(obj_ref))
    assert resources.resolve(obj2_ref).block.as_pointer() == ob2.as_pointer()
    # Deleting the object must not silently tombstone the shared data resource.
    assert resources.resolve(mesh_ref).block.as_pointer() == mesh.as_pointer()
    resources.delete(mesh_ref)
    expect_error("modeling_resource_missing", lambda: resources.resolve(mesh_ref))
    return {"old_ref_invalid": True, "new_id_distinct": True}


def membership_unlink():
    reset()
    mesh = cube_mesh("LooseMesh")
    ob = link_object("Loose", mesh)
    ref = resources.adopt(ob, "object")
    scene = bpy.context.scene
    scene.collection.objects.unlink(ob)
    expect_error("modeling_resource_missing", lambda: resources.resolve(ref))
    summary = resources.reconcile()
    assert summary["tombstoned"] >= 1, summary
    expect_error("modeling_resource_missing", lambda: resources.resolve(ref))
    scene.collection.objects.link(ob)
    new_ref = resources.adopt(ob, "object")
    assert new_ref["id"] != ref["id"], "tombstoned id must not be revived"
    assert resources.resolve(new_ref).block.as_pointer() == ob.as_pointer()
    return {"membership_invalidated": True}


def checkpoint_rebind():
    reset()
    mesh = cube_mesh("CheckpointMesh")
    ref = resources.adopt(mesh, "mesh")
    original = sorted(tuple(round(c, 6) for c in vertex.co) for vertex in mesh.vertices)
    checkpoint = resources.create_checkpoint(ref)
    assert checkpoint["kind"] == "mesh" and checkpoint["source"] == ref
    listed = resources.list_checkpoints()
    assert len(listed) == 1 and listed[0]["checkpoint_id"] == checkpoint["checkpoint_id"]
    checkpoint_blocks = [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]
    assert len(checkpoint_blocks) == 1
    checkpoint_block = checkpoint_blocks[0]
    assert checkpoint_block.get(resources.NAMESPACE) is None
    assert checkpoint_block not in list(bpy.context.scene.objects)
    assert resources.decode_record(checkpoint_block.get(resources.NAMESPACE)) is None
    index = resources.IdentityIndex.from_json(bpy.context.scene.get(resources.INDEX_NAMESPACE))
    assert checkpoint["checkpoint_id"] not in index.live_ids()
    assert index.checkpoint(checkpoint["checkpoint_id"])["source_id"] == ref["id"]

    mesh.clear_geometry()
    mesh.from_pydata([(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)], [], [(0, 1, 2)])
    mesh.update()
    assert len(mesh.vertices) == 3 and len(mesh.polygons) == 1
    assert resources.resolve(ref).block.as_pointer() == mesh.as_pointer()

    restored = resources.restore_checkpoint(checkpoint["checkpoint_id"])
    new_ref = restored["ref"]
    assert new_ref["id"] == ref["id"]
    assert new_ref["generation"] == ref["generation"] + 1
    assert new_ref["revision"] == ref["revision"] + 1
    assert sorted(tuple(round(c, 6) for c in vertex.co) for vertex in mesh.vertices) == original
    assert len(mesh.polygons) == 6
    expect_error("modeling_revision_conflict", lambda: resources.resolve(ref))
    assert resources.resolve(new_ref).block.as_pointer() == mesh.as_pointer()
    assert resources.list_checkpoints() == []
    assert mesh.get(resources.CHECKPOINT_NAMESPACE) is None
    assert len([block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]) == 0
    return {"generation": new_ref["generation"], "revision": new_ref["revision"], "checkpoints_left": 0}


def modifier_identity():
    reset()
    mesh = cube_mesh("ModifierMesh")
    ob = link_object("ModifierObject", mesh)
    obj_ref = resources.adopt(ob, "object")
    mesh_ref = resources.adopt(mesh, "mesh")
    bevel = ob.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.02
    bevel.segments = 2
    mirror = ob.modifiers.new("Mirror", "MIRROR")
    bevel_ref = resources.adopt_modifier(ob, bevel)
    mirror_ref = resources.adopt_modifier(ob, mirror)
    assert bevel_ref["kind"] == "modifier" and mirror_ref["kind"] == "modifier"
    assert bevel_ref["id"] != mirror_ref["id"]
    resolved_bevel = resources.resolve(bevel_ref)
    assert resolved_bevel.block.persistent_uid == bevel.persistent_uid
    assert resolved_bevel.owner.as_pointer() == ob.as_pointer()

    bevel.name = "BevelRenamed"
    with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob]):
        bpy.ops.object.modifier_move_up(modifier=mirror.name)
    assert [modifier.name for modifier in ob.modifiers] == [mirror.name, bevel.name]
    assert resources.resolve(bevel_ref).block.type == "BEVEL"
    assert resources.resolve(mirror_ref).block.type == "MIRROR"

    path = os.path.join(os.getcwd(), "resource_identity_modifiers.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    reopened = bpy.data.objects["ModifierObject"]
    resolved_obj = resources.resolve(obj_ref)
    assert resolved_obj.block.as_pointer() == reopened.as_pointer()
    resolved_bevel = resources.resolve(bevel_ref)
    resolved_mirror = resources.resolve(mirror_ref)
    assert resolved_bevel.block.name == "BevelRenamed" and resolved_bevel.block.type == "BEVEL"
    assert resolved_mirror.block.type == "MIRROR"
    assert resolved_bevel.ref == bevel_ref and resolved_mirror.ref == mirror_ref

    reopened.modifiers.remove(resolved_bevel.block)
    expect_error("modeling_resource_missing", lambda: resources.resolve(bevel_ref))
    summary = resources.reconcile()
    assert summary["tombstoned"] >= 1, summary
    expect_error("modeling_resource_missing", lambda: resources.resolve(bevel_ref))
    assert resources.resolve(mirror_ref).block.type == "MIRROR"
    assert resources.resolve(obj_ref).block.as_pointer() == reopened.as_pointer()
    assert resources.resolve(mesh_ref).block.as_pointer() == reopened.data.as_pointer()
    return {"persistent_uid_stable": True, "removed_modifier_invalidated": True}


def gn_tree_adoptable():
    reset()
    tree = bpy.data.node_groups.new("GNTree", "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    tree.nodes.new("NodeGroupOutput")
    tree["author"] = "gn"
    tree.use_fake_user = True
    ref = resources.adopt(tree, "node_tree")
    assert ref["kind"] == "node_tree"
    tree.name = "GNTreeRenamed"
    assert resources.resolve(ref).block.as_pointer() == tree.as_pointer()
    path = os.path.join(os.getcwd(), "resource_identity_tree.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    reopened = bpy.data.node_groups["GNTreeRenamed"]
    assert resources.resolve(ref).block.as_pointer() == reopened.as_pointer()
    assert reopened["author"] == "gn"
    assert resources.current_ref(reopened, "node_tree") == ref
    return {"node_tree": True}


def unmanaged_import_preserve():
    reset()
    mesh = cube_mesh("ImportedMesh")
    mesh["author"] = "external"
    mesh["note"] = "preserve-me"
    first = resources.adopt(mesh, "mesh")
    second = resources.adopt(mesh, "mesh")
    assert first == second
    assert mesh["author"] == "external" and mesh["note"] == "preserve-me"

    imported = cube_mesh("ImportedManaged")
    preset = {
        "id": resources.new_resource_id(),
        "kind": "mesh",
        "generation": 2,
        "revision": 5,
    }
    imported[resources.NAMESPACE] = json.dumps(preset, sort_keys=True)
    imported["author"] = "keep"
    del bpy.context.scene[resources.INDEX_NAMESPACE]
    adopted = resources.adopt(imported, "mesh")
    assert adopted == preset
    assert imported["author"] == "keep"
    resolved = resources.resolve(adopted)
    assert resolved.block.as_pointer() == imported.as_pointer()
    assert resolved.ref == adopted
    return {"preserved_identity": True, "preserved_metadata": True}


def metadata_does_not_change_identity():
    reset()
    mesh = cube_mesh("MetaMesh")
    ob = link_object("MetaObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    before = (resources.identity_key(mesh_ref), resources.identity_key(obj_ref))
    ob.name = "MetaObjectRenamed"
    mesh.name = "MetaMeshRenamed"
    ob["display_note"] = "metadata only"
    mesh["description"] = "metadata only"
    assert (resources.identity_key(resources.current_ref(mesh)), resources.identity_key(resources.current_ref(ob))) == before
    assert resources.current_ref(ob) == obj_ref and resources.current_ref(mesh) == mesh_ref
    return {"identity_stable": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "rename_save_reopen": rename_save_reopen,
        "copy_fresh_identity": copy_fresh_identity,
        "delete_no_misbind": delete_no_misbind,
        "membership_unlink": membership_unlink,
        "checkpoint_rebind": checkpoint_rebind,
        "modifier_identity": modifier_identity,
        "gn_tree_adoptable": gn_tree_adoptable,
        "unmanaged_import_preserve": unmanaged_import_preserve,
        "metadata_does_not_change_identity": metadata_does_not_change_identity,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("RESOURCE_IDENTITY_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True, default=str), flush=True)
    print("RESOURCE_IDENTITY " + json.dumps(snapshot, sort_keys=True, default=str), flush=True)


if __name__ == "__main__":
    main()
