"""Pure GN evaluated report rules: instance aggregation, realized/instances separation and coverage.

No bpy dependency: report.py and geometry_stats.py must import cleanly without Blender.
"""

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from dsh_blender_runtime.modeling import geometry_stats  # noqa: E402
from dsh_blender_runtime.modeling.gn import report  # noqa: E402

CUBE_VERTS = [
    [0.0, 0.0, 0.0],
    [1.0, 0.0, 0.0],
    [1.0, 1.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [1.0, 0.0, 1.0],
    [1.0, 1.0, 1.0],
    [0.0, 1.0, 1.0],
]
CUBE_FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
CUBE_EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]


def cube_facts(offset=(0.0, 0.0, 0.0)):
    return {
        "space": "world",
        "vertices": [[v[0] + offset[0], v[1] + offset[1], v[2] + offset[2]] for v in CUBE_VERTS],
        "edges": CUBE_EDGES,
        "faces": CUBE_FACES,
        "material_indices": [0] * len(CUBE_FACES),
        "objects": 1,
        "instances": 0,
    }


def empty_facts():
    return {"space": "world", "vertices": [], "edges": [], "faces": [], "material_indices": [], "objects": 1, "instances": 0}


def test_report_and_geometry_stats_import_without_bpy():
    script = (
        "import sys\n"
        f"sys.path.insert(0, {str(PY_ROOT)!r})\n"
        "from dsh_blender_runtime.modeling import geometry_stats\n"
        "from dsh_blender_runtime.modeling.gn import report\n"
        "assert 'bpy' not in sys.modules\n"
        "assert report.classify_evaluated_type('MESH') == 'mesh'\n"
        "assert report.DOMAIN_NAMES == ('mesh', 'instances', 'curve', 'volume', 'pointcloud', 'other')\n"
        "assert geometry_stats.summarize_instances([])['count'] == 0\n"
        "print('ok')\n"
    )
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "ok"


@pytest.mark.parametrize(
    "evaluated_type,domain",
    [
        ("MESH", "mesh"),
        ("CURVES", "curve"),
        ("CURVE", "curve"),
        ("VOLUME", "volume"),
        ("POINTCLOUD", "pointcloud"),
        ("GREASEPENCIL", "other"),
        ("EMPTY", "other"),
        ("", "other"),
        (None, "other"),
    ],
)
def test_classify_evaluated_type(evaluated_type, domain):
    assert report.classify_evaluated_type(evaluated_type) == domain


def test_summarize_instances_aggregates_sources_bounds_and_totals():
    entries = [
        {"source": "Ico", "vertices": cube_facts()["vertices"], "faces": 6, "edges": 12},
        {"source": "Ico", "vertices": cube_facts((2.0, 0.0, 0.0))["vertices"], "faces": 6, "edges": 12},
        {"source": "Cylinder", "vertices": [[0.0, 0.0, 0.0], [0.0, 0.0, 1.0]], "faces": 1, "edges": 1},
    ]
    summary = geometry_stats.summarize_instances(entries)
    assert summary["count"] == 3
    assert summary["empty"] is False
    assert summary["vertices"] == 18
    assert summary["faces"] == 13
    assert summary["edges"] == 25
    assert [item["source"] for item in summary["sources"]] == ["Cylinder", "Ico"]
    by_source = {item["source"]: item for item in summary["sources"]}
    assert by_source["Ico"] == {"source": "Ico", "count": 2, "vertices": 16, "faces": 12, "edges": 24}
    assert by_source["Cylinder"] == {"source": "Cylinder", "count": 1, "vertices": 2, "faces": 1, "edges": 1}
    assert summary["bounds"]["min"] == [0.0, 0.0, 0.0]
    assert summary["bounds"]["max"] == [3.0, 1.0, 1.0]
    empty = geometry_stats.summarize_instances([])
    assert empty == {"count": 0, "sources": [], "vertices": 0, "edges": 0, "faces": 0, "bounds": None, "empty": True}


