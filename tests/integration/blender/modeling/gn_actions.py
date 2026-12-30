"""Real Blender 4.2 semantics for the GN action surface (5.10) through the internal Python API.

Drives gn.actions validate/execute_read/apply_write (and the gn domain facade) over a real
shared GeometryNodeTree: bounded runtime catalog search, private graph creation, incremental
node/property/default/link/interface edits, explicit sharing, per-object instance controls
and evaluated sampling. Asserts unified domain result shape, real revised affected references,
applicable evaluated observation references, read-only behavior and stable error codes.
This is Python-level action evidence, not a public PTC/blender_op call claim.
"""

import copy
import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, gn as gn_domain, resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import actions, graph  # noqa: E402

OBS_KEYS = {"target", "view", "revisions", "digest", "coverage", "data"}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def empty_object(name):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata([], [], [])
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def assert_json(value):
    text = json.dumps(value, allow_nan=False)

    def walk(item):
        if item is None or isinstance(item, (bool, int, float, str)):
            return
        if isinstance(item, dict):
            for key, child in item.items():
                assert isinstance(key, str), key
                walk(child)
            return
        if isinstance(item, list):
            for child in item:
                walk(child)
            return
        raise AssertionError("non-JSON value leaked into result: %r" % (type(item).__name__,))

    walk(value)
    return text


def assert_ref(ref):
    checked = resources.validate_ref(ref)
    assert checked == ref, (checked, ref)
    return checked


def assert_result(result, *, expect_ok=None):
    assert_json(result)
    required = {
        "ok", "committed", "complete", "targets", "affected",
        "persistence", "observations", "artifacts", "failure", "gn",
    }
    assert required <= set(result), (sorted(set(result)), sorted(required))
    if expect_ok is True:
        assert result["ok"] is True, result.get("failure")
    elif expect_ok is False:
        assert result["ok"] is False, result
    for item in result["targets"] + result["affected"]:
        assert_ref(item)
    assert len({item["id"] for item in result["targets"]}) == len(result["targets"])
    assert len({item["id"] for item in result["affected"]}) == len(result["affected"])
    digests = set()
    for observation in result["observations"]:
        assert set(observation) == OBS_KEYS, sorted(observation)
        target = assert_ref(observation["target"])
        assert observation["view"] == "evaluated", observation["view"]
        assert observation["revisions"][target["id"]] == target["revision"]
        assert isinstance(observation["digest"], str) and len(observation["digest"]) == 64
        assert observation["coverage"] in ("complete", "partial", "unavailable")
        assert set(observation["data"]) == {"space", "counts", "bounds", "empty"}
        current = resources.resolve(target, check_revision=False).ref
        assert current == target, ("observation target is not the current live ref", target, current)
        digests.add(observation["digest"])
    assert len(result["artifacts"]) == len(result["observations"])
    for artifact in result["artifacts"]:
        assert set(artifact) == {"id", "kind", "reference"}
        assert artifact["kind"] == "observation" and artifact["reference"] in digests
    if result["ok"] is True:
        assert result["failure"] is None
    else:
        failure = result["failure"]
        assert set(failure) == {"code", "scene_changed", "recovery"}, failure
        assert isinstance(failure["code"], str) and failure["code"]
        assert failure["scene_changed"] in (False, True, "unknown")
        assert failure["recovery"] in ("rejected_before_write", "compensated", "needs_recovery")
        assert result["committed"] is False
        assert isinstance(result["gn"], dict) and isinstance(result["gn"].get("error"), dict)
    return result


def call_read(op, value, *, expect_ok=True):
    original = copy.deepcopy(value)
    result = actions.execute_read(op, value)
    assert value == original, "read mutated its input"
    assert_result(result, expect_ok=expect_ok)
    if expect_ok:
        assert result["complete"] is True and result["committed"] is False
        assert result["affected"] == [] and result["persistence"] is None
        assert result["failure"] is None
    return result


def call_write(op, value, *, expect_ok=True):
    original = copy.deepcopy(value)
    result = actions.apply_write(op, value)
    assert value == original, "write mutated its input"
    assert_result(result, expect_ok=expect_ok)
    if expect_ok:
        assert result["committed"] is True and result["complete"] is True
        assert result["failure"] is None and result["persistence"] is None
    return result


