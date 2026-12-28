"""Pure GN node catalog rules: semantic search provenance, truncation, degradation, versioned cache.

No bpy dependency: the catalog module must import and degrade cleanly without Blender.
"""

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from dsh_blender_runtime.modeling.gn import catalog  # noqa: E402
from dsh_blender_runtime.modeling.gn.catalog import (  # noqa: E402
    CatalogCache,
    ExcludedRecord,
    NodeRecord,
    build_catalog,
    classify_node_class,
    degraded_catalog,
    extract_semantics,
    get_catalog,
    runtime_identity,
)

RUNTIME = {
    "blender_version": "4.2.23",
    "version_cycle": "release",
    "build_hash": "abc123",
    "version_identity": "4.2.23|release|abc123",
}


def sample_records():
    return (
        NodeRecord(
            id="GeometryNodeSampleNearestSurface",
            label="Sample Nearest Surface",
            description="Retrieve the nearest surface position",
            category="geometry",
            keywords=("surface", "nearest", "raycast"),
        ),
        NodeRecord(
            id="GeometryNodeProximity",
            label="Geometry Proximity",
            description="Distance to the nearest surface",
            category="geometry",
            keywords=("surface", "distance"),
        ),
        NodeRecord(
            id="ShaderNodeMath",
            label="Math",
            description="Math operations",
            category="shader_math",
            keywords=("math", "multiply", "divide", "sine", "arithmetic"),
            properties={"operation": ("ADD", "MULTIPLY", "DIVIDE", "SINE")},
        ),
        NodeRecord(
            id="GeometryNodeMeshGrid",
            label="Grid",
            description="",
            category="geometry",
            keywords=("grid", "lattice"),
        ),
        NodeRecord(
            id="FunctionNodeRandomValue",
            label="Random Value",
            description="Random value",
            category="function",
            keywords=("random",),
        ),
    )


# ── import purity and degradation ────────────────────────────────────────────


def test_catalog_imports_and_degrades_without_bpy_in_clean_interpreter():
    script = (
        "import sys\n"
        f"sys.path.insert(0, {str(PY_ROOT)!r})\n"
        "from dsh_blender_runtime.modeling.gn import catalog\n"
        "assert 'bpy' not in sys.modules\n"
        "cat = catalog.get_catalog()\n"
        "assert cat.degraded and not cat.available\n"
        "assert 'bpy' in cat.reason\n"
        "res = cat.search('Surface')\n"
        "assert res.degraded and res.total == 0 and res.hits == ()\n"
        "assert res.validated['available'] is False\n"
        "desc = cat.describe('ShaderNodeMath')\n"
        "assert desc['found'] is False and desc['degraded'] is True and desc['description'] == ''\n"
        "print('degraded')\n"
    )
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "degraded"


def test_degraded_catalog_search_and_describe_report_reason_without_raising():
    degraded = degraded_catalog("runtime probe failed: boom", RUNTIME)
    assert degraded.available is False and degraded.degraded is True
    assert "boom" in degraded.reason
    assert degraded.creatable == 0 and degraded.records == ()
    result = degraded.search("Surface")
    assert result.total == 0 and result.returned == 0 and result.hits == ()
    assert result.truncated is False and result.degraded is True
    assert result.reason == degraded.reason
    assert result.validated["available"] is False
    assert result.validated["degraded"] is True
    assert result.validated["version_identity"] == RUNTIME["version_identity"]
    desc = degraded.describe("ShaderNodeMath")
    assert desc["found"] is False and desc["degraded"] is True
    assert desc["description"] == "" and desc["description_missing"] is True
    assert desc["validated"]["available"] is False
    summary = degraded.summary()
    assert summary["degraded"] is True and summary["available"] is False
    assert summary["creatable"] == 0


# ── semantic search ──────────────────────────────────────────────────────────


