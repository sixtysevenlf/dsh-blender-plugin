# -*- coding: utf-8 -*-
"""Evaluation pure-type contract: closed validation, stable JSON, coverage and verdict rules.

Facts (Observation), coverage and verdicts stay separate. A verdict binds the rule pack
and extractor versions plus resource revisions and evidence references; observable
counterexamples dominate coverage gaps, degraded never becomes pass, and exception
declarations never rewrite the original finding or verdict.
"""

from __future__ import annotations

import dataclasses
import hashlib
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT / "blender" / "python") not in sys.path:
    sys.path.insert(0, str(ROOT / "blender" / "python"))

from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

RID = "00000000-0000-4000-8000-000000000001"
RID2 = "00000000-0000-4000-8000-000000000002"
RID3 = "00000000-0000-4000-8000-000000000003"
DIGEST_A = "a" * 64
DIGEST_B = "b" * 64
OPAQUE = re.compile(r"^[A-Za-z0-9._:-]+$")


def resource(resource_id: str = RID, kind: str = "object", revision: int = 1, generation: int = 0):
    return ev.ResourceRef(resource_id, kind, revision, generation)


def revisions(*refs):
    return ev.RevisionVector(refs)


def rule_pack(version: str = "v1", digest: str = DIGEST_A, pack_id: str = "topology"):
    return ev.RulePackVersion(pack_id, version, digest)


def extractor(version: str = "1"):
    return ev.ExtractorVersion("topology_core", version)


def make_observation(
    *,
    observation_id: str = "obs-1",
    target=None,
    view="evaluated",
    revs=None,
    digest: str = DIGEST_A,
    extractor_version=None,
    coverage=None,
    data=None,
):
    target = target if target is not None else resource()
    return ev.Observation(
        observation_id=observation_id,
        target=target,
        view=view,
        revisions=revs if revs is not None else revisions(target),
        digest=digest,
        extractor=extractor_version if extractor_version is not None else extractor(),
        coverage=coverage if coverage is not None else cov.Coverage.complete(["topology"]),
        data=data if data is not None else {"vertices": 8, "faces": 6},
    )


def make_locator(kind: str = "edge", data=None):
    return vd.Locator(kind, data if data is not None else {"edges": [3]})


def make_finding(
    *,
    finding_id: str = "f-1",
    rule_id: str = "topology.manifold",
    code: str = "non_manifold_edge",
    message: str = "non-manifold edge at (0, 0, 0)",
    locator=None,
):
    return vd.Finding(finding_id, rule_id, code, message, locator if locator is not None else make_locator())


def passed(rule_id: str = "topology.manifold", coverage=None):
    return vd.RuleResult(
        rule_id,
        "pass",
        coverage if coverage is not None else cov.Coverage.complete(["topology"]),
        (),
    )


def failed(rule_id: str, findings, coverage=None):
    return vd.RuleResult(
        rule_id,
        "fail",
        coverage if coverage is not None else cov.Coverage.complete(["topology"]),
        findings,
    )


def degraded(rule_id: str, coverage=None):
    return vd.RuleResult(
        rule_id,
        "degraded",
        coverage
        if coverage is not None
        else cov.Coverage.partial(["topology"], [cov.CoverageGap("shading", "missing_extractor")]),
        (),
    )


def verdict_pass():
    observation = make_observation(coverage=cov.Coverage.complete(["topology"]))
    pack = rule_pack()
    return vd.judge(
        rule_pack=pack,
        observations=[observation],
        results=[passed("topology.manifold")],
        required_rules=["topology.manifold"],
        required_coverage=["topology"],
    )


# ── stable JSON and closed validation ────────────────────────────────────────


def test_canonical_json_sorts_keys_without_whitespace_and_hashes_utf8():
    first = ev.canonical_json({"b": 1, "a": [2, {"z": True, "y": None}]})
    second = ev.canonical_json({"a": [2, {"y": None, "z": True}], "b": 1})
    assert first == second == '{"a":[2,{"y":null,"z":true}],"b":1}'
    assert ev.sha256_json({"a": 1}) == hashlib.sha256(b'{"a":1}').hexdigest()
    assert ev.canonical_json({"label": "倒角"}) == '{"label":"倒角"}'


def test_canonical_json_rejects_non_finite_negative_zero_and_unsafe_values():
    for bad in (float("nan"), float("inf"), float("-inf"), -0.0, 2**53, {1: "x"}, {"x": object()}):
        with pytest.raises(ev.EvaluationValidationError):
            ev.canonical_json(bad)


def test_parse_json_strict_rejects_duplicates_constants_and_bom():
    assert ev.parse_json_strict('{"b": 1, "a": [2, true, null]}') == {"b": 1, "a": [2, True, None]}
    for text in ('{"a":1,"a":2}', '{"a":NaN}', '{"a":Infinity}', '\ufeff{"a":1}', "{bad"):
        with pytest.raises(ev.EvaluationValidationError):
            ev.parse_json_strict(text)


