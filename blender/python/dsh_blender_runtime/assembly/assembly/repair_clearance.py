# -*- coding: utf-8 -*-
"""Bound possible penetration missed by the surface sampler after a protected difference."""

import math

import numpy as np

from .common import _inside_vote, _mesh_map, bpy
from .scan import _pair_key, _severity

# Total vertex/plane evaluations per repair, including convexity checks and refinements.
_MAX_VALUES = 2_000_000
_ROUNDOFF_MM = 1e-6


def _bounds(depths, limit, budget):
    """Bound max(min(plane depths)) over triangles using affine midpoint subdivision."""
    low = 0.0
    for _ in range(15):
        # Each corner is a witness. Each plane reaches its maximum at a corner,
        # giving an upper bound even when the deepest point lies inside the face.
        low = max(low, float(depths.min(axis=2).max()))
        upper = depths.max(axis=1).min(axis=1)
        high = float(upper.max())
        if high <= limit or high - low < 0.00005:
            break
        keep = upper > low
        cost = 12 * int(keep.sum()) * depths.shape[2]
        if cost > budget:
            break
        budget -= cost
        a, b, c = depths[keep].transpose(1, 0, 2)
        ab, ac, bc = (a + b) / 2, (a + c) / 2, (b + c) / 2
        children = np.stack(((a, ab, ac), (ab, b, bc), (ac, bc, c), (ab, bc, ac)))
        depths = children.transpose(0, 2, 1, 3).reshape(-1, 3, depths.shape[2])
    return low, high, budget


def _check_pair(target, cutter, units, limit, budget):
    """Prove separation from a convex operand, find an over-limit witness or leave unresolved."""
    graph = bpy.context.evaluated_depsgraph_get()
    data = [ob.evaluated_get(graph).data for ob in (target, cutter)]
    nt, nc = (len(mesh.loops) - 2 * len(mesh.polygons) for mesh in data)
    if min(nt, nc) <= 0 or 3 * nc * (nt + nc) > budget:
        raise ValueError("切后检查缺少三角面或超过计算预算")
    meshes, errors = _mesh_map([target, cutter])
    if errors or any(not m["closed"] or not m["normals_ok"] for m in meshes.values()):
        raise ValueError("求值网格缺失、不闭合或法线异常")
    shell, operand = meshes[target.name], meshes[cutter.name]
    cost = 3 * operand["tris_n"] * (operand["tris_n"] + shell["tris_n"])
    if cost > budget:
        raise ValueError("切后逐面检查超过计算预算")
    center = operand["tris"].mean(axis=(0, 1))
    faces = (operand["tris"] - center) * units
    triangles = (shell["tris"] - center) * units
    a, b, c = faces.transpose(1, 0, 2)
    normals = np.cross(b - a, c - a)
    sizes = np.linalg.norm(normals, axis=1)
    if not np.all(sizes > 0) or not np.isfinite(triangles).all():
        raise ValueError("退化切具面或无效坐标")
    normals /= sizes[:, None]
    offsets = (normals * a).sum(axis=1)
    if not (offsets.min() > _ROUNDOFF_MM and (faces @ normals.T - offsets).max() <= _ROUNDOFF_MM):
        raise ValueError("切具未能通过凸性检查")
    if shell["degenerate_faces"]:
        # A collapsed triangle alone cannot establish a solid intrusion.
        p, q, r = triangles.transpose(1, 0, 2)
        triangles = triangles[np.linalg.norm(np.cross(q - p, r - p), axis=1) > 2e-12 * units ** 2]
    low, high, budget = _bounds(offsets - triangles @ normals.T, limit, budget - cost)
    if low > limit + _ROUNDOFF_MM:
        return low, budget
    # No shell facet enters the convex interior. One interior point then distinguishes
    # a true recess from a cutter entirely surrounded by target material.
    if high > _ROUNDOFF_MM or shell["degenerate_faces"]:
        raise ValueError("逐面检查无法排除局部重叠")
    inside, votes = _inside_vote(center, shell["bvh"])
    if inside is not False or any(votes) or len(votes) != 3:
        raise ValueError("切具中心的内外判定不确定")
    return 0.0, budget


def check_cut_contacts(scan, objects, applied, units):
    """Refine only a successful final scan. Never feed extra cuts back into planning."""
    if not isinstance(scan, dict) or not scan.get("ok") or scan.get("verdict") != "pass":
        return
    cuts = dict.fromkeys((act["target"], act["cutter"]) for act in applied if act["method"] == "subtract")
    if not cuts:
        return
    pairs = {_pair_key(p["a"], p["b"]): p for p in scan.get("pairs") or []
             if isinstance(p, dict) and "a" in p and "b" in p}
    budget = _MAX_VALUES
    for target, cutter in cuts:
        pair = pairs.get(_pair_key(target, cutter))
        if pair and pair.get("class") in ("gap", "hidden_ok"):
            continue
        try:
            if not pair or pair.get("class") != "contact" or not (scan.get("coverage") or {}).get("complete"):
                raise ValueError("缺少完整切后接触证据")
            limit = scan["thresholds"]["depth_eps_mm"]
            if any(type(value) not in (int, float) or not math.isfinite(value) for value in (limit, units)) \
                    or limit < 0 or units <= 0:
                raise ValueError("切后检查的距离阈值或单位无效")
            depth, budget = _check_pair(objects[target], objects[cutter], units, limit, budget)
        except (KeyError, TypeError, ValueError, RuntimeError, ArithmeticError) as exc:
            reason = f"切后检查未完成（{target} / {cutter}）：{exc}"
            verdict = "fail" if scan["counts"].get("clash") else "degraded"
            scan.update(ok=False, verdict=verdict, error=reason, verdict_line=reason)
            scan["coverage"] = {**(scan.get("coverage") or {}), "complete": False}
            scan["counts"]["unresolved"] += 1
            if pair and pair.get("class") == "contact":
                scan["counts"]["contact"] -= 1
            return
        if depth:
            reason = f"切后逐面检查证实穿透至少 {depth:.6f} mm，超过 {limit:g} mm（采样 {pair.get('depth_mm')} mm）"
            clash = {**pair, "class": "clash", "method": "凸切具逐面深度下界", "depth_mm": depth,
                     "severity": _severity(depth, None), "volume_mm3": None, "reason": reason}
            scan["counts"]["contact"] -= 1
            scan["counts"]["clash"] += 1
            scan["offenders"].append(clash)
            scan.update(verdict="fail", verdict_line=reason)
