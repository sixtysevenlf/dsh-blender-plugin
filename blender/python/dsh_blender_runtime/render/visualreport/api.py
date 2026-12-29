# ruff: noqa: F821
# -*- coding: utf-8 -*-
"""Split from visualreport.py; behavior preserved by the facade."""
from . import common as _common_mod
globals().update({_k: _v for _k, _v in vars(_common_mod).items() if not _k.startswith('__')})
from .image import _load_rgb_alpha, _rgba_from_rgb, _save_png_rgba, _write_defect_crop
from .review import (CHECK_VIEW_KEYS, REVIEW_KEYS, REVIEW_LIMITATIONS, _check_claims, _digest_short,
                     _file_digest, _iteration_status, _normalize_claimed, _parse_registration,
                     _pixel_digest, _review_coverage, _review_independence)
from .process import _fix_hint, _parse_box, _parse_targets, _process_view

# ────────────────────────────── 1.54 review extensions ──────────────────────────────
def _parse_check_views(raw, ref_wh, view_names):
    if not isinstance(raw, (list, tuple)) or not raw:
        raise ValueError("review.check_views 必须是非空检查集 list（不能仅凭同一拟合图放行）")
    checks, seen = [], set()
    for i, item in enumerate(raw):
        if not isinstance(item, dict):
            raise ValueError("review.check_views[%d] 必须是 dict" % i)
        unknown = sorted(set(str(k) for k in item.keys()) - set(CHECK_VIEW_KEYS))
        if unknown:
            raise ValueError("review.check_views[%d] 不认识的键 %s（可用：%s）"
                             % (i, unknown, sorted(CHECK_VIEW_KEYS)))
        name = item.get("name")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("review.check_views[%d].name 必填" % i)
        name = _safe_token(name.strip(), "review.check_views[%d].name" % i, 40)
        if name in seen or name in view_names:
            raise ValueError("review.check_views[%d].name 重复或与主视图重名：%r" % (i, name))
        seen.add(name)
        path = item.get("path")
        if not isinstance(path, str) or not path.strip():
            raise ValueError("review.check_views[%d].path 必填" % i)
        path = _norm_path(path.strip())
        if not os.path.isfile(path):
            raise ValueError("复核图不存在：%s" % path)
        box = None
        if item.get("ref_box_px") is not None:
            parsed = _parse_box(item["ref_box_px"], "review.check_views[%d].ref_box_px" % i,
                                ref_wh[0], ref_wh[1])
            box = parsed["box"]
        checks.append({"name": name, "path": path, "ref_box": box,
                       "claimed": _normalize_claimed(item.get("claimed"))})
    return checks


def _parse_extras(ref_clean, ref_wh, view_list, registration, before, review):
    reg = _parse_registration(registration)
    names = [v["name"] for v in view_list]
    before_plan = None
    if before is not None:
        if isinstance(before, str) and before.strip():
            if len(names) != 1:
                raise ValueError("before 为路径时只能对应单视图；多视图请用 {view: path}")
            path = _norm_path(before.strip())
            if not os.path.isfile(path):
                raise ValueError("before 图不存在：%s" % path)
            before_plan = {"mode": "single", "paths": {names[0]: path}}
        elif isinstance(before, dict) and before:
            keys = [str(k) for k in before.keys()]
            unknown = sorted(set(keys) - set(names))
            missing = [n for n in names if n not in keys]
            if unknown:
                raise ValueError("before 含未知视图：%s" % unknown)
            if missing:
                raise ValueError("before 未覆盖全部视图：%s（同条件对比要求每个视图都有前版）" % missing)
            paths = {}
            for name in names:
                raw = before.get(name)
                if not isinstance(raw, str) or not raw.strip():
                    raise ValueError("before[%r] 必须是图片路径" % name)
                path = _norm_path(raw.strip())
                if not os.path.isfile(path):
                    raise ValueError("before 图不存在：%s" % path)
                paths[name] = path
            before_plan = {"mode": "mapping", "paths": paths}
        else:
            raise ValueError("before 必须是图片路径或 {view: path}")
    review_plan = None
    if review is not None:
        if not isinstance(review, dict):
            raise ValueError("review 必须是 dict（fitting_views/check_views/declared_check_views）")
        unknown = sorted(set(str(k) for k in review.keys()) - set(REVIEW_KEYS))
        if unknown:
            raise ValueError("review 不认识的键 %s（可用：%s）" % (unknown, sorted(REVIEW_KEYS)))
        fitting = review.get("fitting_views")
        if not isinstance(fitting, (list, tuple)) or not fitting:
            raise ValueError("review.fitting_views 必须是非空 list（声明哪些主视图参与了拟合）")
        fitting_names = []
        for i, name in enumerate(fitting):
            if not isinstance(name, str) or name not in names:
                raise ValueError("review.fitting_views[%d] 不是本报告的主视图：%r" % (i, name))
            if name in fitting_names:
                raise ValueError("review.fitting_views 重复：%r" % name)
            fitting_names.append(name)
        declared_raw = review.get("declared_check_views")
        declared = None
        if declared_raw is not None:
            if not isinstance(declared_raw, (list, tuple)) or not declared_raw:
                raise ValueError("review.declared_check_views 必须是非空 list")
            declared = []
            for i, name in enumerate(declared_raw):
                if not isinstance(name, str) or not name.strip():
                    raise ValueError("review.declared_check_views[%d] 必须是非空字符串" % i)
                if name in declared:
                    raise ValueError("review.declared_check_views 重复：%r" % name)
                declared.append(name)
        checks = _parse_check_views(review.get("check_views"), ref_wh, names)
        if declared is None:
            declared = [c["name"] for c in checks]
        review_plan = {"fitting_views": fitting_names, "check_views": checks,
                       "declared_views": declared}
    return {"registration": reg, "before": before_plan, "review": review_plan}


def _brief_metrics(info):
    info = info or {}
    boundary = info.get("boundary") or {}
    return {"iou": info.get("iou"), "dice": info.get("dice"),
            "missing_px": info.get("missing_px"), "extra_px": info.get("extra_px"),
            "missing_frac": info.get("missing_frac"), "extra_frac": info.get("extra_frac"),
            "boundary_mean_px": boundary.get("mean_px") if isinstance(boundary, dict) else boundary}


