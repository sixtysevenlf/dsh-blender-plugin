"""Validate the versioned modeling operator retirement ledger against the 1.7 inventory and golden fixtures."""

import copy
import json
import re
from collections import Counter
from pathlib import Path

import pytest


FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"
INVENTORY = FIXTURES / "modeling" / "legacy-operator-inventory.json"
GOLDEN = FIXTURES / "modeling" / "legacy-geometry-golden.json"
CONTRACT_GENERATION = FIXTURES / "modeling" / "contract-generation.json"
LEDGER = FIXTURES / "modeling" / "operator-retirement.json"

CATEGORIES = {
    "equivalent_replacement": "等价替代",
    "semantic_correction": "语义修正",
    "complementary_retention": "互补保留",
    "pending_organization": "待整理",
}
STATUSES = {"pending_verification", "verified_pending_approval", "approved_not_retired", "retired"}
APPROVAL_STATUSES = {"pending_user", "approved", "rejected"}
WAVES = {"unassigned", "wave1", "later", "not_applicable"}
TARGET_NAME_STATUSES = {"frozen_v1", "candidate", "unassigned", "retained"}
EVIDENCE_KINDS = {"source_static", "blender_golden_fixture", "blender_review"}
CALLER_KINDS = {"code", "host", "test", "skill", "doc", "config"}
REQUIRED_RETIREMENT_CHECKS = {
    "semantic_comparison",
    "result_equivalence",
    "error_contract",
    "side_effects",
    "output_structure",
    "caller_migration",
}
FROZEN_ACTIONS = {
    "modeling_task_read",
    "modeling_task_create",
    "modeling_task_assign",
    "modeling_task_progress",
    "modeling_task_evidence",
    "modeling_task_complete",
    "modeling_task_reopen",
    "modeling_task_revise",
    "modeling_observe",
    "modeling_modifier_list",
    "modeling_bevel_add",
    "modeling_bevel_set",
    "modeling_modifier_move",
    "modeling_modifier_enable",
    "modeling_modifier_remove",
    "modeling_modifier_bake",
    "modeling_boolean_add",
}
CANDIDATE_TASKS = {
    "immediate": "8.3",
    "bake": "8.2-8.3",
    "copy": "8.2-8.3",
    "boolean": "8.2-8.3",
    "join": "8.4",
    "repair": "8.5",
    "sculpt": "8.6",
    "numeric": "8.7",
    "recipe": "8.8",
    "help": "8.9",
    "evaluation": "6",
    "resource": "4,7",
    "review": "unresolved",
}
PLACEHOLDERS = {"unknown", "todo", "tbd", "n/a", "重复", "duplicate", "待定"}
GOLDEN_TEST = "tests/integration/blender/modeling/legacy_geometry_semantics.py"
GOLDEN_FIXTURE = "tests/fixtures/modeling/legacy-geometry-golden.json"
INVENTORY_REF = "tests/fixtures/modeling/legacy-operator-inventory.json"
MODEL_WORDS = {"model", "agent", "assistant", "worker", "minimax", "ai", "bot", "llm"}
REQUIRED_ENTRY_KEYS = {
    "id",
    "inventory_ref",
    "channel",
    "owner",
    "legacy",
    "category",
    "category_reason",
    "target_new_name",
    "target_name_status",
    "candidate_direction",
    "candidate_task",
    "candidate_note",
    "semantic_evidence",
    "callers",
    "caller_status",
    "wave",
    "status",
    "approval_status",
    "approval",
    "deferral",
    "retirement_evidence",
}


def load_json(path):
    assert path.is_file(), f"missing fixture {path}"
    return json.loads(path.read_text(encoding="utf-8"))


def load_inputs():
    inventory = load_json(INVENTORY)
    golden = load_json(GOLDEN)
    generation = load_json(CONTRACT_GENERATION)
    ledger = load_json(LEDGER)
    return ledger, inventory, golden, generation


def text_value(value, field):
    assert isinstance(value, str) and value.strip(), f"{field} must be a non-empty string"
    lowered = value.strip().lower()
    assert lowered not in PLACEHOLDERS and "重复" not in value, f"{field} uses placeholder/duplicate wording: {value!r}"
    return value.strip()