def fail_read(op, value, code):
    result = actions.execute_read(op, value)
    assert_result(result, expect_ok=False)
    assert result["failure"]["code"] == code, (code, result["failure"], result.get("gn"))
    assert result["failure"]["scene_changed"] is False
    assert result["failure"]["recovery"] == "rejected_before_write"
    assert result["affected"] == []
    return result


def fail_write(op, value, code):
    result = actions.apply_write(op, value)
    assert_result(result, expect_ok=False)
    assert result["failure"]["code"] == code, (code, result["failure"], result.get("gn"))
    assert result["failure"]["scene_changed"] is False, result["failure"]
    assert result["failure"]["recovery"] == "rejected_before_write"
    assert result["affected"] == [] and result["complete"] is False
    return result


def assert_write_advances(result, old_target):
    assert old_target in result["targets"], (old_target, result["targets"])
    matches = [item for item in result["affected"] if item["id"] == old_target["id"]]
    assert matches, ("primary target missing from affected", old_target, result["affected"])
    affected = matches[0]
    assert affected["kind"] == old_target["kind"] and affected["generation"] == old_target["generation"]
    assert affected["revision"] > old_target["revision"], (old_target, affected)
    for item in result["affected"]:
        current = resources.resolve(item, check_revision=False).ref
        assert current == item, ("affected is not a real current ref", item, current)
    return affected


def state_snapshot(*refs):
    data = {
        "index": bpy.context.scene.get("dsh_modeling_index"),
        "groups": sorted(group.name for group in bpy.data.node_groups),
        "objects": sorted(ob.name for ob in bpy.context.scene.objects),
        "refs": [],
        "fingerprints": {},
        "controls": {},
    }
    for ref in refs:
        resolved = resources.resolve(ref, check_revision=False)
        data["refs"].append(resolved.ref)
        if resolved.ref["kind"] == "node_tree":
            data["fingerprints"][resolved.ref["id"]] = graph.tree_fingerprint(resolved.block)
        elif resolved.ref["kind"] == "object":
            data["controls"][resolved.ref["id"]] = graph.read_owner_controls(resolved.block)
    return data


def assert_unchanged(before, *refs):
    after = state_snapshot(*refs)
    assert after == before, ("read or rejected write changed state", before, after)


def observation_for(result, object_id):
    matches = [item for item in result["observations"] if item["target"]["id"] == object_id]
    assert len(matches) == 1, (object_id, [item["target"] for item in result["observations"]])
    return matches[0]


def revisions_stale(old, new):
    def expand(vector):
        return {
            key: {"kind": "object", "generation": 0, "revision": value, "status": "live"}
            for key, value in vector.items()
        }

    return dependencies.staleness(expand(old), expand(new))["stale"]


