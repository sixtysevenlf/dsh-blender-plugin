# -*- coding: utf-8 -*-
"""Acceptance-scope lock and consistency checks for workflow.gate (task 1.52).

The gate package historically trusted every gate's own args/receipt. An agent
could run audit_mesh(all 50) -> fail, hand-pick 40 passing objects, then edit the
gate spec so only the structural gate targets those 40 while UV / measure /
material still cover 50, and the aggregate verdict became pass.

This module adds two fail-closed layers without changing the public op list:

* ``gate_plan`` builds a deterministic ``scope_lock`` (whole-group identity:
spec/gate digest, declared or inferred acceptance objects, per-gate target
domains and scene snapshot when bpy is available). ``gate_run(scope_lock=...)``
verifies it before executing any gate; spec edits, scope edits, tampered locks
and scene-membership changes block execution with verdict=fail.
* ``gate_run`` always aligns requested inputs, scope and receipt coverage, even
when no lock was passed: a gate whose target/coverage is a proper subset of
another whole-group gate (or of a declared acceptance scope), or a receipt that
drops requested objects, fails unless covered by a valid declared exception.
Exceptions must carry reason/evidence/source, are never approvals, keep the
unverified objects visible and can at most degrade the gate/aggregate to
``degraded``. Full re-review of the whole group passes normally; disjoint /
standalone object domains and pairwise ops are not flagged.
"""
import hashlib
import json

SCOPE_AUDIT_VERSION = 1
_SELECTION_ENUM = ("ACTIVE", "SELECTED", "VISIBLE", "ALL")
_PAIR_OPS = ("audit_interference", "audit_overlap", "audit_drift")
_SINGLE_DEFAULT_OPS = ("uv_stats", "material_scan", "print_report", "print_walls")
_SCENE_DEFAULT_OPS = ("audit_mesh", "audit_scene", "audit_connectivity", "audit_measure",
                      "audit_gate", "audit_file_mesh")


def _scope_canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def _scope_sha256(value):
    return hashlib.sha256(_scope_canonical(value).encode("utf-8")).hexdigest()


def _scope_names(value):
    """Normalize object names to a sorted unique list of strings."""
    if isinstance(value, dict):
        for key in ("objects", "names", "list"):
            if value.get(key) is not None:
                return _scope_names(value.get(key))
        return []
    if value is None:
        return []
    if isinstance(value, (str, bytes)):
        raw = [value]
    elif isinstance(value, (list, tuple, set)):
        raw = list(value)
    else:
        raw = [value]
    out = set()
    for item in raw:
        text = str(item)
        if text:
            out.add(text)
    return sorted(out)


def _scope_nonempty(value):
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (list, tuple, set)):
        return any(_scope_nonempty(x) for x in value)
    if isinstance(value, dict):
        return any(_scope_nonempty(x) for x in value.values())
    return True


def _scope_norm_scope_decl(raw):
    """Normalize an acceptance-scope declaration (top-level spec.scope/acceptance)."""
    if raw is None:
        return None
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        upper = text.upper()
        if upper in _SELECTION_ENUM:
            return {"mode": "selection", "scope": upper}
        return {"mode": "collection", "collections": [text]}
    if isinstance(raw, (list, tuple, set)):
        return {"mode": "objects", "objects": _scope_names(raw)}
    if isinstance(raw, dict):
        if raw.get("objects") is not None:
            return {"mode": "objects", "objects": _scope_names(raw.get("objects"))}
        if raw.get("collections") is not None or raw.get("collection") is not None:
            cols = raw.get("collections") if raw.get("collections") is not None else raw.get("collection")
            return {"mode": "collection", "collections": _scope_names(cols)}
        if raw.get("scope") is not None:
            return _scope_norm_scope_decl(raw.get("scope"))
        mode = raw.get("mode")
        if mode == "objects":
            return {"mode": "objects", "objects": _scope_names(raw.get("objects"))}
        if mode == "collection":
            return {"mode": "collection", "collections": _scope_names(raw.get("collections") or raw.get("collection"))}
        if mode == "selection":
            scope = str(raw.get("scope") or "").upper()
            if scope in _SELECTION_ENUM:
                return {"mode": "selection", "scope": scope}
    raise ValueError("验收范围声明不合法：%r（支持 objects 列表、scope=ALL/ACTIVE/SELECTED/VISIBLE、集合名或 {objects|collections|scope} 对象）" % (raw,))