def assert_real_person(identifier, field):
    value = text_value(identifier, field)
    words = {part for part in re.split(r"[^a-z0-9]+", value.lower()) if part}
    assert not (words & MODEL_WORDS), f"{field} must name a real developer, not model/agent: {value!r}"
    return value


def validate_approval(approval, expected_scope="retirement"):
    assert isinstance(approval, dict), "approval must be an object"
    assert approval.get("approver_kind") == "real_developer", "approval requires a real developer"
    assert_real_person(approval.get("approver_id"), "approval.approver_id")
    text_value(approval.get("source"), "approval.source")
    assert approval.get("scope") == expected_scope, f"approval scope must be {expected_scope}"
    author = assert_real_person(approval.get("author_id"), "approval.author_id")
    reviewer = assert_real_person(approval.get("reviewer_id"), "approval.reviewer_id")
    assert author != reviewer, "two-person change control needs a distinct reviewer"


def validate_retirement_evidence(evidence):
    assert isinstance(evidence, dict), "retirement_evidence must be an object"
    assert evidence.get("complete") is True, "retirement_evidence.complete must be true"
    for key in REQUIRED_RETIREMENT_CHECKS:
        text_value(evidence.get(key), f"retirement_evidence.{key}")


def expected_caller_kind(path):
    if path.startswith("tests/"):
        return "test"
    if path.startswith("skills/"):
        return "skill"
    if path.startswith(("docs/", "README.md", "AGENTS.md")):
        return "doc"
    if path == "cordis.patch.yml":
        return "config"
    if path.startswith(("src/", "runtime/", "scripts/")):
        return "host"
    return "code"


def validate_callers(entry):
    callers = entry.get("callers")
    assert isinstance(callers, list), "callers must be a list"
    expected_status = "found" if callers else "none_found"
    assert entry.get("caller_status") == expected_status, "caller_status disagrees with callers"
    seen = set()
    for caller in callers:
        assert isinstance(caller, dict), "caller must be an object"
        assert set(caller) == {"path", "line", "kind"}, "caller fields must be path/line/kind"
        path = text_value(caller.get("path"), "caller.path")
        assert path in {"cordis.patch.yml", "README.md", "AGENTS.md"} or "/" in path
        assert not path.startswith("/") and ".." not in path and "\\" not in path
        assert re.match(r"^[A-Za-z0-9_./\-\u4e00-\u9fff]+\.(py|ts|mjs|md|yml|json)$", path), f"caller path is not a repo file: {path}"
        assert not path.startswith(("tests/fixtures/", "contracts/", "openspec/", "runtime/catalog/", "runtime/core/dispatcher/routes.generated"))
        assert not path.startswith("blender/python/dsh_blender_runtime/generated/")
        assert path not in {"tests/unit/python/test_modeling_inventory.py", "tests/unit/python/test_modeling_migration_ledger.py"}
        assert not path.endswith("legacy-operator-inventory.md") and not path.endswith("operator-retirement-ledger.md")
        line = caller.get("line")
        assert isinstance(line, int) and not isinstance(line, bool) and line > 0, "caller.line must be a positive integer"
        kind = caller.get("kind")
        assert kind in CALLER_KINDS, f"unknown caller kind: {kind!r}"
        assert kind == expected_caller_kind(path), f"caller kind {kind} does not match path {path}"
        key = (path, line, kind)
        assert key not in seen, f"duplicate caller {key}"
        seen.add(key)