def test_resource_ref_is_closed_and_validates_identity_kind_and_numbers():
    raw = {"id": RID, "kind": "object", "revision": 1, "generation": 0}
    ref = ev.ResourceRef.from_dict(raw)
    assert ref.to_dict() == raw
    assert ref.to_ledger_stamp() == {"resourceId": RID, "kind": "object", "revision": 1, "generation": 0}
    assert ev.ResourceRef(RID, ev.ResourceKind.MESH, 2, 3).kind is ev.ResourceKind.MESH
    with pytest.raises(ev.EvaluationValidationError) as unknown:
        ev.ResourceRef.from_dict({**raw, "extra": 1})
    assert unknown.value.code == "unknown-field"
    with pytest.raises(ev.EvaluationValidationError) as missing:
        ev.ResourceRef.from_dict({"id": RID, "kind": "object", "revision": 1})
    assert missing.value.code == "missing-field"
    bad_cases = [
        ("00000000-0000-4000-8000-00000000000A", "object", 1, 0),
        ("not-a-uuid", "object", 1, 0),
        (RID, "bpy_object", 1, 0),
        (RID, "object", 0, 0),
        (RID, "object", True, 0),
        (RID, "object", 1.0, 0),
        (RID, "object", 1, -1),
        (RID, "object", 1, False),
    ]
    for args in bad_cases:
        with pytest.raises(ev.EvaluationValidationError):
            ev.ResourceRef(*args)


def test_revision_vector_sorts_rejects_duplicates_and_detects_staleness():
    first = resource(RID, revision=1)
    second = resource(RID2, kind="mesh", revision=2, generation=1)
    vector = ev.RevisionVector([second, first])
    assert [entry.id for entry in vector.entries] == [RID, RID2]
    assert vector.to_dict() == {"entries": [first.to_dict(), second.to_dict()]}
    assert ev.RevisionVector.from_dict(vector.to_dict()) == vector
    assert vector.revision_map() == {RID: 1, RID2: 2}
    with pytest.raises(ev.EvaluationValidationError):
        ev.RevisionVector([first, resource(RID, revision=2)])
    with pytest.raises(ev.EvaluationValidationError):
        ev.RevisionVector([])
    assert vector.is_current(ev.RevisionVector([first, second]))
    assert not vector.is_current(ev.RevisionVector([resource(RID, revision=2), second]))
    assert vector.stale_resources(ev.RevisionVector([first, resource(RID2, "mesh", 3, 1)])) == (RID2,)
    assert vector.stale_resources(ev.RevisionVector([first])) == (RID2,)
    extra = resource(RID3, kind="modifier")
    assert vector.stale_resources(ev.RevisionVector([first, second, extra])) == (RID3,)
    merged = ev.merge_revision_vectors([ev.RevisionVector([first]), ev.RevisionVector([second])])
    assert merged == vector
    with pytest.raises(ev.EvaluationValidationError):
        ev.merge_revision_vectors([ev.RevisionVector([first]), ev.RevisionVector([resource(RID, revision=2)])])
    with pytest.raises(ev.EvaluationValidationError):
        ev.merge_revision_vectors([])


def test_rule_and_extractor_versions_are_closed_and_tokens_are_opaque():
    pack = rule_pack()
    assert pack.token == "topology:v1:" + DIGEST_A
    assert OPAQUE.fullmatch(pack.token)
    assert ev.RulePackVersion.from_dict(pack.to_dict()) == pack
    with pytest.raises(ev.EvaluationValidationError):
        ev.RulePackVersion("topology", "v1", "A" * 64)
    with pytest.raises(ev.EvaluationValidationError):
        ev.RulePackVersion.from_dict({**pack.to_dict(), "extra": 1})
    with pytest.raises(ev.EvaluationValidationError):
        ev.RulePackVersion("bad pack", "v1", DIGEST_A)
    ext = ev.ExtractorVersion("topology_core", "2026.1")
    assert ext.token == "topology_core:2026.1"
    assert OPAQUE.fullmatch(ext.token)
    assert ev.ExtractorVersion.from_dict(ext.to_dict()) == ext
    with pytest.raises(ev.EvaluationValidationError):
        ev.ExtractorVersion.from_dict({**ext.to_dict(), "extra": 1})


# ── coverage ─────────────────────────────────────────────────────────────────


