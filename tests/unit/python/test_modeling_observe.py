# -*- coding: utf-8 -*-
"""Pure-logic geometry facts, canonical digest and observation assembly."""

import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import geometry_stats, observe, resources  # noqa: E402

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
CUBE_EDGES = [
    [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
]
CUBE_FACES = [
    [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
]


def cube_facts(**overrides):
    facts = {
        "space": "world",
        "vertices": [list(v) for v in CUBE_VERTS],
        "edges": [list(e) for e in CUBE_EDGES],
        "faces": [list(f) for f in CUBE_FACES],
        "material_indices": [0] * len(CUBE_FACES),
        "normals": {"vertex": [[0.0, 0.0, 1.0]] * 8, "face": [[0.0, 0.0, 1.0]] * 6},
        "objects": 1,
        "instances": 0,
    }
    facts.update(overrides)
    return facts


def empty_facts(**overrides):
    facts = {
        "space": "world",
        "vertices": [],
        "edges": [],
        "faces": [],
        "material_indices": [],
        "normals": {"vertex": [], "face": []},
        "objects": 1,
        "instances": 0,
    }
    facts.update(overrides)
    return facts


def test_cube_summary_counts_bounds_and_empty_flag():
    summary = geometry_stats.summarize_geometry(cube_facts())
    assert summary["counts"] == {
        "vertices": 8,
        "edges": 12,
        "faces": 6,
        "triangles": 12,
        "boundary_edges": 0,
        "loose_edges": 0,
        "objects": 1,
        "instances": 0,
    }
    assert summary["bounds"] == {"min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0], "size": [1.0, 1.0, 1.0]}
    assert summary["empty"] is False


def test_empty_summary_is_explicit_and_digest_is_stable():
    summary = geometry_stats.summarize_geometry(empty_facts())
    assert summary["counts"]["vertices"] == 0
    assert summary["counts"]["edges"] == 0
    assert summary["counts"]["faces"] == 0
    assert summary["counts"]["triangles"] == 0
    assert summary["counts"]["boundary_edges"] == 0
    assert summary["counts"]["objects"] == 1
    assert summary["bounds"] is None
    assert summary["empty"] is True
    digest = geometry_stats.geometry_digest(empty_facts())
    assert len(digest) == 64 and digest == digest.lower()
    assert digest == geometry_stats.geometry_digest(empty_facts())
    assert digest != geometry_stats.geometry_digest(cube_facts())


def test_boundary_loose_and_triangle_counts_for_open_and_nonmanifold_meshes():
    quad = {
        "vertices": [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
        "edges": [[0, 1], [1, 2], [2, 3], [3, 0]],
        "faces": [[0, 1, 2, 3]],
        "material_indices": [0],
    }
    summary = geometry_stats.summarize_geometry(quad)
    assert summary["counts"]["triangles"] == 2
    assert summary["counts"]["boundary_edges"] == 4
    assert summary["counts"]["loose_edges"] == 0

    with_loose = {**quad, "edges": [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]]}
    loose_summary = geometry_stats.summarize_geometry(with_loose)
    assert loose_summary["counts"]["boundary_edges"] == 4
    assert loose_summary["counts"]["loose_edges"] == 1

    two_triangles = {
        "vertices": [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]],
        "edges": [[0, 1], [1, 2], [2, 0], [0, 3], [3, 2]],
        "faces": [[0, 1, 2], [0, 3, 2]],
        "material_indices": [0, 0],
    }
    tri_summary = geometry_stats.summarize_geometry(two_triangles)
    assert tri_summary["counts"]["triangles"] == 2
    assert tri_summary["counts"]["boundary_edges"] == 4
    assert tri_summary["counts"]["loose_edges"] == 0

    nonmanifold = {
        "vertices": [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, -1, 0]],
        "edges": [[0, 1], [0, 2], [1, 2], [0, 3], [1, 3], [0, 4], [1, 4]],
        "faces": [[0, 1, 2], [0, 1, 3], [0, 1, 4]],
        "material_indices": [0, 0, 0],
    }
    nonmanifold_summary = geometry_stats.summarize_geometry(nonmanifold)
    assert nonmanifold_summary["counts"]["boundary_edges"] == 6


def test_bounds_cover_negative_and_asymmetric_coordinates():
    facts = cube_facts(vertices=[[-2.0, 1.0, 5.0], [4.0, 3.0, -1.0]])
    assert geometry_stats.summarize_geometry(facts)["bounds"] == {
        "min": [-2.0, 1.0, -1.0],
        "max": [4.0, 3.0, 5.0],
        "size": [6.0, 2.0, 6.0],
    }


def test_digest_changes_with_position_topology_or_material_but_not_metadata_or_uid():
    base = cube_facts()
    digest = geometry_stats.geometry_digest(base)
    assert digest == geometry_stats.geometry_digest(cube_facts(name="Renamed", resource_id=resources.new_resource_id()))

    moved = cube_facts()
    moved["vertices"][0] = [0.25, 0.0, 0.0]
    assert geometry_stats.geometry_digest(moved) != digest

    noisy = cube_facts()
    noisy["vertices"][0] = [0.0000000001, 0.0, 0.0]
    assert geometry_stats.geometry_digest(noisy) == geometry_stats.geometry_digest(cube_facts())
    assert geometry_stats.geometry_digest(cube_facts(vertices=[[0.00001, 0.0, 0.0]] + CUBE_VERTS[1:])) != digest

    retopologized = cube_facts()
    retopologized["faces"] = [list(face) for face in CUBE_FACES]
    retopologized["faces"][0] = [0, 3, 2, 1]
    retopologized["faces"][1] = [4, 5, 6, 7]
    retopologized["faces"][2] = [0, 1, 6, 5]
    assert geometry_stats.geometry_digest(retopologized) != digest

    rematerialed = cube_facts(material_indices=[1, 0, 0, 0, 0, 0])
    assert geometry_stats.geometry_digest(rematerialed) != digest


def test_merge_facts_offsets_indices_and_combines_normals():
    left = cube_facts()
    right = cube_facts(vertices=[[v[0] + 2.0, v[1], v[2]] for v in CUBE_VERTS], normals=None)
    merged = geometry_stats.merge_facts([left, right], objects=2, instances=2)
    summary = geometry_stats.summarize_geometry(merged)
    assert summary["counts"]["vertices"] == 16
    assert summary["counts"]["edges"] == 24
    assert summary["counts"]["faces"] == 12
    assert summary["counts"]["triangles"] == 24
    assert summary["counts"]["objects"] == 2
    assert summary["counts"]["instances"] == 2
    assert merged["faces"][6] == [index + 8 for index in CUBE_FACES[0]]
    assert merged["edges"][12] == [8, 9]
    assert summary["bounds"] == {"min": [0.0, 0.0, 0.0], "max": [3.0, 1.0, 1.0], "size": [3.0, 1.0, 1.0]}
    assert merged["normals"] is None

    with_normals = geometry_stats.merge_facts([left, cube_facts()], objects=2, instances=2)
    assert with_normals["normals"] is not None
    assert len(with_normals["normals"]["vertex"]) == 16
    assert len(with_normals["normals"]["face"]) == 12


def test_unreadable_instance_rejects_partial_geometry():
    readable, missing = Mock(), Mock()
    readable.to_mesh.return_value = Mock(vertices=[], edges=[], polygons=[])
    missing.to_mesh.return_value = None
    parts = [(readable, None), (missing, None)]
    with pytest.raises(resources.ModelingError) as failure:
        observe._instance_geometry_facts(parts, include_normals=False, modifiers=[])
    assert failure.value.code == "modeling_coverage_incomplete"
    coverage = failure.value.details["coverage"]
    assert coverage["complete"] is False and coverage["unknown"]
    assert coverage["instances"] == {"covered": False, "count": 2}
    readable.to_mesh_clear.assert_called_once_with()


def test_assemble_observation_shape_digest_and_coverage():
    target = resources.make_ref(resources.new_resource_id(), "object", revision=3, generation=0)
    revisions = {target["id"]: {"kind": "object", "generation": 0, "revision": 3, "status": "live", "name": "Cube"}}
    coverage = observe.evaluated_coverage([], 0)
    observation = observe.assemble_observation(target, "evaluated", revisions, cube_facts(), coverage)
    assert set(observation) == {"target", "view", "revisions", "digest", "coverage", "data"}
    assert observation["target"] == target
    assert observation["view"] == "evaluated"
    assert observation["revisions"] == revisions
    assert observation["digest"] == geometry_stats.geometry_digest(cube_facts())
    assert observation["data"]["counts"]["vertices"] == 8
    assert observation["data"]["counts"]["triangles"] == 12
    assert observation["data"]["bounds"] == {"min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0], "size": [1.0, 1.0, 1.0]}
    assert observation["data"]["empty"] is False
    assert observation["data"]["vertices"] == CUBE_VERTS
    assert observation["data"]["edges"] == CUBE_EDGES
    assert observation["data"]["faces"] == CUBE_FACES
    assert observation["data"]["material_indices"] == [0] * 6
    assert observation["data"]["normals"]["vertex"]
    assert observation["data"]["normals"]["face"]

    without_normals = observe.assemble_observation(target, "base", revisions, cube_facts(), observe.base_coverage([]), include_normals=False)
    assert without_normals["data"]["normals"] is None
    assert without_normals["data"]["counts"]["vertices"] == 8

    empty = observe.assemble_observation(target, "base", revisions, empty_facts(), observe.base_coverage([]))
    assert empty["data"]["empty"] is True
    assert empty["data"]["bounds"] is None
    assert empty["data"]["counts"]["vertices"] == 0
    assert empty["data"]["faces"] == []

    incomplete = observe.incomplete_coverage("evaluated", ["object data type NoneType is not a mesh"])
    assert incomplete["complete"] is False
    assert incomplete["evaluated"] is True
    assert incomplete["unknown"] == ["object data type NoneType is not a mesh"]
    assert incomplete["instances"] == {"covered": False, "count": 0}

    for bad_view in ("render", "", None):
        try:
            observe.assemble_observation(target, bad_view, revisions, cube_facts(), coverage)
        except resources.ModelingError as error:
            assert error.code == "invalid_params"
        else:
            raise AssertionError("invalid view accepted: %r" % (bad_view,))
    try:
        observe.assemble_observation({"id": "bad"}, "base", revisions, cube_facts(), coverage)
    except resources.ModelingError as error:
        assert error.code == "invalid_params"
    else:
        raise AssertionError("invalid target accepted")


def test_observe_modules_import_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import geometry_stats, observe",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "facts = {'vertices': [[0, 0, 0]], 'edges': [], 'faces': [], 'material_indices': [], 'objects': 1, 'instances': 0}",
            "summary = geometry_stats.summarize_geometry(facts)",
            "print(json.dumps({'vertices': summary['counts']['vertices'], 'empty': summary['empty'], 'views': list(observe.VIEWS)}))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload == {"vertices": 1, "empty": False, "views": ["base", "evaluated"]}