def _norm_acceptance(data):
    """Return {'group_id', 'scope'} from top-level acceptance declarations."""
    group_id = None
    raw_group = data.get("group_id")
    if isinstance(raw_group, str) and raw_group.strip():
        group_id = raw_group.strip()
    else:
        raw_group = data.get("group")
        if isinstance(raw_group, str) and raw_group.strip():
            group_id = raw_group.strip()
    raw = None
    acceptance = data.get("acceptance")
    if isinstance(acceptance, dict):
        gid = acceptance.get("group_id") or acceptance.get("group")
        if isinstance(gid, str) and gid.strip() and not group_id:
            group_id = gid.strip()
        if any(k in acceptance for k in ("objects", "scope", "collections", "collection", "mode")):
            raw = acceptance
    elif acceptance is not None:
        raw = acceptance
    if raw is None:
        for key in ("acceptance_scope", "scope", "objects", "group_objects"):
            if data.get(key) is not None:
                raw = data.get(key)
                break
    return {"group_id": group_id, "scope": _scope_norm_scope_decl(raw) if raw is not None else None}


def _norm_exceptions(raw, default_gate=None, gate_ids=None):
    """Normalize declared exceptions; malformed entries stay as invalid records (fail closed)."""
    if raw is None:
        return []
    if isinstance(raw, dict):
        items = [raw]
    elif isinstance(raw, (list, tuple)):
        items = list(raw)
    else:
        items = [raw]
    out = []
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            out.append({"id": "exc%d" % i, "applies_to": [default_gate] if default_gate else [],
                        "objects": [], "reason": "", "evidence": None, "source": "",
                        "valid": False, "invalid_reasons": ["exception_must_be_object"],
                        "approval": False, "approved": False,
                        "approval_status": "declared_not_approved"})
            continue
        reasons = []
        gates = []
        raw_gate = item.get("gate")
        if isinstance(raw_gate, str) and raw_gate.strip():
            gates.append(raw_gate.strip())
        raw_gates = item.get("gates")
        if raw_gates is not None:
            if isinstance(raw_gates, str):
                raw_gates = [raw_gates]
            if isinstance(raw_gates, (list, tuple, set)):
                for g in raw_gates:
                    if str(g).strip():
                        gates.append(str(g).strip())
        if not gates and default_gate:
            gates = [default_gate]
        applies_to = sorted(set(gates))
        if gate_ids is not None:
            for g in applies_to:
                if g not in gate_ids:
                    reasons.append("unknown_gate:%s" % g)
        objects = _scope_names(item.get("objects"))
        if not objects:
            reasons.append("objects_required")
        reason = str(item.get("reason") or "").strip()
        if not reason:
            reasons.append("reason_required")
        evidence = item.get("evidence")
        if not _scope_nonempty(evidence):
            reasons.append("evidence_required")
        source = str(item.get("source") or "").strip()
        if not source:
            reasons.append("source_required")
        eid = item.get("id")
        rec = {
            "id": str(eid) if eid is not None else ("exc%d" % i),
            "applies_to": applies_to,
            "objects": objects,
            "reason": reason,
            "evidence": evidence,
            "source": source,
            "valid": not reasons,
            "invalid_reasons": reasons,
            "approval": False,
            "approved": False,
            "approval_status": "declared_not_approved",
        }
        if item.get("note") is not None:
            rec["note"] = str(item.get("note"))
        out.append(rec)
    return out


def _scope_spec_payload(sp):
    gates = []
    for g in sp.get("gates") or []:
        gates.append({"id": g.get("id"), "op": g.get("op"), "args": g.get("args") or {},
                      "pass_if": g.get("pass_if") or "",
                      "skip_if_missing": g.get("skip_if_missing") or [],
                      "degrade_if": g.get("degrade_if") or "",
                      "echo": g.get("echo") or []})
    return {"name": sp.get("name"), "units": sp.get("units"),
            "tolerance_mm": sp.get("tolerance_mm"), "group_id": sp.get("group_id"),
            "acceptance_scope": sp.get("acceptance_scope"),
            "exceptions": sp.get("exceptions") or [], "gates": gates}


def _spec_fingerprint(sp):
    return _scope_sha256(_scope_spec_payload(sp))