def _run_iteration(st, plan):
    ref_srgb, ref_alpha, ref_clean = st.get("ref_srgb"), st.get("ref_alpha"), st.get("ref_clean")
    ref_box_d = st.get("ref_box")
    ref_box = ref_box_d["box"] if ref_box_d else None
    run_dir, qc, img, opts = st.get("run_dir"), st.get("qc"), st.get("img"), st.get("opts") or {}
    view_list, view_results = st.get("view_list") or [], st.get("view_results") or []
    label_s = st.get("label_s")
    warnings = st.setdefault("warnings", [])
    by_name = {v["name"]: v for v in view_results}
    rows, statuses = [], []
    for view in view_list:
        name = view["name"]
        after = by_name.get(name) or {}
        before_path = plan["paths"][name]
        before_detail, _ov = _process_view(
            ref_srgb, ref_alpha, ref_clean, ref_box, {"name": "before_" + name, "path": before_path},
            run_dir, "%s_before_%s" % (label_s, name), qc, img, dict(opts))
        after_path = after.get("render") or _norm_path(view["path"])
        before_digest, after_digest = _file_digest(before_path), _file_digest(after_path)
        identical = before_digest == after_digest
        b_canvas = (before_detail.get("alignment") or {}).get("canvas")
        a_canvas = (after.get("alignment") or {}).get("canvas")
        compatible = bool(b_canvas and a_canvas and b_canvas == a_canvas)
        row = _iteration_status(before_detail.get("metrics"), after.get("metrics"),
                                identical=identical, compatible=compatible)
        reasons = list(row.pop("reasons") or [])
        if identical:
            warnings.append("前后版本内容相同（%s）：未发生变化，不能据此声称改进" % name)
        if not compatible:
            reasons.append("前后版本尺寸不兼容：before %s vs after %s" % (b_canvas, a_canvas))
            warnings.append("前后版本尺寸不兼容（%s）：%s vs %s" % (name, b_canvas, a_canvas))
        row.update({
            "view": name, "before": before_path, "after": after_path,
            "before_digest": before_digest, "after_digest": after_digest,
            "before_metrics": _brief_metrics(before_detail.get("metrics")),
            "after_metrics": _brief_metrics(after.get("metrics")),
            "raw_before": _brief_metrics(before_detail.get("raw_metrics")),
            "raw_after": _brief_metrics(after.get("raw_metrics")),
            "reasons": reasons,
        })
        rows.append(row)
        statuses.append(row["status"])
        warnings.append("前后对比（%s）：%s，IoU 变化 %+.4f，误差 %+d px"
                        % (name, row["status"], row["iou_delta"], row["error_px_delta"]))
    counts = {k: statuses.count(k) for k in ("improved", "worse", "unchanged", "mixed", "invalid")}
    if counts["invalid"]:
        overall = "invalid"
    elif statuses and all(s == "improved" for s in statuses):
        overall = "improved"
    elif statuses and all(s == "unchanged" for s in statuses):
        overall = "unchanged"
    elif statuses and all(s == "worse" for s in statuses):
        overall = "worse"
    elif "improved" in statuses and "worse" not in statuses:
        overall = "improved"
    elif "worse" in statuses and "improved" not in statuses:
        overall = "worse"
    else:
        overall = "mixed"
    same_conditions = {"ref": ref_clean, "ref_digest": _file_digest(ref_clean),
                       "ref_box_px": list(ref_box) if ref_box else None,
                       "px_per_mm": st.get("ppm"), "registration": bool(opts.get("registration")),
                       "iou_pass": st.get("iou_p"), "iou_fail": st.get("iou_f"),
                       "max_missing_frac": st.get("mmf"), "max_extra_frac": st.get("mef")}
    return {"enabled": True, "same_conditions": same_conditions, "views": rows,
            "warnings": list(warnings),
            "summary": dict({"status": overall, "views": len(rows)}, **counts),
            "verdict": "degraded" if counts["invalid"] else "pass"}


def _review_entry(st, check, opts, ref_box):
    digest = _file_digest(check["path"])
    entry = {"name": check["name"], "path": check["path"], "digest": digest,
             "digest_short": _digest_short(digest), "coverage": False, "verdict": "fail",
             "reasons": [], "degraded_reasons": [], "incompatible_size": False, "claim": None}
    try:
        box = check["ref_box"] if check["ref_box"] is not None else ref_box
        view_opts = dict(opts)
        view_opts["render_box"] = None
        detail, _ov = _process_view(
            st.get("ref_srgb"), st.get("ref_alpha"), st.get("ref_clean"), box,
            {"name": check["name"], "path": check["path"]}, st.get("run_dir"),
            "%s_check_%s" % (st.get("label_s"), check["name"]), st.get("qc"), st.get("img"), view_opts)
    except Exception as e:
        entry["error"] = "%s: %s" % (type(e).__name__, str(e)[:200])
        entry["reasons"] = ["复核视图无法评估：%s" % entry["error"]]
        return entry, None
    align = detail.get("alignment") or {}
    incompatible = align.get("render_crop") != align.get("ref_crop")
    entry.update({"verdict": detail.get("verdict"), "coverage": True, "pixel_digest": detail.get("pixel_digest"),
                  "incompatible_size": bool(incompatible or align.get("resized_ref_mask")),
                  "metrics": _brief_metrics(detail.get("metrics")),
                  "raw_metrics": _brief_metrics(detail.get("raw_metrics")),
                  "registration": detail.get("registration"),
                  "worst_segments": (detail.get("localization") or {}).get("segments") or [],
                  "defects_total": detail.get("defects_total"),
                  "reasons": list(detail.get("reasons") or []),
                  "degraded_reasons": list(detail.get("degraded_reasons") or [])})
    if incompatible:
        entry["verdict"] = "degraded"
        entry["reasons"] = []
        entry["degraded_reasons"] = ["复核视图与参考画布尺寸不兼容（%s vs %s）：不缩放掩盖偏差，无法同条件判定"
                                     % (align.get("render_crop"), align.get("ref_crop"))]
    return entry, detail


