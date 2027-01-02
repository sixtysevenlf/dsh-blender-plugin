# -*- coding: utf-8 -*-
"""Protected assembly repairs in a fresh, offline Blender factory scene."""

import importlib
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import bpy
from recipe_entry import boot_kernel, ctx, entry, expect_fail, expect_ok, recipes, reset, resources

from dsh_blender_runtime.modeling import observe, recovery

MOVE = {"objects": ["Box", "Part"], "policy": "safe", "snapshot": False, "dry_run": False}
CUT = {"policy": "aggressive", "allow_boolean": True, "max_move_mm": 0,
       "max_rounds": 2, "snapshot": True, "dry_run": False}


def cube(name, x, size):
    bpy.ops.mesh.primitive_cube_add(size=size, location=(x, 0, 0))
    ob = bpy.context.object
    ob.name = name
    return ob


def run(args, op="asm_repair"):
    bpy.context.view_layer.update()
    return entry.execute(op, args, ctx())


def assembly():
    cube("Box", 0, 1)
    return cube("Part", 0.89, 0.8)


def state(ob):
    return (ob.data.as_pointer(), tuple(ob.location), ob.get(resources.NAMESPACE), ob.data.get(resources.NAMESPACE),
            tuple(ob.data.materials), tuple((slot.link, slot.material) for slot in ob.material_slots),
            tuple(p.material_index for p in ob.data.polygons))