def test_coverage_three_states_enforce_gap_invariants_and_roundtrip():
    complete = cov.Coverage.complete(["topology", "budget"])
    assert complete.status is cov.CoverageStatus.COMPLETE
    assert complete.covered == ("budget", "topology")
    assert complete.to_dict() == {"status": "complete", "covered": ["budget", "topology"], "gaps": []}
    assert cov.Coverage.from_dict(complete.to_dict()) == complete
    partial = cov.Coverage.partial(["topology"], [cov.CoverageGap("shading", "missing_extractor", "not implemented")])
    assert partial.status is cov.CoverageStatus.PARTIAL
    assert partial.to_dict() == {
        "status": "partial",
        "covered": ["topology"],
        "gaps": [{"domain": "shading", "reason": "missing_extractor", "detail": "not implemented"}],
    }
    assert cov.Coverage.from_dict(partial.to_dict()) == partial
    unavailable = cov.Coverage.unavailable([cov.CoverageGap("topology", "unsupported_domain")])
    assert unavailable.status is cov.CoverageStatus.UNAVAILABLE
    assert unavailable.to_dict() == {
        "status": "unavailable",
        "covered": [],
        "gaps": [{"domain": "topology", "reason": "unsupported_domain", "detail": ""}],
    }
    assert cov.Coverage.from_dict(unavailable.to_dict()) == unavailable


def test_coverage_rejects_inconsistent_or_unclosed_shapes():
    gap = cov.CoverageGap("b", "missing")
    bad_shapes = [
        ("complete", ["a"], [gap]),
        ("complete", [], []),
        ("partial", [], [gap]),
        ("partial", ["a"], []),
        ("unavailable", ["a"], [gap]),
        ("unavailable", [], []),
        ("complete", ["a", "a"], []),
        ("complete", ["a"], [gap, gap]),
        ("unknown", ["a"], []),
        ("complete", "a", []),
    ]
    for status, covered, gaps in bad_shapes:
        with pytest.raises(ev.EvaluationValidationError):
            cov.Coverage(status, covered, gaps)
    with pytest.raises(ev.EvaluationValidationError):
        cov.Coverage.from_dict({"status": "complete", "covered": ["a"], "gaps": [], "extra": 1})
    with pytest.raises(ev.EvaluationValidationError):
        cov.Coverage.from_dict({"status": "complete", "covered": ["a"]})
    with pytest.raises(ev.EvaluationValidationError):
        cov.CoverageGap("bad domain", "missing")
    with pytest.raises(ev.EvaluationValidationError):
        cov.CoverageGap("domain", "bad reason!")
    with pytest.raises(ev.EvaluationValidationError):
        cov.CoverageGap.from_dict({"domain": "a", "reason": "b", "detail": "", "extra": 1})


def test_merge_coverages_unions_and_never_fabricates_complete():
    a = cov.Coverage.complete(["topology"])
    b = cov.Coverage.complete(["budget"])
    assert cov.merge_coverages([a, b]) == cov.Coverage.complete(["budget", "topology"])
    partial = cov.Coverage.partial(["topology"], [cov.CoverageGap("shading", "missing_rule")])
    unavailable = cov.Coverage.unavailable([cov.CoverageGap("topology", "unsupported")])
    assert cov.merge_coverages([a, partial]) == partial
    merged = cov.merge_coverages([partial, unavailable])
    assert merged.status is cov.CoverageStatus.PARTIAL
    assert merged.covered == ("topology",)
    assert [(g.domain, g.reason) for g in merged.gaps] == [("shading", "missing_rule"), ("topology", "unsupported")]
    deduped = cov.merge_coverages([unavailable, unavailable])
    assert deduped.status is cov.CoverageStatus.UNAVAILABLE
    assert deduped.gaps == unavailable.gaps
    assert cov.merge_coverages([unavailable, cov.Coverage.unavailable([cov.CoverageGap("budget", "unsupported")])]).status is (
        cov.CoverageStatus.UNAVAILABLE
    )
    with pytest.raises(ev.EvaluationValidationError):
        cov.merge_coverages([])
    with pytest.raises(ev.EvaluationValidationError):
        cov.merge_coverages([a, "complete"])


def test_with_required_adds_missing_domain_gaps_without_duplicates():
    complete = cov.Coverage.complete(["topology"])
    required = complete.with_required(["topology", "budget"])
    assert required.status is cov.CoverageStatus.PARTIAL
    assert [(g.domain, g.reason) for g in required.gaps] == [("budget", "required_coverage_missing")]
    assert required.with_required(["budget"]) == required
    assert complete.with_required(["topology"]) == complete
    partial = cov.Coverage.partial(["topology"], [cov.CoverageGap("budget", "missing_extractor")])
    assert partial.with_required(["budget"]) == partial
    with pytest.raises(ev.EvaluationValidationError):
        complete.with_required(["bad domain"])
    with pytest.raises(ev.EvaluationValidationError):
        complete.with_required("topology")


# ── observation and evidence reference ───────────────────────────────────────


def test_observation_roundtrip_immutability_and_deep_frozen_data():
    observation = make_observation(data={"z": [3, 2, {"b": 1, "a": True}], "a": None})
    raw = observation.to_dict()
    assert set(raw) == {
        "observation_id",
        "target",
        "view",
        "revisions",
        "digest",
        "extractor",
        "coverage",
        "data",
    }
    assert raw["view"] == "evaluated"
    assert raw["data"] == {"a": None, "z": [3, 2, {"a": True, "b": 1}]}
    assert ev.Observation.from_dict(raw) == observation
    assert ev.Observation.from_dict(raw).content_digest() == observation.content_digest()
    with pytest.raises(dataclasses.FrozenInstanceError):
        observation.digest = DIGEST_B
    with pytest.raises(TypeError):
        observation.data["a"] = 1
    with pytest.raises(TypeError):
        observation.data["z"][2]["a"] = False
    assert observation.data["z"][0] == 3
    assert dict(observation.data["z"][2]) == {"a": True, "b": 1}


