"""Validate the high-risk-v1 policy draft fixture without running Blender.

The policy is a draft/pending proposal: this test checks structure, versioning,
observable evidence and truthful approval state. It does not approve content,
activate runtime behavior or mark task 6.0 complete.
"""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "tests" / "fixtures" / "modeling" / "high-risk-v1.json"
SLUG = re.compile(r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")
REQUIRED_CATEGORIES = {
    "non-finite-coordinates",
    "evaluation-unavailable",
    "watertight-printability-promise-violated",
    "inconsistent-solid-orientation",
    "unusable-evaluated-geometry",
}
BANNED_THRESHOLD_KEYS = ("max_", "min_", "ratio", "score", "percent", "budget_limit")


def load_fixture():
    assert FIXTURE.is_file(), f"missing high-risk policy fixture: {FIXTURE}"
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_fixture_is_draft_pending_proposal():
    data = load_fixture()
    assert data["version"] == 1
    assert isinstance(data["rule_version"], str) and data["rule_version"].startswith("high-risk-v1.")
    assert data["status"] == "draft"
    approval = data["approval"]
    assert approval["state"] == "pending"
    assert approval["approved_by"] is None
    assert approval["approved_at"] is None
    assert approval["task_checked"] is False
    assert "不触发" in approval["note"] and "不伪造" in approval["note"]


def test_every_high_risk_category_has_stable_identity_and_evidence():
    data = load_fixture()
    categories = data["categories"]
    assert isinstance(categories, list) and categories
    ids = [item["id"] for item in categories]
    assert len(ids) == len(set(ids)), "duplicate category id"
    assert set(ids) == REQUIRED_CATEGORIES
    for item in categories:
        assert SLUG.match(item["id"]), item["id"]
        assert item["version"] == data["rule_version"]
        assert item["title"].strip()
        assert item["disposition"] == "high_risk_block"
        applicability = item["applicability"]
        assert isinstance(applicability["purpose"], list) and applicability["purpose"]
        assert isinstance(applicability["not_applicable_when"], list) and applicability["not_applicable_when"]
        assert isinstance(applicability["requires_explicit_commitment"], bool)
        evidence = item["observable_evidence"]
        assert isinstance(evidence, list) and evidence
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