def _review_payload(st, plan, fitting, entries, claim_checks, independence, coverage,
                    ref_digest, reasons, degraded, verdict):
    failed = [e["name"] for e in entries if e.get("verdict") == "fail"]
    degraded_views = [e["name"] for e in entries if e.get("verdict") == "degraded"]
    summary = {"check_count": len(entries),
               "passed": [e["name"] for e in entries if e.get("verdict") == "pass"],
               "failed": failed, "degraded": degraded_views,
               "uncovered": coverage["uncovered"], "undeclared": coverage["undeclared"],
               "same_as_fitting": independence["same_as_fitting"],
               "duplicates": len(independence["duplicates"])}
    return {"enabled": True, "kind": "single_agent_holdout_check",
            "single_agent": True, "human_blind_review": False,
            "limitations": list(REVIEW_LIMITATIONS),
            "declared": {"fitting_views": plan["fitting_views"],
                         "check_views": [c["name"] for c in plan["check_views"]],
                         "declared_check_views": plan["declared_views"]},
            "digests": {"ref": ref_digest,
                        "fitting": {f["name"]: f["digest"] for f in fitting},
                        "check": {e["name"]: e["digest"] for e in entries}},
            "independence": independence, "coverage": coverage,
            "claim_checks": claim_checks, "views": entries, "summary": summary,
            "verdict": verdict, "reasons": reasons, "degraded_reasons": degraded}


def _run_review(st, plan):
    opts = st.get("opts") or {}
    ref_box_d = st.get("ref_box")
    ref_box = ref_box_d["box"] if ref_box_d else None
    fitting = [{"name": v["name"], "path": v.get("render"), "pixel_digest": v.get("pixel_digest"),
                "digest": v.get("digest") or _file_digest(v.get("render"))}
               for v in (st.get("view_results") or [])]
    entries, claim_checks = [], []
    reg_cfg = (st.get("ext") or {}).get("registration") or {}
    for check in plan["check_views"]:
        entry, _detail = _review_entry(st, check, opts, ref_box)
        entries.append(entry)
        if check.get("claimed"):
            measured = entry.get("metrics") or {}
            reg = entry.get("registration") or {}
            offset = reg.get("offset_px") if reg.get("enabled") else None
            result = _check_claims(check["claimed"], measured, offset_px=offset,
                                   claim_tol_px=reg_cfg.get("claim_tol_px", 1.0))
            claim_checks.append({"view": check["name"], "ok": bool(result["ok"]),
                                 "rows": result["rows"]})
            entry["claim"] = result
            for row in result["rows"]:
                if not row["ok"]:
                    entry["reasons"].append("声明 %s=%s 与实测 %s=%s 不符（容差 %s）"
                                            % (row["key"], row["claimed"], row["key"],
                                               row["measured"], row["tolerance"]))
            if not result["ok"]:
                entry["verdict"] = "fail"
    ref_digest = _file_digest(st["ref_clean"])
    ref_pixels = _pixel_digest(st["ref_srgb"], st["ref_alpha"])
    independence = _review_independence(fitting, entries, ref_digest, ref_pixels)
    coverage = _review_coverage(plan["declared_views"],
                                [e["name"] for e in entries if e.get("coverage")])
    reasons, degraded = list(independence["reasons"]), []
    if not coverage["complete"]:
        if coverage["uncovered"]:
            reasons.append("复核检查集未覆盖：%s" % ", ".join(coverage["uncovered"]))
        if coverage["undeclared"]:
            reasons.append("复核包含未声明视图：%s" % ", ".join(coverage["undeclared"]))
        if not coverage["declared"]:
            reasons.append("未声明复核检查集")
    for entry in entries:
        name = entry["name"]
        if entry.get("verdict") == "fail":
            for reason in entry.get("reasons") or ["复核视图判定失败"]:
                reasons.append("%s: %s" % (name, reason))
        elif entry.get("verdict") == "degraded":
            for reason in entry.get("degraded_reasons") or ["复核视图证据不足"]:
                degraded.append("%s: %s" % (name, reason))
        if not entry.get("coverage") and entry.get("verdict") != "fail":
            reasons.append("%s: 复核视图未覆盖" % name)
    verdict = "fail" if reasons else ("degraded" if degraded else "pass")
    return _review_payload(st, plan, fitting, entries, claim_checks, independence, coverage,
                           ref_digest, reasons, degraded, verdict)


def _run_extras(st):
    ext = st.get("ext") or {}
    out = {"ok": True, "iteration": None, "review": None}
    try:
        if ext.get("before"):
            out["iteration"] = _run_iteration(st, ext["before"])
        if ext.get("review"):
            out["review"] = _run_review(st, ext["review"])
    except Exception as e:
        return {"ok": False, "error": "before/review 分析失败：%s: %s" % (type(e).__name__, str(e)[:240]),
                "hint": "检查 before/复核图是否可读、尺寸与参考裁切是否匹配"}
    return out


def _view_summary(view_results):
    per = [{"view": v["name"], "info": v.get("metrics") or {}} for v in view_results]
    ious = [float(p["info"].get("iou") or 0.0) for p in per if p["info"]]
    dices = [float(p["info"].get("dice") or 0.0) for p in per if p["info"]]
    bnds = [float((p["info"].get("boundary") or {}).get("mean_px") or 0.0) for p in per if p["info"]]
    return {
        "iou_min": round(min(ious), 4) if ious else None,
        "iou_mean": round(sum(ious) / len(ious), 4) if ious else None,
        "dice_min": round(min(dices), 4) if dices else None,
        "missing_px_total": int(sum(int(p["info"].get("missing_px") or 0) for p in per)),
        "extra_px_total": int(sum(int(p["info"].get("extra_px") or 0) for p in per)),
        "boundary_mean_px_max": round(max(bnds), 3) if bnds else None,
        "views": [{"view": p["view"], "iou": p["info"].get("iou"), "dice": p["info"].get("dice"),
                   "missing_px": p["info"].get("missing_px"), "extra_px": p["info"].get("extra_px"),
                   "missing_frac": p["info"].get("missing_frac"),
                   "extra_frac": p["info"].get("extra_frac"),
                   "boundary_mean_px": (p["info"].get("boundary") or {}).get("mean_px")} for p in per],
    }