def test_observation_binds_target_and_rejects_bad_fields():
    target = resource()
    other = resource(RID2, kind="mesh")
    with pytest.raises(ev.EvaluationValidationError):
        make_observation(target=target, revs=revisions(other))
    with pytest.raises(ev.EvaluationValidationError):
        make_observation(target=target, revs=revisions(resource(RID, revision=2)))
    with pytest.raises(ev.EvaluationValidationError):
        make_observation(target=target, revs=revisions(resource(RID, kind="mesh")))
    with pytest.raises(ev.EvaluationValidationError):
        make_observation(view="render")
    with pytest.raises(ev.EvaluationValidationError):
        make_observation(digest="A" * 64)
    with pytest.raises(ev.EvaluationValidationError):
        make_observation(data=[1, 2])
    with pytest.raises(ev.EvaluationValidationError):
        make_observation(data={"bad": float("nan")})
    raw = make_observation().to_dict()
    with pytest.raises(ev.EvaluationValidationError) as unknown:
        ev.Observation.from_dict({**raw, "extra": 1})
    assert unknown.value.code == "unknown-field"
    with pytest.raises(ev.EvaluationValidationError) as missing:
        ev.Observation.from_dict({key: value for key, value in raw.items() if key != "data"})
    assert missing.value.code == "missing-field"


def test_observation_content_digest_tracks_facts_not_key_order():
    first = make_observation(data={"b": 1, "a": 2})
    reordered = make_observation(data={"a": 2, "b": 1})
    assert first.content_digest() == reordered.content_digest()
    assert make_observation(data={"b": 1, "a": 3}).content_digest() != first.content_digest()
    assert make_observation(extractor_version=extractor("2")).content_digest() != first.content_digest()
    assert make_observation(view="base").content_digest() != first.content_digest()
    assert make_observation(digest=DIGEST_B).content_digest() != first.content_digest()


def test_evidence_ref_binds_versions_revisions_coverage_and_ledger_shape():
    observation = make_observation()
    pack = rule_pack()
    ref = observation.evidence_ref("ev-1", pack)
    assert ref.evidence_id == "ev-1"
    assert ref.kind is ev.EvidenceKind.OBSERVATION
    assert ref.ref == observation.observation_id
    assert ref.digest == observation.content_digest()
    assert ref.revisions == observation.revisions
    assert ref.rule_version == pack
    assert ref.extractor_versions == (observation.extractor,)
    assert ref.coverage is cov.CoverageStatus.COMPLETE
    ledger = ref.to_ledger_dict(acceptance_version=3)
    assert set(ledger) == {
        "id",
        "kind",
        "ref",
        "digest",
        "resources",
        "ruleVersion",
        "acceptanceVersion",
        "coverage",
    }
    assert ledger == {
        "id": "ev-1",
        "kind": "observation",
        "ref": "obs-1",
        "digest": observation.content_digest(),
        "resources": [{"resourceId": RID, "kind": "object", "revision": 1, "generation": 0}],
        "ruleVersion": pack.token,
        "acceptanceVersion": 3,
        "coverage": "complete",
    }
    with pytest.raises(ev.EvaluationValidationError):
        ref.to_ledger_dict(0)
    assert ev.EvidenceRef.from_dict(ref.to_dict()) == ref
    assert ref.staleness(current_revisions=observation.revisions, current_rule_version=pack) == ()
    assert ref.staleness(
        current_revisions=revisions(resource(RID, revision=2)), current_rule_version=pack
    ) == ("resource-revision",)
    assert ref.staleness(
        current_revisions=observation.revisions, current_rule_version=rule_pack("v2")
    ) == ("rule-version",)
    partial_observation = make_observation(
        coverage=cov.Coverage.partial(["topology"], [cov.CoverageGap("shading", "missing_extractor")])
    )
    partial_ref = partial_observation.evidence_ref("ev-2", pack)
    assert partial_ref.staleness(
        current_revisions=partial_observation.revisions, current_rule_version=pack
    ) == ("coverage-incomplete",)


