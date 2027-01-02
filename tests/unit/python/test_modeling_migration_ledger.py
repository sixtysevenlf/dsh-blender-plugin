"""Validate the versioned modeling operator retirement ledger against the 1.7 inventory and golden fixtures."""

import copy
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[3]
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
        assert deferral.get("operator_id") == op_id, "deferral.operator_id must match the legacy operator"
        text_value(deferral.get("usage_scope"), "deferral.usage_scope")
        text_value(deferral.get("deadline"), "deferral.deadline")
        assert_real_person(deferral.get("owner"), "deferral.owner")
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

    validate_migration_audit(ledger, inventory, golden, generation)


def test_ledger_matches_inventory_and_has_no_retirement_without_approval():
    ledger, inventory, golden, generation = load_inputs()
    validate_ledger(ledger, inventory, golden, generation)


def _validate_runtime_observations(ledger):
    snapshot = ledger.get("runtime_observations")
    assert isinstance(snapshot, dict), "missing per-operator runtime observations"
    assert set(snapshot) == {"version", "source_commit", "probes", "entries"}
    assert snapshot["version"] == 1
    assert re.fullmatch(r"[0-9a-f]{40}", snapshot["source_commit"])
    rows = snapshot["entries"]
    assert [row["id"] for row in rows] == [item["id"] for item in ledger["operators"]], "observation coverage"
    mappings = {item["id"]: item for item in ledger["migration_audit"]["entries"]}
    probes = snapshot["probes"]
    assert set(probes) == {row["group"] for row in rows}, "observation groups"
    grouped = {name: [] for name in probes}
    fields = {"id", "route", "sample", "observed", "effect", "outcome", "limit"}
    for row in rows:
        assert set(row) == fields | {"group", "target_names", "relationship"}, "observation fields"
        mapping = mappings[row["id"]]
        assert row["target_names"] == mapping["new_actions"], "observation target drift"
        assert row["relationship"] == mapping["relationship"], "observation relationship drift"
        assert row["outcome"] in {"success", "rejected", "unsupported"}, "unmeasured operator"
        assert isinstance(row["limit"], str)
        if row["outcome"] != "success":
            assert row["limit"].strip(), "rejection needs a boundary"
        for field in ("route", "sample", "observed", "effect"):
            value = row[field]
            assert isinstance(value, str) and value.strip().lower() not in PLACEHOLDERS | {""}, "empty observation"
        grouped[row["group"]].append({key: row[key] for key in fields})
    for name, records in grouped.items():
        source = probes[name]
        assert set(source) == {"engine", "probe_sha256", "rows_sha256"}
        text_value(source["engine"], "engine")
        assert re.fullmatch(r"[0-9a-f]{64}", source["probe_sha256"])
        raw = json.dumps(records, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        assert hashlib.sha256(raw).hexdigest() == source["rows_sha256"], "observation digest mismatch"


def test_runtime_observations_match_the_inventory_and_preserve_actual_failure_results():
    ledger, _, _, _ = load_inputs()
    _validate_runtime_observations(ledger)
    rows = ledger["runtime_observations"]["entries"]
    assert any(row["outcome"] != "success" for row in rows)
    assert any(row["outcome"] == "success" for row in rows)
    for key, bad, reason in (
        ("observed", "", "empty observation"),
        ("observed", "altered measurement", "observation digest"),
        ("outcome", "unverified", "unmeasured operator"),
        ("target_names", ["modeling_invented"], "observation target drift"),
        ("relationship", "equivalent", "observation relationship drift"),
        ("approval", True, "observation fields"),
    ):
        original = rows[0]
        rows[0] = {**original, key: bad}
        with pytest.raises(AssertionError, match=reason):
            _validate_runtime_observations(ledger)
        rows[0] = original
    rejected = next(row for row in rows if row["outcome"] != "success")
    limit = rejected["limit"]
    rejected["limit"] = ""
    with pytest.raises(AssertionError, match="rejection needs a boundary"):
        _validate_runtime_observations(ledger)
    rejected["limit"] = limit
    rows[0] = rows[1]
    with pytest.raises(AssertionError, match="observation coverage"):
        _validate_runtime_observations(ledger)


def test_deferral_must_identify_the_affected_operator_scope_deadline_and_responsible_owner():
    ledger, inventory, golden, _ = load_inputs()
    entry = copy.deepcopy(next(row for row in ledger["operators"] if row["id"] == "plan.sculpt_apply"))
    original = next(row for row in inventory["operators"] if row["id"] == entry["id"])
    # This local shape test is never inserted into the real approval ledger.
    record = {
        "scope": "deferral", "approver_kind": "real_developer", "approver_id": "dev-example",
        "source": "fixture-only", "author_id": "author-example", "reviewer_id": "reviewer-example",
        "operator_id": entry["id"], "usage_scope": "fixture-only", "deadline": "2030-01-01", "owner": "owner-example",
    }
    entry["deferral"] = record
    validate_entry(entry, original, golden, ledger)
    for field in ("operator_id", "usage_scope", "deadline", "owner"):
        entry["deferral"] = {key: value for key, value in record.items() if key != field}
        with pytest.raises(AssertionError, match=field):
            validate_entry(entry, original, golden, ledger)
    for field, value in (("operator_id", "plan.sculpt_scan"), ("deadline", "  "), ("owner", "agent-worker")):
        entry["deferral"] = {**record, field: value}
        with pytest.raises(AssertionError, match=field):
            validate_entry(entry, original, golden, ledger)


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

AUDIT_RELATIONSHIPS = {
    "public_replacement_candidate",
    "kernel_replacement_candidate",
    "partial_or_composed",
    "none",
}
AUDIT_BLOCKERS = {
    "no_direct_new_action",
    "partial_coverage_only",
    "public_kernel_path_gated_by_rollout_evidence",
    "pure_compute_path_gated_by_rollout_worker",
    "host_task_path_gated_by_rollout",
    "public_dispatch_unwired",
    "isolated_kernel_only",
    "pure_compute_adapter_unwired",
    "public_channel_unwired",
    "complementary_retention",
    "whole_stack_vs_single_effect",
    "recipe_production_caller_binding_missing_8_8",
    "help_actual_smoke_missing_8_9",
    "legacy_short_address_bug",
    "legacy_review_contains_failures",
    "gui_viewport_dependency",
    "selftest_helper",
}
AUDIT_REQUIRED_CHECKS = {
    "semantic_comparison",
    "result_equivalence",
    "error_contract",
    "side_effects",
    "output_structure",
    "caller_migration",
    "user_approval",
    "two_person_review",
}
AUDIT_ENTRY_KEYS = {
    "id",
    "channel",
    "owner",
    "new_actions",
    "relationship",
    "mapping_basis",
    "complementary_difference",
    "missing_checks",
    "blockers",
    "missing_reason",
    "evidence_refs",
    "legacy_presence",
    "caller_migration",
    "review",
    "decision_required",
}
AUDIT_NEW_ACTION_KEYS = {
    "op",
    "owner",
    "tier",
    "effect",
    "summary",
    "wiring",
    "wired_public",
    "implementation",
    "evidence_tests",
}
AUDIT_OWNED_FILES = {
    "tests/unit/python/test_modeling_migration_ledger.py",
    "tests/contract/modeling/retired-wave1.test.ts",
    "tests/integration/blender/modeling/retired_names_runtime.py",
}
AUDIT_GENERIC_PHRASES = {"unknown", "todo", "tbd", "n/a", "重复", "duplicate", "待定", "同前", "略", "见上", "同上"}
EXPECTED_DECISION_IDS = {
    "plan.sculpt_apply",
    "plan.sculpt_remesh",
    "plan.fix_repair",
    "plan.fix_decimate",
    "plan.shape_draft",
    "plan.shape_draft_check",
    "plan.shape_plan",
    "plan.shape_help",
    "geometry.geo.apply_mods",
    "geometry.geo.shade_auto",
    "geometry.geo.shade_flat",
    "geometry.geo.recalc_normals",
    "geometry.geo.box",
    "geometry.geo.cyl",
    "geometry.geo.prism",
    "geometry.geo.loft",
    "geometry.geo.stack",
    "geometry.geo.hole_cut",
    "geometry.geo.slots_cut",
    "geometry.geo.join",
    "geometry.surface.surface_spec_normalize",
    "geometry.surface.surface_mesh_data",
}
RECIPE_BINDING_NAMES = ["blockout_base", "blockout_batch", "shape_revolve", "plan_build", "pipe_run"]
RECIPE_BINDING_LEGACY_IDS = {
    "blockout_base": "plan.blockout_base",
    "blockout_batch": "plan.blockout_batch",
    "shape_revolve": "plan.shape_revolve",
    "plan_build": "plan.plan_build",
    "pipe_run": "plan.pipe_run",
}
RECIPE_BINDING_ENTRY_APIS = {
    "blockout_base": "geometry.blockout.base",
    "blockout_batch": "geometry.blockout.batch",
    "shape_revolve": "geometry.shapegen.revolve",
    "plan_build": "workflow.plan.build",
    "pipe_run": "workflow.pipeline.run",
}
GENERATOR_ENTRY_APIS = {
    "surface_loft": "geometry.surface.loft",
    "vehicle_base": "assembly.vehicle.base",
    "vehicle_loft": "assembly.vehicle.loft",
    "vehicle_panels": "assembly.vehicle.panels",
    "vehicle_regions": "assembly.vehicle.regions",
    "shape_loft": "geometry.shapegen.loft",
    "shape_panels": "geometry.shapegen.panels",
    "shape_regions": "geometry.shapegen.regions",
    "human_base": "assembly.human.base",
    "human_head": "assembly.human.head",
    "asm_repair": "assembly.assembly.repair",
    "fix_clash": "assembly.assembly.fix_clash",
}
GENERATOR_LEGACY_IDS = {name: ("route." if name == "fix_clash" else "plan.") + name for name in GENERATOR_ENTRY_APIS}
RECIPE_BINDING_CHAIN = [
    "plugin_apply",
    "compose_operator_surface",
    "recipe_transport",
    "recipe_receipt",
    "tool_execute_route",
    "gateway_modeling_recipe",
    "gateway_recipe_envelope",
    "python_recipe_entry",
    "python_bound_context",
]
RECIPE_BINDING_TEST_FILES = [
    "tests/integration/js/modeling/kernel-transport.test.ts",
    "tests/integration/js/modeling/recipe-transport.test.ts",
    "tests/integration/blender/modeling/recipe_entry.py",
]
GENERATOR_TEST_FILES = [
    "tests/integration/js/modeling/recipe-transport.test.ts",
    "tests/unit/python/test_modeling_no_private_bypass.py",
    "tests/integration/blender/modeling/recipe_entry.py",
]
FORMER_RECIPE_BLOCKED_IDS = {
    "plan.vehicle_loft",
    "plan.vehicle_panels",
    "plan.vehicle_regions",
    "plan.vehicle_base",
    "plan.human_base",
    "plan.human_head",
    "plan.asm_repair",
    "plan.surface_loft",
    "route.fix_clash",
    "assembly.assembly.fix_clash",
}


def audit_text(value, field, minimum=12):
    assert isinstance(value, str), f"{field} must be a string"
    text = value.strip()
    assert len(text) >= minimum, f"{field} is too short to be specific: {value!r}"
    assert text.lower() not in AUDIT_GENERIC_PHRASES, f"{field} uses generic placeholder: {value!r}"
    return text


def audit_path(value, field):
    text = audit_text(value, field, 5)
    assert "/" in text and not text.startswith("/") and ".." not in text and "\\" not in text, f"bad {field}: {text}"
    assert re.match(r"^[A-Za-z0-9_./\-\u4e00-\u9fff]+\.(py|ts|mjs|json)$", text), f"{field} is not a repo file: {text}"
    return text


def validate_audit_entry(entry, ledger_entry, inventory_entry, catalog_by_op, audit):
    assert isinstance(entry, dict), "audit entry must be an object"
    assert AUDIT_ENTRY_KEYS <= set(entry), f"audit entry missing fields: {sorted(AUDIT_ENTRY_KEYS - set(entry))}"
    op_id = entry["id"]
    assert op_id == ledger_entry["id"] == inventory_entry["id"]
    assert entry["channel"] == inventory_entry["channel"]
    assert entry["owner"] == inventory_entry["owner"]
    assert not op_id.startswith("vision") and "vision" not in op_id

    actions = entry["new_actions"]
    assert isinstance(actions, list) and all(isinstance(name, str) for name in actions)
    assert len(actions) == len(set(actions)), f"duplicate new actions in {op_id}"
    for name in actions:
        assert name in catalog_by_op, f"unknown new action {name} for {op_id}"
        assert "vision" not in name

    relationship = entry["relationship"]
    assert relationship in AUDIT_RELATIONSHIPS, f"unknown relationship {relationship!r} for {op_id}"
    if relationship == "none":
        assert actions == [], f"none relationship must not list new actions: {op_id}"
    else:
        assert actions, f"{relationship} requires concrete new actions: {op_id}"
    if relationship == "public_replacement_candidate":
        assert any(catalog_by_op[name]["wired_public"] for name in actions), f"public candidate has no wired action: {op_id}"
    if relationship == "kernel_replacement_candidate":
        assert all(not catalog_by_op[name]["wired_public"] for name in actions), f"kernel candidate uses wired action: {op_id}"

    basis = audit_text(entry["mapping_basis"], f"{op_id}.mapping_basis", 24)
    assert op_id in basis, f"mapping_basis must name the legacy id: {op_id}"
    difference = entry["complementary_difference"]
    if ledger_entry["category"] in {"complementary_retention", "semantic_correction"}:
        assert isinstance(difference, str), f"{op_id} requires complementary/semantic difference"
        audit_text(difference, f"{op_id}.complementary_difference", 20)
    elif difference is not None:
        audit_text(difference, f"{op_id}.complementary_difference", 20)

    checks = entry["missing_checks"]
    assert isinstance(checks, list) and len(checks) == len(set(checks))
    assert set(checks) == AUDIT_REQUIRED_CHECKS, f"missing_checks must list all eight unfinished checks: {op_id}"
    assert all(check in REQUIRED_RETIREMENT_CHECKS | {"user_approval", "two_person_review"} for check in checks)

    blockers = entry["blockers"]
    assert isinstance(blockers, list) and blockers, f"blockers must be non-empty: {op_id}"
    assert len(blockers) == len(set(blockers)), f"duplicate blockers: {op_id}"
    assert set(blockers) <= AUDIT_BLOCKERS, f"unknown blocker: {op_id}"
    if relationship == "none":
        assert "no_direct_new_action" in blockers
    elif relationship == "partial_or_composed":
        assert "partial_coverage_only" in blockers
    elif relationship == "public_replacement_candidate":
        tiers = {catalog_by_op[name]["tier"] for name in actions}
        expected_gating = set()
        if "blender-session" in tiers:
            expected_gating.add("public_kernel_path_gated_by_rollout_evidence")
        if "pure-compute" in tiers:
            expected_gating.add("pure_compute_path_gated_by_rollout_worker")
        if "host-local" in tiers:
            expected_gating.add("host_task_path_gated_by_rollout")
        assert expected_gating <= set(blockers), f"missing gating blockers: {op_id}"
    elif relationship == "kernel_replacement_candidate":
        pure = all(catalog_by_op[name]["tier"] == "pure-compute" for name in actions)
        if pure:
            assert {"pure_compute_adapter_unwired", "public_channel_unwired"} <= set(blockers)
        else:
            assert {"public_dispatch_unwired", "isolated_kernel_only"} <= set(blockers)
    if ledger_entry["category"] == "complementary_retention":
        assert "complementary_retention" in blockers

    reason = audit_text(entry["missing_reason"], f"{op_id}.missing_reason", 40)
    assert op_id in reason, f"missing_reason must name the legacy id: {op_id}"
    assert "待整理" not in reason

    refs = entry["evidence_refs"]
    assert isinstance(refs, list) and refs, f"evidence_refs must be non-empty: {op_id}"
    assert len(refs) == len(set(refs)), f"duplicate evidence_refs: {op_id}"
    for ref in refs:
        audit_path(ref, f"{op_id}.evidence_refs")
        assert ref not in AUDIT_OWNED_FILES

    presence = entry["legacy_presence"]
    assert isinstance(presence, dict) and set(presence) == {"present", "surface", "artifact"}
    assert presence["present"] is True, f"legacy record not present: {op_id}"
    assert presence["surface"] in {"catalog", "ops", "dispatch", "source"}
    audit_text(presence["artifact"], f"{op_id}.legacy_presence.artifact", 5)

    migration = entry["caller_migration"]
    assert isinstance(migration, dict)
    callers = ledger_entry["callers"]
    real = [caller for caller in callers if caller["kind"] in {"code", "host", "config"}]
    assert migration["status"] == ("not_migrated" if callers else "no_callers_found")
    assert migration["migrated"] is False, f"caller migration must not be claimed: {op_id}"
    assert migration["unmigrated_real_caller_count"] == len(real)
    assert migration["unmigrated_real_caller_paths"] == sorted({caller["path"] for caller in real})
    assert migration["unmigrated_reference_count"] == len(callers) - len(real)
    assert migration["callers_total"] == len(callers)

    review = entry["review"]
    assert isinstance(review, dict)
    assert review["status"] == "not_submitted"
    assert review["approval_status"] == ledger_entry["approval_status"] == "pending_user"
    assert review["approval"] is None and ledger_entry["approval"] is None
    assert review["deferral"] is None and ledger_entry["deferral"] is None
    assert review["retired"] is False and ledger_entry["status"] == "pending_verification"
    assert review["two_person_review"] == "not_started"
    assert ledger_entry["wave"] in {"unassigned", "not_applicable"}

    expected_decision = (
        relationship in {"public_replacement_candidate", "kernel_replacement_candidate"}
        and ledger_entry["category"] != "complementary_retention"
        and review["approval_status"] == "pending_user"
    )
    assert entry["decision_required"] is expected_decision, f"decision_required mismatch: {op_id}"


def validate_recipe_blocker(entry, bound):
    blocked = "recipe_production_caller_binding_missing_8_8" in entry["blockers"]
    assert blocked is not bound, entry["id"]
    if bound:
        assert "受信 recipe 生产绑定静态链已覆盖" in entry["missing_reason"]
        assert "本审计未执行运行时证明" in entry["missing_reason"]
        assert "不在该五个绑定名内" not in entry["missing_reason"]
    else:
        assert "生产 recipe 绑定链未通过逐环核对" in entry["missing_reason"]


def validate_migration_audit(ledger, inventory, golden, generation):
    audit = ledger.get("migration_audit")
    assert isinstance(audit, dict), "migration_audit must be present"
    assert audit.get("version") == 1
    assert audit.get("task") == "1.33"
    text_value(audit.get("title"), "migration_audit.title")
    assert audit.get("generated_by") == "scripts/modeling-migration-audit.mjs"
    text_value(audit.get("script_version"), "migration_audit.script_version")

    baseline = audit["baseline"]
    assert baseline["inventory"] == INVENTORY_REF
    assert baseline["inventory_records"] == len(inventory["operators"]) == 218
    assert baseline["declaration_source"] == "contracts/source/modeling.json"
    assert baseline["declaration_actions"] == 62
    assert baseline["declaration_tiers"] == {"host_local": 8, "blender_session": 48, "pure_compute": 6}
    assert baseline["generated_enum_actions"] == 62
    assert baseline["generated_registry_p_actions"] == 48
    text_value(baseline["dispatch_source"], "baseline.dispatch_source")
    assert baseline["wired_public_count"] == len(baseline["wired_public_actions"])
    assert baseline["unwired_declared_count"] == len(baseline["unwired_declared_actions"])
    assert baseline["wired_public_count"] + baseline["unwired_declared_count"] == 62
    gaps = baseline["production_gaps"]
    assert isinstance(gaps, dict)
    for key in (
        "recipe_adapter_present",
        "recipe_tests_present",
        "recipe_production_caller_binding_present",
        "recipe_production_caller_binding_missing",
        "catalog_usability_test_present",
        "catalog_help_smoke_present",
        "help_actual_smoke_missing",
    ):
        assert isinstance(gaps[key], bool), f"production_gaps.{key} must be bool"
    assert gaps["recipe_production_caller_binding_missing"] == (
        gaps["recipe_adapter_present"]
        and gaps["recipe_tests_present"]
        and not gaps["recipe_production_caller_binding_present"]
    )
    assert gaps["help_actual_smoke_missing"] == (
        gaps["catalog_usability_test_present"] and not gaps["catalog_help_smoke_present"]
    )
    assert gaps["recipe_production_caller_binding_present"] is True
    assert gaps["recipe_production_caller_binding_missing"] is False
    binding = gaps["recipe_production_binding"]
    assert isinstance(binding, dict)
    assert binding["verified"] is True
    assert binding["evidence_kind"] == "static_wiring_with_test_references"
    assert binding["runtime_executed"] is False
    assert binding["problems"] == []
    chain = binding["chain"]
    assert isinstance(chain, list) and [row["link"] for row in chain] == RECIPE_BINDING_CHAIN
    for row in chain:
        assert set(row) == {"link", "file", "verified", "markers"}
        assert row["verified"] is True
        audit_path(row["file"], f"recipe_production_binding.chain.{row['link']}.file")
        assert (ROOT / row["file"]).is_file()
        assert isinstance(row["markers"], list) and row["markers"]
        source = (ROOT / row["file"]).read_text(encoding="utf-8")
        assert all(isinstance(marker, str) and marker.strip() and marker in source for marker in row["markers"])
        assert row["file"] in baseline["source_fingerprints"]
    names = binding["names"]
    assert isinstance(names, list) and [row["name"] for row in names[:5]] == RECIPE_BINDING_NAMES
    assert [row["name"] for row in names[5:]] == list(GENERATOR_ENTRY_APIS)
    assert [row["legacy_id"] for row in names[5:]] == list(GENERATOR_LEGACY_IDS.values())
    for row in names:
        assert set(row) == {
            "name",
            "legacy_id",
            "host_locked",
            "entry_api",
            "entry_locked",
            "bound",
            "runtime_executed",
            "tests",
        }
        name = row["name"]
        assert row["host_locked"] is True and row["entry_locked"] is True and row["bound"] is True
        assert row["runtime_executed"] is False
        if name in RECIPE_BINDING_NAMES:
            assert row["legacy_id"] == RECIPE_BINDING_LEGACY_IDS[name]
            assert row["entry_api"] == RECIPE_BINDING_ENTRY_APIS[name]
            assert row["tests"] == RECIPE_BINDING_TEST_FILES
        else:
            assert row["legacy_id"] == GENERATOR_LEGACY_IDS[name]
            assert row["entry_api"] == GENERATOR_ENTRY_APIS[name]
            assert row["tests"] == GENERATOR_TEST_FILES
        for test_file in row["tests"]:
            assert (ROOT / test_file).is_file()
            assert test_file in baseline["source_fingerprints"]
            source = (ROOT / test_file).read_text(encoding="utf-8")
            if test_file == GENERATOR_TEST_FILES[2] and re.fullmatch(r"(shape|vehicle)_(loft|panels|regions)", name):
                method = name.split("_")[1]
                assert 'for prefix in ("vehicle", "shape"):' in source
                assert f'{method} = prefix + "_{method}"' in source and f"entry.execute({method}," in source
            else:
                assert name in source
    fingerprints = baseline["source_fingerprints"]
    assert isinstance(fingerprints, dict) and INVENTORY_REF in fingerprints
    assert all(re.match(r"^[0-9a-f]{64}$", digest) for digest in fingerprints.values())

    catalog = audit["new_action_catalog"]
    assert isinstance(catalog, list) and len(catalog) == 62
    catalog_by_op = {}
    for item in catalog:
        assert isinstance(item, dict) and AUDIT_NEW_ACTION_KEYS <= set(item)
        op = item["op"]
        assert isinstance(op, str) and re.match(r"^modeling_[a-z0-9_]+$", op)
        assert op not in catalog_by_op, f"duplicate new action in catalog: {op}"
        expected_tier = {"H": "host-local", "P": "blender-session", "C": "pure-compute"}[item["owner"]]
        assert item["tier"] == expected_tier
        assert item["effect"] in {"read", "write"}
        text_value(item["summary"], f"{op}.summary")
        assert isinstance(item["wired_public"], bool)
        wiring = item["wiring"]
        if item["owner"] == "H":
            assert wiring in {"public_host_action", "host_action_unregistered"}
            assert item["wired_public"] == (wiring == "public_host_action")
        elif item["owner"] == "P":
            assert wiring in {"public_kernel_dispatch", "isolated_kernel_unwired"}
            assert item["wired_public"] == (wiring == "public_kernel_dispatch")
        else:
            assert wiring in {"public_pure_compute_host", "pure_compute_adapter_unwired"}
            assert item["wired_public"] == (wiring == "public_pure_compute_host")
        assert isinstance(item["implementation"], list) and item["implementation"]
        for path in item["implementation"]:
            audit_path(path, f"{op}.implementation")
        assert isinstance(item["evidence_tests"], list)
        for path in item["evidence_tests"]:
            audit_path(path, f"{op}.evidence_tests")
        catalog_by_op[op] = item
    assert len(catalog_by_op) == 62
    assert sum(1 for item in catalog if item["owner"] == "H") == 8
    assert sum(1 for item in catalog if item["owner"] == "P") == 48
    assert sum(1 for item in catalog if item["owner"] == "C") == 6
    wired_public = {item["op"] for item in catalog if item["wired_public"]}
    unwired = {item["op"] for item in catalog if not item["wired_public"]}
    assert set(baseline["wired_public_actions"]) == wired_public
    assert set(baseline["unwired_declared_actions"]) == unwired
    assert not (wired_public & unwired)
    assert len(wired_public) == baseline["wired_public_count"]
    assert len(unwired) == baseline["unwired_declared_count"]

    retention = audit["legacy_retention"]
    assert retention["total"] == 218
    assert retention["present"] == 218
    assert retention["removed"] == 0
    assert retention["removed_ids"] == []
    assert retention["by_surface"] == {"catalog": 149, "ops": 58, "dispatch": 7, "source": 4}

    entries = audit["entries"]
    assert isinstance(entries, list) and len(entries) == len(inventory["operators"]) == 218
    inventory_by_id = {row["id"]: row for row in inventory["operators"]}
    ledger_by_id = {row["id"]: row for row in ledger["operators"]}
    assert [entry["id"] for entry in entries] == [row["id"] for row in inventory["operators"]]
    assert len({entry["id"] for entry in entries}) == 218
    assert all(not entry["id"].startswith("vision") for entry in entries)
    bound_legacy_ids = set(RECIPE_BINDING_LEGACY_IDS.values()) | set(GENERATOR_LEGACY_IDS.values()) | {"assembly.assembly.fix_clash"}
    assert FORMER_RECIPE_BLOCKED_IDS <= bound_legacy_ids
    assert len(bound_legacy_ids) == 18
    blocked_ids = set()
    for entry in entries:
        op_id = entry["id"]
        validate_audit_entry(entry, ledger_by_id[op_id], inventory_by_id[op_id], catalog_by_op, audit)
        if "recipe_production_caller_binding_missing_8_8" in entry["blockers"]:
            assert op_id not in bound_legacy_ids, f"bound recipe name still blocked: {op_id}"
            assert gaps["recipe_production_binding"]["verified"] is True
            blocked_ids.add(op_id)
        if op_id in bound_legacy_ids:
            validate_recipe_blocker(entry, True)
        if op_id == "route.fix_clash":
            assert entry["channel"] == "route" and "后端别名" in entry["missing_reason"]
        if op_id == "assembly.assembly.fix_clash":
            assert entry["channel"] == "python" and "内部 API" in entry["missing_reason"]
        assert "bound_recipe_call 仅在测试中出现" not in entry["missing_reason"]
        assert "生产入口仍回退旧路径" not in entry["missing_reason"]
        if "help_actual_smoke_missing_8_9" in entry["blockers"]:
            assert gaps["help_actual_smoke_missing"] is True
    assert blocked_ids == set()

    bases = [entry["mapping_basis"] for entry in entries]
    assert len(bases) == len(set(bases)), "mapping_basis must be specific per entry, not batch copied"
    reasons = [entry["missing_reason"] for entry in entries]
    assert len(reasons) == len(set(reasons)), "missing_reason must be specific per entry, not batch copied"

    relationship_counts = Counter(entry["relationship"] for entry in entries)
    decision_ids = [row["id"] for row in audit["decision_required"]]
    assert len(decision_ids) == len(set(decision_ids)) == 22
    assert set(decision_ids) == EXPECTED_DECISION_IDS
    entry_by_id = {entry["id"]: entry for entry in entries}
    for row in audit["decision_required"]:
        entry = entry_by_id[row["id"]]
        assert entry["decision_required"] is True
        assert row["relationship"] in {"public_replacement_candidate", "kernel_replacement_candidate"}
        assert row["new_actions"] == entry["new_actions"] and row["new_actions"]
        assert row["evidence_present"] == entry["evidence_refs"] and row["evidence_present"]
        assert set(row["missing_checks"]) == AUDIT_REQUIRED_CHECKS
        assert row["blockers"] == entry["blockers"]
        assert row["approval_status"] == "pending_user"
        audit_text(row["why_decision"], f"decision_required.{row['id']}.why_decision", 40)
        assert ledger_by_id[row["id"]]["category"] != "complementary_retention"
    assert {entry["id"] for entry in entries if entry["decision_required"]} == EXPECTED_DECISION_IDS

    complementary = audit["complementary_retained"]
    expected_complementary = {row["id"] for row in inventory["operators"] if row["classification"] == "complementary"}
    assert len(complementary) == 10
    assert {row["id"] for row in complementary} == expected_complementary
    assert not (set(decision_ids) & expected_complementary)
    for row in complementary:
        entry = entry_by_id[row["id"]]
        assert row["new_actions"] == entry["new_actions"]
        assert row["relationship"] == entry["relationship"]
        assert row["complementary_difference"] == entry["complementary_difference"]
        audit_text(row["complementary_difference"], f"complementary_retained.{row['id']}", 20)

    summary = audit["summary"]
    assert summary["entries_total"] == 218
    assert summary["by_relationship"] == {key: relationship_counts.get(key, 0) for key in AUDIT_RELATIONSHIPS}
    assert summary["decision_required"] == len(decision_ids) == 22
    assert summary["complementary_retained"] == len(complementary) == 10
    assert summary["retired"] == 0
    assert summary["approved"] == 0
    assert summary["deferred"] == 0
    assert summary["wave1"] == 0
    assert summary["missing_evidence_all"] is True
    assert summary["legacy_removed"] == 0
    assert sum(relationship_counts.values()) == 218


def test_migration_audit_covers_inventory_and_keeps_retirement_empty():
    ledger, inventory, golden, generation = load_inputs()
    validate_migration_audit(ledger, inventory, golden, generation)


def test_audit_rejects_missing_or_duplicate_entry():
    ledger, inventory, golden, generation = load_inputs()
    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["entries"].pop()
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["entries"].append(copy.deepcopy(broken["migration_audit"]["entries"][0]))
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)


