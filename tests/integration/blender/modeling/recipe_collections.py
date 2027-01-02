# -*- coding: utf-8 -*-
"""8.8 real factory checks for generator ownership, failures and legacy selftests."""

import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import bpy
from recipe_entry import boot_kernel, ctx, entry, expect_fail, expect_ok, kit, recipes, reset, resources

STATIONS = [{"x_mm": x, "z_bottom_mm": 80, "z_top_mm": 850, "half_w_mm": 560}
            for x in (100, 400, 700, 1000, 1300, 1600)]
SURFACE = {"sections": [{"z_mm": z, "points_mm": [[-40, -30], [40, -30], [40, 30], [-40, 30]]}
                        for z in (0, 100, 220)], "closed": True, "name": "Loft", "collection": "Surfaces"}
CASES = (("human_base", "Owned_joints"), ("human_head", "Owned_marks"),
         ("vehicle_base", "Owned_marks"), ("surface_loft", "Surfaces"))
LOFTS = (("assembly.vehicle", "vehicle_loft", {"spec": {"length_mm": 4300}}),
         ("geometry.shapegen", "shape_loft", {"stations": STATIONS}))


def legacy(address, op, args):
    result = kit.api(address)(op, args)
    return json.loads(result) if isinstance(result, str) else result


def payload(op):
    return dict(SURFACE) if op == "surface_loft" else {"name": "Owned", "markers": True}


def asset(name):
    bpy.ops.mesh.primitive_cube_add()
    ob = bpy.context.object
    ob.name = name
    ob["owned"] = "user"
    ob.shape_key_add(name="Basis")
    ob.shape_key_add(name="Custom")
    mod = ob.modifiers.new("Keep", "BEVEL")
    ref = resources.adopt(ob, "object")
    resources.adopt(ob.data, "mesh")
    mod_ref = resources.adopt_modifier(ob, mod)
    bpy.context.view_layer.update()
    return ref, mod_ref, ob.as_pointer(), mod.as_pointer()


def verify_asset(name, saved):
    ref, mod_ref, pointer, mod_pointer = saved
    ob = bpy.data.objects.get(name)
    assert ob and ob.as_pointer() == pointer and ob.get("owned") == "user", name
    assert resources.resolve(ref).block == ob and resources.resolve(mod_ref).block.as_pointer() == mod_pointer
    assert list(ob.data.shape_keys.key_blocks.keys()) == ["Basis", "Custom"]


def state():
    def ids(blocks):
        return sorted((b.name, b.as_pointer(), b.users) for b in blocks)

    return (ids(bpy.data.objects), ids(bpy.data.meshes), ids(bpy.data.shape_keys),
            [(c.name, c.as_pointer(), c.users, ids(c.objects), ids(c.children)) for c in bpy.data.collections],
            [(s.name, ids(s.objects), ids(s.collection.children), s.get(resources.INDEX_NAMESPACE))
             for s in bpy.data.scenes])


def collection(name, owner):
    col = bpy.data.collections.new(name)
    other = bpy.data.scenes.new("Other")
    if owner in ("nested_shared", "local"):
        parent = bpy.data.collections.new("Parent")
        parent.children.link(col)
        bpy.context.scene.collection.children.link(parent)
        if owner == "nested_shared":
            other.collection.children.link(parent)
    if owner in ("other", "shared"):
        other.collection.children.link(col)
    if owner == "shared":
        bpy.context.scene.collection.children.link(col)
    return col


