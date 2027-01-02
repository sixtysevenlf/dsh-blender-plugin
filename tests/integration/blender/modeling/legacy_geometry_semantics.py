"""Characterize the legacy helpers in a disposable, real Blender 4.2 process."""

import json
import math
import sys
import unittest
from itertools import product
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
GOLDEN = ROOT / "tests/fixtures/modeling/legacy-geometry-golden.json"
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.geometry import geo
from dsh_blender_runtime.geometry.blockout.common import _add_bevel
from dsh_blender_runtime.modeling import resources
from migrated_dispatch import expect_resolve_error, link_object, make_inverted, run_dispatch, write_context


UNIT = (0, 1)
CUBE = (8, 12, 6)  # vertices, edges, faces


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.unit_settings.scale_length = 1.0  # one Blender unit is 1000 mm


def box(x=UNIT):
    return geo.box("Source", x, UNIT, UNIT)


def points(ob):
    return sorted(tuple(round(c, 6) for c in ob.matrix_world @ v.co) for v in ob.data.vertices)


def topology(ob):
    mesh = ob.data
    return (len(mesh.vertices), len(mesh.edges), len(mesh.polygons))


def signed_volume(ob):
    bm = bmesh.new()
    try:
        bm.from_mesh(ob.data)
        bm.transform(ob.matrix_world)
        assert all(edge.is_manifold for edge in bm.edges), "expected a closed mesh"
        return round(bm.calc_volume(signed=True), 6)
    finally:
        bm.free()


def evaluated(ob):
    bpy.context.view_layer.update()
    return ob.evaluated_get(bpy.context.evaluated_depsgraph_get())


def check_boxes(objects, spans, *, live=None):
    """Compare every world-space corner, including multiplicities, to a Cartesian product."""
    bpy.context.view_layer.update()
    assert set(bpy.context.scene.objects) == set(objects)
    assert len({ob.data for ob in objects}) == len(objects), "copies must be independent"
    modifiers = [mod.type for ob in objects for mod in ob.modifiers]
    assert modifiers == ([live] if live else []), modifiers
    if live:
        assert len(objects) == 1 and topology(objects[0]) == CUBE
        assert points(objects[0]) == sorted(product(spans[0], UNIT, UNIT))
        results = [evaluated(objects[0])]
    else:
        results = objects
    corners = sorted(p for ob in results for p in points(ob))
    expected = sorted(p for span in spans for p in product(span, UNIT, UNIT))
    assert corners == expected, (corners, expected)
    if len(objects) > 1:
        for ob, span in zip(objects, spans, strict=True):
            assert points(ob) == sorted(product(span, UNIT, UNIT))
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
        "world_x": sorted({p[0] for p in corners}),
        "signed_volume": volume,
    }


def bevel():
    # Two segments give two strips per edge and three corner quads per vertex.
    faces = 6 + 2 * 12 + 3 * 8
    edges = faces * 4 // 2
    expected = (edges - faces + 2, edges, faces)  # Euler's formula
    width_mm = 125
    width = width_mm / 1000
    result = {}
    for mode in ("immediate", "live"):
        reset()
        ob = box()
        if mode == "immediate":
            assert geo.bevel(ob, width_mm=width_mm, segments=2) == ob
            assert topology(ob) == expected and not ob.modifiers
        else:
            _add_bevel(ob, width)
            assert topology(ob) == CUBE and [m.type for m in ob.modifiers] == ["BEVEL"]
        ev = evaluated(ob)
        assert topology(ev) == expected, topology(ev)
        # The inset on the x=0 face measures the width independently of modifier RNA.
        inset = min(y for x, y, z in points(ev) if x == 0)
        assert inset == width, inset
        assert 0 < signed_volume(ev) < 1
        result[mode] = {"base_topology": list(topology(ob)), "evaluated_topology": list(topology(ev)),
                        "modifiers": [m.type for m in ob.modifiers], "inset": inset}
    return result


def boolean():
    reset()
    target = geo.box("Target", (0, 2), (0, 2), (0, 2))
    cutter = geo.box("Cutter", (1, 3), (-1, 3), (-1, 3))
    cutter_name = cutter.name
    assert geo.boolean(target, cutter) == target
    assert cutter_name not in bpy.data.objects and list(bpy.context.scene.objects) == [target]
    assert not target.modifiers
    guard = json.loads(target["dsh_boolean_guard"])
    assert guard == {"op": "DIFFERENCE", "guard": "pass", "pre_nonmanifold_edges": 0, "pre_degenerate_faces": 0}
    assert points(target) == sorted(product((0, 1), (0, 2), (0, 2)))
    volume = signed_volume(target)
    assert volume == 2**3 - (2 - 1) * 2 * 2, volume
    return {"cutter_consumed": cutter_name not in bpy.data.objects, "guard": guard,
            "modifiers": [m.type for m in target.modifiers], "signed_volume": volume}


