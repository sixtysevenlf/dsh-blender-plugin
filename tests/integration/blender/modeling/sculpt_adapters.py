# -*- coding: utf-8 -*-
"""Real Blender 4.2 sculpt/retopology adapter path: remesh, multires, displace, recovery."""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.geometry import sculpt as mature_sculpt  # noqa: E402
from dsh_blender_runtime.modeling import (  # noqa: E402
    checkpoint,
    dependencies,
    observe,
    recovery,
    resources,
    revisions,
)
from dsh_blender_runtime.modeling.actions import guarded_write  # noqa: E402
from dsh_blender_runtime.modeling.adapters import sculpt  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import exceptions as ex  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology, topology_advanced  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

RULE_VERSION = ev.RulePackVersion("evaluation-rules", "v1", "a" * 64)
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
CUBE_FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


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


def trusted(scope=None):
    return {
        "caller": {"id": "actor-main", "role": "main"},
        "session": {"id": "session-1", "active": True, "authorized": True},
        "scope": {"id": "session-1", "kind": "exclusive"} if scope is None else scope,
    }


def expect_modeling_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def expect_rejected(code, result):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False, result
    assert result["failure"] == {
        "code": code,
        "scene_changed": False,
        "recovery": "rejected_before_write",
    }, result["failure"]
    return result


def backup_blocks():
    return [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]


def recovery_state(scene):
    raw = scene.get(recovery.RECOVERY_NAMESPACE)
    if not isinstance(raw, str) or not raw:
        return {"checkpoints": {}, "taints": {}, "history": []}
    return json.loads(raw)


def checkpoint_clean(scene):
    return (
        resources.list_checkpoints(scene=scene) == []
        and backup_blocks() == []
        and recovery_state(scene)["checkpoints"] == {}
    )


def scope_observation(raw):
    core = topology.topology_observation(raw)
    assert core.view is ev.ObservationView.EVALUATED
    return ev.Observation(
        observation_id="sculpt:" + core.observation_id,
        target=core.target,
        view=core.view,
        revisions=core.revisions,
        digest=core.digest,
        extractor=core.extractor,
        coverage=cov.Coverage.complete(["topology.core"]),
        data=ev.thaw_json(core.data),
    )


def cube_finding_and_verdict(raw):
    advanced = topology_advanced.advanced_observation(raw)
    data = ev.thaw_json(advanced.data)
    assert data["poles"], "cube corners are objective valence-3 poles"
    pole = data["poles"][0]
    finding = vd.Finding(
        "f-sculpt-pole",
        "topology.advanced.pole",
        "pole",
        "corner valence-3 pole fact",
        vd.Locator("vertex", {"vertex": pole["vertex"], "valence": pole["valence"], "position": pole["position"]}),
    )
    observation = scope_observation(raw)
    verdict = vd.judge(
        rule_pack=RULE_VERSION,
        observations=[observation],
        results=[
            vd.RuleResult.failed(
                "topology.advanced.pole",
                [finding],
                coverage=cov.Coverage.complete(["topology.core"]),
            )
        ],
        required_rules=["topology.advanced.pole"],
        required_coverage=["topology.core"],
    )
    declaration = ex.ExceptionDeclaration(
        finding_id=finding.finding_id,
        locator=finding.locator,
        reason="intentional low-poly blockout pole",
        impact="not final topology",
        stage="modeling-review",
        revisions=verdict.revisions,
        rule_version=verdict.rule_version,
        geometry_sha256=raw["digest"],
    )
    layer = ex.evaluate_exceptions(verdict, [declaration], geometry_sha256=raw["digest"])
    assert layer.exceptions[0].state is vd.DeclarationState.DECLARED_PENDING
    return finding, verdict, declaration


