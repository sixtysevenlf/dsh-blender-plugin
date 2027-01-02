"""Real Blender 4.2 evaluation action: read-only bound evidence, independent verdict and rejections."""

import hashlib
import json
import re
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, recovery, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import action, assessment_policy  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import evidence as ee  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

PACK_DIGEST = "fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a"
OBSERVATION_KEYS = {"target", "view", "revisions", "digest", "coverage", "data"}
COMPACT_DATA_KEYS = {"space", "counts", "bounds", "empty"}
LARGE_KEYS = ("vertices", "edges", "faces", "material_indices", "normals")
BUNDLE_KEYS = {"type", "version", "role", "digest", "payload_json", "record", "binding"}
RECORD_KEYS = {
    "id",
    "kind",
    "ref",
    "digest",
    "resources",
    "ruleVersion",
    "acceptanceVersion",
    "coverage",
}
BINDING_KEYS = {
    "rule_version",
    "revisions",
    "extractor_versions",
    "coverage",
    "geometry_sha256",
    "verdict_digest",
}
ID_RE = re.compile(r"^[A-Za-z0-9._:-]+$")
DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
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
SHEET_VERTS = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0)]
SHEET_FACES = [(0, 1, 2, 3)]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def mesh_object(name, vertices, faces):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    mesh_ref = resources.adopt(mesh, "mesh", scene=bpy.context.scene)
    obj_ref = resources.adopt(ob, "object", scene=bpy.context.scene)
    return ob, obj_ref, mesh_ref


def scene_snapshot(ob, mesh, obj_ref, mesh_ref):
    return {
        "scene_items": dict(bpy.context.scene.items()),
        "object": {
            "name": ob.name,
            "location": list(ob.location),
            "rotation": list(ob.rotation_euler),
            "scale": list(ob.scale),
            "custom": dict(ob.items()),
        },
        "mesh": {
            "name": mesh.name,
            "vertices": [tuple(round(float(axis), 6) for axis in vertex.co) for vertex in mesh.vertices],
            "polygons": [tuple(polygon.vertices) for polygon in mesh.polygons],
            "custom": dict(mesh.items()),
        },
        "counts": (
            len(bpy.data.objects),
            len(bpy.data.meshes),
            len(bpy.data.materials),
            len(bpy.data.node_groups),
        ),
        "refs": (
            resources.resolve(obj_ref, scene=bpy.context.scene, check_revision=True).ref,
            resources.resolve(mesh_ref, scene=bpy.context.scene, check_revision=True).ref,
        ),
    }


def assert_rejected(result, code, *, targets=None):
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False
    assert result["affected"] == [] and result["observations"] == [] and result["artifacts"] == []
    assert result["persistence"] is None
    assert set(result["failure"]) == {"code", "scene_changed", "recovery"}
    assert result["failure"] == {
        "code": code,
        "scene_changed": False,
        "recovery": "rejected_before_write",
    }
    assert "assessment" not in result
    if targets is not None:
        assert result["targets"] == targets
    json.dumps(result, allow_nan=False, ensure_ascii=False)


def assert_evidence_bundle(bundle_dict, *, role, version, pack):
    assert set(bundle_dict) == BUNDLE_KEYS
    assert bundle_dict["type"] == ee.EVALUATION_EVIDENCE_TYPE
    assert bundle_dict["version"] == ee.EVALUATION_EVIDENCE_VERSION
    assert bundle_dict["role"] == role
    assert DIGEST_RE.fullmatch(bundle_dict["digest"])
    payload = json.loads(bundle_dict["payload_json"])
    assert ev.canonical_json(payload) == bundle_dict["payload_json"]
    assert hashlib.sha256(bundle_dict["payload_json"].encode("utf-8")).hexdigest() == bundle_dict["digest"]
    assert set(bundle_dict["record"]) == RECORD_KEYS
    assert set(bundle_dict["binding"]) == BINDING_KEYS
    assert bundle_dict["record"]["ref"] == ee.evidence_ref(role, bundle_dict["digest"])
    bundle = ee.EvaluationEvidenceBundle.from_dict(bundle_dict)
    assert bundle.to_dict() == bundle_dict
    assert bundle.rule_version == pack.version
    assert bundle.record["kind"] == ("observation" if role == "observation" else "receipt")
    assert bundle.record["ruleVersion"] == pack.version.token
    assert bundle.record["acceptanceVersion"] == version
    assert bundle.record["coverage"] == bundle_dict["binding"]["coverage"]
    assert bundle.record["coverage"] in ("complete", "partial", "unavailable")
    assert ID_RE.fullmatch(bundle.record["id"])
    assert ("-a%d-" % version) in bundle.record["id"]
    assert pack.version.version in bundle.record["id"]
    assert bundle_dict["binding"]["rule_version"] == pack.version.to_dict()
    assert bundle_dict["binding"]["coverage"] in ("complete", "partial", "unavailable")
    evidence_refs = [entry.to_dict() for entry in bundle.revisions.entries]
    entries = bundle_dict["binding"]["revisions"]["entries"]
    assert entries == evidence_refs
    assert all(ID_RE.fullmatch(entry["id"]) and UUID_RE.fullmatch(entry["id"]) for entry in entries)
    assert [entry["id"] for entry in entries] == sorted(entry["id"] for entry in entries)
    assert bundle_dict["record"]["resources"] == [entry.to_ledger_stamp() for entry in bundle.revisions.entries]
    extractors = bundle_dict["binding"]["extractor_versions"]
    assert extractors and [
        (item["extractor_id"], item["version"]) for item in extractors
    ] == sorted((item["extractor_id"], item["version"]) for item in extractors)
    return bundle, payload