def mirror():
    span = (1, 2)
    spans = [span, (-span[1], -span[0])]
    reset()
    source = box(span)
    copies = check_boxes([source, geo.mirror(source, axis="X")], spans)
    reset()
    source = box(span)
    mod = source.modifiers.new("Mirror", "MIRROR")
    mod.use_axis = (True, False, False)
    return {"immediate": copies, "live": check_boxes([source], spans, live="MIRROR")}


def array():
    count, step = 3, 3
    spans = [(i * step, i * step + 1) for i in range(count)]
    reset()
    source = box()
    copies = geo.linear_array(source, count, (step, 0, 0))
    assert copies[0] == source and len(copies) == count
    immediate = check_boxes(copies, spans)
    reset()
    source = box()
    mod = source.modifiers.new("Array", "ARRAY")
    mod.count = count
    mod.use_relative_offset = False
    mod.use_constant_offset = True
    mod.constant_offset_displace = (step, 0, 0)
    return {"immediate": immediate, "live": check_boxes([source], spans, live="ARRAY")}


def join():
    reset()
    first, second = box(), box()
    second.location.x = 3
    bpy.context.view_layer.update()
    physical = sorted(product(UNIT, UNIT, UNIT)) + sorted(product((3, 4), UNIT, UNIT))
    assert points(first) + points(second) == physical
    second_name = second.name
    joined = geo.join([first, second])
    assert joined == first and second_name not in bpy.data.objects
    # Corrected join keeps both world-space cubes and bakes the transform.
    corrected = check_boxes([joined], [UNIT, (3, 4)])
    assert points(joined) == physical
    matrix = [list(row) for row in joined.matrix_world]
    assert matrix == [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]], matrix
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))["join"]
    assert golden["known_defect"] == "legacy_join_discards_world_transform"
    assert golden["legacy"]["world_x"] == [0, 1]
    assert corrected["world_x"] == golden["physical_world_x"]
    return {"physical_world_x": sorted({p[0] for p in physical}), "corrected": corrected,
            "historical_defect": golden["known_defect"]}


def shade_auto():
    reset()
    ob = box()
    assert topology(ob) == CUBE
    assert not any(p.use_smooth for p in ob.data.polygons)
    assert not any(e.use_edge_sharp for e in ob.data.edges)
    assert geo.shade_auto(ob, angle_deg=35) == ob
    assert topology(ob) == CUBE and not ob.modifiers
    assert signed_volume(ob) == 1
    smooth = sum(p.use_smooth for p in ob.data.polygons)
    sharp = sum(e.use_edge_sharp for e in ob.data.edges)
    assert smooth == 6 and sharp == 12  # all cube edges meet at 90 degrees
    return {"topology": list(topology(ob)), "smooth_faces": smooth, "sharp_edges": sharp}


def object_state(ob):
    mesh = ob.data
    return (
        ob.as_pointer(), ob.name, mesh.as_pointer(), mesh.name, ob.select_get(), ob.matrix_world.copy(),
        ob.get(resources.NAMESPACE), mesh.get(resources.NAMESPACE), ob.get(resources.MODIFIER_NAMESPACE),
        ob.get("dsh_boolean_guard"), tuple(c.as_pointer() for c in ob.users_collection),
        [(m.as_pointer(), m.name, m.type, m.show_viewport, getattr(m, "width", None),
          getattr(m, "segments", None), getattr(m, "thickness", None)) for m in ob.modifiers],
        [tuple(v.co) for v in mesh.vertices], [tuple(e.vertices) for e in mesh.edges],
        [tuple(p.vertices) for p in mesh.polygons], [p.use_smooth for p in mesh.polygons],
        [e.use_edge_sharp for e in mesh.edges], [(a.name, a.domain, a.data_type) for a in mesh.attributes],
        mesh.attributes.active_index, getattr(mesh.attributes.active, "name", None),
        [(a.name, [d.value for d in a.data]) for a in mesh.attributes if a.data_type == "BOOLEAN"],
    )


