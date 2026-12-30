"""Real Blender 4.2 semantics for invalid GN writes: field errors, no partial state, legal boundaries.

Type errors, non-finite numbers, negative rows/columns, out-of-range enum values and
missing dependencies all raise field-structured errors and leave graph fingerprint,
revisions and evaluated geometry unchanged. Positive minimum grid counts and explicit
zero amplitude pass; Columns=-3 style inputs never return ok:true with empty geometry.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import edit_controls, edit_links, edit_nodes, graph, interface  # noqa: E402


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


def expect_error(code, call, input_name=None, reason=None, **details):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        if input_name is not None:
            assert error.details.get("input") == input_name, error.details
        if reason is not None:
            assert error.details.get("reason") == reason, error.details
        for key, expected in details.items():
            assert error.details.get(key) == expected, (key, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


def socket_of(g, handle, direction, name=None, socket_id=None):
    sockets = edit_nodes.query_sockets(g, handle, direction=direction)
    if socket_id is not None:
        matches = [sock for sock in sockets if sock["id"] == socket_id]
    else:
        matches = [sock for sock in sockets if sock["name"] == name]
    assert len(matches) == 1, (handle, direction, name, socket_id, sockets)
    return matches[0]


def group_input_output(g, control):
    sockets = graph.node_sockets(g, graph.GROUP_INPUT_HANDLE)["outputs"]
    return next(sock["handle"] for sock in sockets if sock["id"] == control["bpy_identifier"])


def approx(actual, expected, tolerance=1e-5):
    assert abs(actual - expected) <= tolerance, (actual, expected)


def snapshot(g, ob):
    info = graph.inspect_graph(g)
    obs = graph.observe_object(ob)
    return {
        "fingerprint": info["fingerprint"],
        "revision": info["revision"],
        "digest": obs["digest"],
        "counts": obs["data"]["counts"],
        "bounds": obs["data"]["bounds"],
    }


def invalid_flow():
    reset()
    ob = empty_object("ValidObj")
    orphan = empty_object("OrphanObj")
    g = graph.create_private_graph(ob)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    grid_free = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    math = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    output_item = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    out_geo = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output_item["bpy_identifier"])["handle"]
    grid_mesh = socket_of(g, grid, "output", socket_id="Mesh")["handle"]
    edit_links.connect(g, grid_mesh, out_geo)

    columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=3, min_value=1, max_value=64)
    rows = interface.expose_control(g, name="Rows", socket_type="NodeSocketInt", default_value=2, min_value=1, max_value=64)
    amplitude = interface.expose_control(g, name="Amplitude", socket_type="NodeSocketFloat", default_value=0.5, min_value=0.0, max_value=10.0)
    edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
    edit_links.connect(g, group_input_output(g, rows), socket_of(g, grid, "input", name="Vertices Y")["handle"])
    edit_links.connect(g, group_input_output(g, amplitude), socket_of(g, grid, "input", name="Size X")["handle"])
    col_id, row_id, amp_id = columns["identifier"], rows["identifier"], amplitude["identifier"]
    free_size_y_id = socket_of(g, grid_free, "input", name="Size Y")["id"]
    free_vx_id = socket_of(g, grid_free, "input", name="Vertices X")["id"]
    free_vy_id = socket_of(g, grid_free, "input", name="Vertices Y")["id"]

    before = snapshot(g, ob)
    assert before["counts"]["vertices"] == 6
    approx(before["bounds"]["size"][0], 0.5)
    approx(before["bounds"]["size"][1], 1.0)

    # Type errors.
    err = expect_error("invalid_type", lambda: edit_controls.set_control(g, ob, col_id, "three"), input_name="Columns", expected="integer")
    assert err.details["value"] == "three"
    expect_error("invalid_type", lambda: edit_controls.set_socket_default(g, grid_free, "input", free_size_y_id, "wide"), input_name="Size Y", expected="finite number")
    expect_error("invalid_type", lambda: edit_controls.set_node_prop(g, math, "operation", 123), input_name="operation", expected="string")
    # Non-finite numbers.
    for bad in (float("nan"), float("inf"), float("-inf")):
        expect_error("non_finite", lambda v=bad: edit_controls.set_control(g, ob, amp_id, v), input_name="Amplitude")
    expect_error("non_finite", lambda: edit_controls.set_socket_default(g, grid_free, "input", free_size_y_id, float("nan")), input_name="Size Y")
    expect_error("non_finite", lambda: edit_controls.set_control(g, ob, col_id, float("nan")), input_name="Columns")
    # Negative / zero rows and columns (never silently empty geometry).
    for bad in (-3, 0):
        err = expect_error("out_of_range", lambda v=bad: edit_controls.set_control(g, ob, col_id, v), input_name="Columns")
        assert err.details["domain"]["minimum"] == 1
        err = expect_error("out_of_range", lambda v=bad: edit_controls.set_control(g, ob, row_id, v), input_name="Rows")
        assert err.details["domain"]["minimum"] == 1
        err = expect_error("out_of_range", lambda v=bad: edit_controls.set_socket_default(g, grid_free, "input", free_vx_id, v), input_name="Vertices X")
        assert err.details["domain"]["minimum"] == 1
        expect_error("out_of_range", lambda v=bad: edit_controls.set_socket_default(g, grid_free, "input", free_vy_id, v), input_name="Vertices Y")
    # Enum out of range.
    err = expect_error("invalid_enum", lambda: edit_controls.set_node_prop(g, math, "operation", "NOT_A_REAL_OP"), input_name="operation")
    assert "MULTIPLY" in err.details["domain"] and "SINE" in err.details["domain"]
    # Missing dependency (object without an instance of this graph).
    err = expect_error("missing_dependency", lambda: edit_controls.set_control(g, orphan, col_id, 2), input_name="instance", reason="missing_dependency")
    assert err.details["dependency"] == "modifier_instance"
    expect_error("modeling_resource_missing", lambda: edit_controls.set_node_prop(g, "n-missing", "operation", "ADD"), reason="unknown_handle")

    # Every rejection left graph fingerprint, revision and evaluation untouched.
    assert snapshot(g, ob) == before
    assert interface.get_controls(g, ob)[col_id] == 3

    # Atomic batch: a later invalid write leaves earlier valid writes unapplied.
    batch_before = snapshot(g, ob)
    err = expect_error(
        "out_of_range",
        lambda: edit_controls.apply_writes(
            g,
            [
                {"kind": "control", "object": ob, "identifier": col_id, "value": 4},
                {"kind": "control", "object": ob, "identifier": row_id, "value": -2},
            ],
        ),
        input_name="writes[1].Rows",
    )
    assert err.details["domain"]["minimum"] == 1
    assert snapshot(g, ob) == batch_before
    assert interface.get_controls(g, ob)[col_id] == 3
    expect_error(
        "missing_dependency",
        lambda: edit_controls.apply_writes(
            g,
            [
                {"kind": "control", "object": ob, "identifier": col_id, "value": 4},
                {"kind": "control", "object": orphan, "identifier": col_id, "value": 2},
            ],
        ),
        input_name="writes[1].instance",
        reason="missing_dependency",
    )
    assert snapshot(g, ob) == batch_before

    # Legal boundaries: positive minimum grid and explicit zero amplitude pass.
    edit_controls.set_control(g, ob, col_id, 1)
    edit_controls.set_control(g, ob, row_id, 1)
    obs_min = graph.observe_object(ob)
    assert obs_min["data"]["counts"]["vertices"] == 1
    assert obs_min["data"]["empty"] is False
    edit_controls.set_control(g, ob, col_id, 3)
    edit_controls.set_control(g, ob, row_id, 2)
    edit_controls.set_control(g, ob, amp_id, 0.0)
    obs_zero = graph.observe_object(ob)
    assert obs_zero["data"]["counts"]["vertices"] == 6
    approx(obs_zero["data"]["bounds"]["size"][0], 0.0)
    assert interface.get_controls(g, ob)[amp_id] == 0.0
    # Restore non-zero amplitude and verify the real geometry comes back.
    edit_controls.set_control(g, ob, amp_id, 0.5)
    assert graph.observe_object(ob)["digest"] == before["digest"]

    # Valid atomic batch applies all writes together.
    result = edit_controls.apply_writes(
        g,
        [
            {"kind": "control", "object": ob, "identifier": col_id, "value": 4},
            {"kind": "control", "object": ob, "identifier": amp_id, "value": 0.0},
            {"kind": "node_prop", "node": math, "prop": "operation", "value": "ADD"},
        ],
    )
    assert result["applied"] == 3
    obs_batch = graph.observe_object(ob)
    assert obs_batch["data"]["counts"]["vertices"] == 8
    approx(obs_batch["data"]["bounds"]["size"][0], 0.0)
    assert edit_nodes.query_node(g, math)["props"]["operation"] == "ADD"
    assert interface.get_controls(g, ob)[col_id] == 4 and interface.get_controls(g, ob)[amp_id] == 0.0
    assert snapshot(g, ob)["fingerprint"] != before["fingerprint"]
    return {
        "rejections_preserved_state": True,
        "min_grid_vertices": obs_min["data"]["counts"]["vertices"],
        "zero_amplitude_accepted": True,
        "batch_applied": result["applied"],
    }


def plain_grid():
    reset()
    ob = empty_object("AtomicGrid")
    g = graph.create_private_graph(ob)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    output = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    target = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output["bpy_identifier"])
    edit_links.connect(g, socket_of(g, grid, "output", socket_id="Mesh")["handle"], target["handle"])
    assert graph.observe_object(ob)["data"]["counts"]["vertices"] == 9
    return g, ob, grid


def atomic_snapshot(g, ob):
    tree, _, _ = graph.resolve_graph(g)
    return {
        **snapshot(g, ob),
        "live_fingerprint": graph.tree_fingerprint(tree),
        "revisions": graph.observe_object(ob)["revisions"],
        "controls": interface.get_controls(g, ob),
    }


def readonly_batch():
    g, ob, grid = plain_grid()
    before = atomic_snapshot(g, ob)
    writes = [
        {"kind": "socket_default", "node": grid, "socket": "Vertices X", "value": 5},
        {"kind": "node_prop", "node": grid, "prop": "dimensions", "value": 1.0},
    ]
    err = expect_error("invalid_params", lambda: edit_controls.apply_writes(g, writes))
    after = atomic_snapshot(g, ob)
    assert after == before, (err.details, before, after)
    assert err.details["input"] == "writes[1].dimensions" and err.details["write_index"] == 1
    assert err.details["reason"] == "invalid_node_property"


def late_batch_failure():
    g, ob, grid = plain_grid()
    math = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "ADD"})["handle"]
    rows = interface.expose_control(g, name="Samples", socket_type="NodeSocketInt", default_value=3)
    edit_links.connect(g, group_input_output(g, rows), socket_of(g, grid, "input", name="Vertices Y")["handle"])
    before = atomic_snapshot(g, ob)
    writes = [
        {"kind": "control", "object": ob, "identifier": rows["identifier"], "value": 4},
        {"kind": "socket_default", "node": grid, "socket": "Vertices X", "value": 5},
        {"kind": "node_prop", "node": math, "prop": "operation", "value": "MULTIPLY"},
    ]
    # Fail only after Blender has mutated all three targets and the real revision writer ran.
    commit = graph.revisions.commit_change
    applied = []

    def fail_after_commit(ref, changed_fields, **kwargs):
        result = commit(ref, changed_fields, **kwargs)
        if "node_props" in changed_fields:
            applied.append((interface.get_controls(g, ob)[rows["identifier"]],
                            edit_nodes.resolve_node(g, grid).inputs["Vertices X"].default_value,
                            edit_nodes.resolve_node(g, math).operation))
            raise resources.ModelingError("invalid_params", "injected failure after commit", {"input": "operation"})
        return result

    graph.revisions.commit_change = fail_after_commit
    try:
        err = expect_error("invalid_params", lambda: edit_controls.apply_writes(g, writes))
    finally:
        graph.revisions.commit_change = commit
    assert applied == [(4, 5, "MULTIPLY")], applied
    after = atomic_snapshot(g, ob)
    assert after == before, (before, after)
    assert err.details["input"] == "writes[2].operation" and err.details["recovery"] == "compensated"
    assert ob.modifiers[0][rows["bpy_identifier"]] == 3
    assert edit_nodes.resolve_node(g, math).operation == "ADD"
    assert graph.revisions.sync_external_changes()["changed"] == []
    assert atomic_snapshot(g, ob) == before


def linked_counts_without_minimum():
    g, ob, grid = plain_grid()
    for name, axis in (("Columns", "Vertices X"), ("Samples", "Vertices Y")):
        control = interface.expose_control(g, name=name, socket_type="NodeSocketInt", default_value=3)
        key = control["identifier"]
        source = group_input_output(g, control)
        target = socket_of(g, grid, "input", name=axis)["handle"]
        edit_links.connect(g, source, target)
        before = atomic_snapshot(g, ob)
        for value in (-3, 0):
            try:
                edit_controls.set_control(g, ob, key, value)
            except resources.ModelingError as err:
                assert err.code == "out_of_range" and err.details["input"] == name
                assert err.details["value"] == value and err.details["domain"]["minimum"] == 1
            else:
                raise AssertionError((name, value, before, atomic_snapshot(g, ob)))
            assert atomic_snapshot(g, ob) == before
        edit_controls.set_control(g, ob, key, 1)
        assert snapshot(g, ob)["counts"]["vertices"] == 3
        edit_links.disconnect(g, source, target)
        edit_controls.set_control(g, ob, key, -3)
        assert interface.get_controls(g, ob)[key] == -3
        assert snapshot(g, ob)["counts"]["vertices"] == 9


def public_count_without_minimum():
    from dsh_blender_runtime.modeling.actions import dispatch
    from dsh_blender_runtime.modeling.gn import actions

    g, ob, grid = plain_grid()
    columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=3)
    edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
    key = columns["identifier"]
    target = resources.current_ref(ob, "object")
    tree = graph.inspect_graph(g)["tree_ref"]
    modifier = resources.current_ref(ob.modifiers[0], "modifier", owner=ob)
    before = atomic_snapshot(g, ob)
    writes = [
        {"kind": "socket_default", "node": grid, "socket": "Vertices Y", "value": 5},
        {"kind": "control", "object": ob, "identifier": key, "value": -3},
    ]
    error = expect_error("out_of_range", lambda: edit_controls.apply_writes(g, writes),
                         input_name="writes[1].Columns", write_index=1, value=-3)
    assert error.details["domain"]["minimum"] == 1
    assert atomic_snapshot(g, ob) == before

    op = actions.MODELING_GN_VALUE
    params = {"target": target, "tree": tree, "identifier": key, "value": -3}
    context = {
        "caller": {"id": "count-fixture", "role": "main"},
        "session": {"id": "grid-session", "active": True, "authorized": True},
    }
    with dispatch.bound_call(context):
        denied = dispatch.execute(op, params)
    assert denied["failure"]["code"] == "scope_forbidden" and atomic_snapshot(g, ob) == before
    context["scope"] = {"id": "grid-session", "kind": "exclusive"}
    with dispatch.bound_call(context):
        rejected = dispatch.execute(op, params)
    after = atomic_snapshot(g, ob)
    assert rejected["ok"] is False, (op, rejected["committed"], after["controls"], before["counts"], after["counts"])
    assert rejected["failure"] == {"code": "out_of_range", "scene_changed": False, "recovery": "rejected_before_write"}
    assert rejected["committed"] is False and rejected["affected"] == [] and rejected["observations"] == []
    assert after == before and ob.modifiers[0][columns["bpy_identifier"]] == 3

    domain = actions.apply_write(op, params)
    assert domain["ok"] is False and domain["committed"] is False and domain["failure"] == rejected["failure"]
    assert domain["targets"] == [target, tree] and domain["affected"] == []
    detail = domain["gn"]["error"]
    assert detail["code"] == "out_of_range" and detail["input"] == "Columns" and detail["value"] == -3
    assert detail["domain"] == error.details["domain"] and domain["detail"] == rejected["detail"]
    assert atomic_snapshot(g, ob) == before

    with dispatch.bound_call(context):
        accepted = dispatch.execute(op, {**params, "value": 4})
    assert accepted["ok"] is True and accepted["committed"] is True and accepted["failure"] is None, accepted
    assert accepted["observations"][0]["data"]["counts"]["vertices"] == 12
    assert interface.get_controls(g, ob)[key] == ob.modifiers[0][columns["bpy_identifier"]] == 4
    assert graph.inspect_graph(g)["tree_ref"] == tree
    assert {ref["id"]: ref["revision"] for ref in accepted["affected"]} == {
        ref["id"]: ref["revision"] + 1 for ref in (target, modifier)
    }
    return {"batch": error.code, "dispatch": detail["code"], "valid_vertices": 12}


def check_reopened_isolation(target, tree, key, expected):
    from dsh_blender_runtime.modeling import recovery

    path = str(Path.cwd() / f"gn_failed_restore_{len(expected)}.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    resources.reset_session_cache()
    state = recovery.list_recovery_states()
    assert state["status"] == "needs_recovery" and state["tainted"] == sorted(expected), state
    ob = resources.resolve(target).block
    expect_error("modeling_recovery_required", lambda: graph.observe_object(ob))
    expect_error("modeling_recovery_required", lambda: edit_controls.set_control(tree, ob, key, 2))
    assert interface.get_controls(tree, ob)[key] == 5


def failed_restore_isolation():
    from dsh_blender_runtime.modeling import recovery

    for fail_on in ("modifier", "node_tree"):
        g, ob, grid = plain_grid()
        other = empty_object("OtherGridUser")
        graph.attach_object(g, other)
        columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=3)
        edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
        key = columns["identifier"]
        modifier = resources.current_ref(ob.modifiers[0], "modifier", owner=ob)
        tree = graph.inspect_graph(g)["tree_ref"]
        writes = [
            {"kind": "control", "object": ob, "identifier": key, "value": 5},
            {"kind": "socket_default", "node": grid, "socket": "Vertices Y", "value": 4},
        ]
        expected = [modifier["id"]]
        scope = None
        if fail_on == "node_tree":
            expected.append(tree["id"])
            scope = {"actor_id": "fixture-actor", "task_id": "fixture-task", "resources": expected}
        commit, restore = graph.revisions.commit_change, edit_controls._restore_value
        attempted = []

        def fail_committed(ref, fields, *, scene, kind=fail_on):
            result = commit(ref, fields, scene=scene)
            if ref["kind"] == kind:
                raise RuntimeError("failure after publication")
            return result

        def fail_restore(tree, plan, resolved):
            attempted.append(plan["kind"])
            raise RuntimeError("failure during value restoration")

        graph.revisions.commit_change, edit_controls._restore_value = fail_committed, fail_restore
        try:
            err = expect_error("modeling_recovery_required", lambda: edit_controls.apply_writes(g, writes, scope=scope))
        finally:
            graph.revisions.commit_change, edit_controls._restore_value = commit, restore
        assert attempted == [writes[len(expected) - 1]["kind"]]
        assert err.details["recovery"] == "needs_recovery" and err.details["scene_changed"] is True
        state = recovery.list_recovery_states()
        assert state["status"] == "needs_recovery" and state["tainted"] == sorted(expected), state
        assert resources.current_ref(ob, "object")["id"] in state["affected"]
        assert interface.get_controls(g, ob)[key] == 5
        expect_error("modeling_recovery_required", lambda: graph.observe_object(ob))
        expect_error("modeling_recovery_required", lambda: edit_controls.set_control(g, ob, key, 2))
        expect_error("modeling_recovery_required", lambda: edit_controls.set_socket_default(g, grid, "input", "Vertices Y", 7))
        assert interface.get_controls(g, ob)[key] == 5
        if scope is None:
            assert resources.current_ref(other, "object")["id"] not in state["affected"]
            edit_controls.set_control(g, other, key, 4)
            assert graph.observe_object(other)["data"]["counts"]["vertices"] == 12
        else:
            assert all(item["actor_id"] == scope["actor_id"] and item["task_id"] == scope["task_id"] for item in state["resources"])
            expect_error("modeling_recovery_required", lambda: graph.observe_object(other))
            expect_error("modeling_recovery_required", lambda: edit_controls.set_control(g, other, key, 4))
        assert recovery.list_recovery_states()["tainted"] == sorted(expected)
        check_reopened_isolation(resources.current_ref(ob, "object"), graph.inspect_graph(g)["tree_ref"], key, expected)
    print("GN_RESTORE_ISOLATION modifier_only and modifier_plus_tree blocked after reopen")


def float_grid_counts():
    for minimum, effective in ((2.0, 2.0), (0.0, 1.0)):
        g, ob, grid = plain_grid()
        columns = interface.expose_control(
            g, name="Density", socket_type="NodeSocketFloat", default_value=3.0, min_value=minimum, max_value=8.0,
        )
        edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
        key = columns["identifier"]
        before = atomic_snapshot(g, ob)
        actual = []
        for value in (0.0, -0.5, 8.5, 2.5):
            try:
                edit_controls.set_control(g, ob, key, value)
            except resources.ModelingError as error:
                assert error.details["input"] == "Density" and error.details["value"] == value
                domain = error.details.get("domain") or {}
                actual.append((error.code, domain.get("minimum"), domain.get("maximum")))
            else:
                raise AssertionError(("accepted invalid grid count", value))
            assert atomic_snapshot(g, ob) == before
        assert actual == [("out_of_range", effective, 8.0)] * 3 + [("invalid_type", effective, 8.0)], actual
        for value in (effective, 8.0):
            edit_controls.set_control(g, ob, key, value)
            assert graph.observe_object(ob)["data"]["counts"]["vertices"] == int(value) * 3


def unknown_batch_socket():
    g, ob, grid = plain_grid()
    before = atomic_snapshot(g, ob)
    write = {"kind": "socket_default", "node": grid, "socket": "NoSuchSocket", "value": 4}
    error = expect_error("invalid_params", lambda: edit_controls.apply_writes(g, [write]),
                         reason="unknown_socket", write_index=0)
    assert error.details["input"] == "writes[0].socket", error.details
    assert error.details["handle"] == f"{grid}:input:NoSuchSocket"
    assert atomic_snapshot(g, ob) == before


def missing_control_seed():
    from dsh_blender_runtime.modeling.gn import actions

    g, ob, grid = plain_grid()
    columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=3)
    edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
    key = columns["identifier"]
    graph._delete_owner_control(ob, str(ob.modifiers[0].persistent_uid), key)
    before = atomic_snapshot(g, ob)
    params = {
        "target": resources.current_ref(ob, "object"), "tree": graph.inspect_graph(g)["tree_ref"],
        "identifier": key, "value": 4,
    }
    result = actions.apply_write(actions.MODELING_GN_VALUE, params)
    assert result["ok"] is False and result["committed"] is False and result["affected"] == []
    assert result["failure"] == {
        "code": "modeling_resource_missing", "scene_changed": False, "recovery": "rejected_before_write",
    }, (result["failure"], result["gn"])
    detail = result["gn"]["error"]
    assert detail["code"] == "modeling_resource_missing" and detail["input"] == "Columns"
    assert detail["native"] == "missing_dependency"
    assert detail["reason"] == "missing_dependency" and detail["dependency"] == "modifier_input"
    assert detail["expected"] == "seeded instance control"
    assert atomic_snapshot(g, ob) == before and ob.modifiers[0][columns["bpy_identifier"]] == 3
    return detail["code"]


def main():
    summary = invalid_flow()
    summary["missing_seed"] = missing_control_seed()
    unknown_batch_socket()
    float_grid_counts()
    failed_restore_isolation()
    summary["public_count"] = public_count_without_minimum()
    linked_counts_without_minimum()
    late_batch_failure()
    readonly_batch()
    summary.update(linked_counts=True, readonly_preflight=True, late_failure_compensated=True)
    print("GN_INVALID_INPUTS_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