def test_evidence_ref_rejects_bad_kind_digest_and_extractor_sets():
    observation = make_observation()
    ref = observation.evidence_ref("ev-1", rule_pack())
    with pytest.raises(ev.EvaluationValidationError):
        ev.EvidenceRef.from_dict({**ref.to_dict(), "kind": "verdict"})
    with pytest.raises(ev.EvaluationValidationError):
        ev.EvidenceRef.from_dict({**ref.to_dict(), "digest": "short"})
    with pytest.raises(ev.EvaluationValidationError):
        ev.EvidenceRef.from_dict({**ref.to_dict(), "extractor_versions": []})
    with pytest.raises(ev.EvaluationValidationError):
        ev.EvidenceRef.from_dict(
            {**ref.to_dict(), "extractor_versions": [extractor().to_dict(), extractor().to_dict()]}
        )
    with pytest.raises(ev.EvaluationValidationError):
        ev.EvidenceRef.from_dict({**ref.to_dict(), "extra": 1})
    with pytest.raises(ev.EvaluationValidationError):
        ev.EvidenceRef.from_dict({key: value for key, value in ref.to_dict().items() if key != "coverage"})


# ── findings, rule results and verdict ───────────────────────────────────────


def test_locator_and_finding_are_immutable_and_closed():
    locator = vd.Locator("edge", {"edges": [3, 5], "positions": [[0.0, 0.0, 0.0]]})
    assert locator.to_dict() == {
        "kind": "edge",
        "data": {"edges": [3, 5], "positions": [[0.0, 0.0, 0.0]]},
    }
    assert vd.Locator.from_dict(locator.to_dict()) == locator
    with pytest.raises(TypeError):
        locator.data["edges"] = []
    with pytest.raises(ev.EvaluationValidationError):
        vd.Locator("bad kind", {})
    with pytest.raises(ev.EvaluationValidationError):
        vd.Locator("edge", [1, 2])
    with pytest.raises(ev.EvaluationValidationError):
        vd.Locator.from_dict({"kind": "edge", "data": {}, "extra": 1})
    finding = make_finding()
    assert vd.Finding.from_dict(finding.to_dict()) == finding
    with pytest.raises(dataclasses.FrozenInstanceError):
        finding.code = "other"
    with pytest.raises(ev.EvaluationValidationError):
        vd.Finding.from_dict({**finding.to_dict(), "extra": 1})
    with pytest.raises(ev.EvaluationValidationError):
        vd.Finding("", "r", "c", "message", locator)
    with pytest.raises(ev.EvaluationValidationError):
        vd.Finding("f-1", "r", "c", "   ", locator)


def test_rule_result_enforces_outcome_invariants_and_closed_roundtrip():
    complete = cov.Coverage.complete(["topology"])
    partial = cov.Coverage.partial(["topology"], [cov.CoverageGap("shading", "missing_extractor")])
    finding = make_finding(rule_id="r1")
    assert vd.RuleResult("r1", "pass", complete, ()).outcome is vd.VerdictState.PASS
    assert vd.RuleResult("r1", "fail", partial, [finding]).outcome is vd.VerdictState.FAIL
    assert vd.RuleResult("r1", "degraded", partial, ()).outcome is vd.VerdictState.DEGRADED
    bad_cases = [
        ("r1", "pass", complete, [finding]),
        ("r1", "pass", partial, []),
        ("r1", "fail", complete, []),
        ("r1", "degraded", complete, []),
        ("r1", "degraded", partial, [finding]),
        ("r1", "fail", complete, [make_finding(rule_id="other")]),
        ("r1", "fail", complete, [finding, make_finding(rule_id="r1")]),
        ("r1", "unknown", complete, []),
        ("bad rule", "pass", complete, []),
    ]
    for args in bad_cases:
        with pytest.raises(ev.EvaluationValidationError):
            vd.RuleResult(*args)
    result = vd.RuleResult("r1", "fail", partial, [finding])
    assert vd.RuleResult.from_dict(result.to_dict()) == result
    with pytest.raises(ev.EvaluationValidationError):
        vd.RuleResult.from_dict({**result.to_dict(), "extra": 1})
    with pytest.raises(ev.EvaluationValidationError):
        vd.RuleResult.from_dict({key: value for key, value in result.to_dict().items() if key != "findings"})


def test_judge_all_required_rules_and_coverage_satisfied_is_pass():
    observation = make_observation(coverage=cov.Coverage.complete(["topology", "budget"]))
    pack = rule_pack()
    results = [
        passed("topology.manifold"),
        passed("budget.triangles", cov.Coverage.complete(["budget"])),
    ]
    verdict = vd.judge(
        rule_pack=pack,
        observations=[observation],
        results=results,
        required_rules=["topology.manifold", "budget.triangles"],
        required_coverage=["topology", "budget"],
    )
    assert verdict.state is vd.VerdictState.PASS
    assert verdict.findings == ()
    assert verdict.rule_version == pack
    assert verdict.extractor_versions == (observation.extractor,)
    assert verdict.revisions == observation.revisions
    assert verdict.coverage.status is cov.CoverageStatus.COMPLETE
    assert verdict.required_rules == ("budget.triangles", "topology.manifold")
    assert verdict.required_coverage == ("budget", "topology")
    assert [result.rule_id for result in verdict.results] == ["budget.triangles", "topology.manifold"]
    assert len(verdict.evidence) == 1
    assert verdict.evidence[0].rule_version == pack
    assert verdict.evidence[0].digest == observation.content_digest()
    assert vd.Verdict.from_dict(verdict.to_dict()) == verdict
    assert verdict.content_digest() == ev.sha256_json(verdict.to_dict())


