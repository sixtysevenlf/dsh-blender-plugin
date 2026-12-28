# -*- coding: utf-8 -*-
"""Independent mesh operations for the 8.3 immediate geometry kernel.

This module never imports bpy or bmesh at import time and never delegates to
geometry.geo helpers. Blender calls run inside function bodies so pure validation,
intents and write plans remain importable without Blender.
"""

import math

from . import common


def _mesh_from_bmesh(bm, name):
    bpy = common.bpy_module()
    mesh = bpy.data.meshes.new(name)
    try:
        bm.to_mesh(mesh)
    except Exception:
        bpy.data.meshes.remove(mesh)
        raise
    finally:
        bm.free()
    mesh.update()
    return mesh


def _evaluate_modifier(source_mesh, matrix_world, setup):
    """Evaluate one temporary modifier stack on a cloned mesh, leaving no blocks."""
    bpy = common.bpy_module()
    temp_mesh = common.clone_mesh(source_mesh, "__dsh_imm_mod_mesh")
    temp_ob = None
    result = None
    try:
        temp_ob = bpy.data.objects.new("__dsh_imm_mod_obj", temp_mesh)
        temp_ob.matrix_world = matrix_world.copy()
        bpy.context.scene.collection.objects.link(temp_ob)
        setup(temp_ob)
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        evaluated = temp_ob.evaluated_get(depsgraph)
        result = bpy.data.meshes.new_from_object(evaluated)
        if len(result.materials) == 0:
            common.copy_materials(source_mesh, result)
        result.update()
        return result
    except Exception:
        if result is not None:
            bpy.data.meshes.remove(result)
        raise
    finally:
        if temp_ob is not None:
            bpy.data.objects.remove(temp_ob, do_unlink=True)
        if temp_mesh.users == 0:
            bpy.data.meshes.remove(temp_mesh)
        bpy.context.view_layer.update()


def bevel_mesh(source_mesh, matrix_world, width, segments, angle_deg):
    def setup(ob):
        modifier = ob.modifiers.new("__dsh_imm_bevel", "BEVEL")
        modifier.width = float(width)
        modifier.segments = int(segments)
        modifier.limit_method = "ANGLE"
        modifier.angle_limit = math.radians(float(angle_deg))
        try:
            modifier.harden_normals = False
        except Exception:
            pass

    return _evaluate_modifier(source_mesh, matrix_world, setup)


def shade_mesh(source_mesh, mode, angle_deg=None):
    bpy = common.bpy_module()
    mesh = common.clone_mesh(source_mesh, "__dsh_imm_shade")
    try:
        if len(mesh.polygons) == 0:
            return mesh
        if mode == "auto":
            mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
            mesh.set_sharp_from_angle(angle=math.radians(float(angle_deg)))
        else:
            mesh.polygons.foreach_set("use_smooth", [False] * len(mesh.polygons))
        mesh.update()
        return mesh
    except Exception:
        bpy.data.meshes.remove(mesh)
        raise


def recalc_mesh(source_mesh):
    bpy = common.bpy_module()
    bmesh = common.bmesh_module()
    mesh = common.clone_mesh(source_mesh, "__dsh_imm_normals")
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        mesh.update()
        return mesh
    except Exception:
        bpy.data.meshes.remove(mesh)
        raise
    finally:
        bm.free()


def mirror_mesh(source_mesh, axis, name):
    bpy = common.bpy_module()
    bmesh = common.bmesh_module()
    from mathutils import Matrix

    mesh = common.clone_mesh(source_mesh, name)
    try:
        scale = [1.0, 1.0, 1.0]
        scale["XYZ".index(axis)] = -1.0
        mesh.transform(Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0)))
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
            bm.to_mesh(mesh)
        finally:
            bm.free()
        mesh.update()
        return mesh
    except Exception:
        bpy.data.meshes.remove(mesh)
        raise


def mesh_health(mesh):
    bmesh = common.bmesh_module()
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        return {
            "nonmanifold_edges": sum(1 for edge in bm.edges if len(edge.link_faces) != 2),
            "degenerate_faces": sum(1 for face in bm.faces if face.calc_area() < 1e-12),
        }
    finally:
        bm.free()


def world_bounds(mesh, matrix):
    if len(mesh.vertices) == 0:
        return None
    points = [matrix @ vertex.co for vertex in mesh.vertices]
    low = [min(point[index] for point in points) for index in range(3)]
    high = [max(point[index] for point in points) for index in range(3)]
    return low, high


def _inside(inner, outer, tolerance):
    return all(
        inner[0][index] >= outer[0][index] - tolerance
        and inner[1][index] <= outer[1][index] + tolerance
        for index in range(3)
    )