def invalidation_evidence(operation, old_raw, old_verdict, old_declaration, new_raw):
    fingerprint = new_raw["digest"]
    assert fingerprint != old_declaration.geometry_sha256
    stale = ex.evaluate_exceptions(old_verdict, [old_declaration], geometry_sha256=fingerprint)
    bound = stale.exceptions[0]
    assert bound.state is vd.DeclarationState.STALE and bound.reason == "fingerprint_changed"
    assert stale.verdict_state is vd.VerdictState.FAIL
    assert stale.verdict_digest == old_verdict.content_digest()
    _finding, new_verdict, new_declaration = cube_finding_and_verdict(new_raw)
    assert new_verdict.content_digest() != old_verdict.content_digest()
    old_on_new = ex.evaluate_exceptions(new_verdict, [old_declaration], geometry_sha256=fingerprint)
    assert old_on_new.exceptions[0].state is vd.DeclarationState.STALE
    fresh = ex.evaluate_exceptions(new_verdict, [new_declaration], geometry_sha256=fingerprint)
    assert fresh.exceptions[0].state is vd.DeclarationState.DECLARED_PENDING
    stale_vector = dependencies.staleness(old_raw["revisions"], new_raw["revisions"])
    assert stale_vector["stale"] is True, stale_vector
    return {
        "operation": operation,
        "old_declaration": bound.state.value,
        "old_finding_stale": True,
        "redeclared": fresh.exceptions[0].state.value,
        "verdict_fail": new_verdict.state is vd.VerdictState.FAIL,
    }


class MatureAlgorithm:
    """Trusted callback wiring the mature geometry.sculpt implementation."""

    def sculpt_remesh(self, **kwargs):
        return mature_sculpt.sculpt_remesh(**kwargs)

    def sculpt_setup(self, **kwargs):
        return mature_sculpt.sculpt_setup(**kwargs)

    def sculpt_apply(self, **kwargs):
        return mature_sculpt.sculpt_apply(**kwargs)


def recording_algorithm(seen, scene):
    class Recording(MatureAlgorithm):
        def _mark(self):
            seen["checkpoints"] = len(resources.list_checkpoints(scene=scene))
            seen["backups"] = len(backup_blocks())
            seen["recovery_checkpoints"] = len(recovery_state(scene)["checkpoints"])

        def sculpt_remesh(self, **kwargs):
            self._mark()
            return super().sculpt_remesh(**kwargs)

        def sculpt_setup(self, **kwargs):
            self._mark()
            return super().sculpt_setup(**kwargs)

        def sculpt_apply(self, **kwargs):
            self._mark()
            return super().sculpt_apply(**kwargs)

    return Recording()


