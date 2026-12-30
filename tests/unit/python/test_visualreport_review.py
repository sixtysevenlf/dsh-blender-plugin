# -*- coding: utf-8 -*-
"""1.54 visual review: bounded registration, localization, iteration and holdout review."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]


def _mod(name):
    import importlib

    return importlib.import_module("dsh_blender_runtime.render.visualreport." + name)


def _square_mask(n=140, at=30, size=70):
    mask = np.zeros((n, n), dtype=bool)
    mask[at:at + size, at:at + size] = True
    return mask


def _shifted_mask(dx=14, dy=0):
    mask = np.zeros((140, 140), dtype=bool)
    mask[30 + dy:100 + dy, 30 + dx:100 + dx] = True
    return mask


def _notch_mask(notch=20):
    mask = _square_mask().copy()
    mask[100 - notch:100, 100 - notch:100] = False
    return mask


def _rgb(mask, value=0.15):
    rgb = np.ones((mask.shape[0], mask.shape[1], 3), dtype=np.float32)
    rgb[mask] = value
    alpha = np.ones(mask.shape, dtype=np.float32)
    return rgb, alpha


def _case(tmp_path, specs):
    images, paths = {}, {}
    for name, (mask, content, value) in specs.items():
        path = tmp_path / (name + ".png")
        path.write_bytes(content.encode("utf-8"))
        images[os.path.normcase(os.path.abspath(str(path)))] = _rgb(mask, value)
        paths[name] = str(path)
    return paths, images


def _patch_loader(monkeypatch, images):
    api = _mod("api")
    process = _mod("process")
    common = _mod("common")

    def fake_load(path):
        key = os.path.normcase(os.path.abspath(str(path)))
        if key not in images:
            raise ValueError("unknown test image: %s" % path)
        return images[key]

    rec = lambda path: {"path": str(path), "bytes": 0, "md5": "test"}
    monkeypatch.setattr(api, "_load_rgb_alpha", fake_load)
    monkeypatch.setattr(process, "_load_rgb_alpha", fake_load)
    monkeypatch.setattr(process, "_save_png_rgba", lambda arr, path: rec(path))
    monkeypatch.setattr(api, "_save_png_rgba", lambda arr, path: rec(path))
    monkeypatch.setattr(
        api,
        "_write_defect_crop",
        lambda overlay, defect, run_dir, index: {
            "path": str(Path(run_dir) / ("crop_%d.png" % index)),
            "bytes": 0,
            "md5": "test",
            "view": defect.get("view"),
            "kind": defect.get("kind"),
        },
    )
    kernel = sys.modules.get("dsh_rt_kernel")
    if kernel is not None:
        monkeypatch.setattr(kernel, "api_optional", lambda addr: None, raising=False)
    for mod in (api, process, common):
        holder = getattr(mod, "_KIT", None)
        if holder is not None:
            monkeypatch.setattr(holder, "api_optional", lambda addr: None, raising=False)
    return api


def _report(args):
    from dsh_blender_runtime.kernel.dispatch import dispatch

    return dispatch("render.visualreport", "report", args)


# ── pure review helpers ────────────────────────────────────────────────────

def test_bounded_translation_recovers_offset_without_deformation(booted_runtime):
    review = _mod("review")
    rm = _square_mask()
    rn = _shifted_mask(14, 0)
    info = review._measure_translation(rm, rn, max_shift_px=16)
    assert info["transform"] == "translation_only"
    assert info["correction_px"] == [-14, 0]
    assert info["offset_px"] == [14, 0]
    assert info["applied"] is True and info["bound_hit"] is False
    assert info["iou_raw"] < 0.70 and info["iou_registered"] > 0.999
    assert not any(k in info for k in ("matrix", "homography", "scale", "rotation"))

    bounded = review._measure_translation(rm, _shifted_mask(20, 0), max_shift_px=8)
    assert bounded["bound_hit"] is True
    assert bounded["correction_px"] == [-8, 0]
    assert bounded["applied"] is True
    assert bounded["iou_registered"] < 0.90
    assert bounded["iou_registered"] > bounded["iou_raw"]


def test_measure_translation_does_not_clip_edge_foreground_into_pass(booted_runtime):
    review = _mod("review")
    ref = np.zeros((150, 180), dtype=bool)
    ref[30:112, 40:135] = True
    render = np.zeros((150, 180), dtype=bool)
    render[32:114, 40:135] = True
    render[0:2, 0:20] = True
    raw_iou = np.logical_and(ref, render).sum() / float(np.logical_or(ref, render).sum())
    assert raw_iou < 0.95

    info = review._measure_translation(ref, render, max_shift_px=4)
    cx, cy = (int(v) for v in info["correction_px"])
    ys, xs = np.nonzero(render)
    out_x, out_y = xs + cx, ys + cy
    clipped = int(np.count_nonzero(
        (out_x < 0) | (out_x >= render.shape[1])
        | (out_y < 0) | (out_y >= render.shape[0])
    ))
    if clipped > 0:
        assert not (info["applied"] and float(info["iou_registered"]) >= 0.999), (
            "correction %s clips %d foreground px yet reports perfect IoU %s"
            % (info["correction_px"], clipped, info["iou_registered"])
        )
    if info["applied"] and clipped > 0:
        assert float(info["iou_registered"]) < 0.95, (
            "correction %s clips %d foreground px yet reports pass-level IoU %s"
            % (info["correction_px"], clipped, info["iou_registered"])
        )


def test_registration_options_are_closed_and_bounded(booted_runtime):
    review = _mod("review")
    assert review._parse_registration(None) is None
    assert review._parse_registration(False) is None
    default = review._parse_registration(True)
    assert default["enabled"] is True and default["max_shift_px"] == 8
    cfg = review._parse_registration(
        {"enabled": True, "max_shift_px": 16, "claimed_offset_px": [12, -4]}
    )
    assert cfg["max_shift_px"] == 16
    assert cfg["claimed_offset_px"] == [12.0, -4.0]
    for bad in (
        {"perspective": True},
        {"homography": [1, 0, 0, 0, 1, 0, 0, 0, 1]},
        {"scale": 1.2},
        {"rotation_deg": 5},
        {"affine": [1, 0, 0, 1]},
        {"max_shift_px": 49},
        {"max_shift_px": -1},
        {"claimed_offset_px": [1]},
        {"min_gain": 2},
    ):
        with pytest.raises(ValueError):
            review._parse_registration(bad)


def test_worst_segments_localizes_missing_and_extra_regions(booted_runtime):
    review = _mod("review")
    rm = _square_mask()
    rn = rm.copy()
    rn[80:100, 80:100] = False
    loc = review._worst_segments(rm, rn, grid=4, top_n=3)
    assert loc["grid"] == [4, 4]
    worst = loc["segments"][0]
    assert worst["rank"] == 1 and worst["cell"] == [2, 2]
    assert worst["missing_px"] == 400 and worst["extra_px"] == 0
    assert worst["error_px"] == 400
    assert worst["bbox_px"] == [70, 70, 104, 104]

    rn2 = rm.copy()
    rn2[5:21, 5:21] = True
    loc2 = review._worst_segments(rm, rn2, grid=4, top_n=3)
    top = loc2["segments"][0]
    assert top["cell"] == [0, 0] and top["extra_px"] == 256 and top["missing_px"] == 0
    assert loc2["worst_row_band"]["band"] == 0 and loc2["worst_row_band"]["error_px"] == 256
    assert loc2["worst_col_band"]["band"] == 0 and loc2["worst_col_band"]["error_px"] == 256
    assert review._worst_segments(rm, rm)["segments"] == []


def test_claims_are_checked_against_measured_values(booted_runtime):
    review = _mod("review")
    measured = {"iou": 0.9, "missing_px": 40, "extra_px": 5}
    good = review._check_claims(
        {"iou": 0.905, "missing_px": 41, "extra_px": 5},
        measured,
        offset_px=[8, 0],
        claim_tol_px=1.0,
    )
    assert good["ok"] is True and all(row["ok"] for row in good["rows"])
    bad = review._check_claims(
        {"iou": 0.99, "missing_px": 0, "offset_px": [0, 0]},
        measured,
        offset_px=[8, 0],
        claim_tol_px=1.0,
    )
    assert bad["ok"] is False
    rows = {row["key"]: row for row in bad["rows"]}
    assert rows["iou"]["ok"] is False and rows["iou"]["measured"] == pytest.approx(0.9)
    assert rows["missing_px"]["ok"] is False and rows["offset_px"]["ok"] is False
    assert review._check_claims({"offset_px": [1, 1]}, measured, offset_px=None)["ok"] is False
    with pytest.raises(ValueError):
        review._check_claims({"score": 1.0}, measured)


def test_review_independence_uses_digests_and_flags_duplicates(booted_runtime):
    review = _mod("review")
    fitting = [{"name": "front", "path": "a/fit.png", "digest": "d_fit"}]
    distinct = review._review_independence(
        fitting, [{"name": "side", "path": "a/side.png", "digest": "d_side"}], "d_ref"
    )
    assert distinct["distinct"] is True and distinct["codes"] == []

    same = review._review_independence(
        fitting, [{"name": "side", "path": "a/copy.png", "digest": "d_fit"}], "d_ref"
    )
    assert same["distinct"] is False and same["same_as_fitting"] == ["side"]
    assert "same_content_as_fitting" in same["codes"]

    same_path = review._review_independence(
        fitting, [{"name": "side", "path": "a/fit.png", "digest": "d_other"}], "d_ref"
    )
    assert "same_path_as_fitting" in same_path["codes"]

    dup = review._review_independence(
        fitting,
        [
            {"name": "a", "path": "p/a.png", "digest": "d_x"},
            {"name": "b", "path": "p/b.png", "digest": "d_x"},
        ],
        "d_ref",
    )
    assert dup["distinct"] is False and len(dup["duplicates"]) == 1
    assert dup["duplicates"][0]["names"] == ["a", "b"]
    assert "duplicate_check_content" in dup["codes"]

    ref = review._review_independence(
        fitting, [{"name": "side", "path": "a/side.png", "digest": "d_ref"}], "d_ref"
    )
    assert ref["same_as_ref"] == ["side"] and "same_content_as_reference" in ref["codes"]


def test_review_coverage_fails_closed(booted_runtime):
    review = _mod("review")
    full = review._review_coverage(["side", "back"], ["side", "back"])
    assert full["complete"] is True and full["uncovered"] == []
    missing = review._review_coverage(["side", "back"], ["side"])
    assert missing["complete"] is False and missing["uncovered"] == ["back"]
    extra = review._review_coverage(["side"], ["side", "other"])
    assert extra["complete"] is False and extra["undeclared"] == ["other"]
    assert review._review_coverage([], ["side"])["complete"] is False
    assert review._review_coverage([], [])["complete"] is False


def test_iteration_status_measures_delta(booted_runtime):
    review = _mod("review")
    before = {"iou": 0.8, "missing_px": 100, "extra_px": 20}
    after = {"iou": 0.95, "missing_px": 10, "extra_px": 5}
    row = review._iteration_status(before, after, identical=False, compatible=True)
    assert row["status"] == "improved" and row["compatible_size"] is True
    assert row["delta"]["iou"] == pytest.approx(0.15)
    assert row["delta"]["error_px"] == -105 and row["delta"]["missing_px"] == -90
    assert review._iteration_status(before, before, identical=True)["status"] == "unchanged"
    assert review._iteration_status(after, before)["status"] == "worse"
    invalid = review._iteration_status(before, after, compatible=False)
    assert invalid["status"] == "invalid" and invalid["compatible_size"] is False


# ── report wiring ──────────────────────────────────────────────────────────

def test_legacy_report_contract_remains_usable(booted_runtime, monkeypatch, tmp_path):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "shifted": (_shifted_mask(14, 0), "shift-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    same = _report(
        {"ref": paths["ref"], "render": paths["ref"], "out_dir": str(tmp_path), "label": "same"}
    )
    assert same["ok"] is True and same["verdict"] == "pass"
    assert list(same.keys())[0] == "verdict"
    assert same["registration"]["enabled"] is False
    assert same["review"] is None and same["iteration"] is None
    assert same["metrics"]["iou_min"] == pytest.approx(1.0)
    shifted = _report(
        {"ref": paths["ref"], "render": paths["shifted"], "out_dir": str(tmp_path), "label": "shift"}
    )
    assert shifted["ok"] is True and shifted["verdict"] == "fail" and shifted["reasons"]
    json.dumps(same, allow_nan=False)
    json.dumps(shifted, allow_nan=False)
    help_out = _report  # keep dispatch import local
    from dsh_blender_runtime.kernel.dispatch import dispatch

    help_info = dispatch("render.visualreport", "help", {})
    assert help_info["version"] == 1
    assert set(help_info["ops"]) == {"report", "selftest", "help"}


def test_report_registration_recovers_offset_and_keeps_raw_metrics(
    booted_runtime, monkeypatch, tmp_path
):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "shifted": (_shifted_mask(14, 0), "shift-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    plain = _report(
        {"ref": paths["ref"], "render": paths["shifted"], "out_dir": str(tmp_path), "label": "plain"}
    )
    assert plain["verdict"] == "fail"
    assert plain["registration"]["enabled"] is False
    assert plain["raw_metrics"]["iou_min"] == pytest.approx(plain["metrics"]["iou_min"])

    out = _report(
        {
            "ref": paths["ref"],
            "render": paths["shifted"],
            "out_dir": str(tmp_path),
            "label": "registered",
            "registration": {"enabled": True, "max_shift_px": 16},
        }
    )
    assert out["ok"] is True and out["verdict"] == "pass"
    assert out["raw_metrics"]["iou_min"] < 0.70
    assert out["metrics"]["iou_min"] > 0.99
    reg = out["registration"]
    assert reg["enabled"] is True and reg["transform"] == "translation_only"
    assert reg["allow_perspective"] is False
    assert reg["allow_scale"] is False and reg["allow_rotation"] is False
    row = reg["views"][0]
    assert row["view"] == "render" and row["applied"] is True
    assert row["offset_px"] == [14, 0] and row["correction_px"] == [-14, 0]
    assert row["bound_hit"] is False
    assert row["iou_raw"] < 0.70 and row["iou_registered"] > 0.99
    view = out["views"][0]
    assert view["raw_metrics"]["iou"] < 0.70 and view["metrics"]["iou"] > 0.99
    assert view["registration"]["offset_px"] == [14, 0]
    assert ("偏移" in out["fix_hint"]) or ("配准" in out["fix_hint"])
    json.dumps(out, allow_nan=False)


def test_report_localizes_worst_segment_and_next_step(booted_runtime, monkeypatch, tmp_path):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "notch": (_notch_mask(20), "notch-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    out = _report(
        {"ref": paths["ref"], "render": paths["notch"], "out_dir": str(tmp_path), "label": "notch"}
    )
    assert out["ok"] is True and out["verdict"] == "fail"
    worst = out["worst_segments"][0]
    assert worst["view"] == "render" and worst["cell"] == [2, 2]
    assert worst["missing_px"] == 400 and worst["extra_px"] == 0
    assert worst["bbox_px"] == [70, 70, 104, 104]
    loc = out["views"][0]["localization"]
    assert loc["grid"] == [4, 4]
    assert loc["segments"][0]["error_px"] == 400
    assert "最差区段" in out["fix_hint"] and "下一步" in out["fix_hint"]


def test_registration_claim_must_match_measured_offset(booted_runtime, monkeypatch, tmp_path):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "shifted": (_shifted_mask(8, 0), "shift-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    good = _report(
        {
            "ref": paths["ref"],
            "render": paths["shifted"],
            "out_dir": str(tmp_path),
            "label": "claim_ok",
            "registration": {"enabled": True, "max_shift_px": 8, "claimed_offset_px": [8, 0]},
        }
    )
    assert good["verdict"] == "pass"
    assert good["registration"]["views"][0]["claim_ok"] is True
    assert good["registration"]["views"][0]["claim_mismatch"] is False

    bad = _report(
        {
            "ref": paths["ref"],
            "render": paths["shifted"],
            "out_dir": str(tmp_path),
            "label": "claim_bad",
            "registration": {"enabled": True, "max_shift_px": 8, "claimed_offset_px": [0, 0]},
        }
    )
    assert bad["verdict"] == "degraded"
    row = bad["registration"]["views"][0]
    assert row["offset_px"] == [8, 0] and row["claim_ok"] is False
    assert row["claim_mismatch"] is True
    assert any("claimed_offset_px" in reason for reason in bad["degraded_reasons"])


@pytest.mark.parametrize(
    "registration",
    [
        {"perspective": True},
        {"homography": [1, 0, 0, 0, 1, 0, 0, 0, 1]},
        {"scale": 1.1},
        {"rotation_deg": 5},
        {"max_shift_px": 49},
        "affine",
    ],
)
def test_registration_rejects_perspective_and_deformation(
    booted_runtime, monkeypatch, tmp_path, registration
):
    paths, images = _case(tmp_path, {"ref": (_square_mask(), "ref-content", 0.15)})
    _patch_loader(monkeypatch, images)
    out = _report(
        {
            "ref": paths["ref"],
            "render": paths["ref"],
            "out_dir": str(tmp_path),
            "label": "badreg",
            "registration": registration,
        }
    )
    assert out["ok"] is False and out.get("error")


def test_iteration_before_after_same_condition(booted_runtime, monkeypatch, tmp_path):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "before": (_notch_mask(20), "before-content", 0.15),
            "after": (_square_mask(), "after-content", 0.15),
            "small": (_square_mask(n=100, at=20, size=50), "small-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    out = _report(
        {
            "ref": paths["ref"],
            "render": paths["after"],
            "before": paths["before"],
            "out_dir": str(tmp_path),
            "label": "iter",
        }
    )
    assert out["ok"] is True and out["verdict"] == "pass"
    it = out["iteration"]
    assert it["enabled"] is True and it["summary"]["status"] == "improved"
    row = it["views"][0]
    assert row["view"] == "render" and row["identical"] is False
    assert row["compatible_size"] is True and row["status"] == "improved"
    assert row["delta"]["iou"] > 0.05 and row["delta"]["missing_px"] == -400
    assert row["delta"]["error_px"] == -400
    assert row["before_digest"] != row["after_digest"]
    assert row["before_metrics"]["missing_px"] == 400 and row["after_metrics"]["missing_px"] == 0
    assert any("前后" in w or "改进" in w for w in (it.get("warnings") or []))

    same = _report(
        {
            "ref": paths["ref"],
            "render": paths["after"],
            "before": paths["after"],
            "out_dir": str(tmp_path),
            "label": "same_iter",
        }
    )
    assert same["iteration"]["views"][0]["identical"] is True
    assert same["iteration"]["views"][0]["status"] == "unchanged"
    assert same["iteration"]["summary"]["status"] == "unchanged"
    assert any("相同" in w for w in same["warnings"])

    wrong = _report(
        {
            "ref": paths["ref"],
            "render": paths["after"],
            "before": paths["small"],
            "out_dir": str(tmp_path),
            "label": "bad_iter",
        }
    )
    assert wrong["ok"] is True and wrong["verdict"] == "degraded"
    bad_row = wrong["iteration"]["views"][0]
    assert bad_row["compatible_size"] is False and bad_row["status"] == "invalid"
    assert wrong["iteration"]["summary"]["status"] == "invalid"
    assert any("尺寸" in reason for reason in wrong["degraded_reasons"])

    missing = _report(
        {
            "ref": paths["ref"],
            "render": paths["after"],
            "before": str(tmp_path / "nope.png"),
            "out_dir": str(tmp_path),
            "label": "missing_iter",
        }
    )
    assert missing["ok"] is False and missing.get("error")


def test_review_holdout_view_passes_with_distinct_digests(booted_runtime, monkeypatch, tmp_path):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "fit": (_square_mask(), "fit-content", 0.15),
            "heldout": (_square_mask(), "heldout-content", 0.12),
        },
    )
    _patch_loader(monkeypatch, images)
    out = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "review_ok",
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": paths["heldout"]}],
            },
        }
    )
    assert out["ok"] is True and out["verdict"] == "pass"
    rv = out["review"]
    assert rv["enabled"] is True and rv["verdict"] == "pass"
    assert rv["kind"] == "single_agent_holdout_check"
    assert rv["single_agent"] is True and rv["human_blind_review"] is False
    assert any("盲审" in text for text in rv["limitations"])
    assert rv["independence"]["distinct"] is True
    assert rv["coverage"]["complete"] is True
    assert rv["digests"]["ref"] != rv["digests"]["fitting"]["render"]
    assert rv["digests"]["check"]["side"] != rv["digests"]["fitting"]["render"]
    assert rv["views"][0]["name"] == "side"
    assert rv["views"][0]["verdict"] == "pass"
    assert rv["views"][0]["metrics"]["iou"] > 0.99
    assert rv["views"][0]["coverage"] is True
    assert rv["claim_checks"] == []
    assert "复核" in out["fix_hint"]


def test_review_same_image_or_copy_or_reference_fails_closed(
    booted_runtime, monkeypatch, tmp_path
):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "fit": (_square_mask(), "fit-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    copy = tmp_path / "copy.png"
    copy.write_bytes((tmp_path / "fit.png").read_bytes())
    images[os.path.normcase(os.path.abspath(str(copy)))] = _rgb(_square_mask())

    same_path = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "fake_same_path",
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": paths["fit"]}],
            },
        }
    )
    assert same_path["ok"] is True and same_path["verdict"] == "fail"
    rv = same_path["review"]
    assert rv["verdict"] == "fail"
    assert rv["independence"]["distinct"] is False
    assert rv["independence"]["same_as_fitting"] == ["side"]
    assert "same_content_as_fitting" in rv["independence"]["codes"]
    assert "same_path_as_fitting" in rv["independence"]["codes"]

    copied = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "fake_copy",
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": str(copy)}],
            },
        }
    )
    assert copied["verdict"] == "fail"
    assert "same_content_as_fitting" in copied["review"]["independence"]["codes"]

    as_ref = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "fake_ref",
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": paths["ref"]}],
            },
        }
    )
    assert as_ref["verdict"] == "fail"
    assert as_ref["review"]["independence"]["same_as_ref"] == ["side"]
    assert "same_content_as_reference" in as_ref["review"]["independence"]["codes"]


def test_review_rejects_same_pixels_in_different_files_even_with_exact_claims(
    booted_runtime, monkeypatch, tmp_path
):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-same-pixels", 0.15),
            "fit": (_square_mask(), "fit-same-pixels", 0.15),
            "held": (_square_mask(), "held-same-pixels", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    out = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "same_pixels_exact_claim",
            "review": {
                "fitting_views": ["render"],
                "check_views": [
                    {
                        "name": "side",
                        "path": paths["held"],
                        "claimed": {"iou": 1.0, "missing_px": 0},
                    }
                ],
            },
        }
    )
    assert out["ok"] is True and out["verdict"] == "fail"
    review = out["review"]
    assert review["verdict"] == "fail"
    independence = review["independence"]
    assert independence["distinct"] is False
    assert independence["same_as_fitting"] == ["side"]
    assert independence["same_as_ref"] == ["side"]
    assert "same_content_as_fitting" in independence["codes"]
    assert "same_content_as_reference" in independence["codes"]
    assert review["claim_checks"][0]["ok"] is True
    assert review["views"][0]["metrics"]["iou"] > 0.99
    assert any("摘要相同" in reason for reason in review["reasons"])


def test_review_duplicate_and_uncovered_check_views_fail_closed(
    booted_runtime, monkeypatch, tmp_path
):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "fit": (_square_mask(), "fit-content", 0.15),
            "held": (_square_mask(), "held-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    dup_a = tmp_path / "dup_a.png"
    dup_b = tmp_path / "dup_b.png"
    dup_a.write_bytes(b"duplicate-content")
    dup_b.write_bytes(b"duplicate-content")
    for p in (dup_a, dup_b):
        images[os.path.normcase(os.path.abspath(str(p)))] = _rgb(_square_mask())
    dup = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "dup_review",
            "review": {
                "fitting_views": ["render"],
                "check_views": [
                    {"name": "side_a", "path": str(dup_a)},
                    {"name": "side_b", "path": str(dup_b)},
                ],
            },
        }
    )
    assert dup["verdict"] == "fail"
    independence = dup["review"]["independence"]
    assert independence["distinct"] is False
    assert "duplicate_check_content" in independence["codes"]
    assert independence["duplicates"][0]["names"] == ["side_a", "side_b"]

    uncovered = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "uncovered",
            "review": {
                "fitting_views": ["render"],
                "declared_check_views": ["side", "back"],
                "check_views": [{"name": "side", "path": paths["held"]}],
            },
        }
    )
    assert uncovered["ok"] is True and uncovered["verdict"] == "fail"
    coverage = uncovered["review"]["coverage"]
    assert coverage["complete"] is False and coverage["uncovered"] == ["back"]
    assert uncovered["review"]["verdict"] == "fail"

    undeclared = _report(
        {
            "ref": paths["ref"],
            "render": paths["fit"],
            "out_dir": str(tmp_path),
            "label": "undeclared",
            "review": {
                "fitting_views": ["render"],
                "declared_check_views": ["side"],
                "check_views": [
                    {"name": "side", "path": paths["held"]},
                    {"name": "extra", "path": paths["held"]},
                ],
            },
        }
    )
    assert undeclared["verdict"] == "fail"
    assert undeclared["review"]["coverage"]["undeclared"] == ["extra"]


def test_review_rejects_bad_structure_and_missing_check_image(
    booted_runtime, monkeypatch, tmp_path
):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "fit": (_square_mask(), "fit-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    base = {"ref": paths["ref"], "render": paths["fit"], "out_dir": str(tmp_path), "label": "rv"}
    empty = _report({**base, "review": {"fitting_views": ["render"], "check_views": []}})
    assert empty["ok"] is False and "检查集" in empty["error"]
    unknown_fit = _report(
        {
            **base,
            "review": {
                "fitting_views": ["nope"],
                "check_views": [{"name": "side", "path": paths["fit"]}],
            },
        }
    )
    assert unknown_fit["ok"] is False
    missing_file = _report(
        {
            **base,
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": str(tmp_path / "nope.png")}],
            },
        }
    )
    assert missing_file["ok"] is False and "复核图" in missing_file["error"]
    extra_key = _report(
        {
            **base,
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": paths["fit"], "perspective": True}],
            },
        }
    )
    assert extra_key["ok"] is False


def test_review_degrades_on_degenerate_or_incompatible_or_claimed_checks(
    booted_runtime, monkeypatch, tmp_path
):
    paths, images = _case(
        tmp_path,
        {
            "ref": (_square_mask(), "ref-content", 0.15),
            "fit": (_square_mask(), "fit-content", 0.15),
            "held": (_square_mask(), "held-content", 0.12),
            "blank": (np.zeros((140, 140), dtype=bool), "blank-content", 1.0),
            "small": (_square_mask(n=100, at=20, size=50), "small-content", 0.15),
            "notch": (_notch_mask(20), "notch-content", 0.15),
        },
    )
    _patch_loader(monkeypatch, images)
    base = {"ref": paths["ref"], "render": paths["fit"], "out_dir": str(tmp_path), "label": "rv"}

    blank = _report(
        {
            **base,
            "label": "blank_review",
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": paths["blank"]}],
            },
        }
    )
    assert blank["ok"] is True and blank["verdict"] == "degraded"
    assert blank["review"]["verdict"] == "degraded"
    assert blank["review"]["views"][0]["verdict"] == "degraded"

    small = _report(
        {
            **base,
            "label": "small_review",
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": paths["small"]}],
            },
        }
    )
    assert small["ok"] is True and small["verdict"] == "degraded"
    row = small["review"]["views"][0]
    assert row["incompatible_size"] is True and row["degraded_reasons"]
    assert small["review"]["verdict"] == "degraded"

    failing = _report(
        {
            **base,
            "label": "failing_review",
            "review": {
                "fitting_views": ["render"],
                "check_views": [{"name": "side", "path": paths["notch"]}],
            },
        }
    )
    assert failing["verdict"] == "fail"
    assert failing["review"]["views"][0]["verdict"] == "fail"

    wrong_claim = _report(
        {
            **base,
            "label": "claim_review",
            "review": {
                "fitting_views": ["render"],
                "check_views": [
                    {"name": "side", "path": paths["held"], "claimed": {"iou": 0.5, "missing_px": 0}}
                ],
            },
        }
    )
    assert wrong_claim["verdict"] == "fail"
    assert wrong_claim["review"]["verdict"] == "fail"
    assert wrong_claim["review"]["claim_checks"][0]["ok"] is False
    rows = {r["key"]: r for r in wrong_claim["review"]["claim_checks"][0]["rows"]}
    assert rows["iou"]["ok"] is False and rows["iou"]["measured"] > 0.99
    assert any("声明" in reason or "claim" in reason for reason in wrong_claim["review"]["reasons"])

    right_claim = _report(
        {
            **base,
            "label": "claim_ok_review",
            "review": {
                "fitting_views": ["render"],
                "check_views": [
                    {"name": "side", "path": paths["held"], "claimed": {"iou": 1.0, "missing_px": 0}}
                ],
            },
        }
    )
    assert right_claim["verdict"] == "pass"
    assert right_claim["review"]["verdict"] == "pass"
    assert right_claim["review"]["claim_checks"][0]["ok"] is True