def assert_host_delivery_contract(result, geometry_payload, verdict_payload):
    """The Host 1.31 delivery bridge consumes exactly these real assessment fields."""
    assert DIGEST_RE.fullmatch(geometry_payload["digest"])
    assert geometry_payload["coverage"]["status"] == "complete"
    results = verdict_payload["results"]
    assert isinstance(results, list) and results
    required_rules = verdict_payload["required_rules"]
    assert isinstance(required_rules, list) and required_rules
    assert all(isinstance(rule, str) and rule for rule in required_rules)
    assert isinstance(verdict_payload["required_coverage"], list)
    result_finding_ids = []
    for item in results:
        assert set(item) == {"rule_id", "outcome", "coverage", "findings"}
        assert item["outcome"] in ("pass", "fail", "degraded")
        assert item["coverage"]["status"] in ("complete", "partial", "unavailable")
        for finding in item["findings"]:
            assert set(finding) == {"finding_id", "rule_id", "code", "message", "locator"}
            result_finding_ids.append(finding["finding_id"])
    declared = [finding["finding_id"] for finding in verdict_payload["findings"]]
    assert sorted(result_finding_ids) == sorted(declared)
    state = verdict_payload["state"]
    delivery = result["assessment"]["delivery"]
    coverage_status = verdict_payload["coverage"]["status"]
    if state == "degraded":
        assert coverage_status != "complete" and delivery != "released"
    if coverage_status != "complete":
        assert delivery != "released"
    if delivery == "released":
        assert state in ("pass", "fail") and coverage_status == "complete"


def assert_observation(result, target, *, expected_counts, expected_empty=False):
    assert len(result["observations"]) == 1
    observation = result["observations"][0]
    assert set(observation) == OBSERVATION_KEYS
    assert observation["target"] == target and observation["view"] == "evaluated"
    assert observation["coverage"] == "complete"
    assert DIGEST_RE.fullmatch(observation["digest"])
    revisions_map = observation["revisions"]
    assert isinstance(revisions_map, dict) and revisions_map.get(target["id"]) == target["revision"]
    for resource_id, revision in revisions_map.items():
        assert UUID_RE.fullmatch(resource_id)
        assert isinstance(revision, int) and not isinstance(revision, bool) and revision >= 1
    data = observation["data"]
    assert set(data) == COMPACT_DATA_KEYS
    for key in LARGE_KEYS:
        assert key not in data, "large geometry leaked into compact observation: " + key
    assert data["space"] == "world"
    assert data["empty"] is expected_empty
    for key, value in expected_counts.items():
        assert data["counts"].get(key) == value, (key, data["counts"])
    return observation