def adopt_cube(mesh_name, object_name):
    scene = bpy.context.scene
    mesh = cube_mesh(mesh_name)
    ob = link_object(object_name, mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    return scene, mesh, ob, mesh_ref, obj_ref


def voxel_remesh_public_path():
    reset()
    scene, mesh, ob, mesh_ref, obj_ref = adopt_cube("RemeshMesh", "RemeshObject")
    old_raw = observe.observe(obj_ref, "evaluated")
    old_finding, old_verdict, old_declaration = cube_finding_and_verdict(old_raw)
    context = trusted()
    params = {"target": obj_ref, "voxel_size": 0.25, "persistence": "bake"}
    plan = sculpt.build_write_plan(sculpt.SCULPT_REMESH, params, context, scene=scene)
    assert plan["exclusive_scope"] is True and plan["requires_checkpoint"] is True
    assert set(plan["writes"]) == {obj_ref["id"], mesh_ref["id"]}
    assert set(plan["affected"]) == {obj_ref["id"], mesh_ref["id"]}
    assert set(plan["dependencies"]) >= {obj_ref["id"], mesh_ref["id"]}
    assert plan["intent"]["persistence"] == "bake" and "replace_topology" in plan["intent"]["effects"]
    assert "preserve_topology" not in plan["intent"]["effects"]
    seen = {}
    result = sculpt.execute_write(
        sculpt.SCULPT_REMESH, params, context, scene=scene, algorithm=recording_algorithm(seen, scene)
    )
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, result
    assert result["failure"] is None and result["persistence"] == "bake" and result["targets"] == [obj_ref]
    assert seen == {"checkpoints": 1, "backups": 1, "recovery_checkpoints": 1}, seen
    assert checkpoint_clean(scene)
    affected = {item["id"]: item for item in result["affected"]}
    new_obj = affected[obj_ref["id"]]
    new_mesh = affected[mesh_ref["id"]]
    assert new_obj["revision"] == obj_ref["revision"] + 1 and new_mesh["revision"] == mesh_ref["revision"] + 1
    assert len(mesh.vertices) > 8 and len(ob.modifiers) == 0
    observation = result["observations"][0]
    assert observation["target"] == new_obj and observation["digest"] != old_raw["digest"]
    assert observation["data"]["counts"]["vertices"] == len(mesh.vertices)
    assert result["artifacts"] == [
        {"id": "obs-" + new_obj["id"], "kind": "observation", "reference": observation["digest"]}
    ]
    assert result["sculpt"]["operation"] == "remesh" and result["sculpt"]["topology_replaced"] is True
    assert result["sculpt"]["topology_preserved"] is False and result["sculpt"]["before"] != result["sculpt"]["after"]
    assert result["verification"]["released"] is True and result["verification"]["checkpoint_removed"] is True
    expect_modeling_error("modeling_revision_conflict", lambda: resources.resolve(obj_ref, scene=scene))
    expect_modeling_error("modeling_revision_conflict", lambda: resources.resolve(mesh_ref, scene=scene))
    new_raw = observe.observe(new_obj, "evaluated")
    invalidation = invalidation_evidence("voxel_remesh", old_raw, old_verdict, old_declaration, new_raw)
    assert len(new_raw["data"]["vertices"]) == len(mesh.vertices)
    assert old_finding.locator.to_dict() != "{}"
    return {
        "vertices_before": result["sculpt"]["before"]["vertices"],
        "vertices_after": result["sculpt"]["after"]["vertices"],
        "object_revision": new_obj["revision"],
        "mesh_revision": new_mesh["revision"],
        "checkpoints_during_write": seen,
        "invalidation": invalidation,
    }


def multires_public_path():
    reset()
    scene, mesh, ob, mesh_ref, obj_ref = adopt_cube("MultiresMesh", "MultiresObject")
    old_raw = observe.observe(obj_ref, "evaluated")
    _finding, old_verdict, old_declaration = cube_finding_and_verdict(old_raw)
    context = trusted()
    params = {"target": obj_ref, "levels": 2, "persistence": "keep_live"}
    plan = sculpt.build_write_plan(sculpt.SCULPT_MULTIRES, params, context, scene=scene)
    assert plan["writes"] == [obj_ref["id"]] and plan["affected"] == [obj_ref["id"]]
    assert plan["creates_modifier"] is True and plan["requires_checkpoint"] is True
    assert mesh_ref["id"] in plan["reads"] and plan["intent"]["persistence"] == "keep_live"
    assert set(plan["intent"]["effects"]) >= {"create_modifier:multires", "subdivide_multires"}
    seen = {}
    result = sculpt.execute_write(
        sculpt.SCULPT_MULTIRES, params, context, scene=scene, algorithm=recording_algorithm(seen, scene)
    )
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, result
    assert result["persistence"] == "keep_live" and result["failure"] is None
    assert seen == {"checkpoints": 1, "backups": 1, "recovery_checkpoints": 1}, seen
    assert checkpoint_clean(scene)
    affected = {item["id"]: item for item in result["affected"]}
    new_obj = affected[obj_ref["id"]]
    assert new_obj["revision"] == obj_ref["revision"] + 1 and mesh_ref["id"] not in affected
    assert len(ob.modifiers) == 1 and ob.modifiers[0].type == "MULTIRES"
    assert int(ob.modifiers[0].levels) == 2 and int(ob.modifiers[0].sculpt_levels) == 2
    modifier_ref = resources.current_ref(ob.modifiers[0], "modifier", scene=scene, owner=ob)
    assert affected[modifier_ref["id"]] == modifier_ref
    resolved_modifier = resources.resolve(modifier_ref, scene=scene).block
    assert resolved_modifier.persistent_uid == ob.modifiers[0].persistent_uid
    assert resources.resolve(mesh_ref, scene=scene).ref == mesh_ref
    assert result["sculpt"]["live_modifier"] is True and result["sculpt"]["levels"] == 2
    assert result["sculpt"]["topology_replaced"] is False
    observation = result["observations"][0]
    assert observation["target"] == new_obj and observation["digest"] != old_raw["digest"]
    new_raw = observe.observe(new_obj, "evaluated")
    assert len(new_raw["data"]["vertices"]) > len(old_raw["data"]["vertices"])
    invalidation = invalidation_evidence("multires", old_raw, old_verdict, old_declaration, new_raw)
    return {
        "modifier": {"name": ob.modifiers[0].name, "type": ob.modifiers[0].type, "levels": int(ob.modifiers[0].levels)},
        "object_revision": new_obj["revision"],
        "mesh_revision": mesh_ref["revision"],
        "evaluated_vertices_before": len(old_raw["data"]["vertices"]),
        "evaluated_vertices_after": len(new_raw["data"]["vertices"]),
        "checkpoints_during_write": seen,
        "invalidation": invalidation,
    }


def displace_public_path():
    reset()
    scene, mesh, ob, mesh_ref, obj_ref = adopt_cube("DisplaceMesh", "DisplaceObject")
    old_raw = observe.observe(obj_ref, "evaluated")
    _finding, old_verdict, old_declaration = cube_finding_and_verdict(old_raw)
    context = trusted()
    params = {
        "target": obj_ref,
        "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "strength": 0.8}],
        "persistence": "bake",
    }
    plan = sculpt.build_write_plan(sculpt.SCULPT_DISPLACE, params, context, scene=scene)
    assert set(plan["writes"]) == {obj_ref["id"], mesh_ref["id"]}
    assert plan["intent"]["persistence"] == "bake"
    assert "preserve_topology" in plan["intent"]["effects"] and "replace_topology" not in plan["intent"]["effects"]
    seen = {}
    result = sculpt.execute_write(
        sculpt.SCULPT_DISPLACE, params, context, scene=scene, algorithm=recording_algorithm(seen, scene)
    )
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, result
    assert result["persistence"] == "bake" and result["failure"] is None
    assert seen == {"checkpoints": 1, "backups": 1, "recovery_checkpoints": 1}, seen
    assert checkpoint_clean(scene)
    sculpt_info = result["sculpt"]
    assert sculpt_info["operation"] == "displace" and sculpt_info["topology_preserved"] is True
    assert sculpt_info["topology_replaced"] is False and sculpt_info["max_delta"] > 0
    assert sculpt_info["changed_vertices"] >= 1
    assert len(mesh.vertices) == 8 and len(mesh.polygons) == 6
    affected = {item["id"]: item for item in result["affected"]}
    new_obj = affected[obj_ref["id"]]
    new_mesh = affected[mesh_ref["id"]]
    assert new_obj["revision"] == obj_ref["revision"] + 1 and new_mesh["revision"] == mesh_ref["revision"] + 1
    observation = result["observations"][0]
    assert observation["target"] == new_obj and observation["digest"] != old_raw["digest"]
    new_raw = observe.observe(new_obj, "evaluated")
    invalidation = invalidation_evidence("displace", old_raw, old_verdict, old_declaration, new_raw)
    return {
        "max_delta": sculpt_info["max_delta"],
        "changed_vertices": sculpt_info["changed_vertices"],
        "vertices": len(mesh.vertices),
        "faces": len(mesh.polygons),
        "object_revision": new_obj["revision"],
        "mesh_revision": new_mesh["revision"],
        "invalidation": invalidation,
    }


def rejects_unsuitable_targets_and_scopes():
    reset()
    scene, cube, ob, mesh_ref, obj_ref = adopt_cube("RejectCube", "RejectObject")
    context = trusted()
    checks = {}

    def rejected(op, args, code, label):
        result = sculpt.execute_write(op, args, context, scene=scene, algorithm=MatureAlgorithm())
        expect_rejected(code, result)
        assert checkpoint_clean(scene)
        checks[label] = code

    rejected(sculpt.SCULPT_REMESH,
             {"target": {**obj_ref, "revision": 2}, "persistence": "bake"},
             "modeling_revision_conflict", "stale_ref")
    missing = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    rejected(sculpt.SCULPT_REMESH, {"target": missing, "persistence": "bake"},
             "modeling_resource_missing", "missing_ref")
    rejected(sculpt.SCULPT_REMESH, {"target": mesh_ref, "persistence": "bake"}, "invalid_params", "wrong_kind")
    rejected(sculpt.SCULPT_REMESH, {"target": obj_ref, "mode": "quad", "persistence": "bake"},
             "invalid_params", "bad_mode")
    rejected(sculpt.SCULPT_REMESH, {"target": obj_ref, "voxel_size": 0.00001, "persistence": "bake"},
             "invalid_params", "voxel_budget")
    rejected(sculpt.SCULPT_REMESH, {"target": obj_ref}, "invalid_params", "missing_persistence")
    rejected(sculpt.SCULPT_REMESH, {"target": obj_ref, "persistence": "keep_live"},
             "invalid_params", "wrong_persistence")
    empty_mesh = bpy.data.meshes.new("EmptyMesh")
    empty_ob = link_object("EmptyObject", empty_mesh)
    resources.adopt(empty_mesh, "mesh", scene=scene)
    empty_ref = resources.adopt(empty_ob, "object", scene=scene)
    rejected(sculpt.SCULPT_REMESH, {"target": empty_ref, "persistence": "bake"}, "unsupported", "empty_mesh_remesh")
    rejected(sculpt.SCULPT_MULTIRES, {"target": empty_ref, "levels": 2, "persistence": "keep_live"},
             "unsupported", "empty_mesh_multires")
    plain = bpy.data.objects.new("PlainEmpty", None)
    scene.collection.objects.link(plain)
    plain_ref = resources.adopt(plain, "object", scene=scene)
    rejected(sculpt.SCULPT_REMESH, {"target": plain_ref, "persistence": "bake"}, "unsupported", "non_mesh_object")
    shared_mesh = cube_mesh("SharedMesh")
    link_object("SharedA", shared_mesh)
    shared_b = link_object("SharedB", shared_mesh)
    resources.adopt(shared_mesh, "mesh", scene=scene)
    shared_ref = resources.adopt(shared_b, "object", scene=scene)
    assert shared_mesh.users == 2
    rejected(sculpt.SCULPT_REMESH, {"target": shared_ref, "persistence": "bake"}, "scope_conflict", "shared_mesh")
    mod_mesh = cube_mesh("ModMesh")
    mod_ob = link_object("ModObject", mod_mesh)
    resources.adopt(mod_mesh, "mesh", scene=scene)
    mod_ref = resources.adopt(mod_ob, "object", scene=scene)
    mod_ob.modifiers.new("Bevel", "BEVEL")
    rejected(sculpt.SCULPT_REMESH, {"target": mod_ref, "persistence": "bake"}, "unsupported", "existing_modifier")
    resource_scope = {
        "id": "session-1",
        "kind": "resources",
        "resources": [obj_ref["id"], mesh_ref["id"]],
    }
    scoped = sculpt.execute_write(
        sculpt.SCULPT_REMESH,
        {"target": obj_ref, "persistence": "bake"},
        trusted(scope=resource_scope),
        scene=scene,
        algorithm=MatureAlgorithm(),
    )
    expect_rejected("scope_forbidden", scoped)
    checks["non_exclusive_scope"] = "scope_forbidden"
    assert len(cube.vertices) == 8 and len(ob.modifiers) == 0
    return {"rejections": checks, "scene_unchanged": True}


def coordination_blocks_conflicting_writer_then_recovers():
    reset()
    scene, cube, _ob, mesh_ref, obj_ref = adopt_cube("CoordMesh", "CoordObject")
    context = trusted()
    params = {"target": obj_ref, "voxel_size": 0.25, "persistence": "bake"}
    plan = sculpt.build_write_plan(sculpt.SCULPT_REMESH, params, context, scene=scene)
    lease = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, plan)
    assert lease["ok"] is True
    try:
        blocked = sculpt.execute_write(sculpt.SCULPT_REMESH, params, context, scene=scene, algorithm=MatureAlgorithm())
    finally:
        guarded_write._COORDINATOR.release(lease["token"])
    expect_rejected("scope_conflict", blocked)
    assert blocked["targets"] == [obj_ref]
    assert checkpoint_clean(scene) and len(cube.vertices) == 8
    recovered = sculpt.execute_write(sculpt.SCULPT_REMESH, params, context, scene=scene, algorithm=MatureAlgorithm())
    assert recovered["ok"] is True and recovered["committed"] is True and recovered["complete"] is True
    assert len(cube.vertices) > 8 and checkpoint_clean(scene)
    return {
        "conflict": blocked["failure"]["code"],
        "lease_released": True,
        "post_release_ok": True,
        "vertices_after": len(cube.vertices),
        "mesh_id": mesh_ref["id"],
    }


