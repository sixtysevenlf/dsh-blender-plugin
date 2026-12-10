# -*- coding: utf-8 -*-
"""Regression test for falsy iou=0.0 handling in imgtools.img_selftest."""

import importlib
import json
import shutil
from pathlib import Path

import pytest


@pytest.mark.parametrize(
    ("unaligned_iou", "expected_ok"),
    [
        (0.0, True),
        (0.6, True),
        (0.85, False),
        (None, False),
    ],
)
def test_img_selftest_unaligned_iou_explicit_none_check(
    booted_runtime, monkeypatch, unaligned_iou, expected_ok
):
    img_api = importlib.import_module("dsh_blender_runtime.render.imgtools.api")

    def fake_save(_arr, out):
        Path(out).write_bytes(b"")
        return out

    def fake_scan(_path):
        return json.dumps(
            {"bbox": [20, 30, 80, 60], "aspect_wh": 80 / 60.0, "fill_ratio": 1.0, "principal_axis_deg": 0.0}
        )

    def fake_crop(_path, _x, _y, _w, _h, scale=1.0, out=""):
        Path(out).write_bytes(b"")
        return json.dumps({"out_size": [160, 120], "out": out})

    def fake_annotate(_path, lines=(), boxes=(), grid=None, out=""):
        Path(out).write_bytes(b"")
        return json.dumps({"out": out, "legend": [{"kind": "line"}, {"kind": "box"}, {"kind": "grid"}]})

    def fake_diff(_p1, _p2, out=None, align=True):
        if align:
            return json.dumps({"iou": 1.0, "a_only_px": 0, "b_only_px": 0})
        return json.dumps({"iou": unaligned_iou})

    monkeypatch.setattr(img_api, "_save", fake_save)
    monkeypatch.setattr(img_api, "img_scan", fake_scan)
    monkeypatch.setattr(img_api, "img_crop", fake_crop)
    monkeypatch.setattr(img_api, "img_annotate", fake_annotate)
    monkeypatch.setattr(img_api, "img_diff", fake_diff)

    result = json.loads(img_api.img_selftest())
    try:
        assert result["ok"] is expected_ok
        assert result["evidence"]["diff_unaligned"] == {"iou": unaligned_iou}
    finally:
        tmpdir = result.get("tmpdir")
        if tmpdir:
            shutil.rmtree(tmpdir, ignore_errors=True)