def _raw_summary(view_results):
    per = [{"view": v["name"], "info": v.get("raw_metrics") or v.get("metrics") or {}}
           for v in view_results]
    ious = [float(p["info"].get("iou") or 0.0) for p in per if p["info"]]
    dices = [float(p["info"].get("dice") or 0.0) for p in per if p["info"]]
    bnds = [float((p["info"].get("boundary") or {}).get("mean_px") or 0.0) for p in per if p["info"]]
    return {
        "iou_min": round(min(ious), 4) if ious else None,
        "iou_mean": round(sum(ious) / len(ious), 4) if ious else None,
        "dice_min": round(min(dices), 4) if dices else None,
        "missing_px_total": int(sum(int(p["info"].get("missing_px") or 0) for p in per)),
        "extra_px_total": int(sum(int(p["info"].get("extra_px") or 0) for p in per)),
        "boundary_mean_px_max": round(max(bnds), 3) if bnds else None,
        "views": [{"view": p["view"], "iou": p["info"].get("iou"),
                   "missing_px": p["info"].get("missing_px"),
                   "extra_px": p["info"].get("extra_px")} for p in per],
    }


def _registration_summary(view_results):
    rows, enabled = [], False
    for view in view_results:
        reg = view.get("registration") or {}
        if not reg.get("enabled"):
            continue
        enabled = True
        rows.append({"view": view["name"], "applied": bool(reg.get("applied")),
                     "offset_px": reg.get("offset_px"), "correction_px": reg.get("correction_px"),
                     "measured_offset_px": reg.get("measured_offset_px"),
                     "bound_hit": bool(reg.get("bound_hit")),
                     "iou_raw": reg.get("iou_raw"), "iou_registered": reg.get("iou_registered"),
                     "improvement": reg.get("improvement"), "max_shift_px": reg.get("max_shift_px"),
                     "claim_ok": reg.get("claim_ok"), "claim_mismatch": bool(reg.get("claim_mismatch"))})
    return {"enabled": enabled, "transform": "translation_only",
            "allow_perspective": False, "allow_scale": False, "allow_rotation": False,
            "views": rows, "applied_views": [r["view"] for r in rows if r["applied"]],
            "any_bound_hit": any(r["bound_hit"] for r in rows),
            "claim_mismatch_views": [r["view"] for r in rows if r["claim_mismatch"]]}


def _collect_worst_segments(view_results, limit=3):
    rows = []
    for view in view_results:
        for seg in (view.get("localization") or {}).get("segments") or []:
            rows.append(dict(seg))
    rows.sort(key=lambda s: (-int(s.get("error_px") or 0), -int(s.get("missing_px") or 0),
                             str(s.get("view")), s.get("cell") or []))
    return rows[:max(0, int(limit))]


def _next_steps(extras, worst_segments, reg_summary):
    bits = []
    for row in reg_summary.get("views") or []:
        if row["applied"]:
            text = "%s 实测偏移 %s px（有界平移已修正 %s px）" % (
                row["view"], row["offset_px"], row["correction_px"])
            if row["bound_hit"]:
                text += "；修正已到搜索上界，剩余偏差不能靠配准掩盖"
            bits.append(text)
        elif row["bound_hit"]:
            bits.append("%s 偏移超过搜索上界（有界配准不放大位移）" % row["view"])
    if worst_segments:
        top = worst_segments[0]
        bits.append("最差区段 %s cell=%s bbox=%s 误差 %d px（缺失 %d/多出 %d）：下一步先修该区段"
                    % (top.get("view"), top.get("cell"), top.get("bbox_px"),
                       int(top.get("error_px") or 0), int(top.get("missing_px") or 0),
                       int(top.get("extra_px") or 0)))
    iteration = extras.get("iteration")
    if iteration:
        row = (iteration.get("views") or [{}])[0]
        delta = row.get("delta") or {}
        bits.append("前后对比：%s（IoU %s，误差 %s px，缺失 %s px）"
                    % (iteration["summary"]["status"], delta.get("iou"), delta.get("error_px"),
                       delta.get("missing_px")))
        if iteration["summary"]["status"] == "invalid":
            bits.append("下一步：用同尺寸/同裁切的前后图重测，不兼容尺寸不能判改进")
    review = extras.get("review")
    if review:
        dup = [d["names"][0] for d in review["independence"]["duplicates"]]
        bits.append("独立视图复核：%s（检查 %d 个，未覆盖 %s，同图/重复 %s）"
                    % (review["verdict"], review["summary"]["check_count"],
                       review["coverage"]["uncovered"],
                       review["independence"]["same_as_fitting"] + dup))
        if review["verdict"] != "pass":
            bits.append("下一步：补足未参与拟合且内容独立的检查视图并核对实测，不能用同一拟合图放行；"
                        "单 Agent 复核不替代真人盲审")
    return "；".join(bits)


def _final_verdict(view_results, extras):
    vs = [v["verdict"] for v in view_results]
    review = extras.get("review")
    if review is not None:
        vs.append(review["verdict"])
    iteration = extras.get("iteration")
    if iteration is not None and (iteration.get("summary") or {}).get("status") == "invalid":
        vs.append("degraded")
    if "fail" in vs:
        return "fail"
    if "degraded" in vs:
        return "degraded"
    return "pass"


def _images_payload(view_results, crops):
    first = view_results[0] if view_results else {}
    return {"overlay": (first.get("images") or {}).get("overlay"),
            "sheet": (first.get("images") or {}).get("sheet"),
            "crops": crops,
            "per_view": [{"view": v["name"],
                          "overlay": (v.get("images") or {}).get("overlay"),
                          "sheet": (v.get("images") or {}).get("sheet"),
                          "crosscheck_overlay": (v.get("crosscheck") or {}).get("overlay"),
                          "crosscheck_sheet": (v.get("crosscheck") or {}).get("sheet"),
                          "crosscheck_image": (v.get("crosscheck") or {}).get("out")}
                         for v in view_results]}


def _collect_reasons(view_results, extras):
    reasons, degraded = [], []
    for view in view_results:
        for reason in view.get("reasons") or []:
            reasons.append("%s: %s" % (view["name"], reason))
        for reason in view.get("degraded_reasons") or []:
            degraded.append("%s: %s" % (view["name"], reason))
    review = extras.get("review")
    if review is not None:
        reasons.extend("review: %s" % reason for reason in review.get("reasons") or [])
        degraded.extend("review: %s" % reason for reason in review.get("degraded_reasons") or [])
    iteration = extras.get("iteration")
    if iteration is not None:
        for row in iteration.get("views") or []:
            if row.get("status") == "invalid":
                for reason in row.get("reasons") or []:
                    degraded.append("iteration: %s" % reason)
    return reasons, degraded


