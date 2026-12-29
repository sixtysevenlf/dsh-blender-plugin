"""Validate the approved high-risk-v1 policy fixture without running Blender.

The fixture records an explicit developer content acceptance for exactly five
categories. This test pins the approved version, classification parameters and
approval provenance so drift or a self-reported replacement fails. It does not
implement the 6.4 gate, grant any individual risk exemption or check task 6.0.
"""

import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "tests" / "fixtures" / "modeling" / "high-risk-v1.json"
SLUG = re.compile(r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")
EXPECTED_RULE_VERSION = "high-risk-v1"
EXPECTED_DRAFT_VERSION = "high-risk-v1.draft.1"
EXPECTED_DOC_SHA256 = "740492E9601027CC47C5278868DC2FB647EE24A794CF6964EBF5EAF49775DF8A"
EXPECTED_POLICY_SHA256 = "70D65FFA77287D407BFCAE06901242067015FC4272E99046091E105313451557"
EXPECTED_CLASSIFICATION_SHA256 = "76790be809adbff35b438dbb488c6a0bbba1586f8c7ec0350117f18c790215d4"
EXPECTED_CATEGORIES = {
    "non-finite-coordinates": (False, {"evaluated_vertex_coordinate_non_finite"}),
    "evaluation-unavailable": (False, {"evaluated_stack_failed"}),
    "watertight-printability-promise-violated": (
        True,
        {"evaluated_boundary_edges_present", "evaluated_non_manifold_edges_present"},
    ),
    "inconsistent-solid-orientation": (True, {"evaluated_closed_solid_winding_inconsistent"}),
    "unusable-evaluated-geometry": (
        False,
        {"evaluated_deliverable_empty", "evaluated_faces_all_zero_area"},
    ),
}
BANNED_THRESHOLD_KEYS = ("max_", "min_", "ratio", "score", "percent", "budget_limit")


def load_fixture():
    assert FIXTURE.is_file(), f"missing high-risk policy fixture: {FIXTURE}"
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_fixture_is_approved_reviewed_record_with_original_provenance():
    data = load_fixture()
    assert data["version"] == 1
    assert data["rule_version"] == EXPECTED_RULE_VERSION
    assert data["status"] == "approved"
    assert data["stability"] == "reviewed"
    assert "exemptions" not in data
    approval = data["approval"]
    assert approval["state"] == "approved"
    assert approval["origin"] == "developer_explicit_content_acceptance"
    assert approval["approved_by"] == "sixtysevenlf"
    assert approval["approved_at"] == "2026-12-28"
    assert approval["decision_ref"] == "ask_91a659912f7cbe496e80adef"
    assert approval["decision_quote"] == "批准这五类规则和对应正文"
    assert approval["purpose"] == "作为 6.4 的开发依据"
    assert approval["includes_exemptions"] is False
    assert approval["is_individual_waiver"] is False
    assert approval["task_checked"] is False
    assert approval["self_report_replaces_record"] is False
    serialized = json.dumps(approval, ensure_ascii=False).lower()
    assert "pending" not in serialized
    assert "未获开发者" not in serialized
    authority = approval["authority"]
    assert "Agent 自报" in authority and "不得替换" in authority and "个别风险豁免" in authority
    boundaries = " ".join(approval["boundaries"])
    for phrase in ("仅限这五类", "不含任何豁免", "个别风险豁免", "HumanDecisionRef"):
        assert phrase in boundaries, phrase
    draft = data["source_draft"]
    assert draft["version"] == EXPECTED_DRAFT_VERSION
    assert draft["document_sha256"] == EXPECTED_DOC_SHA256
    assert draft["policy_sha256"] == EXPECTED_POLICY_SHA256
    assert draft["original_staging_path"] == (
        "temp/test-artifacts/skills/blender-modeling/references/rules/high-risk-v1.md"
    )
    assert draft["preserved_copy"] == "local-workspace/risk-approval/high-risk-v1-original.md"


def test_every_high_risk_category_has_stable_identity_and_evidence():
    data = load_fixture()
    categories = data["categories"]
    assert isinstance(categories, list) and categories
    ids = [item["id"] for item in categories]
    assert len(ids) == len(set(ids)), "duplicate category id"
    assert set(ids) == set(EXPECTED_CATEGORIES)
    canonical = json.dumps(categories, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    assert hashlib.sha256(canonical.encode("utf-8")).hexdigest() == EXPECTED_CLASSIFICATION_SHA256
    for item in categories:
        assert SLUG.match(item["id"]), item["id"]
        assert item["version"] == EXPECTED_RULE_VERSION == data["rule_version"]
        assert item["title"].strip()
        assert item["disposition"] == "high_risk_block"
        requires_commitment, expected_facts = EXPECTED_CATEGORIES[item["id"]]
        applicability = item["applicability"]
        assert applicability["requires_explicit_commitment"] == requires_commitment
        assert isinstance(applicability["purpose"], list) and applicability["purpose"]
        assert isinstance(applicability["not_applicable_when"], list) and applicability["not_applicable_when"]
        evidence = item["observable_evidence"]
        assert isinstance(evidence, list) and evidence
        assert {row["fact"] for row in evidence} == expected_facts
        assert len(evidence) == len(expected_facts)
        for row in evidence:
            assert row["fact"].strip()
            assert row["observation"].strip()
            assert row["locator"].strip()
            assert row["threshold"] is None, f"invented threshold in {item['id']}: {row['fact']}"
        assert isinstance(item["counterexamples"], list) and len(item["counterexamples"]) >= 2
        assert all(isinstance(text, str) and text.strip() for text in item["counterexamples"])
        assert isinstance(item["basis"], list) and item["basis"]
        assert all(isinstance(text, str) and text.strip() for text in item["basis"])
        assert isinstance(item["owner"], str) and item["owner"].strip()
        assert "HumanDecisionRef" in item["required_action"]
        assert "修复" in item["required_action"]


def test_explicit_purpose_limits_promise_based_categories():
    data = load_fixture()
    by_id = {item["id"]: item for item in data["categories"]}
    for cid in ("watertight-printability-promise-violated", "inconsistent-solid-orientation"):
        item = by_id[cid]
        assert item["applicability"]["requires_explicit_commitment"] is True
        joined = " ".join(item["applicability"]["purpose"])
        assert "明示" in joined or "承诺" in joined
        excluded = " ".join(item["applicability"]["not_applicable_when"])
        assert "开放" in excluded
    for cid in ("non-finite-coordinates", "evaluation-unavailable", "unusable-evaluated-geometry"):
        assert by_id[cid]["applicability"]["requires_explicit_commitment"] is False


def test_style_facts_and_unknown_coverage_have_explicit_dispositions():
    data = load_fixture()
    style = data["general_style_facts"]
    assert style["disposition"] == "not_high_risk"
    examples = " ".join(style["examples"])
    for term in ("极点", "四边面", "开放边界"):
        assert term in examples
    assert "不得" in style["rule"] and "高风险" in style["rule"]
    unknown = data["unknown_or_insufficient_coverage"]
    assert unknown["disposition"] == "degraded"
    assert unknown["is_low_risk"] is False
    assert unknown["waivable"] is False
    assert "低风险" in unknown["rule"]


def test_ownership_requires_review_test_update_and_developer_acceptance():
    data = load_fixture()
    ownership = data["ownership"]
    assert "领域负责人" in ownership["rule_owner"]
    assert "版本化交付策略" in ownership["delivery_policy"]
    assert "评审" in ownership["change_process"]
    assert "递增" in ownership["change_process"]
    assert "test_modeling_high_risk_policy.py" in ownership["change_process"]
    assert "开发者" in ownership["content_acceptance"]
    assert "记录授权" in ownership["content_acceptance"]


def test_no_invented_threshold_fields():
    data = load_fixture()

    def walk(node, trail):
        if isinstance(node, dict):
            for key, value in node.items():
                assert not any(key.startswith(prefix) for prefix in BANNED_THRESHOLD_KEYS), f"{trail}.{key}"
                walk(value, f"{trail}.{key}")
        elif isinstance(node, list):
            for index, value in enumerate(node):
                walk(value, f"{trail}[{index}]")

    walk(data, "fixture")
