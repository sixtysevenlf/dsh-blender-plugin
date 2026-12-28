"""Verify the GN node catalog in a disposable, real Blender 4.2 process.

The fixture builds the runtime catalog from an actual temporary GeometryNodeTree,
re-creates every returned node to prove creatability, checks that cleanup leaves
existing scene data untouched, exercises semantic search provenance/truncation,
and confirms cache invalidation when the runtime version identity changes.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling.gn import catalog


def socket_facts(sockets):
    return tuple(
        {
            "id": sock.identifier,
            "name": sock.name,
            "type": getattr(sock, "bl_idname", type(sock).__name__),
            "enabled": bool(getattr(sock, "enabled", True)),
            "multi_input": bool(getattr(sock, "is_multi_input", False)),
        }
        for sock in sockets
    )


def main():
    assert bpy.app.version[:2] == (4, 2), bpy.app.version_string
    scene_objects = sorted(obj.name for obj in bpy.context.scene.objects)
    object_count = len(bpy.data.objects)
    mesh_count = len(bpy.data.meshes)
    collection_count = len(bpy.data.collections)

    # A pre-existing tree stands in for scene data that must survive the probe untouched.
    existing = bpy.data.node_groups.new("FixtureExistingTree", "GeometryNodeTree")
    keep = existing.nodes.new("GeometryNodeMeshGrid")
    existing_names = [tree.name for tree in bpy.data.node_groups]
    assert existing_names == ["FixtureExistingTree"], existing_names
    existing_node_count = len(existing.nodes)

    cache = catalog.CatalogCache()
    cat = catalog.get_catalog(cache=cache, bpy_module=bpy)
    assert cat.available is True and cat.degraded is False, cat.reason
    assert cache.probe_calls == 1
    assert [tree.name for tree in bpy.data.node_groups] == existing_names, "probe leaked a node group"
    assert existing.name in bpy.data.node_groups and len(existing.nodes) == existing_node_count
    assert keep.name in existing.nodes
    assert sorted(obj.name for obj in bpy.context.scene.objects) == scene_objects
    assert len(bpy.data.objects) == object_count
    assert len(bpy.data.meshes) == mesh_count
    assert len(bpy.data.collections) == collection_count

    identity = cat.runtime["version_identity"]
    raw_hash = bpy.app.build_hash
    build_hash = raw_hash.decode("utf-8") if isinstance(raw_hash, bytes) else str(raw_hash)
    assert cat.runtime["blender_version"] == bpy.app.version_string
    assert cat.runtime["build_hash"] == build_hash
    assert identity == f"{bpy.app.version_string}|{bpy.app.version_cycle}|{build_hash}"
    assert cat.candidates == cat.creatable + len(cat.excluded)
    assert cat.creatable == len(cat.records)
    assert cat.candidates >= cat.creatable > 100
    assert cat.missing_descriptions == sum(1 for record in cat.records if record.description_missing)
    assert cat.missing_descriptions == sum(1 for record in cat.records if not record.description.strip())
    record_ids = {record.id for record in cat.records}
    excluded_ids = {entry.id for entry in cat.excluded}
    assert not (record_ids & excluded_ids), record_ids & excluded_ids

    # Every returned node is creatable in a fresh temporary tree with matching facts.
    verify_tree = bpy.data.node_groups.new("FixtureVerifyTree", "GeometryNodeTree")
    try:
        for record in cat.records:
            node = verify_tree.nodes.new(record.id)
            assert node.bl_label == record.label, (record.id, node.bl_label, record.label)
            assert getattr(node, "bl_description", "") == record.description, record.id
            assert socket_facts(node.inputs) == record.inputs, record.id
            assert socket_facts(node.outputs) == record.outputs, record.id
            verify_tree.nodes.remove(node)
        # Excluded candidates must genuinely fail creation in the temporary tree.
        for entry in cat.excluded:
            try:
                created = verify_tree.nodes.new(entry.id)
            except Exception:
                pass
            else:
                if created is not None:
                    verify_tree.nodes.remove(created)
                    raise AssertionError(f"excluded candidate {entry.id} was actually creatable")
        assert len(verify_tree.nodes) == 0
    finally:
        bpy.data.node_groups.remove(verify_tree)
    assert [tree.name for tree in bpy.data.node_groups] == existing_names

    categories = {record.id: record.category for record in cat.records}
    assert categories.get("GeometryNodeMeshGrid") == "geometry"
    assert any(category == "geometry" for category in categories.values())
    assert any(category == "function" for category in categories.values())
    shader_math = {node_id for node_id, category in categories.items() if category == "shader_math"}
    assert {
        "ShaderNodeMath",
        "ShaderNodeVectorMath",
        "ShaderNodeMapRange",
        "ShaderNodeClamp",
        "ShaderNodeMix",
        "ShaderNodeSeparateXYZ",
        "ShaderNodeCombineXYZ",
    } <= shader_math, shader_math
    assert "ShaderNodeBsdfPrincipled" not in record_ids
    assert all(record.id.startswith(("GeometryNode", "FunctionNode", "ShaderNode")) for record in cat.records)
    # Icon-like enum properties must not leak into semantic keywords.
    assert all("warning_propagation" not in record.properties for record in cat.records)
    assert all("bl_icon" not in record.properties and "warning_icon" not in record.properties for record in cat.records)

    # Search provenance, semantics and truncation.
    validated = {
        "available": True,
        "degraded": False,
        "schema_version": catalog.SCHEMA_VERSION,
        "blender_version": bpy.app.version_string,
        "version_identity": identity,
    }
    surface = cat.search("Surface")
    assert surface.degraded is False and surface.validated == validated
    assert surface.total > 0 and surface.returned > 0
    assert any(
        "surface" in (hit.label + " " + hit.description + " " + " ".join(hit.keywords)).casefold()
        for hit in surface.hits
    )
    assert all(hit.matched_fields for hit in surface.hits)
    assert surface.to_dict()["validated"] == validated

    for word in ("multiply", "divide", "sine"):
        result = cat.search(word)
        assert result.total > 0 and result.validated == validated
        math_hit = next((hit for hit in result.hits if hit.id == "ShaderNodeMath"), None)
        assert math_hit is not None, (word, [hit.id for hit in result.hits])
        assert "keywords" in math_hit.matched_fields
        assert word in math_hit.keywords
        assert word.upper() in math_hit.properties["operation"]
    math_desc = cat.describe("ShaderNodeMath")
    assert math_desc["found"] is True and math_desc["description"] and math_desc["description_missing"] is False
    assert "MULTIPLY" in math_desc["properties"]["operation"]

    limited = cat.search("geometry", limit=2)
    assert limited.total > 2 and limited.returned == 2 and limited.truncated is True
    assert limited.limit == 2 and limited.offset == 0
    page = cat.search("geometry", limit=2, offset=2)
    assert page.total == limited.total and page.returned == 2 and page.truncated is True
    full = cat.search("geometry", limit=100000)
    assert full.returned == full.total and full.truncated is False
    assert cat.search("zzzz-no-such-node-term").total == 0
    empty = cat.search("")
    assert empty.total == 0 and empty.hits == () and empty.degraded is False and empty.validated == validated

    # Missing descriptions are reported honestly, never fabricated.
    missing = [record for record in cat.records if record.description_missing]
    assert len(missing) == cat.missing_descriptions
    if missing:
        sample = missing[0]
        assert sample.description == ""
        desc = cat.describe(sample.id)
        assert desc["found"] is True and desc["description"] == "" and desc["description_missing"] is True
        hit = next(hit for hit in cat.search(sample.id, limit=1000).hits if hit.id == sample.id)
        assert hit.description == "" and hit.description_missing is True
    unknown = cat.describe("GeometryNodeDefinitelyNotANode")
    assert unknown["found"] is False and unknown["description"] == "" and unknown["degraded"] is False

    # Cache reuses the same identity and invalidates when the runtime identity changes.
    same = catalog.get_catalog(cache=cache, bpy_module=bpy)
    assert same is cat and cache.probe_calls == 1

    class ChangedApp:
        version = bpy.app.version
        version_string = bpy.app.version_string
        version_cycle = bpy.app.version_cycle
        build_hash = (bpy.app.build_hash.decode("utf-8") if isinstance(bpy.app.build_hash, bytes) else str(bpy.app.build_hash)) + "-fixture-changed"
        build_commit_timestamp = bpy.app.build_commit_timestamp

    class ChangedBpy:
        app = ChangedApp()
        types = bpy.types
        data = bpy.data

    changed = catalog.get_catalog(cache=cache, bpy_module=ChangedBpy())
    assert cache.probe_calls == 2
    assert changed is not cat and changed.available is True and changed.degraded is False
    assert changed.runtime["version_identity"] != identity
    assert changed.runtime["version_identity"].endswith("-fixture-changed")
    assert [tree.name for tree in bpy.data.node_groups] == existing_names

    # Cleanup the sentinel tree and prove the process ends with no leaked data.
    bpy.data.node_groups.remove(existing)
    assert len(bpy.data.node_groups) == 0
    assert sorted(obj.name for obj in bpy.context.scene.objects) == scene_objects

    summary = {
        "blender": bpy.app.version_string,
        "version_identity": identity,
        "candidates": cat.candidates,
        "creatable": cat.creatable,
        "excluded": len(cat.excluded),
        "missing_descriptions": cat.missing_descriptions,
        "geometry": sum(1 for record in cat.records if record.category == "geometry"),
        "function": sum(1 for record in cat.records if record.category == "function"),
        "shader_math": sum(1 for record in cat.records if record.category == "shader_math"),
        "surface_hits": surface.total,
        "geometry_hits": full.total,
    }
    print("CATALOG_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