def test_audit_rejects_fabricated_approval_retirement_or_deferral():
    ledger, inventory, golden, generation = load_inputs()
    entry = next(row for row in ledger["migration_audit"]["entries"] if row["decision_required"])
    op_id = entry["id"]

    broken = copy.deepcopy(ledger)
    target = next(row for row in broken["migration_audit"]["entries"] if row["id"] == op_id)
    target["review"]["retired"] = True
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    target = next(row for row in broken["migration_audit"]["entries"] if row["id"] == op_id)
    target["review"]["approval"] = {"approver_kind": "model", "approver_id": "agent-worker"}
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    target = next(row for row in broken["migration_audit"]["entries"] if row["id"] == op_id)
    target["review"]["approval_status"] = "approved"
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    target = next(row for row in broken["migration_audit"]["entries"] if row["id"] == op_id)
    target["review"]["deferral"] = {"approver_kind": "real_developer", "approver_id": "dev-alice"}
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["summary"]["retired"] = 1
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    complementary_id = broken["migration_audit"]["complementary_retained"][0]["id"]
    target = next(row for row in broken["migration_audit"]["entries"] if row["id"] == complementary_id)
    target["decision_required"] = True
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)


def test_audit_rejects_unknown_action_and_wiring_mismatch():
    ledger, inventory, golden, generation = load_inputs()

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["entries"][0]["new_actions"] = ["modeling_unknown_op"]
    broken["migration_audit"]["entries"][0]["relationship"] = "partial_or_composed"
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    entry = next(row for row in broken["migration_audit"]["entries"] if row["relationship"] == "public_replacement_candidate")
    entry["relationship"] = "kernel_replacement_candidate"
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    entry = next(row for row in broken["migration_audit"]["entries"] if row["relationship"] == "partial_or_composed")
    entry["relationship"] = "none"
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)