def assert_success(result, target, *, task_id, version, expected_counts, expected_empty=False):
    assert result["ok"] is True and result["committed"] is False and result["complete"] is True
    assert result["failure"] is None and result["affected"] == [] and result["persistence"] is None
    assert result["targets"] == [target]
    assert set(result) == {
        "ok",
        "committed",
        "complete",
        "targets",
        "affected",
        "persistence",
        "observations",
        "artifacts",
        "failure",
        "assessment",
    }
    observation = assert_observation(result, target, expected_counts=expected_counts, expected_empty=expected_empty)
    assessment = result["assessment"]
    assert set(assessment) == {"task_id", "acceptance_version", "geometry", "verdict", "delivery"}
    assert assessment["task_id"] == task_id and assessment["acceptance_version"] == version
    assert assessment["delivery"] in ("blocked", "deferred", "released")
    pack, _policy = assessment_policy.load_assessment_policy()
    assert pack.version.digest == PACK_DIGEST
    geometry, geometry_payload = assert_evidence_bundle(
        assessment["geometry"], role="observation", version=version, pack=pack
    )
    verdict, verdict_payload = assert_evidence_bundle(
        assessment["verdict"], role="verdict", version=version, pack=pack
    )
    target_ref = ev.ResourceRef.from_dict(target)
    for bundle in (geometry, verdict):
        assert bundle.revisions.get(target["id"]) == target_ref
    assert geometry.extractors == (action.GEOMETRY_EXTRACTOR,)
    assert action.GEOMETRY_EXTRACTOR.token == "observe-evaluated:4.6"
    assert geometry.coverage.value == "complete"
    assert geometry_payload["observation_id"] == geometry.evidence_id
    assert geometry_payload["target"] == target and geometry_payload["view"] == "evaluated"
    assert geometry_payload["digest"] == observation["digest"]
    assert geometry_payload["extractor"] == action.GEOMETRY_EXTRACTOR.to_dict()
    assert geometry_payload["coverage"]["status"] == "complete"
    assert geometry_payload["data"]["counts"] == observation["data"]["counts"]
    assert "vertices" in geometry_payload["data"] and "faces" in geometry_payload["data"]
    expected_revisions = {entry.id: entry.revision for entry in geometry.revisions.entries}
    assert observation["revisions"] == expected_revisions
    assert verdict.coverage.value in ("partial", "unavailable")
    assert verdict_payload["state"] in ("pass", "fail", "degraded")
    assert_host_delivery_contract(result, geometry_payload, verdict_payload)
    artifacts = result["artifacts"]
    assert len(artifacts) == 2
    by_kind = {}
    for artifact in artifacts:
        assert set(artifact) == {"id", "kind", "reference"}
        assert ID_RE.fullmatch(artifact["id"]) and ID_RE.fullmatch(artifact["reference"])
        assert artifact["kind"] in ("observation", "artifact", "receipt", "image")
        by_kind[artifact["kind"]] = artifact
    assert by_kind["observation"] == {
        "id": geometry.evidence_id,
        "kind": "observation",
        "reference": geometry.digest,
    }
    assert by_kind["receipt"] == {
        "id": verdict.evidence_id,
        "kind": "receipt",
        "reference": verdict.digest,
    }
    return geometry, verdict, geometry_payload, verdict_payload