def test_missing_required_coverage_or_rule_is_degraded_with_gaps_not_pass():
    observation = make_observation(coverage=cov.Coverage.complete(["topology"]))
    pack = rule_pack()
    missing_rule = vd.judge(
        rule_pack=pack,
        observations=[observation],
        results=[],
        required_rules=["topology.manifold"],
        required_coverage=["topology"],
    )
    assert missing_rule.state is vd.VerdictState.DEGRADED
    assert missing_rule.coverage.status is cov.CoverageStatus.PARTIAL
    assert [(g.domain, g.reason) for g in missing_rule.coverage.gaps] == [
        ("topology.manifold", "missing_rule")
    ]
    missing_coverage = vd.judge(
        rule_pack=pack,
        observations=[observation],
        results=[passed("topology.manifold")],
        required_rules=["topology.manifold"],
        required_coverage=["topology", "shading"],
    )
    assert missing_coverage.state is vd.VerdictState.DEGRADED
    assert [(g.domain, g.reason) for g in missing_coverage.coverage.gaps] == [
        ("shading", "required_coverage_missing")
    ]
    rule_degraded = vd.judge(
        rule_pack=pack,
        observations=[observation],
        results=[degraded("shading.normals")],
        required_rules=["shading.normals"],
        required_coverage=["topology"],
    )
    assert rule_degraded.state is vd.VerdictState.DEGRADED
    assert rule_degraded.findings == ()
    assert [g.domain for g in rule_degraded.coverage.gaps] == ["shading"]
    partial_observation = make_observation(
        coverage=cov.Coverage.partial(["topology"], [cov.CoverageGap("self_intersection", "missing_extractor")])
    )
    partial_verdict = vd.judge(
        rule_pack=pack,
        observations=[partial_observation],
        results=[passed("topology.manifold")],
        required_rules=["topology.manifold"],
        required_coverage=["topology"],
    )
    assert partial_verdict.state is vd.VerdictState.DEGRADED
    assert partial_verdict.coverage.status is cov.CoverageStatus.PARTIAL
    assert [g.domain for g in partial_verdict.coverage.gaps] == ["self_intersection"]


def test_observable_counterexample_overrides_coverage_gaps_and_missing_rules():
    observation = make_observation(
        coverage=cov.Coverage.partial(["topology"], [cov.CoverageGap("shading", "missing_extractor")])
    )
    finding = make_finding(finding_id="f-manifold", rule_id="topology.manifold")
    verdict = vd.judge(
        rule_pack=rule_pack(),
        observations=[observation],
        results=[
            failed(
                "topology.manifold",
                [finding],
                cov.Coverage.partial(["topology"], [cov.CoverageGap("self_intersection", "missing_extractor")]),
            ),
            degraded("shading.normals"),
        ],
        required_rules=["topology.manifold", "shading.normals", "budget.triangles"],
        required_coverage=["topology", "budget"],
    )
    assert verdict.state is vd.VerdictState.FAIL
    assert verdict.findings == (finding,)
    assert verdict.coverage.status is cov.CoverageStatus.PARTIAL
    assert {(g.domain, g.reason) for g in verdict.coverage.gaps} == {
        ("shading", "missing_extractor"),
        ("self_intersection", "missing_extractor"),
        ("budget", "required_coverage_missing"),
        ("budget.triangles", "missing_rule"),
    }
    assert vd.Verdict.from_dict(verdict.to_dict()) == verdict


def test_judge_rejects_empty_rules_missing_observations_and_conflicts():
    observation = make_observation()
    pack = rule_pack()
    with pytest.raises(ev.EvaluationValidationError):
        vd.judge(
            rule_pack=pack,
            observations=[observation],
            results=[],
            required_rules=[],
            required_coverage=[],
        )
    with pytest.raises(ev.EvaluationValidationError):
        vd.judge(
            rule_pack=pack,
            observations=[],
            results=[],
            required_rules=["r1"],
            required_coverage=[],
        )
    conflicting = make_observation(
        observation_id="obs-2",
        target=resource(RID, revision=2),
        revs=revisions(resource(RID, revision=2)),
    )
    with pytest.raises(ev.EvaluationValidationError):
        vd.judge(
            rule_pack=pack,
            observations=[observation, conflicting],
            results=[passed("r1")],
            required_rules=["r1"],
            required_coverage=["topology"],
        )
    with pytest.raises(ev.EvaluationValidationError):
        vd.judge(
            rule_pack=pack,
            observations=[observation],
            results=[passed("r1"), passed("r1")],
            required_rules=["r1"],
            required_coverage=["topology"],
        )
    first = make_finding(finding_id="f-dup", rule_id="r1")
    second = make_finding(finding_id="f-dup", rule_id="r2")
    with pytest.raises(ev.EvaluationValidationError):
        vd.judge(
            rule_pack=pack,
            observations=[observation],
            results=[failed("r1", [first]), failed("r2", [second])],
            required_rules=["r1", "r2"],
            required_coverage=["topology"],
        )


