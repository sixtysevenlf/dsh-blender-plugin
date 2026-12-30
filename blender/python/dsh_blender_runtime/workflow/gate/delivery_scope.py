"""Keep a verified gate bound to the requested and actually exported meshes."""
import json

from .scope_snapshot import _scope_snapshot
from .scope_spec import _scope_names


def gate_objects(gate):
    if not isinstance(gate, dict) or gate.get("verdict") not in ("pass", "degraded", "fail"):
        raise ValueError("验收未返回有效结论")
    audit = gate.get("scope_audit") or {}
    if (gate.get("blocked_before_execution") or gate.get("scope_failed")
            or audit.get("state") != "pass" or audit.get("violations")):
        raise ValueError("验收范围未通过，不能强制导出或用降级覆盖")
    lock = audit.get("lock") or {}
    if lock.get("provided") and lock.get("valid") is not True:
        raise ValueError("验收范围锁失效")
    acceptance = audit.get("acceptance") or {}
    expected = acceptance.get("objects")
    if not expected and (acceptance.get("declared") or lock.get("provided")):
        raise ValueError("验收对象为空或未解析")
    return sorted(expected) if expected else None


def export_selection(gate, objects, scope):
    expected = gate_objects(gate)
    if isinstance(objects, dict):
        scope = scope or objects.get("scope")
    requested = _scope_names(objects)
    scene = _scope_snapshot()
    if not requested and scope:
        requested = (scene.get("collections") or {}).get(str(scope))
        if not requested:
            raise ValueError("导出集合为空或不可用")
    if not requested and expected:
        requested = expected
    if expected and sorted(requested) != expected:
        raise ValueError("导出对象与本次验收范围不一致")
    if requested and scene.get("available"):
        known = set(scene["scene_meshes"]) - set(scene.get("hidden_meshes") or [])
        missing = sorted(set(requested) - known)
        if missing:
            raise ValueError("导出对象缺失、非网格或被隐藏：%s" % missing[:10])
    return requested or None


def delivery_receipt(api, op, args):
    try:
        receipt = api(op, args)
        if isinstance(receipt, str):
            receipt = json.loads(receipt)
        if isinstance(receipt, dict):
            return receipt
        return {"ok": False, "error": "交付回执格式错误"}
    except Exception as exc:
        return {"ok": False, "error": "%s: %s" % (type(exc).__name__, str(exc)[:200])}


def receipt_matches(delivery, requested):
    if delivery.get("ok") is not True:
        return False
    if any(delivery.get(k) for k in ("missing_objects", "skipped_empty", "excluded_hidden")):
        return False
    rows = delivery.get("objects")
    if not isinstance(rows, list) or not rows:
        return False
    names = [row.get("name") for row in rows if isinstance(row, dict)]
    if len(names) != len(rows) or not all(isinstance(name, str) and name for name in names):
        return False
    return len(set(names)) == len(names) and (requested is None or sorted(names) == sorted(requested))
