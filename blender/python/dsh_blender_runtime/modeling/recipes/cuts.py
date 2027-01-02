# -*- coding: utf-8 -*-
"""Bake only the requested cut. The live target stack is never evaluated into its base mesh."""

from .. import checkpoint, resources
from ..immediate import common as immediate
from . import common
from .generators import GeneratorBatch
from .replacement import ReplacementBatch, _identity, _original


def preflight(ob, scene):
    if ob is None or ob.type != "MESH" or scene.objects.get(ob.name) != ob:
        raise resources.ModelingError("modeling_resource_missing", "cut requires a mesh in the active scene")
    if ob.mode != "OBJECT" or ob.library or ob.data.library or ob.data.shape_keys or any(
        mod.type in {"MULTIRES", "CLOTH", "SOFT_BODY", "MESH_DEFORM", "SURFACE_DEFORM"} for mod in ob.modifiers
    ):
        raise resources.ModelingError("unsupported", "base cut requires an editable object without topology bindings")
    if ob.data.users != 1:
        raise resources.ModelingError("scope_conflict", "base cut cannot retire a shared mesh")
    return _original(ob, scene)


def _read_result(bm, ob, result):
    """Interpolate the source's point data only at new surface intersections."""
    if not ob.vertex_groups and not any(
        a.domain == "POINT" and not a.is_internal and a.name != "position" for a in ob.data.attributes
    ):
        bm.from_mesh(result)
        return
    from mathutils.bvhtree import BVHTree

    # The exact boolean can leave new vertices with empty deform/attribute layers.
    # Append into the same BMesh so Blender interpolates with the source layer layout.
    bm.from_mesh(ob.data)
    tree = BVHTree.FromBMesh(bm)
    faces = list(bm.faces)
    original = list(bm.verts)
    positions = {tuple(v.co) for v in original}
    tolerance = max((v.co.length for v in original), default=0.0) * 1e-6
    bm.from_mesh(result)
    for vert in list(bm.verts)[len(original):]:
        if tuple(vert.co) in positions:
            continue
        _, _, index, _ = tree.find_nearest(vert.co, tolerance)
        if index is not None:
            vert.copy_from_face_interp(faces[index])
    immediate.bmesh_module().ops.delete(bm, geom=original, context="VERTS")


def _stage(ob, context, slots, cutter):
    """Use the protected immediate action on isolated meshes, retaining only its BMesh result."""
    batch = GeneratorBatch(context)
    bm = immediate.bmesh_module().new()
    try:
        mesh = immediate.clone_mesh(ob.data, "__recipe_base")
        target = batch.create(".dsh-" + resources.new_resource_id(), mesh)
        target.matrix_world = ob.matrix_world
        if cutter is None:
            batch.action(target, "modeling_slots_cut", slots_mm=slots)
        else:
            bpy = immediate.bpy_module()
            evaluated = cutter.evaluated_get(bpy.context.evaluated_depsgraph_get())
            operand = batch.create(".dsh-" + resources.new_resource_id(), bpy.data.meshes.new_from_object(evaluated))
            operand.matrix_world = cutter.matrix_world
            batch.action(target, "modeling_boolean_cut", cutter=batch.items[operand]["object_ref"],
                         operation="difference", solver="exact")
        _read_result(bm, ob, target.data)
        if not bm.faces:
            raise resources.ModelingError("unsupported", "cut produced no faces")
    except Exception as error:
        bm.free()
        op = "vehicle_panels" if cutter is None else "asm_repair"
        return None, batch.failure(op, error, nested=batch.nested)
    if not batch._rollback_creation(()):
        bm.free()
        raise resources.ModelingError("modeling_recovery_required", "cut staging recovery incomplete")
    return bm, None


def _components(bm):
    bm.verts.index_update()
    seen = set()
    for root in bm.verts:
        if root.index in seen:
            continue
        queue, group = [root], set()
        while queue:
            v = queue.pop()
            if v.index not in seen:
                seen.add(v.index)
                group.add(v.index)
                queue.extend(edge.other_vert(v) for edge in v.link_edges)
        yield group


def _piece(bm, group, source):
    bmesh = immediate.bmesh_module()
    part = bm.copy()
    mesh = None
    try:
        if group is not None:
            part.verts.index_update()
            bmesh.ops.delete(part, geom=[v for v in part.verts if v.index not in group], context="VERTS")
        # BMesh carries deform indices, but their names, locks and active group
        # live on the mesh ID, along with material slots and color selections.
        mesh = source.copy()
        for key in (*checkpoint._INTERNAL_PROPS, resources.INDEX_NAMESPACE):
            if key in mesh:
                del mesh[key]
        mesh.name = source.name + "_panel"
        part.to_mesh(mesh)
        if source.attributes.active is not None:
            mesh.attributes.active = mesh.attributes[source.attributes.active.name]
        mesh.update()
        return mesh
    except Exception:
        if mesh is not None and not mesh.users:
            immediate.bpy_module().data.meshes.remove(mesh)
        raise
    finally:
        part.free()