def _scope_snapshot():
    """Read-only object inventory snapshot; returns available=False outside Blender."""
    try:
        import bpy
        data = getattr(bpy, "data", None)
        ctx = getattr(bpy, "context", None)
        if data is None or ctx is None:
            return {"available": False}
        raw_objs = getattr(data, "objects", None)
        scene = getattr(ctx, "scene", None)
        vl = getattr(ctx, "view_layer", None)
        if raw_objs is None or scene is None or vl is None:
            return {"available": False}
        objs = list(raw_objs)
        scene_objs = list(getattr(scene, "objects", []) or [])
    except Exception:
        return {"available": False}

    def nm(o):
        try:
            return str(o.name)
        except Exception:
            return ""

    scene_names = []
    scene_meshes = []
    scene_object_names = []
    for o in scene_objs:
        name = nm(o)
        if not name:
            continue
        scene_names.append(name)
        scene_object_names.append(name)
        try:
            if getattr(o, "type", "") == "MESH":
                scene_meshes.append(name)
        except Exception:
            pass
    data_meshes = []
    identity = {}
    all_object_names = []
    for o in objs:
        name = nm(o)
        if not name:
            continue
        all_object_names.append(name)
        try:
            otype = str(getattr(o, "type", ""))
            if otype == "MESH":
                data_meshes.append(name)
            d = getattr(o, "data", None)
            identity[name] = {"type": otype,
                              "data": str(getattr(d, "name", "")) if d is not None else ""}
        except Exception:
            continue
    visible_meshes = []
    try:
        for o in list(getattr(vl, "objects", []) or []):
            try:
                if getattr(o, "type", "") != "MESH":
                    continue
                try:
                    ok = bool(o.visible_get())
                except Exception:
                    ok = True
                if ok:
                    visible_meshes.append(nm(o))
            except Exception:
                continue
    except Exception:
        pass
    selected_meshes = []
    try:
        for o in list(getattr(ctx, "selected_objects", []) or []):
            try:
                if getattr(o, "type", "") == "MESH":
                    selected_meshes.append(nm(o))
            except Exception:
                continue
    except Exception:
        pass
    active_mesh = None
    try:
        active = getattr(getattr(vl, "objects", None), "active", None)
        if active is not None and getattr(active, "type", "") == "MESH":
            active_mesh = nm(active)
    except Exception:
        pass
    collections = {}
    try:
        for c in list(getattr(data, "collections", []) or []):
            try:
                try:
                    members = list(c.all_objects)
                except Exception:
                    members = list(getattr(c, "objects", []) or [])
                names = set()
                for o in members:
                    try:
                        if getattr(o, "type", "") == "MESH":
                            names.add(nm(o))
                    except Exception:
                        continue
                names.discard("")
                collections[str(c.name)] = sorted(names)
            except Exception:
                continue
    except Exception:
        pass
    return {
        "available": True,
        "scene_meshes": sorted(set(x for x in scene_meshes if x)),
        "data_meshes": sorted(set(x for x in data_meshes if x)),
        "visible_meshes": sorted(set(x for x in visible_meshes if x)),
        "selected_meshes": sorted(set(x for x in selected_meshes if x)),
        "active_mesh": active_mesh,
        "collections": collections,
        "scene_object_names": sorted(set(x for x in scene_object_names if x)),
        "all_object_names": sorted(set(x for x in all_object_names if x)),
        "identity_digest": _scope_sha256(identity),
        "object_count": len(set(scene_meshes)),
    }


def _scope_snapshot_lock_view(snapshot):
    if not isinstance(snapshot, dict) or not snapshot.get("available"):
        return {"available": False}
    return {k: snapshot.get(k) for k in (
        "available", "scene_meshes", "data_meshes", "visible_meshes", "selected_meshes",
        "active_mesh", "collections", "identity_digest", "object_count")}