def base_bundle_and_readonly_case():
    reset()
    ob, obj_ref, mesh_ref = mesh_object("EvalCube", CUBE_VERTS, CUBE_FACES)
    other_mesh = bpy.data.meshes.new("UnrelatedSecretMesh")
    other_mesh.from_pydata([(0.0, 0.0, 0.0)], [], [])
    other_mesh.update()
    other = bpy.data.objects.new("UnrelatedSecretObject", other_mesh)
    other["secret_note"] = "plaintext-secret-should-not-copy"
    bpy.context.scene.collection.objects.link(other)
    before = scene_snapshot(ob, bpy.data.meshes[ob.data.name], obj_ref, mesh_ref)
    value = {"target": dict(obj_ref), "task_id": "task-eval-base", "acceptance_version": 1}
    value_copy = json.loads(json.dumps(value))
    result = action.execute_read(value, scene=bpy.context.scene)
    assert value == value_copy
    from dsh_blender_runtime.modeling.actions import dispatch

    trusted = {
        "caller": {"id": "evaluation-probe", "role": "main"},
        "session": {"id": "evaluation-probe", "active": True, "authorized": True},
    }
    with dispatch.bound_call(trusted):
        routed = dispatch.execute("modeling_evaluate", value)
    assert routed["ok"] is True, routed.get("failure")
    for key in ("geometry", "verdict"):
        stored = routed["assessment"][key]
        assert stored["payload_json"] == result["assessment"][key]["payload_json"], key
        assert ee.EvaluationEvidenceBundle.from_dict(stored).digest == stored["digest"]
    geometry, verdict, geometry_payload, verdict_payload = assert_success(
        result,
        obj_ref,
        task_id="task-eval-base",
        version=1,
        expected_counts={
            "vertices": 8,
            "edges": 12,
            "faces": 6,
            "triangles": 12,
            "boundary_edges": 0,
            "loose_edges": 0,
            "objects": 1,
            "instances": 0,
        },
    )
    text = json.dumps(result, allow_nan=False, ensure_ascii=False, sort_keys=True)
    assert "UnrelatedSecretObject" not in text
    assert "UnrelatedSecretMesh" not in text
    assert "plaintext-secret-should-not-copy" not in text
    assert result["observations"][0]["data"]["bounds"] == {
        "min": [0.0, 0.0, 0.0],
        "max": [1.0, 1.0, 1.0],
        "size": [1.0, 1.0, 1.0],
    }
    assert len(geometry_payload["data"]["vertices"]) == 8
    assert len(geometry_payload["data"]["edges"]) == 12
    assert len(geometry_payload["data"]["faces"]) == 6
    assert len(geometry_payload["data"]["normals"]["vertex"]) == 8
    assert len(geometry_payload["data"]["normals"]["face"]) == 6
    assert geometry_payload["data"]["empty"] is False
    assert geometry_payload["revisions"]["entries"]
    assert verdict_payload["state"] == vd.VerdictState.DEGRADED.value
    assert verdict_payload["findings"] == []
    assert verdict.coverage.value == "partial"
    assert result["assessment"]["delivery"] == "blocked"
    gaps = {(gap["domain"], gap["reason"]) for gap in verdict_payload["coverage"]["gaps"]}
    assert ("budget", "budget-requirement-missing") in gaps
    assert ("self-intersection", "not-implemented") in gaps
    assert ("normal-vectors", "not-implemented") in gaps
    assert ("edge-flow-continuity", "not-implemented") in gaps
    assert ("subdivision-support", "uncalibrated") in gaps
    assert [item.to_dict() for item in verdict.extractors] == [
        {"extractor_id": "topology-advanced", "version": "1"},
        {"extractor_id": "topology-core", "version": "1"},
    ]
    assert geometry.staleness(
        current_revisions=geometry.revisions, current_rule_version=geometry.rule_version
    ) == ()
    assert verdict.staleness(
        current_revisions=verdict.revisions, current_rule_version=verdict.rule_version
    ) == ("coverage-incomplete",)
    assert geometry.digest != result["observations"][0]["digest"]
    mesh = bpy.data.meshes[ob.data.name]
    assert scene_snapshot(ob, mesh, obj_ref, mesh_ref) == before
    assert resources.resolve(obj_ref, scene=bpy.context.scene, check_revision=True).ref == obj_ref
    assert resources.resolve(mesh_ref, scene=bpy.context.scene, check_revision=True).ref == mesh_ref
    assert recovery.list_recovery_states(scene=bpy.context.scene)["status"] == "clean"
    direct = observe.observe(obj_ref, "evaluated", scene=bpy.context.scene)
    assert direct["digest"] == result["observations"][0]["digest"]

    repeated = action.execute_read(
        {"target": dict(obj_ref), "task_id": "task-eval-base", "acceptance_version": 1},
        scene=bpy.context.scene,
    )
    repeated_geometry, repeated_verdict, repeated_payload, _ = assert_success(
        repeated,
        obj_ref,
        task_id="task-eval-base",
        version=1,
        expected_counts={"vertices": 8, "edges": 12, "faces": 6, "triangles": 12, "boundary_edges": 0},
    )
    assert repeated_geometry.digest == geometry.digest
    assert repeated_geometry.evidence_id == geometry.evidence_id
    assert repeated_verdict.digest == verdict.digest
    assert repeated_verdict.evidence_id == verdict.evidence_id
    assert repeated["observations"][0]["digest"] == result["observations"][0]["digest"]
    assert repeated["assessment"]["geometry"]["digest"] == result["assessment"]["geometry"]["digest"]
    assert repeated_payload["digest"] == geometry_payload["digest"]
    assert scene_snapshot(ob, mesh, obj_ref, mesh_ref) == before
    return {
        "geometry_evidence_id": geometry.evidence_id,
        "verdict_evidence_id": verdict.evidence_id,
        "verdict_state": verdict_payload["state"],
        "delivery": result["assessment"]["delivery"],
        "result_json_chars": len(text),
        "payload_chars": len(result["assessment"]["geometry"]["payload_json"]),
        "verdict_payload_chars": len(result["assessment"]["verdict"]["payload_json"]),
    }


