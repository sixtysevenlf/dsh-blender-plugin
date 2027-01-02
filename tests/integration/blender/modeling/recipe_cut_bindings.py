# -*- coding: utf-8 -*-
"""Native Blender regression for protected cuts with a live vertex-group mask."""

from unittest.mock import patch

import bpy

from recipe_entry import boot_kernel, ctx, entry, expect_fail, expect_ok, recipes, reset, resources

ARGS = {"object_name": "Body", "cuts_mm": [0], "gap_mm": 10}


def body(managed=True):
    reset()
    bpy.ops.mesh.primitive_cube_add(size=2)
    ob = bpy.context.object
    ob.name = "Body"
    mesh = ob.data
    mesh["product_id"] = "door_123"
    mesh["spec"] = {"sizes": [2, 3, 5], "finish": "matte"}
    mesh["rating"] = 3
    mesh.id_properties_ui("rating").update(min=1, max=5)
    mesh[resources.CHECKPOINT_NAMESPACE] = "source only"
    for name in ("Paint", "Glass"):
        mesh.materials.append(bpy.data.materials.new(name))
    mesh.materials.append(None)
    ob.material_slots[1].link = "OBJECT"
    ob.material_slots[1].material = bpy.data.materials.new("Tint")
    ob.active_material_index = 1
    for face in mesh.polygons:
        face.material_index = 1
    uv = mesh.uv_layers.new(name="PaintUV")
    uv.active = True
    uv.active_render = True
    for name in ("First", "Second"):
        mesh.color_attributes.new(name=name, type="BYTE_COLOR", domain="CORNER")
    mesh.color_attributes.default_color_name = "Second"
    mesh.color_attributes.active_color_name = "First"
    mesh.attributes.new("Other", "FLOAT", "POINT")
    attr = mesh.attributes.new("Fade", "FLOAT", "POINT")
    attr.data.foreach_set("value", [v.co.x + 1 for v in mesh.vertices])
    mesh.attributes.active = attr
    ramp = ob.vertex_groups.new(name="Ramp")
    for v in mesh.vertices:
        ramp.add([v.index], 0.5 + 0.25 * v.co.x, "REPLACE")
    top = ob.vertex_groups.new(name="Top")
    top.add([v.index for v in mesh.vertices if v.co.z > 0], 1, "REPLACE")
    top.lock_weight = True
    ob.vertex_groups.new(name="Unused")
    ob.vertex_groups.active_index = 1
    mod = ob.modifiers.new("Z", "DISPLACE")
    mod.direction, mod.strength, mod.mid_level, mod.vertex_group = "Z", 0.5, 0, "Top"
    if managed:
        resources.adopt(ob, "object")
        resources.adopt(mesh, "mesh")
        resources.adopt_modifier(ob, mod)
    return ob


def bindings(ob):
    mesh = ob.data
    return (
        [(g.name, g.lock_weight) for g in ob.vertex_groups], ob.vertex_groups.active_index,
        [(m.name, m.type, m.vertex_group, m.direction, m.mid_level, m.strength) for m in ob.modifiers],
        [(uv.name, uv.active, uv.active_render) for uv in mesh.uv_layers],
        [(a.name, a.domain, a.data_type) for a in mesh.color_attributes],
        mesh.color_attributes.default_color_name, mesh.color_attributes.active_color_name, mesh.attributes.active.name,
        tuple(mesh.materials), [(s.link, s.material) for s in ob.material_slots], ob.active_material_index,
        mesh["product_id"], mesh["spec"].to_dict(), mesh["rating"], mesh.id_properties_ui("rating").as_dict(),
    )


def check_deformation(ob):
    bpy.context.view_layer.update()
    evaluated = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    zs = [v.co.z for v in evaluated.vertices]
    assert (min(zs), max(zs)) == (-1, 1.5), (ob.name, ob.vertex_groups.keys(), min(zs), max(zs))
    for v, moved in zip(ob.data.vertices, evaluated.vertices, strict=True):
        assert abs(v.co.z) == 1 and moved.co.z == (1.5 if v.co.z > 0 else -1), (v.co, moved.co)
        weights = {ob.vertex_groups[g.group].name: g.weight for g in v.groups}
        assert weights.get("Top", 0) == int(v.co.z > 0) and "Unused" not in weights, (v.co, weights)
        assert abs(weights["Ramp"] - (0.5 + 0.25 * v.co.x)) < 1e-6, (v.co, weights)
        assert abs(ob.data.attributes["Fade"].data[v.index].value - (1 + v.co.x)) < 1e-6