def validate_entry(entry, inventory_entry, golden, ledger):
    assert isinstance(entry, dict), "operator entry must be an object"
    assert REQUIRED_ENTRY_KEYS <= set(entry), f"missing operator fields: {sorted(REQUIRED_ENTRY_KEYS - set(entry))}"
    op_id = entry["id"]
    assert isinstance(op_id, str) and op_id.strip(), "operator id must be a non-empty string"
    assert op_id == inventory_entry["id"]
    assert entry["inventory_ref"] == f"{INVENTORY_REF}#operators/{op_id}", "inventory_ref must point at the 1.7 record"
    legacy = entry["legacy"]
    assert legacy == {k: v for k, v in inventory_entry.items() if k != "id"}, f"legacy snapshot drifted for {op_id}"
    assert entry["channel"] == inventory_entry["channel"]
    assert entry["owner"] == inventory_entry["owner"]

    category = entry["category"]
    assert category in CATEGORIES, f"unknown category: {category!r}"
    assert CATEGORIES[category] in {"等价替代", "语义修正", "互补保留", "待整理"}
    text_value(entry.get("category_reason"), f"{op_id}.category_reason")
    acceptance = entry.get("semantic_evidence", {}).get("acceptance")
    if inventory_entry["classification"] == "complementary":
        assert category == "complementary_retention", f"complementary item must be retained: {op_id}"
    elif inventory_entry["classification"] == "correction":
        assert category == "semantic_correction", f"correction item must be semantic_correction: {op_id}"
    elif category == "equivalent_replacement":
        assert acceptance == "verified" and entry.get("retirement_evidence") is not None, f"equivalent replacement needs evidence: {op_id}"
    else:
        assert category == "pending_organization", f"unverified item must stay pending_organization: {op_id}"

    direction = entry["candidate_direction"]
    assert direction == inventory_entry["candidate"]
    assert direction in ledger["candidate_directions"], f"unknown candidate direction: {direction!r}"
    assert entry["candidate_note"] == ledger["candidate_directions"][direction]["note"]
    assert entry["candidate_task"] == ledger["candidate_directions"][direction]["task"]
    assert entry["candidate_task"] == CANDIDATE_TASKS[direction]

    name = entry["target_new_name"]
    name_status = entry["target_name_status"]
    assert name_status in TARGET_NAME_STATUSES, f"unknown target_name_status: {name_status!r}"
    frozen = set(ledger["baseline"]["frozen_actions"])
    if name is not None:
        assert isinstance(name, str) and re.match(r"^modeling_[a-z0-9_]+$", name), f"invalid target new name: {name!r}"
        assert "vision" not in name, "vision names are outside retirement"
        if name in frozen:
            assert name_status == "frozen_v1", f"frozen name must be frozen_v1: {name}"
        else:
            assert name_status == "candidate", f"unfrozen new name must be marked candidate: {name}"
    else:
        assert name_status in {"unassigned", "retained"}, f"null target has invalid status: {name_status}"
        if category == "complementary_retention":
            assert name_status == "retained"
        else:
            assert name_status == "unassigned"
    if name_status == "frozen_v1":
        assert name in frozen
    if name_status == "candidate":
        assert name is not None and name not in frozen

    evidence = entry["semantic_evidence"]
    assert isinstance(evidence, dict), f"semantic_evidence must be an object: {op_id}"
    for key in ("inventory_source", "effects", "inventory_evidence", "evidence_kind", "acceptance"):
        assert key in evidence, f"semantic_evidence missing {key}: {op_id}"
    assert evidence["inventory_source"] == inventory_entry["source"]
    assert evidence["effects"] == inventory_entry["effects"]
    text_value(evidence["effects"], f"{op_id}.semantic_evidence.effects")
    assert re.match(r"^[A-Za-z0-9_./-]+:\d+$", evidence["inventory_source"]), f"bad source ref: {op_id}"
    assert evidence["inventory_evidence"] == inventory_entry["evidence"]
    kind = evidence["evidence_kind"]
    assert kind in EVIDENCE_KINDS, f"unknown evidence_kind: {kind!r}"
    golden_case = evidence.get("golden_case")
    review = evidence.get("review")
    if golden_case is not None:
        assert kind == "blender_golden_fixture"
        assert golden_case == inventory_entry.get("golden_case") and golden_case in golden
        assert evidence.get("golden_fixture") == GOLDEN_FIXTURE
        assert evidence.get("golden_test") == GOLDEN_TEST
    elif "review" in inventory_entry:
        assert kind == "blender_review"
        assert review == inventory_entry["review"]
        assert isinstance(review, dict)
        assert review.get("cases", 0) > 0
        text_value(review.get("observed"), f"{op_id}.review.observed")
        text_value(review.get("limit"), f"{op_id}.review.limit")
        assert review.get("outcome")
    else:
        assert kind == "source_static"
        assert review is None and golden_case is None
        assert inventory_entry["evidence"] == "source"
    assert evidence["acceptance"] in {"unverified", "verified"}
    if evidence["acceptance"] == "verified":
        assert entry["retirement_evidence"] is not None
    else:
        assert entry["retirement_evidence"] is None

    validate_callers(entry)

    wave = entry["wave"]
    assert wave in WAVES, f"unknown wave: {wave!r}"
    if category == "complementary_retention":
        assert wave == "not_applicable", f"complementary item must not enter a retirement wave: {op_id}"
    elif wave == "unassigned":
        pass
    else:
        assert wave in {"wave1", "later"}
        assert entry["approval_status"] == "approved" and entry["approval"] is not None
        validate_approval(entry["approval"])
        validate_retirement_evidence(entry["retirement_evidence"])

    status = entry["status"]
    assert status in STATUSES, f"unknown status: {status!r}"
    approval_status = entry["approval_status"]
    assert approval_status in APPROVAL_STATUSES, f"unknown approval_status: {approval_status!r}"
    if approval_status == "approved":
        validate_approval(entry["approval"])
    else:
        assert entry["approval"] is None, f"non-approved entry must not carry approval: {op_id}"
    deferral = entry["deferral"]
    if deferral is not None:
        validate_approval(deferral, expected_scope="deferral")
        assert approval_status != "approved" and status != "retired", "deferral is not retirement approval"
    if status == "pending_verification":
        assert evidence["acceptance"] == "unverified"
        assert entry["retirement_evidence"] is None
    elif status == "verified_pending_approval":
        assert evidence["acceptance"] == "verified"
        validate_retirement_evidence(entry["retirement_evidence"])
        assert approval_status != "approved"
    else:
        assert evidence["acceptance"] == "verified"
        validate_retirement_evidence(entry["retirement_evidence"])
        assert approval_status == "approved"
    if status == "retired":
        assert category in {"equivalent_replacement", "semantic_correction"}, "only verified replacement/correction can retire"
        assert wave in {"wave1", "later"}
        assert deferral is None
    if status != "retired":
        assert not (wave in {"wave1", "later"} and entry["retirement_evidence"] is None)