def compensates_post_write_failure_and_retries():
    reset()
    scene, mesh, _ob, mesh_ref, obj_ref = adopt_cube("RecoveryMesh", "RecoveryObject")
    pre_obj_digest = checkpoint.resource_digest(obj_ref, scene=scene)
    pre_mesh_digest = checkpoint.resource_digest(mesh_ref, scene=scene)
    context = trusted()
    params = {"target": obj_ref, "voxel_size": 0.25, "persistence": "bake"}

    class FailAfterMutation(MatureAlgorithm):
        def sculpt_remesh(self, **kwargs):
            super().sculpt_remesh(**kwargs)
            assert len(mesh.vertices) > 8
            raise RuntimeError("simulated post-write failure")

    result = sculpt.execute_write(
        sculpt.SCULPT_REMESH, params, context, scene=scene, algorithm=FailAfterMutation()
    )
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False
    assert result["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": False,
        "recovery": "compensated",
    }, result["failure"]
    assert result["targets"] == [obj_ref]
    assert len(mesh.vertices) == 8 and len(mesh.polygons) == 6
    assert checkpoint.resource_digest(mesh_ref, scene=scene) == pre_mesh_digest
    assert checkpoint.resource_digest(obj_ref, scene=scene) == pre_obj_digest
    assert resources.resolve(obj_ref, scene=scene).ref == obj_ref
    assert resources.resolve(mesh_ref, scene=scene).ref == mesh_ref
    assert checkpoint_clean(scene) and recovery.tainted_resources(scene=scene) == []
    retried = sculpt.execute_write(sculpt.SCULPT_REMESH, params, context, scene=scene, algorithm=MatureAlgorithm())
    assert retried["ok"] is True and retried["committed"] is True and len(mesh.vertices) > 8
    assert checkpoint_clean(scene)
    return {
        "compensated": True,
        "restored_vertices": 8,
        "restored_digest": pre_mesh_digest[:12],
        "retry_vertices": len(mesh.vertices),
        "retry_ok": True,
    }