class GeneratorCollections(unittest.TestCase):
    def test_legacy_invalid_loft_retains_shape_keys_and_live_identity(self):
        for address, _, args in LOFTS:
            for bad in ({"section_pts": "bad"}, {"section_pts": 0}, {"subsurf": "bad"}):
                with self.subTest(address=address, bad=bad):
                    reset()
                    saved = asset("Shell")
                    before = state()
                    result = legacy(address, "loft", {**args, **bad})
                    self.assertFalse(result["ok"])
                    verify_asset("Shell", saved)
                    self.assertEqual(state(), before)

    def test_legacy_valid_loft_still_rebuilds(self):
        for address, _, args in LOFTS:
            with self.subTest(address=address):
                reset()
                for points in (12, 16):
                    result = legacy(address, "loft", dict(args, subsurf=0, section_pts=points))
                    self.assertTrue(result["ok"], result)
                    self.assertEqual(result["object"], "Shell")
                    self.assertEqual(result["vertices"], points * result["stations_used"])
                    self.assertEqual((len(bpy.data.objects), len(bpy.data.meshes)), (1, 1))

    def test_side_alone_does_not_fabricate_a_default_shell(self):
        for address, op, _ in LOFTS:
            for protected in (False, True):
                with self.subTest(op=op, protected=protected):
                    reset()
                    args = {"side": str(Path.cwd() / "missing-reference.png"), "subsurf": 0}
                    before = state()
                    if protected:
                        result = entry.execute(op, args, ctx())
                        expect_fail(result, "invalid_params")
                    else:
                        result = legacy(address, "loft", args)
                        self.assertFalse(result["ok"])
                    self.assertIn("stations", result.get("detail") or result.get("error", ""))
                    self.assertEqual(state(), before)

    def test_only_current_scene_can_own_destination(self):
        for op, name in CASES:
            for owner in ("other", "shared", "nested_shared", "orphan"):
                with self.subTest(op=op, owner=owner):
                    reset()
                    collection(name, owner)
                    before = state()
                    with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("late")) as observe:
                        result = entry.execute(op, payload(op), ctx())
                    self.assertEqual(state(), before)
                    expect_fail(result, "scope_conflict")
                    observe.assert_not_called()

    def test_legacy_markers_refuse_foreign_collections_before_building(self):
        for op, name in CASES[:-1]:
            with self.subTest(op=op):
                reset()
                collection(name, "other")
                before = state()
                domain, method = op.split("_")
                result = legacy("assembly." + domain, method, payload(op))
                self.assertEqual(state(), before)
                self.assertFalse(result["ok"])

    def test_default_surface_destination_and_overlong_names(self):
        for name in (None, "   ", "超" * 22):
            with self.subTest(name=name):
                reset()
                collection("COL_surface", "other")
                before = state()
                result = entry.execute("surface_loft", dict(SURFACE, collection=name), ctx())
                self.assertEqual(state(), before)
                self.assertFalse(result["ok"])
                self.assertEqual(result["failure"]["recovery"], "rejected_before_write")

    def test_local_collection_compensation_then_reuse(self):
        for op, name in CASES:
            with self.subTest(op=op):
                reset()
                col = collection(name, "local")
                saved = asset("NonTarget")
                before = state()
                with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("late")) as observe:
                    failed = entry.execute(op, payload(op), ctx())
                self.assertTrue(observe.called)
                expect_fail(failed, "unsupported", recovery="compensated")
                self.assertEqual(state(), before)
                verify_asset("NonTarget", saved)
                result = entry.execute(op, payload(op), ctx())
                expect_ok(result, op)
                self.assertTrue(col.objects)
                for ob in col.objects:
                    self.assertEqual(tuple(ob.users_scene), (bpy.context.scene,))
                    self.assertEqual(resources.resolve(resources.current_ref(ob, "object")).block, ob)
                verify_asset("NonTarget", saved)

    def test_surface_resolves_collection_reference_before_writing(self):
        reset()
        collection("Surfaces", "other")
        before = state()
        with patch.object(sys.modules["dsh_rt_kernel"], "dsh_artifacts", {"target": {"value": "Surfaces"}}, create=True):
            failed = entry.execute("surface_loft", dict(SURFACE, collection="@target"), ctx())
        self.assertEqual(state(), before)
        expect_fail(failed, "scope_conflict")

    def test_surface_failure_before_receipt(self):
        from dsh_blender_runtime.geometry.surface import objects

        reset()
        saved = asset("NonTarget")
        before = state()
        with patch.object(objects, "_op_ok", side_effect=RuntimeError("no receipt")) as result:
            failed = entry.execute("surface_loft", SURFACE, ctx())
        self.assertTrue(result.called)
        self.assertEqual(state(), before)
        verify_asset("NonTarget", saved)
        self.assertFalse(failed["ok"])
        self.assertEqual(failed["failure"]["recovery"], "compensated")

    def test_nested_surface_spec_keeps_legacy_kind_and_compensates(self):
        reset()
        args = {"spec": {"kind": "sweep", "closed": True, "profile_mm": [[0, 0], [10, 0], [10, 10], [0, 10]],
                         "rail_mm": [[0, 0, 0], [0, 0, 100], [0, 0, 200]]}, "name": "Probe"}
        control = legacy("geometry.surface", "loft", args)
        self.assertTrue(control["ok"])
        reset()
        before = state()
        with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("late")):
            failed = entry.execute("surface_loft", args, ctx())
        self.assertEqual(state(), before)
        expect_fail(failed, "unsupported", recovery="compensated")
        receipt = entry.execute("surface_loft", args, ctx())
        expect_ok(receipt, "surface_loft", "bake")
        ob = resources.resolve(receipt["affected"][0]).block
        self.assertEqual(ob["surface.kind"], control["spec"]["kind"])
        self.assertEqual(ob["surface.spec_hash"], control["spec_hash"])

    def test_partial_enrollment_is_compensated(self):
        adopt = resources.adopt

        def reject(block, kind=None, **kw):
            if kind == stage and (stage == "mesh" or block.type == "EMPTY" or block.name == "Loft"):
                raise RuntimeError("enrollment interrupted")
            return adopt(block, kind, **kw)

        for op, stage in ((op, kind) for op, _ in CASES for kind in ("object", "mesh")):
            with self.subTest(op=op, stage=stage):
                reset()
                saved = asset("NonTarget")
                before = state()
                with patch.object(resources, "adopt", side_effect=reject):
                    failed = entry.execute(op, payload(op), ctx())
                self.assertEqual(state(), before)
                self.assertFalse(failed["ok"])
                self.assertEqual(failed["failure"]["recovery"], "compensated")
                self.assertIs(failed["failure"]["scene_changed"], False)
                verify_asset("NonTarget", saved)

    def test_non_target_in_local_marker_collection_is_not_deleted(self):
        for op, name in CASES[:-1]:
            with self.subTest(op=op):
                reset()
                col = collection(name, "local")
                saved = asset("UserObject")
                col.objects.link(bpy.data.objects["UserObject"])
                before = state()
                expect_fail(entry.execute(op, payload(op), ctx()), "scope_conflict")
                self.assertEqual(state(), before)
                domain, method = op.split("_")
                legacy("assembly." + domain, method, payload(op))
                verify_asset("UserObject", saved)
                self.assertIn("UserObject", col.objects)

    def test_selftest_preserves_preexisting_objects_and_collections(self):
        for address, base, suffix in (("assembly.vehicle", "__dsh_veh_selftest", "_marks"),
                                      ("assembly.human", "__dsh_human_selftest", "_joints"),
                                      ("geometry.shapegen", "__dsh_rv", "")):
            with self.subTest(address=address):
                reset()
                originals = {name: asset(name) for name in (base, base + "_user", base + "_wheel_fl")}
                if suffix:
                    foreign = collection(base + suffix, "other")
                    foreign.objects.link(bpy.data.objects[base + "_user"])
                before = state()
                result = legacy(address, "selftest", {})
                for name, saved in originals.items():
                    verify_asset(name, saved)
                self.assertEqual(state(), before)
                self.assertTrue(result["ok"], result)


if __name__ == "__main__":
    assert bpy.app.version == (4, 2, 23) and not bpy.app.online_access
    boot_kernel()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(GeneratorCollections)
    assert unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful()
    print("PASS recipe_collections")
