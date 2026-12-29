# -*- coding: utf-8 -*-
"""Scope findings, exception matching and disposition helpers for workflow.gate (task 1.52)."""
from .scope_spec import _scope_names


def _scope_finding(code, gate, objects=None, **extra):
    rec = {"code": code, "gate": gate,
           "objects": _scope_names(objects) if objects is not None else []}
    rec.update(extra)
    return rec


def _scope_nested_findings(targets, effective_map, phase):
    comparable = []
    for gid, target in targets.items():
        if not target.get("comparable"):
            continue
        eff = effective_map.get(gid)
        if eff is None:
            continue
        comparable.append((gid, set(eff)))
    findings = []
    for gi, si in comparable:
        best = None
        for gj, sj in comparable:
            if gi == gj or not si or not sj:
                continue
            # An implicit visibility filter is a documented difference between audit operators.
            # An explicit acceptance set still checks these names separately.
            if si < sj and (sj - si) <= set(targets[gi].get("filtered_hidden") or []):
                continue
            if si < sj and (best is None or len(sj) > len(best[1])):
                best = (gj, sj)
        if best:
            gj, sj = best
            missing = sorted(sj - si)
            findings.append(_scope_finding(
                "post_hoc_reduction", gi, missing, relative_to=gj, phase=phase,
                detail="门 %s 的目标/覆盖对象集(%d 件)是门 %s 对象集(%d 件)的真子集：缺 %d 件，疑似事后筛选或范围缩减"
                       % (gi, len(si), gj, len(sj), len(missing))))
    return findings


def _scope_acceptance_findings(acceptance_objects, targets, effective_map, phase):
    if not acceptance_objects:
        return []
    universe = set(acceptance_objects)
    findings = []
    for gid, target in targets.items():
        if not target.get("comparable"):
            continue
        eff = effective_map.get(gid)
        if eff is None:
            continue
        missing = sorted(universe - set(eff))
        if missing:
            findings.append(_scope_finding(
                "scope_omission", gid, missing, phase=phase, acceptance_count=len(universe),
                detail="门 %s 的目标/覆盖对象集缺验收范围 %d 件（验收范围共 %d 件）"
                       % (gid, len(missing), len(universe))))
    return findings


def _scope_missing_findings(gid, target, coverage, phase="run"):
    requested = target.get("requested")
    missing = set(coverage.get("missing") or [])
    deficit = 0
    if requested is not None:
        req = set(requested)
        if coverage.get("names") is not None:
            missing |= (req - set(coverage["names"]))
        elif coverage.get("count") is not None:
            count = coverage["count"]
            if count < len(req):
                deficit = len(req) - count
    if missing or deficit > 0:
        return [_scope_finding(
            "missing_items", gid, sorted(missing), phase=phase, count_deficit=deficit,
            detail="门 %s 实际回执缺少输入对象集 %d 件" % (gid, len(missing) if missing else deficit))]
    return []


def _scope_snapshot_target_findings(targets, snapshot, phase):
    if not (isinstance(snapshot, dict) and snapshot.get("available")):
        return []
    meshes = set(snapshot.get("scene_meshes") or []) | set(snapshot.get("data_meshes") or [])
    known = set(snapshot.get("scene_object_names") or []) | set(snapshot.get("all_object_names") or [])
    out = []
    for gid, target in targets.items():
        if target.get("kind") != "objects":
            continue
        requested = target.get("requested") or []
        missing_scene = set(requested) - known
        non_mesh = (set(requested) & known) - meshes
        missing = sorted(missing_scene | non_mesh)
        if missing:
            out.append(_scope_finding(
                "missing_items", gid, missing, phase=phase,
                detail="门 %s 的输入对象集里有 %d 件在当前场景缺失或不是 mesh：%s"
                       % (gid, len(missing), missing[:8])))
    return out


def _scope_dedupe_findings(findings):
    seen = set()
    out = []
    for finding in findings:
        key = (finding.get("code"), finding.get("gate"),
               tuple(finding.get("objects") or []), finding.get("relative_to"),
               int(finding.get("count_deficit") or 0))
        if key in seen:
            continue
        seen.add(key)
        out.append(finding)
    return out


def _scope_exception_matches(exc, gate_id):
    applies = exc.get("applies_to") or []
    if not applies:
        return True
    return gate_id is not None and gate_id in applies


def _scope_apply_exceptions(findings, exceptions, phase):
    active = {}
    out = []
    for finding in findings:
        rec = dict(finding)
        rec.setdefault("phase", phase)
        objects = set(rec.get("objects") or [])
        deficit = int(rec.get("count_deficit") or 0)
        excusable = (rec.get("code") in ("post_hoc_reduction", "scope_omission", "missing_items")
                     and not deficit)
        covered = set()
        matched = []
        if excusable and objects:
            for idx, exc in enumerate(exceptions):
                if not exc.get("valid"):
                    continue
                if not _scope_exception_matches(exc, rec.get("gate")):
                    continue
                exc_objects = set(exc.get("objects") or [])
                inter = objects & exc_objects
                if not inter:
                    continue
                matched.append(idx)
                covered |= inter
                state = active.setdefault(idx, {"applied": False, "applied_objects": set(),
                                                "uncovered_objects": set()})
                state["applied"] = True
                state["applied_objects"] |= inter
                state["uncovered_objects"] |= (objects - exc_objects)
        uncovered = sorted(objects - covered)
        if excusable and objects and not uncovered and matched:
            rec["disposition"] = "declared_exception"
            rec["uncovered_objects"] = []
            rec["applied_exception_ids"] = [exceptions[i].get("id") for i in matched]
        else:
            rec["disposition"] = "invalid" if rec.get("code") == "invalid_exception" else "unapproved"
            rec["uncovered_objects"] = uncovered if excusable else sorted(objects)
        out.append(rec)
    dynamic = []
    for idx, exc in enumerate(exceptions):
        state = active.get(idx) or {}
        rec = dict(exc)
        rec["approval"] = False
        rec["approved"] = False
        rec["approval_status"] = "declared_not_approved"
        rec["applied"] = bool(state.get("applied"))
        rec["applied_objects"] = sorted(state.get("applied_objects") or [])
        rec["uncovered_objects"] = sorted(state.get("uncovered_objects") or [])
        if rec["applied"]:
            rec["effect"] = "degraded_only"
        elif not rec.get("valid"):
            rec["effect"] = "invalid"
        else:
            rec["effect"] = "declared_not_applied"
        dynamic.append(rec)
    return out, dynamic