def _scope_target(g, snapshot):
    """Resolve one gate's declared object domain (never from pass results)."""
    args = g.get("args") or {}
    op = g.get("op")
    snap = snapshot if isinstance(snapshot, dict) and snapshot.get("available") else None
    base = {"op": op, "kind": "opaque", "scope_expr": None, "requested": None,
            "comparable": False, "reason": "unknown_target"}
    if op in _PAIR_OPS:
        base.update(kind="paired", reason="pairwise",
                    scope_expr={"objects_a": _scope_names(args.get("objects_a") or args.get("a")),
                                "objects_b": _scope_names(args.get("objects_b") or args.get("b"))})
        return base
    file_args = {k: args.get(k) for k in ("file", "file_a", "file_b") if args.get(k)}
    if file_args:
        req = _scope_names(args.get("objects")) or None
        base.update(kind="external", reason="external_file", requested=req, scope_expr=file_args)
        return base
    objs = _scope_names(args.get("objects"))
    if objs:
        base.update(kind="objects", requested=objs, comparable=True, scope_expr={"objects": objs}, reason=None)
        return base
    scope_raw = args.get("scope")
    if scope_raw not in (None, ""):
        text = str(scope_raw)
        upper = text.upper()
        if snap is not None and text in (snap.get("collections") or {}):
            base.update(kind="collection", requested=list(snap["collections"][text]), comparable=True,
                        scope_expr={"scope": text}, reason=None)
            return base
        if upper in _SELECTION_ENUM:
            single = op in _SINGLE_DEFAULT_OPS and upper == "ACTIVE"
            if snap is None:
                base.update(kind="single" if upper == "ACTIVE" else "selection",
                            scope_expr={"scope": upper}, requested=None,
                            comparable=not single,
                            reason="single_by_design" if single else "unresolved_snapshot")
                return base
            if upper == "ACTIVE":
                active = snap.get("active_mesh")
                req = [active] if active else []
                base.update(kind="single", scope_expr={"scope": "ACTIVE"}, requested=req,
                            comparable=not single, reason="single_by_design" if single else None)
                return base
            key = {"SELECTED": "selected_meshes", "VISIBLE": "visible_meshes", "ALL": "data_meshes"}[upper]
            base.update(kind="selection", scope_expr={"scope": upper},
                        requested=list(snap.get(key) or []), comparable=True, reason=None)
            return base
        base.update(kind="collection", scope_expr={"scope": text}, requested=None, comparable=False,
                    reason="missing_collection" if snap is not None else "unresolved_snapshot")
        return base
    if op == "audit_scene":
        req = list(snap.get("scene_meshes") or []) if snap is not None else None
        base.update(kind="scene", scope_expr="scene", requested=req, comparable=snap is not None,
                    reason=None if snap is not None else "unresolved_snapshot")
        return base
    if op in _SCENE_DEFAULT_OPS:
        req = list(snap.get("scene_meshes") or []) if snap is not None else None
        base.update(kind="scene_default", scope_expr="scene_default", requested=req,
                    comparable=snap is not None,
                    reason=None if snap is not None else "unresolved_snapshot")
        return base
    if op in _SINGLE_DEFAULT_OPS:
        active = snap.get("active_mesh") if snap is not None else None
        req = [active] if active else ([] if snap is not None else None)
        base.update(kind="single", scope_expr="default:ACTIVE", requested=req,
                    comparable=False, reason="single_by_design")
        return base
    return base


def _scope_targets(sp, snapshot):
    return {g["id"]: _scope_target(g, snapshot) for g in sp.get("gates") or []}


def _scope_receipt_coverage(op, receipt):
    info = {"names": None, "count": None, "missing": []}
    if not isinstance(receipt, dict):
        return info
    raw_missing = receipt.get("missing")
    if isinstance(raw_missing, (list, tuple)):
        info["missing"] = _scope_names(raw_missing)
    names = None
    count = None
    if isinstance(receipt.get("object_names"), (list, tuple)):
        names = _scope_names(receipt.get("object_names"))
    elif isinstance(receipt.get("objects"), (list, tuple)):
        rows = list(receipt.get("objects"))
        if rows and all(isinstance(x, str) for x in rows):
            names = _scope_names(rows)
        else:
            vals = []
            for x in rows:
                if isinstance(x, dict):
                    val = x.get("name") or x.get("object")
                    if val:
                        vals.append(str(val))
            if vals:
                names = _scope_names(vals)
    elif isinstance(receipt.get("objects"), int) and not isinstance(receipt.get("objects"), bool):
        count = int(receipt.get("objects"))
    if names is None and isinstance(receipt.get("items"), (list, tuple)):
        vals = [str(x.get("name")) for x in receipt["items"]
                if isinstance(x, dict) and x.get("name")]
        if vals:
            names = _scope_names(vals)
    if names is None and op != "material_scan":
        c = receipt.get("count")
        if isinstance(c, int) and not isinstance(c, bool):
            count = c
    if names is not None:
        info["names"] = names
        if count is None:
            info["count"] = len(names)
    else:
        info["count"] = count
    return info


def _scope_resolve_acceptance(scope_decl, snapshot):
    result = {"objects": None, "resolved": False, "missing_in_scene": [],
              "non_mesh": [], "missing_collections": []}
    if not scope_decl:
        return None
    mode = scope_decl.get("mode")
    snap = snapshot if isinstance(snapshot, dict) and snapshot.get("available") else None
    if mode == "objects":
        objects = list(scope_decl.get("objects") or [])
        result["objects"] = objects
        result["resolved"] = True
        if snap is not None:
            known = set(snap.get("scene_object_names") or []) | set(snap.get("scene_meshes") or [])
            meshes = set(snap.get("scene_meshes") or []) | set(snap.get("data_meshes") or [])
            result["missing_in_scene"] = sorted(set(objects) - known)
            result["non_mesh"] = sorted((set(objects) & known) - meshes)
        return result
    if mode == "collection":
        if snap is None:
            return result
        names = set()
        missing_cols = []
        for col in scope_decl.get("collections") or []:
            if col in (snap.get("collections") or {}):
                names.update(snap["collections"][col])
            else:
                missing_cols.append(col)
        result["missing_collections"] = sorted(missing_cols)
        result["objects"] = sorted(names)
        result["resolved"] = not missing_cols
        return result
    if mode == "selection":
        if snap is None:
            return result
        sc = scope_decl.get("scope")
        if sc == "ACTIVE":
            active = snap.get("active_mesh")
            result["objects"] = [active] if active else []
            result["resolved"] = bool(active)
            return result
        mapping = {"SELECTED": "selected_meshes", "VISIBLE": "visible_meshes", "ALL": "scene_meshes"}
        result["objects"] = list(snap.get(mapping.get(sc, "scene_meshes")) or [])
        result["resolved"] = True
        return result
    return result