def test_audit_rejects_generic_batch_text_and_missing_difference():
    ledger, inventory, golden, generation = load_inputs()

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["entries"][0]["mapping_basis"] = "重复"
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    entries = broken["migration_audit"]["entries"]
    entries[1]["mapping_basis"] = entries[0]["mapping_basis"]
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    entries = broken["migration_audit"]["entries"]
    entries[1]["missing_reason"] = entries[0]["missing_reason"]
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    complementary_id = broken["migration_audit"]["complementary_retained"][0]["id"]
    target = next(row for row in broken["migration_audit"]["entries"] if row["id"] == complementary_id)
    target["complementary_difference"] = None
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["entries"][0]["blockers"] = []
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)


def test_audit_rejects_caller_migration_claims_and_drifted_decision_set():
    ledger, inventory, golden, generation = load_inputs()

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["entries"][0]["caller_migration"]["migrated"] = True
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["entries"][0]["caller_migration"]["unmigrated_real_caller_paths"] = ["src/fake.ts"]
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["decision_required"].pop()
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    complementary = copy.deepcopy(broken["migration_audit"]["complementary_retained"][0])
    complementary["evidence_present"] = ["tests/unit/python/test_modeling_migration_ledger.py"]
    complementary["missing_checks"] = sorted(AUDIT_REQUIRED_CHECKS)
    complementary["blockers"] = ["complementary_retention"]
    complementary["approval_status"] = "pending_user"
    complementary["why_decision"] = "旧项 " + complementary["id"] + " 被错误列入决策集合的测试数据"
    broken["migration_audit"]["decision_required"].append(complementary)
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)