def validate_ledger(ledger, inventory, golden, generation):
    assert isinstance(ledger, dict), "ledger must be an object"
    assert ledger.get("version") == 1, "ledger version must be 1"
    assert ledger.get("task") == "8.1"
    baseline = ledger["baseline"]
    assert baseline["inventory"] == INVENTORY_REF
    assert baseline["inventory_version"] == inventory["version"] == 1
    assert baseline["inventory_baseline"] == inventory["baseline"] == "2f08157b4f4e4748cd9fee3e6b01df456bf559a2"
    assert baseline["golden_fixture"] == inventory["golden_fixture"] == GOLDEN_FIXTURE
    assert baseline["review_run"] == inventory["review_run"]
    assert set(baseline["frozen_actions"]) == FROZEN_ACTIONS, "frozen action set drifted from v1 interface"
    assert len(baseline["frozen_actions"]) == len(FROZEN_ACTIONS)

    control = ledger["change_control"]
    assert control["version"] == 1
    assert control["two_person"] is True
    assert control["approver_kind"] == "real_developer"
    assert control["model_or_agent_may_approve"] is False
    assert control["deferral_is_not_approval"] is True
    assert control["recorded_approvals"] == []
    assert control["recorded_deferrals"] == []
    assert set(control["approval_statuses"]) == APPROVAL_STATUSES
    assert set(control["statuses"]) == STATUSES
    assert set(control["required_for_retirement"]) == REQUIRED_RETIREMENT_CHECKS | {"user_approval", "two_person_review"}
    text_value(control.get("note"), "change_control.note")

    directions = ledger["candidate_directions"]
    assert set(directions) == set(inventory["candidates"]) == set(CANDIDATE_TASKS)
    for key, note in inventory["candidates"].items():
        assert directions[key]["note"] == note
        assert directions[key]["task"] == CANDIDATE_TASKS[key]

    categories = ledger["categories"]
    assert set(categories) == set(CATEGORIES)
    for key, label in CATEGORIES.items():
        assert categories[key]["label"] == label
        text_value(categories[key].get("definition"), f"categories.{key}.definition")

    waves = ledger["waves"]
    assert set(waves) == WAVES
    for key in WAVES:
        text_value(waves[key].get("definition"), f"waves.{key}.definition")

    policy = ledger["target_name_policy"]
    text_value(policy.get("frozen_source"), "target_name_policy.frozen_source")
    text_value(policy.get("candidate_rule"), "target_name_policy.candidate_rule")

    vision = ledger["vision_policy"]
    assert vision["family"] == "vision" and vision["excluded_from_retirement"] is True
    expected_additions = [row for row in generation["baseline"]["catalogAdditions"] if row["family"] == "vision"]
    assert vision["catalog_additions"] == expected_additions
    vision_excluded = {
        name for group in inventory["excluded"] if group["family"] == "vision" for name in group["ops"]
    }
    assert vision_excluded

    operators = ledger["operators"]
    assert isinstance(operators, list) and len(operators) == len(inventory["operators"]) == 218
    inventory_by_id = {row["id"]: row for row in inventory["operators"]}
    ids = [row["id"] for row in operators]
    assert len(ids) == len(set(ids)), "duplicate operator ids"
    assert set(ids) == set(inventory_by_id), "ledger must cover every 1.7 inventory record exactly once"
    assert all(not op_id.startswith("vision") for op_id in ids)
    for row in operators:
        assert row["owner"] == inventory_by_id[row["id"]]["owner"]
        assert row["legacy"].get("op") not in vision_excluded
        assert not str(row["legacy"].get("op", "")).startswith("vision_")
        validate_entry(row, inventory_by_id[row["id"]], golden, ledger)

    by_channel = Counter(row["channel"] for row in operators)
    by_category = Counter(row["category"] for row in operators)
    by_status = Counter(row["status"] for row in operators)
    by_approval = Counter(row["approval_status"] for row in operators)
    by_evidence = Counter(row["semantic_evidence"]["evidence_kind"] for row in operators)
    by_wave = Counter(row["wave"] for row in operators)
    target_named = sum(1 for row in operators if row["target_new_name"] is not None)
    target_status = Counter(row["target_name_status"] for row in operators)
    callers_total = sum(len(row["callers"]) for row in operators)
    with_callers = sum(1 for row in operators if row["callers"])
    without_callers = len(operators) - with_callers
    retired = sum(1 for row in operators if row["status"] == "retired")
    approved = sum(1 for row in operators if row["approval_status"] == "approved")

    assert by_channel == Counter({"plan": 160, "python": 48, "route": 7, "opt": 3})
    assert by_category == Counter(
        {
            "equivalent_replacement": 0,
            "semantic_correction": 1,
            "complementary_retention": 10,
            "pending_organization": 207,
        }
    )
    assert by_status == Counter({"pending_verification": 218})
    assert by_approval == Counter({"pending_user": 218})
    assert by_evidence == Counter({"source_static": 194, "blender_golden_fixture": 6, "blender_review": 18})
    assert by_wave == Counter({"unassigned": 208, "not_applicable": 10})
    assert retired == 0 and approved == 0
    assert target_named == 3
    assert target_status == Counter({"frozen_v1": 3, "retained": 7, "unassigned": 208})
    assert with_callers >= 150 and without_callers <= 60 and callers_total >= 1000
    assert sum(1 for row in operators for caller in row["callers"] if caller["kind"] == "test") > 0

    for key, label in CATEGORIES.items():
        assert categories[key]["count"] == by_category[key]

    summary = ledger["summary"]
    assert summary["operators_total"] == 218
    assert summary["by_channel"] == dict(by_channel)
    assert summary["by_category"] == dict(by_category)
    assert summary["by_status"] == dict(by_status)
    assert summary["by_approval_status"] == dict(by_approval)
    assert summary["by_evidence_kind"] == dict(by_evidence)
    assert summary["by_wave"] == dict(by_wave)
    assert summary["by_target_name_status"] == dict(target_status)
    assert summary["callers_total"] == callers_total
    assert summary["with_callers"] == with_callers
    assert summary["without_callers"] == without_callers
    assert summary["target_named"] == target_named
    assert summary["retired"] == 0
    assert summary["approved"] == 0
    assert summary["vision_in_operators"] == 0

    by_id = {row["id"]: row for row in operators}
    for op_id, row in by_id.items():
        if row["legacy"].get("golden_case"):
            assert GOLDEN_TEST in {caller["path"] for caller in row["callers"]}, f"golden caller missing: {op_id}"
    expected_callers = {
        "geometry.blockout._add_bevel": "blender/python/dsh_blender_runtime/geometry/blockout/ops.py",
        "geometry.geo.boolean": "blender/python/dsh_blender_runtime/assembly/assembly/repair.py",
        "plan.sculpt_scan": "blender/python/dsh_blender_runtime/geometry/sculpt.py",
        "opt.analyze": "src/tools/op/opt.ts",
        "plan.status": "src/tools/op/plan.ts",
    }
    for op_id, path in expected_callers.items():
        assert path in {caller["path"] for caller in by_id[op_id]["callers"]}, f"missing real caller for {op_id}"


