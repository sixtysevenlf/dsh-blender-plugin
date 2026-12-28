"""Real Blender 4.2 semantics for GN links, disconnects, topology errors and output constraints.

A legal generation graph is wired and evaluated; incompatible types, unknown sockets,
occupied inputs (including multi-input), cycles and removing the required output node
return structured errors with an unchanged graph summary; disconnecting removes the
real bpy link and stales old observations, and reconnecting restores evaluation.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import edit_links, edit_nodes, graph  # noqa: E402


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


def expect_error(code, call, reason=None, **details):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        if reason is not None:
            assert error.details.get("reason") == reason, error.details
        for key, expected in details.items():
            assert error.details.get(key) == expected, (key, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


def socket_of(g, handle, direction, socket_id=None, name=None):
    sockets = edit_nodes.query_sockets(g, handle, direction=direction)
    if socket_id is not None:
        matches = [sock for sock in sockets if sock["id"] == socket_id]
    else:
        matches = [sock for sock in sockets if sock["name"] == name]
    assert len(matches) == 1, (handle, direction, socket_id, name, sockets)
    return matches[0]


def summary_of(g):
    info = graph.inspect_graph(g)
    return {"fingerprint": info["fingerprint"], "revision": info["revision"], "links": info["state"]["links"], "nodes": info["state"]["nodes"]}


def links_flow():
    reset()
    ob = empty_object("LinksObj")
    g = graph.create_private_graph(ob)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    grid2 = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    setpos = edit_nodes.add_node(g, "GeometryNodeSetPosition")["handle"]
    math_a = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "ADD"})["handle"]
    math_b = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    join = edit_nodes.add_node(g, "GeometryNodeJoinGeometry")["handle"]
    output_item = graph.add_interface_item(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    grid_mesh = socket_of(g, grid, "output", socket_id="Mesh")
    grid2_mesh = socket_of(g, grid2, "output", socket_id="Mesh")
    setpos_geo_in = socket_of(g, setpos, "input", name="Geometry")
    setpos_geo_out = socket_of(g, setpos, "output", name="Geometry")
    out_geo = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output_item["bpy_identifier"])
    join_geo = socket_of(g, join, "input", name="Geometry")

    # Legal generation graph: Grid -> SetPosition -> Group Output Geometry.
    first = edit_links.connect(g, grid_mesh["handle"], setpos_geo_in["handle"])
    assert first["link"] == ["Mesh", "Geometry"]
    edit_links.connect(g, setpos_geo_out["handle"], out_geo["handle"])
    obs0 = graph.observe_object(ob)
    assert obs0["data"]["counts"]["vertices"] == 9
    links_after_build = summary_of(g)["links"]
    assert {"from": [grid, "Mesh"], "to": [setpos, "Geometry"]} in links_after_build
    assert {"from": [setpos, "Geometry"], "to": [graph.GROUP_OUTPUT_HANDLE, output_item["bpy_identifier"]]} in links_after_build

    # Structured topology errors keep the graph summary unchanged.
    before = summary_of(g)
    math_a_out = socket_of(g, math_a, "output", socket_id="Value")
    math_a_in = socket_of(g, math_a, "input", socket_id="Value")
    math_a_second = socket_of(g, math_a, "input", socket_id="Value_001")
    math_b_out = socket_of(g, math_b, "output", socket_id="Value")
    math_b_in = socket_of(g, math_b, "input", socket_id="Value")

    expect_error("invalid_params", lambda: edit_links.connect(g, math_a_out["handle"], setpos_geo_in["handle"]), reason="incompatible_socket_type")
    expect_error("invalid_params", lambda: edit_links.connect(g, grid_mesh["handle"], edit_nodes.socket_address(setpos, "input", "NoSuchSocket")), reason="unknown_socket")
    expect_error("modeling_resource_missing", lambda: edit_links.connect(g, edit_nodes.socket_address("n-missing", "output", "Mesh"), setpos_geo_in["handle"]), reason="unknown_handle")
    expect_error("invalid_params", lambda: edit_links.connect(g, setpos_geo_in["handle"], out_geo["handle"]), reason="invalid_direction")
    # Occupied single input cannot be silently overwritten.
    expect_error("invalid_params", lambda: edit_links.connect(g, grid2_mesh["handle"], setpos_geo_in["handle"]), reason="input_occupied")
    # Occupied multi-input cannot be silently overwritten either.
    edit_links.connect(g, grid_mesh["handle"], join_geo["handle"])
    after_join = summary_of(g)
    expect_error("invalid_params", lambda: edit_links.connect(g, grid2_mesh["handle"], join_geo["handle"]), reason="input_occupied")
    assert summary_of(g) == after_join
    edit_links.disconnect(g, grid_mesh["handle"], join_geo["handle"])
    after_join_cycle = summary_of(g)
    assert after_join_cycle["fingerprint"] == before["fingerprint"]
    assert after_join_cycle["links"] == before["links"] and after_join_cycle["nodes"] == before["nodes"]

    # Cycles are rejected (two-node cycle and self cycle).
    edit_links.connect(g, math_a_out["handle"], math_b_in["handle"])
    after_ab = summary_of(g)
    expect_error("invalid_params", lambda: edit_links.connect(g, math_b_out["handle"], math_a_in["handle"]), reason="cycle_detected")
    assert summary_of(g) == after_ab
    expect_error("invalid_params", lambda: edit_links.connect(g, math_a_out["handle"], math_a_second["handle"]), reason="cycle_detected")
    assert summary_of(g) == after_ab

    # Removing the required output node is rejected with no change.
    expect_error("invalid_params", lambda: edit_links.remove_node(g, graph.GROUP_OUTPUT_HANDLE), reason="output_node_required")
    assert summary_of(g) == after_ab
    # Unknown link disconnect is rejected with no change.
    expect_error("invalid_params", lambda: edit_links.disconnect(g, grid2_mesh["handle"], setpos_geo_in["handle"]), reason="link_not_found")
    assert summary_of(g) == after_ab

    # Disconnecting the live link removes it and stales the old observation.
    obs_before = graph.observe_object(ob)
    edit_links.disconnect(g, grid_mesh["handle"], setpos_geo_in["handle"])
    links_now = summary_of(g)["links"]
    assert {"from": [grid, "Mesh"], "to": [setpos, "Geometry"]} not in links_now
    obs_empty = graph.observe_object(ob)
    assert obs_empty["data"]["counts"]["vertices"] == 0
    assert obs_empty["digest"] != obs_before["digest"]
    stale = dependencies.staleness(obs_before["revisions"], obs_empty["revisions"])
    assert stale["stale"] is True

    # Reconnecting restores evaluation to the original geometry.
    edit_links.connect(g, grid_mesh["handle"], setpos_geo_in["handle"])
    obs_restored = graph.observe_object(ob)
    assert obs_restored["data"]["counts"]["vertices"] == 9
    assert obs_restored["digest"] == obs_before["digest"]
    assert dependencies.staleness(obs_empty["revisions"], obs_restored["revisions"])["stale"] is True
    links_final = summary_of(g)["links"]
    assert {"from": [grid, "Mesh"], "to": [setpos, "Geometry"]} in links_final
    return {
        "legal_links": len(links_final),
        "errors_kept_summary": True,
        "disconnect_staled": True,
        "reconnect_vertices": obs_restored["data"]["counts"]["vertices"],
    }


def main():
    summary = links_flow()
    print("GN_LINKS_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