def open_sheet_no_purpose_guess_case():
    reset()
    _ob, sheet_ref, _mesh_ref = mesh_object("OpenSheet", SHEET_VERTS, SHEET_FACES)
    for extra in (
        {"purpose": "print"},
        {"requirements": {"requires_watertight_or_printable": True}},
        {"requires_watertight_or_printable": True},
        {"verdict": "pass"},
        {"rule_version": "evaluation-rules:v1:0"},
        {"role": "main"},
    ):
        bad = {"target": dict(sheet_ref), "task_id": "task-open", "acceptance_version": 1, **extra}
        assert_rejected(action.execute_read(bad, scene=bpy.context.scene), "invalid_params", targets=[])
    one = action.execute_read(
        {"target": dict(sheet_ref), "task_id": "task-open", "acceptance_version": 1}
    )
    geometry_one, verdict_one, payload_one, verdict_payload_one = assert_success(
        one,
        sheet_ref,
        task_id="task-open",
        version=1,
        expected_counts={"vertices": 4, "edges": 4, "faces": 1, "boundary_edges": 4},
    )
    assert verdict_payload_one["state"] == "degraded"
    assert verdict_payload_one["findings"] == []
    gaps = {(gap["domain"], gap["reason"]) for gap in verdict_payload_one["coverage"]["gaps"]}
    assert ("budget", "budget-requirement-missing") in gaps
    assert ("edge-flow-continuity", "not-implemented") in gaps
    assert one["assessment"]["delivery"] == "blocked"
    two = action.execute_read(
        {"target": dict(sheet_ref), "task_id": "task-open", "acceptance_version": 2}
    )
    geometry_two, verdict_two, payload_two, verdict_payload_two = assert_success(
        two,
        sheet_ref,
        task_id="task-open",
        version=2,
        expected_counts={"vertices": 4, "edges": 4, "faces": 1, "boundary_edges": 4},
    )
    assert payload_two["digest"] == payload_one["digest"]
    assert geometry_two.digest != geometry_one.digest
    assert geometry_two.evidence_id != geometry_one.evidence_id
    assert "-a1-" in geometry_one.evidence_id and "-a2-" in geometry_two.evidence_id
    assert verdict_two.evidence_id != verdict_one.evidence_id
    assert "-a1-" in verdict_one.evidence_id and "-a2-" in verdict_two.evidence_id
    assert geometry_one.record["acceptanceVersion"] == 1
    assert geometry_two.record["acceptanceVersion"] == 2
    assert geometry_two.extractors == geometry_one.extractors == (action.GEOMETRY_EXTRACTOR,)
    return {
        "verdict_state": verdict_payload_two["state"],
        "boundary_edges": one["observations"][0]["data"]["counts"]["boundary_edges"],
        "delivery": one["assessment"]["delivery"],
        "versioned_ids": [geometry_one.evidence_id, geometry_two.evidence_id],
    }


def modification_old_evidence_case():
    reset()
    ob, obj_ref, mesh_ref = mesh_object("MutableEvalCube", CUBE_VERTS, CUBE_FACES)
    old = action.execute_read(
        {"target": dict(obj_ref), "task_id": "task-mut", "acceptance_version": 1},
        scene=bpy.context.scene,
    )
    old_geometry, old_verdict, old_payload, _ = assert_success(
        old, obj_ref, task_id="task-mut", version=1, expected_counts={"vertices": 8, "faces": 6}
    )
    old_digest = old["observations"][0]["digest"]
    ob.location.x = 2.0
    new_ref = revisions.commit_change(obj_ref, ["location"], scene=bpy.context.scene)["target"]
    assert new_ref["revision"] == 2
    stale = action.execute_read(
        {"target": dict(obj_ref), "task_id": "task-mut", "acceptance_version": 1},
        scene=bpy.context.scene,
    )
    assert_rejected(stale, "modeling_revision_conflict", targets=[obj_ref])
    stale_version = action.execute_read(
        {"target": dict(obj_ref), "task_id": "task-mut", "acceptance_version": 2},
        scene=bpy.context.scene,
    )
    assert_rejected(stale_version, "modeling_revision_conflict", targets=[obj_ref])
    new = action.execute_read(
        {"target": dict(new_ref), "task_id": "task-mut", "acceptance_version": 2},
        scene=bpy.context.scene,
    )
    new_geometry, new_verdict, new_payload, _ = assert_success(
        new, new_ref, task_id="task-mut", version=2, expected_counts={"vertices": 8, "faces": 6}
    )
    assert new_payload["digest"] != old_payload["digest"]
    assert new["observations"][0]["digest"] != old_digest
    assert new_geometry.digest != old_geometry.digest
    assert new_geometry.evidence_id != old_geometry.evidence_id
    assert "-a1-" in old_geometry.evidence_id and "-a2-" in new_geometry.evidence_id
    assert "resource-revision" in old_geometry.staleness(
        current_revisions=new_geometry.revisions, current_rule_version=new_geometry.rule_version
    )
    assert "resource-revision" in old_verdict.staleness(
        current_revisions=new_verdict.revisions, current_rule_version=new_verdict.rule_version
    )
    assert old_geometry.revisions.get(obj_ref["id"]) == ev.ResourceRef.from_dict(obj_ref)
    assert new_geometry.revisions.get(new_ref["id"]) == ev.ResourceRef.from_dict(new_ref)
    assert old_geometry.revisions.get(mesh_ref["id"]) == ev.ResourceRef.from_dict(mesh_ref)
    assert resources.resolve(new_ref, scene=bpy.context.scene, check_revision=True).ref == new_ref
    return {
        "old_digest": old_digest,
        "new_digest": new["observations"][0]["digest"],
        "old_stale_reasons": list(
            old_geometry.staleness(
                current_revisions=new_geometry.revisions, current_rule_version=new_geometry.rule_version
            )
        ),
    }


