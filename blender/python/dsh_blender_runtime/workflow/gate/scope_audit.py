# -*- coding: utf-8 -*-
"""Acceptance-scope audit core and receipt/row application for workflow.gate (task 1.52)."""
from .scope_findings import (
    _scope_acceptance_findings,
    _scope_apply_exceptions,
    _scope_dedupe_findings,
    _scope_finding,
    _scope_missing_findings,
    _scope_nested_findings,
    _scope_snapshot_target_findings,
)
from .scope_snapshot import _scope_snapshot
from .scope_spec import SCOPE_AUDIT_VERSION
from .scope_targets import (
    _scope_build_acceptance,
    _scope_receipt_coverage,
    _scope_targets,
)


def _scope_lock_info(lock_check):
    if not lock_check:
        return {"provided": False, "valid": None, "matches": None,
                "lock_id": None, "violations": []}
    return {"provided": True, "valid": bool(lock_check.get("valid")),
            "matches": bool(lock_check.get("matches")),
            "lock_id": lock_check.get("lock_id"),
            "gate_digest": lock_check.get("gate_digest"),
            "actual_gate_digest": lock_check.get("actual_gate_digest"),
            "violations": list(lock_check.get("violations") or [])}


def _scope_effective_map(targets, coverage_by_gate):
    effective = {}
    for gid, target in targets.items():
        requested = target.get("requested")
        if requested is not None:
            effective[gid] = list(requested)
        else:
            coverage = coverage_by_gate.get(gid)
            effective[gid] = (list(coverage["names"])
                              if (coverage and coverage.get("names") is not None) else None)
    return effective


def _scope_declared_acceptance_findings(acceptance, targets, effective_map, phase):
    findings = []
    if not acceptance.get("declared"):
        return findings
    if not acceptance.get("resolved") or not acceptance.get("objects"):
        code = "acceptance_empty" if acceptance.get("resolved") else "acceptance_unresolved"
        findings.append(_scope_finding(code, None, [], phase=phase,
                                       detail="声明的验收集为空或无法解析，请检查对象、集合和当前选择"))
    findings.extend(_scope_acceptance_findings(acceptance.get("objects"), targets, effective_map, phase))
    if acceptance.get("missing_in_scene"):
        findings.append(_scope_finding(
            "missing_items", None, acceptance["missing_in_scene"], phase=phase,
            detail="声明的验收范围内有对象不在当前场景：%s" % acceptance["missing_in_scene"]))
    if acceptance.get("non_mesh_in_scope"):
        findings.append(_scope_finding(
            "missing_items", None, acceptance["non_mesh_in_scope"], phase=phase,
            detail="声明的验收范围内有非 mesh 对象无法被网格审计：%s" % acceptance["non_mesh_in_scope"]))
    if acceptance.get("missing_collections"):
        findings.append(_scope_finding(
            "scope_changed", None, [], phase=phase,
            missing_collections=acceptance["missing_collections"],
            detail="声明的验收集合不存在：%s" % acceptance["missing_collections"]))
    return findings


def _scope_invalid_exception_findings(exceptions, phase):
    findings = []
    for exc in exceptions:
        if exc.get("valid"):
            continue
        findings.append(_scope_finding(
            "invalid_exception", None, exc.get("objects") or [], phase=phase,
            exception_id=exc.get("id"), invalid_reasons=list(exc.get("invalid_reasons") or []),
            detail="声明的例外 %s 缺少显式 reason/evidence/source 或对象/门引用无效：%s"
                   % (exc.get("id"), exc.get("invalid_reasons"))))
    return findings


def _scope_collect_findings(targets, effective_map, snapshot, phase, coverage_by_gate,
                            acceptance, exceptions, extra_findings, lock_check):
    findings = []
    findings.extend(_scope_nested_findings(targets, effective_map, phase))
    findings.extend(_scope_snapshot_target_findings(targets, snapshot, phase))
    findings.extend(_scope_declared_acceptance_findings(acceptance, targets, effective_map, phase))
    if phase == "run":
        for gid, target in targets.items():
            coverage = coverage_by_gate.get(gid)
            if coverage is None:
                continue
            findings.extend(_scope_missing_findings(gid, target, coverage, phase="run"))
    for extra in extra_findings or []:
        findings.append(dict(extra))
    findings.extend(_scope_invalid_exception_findings(exceptions, phase))
    if lock_check:
        for violation in lock_check.get("violations") or []:
            rec = dict(violation)
            rec.setdefault("phase", "lock")
            findings.append(rec)
    return findings