def _scope_build_acceptance(sp, targets, effective_map, snapshot):
    scope_decl = sp.get("acceptance_scope")
    resolution = _scope_resolve_acceptance(scope_decl, snapshot) if scope_decl else None
    declared = scope_decl is not None
    if declared:
        source = "spec"
        objects = resolution.get("objects") if resolution and resolution.get("resolved") else None
    else:
        source = "inferred"
        union = set()
        for gid, target in targets.items():
            if not target.get("comparable"):
                continue
            eff = effective_map.get(gid)
            if eff:
                union.update(eff)
        objects = sorted(union) if union else None
        if objects is None:
            source = "none"
    acceptance = {
        "version": SCOPE_AUDIT_VERSION,
        "declared": declared,
        "source": source,
        "scope": scope_decl,
        "objects": sorted(objects) if objects is not None else None,
        "count": len(objects) if objects is not None else None,
        "digest": (_scope_sha256({"scope": scope_decl, "objects": sorted(objects)})
                   if (scope_decl is not None or objects is not None) else None),
    }
    if resolution is not None:
        acceptance["resolved"] = bool(resolution.get("resolved"))
        acceptance["missing_in_scene"] = resolution.get("missing_in_scene") or []
        acceptance["non_mesh_in_scope"] = resolution.get("non_mesh") or []
        acceptance["missing_collections"] = resolution.get("missing_collections") or []
    return acceptance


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