def test_same_observation_is_explained_by_different_rule_packs_without_mutating_facts():
    observation = make_observation()
    before = observation.to_dict()
    before_digest = observation.content_digest()
    pass_pack = rule_pack("v1", DIGEST_A)
    fail_pack = rule_pack("v2", DIGEST_B)
    finding = make_finding(finding_id="f-open", rule_id="topology.open_boundary")
    passing = vd.judge(
        rule_pack=pass_pack,
        observations=[observation],
        results=[passed("topology.open_boundary")],
        required_rules=["topology.open_boundary"],
        required_coverage=["topology"],
    )
    failing = vd.judge(
        rule_pack=fail_pack,
        observations=[observation],
        results=[failed("topology.open_boundary", [finding])],
        required_rules=["topology.open_boundary"],
        required_coverage=["topology"],
    )
    assert passing.state is vd.VerdictState.PASS
    assert failing.state is vd.VerdictState.FAIL
    assert passing.evidence[0].digest == failing.evidence[0].digest == before_digest
    assert passing.evidence[0].rule_version == pass_pack
    assert failing.evidence[0].rule_version == fail_pack
    assert passing.rule_version != failing.rule_version
    assert observation.to_dict() == before
    assert observation.content_digest() == before_digest
    assert "state" not in before and "verdict" not in before
    same_rule_v2 = vd.judge(
        rule_pack=fail_pack,
        observations=[observation],
        results=[passed("topology.open_boundary")],
        required_rules=["topology.open_boundary"],
        required_coverage=["topology"],
    )
    assert same_rule_v2.state is vd.VerdictState.PASS
    assert same_rule_v2.content_digest() != passing.content_digest()
    assert same_rule_v2.evidence[0].rule_version == fail_pack


def test_extractor_version_participates_in_verdict_and_evidence():
    first = make_observation(extractor_version=extractor("1"))
    second = make_observation(extractor_version=extractor("2"))
    pack = rule_pack()
    results = [passed("topology.manifold")]
    first_verdict = vd.judge(
        rule_pack=pack,
        observations=[first],
        results=results,
        required_rules=["topology.manifold"],
        required_coverage=["topology"],
    )
    second_verdict = vd.judge(
        rule_pack=pack,
        observations=[second],
        results=results,
        required_rules=["topology.manifold"],
        required_coverage=["topology"],
    )
    assert first_verdict.state is vd.VerdictState.PASS
    assert second_verdict.state is vd.VerdictState.PASS
    assert first_verdict.extractor_versions == (first.extractor,)
    assert second_verdict.extractor_versions == (second.extractor,)
    assert first_verdict.evidence[0].extractor_versions == (first.extractor,)
    assert first_verdict.content_digest() != second_verdict.content_digest()


def test_verdict_is_order_independent_closed_and_cannot_fabricate_pass():
    first = make_observation(
        observation_id="obs-1",
        target=resource(RID),
        revs=revisions(resource(RID)),
        coverage=cov.Coverage.complete(["topology"]),
    )
    second_target = resource(RID2, kind="mesh")
    second = make_observation(
        observation_id="obs-2",
        target=second_target,
        revs=revisions(second_target),
        coverage=cov.Coverage.complete(["budget"]),
        data={"triangles": 12},
    )
    pack = rule_pack()
    results = [
        passed("budget.triangles", cov.Coverage.complete(["budget"])),
        passed("topology.manifold"),
    ]
    ordered = vd.judge(
        rule_pack=pack,
        observations=[first, second],
        results=results,
        required_rules=["topology.manifold", "budget.triangles"],
        required_coverage=["topology", "budget"],
    )
    reordered = vd.judge(
        rule_pack=pack,
        observations=[second, first],
        results=list(reversed(results)),
        required_rules=["budget.triangles", "topology.manifold"],
        required_coverage=["budget", "topology"],
    )
    assert ordered == reordered
    assert ordered.content_digest() == reordered.content_digest()
    assert [ref.evidence_id for ref in ordered.evidence] == ["obs-1", "obs-2"]
    assert vd.Verdict.from_dict(ordered.to_dict()) == ordered
    with pytest.raises(ev.EvaluationValidationError):
        vd.Verdict.from_dict({**ordered.to_dict(), "extra": 1})
    with pytest.raises(ev.EvaluationValidationError):
        vd.Verdict.from_dict({key: value for key, value in ordered.to_dict().items() if key != "state"})
    degraded_verdict = vd.judge(
        rule_pack=pack,
        observations=[first],
        results=[degraded("shading.normals")],
        required_rules=["shading.normals"],
        required_coverage=["topology"],
    )
    assert degraded_verdict.state is vd.VerdictState.DEGRADED
    assert degraded_verdict.state is not vd.VerdictState.PASS
    with pytest.raises(ev.EvaluationValidationError):
        vd.Verdict.from_dict({**ordered.to_dict(), "coverage": degraded_verdict.coverage.to_dict()})
    with pytest.raises(ev.EvaluationValidationError):
        vd.Verdict.from_dict({**ordered.to_dict(), "state": "fail"})
    with pytest.raises(ev.EvaluationValidationError):
        vd.Verdict.from_dict({**degraded_verdict.to_dict(), "state": "pass"})
    with pytest.raises(ev.EvaluationValidationError):
        vd.Verdict.from_dict({**ordered.to_dict(), "findings": [make_finding().to_dict()]})
    with pytest.raises(ValueError):
        vd.VerdictState("pass_with_risk")
    with pytest.raises(dataclasses.FrozenInstanceError):
        ordered.state = vd.VerdictState.FAIL