def test_search_hits_label_description_and_keywords_with_provenance_and_ranking():
    cat = build_catalog(RUNTIME, sample_records())
    surface = cat.search("Surface")
    assert surface.degraded is False
    assert surface.validated == {
        "available": True,
        "degraded": False,
        "schema_version": catalog.SCHEMA_VERSION,
        "blender_version": "4.2.23",
        "version_identity": "4.2.23|release|abc123",
    }
    assert surface.total == 2 and surface.returned == 2 and surface.truncated is False
    assert [hit.id for hit in surface.hits] == ["GeometryNodeSampleNearestSurface", "GeometryNodeProximity"]
    assert surface.hits[0].matched_fields == ("description", "id", "keywords", "label")
    assert surface.hits[0].score > surface.hits[1].score
    assert surface.hits[1].matched_fields == ("description", "keywords")
    assert all("surface" in " ".join(hit.keywords) or "surface" in hit.label.casefold() or "surface" in hit.description.casefold() for hit in surface.hits)
    assert cat.search("SURFACE").total == surface.total
    assert cat.search("nearest surface").total == 2
    assert cat.search("raycast nearest").total == 1
    assert cat.search("nearest missing").total == 0

    for word in ("multiply", "divide", "sine"):
        result = cat.search(word)
        assert result.total >= 1
        math_hit = next(hit for hit in result.hits if hit.id == "ShaderNodeMath")
        assert "keywords" in math_hit.matched_fields
        assert word in math_hit.keywords
        assert "MULTIPLY" in math_hit.properties["operation"]
        assert "divide" in result.hits[0].keywords or word == "multiply"


def test_search_truncation_paging_and_invalid_window():
    records = tuple(
        NodeRecord(id=f"NodeGrid{index}", label=f"Grid {index}", description="grid helper", category="geometry")
        for index in range(5)
    )
    cat = build_catalog(RUNTIME, records)
    first = cat.search("grid", limit=2)
    assert first.total == 5 and first.returned == 2 and first.truncated is True
    assert first.limit == 2 and first.offset == 0
    second = cat.search("grid", limit=2, offset=2)
    assert second.total == 5 and second.returned == 2 and second.truncated is True
    last = cat.search("grid", limit=2, offset=4)
    assert last.total == 5 and last.returned == 1 and last.truncated is False
    full = cat.search("grid", limit=10)
    assert full.total == 5 and full.returned == 5 and full.truncated is False
    beyond = cat.search("grid", limit=2, offset=10)
    assert beyond.total == 5 and beyond.returned == 0 and beyond.truncated is False
    payload = first.to_dict()
    assert payload["total"] == 5 and payload["truncated"] is True
    assert payload["validated"]["version_identity"] == RUNTIME["version_identity"]
    for kwargs in ({"limit": 0}, {"limit": -1}, {"offset": -1}, {"limit": True}):
        with pytest.raises(ValueError):
            cat.search("grid", **kwargs)


def test_empty_query_and_no_match_are_not_errors():
    cat = build_catalog(RUNTIME, sample_records())
    for query in ("", "   ", "zzzz-no-such-node-term"):
        result = cat.search(query)
        assert result.total == 0 and result.returned == 0 and result.truncated is False
        assert result.hits == ()
        assert result.degraded is False
        assert result.validated["available"] is True
        assert result.validated["version_identity"] == RUNTIME["version_identity"]


def test_missing_descriptions_are_flagged_and_never_fabricated():
    cat = build_catalog(RUNTIME, sample_records())
    assert cat.creatable == 5
    assert cat.candidates == 5
    assert cat.missing_descriptions == 1
    grid = cat.record("GeometryNodeMeshGrid")
    assert grid is not None and grid.description == "" and grid.description_missing is True
    assert cat.record("GeometryNodeNope") is None

    desc = cat.describe("GeometryNodeMeshGrid")
    assert desc["found"] is True and desc["label"] == "Grid"
    assert desc["description"] == "" and desc["description_missing"] is True
    assert desc["validated"]["version_identity"] == RUNTIME["version_identity"]
    assert desc["degraded"] is False

    math_desc = cat.describe("ShaderNodeMath")
    assert math_desc["found"] is True and math_desc["description"] == "Math operations"
    assert math_desc["description_missing"] is False
    assert math_desc["properties"] == {"operation": ["ADD", "MULTIPLY", "DIVIDE", "SINE"]}

    unknown = cat.describe("GeometryNodeNope")
    assert unknown["found"] is False and unknown["description"] == ""
    assert unknown["description_missing"] is True
    assert unknown["validated"]["version_identity"] == RUNTIME["version_identity"]

    grid_hit = next(hit for hit in cat.search("grid").hits if hit.id == "GeometryNodeMeshGrid")
    assert grid_hit.description == "" and grid_hit.description_missing is True