def _final_fix(verdict, view_results, top, all_targets, opts, extras, worst, reg_summary):
    base = _fix_hint(verdict, view_results, top, all_targets, opts)
    extra = _next_steps(extras, worst, reg_summary)
    return ("%s；%s" % (base, extra))[:1200] if extra else base


# ────────────────────────────── op: report ──────────────────────────────
def _visualreport_report_p1(st):
    iou_fail, iou_pass, label, max_defects, max_extra_frac = (
        st["iou_fail"], st["iou_pass"], st["label"], st["max_defects"], st["max_extra_frac"])
    max_missing_frac, out_dir, px_per_mm, ref, ref_box_px = (
        st["max_missing_frac"], st["out_dir"], st["px_per_mm"], st["ref"], st["ref_box_px"])
    render, save_images, targets, views = st["render"], st["save_images"], st["targets"], st["views"]
    i, iou_f, iou_p, label_s, names, ppm, ref_clean, ref_srgb, root, rp, unknown, v, view_list, vp = (st.get("i"), st.get("iou_f"), st.get("iou_p"), st.get("label_s"), st.get("names"), st.get("ppm"), st.get("ref_clean"), st.get("ref_srgb"), st.get("root"), st.get("rp"), st.get("unknown"), st.get("v"), st.get("view_list"), st.get("vp"))
    try:
        t_start = time.perf_counter()
        try:
            if not isinstance(ref, str) or not ref.strip():
                raise ValueError("ref 必填（参考图路径）")
            ref_clean = _norm_path(ref.strip())
            if not os.path.isfile(ref_clean):
                raise ValueError("参考图不存在：%s" % ref_clean)
            if render is not None and views is not None:
                raise ValueError("render 与 views 二选一，不能同时给")
            view_list = []
            if views is not None:
                if not isinstance(views, (list, tuple)) or not views:
                    raise ValueError("views 必须是非空 list：[{name,path}]")
                if len(views) > MAX_VIEWS:
                    raise ValueError("views 最多 %d 个（收到 %d）" % (MAX_VIEWS, len(views)))
                for i, v in enumerate(views):
                    if not isinstance(v, dict):
                        raise ValueError("views[%d] 必须是 dict（{name,path}）" % i)
                    unknown = sorted(set(str(k) for k in v.keys()) - set(["name", "path"]))
                    if unknown:
                        raise ValueError("views[%d] 不认识的键 %s（可用：name,path）" % (i, unknown))
                    vp = v.get("path")
                    if not isinstance(vp, str) or not vp.strip():
                        raise ValueError("views[%d].path 必填" % i)
                    vp = _norm_path(vp.strip())
                    if not os.path.isfile(vp):
                        raise ValueError("views[%d] 的图不存在：%s" % (i, vp))
                    view_list.append({"name": _safe_token(v.get("name") or ("v%d" % i), "views[%d].name" % i, 40),
                                      "path": vp})
                names = [v["name"] for v in view_list]
                if len(set(names)) != len(names):
                    raise ValueError("views 的 name 不能重复：%s" % names)
            else:
                if not isinstance(render, str) or not render.strip():
                    raise ValueError("render 必填（渲染图路径），或给 views=[{name,path}]")
                rp = _norm_path(render.strip())
                if not os.path.isfile(rp):
                    raise ValueError("渲染图不存在：%s" % rp)
                view_list.append({"name": "render", "path": rp})
            ppm = None
            if px_per_mm is not None:
                ppm = _num(px_per_mm, "px_per_mm", gt=0.0)
                if ppm > 10000:
                    raise ValueError("px_per_mm 大得不合理（%g）" % ppm)
            target_rows = _parse_targets(targets)
            label_s = _safe_token(label or "qc", "label")
            md = int(_num(max_defects, "max_defects", default=DEFAULT_MAX_DEFECTS, minv=0.0, maxv=10.0))
            iou_p = _num(iou_pass, "iou_pass", default=0.95, gt=0.0, maxv=1.0)
            iou_f = _num(iou_fail, "iou_fail", default=0.85, gt=0.0, maxv=1.0)
            if iou_f > iou_p:
                raise ValueError("iou_fail（%.2f）不能大于 iou_pass（%.2f）" % (iou_f, iou_p))
            mmf = _num(max_missing_frac, "max_missing_frac", default=0.02, minv=0.0, maxv=1.0)
            mef = _num(max_extra_frac, "max_extra_frac", default=0.02, minv=0.0, maxv=1.0)
            save_img = _bool(save_images, "save_images", True)
            root = _root_outdir(out_dir)
        except ValueError as e:
            return _err(e, hint="report 参数见 K.api('render.visualreport')['help']()；ref/render 必须是存在的图片路径",
                        op="report")
        except Exception as e:
            return _err("%s: %s" % (type(e).__name__, str(e)), hint="参数校验失败（未读/写任何产物）", op="report")

        run_dir = os.path.join(root, "visualreport_%s_%s" % (label_s, _stamp()))
        try:
            os.makedirs(run_dir, exist_ok=True)
        except Exception as e:
            return _err("产物目录建不出来：%s（%s）" % (run_dir, str(e)[:120]), op="report")

        qc = _KIT.api_optional("render.qc")
        img = _KIT.api_optional("render.imgtools")
        method = {"mask": "qc.mask_auto" if qc is not None else "numpy.otsu",
                  "metrics": "qc.metrics" if qc is not None else "numpy",
                  "crosscheck": "qc.compare" if qc is not None else ("imgtools.diff" if img is not None else None),
                  "qc_available": qc is not None, "imgtools_available": img is not None}
        warnings = []
        try:
            ref_srgb, ref_alpha = _load_rgb_alpha(ref_clean)
        except Exception as e:
            return _err("参考图读不了：%s: %s" % (type(e).__name__, str(e)[:200]),
                        hint="换 PNG/JPEG；GIF 先用 qc 的 gif_to_png；WSL 路径会自动转 Windows", op="report")
        H, W = int(ref_srgb.shape[0]), int(ref_srgb.shape[1])
        try:
            ref_box = _parse_box(ref_box_px, "ref_box_px", W, H) if ref_box_px is not None else None
        except ValueError as e:
            return _err(e, hint="ref_box_px 用 [x0,y0,x1,y1]（像素）", op="report")
        try:
            ext = _parse_extras(ref_clean, (W, H), view_list, st.get("registration"), st.get("before"), st.get("review"))
        except ValueError as e:
            return _err(e, hint="registration/before/review 参数见 help；配准只允许有界平移", op="report")
    finally:
        st.update((k, v) for k, v in locals().items() if k != "st")