def marks_needs_recovery_then_reevidences():
    reset()
    scene, mesh, _ob, mesh_ref, obj_ref = adopt_cube("AdvanceMesh", "AdvanceObject")
    context = trusted()
    params = {"target": obj_ref, "voxel_size": 0.25, "persistence": "bake"}
    real_observe = observe.observe

    def observe_after_external_advance(ref, view="evaluated", *, scene=None, include_normals=True):
        current_mesh = resources.resolve(mesh_ref, scene=scene, check_revision=False).ref
        revisions.commit_change(current_mesh, ["vertices"], scene=scene)
        return real_observe(ref, view, scene=scene, include_normals=include_normals)

    observe.observe = observe_after_external_advance
    try:
        result = sculpt.execute_write(
            sculpt.SCULPT_REMESH, params, context, scene=scene, algorithm=MatureAlgorithm()
        )
    finally:
        observe.observe = real_observe
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False
    assert result["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": True,
        "recovery": "needs_recovery",
    }, result["failure"]
    assert result["targets"] == [obj_ref]
    state = recovery_state(scene)
    assert len(state["checkpoints"]) == 1 and len(state["taints"]) >= 1
    assert recovery.tainted_resources(scene=scene) != []
    live_obj = resources.resolve(obj_ref, scene=scene, check_revision=False).ref
    live_mesh = resources.resolve(mesh_ref, scene=scene, check_revision=False).ref
    assert live_mesh["revision"] == mesh_ref["revision"] + 2 and len(mesh.vertices) > 8
    expect_modeling_error(
        "modeling_recovery_required", lambda: observe.observe(live_obj, "evaluated", scene=scene)
    )
    expect_modeling_error(
        "modeling_recovery_required", lambda: recovery.assert_resource_writable(live_mesh, scene=scene)
    )
    entry = next(iter(state["taints"].values()))
    scope = {
        "actor_id": entry["actor_id"],
        "task_id": entry["task_id"],
        "resources": sorted({obj_ref["id"], mesh_ref["id"]}),
    }
    digests = {
        live_obj["id"]: checkpoint.resource_digest(live_obj, scene=scene),
        live_mesh["id"]: checkpoint.resource_digest(live_mesh, scene=scene),
    }
    resolved = recovery.resolve_recovery(
        scope,
        [live_obj, live_mesh],
        mode="reevidenced",
        evidence_digests=digests,
        reason="reconciled after controlled failure",
        scene=scene,
    )
    assert resolved["ok"] is True and resolved["remaining"] == []
    assert recovery.tainted_resources(scene=scene) == [] and checkpoint_clean(scene)
    recovery.assert_resource_writable(live_mesh, scene=scene)
    observed = observe.observe(live_obj, "evaluated", scene=scene)
    assert observed["digest"] and observed["revisions"][live_mesh["id"]]["revision"] == live_mesh["revision"]
    return {
        "needs_recovery": True,
        "tainted_before": sorted(state["taints"]),
        "resolved": resolved["resolved"],
        "remaining_taints": resolved["remaining"],
        "observed_digest": observed["digest"][:12],
    }