class RepairTransactions(unittest.TestCase):
    def setUp(self):
        reset()

    def test_managed_move_with_unlisted_shared_mesh(self):
        for inject in (True, False):
            with self.subTest(inject=inject):
                reset()
                part = assembly()
                second = cube("Part2", -0.89, 0.8)
                bevel = second.modifiers.new("Existing", "BEVEL")
                bevel.width = 0.001
                mod_ref = resources.adopt_modifier(second, bevel)
                pointer = bevel.as_pointer()
                for name in ("paint", "glass"):
                    part.data.materials.append(bpy.data.materials.new(name))
                part.data.polygons[0].material_index = 1
                alias = part.copy()
                alias.location.x = 4
                bpy.context.scene.collection.objects.link(alias)
                args = dict(MOVE, objects=["Box", "Part", "Part2"])
                before = [state(ob) for ob in (part, second, alias)]
                index = bpy.context.scene.get(resources.INDEX_NAMESPACE)
                if inject:
                    with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("after moves")) as fault:
                        result = run(args)
                    self.assertEqual(list(alias.data.materials.keys()), ["paint", "glass"])
                    self.assertEqual(before, [state(ob) for ob in (part, second, alias)])
                    self.assertEqual(index, bpy.context.scene.get(resources.INDEX_NAMESPACE))
                    fault.assert_called_once()
                    expect_fail(result, "unsupported", recovery="compensated")
                else:
                    result = expect_ok(run(args), "asm_repair", "bake")
                    self.assertEqual(len(result["affected"]), 2)
                    self.assertGreater(part.location.x, 0.9)
                    self.assertLess(second.location.x, -0.9)
                    self.assertEqual(state(alias), before[2])
                    self.assertEqual(state(part)[4:], before[0][4:])
                self.assertEqual(resources.resolve(mod_ref).block.as_pointer(), pointer)
                self.assertFalse(recovery.tainted_resources())

    def test_unmanaged_move_restores_identity_and_index(self):
        part = assembly()
        before = state(part)
        scene = bpy.context.scene
        index = scene.get(resources.INDEX_NAMESPACE)
        with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("post-translation")):
            result = run(MOVE)
        expect_fail(result, "unsupported", recovery="compensated")
        self.assertEqual(state(part), before)
        self.assertEqual(scene.get(resources.INDEX_NAMESPACE), index)
        self.assertFalse(recovery.tainted_resources())

    def test_ambiguous_operands_rejected_before_any_cut(self):
        for independent in (True, False):
            with self.subTest(independent=independent):
                reset()
                shell = cube("ShellA", 0, 2)
                cube("A", 0.9, 0.7)
                cutter = cube("B", 4.9 if independent else -0.9, 0.7)
                names = ["ShellA", "A", "B"]
                if independent:
                    names.append(cube("ShellB", 4, 2).name)
                ref = resources.adopt(shell, "object")
                mesh = resources.adopt(shell.data, "mesh")
                resources.adopt(cutter, "object")
                hidden = cutter.copy()
                hidden.data = cutter.data.copy()
                self.assertFalse(hidden.users_scene)
                before = bpy.context.scene.get(resources.INDEX_NAMESPACE)
                args = dict(CUT, objects=names)
                plan = run(dict(args, dry_run=True))["domain"]["plan"]
                self.assertEqual([a["cutter"] for a in plan if a["method"] == "subtract"],
                                 ["A", "B"] if independent else ["A"])
                with patch.object(recipes.common, "execute_action", wraps=recipes.common.execute_action) as actions:
                    receipt = run(args)
                self.assertEqual(len(shell.data.vertices), 8)
                self.assertEqual(resources.resolve(ref).block, shell)
                self.assertEqual(resources.resolve(mesh).block, shell.data)
                actions.assert_not_called()
                expect_fail(receipt, "scope_conflict")
                self.assertEqual(bpy.context.scene.get(resources.INDEX_NAMESPACE), before)
                self.assertFalse(recovery.tainted_resources())

    def test_late_second_cut_failure_fences_only_the_first_commit(self):
        self.check_second_failure("execute_action")

    def test_rolled_back_second_cut_remains_writable(self):
        self.check_second_failure("observe_ref")

    def check_second_failure(self, seam):
        shell = cube("ShellA", 0, 2)
        cube("A", 0.9, 0.7)
        cube("B", 4.9, 0.7)
        other = cube("ShellB", 4, 2)
        resources.adopt(shell, "object")
        resources.adopt(shell.data, "mesh")
        untouched = resources.adopt(other, "object")
        before = state(other)
        execute = getattr(recipes.common, seam)
        calls = []

        def interrupt(*args):
            calls.append(args[0])
            if len(calls) == 2:
                raise RuntimeError("second action interrupted")
            return execute(*args)

        with patch.object(recipes.common, seam, side_effect=interrupt):
            result = run(dict(CUT, objects=["ShellA", "A", "B", "ShellB"]))
        if seam == "execute_action":
            self.assertEqual(calls, ["modeling_boolean_cut"] * 2)
        else:
            self.assertEqual([ref["id"] for ref in calls], [resources.current_ref(shell, "object")["id"], untouched["id"]])
        self.assertNotIn(untouched["id"], [item["id"] for item in result["targets"]])
        self.assertGreater(len(shell.data.vertices), 8)
        self.assertEqual(state(other), before)
        for block, kind in ((shell, "object"), (shell.data, "mesh")):
            self.assertIn(resources.current_ref(block, kind)["id"], recovery.tainted_resources())
        expect_fail(result, "modeling_recovery_required", recovery="needs_recovery", scene_changed=True)
        recovery.assert_resource_writable(untouched)

    def test_post_cut_failure_fences_object_and_mesh(self):
        shell = cube("Shell", 0, 2)
        cutter = cube("Operand", 0.9, 0.7)
        ref = resources.adopt(shell, "object")
        resources.adopt(shell.data, "mesh")
        untouched = resources.adopt(cutter, "object")
        observe_ref = recipes.common.observe_ref
        calls = []

        def late(target, scene):
            calls.append(target)
            if len(calls) == 2:
                raise RuntimeError("after irreversible subtract")
            return observe_ref(target, scene)

        with patch.object(recipes.common, "observe_ref", side_effect=late):
            result = run(dict(CUT, objects=["Shell", "Operand"], max_rounds=1))
        self.assertEqual(len(calls), 2)
        self.assertGreater(len(shell.data.vertices), 8)
        self.assertGreater(resources.current_ref(shell, "object")["revision"], ref["revision"])
        expect_fail(result, "modeling_recovery_required", recovery="needs_recovery", scene_changed=True)
        current = [resources.current_ref(shell, "object"), resources.current_ref(shell.data, "mesh")]
        ids = {item["id"] for item in current}
        self.assertTrue(ids.issubset(recovery.tainted_resources()))
        self.assertTrue(ids.issubset({item["id"] for item in result["targets"]}))
        for item in current:
            for check in (recovery.assert_resource_writable, recovery.assert_resource_observable):
                with self.assertRaises(resources.ModelingError) as failure:
                    check(item)
                self.assertEqual(failure.exception.code, "modeling_recovery_required")
        with self.assertRaises(resources.ModelingError):
            observe.observe(current[0], "evaluated")
        recovery.assert_resource_writable(untouched)
        recovery.assert_resource_observable(untouched)

    def test_failed_or_incomplete_rescan_rolls_back_translation(self):
        module = importlib.import_module("dsh_blender_runtime.assembly.assembly.repair")
        for op, verdict in (("asm_repair", "fail"), ("fix_clash", "degraded")):
            with self.subTest(op=op, verdict=verdict):
                reset()
                obj = assembly()
                ref = resources.adopt(obj, "object")
                before = state(obj)
                args = dict(MOVE, max_rounds=1)
                if verdict == "degraded":
                    with patch.object(module, "_repair_rescan", return_value={"ok": False, "error": "rescan failed"}):
                        result = run(args, op)
                else:
                    result = run(args, op)
                domain = result["domain"]["domain"]
                self.assertEqual(domain["verdict"], verdict)
                self.assertTrue(domain["applied"])
                self.assertFalse(domain["ok"])
                self.assertFalse(result["ok"])
                self.assertFalse(result["complete"])
                expect_fail(result, "unsupported", recovery="compensated")
                self.assertEqual(state(obj), before)
                self.assertEqual(resources.resolve(ref).block, obj)
                self.assertFalse(recovery.tainted_resources())


if __name__ == "__main__":
    boot_kernel()
    with patch.object(sys.modules["dsh_rt_kernel"].paths, "out_dir", str(Path.cwd())):
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(RepairTransactions)
        assert unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful()
