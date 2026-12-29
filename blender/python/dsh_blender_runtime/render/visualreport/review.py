# -*- coding: utf-8 -*-
"""1.54 visual review helpers: bounded registration, localization, iteration, holdout review.

All transforms here are integer translations bounded by max_shift_px. Perspective,
scale, rotation and arbitrary warps are deliberately not implemented and are rejected
at the option boundary. Evidence checks use file content digests and measured pixel
metrics; caller-supplied numbers are only claims verified against measurement.

The holdout review is a single-agent self-check, not a second reviewer and not a
replacement for human blind review.
"""

import hashlib
import os

import numpy as np

from .common import _bool, _norm_path, _num

TRANSFORM = "translation_only"
MAX_SHIFT_PX = 48
REGISTRATION_KEYS = frozenset(("enabled", "max_shift_px", "min_gain", "claimed_offset_px", "claim_tol_px"))
CLAIM_KEYS = frozenset(("iou", "missing_px", "extra_px", "offset_px"))
REVIEW_KEYS = frozenset(("fitting_views", "declared_check_views", "check_views"))
CHECK_VIEW_KEYS = frozenset(("name", "path", "ref_box_px", "claimed"))
CLAIM_IOU_TOL = 0.01
CLAIM_PX_TOL = 2.0
REVIEW_LIMITATIONS = (
    "单 Agent 自检式复核：同一 Agent 声明保留视角并核对内容摘要与实测偏差，不是第二评审，也不替代真人盲审",
    "复核比对文件摘要与解码后的像素，仍无法证明拟合过程中从未查看该视角",
    "本模块不验证调用方声明的拟合/保留划分是否如实，只对声明、覆盖和实测证据失败关闭",
    "配准只做有界整数平移：禁止透视、缩放、旋转与任意形变；不兼容尺寸与退化掩膜不会干净通过",
)


def _parse_registration(raw):
    """Normalize registration options; reject perspective/scale/rotation/warp keys."""
    if raw is None or raw is False:
        return None
    if raw is True:
        raw = {}
    if not isinstance(raw, dict):
        raise ValueError(
            "registration 必须是 bool 或 dict（收到 %r）；只支持有界平移配准，不支持透视/缩放/旋转/任意形变" % (raw,)
        )
    unknown = sorted(set(str(k) for k in raw.keys()) - set(REGISTRATION_KEYS))
    if unknown:
        raise ValueError(
            "registration 不认识的键 %s（可用：%s）；禁止 perspective/homography/scale/rotation/affine 等形变"
            % (unknown, sorted(REGISTRATION_KEYS))
        )
    if not _bool(raw.get("enabled", True), "registration.enabled"):
        return None
    shift_val = _num(raw.get("max_shift_px"), "registration.max_shift_px", default=8, minv=1.0, maxv=float(MAX_SHIFT_PX))
    if abs(shift_val - round(shift_val)) > 1e-9:
        raise ValueError("registration.max_shift_px 必须是整数（收到 %r）" % (raw.get("max_shift_px"),))
    min_gain = _num(raw.get("min_gain"), "registration.min_gain", default=0.0, minv=0.0, maxv=1.0)
    claim_tol = _num(raw.get("claim_tol_px"), "registration.claim_tol_px", default=1.0, minv=0.0, maxv=16.0)
    claimed = raw.get("claimed_offset_px")
    if claimed is not None:
        if not isinstance(claimed, (list, tuple)) or len(claimed) != 2:
            raise ValueError("registration.claimed_offset_px 必须是 [dx, dy]")
        claimed = [
            float(_num(claimed[0], "registration.claimed_offset_px[0]")),
            float(_num(claimed[1], "registration.claimed_offset_px[1]")),
        ]
    return {
        "enabled": True,
        "max_shift_px": int(round(shift_val)),
        "min_gain": float(min_gain),
        "claimed_offset_px": claimed,
        "claim_tol_px": float(claim_tol),
    }


def _shift_mask(mask, dx, dy):
    """Move mask content by integer (dx, dy) pixels; outside pixels become False."""
    src = np.asarray(mask, dtype=bool)
    h, w = src.shape[:2]
    out = np.zeros((h, w), dtype=bool)
    dx, dy = int(dx), int(dy)
    sx0, sx1 = max(0, -dx), min(w, w - dx)
    sy0, sy1 = max(0, -dy), min(h, h - dy)
    if sx1 > sx0 and sy1 > sy0:
        out[sy0 + dy:sy1 + dy, sx0 + dx:sx1 + dx] = src[sy0:sy1, sx0:sx1]
    return out


