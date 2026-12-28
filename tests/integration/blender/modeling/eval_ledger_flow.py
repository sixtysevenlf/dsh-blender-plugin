"""Real Blender 4.2 flow: formal 4.6/6.1/6.4 evaluation evidence into a SQLite ledger shape.

Runs in a fresh background Blender 4.2 process. Produces evaluated observations
through the formal 4.6 observer, judges them with the formal 6.1 verdict and 6.4
exception layer, converts them with the 6.9 Python adapter, and stores the resulting
ledger evidence records in a real SQLite database with the ledger schema. Also
demonstrates resource/rule staleness, re-evidencing and forged/override rejection.
"""

import json
import sqlite3
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import evidence as ee  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import exceptions as ex  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import rulepacks as rp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

RULEPACK = ROOT / "tests/fixtures/modeling/evaluation-rules-v1.json"
EXTRACTOR = ev.ExtractorVersion("observe-evaluated", "4.6")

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


def cube_mesh(name, faces=None):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES if faces is None else faces)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def observe_formal(obj_ref, observation_id):
    raw = observe.observe(obj_ref, "evaluated")
    observation = ee.observation_from_observe(raw, observation_id=observation_id, extractor=EXTRACTOR)
    return raw, observation


def passed_result():
    return vd.RuleResult.passed("topology.manifold", coverage=cov.Coverage.complete(["geometry"]))


def pass_verdict(pack, observation):
    return vd.judge(
        rule_pack=pack.version,
        observations=[observation],
        results=[passed_result()],
        required_rules=["topology.manifold"],
        required_coverage=["geometry"],
    )


def fail_verdict(pack, observation, boundary_edges):
    finding = vd.Finding(
        "finding-open-edge",
        "topology.manifold",
        "evaluated-boundary-edges-present",
        "evaluated mesh keeps boundary edges for an open display sheet",
        vd.Locator("edge", {"boundary_edges": boundary_edges}),
    )
    result = vd.RuleResult.failed(
        "topology.manifold", [finding], coverage=cov.Coverage.complete(["geometry"])
    )
    verdict = vd.judge(
        rule_pack=pack.version,
        observations=[observation],
        results=[result],
        required_rules=["topology.manifold"],
        required_coverage=["geometry"],
    )
    return verdict, finding


def expect_invalid(code, run):
    try:
        run()
    except ev.EvaluationValidationError as error:
        assert error.code == code, (error.code, code, error.detail)
        return error
    raise AssertionError("expected EvaluationValidationError " + code)