def protected_remesh_context():
    from dsh_blender_runtime.modeling.actions import protected_adapters

    cases = []
    for with_active in (True, False):
        for outcome in ("committed", "rejected_before_write", "compensated"):
            reset()
            scene, mesh, target, mesh_ref, obj_ref = adopt_cube("Remesh", "Target")
            previous = link_object("Previous", cube_mesh("PreviousMesh"))
            other = link_object("Other", cube_mesh("OtherMesh"))
            bpy.context.view_layer.update()
            previous.select_set(True)
            other.select_set(True)
            active = previous if with_active else None
            bpy.context.view_layer.objects.active = active
            selected = {previous, other}
            assert set(bpy.context.selected_objects) == selected and not target.select_get()
            args = {"target": obj_ref, "persistence": "bake", "voxel_size": 0.25}
            if outcome == "rejected_before_write":
                args.update(voxel_size=0.01, max_cells=1000)
            observed = []
            real_observe = observe.observe

            def fail_observation(*args, **kwargs):
                observed.append(len(mesh.vertices))
                raise RuntimeError("fail observation after voxel remesh")

            if outcome == "compensated":
                observe.observe = fail_observation
            try:
                result = protected_adapters.execute(sculpt.SCULPT_REMESH, args, trusted(), scene=scene)
            finally:
                observe.observe = real_observe
            assert bpy.context.view_layer.objects.active == active
            assert set(bpy.context.selected_objects) == selected and not target.select_get()
            assert checkpoint_clean(scene) and recovery.tainted_resources(scene=scene) == []
            if outcome == "committed":
                assert result["ok"] and result["committed"] and len(mesh.vertices) > 8, result
            else:
                if outcome == "rejected_before_write":
                    expect_rejected("invalid_params", result)
                else:
                    assert len(observed) == 1 and observed[0] > 8, observed
                    assert not result["ok"] and result["failure"]["recovery"] == "compensated", result
                assert len(mesh.vertices) == 8 and resources.resolve(mesh_ref, scene=scene).ref == mesh_ref
            cases.append([active.name if active else None, sorted(item.name for item in selected), outcome])
    return cases