def _shift_rgb(rgb, dx, dy):
    """Translate RGB pixels by integer (dx, dy) pixels; outside pixels become 0."""
    src = np.asarray(rgb)
    h, w = src.shape[:2]
    out = np.zeros_like(src)
    dx, dy = int(dx), int(dy)
    sx0, sx1 = max(0, -dx), min(w, w - dx)
    sy0, sy1 = max(0, -dy), min(h, h - dy)
    if sx1 > sx0 and sy1 > sy0:
        out[sy0 + dy:sy1 + dy, sx0 + dx:sx1 + dx] = src[sy0:sy1, sx0:sx1]
    return out


def _iou_bool(a, b):
    union = int(np.logical_or(a, b).sum())
    if union <= 0:
        return 0.0
    return int(np.logical_and(a, b).sum()) / float(union)


def _measure_translation(rm, rn, max_shift_px=8, min_gain=0.0):
    """Measure the bounded best integer translation of render mask rn onto ref mask rm."""
    ref = np.asarray(rm, dtype=bool)
    ren = np.asarray(rn, dtype=bool)
    limit = int(max(0, min(int(max_shift_px), MAX_SHIFT_PX, max(ref.shape[0], ref.shape[1]))))
    raw_iou = _iou_bool(ref, ren)
    best_iou, best = raw_iou, (0, 0)
    # Search only translations that retain every foreground pixel. The area is then
    # constant, so each score needs one intersection over the occupied rectangle.
    rows, cols = np.flatnonzero(ren.any(axis=1)), np.flatnonzero(ren.any(axis=0))
    y0, y1 = (int(rows[0]), int(rows[-1]) + 1) if rows.size else (0, ref.shape[0])
    x0, x1 = (int(cols[0]), int(cols[-1]) + 1) if cols.size else (0, ref.shape[1])
    src = ren[y0:y1, x0:x1]
    total = int(np.count_nonzero(ref)) + int(np.count_nonzero(ren))
    cands = []
    for dy in range(max(-limit, -y0), min(limit, ref.shape[0] - y1) + 1):
        for dx in range(max(-limit, -x0), min(limit, ref.shape[1] - x1) + 1):
            if dx == 0 and dy == 0:
                continue
            cands.append((abs(dx) + abs(dy), max(abs(dx), abs(dy)), dx, dy))
    cands.sort()
    for _dist, _extent, dx, dy in cands:
        if best_iou >= 1.0:
            break
        overlap = int(np.count_nonzero(src & ref[y0 + dy:y1 + dy, x0 + dx:x1 + dx]))
        iou = overlap / max(1, total - overlap)
        if iou > best_iou + 1e-12:
            best_iou, best = iou, (dx, dy)
    bx, by = best
    improvement = best_iou - raw_iou
    applied = (bx != 0 or by != 0) and improvement >= float(min_gain) and improvement > 1e-9
    cx, cy = (bx, by) if applied else (0, 0)
    bound_hit = bool(limit > 0 and applied and (abs(cx) == limit or abs(cy) == limit))
    return {
        "transform": TRANSFORM,
        "bounded": True,
        "max_shift_px": int(max_shift_px),
        "limit_px": int(limit),
        "correction_px": [int(cx), int(cy)],
        "offset_px": [int(-cx), int(-cy)],
        "measured_offset_px": [int(-bx), int(-by)],
        "applied": bool(applied),
        "bound_hit": bound_hit,
        "iou_raw": round(float(raw_iou), 4),
        "iou_registered": round(float(best_iou if applied else raw_iou), 4),
        "improvement": round(float(improvement if applied else 0.0), 4),
        "min_gain": float(min_gain),
        "searched": len(cands),
    }


