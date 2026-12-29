# -*- coding: utf-8 -*-
"""Real Blender 4.2.23 factory fixture for 1.54 visual review.

Uses independently generated ordinary geometric test patterns only. Exercises the
public K.api("render.visualreport") report with bounded reference registration,
residual localization, same-condition before/after iteration and single-agent
holdout-view review through real PNG files saved and loaded by Blender.
"""

import importlib
import json
import os
import shutil
import struct
import sys
import tempfile
import time
import zlib
from pathlib import Path

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender" / "python"))

H, W = 150, 180
CHECKS, FAILS, NUM = [], [], {}
SEQ = [0]


def check(name, cond, detail=""):
    ok = bool(cond)
    CHECKS.append(name)
    if not ok:
        FAILS.append({"name": name, "detail": str(detail)[:500]})
    print(("[OK]   " if ok else "[FAIL] ") + name + ((" — " + str(detail)[:260]) if detail else ""))
    return ok


def save_png(arr_rgb, path):
    h, w = int(arr_rgb.shape[0]), int(arr_rgb.shape[1])
    SEQ[0] += 1
    img = bpy.data.images.new("VRREV_%d" % SEQ[0], width=w, height=h, alpha=True)
    try:
        buf = np.ones((h, w, 4), dtype=np.float32)
        buf[:, :, :3] = np.clip(arr_rgb[::-1], 0.0, 1.0)
        img.pixels.foreach_set(buf.ravel())
        img.filepath_raw = path
        img.file_format = "PNG"
        img.save()
    finally:
        try:
            bpy.data.images.remove(img)
        except Exception:
            pass
    if not os.path.isfile(path):
        raise RuntimeError("fixture PNG was not saved: %s" % path)
    return path


def png_with_text_chunk(src, dst, key="Review", value="pixel-identical-copy"):
    data = Path(src).read_bytes()
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("not a PNG file: %s" % src)
    pos = 8
    if data[pos + 4:pos + 8] != b"IHDR":
        raise ValueError("PNG missing IHDR: %s" % src)
    length = struct.unpack(">I", data[pos:pos + 4])[0]
    insert_at = pos + 12 + length
    payload = key.encode("latin-1") + b"\x00" + value.encode("latin-1")
    chunk = (struct.pack(">I", len(payload)) + b"tEXt" + payload
             + struct.pack(">I", zlib.crc32(b"tEXt" + payload) & 0xFFFFFFFF))
    Path(dst).write_bytes(data[:insert_at] + chunk + data[insert_at:])
    return dst


def load_pixels(path):
    img = bpy.data.images.load(path, check_existing=False)
    try:
        w, h, channels = int(img.size[0]), int(img.size[1]), int(img.channels)
        buf = np.empty(w * h * channels, dtype=np.float32)
        img.pixels.foreach_get(buf)
        return buf.copy()
    finally:
        try:
            bpy.data.images.remove(img)
        except Exception:
            pass


def front_panel(notch=0, dx=0, dy=0):
    a = np.ones((H, W, 3), dtype=np.float32)
    x0, y0, x1, y1 = 40, 30, 135, 112
    a[y0 + dy:y1 + dy, x0 + dx:x1 + dx] = 0.18
    a[y0 + dy + 24:y0 + dy + 42, x0 + dx + 30:x0 + dx + 48] = 1.0
    if notch:
        a[y1 + dy - notch:y1 + dy, x1 + dx - notch:x1 + dx] = 1.0
    return a


def edge_extra_panel():
    a = front_panel(dy=2)
    a[0:2, 0:20] = 0.18
    return a


def side_panel():
    a = np.ones((H, W, 3), dtype=np.float32)
    a[28:122, 55:125] = 0.18
    a[60:90, 75:105] = 1.0
    return a


def small_panel():
    a = np.ones((75, 90, 3), dtype=np.float32)
    a[15:60, 20:70] = 0.18
    return a


def blank_panel(shade=1.0):
    return np.full((H, W, 3), shade, dtype=np.float32)