def protected_direction_geometry():
    from dsh_blender_runtime.modeling.actions import protected_adapters

    reset()
    scene, mesh, obj, mesh_ref, obj_ref = adopt_cube("ProtectedMesh", "Protected")
    old = link_object("Legacy", cube_mesh("LegacyMesh"))
    strokes = [
        {"points": [[0, 0, 0]], "radius": 0.5, "strength": 0.8, "direction": [3, -4, 0]},
        {"points": [[0.06, -0.08, 0]], "radius": 0.08, "strength": 1, "direction": [0, 0, -2]},
        {"points": [[1, 1, 1]], "radius": 0.4},
    ]
    legacy = json.loads(mature_sculpt.sculpt_apply(object=old.name, strokes=strokes, use_mask=False))
    assert legacy["ok"] and len(legacy["results"][0]["strokes"]) == 3
    expected = [tuple(v.co) for v in old.data.vertices]
    # The second dab only reaches vertex 0 after the first has moved it along [3, -4, 0].
    assert all(abs(x - y) < 1e-6 for x, y in zip(expected[0], (0.06, -0.08, -0.02))), expected[0]
    assert expected[6] != CUBE_VERTS[6]
    args = {"target": obj_ref, "persistence": "bake", "strokes": strokes, "use_mask": False}
    original = json.dumps(args, sort_keys=True)
    denied = trusted(scope={"id": "session-1", "kind": "resources", "resources": [obj_ref["id"], mesh_ref["id"]]})
    expect_rejected("scope_forbidden", protected_adapters.execute(sculpt.SCULPT_DISPLACE, args, denied, scene=scene))
    assert [tuple(v.co) for v in mesh.vertices] == CUBE_VERTS and checkpoint_clean(scene)
    result = protected_adapters.execute(sculpt.SCULPT_DISPLACE, args, trusted(), scene=scene)
    assert result["ok"] and result["committed"] and result["complete"], result
    assert json.dumps(args, sort_keys=True) == original
    assert [tuple(v.co) for v in mesh.vertices] == expected
    assert [tuple(p.vertices) for p in mesh.polygons] == CUBE_FACES and obj.data == mesh
    plan = result["plan"]
    assert plan["intent"] == result["intent"] and plan["intent"]["targets"] == [obj_ref]
    assert plan["exclusive_scope"] and plan["requires_checkpoint"] and result["verification"]["checkpoint_removed"]
    assert set(plan["writes"]) == set(plan["affected"]) == {obj_ref["id"], mesh_ref["id"]}
    params = plan["intent"]["parameters"]
    assert params["use_mask"] is False and len(params["strokes"]) == len(strokes)
    for actual, requested in zip(params["strokes"], strokes):
        assert all(actual[k] == v for k, v in requested.items())
    assert "direction" not in params["strokes"][2]
    assert result["sculpt"]["topology_preserved"] and result["sculpt"]["changed_vertices"] == 3
    for ref in (obj_ref, mesh_ref):
        current = resources.resolve(ref, scene=scene, check_revision=False).ref
        assert current["revision"] == ref["revision"] + 1 and current in result["affected"]
    assert checkpoint_clean(scene)
    return {"legacy_vertex": expected[0], "protected_vertex": tuple(mesh.vertices[0].co), "matched_vertices": len(expected)}