def _worst_segments(ref_mask, render_mask, grid=4, top_n=3):
    """Partition residual missing/extra pixels into grid cells and rank worst segments."""
    ref = np.asarray(ref_mask, dtype=bool)
    ren = np.asarray(render_mask, dtype=bool)
    h, w = ref.shape[:2]
    g = max(2, min(6, int(grid)))
    row_edges = [int(round(v)) for v in np.linspace(0, h, g + 1)]
    col_edges = [int(round(v)) for v in np.linspace(0, w, g + 1)]
    missing = ref & ~ren
    extra = ren & ~ref
    total_ref = max(1, int(ref.sum()))
    cells = []
    for iy in range(g):
        y0, y1 = row_edges[iy], row_edges[iy + 1]
        for ix in range(g):
            x0, x1 = col_edges[ix], col_edges[ix + 1]
            mp = int(missing[y0:y1, x0:x1].sum())
            ep = int(extra[y0:y1, x0:x1].sum())
            if mp + ep <= 0:
                continue
            cells.append({
                "cell": [iy, ix], "rows": [y0, y1], "cols": [x0, x1],
                "bbox_px": [x0, y0, x1 - 1, y1 - 1],
                "missing_px": mp, "extra_px": ep, "error_px": mp + ep,
                "error_frac": round((mp + ep) / float(total_ref), 4),
            })
    cells.sort(key=lambda c: (-c["error_px"], -c["missing_px"], c["cell"]))
    top = []
    for rank, cell in enumerate(cells[:max(0, int(top_n))], start=1):
        item = dict(cell)
        item["rank"] = rank
        top.append(item)
    row_bands = []
    for iy in range(g):
        y0, y1 = row_edges[iy], row_edges[iy + 1]
        mp = int(missing[y0:y1, :].sum())
        ep = int(extra[y0:y1, :].sum())
        row_bands.append({"band": iy, "range": [y0, y1], "bbox_px": [0, y0, w - 1, y1 - 1],
                          "missing_px": mp, "extra_px": ep, "error_px": mp + ep})
    col_bands = []
    for ix in range(g):
        x0, x1 = col_edges[ix], col_edges[ix + 1]
        mp = int(missing[:, x0:x1].sum())
        ep = int(extra[:, x0:x1].sum())
        col_bands.append({"band": ix, "range": [x0, x1], "bbox_px": [x0, 0, x1 - 1, h - 1],
                          "missing_px": mp, "extra_px": ep, "error_px": mp + ep})
    return {
        "grid": [g, g],
        "segments": top,
        "worst_row_band": max(row_bands, key=lambda r: (r["error_px"], -r["band"])),
        "worst_col_band": max(col_bands, key=lambda c: (c["error_px"], -c["band"])),
    }


def _pixel_digest(rgb, alpha):
    """Identify decoded pixels independently of the file container and metadata."""
    digest = hashlib.sha256()
    for channel in (rgb, alpha):
        data = np.asarray(channel, dtype=np.float32)
        digest.update(str(data.shape).encode("ascii"))
        digest.update(np.ascontiguousarray(data))
    return digest.hexdigest()


