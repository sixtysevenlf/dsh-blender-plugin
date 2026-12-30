# -*- coding: utf-8 -*-
"""Spec normalization, acceptance scope and exception parsing for workflow.gate (task 1.52)."""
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