def dependency_revision_case():
    reset()
    ob, obj_ref, mesh_ref = mesh_object("DependencyCube", CUBE_VERTS, CUBE_FACES)
    modifier = ob.modifiers.new("Bevel", "BEVEL")
    modifier.width = 0.1
    modifier.segments = 2
    modifier.limit_method = "ANGLE"
    modifier_ref = resources.adopt_modifier(ob, modifier, scene=bpy.context.scene)
    target_ref = revisions.commit_change(obj_ref, ["modifiers"], scene=bpy.context.scene)["target"]
    assert target_ref["revision"] == 2
    first = action.execute_read(
        {"target": dict(target_ref), "task_id": "task-dep", "acceptance_version": 1},
        scene=bpy.context.scene,
    )
    geometry_one, verdict_one, payload_one, _ = assert_success(
        first,
        target_ref,
        task_id="task-dep",
        version=1,
        expected_counts={"vertices": 56, "faces": 54, "triangles": 108, "boundary_edges": 0},
    )
    for bundle in (geometry_one, verdict_one):
        assert bundle.revisions.get(target_ref["id"]) == ev.ResourceRef.from_dict(target_ref)
        assert bundle.revisions.get(mesh_ref["id"]) == ev.ResourceRef.from_dict(mesh_ref)
        assert bundle.revisions.get(modifier_ref["id"]) == ev.ResourceRef.from_dict(modifier_ref)
    assert first["observations"][0]["revisions"][modifier_ref["id"]] == 1
    modifier.width = 0.25
    modifier_two = revisions.commit_change(modifier_ref, ["width"], scene=bpy.context.scene)["target"]
    assert modifier_two["id"] == modifier_ref["id"] and modifier_two["revision"] == 2
    assert resources.resolve(target_ref, scene=bpy.context.scene, check_revision=True).ref == target_ref
    second = action.execute_read(
        {"target": dict(target_ref), "task_id": "task-dep", "acceptance_version": 2},
        scene=bpy.context.scene,
    )
    geometry_two, verdict_two, payload_two, _ = assert_success(
        second,
        target_ref,
        task_id="task-dep",
        version=2,
        expected_counts={"vertices": 56, "faces": 54, "triangles": 108, "boundary_edges": 0},
    )
    assert geometry_two.revisions.get(modifier_ref["id"]) == ev.ResourceRef.from_dict(modifier_two)
    assert second["observations"][0]["revisions"][modifier_ref["id"]] == 2
    assert payload_two["digest"] != payload_one["digest"]
    assert geometry_two.digest != geometry_one.digest
    assert "resource-revision" in geometry_one.staleness(
        current_revisions=geometry_two.revisions, current_rule_version=geometry_two.rule_version
    )
    assert "resource-revision" in verdict_one.staleness(
        current_revisions=verdict_two.revisions, current_rule_version=verdict_two.rule_version
    )
    return {
        "modifier_ref": modifier_ref,
        "modifier_two": modifier_two,
        "first_digest": payload_one["digest"],
        "second_digest": payload_two["digest"],
    }