def boolean_result(target_mesh, target_matrix, cutter_mesh, cutter_matrix, operation, solver):
    """Evaluate an exact/fast boolean on temporary blocks and return the new mesh."""
    bpy = common.bpy_module()
    target_copy = common.clone_mesh(target_mesh, "__dsh_imm_bool_target")
    cutter_copy = common.clone_mesh(cutter_mesh, "__dsh_imm_bool_cutter")
    target_ob = None
    cutter_ob = None
    result = None
    try:
        target_ob = bpy.data.objects.new("__dsh_imm_bool_target", target_copy)
        cutter_ob = bpy.data.objects.new("__dsh_imm_bool_cutter", cutter_copy)
        target_ob.matrix_world = target_matrix.copy()
        cutter_ob.matrix_world = cutter_matrix.copy()
        bpy.context.scene.collection.objects.link(target_ob)
        bpy.context.scene.collection.objects.link(cutter_ob)
        modifier = target_ob.modifiers.new("__dsh_imm_boolean", "BOOLEAN")
        modifier.operation = operation.upper()
        modifier.object = cutter_ob
        try:
            modifier.solver = solver.upper()
        except Exception:
            pass
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        evaluated = target_ob.evaluated_get(depsgraph)
        result = bpy.data.meshes.new_from_object(evaluated)
        if len(result.materials) == 0:
            common.copy_materials(target_mesh, result)
        result.update()
        return result
    except Exception:
        if result is not None:
            bpy.data.meshes.remove(result)
        raise
    finally:
        if target_ob is not None:
            bpy.data.objects.remove(target_ob, do_unlink=True)
        if cutter_ob is not None:
            bpy.data.objects.remove(cutter_ob, do_unlink=True)
        if target_copy.users == 0:
            bpy.data.meshes.remove(target_copy)
        if cutter_copy.users == 0:
            bpy.data.meshes.remove(cutter_copy)
        bpy.context.view_layer.update()


def boolean_guard(target_mesh, target_matrix, cutter_mesh, cutter_matrix, result_mesh, operation):
    pre = mesh_health(target_mesh)
    top = operation.upper()
    target_box = world_bounds(target_mesh, target_matrix)
    cutter_box = world_bounds(cutter_mesh, cutter_matrix)
    result_box = world_bounds(result_mesh, target_matrix)
    if target_box is None or cutter_box is None or result_box is None:
        raise RuntimeError("boolean guard could not read bounds")
    span = max(1e-9, _distance(target_box[1], target_box[0]))
    tolerance = 1e-4 * max(1.0, span)
    if top == "DIFFERENCE":
        allowed = target_box
    elif top == "INTERSECT":
        allowed = (
            [max(target_box[0][i], cutter_box[0][i]) for i in range(3)],
            [min(target_box[1][i], cutter_box[1][i]) for i in range(3)],
        )
    else:
        allowed = (
            [min(target_box[0][i], cutter_box[0][i]) for i in range(3)],
            [max(target_box[1][i], cutter_box[1][i]) for i in range(3)],
        )
    if not _inside(result_box, allowed, tolerance):
        raise RuntimeError("boolean guard rejected result bounds for " + top)
    return {
        "guard": "pass",
        "op": top,
        "pre_nonmanifold_edges": int(pre["nonmanifold_edges"]),
        "pre_degenerate_faces": int(pre["degenerate_faces"]),
    }


def _distance(high, low):
    return math.sqrt(sum((high[index] - low[index]) ** 2 for index in range(3)))


def _cylinder_mesh(p0, p1, radius, segments, name):
    bmesh = common.bmesh_module()
    from mathutils import Matrix, Vector

    start = Vector(p0)
    end = Vector(p1)
    direction = end - start
    length = direction.length
    rotation = Vector((0.0, 0.0, 1.0)).rotation_difference(direction.normalized())
    matrix = Matrix.Translation((start + end) * 0.5) @ rotation.to_matrix().to_4x4()
    bm = bmesh.new()
    try:
        try:
            bmesh.ops.create_cone(
                bm,
                radius1=float(radius),
                radius2=float(radius),
                cap_ends=True,
                cap_tris=False,
                segments=int(segments),
                depth=float(length),
            )
        except TypeError:
            bmesh.ops.create_cone(
                bm,
                diameter1=float(radius) * 2.0,
                diameter2=float(radius) * 2.0,
                cap_ends=True,
                cap_tris=False,
                segments=int(segments),
                depth=float(length),
            )
        bmesh.ops.transform(bm, matrix=matrix, verts=bm.verts)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    except Exception:
        bm.free()
        raise
    return _mesh_from_bmesh(bm, name)


def _box_ranges_mesh(ranges, name):
    bmesh = common.bmesh_module()
    low = [min(float(pair[0]), float(pair[1])) for pair in ranges]
    high = [max(float(pair[0]), float(pair[1])) for pair in ranges]
    bm = bmesh.new()
    try:
        bmesh.ops.create_cube(bm, size=1.0)
        for vertex in bm.verts:
            vertex.co.x = low[0] + (vertex.co.x + 0.5) * (high[0] - low[0])
            vertex.co.y = low[1] + (vertex.co.y + 0.5) * (high[1] - low[1])
            vertex.co.z = low[2] + (vertex.co.z + 0.5) * (high[2] - low[2])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    except Exception:
        bm.free()
        raise
    return _mesh_from_bmesh(bm, name)


def combine_meshes(meshes, name):
    bpy = common.bpy_module()
    bmesh = common.bmesh_module()
    bm = bmesh.new()
    result = None
    try:
        for mesh in meshes:
            bm.from_mesh(mesh)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        result = _mesh_from_bmesh(bm, name)
        bm = None
        return result
    finally:
        if bm is not None:
            bm.free()
        for mesh in meshes:
            if mesh.users == 0:
                bpy.data.meshes.remove(mesh)


def holes_cutter_mesh(holes, name):
    parts = []
    for index, hole in enumerate(holes):
        parts.append(
            _cylinder_mesh(
                hole["p0"],
                hole["p1"],
                hole["r"],
                hole.get("segments", 24),
                "__dsh_imm_hole_%d" % index,
            )
        )
    return combine_meshes(parts, name)


def slots_cutter_mesh(slots, name):
    parts = []
    for index, slot in enumerate(slots):
        parts.append(_box_ranges_mesh(slot, "__dsh_imm_slot_%d" % index))
    return combine_meshes(parts, name)