def _visualreport_report_p2(st):
    img, iou_f, iou_p, label_s, md = (
        st.get("img"), st.get("iou_f"), st.get("iou_p"), st.get("label_s"), st.get("md"))
    mef, mmf, ppm, qc, ref_alpha = (
        st.get("mef"), st.get("mmf"), st.get("ppm"), st.get("qc"), st.get("ref_alpha"))
    ref_box, ref_clean, ref_srgb, render_box_px, run_dir = (
        st.get("ref_box"), st.get("ref_clean"), st.get("ref_srgb"), st["render_box_px"], st.get("run_dir"))
    save_img, target_rows, view_list, warnings = (
        st.get("save_img"), st.get("target_rows"), st.get("view_list"), st.get("warnings"))
    d, detail, i, overlay, rb, rec, row, rs, t, tag, v, view = (st.get("d"), st.get("detail"), st.get("i"), st.get("overlay"), st.get("rb"), st.get("rec"), st.get("row"), st.get("rs"), st.get("t"), st.get("tag"), st.get("v"), st.get("view"))
    try:
        if ref_box is None:
            warnings.append("未给 ref_box_px：整图对齐（构图/取景差异会直接算进指标；同机位 QC 建议给视图裁切）")
        if ref_box and ref_box.get("clipped"):
            warnings.append("ref_box_px 超出参考图范围，已裁到图内：%s" % ref_box["box"])
        opts = {"px_per_mm": ppm, "targets": target_rows, "iou_pass": iou_p, "iou_fail": iou_f,
                "max_missing_frac": mmf, "max_extra_frac": mef,
                "registration": (st.get("ext") or {}).get("registration"), "render_box": None}
        view_results = []
        overlays = {}
        for view in view_list:
            tag = "%s_%s" % (label_s, view["name"])
            try:
                if render_box_px is not None:
                    rs, _ra = _load_rgb_alpha(view["path"])
                    rb = _parse_box(render_box_px, "render_box_px", int(rs.shape[1]), int(rs.shape[0]))
                    if rb.get("clipped"):
                        warnings.append("render_box_px 超出视图 %r 范围，已裁到图内：%s" % (view["name"], rb["box"]))
                    opts["render_box"] = rb["box"]
                else:
                    opts["render_box"] = None
                detail, overlay = _process_view(ref_srgb, ref_alpha, ref_clean,
                                                ref_box["box"] if ref_box else None,
                                                view, run_dir, tag, qc, img, opts)
                overlays[view["name"]] = overlay
                view_results.append(detail)
            except Exception as e:
                return _err("视图 %r 分析失败：%s: %s" % (view["name"], type(e).__name__, str(e)[:240]),
                            hint="确认图片可读、掩膜不是全空（照片参考图先抠背景）；坏输入不会静默当通过",
                            op="report", view=view["name"], run_dir=run_dir)
        if not save_img:
            for v in view_results:
                v["images"] = {k: None for k in v.get("images", {})}
        vs = [v["verdict"] for v in view_results]
        if "fail" in vs:
            verdict = "fail"
        elif "degraded" in vs:
            verdict = "degraded"
        else:
            verdict = "pass"
        all_defects = []
        for v in view_results:
            for d in v.get("defects") or []:
                all_defects.append(d)
        all_defects.sort(key=lambda d: (-float(d.get("area_frac") or 0.0), -int(d.get("area_px") or 0)))
        top = all_defects[:max(0, md)]
        crops = []
        if save_img:
            for i, d in enumerate(top[:3]):
                try:
                    rec = _write_defect_crop(overlays[d["view"]], d, run_dir, i)
                    d["crop"] = rec["path"]
                    crops.append(rec)
                except Exception as e:
                    warnings.append("缺陷 crop 写盘失败（#%d）：%s" % (i, str(e)[:120]))
        for d in top:
            d.setdefault("crop", None)
        for d in top:
            d["center_px"] = list(d.get("centroid_px") or [])
            if ppm:
                d["center_mm"] = [round(d["centroid_px"][0] / ppm, 3), round(d["centroid_px"][1] / ppm, 3)]
                d["size_mm"] = [round((d["bbox_px"][2] - d["bbox_px"][0] + 1) / ppm, 3),
                                round((d["bbox_px"][3] - d["bbox_px"][1] + 1) / ppm, 3)]
                d["area_mm2"] = round(d["area_px"] / (ppm * ppm), 3)
            else:
                d["center_mm"] = None
                d["size_mm"] = None
                d["area_mm2"] = None
        for v in view_results:
            v["defects_total"] = len(v.get("defects") or [])
            v["defects"] = (v.get("defects") or [])[:max(0, md)]
        all_targets = []
        for v in view_results:
            for t in v.get("targets") or []:
                row = dict(t)
                row["view"] = v["name"]
                all_targets.append(row)
        per = [{"view": v["name"], "info": v.get("metrics") or {}} for v in view_results]
        ious = [float(p["info"].get("iou") or 0.0) for p in per if p["info"]]
        dices = [float(p["info"].get("dice") or 0.0) for p in per if p["info"]]
        bnds = [float((p["info"].get("boundary") or {}).get("mean_px") or 0.0) for p in per if p["info"]]
    finally:
        st.update((k, v) for k, v in locals().items() if k != "st")