def scene_state():
    bpy.context.view_layer.update()
    return (
        [object_state(ob) for ob in bpy.data.objects], bpy.context.view_layer.objects.active,
        [(me.as_pointer(), me.name, me.users) for me in bpy.data.meshes],
        [(c.as_pointer(), c.name) for c in bpy.data.collections], bpy.context.scene.get(resources.INDEX_NAMESPACE),
    )


def live_stack(ob):
    bevel = ob.modifiers.new("Keep bevel", "BEVEL")
    bevel.width, bevel.segments = 0.125, 2
    ob.modifiers.new("Keep shell", "SOLIDIFY").thickness = 0.01
    assert topology(evaluated(ob)) == (112, 216, 108)


class Forward:
    """Delegate to real RNA, whose built-in methods cannot be replaced on an instance."""

    def __init__(self, block):
        self.block = block

    def __getattr__(self, key):
        return getattr(self.block, key)


class GeometrySafety(unittest.TestCase):
    def setUp(self):
        reset()
        resources.reset_session_cache()

    def test_explicit_whole_stack(self):
        for shared in (False, True):
            with self.subTest(shared=shared):
                ob = box()
                old = ob.data
                old_pointer = old.as_pointer()
                if shared:
                    other = link_object("Other", old)
                    other_before = object_state(other)
                live_stack(ob)
                expected = points(evaluated(ob))
                assert geo.OPS["apply_mods"] is geo.apply_mods
                assert geo.apply_mods(ob) == ob and not ob.modifiers
                assert ob.data.as_pointer() != old_pointer and topology(ob) == (112, 216, 108)
                assert points(ob) == expected
                assert (old_pointer in {m.as_pointer() for m in bpy.data.meshes}) == shared
                if shared:
                    assert old.users == 1 and object_state(other) == other_before

    def test_slots_reject_stack_before_creating_cutters(self):
        ob = box()
        live_stack(ob)
        before = scene_state()
        slots = [((0.25, 0.75), (0.25, 0.75), (-1, 2))]
        for verify in (True, False):
            with self.subTest(verify=verify):
                with self.assertRaisesRegex(RuntimeError, "geo.slots_cut.*apply_mods"):
                    geo.slots_cut(ob, slots, coll="Unused cutters", verify=verify)
                assert scene_state() == before and topology(evaluated(ob)) == (112, 216, 108)

    def test_normal_slot_cut(self):
        ob = geo.box("Target", (0, 2), (0, 2), (0, 2))
        assert geo.slots_cut(ob, [((0.5, 1.5), (0.5, 1.5), (0, 2))]) == ob
        assert list(bpy.data.objects) == [ob] and not ob.modifiers
        assert topology(ob) == (16, 28, 12) and signed_volume(ob) == 6
        assert json.loads(ob["dsh_boolean_guard"])["guard"] == "pass"

    def test_invalid_angles_never_write(self):
        ob = box()
        live_stack(ob)
        before = scene_state()
        for angle in ("bad", None, True, -1, 181, math.nan, math.inf):
            with self.subTest(angle=angle):
                with self.assertRaisesRegex(ValueError, "angle_deg"):
                    geo.shade_auto(ob, angle)
                assert scene_state() == before

    def test_shading_rollback_after_real_writes(self):
        for mixed, stage in ((True, "set_sharp_from_angle"), (False, "set_sharp_from_angle"), (True, "update")):
            with self.subTest(mixed=mixed, stage=stage):
                ob = box()
                me = ob.data
                if mixed:
                    me.polygons[1].use_smooth = True
                    me.edges[2].use_edge_sharp = True
                else:
                    me.attributes.remove(me.attributes["sharp_face"])
                    assert "sharp_edge" not in me.attributes
                for domain in ("EDGE", "FACE"):
                    marker = me.attributes.new("marker_" + domain, "BOOLEAN", domain)
                    marker.data[0].value = True
                me.attributes.active = marker
                live_stack(ob)
                ob.select_set(True)
                bpy.context.view_layer.objects.active = ob
                resources.adopt(me, "mesh")
                resources.adopt(ob, "object")
                resources.adopt_modifier(ob, ob.modifiers[0])
                before = scene_state()
                proxy = Forward(ob)
                proxy.data = Forward(me)
                calls = []

                def fail_once(**kwargs):
                    getattr(me, stage)(**kwargs)
                    if not calls:
                        calls.append(kwargs)
                        assert all(p.use_smooth for p in me.polygons) and all(e.use_edge_sharp for e in me.edges)
                        raise RuntimeError("injected after " + stage)

                setattr(proxy.data, stage, fail_once)
                with self.assertRaisesRegex(RuntimeError, "injected after " + stage):
                    geo.shade_auto(proxy, 35)
                assert calls == ([{"angle": math.radians(35)}] if stage == "set_sharp_from_angle" else [{}])
                assert scene_state() == before and topology(evaluated(ob)) == (112, 216, 108)
                assert geo.shade_auto(ob, 35) == ob and topology(ob) == CUBE
                assert topology(evaluated(ob)) == (112, 216, 108) and ob.data == me

    def test_shared_writes_require_explicit_separation(self):
        for op, legacy in (("modeling_shade_flat", geo.shade_flat), ("modeling_normals_recalc", geo.recalc_normals),
                           ("modeling_shade_auto", geo.shade_auto)):
            for protected in (True, False):
                with self.subTest(op=op, protected=protected):
                    self.check_shared_write(op, legacy, protected)

    def check_shared_write(self, op, legacy, protected):
        ob, mesh, target, original = make_inverted(op, bpy.context.scene)
        mesh.polygons.foreach_set("use_smooth", [True] * 6)
        other = link_object("Other", mesh)
        peer = resources.adopt(other, "object")
        assert mesh.users == 2 and signed_volume(ob) == -1 and all(p.use_smooth for p in mesh.polygons)
        before = scene_state()
        args = {"target": target, "persistence": "bake"}
        if protected:
            rejected = run_dispatch(op, args, write_context())
            assert not rejected["ok"] and not rejected["committed"] and not rejected["complete"]
            assert rejected["affected"] == [] and rejected["failure"] == {
                "code": "scope_conflict", "scene_changed": False, "recovery": "rejected_before_write",
            }, rejected
        else:
            with self.assertRaisesRegex(RuntimeError, legacy.__name__ + ".*shared mesh"):
                legacy(ob)
        assert scene_state() == before
        other_before = object_state(other)
        ob.data, single = resources.duplicate(mesh, "mesh")
        assert mesh.users == ob.data.users == 1 and single["id"] != original["id"]
        if protected:
            result = run_dispatch(op, args, write_context())
            assert result["ok"] and result["committed"] and result["complete"], result
            assert result["affected"] == [dict(target, revision=target["revision"] + 1)]
            assert resources.resolve(result["affected"][0]).block == ob
            domain = "normals" if legacy is geo.recalc_normals else "shading"
            assert resources.resolve(result[domain]["mesh"]).block == ob.data
            expect_resolve_error(single, "modeling_resource_missing")
            expect_resolve_error(target, "modeling_revision_conflict")
        else:
            assert legacy(ob) == ob and resources.resolve(target).block == ob
            assert resources.resolve(single).block == ob.data
        assert resources.resolve(peer).block == other and resources.resolve(original).block == other.data
        assert object_state(other) == other_before and topology(ob) == CUBE
        if legacy is geo.shade_flat:
            assert not any(p.use_smooth for p in ob.data.polygons) and signed_volume(ob) == -1
        elif legacy is geo.shade_auto:
            assert all(e.use_edge_sharp for e in ob.data.edges) and signed_volume(ob) == -1
        else:
            assert signed_volume(ob) == 1


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {"bevel": bevel, "boolean": boolean, "mirror": mirror, "array": array, "join": join, "shade_auto": shade_auto}
    snapshot = {case_id: run() for case_id, run in cases.items()}
    print("LEGACY_GEOMETRY " + json.dumps(snapshot, sort_keys=True, allow_nan=False), flush=True)
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert golden.keys() == cases.keys(), "unexpected golden case IDs"
    for case_id, observed in snapshot.items():
        if case_id == "join":
            historical = golden[case_id]
            assert historical["known_defect"] == "legacy_join_discards_world_transform"
            assert historical["legacy"]["world_x"] == [0, 1]
            assert historical["physical_world_x"] == [0, 1, 3, 4]
            assert observed["historical_defect"] == historical["known_defect"]
            assert observed["physical_world_x"] == historical["physical_world_x"]
            assert observed["corrected"]["world_x"] == [0, 1, 3, 4]
            assert observed["corrected"]["evaluated_topology"] == [16, 24, 12]
            assert observed["corrected"]["signed_volume"] == 2
            continue
        assert observed == golden[case_id], (case_id, observed, golden[case_id])
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(GeometrySafety)
    assert unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful()


if __name__ == "__main__":
    main()