def empty_mesh_independent_verdict_case():
    reset()
    _ob, ref, _mesh_ref = mesh_object("EmptyEvalMesh", [], [])
    result = action.execute_read(
        {"target": dict(ref), "task_id": "task-empty", "acceptance_version": 1},
        scene=bpy.context.scene,
    )
    geometry, verdict, geometry_payload, verdict_payload = assert_success(
        result,
        ref,
        task_id="task-empty",
        version=1,
        expected_counts={"vertices": 0, "edges": 0, "faces": 0, "triangles": 0, "boundary_edges": 0},
        expected_empty=True,
    )
    assert geometry_payload["coverage"]["status"] == "complete"
    assert geometry_payload["data"]["empty"] is True
    assert result["observations"][0]["coverage"] == "complete"
    assert result["observations"][0]["data"]["empty"] is True
    assert geometry.coverage.value == "complete"
    assert verdict.coverage.value != "complete"
    assert verdict_payload["state"] == "fail"
    codes = [finding["code"] for finding in verdict_payload["findings"]]
    assert "evaluated_deliverable_empty" in codes
    assert result["assessment"]["delivery"] == "blocked"
    return {
        "state": verdict_payload["state"],
        "delivery": result["assessment"]["delivery"],
        "finding_codes": codes,
        "geometry_coverage": geometry.coverage.value,
        "verdict_coverage": verdict.coverage.value,
    }


def protected_evaluation_case():
    reset()
    _ob, ref, _mesh_ref = mesh_object("RiskEvalMesh", [], [])
    value = {"target": ref, "task_id": "task-risk", "acceptance_version": 1}
    context = {
        "caller": {"id": "test-session", "role": "main"},
        "session": {"id": "test-blender", "active": True, "authorized": True},
    }
    with dispatch.bound_call(context):
        baseline = dispatch.execute("modeling_evaluate", value)
    assert baseline["ok"] and baseline["assessment"]["delivery"] == "blocked"
    for field in ("decision", "grant", "public_keys", "user_accepted"):
        with dispatch.bound_call(context):
            assert dispatch.execute("modeling_evaluate", {**value, field: True})["failure"]["code"] == "invalid_params"
        with dispatch.bound_call({**context, field: True}):
            assert dispatch.execute("modeling_evaluate", value)["failure"]["code"] == "scope_forbidden"
    for target in ("web", "desktop"):
        unavailable = {"target": target, "user_id": None, "attempts": []}
        with dispatch.bound_call(context, evaluation=unavailable):
            result = dispatch.execute("modeling_evaluate", value)
        assessment = result["assessment"]
        assert assessment["verdict"] == baseline["assessment"]["verdict"]
        assert assessment["delivery"] == "blocked"
        disclosure = assessment["decision"]
        assert disclosure["decision_source"]["status"] == "unavailable"
        assert disclosure["decision_source"]["target"] == target
        row = disclosure["findings"][0]
        assert row["code"] == "evaluated_deliverable_empty" and row["risk"] == "high_risk"
        assert row["blocked"] and not row["accepted"]
    with dispatch.bound_call(context, evaluation={**unavailable, "user_accepted": True}):
        invalid = dispatch.execute("modeling_evaluate", value)["assessment"]
    assert invalid["delivery"] == "blocked" and invalid["verdict"] == baseline["assessment"]["verdict"]
    assert invalid["decision"]["audit"] == [{"outcome": "rejected", "reason": "invalid_context"}]
    with dispatch.bound_call(context, evaluation=unavailable):
        assert dispatch.execute("modeling_observe", {"targets": [ref], "view": "evaluated"})["failure"]["code"] == "scope_forbidden"
    return {"blocked": True, "source": "unavailable", "risk": row["risk"]}