def refs(ob):
    return (resources.current_ref(ob, "object"), resources.current_ref(ob.data, "mesh"),
            resources.current_ref(ob.modifiers[0], "modifier", owner=ob))


def test_panel_bindings(op, separate):
    ob = body()
    check_deformation(ob)
    before = bindings(ob)
    obj_ref, mesh_ref, mod_ref = refs(ob)
    pointer = ob.modifiers[0].as_pointer()
    with patch.object(recipes.common, "execute_action", wraps=recipes.common.execute_action) as calls:
        result = entry.execute(op, dict(ARGS, separate=separate), ctx())
    expect_ok(result, op, "bake")
    assert [call.args[0] for call in calls.call_args_list] == ["modeling_slots_cut"]
    parts = [resources.resolve(ref).block for ref in result["affected"]]
    assert len(parts) == len(bpy.data.objects) == len(bpy.data.meshes) == (2 if separate else 1)
    assert parts[0] == ob and refs(ob)[0]["id"] == obj_ref["id"] and refs(ob)[0]["revision"] > obj_ref["revision"]
    assert resources.resolve(mod_ref).block.as_pointer() == pointer == ob.modifiers[0].as_pointer()
    assert resources._load_index(bpy.context.scene).entry(mesh_ref["id"])["status"] == "deleted"
    assert sorted({round(v.co.x, 5) for p in parts for v in p.data.vertices}) == [-1, -0.005, 0.005, 1]
    ids = {mesh_ref["id"]}
    for part in parts:
        check_deformation(part)
        assert bindings(part) == before
        assert resources.CHECKPOINT_NAMESPACE not in part.data
        assert len(part.data.vertices) == (8 if separate else 16)
        assert sum(f.material_index == 1 for f in part.data.polygons) == (5 if separate else 10)
        for ref, block in zip(refs(part), (part, part.data, part.modifiers[0]), strict=True):
            assert ref["id"] not in ids and resources.resolve(ref).block == block
            ids.add(ref["id"])
    if separate:
        parts[1].data["spec"]["sizes"][0] = 9
        assert parts[0].data["spec"]["sizes"][0] == 2


def scene_state(ob):
    return (bindings(ob), bpy.context.scene.get(resources.INDEX_NAMESPACE), bpy.context.view_layer.objects.active,
            [(b.as_pointer(), b.name, b.users) for blocks in (bpy.data.objects, bpy.data.meshes, bpy.data.materials)
             for b in blocks], ob.modifiers[0].as_pointer(), ob.data.get(resources.CHECKPOINT_NAMESPACE),
            [tuple(v.co) for v in ob.data.vertices], [tuple(f.vertices) for f in ob.data.polygons])


def test_failed_observation_restores_target(managed, separate):
    ob = body(managed)
    mesh, mod = ob.data, ob.modifiers[0]
    originals = refs(ob) if managed else ()
    check_deformation(ob)
    before = scene_state(ob)
    observe = recipes.common.observe_ref
    seen = []

    def fail_last(ref, scene):
        seen.append(resources.resolve(ref).block.as_pointer())
        if len(seen) == (2 if separate else 1):
            raise RuntimeError("injected cut observation failure")
        return observe(ref, scene)

    with patch.object(recipes.common, "observe_ref", side_effect=fail_last):
        result = entry.execute("shape_panels", dict(ARGS, separate=separate), ctx())
    expect_fail(result, "unsupported", recovery="compensated")
    assert len(set(seen)) == (2 if separate else 1) and not result["affected"]
    assert ob.data == mesh and ob.modifiers[0] == mod and scene_state(ob) == before
    check_deformation(ob)
    if managed:
        assert refs(ob) == originals and [resources.resolve(ref).block for ref in originals] == [ob, mesh, mod]
    else:
        assert resources.NAMESPACE not in ob and resources.NAMESPACE not in mesh
        assert resources.MODIFIER_NAMESPACE not in ob


if __name__ == "__main__":
    boot_kernel()
    for split in (False, True):
        for managed in (False, True):
            test_failed_observation_restores_target(managed, split)
        for recipe in ("vehicle_panels", "shape_panels"):
            test_panel_bindings(recipe, split)
    print("PASS recipe_cut_bindings")