def test_ledger_matches_inventory_and_has_no_retirement_without_approval():
    ledger, inventory, golden, generation = load_inputs()
    validate_ledger(ledger, inventory, golden, generation)


def test_rejects_duplicate_operator_ids():
    ledger, inventory, golden, generation = load_inputs()
    broken = copy.deepcopy(ledger)
    broken["operators"].append(copy.deepcopy(broken["operators"][0]))
    with pytest.raises(AssertionError):
        validate_ledger(broken, inventory, golden, generation)


def test_rejects_unknown_or_generic_duplicate_status_and_category():
    ledger, inventory, golden, _ = load_inputs()
    inv = {row["id"]: row for row in inventory["operators"]}
    for bad in ("unknown", "重复", "duplicate"):
        broken = copy.deepcopy(ledger)
        broken["operators"][0]["category"] = bad
        with pytest.raises(AssertionError):
            validate_entry(broken["operators"][0], inv[broken["operators"][0]["id"]], golden, broken)
        broken = copy.deepcopy(ledger)
        broken["operators"][0]["approval_status"] = bad
        with pytest.raises(AssertionError):
            validate_entry(broken["operators"][0], inv[broken["operators"][0]["id"]], golden, broken)
        broken = copy.deepcopy(ledger)
        broken["operators"][0]["semantic_evidence"]["evidence_kind"] = bad
        with pytest.raises(AssertionError):
            validate_entry(broken["operators"][0], inv[broken["operators"][0]["id"]], golden, broken)
        broken = copy.deepcopy(ledger)
        broken["operators"][0]["category_reason"] = bad
        with pytest.raises(AssertionError):
            validate_entry(broken["operators"][0], inv[broken["operators"][0]["id"]], golden, broken)