def check_closed_flow(pack):
    reset()
    mesh = cube_mesh("ClosedMesh")
    ob = link_object("ClosedObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    raw, observation = observe_formal(obj_ref, "eval-obs-closed")
    assert raw["data"]["counts"]["boundary_edges"] == 0
    assert observation.coverage.status is cov.CoverageStatus.COMPLETE
    assert observation.revisions.get(obj_ref["id"]) == ev.ResourceRef.from_dict(obj_ref)
    assert observation.revisions.get(mesh_ref["id"]) == ev.ResourceRef.from_dict(mesh_ref)
    verdict = pass_verdict(pack, observation)
    assert verdict.state is vd.VerdictState.PASS
    obs_bundle = ee.observation_evidence(
        observation, pack.version, evidence_id="eval-obs-closed", acceptance_version=1
    )
    verdict_bundle = ee.verdict_evidence(
        verdict, evidence_id="eval-verdict-closed", acceptance_version=1
    )
    for bundle in (obs_bundle, verdict_bundle):
        raw_bundle = bundle.to_dict()
        assert raw_bundle["type"] == ee.EVALUATION_EVIDENCE_TYPE
        assert raw_bundle["version"] == ee.EVALUATION_EVIDENCE_VERSION
        assert ee.EvaluationEvidenceBundle.from_dict(raw_bundle) == bundle
        record = raw_bundle["record"]
        assert record["ref"] == ee.evidence_ref(bundle.role, bundle.digest)
        assert record["digest"] == bundle.digest
        assert record["ruleVersion"] == pack.version.token
        assert record["acceptanceVersion"] == 1
        assert record["coverage"] == "complete"
        assert record["resources"] == [entry.to_ledger_stamp() for entry in bundle.revisions.entries]
        assert bundle.staleness(
            current_revisions=bundle.revisions, current_rule_version=pack.version
        ) == ()
    assert obs_bundle.record["kind"] == "observation"
    assert verdict_bundle.record["kind"] == "receipt"

    ob.location.x = 2.0
    moved_ref = revisions.commit_change(obj_ref, ["location"])["target"]
    _, moved_obs = observe_formal(moved_ref, "eval-obs-moved")
    assert moved_obs.revisions != observation.revisions
    assert obs_bundle.staleness(
        current_revisions=moved_obs.revisions, current_rule_version=pack.version
    ) == ("resource-revision",)
    assert verdict_bundle.staleness(
        current_revisions=moved_obs.revisions, current_rule_version=pack.version
    ) == ("resource-revision",)
    moved_bundle = ee.observation_evidence(
        moved_obs, pack.version, evidence_id="eval-obs-moved", acceptance_version=1
    )
    assert moved_bundle.staleness(
        current_revisions=moved_obs.revisions, current_rule_version=pack.version
    ) == ()

    updated_rule = ev.RulePackVersion(pack.version.pack_id, "v2", "e" * 64)
    assert moved_bundle.staleness(
        current_revisions=moved_obs.revisions, current_rule_version=updated_rule
    ) == ("rule-version",)
    updated_verdict = vd.judge(
        rule_pack=updated_rule,
        observations=[moved_obs],
        results=[passed_result()],
        required_rules=["topology.manifold"],
        required_coverage=["geometry"],
    )
    reevidenced = ee.observation_evidence(
        moved_obs, updated_rule, evidence_id="eval-obs-moved-v2", acceptance_version=1
    )
    reevidenced_verdict = ee.verdict_evidence(
        updated_verdict, evidence_id="eval-verdict-moved-v2", acceptance_version=1
    )
    assert reevidenced.staleness(
        current_revisions=moved_obs.revisions, current_rule_version=updated_rule
    ) == ()
    assert reevidenced_verdict.staleness(
        current_revisions=moved_obs.revisions, current_rule_version=updated_rule
    ) == ()

    tampered = obs_bundle.to_dict()
    tampered["record"]["digest"] = "f" * 64
    expect_invalid("digest-mismatch", lambda: ee.parse_evaluation_evidence(tampered))
    tampered = obs_bundle.to_dict()
    tampered["record"]["ref"] = "evaluation:observation:v1:" + "0" * 64
    expect_invalid("ref-mismatch", lambda: ee.parse_evaluation_evidence(tampered))
    tampered = obs_bundle.to_dict()
    tampered["record"]["resources"][0]["revision"] = 9
    expect_invalid("record-mismatch", lambda: ee.parse_evaluation_evidence(tampered))
    tampered = verdict_bundle.to_dict()
    tampered["override"] = {"state": "pass"}
    expect_invalid("unknown-field", lambda: ee.parse_evaluation_evidence(tampered))
    tampered = verdict_bundle.to_dict()
    tampered["payload_json"] = tampered["payload_json"].replace('"state":"pass"', '"state":"fail"')
    expect_invalid("digest-mismatch", lambda: ee.parse_evaluation_evidence(tampered))
    expect_invalid(
        "invalid-type",
        lambda: ee.verdict_evidence({"state": "pass"}, evidence_id="fake", acceptance_version=1),
    )
    return obs_bundle, verdict_bundle


def check_exception_flow(pack):
    reset()
    mesh = cube_mesh("OpenMesh", faces=CUBE_FACES[:-1])
    ob = link_object("OpenObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    raw, observation = observe_formal(obj_ref, "eval-obs-open")
    boundary = raw["data"]["counts"]["boundary_edges"]
    assert boundary == 4, boundary
    verdict, finding = fail_verdict(pack, observation, boundary)
    assert verdict.state is vd.VerdictState.FAIL
    declaration = ex.ExceptionDeclaration(
        finding_id=finding.finding_id,
        locator=finding.locator,
        reason="open display sheet keeps its border",
        impact="not watertight; not for printing",
        stage="intermediate-review",
        revisions=verdict.revisions,
        rule_version=verdict.rule_version,
        geometry_sha256=observation.digest,
    )
    layer = ex.evaluate_exceptions(verdict, [declaration], geometry_sha256=observation.digest)
    assert layer.verdict_state is vd.VerdictState.FAIL
    assert layer.verdict_state is not vd.VerdictState.PASS
    assert layer.exceptions[0].state is vd.DeclarationState.DECLARED_PENDING
    bundle = ee.exceptions_evidence(
        layer, verdict, evidence_id="eval-exceptions-open", acceptance_version=1
    )
    raw_bundle = bundle.to_dict()
    assert ee.EvaluationEvidenceBundle.from_dict(raw_bundle) == bundle
    assert raw_bundle["record"]["kind"] == "receipt"
    assert raw_bundle["record"]["ref"].startswith("evaluation:exceptions:v1:")
    assert raw_bundle["binding"]["geometry_sha256"] == observation.digest
    assert raw_bundle["binding"]["verdict_digest"] == verdict.content_digest()
    stale_layer = ex.evaluate_exceptions(verdict, [declaration], geometry_sha256="0" * 64)
    assert stale_layer.exceptions[0].state is vd.DeclarationState.STALE
    assert stale_layer.exceptions[0].reason == "fingerprint_changed"
    assert stale_layer.verdict_state is vd.VerdictState.FAIL
    stale_bundle = ee.exceptions_evidence(
        stale_layer, verdict, evidence_id="eval-exceptions-stale", acceptance_version=1
    )
    assert ee.EvaluationEvidenceBundle.from_dict(stale_bundle.to_dict()) == stale_bundle
    return bundle


def write_ledger_sqlite(records):
    db_path = Path.cwd() / "eval-ledger-flow.db"
    connection = sqlite3.connect(str(db_path))
    try:
        connection.executescript(
            """
CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE events (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  task_id TEXT,
  payload TEXT NOT NULL
);
CREATE INDEX events_task_id_idx ON events(task_id);
CREATE INDEX events_type_idx ON events(type);
INSERT INTO ledger_meta (key, value) VALUES ('schema_version', '2');
"""
        )
        created = {
            "seq": 0,
            "id": "event-0",
            "at": 1760000000000,
            "actor": {"id": "main-1", "role": "main"},
            "type": "task/created",
            "taskId": "task-1",
            "parentId": None,
            "rootId": "task-1",
            "order": 0,
            "title": "Evaluation evidence task",
            "required": True,
            "acceptance": {
                "version": 1,
                "criteria": ["watertight"],
                "source": "user-request",
                "reason": "user delivery requirement",
                "parentVersion": None,
            },
        }
        rows = [(0, created)]
        for index, record in enumerate(records, start=1):
            event = {
                "seq": index,
                "id": "event-" + str(index),
                "at": 1760000000000 + index,
                "actor": {"id": "main-1", "role": "main"},
                "type": "evidence/submitted",
                "taskId": "task-1",
                "evidence": record,
            }
            rows.append((index, event))
        for seq, event in rows:
            connection.execute(
                "INSERT INTO events (seq, id, at, type, task_id, payload) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    seq,
                    event["id"],
                    event["at"],
                    event["type"],
                    event.get("taskId"),
                    json.dumps(event, ensure_ascii=False, separators=(",", ":")),
                ),
            )
        connection.commit()
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        schema_version = connection.execute(
            "SELECT value FROM ledger_meta WHERE key = 'schema_version'"
        ).fetchone()[0]
    finally:
        connection.close()
    reopened = sqlite3.connect(str(db_path))
    try:
        payloads = [json.loads(row[0]) for row in reopened.execute("SELECT payload FROM events ORDER BY seq ASC")]
    finally:
        reopened.close()
    assert integrity == "ok", integrity
    assert schema_version == "2"
    assert payloads[0]["type"] == "task/created"
    stored = [event["evidence"] for event in payloads[1:]]
    assert stored == records
    return {
        "integrity": integrity,
        "schema_version": schema_version,
        "events": len(payloads),
        "records": len(stored),
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    pack = rp.load_rulepack(RULEPACK, repo_root=ROOT)
    obs_bundle, verdict_bundle = check_closed_flow(pack)
    exceptions_bundle = check_exception_flow(pack)
    records = [
        obs_bundle.to_dict()["record"],
        verdict_bundle.to_dict()["record"],
        exceptions_bundle.to_dict()["record"],
    ]
    summary = write_ledger_sqlite(records)
    summary["rule_version"] = pack.version.token
    summary["evidence"] = [record["id"] for record in records]
    print("EVAL_LEDGER_FLOW " + json.dumps(summary, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