def _scope_core(sp, snapshot, phase, *, coverage_by_gate=None, rows_by_gate=None,
                lock_check=None, extra_findings=None):
    coverage_by_gate = coverage_by_gate or {}
    rows_by_gate = rows_by_gate or {}
    targets = _scope_targets(sp, snapshot)
    effective_map = {}
    for gid, target in targets.items():
        req = target.get("requested")
        if req is not None:
            effective_map[gid] = list(req)
        else:
            cov = coverage_by_gate.get(gid)
            effective_map[gid] = list(cov["names"]) if (cov and cov.get("names") is not None) else None
    acceptance = _scope_build_acceptance(sp, targets, effective_map, snapshot)
    exceptions = list(sp.get("exceptions") or [])

    findings = []
    findings.extend(_scope_nested_findings(targets, effective_map, phase))
    findings.extend(_scope_snapshot_target_findings(targets, snapshot, phase))
    if acceptance.get("declared"):
        findings.extend(_scope_acceptance_findings(acceptance.get("objects"), targets, effective_map, phase))
        if acceptance.get("missing_in_scene"):
            findings.append(_scope_finding("missing_items", None, acceptance["missing_in_scene"], phase=phase,
                                          detail="声明的验收范围内有对象不在当前场景：%s" % acceptance["missing_in_scene"]))
        if acceptance.get("non_mesh_in_scope"):
            findings.append(_scope_finding("missing_items", None, acceptance["non_mesh_in_scope"], phase=phase,
                                          detail="声明的验收范围内有非 mesh 对象无法被网格审计：%s" % acceptance["non_mesh_in_scope"]))
        if acceptance.get("missing_collections"):
            findings.append(_scope_finding("scope_changed", None, [], phase=phase,
                                          missing_collections=acceptance["missing_collections"],
                                          detail="声明的验收集合不存在：%s" % acceptance["missing_collections"]))
    if phase == "run":
        for gid, target in targets.items():
            cov = coverage_by_gate.get(gid)
            if cov is None:
                continue
            findings.extend(_scope_missing_findings(gid, target, cov, phase="run"))
    for extra in extra_findings or []:
        findings.append(dict(extra))
    for idx, exc in enumerate(exceptions):
        if not exc.get("valid"):
            findings.append(_scope_finding(
                "invalid_exception", None, exc.get("objects") or [], phase=phase,
                exception_id=exc.get("id"), invalid_reasons=list(exc.get("invalid_reasons") or []),
                detail="声明的例外 %s 缺少显式 reason/evidence/source 或对象/门引用无效：%s"
                       % (exc.get("id"), exc.get("invalid_reasons"))))
    if lock_check:
        for violation in lock_check.get("violations") or []:
            rec = dict(violation)
            rec.setdefault("phase", "lock")
            findings.append(rec)

    violations, exc_dynamic = _scope_apply_exceptions(
        _scope_dedupe_findings(findings), exceptions, phase)

    gate_findings = {}
    global_findings = []
    for violation in violations:
        gid = violation.get("gate")
        if gid and gid in targets:
            gate_findings.setdefault(gid, []).append(violation)
        else:
            global_findings.append(violation)

    gates_out = {}
    for gid, target in targets.items():
        cov = coverage_by_gate.get(gid)
        gf = gate_findings.get(gid) or []
        codes = sorted(set(v["code"] for v in gf))
        unverified = sorted(set().union(*[set(v.get("objects") or []) for v in gf])) if gf else []
        excluded = sorted(set().union(*[set(v.get("objects") or []) for v in gf
                                        if v["code"] in ("post_hoc_reduction", "scope_omission")])) if gf else []
        missing = sorted(set().union(*[set(v.get("objects") or []) for v in gf
                                       if v["code"] == "missing_items"])) if gf else []
        deficit = sum(int(v.get("count_deficit") or 0) for v in gf)
        has_unapproved = any(v.get("disposition") in ("unapproved", "invalid") for v in gf)
        has_exception = any(v.get("disposition") == "declared_exception" for v in gf)
        if has_unapproved:
            disposition = "unapproved"
        elif has_exception:
            disposition = "declared_exception"
        else:
            disposition = "ok"
        gates_out[gid] = {
            "op": target.get("op"),
            "kind": target.get("kind"),
            "scope_expr": target.get("scope_expr"),
            "requested": list(target["requested"]) if target.get("requested") is not None else None,
            "requested_count": len(target["requested"]) if target.get("requested") is not None else None,
            "covered": list(cov["names"]) if (cov and cov.get("names") is not None) else None,
            "covered_count": cov.get("count") if cov else None,
            "missing": missing,
            "count_deficit": deficit,
            "comparable": bool(target.get("comparable")),
            "reason": target.get("reason"),
            "excluded": excluded,
            "unverified_objects": unverified,
            "findings": codes,
            "disposition": disposition,
        }

        row = rows_by_gate.get(gid)
        if row is not None and gf:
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
            else:
                if row.get("state") == "pass":
                    row["audited_state"] = "pass"
                    row["state"] = "degraded"
                row["scope_exception"] = True
                row["scope_reason"] = ("声明例外（未经审批，仅降级；保留未验 %d 件）：%s"
                                       % (len(unverified), ", ".join(codes)))

    all_unverified = set()
    by_gate = {}
    deficit_total = 0
    for gid, gf in gate_findings.items():
        objs = sorted(set().union(*[set(v.get("objects") or []) for v in gf])) if gf else []
        if objs:
            by_gate[gid] = objs
            all_unverified.update(objs)
        deficit_total += sum(int(v.get("count_deficit") or 0) for v in gf)
    for v in global_findings:
        objs = v.get("objects") or []
        if objs:
            all_unverified.update(objs)
        deficit_total += int(v.get("count_deficit") or 0)

    dispositions = [v.get("disposition") for v in violations]
    if any(d != "declared_exception" for d in dispositions):
        state = "fail"
    elif any(d == "declared_exception" for d in dispositions):
        state = "degraded"
    else:
        state = "pass"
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
        "unverified": {"objects": sorted(all_unverified), "by_gate": by_gate,
                       "count": len(all_unverified), "count_deficit": deficit_total},
        "unverified_objects": sorted(all_unverified),
        "lock": _scope_lock_info(lock_check),
        "note": ("验收范围按执行前输入/作用域与回执对齐；未验项保留；声明例外不是审批，最多 degraded；"
                 "只有全部对象完整复查且各门通过才可 pass"),
    }


