"""Keep the bundled Blender modeling checks executable with the shipped runtime."""

from pathlib import Path
import runpy
from types import SimpleNamespace

import numpy as np
import pytest


REFERENCES = Path(__file__).resolve().parents[3] / "skills" / "blender-modeling" / "references"


def test_reference_scripts_import_with_plugin(booted_runtime):
    for name, entry in {
        "clay_edges": "measure_edges",
        "contact_lines": "contact_lines",
        "joint_gaps": "joint_gaps",
        "object_fit": "measure",
        "plane_seat": "plane_seat",
        "saddle_joint": "saddle_joint",
        "shape_bands": "compare",
        "side_profile": "side_profile",
    }.items():
        assert callable(runpy.run_path(str(REFERENCES / (name + ".py")))[entry])


def test_intersection_reports_strict_crossings_and_enforces_budget(booted_runtime):
    from dsh_blender_runtime.assembly.vehicle.interfaces import _scan

    def face(points):
        return SimpleNamespace(xyz=np.array(points, dtype=float), indices=np.array([[0, 1, 2]]))

    horizontal = face([(-2, -2, 0), (2, -2, 0), (0, 2, 0)])
    vertical = face([(0, 0, -1), (0, 0, 1), (3, 0, 1)])
    result = _scan(horizontal, vertical, 1, [10, 10])
    assert result["strict_pairs"] == 1
    # The horizontal triangle crosses the vertical face at the midpoint of its right edge.
    assert result["examples"][0]["point_mm"] == pytest.approx([1, 0, 0])
    assert _scan(horizontal, horizontal, 1, [10, 10])["strict_pairs"] == 0
    with pytest.raises(OverflowError):
        _scan(horizontal, vertical, 1, [10, 0])


def test_separate_contact_sites_keep_their_own_evidence():
    measure = runpy.run_path(str(REFERENCES / "contact_lines.py"))["_measure"]

    def plate(lo, hi, slope):
        points = np.array(
            [(x, y, z + x * slope) for z in (lo, hi) for x, y in [(-2, -2), (2, -2), (2, 2), (-2, 2)]], dtype=float
        )
        faces = np.array(
            [
                (0, 2, 1),
                (0, 3, 2),
                (4, 5, 6),
                (4, 6, 7),
                (0, 1, 5),
                (0, 5, 4),
                (1, 2, 6),
                (1, 6, 5),
                (2, 3, 7),
                (2, 7, 6),
                (3, 0, 4),
                (3, 4, 7),
            ]
        )
        return points, faces

    probes = [(str(x), (x, 0.25, 0), (0, 0, -1)) for x in (-1, 0, 1, 3)]
    report = measure(plate(0, 0.4, 0.1), plate(-0.6, 0, 0), probes, 1, (-0.02, 0.02), 500)
    assert [row["state"] for row in report["rows"]] == ["below_band", "sample_in_band", "gap", "unknown"]
    assert report["rows"][0]["overlapMM"] == pytest.approx(0.1)
    assert report["rows"][2]["gapMM"] == pytest.approx(0.1)
    assert report["unknown"] == ["3"]
    assert report["automaticApproval"] is False