def _file_digest(path):
    """SHA-256 of file content; used to catch duplicated/same-image review evidence."""
    digest = hashlib.sha256()
    with open(_norm_path(path), "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _digest_short(digest):
    return str(digest or "")[:12]


def _normalize_claimed(claimed):
    if claimed is None:
        return None
    if not isinstance(claimed, dict):
        raise ValueError("claimed 必须是 dict（可用键：%s）" % sorted(CLAIM_KEYS))
    unknown = sorted(set(str(k) for k in claimed.keys()) - set(CLAIM_KEYS))
    if unknown:
        raise ValueError("claimed 不认识的键 %s（可用：%s）" % (unknown, sorted(CLAIM_KEYS)))
    out = {}
    if "iou" in claimed:
        out["iou"] = float(_num(claimed["iou"], "claimed.iou", minv=0.0, maxv=1.0))
    for key in ("missing_px", "extra_px"):
        if key in claimed:
            out[key] = int(round(_num(claimed[key], "claimed." + key, minv=0.0)))
    if "offset_px" in claimed:
        value = claimed["offset_px"]
        if not isinstance(value, (list, tuple)) or len(value) != 2:
            raise ValueError("claimed.offset_px 必须是 [dx, dy]")
        out["offset_px"] = [float(_num(value[0], "claimed.offset_px[0]")),
                            float(_num(value[1], "claimed.offset_px[1]"))]
    return out


def _check_claims(claimed, measured, offset_px=None, claim_tol_px=1.0):
    """Compare caller claims with measured metrics; disagreements are never trusted."""
    norm = _normalize_claimed(claimed)
    if not norm:
        return {"rows": [], "ok": True}
    measured = measured if isinstance(measured, dict) else {}
    rows = []
    for key in ("iou", "missing_px", "extra_px"):
        if key not in norm:
            continue
        want = norm[key]
        got = measured.get(key)
        tol = CLAIM_IOU_TOL if key == "iou" else CLAIM_PX_TOL
        if got is None:
            rows.append({"key": key, "claimed": want, "measured": None,
                         "tolerance": tol, "ok": False, "reason": "实测缺该指标"})
            continue
        got_f = float(got)
        rows.append({
            "key": key, "claimed": want,
            "measured": round(got_f, 4) if key == "iou" else int(round(got_f)),
            "tolerance": tol, "ok": abs(got_f - float(want)) <= tol,
        })
    if "offset_px" in norm:
        want = norm["offset_px"]
        tol = float(claim_tol_px)
        if offset_px is None:
            rows.append({"key": "offset_px", "claimed": want, "measured": None,
                         "tolerance": tol, "ok": False, "reason": "未启用配准，无法核对偏移声明"})
        else:
            got = [float(offset_px[0]), float(offset_px[1])]
            ok = max(abs(got[0] - want[0]), abs(got[1] - want[1])) <= tol
            rows.append({"key": "offset_px", "claimed": want, "measured": got, "tolerance": tol, "ok": ok})
    return {"rows": rows, "ok": all(row["ok"] for row in rows)}


def _review_independence(fitting, checks, ref_digest, ref_pixels=None):
    """Check holdout evidence independence by file path and content digest."""
    fitting = list(fitting or [])
    checks = list(checks or [])
    fit_digests = {str(f.get("digest")): f.get("name") for f in fitting if f.get("digest")}
    fit_paths = {os.path.normcase(os.path.abspath(str(f.get("path")))): f.get("name")
                 for f in fitting if f.get("path")}
    fit_pixels = {f["pixel_digest"] for f in fitting if f.get("pixel_digest")}
    codes, reasons = [], []
    same_as_fitting, same_as_ref, same_path = [], [], []
    groups = {}
    for check in checks:
        name = check.get("name")
        digest = check.get("digest")
        pixels = check.get("pixel_digest")
        groups.setdefault(pixels or digest, []).append(name)
        if digest == ref_digest or (pixels and pixels == ref_pixels):
            same_as_ref.append(name)
        if digest in fit_digests or (pixels and pixels in fit_pixels):
            same_as_fitting.append(name)
        if check.get("path") and os.path.normcase(os.path.abspath(str(check.get("path")))) in fit_paths:
            same_path.append(name)
    duplicates = [{"digest": _digest_short(d), "names": names}
                  for d, names in groups.items() if d and len(names) > 1]
    if same_as_fitting:
        codes.append("same_content_as_fitting")
        reasons.append("复核视图与拟合视图内容摘要相同（同图伪复核）：%s" % ", ".join(same_as_fitting))
    if same_path:
        codes.append("same_path_as_fitting")
        reasons.append("复核视图与拟合视图是同一文件：%s" % ", ".join(same_path))
    if same_as_ref:
        codes.append("same_content_as_reference")
        reasons.append("复核视图与参考图内容摘要相同：%s" % ", ".join(same_as_ref))
    if duplicates:
        codes.append("duplicate_check_content")
        reasons.append("复核视图内容重复：%s" % "; ".join("+".join(d["names"]) for d in duplicates))
    return {
        "distinct": not codes,
        "same_as_fitting": same_as_fitting,
        "same_as_ref": same_as_ref,
        "same_path_as_fitting": same_path,
        "duplicates": duplicates,
        "codes": codes,
        "reasons": reasons,
    }


def _review_coverage(declared, evaluated):
    declared_list = [str(n) for n in (declared or [])]
    evaluated_list = [str(n) for n in (evaluated or [])]
    uncovered = [n for n in declared_list if n not in set(evaluated_list)]
    undeclared = [n for n in evaluated_list if n not in set(declared_list)]
    return {
        "declared": declared_list,
        "evaluated": evaluated_list,
        "uncovered": uncovered,
        "undeclared": undeclared,
        "complete": bool(declared_list) and not uncovered and not undeclared,
    }


def _iteration_status(before_metrics, after_metrics, identical=False, compatible=True):
    """Measured before/after delta under identical comparison conditions."""
    before = dict(before_metrics or {})
    after = dict(after_metrics or {})
    before_err = int(before.get("missing_px") or 0) + int(before.get("extra_px") or 0)
    after_err = int(after.get("missing_px") or 0) + int(after.get("extra_px") or 0)
    diou = round(float(after.get("iou") or 0.0) - float(before.get("iou") or 0.0), 4)
    dmiss = int(after.get("missing_px") or 0) - int(before.get("missing_px") or 0)
    dextra = int(after.get("extra_px") or 0) - int(before.get("extra_px") or 0)
    derr = after_err - before_err
    reasons = []
    if not compatible:
        status = "invalid"
        reasons.append("前后版本尺寸不兼容：无法在相同条件下对比")
    elif identical:
        status = "unchanged"
        reasons.append("前后版本文件内容摘要相同：未发生变化，不能据此声称改进")
    elif abs(diou) <= 1e-3 and derr == 0:
        status = "unchanged"
    elif diou > 1e-3 and derr <= 0:
        status = "improved"
    elif diou < -1e-3 and derr >= 0:
        status = "worse"
    else:
        status = "mixed"
    return {
        "status": status,
        "compatible_size": bool(compatible),
        "identical": bool(identical),
        "iou_delta": diou,
        "missing_px_delta": dmiss,
        "extra_px_delta": dextra,
        "error_px_delta": derr,
        "error_px_before": before_err,
        "error_px_after": after_err,
        "delta": {"iou": diou, "missing_px": dmiss, "extra_px": dextra, "error_px": derr},
        "reasons": reasons,
    }