def test_report_separates_unrealized_instances_from_realized_vertices():
    entries = [
        {"source": "Ico", "vertices": cube_facts()["vertices"], "faces": 6, "edges": 12},
        {"source": "Cylinder", "vertices": cube_facts((2.0, 0.0, 0.0))["vertices"], "faces": 6, "edges": 12},
    ]
    result = report.summarize_report(evaluated_type="MESH", base_vertex_count=0, realized_facts=empty_facts(), instance_entries=entries)
    assert result["domain"] == "mesh" and result["evaluated_type"] == "MESH"
    assert result["base"] == {"vertices": 0}
    assert result["realized"]["supported"] is True
    assert result["realized"]["counts"]["vertices"] == 0 and result["realized"]["counts"]["faces"] == 0
    assert result["realized"]["empty"] is True and result["realized"]["bounds"] is None
    assert result["instances"]["supported"] is True
    assert result["instances"]["count"] == 2
    assert result["instances"]["vertices"] == 16
    assert result["instances"]["faces"] == 12
    assert result["instances"]["empty"] is False
    assert result["instances"]["bounds"]["max"] == [3.0, 1.0, 1.0]
    assert [item["source"] for item in result["instances"]["sources"]] == ["Cylinder", "Ico"]
    assert result["totals"] == {"realized_vertices": 0, "realized_faces": 0, "instance_count": 2, "instance_vertices": 16}
    assert result["domains"]["mesh"]["status"] == "supported"
    assert result["domains"]["instances"]["status"] == "supported"
    for absent in ("curve", "volume", "pointcloud", "other"):
        assert result["domains"][absent]["status"] == "not_present"
    assert result["coverage"] == {"complete": True, "degraded": False, "gaps": []}
    assert result["verdict"] == "pass"
    assert result["visual"]["assessed"] is False and "visual" in result["visual"]["note"].casefold()


def test_report_realized_mesh_counts_bounds_and_base_empty_handling():
    result = report.summarize_report(evaluated_type="MESH", base_vertex_count=0, realized_facts=cube_facts(), instance_entries=[])
    assert result["realized"]["counts"]["vertices"] == 8
    assert result["realized"]["counts"]["faces"] == 6
    assert result["realized"]["counts"]["triangles"] == 12
    assert result["realized"]["bounds"] == {"min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0], "size": [1.0, 1.0, 1.0]}
    assert result["realized"]["empty"] is False
    assert result["instances"]["count"] == 0 and result["instances"]["empty"] is True
    assert result["totals"]["realized_vertices"] == 8 and result["totals"]["instance_count"] == 0
    assert result["verdict"] == "pass" and result["coverage"]["complete"] is True
    # Base mesh zero vertices never means "no output" when evaluated geometry exists.
    assert result["base"] == {"vertices": 0}


def test_report_supported_empty_geometry_is_zero_not_unsupported():
    result = report.summarize_report(evaluated_type="MESH", base_vertex_count=0, realized_facts=empty_facts(), instance_entries=[])
    assert result["realized"]["supported"] is True
    assert result["realized"]["counts"]["vertices"] == 0 and result["realized"]["counts"]["faces"] == 0
    assert result["realized"]["empty"] is True
    assert result["instances"]["count"] == 0 and result["instances"]["empty"] is True
    assert result["coverage"] == {"complete": True, "degraded": False, "gaps": []}
    assert result["verdict"] == "pass"
    assert result["totals"] == {"realized_vertices": 0, "realized_faces": 0, "instance_count": 0, "instance_vertices": 0}


@pytest.mark.parametrize(
    "evaluated_type,domain",
    [("CURVES", "curve"), ("CURVE", "curve"), ("VOLUME", "volume"), ("POINTCLOUD", "pointcloud"), ("GREASEPENCIL", "other")],
)
def test_report_unsupported_domains_never_report_zero_or_pass(evaluated_type, domain):
    result = report.summarize_report(evaluated_type=evaluated_type, base_vertex_count=8, realized_facts=None, instance_entries=[])
    assert result["domain"] == domain
    assert result["realized"]["supported"] is False and result["realized"]["status"] == "unsupported"
    assert result["realized"]["counts"] is None and result["realized"]["bounds"] is None and result["realized"]["empty"] is None
    assert result["instances"]["supported"] is False and result["instances"]["status"] == "not_present"
    assert result["instances"]["count"] is None and result["instances"]["vertices"] is None and result["instances"]["bounds"] is None
    assert result["totals"] == {"realized_vertices": None, "realized_faces": None, "instance_count": None, "instance_vertices": None}
    assert result["domains"][domain]["status"] == "unsupported" and result["domains"][domain]["supported"] is False
    assert result["domains"][domain]["reason"]
    assert result["domains"]["mesh"]["status"] == "not_present"
    assert result["coverage"]["complete"] is False and result["coverage"]["degraded"] is True
    assert [gap["domain"] for gap in result["coverage"]["gaps"]] == [domain]
    assert result["verdict"] == "degraded"
    assert result["verdict"] != "pass"
    assert result["visual"]["assessed"] is False


def test_report_degrades_when_mesh_facts_unavailable():
    result = report.summarize_report(evaluated_type="MESH", base_vertex_count=4, realized_facts=None, instance_entries=[])
    assert result["realized"]["supported"] is False and result["realized"]["status"] == "degraded"
    assert result["realized"]["counts"] is None
    assert result["domains"]["mesh"]["status"] == "degraded"
    assert result["coverage"]["complete"] is False and result["coverage"]["degraded"] is True
    assert [gap["domain"] for gap in result["coverage"]["gaps"]] == ["mesh"]
    assert result["verdict"] == "degraded"
