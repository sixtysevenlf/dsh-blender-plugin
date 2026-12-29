# -*- coding: utf-8 -*-
"""Pre-execution scope lock build and verification for workflow.gate (task 1.52)."""
import json

from .scope_audit import _scope_core
from .scope_findings import _scope_finding
from .scope_snapshot import _scope_snapshot, _scope_snapshot_lock_view
from .scope_spec import SCOPE_AUDIT_VERSION, _scope_sha256, _spec_fingerprint
from .scope_targets import _scope_build_acceptance, _scope_targets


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
        "acceptance": {key: acceptance.get(key) for key in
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


def _scope_lock_identity_violations(lock, current_digest, locked_gates):
    violations = []
    lock_id = lock.get("lock_id")
    body = {key: value for key, value in lock.items() if key != "lock_id"}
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
    if lock.get("gate_digest") != current_digest:
        violations.append(_scope_finding(
            "lock_mismatch", None, [], phase="lock",
            detail="当前 spec/门参数/验收范围/例外与锁定摘要不一致"))
    if not isinstance(lock.get("gates"), dict):
        violations.append(_scope_finding(
            "lock_mismatch", None, [], phase="lock", detail="scope_lock.gates 必须是对象"))
    return violations


def _scope_locked_gate_violations(gid, locked, target):
    violations = []
    locked_req = locked.get("requested")
    current_req = target.get("requested")
    locked_kind = locked.get("kind")
    current_kind = target.get("kind")
    if isinstance(locked_req, (list, tuple)) and isinstance(current_req, (list, tuple)):
        locked_set, current_set = set(locked_req), set(current_req)
        if locked_set != current_set:
            removed = sorted(locked_set - current_set)
            added = sorted(current_set - locked_set)
            violations.append(_scope_finding(
                "scope_changed", gid, removed if removed else added, phase="lock",
                removed=removed, added=added,
                detail="门 %s 的对象范围与锁定值不一致：移除 %d 件 / 新增 %d 件"
                       % (gid, len(removed), len(added))))
    elif locked_req is not None and current_req is None:
        removed = sorted(str(item) for item in locked_req)
        violations.append(_scope_finding(
            "scope_changed", gid, removed, phase="lock", removed=removed, added=[],
            detail="门 %s 当前无法解析出锁定时的 %d 件对象" % (gid, len(removed))))
    elif locked_req is None and current_req is not None:
        added = sorted(str(item) for item in current_req)
        violations.append(_scope_finding(
            "scope_changed", gid, added, phase="lock", removed=[], added=added,
            detail="门 %s 当前解析出 %d 件对象，但锁定时未解析出对象范围" % (gid, len(added))))
    if locked_kind != current_kind and not any(
            item["code"] == "scope_changed" and item.get("gate") == gid for item in violations):
        violations.append(_scope_finding(
            "scope_changed", gid, [], phase="lock", removed=[], added=[],
            detail="门 %s 的作用域类型由 %s 变为 %s" % (gid, locked_kind, current_kind)))
    return violations


def _scope_snapshot_key_violations(lock_snap, snapshot):
    violations = []
    for key in ("scene_meshes", "data_meshes"):
        locked_set = set(lock_snap.get(key) or [])
        current_set = set(snapshot.get(key) or [])
        removed = sorted(locked_set - current_set)
        added = sorted(current_set - locked_set)
        if removed or added:
            violations.append(_scope_finding(
                "scope_changed", None, removed if removed else added, phase="lock",
                removed=removed, added=added, snapshot_key=key,
                detail="场景成员与锁定快照不一致（%s）：移除 %d 件 / 新增 %d 件"
                       % (key, len(removed), len(added))))
    return violations


def _scope_collection_diffs(locked_cols, current_cols):
    changed = {}
    for name in sorted(set(locked_cols) | set(current_cols)):
        locked_set = set(locked_cols.get(name) or [])
        current_set = set(current_cols.get(name) or [])
        if locked_set != current_set:
            changed[name] = {"removed": sorted(locked_set - current_set),
                             "added": sorted(current_set - locked_set)}
    return changed


def _scope_collection_violations(lock_snap, snapshot):
    locked_cols = lock_snap.get("collections") if isinstance(lock_snap.get("collections"), dict) else {}
    current_cols = snapshot.get("collections") if isinstance(snapshot.get("collections"), dict) else {}
    changed = _scope_collection_diffs(locked_cols, current_cols)
    if not changed:
        return []
    removed_all = sorted(set().union(*[set(v["removed"]) for v in changed.values()]))
    added_all = sorted(set().union(*[set(v["added"]) for v in changed.values()]))
    return [_scope_finding(
        "scope_changed", None, removed_all if removed_all else added_all, phase="lock",
        removed=removed_all, added=added_all, collections=changed,
        detail="集合成员与锁定快照不一致：%s" % sorted(changed))]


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
    lock_id = lock.get("lock_id")
    current_digest = _spec_fingerprint(sp)
    current_targets = _scope_targets(sp, snapshot)
    locked_gates = lock.get("gates") if isinstance(lock.get("gates"), dict) else {}
    violations = _scope_lock_identity_violations(lock, current_digest, locked_gates)
    for gid, target in current_targets.items():
        locked = locked_gates.get(gid)
        if not isinstance(locked, dict):
            violations.append(_scope_finding(
                "lock_mismatch", None, [], phase="lock",
                detail="锁定的门集合里缺少当前门：%s" % gid))
            continue
        violations.extend(_scope_locked_gate_violations(gid, locked, target))
    for gid in locked_gates:
        if gid not in current_targets:
            violations.append(_scope_finding(
                "lock_mismatch", None, [], phase="lock",
                detail="锁定的门已不在当前 spec：%s" % gid))
    lock_snap = lock.get("snapshot") if isinstance(lock.get("snapshot"), dict) else {}
    if lock_snap.get("available") and not snapshot.get("available"):
        violations.append(_scope_finding("scope_changed", None, [], phase="lock",
                                         detail="无法重新核对计划中的场景快照"))
    effective = {gid: row.get("requested") for gid, row in current_targets.items()}
    fresh = _scope_build_acceptance(sp, current_targets, effective, snapshot)
    fixed = lock.get("acceptance")
    if not isinstance(fixed, dict) or any(fixed.get(k) != fresh.get(k) for k in
                                         ("declared", "source", "scope", "objects", "count", "digest")):
        violations.append(_scope_finding("scope_changed", None, [], phase="lock",
                                         detail="验收对象或选择集与原计划不一致"))
    if lock_snap.get("available") and snapshot.get("available"):
        violations.extend(_scope_snapshot_key_violations(lock_snap, snapshot))
        violations.extend(_scope_collection_violations(lock_snap, snapshot))
    valid = not violations
    return {"provided": True, "valid": valid, "matches": valid, "lock_id": lock_id,
            "gate_digest": lock.get("gate_digest"), "actual_gate_digest": current_digest,
            "violations": violations}