def test_only_complete_evidence_and_real_developer_approval_can_retire():
    ledger, inventory, golden, _ = load_inputs()
    inv = {row["id"]: row for row in inventory["operators"]}
    entry = next(row for row in ledger["operators"] if row["category"] == "pending_organization")
    op_id = entry["id"]

    def approved():
        return {
            "approver_kind": "real_developer",
            "approver_id": "dev-alice",
            "source": "review-thread-42",
            "scope": "retirement",
            "author_id": "dev-bob",
            "reviewer_id": "dev-carol",
        }

    def evidence():
        return {"complete": True, **{key: f"evidence:{key}" for key in REQUIRED_RETIREMENT_CHECKS}}

    candidate = copy.deepcopy(entry)
    candidate.update(
        {
            "category": "equivalent_replacement",
            "category_reason": "已具备完整替代验收证据并获用户批准",
            "status": "retired",
            "wave": "wave1",
            "approval_status": "approved",
            "approval": approved(),
            "retirement_evidence": evidence(),
        }
    )
    candidate["semantic_evidence"]["acceptance"] = "verified"
    validate_entry(candidate, inv[op_id], golden, ledger)

    for mutation in (
        lambda item: item.update(status="retired"),
        lambda item: item.update(
            status="retired", retirement_evidence=evidence(), **{"semantic_evidence": {**item["semantic_evidence"], "acceptance": "verified"}}
        ),
        lambda item: item.update(
            status="retired", approval_status="approved", approval=approved(),
            **{"semantic_evidence": {**item["semantic_evidence"], "acceptance": "verified"}}
        ),
    ):
        broken = copy.deepcopy(entry)
        mutation(broken)
        with pytest.raises(AssertionError):
            validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(candidate)
    broken["retirement_evidence"] = {"complete": True, "semantic_comparison": "x"}
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    for bad_approval in (
        {**approved(), "approver_kind": "model"},
        {**approved(), "approver_kind": "model"},
        {**approved(), "approver_id": "agent-worker"},
        {**approved(), "reviewer_id": "dev-bob"},
        {**approved(), "scope": "deferral"},
        {**approved(), "source": ""},
    ):
        broken = copy.deepcopy(candidate)
        broken["approval"] = bad_approval
        with pytest.raises(AssertionError):
            validate_entry(broken, inv[op_id], golden, ledger)