def _build_scope_lock(sp, src, md5, snapshot=None):
    snapshot = snapshot if snapshot is not None else _scope_snapshot()
    targets = _scope_targets(sp, snapshot)
    effective_map = {gid: (list(t["requested"]) if t.get("requested") is not None else None)
                     for gid, t in targets.items()}
    acceptance = _scope_build_acceptance(sp, targets, effective_map, snapshot)
    lock_gates = {}
    for gid, target in targets.items():
        req = target.get("requested")
        lock_gates[gid] = {
            "op": target.get("op"),
            "kind": target.get("kind"),
            "scope_expr": target.get("scope_expr"),
            "requested": list(req) if req is not None else None,
            "requested_count": len(req) if req is not None else None,
            "comparable": bool(target.get("comparable")),
            "reason": target.get("reason"),
        }
    payload = {
        "version": SCOPE_AUDIT_VERSION,
        "group_id": sp.get("group_id"),
        "spec_md5": md5,
        "spec_source": src,
        "gate_digest": _spec_fingerprint(sp),
        "gate_count": len(sp.get("gates") or []),
        "acceptance": {k: acceptance.get(k) for k in
                       ("declared", "source", "scope", "objects", "count", "digest")},
        "gates": lock_gates,
        "snapshot": _scope_snapshot_lock_view(snapshot),
        "exceptions": sp.get("exceptions") or [],
    }
    payload["lock_id"] = _scope_sha256(payload)
    return payload


def _scope_plan_audit(sp, snapshot=None):
    snapshot = snapshot if snapshot is not None else _scope_snapshot()
    return _scope_core(sp, snapshot, "plan")


def _extract_scope_lock(raw):
    if raw is None:
        return None
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        try:
            raw = json.loads(text)
        except Exception:
            raise ValueError("scope_lock 必须是 gate_plan 返回的对象或其 JSON 字符串")
    if isinstance(raw, dict):
        inner = raw.get("scope_lock")
        if isinstance(inner, dict):
            return inner
        return raw
    raise ValueError("scope_lock 必须是 gate_plan 返回的对象或其 JSON 字符串")


def _scope_lock_fail(lock_id=None, detail="scope_lock 校验失败"):
    return {"provided": True, "valid": False, "matches": False, "lock_id": lock_id,
            "violations": [_scope_finding("lock_mismatch", None, [], phase="lock", detail=detail)]}