def _scope_gate_conditions(gate_findings):
    codes = sorted(set(item["code"] for item in gate_findings))
    unverified = (sorted(set().union(*[set(v.get("objects") or []) for v in gate_findings]))
                  if gate_findings else [])
    excluded = (sorted(set().union(*[set(v.get("objects") or []) for v in gate_findings
                                    if v["code"] in ("post_hoc_reduction", "scope_omission")]))
                if gate_findings else [])
    missing = (sorted(set().union(*[set(v.get("objects") or []) for v in gate_findings
                                   if v["code"] == "missing_items"]))
               if gate_findings else [])
    deficit = sum(int(item.get("count_deficit") or 0) for item in gate_findings)
    has_unapproved = any(item.get("disposition") in ("unapproved", "invalid") for item in gate_findings)
    has_exception = any(item.get("disposition") == "declared_exception" for item in gate_findings)
    return codes, unverified, excluded, missing, deficit, has_unapproved, has_exception


def _scope_gate_entry(target, coverage, gate_findings):
    codes, unverified, excluded, missing, deficit, has_unapproved, has_exception = (
        _scope_gate_conditions(gate_findings))
    if has_unapproved:
        disposition = "unapproved"
    elif has_exception:
        disposition = "declared_exception"
    else:
        disposition = "ok"
    requested = target.get("requested")
    return {
        "op": target.get("op"),
        "kind": target.get("kind"),
        "scope_expr": target.get("scope_expr"),
        "requested": list(requested) if requested is not None else None,
        "requested_count": len(requested) if requested is not None else None,
        "covered": list(coverage["names"]) if (coverage and coverage.get("names") is not None) else None,
        "covered_count": coverage.get("count") if coverage else None,
        "filtered_hidden": list(target.get("filtered_hidden") or []),
        "missing": missing,
        "count_deficit": deficit,
        "comparable": bool(target.get("comparable")),
        "reason": target.get("reason"),
        "excluded": excluded,
        "unverified_objects": unverified,
        "findings": codes,
        "disposition": disposition,
    }


def _scope_update_row(row, gate_findings):
    if row is None or not gate_findings:
        return
    codes, unverified, excluded, missing, _, has_unapproved, _ = _scope_gate_conditions(gate_findings)
    row["scope_codes"] = codes
    row["unverified_objects"] = unverified
    if excluded:
        row["excluded_objects"] = excluded
    if missing:
        row["missing_objects"] = missing
    if has_unapproved:
        if row.get("state") not in ("fail", "error"):
            row["audited_state"] = row.get("state")
            row["state"] = "fail"
        row["scope_violation"] = True
        row["scope_reason"] = ("验收范围校验未通过：%s（保留未验 %d 件）"
                               % (", ".join(codes), len(unverified)))
        return
    if row.get("state") == "pass":
        row["audited_state"] = "pass"
        row["state"] = "degraded"
    row["scope_exception"] = True
    row["scope_reason"] = ("声明例外（未经审批，仅降级；保留未验 %d 件）：%s"
                           % (len(unverified), ", ".join(codes)))


def _scope_split_violations(violations, targets):
    gate_findings = {}
    global_findings = []
    for violation in violations:
        gid = violation.get("gate")
        if gid and gid in targets:
            gate_findings.setdefault(gid, []).append(violation)
        else:
            global_findings.append(violation)
    return gate_findings, global_findings


def _scope_unverified_summary(gate_findings, global_findings):
    all_unverified = set()
    by_gate = {}
    deficit_total = 0
    for gid, findings in gate_findings.items():
        objects = (sorted(set().union(*[set(v.get("objects") or []) for v in findings]))
                   if findings else [])
        if objects:
            by_gate[gid] = objects
            all_unverified.update(objects)
        deficit_total += sum(int(v.get("count_deficit") or 0) for v in findings)
    for violation in global_findings:
        objects = violation.get("objects") or []
        if objects:
            all_unverified.update(objects)
        deficit_total += int(violation.get("count_deficit") or 0)
    return {"objects": sorted(all_unverified), "by_gate": by_gate,
            "count": len(all_unverified), "count_deficit": deficit_total}


def _scope_state_from_dispositions(violations):
    dispositions = [item.get("disposition") for item in violations]
    if any(disposition != "declared_exception" for disposition in dispositions):
        return "fail"
    if any(disposition == "declared_exception" for disposition in dispositions):
        return "degraded"
    return "pass"