def protected_invalid_later_stroke():
    from dsh_blender_runtime.modeling.actions import protected_adapters

    reset()
    scene, mesh, _obj, mesh_ref, obj_ref = adopt_cube("ValidationMesh", "Validation")
    first = {"points": [[0, 0, 0]], "radius": 0.5}
    args = {"target": obj_ref, "persistence": "bake"}
    before = checkpoint.resource_digest(mesh_ref, scene=scene)
    for invalid in ({"direction": [0, 0, 0]}, {"direction": [0, True, 1]}, {"radius": 1e-7}):
        args["strokes"] = [first, {**first, **invalid}]
        result = protected_adapters.execute(sculpt.SCULPT_DISPLACE, args, trusted(), scene=scene)
        expect_rejected("invalid_params", result)
        assert [tuple(v.co) for v in mesh.vertices] == CUBE_VERTS, (invalid, tuple(mesh.vertices[0].co))
        assert checkpoint.resource_digest(mesh_ref, scene=scene) == before
        assert resources.resolve(obj_ref, scene=scene).ref == obj_ref
        assert resources.resolve(mesh_ref, scene=scene).ref == mesh_ref and checkpoint_clean(scene)
    return {"invalid_second_strokes": 3, "first_stroke_applied": False}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "voxel_remesh_public_path": voxel_remesh_public_path,
        "multires_public_path": multires_public_path,
        "displace_public_path": displace_public_path,
        "rejects_unsuitable_targets_and_scopes": rejects_unsuitable_targets_and_scopes,
        "coordination_blocks_conflicting_writer_then_recovers": coordination_blocks_conflicting_writer_then_recovers,
        "compensates_post_write_failure_and_retries": compensates_post_write_failure_and_retries,
        "marks_needs_recovery_then_reevidences": marks_needs_recovery_then_reevidences,
        "protected_remesh_context": protected_remesh_context,
        "protected_invalid_later_stroke": protected_invalid_later_stroke,
        "protected_direction_geometry": protected_direction_geometry,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("SCULPT_ADAPTERS_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("SCULPT_ADAPTERS " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