def test_audit_rejects_catalog_drift_and_removed_legacy_names():
    ledger, inventory, golden, generation = load_inputs()

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["new_action_catalog"].pop()
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    item = next(row for row in broken["migration_audit"]["new_action_catalog"] if row["wired_public"])
    item["wired_public"] = False
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["legacy_retention"]["removed"] = 1
    broken["migration_audit"]["legacy_retention"]["removed_ids"] = ["plan.fix_repair"]
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)


def test_audit_rejects_recipe_binding_drift_runtime_claims_and_blocker_changes():
    ledger, inventory, golden, generation = load_inputs()

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["runtime_executed"] = True
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["names"].pop()
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    name = broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["names"][0]
    name["bound"] = False
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["chain"].pop()
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["chain"][0]["verified"] = False
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["verified"] = False
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    entry = next(row for row in broken["migration_audit"]["entries"] if row["id"] == "plan.vehicle_base")
    entry["blockers"].append("recipe_production_caller_binding_missing_8_8")
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)
    entry["missing_reason"] = "生产 recipe 绑定链未通过逐环核对"
    validate_recipe_blocker(entry, False)
    entry["blockers"].remove("recipe_production_caller_binding_missing_8_8")
    with pytest.raises(AssertionError):
        validate_recipe_blocker(entry, False)

    broken = copy.deepcopy(ledger)
    entry = next(row for row in broken["migration_audit"]["entries"] if row["id"] == "plan.blockout_base")
    entry["blockers"].append("recipe_production_caller_binding_missing_8_8")
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    entry = next(row for row in broken["migration_audit"]["entries"] if row["id"] == "plan.vehicle_base")
    entry["missing_reason"] = entry["missing_reason"].replace("受信 recipe 生产绑定静态链已覆盖", "bound_recipe_call 仅在测试中出现")
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)

    for field in ("host_locked", "entry_locked", "bound", "runtime_executed", "tests", "entry_api"):
        broken = copy.deepcopy(ledger)
        rows = broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["names"]
        next(row for row in rows if row["name"] == "shape_regions").pop(field)
        with pytest.raises(AssertionError):
            validate_migration_audit(broken, inventory, golden, generation)

    broken = copy.deepcopy(ledger)
    rows = broken["migration_audit"]["baseline"]["production_gaps"]["recipe_production_binding"]["names"]
    next(row for row in rows if row["name"] == "fix_clash")["legacy_id"] = "plan.fix_clash"
    with pytest.raises(AssertionError):
        validate_migration_audit(broken, inventory, golden, generation)