def test_build_catalog_reports_measured_counts_and_excluded_candidates():
    excluded = (ExcludedRecord(id="GeometryNodeBogus", category="geometry", reason="not creatable"),)
    cat = build_catalog(RUNTIME, sample_records(), excluded)
    assert cat.creatable == 5
    assert cat.candidates == 6
    assert cat.excluded == excluded
    assert cat.missing_descriptions == 1
    summary = cat.summary()
    assert summary["available"] is True and summary["degraded"] is False
    assert summary["schema_version"] == catalog.SCHEMA_VERSION
    assert summary["version_identity"] == RUNTIME["version_identity"]
    assert summary["candidates"] == 6 and summary["creatable"] == 5
    assert summary["missing_descriptions"] == 1 and summary["excluded"] == 1
    assert cat.ids() == [record.id for record in sample_records()]


# ── candidate rules and semantics extraction ─────────────────────────────────


def test_classify_node_class_rules_include_geometry_function_and_shader_math_only():
    assert classify_node_class(is_geometry=True, is_function=False, is_shader=False, bl_idname="GeometryNodeMeshGrid") == "geometry"
    assert classify_node_class(is_geometry=False, is_function=True, is_shader=False, bl_idname="FunctionNodeRandomValue") == "function"
    assert classify_node_class(is_geometry=False, is_function=False, is_shader=True, bl_idname="ShaderNodeMath") == "shader_math"
    assert classify_node_class(is_geometry=False, is_function=False, is_shader=True, bl_idname="ShaderNodeVectorMath") == "shader_math"
    assert classify_node_class(is_geometry=False, is_function=False, is_shader=True, bl_idname="ShaderNodeBsdfPrincipled") is None
    assert classify_node_class(is_geometry=False, is_function=False, is_shader=False, bl_idname="ShaderNodeMath") is None
    assert classify_node_class(is_geometry=True, is_function=False, is_shader=True, bl_idname="ShaderNodeMath") == "geometry"
    for required in ("ShaderNodeMath", "ShaderNodeVectorMath", "ShaderNodeMapRange", "ShaderNodeClamp", "ShaderNodeMix", "ShaderNodeSeparateXYZ", "ShaderNodeCombineXYZ"):
        assert required in catalog.SHADER_MATH_NODES


def test_extract_semantics_reads_enum_properties_and_excludes_icon_enums():
    class Item:
        def __init__(self, identifier, name):
            self.identifier = identifier
            self.name = name

    class Prop:
        def __init__(self, identifier, type_name, items=()):
            self.identifier = identifier
            self.type = type_name
            self.enum_items = list(items)

    class Node:
        pass

    node = Node()
    node.bl_rna = type("Rna", (), {})()
    node.bl_rna.properties = [
        Prop("operation", "ENUM", [Item("MULTIPLY", "Multiply"), Item("DIVIDE", "Divide"), Item("SINE", "Sine"), Item("NONE", "None")]),
        Prop("bl_icon", "ENUM", [Item("ICON_GEOMETRY", "Geometry")]),
        Prop("warning_icon", "ENUM", [Item("ERROR", "Error")]),
        Prop("warning_propagation", "ENUM", [Item("ERRORS", "Errors"), Item("BOTH", "Both")]),
        Prop("use_clamp", "BOOLEAN", []),
        Prop("label", "STRING", []),
    ]
    properties, keywords = extract_semantics(node)
    assert properties == {"operation": ("MULTIPLY", "DIVIDE", "SINE")}
    assert "multiply" in keywords and "divide" in keywords and "sine" in keywords
    assert "none" not in keywords
    assert all("icon" not in keyword and "error" not in keyword and "both" not in keyword for keyword in keywords)

    empty = extract_semantics(Node())
    assert empty == ({}, ())