def rejections_case():
    reset()
    ob, obj_ref, mesh_ref = mesh_object("RejectCube", CUBE_VERTS, CUBE_FACES)
    scene = bpy.context.scene
    assert_rejected(
        action.execute_read({"target": dict(mesh_ref), "task_id": "t", "acceptance_version": 1}, scene=scene),
        "invalid_params",
        targets=[],
    )
    bad_values = [
        None,
        [],
        "evaluation",
        {"target": dict(obj_ref), "task_id": "t"},
        {"target": dict(obj_ref), "acceptance_version": 1},
        {"task_id": "t", "acceptance_version": 1},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 1, "purpose": "print"},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 1, "requirements": {}},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 1, "verdict": "pass"},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 1, "rule": "x"},
        {"target": [obj_ref["id"], obj_ref["kind"], obj_ref["revision"], obj_ref["generation"]],
         "task_id": "t", "acceptance_version": 1},
        {"target": {**obj_ref, "extra": 1}, "task_id": "t", "acceptance_version": 1},
        {"target": {**obj_ref, "kind": "material"}, "task_id": "t", "acceptance_version": 1},
        {"target": {**obj_ref, "revision": 0}, "task_id": "t", "acceptance_version": 1},
        {"target": {**obj_ref, "revision": True}, "task_id": "t", "acceptance_version": 1},
        {"target": dict(obj_ref), "task_id": "", "acceptance_version": 1},
        {"target": dict(obj_ref), "task_id": "bad space", "acceptance_version": 1},
        {"target": dict(obj_ref), "task_id": "bad/slash", "acceptance_version": 1},
        {"target": dict(obj_ref), "task_id": 7, "acceptance_version": 1},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 0},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": -1},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": True},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 1.5},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": "1"},
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 9007199254740992},
    ]
    for bad in bad_values:
        assert_rejected(action.execute_read(bad, scene=scene), "invalid_params", targets=[])
    missing_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    missing = action.execute_read(
        {"target": dict(missing_ref), "task_id": "t", "acceptance_version": 1}, scene=scene
    )
    assert_rejected(missing, "modeling_resource_missing", targets=[missing_ref])
    ob.location.x = 1.0
    revisions.commit_change(obj_ref, ["location"], scene=scene)
    stale = action.execute_read(
        {"target": dict(obj_ref), "task_id": "t", "acceptance_version": 1}, scene=scene
    )
    assert_rejected(stale, "modeling_revision_conflict", targets=[obj_ref])
    empty = bpy.data.objects.new("NoGeometryEval", None)
    scene.collection.objects.link(empty)
    empty_ref = resources.adopt(empty, "object", scene=scene)
    incomplete = action.execute_read(
        {"target": dict(empty_ref), "task_id": "t", "acceptance_version": 1}, scene=scene
    )
    assert_rejected(incomplete, "modeling_coverage_incomplete", targets=[empty_ref])

    reset()
    _ob2, ref2, _mesh2 = mesh_object("RecoveryCube", CUBE_VERTS, CUBE_FACES)
    scope = {"actor_id": "actor-eval", "task_id": "task-eval", "resources": [ref2["id"]]}
    marked = recovery.mark_resource_needs_recovery(
        scope, [ref2], reason="evaluation test recovery", scene=bpy.context.scene
    )
    assert marked["ok"] is False and marked["recovery"] == "needs_recovery"
    blocked = action.execute_read(
        {"target": dict(ref2), "task_id": "task-eval", "acceptance_version": 1},
        scene=bpy.context.scene,
    )
    assert_rejected(blocked, "modeling_recovery_required", targets=[ref2])
    assert resources.resolve(ref2, scene=bpy.context.scene, check_revision=True).ref == ref2

    reset()
    _ob3, ref3, _mesh3 = mesh_object("UnapprovedCube", CUBE_VERTS, CUBE_FACES)
    original_loader = assessment_policy.load_assessment_policy

    def deny():
        raise ev.EvaluationValidationError("approval-missing", "packaged_policy.approval", "denied in test")

    assessment_policy.load_assessment_policy = deny
    try:
        unapproved = action.execute_read(
            {"target": dict(ref3), "task_id": "task-eval", "acceptance_version": 1},
            scene=bpy.context.scene,
        )
    finally:
        assessment_policy.load_assessment_policy = original_loader
    assert_rejected(unapproved, "unsupported", targets=[ref3])
    restored = action.execute_read(
        {"target": dict(ref3), "task_id": "task-eval", "acceptance_version": 1},
        scene=bpy.context.scene,
    )
    assert_success(restored, ref3, task_id="task-eval", version=1, expected_counts={"vertices": 8, "faces": 6})
    return {
        "invalid_cases": len(bad_values),
        "recovery_blocked": blocked["failure"]["code"],
        "unapproved_code": unapproved["failure"]["code"],
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "base_bundle_and_readonly": base_bundle_and_readonly_case,
        "open_sheet_no_purpose_guess": open_sheet_no_purpose_guess_case,
        "modification_old_evidence": modification_old_evidence_case,
        "dependency_revision": dependency_revision_case,
        "empty_mesh_independent_verdict": empty_mesh_independent_verdict_case,
        "protected_evaluation": protected_evaluation_case,
        "rejections": rejections_case,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EVALUATION_ACTION_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EVALUATION_ACTION " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