# ── exception declarations never rewrite original facts or verdict ────────────


def failing_verdict():
    observation = make_observation()
    pack = rule_pack()
    locator = vd.Locator("region", {"boundary_loops": 1, "faces": [4, 5, 6]})
    finding = make_finding(
        finding_id="f-open",
        rule_id="topology.open_boundary",
        code="open_boundary",
        message="open boundary loop at the cloth sheet edge",
        locator=locator,
    )
    verdict = vd.judge(
        rule_pack=pack,
        observations=[observation],
        results=[failed("topology.open_boundary", [finding])],
        required_rules=["topology.open_boundary"],
        required_coverage=["topology"],
    )
    declaration = vd.FindingDeclaration(
        finding_id="f-open",
        locator=locator,
        reason="static cloth sheet intentionally keeps an open border",
        impact="not watertight; not for printing",
        stage="final-review",
        revisions=verdict.revisions,
        rule_version=pack,
    )
    return verdict, finding, declaration


def test_exception_overlay_preserves_original_finding_and_verdict():
    verdict, finding, declaration = failing_verdict()
    before = verdict.to_dict()
    before_digest = verdict.content_digest()
    overlay = vd.overlay_declarations(verdict, [declaration])
    assert overlay.verdict_state is vd.VerdictState.FAIL
    assert overlay.verdict_state is verdict.state
    assert overlay.findings == verdict.findings == (finding,)
    assert overlay.verdict_digest == before_digest
    assert len(overlay.declarations) == 1
    bound = overlay.declarations[0]
    assert bound.declaration == declaration
    assert bound.state is vd.DeclarationState.DECLARED_PENDING
    assert verdict.to_dict() == before
    assert verdict.content_digest() == before_digest
    assert verdict.state is vd.VerdictState.FAIL
    assert vd.ExceptionOverlay.from_dict(overlay.to_dict()) == overlay
    with pytest.raises(dataclasses.FrozenInstanceError):
        overlay.verdict_state = vd.VerdictState.PASS
    with pytest.raises(dataclasses.FrozenInstanceError):
        declaration.reason = "changed"


def test_exception_declaration_goes_stale_or_unmatched_without_changing_verdict():
    verdict, _finding, declaration = failing_verdict()

    def bound_state(candidate):
        overlay = vd.overlay_declarations(verdict, [candidate])
        assert overlay.verdict_state is vd.VerdictState.FAIL
        assert overlay.findings == verdict.findings
        return overlay.declarations[0].state

    stale_revision = dataclasses.replace(declaration, revisions=revisions(resource(RID, revision=2)))
    stale_rule = dataclasses.replace(declaration, rule_version=rule_pack("v2", DIGEST_B))
    stale_locator = dataclasses.replace(declaration, locator=vd.Locator("region", {"boundary_loops": 2}))
    unmatched = dataclasses.replace(declaration, finding_id="f-other")
    assert bound_state(stale_revision) is vd.DeclarationState.STALE
    assert bound_state(stale_rule) is vd.DeclarationState.STALE
    assert bound_state(stale_locator) is vd.DeclarationState.STALE
    assert bound_state(unmatched) is vd.DeclarationState.UNMATCHED
    with pytest.raises(ev.EvaluationValidationError):
        vd.overlay_declarations(verdict, [declaration, declaration])
    with pytest.raises(ev.EvaluationValidationError):
        vd.FindingDeclaration.from_dict({**declaration.to_dict(), "extra": 1})
    with pytest.raises(ev.EvaluationValidationError):
        vd.FindingDeclaration.from_dict(
            {key: value for key, value in declaration.to_dict().items() if key != "reason"}
        )
    assert vd.FindingDeclaration.from_dict(declaration.to_dict()) == declaration
    with pytest.raises(ev.EvaluationValidationError):
        vd.FindingDeclaration(
            "f-open",
            declaration.locator,
            "   ",
            declaration.impact,
            declaration.stage,
            declaration.revisions,
            declaration.rule_version,
        )