def main():
    t0 = time.perf_counter()
    work = tempfile.mkdtemp(prefix="visual_review_")
    offline_bootstrap = importlib.import_module("dsh_blender_runtime.kernel.offline_bootstrap")
    offline_bootstrap.boot([])
    K = sys.modules["dsh_rt_kernel"]
    api = K.api("render.visualreport")
    check("api registered", api is not None and callable(api))

    ref = save_png(np.concatenate([front_panel(), side_panel()], axis=1),
                   os.path.join(work, "ref.png"))
    front = save_png(front_panel(), os.path.join(work, "front.png"))
    shifted = save_png(front_panel(dx=12, dy=-4), os.path.join(work, "shifted.png"))
    shifted30 = save_png(front_panel(dx=30, dy=0), os.path.join(work, "shifted30.png"))
    notch = save_png(front_panel(notch=25), os.path.join(work, "notch.png"))
    side = save_png(side_panel(), os.path.join(work, "side.png"))
    small = save_png(small_panel(), os.path.join(work, "small.png"))
    blank = save_png(blank_panel(), os.path.join(work, "blank.png"))
    edge = save_png(edge_extra_panel(), os.path.join(work, "edge_extra.png"))
    fit_meta = os.path.join(work, "fit_meta.png")
    png_with_text_chunk(front, fit_meta)
    dup_a = os.path.join(work, "dup_a.png")
    dup_b = os.path.join(work, "dup_b.png")
    shutil.copyfile(side, dup_a)
    shutil.copyfile(side, dup_b)

    left_box = [0, 0, 180, 150]
    right_box = [180, 0, 360, 150]
    base = {"ref": ref, "out_dir": work, "ref_box_px": left_box}

    # A. legacy interface remains usable
    h = api("help", {})
    check("help version=1 and ops unchanged",
          h.get("version") == 1 and set(h.get("ops") or {}) == {"report", "selftest", "help"},
          sorted((h.get("ops") or {}).keys()))
    plain_ok = api("report", {**base, "render": front, "label": "legacy_ok"})
    plain_bad = api("report", {**base, "render": shifted, "label": "legacy_bad"})
    check("legacy default report still passes matching and fails shifted",
          plain_ok.get("ok") is True and plain_ok.get("verdict") == "pass"
          and plain_bad.get("ok") is True and plain_bad.get("verdict") == "fail"
          and list(plain_ok.keys())[0] == "verdict",
          {"ok": plain_ok.get("verdict"), "bad": plain_bad.get("verdict")})
    check("default report has registration disabled",
          plain_ok["registration"]["enabled"] is False and plain_ok["review"] is None
          and plain_ok["iteration"] is None)
    try:
        json.dumps(plain_ok, allow_nan=False)
        json.dumps(plain_bad, allow_nan=False)
        check("legacy results are JSON serializable", True)
    except Exception as exc:
        check("legacy results are JSON serializable", False, exc)

    # B. bounded reference registration recovers the measured offset
    reg = api("report", {
        **base, "render": shifted, "label": "registered",
        "registration": {"enabled": True, "max_shift_px": 16, "claimed_offset_px": [12, -4]},
    })
    row = (reg.get("registration") or {}).get("views", [{}])[0]
    view = (reg.get("views") or [{}])[0]
    check("registration pass with raw and registered metrics separated",
          reg.get("ok") is True and reg.get("verdict") == "pass"
          and reg["raw_metrics"]["iou_min"] < 0.85 and reg["metrics"]["iou_min"] > 0.99,
          {"raw": reg.get("raw_metrics", {}).get("iou_min"),
           "registered": reg.get("metrics", {}).get("iou_min")})
    check("measured offset and bounded translation-only correction",
          reg["registration"]["transform"] == "translation_only"
          and reg["registration"]["allow_perspective"] is False
          and reg["registration"]["allow_scale"] is False
          and reg["registration"]["allow_rotation"] is False
          and row.get("offset_px") == [12, -4] and row.get("correction_px") == [-12, 4]
          and row.get("applied") is True and row.get("bound_hit") is False,
          row)
    check("view keeps raw_metrics and registration evidence",
          view.get("raw_metrics", {}).get("iou", 1.0) < 0.85
          and view.get("metrics", {}).get("iou", 0.0) > 0.99
          and view.get("registration", {}).get("offset_px") == [12, -4])
    check("claimed offset matched measurement", row.get("claim_ok") is True)
    NUM["raw_iou"] = round(float(reg["raw_metrics"]["iou_min"]), 4)
    NUM["registered_iou"] = round(float(reg["metrics"]["iou_min"]), 4)
    NUM["measured_offset_px"] = row.get("offset_px")
    NUM["correction_px"] = row.get("correction_px")

    bounded = api("report", {
        **base, "render": shifted30, "label": "bounded",
        "registration": {"enabled": True, "max_shift_px": 10},
    })
    brow = (bounded.get("registration") or {}).get("views", [{}])[0]
    check("registration is bounded: shift 30 with bound 10 clamps at the bound",
          bounded.get("ok") is True and brow.get("bound_hit") is True
          and brow.get("correction_px") == [-10, 0] and brow.get("applied") is True
          and 0.50 < brow.get("iou_registered", 1.0) < 0.85
          and brow.get("iou_raw", 1.0) < brow.get("iou_registered", 0.0)
          and bounded.get("verdict") != "pass",
          {"row": brow, "verdict": bounded.get("verdict")})
    NUM["bounded_shift30"] = {"correction_px": brow.get("correction_px"),
                              "raw_iou": brow.get("iou_raw"),
                              "registered_iou": brow.get("iou_registered"),
                              "bound_hit": brow.get("bound_hit")}

    lie = api("report", {
        **base, "render": shifted, "label": "claim_lie",
        "registration": {"enabled": True, "max_shift_px": 16, "claimed_offset_px": [0, 0]},
    })
    lrow = (lie.get("registration") or {}).get("views", [{}])[0]
    check("claimed offset [0,0] is not trusted; measured [12,-4] degrades",
          lie.get("ok") is True and lie.get("verdict") == "degraded"
          and lrow.get("claim_ok") is False and lrow.get("offset_px") == [12, -4]
          and any("claimed_offset_px" in r for r in (lie.get("degraded_reasons") or [])),
          {"verdict": lie.get("verdict"), "degraded": lie.get("degraded_reasons")})

    cheat_modes = [
        {"perspective": True},
        {"homography": [1, 0, 0, 0, 1, 0, 0, 0, 1]},
        {"scale": 1.2},
        {"rotation_deg": 5},
        {"max_shift_px": 49},
    ]
    cheat_rows = []
    for mode in cheat_modes:
        rr = api("report", {**base, "render": front, "label": "cheat", "registration": mode})
        cheat_rows.append({"mode": sorted(mode.keys()), "ok": rr.get("ok"), "error": rr.get("error")})
    check("perspective/scale/rotation/deformation options are rejected",
          all(row["ok"] is False and row.get("error") for row in cheat_rows), cheat_rows)

    edge_clip = api("report", {
        **base, "render": edge, "label": "edge_clip",
        "registration": {"enabled": True, "max_shift_px": 4},
    })
    clip_row = (edge_clip.get("registration") or {}).get("views", [{}])[0]
    check("registration does not clip extra edge foreground into a clean pass",
          edge_clip.get("ok") is True
          and edge_clip.get("verdict") != "pass"
          and edge_clip.get("raw_metrics", {}).get("iou_min", 1.0) < 0.95
          and not (clip_row.get("applied") is True
                   and float(clip_row.get("iou_registered", 0.0)) >= 0.999),
          {"verdict": edge_clip.get("verdict"),
           "raw": edge_clip.get("raw_metrics"), "registered": edge_clip.get("metrics"),
           "row": clip_row})

    # C. residual localization and worst segment
    n = api("report", {**base, "render": notch, "label": "notch"})
    worst = (n.get("worst_segments") or [{}])[0]
    check("notch fails and worst segment localizes the missing corner",
          n.get("ok") is True and n.get("verdict") == "fail"
          and worst.get("view") == "render" and worst.get("cell") == [2, 2]
          and worst.get("missing_px") == 625 and worst.get("extra_px") == 0
          and worst.get("error_px") == 625
          and worst.get("bbox_px") == [90, 75, 134, 111],
          worst)
    check("localization grid present and fix_hint gives worst segment + next step",
          (n.get("views") or [{}])[0].get("localization", {}).get("grid") == [4, 4]
          and "最差区段" in (n.get("fix_hint") or "") and "下一步" in (n.get("fix_hint") or ""),
          n.get("fix_hint"))
    NUM["worst_segment"] = {"cell": worst.get("cell"), "bbox_px": worst.get("bbox_px"),
                            "missing_px": worst.get("missing_px"), "error_px": worst.get("error_px")}

    # D. same-condition before/after iteration
    it = api("report", {**base, "render": front, "before": notch, "label": "iteration"})
    irow = ((it.get("iteration") or {}).get("views") or [{}])[0]
    check("before/after iteration measures improvement under the same conditions",
          it.get("ok") is True and it.get("verdict") == "pass"
          and it["iteration"]["summary"]["status"] == "improved"
          and irow.get("status") == "improved" and irow.get("identical") is False
          and irow.get("compatible_size") is True
          and irow["before_metrics"]["missing_px"] == 625
          and irow["after_metrics"]["missing_px"] == 0
          and irow["delta"]["missing_px"] == -625
          and irow["delta"]["error_px"] == -625 and irow["delta"]["iou"] > 0.05
          and irow.get("before_digest") != irow.get("after_digest"),
          {"summary": it.get("iteration", {}).get("summary"), "delta": irow.get("delta")})
    NUM["iteration"] = {"status": irow.get("status"), "delta": irow.get("delta"),
                        "before_missing_px": irow.get("before_metrics", {}).get("missing_px"),
                        "after_missing_px": irow.get("after_metrics", {}).get("missing_px")}

    same_it = api("report", {**base, "render": front, "before": front, "label": "same_iter"})
    check("identical before/after is unchanged, not claimed as improvement",
          same_it.get("ok") is True
          and same_it["iteration"]["views"][0]["identical"] is True
          and same_it["iteration"]["views"][0]["status"] == "unchanged"
          and any("相同" in w for w in (same_it.get("warnings") or [])),
          {"identical": same_it["iteration"]["views"][0]["identical"],
           "status": same_it["iteration"]["views"][0]["status"],
           "warnings": same_it.get("warnings")})
    bad_it = api("report", {**base, "render": front, "before": small, "label": "bad_iter"})
    check("incompatible before size degrades and is not a clean pass",
          bad_it.get("ok") is True and bad_it.get("verdict") == "degraded"
          and bad_it["iteration"]["views"][0]["compatible_size"] is False
          and bad_it["iteration"]["summary"]["status"] == "invalid"
          and any("尺寸" in r for r in (bad_it.get("degraded_reasons") or [])),
          bad_it.get("degraded_reasons"))
    miss_it = api("report", {**base, "render": front, "before": os.path.join(work, "nope.png"),
                             "label": "missing_iter"})
    check("missing before image is rejected", miss_it.get("ok") is False and miss_it.get("error"))

    # E. single-agent independent holdout-view review
    good_rev = api("report", {
        **base, "render": front, "label": "review_ok",
        "review": {
            "fitting_views": ["render"],
            "check_views": [{"name": "side", "path": side, "ref_box_px": right_box}],
        },
    })
    rv = good_rev.get("review") or {}
    check("declared holdout view passes with distinct content digests",
          good_rev.get("ok") is True and good_rev.get("verdict") == "pass"
          and rv.get("verdict") == "pass" and rv.get("independence", {}).get("distinct") is True
          and rv.get("coverage", {}).get("complete") is True
          and rv.get("digests", {}).get("check", {}).get("side") not in (
              rv.get("digests", {}).get("fitting", {}).get("render"),
              rv.get("digests", {}).get("ref"))
          and (rv.get("views") or [{}])[0].get("metrics", {}).get("iou", 0.0) > 0.99,
          {"review": rv.get("summary"), "digests": rv.get("digests")})
    check("review is single-agent and explicitly not a human blind review",
          rv.get("single_agent") is True and rv.get("human_blind_review") is False
          and rv.get("kind") == "single_agent_holdout_check"
          and any("盲审" in text for text in (rv.get("limitations") or [])),
          rv.get("limitations"))
    NUM["review_digests_distinct"] = True

    fake_path = api("report", {
        **base, "render": front, "label": "review_same_path",
        "review": {
            "fitting_views": ["render"],
            "check_views": [{"name": "side", "path": front, "ref_box_px": left_box}],
        },
    })
    check("same fitted image as review view fails closed",
          fake_path.get("ok") is True and fake_path.get("verdict") == "fail"
          and fake_path["review"]["verdict"] == "fail"
          and "same_content_as_fitting" in fake_path["review"]["independence"]["codes"]
          and "same_path_as_fitting" in fake_path["review"]["independence"]["codes"],
          fake_path.get("review", {}).get("independence"))
    copy_fit = os.path.join(work, "copy_fit.png")
    shutil.copyfile(front, copy_fit)
    fake_copy = api("report", {
        **base, "render": front, "label": "review_copy",
        "review": {
            "fitting_views": ["render"],
            "check_views": [{"name": "side", "path": copy_fit, "ref_box_px": left_box}],
        },
    })
    check("copied fitted content under a new path fails closed",
          fake_copy.get("verdict") == "fail"
          and "same_content_as_fitting" in fake_copy["review"]["independence"]["codes"])
    fake_ref = api("report", {
        **base, "render": front, "label": "review_ref",
        "review": {
            "fitting_views": ["render"],
            "check_views": [{"name": "side", "path": ref, "ref_box_px": left_box}],
        },
    })
    check("reference image reused as review view fails closed",
          fake_ref.get("verdict") == "fail"
          and fake_ref["review"]["independence"]["same_as_ref"] == ["side"]
          and "same_content_as_reference" in fake_ref["review"]["independence"]["codes"])
    dup = api("report", {
        **base, "render": front, "label": "review_dup",
        "review": {
            "fitting_views": ["render"],
            "check_views": [
                {"name": "side_a", "path": dup_a, "ref_box_px": right_box},
                {"name": "side_b", "path": dup_b, "ref_box_px": right_box},
            ],
        },
    })
    check("duplicate check views fail closed",
          dup.get("verdict") == "fail"
          and "duplicate_check_content" in dup["review"]["independence"]["codes"]
          and dup["review"]["independence"]["duplicates"][0]["names"] == ["side_a", "side_b"],
          dup.get("review", {}).get("independence"))
    uncovered = api("report", {
        **base, "render": front, "label": "review_uncovered",
        "review": {
            "fitting_views": ["render"],
            "declared_check_views": ["side", "back"],
            "check_views": [{"name": "side", "path": side, "ref_box_px": right_box}],
        },
    })
    check("uncovered declared check view fails closed",
          uncovered.get("ok") is True and uncovered.get("verdict") == "fail"
          and uncovered["review"]["coverage"]["complete"] is False
          and uncovered["review"]["coverage"]["uncovered"] == ["back"],
          uncovered.get("review", {}).get("coverage"))

    meta_pixels_ok = (Path(fit_meta).read_bytes() != Path(front).read_bytes()
                      and np.array_equal(load_pixels(front), load_pixels(fit_meta)))
    fake_meta = api("report", {
        **base, "render": front, "label": "review_metadata_copy",
        "review": {
            "fitting_views": ["render"],
            "check_views": [{"name": "side", "path": fit_meta, "ref_box_px": left_box}],
        },
    })
    meta_review = fake_meta.get("review") or {}
    check("pixel-identical metadata-tagged fitting copy cannot pass as holdout",
          meta_pixels_ok
          and fake_meta.get("ok") is True
          and fake_meta.get("verdict") != "pass"
          and meta_review.get("independence", {}).get("distinct") is False,
          {"pixels_identical_bytes_differ": meta_pixels_ok,
           "verdict": fake_meta.get("verdict"),
           "independence": meta_review.get("independence")})

    # F. invalid evidence cannot cleanly pass
    blank_rev = api("report", {
        **base, "render": front, "label": "review_blank",
        "review": {"fitting_views": ["render"], "check_views": [{"name": "side", "path": blank}]},
    })
    check("degenerate mask in check view degrades",
          blank_rev.get("ok") is True and blank_rev.get("verdict") == "degraded"
          and blank_rev["review"]["verdict"] == "degraded"
          and blank_rev["review"]["views"][0]["verdict"] == "degraded",
          blank_rev.get("degraded_reasons"))
    small_rev = api("report", {
        **base, "render": front, "label": "review_small",
        "review": {"fitting_views": ["render"], "check_views": [{"name": "side", "path": small}]},
    })
    check("incompatible check view size degrades and reports it",
          small_rev.get("ok") is True and small_rev.get("verdict") == "degraded"
          and small_rev["review"]["views"][0]["incompatible_size"] is True
          and small_rev["review"]["verdict"] == "degraded",
          {"verdict": small_rev.get("verdict"),
           "row": small_rev.get("review", {}).get("views", [{}])[0].get("degraded_reasons")})
    fail_rev = api("report", {
        **base, "render": front, "label": "review_fail",
        "review": {"fitting_views": ["render"], "check_views": [{"name": "side", "path": notch}]},
    })
    check("failing holdout check fails the review and the report",
          fail_rev.get("verdict") == "fail"
          and fail_rev["review"]["views"][0]["verdict"] == "fail"
          and fail_rev["review"]["verdict"] == "fail")
    lie_claim = api("report", {
        **base, "render": front, "label": "review_claim_lie",
        "review": {"fitting_views": ["render"], "check_views": [
            {"name": "side", "path": side, "ref_box_px": right_box,
             "claimed": {"iou": 0.5, "missing_px": 0}}]},
    })
    check("claimed review numbers are checked against measurement",
          lie_claim.get("verdict") == "fail" and lie_claim["review"]["verdict"] == "fail"
          and lie_claim["review"]["claim_checks"][0]["ok"] is False
          and any("声明" in r or "claim" in r for r in lie_claim["review"]["reasons"]),
          lie_claim.get("review", {}).get("claim_checks"))
    true_claim = api("report", {
        **base, "render": front, "label": "review_claim_ok",
        "review": {"fitting_views": ["render"], "check_views": [
            {"name": "side", "path": side, "ref_box_px": right_box,
             "claimed": {"iou": 1.0, "missing_px": 0}}]},
    })
    check("accurate claimed review numbers pass",
          true_claim.get("verdict") == "pass"
          and true_claim["review"]["claim_checks"][0]["ok"] is True)
    miss_check = api("report", {
        **base, "render": front, "label": "review_missing",
        "review": {"fitting_views": ["render"],
                   "check_views": [{"name": "side", "path": os.path.join(work, "none.png")}]},
    })
    check("missing review image is rejected", miss_check.get("ok") is False and miss_check.get("error"))
    empty_check = api("report", {
        **base, "render": front, "label": "review_empty",
        "review": {"fitting_views": ["render"], "check_views": []},
    })
    check("empty check set is rejected (cannot pass from fitted image alone)",
          empty_check.get("ok") is False and empty_check.get("error"))
    unknown_fit = api("report", {
        **base, "render": front, "label": "review_unknown_fit",
        "review": {"fitting_views": ["nope"],
                   "check_views": [{"name": "side", "path": side, "ref_box_px": right_box}]},
    })
    check("unknown fitting view is rejected", unknown_fit.get("ok") is False)

    elapsed = int(round((time.perf_counter() - t0) * 1000.0))
    summary = {"checks": len(CHECKS), "failed": len(FAILS), "fails": FAILS, "numbers": NUM,
               "work": work, "wall_ms": elapsed}
    print("VISUAL_REVIEW_SUMMARY " + json.dumps(summary, ensure_ascii=False, default=str))
    if FAILS:
        raise AssertionError("visual_review failed: %d/%d checks" % (len(FAILS), len(CHECKS)))
    print("PASS visual_review (%d checks, Blender %s)" % (len(CHECKS), bpy.app.version_string))


if __name__ == "__main__":
    main()