def test_rejects_deferral_as_approval():
    ledger, inventory, golden, _ = load_inputs()
    inv = {row["id"]: row for row in inventory["operators"]}
    entry = ledger["operators"][0]
    op_id = entry["id"]

    broken = copy.deepcopy(entry)
    broken["approval_status"] = "deferred"
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(entry)
    broken["approval_status"] = "approved"
    broken["approval"] = {
        "approver_kind": "real_developer",
        "approver_id": "dev-alice",
        "source": "defer-1",
        "scope": "deferral",
        "author_id": "dev-bob",
        "reviewer_id": "dev-carol",
    }
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(entry)
    broken["deferral"] = {
        "approver_kind": "model",
        "approver_id": "agent-worker",
        "source": "self-approval",
        "scope": "deferral",
        "author_id": "agent-worker",
        "reviewer_id": "agent-worker",
    }
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(entry)
    broken["status"] = "retired"
    broken["wave"] = "wave1"
    broken["category"] = "equivalent_replacement"
    broken["category_reason"] = "已具备完整替代验收证据并获用户批准"
    broken["semantic_evidence"]["acceptance"] = "verified"
    broken["retirement_evidence"] = {"complete": True, **{key: f"evidence:{key}" for key in REQUIRED_RETIREMENT_CHECKS}}
    broken["approval_status"] = "approved"
    broken["approval"] = {
        "approver_kind": "real_developer",
        "approver_id": "dev-alice",
        "source": "retire-1",
        "scope": "retirement",
        "author_id": "dev-bob",
        "reviewer_id": "dev-carol",
    }
    broken["deferral"] = {
        "approver_kind": "real_developer",
        "approver_id": "dev-alice",
        "source": "defer-1",
        "scope": "deferral",
        "author_id": "dev-bob",
        "reviewer_id": "dev-carol",
    }
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)


def test_rejects_vision_mixing_into_retirement_set():
    ledger, inventory, golden, generation = load_inputs()
    broken = copy.deepcopy(ledger)
    vision_row = copy.deepcopy(broken["operators"][0])
    vision_row["id"] = "vision.vision_detect"
    vision_row["legacy"] = {**vision_row["legacy"], "family": "vision", "op": "vision_detect", "channel": "plan"}
    broken["operators"].append(vision_row)
    with pytest.raises(AssertionError):
        validate_ledger(broken, inventory, golden, generation)

    inv = {row["id"]: row for row in inventory["operators"]}
    entry = copy.deepcopy(ledger["operators"][0])
    entry["target_new_name"] = "vision_infer"
    entry["target_name_status"] = "candidate"
    with pytest.raises(AssertionError):
        validate_entry(entry, inv[entry["id"]], golden, ledger)


def test_unfrozen_new_names_must_be_marked_candidate():
    ledger, inventory, golden, _ = load_inputs()
    inv = {row["id"]: row for row in inventory["operators"]}
    entry = copy.deepcopy(ledger["operators"][0])
    entry["target_new_name"] = "modeling_unfrozen_new_op"
    entry["target_name_status"] = "frozen_v1"
    with pytest.raises(AssertionError, match="candidate"):
        validate_entry(entry, inv[entry["id"]], golden, ledger)
    entry["target_name_status"] = "candidate"
    validate_entry(entry, inv[entry["id"]], golden, ledger)


def test_rejects_placeholder_callers_evidence_and_wave_without_approval():
    ledger, inventory, golden, _ = load_inputs()
    inv = {row["id"]: row for row in inventory["operators"]}
    base = ledger["operators"][0]
    op_id = base["id"]

    broken = copy.deepcopy(base)
    broken["callers"] = [{"path": "unknown", "line": 1, "kind": "doc"}]
    broken["caller_status"] = "found"
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(base)
    broken["callers"] = []
    broken["caller_status"] = "found"
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(base)
    broken["semantic_evidence"]["effects"] = "重复"
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(base)
    broken["wave"] = "wave1"
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(base)
    broken["target_name_status"] = "unknown"
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)

    broken = copy.deepcopy(base)
    broken["status"] = "unknown"
    with pytest.raises(AssertionError):
        validate_entry(broken, inv[op_id], golden, ledger)