def _scope_core(sp, snapshot, phase, *, coverage_by_gate=None, rows_by_gate=None,
                lock_check=None, extra_findings=None):
    coverage_by_gate = coverage_by_gate or {}
    rows_by_gate = rows_by_gate or {}
    targets = _scope_targets(sp, snapshot)
    effective_map = _scope_effective_map(targets, coverage_by_gate)
    acceptance = _scope_build_acceptance(sp, targets, effective_map, snapshot)
    exceptions = list(sp.get("exceptions") or [])
    findings = _scope_collect_findings(
        targets, effective_map, snapshot, phase, coverage_by_gate,
        acceptance, exceptions, extra_findings, lock_check)
    violations, exc_dynamic = _scope_apply_exceptions(
        _scope_dedupe_findings(findings), exceptions, phase)
    gate_findings, global_findings = _scope_split_violations(violations, targets)
    gates_out = {}
    for gid, target in targets.items():
        current = gate_findings.get(gid) or []
        gates_out[gid] = _scope_gate_entry(target, coverage_by_gate.get(gid), current)
        _scope_update_row(rows_by_gate.get(gid), current)
    unverified = _scope_unverified_summary(gate_findings, global_findings)
    state = _scope_state_from_dispositions(violations)
    checked = bool((snapshot and snapshot.get("available")) or acceptance.get("objects")
                   or any(t.get("comparable") for t in targets.values()) or violations)
    return {
        "version": SCOPE_AUDIT_VERSION,
        "phase": phase,
        "state": state,
        "verdict": state,
        "checked": checked,
        "consistent": state != "fail",
        "group_id": sp.get("group_id"),
        "acceptance": acceptance,
        "gates": gates_out,
        "violations": violations,
        "exceptions": exc_dynamic,
        "unverified": unverified,
        "unverified_objects": unverified["objects"],
        "lock": _scope_lock_info(lock_check),
        "note": ("验收范围按执行前输入/作用域与回执对齐；未验项保留；声明例外不是审批，最多 degraded；"
                 "只有全部对象完整复查且各门通过才可 pass"),
    }


def _scope_scene_change_findings(before, after):
    if not (isinstance(before, dict) and before.get("available")
            and isinstance(after, dict) and after.get("available")):
        return []
    findings = []
    for key in ("scene_meshes", "data_meshes"):
        lset = set(before.get(key) or [])
        cset = set(after.get(key) or [])
        removed = sorted(lset - cset)
        added = sorted(cset - lset)
        if removed or added:
            findings.append(_scope_finding(
                "scope_changed", None, removed if removed else added, phase="run",
                removed=removed, added=added, snapshot_key=key,
                detail="执行期间场景成员发生变化（%s）：移除 %d 件 / 新增 %d 件"
                       % (key, len(removed), len(added))))
    return findings


def _scope_run_audit(sp, rows, receipts, snapshot_before=None, snapshot_after=None,
                     lock_check=None):
    snapshot_before = snapshot_before if snapshot_before is not None else _scope_snapshot()
    snapshot_after = snapshot_after if snapshot_after is not None else snapshot_before
    coverage_by_gate = {}
    for row in rows or []:
        gid = row.get("id")
        receipt = receipts.get(gid) if isinstance(receipts, dict) else None
        if receipt is None:
            continue
        gate = next((x for x in sp.get("gates") or [] if x.get("id") == gid), None)
        if gate is None:
            continue
        coverage_by_gate[gid] = _scope_receipt_coverage(gate.get("op"), receipt)
    rows_by_gate = {row.get("id"): row for row in (rows or []) if row.get("id")}
    extra = _scope_scene_change_findings(snapshot_before, snapshot_after)
    return _scope_core(
        sp, snapshot_before, "run", coverage_by_gate=coverage_by_gate,
        rows_by_gate=rows_by_gate, lock_check=lock_check, extra_findings=extra)


def _scope_blocked_audit(sp, snapshot, lock_check):
    audit = _scope_core(sp, snapshot, "lock", lock_check=lock_check)
    targets = _scope_targets(sp, snapshot)
    prior = audit.get("unverified") or {"objects": [], "by_gate": {}, "count": 0, "count_deficit": 0}
    by_gate = {key: list(value) for key, value in (prior.get("by_gate") or {}).items()}
    for gid, target in targets.items():
        if target.get("requested"):
            by_gate[gid] = sorted(set(by_gate.get(gid) or []) | set(target["requested"]))
    union_objs = set(prior.get("objects") or [])
    for values in by_gate.values():
        union_objs.update(values)
    all_objects = sorted(union_objs)
    audit["unverified"] = {"objects": all_objects, "by_gate": by_gate,
                           "count": len(all_objects),
                           "count_deficit": int(prior.get("count_deficit") or 0)}
    audit["unverified_objects"] = all_objects
    return audit


def _scope_apply_payload(payload, scope_audit):
    """Attach machine-readable scope fields and combine verdict fail-closed."""
    if scope_audit is None:
        return payload
    payload["scope_audit"] = scope_audit
    payload["scope_state"] = scope_audit.get("state")
    payload["scope_verdict"] = scope_audit.get("verdict")
    payload["scope_violations"] = scope_audit.get("violations") or []
    payload["unverified_objects"] = (scope_audit.get("unverified") or {}).get("objects") or []
    lock_id = (scope_audit.get("lock") or {}).get("lock_id")
    if lock_id:
        payload["scope_lock_id"] = lock_id
    verdict = payload.get("verdict")
    scope_state = scope_audit.get("state")
    if scope_state == "fail":
        verdict = "fail"
    elif scope_state == "degraded" and verdict == "pass":
        verdict = "degraded"
    payload["verdict"] = verdict
    payload["ok"] = verdict == "pass"
    payload["scope_failed"] = scope_state == "fail"
    return payload