# ── runtime identity and versioned cache ─────────────────────────────────────


def test_runtime_identity_tracks_blender_version_and_build_hash():
    class App:
        version = (4, 2, 23)
        version_string = "4.2.23"
        version_cycle = "release"
        build_hash = "hash-one"
        build_commit_timestamp = "123"

    class FakeBpy:
        app = App()

    info = runtime_identity(FakeBpy())
    assert info["blender_version"] == "4.2.23"
    assert info["version_cycle"] == "release"
    assert info["build_hash"] == "hash-one"
    assert info["version_identity"] == "4.2.23|release|hash-one"

    App.build_hash = "hash-two"
    changed_hash = runtime_identity(FakeBpy())
    assert changed_hash["version_identity"] == "4.2.23|release|hash-two"
    assert changed_hash["version_identity"] != info["version_identity"]

    App.version_string = "4.3.0"
    App.version = (4, 3, 0)
    changed_version = runtime_identity(FakeBpy())
    assert changed_version["version_identity"] == "4.3.0|release|hash-two"
    assert changed_version["version_identity"] != changed_hash["version_identity"]


def test_cache_reuses_catalog_per_identity_and_invalidates_on_change():
    cache = CatalogCache()
    builds = []

    def make_builder(identity):
        def builder():
            builds.append(identity)
            return build_catalog({**RUNTIME, "version_identity": identity}, sample_records())

        return builder

    first = cache.get("v1", make_builder("v1"))
    assert builds == ["v1"] and cache.probe_calls == 1
    again = cache.get("v1", make_builder("v1"))
    assert again is first and builds == ["v1"] and cache.probe_calls == 1
    second = cache.get("v2", make_builder("v2"))
    assert second is not first and builds == ["v1", "v2"] and cache.probe_calls == 2
    assert second.runtime["version_identity"] == "v2"
    assert cache.identities() == ["v1", "v2"]

    bounded = CatalogCache(max_entries=2)
    bounded.get("a", make_builder("a"))
    bounded.get("b", make_builder("b"))
    bounded.get("a", make_builder("a"))
    bounded.get("c", make_builder("c"))
    assert bounded.identities() == ["a", "c"]
    assert bounded.probe_calls == 3
    bounded.clear()
    assert bounded.identities() == []


def test_get_catalog_probes_once_per_identity_and_degrades_on_failure():
    class App:
        version = (4, 2, 23)
        version_string = "4.2.23"
        version_cycle = "release"
        build_hash = "h1"
        build_commit_timestamp = "1"

    class FakeBpy:
        app = App()

    calls = []

    def probe(bpy_module, info):
        calls.append(info["version_identity"])
        return build_catalog(info, sample_records())

    cache = CatalogCache()
    first = get_catalog(cache=cache, bpy_module=FakeBpy(), probe=probe)
    second = get_catalog(cache=cache, bpy_module=FakeBpy(), probe=probe)
    assert first is second and calls == ["4.2.23|release|h1"]
    assert first.available is True and first.degraded is False

    App.build_hash = "h2"
    third = get_catalog(cache=cache, bpy_module=FakeBpy(), probe=probe)
    assert third is not first and calls == ["4.2.23|release|h1", "4.2.23|release|h2"]
    assert third.runtime["build_hash"] == "h2"

    def failing(bpy_module, info):
        raise RuntimeError("probe exploded")

    App.build_hash = "h2-fail"
    failed = get_catalog(cache=cache, bpy_module=FakeBpy(), probe=failing)
    assert failed.degraded is True and failed.available is False
    assert "probe exploded" in failed.reason
    assert failed.runtime["version_identity"] == "4.2.23|release|h2-fail"
    assert cache.identities() == ["4.2.23|release|h1", "4.2.23|release|h2"]

    App.build_hash = "h3"
    recovered = get_catalog(cache=cache, bpy_module=FakeBpy(), probe=probe)
    assert recovered.available is True and recovered.degraded is False
    assert calls == ["4.2.23|release|h1", "4.2.23|release|h2", "4.2.23|release|h3"]
