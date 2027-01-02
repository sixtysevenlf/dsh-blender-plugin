# -*- coding: utf-8 -*-
"""装配修复计划的对象筛选与下一步操作提示。"""


def _repair_touched(rec):
    """一个 plan/blocked 记录牵涉到的对象名集合。"""
    out = set()
    if not isinstance(rec, dict):
        return out
    pr = rec.get("pair")
    if isinstance(pr, (list, tuple)):
        out.update(str(x) for x in pr if x is not None)
    elif pr:
        out.add(str(pr))
    for k in ("target", "cutter", "object"):
        if rec.get(k):
            out.add(str(rec[k]))
    for o in rec.get("objects") or []:
        out.add(str(o))
    return out


def _plan_repair_hints(plan):
    """dry_run 回执附带的下一步（弱模型照着调即可）。"""
    hints = []
    for a in plan or []:
        if not isinstance(a, dict):
            continue
        m = a.get("method")
        if m == "subtract":
            hints.append({"op": "fix_clash",
                          "args": {"a": (a.get("pair") or [None, None])[0],
                                   "b": (a.get("pair") or [None, None])[1],
                                   "allow_boolean": True, "policy": "aggressive", "dry_run": False},
                          "why": a.get("why")})
        elif m == "translate":
            hints.append({"op": "fix_clash",
                          "args": {"a": (a.get("pair") or [None, None])[0],
                                   "b": (a.get("pair") or [None, None])[1],
                                   "policy": "safe", "dry_run": False},
                          "why": a.get("why")})
        elif m == "snap":
            hints.append({"op": "fix_clash",
                          "args": {"objects": a.get("objects"), "policy": "safe", "dry_run": False},
                          "why": a.get("why")})
    return hints[:10]