def _visualreport_report_p3(st):
    all_targets, crops, iou_f, iou_p = (
        st.get("all_targets"), st.get("crops"), st.get("iou_f"), st.get("iou_p"))
    label_s, md, mef, method, mmf, opts, ppm = (
        st.get("label_s"), st.get("md"), st.get("mef"), st.get("method"), st.get("mmf"),
        st.get("opts"), st.get("ppm"))
    ref_box, ref_clean, render_box_px, run_dir, t_start = (
        st.get("ref_box"), st.get("ref_clean"), st["render_box_px"], st.get("run_dir"), st.get("t_start"))
    top, view_list, view_results, warnings, ext = (
        st.get("top"), st.get("view_list"), st.get("view_results"), st.get("warnings"), st.get("ext") or {})
    r, v = (st.get("r"), st.get("v"))
    try:
        extras = _run_extras(st)
        if not extras.get("ok", True):
            return _err(extras.get("error"), hint=extras.get("hint"), op="report", run_dir=run_dir)
        verdict = _final_verdict(view_results, extras)
        summary = _view_summary(view_results)
        raw_summary = _raw_summary(view_results)
        reg_summary = _registration_summary(view_results)
        worst = _collect_worst_segments(view_results)
        fix = _final_fix(verdict, view_results, top, all_targets, opts, extras, worst, reg_summary)
        images = _images_payload(view_results, crops)
        reasons, degraded_reasons = _collect_reasons(view_results, extras)
        out = {
            "verdict": verdict,
            "ok": True,
            "version": VISUALREPORT_VERSION,
            "op": "report",
            "label": label_s,
            "summary": _summary_text(verdict, summary, top, all_targets),
            "reasons": reasons,
            "degraded_reasons": degraded_reasons,
            "metrics": summary,
            "raw_metrics": raw_summary,
            "registration": reg_summary,
            "worst_segments": worst,
            "iteration": extras.get("iteration"),
            "review": extras.get("review"),
            "top_defects": top,
            "fix_hint": fix,
            "images": images,
            "views": view_results,
            "targets": all_targets,
            "method": method,
            "warnings": warnings,
            "run_dir": run_dir,
            "ref": ref_clean,
            "render": [v["path"] for v in view_list],
            "params": {"px_per_mm": ppm, "ref_box_px": (ref_box["box"] if ref_box else None),
                       "render_box_px": (list(render_box_px) if isinstance(render_box_px, (list, tuple))
                                         else render_box_px),
                       "max_defects": md, "iou_pass": iou_p, "iou_fail": iou_f,
                       "max_missing_frac": mmf, "max_extra_frac": mef,
                       "registration": ext.get("registration"),
                       "before": sorted(list(((ext.get("before") or {}).get("paths") or {}).values())),
                       "review": [c["name"] for c in ((ext.get("review") or {}).get("check_views") or [])]},
            "ms": int(round((time.perf_counter() - t_start) * 1000.0)),
        }
        return out
    finally:
        st.update((k, v) for k, v in locals().items() if k != "st")

def visualreport_report(ref=None, render=None, views=None, px_per_mm=None, targets=None, out_dir=None,
                        max_defects=DEFAULT_MAX_DEFECTS, ref_box_px=None, render_box_px=None,
                        label=None, iou_pass=0.95, iou_fail=0.85,
                        max_missing_frac=0.02, max_extra_frac=0.02, save_images=True,
                        registration=None, before=None, review=None):
    st = dict(locals())
    for _fn_ in (_visualreport_report_p1, _visualreport_report_p2, _visualreport_report_p3):
        _r = _fn_(st)
        if _r is not None:
            return _r


def _summary_text(verdict, summary, top, targets):
    bits = ["verdict=%s" % verdict]
    if summary.get("iou_min") is not None:
        bits.append("IoU min %.4f / mean %.4f" % (summary["iou_min"], summary.get("iou_mean") or 0.0))
    if summary.get("missing_px_total"):
        bits.append("缺 %d px" % summary["missing_px_total"])
    if summary.get("extra_px_total"):
        bits.append("多 %d px" % summary["extra_px_total"])
    if top:
        bits.append("top_defect %s %.1f%%" % (top[0]["kind"], float(top[0]["area_frac"]) * 100.0))
    if targets:
        npass = sum(1 for t in targets if t.get("status") == "pass")
        bits.append("targets %d/%d 过" % (npass, len(targets)))
    return "；".join(bits)


# ────────────────────────────── op: selftest / help ──────────────────────────────
def _mk_test_png(arr_rgb, path):
    return _save_png_rgba(_rgba_from_rgb(arr_rgb), path)


def _self_image_base(n=128, square=72, at=28, notch=0):
    img = np.ones((n, n, 3), dtype=np.float32)
    x0, y0 = at, at
    x1, y1 = at + square, at + square
    img[y0:y1, x0:x1, :] = 0.18
    if notch:
        img[y0:y0 + notch, x1 - notch:x1, :] = 1.0
    return img


def visualreport_selftest():
    t0 = time.perf_counter()
    ev = {}
    run_root = _root_outdir(None)
    d = os.path.join(run_root, "visualreport_selftest")
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:
        import tempfile
        d = tempfile.mkdtemp(prefix="dsh_visualreport_selftest_")
    try:
        base = _self_image_base()
        same_png = os.path.join(d, "same.png")
        notch_png = os.path.join(d, "notch.png")
        _mk_test_png(base, same_png)
        _mk_test_png(_self_image_base(notch=22), notch_png)
        r_same = visualreport_report(ref=same_png, render=same_png, out_dir=d, label="selftest_same")
        r_bad = visualreport_report(ref=same_png, render=notch_png, out_dir=d, label="selftest_notch")
        ev["same"] = {"ok": r_same.get("ok"), "verdict": r_same.get("verdict"),
                      "iou": (r_same.get("metrics") or {}).get("iou_min"),
                      "defects": len(r_same.get("top_defects") or []),
                      "warnings": len(r_same.get("warnings") or []),
                      "error": r_same.get("error")}
        first_bad = (r_bad.get("views") or [{}])[0]
        ev["notch"] = {"ok": r_bad.get("ok"), "verdict": r_bad.get("verdict"),
                       "iou": (r_bad.get("metrics") or {}).get("iou_min"),
                       "missing_px": (first_bad.get("metrics") or {}).get("missing_px"),
                       "defects": len(r_bad.get("top_defects") or []),
                       "crops": len((r_bad.get("images") or {}).get("crops") or []),
                       "error": r_bad.get("error")}
        ev["same_pass"] = (ev["same"]["ok"] is True and ev["same"]["verdict"] == "pass"
                           and ev["same"]["defects"] == 0)
        ev["notch_fail"] = (ev["notch"]["ok"] is True and ev["notch"]["verdict"] == "fail"
                            and ev["notch"]["defects"] > 0 and (ev["notch"]["missing_px"] or 0) > 0)
        bad = []
        bad.append(("ref_missing", visualreport_report(ref=os.path.join(d, "nope.png"), render=same_png)))
        bad.append(("no_render", visualreport_report(ref=same_png)))
        bad.append(("both", visualreport_report(ref=same_png, render=same_png,
                                                views=[{"name": "a", "path": same_png}])))
        bad.append(("max_defects", visualreport_report(ref=same_png, render=same_png, max_defects=-1)))
        bad.append(("bad_ppm", visualreport_report(ref=same_png, render=same_png, px_per_mm=0)))
        bad.append(("bad_target", visualreport_report(ref=same_png, render=same_png,
                                                      targets=[{"key": "weight", "expect_mm": 1, "tol_mm": 1}])))
        bad.append(("bad_box", visualreport_report(ref=same_png, render=same_png,
                                                   ref_box_px=[10, 10, 5, 5])))
        ev["bad_params"] = [{"case": k, "ok": bool(v.get("ok")), "error": str(v.get("error"))[:100]}
                            for k, v in bad]
        ev["bad_params_ok"] = all(not x["ok"] for x in ev["bad_params"])
        ok = bool(ev["same_pass"] and ev["notch_fail"] and ev["bad_params_ok"])
        return {"ok": ok, "evidence": ev, "ms": int(round((time.perf_counter() - t0) * 1000.0))}
    except Exception as e:
        return {"ok": False, "evidence": ev, "error": "%s: %s" % (type(e).__name__, str(e)[:260])}