def _duplicate_part(batch, ob, mesh):
    scene = batch.scene
    try:
        mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    except Exception:
        # An unregistered piece is not yet covered by the batch rollback.
        if not mesh.users and resources.NAMESPACE not in mesh:
            immediate.bpy_module().data.meshes.remove(mesh)
        raise
    batch.enrolled[mesh_ref["id"]] = (mesh, None)
    batch.refs.append(mesh_ref)
    duplicate, ref = resources.duplicate(ob, "object", scene=scene)
    duplicate.data = mesh
    collection = ob.users_collection[0]
    collection.objects.link(duplicate)
    batch.refs.append(ref)
    batch.enrolled[ref["id"]] = (duplicate, collection)
    batch.created[duplicate.name] = duplicate
    resources._remove_prop(duplicate, resources.MODIFIER_NAMESPACE)
    for mod in duplicate.modifiers:
        resources.adopt_modifier(duplicate, mod, scene=scene)
    return ref


def _undo_adoption(ob, ref, scene, before):
    # No pre-existing ID may be removed, even if an observation callback registered other assets.
    if _identity(ob, "object", scene) != ref or resources.IdentityIndex.from_json(before).entry(ref["id"]):
        raise resources.ModelingError("scope_conflict", "adopted target changed during rollback")
    index = resources._load_index(scene)
    del index.entries[ref["id"]]
    resources._remove_prop(ob, resources.NAMESPACE)
    resources._session_forget(scene, ref["id"])
    if before is None and not index.entries and not index.checkpoints:
        resources._remove_prop(scene, resources.INDEX_NAMESPACE)
    else:
        resources._save_index(scene, index)


def _publish(ob, original, bm, separate, context, op, domain):
    scene = common.require_scene()
    if preflight(ob, scene) != original:
        raise resources.ModelingError("scope_conflict", "cut target changed during staging")
    groups = list(_components(bm)) if separate else [None]
    fingerprint = immediate.scene_fingerprint(scene)
    before = fingerprint["index"]
    mesh, ref = None, original[1]
    try:
        mesh = _piece(bm, groups[0], ob.data)
        ref = ref or resources.adopt(ob, "object", scene=scene)
        resolved = resources.resolve(ref, scene=scene)
    except Exception as error:
        if mesh is not None and not mesh.users:
            immediate.bpy_module().data.meshes.remove(mesh)
        if ref and original[1] is None:
            _undo_adoption(ob, ref, scene, before)
        restored = immediate.fingerprint_restored(scene, fingerprint) and preflight(ob, scene) == original
        return immediate.replacement_failure(op, error, restored, targets=[original[1]] if original[1] else [])
    outcome = immediate.commit_new_mesh(scene, resolved, mesh)
    if not outcome["ok"]:
        if outcome["restored"] and original[1] is None:
            _undo_adoption(ob, ref, scene, before)
        return immediate.replacement_failure(op, outcome["error"], outcome["restored"], targets=[ref] if original[1] else [])
    batch = ReplacementBatch(scene, context, ())
    try:
        primary = outcome["new_target_ref"]
        copies = [_duplicate_part(batch, ob, _piece(bm, group, original[4])) for group in groups[1:]]
        observation, artifact = common.observe_ref(primary, scene)
        immediate.verify_observation(observation, primary, mesh_ref=outcome["new_mesh_ref"], require_mesh=True)
        observations, artifacts = batch.finish(copies) if copies else ([], [])
        parts = [ob.name, *batch.created]
        domain.update(parts=parts, part_count=len(parts), source=ob.name, persistence="bake", surface="base")
        result = common.success(op, targets=[ref], affected=[primary, *copies], observations=[observation, *observations],
                                artifacts=[artifact, *artifacts], persistence="bake", domain=domain)
    except Exception as error:
        restored = batch._rollback_creation(()) and immediate.rollback_replacement(
            outcome["state"], outcome["new_mesh_ref"], mesh.name)
        if restored and original[1] is None:
            _undo_adoption(ob, ref, scene, before)
        return immediate.replacement_failure(op, error, restored, targets=[ref] if original[1] else [])
    if original[4].users or _identity(original[4], "mesh", scene) != original[5]:
        raise resources.ModelingError("modeling_recovery_required", "old mesh acquired another user or identity")
    immediate.finalize_replacement(outcome["state"])
    return result


def cut(ob, *, slots=None, cutter=None, separate=False, domain=None):
    context = common.normalize_context(common.active_context())
    scene = common.require_scene()
    op = "vehicle_panels" if cutter is None else "asm_repair"
    try:
        original = preflight(ob, scene)
        if cutter is not None:
            if cutter == ob or cutter.type != "MESH" or scene.objects.get(cutter.name) != cutter:
                raise resources.ModelingError("invalid_params", "invalid assembly cutter")
            _identity(cutter, "object", scene)
            _identity(cutter.data, "mesh", scene)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    try:
        bm, failure = _stage(ob, context, slots, cutter)
        if failure is not None:
            return failure
        try:
            return _publish(ob, original, bm, separate, context, op, domain or {})
        finally:
            bm.free()
    except Exception as error:
        return common.failure(op, "modeling_recovery_required", detail=error, scene_changed="unknown",
                              recovery="needs_recovery")