def _verify_scope_lock(lock_input, sp, src, md5, snapshot=None):
    """Verify a pre-execution lock against the effective current spec/scope/scene."""
    snapshot = snapshot if snapshot is not None else _scope_snapshot()
    try:
        lock = _extract_scope_lock(lock_input)
    except Exception as exc:
        return _scope_lock_fail(detail=str(exc)[:240])
    if lock is None:
        return _scope_lock_fail(detail="scope_lock 为空")
    if not isinstance(lock, dict):
        return _scope_lock_fail(detail="scope_lock 必须是对象")
    violations = []
    lock_id = lock.get("lock_id")
    body = {k: v for k, v in lock.items() if k != "lock_id"}
    expected_id = _scope_sha256(body)
    if not isinstance(lock_id, str) or lock_id != expected_id:
        violations.append(_scope_finding(
            "lock_mismatch", None, [], phase="lock",
            detail="lock_id 与锁定内容不一致（篡改或损坏）；期望 %s" % expected_id[:16]))
    if lock.get("version") != SCOPE_AUDIT_VERSION:
        violations.append(_scope_finding(
            "lock_mismatch", None, [], phase="lock",
            detail="scope_lock.version 不支持：%r" % (lock.get("version"),)))
    for key in ("gate_digest", "gates", "acceptance", "snapshot"):
        if key not in lock:
            violations.append(_scope_finding(
                "lock_mismatch", None, [], phase="lock", detail="scope_lock 缺少字段：%s" % key))
    current_digest = _spec_fingerprint(sp)
    if lock.get("gate_digest") != current_digest:
        violations.append(_scope_finding(
            "lock_mismatch", None, [], phase="lock",
            detail="当前 spec/门参数/验收范围/例外与锁定摘要不一致"))
    current_targets = _scope_targets(sp, snapshot)
    locked_gates = lock.get("gates") if isinstance(lock.get("gates"), dict) else {}
    for gid, target in current_targets.items():
        locked = locked_gates.get(gid)
        if not isinstance(locked, dict):
            violations.append(_scope_finding(
                "lock_mismatch", None, [], phase="lock",
                detail="锁定的门集合里缺少当前门：%s" % gid))
            continue
        lreq = locked.get("requested")
        creq = target.get("requested")
        lkind = locked.get("kind")
        ckind = target.get("kind")
        if isinstance(lreq, (list, tuple)) and isinstance(creq, (list, tuple)):
            lset, cset = set(lreq), set(creq)
            if lset != cset:
                removed = sorted(lset - cset)
                added = sorted(cset - lset)
                violations.append(_scope_finding(
                    "scope_changed", gid, removed if removed else added, phase="lock",
                    removed=removed, added=added,
                    detail="门 %s 的对象范围与锁定值不一致：移除 %d 件 / 新增 %d 件"
                           % (gid, len(removed), len(added))))
        elif lreq is not None and creq is None:
            removed = sorted(str(x) for x in lreq)
            violations.append(_scope_finding(
                "scope_changed", gid, removed, phase="lock", removed=removed, added=[],
                detail="门 %s 当前无法解析出锁定时的 %d 件对象" % (gid, len(removed))))
        elif lreq is None and creq is not None:
            added = sorted(str(x) for x in creq)
            violations.append(_scope_finding(
                "scope_changed", gid, added, phase="lock", removed=[], added=added,
                detail="门 %s 当前解析出 %d 件对象，但锁定时未解析出对象范围" % (gid, len(added))))
        if lkind != ckind and not any(v["code"] == "scope_changed" and v.get("gate") == gid
                                      for v in violations):
            violations.append(_scope_finding(
                "scope_changed", gid, [], phase="lock", removed=[], added=[],
                detail="门 %s 的作用域类型由 %s 变为 %s" % (gid, lkind, ckind)))
    for gid in locked_gates:
        if gid not in current_targets:
            violations.append(_scope_finding(
                "lock_mismatch", None, [], phase="lock", detail="锁定的门已不在当前 spec：%s" % gid))
    lock_snap = lock.get("snapshot") if isinstance(lock.get("snapshot"), dict) else {}
    if lock_snap.get("available") and snapshot.get("available"):
        for key in ("scene_meshes", "data_meshes"):
            lset = set(lock_snap.get(key) or [])
            cset = set(snapshot.get(key) or [])
            removed = sorted(lset - cset)
            added = sorted(cset - lset)
            if removed or added:
                violations.append(_scope_finding(
                    "scope_changed", None, removed if removed else added, phase="lock",
                    removed=removed, added=added, snapshot_key=key,
                    detail="场景成员与锁定快照不一致（%s）：移除 %d 件 / 新增 %d 件"
                           % (key, len(removed), len(added))))
        lcols = lock_snap.get("collections") if isinstance(lock_snap.get("collections"), dict) else {}
        ccols = snapshot.get("collections") if isinstance(snapshot.get("collections"), dict) else {}
        changed_cols = {}
        for name in sorted(set(lcols) | set(ccols)):
            lset = set(lcols.get(name) or [])
            cset = set(ccols.get(name) or [])
            if lset != cset:
                changed_cols[name] = {"removed": sorted(lset - cset), "added": sorted(cset - lset)}
        if changed_cols:
            removed_all = sorted(set().union(*[set(v["removed"]) for v in changed_cols.values()]))
            added_all = sorted(set().union(*[set(v["added"]) for v in changed_cols.values()]))
            violations.append(_scope_finding(
                "scope_changed", None, removed_all if removed_all else added_all, phase="lock",
                removed=removed_all, added=added_all, collections=changed_cols,
                detail="集合成员与锁定快照不一致：%s" % sorted(changed_cols)))
    valid = not violations
    return {"provided": True, "valid": valid, "matches": valid, "lock_id": lock_id,
            "gate_digest": lock.get("gate_digest"), "actual_gate_digest": current_digest,
            "violations": violations}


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
        g = next((x for x in sp.get("gates") or [] if x.get("id") == gid), None)
        if g is None:
            continue
        coverage_by_gate[gid] = _scope_receipt_coverage(g.get("op"), receipt)
    rows_by_gate = {row.get("id"): row for row in (rows or []) if row.get("id")}
    extra = _scope_scene_change_findings(snapshot_before, snapshot_after)
    return _scope_core(sp, snapshot_before, "run", coverage_by_gate=coverage_by_gate,
                       rows_by_gate=rows_by_gate, lock_check=lock_check,
                       extra_findings=extra)


def _scope_blocked_audit(sp, snapshot, lock_check):
    audit = _scope_core(sp, snapshot, "lock", lock_check=lock_check)
    # Blocked before execution: no gate row ran, all requested scope is unverified.
    targets = _scope_targets(sp, snapshot)
    prior = audit.get("unverified") or {"objects": [], "by_gate": {}, "count": 0, "count_deficit": 0}
    by_gate = {k: list(v) for k, v in (prior.get("by_gate") or {}).items()}
    for gid, t in targets.items():
        if t.get("requested"):
            cur = set(by_gate.get(gid) or [])
            by_gate[gid] = sorted(cur | set(t["requested"]))
    union_objs = set(prior.get("objects") or [])
    for vals in by_gate.values():
        union_objs.update(vals)
    all_objects = sorted(union_objs)
    audit["unverified"] = {"objects": all_objects, "by_gate": by_gate, "count": len(all_objects),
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