def actions_flow():
    reset()
    a, b, c, d = empty_object("GnA"), empty_object("GnB"), empty_object("GnC"), empty_object("GnD")
    ref_a = resources.adopt(a, "object")
    ref_b = resources.adopt(b, "object")
    ref_c = resources.adopt(c, "object")
    ref_d = resources.adopt(d, "object")

    # ── catalog: bounded real search, honest empty result, no tree/index leak ──
    before_catalog = state_snapshot(ref_a, ref_b, ref_c, ref_d)
    listing = call_read("modeling_gn_catalog", {})
    catalog_info = listing["gn"]["catalog"]
    assert catalog_info["available"] is True and catalog_info["degraded"] is False
    assert catalog_info["creatable"] > 0 and catalog_info["candidates"] >= catalog_info["creatable"]
    assert catalog_info["blender_version"].startswith("4.2")
    listing_search = listing["gn"]["search"]
    assert listing_search["query"] is None
    assert listing_search["total"] == catalog_info["creatable"]
    assert listing_search["returned"] == actions.CATALOG_LIMIT
    assert listing_search["truncated"] is True
    assert listing_search["limit"] == actions.CATALOG_LIMIT
    assert bpy.data.node_groups.get("__dsh_gn_catalog_probe__") is None
    found = call_read("modeling_gn_catalog", {"query": "grid"})
    grid_hits = found["gn"]["search"]["hits"]
    assert "GeometryNodeMeshGrid" in [hit["id"] for hit in grid_hits], [hit["id"] for hit in grid_hits]
    multiply = call_read("modeling_gn_catalog", {"query": "multiply"})
    assert "ShaderNodeMath" in [hit["id"] for hit in multiply["gn"]["search"]["hits"]], multiply["gn"]["search"]
    for hit in grid_hits:
        assert len(hit["description"]) <= actions.CATALOG_DESCRIPTION_CHARS
        for choices in hit.get("properties", {}).values():
            assert len(choices) <= actions.MAX_PROP_CHOICES
        assert len(hit.get("keywords", [])) <= actions.MAX_KEYWORDS
    empty = call_read("modeling_gn_catalog", {"query": "zzz-nothing-matches-this"})
    assert empty["gn"]["search"]["hits"] == [] and empty["gn"]["search"]["total"] == 0
    assert empty["gn"]["search"]["truncated"] is False
    assert_unchanged(before_catalog, ref_a, ref_b, ref_c, ref_d)

    # ── create private graph for A; D gets a separate private graph ──
    new_a = resources.resolve(ref_a, check_revision=False).ref
    created = call_write("modeling_gn_create", {"target": ref_a, "name": "GnSharedTree"})
    new_a = assert_write_advances(created, ref_a)
    assert created["targets"] == [ref_a]
    assert new_a["revision"] == ref_a["revision"] + 1
    tree1 = assert_ref(created["gn"]["tree_ref"])
    modifier_a = assert_ref(created["gn"]["modifier_ref"])
    assert tree1["revision"] == 1 and modifier_a["revision"] == 1
    assert resources.resolve(tree1, check_revision=False).block.name == "GnSharedTree"
    assert len(created["observations"]) == 1
    first_obs = observation_for(created, ref_a["id"])
    assert first_obs["target"] == new_a and first_obs["data"]["empty"] is True

    created_d = call_write("modeling_gn_create", {"target": ref_d})
    new_d = assert_write_advances(created_d, ref_d)
    tree_d = assert_ref(created_d["gn"]["tree_ref"])
    assert tree_d["id"] != tree1["id"]
    assert created_d["gn"]["modifier_ref"]["id"] != modifier_a["id"]
    sample_d = call_read("modeling_gn_sample", {"target": new_d, "tree": tree_d})
    obs_d = observation_for(sample_d, ref_d["id"])
    assert obs_d["data"]["counts"]["vertices"] == 0 and obs_d["data"]["empty"] is True
    assert sample_d["gn"]["sample"]["controls"] == {}
    assert sample_d["targets"] == [new_d, tree_d]

    # ── inspect graph overview is read-only ──
    before_inspect = state_snapshot(ref_a, ref_b, ref_c, ref_d)
    overview = call_read("modeling_gn_inspect", {"target": tree1})
    assert overview["targets"] == [tree1]
    tree_info = overview["gn"]["tree"]
    assert tree_info["id"] == tree1["id"] and tree_info["revision"] == 1 and tree_info["name"] == "GnSharedTree"
    handles = [node["handle"] for node in overview["gn"]["nodes"]]
    assert "group_input" in handles and "group_output" in handles
    assert overview["gn"]["users"][0]["object_id"] == ref_a["id"]
    assert overview["gn"]["users"][0]["controls"] == {}
    assert overview["gn"]["truncated"]["nodes"] is False
    assert_unchanged(before_inspect, ref_a, ref_b, ref_c, ref_d)

    # ── add a Grid node; inspect exposes stable socket handles ──
    added = call_write("modeling_gn_add", {"target": tree1, "node_type": "GeometryNodeMeshGrid"})
    tree2 = assert_write_advances(added, tree1)
    assert added["targets"] == [tree1] and added["affected"] == [tree2]
    assert tree2["revision"] == 2
    grid = added["gn"]["node"]
    assert grid["handle"] == "n1" and grid["type"] == "GeometryNodeMeshGrid"
    grid_sockets = {sock["id"]: sock for sock in grid["inputs"]}
    assert grid_sockets["Vertices X"]["handle"] == "n1:input:Vertices X"
    assert grid["outputs"][0]["handle"] == "n1:output:Mesh"
    assert len(added["observations"]) == 1
    assert observation_for(added, ref_a["id"])["target"] == new_a

    node_detail = call_read("modeling_gn_inspect", {"target": tree2, "node": "n1"})
    assert node_detail["targets"] == [tree2]
    node_info = node_detail["gn"]["node"]
    assert node_info["handle"] == "n1" and node_info["type"] == "GeometryNodeMeshGrid"
    node_inputs = {sock["id"]: sock for sock in node_info["inputs"]}
    assert node_inputs["Vertices X"]["handle"] == "n1:input:Vertices X"
    assert node_inputs["Vertices X"]["name"] == "Vertices X"
    assert node_inputs["Size X"]["direction"] == "input"
    assert {sock["id"] for sock in node_info["outputs"]} >= {"Mesh"}
    for sock in node_info["inputs"] + node_info["outputs"]:
        assert sock["handle"] == "n1:%s:%s" % (sock["direction"], sock["id"])

    # ── expose Geometry output, connect grid, expose/link Int control ──
    geo = call_write(
        "modeling_gn_expose",
        {"target": tree2, "name": "Geometry", "socket_type": "NodeSocketGeometry", "direction": "OUTPUT"},
    )
    tree3 = assert_write_advances(geo, tree2)
    assert geo["gn"]["seeded"] == [] and geo["affected"] == [tree3]
    geom_id = geo["gn"]["interface"]["bpy_identifier"]
    out_detail = call_read("modeling_gn_inspect", {"target": tree3, "node": "group_output"})["gn"]["node"]
    out_handle = {sock["id"]: sock["handle"] for sock in out_detail["inputs"]}[geom_id]
    assert out_handle == "group_output:input:" + geom_id
    linked = call_write(
        "modeling_gn_connect", {"target": tree3, "source": "n1:output:Mesh", "destination": out_handle}
    )
    tree4 = assert_write_advances(linked, tree3)
    assert linked["gn"]["from"] == "n1:output:Mesh" and linked["gn"]["to"] == out_handle
    assert linked["affected"] == [tree4]

    exposed = call_write(
        "modeling_gn_expose",
        {
            "target": tree4,
            "name": "Columns",
            "socket_type": "NodeSocketInt",
            "direction": "INPUT",
            "default_value": 4,
            "minimum": 1,
            "maximum": 16,
        },
    )
    tree5 = assert_write_advances(exposed, tree4)
    assert exposed["affected"][0] == tree5 and len(exposed["affected"]) == 2
    seeded = exposed["gn"]["seeded"]
    assert len(seeded) == 1 and seeded[0]["object_id"] == ref_a["id"] and seeded[0]["value"] == 4
    seeded_modifier = assert_ref(seeded[0]["modifier_ref"])
    assert seeded_modifier == exposed["affected"][1] and seeded_modifier["revision"] == 2
    interface = exposed["gn"]["interface"]
    assert interface["default_value"] == 4 and interface["min_value"] == 1 and interface["max_value"] == 16
    columns_id = interface["bpy_identifier"]
    assert interface["identifier"] and interface["direction"] == "INPUT"

    in_detail = call_read("modeling_gn_inspect", {"target": tree5, "node": "group_input"})["gn"]["node"]
    in_handle = {sock["id"]: sock["handle"] for sock in in_detail["outputs"]}[columns_id]
    assert in_handle == "group_input:output:" + columns_id
    linked_cols = call_write(
        "modeling_gn_connect",
        {"target": tree5, "source": in_handle, "destination": "n1:input:Vertices X"},
    )
    tree6 = assert_write_advances(linked_cols, tree5)
    assert linked_cols["affected"] == [tree6]

    # ── sample A: 4 columns x 3 rows grid; read-only ──
    before_sample = state_snapshot(new_a, ref_b, ref_c, new_d, tree6, tree_d)
    sample_a0 = call_read("modeling_gn_sample", {"target": new_a, "tree": tree6})
    assert sample_a0["targets"] == [new_a, tree6]
    obs_a0 = observation_for(sample_a0, ref_a["id"])
    assert obs_a0["view"] == "evaluated" and obs_a0["coverage"] == "complete"
    assert obs_a0["data"]["counts"]["vertices"] == 12 and obs_a0["data"]["counts"]["faces"] == 6
    report_a0 = sample_a0["gn"]["sample"]["report"]
    assert report_a0["verdict"] == "pass" and report_a0["coverage"]["complete"] is True
    assert report_a0["realized"]["counts"]["vertices"] == 12
    assert report_a0["instances"]["count"] == 0
    assert sample_a0["gn"]["sample"]["controls"] == {columns_id: 4}
    assert sample_a0["gn"]["sample"]["digest"] == obs_a0["digest"]
    assert_unchanged(before_sample, new_a, ref_b, ref_c, new_d, tree6, tree_d)

    # ── attach B: explicit instance shares tree; defaults seeded independently ──
    attached = call_write("modeling_gn_attach", {"target": ref_b, "tree": tree6})
    new_b = assert_write_advances(attached, ref_b)
    assert attached["targets"] == [ref_b, tree6]
    assert attached["affected"] == [new_b] and new_b["revision"] == ref_b["revision"] + 1
    modifier_b = assert_ref(attached["gn"]["modifier_ref"])
    assert attached["gn"]["tree_ref"] == tree6
    assert attached["gn"]["object_id"] == ref_b["id"]
    assert observation_for(attached, ref_b["id"])["data"]["counts"]["vertices"] == 12
    sample_b0 = call_read("modeling_gn_sample", {"target": new_b, "tree": tree6})
    obs_b0 = observation_for(sample_b0, ref_b["id"])
    assert obs_b0["data"]["counts"]["vertices"] == 12
    assert obs_b0["digest"] == obs_a0["digest"]
    assert sample_b0["gn"]["sample"]["controls"] == {columns_id: 4}

    # ── per-instance values differ; A's value does not touch B ──
    valued_a = call_write(
        "modeling_gn_value", {"target": new_a, "tree": tree6, "identifier": columns_id, "value": 6}
    )
    new_a2 = assert_write_advances(valued_a, new_a)
    assert valued_a["targets"] == [new_a, tree6] and len(valued_a["affected"]) == 2
    modifier_a2 = valued_a["affected"][1]
    assert modifier_a2["id"] == modifier_a["id"] and modifier_a2["revision"] > modifier_a["revision"]
    assert valued_a["gn"]["value"] == 6 and valued_a["gn"]["modifier_ref"] == modifier_a2
    assert valued_a["gn"]["identifier"] == interface["identifier"]
    assert observation_for(valued_a, ref_a["id"])["data"]["counts"]["vertices"] == 18
    sample_a1 = call_read("modeling_gn_sample", {"target": new_a2, "tree": tree6})
    obs_a1 = observation_for(sample_a1, ref_a["id"])
    assert obs_a1["data"]["counts"]["vertices"] == 18 and obs_a1["data"]["counts"]["faces"] == 10
    sample_b1 = call_read("modeling_gn_sample", {"target": new_b, "tree": tree6})
    obs_b1 = observation_for(sample_b1, ref_b["id"])
    assert obs_b1["data"]["counts"]["vertices"] == 12 and obs_b1["digest"] == obs_b0["digest"]
    assert revisions_stale(obs_a0["revisions"], obs_a1["revisions"]) is True
    assert revisions_stale(obs_b0["revisions"], obs_b1["revisions"]) is False

    valued_b = call_write(
        "modeling_gn_value", {"target": new_b, "tree": tree6, "identifier": columns_id, "value": 2}
    )
    new_b2 = assert_write_advances(valued_b, new_b)
    assert valued_b["affected"][1]["revision"] > modifier_b["revision"]
    sample_b2 = call_read("modeling_gn_sample", {"target": new_b2, "tree": tree6})
    obs_b2 = observation_for(sample_b2, ref_b["id"])
    assert obs_b2["data"]["counts"]["vertices"] == 6 and obs_b2["data"]["counts"]["faces"] == 2
    sample_a2 = call_read("modeling_gn_sample", {"target": new_a2, "tree": tree6})
    obs_a2 = observation_for(sample_a2, ref_a["id"])
    assert obs_a2["data"]["counts"]["vertices"] == 18 and obs_a2["digest"] == obs_a1["digest"]
    assert obs_a2["digest"] != obs_b2["digest"]
    assert sample_a2["gn"]["sample"]["controls"] == {columns_id: 6}
    assert sample_b2["gn"]["sample"]["controls"] == {columns_id: 2}

    # ── linked default, range and shared-gate errors leave state untouched ──
    before_errors = state_snapshot(new_a2, new_b2, ref_c, new_d, tree6, tree_d)
    ranged_value = fail_write(
        "modeling_gn_value", {"target": new_a2, "tree": tree6, "identifier": columns_id, "value": 0}, "out_of_range"
    )
    assert ranged_value["targets"] == [new_a2, tree6]
    assert ranged_value["gn"]["error"]["input"] == "Columns"
    assert ranged_value["gn"]["error"]["domain"]["minimum"] == 1
    missing_identifier = fail_write(
        "modeling_gn_value",
        {"target": new_a2, "tree": tree6, "identifier": "c-missing", "value": 2},
        "modeling_resource_missing",
    )
    assert missing_identifier["gn"]["error"]["reason"] == "unknown_identifier"
    stale_value = fail_write(
        "modeling_gn_value", {"target": ref_a, "tree": tree6, "identifier": columns_id, "value": 2},
        "modeling_revision_conflict",
    )
    assert stale_value["gn"]["error"]["current_revision"] == new_a2["revision"]

    linked_default = fail_write(
        "modeling_gn_default",
        {"target": tree6, "node": "n1", "socket": "Vertices X", "value": 4, "shared": True},
        "input_is_linked",
    )
    assert linked_default["gn"]["error"]["input"] == "Vertices X"
    assert linked_default["gn"]["error"]["handle"] == "n1:input:Vertices X"
    ranged_default = fail_write(
        "modeling_gn_default",
        {"target": tree6, "node": "n1", "socket": "Vertices Y", "value": 0, "shared": True},
        "out_of_range",
    )
    assert ranged_default["gn"]["error"]["input"] == "Vertices Y"
    assert ranged_default["gn"]["error"]["domain"]["minimum"] == 1

    gate_cases = [
        ("modeling_gn_add", {"target": tree6, "node_type": "ShaderNodeMath"}),
        (
            "modeling_gn_property",
            {"target": tree6, "node": "n1", "property": "operation", "choice": "ADD"},
        ),
        ("modeling_gn_default", {"target": tree6, "node": "n1", "socket": "Vertices Y", "value": 2}),
        ("modeling_gn_connect", {"target": tree6, "source": "n1:output:Mesh", "destination": out_handle}),
        (
            "modeling_gn_expose",
            {"target": tree6, "name": "Height", "socket_type": "NodeSocketFloat", "direction": "INPUT"},
        ),
    ]
    gate_operations = {
        "modeling_gn_add": "add_node",
        "modeling_gn_property": "set_node_prop",
        "modeling_gn_default": "set_socket_default",
        "modeling_gn_connect": "connect",
        "modeling_gn_expose": "add_interface_item",
    }
    for op, value in gate_cases:
        gated = fail_write(op, value, "scope_forbidden")
        assert gated["gn"]["error"]["reason"] == "shared_scope_required", (op, gated["gn"])
        assert gated["targets"] == [tree6]
        assert set(gated["gn"]["error"]["users"]) == {"GnA", "GnB"}
        assert gated["gn"]["error"]["operation"] == gate_operations[op]
    assert_unchanged(before_errors, new_a2, new_b2, ref_c, new_d, tree6, tree_d)

    # ── explicit shared structure edits update both instances ──
    added_math = call_write(
        "modeling_gn_add", {"target": tree6, "node_type": "ShaderNodeMath", "shared": True}
    )
    tree7 = assert_write_advances(added_math, tree6)
    math_node = added_math["gn"]["node"]["handle"]
    assert added_math["affected"] == [tree7]
    assert len(added_math["observations"]) == 2
    assert {item["target"]["id"] for item in added_math["observations"]} == {new_a2["id"], new_b2["id"]}

    prop = call_write(
        "modeling_gn_property",
        {
            "target": tree7,
            "node": math_node,
            "property": "operation",
            "choice": "MULTIPLY",
            "shared": True,
        },
    )
    tree8 = assert_write_advances(prop, tree7)
    assert prop["gn"]["node"] == math_node
    assert prop["gn"]["property"] == "operation" and prop["gn"]["choice"] == "MULTIPLY"
    assert prop["affected"] == [tree8]
    node_after = call_read("modeling_gn_inspect", {"target": tree8, "node": math_node})["gn"]["node"]
    assert node_after["props"]["operation"] == "MULTIPLY"

    bad_choice = fail_write(
        "modeling_gn_property",
        {
            "target": tree8,
            "node": math_node,
            "property": "operation",
            "choice": "NOT_AN_OPERATION",
            "shared": True,
        },
        "invalid_params",
    )
    assert bad_choice["gn"]["error"]["native"] == "invalid_enum"
    assert bad_choice["gn"]["error"]["input"] == "choice"
    assert "MULTIPLY" in bad_choice["gn"]["error"]["domain"]
    not_enum = fail_write(
        "modeling_gn_property",
        {"target": tree8, "node": math_node, "property": "use_clamp", "choice": "ADD", "shared": True},
        "invalid_params",
    )
    assert not_enum["gn"]["error"]["reason"] == "not_enum_property"
    unknown_prop = fail_write(
        "modeling_gn_property",
        {"target": tree8, "node": math_node, "property": "not_a_property", "choice": "ADD", "shared": True},
        "invalid_params",
    )
    assert unknown_prop["gn"]["error"]["reason"] == "unknown_node_property"

    defaults = call_write(
        "modeling_gn_default",
        {"target": tree8, "node": "n1", "socket": "Vertices Y", "value": 2, "shared": True},
    )
    tree9 = assert_write_advances(defaults, tree8)
    assert defaults["gn"]["socket"] == "n1:input:Vertices Y" and defaults["gn"]["value"] == 2
    assert defaults["affected"] == [tree9] and len(defaults["observations"]) == 2
    assert observation_for(defaults, new_a2["id"])["data"]["counts"]["vertices"] == 12
    assert observation_for(defaults, new_b2["id"])["data"]["counts"]["vertices"] == 4

    by_handle = call_write(
        "modeling_gn_default",
        {"target": tree9, "node": "n1", "socket": "n1:input:Vertices Y", "value": 3, "shared": True},
    )
    tree10 = assert_write_advances(by_handle, tree9)
    assert by_handle["gn"]["socket_id"] == "Vertices Y" and by_handle["gn"]["value"] == 3
    assert observation_for(by_handle, new_a2["id"])["data"]["counts"]["vertices"] == 18
    assert observation_for(by_handle, new_b2["id"])["data"]["counts"]["vertices"] == 6

    mismatch = fail_write(
        "modeling_gn_default",
        {"target": tree10, "node": "n1", "socket": "n2:input:Size X", "value": 1.0, "shared": True},
        "invalid_params",
    )
    assert mismatch["gn"]["error"]["reason"] == "socket_node_mismatch"
    missing_socket = fail_write(
        "modeling_gn_default",
        {"target": tree10, "node": "n1", "socket": "NoSuchSocket", "value": 1.0, "shared": True},
        "invalid_params",
    )
    assert missing_socket["gn"]["error"]["reason"] == "unknown_socket"

    incompatible = fail_write(
        "modeling_gn_connect",
        {"target": tree10, "source": "n1:output:Mesh", "destination": "n1:input:Size X", "shared": True},
        "invalid_params",
    )
    assert incompatible["gn"]["error"]["reason"] == "incompatible_socket_type"
    occupied = fail_write(
        "modeling_gn_connect",
        {"target": tree10, "source": "n1:output:Mesh", "destination": out_handle, "shared": True},
        "invalid_params",
    )
    assert occupied["gn"]["error"]["reason"] == "input_occupied"
    unknown_node = fail_write(
        "modeling_gn_connect",
        {"target": tree10, "source": "n9:output:Mesh", "destination": out_handle, "shared": True},
        "modeling_resource_missing",
    )
    assert unknown_node["gn"]["error"]["reason"] == "unknown_handle"
    bad_handle = fail_write(
        "modeling_gn_connect",
        {"target": tree10, "source": "not-a-handle", "destination": out_handle, "shared": True},
        "invalid_params",
    )
    assert bad_handle["gn"]["error"]["native"] == "invalid_type"
    assert bad_handle["gn"]["error"]["input"] == "socket"

    stale_tree = fail_write(
        "modeling_gn_add", {"target": tree6, "node_type": "GeometryNodeMeshLine", "shared": True},
        "modeling_revision_conflict",
    )
    assert stale_tree["gn"]["error"]["current_revision"] == tree10["revision"]
    wrong_generation = dict(tree10)
    wrong_generation["generation"] = tree10["generation"] + 1
    generation_conflict = fail_write(
        "modeling_gn_add", {"target": wrong_generation, "node_type": "GeometryNodeMeshLine", "shared": True},
        "modeling_revision_conflict",
    )
    assert generation_conflict["gn"]["error"]["expected_generation"] == wrong_generation["generation"]
    missing_ref = resources.make_ref(resources.new_resource_id(), "node_tree", 1, 0)
    missing_read = fail_read("modeling_gn_inspect", {"target": missing_ref}, "modeling_resource_missing")
    assert missing_read["targets"] == [missing_ref]
    already = fail_write("modeling_gn_attach", {"target": new_b2, "tree": tree10}, "invalid_params")
    assert already["gn"]["error"]["reason"] == "already_attached"

    # ── attach C: default controls seeded per new instance; sample errors ──
    attached_c = call_write("modeling_gn_attach", {"target": ref_c, "tree": tree10})
    new_c = assert_write_advances(attached_c, ref_c)
    assert attached_c["targets"] == [ref_c, tree10]
    sample_c = call_read("modeling_gn_sample", {"target": new_c, "tree": tree10})
    assert observation_for(sample_c, ref_c["id"])["data"]["counts"]["vertices"] == 12
    assert sample_c["gn"]["sample"]["controls"] == {columns_id: 4}

    fail_read("modeling_gn_sample", {"target": new_c, "tree": tree_d}, "modeling_resource_missing")
    fail_read("modeling_gn_sample", {"target": new_d, "tree": tree10}, "modeling_resource_missing")
    fail_read("modeling_gn_sample", {"target": new_c, "tree": tree6}, "modeling_revision_conflict")
    missing_node = fail_read("modeling_gn_inspect", {"target": tree10, "node": "n99"}, "modeling_resource_missing")
    assert missing_node["gn"]["error"]["reason"] == "unknown_handle"
    missing_tree = fail_read("modeling_gn_inspect", {"target": tree6}, "modeling_revision_conflict")
    assert missing_tree["targets"] == [tree6]

    # ── reads never mutate identity, revisions or graph fingerprints ──
    before_reads = state_snapshot(new_a2, new_b2, new_c, new_d, tree10, tree_d)
    call_read("modeling_gn_catalog", {"query": "grid"})
    call_read("modeling_gn_inspect", {"target": tree10})
    call_read("modeling_gn_inspect", {"target": tree10, "node": "n1"})
    call_read("modeling_gn_sample", {"target": new_c, "tree": tree10})
    assert_unchanged(before_reads, new_a2, new_b2, new_c, new_d, tree10, tree_d)

    # ── domain facade delegates to the same action surface ──
    assert gn_domain.validate("modeling_gn_inspect", {"target": tree10}) == {"target": tree10}
    facade_catalog = gn_domain.execute_read("modeling_gn_catalog", {"query": "grid"})
    assert facade_catalog["ok"] is True
    assert "GeometryNodeMeshGrid" in [hit["id"] for hit in facade_catalog["gn"]["search"]["hits"]]
    assert gn_domain.READ_ACTIONS == actions.READ_ACTIONS
    assert gn_domain.WRITE_ACTIONS == actions.WRITE_ACTIONS
    facade_rejected = gn_domain.apply_write("modeling_gn_add", {"target": {"id": "bad"}})
    assert facade_rejected["ok"] is False and facade_rejected["failure"]["code"] == "invalid_params"

    return {
        "catalog_creatable": catalog_info["creatable"],
        "catalog_candidates": catalog_info["candidates"],
        "shared_tree_revision": tree10["revision"],
        "object_revisions": {"a": new_a2["revision"], "b": new_b2["revision"], "c": new_c["revision"], "d": new_d["revision"]},
        "sampled_vertices": {"a": 18, "b": 6, "c": 12, "d": 0},
        "shared_gate_checked": True,
        "errors_checked": [
            "input_is_linked",
            "out_of_range",
            "invalid_params",
            "scope_forbidden",
            "modeling_resource_missing",
            "modeling_revision_conflict",
        ],
    }


def main():
    summary = actions_flow()
    print("GN_ACTIONS_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