def visualreport_help():
    return {
        "module": "visualreport.py", "version": VISUALREPORT_VERSION,
        "what": "同机位 QC 视觉报告：verdict-first（pass/fail/degraded）+ IoU/Dice/缺多面积/边界差 + "
                "最大缺陷 bbox/面积/位置 mm + 缺陷 crop + overlay/sheet + fix_hint",
        "ops": {"report": {"doc": "出报告（不建/不改几何）",
                           "args": ["ref", "render | views", "px_per_mm", "targets", "out_dir",
                                    "max_defects", "ref_box_px", "render_box_px", "label",
                                    "iou_pass", "iou_fail", "max_missing_frac", "max_extra_frac",
                                    "save_images", "registration", "before", "review"]},
                "selftest": {"doc": "合成两张已知差异图（同图应 pass / 缺角应 fail）+ 坏参数拒绝"},
                "help": {"doc": "本说明"}},
        "report_schema": {
            "ref": "参考图（PNG/JPEG/WebP）",
            "render": "渲染图路径（与 views 二选一）",
            "views": "[{name,path}] 多视图（最多 8 个）",
            "ref_box_px": "[x0,y0,x1,y1]：参考大图里的视图裁切（给了就按 bbox 归一）",
            "render_box_px": "渲染图的裁切（可选）",
            "px_per_mm": "渲染图每毫米像素数（给了才有 mm 口径 / 才能判 targets）",
            "targets": "[{key:width|height|diag|area, expect_mm, tol_mm}]",
            "max_defects": "返回/定位的缺陷数（默认 3；crop 最多 3 张）",
            "iou_pass": "0.95（默认）",
            "iou_fail": "0.85（默认）",
            "max_missing_frac": "0.02（默认，缺面积占比上限）",
            "max_extra_frac": "0.02（默认，多面积占比上限）",
            "save_images": "true（默认）：写 overlay/sheet/crop",
            "registration": "可选 bool|{enabled,max_shift_px(1..48),min_gain,claimed_offset_px,claim_tol_px}："
                            "只做有界整数平移配准，禁止透视/缩放/旋转/任意形变",
            "before": "可选 前版图片路径或 {view:path}（多视图须全覆盖）：同参考/同裁切/同参数做前后对比",
            "review": "可选 {fitting_views, check_views:[{name,path,ref_box_px?,claimed?}], "
                      "declared_check_views?}：单 Agent 保留视角复核，摘要/重复/未覆盖/退化/尺寸不兼容失败关闭"},
        "verdict_rules": ["fail：IoU < iou_fail 或缺/多面积占比 > 上限或 targets 超标",
                          "degraded：掩膜空/尺寸不一致被缩放/targets 缺 px_per_mm/IoU 落在阈值之间"
                          "（degraded ≠ 通过）",
                          "pass：IoU >= iou_pass 且缺多面积在阈值内且 targets 全过"],
        "outputs": ["verdict / ok / summary / reasons",
                    "metrics{iou_min,iou_mean,dice_min,missing_px_total,extra_px_total,"
                    "boundary_mean_px_max,views[]}",
                    "top_defects[{kind,view,bbox_px,area_px,area_frac,center_px,center_mm,area_mm2,crop}]",
                    "images{overlay,sheet,crops[],per_view[]}",
                    "fix_hint / views[]（每视图 metrics/crosscheck/defects/verdict/reasons）/ warnings"],
        "protocol": ["先跑 qc_render_views 出同机位图（ref_path 可顺带算 IoU），再 visualreport_report 出 verdict 报告；",
                     "verdict 不是 pass 就不许当通过：degraded 要补证据（给 px_per_mm/裁切框/透明背景渲染图）；",
                     "把 fix_hint 与 top_defects 的 crop 一起给模型，它才知道「改哪里、改多少」；",
                     "同机位才是前提：换机位/分辨率/裁切/引擎后的分数不可跨版本比较；",
                     "可选 registration 返回原始与配准后指标、实测偏移与最差区段；before 做同条件前后对比；review 核对保留视角摘要/覆盖/实测数字。"],
        "limits": ["只做轮廓/几何客观比对；材质/颜色/审美不在本模块",
                   "照片类参考图需先抠背景（掩膜启发式分不出复杂背景）",
                   "px_per_mm 缺失时位置/面积为像素口径（mm 字段 null）",
                   "qc 未注入时 IoU/Dice/边界用 numpy 兜底（boundary 为膨胀近似）",
                   "单 Agent 复核不是第二评审，不替代真人盲审；内容摘要只证明文件内容不同，不能证明拟合时未看该视角",
                   "配准仅允许有界平移，不做透视/缩放/旋转/任意形变；退化掩膜、同图/重复复核、未覆盖检查集与不兼容尺寸不会干净通过"],
        "kernel": "共享内核 kit v%s" % _KIT.version,
    }


# 注册（一行）：K.api("render.visualreport")["report"] / K.api("render.visualreport")("report", {...})
api = _KIT.api  # 2.6 declaration factory
API = api({"version": VISUALREPORT_VERSION,
           "ops": {"report": visualreport_report, "selftest": visualreport_selftest,
                   "help": visualreport_help}})
